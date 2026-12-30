const crypto = require("node:crypto");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const {
  onDocumentCreated,
  onDocumentWritten,
} = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const { FieldValue, Timestamp } = require("firebase-admin/firestore");
const { isDeepStrictEqual } = require("node:util");

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const { createRoleAssistant } = require("./role-assistant");
const razorpayWebhookSecret = defineSecret("RAZORPAY_WEBHOOK_SECRET");
const successfulPaymentStatuses = new Set(["Advance Paid", "Paid"]);
const quotationCharges = [
  ["stitchingCharges", "Stitching charges"],
  ["designCharges", "Design charges"],
  ["fabricCharges", "Fabric charges"],
  ["deliveryCharges", "Delivery charges"]
];
const maxCharge = 1000000000;

exports.roleAssistant = createRoleAssistant(db);

exports.getTailorDeliveryCapacity = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in to check delivery availability.");
  }
  const { tailorId, deliveryDate } = request.data || {};
  if (typeof tailorId !== "string" || !tailorId || tailorId.includes("/")
    || typeof deliveryDate !== "string"
    || !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) {
    throw new HttpsError("invalid-argument", "A tailor and valid delivery date are required.");
  }
  const dateParts = deliveryDate.split("-").map(Number);
  const parsedDate = new Date(Date.UTC(dateParts[0], dateParts[1] - 1, dateParts[2]));
  if (parsedDate.toISOString().slice(0, 10) !== deliveryDate) {
    throw new HttpsError("invalid-argument", "The delivery date is invalid.");
  }
  const [customerSnapshot, tailorSnapshot, availabilitySnapshot] = await Promise.all([
    db.collection("users").doc(request.auth.uid).get(),
    db.collection("tailors").doc(tailorId).get(),
    db.collection("tailorAvailability").doc(tailorId).get(),
  ]);
  if (!customerSnapshot.exists
    || customerSnapshot.data().role !== "customer"
    || customerSnapshot.data().accountStatus !== "active") {
    throw new HttpsError("permission-denied", "An active customer account is required.");
  }
  if (!tailorSnapshot.exists || tailorSnapshot.data().verificationStatus !== "approved") {
    throw new HttpsError("not-found", "The approved tailor could not be found.");
  }
  const maximum = availabilitySnapshot.data()?.deliverySettings?.maxOrdersPerDate;
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 100) {
    return { configured: false, maximum: null, activeCount: 0, remaining: null };
  }
  const bookingSnapshot = await db.collection("bookings")
    .where("tailorId", "==", tailorId)
    .get();
  const terminalStatuses = new Set(["Completed", "Delivered", "Cancelled", "Rejected"]);
  const activeCount = bookingSnapshot.docs.filter((bookingDocument) => {
    const booking = bookingDocument.data();
    return !terminalStatuses.has(booking.status)
      && (booking.expectedDeliveryDate === deliveryDate || booking.deliveryDate === deliveryDate);
  }).length;
  return {
    configured: true,
    maximum,
    activeCount,
    remaining: Math.max(0, maximum - activeCount),
  };
});

function notificationDocumentId(key, recipientUid) {
  return crypto.createHash("sha256")
    .update(`${key}:${recipientUid}`)
    .digest("hex");
}

function quotationNotificationKey(bookingId, submissionId) {
  return `quotation-sent:${bookingId}:${submissionId}`;
}

async function createActivityNotification({
  key,
  recipientUid,
  title,
  message,
  type,
  url,
  bookingId,
  conversationId,
}) {
  if (typeof recipientUid !== "string" || !recipientUid || recipientUid.includes("/")) return;
  const ref = db.collection("notifications").doc(notificationDocumentId(key, recipientUid));
  const notification = {
    userId: recipientUid,
    recipientId: recipientUid,
    title,
    message,
    type,
    url,
    read: false,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    ...(bookingId ? { bookingId } : {}),
    ...(conversationId ? { conversationId } : {}),
  };
  try {
    await ref.create(notification);
  } catch (error) {
    if (error.code === 6 || error.code === "already-exists") return;
    throw error;
  }
}

async function trustedAdminUids() {
  const adminProfiles = await db.collection("users").where("role", "==", "admin").get();
  const admins = await Promise.all(adminProfiles.docs.map(async (adminDoc) => {
    let user;
    try {
      user = await admin.auth().getUser(adminDoc.id);
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
      console.warn(JSON.stringify({
        event: "admin_notification_skipped",
        reason: "admin_auth_user_not_found",
      }));
      return null;
    }
    return user.customClaims?.admin === true && user.customClaims?.role === "admin"
      ? adminDoc.id
      : null;
  }));
  return admins.filter(Boolean);
}

async function createAdminActivityNotifications(notification) {
  const adminUids = await trustedAdminUids();
  await Promise.all(adminUids.map((recipientUid) => createActivityNotification({
    ...notification,
    recipientUid,
  })));
}

function hasChangedFields(before, after, fields) {
  return fields.some((field) => !isDeepStrictEqual(before[field], after[field]));
}

function bookingNotificationType(status) {
  if (["Ready for Delivery", "Ready for Pickup"].includes(status)) return "delivery_update";
  if (["Delivered", "Completed"].includes(status)) return "delivery_update";
  return "booking_update";
}

function paymentFailed(data) {
  return [data.status, data.paymentStatus]
    .some((status) => ["failed", "failure"].includes(String(status || "").toLowerCase()));
}

function amountToPaise(value) {
  const amount = Number(value);
  const amountPaise = Math.round(amount * 100);
  return Number.isFinite(amount)
    && Math.abs(amount * 100 - amountPaise) <= 0.001
    && Number.isSafeInteger(amountPaise)
    ? amountPaise
    : null;
}

function bookingAdvancePaise(booking) {
  const paidAdvance = amountToPaise(booking.advancePaidAmount);
  return paidAdvance !== null && paidAdvance > 0
    ? paidAdvance
    : amountToPaise(booking.advanceAmount);
}

function paymentTypeForWebhook(attempt, attemptId, booking, amountPaise) {
  const configuredType = String(attempt.paymentType || "").trim().toLowerCase();
  if (configuredType === "advance" || configuredType === "balance") {
    return configuredType;
  }
  if (configuredType) return null;

  const totalPaise = amountToPaise(booking.totalQuotationAmount ?? booking.totalAmount);
  const advancePaise = bookingAdvancePaise(booking);
  if (totalPaise === null || advancePaise === null || advancePaise <= 0 || advancePaise >= totalPaise) {
    return null;
  }
  const isAdvance = amountPaise === advancePaise;
  const isBalance = amountPaise === totalPaise - advancePaise;
  if (isAdvance !== isBalance) return isAdvance ? "advance" : "balance";
  if (attemptId.startsWith("razorpay_balance_") && isBalance) return "balance";
  if (attempt.quotationId && isAdvance) return "advance";
  return null;
}

function capturedLedgerData(booking, attempt, payment, paymentType, commissionPercent, now) {
  const commissionAmountPaise = Math.round(payment.amount * commissionPercent / 100);
  return {
    bookingId: attempt.bookingId,
    customerUid: booking.customerId,
    tailorUid: booking.tailorId,
    razorpayPaymentId: payment.id,
    paymentType,
    amountPaise: payment.amount,
    capturedAmountPaise: payment.amount,
    commissionPercentage: commissionPercent,
    commissionAmountPaise,
    tailorSharePaise: payment.amount - commissionAmountPaise,
    paymentStatus: "captured",
    capturedAt: Number.isSafeInteger(payment.created_at)
      ? new Date(payment.created_at * 1000)
      : now,
    createdAt: now,
    updatedAt: now,
  };
}

async function createSettlementFromBooking(db, bookingId) {
  const bookingRef = db.collection("bookings").doc(bookingId);
  const settlementRef = db.collection("tailorSettlements").doc(bookingId);

  await db.runTransaction(async (transaction) => {
    const [bookingSnapshot, settlementSnapshot, ledgerSnapshot, commissionSettingSnapshot] = await Promise.all([
      transaction.get(bookingRef),
      transaction.get(settlementRef),
      transaction.get(db.collection("paymentLedger").where("bookingId", "==", bookingId)),
      transaction.get(db.collection("platformSettings").doc("commission")),
    ]);
    if (!bookingSnapshot.exists || settlementSnapshot.exists) return;

    const booking = bookingSnapshot.data();
    const normalizeStatus = (value) => String(value || "")
      .trim().toLowerCase().replace(/[\s_-]/g, "");
    const statusValues = [
      booking.deliveryStatus,
      booking.status,
      booking.orderStatus,
      booking.stage,
    ];
    if (!statusValues.some((value) =>
      ["completed", "delivered"].includes(normalizeStatus(value)))) return;
    const acceptanceStatus = normalizeStatus(
      booking.deliveryAcceptanceStatus || booking.acceptanceStatus,
    );
    if (!["accepted", "autoaccepted"].includes(acceptanceStatus)
      || booking.deliveryDisputeStatus === "open") return;
    if (typeof booking.customerId !== "string" || typeof booking.tailorId !== "string") return;

    const seenPaymentIds = new Map();
    let advancePaise = 0;
    let balancePaise = 0;
    for (const paymentDoc of ledgerSnapshot.docs) {
      const payment = paymentDoc.data();
      if (payment.paymentStatus !== "captured"
        || !["advance", "balance"].includes(payment.paymentType)) continue;
      if (payment.bookingId !== bookingId
        || (payment.customerUid && payment.customerUid !== booking.customerId)
        || (payment.tailorUid && payment.tailorUid !== booking.tailorId)) return;
      if (payment.capturedAmountPaise !== undefined
        && payment.amountPaise !== undefined
        && payment.capturedAmountPaise !== payment.amountPaise) return;
      const amountPaise = payment.capturedAmountPaise ?? payment.amountPaise;
      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) return;
      const paymentId = payment.razorpayPaymentId || payment.paymentId || paymentDoc.id;
      const duplicate = seenPaymentIds.get(paymentId);
      if (duplicate) {
        if (duplicate.paymentType !== payment.paymentType
          || duplicate.amountPaise !== amountPaise) return;
        continue;
      }
      seenPaymentIds.set(paymentId, { paymentType: payment.paymentType, amountPaise });
      if (payment.paymentType === "advance") advancePaise += amountPaise;
      else balancePaise += amountPaise;
    }

    const totalCollectedPaise = advancePaise + balancePaise;
    const totalOrderAmount = Number(booking.totalQuotationAmount ?? booking.totalAmount);
    const totalOrderAmountPaise = Math.round(totalOrderAmount * 100);
    if (!Number.isFinite(totalOrderAmount)
      || Math.abs(totalOrderAmount * 100 - totalOrderAmountPaise) > 0.001) return;
    if (!Number.isSafeInteger(totalOrderAmountPaise)
      || totalOrderAmountPaise <= 0
      || !Number.isSafeInteger(totalCollectedPaise)
      || totalCollectedPaise !== totalOrderAmountPaise) return;

    const chargeFields = [
      ["stitchingCharges", "stitchingChargesPaise"],
      ["designCharges", "designChargesPaise"],
      ["fabricCharges", "fabricChargesPaise"],
      ["deliveryCharges", "deliveryChargesPaise"],
    ];
    const charges = Object.fromEntries(chargeFields.map(([source, target]) => {
      const amount = Number(booking[source]);
      return [target, Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null];
    }));
    const completeChargeBreakdown = Object.values(charges).every(
      (amount) => Number.isSafeInteger(amount),
    );
    if (completeChargeBreakdown
      && Object.values(charges).reduce((sum, amount) => sum + amount, 0) !== totalOrderAmountPaise) return;

    const commissionPercent = Number(
      commissionSettingSnapshot.exists
        ? commissionSettingSnapshot.data().percent
        : 10,
    );
    if (!Number.isFinite(commissionPercent) || commissionPercent < 0 || commissionPercent > 100) return;
    const commissionPaise = Math.round(totalCollectedPaise * commissionPercent / 100);
    const tailorPayablePaise = totalCollectedPaise - commissionPaise;

    transaction.create(settlementRef, {
      bookingId,
      customerId: booking.customerId,
      tailorId: booking.tailorId,
      totalOrderAmountPaise,
      advanceCollectedPaise: advancePaise,
      balanceCollectedPaise: balancePaise,
      totalCollectedPaise,
      ...charges,
      commissionableAmountPaise: totalCollectedPaise,
      commissionPercent,
      commissionPaise,
      tailorPayablePaise,
      deliveryAcceptanceType: acceptanceStatus === "autoaccepted"
        ? "automatic"
        : booking.deliveryAcceptedBy === "admin_resolution" ? "admin_resolution" : "manual",
      deliveryAcceptedAt: booking.customerAcceptedAt || booking.autoAcceptedAt || null,
      payoutStatus: "pending_admin_approval",
      payoutReference: null,
      payoutDate: null,
      payoutApprovedBy: null,
      payoutApprovedAt: null,
      payoutTransactionId: null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

exports.createSettlementOnBookingWrite = onDocumentWritten(
  "bookings/{bookingId}",
  async (event) => createSettlementFromBooking(db, event.params.bookingId),
);

exports.createSettlementOnPaymentLedgerWrite = onDocumentWritten(
  "paymentLedger/{paymentId}",
  async (event) => {
    const bookingId = event.data?.after?.data()?.bookingId;
    if (typeof bookingId === "string" && bookingId) {
      await createSettlementFromBooking(db, bookingId);
    }
  },
);

exports.createBookingActivityNotifications = onDocumentWritten(
  { document: "bookings/{bookingId}", retry: true },
  async (event) => {
    const afterSnapshot = event.data?.after;
    if (!afterSnapshot?.exists) return;
    const booking = afterSnapshot.data();
    const beforeSnapshot = event.data?.before;
    const previous = beforeSnapshot?.exists ? beforeSnapshot.data() : null;
    const bookingId = event.params.bookingId;
    if (!booking.customerId || !booking.tailorId) return;

    if (!previous) {
      if (booking.status !== "Booking Received") return;
      const tailorNotification = db.collection("notifications").doc(`booking_${bookingId}`);
      const tailorNotificationSnapshot = await tailorNotification.get();
      await Promise.all([
        tailorNotificationSnapshot.exists
          ? Promise.resolve()
          : createActivityNotification({
            key: `booking-created:${bookingId}:${event.id}`,
            recipientUid: booking.tailorId,
            title: "New booking request",
            message: "A customer has submitted a booking request.",
            type: "booking_created",
            url: "/tailor/booking-requests.html",
            bookingId,
          }),
        createAdminActivityNotifications({
          key: `admin-booking-created:${bookingId}`,
          title: "New booking request",
          message: "A new booking request is available for review.",
          type: "booking_created",
          url: `/admin/bookings.html?bookingId=${encodeURIComponent(bookingId)}`,
          bookingId,
        }),
      ]);
      return;
    }

    if (previous.deliveryDisputeStatus !== "resolved"
      && booking.deliveryDisputeStatus === "resolved") {
      await createActivityNotification({
        key: `delivery-dispute-resolution:${bookingId}:${event.id}`,
        recipientUid: booking.customerId,
        title: "Delivery issue reviewed",
        message: "An admin has reviewed the delivery issue for your order.",
        type: "delivery_dispute_resolved",
        url: `/customer/booking-details.html?id=${encodeURIComponent(bookingId)}`,
        bookingId,
      });
    }

    const acceptanceStatus = booking.deliveryAcceptanceStatus || booking.acceptanceStatus;
    const previousAcceptanceStatus = previous.deliveryAcceptanceStatus || previous.acceptanceStatus;
    if (acceptanceStatus !== previousAcceptanceStatus) {
      const normalizedAcceptance = String(acceptanceStatus || "").toLowerCase().replace(/[\s_-]/g, "");
      const confirmed = ["accepted", "autoaccepted"].includes(normalizedAcceptance);
      const disputed = normalizedAcceptance === "disputed";
      if (confirmed || disputed) {
        await createActivityNotification({
          key: `delivery-acceptance:${bookingId}:${event.id}`,
          recipientUid: booking.tailorId,
          title: confirmed ? "Delivery confirmed" : "Delivery issue reported",
          message: confirmed
            ? `The customer confirmed delivery for booking ${bookingId}.`
            : `The customer reported a delivery issue for booking ${bookingId}.`,
          type: "delivery_update",
          url: `/tailor/order-details.html?id=${encodeURIComponent(bookingId)}`,
          bookingId,
        });
        return;
      }
    }

    if (booking.quotationStatus === "Sent"
      && previous.quotationStatus !== "Sent") {
      const submissionId = typeof booking.quotationSubmissionId === "string"
        && booking.quotationSubmissionId
        ? booking.quotationSubmissionId
        : event.id;
      await createActivityNotification({
        key: quotationNotificationKey(bookingId, submissionId),
        recipientUid: booking.customerId,
        title: "New quotation ready",
        message: "Your tailor sent a quotation for your booking.",
        type: "quotation_sent",
        url: `/customer/booking-details.html?id=${encodeURIComponent(bookingId)}`,
        bookingId,
      });
      return;
    }

    if (previous.quotationStatus !== booking.quotationStatus
        && ["Accepted", "Rejected", "Changes Requested"].includes(booking.quotationStatus)) {
      const outcome = booking.quotationStatus === "Accepted"
        ? "Quotation accepted"
        : booking.quotationStatus === "Rejected"
          ? "Quotation declined"
          : "Quotation changes requested";
      await createActivityNotification({
        key: `quotation-response:${bookingId}:${event.id}`,
        recipientUid: booking.tailorId,
        title: outcome,
        message: `The customer ${outcome.toLowerCase()} for booking ${bookingId}.`,
        type: "quotation_response",
        url: `/tailor/quotations.html?bookingId=${encodeURIComponent(bookingId)}`,
        bookingId,
      });
      return;
    }

    const statusChanged = previous.status !== booking.status;
    const stageChanged = previous.stage !== booking.stage;
    if (!statusChanged && !stageChanged) return;
    const deliveryStatuses = ["Ready for Delivery", "Ready for Pickup", "Delivered", "Completed"];
    const status = [booking.status, booking.stage].find((value) => deliveryStatuses.includes(value))
      || (statusChanged ? booking.status : booking.stage);
    if (!status || status === "Quotation Sent") return;

    const notifyTailor = ["Cancelled", "Completed"].includes(status);
    const type = bookingNotificationType(status);
    const deliveryMilestone = ["Ready for Delivery", "Ready for Pickup"].includes(status)
      ? "ready"
      : ["Delivered", "Completed"].includes(status) ? "delivered" : null;
    if (status === "Completed") {
      const key = `delivery:${bookingId}:delivered`;
      await Promise.all([
        createActivityNotification({
          key,
          recipientUid: booking.customerId,
          title: "Order completed",
          message: `Your order for booking ${bookingId} has been completed.`,
          type: "delivery_update",
          url: `/customer/booking-details.html?id=${encodeURIComponent(bookingId)}`,
          bookingId,
        }),
        createActivityNotification({
          key,
          recipientUid: booking.tailorId,
          title: "Order completed",
          message: `The order for booking ${bookingId} has been completed.`,
          type: "delivery_update",
          url: `/tailor/order-details.html?id=${encodeURIComponent(bookingId)}`,
          bookingId,
        }),
      ]);
      return;
    }
    const title = status === "Cancelled" ? "Booking cancelled"
      : status === "Rejected" ? "Booking declined"
          : status === "Accepted" ? "Booking accepted"
            : status === "Ready for Pickup" || status === "Ready for Delivery" ? "Order ready"
              : status === "Delivered" ? "Order delivered"
                : "Booking updated";
    await createActivityNotification({
      key: deliveryMilestone
        ? `delivery:${bookingId}:${deliveryMilestone}`
        : `booking-status:${bookingId}:${event.id}`,
      recipientUid: notifyTailor ? booking.tailorId : booking.customerId,
      title,
      message: deliveryMilestone === "ready"
        ? `Your order for booking ${bookingId} is ready for pickup or delivery.`
        : deliveryMilestone === "delivered"
          ? `Your order for booking ${bookingId} has been delivered.`
          : `Booking ${bookingId} was updated to ${status}.`,
      type,
      url: notifyTailor
        ? `/tailor/order-details.html?id=${encodeURIComponent(bookingId)}`
        : `/customer/booking-details.html?id=${encodeURIComponent(bookingId)}`,
      bookingId,
    });
  },
);

exports.createCapturedPaymentNotifications = onDocumentWritten(
  { document: "paymentLedger/{paymentId}", retry: true },
  async (event) => {
    const payment = event.data?.after?.data();
    if (!payment || payment.paymentStatus !== "captured") return;
    const previous = event.data?.before?.exists ? event.data.before.data() : null;
    if (previous?.paymentStatus === "captured") return;
    const amountPaise = payment.capturedAmountPaise ?? payment.amountPaise;
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      console.error(JSON.stringify({
        event: "captured_payment_notification_skipped",
        paymentId: event.params.paymentId,
        reason: "invalid_amount",
      }));
      return;
    }
    const bookingId = payment.bookingId;
    const amount = (amountPaise / 100).toFixed(2);
    const recipients = [
      { uid: payment.customerUid, role: "customer" },
      { uid: payment.tailorUid, role: "tailor" },
    ].filter((recipient, index, all) =>
      recipient.uid && all.findIndex((other) => other.uid === recipient.uid) === index);
    const paymentType = ["advance", "balance"].includes(
      String(payment.paymentType || "").toLowerCase(),
    )
      ? String(payment.paymentType).toLowerCase()
      : "booking";
    await Promise.all([
      ...recipients.map(({ uid, role }) => createActivityNotification({
        key: `captured-payment:${event.params.paymentId}`,
        recipientUid: uid,
        title: "Payment confirmed",
        message: `A ${payment.paymentType || "booking"} payment of INR ${amount} was confirmed${bookingId ? ` for booking ${bookingId}` : ""}.`,
        type: "payment_captured",
        url: role === "tailor"
          ? "/tailor/payment-details.html"
          : "/customer/payments.html",
        bookingId,
      })),
      createAdminActivityNotifications({
        key: `admin-payment-captured:${event.params.paymentId}`,
        title: "Customer payment captured",
        message: `A captured ${paymentType} payment${bookingId ? ` for booking ${bookingId}` : ""} is ready for review.`,
        type: "payment_captured",
        url: "/admin/payments.html",
        bookingId,
      }),
    ]);
  },
);

exports.createFailedPaymentNotifications = onDocumentWritten(
  { document: "payments/{paymentId}", retry: true },
  async (event) => {
    const payment = event.data?.after?.data();
    if (!payment || !paymentFailed(payment)) return;
    const previous = event.data?.before?.exists ? event.data.before.data() : null;
    if (previous && paymentFailed(previous)) return;
    if (!payment.customerId) return;
    await createActivityNotification({
      key: `failed-payment:${event.params.paymentId}:${event.id}`,
      recipientUid: payment.customerId,
      title: "Payment not completed",
      message: `The payment for booking ${payment.bookingId || "your order"} was not completed. Please review your payment status before trying again.`,
      type: "payment_failed",
      url: "/customer/payments.html",
      bookingId: payment.bookingId,
    });
  },
);

exports.createMessageNotifications = onDocumentCreated(
  { document: "conversations/{conversationId}/messages/{messageId}", retry: true },
  async (event) => {
    const message = event.data?.data();
    if (!message || !message.receiverId || message.receiverId === message.senderId) return;
    await createActivityNotification({
      key: `message:${event.params.conversationId}:${event.params.messageId}`,
      recipientUid: message.receiverId,
      title: "New message",
      message: "You have a new message in StitchHub.",
      type: "message",
      url: `/messages.html?conversationId=${encodeURIComponent(event.params.conversationId)}`,
      conversationId: event.params.conversationId,
      bookingId: message.bookingId,
    });
  },
);

exports.createTailorReviewNotifications = onDocumentCreated(
  { document: "reviews/{reviewId}", retry: true },
  async (event) => {
    const review = event.data?.data();
    if (!review?.tailorId || !review.customerId || review.tailorId === review.customerId) return;
    const tailor = await db.collection("users").doc(review.tailorId).get();
    if (!tailor.exists || tailor.data().role !== "tailor") return;
    await createActivityNotification({
      key: `tailor-review:${event.params.reviewId}`,
      recipientUid: review.tailorId,
      title: "New customer review",
      message: "A customer left a review for your work.",
      type: "review_received",
      url: "/tailor/reviews.html",
      bookingId: review.bookingId,
    });
  },
);

exports.createTailorVerificationNotifications = onDocumentWritten(
  { document: "tailorVerifications/{tailorId}", retry: true },
  async (event) => {
    const after = event.data?.after?.data();
    if (!after || !["approved", "rejected"].includes(after.verificationStatus)) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    if (before?.verificationStatus === after.verificationStatus) return;
    const approved = after.verificationStatus === "approved";
    await createActivityNotification({
      key: `tailor-verification:${event.params.tailorId}:${event.id}`,
      recipientUid: event.params.tailorId,
      title: approved ? "Tailor verification approved" : "Tailor verification update",
      message: approved
        ? "Your StitchHub tailor verification has been approved."
        : `Your StitchHub tailor verification was not approved.${after.rejectionReason ? ` Reason: ${after.rejectionReason}` : ""}`,
      type: "verification_update",
      url: "/tailor/verification.html",
    });
  },
);

exports.createBankVerificationNotifications = onDocumentWritten(
  { document: "tailorPayoutProfiles/{tailorId}", retry: true },
  async (event) => {
    const after = event.data?.after?.data();
    if (!after || !["verified", "rejected"].includes(after.verificationStatus)) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    if (before?.verificationStatus === after.verificationStatus) return;
    const approved = after.verificationStatus === "verified";
    await createActivityNotification({
      key: `bank-verification:${event.params.tailorId}:${event.id}`,
      recipientUid: event.params.tailorId,
      title: approved ? "Payout account verified" : "Payout account update",
      message: approved
        ? "Your tailor payout account has been verified."
        : "Your payout account verification was not approved. Review the bank details in your tailor portal and submit an update.",
      type: "verification_update",
      url: "/tailor/payment-details.html",
    });
  },
);

exports.createTailorVerificationAdminNotifications = onDocumentWritten(
  { document: "tailorVerifications/{tailorId}", retry: true },
  async (event) => {
    const after = event.data?.after?.data();
    if (!after || after.verificationStatus !== "pending") return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const submissionFields = [
      "personalDetails",
      "identityVerification",
      "businessDetails",
      "professionalDetails",
      "addressDetails",
    ];
    const resubmission = Boolean(before) && (
      before.verificationStatus !== "pending"
      || hasChangedFields(before, after, submissionFields)
    );
    if (before && !resubmission) return;
    const tailorId = event.params.tailorId;
    await createAdminActivityNotifications({
      key: `admin-tailor-verification:${tailorId}:${event.id}`,
      title: resubmission
        ? "Tailor verification documents resubmitted"
        : "New tailor verification application",
      message: resubmission
        ? "A tailor has resubmitted verification documents for review."
        : "A tailor submitted a new verification application for review.",
      type: resubmission
        ? "tailor_verification_resubmission"
        : "tailor_verification_application",
      url: `/admin/tailor-verification.html?tailorId=${encodeURIComponent(tailorId)}`,
    });
  },
);

exports.createSupportTicketAdminNotifications = onDocumentCreated(
  { document: "supportTickets/{ticketId}", retry: true },
  async (event) => {
    const ticket = event.data?.data();
    if (!ticket?.userId) return;
    const customer = await db.collection("users").doc(ticket.userId).get();
    if (!customer.exists || customer.data().role !== "customer") return;
    const category = String(ticket.category || ticket.type || "").toLowerCase();
    const complaint = category.includes("complaint");
    await createAdminActivityNotifications({
      key: `admin-support-ticket:${event.params.ticketId}`,
      title: complaint ? "New customer complaint" : "New customer support ticket",
      message: complaint
        ? "A customer submitted a complaint that needs review."
        : "A customer submitted a support request that needs review.",
      type: complaint ? "complaint_created" : "support_ticket_created",
      url: "/admin/complaints.html",
    });
  },
);

exports.createSupportTicketUpdateNotifications = onDocumentWritten(
  { document: "supportTickets/{ticketId}", retry: true },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!before || !after || !before.userId || before.userId !== after.userId) return;
    const statusChanged = before.status !== after.status;
    const adminReplied = typeof after.resolution === "string"
      && after.resolution.trim()
      && after.resolution !== before.resolution;
    if (!statusChanged && !adminReplied) return;

    const recipient = await db.collection("users").doc(before.userId).get();
    const role = recipient.exists ? recipient.data().role : null;
    if (!["customer", "tailor"].includes(role)) return;

    const category = String(before.category || before.type || "").toLowerCase();
    const complaint = category.includes("complaint");
    const subject = complaint ? "complaint" : "support ticket";
    const statusLabels = {
      open: "open",
      in_progress: "in progress",
      resolved: "resolved",
      closed: "closed",
    };
    const statusLabel = statusLabels[after.status] || "updated";
    const type = complaint
      ? statusChanged && adminReplied ? "complaint_updated"
        : statusChanged ? "complaint_status_updated" : "complaint_admin_reply"
      : statusChanged && adminReplied ? "support_ticket_updated"
        : statusChanged ? "support_ticket_status_updated" : "support_ticket_admin_reply";
    const title = complaint
      ? statusChanged && adminReplied ? "Complaint updated"
        : statusChanged ? "Complaint status updated" : "Admin replied to your complaint"
      : statusChanged && adminReplied ? "Support ticket updated"
        : statusChanged ? "Support ticket status updated" : "Admin replied to your support ticket";
    const message = statusChanged && adminReplied
      ? `Your ${subject} is now ${statusLabel}. An admin also replied.`
      : statusChanged
        ? `Your ${subject} status is now ${statusLabel}.`
        : `An admin replied to your ${subject}.`;

    await createActivityNotification({
      key: `support-ticket-update:${event.params.ticketId}:${event.id}`,
      recipientUid: before.userId,
      title,
      message,
      type,
      url: role === "tailor" ? "/tailor/notifications.html" : "/customer/support.html",
    });
  },
);

exports.createPayoutReviewAdminNotifications = onDocumentWritten(
  { document: "tailorSettlements/{settlementId}", retry: true },
  async (event) => {
    const after = event.data?.after?.data();
    const status = String(after?.payoutStatus || "").trim().toLowerCase();
    if (!after || !["eligible", "pending_admin_approval"].includes(status)) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const previousStatus = String(before?.payoutStatus || "").trim().toLowerCase();
    if (["eligible", "pending_admin_approval"].includes(previousStatus)) return;
    const settlementId = event.params.settlementId;
    await createAdminActivityNotifications({
      key: `admin-payout-review:${settlementId}`,
      title: "Payout ready for review",
      message: "A tailor payout settlement is ready for admin review.",
      type: "payout_review",
      url: "/admin/payouts.html",
      bookingId: after.bookingId || settlementId,
    });
  },
);

exports.createTailorPayoutStatusNotifications = onDocumentWritten(
  { document: "tailorSettlements/{settlementId}", retry: true },
  async (event) => {
    const after = event.data?.after?.data();
    if (!after || typeof after.tailorId !== "string" || !after.tailorId) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const status = String(after.payoutStatus || "").trim().toLowerCase().replace(/[\s_-]/g, "");
    const previousStatus = String(before?.payoutStatus || "").trim().toLowerCase()
      .replace(/[\s_-]/g, "");
    const events = {
      eligible: {
        title: "Settlement ready",
        message: "Your completed booking settlement is ready for payout review.",
        type: "payout_eligible",
      },
      pendingadminapproval: {
        title: "Settlement ready",
        message: "Your completed booking settlement is ready for payout review.",
        type: "payout_eligible",
      },
      approvedpendingprovider: {
        title: "Payout processing",
        message: "Your payout has been approved and is being processed.",
        type: "payout_processing",
      },
      processing: {
        title: "Payout processing",
        message: "Your payout is being processed.",
        type: "payout_processing",
      },
      paid: {
        title: "Payout completed",
        message: "Your payout was completed successfully.",
        type: "payout_paid",
      },
      successful: {
        title: "Payout completed",
        message: "Your payout was completed successfully.",
        type: "payout_paid",
      },
      succeeded: {
        title: "Payout completed",
        message: "Your payout was completed successfully.",
        type: "payout_paid",
      },
      failed: {
        title: "Payout could not be completed",
        message: "Your payout could not be completed. Contact StitchHub support for assistance.",
        type: "payout_failed",
      },
      failure: {
        title: "Payout could not be completed",
        message: "Your payout could not be completed. Contact StitchHub support for assistance.",
        type: "payout_failed",
      },
      rejected: {
        title: "Payout was not approved",
        message: "Your payout was not approved. Review your tailor portal for the next steps.",
        type: "payout_failed",
      },
      payoutfailed: {
        title: "Payout could not be completed",
        message: "Your payout could not be completed. Contact StitchHub support for assistance.",
        type: "payout_failed",
      },
      payoutrejected: {
        title: "Payout was not approved",
        message: "Your payout was not approved. Review your tailor portal for the next steps.",
        type: "payout_failed",
      },
    };
    const payoutEvent = Object.prototype.hasOwnProperty.call(events, status)
      ? events[status]
      : null;
    const previousPayoutEvent = Object.prototype.hasOwnProperty.call(events, previousStatus)
      ? events[previousStatus]
      : null;
    if (!payoutEvent || payoutEvent.type === previousPayoutEvent?.type) return;
    const settlementId = event.params.settlementId;
    await createActivityNotification({
      key: `tailor-payout:${settlementId}:${event.id}`,
      recipientUid: after.tailorId,
      ...payoutEvent,
      url: `/tailor/payout-details.html?id=${encodeURIComponent(settlementId)}`,
      bookingId: after.bookingId || settlementId,
    });
  },
);

exports.createBankVerificationRequestAdminNotifications = onDocumentWritten(
  { document: "tailorPayoutProfiles/{tailorId}", retry: true },
  async (event) => {
    const after = event.data?.after?.data();
    if (!after || after.verificationStatus !== "pending") return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const submissionFields = [
      "accountHolderName",
      "bankName",
      "ifsc",
      "accountNumberEncrypted",
      "accountNumberLast4",
      "submittedAt",
    ];
    if (before && before.verificationStatus === "pending"
      && !hasChangedFields(before, after, submissionFields)) return;
    const tailorId = event.params.tailorId;
    await createAdminActivityNotifications({
      key: `admin-bank-verification:${tailorId}:${event.id}`,
      title: "Bank account verification requested",
      message: "A tailor submitted payout account details for verification.",
      type: "bank_verification_requested",
      url: "/admin/tailors.html#bank-account-verification",
    });
  },
);

exports.createDeliveryNotifications = onDocumentWritten(
  { document: "fabricTracking/{trackingId}", retry: true },
  async (event) => {
    const after = event.data?.after?.data();
    if (!after || !after.customerId) return;
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const previousDeliveryStatus = before?.deliveryStatus || before?.status;
    const deliveryStatus = after.deliveryStatus || after.status;
    if (previousDeliveryStatus === deliveryStatus) return;
    const normalized = String(deliveryStatus || "").toLowerCase();
    const ready = normalized === "ready" || normalized === "ready for delivery"
      || normalized === "ready for pickup";
    const delivered = normalized === "delivered";
    if (!ready && !delivered) return;
    const bookingId = after.bookingId;
    const label = delivered ? "delivered" : "ready for pickup or delivery";
    await createActivityNotification({
      key: `delivery:${bookingId || event.params.trackingId}:${delivered ? "delivered" : "ready"}`,
      recipientUid: after.customerId,
      title: delivered ? "Order delivered" : "Order ready",
      message: bookingId
        ? `Your order for booking ${bookingId} is ${label}.`
        : `Your order is ${label}.`,
      type: "delivery_update",
      url: bookingId
        ? `/customer/booking-details.html?id=${encodeURIComponent(bookingId)}`
        : "/customer/bookings.html",
      bookingId,
    });
  },
);

function invalidRegistrationToken(error) {
  return [
    "messaging/invalid-registration-token",
    "messaging/registration-token-not-registered",
  ].includes(error?.code);
}

function adminNotificationPushUrl(notification) {
  const type = String(notification.type || "").toLowerCase();
  const bookingId = typeof notification.bookingId === "string" ? notification.bookingId : "";
  if (type.includes("delivery") || type.includes("payout")) return "/admin/payouts.html";
  if (type.includes("payment")) return "/admin/payments.html";
  if (type.includes("bank_verification")) return "/admin/tailors.html#bank-account-verification";
  if (type.includes("verification")) {
    return typeof notification.url === "string" && notification.url.startsWith("/admin/")
      ? notification.url
      : "/admin/tailor-verification.html";
  }
  if (type.includes("quotation")) return "/admin/quotations.html";
  if (type.includes("booking") || bookingId) {
    return bookingId
      ? `/admin/bookings.html?bookingId=${encodeURIComponent(bookingId)}`
      : "/admin/bookings.html";
  }
  if (typeof notification.url === "string" && notification.url.startsWith("/admin/")) {
    return notification.url;
  }
  return "/admin/notifications.html";
}

function notificationPushUrl(notification, recipientRole) {
  if (recipientRole === "admin") return adminNotificationPushUrl(notification);
  if (typeof notification.url === "string" && notification.url.startsWith("/")) {
    return notification.url;
  }
  if (notification.conversationId) {
    return `/messages.html?conversationId=${encodeURIComponent(notification.conversationId)}`;
  }
  if (recipientRole === "tailor") {
    if (String(notification.type || "").includes("verification")) return "/tailor/verification.html";
    if (notification.bookingId && String(notification.type || "").includes("payment")) {
      return "/tailor/payment-details.html";
    }
    if (notification.bookingId) {
      return `/tailor/order-details.html?id=${encodeURIComponent(notification.bookingId)}`;
    }
    return "/tailor/notifications.html";
  }
  if (recipientRole === "customer") {
    if (notification.bookingId && String(notification.type || "").includes("payment")) {
      return "/customer/payments.html";
    }
    if (notification.bookingId) {
      return `/customer/booking-details.html?id=${encodeURIComponent(notification.bookingId)}`;
    }
    return "/customer/notifications.html";
  }
  return "/";
}

exports.sendNotificationPush = onDocumentCreated(
  { document: "notifications/{notificationId}", retry: true },
  async (event) => {
    const notification = event.data?.data();
    const recipientUid = notification?.userId;
    if (typeof recipientUid !== "string" || !recipientUid) return;

    const deliveryRef = db.collection("notificationPushDeliveries").doc(event.params.notificationId);
    const claim = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(deliveryRef);
      const current = snapshot.exists ? snapshot.data() : {};
      if (current.status === "delivered" || current.status === "no_tokens") {
        return { claimed: false, deliveredTokenHashes: [] };
      }
      const leaseUntil = current.leaseUntil?.toMillis?.() || 0;
      if (current.status === "sending" && leaseUntil > Date.now()) {
        return { claimed: false, deliveredTokenHashes: [] };
      }
      transaction.set(deliveryRef, {
        status: "sending",
        leaseUntil: Timestamp.fromMillis(Date.now() + 120000),
        updatedAt: FieldValue.serverTimestamp(),
        deliveredTokenHashes: current.deliveredTokenHashes || [],
      }, { merge: true });
      return {
        claimed: true,
        deliveredTokenHashes: current.deliveredTokenHashes || [],
      };
    });
    if (!claim.claimed) return;

    try {
      const tokenSnapshot = await db.collection("fcmTokens")
        .where("userId", "==", recipientUid)
        .get();
      if (tokenSnapshot.empty) {
        await deliveryRef.set({
          status: "no_tokens",
          leaseUntil: null,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return;
      }

      const sentHashes = new Set(claim.deliveredTokenHashes);
      const remainingTokens = tokenSnapshot.docs
        .map((tokenDoc) => ({
          ref: tokenDoc.ref,
          token: tokenDoc.data().token || tokenDoc.id,
        }))
        .filter((entry) => !sentHashes.has(
          crypto.createHash("sha256").update(entry.token).digest("hex"),
        ));
      const title = String(notification.title || "StitchHub update").slice(0, 120);
      const body = String(notification.message || notification.description || "You have a new update.")
        .slice(0, 1000);
      const recipientProfile = await db.collection("users").doc(recipientUid).get();
      const recipientRole = recipientProfile.data()?.role;
      let transientFailures = 0;

      for (let offset = 0; offset < remainingTokens.length; offset += 500) {
        const chunk = remainingTokens.slice(offset, offset + 500);
        const response = await admin.messaging().sendEachForMulticast({
          tokens: chunk.map((entry) => entry.token),
          data: {
            notificationId: event.params.notificationId,
            title,
            body,
            type: String(notification.type || "update"),
            url: notificationPushUrl(notification, recipientRole),
          },
          webpush: { headers: { Urgency: "high" } },
        });
        const deliveredHashes = [];
        const invalidTokenRefs = [];
        response.responses.forEach((result, index) => {
          if (result.success) {
            deliveredHashes.push(crypto.createHash("sha256")
              .update(chunk[index].token).digest("hex"));
          } else if (invalidRegistrationToken(result.error)) {
            invalidTokenRefs.push(chunk[index].ref);
          } else {
            transientFailures += 1;
            console.error(JSON.stringify({
              event: "notification_push_delivery_failed",
              notificationId: event.params.notificationId,
              recipientUid,
              tokenId: chunk[index].ref.id,
              code: result.error?.code || "unknown",
            }));
          }
        });
        if (deliveredHashes.length) {
          await deliveryRef.set({
            deliveredTokenHashes: FieldValue.arrayUnion(...deliveredHashes),
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }
        if (invalidTokenRefs.length) {
          const batch = db.batch();
          invalidTokenRefs.forEach((ref) => batch.delete(ref));
          await batch.commit();
        }
      }

      if (transientFailures) {
        await deliveryRef.set({
          status: "retryable",
          leaseUntil: Timestamp.fromMillis(0),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        throw new Error(`${transientFailures} notification push delivery(s) failed and may be retried.`);
      }
      await deliveryRef.set({
        status: "delivered",
        leaseUntil: null,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch (error) {
      if (error.message?.includes("may be retried")) throw error;
      await deliveryRef.set({
        status: "retryable",
        leaseUntil: Timestamp.fromMillis(0),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      console.error(JSON.stringify({
        event: "notification_push_handler_failed",
        notificationId: event.params.notificationId,
        recipientUid,
        code: error.code || "unknown",
        message: error.message || "Unknown push delivery error.",
      }));
      throw error;
    }
  },
);

exports.autoAcceptDeliveredBookings = onSchedule(
  { schedule: "every 15 minutes", timeZone: "Asia/Kolkata" },
  async () => {
    const now = Timestamp.now();
    const adminProfiles = await db.collection("users").where("role", "==", "admin").get();
    const admins = await Promise.all(adminProfiles.docs.map(async (adminDoc) => {
      let user;
      try {
        user = await admin.auth().getUser(adminDoc.id);
      } catch (error) {
        if (error.code !== "auth/user-not-found") throw error;
        console.warn(JSON.stringify({
          event: "auto_accept_admin_notification_skipped",
          reason: "admin_auth_user_not_found",
        }));
        return null;
      }
      return user.customClaims?.admin === true && user.customClaims?.role === "admin"
        ? { userId: adminDoc.id }
        : null;
    }));
    const trustedAdmins = admins.filter(Boolean);
    let cursor = null;
    let processed = 0;
    let scanned = 0;
    while (true) {
      let query = db.collection("bookings")
        .where("deliveryAcceptanceStatus", "==", "awaiting_customer")
        .limit(100);
      if (cursor) query = query.startAfter(cursor);
      const snapshot = await query.get();
      if (snapshot.empty) break;
      for (const bookingDoc of snapshot.docs) {
        scanned += 1;
        const notificationRefs = trustedAdmins.map(({ userId }) => ({
          userId,
          ref: db.collection("notifications").doc(notificationDocumentId(
            `admin-payout-review:${bookingDoc.id}`,
            userId,
          )),
        }));
        const accepted = await db.runTransaction(async (transaction) => {
          const [current, ...existingNotifications] = await Promise.all([
            transaction.get(bookingDoc.ref),
            ...notificationRefs.map(({ ref }) => transaction.get(ref)),
          ]);
          if (!current.exists) return false;
          const booking = current.data();
          const deadline = booking.deliveryAcceptanceDeadline?.toDate?.();
          const bookingStatus = String(booking.status || booking.orderStatus || "")
            .trim().toLowerCase().replace(/[\s_-]/g, "");
          if (bookingStatus !== "delivered"
            || booking.deliveryAcceptanceStatus !== "awaiting_customer"
            || booking.deliveryDisputeStatus === "open"
            || !deadline
            || deadline.getTime() > now.toMillis()) return false;
          transaction.update(bookingDoc.ref, {
            deliveryAcceptanceStatus: "auto_accepted",
            autoAcceptedAt: FieldValue.serverTimestamp(),
            deliveryAcceptedBy: "scheduled_job",
            updatedAt: FieldValue.serverTimestamp(),
          });
          notificationRefs.forEach(({ userId, ref }, index) => {
            if (existingNotifications[index].exists) return;
            transaction.create(ref, {
              userId,
              recipientId: userId,
              bookingId: bookingDoc.id,
              type: "delivery_auto_accepted",
              title: "Delivery automatically confirmed",
              message: `The delivery confirmation window expired for booking ${bookingDoc.id}. Verify full collection before approving tailor payment.`,
              url: "/admin/payouts.html",
              read: false,
              createdAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            });
          });
          return true;
        });
        if (accepted) {
          processed += 1;
          await createSettlementFromBooking(db, bookingDoc.id);
        }
      }
      if (snapshot.size < 100) break;
      cursor = snapshot.docs[snapshot.docs.length - 1];
    }
    console.info(JSON.stringify({ event: "auto_accept_delivery_run", scanned, processed }));
  },
);

function isSuccessfulPaymentStatus(status) {
  return successfulPaymentStatuses.has(status);
}

function requireAuthenticatedUser(request) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in to continue.");
  }
  return request.auth.uid;
}

function validateQuotation(data) {
  const items = data.items;
  if (!items || typeof items !== "object" || Array.isArray(items)) {
    throw new HttpsError("invalid-argument", "Enter all quotation charges.");
  }
  const allowedKeys = quotationCharges.map(([key]) => key);
  if (Object.keys(items).some((key) => !allowedKeys.includes(key))) {
    throw new HttpsError("invalid-argument", "The quotation contains an unknown charge.");
  }

  const quotationItems = quotationCharges.map(([key, label]) => {
    const amount = items[key];
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > maxCharge) {
      throw new HttpsError("invalid-argument", `${label} must be a non-negative amount.`);
    }
    return { key, label, amount: Math.round(amount * 100) / 100 };
  });
  const advancePercentage = data.advancePercentage;
  if (
    typeof advancePercentage !== "number" ||
    !Number.isFinite(advancePercentage) ||
    advancePercentage < 0 ||
    advancePercentage > 100
  ) {
    throw new HttpsError("invalid-argument", "Advance percentage must be between 0 and 100.");
  }
  if (!Number.isInteger(data.estimatedCompletionDays) || data.estimatedCompletionDays < 1 || data.estimatedCompletionDays > 3650) {
    throw new HttpsError("invalid-argument", "Estimated completion days must be between 1 and 3650.");
  }
  const notes = data.notes === undefined ? "" : data.notes;
  if (typeof notes !== "string" || notes.length > 2000) {
    throw new HttpsError("invalid-argument", "Quotation notes must be 2000 characters or fewer.");
  }
  if (typeof data.submissionId !== "string" || !data.submissionId || data.submissionId.length > 100) {
    throw new HttpsError("invalid-argument", "The quotation submission is invalid.");
  }

  const totalCents = quotationItems.reduce((sum, item) => sum + Math.round(item.amount * 100), 0);
  const roundedAdvancePercentage = Math.round(advancePercentage * 100) / 100;
  const advanceCents = Math.round(totalCents * roundedAdvancePercentage / 100);
  return {
    quotationItems,
    totalAmount: totalCents / 100,
    advancePercentage: roundedAdvancePercentage,
    advanceAmount: advanceCents / 100,
    remainingAmount: (totalCents - advanceCents) / 100,
    estimatedCompletionDays: data.estimatedCompletionDays,
    notes: notes.trim(),
    submissionId: data.submissionId
  };
}

exports.sendQuotation = onCall(async (request) => {
  const uid = requireAuthenticatedUser(request);
  const { bookingId } = request.data || {};
  if (typeof bookingId !== "string" || !bookingId) {
    throw new HttpsError("invalid-argument", "A booking is required.");
  }
  const quotation = validateQuotation(request.data || {});
  const bookingRef = db.collection("bookings").doc(bookingId);
  const userRef = db.collection("users").doc(uid);
  const tailorRef = db.collection("tailors").doc(uid);

  return db.runTransaction(async (transaction) => {
    const [userSnapshot, tailorSnapshot, bookingSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(tailorRef),
      transaction.get(bookingRef)
    ]);
    if (!userSnapshot.exists || userSnapshot.data().role !== "tailor" || userSnapshot.data().accountStatus !== "active") {
      throw new HttpsError("permission-denied", "An active tailor account is required.");
    }
    if (!tailorSnapshot.exists || tailorSnapshot.data().verificationStatus !== "approved") {
      throw new HttpsError("permission-denied", "Only approved tailors can send quotations.");
    }
    if (!bookingSnapshot.exists) {
      throw new HttpsError("not-found", "Booking not found.");
    }
    const booking = bookingSnapshot.data();
    if (booking.tailorId !== uid) {
      throw new HttpsError("permission-denied", "This booking belongs to another tailor.");
    }
    if (typeof booking.customerId !== "string" || !booking.customerId) {
      throw new HttpsError("failed-precondition", "This booking has no customer to receive the quotation.");
    }
    if (booking.quotationSubmissionId === quotation.submissionId) {
      return { status: booking.quotationStatus, totalAmount: booking.totalAmount };
    }
    const canSend = booking.status === "Accepted" &&
      (!booking.quotationStatus || ["Changes Requested", "Rejected"].includes(booking.quotationStatus));
    const canEdit = booking.status === "Quotation Sent" && booking.quotationStatus === "Sent";
    if (!canSend && !canEdit) {
      throw new HttpsError("failed-precondition", "A quotation can only be sent for an accepted booking before customer acceptance.");
    }
    const notificationRef = db.collection("notifications").doc(notificationDocumentId(
      quotationNotificationKey(bookingId, quotation.submissionId),
      booking.customerId,
    ));
    const notificationSnapshot = await transaction.get(notificationRef);
    if (canEdit) {
      const previousItems = booking.quotationItems || [];
      const unchanged = quotation.totalAmount === booking.totalAmount
        && quotation.advancePercentage === booking.advancePercentage
        && quotation.estimatedCompletionDays === booking.estimatedCompletionDays
        && quotation.notes === (booking.pricingNotes || booking.quotationNotes || "")
        && quotation.quotationItems.every((item) =>
          previousItems.some((previous) => previous.key === item.key && previous.amount === item.amount)
        );
      if (unchanged) {
        throw new HttpsError("already-exists", "This quotation has already been sent.");
      }
    }

    const quotationVersion = (booking.quotationVersion || 0) + 1;
    transaction.update(bookingRef, {
      quotationBookingId: bookingId,
      quotationVisibility: "customer",
      stitchingCharges: quotation.quotationItems.find((item) => item.key === "stitchingCharges").amount,
      designCharges: quotation.quotationItems.find((item) => item.key === "designCharges").amount,
      fabricCharges: quotation.quotationItems.find((item) => item.key === "fabricCharges").amount,
      deliveryCharges: quotation.quotationItems.find((item) => item.key === "deliveryCharges").amount,
      quotationStatus: "Sent",
      quotationItems: quotation.quotationItems,
      totalAmount: quotation.totalAmount,
      advancePercentage: quotation.advancePercentage,
      advanceAmount: quotation.advanceAmount,
      remainingAmount: quotation.remainingAmount,
      estimatedCompletionDays: quotation.estimatedCompletionDays,
      quotationNotes: quotation.notes,
      pricingNotes: quotation.notes,
      quotationTailorId: uid,
      quotationCustomerId: booking.customerId,
      quotationCreatedAt: booking.quotationCreatedAt || FieldValue.serverTimestamp(),
      quotationUpdatedAt: FieldValue.serverTimestamp(),
      quotationSentAt: FieldValue.serverTimestamp(),
      quotationVersion,
      quotationSubmissionId: quotation.submissionId,
      paymentStatus: "Not Due",
      status: "Quotation Sent",
      updatedAt: FieldValue.serverTimestamp()
    });
    if (!notificationSnapshot.exists) {
      transaction.create(notificationRef, {
        userId: booking.customerId,
        recipientId: booking.customerId,
        customerId: booking.customerId,
        tailorId: uid,
        bookingId,
        type: "quotation_received",
        title: "Quotation Received",
        message: `Your tailor sent a quotation for booking ${bookingId}. Total: INR ${quotation.totalAmount.toFixed(2)}.`,
        quotationStatus: "Sent",
        quotationVersion,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    return { status: "Sent", totalAmount: quotation.totalAmount };
  });
});

exports.respondToQuotation = onCall(async (request) => {
  const uid = requireAuthenticatedUser(request);
  const { bookingId, action } = request.data || {};
  if (typeof bookingId !== "string" || !bookingId || !["accept", "reject", "request_changes"].includes(action)) {
    throw new HttpsError("invalid-argument", "Choose whether to accept, reject, or request changes to the quotation.");
  }
  const userRef = db.collection("users").doc(uid);
  const bookingRef = db.collection("bookings").doc(bookingId);

  return db.runTransaction(async (transaction) => {
    const [userSnapshot, bookingSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(bookingRef)
    ]);
    if (!userSnapshot.exists || userSnapshot.data().role !== "customer" || userSnapshot.data().accountStatus !== "active") {
      throw new HttpsError("permission-denied", "An active customer account is required.");
    }
    if (!bookingSnapshot.exists) {
      throw new HttpsError("not-found", "Booking not found.");
    }
    const booking = bookingSnapshot.data();
    if (booking.customerId !== uid) {
      throw new HttpsError("permission-denied", "This booking belongs to another customer.");
    }
    if (booking.quotationStatus !== "Sent" || booking.status !== "Quotation Sent") {
      throw new HttpsError("failed-precondition", "There is no pending quotation to respond to.");
    }
    const accepted = action === "accept";
    const rejected = action === "reject";
    transaction.update(bookingRef, {
      quotationStatus: accepted ? "Accepted" : rejected ? "Rejected" : "Changes Requested",
      quotationResponseAt: FieldValue.serverTimestamp(),
      paymentStatus: accepted ? "Awaiting Payment" : "Not Due",
      status: accepted ? "Awaiting Payment" : "Accepted",
      ...(accepted ? { quotationAcceptedAt: FieldValue.serverTimestamp() } : {}),
      updatedAt: FieldValue.serverTimestamp()
    });
    return { status: accepted ? "Accepted" : rejected ? "Rejected" : "Changes Requested" };
  });
});

exports.health = onRequest((request, response) => {
  response.status(200).json({
    status: "ok",
    service: "StitchHub"
  });
});

exports.razorpayWebhook = onRequest(
  { region: "us-central1", secrets: [razorpayWebhookSecret] },
  async (request, response) => {
    if (request.method !== "POST") {
      response.set("Allow", "POST").status(405).json({ error: "Method not allowed." });
      return;
    }

    const rawBody = request.rawBody;
    const signature = request.get("X-Razorpay-Signature");
    if (!Buffer.isBuffer(rawBody) || typeof signature !== "string" || !/^[a-f\d]{64}$/i.test(signature)) {
      response.status(400).json({ error: "A valid Razorpay signature and raw request body are required." });
      return;
    }

    const expectedSignature = crypto
      .createHmac("sha256", razorpayWebhookSecret.value())
      .update(rawBody)
      .digest();
    const receivedSignature = Buffer.from(signature, "hex");
    if (!crypto.timingSafeEqual(expectedSignature, receivedSignature)) {
      response.status(401).json({ error: "Invalid Razorpay signature." });
      return;
    }

    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      response.status(400).json({ error: "Invalid JSON payload." });
      return;
    }

    if (!event || !["payment.captured", "payment.failed", "order.paid"].includes(event.event)) {
      response.status(200).json({ received: true, ignored: true });
      return;
    }

    const payment = event.payload?.payment?.entity;
    const expectedPaymentStatus = event.event === "payment.failed" ? "failed" : "captured";
    if (
      !payment ||
      typeof payment.id !== "string" ||
      !payment.id ||
      payment.id.includes("/") ||
      typeof payment.order_id !== "string" ||
      !payment.order_id ||
      payment.status !== expectedPaymentStatus ||
      (expectedPaymentStatus === "captured" && payment.captured !== true) ||
      !Number.isSafeInteger(payment.amount) ||
      payment.amount <= 0 ||
      payment.currency !== "INR"
    ) {
      response.status(400).json({ error: "The event does not contain a valid payment." });
      return;
    }

    const matchingPayments = await db.collection("payments")
      .where("razorpayOrderId", "==", payment.order_id)
      .limit(2)
      .get();
    if (matchingPayments.empty) {
      response.status(200).json({ received: true, ignored: true });
      return;
    }
    if (matchingPayments.size !== 1) {
      response.status(409).json({ error: "The Razorpay order is linked to multiple payment records." });
      return;
    }

    const attemptRef = matchingPayments.docs[0].ref;
    const eventId = request.get("X-Razorpay-Event-Id") ||
      (typeof event.id === "string" && event.id) ||
      crypto.createHash("sha256").update(rawBody).digest("hex");
    const eventRef = db.collection("paymentWebhookEvents")
      .doc(crypto.createHash("sha256").update(eventId).digest("hex"));

    let outcome;
    try {
      outcome = await db.runTransaction(async (transaction) => {
        const ledgerRef = db.collection("paymentLedger").doc(payment.id);
        const ledgerDuplicateQuery = db.collection("paymentLedger")
          .where("razorpayPaymentId", "==", payment.id)
          .limit(2);
        const commissionSettingRef = db.collection("platformSettings").doc("commission");
        const [eventSnapshot, attemptSnapshot, ledgerSnapshot, ledgerDuplicates, commissionSettingSnapshot] = await Promise.all([
          transaction.get(eventRef),
          transaction.get(attemptRef),
          transaction.get(ledgerRef),
          transaction.get(ledgerDuplicateQuery),
          transaction.get(commissionSettingRef),
        ]);
        if (eventSnapshot.exists) return { outcome: "duplicate" };
        if (!attemptSnapshot.exists) {
          return { error: "The matching payment attempt no longer exists.", status: 404 };
        }

        const attempt = attemptSnapshot.data();
        const expectedAmountPaise = Number.isSafeInteger(attempt.amountPaise)
          ? attempt.amountPaise
          : Number.isSafeInteger(attempt.capturedAmountPaise)
            ? attempt.capturedAmountPaise
            : amountToPaise(attempt.amount);
        if (
          attempt.razorpayOrderId !== payment.order_id ||
          expectedAmountPaise !== payment.amount ||
          (attempt.currency && attempt.currency !== payment.currency) ||
          typeof attempt.bookingId !== "string" ||
          !attempt.bookingId ||
          attempt.bookingId.includes("/")
        ) {
          return { error: "The Razorpay payment does not match its saved payment attempt.", status: 409 };
        }
        if (ledgerDuplicates.docs.some((ledgerDoc) => ledgerDoc.id !== payment.id)) {
          return { error: "This Razorpay payment ID already exists in another ledger record.", status: 409 };
        }

        const now = FieldValue.serverTimestamp();
        let result = event.event !== "payment.failed" ? "review_required" : "failed";
        const updates = { updatedAt: now };

        if (event.event === "payment.failed") {
          if (isSuccessfulPaymentStatus(attempt.paymentStatus) || attempt.status === "success") {
            result = "already_paid";
          } else {
            updates.razorpayPaymentId = payment.id;
            updates.transactionId = payment.id;
            updates.paymentMethod = typeof payment.method === "string" ? payment.method : null;
            updates.paymentStatus = "Failed";
            updates.status = "failed";
          }
        } else {
          const bookingRef = db.collection("bookings").doc(attempt.bookingId);
          const bookingSnapshot = await transaction.get(bookingRef);
          if (!bookingSnapshot.exists) {
            updates.paymentStatus = "Review Required";
            updates.status = "review_required";
            updates.razorpayPaymentId = payment.id;
            updates.transactionId = payment.id;
          } else {
            const booking = bookingSnapshot.data();
            const paymentType = paymentTypeForWebhook(attempt, attemptRef.id, booking, payment.amount);
            const isOwnedBooking = booking.customerId === attempt.customerId
              && booking.tailorId === attempt.tailorId;
            const totalPaise = amountToPaise(booking.totalQuotationAmount ?? booking.totalAmount);
            const advancePaise = bookingAdvancePaise(booking);
            const isSamePayment = attempt.paymentStatus === "Paid"
              && (attempt.razorpayPaymentId || attempt.transactionId) === payment.id;
            let bookingUpdates = null;

            if (isOwnedBooking && paymentType === "advance"
              && totalPaise !== null && advancePaise === payment.amount && totalPaise >= payment.amount) {
              const quotationVersion = booking.quotationVersion === undefined ? 1 : booking.quotationVersion;
              const validQuotation = booking.status === "Awaiting Payment"
                && booking.paymentStatus === "Awaiting Payment"
                && booking.quotationStatus === "Accepted"
                && booking.quotationBookingId === attempt.bookingId
                && booking.quotationCustomerId === attempt.customerId
                && booking.quotationTailorId === attempt.tailorId
                && (!Object.hasOwn(booking, "quotationVisibility") || booking.quotationVisibility === "customer")
                && Number.isSafeInteger(quotationVersion)
                && quotationVersion >= 1
                && attempt.quotationId === `${attempt.bookingId}:v${quotationVersion}`;
              if (validQuotation || isSamePayment) {
                const remainingBalancePaise = totalPaise - payment.amount;
                const fullyPaid = booking.balancePaymentStatus === "Paid"
                  && amountToPaise(booking.balancePaidAmount) === remainingBalancePaise;
                bookingUpdates = {
                  paymentStatus: fullyPaid ? "Fully Paid" : "Advance Paid",
                  advancePaymentStatus: "Paid",
                  advanceAmount: payment.amount / 100,
                  advancePaidAmount: payment.amount / 100,
                  paidAmount: fullyPaid ? totalPaise / 100 : payment.amount / 100,
                  remainingAmount: remainingBalancePaise / 100,
                  totalQuotationAmount: totalPaise / 100,
                  remainingBalance: remainingBalancePaise / 100,
                  razorpayOrderId: payment.order_id,
                  razorpayPaymentId: payment.id,
                  advancePaidAt: booking.advancePaidAt || booking.paymentDate || attempt.verifiedAt || now,
                  paymentDate: booking.paymentDate || attempt.verifiedAt || now,
                  updatedAt: now,
                };
              }
            } else if (isOwnedBooking && paymentType === "balance"
              && totalPaise !== null && advancePaise !== null
              && advancePaise > 0 && advancePaise < totalPaise
              && payment.amount === totalPaise - advancePaise
              && (isSamePayment
                || (booking.balancePaymentStatus !== "Paid" && booking.paymentStatus !== "Fully Paid"))) {
              const totalPaidPaise = advancePaise + payment.amount;
              bookingUpdates = {
                paidAmount: totalPaidPaise / 100,
                balancePaidAmount: payment.amount / 100,
                balancePaymentStatus: "Paid",
                balancePaymentRequested: false,
                balancePaidAt: booking.balancePaidAt || attempt.verifiedAt || now,
                remainingAmount: 0,
                remainingBalance: 0,
                paymentStatus: "Fully Paid",
                razorpayBalancePaymentId: payment.id,
                balanceTransactionId: payment.id,
                updatedAt: now,
              };
            }

            if (bookingUpdates) {
              const commissionPercent = Number(
                commissionSettingSnapshot.exists
                  ? commissionSettingSnapshot.data().percent
                  : 10,
              );
              if (!Number.isFinite(commissionPercent) || commissionPercent < 0 || commissionPercent > 100) {
                return { error: "The configured commission percentage is invalid.", status: 503 };
              }
              const ledgerData = capturedLedgerData(
                booking,
                attempt,
                payment,
                paymentType,
                commissionPercent,
                now,
              );
              if (ledgerSnapshot.exists) {
                const existing = ledgerSnapshot.data();
                const existingAmount = existing.capturedAmountPaise ?? existing.amountPaise;
                if (existing.bookingId !== attempt.bookingId
                  || (existing.razorpayPaymentId || ledgerSnapshot.id) !== payment.id
                  || existing.paymentType !== paymentType
                  || existingAmount !== payment.amount
                  || (existing.customerUid && existing.customerUid !== booking.customerId)
                  || (existing.tailorUid && existing.tailorUid !== booking.tailorId)) {
                  return { error: "The existing payment ledger record does not match Razorpay.", status: 409 };
                }
                if (existing.paymentStatus !== "captured"
                  || existing.capturedAmountPaise !== payment.amount
                  || existing.amountPaise !== payment.amount) {
                  transaction.set(ledgerRef, {
                    ...existing,
                    ...ledgerData,
                    createdAt: existing.createdAt || now,
                  }, { merge: true });
                }
              } else {
                transaction.create(ledgerRef, ledgerData);
              }
              updates.razorpayPaymentId = payment.id;
              updates.transactionId = payment.id;
              updates.paymentMethod = typeof payment.method === "string" ? payment.method : null;
              updates.paymentStatus = "Paid";
              updates.status = "success";
              updates.amount = payment.amount / 100;
              updates.amountPaise = payment.amount;
              updates.currency = payment.currency;
              updates.paymentType = paymentType;
              updates.verifiedAt = attempt.verifiedAt || now;
              transaction.update(bookingRef, bookingUpdates);
              result = isSamePayment ? "already_paid" : "captured";
            } else if (isSamePayment) {
              result = "already_paid";
            } else if (isOwnedBooking && paymentType === "advance"
              && isSuccessfulPaymentStatus(booking.paymentStatus)) {
              result = "already_paid";
              if (!isSuccessfulPaymentStatus(attempt.paymentStatus) && attempt.status !== "success") {
                updates.paymentStatus = "Review Required";
                updates.status = "review_required";
                updates.razorpayPaymentId = payment.id;
                updates.transactionId = payment.id;
              }
            } else {
              updates.paymentStatus = "Review Required";
              updates.status = "review_required";
              updates.razorpayPaymentId = payment.id;
              updates.transactionId = payment.id;
            }
          }
        }

        if (!isSuccessfulPaymentStatus(attempt.paymentStatus) && attempt.status !== "success") {
          transaction.update(attemptRef, updates);
        }
        transaction.create(eventRef, {
          eventId,
          eventType: event.event,
          razorpayOrderId: payment.order_id,
          razorpayPaymentId: payment.id,
          outcome: result,
          processedAt: now
        });
        return { outcome: result };
      });
    } catch (error) {
      console.error(JSON.stringify({
        event: "razorpay_webhook_processing_failed",
        orderId: payment.order_id,
        paymentId: payment.id,
        category: error.code || error.name || "UnknownError",
      }));
      throw error;
    }

    if (outcome.status) {
      console.error(JSON.stringify({
        event: "razorpay_webhook_rejected",
        orderId: payment.order_id,
        paymentId: payment.id,
        status: outcome.status,
        reason: outcome.error,
      }));
      response.status(outcome.status).json({ error: outcome.error });
      return;
    }
    response.status(200).json({ received: true, outcome: outcome.outcome || outcome });
  }
);
