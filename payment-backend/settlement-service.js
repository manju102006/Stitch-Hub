// payment-backend/settlement-service.js

const DEFAULT_COMMISSION_PERCENT = 10;
const crypto = require("node:crypto");

const PAYMENTS_COLLECTION = "paymentLedger";
const SETTLEMENTS_COLLECTION = "tailorSettlements";
const BOOKINGS_COLLECTION = "bookings";

function normalizeStatus(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, "");
}

function ledgerAmountPaise(payment) {
  const capturedAmount = payment.capturedAmountPaise;
  const legacyAmount = payment.amountPaise;
  if (capturedAmount !== undefined && legacyAmount !== undefined
    && capturedAmount !== legacyAmount) {
    return null;
  }
  const amount = capturedAmount ?? legacyAmount;
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

function collectedPayments(ledgerSnapshot, bookingId, customerId, tailorId) {
  const seenPaymentIds = new Map();
  const payments = [];
  for (const paymentDoc of ledgerSnapshot.docs) {
    const payment = paymentDoc.data();
    if (payment.paymentStatus !== "captured"
      || !["advance", "balance"].includes(payment.paymentType)) continue;
    if (payment.bookingId !== bookingId
      || (payment.customerUid && payment.customerUid !== customerId)
      || (payment.tailorUid && payment.tailorUid !== tailorId)) {
      return { invalid: "Captured payment does not match the booking" };
    }
    const paymentId = payment.razorpayPaymentId || paymentDoc.id;
    const amountPaise = ledgerAmountPaise(payment);
    if (amountPaise === null) return { invalid: "Captured payment amount is invalid" };
    const duplicate = seenPaymentIds.get(paymentId);
    if (duplicate) {
      if (duplicate.paymentType !== payment.paymentType || duplicate.amountPaise !== amountPaise) {
        return { invalid: "Duplicate payment ledger records conflict" };
      }
      continue;
    }
    seenPaymentIds.set(paymentId, { paymentType: payment.paymentType, amountPaise });
    payments.push({ paymentType: payment.paymentType, amountPaise });
  }
  return { payments };
}

/**
 * Call this only from your trusted backend.
 * All amounts are stored in paise to avoid floating-point errors.
 */
async function createEligibleSettlement(db, bookingId) {
  const bookingRef = db.collection(BOOKINGS_COLLECTION).doc(bookingId);

  return db.runTransaction(async (transaction) => {
    const settlementRef = db.collection(SETTLEMENTS_COLLECTION).doc(bookingId);
    const [bookingSnap, ledgerSnap, commissionSettingSnap, existingSettlement] = await Promise.all([
      transaction.get(bookingRef),
      transaction.get(db.collection(PAYMENTS_COLLECTION).where("bookingId", "==", bookingId)),
      transaction.get(db.collection("platformSettings").doc("commission")),
      transaction.get(settlementRef),
    ]);

    if (!bookingSnap.exists) {
      throw new Error("Booking not found");
    }

    const booking = bookingSnap.data();

    const deliveryStatuses = [
      booking.deliveryStatus,
      booking.status,
      booking.orderStatus,
      booking.stage,
    ];
    const isDelivered = deliveryStatuses.some((value) =>
      ["delivered", "completed"].includes(normalizeStatus(value)),
    );
    if (!isDelivered) {
      return {
        eligible: false,
        reason: "Order not completed or delivered",
        checkedStatuses: deliveryStatuses,
      };
    }

    const acceptanceStatus = normalizeStatus(
      booking.deliveryAcceptanceStatus || booking.acceptanceStatus,
    );
    if (!["accepted", "autoaccepted"].includes(acceptanceStatus)) {
      return { eligible: false, reason: "Delivery acceptance pending" };
    }
    if (booking.deliveryDisputeStatus === "open") {
      return { eligible: false, reason: "Delivery dispute is unresolved" };
    }
    const collection = collectedPayments(
      ledgerSnap,
      bookingId,
      booking.customerId,
      booking.tailorId,
    );
    if (collection.invalid) return { eligible: false, reason: collection.invalid };
    let advancePaise = 0;
    let balancePaise = 0;
    for (const payment of collection.payments) {
      if (payment.paymentType === "advance") advancePaise += payment.amountPaise;
      else balancePaise += payment.amountPaise;
    }
    const totalCollectedPaise = advancePaise + balancePaise;
    const orderAmount = Number(booking.totalQuotationAmount ?? booking.totalAmount);
    const totalOrderAmountPaise = Math.round(orderAmount * 100);
    if (!Number.isFinite(orderAmount)
      || Math.abs(orderAmount * 100 - totalOrderAmountPaise) > 0.001
      || !Number.isSafeInteger(totalOrderAmountPaise)
      || totalOrderAmountPaise <= 0) {
      return { eligible: false, reason: "Booking amount is unavailable" };
    }
    if (!Number.isSafeInteger(totalCollectedPaise) || totalCollectedPaise !== totalOrderAmountPaise) {
      return {
        eligible: false,
        reason: totalCollectedPaise < totalOrderAmountPaise
          ? "Customer balance is unpaid"
          : "Captured payments exceed the booking amount",
        remainingBalancePaise: Math.max(0, totalOrderAmountPaise - totalCollectedPaise),
      };
    }

    const chargeFields = [
      ["stitchingCharges", "stitchingChargesPaise"],
      ["designCharges", "designChargesPaise"],
      ["fabricCharges", "fabricChargesPaise"],
      ["deliveryCharges", "deliveryChargesPaise"],
    ];
    const chargeAmounts = Object.fromEntries(chargeFields.map(([source, target]) => {
      const amount = Number(booking[source]);
      return [target, Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null];
    }));
    const hasCompleteChargeBreakdown = Object.values(chargeAmounts).every(
      (amount) => Number.isSafeInteger(amount),
    );
    if (hasCompleteChargeBreakdown
      && Object.values(chargeAmounts).reduce((sum, amount) => sum + amount, 0)
        !== totalOrderAmountPaise) {
      return {
        eligible: false,
        reason: "Booking charge breakdown does not match the quotation",
      };
    }

    if (!booking.tailorId || !booking.customerId) {
      throw new Error("Booking identity is incomplete");
    }

    const commissionPercent = Number(
      commissionSettingSnap.exists
        ? commissionSettingSnap.data().percent
        : DEFAULT_COMMISSION_PERCENT,
    );
    if (!Number.isFinite(commissionPercent) || commissionPercent < 0 || commissionPercent > 100) {
      return { eligible: false, reason: "Configured commission percentage is invalid" };
    }
    const commissionPaise = Math.round(totalCollectedPaise * commissionPercent / 100);
    const tailorPayablePaise = totalCollectedPaise - commissionPaise;

    if (existingSettlement.exists) {
      return {
        eligible: true,
        alreadyExists: true,
        settlementId: settlementRef.id,
      };
    }

    transaction.create(settlementRef, {
      bookingId,
      customerId: booking.customerId,
      tailorId: booking.tailorId,

      totalCollectedPaise,
      advanceCollectedPaise: advancePaise,
      balanceCollectedPaise: balancePaise,

      ...chargeAmounts,
      commissionableAmountPaise: totalCollectedPaise,
      commissionPercent,
      commissionPaise,
      tailorPayablePaise,
      totalOrderAmountPaise,
      deliveryAcceptanceType: acceptanceStatus === "autoaccepted"
        ? "automatic"
        : booking.deliveryAcceptedBy === "admin_resolution" ? "admin_resolution" : "manual",
      deliveryAcceptedAt: booking.customerAcceptedAt || booking.autoAcceptedAt || null,

      payoutStatus: "pending_admin_approval",
      payoutMethod: null,
      payoutReference: null,
      payoutDate: null,
      payoutApprovedBy: null,
      payoutApprovedAt: null,
      payoutTransactionId: null,

      createdAt: new Date(),
      updatedAt: new Date(),
    });

    return {
      eligible: true,
      settlementId: settlementRef.id,
      totalCollectedPaise,
      commissionPaise,
      tailorPayablePaise,
      payoutStatus: "pending_admin_approval",
    };
  });
}

async function approveSettlement(db, settlementId, adminUid) {
  if (!adminUid) throw new Error("Admin authentication required");
  const settlementRef = db.collection(SETTLEMENTS_COLLECTION).doc(settlementId);
  const historyRef = settlementRef.collection("payoutHistory").doc();
  const auditRef = db.collection("auditLogs").doc();

  return db.runTransaction(async (transaction) => {
    const settlementSnapshot = await transaction.get(settlementRef);
    if (!settlementSnapshot.exists) throw new Error("Settlement not found");
    const settlement = settlementSnapshot.data();
    if (settlement.payoutStatus === "approved_pending_provider") {
      return { approved: true, alreadyApproved: true, settlementId };
    }
    if (!["pending_admin_approval", "eligible"].includes(settlement.payoutStatus)) {
      throw new Error("Settlement is not awaiting admin approval");
    }

    const bookingRef = db.collection(BOOKINGS_COLLECTION).doc(settlement.bookingId || settlementId);
    const ledgerQuery = db.collection(PAYMENTS_COLLECTION).where("bookingId", "==", settlement.bookingId || settlementId);
    const bankRef = db.collection("tailorPayoutProfiles").doc(settlement.tailorId);
    const [bookingSnapshot, ledgerSnapshot, bankSnapshot] = await Promise.all([
      transaction.get(bookingRef),
      transaction.get(ledgerQuery),
      transaction.get(bankRef),
    ]);
    if (!bookingSnapshot.exists) throw new Error("Booking not found");
    const booking = bookingSnapshot.data();
    const isDelivered = [
      booking.deliveryStatus,
      booking.status,
      booking.orderStatus,
      booking.stage,
    ].some((value) => ["delivered", "completed"].includes(normalizeStatus(value)));
    const acceptanceStatus = normalizeStatus(
      booking.deliveryAcceptanceStatus || booking.acceptanceStatus,
    );
    if (!isDelivered
      || !["accepted", "autoaccepted"].includes(acceptanceStatus)
      || booking.deliveryDisputeStatus === "open") {
      throw new Error("Customer acceptance is missing or the delivery is disputed");
    }
    if (booking.customerId !== settlement.customerId || booking.tailorId !== settlement.tailorId) {
      throw new Error("Settlement identity does not match the booking");
    }
    if (!bankSnapshot.exists || bankSnapshot.data().verificationStatus !== "verified") {
      throw new Error("Tailor bank details must be verified before payout approval");
    }

    const collection = collectedPayments(
      ledgerSnapshot,
      settlement.bookingId || settlementId,
      settlement.customerId,
      settlement.tailorId,
    );
    if (collection.invalid) throw new Error(collection.invalid);
    const totalCollectedPaise = collection.payments.reduce(
      (sum, payment) => sum + payment.amountPaise,
      0,
    );
    const orderAmount = Number(booking.totalQuotationAmount ?? booking.totalAmount);
    const totalOrderAmountPaise = Math.round(orderAmount * 100);
    if (!Number.isFinite(orderAmount)
      || Math.abs(orderAmount * 100 - totalOrderAmountPaise) > 0.001
      || !Number.isSafeInteger(totalOrderAmountPaise)
      || totalCollectedPaise !== totalOrderAmountPaise
      || settlement.totalCollectedPaise !== totalCollectedPaise
      || settlement.totalOrderAmountPaise !== totalOrderAmountPaise
      || !Number.isFinite(settlement.commissionPercent)
      || settlement.commissionPercent < 0
      || settlement.commissionPercent > 100
      || settlement.commissionableAmountPaise !== totalCollectedPaise
      || settlement.commissionPaise !== Math.round(totalCollectedPaise * settlement.commissionPercent / 100)
      || settlement.tailorPayablePaise !== totalCollectedPaise - settlement.commissionPaise) {
      throw new Error("Customer balance or settlement breakdown does not match captured payments");
    }

    const approvedAt = new Date();
    transaction.update(settlementRef, {
      payoutStatus: "approved_pending_provider",
      payoutApprovedBy: adminUid,
      payoutApprovedAt: approvedAt,
      payoutTransactionId: null,
      updatedAt: approvedAt,
    });
    transaction.create(historyRef, {
      action: "approved_pending_provider",
      adminUid,
      amountPaise: settlement.tailorPayablePaise,
      commissionPaise: settlement.commissionPaise,
      createdAt: approvedAt,
    });
    transaction.create(auditRef, {
      action: "tailor_payout_approved_pending_provider",
      adminUid,
      bookingId: settlement.bookingId || settlementId,
      settlementId,
      amountPaise: settlement.tailorPayablePaise,
      payoutStatus: "approved_pending_provider",
      createdAt: approvedAt,
    });
    return {
      approved: true,
      released: false,
      providerConfigured: false,
      payoutStatus: "approved_pending_provider",
      settlementId,
      payoutAmountPaise: settlement.tailorPayablePaise,
    };
  });
}

async function recordSettlementPayout(db, settlementId, adminUid, payout) {
  if (!adminUid) throw new Error("Admin authentication required");
  const settlementRef = db.collection(SETTLEMENTS_COLLECTION).doc(settlementId);
  const referenceHash = crypto.createHash("sha256")
    .update(`${settlementId}:${payout.reference}`)
    .digest("hex");
  const historyRef = settlementRef.collection("payoutHistory").doc(referenceHash);
  const auditRef = db.collection("auditLogs").doc(`payout_${referenceHash}`);

  return db.runTransaction(async (transaction) => {
    const settlementSnapshot = await transaction.get(settlementRef);
    if (!settlementSnapshot.exists) throw new Error("Settlement not found");
    const settlement = settlementSnapshot.data();
    if (settlement.payoutStatus === "paid") {
      if (settlement.payoutReference === payout.reference
        && settlement.paidAmountPaise === payout.amountPaise
        && settlement.payoutDate?.toDate?.().toISOString().slice(0, 10) === payout.transferDate) {
        return { recorded: true, alreadyRecorded: true, settlementId };
      }
      throw new Error("A different payout has already been recorded");
    }
    if (settlement.payoutStatus !== "approved_pending_provider") {
      throw new Error("Settlement must be approved before recording a payout");
    }
    if (!Number.isSafeInteger(payout.amountPaise)
      || payout.amountPaise <= 0
      || payout.amountPaise !== settlement.tailorPayablePaise) {
      throw new Error("Payout amount does not match the approved tailor payable");
    }

    const bankRef = db.collection("tailorPayoutProfiles").doc(settlement.tailorId);
    const bankSnapshot = await transaction.get(bankRef);
    if (!bankSnapshot.exists || bankSnapshot.data().verificationStatus !== "verified") {
      throw new Error("Tailor bank details must be verified before recording a payout");
    }

    const transferDate = new Date(`${payout.transferDate}T00:00:00.000Z`);
    const recordedAt = new Date();
    transaction.update(settlementRef, {
      payoutStatus: "paid",
      payoutReference: payout.reference,
      payoutDate: transferDate,
      paidAmountPaise: payout.amountPaise,
      payoutRecordedBy: adminUid,
      payoutRecordedAt: recordedAt,
      updatedAt: recordedAt,
    });
    transaction.create(historyRef, {
      action: "payout_recorded",
      reference: payout.reference,
      amountPaise: payout.amountPaise,
      transferDate: payout.transferDate,
      adminUid,
      createdAt: recordedAt,
    });
    transaction.create(auditRef, {
      action: "tailor_payout_recorded",
      adminUid,
      settlementId,
      bookingId: settlement.bookingId || settlementId,
      reference: payout.reference,
      amountPaise: payout.amountPaise,
      transferDate: payout.transferDate,
      createdAt: recordedAt,
    });
    return {
      recorded: true,
      alreadyRecorded: false,
      settlementId,
      payoutStatus: "paid",
      amountPaise: payout.amountPaise,
    };
  });
}

module.exports = {
  createEligibleSettlement,
  approveSettlement,
  recordSettlementPayout,
};
