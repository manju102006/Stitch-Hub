require("dotenv").config();

const crypto = require("node:crypto");
const cors = require("cors");
const express = require("express");
const Razorpay = require("razorpay");
const {
  getFirebaseAdmin,
  validateFirebaseAdminCredentials,
} = require("./config/firebase-admin");

const {
  createEligibleSettlement,
  approveSettlement,
  recordSettlementPayout,
} = require("./settlement-service");

const ATTEMPT_LEASE_MS = 60 * 1000;
const PAYMENT_CURRENCY = "INR";
const DEFAULT_COMMISSION_PERCENT = 10;
const PAYMENT_COLLECTION = "payments";
const WEBHOOK_COLLECTION = "paymentWebhookEvents";
const SUCCESSFUL_PAYMENT_STATUSES = new Set(["Advance Paid", "Paid"]);

function payoutReviewNotificationId(bookingId, recipientUid) {
  return crypto.createHash("sha256")
    .update(`admin-payout-review:${bookingId}:${recipientUid}`)
    .digest("hex");
}

function payoutEncryptionKey() {
  const configured = process.env.PAYOUT_ENCRYPTION_KEY;
  if (typeof configured !== "string" || !configured.trim()) {
    throw new ApiError(500, "payout_encryption_unconfigured", "PAYOUT_ENCRYPTION_KEY is required.");
  }
  return crypto.createHash("sha256").update(configured).digest();
}

function encryptPayoutValue(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", payoutEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

function decryptPayoutValue(encrypted) {
  if (!encrypted?.iv || !encrypted?.tag || !encrypted?.ciphertext) return "";
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    payoutEncryptionKey(),
    Buffer.from(encrypted.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(encrypted.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function timestampIso(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return null;
}

function commissionPercentFromSetting(snapshot) {
  const percent = Number(snapshot?.exists ? snapshot.data().percent : DEFAULT_COMMISSION_PERCENT);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new ApiError(503, "commission_configuration_invalid", "The configured commission percentage is invalid.");
  }
  return percent;
}

function isSuccessfulPaymentStatus(status) {
  return SUCCESSFUL_PAYMENT_STATUSES.has(status);
}

function verifiedBookingPaymentFields(booking, payment, paymentDate) {
  const amountPaid = payment.amount / 100;
  const totalAmount = booking.totalAmount;
  if (
    typeof booking.advanceAmount !== "number" ||
    !Number.isFinite(booking.advanceAmount) ||
    Math.round(booking.advanceAmount * 100) !== payment.amount ||
    typeof totalAmount !== "number" ||
    !Number.isFinite(totalAmount) ||
    totalAmount < amountPaid
  ) {
    return null;
  }

  const remainingBalance = Math.max(0, Math.round((totalAmount - amountPaid) * 100) / 100);
  return {
    paymentStatus: "Advance Paid",
    advancePaymentStatus: "Paid",
    advanceAmount: booking.advanceAmount,
    advancePaidAmount: amountPaid,
    paidAmount: amountPaid,
    remainingAmount: remainingBalance,
    totalQuotationAmount: totalAmount,
    remainingBalance,
    razorpayOrderId: payment.order_id,
    razorpayPaymentId: payment.id,
    advancePaidAt: paymentDate,
    paymentDate,
    updatedAt: paymentDate,
  };
}

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function readConfig(env = process.env) {
  const keyId = env.RAZORPAY_KEY_ID;
  const keySecret = env.RAZORPAY_KEY_SECRET;
  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET;
  const nodeEnv = env.NODE_ENV || "development";

  if (!keyId || !keyId.startsWith("rzp_test_")) {
    throw new Error("RAZORPAY_KEY_ID must be a Razorpay Test Mode key (rzp_test_...).");
  }
  if (!keySecret) throw new Error("RAZORPAY_KEY_SECRET is required.");
  if (!webhookSecret) throw new Error("RAZORPAY_WEBHOOK_SECRET is required.");

  const configuredPort = env.PORT?.trim();
  if (!configuredPort && nodeEnv === "production") {
    throw new Error("PORT is required in production.");
  }
  const port = configuredPort ? Number(configuredPort) : 3001;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  const configuredOrigins = env.CLIENT_ORIGINS?.trim();
  if (nodeEnv === "production" && !configuredOrigins) {
    throw new Error("CLIENT_ORIGINS is required in production.");
  }
  const clientOrigins = (configuredOrigins || "http://localhost:5000,http://127.0.0.1:5000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (!clientOrigins.length) {
    throw new Error(
      nodeEnv === "production"
        ? "CLIENT_ORIGINS is required in production."
        : "CLIENT_ORIGINS must include at least one valid origin.",
    );
  }
  for (const origin of clientOrigins) {
    let parsedOrigin;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new Error("CLIENT_ORIGINS must contain exact origins without paths or wildcards.");
    }
    if (
      origin === "*" ||
      parsedOrigin.origin !== origin ||
      parsedOrigin.username ||
      parsedOrigin.password ||
      (nodeEnv === "production" && parsedOrigin.protocol !== "https:")
    ) {
      throw new Error("CLIENT_ORIGINS must contain exact, secure origins without paths or wildcards.");
    }
  }

  return {
    keyId,
    keySecret,
    webhookSecret,
    nodeEnv,
    port,
    clientOrigins,
  };
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function dateOrNull(value) {
  const date = value?.toDate
    ? value.toDate()
    : value instanceof Date ? value : value ? new Date(value) : null;
  return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
}

function normalizedBookingStatus(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s_-]/g, "");
}

function bookingIsDelivered(booking) {
  return [booking.deliveryStatus, booking.status, booking.orderStatus, booking.stage]
    .some((value) => normalizedBookingStatus(value) === "delivered");
}

async function initializeDeliveryAcceptance(db, bookingId, expectedCustomerId, now) {
  const bookingRef = db.collection("bookings").doc(bookingId);
  return db.runTransaction(async (transaction) => {
    const settlementRef = db.collection("tailorSettlements").doc(bookingId);
    const [bookingSnapshot, settlementSnapshot] = await Promise.all([
      transaction.get(bookingRef),
      transaction.get(settlementRef),
    ]);
    if (!bookingSnapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
    const booking = bookingSnapshot.data();
    if (expectedCustomerId && booking.customerId !== expectedCustomerId) {
      throw new ApiError(403, "booking_not_owned", "This booking does not belong to your customer account.");
    }
    if (!bookingIsDelivered(booking)) {
      throw new ApiError(409, "not_delivered", "The booking is not delivered.");
    }

    const storedAcceptance = booking.deliveryAcceptanceStatus ?? booking.acceptanceStatus;
    const normalizedAcceptance = normalizedBookingStatus(storedAcceptance);
    const hasOpenDispute = normalizedAcceptance === "disputed"
      || booking.deliveryDisputeStatus === "open"
      || Boolean(booking.deliveryDisputedAt && booking.deliveryDisputeStatus !== "resolved");
    const canonicalAcceptance = hasOpenDispute
      ? "disputed"
      : ({
        pending: "awaiting_customer",
        awaitingcustomer: "awaiting_customer",
        notinitialized: "awaiting_customer",
        notset: "awaiting_customer",
        accepted: "accepted",
        autoaccepted: "auto_accepted",
        disputeupheld: "dispute_upheld",
        disputerejected: "dispute_rejected",
      }[normalizedAcceptance] || (normalizedAcceptance ? storedAcceptance : "awaiting_customer"));

    const initializedAt = now();
    const existingDeliveredAt = dateOrNull(booking.deliveredAt);
    const recoveredDeliveryDate = dateOrNull(booking.deliveryDate);
    const deliveredAt = existingDeliveredAt || recoveredDeliveryDate || initializedAt;
    const existingDeadline = dateOrNull(booking.deliveryAcceptanceDeadline)
      || dateOrNull(booking.acceptanceDeadline);
    const deadline = existingDeadline || new Date(deliveredAt.getTime() + 72 * 60 * 60 * 1000);
    const source = booking.deliveryAcceptanceInitializationSource
      || (existingDeliveredAt
        ? "existing_delivery_timestamp"
        : recoveredDeliveryDate
          ? "legacy_delivery_date_recovered"
          : "initialization_time_used");
    const updates = {};

    if (!existingDeliveredAt) updates.deliveredAt = deliveredAt;
    if (!dateOrNull(booking.deliveryAcceptanceDeadline)) {
      updates.deliveryAcceptanceDeadline = deadline;
    }
    if (booking.deliveryAcceptanceStatus !== canonicalAcceptance) {
      updates.deliveryAcceptanceStatus = canonicalAcceptance;
    }
    if (!booking.deliveryAcceptanceInitializedAt) {
      updates.deliveryAcceptanceInitializedAt = initializedAt;
    }
    if (!booking.deliveryAcceptanceInitializationSource) {
      updates.deliveryAcceptanceInitializationSource = source;
    }
    if (source === "initialization_time_used" && !booking.deliveryWindowStartedAt) {
      updates.deliveryWindowStartedAt = deliveredAt;
    }
    if ((hasOpenDispute || canonicalAcceptance === "dispute_upheld")
      && booking.payoutStatus !== "paid") {
      if (booking.payoutStatus !== "on_hold") updates.payoutStatus = "on_hold";
    } else if (!settlementSnapshot.exists
      && !["accepted", "auto_accepted"].includes(canonicalAcceptance)
      && booking.payoutStatus !== "paid") {
      if (booking.payoutStatus !== "pending_confirmation") {
        updates.payoutStatus = "pending_confirmation";
      }
    } else if (!booking.payoutStatus) {
      updates.payoutStatus = settlementSnapshot.exists
        ? settlementSnapshot.data().payoutStatus || "pending_confirmation"
        : ["accepted", "auto_accepted"].includes(canonicalAcceptance)
            ? "pending_admin_approval"
            : "pending_confirmation";
    }

    if (Object.keys(updates).length) {
      updates.updatedAt = initializedAt;
      transaction.update(bookingRef, updates);
    }
    return {
      initialized: Object.keys(updates).length > 0,
      deliveryAcceptanceStatus: canonicalAcceptance,
      deliveredAt,
      deliveryAcceptanceDeadline: deadline,
      deliveryAcceptanceInitializationSource: source,
    };
  });
}

function logPaymentApiError(req, error, status, event = "request_failed") {
  const message = typeof error?.message === "string" ? error.message : "";
  const errorCode = [error?.code, error?.cause?.code].find((code) =>
    typeof code === "string" && /^[a-z0-9._/-]{1,80}$/i.test(code)
  );
  const category = message.includes("Could not load the default credentials")
    ? "firebase_admin_credentials_unavailable"
    : errorCode || (typeof error?.name === "string" ? error.name : "UnknownError");

  console.error(JSON.stringify({
    event: `payment_api_${event}`,
    method: req.method,
    path: req.path,
    status,
    category,
  }));
}

function logStartupFailure(error, port) {
  const errorMessage = typeof error?.message === "string" ? error.message : "";
  const code = typeof error?.code === "string" && /^[a-z0-9._/-]{1,80}$/i.test(error.code)
    ? error.code
    : undefined;
  let category = "payment_api_startup_failed";
  if (code === "EADDRINUSE") {
    category = "port_in_use";
  } else if (errorMessage.includes("Firebase Admin credentials are unavailable")) {
    category = "firebase_admin_credentials_unavailable";
  } else if (errorMessage.startsWith("RAZORPAY_KEY_ID must")) {
    category = "invalid_razorpay_test_key_id";
  } else if (/^RAZORPAY_[A-Z_]+ is required\.$/.test(errorMessage)) {
    category = "razorpay_configuration_missing";
  } else if (errorMessage.startsWith("FIREBASE_PROJECT_ID")) {
    category = "firebase_project_id_invalid";
  } else if (errorMessage.startsWith("GOOGLE_APPLICATION_CREDENTIALS")) {
    category = "firebase_credentials_file_invalid";
  } else if (errorMessage.startsWith("The Firebase service-account")) {
    category = "firebase_credentials_project_mismatch";
  } else if (errorMessage.startsWith("PORT ")) {
    category = "invalid_port";
  } else if (errorMessage === "PORT is required in production.") {
    category = "port_missing";
  } else if (errorMessage.startsWith("CLIENT_ORIGINS")) {
    category = "invalid_client_origins";
  }

  const safeMessages = {
    firebase_admin_credentials_unavailable:
      "Firebase Admin credentials are unavailable. Check GOOGLE_APPLICATION_CREDENTIALS and the Render Secret File.",
    firebase_project_id_invalid: "Set FIREBASE_PROJECT_ID to a valid Firebase project ID.",
    firebase_credentials_file_invalid:
      "GOOGLE_APPLICATION_CREDENTIALS must point to a readable JSON credentials file.",
    firebase_credentials_project_mismatch:
      "The Firebase service-account project_id does not match FIREBASE_PROJECT_ID.",
    invalid_port: "PORT must be an integer between 1 and 65535.",
    port_missing: "PORT is required in production.",
    invalid_client_origins: "Set CLIENT_ORIGINS to exact allowed frontend origins.",
    port_in_use: `Port ${port} is already in use.`,
    invalid_razorpay_test_key_id: "RAZORPAY_KEY_ID must be a Razorpay Test Mode key.",
    razorpay_configuration_missing: "Set the required Razorpay environment variables.",
  };
  console.error(JSON.stringify({
    event: "payment_api_startup_failed",
    address: "0.0.0.0",
    port,
    category,
    message: safeMessages[category] || "The payment API could not start. Check its configuration.",
    ...(code ? { code } : {}),
  }));
}

function attemptDocumentId(bookingId, quotationId) {
  const digest = crypto.createHash("sha256").update(`${bookingId}:${quotationId}`).digest("hex");
  return `razorpay_${digest}`;
}

function balanceAttemptDocumentId(bookingId) {
  const digest = crypto.createHash("sha256").update(`${bookingId}:balance`).digest("hex");
  return `razorpay_balance_${digest}`;
}

async function findCapturedAdvancePayment(db, razorpay, bookingId) {
  const attempts = await db.collection(PAYMENT_COLLECTION)
    .where("bookingId", "==", bookingId)
    .get();
  for (const attemptDoc of attempts.docs) {
    const attempt = attemptDoc.data();
    if (attempt.paymentType === "balance") continue;
    if (attempt.status !== "success" && attempt.paymentStatus !== "Paid" && attempt.paymentStatus !== "Advance Paid") continue;
    if (typeof attempt.razorpayPaymentId !== "string" || !attempt.razorpayPaymentId) continue;
    if (typeof attempt.razorpayOrderId !== "string" || !attempt.razorpayOrderId) continue;
    let payment;
    try {
      payment = await razorpay.payments.fetch(attempt.razorpayPaymentId);
    } catch {
      continue;
    }
    if (validateProviderPayment(payment, attempt)
      && payment.id === attempt.razorpayPaymentId
      && payment.status === "captured"
      && payment.captured === true) {
      return { attempt, payment };
    }
  }
  return null;
}

function receiptFor(bookingId, quotationId) {
  return `sh_${crypto.createHash("sha256").update(`${bookingId}:${quotationId}`).digest("hex").slice(0, 30)}`;
}

function safeCompareHex(expected, actual) {
  if (typeof actual !== "string" || !/^[a-f\d]{64}$/i.test(actual)) return false;
  const expectedBuffer = Buffer.from(expected, "hex");
  const actualBuffer = Buffer.from(actual, "hex");
  return expectedBuffer.length === actualBuffer.length
    && crypto.timingSafeEqual(expectedBuffer, actualBuffer);
}

function hmacHex(secret, message) {
  return crypto.createHmac("sha256", secret).update(message).digest("hex");
}

function createVerifiedPaymentCommission(
  transaction,
  commissionRef,
  commissionSettingSnapshot,
  attempt,
  attemptRef,
  payment,
  createdAt,
) {
  const percent = commissionPercentFromSetting(commissionSettingSnapshot);
  const collectedAmount = payment.amount / 100;
  transaction.create(commissionRef, {
    bookingId: attempt.bookingId,
    customerId: attempt.customerId,
    tailorId: attempt.tailorId,
    paymentId: payment.id,
    paymentAttemptId: attemptRef.id,
    paymentType: "advance",
    basis: "verified_payment",
    collectedAmount,
    percent,
    amount: Math.round((collectedAmount * percent / 100) * 100) / 100,
    commissionAmount: Math.round((collectedAmount * percent / 100) * 100) / 100,
    commissionRate: percent,
    tailorNetAmount: Math.round((collectedAmount - collectedAmount * percent / 100) * 100) / 100,
    status: "collected",
    createdAt,
    updatedAt: createdAt,
  });
}

function createVerifiedPaymentLedger(
  transaction,
  ledgerRef,
  ledgerSnapshot,
  commissionSettingSnapshot,
  attempt,
  payment,
  paymentType,
  capturedAt,
) {
  const commissionPercent = commissionPercentFromSetting(commissionSettingSnapshot);
  const expected = capturedLedgerRecord({
    bookingId: attempt.bookingId,
    customerId: attempt.customerId,
    tailorId: attempt.tailorId,
    paymentId: payment.id,
    paymentType,
    amountPaise: payment.amount,
    commissionPercent,
    capturedAt,
  });
  if (ledgerSnapshot.exists) {
    const existing = ledgerSnapshot.data();
    const existingAmount = existing.capturedAmountPaise ?? existing.amountPaise;
    if (existing.bookingId !== attempt.bookingId
      || (existing.razorpayPaymentId || ledgerSnapshot.id) !== payment.id
      || existing.paymentType !== paymentType
      || existingAmount !== payment.amount
      || (existing.customerUid && existing.customerUid !== attempt.customerId)
      || (existing.tailorUid && existing.tailorUid !== attempt.tailorId)) {
      throw new ApiError(409, "payment_ledger_mismatch", "The existing payment ledger entry does not match Razorpay.");
    }
    if (existing.paymentStatus !== "captured" || existing.capturedAmountPaise !== payment.amount) {
      const commissionIsValid = Number.isFinite(existing.commissionPercentage)
        && existing.commissionPercentage >= 0
        && existing.commissionPercentage <= 100
        && Number.isSafeInteger(existing.commissionAmountPaise)
        && Number.isSafeInteger(existing.tailorSharePaise)
        && existing.commissionAmountPaise + existing.tailorSharePaise === payment.amount;
      transaction.set(ledgerRef, {
        ...existing,
        ...expected,
        commissionPercentage: commissionIsValid
          ? existing.commissionPercentage
          : expected.commissionPercentage,
        commissionAmountPaise: commissionIsValid
          ? existing.commissionAmountPaise
          : expected.commissionAmountPaise,
        tailorSharePaise: commissionIsValid
          ? existing.tailorSharePaise
          : expected.tailorSharePaise,
        capturedAt: existing.capturedAt || capturedAt,
        createdAt: existing.createdAt || capturedAt,
      });
    }
    return;
  }
  transaction.create(ledgerRef, expected);
}

function verifiedOrderSignature(orderId, paymentId, signature, keySecret) {
  return safeCompareHex(hmacHex(keySecret, `${orderId}|${paymentId}`), signature);
}

function verifiedWebhookSignature(rawBody, signature, webhookSecret) {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== "string" || !/^[a-f\d]{64}$/i.test(signature)) {
    return false;
  }
  return safeCompareHex(hmacHex(webhookSecret, rawBody), signature);
}

function validateBookingQuotation(booking, bookingId, uid) {
  if (booking.customerId !== uid) {
    throw new ApiError(403, "booking_not_owned", "This booking does not belong to your account.");
  }
  if (booking.quotationStatus !== "Accepted") {
    throw new ApiError(
      409,
      "quotation_not_payable",
      "Only an accepted quotation awaiting payment can be paid.",
    );
  }
  if (booking.quotationBookingId !== bookingId
    || typeof booking.tailorId !== "string"
    || !booking.tailorId
    || booking.quotationCustomerId !== uid
    || booking.quotationTailorId !== booking.tailorId
    || (Object.hasOwn(booking, "quotationVisibility") && booking.quotationVisibility !== "customer")) {
    throw new ApiError(409, "quotation_mismatch", "The accepted quotation does not match this booking.");
  }
  const advanceAmount = booking.advanceAmount;
  const amountPaise = Math.round(advanceAmount * 100);
  if (typeof advanceAmount !== "number"
    || !Number.isFinite(advanceAmount)
    || advanceAmount <= 0
    || !Number.isSafeInteger(amountPaise)
    || Math.abs(advanceAmount * 100 - amountPaise) > 0.001) {
    throw new ApiError(409, "invalid_advance_amount", "The accepted quotation has an invalid advance amount.");
  }
  const quotationVersion = booking.quotationVersion === undefined ? 1 : booking.quotationVersion;
  if (!Number.isSafeInteger(quotationVersion) || quotationVersion < 1) {
    throw new ApiError(409, "invalid_quotation_version", "The accepted quotation version is invalid.");
  }

  return {
    amount: amountPaise / 100,
    amountPaise,
    quotationId: `${bookingId}:v${quotationVersion}`,
    quotationVersion,
  };
}

function validateProviderPayment(payment, attempt) {
  const expectedAmountPaise = Number.isSafeInteger(attempt.amountPaise)
    ? attempt.amountPaise
    : Number.isSafeInteger(attempt.capturedAmountPaise)
      ? attempt.capturedAmountPaise
      : Number.isFinite(Number(attempt.amount))
        ? Math.round(Number(attempt.amount) * 100)
        : null;
  return payment
    && payment.order_id === attempt.razorpayOrderId
    && Number.isSafeInteger(expectedAmountPaise)
    && expectedAmountPaise > 0
    && payment.amount === expectedAmountPaise
    && payment.currency === PAYMENT_CURRENCY;
}

function verifiedPaymentType(payment, attempt, attemptId, booking) {
  const totalPaise = Math.round(Number(booking.totalQuotationAmount ?? booking.totalAmount) * 100);
  const advanceValue = Number(booking.advanceAmount ?? booking.advancePaidAmount);
  const advancePaise = Math.round(advanceValue * 100);
  const capturedAdvanceValue = Number(booking.advancePaidAmount ?? booking.advanceAmount);
  const capturedAdvancePaise = Math.round(capturedAdvanceValue * 100);
  const balancePaise = totalPaise - capturedAdvancePaise;
  const matchesAdvance = Number.isSafeInteger(advancePaise)
    && advancePaise > 0
    && payment.amount === advancePaise;
  const matchesBalance = Number.isSafeInteger(totalPaise)
    && Number.isSafeInteger(capturedAdvancePaise)
    && balancePaise > 0
    && payment.amount === balancePaise;
  const configuredType = String(attempt.paymentType || "").trim().toLowerCase();

  if (configuredType === "advance") return matchesAdvance ? "advance" : null;
  if (configuredType === "balance") return matchesBalance ? "balance" : null;
  if (configuredType) return null;

  if (attemptId === balanceAttemptDocumentId(attempt.bookingId) && matchesBalance) return "balance";
  if (attempt.quotationId
    && attemptId === attemptDocumentId(attempt.bookingId, attempt.quotationId)
    && matchesAdvance) return "advance";
  if (matchesAdvance !== matchesBalance) return matchesAdvance ? "advance" : "balance";
  return null;
}

function capturedLedgerRecord({
  bookingId,
  customerId,
  tailorId,
  paymentId,
  paymentType,
  amountPaise,
  commissionPercent,
  capturedAt,
}) {
  const commissionAmountPaise = Math.round(amountPaise * commissionPercent / 100);
  return {
    bookingId,
    customerUid: customerId,
    tailorUid: tailorId,
    razorpayPaymentId: paymentId,
    paymentType,
    capturedAmountPaise: amountPaise,
    commissionPercentage: commissionPercent,
    commissionAmountPaise,
    tailorSharePaise: amountPaise - commissionAmountPaise,
    paymentStatus: "captured",
    capturedAt,
    createdAt: capturedAt,
    updatedAt: capturedAt,
  };
}

async function recoverBookingPaymentLedger({ db, razorpay, bookingId, now }) {
  const bookingRef = db.collection("bookings").doc(bookingId);
  const bookingSnapshot = await bookingRef.get();
  if (!bookingSnapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
  const booking = bookingSnapshot.data();
  const attemptsSnapshot = await db.collection(PAYMENT_COLLECTION)
    .where("bookingId", "==", bookingId)
    .get();
  const commissionSettingSnapshot = await db.collection("platformSettings").doc("commission").get();
  const commissionPercent = commissionPercentFromSetting(commissionSettingSnapshot);
  let created = 0;
  let alreadyPresent = 0;
  const rejected = [];
  const processedPaymentIds = new Set();

  for (const attemptDoc of attemptsSnapshot.docs) {
    const attempt = attemptDoc.data();
    if (attempt.paymentStatus !== "Paid" && attempt.status !== "success") continue;

    const paymentId = attempt.razorpayPaymentId || attempt.transactionId;
    if (!paymentId) {
      rejected.push({ attemptId: attemptDoc.id, reason: "Missing Razorpay payment ID" });
      continue;
    }
    if (processedPaymentIds.has(paymentId)) {
      rejected.push({ attemptId: attemptDoc.id, reason: "Duplicate Razorpay payment ID on payment attempts" });
      continue;
    }
    processedPaymentIds.add(paymentId);

    try {
      const payment = await razorpay.payments.fetch(paymentId);
      if (!validateProviderPayment(payment, attempt)
        || payment.id !== paymentId
        || payment.status !== "captured"
        || payment.captured !== true) {
        rejected.push({ attemptId: attemptDoc.id, reason: "Razorpay payment verification failed" });
        continue;
      }
      const paymentType = verifiedPaymentType(payment, attempt, attemptDoc.id, booking);
      if (!paymentType) {
        rejected.push({ attemptId: attemptDoc.id, reason: "Payment type or amount does not match the booking" });
        continue;
      }
      if (attempt.customerId !== booking.customerId || attempt.tailorId !== booking.tailorId) {
        rejected.push({ attemptId: attemptDoc.id, reason: "Payment customer or tailor does not match booking" });
        continue;
      }

      const ledgerRef = db.collection("paymentLedger").doc(paymentId);
      const capturedAt = payment.created_at
        ? new Date(payment.created_at * 1000)
        : now();
      const record = capturedLedgerRecord({
        bookingId,
        customerId: attempt.customerId,
        tailorId: attempt.tailorId,
        paymentId,
        paymentType,
        amountPaise: payment.amount,
        commissionPercent,
        capturedAt,
      });
      const outcome = await db.runTransaction(async (transaction) => {
        const [currentBooking, currentAttempt, existingLedger] = await Promise.all([
          transaction.get(bookingRef),
          transaction.get(attemptDoc.ref),
          transaction.get(ledgerRef),
        ]);
        if (!currentBooking.exists || !currentAttempt.exists) {
          throw new Error("Booking or payment attempt no longer exists");
        }
        const current = currentBooking.data();
        const currentPaymentAttempt = currentAttempt.data();
        if (current.customerId !== attempt.customerId || current.tailorId !== attempt.tailorId) {
          throw new Error("Booking ownership mismatch");
        }
        if ((currentPaymentAttempt.paymentStatus !== "Paid" && currentPaymentAttempt.status !== "success")
          || (currentPaymentAttempt.razorpayPaymentId || currentPaymentAttempt.transactionId) !== paymentId
          || !validateProviderPayment(payment, currentPaymentAttempt)
          || verifiedPaymentType(payment, currentPaymentAttempt, attemptDoc.id, current) !== paymentType) {
          throw new Error("Payment attempt no longer matches the verified Razorpay payment");
        }
        if (existingLedger.exists) {
          const existing = existingLedger.data();
          const existingAmount = existing.capturedAmountPaise ?? existing.amountPaise;
          if (existing.bookingId !== bookingId
            || (existing.razorpayPaymentId || existingLedger.id) !== paymentId
            || existing.paymentType !== paymentType
            || existingAmount !== payment.amount
            || (existing.customerUid && existing.customerUid !== attempt.customerId)
            || (existing.tailorUid && existing.tailorUid !== attempt.tailorId)) {
            throw new Error("Existing ledger record does not match the verified Razorpay payment");
          }
          if (existing.paymentStatus !== "captured" || existing.capturedAmountPaise !== payment.amount) {
            const existingCommissionIsValid = Number.isFinite(existing.commissionPercentage)
              && existing.commissionPercentage >= 0
              && existing.commissionPercentage <= 100
              && Number.isSafeInteger(existing.commissionAmountPaise)
              && Number.isSafeInteger(existing.tailorSharePaise)
              && existing.commissionAmountPaise + existing.tailorSharePaise === payment.amount;
            transaction.set(ledgerRef, {
              ...existing,
              ...record,
              commissionPercentage: existingCommissionIsValid
                ? existing.commissionPercentage
                : commissionPercent,
              commissionAmountPaise: existingCommissionIsValid
                ? existing.commissionAmountPaise
                : record.commissionAmountPaise,
              tailorSharePaise: existingCommissionIsValid
                ? existing.tailorSharePaise
                : record.tailorSharePaise,
              capturedAt: existing.capturedAt || capturedAt,
              createdAt: existing.createdAt || capturedAt,
              recoveredFromPaymentAttempt: true,
            });
          }
          return "existing";
        }
        transaction.create(ledgerRef, {
          ...record,
          recoveredFromPaymentAttempt: true,
        });
        return "created";
      });
      if (outcome === "created") created++;
      else alreadyPresent++;
    } catch (error) {
      console.error("Payment ledger recovery failed:", {
        bookingId,
        attemptId: attemptDoc.id,
        reason: error.message,
      });
      rejected.push({ attemptId: attemptDoc.id, reason: error.message });
    }
  }

  let settlement;
  try {
    settlement = await createEligibleSettlement(db, bookingId);
  } catch (error) {
    settlement = { eligible: false, reason: error.message };
  }
  return {
    success: true,
    bookingId,
    ledgerDocumentsCreated: created,
    ledgerDocumentsAlreadyPresent: alreadyPresent,
    rejectedPayments: rejected,
    settlement,
  };
}

function createApp({ db, auth, razorpay, config = readConfig(), now = () => new Date() }) {
  if (!db || !auth || !razorpay) throw new Error("Firebase Admin and Razorpay dependencies are required.");

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.nodeEnv === "production" ? 1 : false);

  const corsOptions = {
    origin(origin, callback) {
      const localDevelopmentOrigin =
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || "");

      if (!origin) return callback(null, false);
      if (
        config.clientOrigins.includes(origin) ||
        (config.nodeEnv !== "production" && localDevelopmentOrigin)
      ) {
        return callback(null, true);
      }

      return callback(
        new ApiError(
          403,
          "origin_not_allowed",
          "This website origin is not allowed.",
        ),
      );
    },
    methods: ["GET", "POST", "PATCH", "OPTIONS"],
    allowedHeaders: [
      "Authorization",
      "Content-Type",
      "x-razorpay-signature",
      "x-razorpay-event-id",
    ],
  };

  app.use(cors(corsOptions));

  app.use((req, res, next) => {
    const hostname = String(req.hostname || "")
      .toLowerCase()
      .replace(/^\[|\]$/g, "");
    const isLocalDevelopmentRequest = config.nodeEnv !== "production"
      && ["localhost", "127.0.0.1", "::1"].includes(hostname);
    if (!req.secure && !isLocalDevelopmentRequest) {
      return res.status(426).json({
        error: {
          code: "https_required",
          message: "Use HTTPS to access the payment service.",
        },
      });
    }
    return next();
  });

  app.get("/health", (_req, res) => res.json({
    status: "ok",
    tailorBankDetailsRoutes: true,
  }));

  app.post(
    "/api/payments/webhook",
    express.raw({ type: "application/json", limit: "1mb" }),
    asyncRoute(async (req, res) => {
      const signature = req.get("x-razorpay-signature");
      if (!verifiedWebhookSignature(req.body, signature, config.webhookSecret)) {
        throw new ApiError(401, "invalid_webhook_signature", "The webhook signature is invalid.");
      }

      let event;
      try {
        event = JSON.parse(req.body.toString("utf8"));
      } catch {
        throw new ApiError(400, "invalid_webhook_body", "The webhook payload is not valid JSON.");
      }

      if (!["payment.captured", "payment.failed", "payment.refunded", "order.paid"].includes(event.event)) {
        return res.status(200).json({ received: true, ignored: true });
      }

      const eventPayment = event.payload?.payment?.entity;
      if (!eventPayment?.id || !eventPayment?.order_id) {
        throw new ApiError(400, "invalid_webhook_payment", "The webhook does not include a payment and order.");
      }

      const paymentQuery = await db.collection(PAYMENT_COLLECTION)
        .where("razorpayOrderId", "==", eventPayment.order_id)
        .limit(2)
        .get();
      if (paymentQuery.empty) return res.status(200).json({ received: true, ignored: true });
      if (paymentQuery.size !== 1) {
        throw new ApiError(409, "ambiguous_order", "This Razorpay order is linked to multiple payment records.");
      }

      const attemptRef = paymentQuery.docs[0].ref;
      const authoritativePayment = await razorpay.payments.fetch(eventPayment.id);
      if (!validateProviderPayment(authoritativePayment, paymentQuery.docs[0].data())
        || authoritativePayment.id !== eventPayment.id) {
        throw new ApiError(409, "payment_mismatch", "The webhook payment does not match the saved order.");
      }

      const eventId = req.get("x-razorpay-event-id")
        || (typeof event.id === "string" ? event.id : "")
        || crypto.createHash("sha256").update(req.body).digest("hex");
      const eventRef = db.collection(WEBHOOK_COLLECTION)
        .doc(crypto.createHash("sha256").update(eventId).digest("hex"));
      const paymentStatus = authoritativePayment.status === "captured"
        && authoritativePayment.captured === true
        ? "Paid"
        : authoritativePayment.status === "failed"
          ? "Failed"
          : authoritativePayment.status === "refunded"
            ? "Refunded"
          : null;

      const outcome = await db.runTransaction(async (transaction) => {
        const commissionRef = db.collection("commissions").doc(`payment_${attemptRef.id}`);
        const ledgerRef = db.collection("paymentLedger").doc(authoritativePayment.id);
        const commissionSettingRef = db.collection("platformSettings").doc("commission");
        const [eventSnapshot, attemptSnapshot, commissionSettingSnapshot, commissionSnapshot, ledgerSnapshot] = await Promise.all([
          transaction.get(eventRef),
          transaction.get(attemptRef),
          transaction.get(commissionSettingRef),
          transaction.get(commissionRef),
          transaction.get(ledgerRef),
        ]);
        if (eventSnapshot.exists) return "duplicate";
        if (!attemptSnapshot.exists) throw new ApiError(404, "payment_attempt_missing", "Payment attempt not found.");

        const attempt = attemptSnapshot.data();
        if (!validateProviderPayment(authoritativePayment, attempt)) {
          throw new ApiError(409, "payment_mismatch", "The webhook payment no longer matches its saved attempt.");
        }
        if (attempt.paymentType && !["advance", "balance"].includes(attempt.paymentType)) {
          throw new ApiError(409, "invalid_payment_type", "The payment attempt type is invalid.");
        }
        let result = "not_captured";
        const updates = { updatedAt: now() };

        if (paymentStatus === "Paid") {
          const bookingRef = db.collection("bookings").doc(attempt.bookingId);
          const bookingSnapshot = await transaction.get(bookingRef);
          if (!bookingSnapshot.exists) {
            result = "booking_missing";
            updates.paymentStatus = "Review Required";
            updates.status = "review_required";
            updates.razorpayPaymentId = authoritativePayment.id;
            updates.transactionId = authoritativePayment.id;
          } else {
            const booking = bookingSnapshot.data();
            if (attempt.paymentType === "balance") {
              const total = Number(booking.totalQuotationAmount ?? booking.totalAmount);
              const advance = Number(booking.advancePaidAmount ?? booking.advanceAmount ?? 0);
              const pendingBalance = Math.round((total - advance) * 100) / 100;
              if (booking.customerId !== attempt.customerId
                || booking.tailorId !== attempt.tailorId
                || !Number.isFinite(pendingBalance)
                || Math.round(pendingBalance * 100) !== authoritativePayment.amount) {
                result = "booking_mismatch";
                updates.paymentStatus = "Review Required";
                updates.status = "review_required";
              } else {
                const verifiedAt = now();
                const paidAmount = Math.round((advance + authoritativePayment.amount / 100) * 100) / 100;
                const fullyPaid = Math.round(paidAmount * 100) === Math.round(total * 100);
                result = "captured";
                updates.paymentStatus = "Paid";
                updates.status = "success";
                updates.razorpayPaymentId = authoritativePayment.id;
                updates.transactionId = authoritativePayment.id;
                updates.verifiedAt = verifiedAt;
                transaction.update(bookingRef, {
                  paidAmount,
                  balancePaidAmount: authoritativePayment.amount / 100,
                  balancePaymentStatus: "Paid",
                  balancePaymentRequested: false,
                  balancePaidAt: verifiedAt,
                  remainingAmount: Math.max(0, Math.round((total - paidAmount) * 100) / 100),
                  remainingBalance: Math.max(0, Math.round((total - paidAmount) * 100) / 100),
                  paymentStatus: fullyPaid ? "Fully Paid" : "Balance Paid",
                  razorpayBalancePaymentId: authoritativePayment.id,
                  balanceTransactionId: authoritativePayment.id,
                  updatedAt: verifiedAt,
                });
                if (!commissionSnapshot.exists) {
                  const percent = commissionPercentFromSetting(commissionSettingSnapshot);
                  const collectedAmount = authoritativePayment.amount / 100;
                  const commissionAmount = Math.round((collectedAmount * percent / 100) * 100) / 100;
                  transaction.create(commissionRef, {
                    bookingId: attempt.bookingId,
                    customerId: attempt.customerId,
                    tailorId: attempt.tailorId,
                    paymentId: authoritativePayment.id,
                    paymentAttemptId: attemptRef.id,
                    paymentType: "balance",
                    basis: "verified_payment",
                    collectedAmount,
                    percent,
                    commissionRate: percent,
                    amount: commissionAmount,
                    commissionAmount,
                    tailorNetAmount: Math.round((collectedAmount - commissionAmount) * 100) / 100,
                    status: "collected",
                    createdAt: verifiedAt,
                    updatedAt: verifiedAt,
                  });
                }
                createVerifiedPaymentLedger(
                  transaction,
                  ledgerRef,
                  ledgerSnapshot,
                  commissionSettingSnapshot,
                  attempt,
                  authoritativePayment,
                  "balance",
                  verifiedAt,
                );
              }
            } else {
            const currentVersion = booking.quotationVersion === undefined ? 1 : booking.quotationVersion;
            const alreadyVerified = isSuccessfulPaymentStatus(booking.paymentStatus)
              && attempt.paymentStatus === "Paid"
              && attempt.razorpayPaymentId === authoritativePayment.id;
            const bookingPaymentFields = verifiedBookingPaymentFields(
              booking,
              authoritativePayment,
              booking.advancePaidAt || booking.paymentDate || attempt.verifiedAt || now(),
            );
            const validBooking = booking.customerId === attempt.customerId
              && booking.tailorId === attempt.tailorId
              && booking.paymentStatus === "Awaiting Payment"
              && booking.quotationStatus === "Accepted"
              && booking.quotationBookingId === attempt.bookingId
              && booking.quotationCustomerId === attempt.customerId
              && booking.quotationTailorId === attempt.tailorId
              && (!Object.hasOwn(booking, "quotationVisibility") || booking.quotationVisibility === "customer")
              && Number.isSafeInteger(currentVersion)
              && currentVersion >= 1
              && `${attempt.bookingId}:v${currentVersion}` === attempt.quotationId
              && typeof booking.advanceAmount === "number"
              && Number.isFinite(booking.advanceAmount)
              && Math.round(booking.advanceAmount * 100) === attempt.amountPaise
              && bookingPaymentFields !== null;

            if (alreadyVerified) {
              result = "already_paid";
              if (booking.customerId === attempt.customerId && booking.tailorId === attempt.tailorId
                && bookingPaymentFields) {
                transaction.update(bookingRef, bookingPaymentFields);
              }
              if (!commissionSnapshot.exists) {
                createVerifiedPaymentCommission(
                  transaction,
                  commissionRef,
                  commissionSettingSnapshot,
                  attempt,
                  attemptRef,
                  authoritativePayment,
                  now(),
                );
              }
              createVerifiedPaymentLedger(
                transaction,
                ledgerRef,
                ledgerSnapshot,
                commissionSettingSnapshot,
                attempt,
                authoritativePayment,
                "advance",
                attempt.verifiedAt || now(),
              );
            } else if (isSuccessfulPaymentStatus(booking.paymentStatus)) {
              result = "already_paid";
              if (!isSuccessfulPaymentStatus(attempt.paymentStatus) && attempt.status !== "success") {
                updates.paymentStatus = "Review Required";
                updates.status = "review_required";
                updates.razorpayPaymentId = authoritativePayment.id;
                updates.transactionId = authoritativePayment.id;
              }
            } else if (!validBooking) {
              result = "booking_mismatch";
              updates.paymentStatus = "Review Required";
              updates.status = "review_required";
              updates.razorpayPaymentId = authoritativePayment.id;
              updates.transactionId = authoritativePayment.id;
            } else {
              result = "captured";
              updates.paymentStatus = "Paid";
              updates.status = "success";
              updates.razorpayPaymentId = authoritativePayment.id;
              updates.transactionId = authoritativePayment.id;
              updates.paymentMethod = authoritativePayment.method || null;
              const verifiedAt = now();
              updates.verifiedAt = verifiedAt;
              transaction.update(
                bookingRef,
                verifiedBookingPaymentFields(booking, authoritativePayment, verifiedAt),
              );
              if (!commissionSnapshot.exists) {
                createVerifiedPaymentCommission(
                  transaction,
                  commissionRef,
                  commissionSettingSnapshot,
                  attempt,
                  attemptRef,
                  authoritativePayment,
                  verifiedAt,
                );
              }
              createVerifiedPaymentLedger(
                transaction,
                ledgerRef,
                ledgerSnapshot,
                commissionSettingSnapshot,
                attempt,
                authoritativePayment,
                "advance",
                verifiedAt,
              );
            }
            }
          }
        } else if (paymentStatus === "Failed"
          && !isSuccessfulPaymentStatus(attempt.paymentStatus)
          && attempt.status !== "success") {
          result = "failed";
          updates.paymentStatus = "Failed";
          updates.status = "failed";
          updates.razorpayPaymentId = authoritativePayment.id;
          updates.transactionId = authoritativePayment.id;
          updates.paymentMethod = authoritativePayment.method || null;
        } else if (paymentStatus === "Refunded") {
          result = "refunded";
          updates.paymentStatus = "Refunded";
          updates.status = "refunded";
          updates.razorpayPaymentId = authoritativePayment.id;
          updates.transactionId = authoritativePayment.id;
          if (commissionSnapshot.exists) {
            transaction.update(commissionRef, {
              status: "reversed",
              reversedAt: now(),
              updatedAt: now(),
            });
          }
        } else if (paymentStatus === "Failed") {
          result = "already_paid";
        }

        transaction.update(attemptRef, updates);
        transaction.create(eventRef, {
          eventId,
          eventType: event.event,
          razorpayOrderId: authoritativePayment.order_id,
          razorpayPaymentId: authoritativePayment.id,
          outcome: result,
          processedAt: now(),
        });
        return result;
      });

      if (outcome === "captured" || outcome === "already_paid") {
        try {
          const attemptSnapshot = await attemptRef.get();
          const attempt = attemptSnapshot.exists ? attemptSnapshot.data() : null;
          if (attempt?.bookingId) {
            const bookingSnapshot = await db.collection("bookings").doc(attempt.bookingId).get();
            const status = bookingSnapshot.exists
              ? String(bookingSnapshot.data().status || bookingSnapshot.data().orderStatus || "")
                .toLowerCase().replace(/[\s_-]/g, "")
              : "";
            if (["completed", "delivered"].includes(status)) {
              await createEligibleSettlement(db, attempt.bookingId);
            }
          }
        } catch (error) {
          console.error(JSON.stringify({
            event: "automatic_settlement_creation_failed",
            bookingId: attemptRef.path,
            category: error.code || error.message || "UnknownError",
          }));
        }
      }
      return res.status(200).json({ received: true, outcome });
    }),
  );

  app.use(express.json({ limit: "32kb" }));

  app.get("/api/tailor/bank-details", asyncRoute(async (req, res) => {
    const uid = await requireTailor(auth, db, req);
    const snapshot = await db.collection("tailorPayoutProfiles").doc(uid).get();
    if (!snapshot.exists) return res.json({ exists: false });
    const profile = snapshot.data();
    return res.json({
      exists: true,
      accountHolderName: profile.accountHolderName || "",
      bankName: profile.bankName || "",
      accountNumberMasked: `****${profile.accountNumberLast4 || ""}`,
      ifsc: profile.ifsc || "",
      verificationStatus: profile.verificationStatus || "pending",
    });
  }));

  app.post("/api/tailor/bank-details", asyncRoute(async (req, res) => {
    const uid = await requireTailor(auth, db, req);
    const { accountHolderName, bankName, accountNumber, confirmAccountNumber, ifsc } = req.body || {};
    if (typeof accountHolderName !== "string" || accountHolderName.trim().length < 2
      || typeof bankName !== "string" || bankName.trim().length < 2
      || typeof accountNumber !== "string" || !/^\d{9,18}$/.test(accountNumber)
      || accountNumber !== confirmAccountNumber
      || typeof ifsc !== "string" || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.trim().toUpperCase())) {
      throw new ApiError(400, "invalid_bank_details", "Enter valid and matching bank details.");
    }
    const normalizedIfsc = ifsc.trim().toUpperCase();
    await db.collection("tailorPayoutProfiles").doc(uid).set({
      tailorId: uid,
      accountHolderName: accountHolderName.trim(),
      bankName: bankName.trim(),
      ifsc: normalizedIfsc,
      accountNumberEncrypted: encryptPayoutValue(accountNumber),
      accountNumberLast4: accountNumber.slice(-4),
      verificationStatus: "pending",
      rejectionReason: null,
      submittedAt: new Date(),
      updatedAt: new Date(),
      createdAt: new Date(),
    }, { merge: true });
    return res.json({
      saved: true,
      verificationStatus: "pending",
      accountNumberMasked: `****${accountNumber.slice(-4)}`,
    });
  }));

  app.post("/api/bookings/delivery/accept", asyncRoute(async (req, res) => {
    // Shared manual-delivery implementation; keep legacy route for existing clients.
    return acceptCustomerDelivery(req, res);
  }));

  app.post("/api/customer/bookings/:bookingId/initialize-delivery-acceptance", asyncRoute(async (req, res) => {
    const uid = await requireCustomer(auth, db, req);
    const bookingId = req.params.bookingId;
    if (typeof bookingId !== "string" || !bookingId || bookingId.includes("/")) {
      throw new ApiError(400, "invalid_booking_id", "A valid booking ID is required.");
    }
    const result = await initializeDeliveryAcceptance(db, bookingId, uid, now);
    return res.json({
      initialized: result.initialized,
      deliveryAcceptanceStatus: result.deliveryAcceptanceStatus,
      deliveredAt: result.deliveredAt.toISOString(),
      deliveryAcceptanceDeadline: result.deliveryAcceptanceDeadline.toISOString(),
      deliveryAcceptanceInitializationSource: result.deliveryAcceptanceInitializationSource,
      confirmationWindowStartedAtInitialization:
        result.deliveryAcceptanceInitializationSource === "initialization_time_used",
    });
  }));

  async function acceptCustomerDelivery(req, res) {
    const uid = await requireCustomer(auth, db, req);
    const bookingId = req.params?.bookingId || req.body?.bookingId;
    if (typeof bookingId !== "string" || !bookingId) {
      throw new ApiError(400, "invalid_booking_id", "A valid booking ID is required.");
    }
    const bookingRef = db.collection("bookings").doc(bookingId);
    const acceptedAt = new Date();
    const adminProfiles = await db.collection("users").where("role", "==", "admin").get();
    const admins = await Promise.all(adminProfiles.docs.map(async (adminDoc) => {
      const user = await auth.getUser(adminDoc.id);
      return user.customClaims?.admin === true && user.customClaims?.role === "admin"
        ? {
          userId: adminDoc.id,
          ref: db.collection("notifications").doc(
            payoutReviewNotificationId(bookingId, adminDoc.id),
          ),
        }
        : null;
    }));
    const notificationRefs = admins.filter(Boolean);
    const acceptance = await db.runTransaction(async (transaction) => {
      const [snapshot, ...existingNotifications] = await Promise.all([
        transaction.get(bookingRef),
        ...notificationRefs.map(({ ref }) => transaction.get(ref)),
      ]);
      if (!snapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
      const booking = snapshot.data();
      if (booking.customerId !== uid) throw new ApiError(403, "booking_not_owned", "This booking does not belong to your account.");
      if (!bookingIsDelivered(booking)) throw new ApiError(409, "not_delivered", "The booking is not delivered.");
      const acceptanceStatus = normalizedBookingStatus(
        booking.deliveryAcceptanceStatus ?? booking.acceptanceStatus,
      );
      if (acceptanceStatus === "accepted" && booking.deliveryAcceptedBy === "customer"
        && booking.deliveryDisputeStatus !== "open") {
        return {
          acceptedAt: dateOrNull(booking.customerAcceptedAt) || acceptedAt,
          alreadyAccepted: true,
        };
      }
      if (!["awaitingcustomer", "pending"].includes(acceptanceStatus)
        || booking.deliveryDisputeStatus === "open"
        || (booking.deliveryDisputedAt && booking.deliveryDisputeStatus !== "resolved")) {
        throw new ApiError(409, "already_accepted_or_disputed", "Delivery has already been accepted or disputed.");
      }
      const deadline = dateOrNull(booking.deliveryAcceptanceDeadline)
        || dateOrNull(booking.acceptanceDeadline);
      if (!deadline || Number.isNaN(deadline.getTime())) {
        throw new ApiError(409, "delivery_deadline_missing", "The delivery confirmation deadline is unavailable.");
      }
      if (acceptedAt.getTime() >= deadline.getTime()) {
        throw new ApiError(409, "acceptance_window_expired", "The customer confirmation period has ended.");
      }
      transaction.update(bookingRef, {
        deliveryAcceptanceStatus: "accepted",
        customerAcceptedAt: acceptedAt,
        deliveryAcceptedBy: "customer",
        payoutStatus: "pending_admin_approval",
        updatedAt: acceptedAt,
      });
      notificationRefs.forEach(({ userId, ref }, index) => {
        if (existingNotifications[index].exists) return;
        transaction.create(ref, {
          userId,
          recipientId: userId,
          bookingId,
          type: "delivery_customer_confirmed",
          title: "Delivery confirmed",
          message: `The customer confirmed delivery for booking ${bookingId}. Verify full collection before approving tailor payment.`,
          url: "/admin/payouts.html",
          read: false,
          createdAt: acceptedAt,
          updatedAt: acceptedAt,
        });
      });
      return { acceptedAt, alreadyAccepted: false };
    });

    let settlementResult;
    try {
      settlementResult = await createEligibleSettlement(db, bookingId);
    } catch (error) {
      console.error("Settlement creation failed after customer acceptance:", {
        bookingId,
        code: error.code || "settlement_creation_failed",
        reason: error.message,
      });
      settlementResult = {
        eligible: false,
        reason: "Settlement could not be created yet; retry confirmation or run admin reconciliation.",
      };
    }

    return res.json({
      accepted: true,
      acceptanceType: "manual",
      alreadyAccepted: acceptance.alreadyAccepted,
      customerAcceptedAt: acceptance.acceptedAt,
      settlementCreated: settlementResult.eligible,
      settlementId: settlementResult.settlementId || null,
      payoutStatus: settlementResult.eligible
        ? "pending_admin_approval"
        : "settlement_review_required",
      settlementReason: settlementResult.reason || null,
    });

  }

  app.post("/api/customer/bookings/:bookingId/accept-delivery", asyncRoute(acceptCustomerDelivery));

  app.post("/api/bookings/delivery/dispute", asyncRoute(async (req, res) => {
    const uid = await requireCustomer(auth, db, req);
    const bookingId = req.body?.bookingId;
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (typeof bookingId !== "string" || !bookingId || reason.length < 3 || reason.length > 1000) {
      throw new ApiError(400, "invalid_delivery_dispute", "A valid booking and dispute reason are required.");
    }
    const bookingRef = db.collection("bookings").doc(bookingId);
    const adminProfiles = await db.collection("users").where("role", "==", "admin").get();
    const admins = await Promise.all(adminProfiles.docs.map(async (adminDoc) => {
      const user = await auth.getUser(adminDoc.id);
      return user.customClaims?.admin === true && user.customClaims?.role === "admin"
        ? { userId: adminDoc.id, ref: db.collection("notifications").doc() }
        : null;
    }));
    const notificationRefs = admins.filter(Boolean);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(bookingRef);
      if (!snapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
      const booking = snapshot.data();
      if (booking.customerId !== uid) throw new ApiError(403, "booking_not_owned", "This booking does not belong to your account.");
      if (!bookingIsDelivered(booking)) throw new ApiError(409, "not_delivered", "The booking is not delivered.");
      const acceptanceStatus = normalizedBookingStatus(
        booking.deliveryAcceptanceStatus ?? booking.acceptanceStatus,
      );
      if (!["awaitingcustomer", "pending"].includes(acceptanceStatus)
        || booking.deliveryDisputeStatus === "open"
        || (booking.deliveryDisputedAt && booking.deliveryDisputeStatus !== "resolved")) {
        throw new ApiError(409, "delivery_already_processed", "Delivery acceptance has already been processed.");
      }
      const disputedAt = new Date();
      const deadline = dateOrNull(booking.deliveryAcceptanceDeadline)
        || dateOrNull(booking.acceptanceDeadline);
      if (!deadline || Number.isNaN(deadline.getTime()) || disputedAt.getTime() >= deadline.getTime()) {
        throw new ApiError(409, "dispute_window_expired", "The delivery issue window has ended.");
      }
      transaction.update(bookingRef, {
        deliveryAcceptanceStatus: "disputed",
        deliveryDisputeReason: reason,
        deliveryDisputedAt: disputedAt,
        deliveryDisputeStatus: "open",
        payoutStatus: "on_hold",
        updatedAt: disputedAt,
      });
      notificationRefs.forEach(({ userId, ref }) => transaction.create(ref, {
        userId,
        recipientId: userId,
        customerId: uid,
        tailorId: booking.tailorId || null,
        bookingId,
        type: "delivery_dispute_created",
        title: "Delivery issue reported",
        message: `A customer reported a delivery issue for booking ${bookingId}. Payout is on hold pending review.`,
        url: "/admin/payouts.html",
        read: false,
        createdAt: disputedAt,
        updatedAt: disputedAt,
      }));
    });
    return res.json({ disputed: true });
  }));

  app.post("/api/admin/bookings/:id/delivery-dispute/resolve", asyncRoute(async (req, res) => {
    const adminUid = await requireAdmin(auth, req);
    const resolution = req.body?.resolution;
    if (!["accept", "reject"].includes(resolution)) {
      throw new ApiError(400, "invalid_dispute_resolution", "Choose accept or reject.");
    }
    const bookingRef = db.collection("bookings").doc(req.params.id);
    const auditRef = db.collection("auditLogs").doc();
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(bookingRef);
      if (!snapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
      const booking = snapshot.data();
      if (booking.deliveryAcceptanceStatus !== "disputed") {
        throw new ApiError(409, "delivery_not_disputed", "The booking is not under dispute.");
      }
      const resolvedAt = new Date();
      transaction.update(bookingRef, {
        deliveryAcceptanceStatus: resolution === "accept" ? "dispute_upheld" : "accepted",
        deliveryDisputeResolution: resolution,
        deliveryDisputeResolvedAt: resolvedAt,
        deliveryDisputeStatus: "resolved",
        ...(resolution === "reject" ? { customerAcceptedAt: resolvedAt, deliveryAcceptedBy: "admin_resolution" } : {}),
        payoutStatus: resolution === "reject" ? "pending_admin_approval" : "on_hold",
        updatedAt: resolvedAt,
      });
      transaction.create(auditRef, {
        action: resolution === "accept" ? "delivery_dispute_upheld" : "delivery_dispute_rejected",
        adminUid,
        bookingId: req.params.id,
        resolution,
        createdAt: resolvedAt,
      });
    });
    if (resolution === "reject") await createEligibleSettlement(db, req.params.id);
    return res.json({ resolved: true, resolution });
  }));

  app.post("/api/bookings/:id/delivered", asyncRoute(async (req, res) => {
    const uid = await requireTailor(auth, db, req);
    const bookingId = req.params.id;
    const bookingRef = db.collection("bookings").doc(bookingId);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(bookingRef);
      if (!snapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
      const booking = snapshot.data();
      if (booking.tailorId !== uid) throw new ApiError(403, "booking_not_owned", "This booking does not belong to your account.");
      if (booking.deliveryAcceptanceStatus) {
        throw new ApiError(409, "delivery_already_recorded", "Delivery has already been recorded.");
      }
      const status = normalizedBookingStatus(
        booking.status || booking.orderStatus || booking.deliveryStatus,
      );
      if (status === "delivered") {
        throw new ApiError(409, "delivery_timestamp_already_exists", "This delivered order cannot have its delivery timestamp reset.");
      }
      const stage = String(booking.stage || "").trim().toLowerCase().replace(/[\s_-]/g, "");
      if (!["readyfordelivery", "completed"].includes(status)
        && !["readyfordelivery", "completed"].includes(stage)) {
        throw new ApiError(409, "order_not_ready_for_delivery", "The order must be ready for delivery before it can be marked delivered.");
      }
      const deliveredAt = new Date();
      const deadline = new Date(deliveredAt.getTime() + 72 * 60 * 60 * 1000);
      transaction.update(bookingRef, {
        status: "Delivered",
        stage: "Delivered",
        deliveredAt,
        deliveryAcceptanceStatus: "awaiting_customer",
        deliveryAcceptanceDeadline: deadline,
        payoutStatus: "pending_confirmation",
        updatedAt: deliveredAt,
      });
    });
    return res.json({ delivered: true });
  }));

  app.post("/api/payments/request-balance", asyncRoute(async (req, res) => {
    const uid = await requireTailor(auth, db, req);
    if (!req.body || Object.keys(req.body).some((key) => key !== "bookingId")) {
      throw new ApiError(400, "invalid_request", "Only bookingId may be provided.");
    }
    const bookingId = req.body?.bookingId;
    if (typeof bookingId !== "string" || !bookingId || bookingId.includes("/")) {
      throw new ApiError(400, "invalid_booking_id", "A valid bookingId is required.");
    }
    const bookingRef = db.collection("bookings").doc(bookingId);
    const bookingSnapshot = await bookingRef.get();
    if (!bookingSnapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
    const booking = bookingSnapshot.data();
    if (booking.tailorId !== uid) throw new ApiError(403, "booking_not_owned", "This booking does not belong to your account.");

    const advanceCapture = await findCapturedAdvancePayment(db, razorpay, bookingId);
    if (!advanceCapture) {
      throw new ApiError(409, "advance_not_captured", "The advance payment is not successfully captured.");
    }
    const capturedAdvance = advanceCapture.payment.amount / 100;
    const quotedAdvance = Number(booking.advanceAmount);
    if (booking.advancePaidAmount !== undefined
      && Number(booking.advancePaidAmount) !== capturedAdvance) {
      throw new ApiError(409, "advance_amount_mismatch", "The captured advance does not match the booking advance.");
    }
    if (Number.isFinite(quotedAdvance) && quotedAdvance > 0
      && Math.round(quotedAdvance * 100) !== advanceCapture.payment.amount) {
      throw new ApiError(409, "advance_amount_mismatch", "The captured advance does not match the quotation advance.");
    }

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(bookingRef);
      if (!snapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
      const currentBooking = snapshot.data();
      if (currentBooking.tailorId !== uid) throw new ApiError(403, "booking_not_owned", "This booking does not belong to your account.");
      if (!["Ready for Trial", "Ready for Delivery"].includes(currentBooking.status)
        && !["Ready for Trial", "Ready for Delivery"].includes(currentBooking.stage)) {
        throw new ApiError(409, "balance_request_not_eligible", "Balance can only be requested at Ready for Trial or Ready for Delivery.");
      }
      const total = Number(currentBooking.totalQuotationAmount ?? currentBooking.totalAmount);
      const balance = Math.round((total - capturedAdvance) * 100) / 100;
      if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(balance) || balance <= 0) {
        throw new ApiError(409, "balance_not_pending", "There is no pending balance for this booking.");
      }
      if (currentBooking.balancePaymentStatus === "Paid" || currentBooking.paymentStatus === "Fully Paid") {
        throw new ApiError(409, "balance_already_paid", "The balance has already been paid.");
      }
      if (currentBooking.balancePaymentRequested) {
        throw new ApiError(409, "balance_request_pending", "A balance payment request is already pending.");
      }
      const requestedAt = now();
      transaction.update(bookingRef, {
        advancePaymentStatus: "Paid",
        advancePaidAmount: capturedAdvance,
        paidAmount: capturedAdvance,
        balancePaymentRequested: true,
        balancePaymentRequestedAt: requestedAt,
        balanceAmount: balance,
        balancePaymentStatus: "Requested",
        paymentStatus: "Balance Requested",
        remainingAmount: balance,
        remainingBalance: balance,
        updatedAt: requestedAt,
      });
    });
    return res.json({ requested: true, bookingId });
  }));

  app.post("/api/payments/create-order", asyncRoute(async (req, res) => {
    const uid = await requireCustomer(auth, db, req);
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)
      || Object.keys(req.body).some((key) => key !== "bookingId")) {
      throw new ApiError(400, "invalid_request", "Only bookingId may be provided.");
    }
    const { bookingId } = req.body;
    if (typeof bookingId !== "string" || !bookingId.trim() || bookingId.includes("/") || bookingId.length > 150) {
      throw new ApiError(400, "invalid_booking_id", "A valid bookingId is required.");
    }

    const bookingRef = db.collection("bookings").doc(bookingId);
    const reservationToken = crypto.randomUUID();
    const reservationTime = now();
    const reservationLease = new Date(reservationTime.getTime() + ATTEMPT_LEASE_MS);
    const reservation = await db.runTransaction(async (transaction) => {
      const bookingSnapshot = await transaction.get(bookingRef);
      if (!bookingSnapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
      const booking = bookingSnapshot.data();
      const quotation = validateBookingQuotation(booking, bookingId, uid);
      const attemptRef = db.collection(PAYMENT_COLLECTION)
        .doc(attemptDocumentId(bookingId, quotation.quotationId));
      const [attemptSnapshot, bookingAttempts] = await Promise.all([
        transaction.get(attemptRef),
        transaction.get(db.collection(PAYMENT_COLLECTION).where("bookingId", "==", bookingId)),
      ]);

      if (isSuccessfulPaymentStatus(booking.paymentStatus)) {
        throw new ApiError(409, "already_paid", "This accepted quotation has already been paid.");
      }
      if (booking.paymentStatus !== "Awaiting Payment"
        && booking.paymentStatus !== "Not Due"
        && booking.paymentStatus !== undefined) {
        throw new ApiError(
          409,
          "quotation_not_payable",
          "Only an accepted quotation awaiting payment can be paid.",
        );
      }
      const otherAttempt = bookingAttempts.docs.find((paymentDoc) => {
        const payment = paymentDoc.data();
        return paymentDoc.id !== attemptRef.id
          && payment.quotationId === quotation.quotationId
          && ["Creating", "Created", "Authorized", "Advance Paid", "Paid", "Review Required"].includes(payment.paymentStatus);
      });
      if (otherAttempt) {
        throw new ApiError(409, "duplicate_payment_attempt", "A payment attempt already exists for this accepted quotation.");
      }
      if (booking.paymentStatus !== "Awaiting Payment") {
        transaction.update(bookingRef, {
          paymentStatus: "Awaiting Payment",
          updatedAt: reservationTime,
        });
      }
      if (attemptSnapshot.exists) {
        const attempt = attemptSnapshot.data();
        if (["Advance Paid", "Paid", "Review Required"].includes(attempt.paymentStatus) || attempt.status === "success") {
          throw new ApiError(409, "already_paid", "This accepted quotation has already been paid.");
        }
        if (attempt.amountPaise !== quotation.amountPaise || attempt.currency !== PAYMENT_CURRENCY) {
          throw new ApiError(409, "payment_amount_changed", "The accepted advance no longer matches the existing payment order.");
        }
        if (attempt.razorpayOrderId) {
          if (["Cancelled", "Failed"].includes(attempt.paymentStatus)) {
            transaction.update(attemptRef, {
              paymentStatus: "Created",
              status: "created",
              updatedAt: reservationTime,
            });
          }
          return {
            existing: true,
            attemptRef,
            orderId: attempt.razorpayOrderId,
            amount: attempt.amount,
            amountPaise: attempt.amountPaise,
            quotationId: quotation.quotationId,
          };
        }
        const leaseExpiry = attempt.creationLeaseExpiresAt?.toDate
          ? attempt.creationLeaseExpiresAt.toDate()
          : attempt.creationLeaseExpiresAt;
        if (attempt.paymentStatus === "Creating" && leaseExpiry instanceof Date
          && leaseExpiry.getTime() > reservationTime.getTime()) {
          throw new ApiError(409, "order_creation_in_progress", "A payment order is already being created. Please retry shortly.");
        }
      }

      transaction.set(attemptRef, {
        bookingId,
        quotationId: quotation.quotationId,
        quotationVersion: quotation.quotationVersion,
        customerId: uid,
        tailorId: booking.tailorId,
        paymentType: "advance",
        amount: quotation.amount,
        amountPaise: quotation.amountPaise,
        currency: PAYMENT_CURRENCY,
        paymentStatus: "Creating",
        status: "creating",
        creationToken: reservationToken,
        creationLeaseExpiresAt: reservationLease,
        receipt: receiptFor(bookingId, quotation.quotationId),
        createdAt: attemptSnapshot.exists ? attemptSnapshot.data().createdAt : reservationTime,
        updatedAt: reservationTime,
      }, { merge: true });
      return {
        existing: false,
        attemptRef,
        booking,
        quotation,
        receipt: receiptFor(bookingId, quotation.quotationId),
      };
    });

    if (reservation.existing) {
      return res.json({
        keyId: config.keyId,
        orderId: reservation.orderId,
        amount: reservation.amount,
        amountPaise: reservation.amountPaise,
        currency: PAYMENT_CURRENCY,
        bookingId,
        quotationId: reservation.quotationId,
      });
    }

    let order;
    try {
      order = await razorpay.orders.create({
        amount: reservation.quotation.amountPaise,
        currency: PAYMENT_CURRENCY,
        receipt: reservation.receipt,
        notes: {
          bookingId,
          quotationId: reservation.quotation.quotationId,
          customerId: uid,
          tailorId: reservation.booking.tailorId,
        },
      });
      if (!order?.id || order.amount !== reservation.quotation.amountPaise || order.currency !== PAYMENT_CURRENCY) {
        throw new Error("Razorpay returned an order with unexpected amount or currency.");
      }
      await db.runTransaction(async (transaction) => {
        const attemptSnapshot = await transaction.get(reservation.attemptRef);
        if (!attemptSnapshot.exists || attemptSnapshot.data().creationToken !== reservationToken) {
          throw new ApiError(409, "order_reservation_expired", "The payment order reservation expired. Please retry.");
        }
        transaction.update(reservation.attemptRef, {
          razorpayOrderId: order.id,
          paymentStatus: "Created",
          status: "created",
          creationToken: null,
          creationLeaseExpiresAt: null,
          updatedAt: now(),
        });
      });
    } catch (error) {
      await db.runTransaction(async (transaction) => {
        const attemptSnapshot = await transaction.get(reservation.attemptRef);
        if (attemptSnapshot.exists && attemptSnapshot.data().creationToken === reservationToken) {
          transaction.update(reservation.attemptRef, {
            paymentStatus: "Failed",
            status: "failed",
            creationToken: null,
            creationLeaseExpiresAt: null,
            orderCreationError: "razorpay_order_create_failed",
            updatedAt: now(),
          });
        }
      }).catch((recordError) => {
        logPaymentApiError(req, recordError, 500, "attempt_cleanup_failed");
      });
      if (error instanceof ApiError) throw error;
      logPaymentApiError(req, error?.error || error, 502, "razorpay_order_creation_failed");
      throw new ApiError(502, "order_creation_failed", "The payment order could not be created. Please try again.");
    }

    return res.status(201).json({
      keyId: config.keyId,
      orderId: order.id,
      amount: reservation.quotation.amount,
      amountPaise: reservation.quotation.amountPaise,
      currency: PAYMENT_CURRENCY,
      bookingId,
      quotationId: reservation.quotation.quotationId,
    });
  }));

  app.post("/api/payments/create-balance-order", asyncRoute(async (req, res) => {
    const uid = await requireCustomer(auth, db, req);
    if (!req.body || Object.keys(req.body).some((key) => key !== "bookingId")) {
      throw new ApiError(400, "invalid_request", "Only bookingId may be provided.");
    }
    const bookingId = req.body?.bookingId;
    if (typeof bookingId !== "string" || !bookingId || bookingId.includes("/")) {
      throw new ApiError(400, "invalid_booking_id", "A valid bookingId is required.");
    }
    const bookingRef = db.collection("bookings").doc(bookingId);
    const reservation = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(bookingRef);
      if (!snapshot.exists) throw new ApiError(404, "booking_not_found", "Booking not found.");
      const booking = snapshot.data();
      if (booking.customerId !== uid) throw new ApiError(403, "booking_not_owned", "This booking does not belong to your account.");
      if (!booking.balancePaymentRequested || booking.balancePaymentStatus !== "Requested") {
        throw new ApiError(409, "balance_not_requested", "The tailor has not requested balance payment.");
      }
      if (!["Ready for Trial", "Ready for Delivery"].includes(booking.status)
        && !["Ready for Trial", "Ready for Delivery"].includes(booking.stage)) {
        throw new ApiError(409, "balance_request_not_eligible", "The booking is not at an eligible stage.");
      }
      const total = Number(booking.totalQuotationAmount ?? booking.totalAmount);
      const advance = Number(booking.advancePaidAmount ?? booking.advanceAmount ?? 0);
      const balance = Math.round((total - advance) * 100) / 100;
      const amountPaise = Math.round(balance * 100);
      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
        throw new ApiError(409, "invalid_balance_amount", "There is no valid pending balance.");
      }
      const attemptRef = db.collection(PAYMENT_COLLECTION).doc(balanceAttemptDocumentId(bookingId));
      const attemptSnapshot = await transaction.get(attemptRef);
      if (attemptSnapshot.exists) {
        const attempt = attemptSnapshot.data();
        if (attempt.status === "success" || attempt.paymentStatus === "Paid") {
          throw new ApiError(409, "balance_already_paid", "The balance for this booking has already been paid.");
        }
        if (attempt.razorpayOrderId) {
          return { existing: true, attemptRef, orderId: attempt.razorpayOrderId, amountPaise, balance };
        }
      }
      const reservationToken = crypto.randomUUID();
      transaction.set(attemptRef, {
        bookingId,
        customerId: uid,
        tailorId: booking.tailorId,
        paymentType: "balance",
        amount: balance,
        amountPaise,
        currency: PAYMENT_CURRENCY,
        paymentStatus: "Creating",
        status: "creating",
        creationToken: reservationToken,
        creationLeaseExpiresAt: new Date(now().getTime() + ATTEMPT_LEASE_MS),
        receipt: receiptFor(bookingId, "balance"),
        createdAt: attemptSnapshot.exists ? attemptSnapshot.data().createdAt : now(),
        updatedAt: now(),
      }, { merge: true });
      return { existing: false, attemptRef, reservationToken, amountPaise, balance };
    });

    if (reservation.existing) {
      return res.json({ keyId: config.keyId, orderId: reservation.orderId, amount: reservation.balance,
        amountPaise: reservation.amountPaise, currency: PAYMENT_CURRENCY, bookingId });
    }
    let order;
    try {
      order = await razorpay.orders.create({
        amount: reservation.amountPaise,
        currency: PAYMENT_CURRENCY,
        receipt: `sh_${crypto.createHash("sha256").update(`${bookingId}:balance`).digest("hex").slice(0, 30)}`,
        notes: { bookingId, customerId: uid, paymentType: "balance" },
      });
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(reservation.attemptRef);
        if (!snapshot.exists || snapshot.data().creationToken !== reservation.reservationToken) {
          throw new ApiError(409, "order_reservation_expired", "The balance payment reservation expired.");
        }
        transaction.update(reservation.attemptRef, {
          razorpayOrderId: order.id,
          paymentStatus: "Created",
          status: "created",
          creationToken: null,
          creationLeaseExpiresAt: null,
          updatedAt: now(),
        });
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, "order_creation_failed", "The balance payment order could not be created.");
    }
    return res.status(201).json({ keyId: config.keyId, orderId: order.id, amount: reservation.balance,
      amountPaise: reservation.amountPaise, currency: PAYMENT_CURRENCY, bookingId });
  }));

  app.post("/api/payments/verify", asyncRoute(async (req, res) => {
    const uid = await requireCustomer(auth, db, req);
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
    if (!orderId || !paymentId || !signature
      || typeof orderId !== "string" || typeof paymentId !== "string" || typeof signature !== "string"
      || Object.keys(req.body || {}).some((key) => ![
        "razorpay_order_id", "razorpay_payment_id", "razorpay_signature",
      ].includes(key))) {
      throw new ApiError(400, "invalid_request", "Razorpay order, payment, and signature are required.");
    }
    if (!verifiedOrderSignature(orderId, paymentId, signature, config.keySecret)) {
      throw new ApiError(400, "invalid_payment_signature", "The Razorpay payment signature is invalid.");
    }

    const matches = await db.collection(PAYMENT_COLLECTION)
      .where("razorpayOrderId", "==", orderId)
      .limit(2)
      .get();
    if (matches.empty) throw new ApiError(404, "payment_attempt_not_found", "The payment order was not created by StitchHub.");
    if (matches.size !== 1) throw new ApiError(409, "ambiguous_order", "This Razorpay order is linked to multiple payment records.");
    const attemptRef = matches.docs[0].ref;
    const attempt = matches.docs[0].data();
    if (attempt.customerId !== uid) {
      throw new ApiError(403, "payment_not_owned", "This payment order does not belong to your account.");
    }
    if (attempt.paymentType !== "advance"
      && !(attempt.paymentType === undefined
        && attempt.quotationId
        && attemptRef.id === attemptDocumentId(attempt.bookingId, attempt.quotationId))) {
      throw new ApiError(409, "invalid_payment_type", "This order is not an advance payment.");
    }

    const payment = await razorpay.payments.fetch(paymentId);
    if (!validateProviderPayment(payment, attempt) || payment.id !== paymentId) {
      throw new ApiError(409, "payment_mismatch", "The Razorpay payment does not match the saved order and amount.");
    }
    if (payment.status !== "captured" || payment.captured !== true) {
      if (payment.status === "failed") {
        await markAttemptFailed(db, attemptRef, payment, now);
      }
      throw new ApiError(409, "payment_not_captured", "The payment has not been captured. The booking remains unpaid.");
    }

    const result = await db.runTransaction(async (transaction) => {
      const bookingRef = db.collection("bookings").doc(attempt.bookingId);
      const commissionRef = db.collection("commissions").doc(`payment_${attemptRef.id}`);
      const ledgerRef = db.collection("paymentLedger").doc(paymentId);
      const commissionSettingRef = db.collection("platformSettings").doc("commission");
      const [attemptSnapshot, bookingSnapshot, commissionSettingSnapshot, commissionSnapshot, ledgerSnapshot] = await Promise.all([
        transaction.get(attemptRef),
        transaction.get(bookingRef),
        transaction.get(commissionSettingRef),
        transaction.get(commissionRef),
        transaction.get(ledgerRef),
      ]);
      if (!attemptSnapshot.exists || !bookingSnapshot.exists) {
        throw new ApiError(404, "payment_booking_not_found", "The payment attempt or booking no longer exists.");
      }
      const currentAttempt = attemptSnapshot.data();
      const booking = bookingSnapshot.data();
      if (currentAttempt.customerId !== uid || currentAttempt.razorpayOrderId !== orderId) {
        throw new ApiError(403, "payment_not_owned", "This payment order does not belong to your account.");
      }
      if (isSuccessfulPaymentStatus(currentAttempt.paymentStatus) || currentAttempt.status === "success") {
        if (currentAttempt.razorpayPaymentId !== paymentId) {
          throw new ApiError(409, "duplicate_payment", "A different payment has already completed for this quotation.");
        }
        if (booking.customerId !== uid || booking.tailorId !== currentAttempt.tailorId) {
          throw new ApiError(409, "booking_payment_mismatch", "The payment no longer matches its booking.");
        }
        const paymentFields = verifiedBookingPaymentFields(
          booking,
          payment,
          booking.advancePaidAt || booking.paymentDate || currentAttempt.verifiedAt || now(),
        );
        if (paymentFields) transaction.update(bookingRef, paymentFields);
        if (!commissionSnapshot.exists) {
          const percent = commissionPercentFromSetting(commissionSettingSnapshot);
          const collectedAmount = payment.amount / 100;
          transaction.create(commissionRef, {
            bookingId: attempt.bookingId,
            customerId: attempt.customerId,
            tailorId: attempt.tailorId,
            paymentId,
            paymentAttemptId: attemptRef.id,
            paymentType: "advance",
            basis: "verified_payment",
            collectedAmount,
            percent,
            amount: Math.round((collectedAmount * percent / 100) * 100) / 100,
            commissionAmount: Math.round((collectedAmount * percent / 100) * 100) / 100,
            commissionRate: percent,
            tailorNetAmount: Math.round((collectedAmount - collectedAmount * percent / 100) * 100) / 100,
            status: "collected",
            createdAt: now(),
            updatedAt: now(),
          });
        }
        createVerifiedPaymentLedger(
          transaction,
          ledgerRef,
          ledgerSnapshot,
          commissionSettingSnapshot,
          currentAttempt,
          payment,
          "advance",
          currentAttempt.verifiedAt || now(),
        );
        return { alreadyVerified: true, bookingId: currentAttempt.bookingId, amount: currentAttempt.amount };
      }
      if (isSuccessfulPaymentStatus(booking.paymentStatus)) {
        throw new ApiError(409, "already_paid", "This booking has already been paid.");
      }
      const version = booking.quotationVersion === undefined ? 1 : booking.quotationVersion;
      if (booking.customerId !== uid
        || booking.tailorId !== currentAttempt.tailorId
        || booking.paymentStatus !== "Awaiting Payment"
        || booking.quotationStatus !== "Accepted"
        || booking.quotationBookingId !== currentAttempt.bookingId
        || booking.quotationCustomerId !== uid
        || booking.quotationTailorId !== currentAttempt.tailorId
        || (Object.hasOwn(booking, "quotationVisibility") && booking.quotationVisibility !== "customer")
        || !Number.isSafeInteger(version)
        || version < 1
        || `${currentAttempt.bookingId}:v${version}` !== currentAttempt.quotationId
        || typeof booking.advanceAmount !== "number"
        || !Number.isFinite(booking.advanceAmount)
        || Math.round(booking.advanceAmount * 100) !== currentAttempt.amountPaise
        || currentAttempt.amountPaise !== payment.amount
        || currentAttempt.currency !== payment.currency) {
        throw new ApiError(409, "booking_payment_mismatch", "The accepted quotation no longer matches this payment.");
      }

      const verifiedAt = now();
      const bookingPaymentFields = verifiedBookingPaymentFields(booking, payment, verifiedAt);
      if (!bookingPaymentFields) {
        throw new ApiError(409, "booking_payment_mismatch", "The quotation total does not match this payment.");
      }
      transaction.update(attemptRef, {
        razorpayPaymentId: paymentId,
        amount: payment.amount / 100,
        amountPaise: payment.amount,
        currency: payment.currency,
        paymentMethod: payment.method || null,
        paymentStatus: "Paid",
        status: "success",
        verifiedAt,
        transactionId: paymentId,
        updatedAt: verifiedAt,
      });
      transaction.update(bookingRef, bookingPaymentFields);
      if (!commissionSnapshot.exists) {
        const percent = commissionPercentFromSetting(commissionSettingSnapshot);
        const collectedAmount = payment.amount / 100;
        transaction.create(commissionRef, {
          bookingId: attempt.bookingId,
          customerId: attempt.customerId,
          tailorId: attempt.tailorId,
          paymentId,
          paymentAttemptId: attemptRef.id,
          paymentType: "advance",
          basis: "verified_payment",
          collectedAmount,
          percent,
          amount: Math.round((collectedAmount * percent / 100) * 100) / 100,
          commissionAmount: Math.round((collectedAmount * percent / 100) * 100) / 100,
          commissionRate: percent,
          tailorNetAmount: Math.round((collectedAmount - collectedAmount * percent / 100) * 100) / 100,
          status: "collected",
          createdAt: verifiedAt,
          updatedAt: verifiedAt,
        });
      }
      createVerifiedPaymentLedger(
        transaction,
        ledgerRef,
        ledgerSnapshot,
        commissionSettingSnapshot,
        currentAttempt,
        payment,
        "advance",
        verifiedAt,
      );
      return { alreadyVerified: false, bookingId: currentAttempt.bookingId, amount: payment.amount / 100 };
    });

    return res.json({
      verified: true,
      paymentStatus: "Advance Paid",
      bookingId: result.bookingId,
      amount: result.amount,
      currency: PAYMENT_CURRENCY,
      razorpayPaymentId: paymentId,
    });
  }));

  app.post("/api/payments/verify-balance", asyncRoute(async (req, res) => {
    const uid = await requireCustomer(auth, db, req);
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
    if (!orderId || !paymentId || !signature
      || typeof orderId !== "string" || typeof paymentId !== "string" || typeof signature !== "string"
      || Object.keys(req.body || {}).some((key) => !["razorpay_order_id", "razorpay_payment_id", "razorpay_signature"].includes(key))) {
      throw new ApiError(400, "invalid_request", "Razorpay order, payment, and signature are required.");
    }
    if (!verifiedOrderSignature(orderId, paymentId, signature, config.keySecret)) {
      throw new ApiError(400, "invalid_payment_signature", "The Razorpay payment signature is invalid.");
    }
    const matches = await db.collection(PAYMENT_COLLECTION).where("razorpayOrderId", "==", orderId).limit(2).get();
    if (matches.empty) throw new ApiError(404, "payment_attempt_not_found", "The payment order was not created by StitchHub.");
    if (matches.size !== 1) throw new ApiError(409, "ambiguous_order", "This Razorpay order is linked to multiple payment records.");
    const attemptRef = matches.docs[0].ref;
    const attempt = matches.docs[0].data();
    if (attempt.customerId !== uid || attempt.paymentType !== "balance") {
      throw new ApiError(403, "payment_not_owned", "This balance payment does not belong to your account.");
    }
    const payment = await razorpay.payments.fetch(paymentId);
    if (!validateProviderPayment(payment, attempt) || payment.id !== paymentId
      || payment.status !== "captured" || payment.captured !== true) {
      throw new ApiError(409, "payment_not_captured", "The balance payment has not been captured.");
    }

    const result = await db.runTransaction(async (transaction) => {
      const bookingRef = db.collection("bookings").doc(attempt.bookingId);
      const commissionRef = db.collection("commissions").doc(`payment_${attemptRef.id}_${paymentId}`);
      const ledgerRef = db.collection("paymentLedger").doc(paymentId);
      const commissionSettingRef = db.collection("platformSettings").doc("commission");
      const [attemptSnapshot, bookingSnapshot, commissionSettingSnapshot, commissionSnapshot, ledgerSnapshot] = await Promise.all([
        transaction.get(attemptRef),
        transaction.get(bookingRef),
        transaction.get(commissionSettingRef),
        transaction.get(commissionRef),
        transaction.get(ledgerRef),
      ]);
      if (!attemptSnapshot.exists || !bookingSnapshot.exists) {
        throw new ApiError(404, "payment_booking_not_found", "The payment attempt or booking no longer exists.");
      }
      const currentAttempt = attemptSnapshot.data();
      const booking = bookingSnapshot.data();
      if (currentAttempt.customerId !== uid || currentAttempt.razorpayOrderId !== orderId
        || booking.customerId !== uid || booking.tailorId !== currentAttempt.tailorId) {
        throw new ApiError(403, "payment_not_owned", "The balance payment no longer matches this booking.");
      }
      if (currentAttempt.status === "success" || currentAttempt.paymentStatus === "Paid") {
        if (currentAttempt.razorpayPaymentId !== paymentId) throw new ApiError(409, "duplicate_payment", "A different balance payment is already recorded.");
        const total = Number(booking.totalQuotationAmount ?? booking.totalAmount);
        const advance = Number(booking.advancePaidAmount ?? booking.advanceAmount ?? 0);
        const paidAmount = Math.round((advance + payment.amount / 100) * 100) / 100;
        const fullyPaid = Math.round(paidAmount * 100) === Math.round(total * 100);
        const verifiedAt = currentAttempt.verifiedAt || now();
        transaction.update(bookingRef, {
          paidAmount,
          balancePaidAmount: payment.amount / 100,
          balancePaymentStatus: "Paid",
          balancePaymentRequested: false,
          balancePaidAt: verifiedAt,
          remainingAmount: Math.max(0, Math.round((total - paidAmount) * 100) / 100),
          remainingBalance: Math.max(0, Math.round((total - paidAmount) * 100) / 100),
          paymentStatus: fullyPaid ? "Fully Paid" : "Balance Paid",
          razorpayBalancePaymentId: paymentId,
          balanceTransactionId: paymentId,
          paymentDate: verifiedAt,
          updatedAt: verifiedAt,
        });
        createVerifiedPaymentLedger(
          transaction,
          ledgerRef,
          ledgerSnapshot,
          commissionSettingSnapshot,
          currentAttempt,
          payment,
          "balance",
          currentAttempt.verifiedAt || now(),
        );
        return { alreadyVerified: true, bookingId: attempt.bookingId, amount: payment.amount / 100 };
      }
      const total = Number(booking.totalQuotationAmount ?? booking.totalAmount);
      const advance = Number(booking.advancePaidAmount ?? booking.advanceAmount ?? 0);
      const pendingBalance = Math.round((total - advance) * 100) / 100;
      if (!Number.isFinite(pendingBalance) || pendingBalance <= 0
        || Math.round(pendingBalance * 100) !== payment.amount
        || currentAttempt.amountPaise !== payment.amount) {
        throw new ApiError(409, "balance_amount_mismatch", "The balance payment amount no longer matches the booking.");
      }
      const verifiedAt = now();
      const paidAmount = Math.round((advance + payment.amount / 100) * 100) / 100;
      const fullyPaid = Math.round(paidAmount * 100) === Math.round(total * 100);
      transaction.update(attemptRef, {
        razorpayPaymentId: paymentId,
        transactionId: paymentId,
        paymentMethod: payment.method || null,
        paymentStatus: "Paid",
        status: "success",
        verifiedAt,
        updatedAt: verifiedAt,
      });
      transaction.update(bookingRef, {
        paidAmount,
        balancePaidAmount: payment.amount / 100,
        balancePaymentStatus: "Paid",
        balancePaymentRequested: false,
        balancePaidAt: verifiedAt,
        remainingAmount: Math.max(0, Math.round((total - paidAmount) * 100) / 100),
        remainingBalance: Math.max(0, Math.round((total - paidAmount) * 100) / 100),
        paymentStatus: fullyPaid ? "Fully Paid" : "Balance Paid",
        razorpayBalancePaymentId: paymentId,
        balanceTransactionId: paymentId,
        paymentDate: verifiedAt,
        updatedAt: verifiedAt,
      });
      if (!commissionSnapshot.exists) {
        const percent = commissionPercentFromSetting(commissionSettingSnapshot);
        const collectedAmount = payment.amount / 100;
        const commissionAmount = Math.round((collectedAmount * percent / 100) * 100) / 100;
        transaction.create(commissionRef, {
          bookingId: attempt.bookingId,
          customerId: attempt.customerId,
          tailorId: attempt.tailorId,
          paymentId,
          paymentAttemptId: attemptRef.id,
          paymentType: "balance",
          basis: "verified_payment",
          collectedAmount,
          percent,
          commissionRate: percent,
          amount: commissionAmount,
          commissionAmount,
          tailorNetAmount: Math.round((collectedAmount - commissionAmount) * 100) / 100,
          status: "collected",
          createdAt: verifiedAt,
          updatedAt: verifiedAt,
        });
      }
      createVerifiedPaymentLedger(
        transaction,
        ledgerRef,
        ledgerSnapshot,
        commissionSettingSnapshot,
        currentAttempt,
        payment,
        "balance",
        verifiedAt,
      );
      return { alreadyVerified: false, bookingId: attempt.bookingId, amount: payment.amount / 100 };
    });

    try {
      const bookingSnapshot = await db.collection("bookings").doc(result.bookingId).get();
      const bookingStatus = bookingSnapshot.exists
        ? String(bookingSnapshot.data().status || bookingSnapshot.data().orderStatus || "")
          .toLowerCase().replace(/[\s_-]/g, "")
        : "";
      if (["completed", "delivered"].includes(bookingStatus)) {
        await createEligibleSettlement(db, result.bookingId);
      }
    } catch (error) {
      console.error(JSON.stringify({
        event: "automatic_settlement_creation_failed",
        bookingId: result.bookingId,
        category: error.code || error.message || "UnknownError",
      }));
    }
    return res.json({ verified: true, paymentStatus: "Balance Paid", bookingId: result.bookingId,
      amount: result.amount, currency: PAYMENT_CURRENCY, razorpayPaymentId: paymentId });
  }));

  app.post("/api/payments/cancel", asyncRoute(async (req, res) => {
    const uid = await requireCustomer(auth, db, req);
    const { razorpay_order_id: orderId } = req.body || {};
    if (!orderId || typeof orderId !== "string"
      || Object.keys(req.body || {}).some((key) => key !== "razorpay_order_id")) {
      throw new ApiError(400, "invalid_request", "A valid Razorpay order ID is required.");
    }

    const matches = await db.collection(PAYMENT_COLLECTION)
      .where("razorpayOrderId", "==", orderId)
      .limit(2)
      .get();
    if (matches.empty) {
      throw new ApiError(404, "payment_attempt_not_found", "The payment order was not created by StitchHub.");
    }
    if (matches.size !== 1) {
      throw new ApiError(409, "ambiguous_order", "This Razorpay order is linked to multiple payment records.");
    }
    const attemptRef = matches.docs[0].ref;
    if (matches.docs[0].data().customerId !== uid) {
      throw new ApiError(403, "payment_not_owned", "This payment order does not belong to your account.");
    }

    const outcome = await db.runTransaction(async (transaction) => {
      const currentAttemptSnapshot = await transaction.get(attemptRef);
      if (!currentAttemptSnapshot.exists) {
        throw new ApiError(404, "payment_attempt_not_found", "The payment attempt no longer exists.");
      }
      const attempt = currentAttemptSnapshot.data();
      if (attempt.customerId !== uid || attempt.razorpayOrderId !== orderId) {
        throw new ApiError(403, "payment_not_owned", "This payment order does not belong to your account.");
      }
      if (typeof attempt.bookingId !== "string" || !attempt.bookingId || attempt.bookingId.includes("/")) {
        throw new ApiError(409, "booking_payment_mismatch", "The payment attempt is not linked to a valid booking.");
      }
      const bookingRef = db.collection("bookings").doc(attempt.bookingId);
      const bookingSnapshot = await transaction.get(bookingRef);
      if (!bookingSnapshot.exists) {
        throw new ApiError(404, "payment_booking_not_found", "The linked booking no longer exists.");
      }
      const booking = bookingSnapshot.data();
      if (booking.customerId !== uid || booking.tailorId !== attempt.tailorId) {
        throw new ApiError(409, "booking_payment_mismatch", "The payment attempt no longer matches its booking.");
      }
      if (isSuccessfulPaymentStatus(attempt.paymentStatus)
        || attempt.status === "success"
        || isSuccessfulPaymentStatus(booking.paymentStatus)
        || booking.advancePaymentStatus === "Paid") {
        return "paid";
      }
      if (attempt.paymentStatus === "Review Required" || attempt.status === "review_required") {
        return "review_required";
      }
      if (attempt.paymentStatus === "Failed" || attempt.status === "failed") {
        return "failed";
      }
      if (attempt.paymentStatus === "Cancelled" || attempt.status === "cancelled") {
        return "cancelled";
      }

      transaction.update(attemptRef, {
        paymentStatus: "Cancelled",
        status: "cancelled",
        cancelledAt: now(),
        updatedAt: now(),
      });
      return "cancelled";
    });

    return res.json({
      cancelled: outcome === "cancelled",
      paymentStatus: outcome === "paid"
        ? "Paid"
        : outcome === "review_required"
          ? "Review Required"
          : outcome === "failed"
            ? "Failed"
            : "Cancelled",
    });
  }));

  app.post("/api/admin/settlements/:id/approve", asyncRoute(async (req, res) => {
    const adminUid = await requireAdmin(auth, req);
    let result;
    try {
      result = await approveSettlement(db, req.params.id, adminUid);
    } catch (error) {
      if (error.message === "Settlement not found") {
        throw new ApiError(404, "settlement_not_found", error.message);
      }
      if (error.message === "Booking not found") {
        throw new ApiError(404, "booking_not_found", error.message);
      }
      if ([
        "Settlement is not awaiting admin approval",
        "Customer acceptance is missing or the delivery is disputed",
        "Settlement identity does not match the booking",
        "Tailor bank details must be verified before payout approval",
        "A captured payment has an invalid amount",
        "Captured payment amount is invalid",
        "Captured payment does not match the booking",
        "Duplicate payment ledger records conflict",
        "Customer balance or settlement breakdown does not match captured payments",
      ].includes(error.message)) {
        throw new ApiError(409, "payout_not_approvable", error.message);
      }
      throw error;
    }
    return res.json({
      ...result,
      providerConfigured: false,
      releaseMessage: "Approval is recorded, but no payout provider is configured. No money was transferred.",
    });
  }));

  app.post("/api/admin/settlements/:id/release", asyncRoute(async (req, res) => {
    await requireAdmin(auth, req);
    throw new ApiError(
      503,
      "payout_provider_unavailable",
      "Payout release is disabled because no RazorpayX or Razorpay Route capability is configured.",
    );
  }));

  app.post("/api/admin/settlements/:id/pay", asyncRoute(async (req, res) => {
    const adminUid = await requireAdmin(auth, req);
    const body = req.body || {};
    const parsedTransferDate = typeof body.transferDate === "string"
      && /^\d{4}-\d{2}-\d{2}$/.test(body.transferDate)
      ? new Date(`${body.transferDate}T00:00:00.000Z`)
      : null;
    if (Object.keys(body).some((key) => ![
      "reference", "amountPaise", "transferDate", "transferCompleted",
    ].includes(key))
      || typeof body.reference !== "string"
      || !/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,119}$/.test(body.reference.trim())
      || !Number.isSafeInteger(body.amountPaise)
      || !parsedTransferDate
      || Number.isNaN(parsedTransferDate.getTime())
      || parsedTransferDate.toISOString().slice(0, 10) !== body.transferDate
      || body.transferDate > new Date().toISOString().slice(0, 10)
      || body.transferCompleted !== true) {
      throw new ApiError(
        400,
        "invalid_payout_record",
        "Provide the completed transfer reference, exact payout amount, transfer date, and completion confirmation.",
      );
    }
    try {
      const result = await recordSettlementPayout(db, req.params.id, adminUid, {
        reference: body.reference.trim(),
        amountPaise: body.amountPaise,
        transferDate: body.transferDate,
      });
      return res.json({
        ...result,
        message: "The completed external bank transfer was recorded. StitchHub did not initiate the transfer.",
      });
    } catch (error) {
      if (error.message === "Settlement not found") {
        throw new ApiError(404, "settlement_not_found", error.message);
      }
      if ([
        "A different payout has already been recorded",
        "Settlement must be approved before recording a payout",
        "Payout amount does not match the approved tailor payable",
        "Tailor bank details must be verified before recording a payout",
      ].includes(error.message)) {
        throw new ApiError(409, "payout_not_recordable", error.message);
      }
      throw error;
    }
  }));

  app.get("/api/admin/settlements", asyncRoute(async (req, res) => {
    await requireAdmin(auth, req);
    const snapshot = await db.collection("tailorSettlements").get();
    const records = await Promise.all(snapshot.docs.map(async (entry) => {
        const settlement = entry.data();
        const [customerSnapshot, tailorSnapshot] = await Promise.all([
          db.collection("users").doc(settlement.customerId).get(),
          db.collection("users").doc(settlement.tailorId).get(),
        ]);
        const customer = customerSnapshot.exists ? customerSnapshot.data() : {};
        const tailor = tailorSnapshot.exists ? tailorSnapshot.data() : {};
        return {
          id: entry.id,
          ...settlement,
          createdAt: timestampIso(settlement.createdAt),
          updatedAt: timestampIso(settlement.updatedAt),
          payoutDate: timestampIso(settlement.payoutDate),
          payoutApprovedAt: timestampIso(settlement.payoutApprovedAt),
          customerName: customer.fullName || customer.name || settlement.customerId,
          tailorName: tailor.fullName || tailor.name || settlement.tailorId,
        };
      }));
    records.sort((left, right) => {
        const leftDate = timestampIso(left.updatedAt || left.createdAt) || "";
        const rightDate = timestampIso(right.updatedAt || right.createdAt) || "";
        return rightDate.localeCompare(leftDate);
    });
    const paise = (settlement, paiseField, rupeeField) =>
      typeof settlement[paiseField] === "number"
        ? settlement[paiseField]
        : (typeof settlement[rupeeField] === "number"
          ? Math.round(settlement[rupeeField] * 100)
          : 0);
    const summary = records.reduce((totals, settlement) => {
      const status = settlement.payoutStatus || "pending";
      const commissionPaise = paise(settlement, "commissionPaise", "commissionAmount");
      const payablePaise = paise(settlement, "tailorPayablePaise", "tailorPayable");
      totals.commissionDeductedPaise += commissionPaise;
      if (status === "pending_admin_approval" || status === "eligible") {
        totals.eligiblePayoutCount += 1;
        totals.eligiblePayablePaise += payablePaise;
      }
      if (status === "paid") totals.totalPayoutsReleasedPaise += payablePaise;
      return totals;
    }, {
      eligiblePayoutCount: 0,
      eligiblePayablePaise: 0,
      commissionDeductedPaise: 0,
      totalPayoutsReleasedPaise: 0,
    });
    return res.json({ records, summary });
  }));

  app.get("/api/admin/tailor-payments", asyncRoute(async (req, res) => {
    await requireAdmin(auth, req);
    const pageSize = 100;
    const cursor = typeof req.query.cursor === "string" ? req.query.cursor : null;
    let bookingsQuery = db.collection("bookings").limit(pageSize);
    if (cursor) {
      const cursorSnapshot = await db.collection("bookings").doc(cursor).get();
      if (!cursorSnapshot.exists) {
        throw new ApiError(400, "invalid_cursor", "The tailor payment cursor is invalid.");
      }
      bookingsQuery = bookingsQuery.startAfter(cursorSnapshot);
    }

    const [bookingsSnapshot, commissionSettingSnapshot] = await Promise.all([
      bookingsQuery.get(),
      db.collection("platformSettings").doc("commission").get(),
    ]);
    const configuredCommission = Number(
      commissionSettingSnapshot.exists
        ? commissionSettingSnapshot.data().percent
        : DEFAULT_COMMISSION_PERCENT,
    );
    if (!Number.isFinite(configuredCommission) || configuredCommission < 0 || configuredCommission > 100) {
      throw new ApiError(503, "commission_configuration_invalid", "The configured commission percentage is invalid.");
    }

    const records = await Promise.all(bookingsSnapshot.docs.map(async (bookingDoc) => {
      const booking = bookingDoc.data();
      const isDeliveredOrCompleted = [
        booking.deliveryStatus,
        booking.status,
        booking.orderStatus,
        booking.stage,
      ].some((value) => ["delivered", "completed"].includes(normalizedBookingStatus(value)));
      if (!isDeliveredOrCompleted
        || typeof booking.customerId !== "string"
        || typeof booking.tailorId !== "string") return null;

      const [
        settlementSnapshot,
        ledgerSnapshot,
        paymentAttemptsSnapshot,
        customerSnapshot,
        tailorUserSnapshot,
        tailorSnapshot,
        bankProfileSnapshot,
      ] = await Promise.all([
        db.collection("tailorSettlements").doc(bookingDoc.id).get(),
        db.collection("paymentLedger").where("bookingId", "==", bookingDoc.id).get(),
        db.collection(PAYMENT_COLLECTION).where("bookingId", "==", bookingDoc.id).get(),
        db.collection("users").doc(booking.customerId).get(),
        db.collection("users").doc(booking.tailorId).get(),
        db.collection("tailors").doc(booking.tailorId).get(),
        db.collection("tailorPayoutProfiles").doc(booking.tailorId).get(),
      ]);

      const settlement = settlementSnapshot.exists ? settlementSnapshot.data() : null;
      const paymentIds = new Map();
      const ledgerPaymentIds = new Set();
      let amountReceivedPaise = 0;
      const capturedByType = { advance: 0, balance: 0 };
      let paymentDataInvalid = false;
      for (const paymentDoc of ledgerSnapshot.docs) {
        const payment = paymentDoc.data();
        if (payment.paymentStatus !== "captured"
          || !["advance", "balance"].includes(payment.paymentType)) continue;
        const paymentId = payment.razorpayPaymentId || paymentDoc.id;
        const amountPaise = payment.capturedAmountPaise ?? payment.amountPaise;
        ledgerPaymentIds.add(paymentId);
        const duplicate = paymentIds.get(paymentId);
        if (duplicate) {
          if (duplicate.paymentType !== payment.paymentType
            || duplicate.amountPaise !== amountPaise) {
            paymentDataInvalid = true;
          }
          continue;
        }
        paymentIds.set(paymentId, {
          paymentType: payment.paymentType,
          amountPaise,
        });
        if (payment.bookingId !== bookingDoc.id
          || (payment.customerUid && payment.customerUid !== booking.customerId)
          || (payment.tailorUid && payment.tailorUid !== booking.tailorId)
          || (payment.capturedAmountPaise !== undefined
            && payment.amountPaise !== undefined
            && payment.capturedAmountPaise !== payment.amountPaise)
          || !Number.isSafeInteger(amountPaise)
          || amountPaise <= 0
          || !Number.isSafeInteger(amountReceivedPaise + amountPaise)) {
          paymentDataInvalid = true;
          continue;
        }
        amountReceivedPaise += amountPaise;
        capturedByType[payment.paymentType] += amountPaise;
      }
      const totalAmount = Number(booking.totalQuotationAmount ?? booking.totalAmount);
      const totalBookingAmountPaise = Number.isFinite(totalAmount)
        && totalAmount > 0
        && Math.abs(totalAmount * 100 - Math.round(totalAmount * 100)) <= 0.001
        ? Math.round(totalAmount * 100)
        : null;
      const paymentCollectionComplete = !paymentDataInvalid
        && Number.isSafeInteger(totalBookingAmountPaise)
        && amountReceivedPaise === totalBookingAmountPaise;
      const acceptanceStatus = normalizedBookingStatus(
        booking.deliveryAcceptanceStatus || booking.acceptanceStatus,
      );
      const hasAcceptance = ["accepted", "autoaccepted"].includes(acceptanceStatus);
      const disputed = acceptanceStatus === "disputed" || booking.deliveryDisputeStatus === "open";
      let payoutStatus = settlement?.payoutStatus || booking.payoutStatus || "pending_customer_confirmation";
      if (payoutStatus === "eligible") payoutStatus = "pending_admin_approval";
      if (disputed) payoutStatus = "disputed";
      else if (acceptanceStatus === "disputeupheld") payoutStatus = "on_hold";
      else if (hasAcceptance && !paymentCollectionComplete) {
        payoutStatus = "payment_incomplete";
      } else if (!settlement && hasAcceptance && paymentCollectionComplete) {
        payoutStatus = "settlement_pending";
      } else if (!hasAcceptance && !["paid", "approved_pending_provider"].includes(payoutStatus)) {
        payoutStatus = "pending_customer_confirmation";
      }

      const commissionPercent = Number(settlement?.commissionPercent ?? configuredCommission);
      const commissionableAmountPaise = settlement?.commissionableAmountPaise
        ?? (paymentCollectionComplete ? amountReceivedPaise : 0);
      const commissionAmountPaise = settlement?.commissionPaise
        ?? (paymentCollectionComplete ? Math.round(commissionableAmountPaise * commissionPercent / 100) : 0);
      const tailorPayoutAmountPaise = settlement?.tailorPayablePaise
        ?? (paymentCollectionComplete ? amountReceivedPaise - commissionAmountPaise : 0);
      const toPaise = (value) => Number.isFinite(Number(value)) && Number(value) >= 0
        ? Math.round(Number(value) * 100)
        : null;
      const customer = customerSnapshot.exists ? customerSnapshot.data() : {};
      const tailorUser = tailorUserSnapshot.exists ? tailorUserSnapshot.data() : {};
      const tailor = tailorSnapshot.exists ? tailorSnapshot.data() : {};

      return {
        bookingId: bookingDoc.id,
        settlementId: settlementSnapshot.exists ? bookingDoc.id : null,
        customerName: booking.customerDetails?.fullName || customer.fullName || customer.name || booking.customerId || "—",
        tailorName: booking.tailorName || tailor.shopName || tailorUser.fullName || tailorUser.name || booking.tailorId || "—",
        customerId: booking.customerId || null,
        tailorId: booking.tailorId || null,
        orderStatus: booking.status || booking.orderStatus || "—",
        totalBookingAmountPaise,
        amountReceivedPaise,
        remainingBalancePaise: totalBookingAmountPaise === null
          ? null
          : Math.max(0, totalBookingAmountPaise - amountReceivedPaise),
        capturedAdvancePaise: capturedByType.advance,
        capturedBalancePaise: capturedByType.balance,
        paymentCollectionComplete,
        paymentDataInvalid,
        ledgerRecoveryRequired: paymentAttemptsSnapshot.docs.some((attemptDoc) => {
          const attempt = attemptDoc.data();
          const paymentId = attempt.razorpayPaymentId || attempt.transactionId;
          return (!attempt.paymentType || ["advance", "balance"].includes(String(attempt.paymentType).toLowerCase()))
            && (attempt.paymentStatus === "Paid" || attempt.status === "success")
            && paymentId
            && !ledgerPaymentIds.has(paymentId);
        }),
        stitchingChargesPaise: toPaise(booking.stitchingCharges),
        designChargesPaise: toPaise(booking.designCharges),
        fabricChargesPaise: toPaise(booking.fabricCharges),
        deliveryChargesPaise: toPaise(booking.deliveryCharges),
        commissionPercent,
        commissionAmountPaise,
        tailorPayoutAmountPaise,
        acceptanceStatus: booking.deliveryAcceptanceStatus || "not_started",
        disputeReason: booking.deliveryDisputeReason || null,
        acceptanceType: booking.deliveryAcceptedBy === "scheduled_job"
          ? "automatic"
          : booking.deliveryAcceptedBy === "customer"
            ? "manual"
            : booking.deliveryAcceptedBy === "admin_resolution" ? "admin_resolution" : null,
        acceptanceAt: timestampIso(booking.customerAcceptedAt || booking.autoAcceptedAt),
        deliveredAt: timestampIso(booking.deliveredAt),
        deliveryAcceptanceDeadline: timestampIso(booking.deliveryAcceptanceDeadline),
        payoutStatus,
        beneficiaryVerified: bankProfileSnapshot.exists
          && bankProfileSnapshot.data().verificationStatus === "verified",
        payoutApprovedBy: settlement?.payoutApprovedBy || null,
        payoutApprovedAt: timestampIso(settlement?.payoutApprovedAt),
        payoutTransactionId: settlement?.payoutTransactionId || null,
        payoutDate: timestampIso(settlement?.payoutDate),
      };
    }));

    const visibleRecords = records.filter(Boolean);
    visibleRecords.sort((left, right) => String(right.acceptanceAt || "").localeCompare(String(left.acceptanceAt || "")));
    const nextCursor = bookingsSnapshot.docs.length === pageSize
      ? bookingsSnapshot.docs[bookingsSnapshot.docs.length - 1].id
      : null;
    return res.json({ records: visibleRecords, nextCursor });
  }));

  app.post("/api/admin/bookings/:bookingId/backfill-payment-ledger", asyncRoute(async (req, res) => {
    const adminUid = await requireAdmin(auth, req);
    const bookingId = req.params.bookingId;
    if (typeof bookingId !== "string" || !bookingId || bookingId.includes("/")) {
      throw new ApiError(400, "invalid_booking_id", "A valid booking ID is required.");
    }
    console.info(JSON.stringify({
      event: "payment_ledger_recovery_started",
      bookingId,
      adminUid,
    }));
    return res.json(await recoverBookingPaymentLedger({ db, razorpay, bookingId, now }));
  }));

  app.post("/api/admin/bookings/:bookingId/reconcile-settlement", asyncRoute(async (req, res) => {
    const adminUid = await requireAdmin(auth, req);
    const bookingId = req.params.bookingId;
    if (typeof bookingId !== "string" || !bookingId || bookingId.includes("/")) {
      throw new ApiError(400, "invalid_booking_id", "A valid booking ID is required.");
    }
    console.info(JSON.stringify({
      event: "settlement_reconcile_booking_started",
      bookingId,
      adminUid,
    }));
    const result = await createEligibleSettlement(db, bookingId);
    if (!result.eligible) {
      console.warn(JSON.stringify({
        event: "settlement_reconcile_booking_ineligible",
        bookingId,
        reason: result.reason || "not_eligible",
      }));
    }
    return res.json(result);
  }));

  app.post("/api/admin/settlements/reconcile", asyncRoute(async (req, res) => {
    await requireAdmin(auth, req);
    console.info(JSON.stringify({ event: "settlement_reconcile_admin_authorized" }));
    const pageSize = 100;
    const requestedCursor = typeof req.body?.cursor === "string" ? req.body.cursor : null;
    let query = db.collection("bookings").limit(pageSize);
    if (requestedCursor) {
      const cursorSnapshot = await db.collection("bookings").doc(requestedCursor).get();
      if (!cursorSnapshot.exists) {
        throw new ApiError(400, "invalid_reconcile_cursor", "The reconciliation cursor is invalid.");
      }
      query = query.startAfter(cursorSnapshot);
    }

    const bookingsSnapshot = await query.get();
    let checked = 0;
    let eligible = 0;
    let created = 0;
    let existing = 0;
    let skipped = 0;
    const failed = [];
    for (const bookingDoc of bookingsSnapshot.docs) {
      const booking = bookingDoc.data();
      const isDelivered = bookingIsDelivered(booking);
      const isCompleted = [booking.status, booking.orderStatus, booking.stage]
        .some((value) => normalizedBookingStatus(value) === "completed");
      if (!isDelivered && !isCompleted) continue;
      checked += 1;
      try {
        const acceptanceStatus = normalizedBookingStatus(
          booking.deliveryAcceptanceStatus ?? booking.acceptanceStatus,
        );
        if (isDelivered
          && (!["awaitingcustomer", "accepted", "autoaccepted", "disputed", "disputeupheld", "disputerejected"].includes(acceptanceStatus)
            || !dateOrNull(booking.deliveredAt || booking.deliveryDate)
            || !dateOrNull(booking.deliveryAcceptanceDeadline || booking.acceptanceDeadline))) {
          const initialized = await initializeDeliveryAcceptance(db, bookingDoc.id, null, now);
          if (initialized.deliveryAcceptanceStatus === "disputed") {
            skipped += 1;
            failed.push({ bookingId: bookingDoc.id, reason: "delivery_dispute_requires_review" });
            continue;
          }
        }
        const existingSettlement = await db.collection("tailorSettlements").doc(bookingDoc.id).get();
        if (existingSettlement.exists) {
          existing += 1;
          continue;
        }
        const result = await createEligibleSettlement(db, bookingDoc.id);
        if (result.alreadyExists) existing += 1;
        else if (result.eligible) {
          eligible += 1;
          created += 1;
        } else {
          skipped += 1;
          failed.push({ bookingId: bookingDoc.id, reason: result.reason || "not_eligible" });
        }
      } catch (error) {
        skipped += 1;
        failed.push({ bookingId: bookingDoc.id, reason: error.code || error.message || "reconciliation_failed" });
      }
    }
    const nextCursor = bookingsSnapshot.docs.length === pageSize
      ? bookingsSnapshot.docs[bookingsSnapshot.docs.length - 1].id
      : null;
    console.info(JSON.stringify({
      event: "settlement_reconcile_complete",
      bookingsChecked: checked,
      eligibleBookingsFound: eligible,
      settlementsCreated: created,
      settlementsAlreadyExisting: existing,
      ineligibleBookings: skipped,
    }));
    return res.json({
      bookingsChecked: checked,
      eligibleBookingsFound: eligible,
      settlementsCreated: created,
      settlementsAlreadyExisting: existing,
      ineligibleBookings: skipped,
      failedRecords: failed,
      nextCursor,
    });
  }));

  app.get("/api/admin/tailor-bank/:uid", asyncRoute(async (req, res) => {
    const authorization = req.headers.authorization || "";
    const idToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!idToken) throw new ApiError(401, "login_required", "Login required.");
    const decoded = await auth.verifyIdToken(idToken);
    if (decoded.admin !== true || decoded.role !== "admin") {
      throw new ApiError(403, "admin_required", "Admin access required.");
    }
    const snapshot = await db.collection("tailorPayoutProfiles").doc(req.params.uid).get();
    if (!snapshot.exists) return res.json({ exists: false });
    const profile = snapshot.data();
    return res.json({
      exists: true,
      accountHolderName: profile.accountHolderName || "",
      bankName: profile.bankName || "",
      accountNumber: decryptPayoutValue(profile.accountNumberEncrypted),
      ifsc: profile.ifsc || "",
      upiId: profile.upiId || "",
      verificationStatus: profile.verificationStatus,
    });
  }));

  app.get("/api/admin/tailor-bank-details", asyncRoute(async (req, res) => {
    const uid = await requireAdmin(auth, req);
    const status = req.query.status === "all" ? null : (req.query.status || "pending");
    let query = db.collection("tailorPayoutProfiles");
    if (status) query = query.where("verificationStatus", "==", status);
    const snapshot = await query.get();
    const records = await Promise.all(snapshot.docs.map(async (profileDoc) => {
      const profile = profileDoc.data();
      const tailorId = profileDoc.id;
      const [userSnapshot, tailorSnapshot] = await Promise.all([
        db.collection("users").doc(tailorId).get(),
        db.collection("tailors").doc(tailorId).get(),
      ]);
      const submitted = profile.submittedAt || profile.createdAt || null;
      return {
        tailorId,
        tailorName: userSnapshot.exists
          ? (userSnapshot.data().fullName || userSnapshot.data().name || "")
          : (tailorSnapshot.exists ? (tailorSnapshot.data().shopName || "") : ""),
        accountHolderName: profile.accountHolderName || "",
        bankName: profile.bankName || "",
        accountNumberMasked: `****${profile.accountNumberLast4 || ""}`,
        ifsc: profile.ifsc || "",
        submittedAt: timestampIso(submitted),
        verificationStatus: profile.verificationStatus || "pending",
        rejectionReason: profile.rejectionReason || null,
      };
    }));
    records.sort((left, right) => String(right.submittedAt || "").localeCompare(String(left.submittedAt || "")));
    return res.json({ records });
  }));

  app.get("/api/admin/tailor-bank-details/:tailorId", asyncRoute(async (req, res) => {
    await requireAdmin(auth, req);
    const tailorId = req.params.tailorId;
    const snapshot = await db.collection("tailorPayoutProfiles").doc(tailorId).get();
    if (!snapshot.exists) throw new ApiError(404, "bank_details_not_found", "Bank details not found.");
    const profile = snapshot.data();
    const [userSnapshot, tailorSnapshot] = await Promise.all([
      db.collection("users").doc(tailorId).get(),
      db.collection("tailors").doc(tailorId).get(),
    ]);
    return res.json({
      tailorId,
      tailorName: userSnapshot.exists
        ? (userSnapshot.data().fullName || userSnapshot.data().name || "")
        : (tailorSnapshot.exists ? (tailorSnapshot.data().shopName || "") : ""),
      accountHolderName: profile.accountHolderName || "",
      bankName: profile.bankName || "",
      accountNumber: decryptPayoutValue(profile.accountNumberEncrypted),
      ifsc: profile.ifsc || "",
      submittedAt: timestampIso(profile.submittedAt || profile.createdAt || null),
      verificationStatus: profile.verificationStatus || "pending",
      rejectionReason: profile.rejectionReason || null,
    });
  }));

  app.patch("/api/admin/tailor-bank-details/:tailorId/verify", asyncRoute(async (req, res) => {
    const adminUid = await requireAdmin(auth, req);
    await db.collection("tailorPayoutProfiles").doc(req.params.tailorId).set({
      verificationStatus: "verified",
      rejectionReason: null,
      verifiedBy: adminUid,
      verificationUpdatedAt: new Date(),
      updatedAt: new Date(),
    }, { merge: true });
    return res.json({ verificationStatus: "verified" });
  }));

  app.patch("/api/admin/tailor-bank-details/:tailorId/reject", asyncRoute(async (req, res) => {
    const adminUid = await requireAdmin(auth, req);
    const reason = typeof req.body?.rejectionReason === "string" ? req.body.rejectionReason.trim() : "";
    if (!reason || reason.length > 500) {
      throw new ApiError(400, "rejection_reason_required", "A valid rejection reason is required.");
    }
    await db.collection("tailorPayoutProfiles").doc(req.params.tailorId).set({
      verificationStatus: "rejected",
      rejectionReason: reason,
      verifiedBy: adminUid,
      verificationUpdatedAt: new Date(),
      updatedAt: new Date(),
    }, { merge: true });
    return res.json({ verificationStatus: "rejected" });
  }));

  app.post("/api/admin/tailor-bank/:uid/verify", asyncRoute(async (req, res) => {
    const authorization = req.headers.authorization || "";
    const idToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!idToken) throw new ApiError(401, "login_required", "Login required.");
    const decoded = await auth.verifyIdToken(idToken);
    if (decoded.admin !== true || decoded.role !== "admin") {
      throw new ApiError(403, "admin_required", "Admin access required.");
    }
    const status = req.body?.verificationStatus;
    if (!["pending", "verified", "rejected"].includes(status)) {
      throw new ApiError(400, "invalid_verification_status", "Invalid verification status.");
    }
    const reason = typeof req.body?.rejectionReason === "string" ? req.body.rejectionReason.trim() : "";
    if (status === "rejected" && (!reason || reason.length > 500)) {
      throw new ApiError(400, "rejection_reason_required", "A rejection reason is required.");
    }
    await db.collection("tailorPayoutProfiles").doc(req.params.uid).set({
      verificationStatus: status,
      ...(status === "rejected" ? { rejectionReason: reason } : { rejectionReason: null }),
      verifiedBy: decoded.uid,
      verificationUpdatedAt: new Date(),
      updatedAt: new Date(),
    }, { merge: true });
    return res.json({ verificationStatus: status });
  }));

  app.use((req, res) => res.status(404).json({
    error: {
      code: "route_not_found",
      message: `Unknown route: ${req.method} ${req.originalUrl}`,
    },
  }));

  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    const status = Number(error.status) || (error.type === "entity.parse.failed" ? 400 : 500);
    if (status >= 500) logPaymentApiError(_req, error, status);
    const safeCode = typeof error.code === "string"
      && /^[a-z0-9._/-]{1,80}$/i.test(error.code)
      ? error.code
      : "internal_error";
    res.status(status).json({
      error: {
        code: status >= 500 ? safeCode : (error.code || "internal_error"),
        message: status >= 500
          ? (error.code === "payout_encryption_unconfigured"
            ? "Payout bank detail encryption is not configured."
            : "The payment request could not be completed.")
          : error.message,
      },
    });
  });

  return app;
}

async function requireCustomer(auth, db, req) {
  const authorization = req.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new ApiError(401, "authentication_required", "A Firebase ID token is required.");

  let decoded;
  try {
    decoded = await auth.verifyIdToken(match[1]);
  } catch {
    throw new ApiError(401, "invalid_auth_token", "The Firebase ID token is invalid or expired.");
  }

  const userSnapshot = await db.collection("users").doc(decoded.uid).get();
  if (!userSnapshot.exists
    || userSnapshot.data().role !== "customer"
    || userSnapshot.data().accountStatus !== "active") {
    throw new ApiError(403, "customer_account_required", "An active customer account is required to pay.");
  }
  return decoded.uid;
}

async function requireTailor(auth, db, req) {
  const authorization = req.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new ApiError(401, "authentication_required", "A Firebase ID token is required.");

  let decoded;
  try {
    decoded = await auth.verifyIdToken(match[1]);
  } catch {
    throw new ApiError(401, "invalid_auth_token", "The Firebase ID token is invalid or expired.");
  }

  const userSnapshot = await db.collection("users").doc(decoded.uid).get();
  const tailorSnapshot = await db.collection("tailors").doc(decoded.uid).get();
  if (!userSnapshot.exists
    || userSnapshot.data().role !== "tailor"
    || userSnapshot.data().accountStatus !== "active"
    || !tailorSnapshot.exists
    || tailorSnapshot.data().verificationStatus !== "approved") {
    throw new ApiError(403, "tailor_account_required", "An active approved tailor account is required.");
  }
  return decoded.uid;
}

async function requireAdmin(auth, req) {
  const authorization = req.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new ApiError(401, "authentication_required", "A Firebase ID token is required.");
  let decoded;
  try {
    decoded = await auth.verifyIdToken(match[1]);
  } catch {
    throw new ApiError(401, "invalid_auth_token", "The Firebase ID token is invalid or expired.");
  }
  if (decoded.admin !== true || decoded.role !== "admin") {
    throw new ApiError(403, "admin_required", "Admin access required.");
  }
  return decoded.uid;
}

async function markAttemptFailed(db, attemptRef, payment, now) {
  await db.runTransaction(async (transaction) => {
    const currentSnapshot = await transaction.get(attemptRef);
    if (!currentSnapshot.exists
      || isSuccessfulPaymentStatus(currentSnapshot.data().paymentStatus)
      || currentSnapshot.data().status === "success") return;
    transaction.update(attemptRef, {
      razorpayPaymentId: payment.id,
      transactionId: payment.id,
      paymentMethod: payment.method || null,
      paymentStatus: "Failed",
      status: "failed",
      updatedAt: now(),
    });
  });
}

async function startServer() {
  const config = readConfig();
  const { db, auth } = getFirebaseAdmin();
  await validateFirebaseAdminCredentials();
  const razorpay = new Razorpay({ key_id: config.keyId, key_secret: config.keySecret });
  const app = createApp({ db, auth, razorpay, config });
  const server = app.listen(config.port, "0.0.0.0", () => {
    console.log(`StitchHub payment API listening on 0.0.0.0:${config.port}`);
  });
  server.on("error", (error) => {
    logStartupFailure(error, config.port);
    process.exitCode = 1;
  });

  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return server;
}

if (require.main === module) {
  startServer().catch((error) => {
    logStartupFailure(error, Number(process.env.PORT) || 3001);
    process.exitCode = 1;
  });
}

module.exports = {
  ApiError,
  attemptDocumentId,
  createApp,
  readConfig,
  verifiedOrderSignature,
  verifiedWebhookSignature,
};
