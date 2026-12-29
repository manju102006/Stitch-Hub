const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
const app = admin.initializeApp({ projectId }, `razorpay-webhook-tests-${Date.now()}`);
const db = app.firestore();
const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
const functionsHost = process.env.FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001";
const testId = `razorpay-webhook-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const bookingId = `${testId}-booking`;
const attemptId = `${testId}-attempt`;
const orderId = `${testId}-order`;
const customerId = `${testId}-customer`;
const tailorId = `${testId}-tailor`;
const bookingRef = db.collection("bookings").doc(bookingId);
const attemptRef = db.collection("payments").doc(attemptId);
const balanceBookingId = `${testId}-balance-booking`;
const balanceAttemptId = `${testId}-balance-attempt`;
const balanceOrderId = `${testId}-balance-order`;
const balancePaymentId = `${testId}-balance-captured`;
const balanceAdvancePaymentId = `${testId}-advance-captured`;
const balanceBookingRef = db.collection("bookings").doc(balanceBookingId);
const balanceAttemptRef = db.collection("payments").doc(balanceAttemptId);
const balanceAdvanceLedgerRef = db.collection("paymentLedger").doc(balanceAdvancePaymentId);
const balanceSettlementRef = db.collection("tailorSettlements").doc(balanceBookingId);
const eventRefs = [];
const endpoint = `http://${functionsHost}/${projectId}/us-central1/razorpayWebhook`;
let appDeleted = false;

async function deleteTestApp() {
  if (appDeleted) return;
  appDeleted = true;
  await app.delete();
}

function createPayload(eventType, paymentId, status, options = {}) {
  return JSON.stringify({
    id: `${testId}-${eventType}`,
    event: eventType,
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: options.orderId || orderId,
          amount: options.amount || 2500,
          currency: "INR",
          status,
          captured: options.captured ?? (status === "captured"),
          method: "card"
        }
      }
    }
  });
}

async function sendWebhook(rawBody, eventId, signatureOverride) {
  const signature = signatureOverride ||
    crypto.createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Razorpay-Signature": signature,
      "X-Razorpay-Event-Id": eventId
    },
    body: rawBody
  });
  return { response, body: await response.json() };
}

async function waitForSnapshot(reference, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = await reference.get();
    if (snapshot.exists) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${reference.path}.`);
}

async function main() {
  assert.ok(webhookSecret, "Set RAZORPAY_WEBHOOK_SECRET for the emulator test.");
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Run this test with the Firestore emulator.");

  await Promise.all([
    bookingRef.set({
      customerId,
      tailorId,
      status: "Awaiting Payment",
      paymentStatus: "Awaiting Payment",
      quotationStatus: "Accepted",
      quotationBookingId: bookingId,
      quotationCustomerId: customerId,
      quotationTailorId: tailorId,
      quotationVisibility: "customer",
      quotationVersion: 1,
      advanceAmount: 25,
      totalAmount: 125,
    }),
    attemptRef.set({
      bookingId,
      quotationId: `${bookingId}:v1`,
      customerId,
      tailorId,
      amount: 25,
      amountPaise: 2500,
      currency: "INR",
      razorpayOrderId: orderId,
      paymentStatus: "Created",
      status: "created"
    }),
    balanceBookingRef.set({
      customerId,
      tailorId,
      status: "Delivered",
      paymentStatus: "Advance Paid",
      totalAmount: 1100,
      totalQuotationAmount: 1100,
      advanceAmount: 440,
      advancePaidAmount: 440,
      balancePaymentStatus: "Requested",
      remainingAmount: 660,
      remainingBalance: 660,
      deliveryAcceptanceStatus: "accepted",
      customerAcceptedAt: new Date(),
    }),
    balanceAttemptRef.set({
      bookingId: balanceBookingId,
      customerId,
      tailorId,
      paymentType: "balance",
      amount: 660,
      amountPaise: 66000,
      currency: "INR",
      razorpayOrderId: balanceOrderId,
      paymentStatus: "Created",
      status: "created",
    }),
    balanceAdvanceLedgerRef.set({
      bookingId: balanceBookingId,
      customerUid: customerId,
      tailorUid: tailorId,
      razorpayPaymentId: balanceAdvancePaymentId,
      paymentType: "advance",
      paymentStatus: "captured",
      amountPaise: 44000,
      capturedAmountPaise: 44000,
    })
  ]);

  try {
    const failedPayload = createPayload("payment.failed", `${testId}-failed`, "failed");
    const invalid = await sendWebhook(failedPayload, `${testId}-invalid`, "0".repeat(64));
    assert.equal(invalid.response.status, 401);
    assert.equal((await attemptRef.get()).data().paymentStatus, "Created");

    const failedEventId = `${testId}-failed`;
    const failed = await sendWebhook(failedPayload, failedEventId);
    assert.equal(failed.response.status, 200);
    assert.equal(failed.body.outcome, "failed");
    assert.equal((await attemptRef.get()).data().paymentStatus, "Failed");
    assert.equal((await bookingRef.get()).data().paymentStatus, "Awaiting Payment");
    assert.equal((await db.collection("paymentLedger").doc(`${testId}-failed`).get()).exists, false);

    const uncapturedPayload = createPayload(
      "payment.captured",
      `${testId}-uncaptured`,
      "captured",
      { captured: false },
    );
    const uncaptured = await sendWebhook(uncapturedPayload, `${testId}-uncaptured-event`);
    assert.equal(uncaptured.response.status, 400);
    assert.equal((await db.collection("paymentLedger").doc(`${testId}-uncaptured`).get()).exists, false);

    const capturedPayload = createPayload("payment.captured", `${testId}-captured`, "captured");
    const capturedEventId = `${testId}-captured`;
    const captured = await sendWebhook(capturedPayload, capturedEventId);
    assert.equal(captured.response.status, 200);
    assert.equal(captured.body.outcome, "captured");
    const advanceAttempt = await attemptRef.get();
    assert.equal(advanceAttempt.data().paymentStatus, "Paid");
    assert.equal(advanceAttempt.data().paymentType, "advance");
    const advanceLedger = await db.collection("paymentLedger").doc(`${testId}-captured`).get();
    assert.equal(advanceLedger.exists, true);
    assert.equal(advanceLedger.data().paymentType, "advance");
    assert.equal(advanceLedger.data().paymentStatus, "captured");
    assert.equal(advanceLedger.data().capturedAmountPaise, 2500);
    const paidBooking = (await bookingRef.get()).data();
    assert.equal(paidBooking.paymentStatus, "Advance Paid");
    assert.equal(paidBooking.advancePaymentStatus, "Paid");
    assert.equal(paidBooking.customerId, customerId);
    assert.equal(paidBooking.tailorId, tailorId);
    assert.equal(paidBooking.advanceAmount, 25);
    assert.equal(paidBooking.advancePaidAmount, 25);
    assert.equal(paidBooking.paidAmount, 25);
    assert.equal(paidBooking.remainingAmount, 100);
    assert.equal(paidBooking.totalQuotationAmount, 125);
    assert.equal(paidBooking.remainingBalance, 100);
    assert.equal(paidBooking.razorpayOrderId, orderId);
    assert.equal(paidBooking.razorpayPaymentId, `${testId}-captured`);
    assert.ok(paidBooking.advancePaidAt);
    assert.ok(paidBooking.paymentDate);

    const duplicate = await sendWebhook(capturedPayload, capturedEventId);
    assert.equal(duplicate.response.status, 200);
    assert.equal(duplicate.body.outcome, "duplicate");

    const duplicateCapturePayload = createPayload(
      "payment.captured",
      `${testId}-duplicate-captured`,
      "captured",
    );
    const duplicateCapture = await sendWebhook(
      duplicateCapturePayload,
      `${testId}-duplicate-captured`,
    );
    assert.equal(duplicateCapture.response.status, 200);
    assert.equal(duplicateCapture.body.outcome, "already_paid");
    const successfulAttempt = (await attemptRef.get()).data();
    assert.equal(successfulAttempt.paymentStatus, "Paid");
    assert.equal(successfulAttempt.razorpayPaymentId, `${testId}-captured`);

    const orderPaidPayload = createPayload(
      "order.paid",
      `${testId}-captured`,
      "captured",
    );
    const orderPaid = await sendWebhook(orderPaidPayload, `${testId}-order-paid`);
    assert.equal(orderPaid.response.status, 200);
    assert.equal(orderPaid.body.outcome, "already_paid");
    assert.equal((await bookingRef.get()).data().advancePaidAmount, 25);

    const balancePayload = createPayload("payment.captured", balancePaymentId, "captured", {
      orderId: balanceOrderId,
      amount: 66000,
    });
    const balanceCapture = await sendWebhook(balancePayload, `${testId}-balance-captured-event`);
    assert.equal(balanceCapture.response.status, 200);
    assert.equal(balanceCapture.body.outcome, "captured");
    const [balanceAttempt, balanceLedger, fullyPaidBooking] = await Promise.all([
      balanceAttemptRef.get(),
      db.collection("paymentLedger").doc(balancePaymentId).get(),
      balanceBookingRef.get(),
    ]);
    assert.equal(balanceAttempt.data().paymentStatus, "Paid");
    assert.equal(balanceAttempt.data().status, "success");
    assert.equal(balanceAttempt.data().paymentType, "balance");
    assert.equal(balanceLedger.exists, true);
    assert.equal(balanceLedger.data().bookingId, balanceBookingId);
    assert.equal(balanceLedger.data().customerUid, customerId);
    assert.equal(balanceLedger.data().tailorUid, tailorId);
    assert.equal(balanceLedger.data().paymentType, "balance");
    assert.equal(balanceLedger.data().paymentStatus, "captured");
    assert.equal(balanceLedger.data().amountPaise, 66000);
    assert.equal(balanceLedger.data().capturedAmountPaise, 66000);
    assert.equal(balanceLedger.data().commissionAmountPaise, 6600);
    assert.equal(balanceLedger.data().tailorSharePaise, 59400);
    assert.equal(fullyPaidBooking.data().paymentStatus, "Fully Paid");
    assert.equal(fullyPaidBooking.data().balancePaymentStatus, "Paid");
    assert.equal(fullyPaidBooking.data().paidAmount, 1100);
    assert.equal(fullyPaidBooking.data().remainingBalance, 0);
    const settlement = await waitForSnapshot(balanceSettlementRef);
    assert.equal(settlement.data().totalCollectedPaise, 110000);
    assert.equal(settlement.data().commissionPaise, 11000);
    assert.equal(settlement.data().tailorPayablePaise, 99000);
    assert.equal(settlement.data().payoutStatus, "pending_admin_approval");

    const duplicateBalance = await sendWebhook(
      balancePayload,
      `${testId}-balance-order-paid`,
    );
    assert.equal(duplicateBalance.response.status, 200);
    assert.equal(duplicateBalance.body.outcome, "already_paid");
    assert.equal((await db.collection("paymentLedger")
      .where("razorpayPaymentId", "==", balancePaymentId).get()).size, 1);

    const lateFailurePayload = createPayload("payment.failed", `${testId}-late-failed`, "failed");
    const lateFailure = await sendWebhook(lateFailurePayload, `${testId}-late-failed`);
    assert.equal(lateFailure.response.status, 200);
    assert.equal(lateFailure.body.outcome, "already_paid");
    const afterLateFailure = (await bookingRef.get()).data();
    assert.equal(afterLateFailure.paymentStatus, "Advance Paid");
    assert.equal(afterLateFailure.razorpayPaymentId, `${testId}-captured`);
    console.log("Razorpay webhook signature, retry, capture, and deduplication checks passed.");
  } finally {
    const events = await db.collection("paymentWebhookEvents")
      .where("razorpayOrderId", "in", [orderId, balanceOrderId])
      .get();
    eventRefs.push(...events.docs.map((document) => document.ref));
    await Promise.all([
      bookingRef.delete(),
      attemptRef.delete(),
      balanceBookingRef.delete(),
      balanceAttemptRef.delete(),
      balanceAdvanceLedgerRef.delete(),
      db.collection("paymentLedger").doc(`${testId}-captured`).delete(),
      db.collection("paymentLedger").doc(balancePaymentId).delete(),
      balanceSettlementRef.delete(),
      ...eventRefs.map((reference) => reference.delete())
    ]);
    await deleteTestApp();
  }
}

main().catch(async (error) => {
  console.error(error);
  await deleteTestApp();
  process.exitCode = 1;
});
