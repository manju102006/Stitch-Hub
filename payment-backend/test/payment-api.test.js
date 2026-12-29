const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const { after, before, test } = require("node:test");
const { getFirebaseAdmin } = require("../config/firebase-admin");
const { attemptDocumentId, createApp, readConfig } = require("../server");
const { createEligibleSettlement } = require("../settlement-service");

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error("Run payment-backend tests with the Firestore emulator enabled.");
}

process.env.FIREBASE_PROJECT_ID = "demo-stitchhub";
const { auth: firebaseAuth, db } = getFirebaseAdmin();
const fixtureId = `payment-api-test-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
const customerId = `${fixtureId}-customer`;
const otherCustomerId = `${fixtureId}-other-customer`;
const tailorId = `${fixtureId}-tailor`;
const adminId = `${fixtureId}-admin`;
const roleOnlyAdminId = `${fixtureId}-role-only-admin`;
const balanceBookingId = `${fixtureId}-balance-booking`;
const firstBookingId = `${fixtureId}-booking-one`;
const webhookBookingId = `${fixtureId}-booking-webhook`;
const failedWebhookBookingId = `${fixtureId}-booking-failed-webhook`;
const recoveryBookingId = `${fixtureId}-recovery-booking`;
const deliveryBookingId = `${fixtureId}-delivery-booking`;
const disputedDeliveryBookingId = `${fixtureId}-disputed-delivery-booking`;
const upheldDisputeBookingId = `${fixtureId}-upheld-dispute-booking`;
const expiredDeliveryBookingId = `${fixtureId}-expired-delivery-booking`;
const unpaidDeliveryBookingId = `${fixtureId}-unpaid-delivery-booking`;
const legacyDeliveryBookingId = `${fixtureId}-legacy-delivery-booking`;
const timestampedLegacyDeliveryBookingId = `${fixtureId}-timestamped-legacy-delivery`;
const deliveryAdvanceLedgerId = `${fixtureId}-delivery-advance`;
const deliveryBalanceLedgerId = `${fixtureId}-delivery-balance`;
const disputeAdvanceLedgerId = `${fixtureId}-dispute-advance`;
const disputeBalanceLedgerId = `${fixtureId}-dispute-balance`;
const unpaidAdvanceLedgerId = `${fixtureId}-unpaid-advance`;
const recoveryAdvancePaymentId = `pay_recovery_advance_${fixtureId}`;
const recoveryBalancePaymentId = `pay_recovery_balance_${fixtureId}`;
const recoveryUncapturedPaymentId = `pay_recovery_uncaptured_${fixtureId}`;
const keySecret = "test-razorpay-key-secret";
const webhookSecret = "test-razorpay-webhook-secret";
const config = {
  keyId: "rzp_test_stitchhub_fixture",
  keySecret,
  webhookSecret,
  clientOrigins: ["http://localhost:5000", "http://127.0.0.1:5500"],
};
const paymentRecords = new Set();
const commissionRecords = new Set();
const webhookRecords = new Set();
const providerPayments = new Map();
const createdOrders = [];
const tokens = new Map([
  [customerId, { uid: customerId }],
  [otherCustomerId, { uid: otherCustomerId }],
  [tailorId, { uid: tailorId }],
  [adminId, { uid: adminId, admin: true, role: "admin" }],
  [roleOnlyAdminId, { uid: roleOnlyAdminId, role: "admin" }],
]);
const auth = {
  async verifyIdToken(token) {
    const user = tokens.get(token);
    if (!user) throw new Error("Invalid test token.");
    return user;
  },
  async getUser(uid) {
    const user = tokens.get(uid);
    if (!user) throw new Error("Test user not found.");
    return { uid, customClaims: user };
  },
};
const razorpay = {
  orders: {
    async create(params) {
      const order = {
        id: `order_${createdOrders.length + 1}`,
        amount: params.amount,
        currency: params.currency,
        receipt: params.receipt,
        status: "created",
      };
      createdOrders.push(order);
      return order;
    },
  },
  payments: {
    async fetch(paymentId) {
      const payment = providerPayments.get(paymentId);
      if (!payment) throw new Error("Test payment not found.");
      return payment;
    },
  },
};

let server;
let apiBase;

before(async () => {
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    await firebaseAuth.createUser({ uid: adminId });
    await firebaseAuth.setCustomUserClaims(adminId, { admin: true, role: "admin" });
  }
  await Promise.all([
    db.collection("users").doc(customerId).set({ role: "customer", accountStatus: "active" }),
    db.collection("users").doc(otherCustomerId).set({ role: "customer", accountStatus: "active" }),
    db.collection("users").doc(tailorId).set({ role: "tailor", accountStatus: "active" }),
    db.collection("users").doc(adminId).set({ role: "admin", accountStatus: "active" }),
    db.collection("users").doc(roleOnlyAdminId).set({ role: "admin", accountStatus: "active" }),
    db.collection("tailors").doc(tailorId).set({ verificationStatus: "approved" }),
    createPendingBooking(firstBookingId, customerId),
    createAcceptedBooking(webhookBookingId, customerId),
    createAcceptedBooking(failedWebhookBookingId, customerId),
    db.collection("bookings").doc(balanceBookingId).set({
      customerId,
      tailorId,
      status: "Ready for Delivery",
      stage: "Ready for Delivery",
      paymentStatus: "Advance Paid",
      advancePaymentStatus: "Paid",
      advancePaidAmount: 440,
      totalQuotationAmount: 1100,
      remainingAmount: 660,
      remainingBalance: 660,
    }),
  ]);
  const app = createApp({
    db,
    auth,
    razorpay,
    config,
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  apiBase = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  const [deliveryHistory, deliveryAudit, disputeAudit, customerNotifications,
    tailorNotifications, adminNotifications] = await Promise.all([
    db.collection("tailorSettlements").doc(deliveryBookingId).collection("payoutHistory").get(),
    db.collection("auditLogs").where("settlementId", "==", deliveryBookingId).get(),
    db.collection("auditLogs").where("bookingId", "in", [disputedDeliveryBookingId, upheldDisputeBookingId]).get(),
    db.collection("notifications").where("userId", "==", customerId).get(),
    db.collection("notifications").where("userId", "==", tailorId).get(),
    db.collection("notifications").where("userId", "==", adminId).get(),
  ]);
  await Promise.all([
    db.collection("users").doc(customerId).delete(),
    db.collection("users").doc(otherCustomerId).delete(),
    db.collection("users").doc(tailorId).delete(),
    db.collection("users").doc(adminId).delete(),
    db.collection("users").doc(roleOnlyAdminId).delete(),
    db.collection("tailors").doc(tailorId).delete(),
    db.collection("tailorPayoutProfiles").doc(tailorId).delete(),
    db.collection("bookings").doc(balanceBookingId).delete(),
    db.collection("bookings").doc(firstBookingId).delete(),
    db.collection("bookings").doc(webhookBookingId).delete(),
    db.collection("bookings").doc(failedWebhookBookingId).delete(),
    db.collection("bookings").doc(recoveryBookingId).delete(),
    db.collection("bookings").doc(deliveryBookingId).delete(),
    db.collection("bookings").doc(disputedDeliveryBookingId).delete(),
    db.collection("bookings").doc(upheldDisputeBookingId).delete(),
    db.collection("bookings").doc(expiredDeliveryBookingId).delete(),
    db.collection("bookings").doc(unpaidDeliveryBookingId).delete(),
    db.collection("bookings").doc(legacyDeliveryBookingId).delete(),
    db.collection("bookings").doc(timestampedLegacyDeliveryBookingId).delete(),
    db.collection("tailorSettlements").doc(deliveryBookingId).delete(),
    db.collection("tailorSettlements").doc(disputedDeliveryBookingId).delete(),
    db.collection("tailorSettlements").doc(upheldDisputeBookingId).delete(),
    db.collection("tailorSettlements").doc(recoveryBookingId).delete(),
    db.collection("paymentLedger").doc(deliveryAdvanceLedgerId).delete(),
    db.collection("paymentLedger").doc(deliveryBalanceLedgerId).delete(),
    db.collection("paymentLedger").doc(disputeAdvanceLedgerId).delete(),
    db.collection("paymentLedger").doc(disputeBalanceLedgerId).delete(),
    db.collection("paymentLedger").doc(unpaidAdvanceLedgerId).delete(),
    db.collection("paymentLedger").doc(recoveryAdvancePaymentId).delete(),
    db.collection("paymentLedger").doc(recoveryBalancePaymentId).delete(),
    db.collection("paymentLedger").doc(recoveryUncapturedPaymentId).delete(),
    db.collection("paymentLedger").doc("pay_success").delete(),
    db.collection("paymentLedger").doc("pay_webhook_success").delete(),
    ...deliveryHistory.docs.map((entry) => entry.ref.delete()),
    ...deliveryAudit.docs.map((entry) => entry.ref.delete()),
    ...disputeAudit.docs.map((entry) => entry.ref.delete()),
    ...[
      ...customerNotifications.docs,
      ...tailorNotifications.docs,
      ...adminNotifications.docs,
    ].flatMap((entry) => [
      entry.ref.delete(),
      db.collection("notificationPushDeliveries").doc(entry.id).delete(),
    ]),
    ...[...paymentRecords].map((id) => db.collection("payments").doc(id).delete()),
    ...[...commissionRecords].map((id) => db.collection("commissions").doc(id).delete()),
    ...[...webhookRecords].map((id) => db.collection("paymentWebhookEvents").doc(id).delete()),
  ]);
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    try {
      await firebaseAuth.deleteUser(adminId);
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
    }
  }
});

test("Render configuration requires its assigned port and exact HTTPS origins", () => {
  const env = {
    RAZORPAY_KEY_ID: "rzp_test_fixture",
    RAZORPAY_KEY_SECRET: "test-key-secret",
    RAZORPAY_WEBHOOK_SECRET: "test-webhook-secret",
  };
  assert.equal(readConfig(env).port, 3001);

  assert.throws(
    () => readConfig({ ...env, NODE_ENV: "production" }),
    /PORT is required in production/,
  );
  assert.throws(
    () => readConfig({ ...env, NODE_ENV: "production", PORT: "10000" }),
    /CLIENT_ORIGINS is required in production/,
  );

  const productionConfig = readConfig({
    ...env,
    NODE_ENV: "production",
    PORT: "10000",
    CLIENT_ORIGINS: "https://stitchhub.example",
  });
  assert.equal(productionConfig.port, 10000);
  assert.deepEqual(productionConfig.clientOrigins, ["https://stitchhub.example"]);

  assert.throws(
    () => readConfig({
      ...env,
      NODE_ENV: "production",
      PORT: "10000",
      CLIENT_ORIGINS: "*",
    }),
    /CLIENT_ORIGINS must contain exact origins/,
  );
});

test("health, browser preflight, and unauthenticated API errors stay available and return JSON", async () => {
  const health = await fetch(`${apiBase}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", tailorBankDetailsRoutes: true });

  const preflight = await fetch(`${apiBase}/api/payments/create-order`, {
    method: "OPTIONS",
    headers: {
      Origin: "http://127.0.0.1:5500",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization,content-type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "http://127.0.0.1:5500");
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
  assert.match(preflight.headers.get("access-control-allow-headers").toLowerCase(), /authorization/);
  assert.match(preflight.headers.get("access-control-allow-headers").toLowerCase(), /content-type/);

  const unauthorized = await request("/api/payments/create-order", { bookingId: firstBookingId });
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers.get("content-type"), /application\/json/);
  assert.equal((await unauthorized.json()).error.code, "authentication_required");

  assert.equal((await fetch(`${apiBase}/health`)).status, 200);
});

test("development HTTP is allowed only for localhost and loopback hostnames", async () => {
  const port = new URL(apiBase).port;
  for (const hostname of ["localhost", "127.0.0.1", "[::1]"]) {
    const response = await requestHealthWithHost(port, hostname);
    assert.equal(response.status, 200, `${hostname} should be allowed over local HTTP`);
  }

  const remoteHost = await requestHealthWithHost(port, "payments.example");
  assert.equal(remoteHost.status, 426);
  assert.equal(remoteHost.body.error.code, "https_required");
});

test("production CORS allows only configured HTTPS origins without wildcard headers", async () => {
  const app = createApp({
    db: {},
    auth: {},
    razorpay: {},
    config: {
      ...config,
      nodeEnv: "production",
      clientOrigins: ["https://stitchhub.example"],
    },
  });
  const corsServer = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => corsServer.once("listening", resolve));
  const corsBase = `http://127.0.0.1:${corsServer.address().port}`;
  const forwardedHttps = { "X-Forwarded-Proto": "https" };

  try {
    const insecureLocalHost = await requestHealthWithHost(corsServer.address().port, "localhost");
    assert.equal(insecureLocalHost.status, 426);
    assert.equal(insecureLocalHost.body.error.code, "https_required");

    const allowed = await fetch(`${corsBase}/health`, {
      headers: { ...forwardedHttps, Origin: "https://stitchhub.example" },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://stitchhub.example");

    const denied = await fetch(`${corsBase}/health`, {
      headers: { ...forwardedHttps, Origin: "https://not-allowed.example" },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("access-control-allow-origin"), null);

    const serverRequest = await fetch(`${corsBase}/health`, { headers: forwardedHttps });
    assert.equal(serverRequest.status, 200);
    assert.equal(serverRequest.headers.get("access-control-allow-origin"), null);
  } finally {
    await new Promise((resolve) => corsServer.close(resolve));
  }
});

test("authenticated customer payment lifecycle and duplicate protection", async () => {
  const unauthenticated = await request("/api/payments/create-order", { bookingId: firstBookingId });
  assert.equal(unauthenticated.status, 401);

  const tailorDenied = await request("/api/payments/create-order", { bookingId: firstBookingId }, tailorId);
  assert.equal(tailorDenied.status, 403);

  const wrongBooking = await request("/api/payments/create-order", { bookingId: `${fixtureId}-missing` }, customerId);
  assert.equal(wrongBooking.status, 404);

  const pendingQuotation = await request(
    "/api/payments/create-order",
    { bookingId: firstBookingId },
    customerId,
  );
  assert.equal(pendingQuotation.status, 409, "A customer cannot pay before accepting the quotation.");
  const foreignBooking = await request(
    "/api/payments/create-order",
    { bookingId: firstBookingId },
    otherCustomerId,
  );
  assert.equal(foreignBooking.status, 403, "A different customer cannot pay this booking.");

  const arbitraryAmount = await request(
    "/api/payments/create-order",
    { bookingId: firstBookingId, amount: 1 },
    customerId,
  );
  assert.equal(arbitraryAmount.status, 400);
  assert.equal(createdOrders.length, 0);

  await db.collection("bookings").doc(firstBookingId).update({
    quotationStatus: "Accepted",
    status: "Accepted",
    paymentStatus: "Not Due",
    quotationAcceptedAt: new Date(),
  });
  const create = await request("/api/payments/create-order", { bookingId: firstBookingId }, customerId);
  assert.equal(create.status, 201);
  assert.equal((await db.collection("bookings").doc(firstBookingId).get()).data().paymentStatus, "Awaiting Payment");
  const order = await create.json();
  assert.equal(order.keyId, config.keyId);
  assert.equal(order.amountPaise, 50000);
  assert.equal(order.amount, 500);
  assert.equal(order.currency, "INR");
  assert.equal(createdOrders.length, 1);
  const attemptId = attemptDocumentId(firstBookingId, `${firstBookingId}:v2`);
  paymentRecords.add(attemptId);
  const attemptRef = db.collection("payments").doc(attemptId);
  let attempt = (await attemptRef.get()).data();
  assert.equal(attempt.customerId, customerId);
  assert.equal(attempt.tailorId, tailorId);
  assert.equal(attempt.bookingId, firstBookingId);
  assert.equal(attempt.quotationId, `${firstBookingId}:v2`);
  assert.equal(attempt.razorpayOrderId, order.orderId);
  assert.equal(attempt.amountPaise, 50000);
  assert.equal(attempt.currency, "INR");
  assert.equal(attempt.status, "created");

  const unauthenticatedCancel = await request(
    "/api/payments/cancel",
    { razorpay_order_id: order.orderId },
  );
  assert.equal(unauthenticatedCancel.status, 401);
  const foreignCancellation = await request(
    "/api/payments/cancel",
    { razorpay_order_id: order.orderId },
    otherCustomerId,
  );
  assert.equal(foreignCancellation.status, 403);

  const cancelledCheckout = await request(
    "/api/payments/cancel",
    { razorpay_order_id: order.orderId },
    customerId,
  );
  assert.equal(cancelledCheckout.status, 200);
  assert.deepEqual(await cancelledCheckout.json(), {
    cancelled: true,
    paymentStatus: "Cancelled",
  });
  attempt = (await attemptRef.get()).data();
  assert.equal(attempt.paymentStatus, "Cancelled");
  assert.equal((await db.collection("bookings").doc(firstBookingId).get()).data().paymentStatus, "Awaiting Payment");

  const cancelledCheckoutRetry = await request(
    "/api/payments/create-order",
    { bookingId: firstBookingId },
    customerId,
  );
  assert.equal(cancelledCheckoutRetry.status, 200);
  assert.equal((await cancelledCheckoutRetry.json()).orderId, order.orderId);
  assert.equal((await attemptRef.get()).data().paymentStatus, "Created");
  assert.equal(createdOrders.length, 1, "A cancelled checkout must reuse its existing Razorpay order.");

  providerPayments.set("pay_authorized", {
    id: "pay_authorized",
    order_id: order.orderId,
    amount: 50000,
    currency: "INR",
    status: "authorized",
    captured: false,
    method: "card",
  });
  const authorized = await request("/api/payments/verify", {
    razorpay_order_id: order.orderId,
    razorpay_payment_id: "pay_authorized",
    razorpay_signature: signPayment(order.orderId, "pay_authorized"),
  }, customerId);
  assert.equal(authorized.status, 409, "An authorized but uncaptured payment must not mark the booking paid.");
  assert.equal((await db.collection("bookings").doc(firstBookingId).get()).data().paymentStatus, "Awaiting Payment");

  const invalidSignature = await request("/api/payments/verify", {
    razorpay_order_id: order.orderId,
    razorpay_payment_id: "pay_invalid_signature",
    razorpay_signature: "0".repeat(64),
  }, customerId);
  assert.equal(invalidSignature.status, 400);

  providerPayments.set("pay_failed", {
    id: "pay_failed",
    order_id: order.orderId,
    amount: 50000,
    currency: "INR",
    status: "failed",
    captured: false,
    method: "card",
  });
  const failedSignature = signPayment(order.orderId, "pay_failed");
  const failed = await request("/api/payments/verify", {
    razorpay_order_id: order.orderId,
    razorpay_payment_id: "pay_failed",
    razorpay_signature: failedSignature,
  }, customerId);
  assert.equal(failed.status, 409);
  assert.equal((await db.collection("bookings").doc(firstBookingId).get()).data().paymentStatus, "Awaiting Payment");
  attempt = (await attemptRef.get()).data();
  assert.equal(attempt.paymentStatus, "Failed");
  const cancelAfterFailure = await request(
    "/api/payments/cancel",
    { razorpay_order_id: order.orderId },
    customerId,
  );
  assert.equal((await cancelAfterFailure.json()).paymentStatus, "Failed");
  assert.equal((await attemptRef.get()).data().paymentStatus, "Failed");

  const anotherCustomer = await request("/api/payments/verify", {
    razorpay_order_id: order.orderId,
    razorpay_payment_id: "pay_failed",
    razorpay_signature: failedSignature,
  }, otherCustomerId);
  assert.equal(anotherCustomer.status, 403);

  providerPayments.set("pay_success", {
    id: "pay_success",
    order_id: order.orderId,
    amount: 50000,
    currency: "INR",
    status: "captured",
    captured: true,
    method: "upi",
  });
  const successSignature = signPayment(order.orderId, "pay_success");
  const success = await request("/api/payments/verify", {
    razorpay_order_id: order.orderId,
    razorpay_payment_id: "pay_success",
    razorpay_signature: successSignature,
  }, customerId);
  assert.equal(success.status, 200, await success.clone().text());
  assert.equal((await success.json()).paymentStatus, "Advance Paid");
  let booking = (await db.collection("bookings").doc(firstBookingId).get()).data();
  assert.equal(booking.paymentStatus, "Advance Paid");
  assert.equal(booking.advancePaymentStatus, "Paid");
  assert.equal(booking.customerId, customerId);
  assert.equal(booking.tailorId, tailorId);
  assert.equal(booking.advanceAmount, 500);
  assert.equal(booking.advancePaidAmount, 500);
  assert.equal(booking.paidAmount, 500);
  assert.equal(booking.remainingAmount, 1500);
  assert.equal(booking.totalQuotationAmount, 2000);
  assert.equal(booking.remainingBalance, 1500);
  assert.equal(booking.razorpayOrderId, order.orderId);
  assert.equal(booking.razorpayPaymentId, "pay_success");
  assert.ok(booking.paymentDate);
  assert.equal(booking.advancePaidAt.toMillis(), booking.paymentDate.toMillis());
  attempt = (await attemptRef.get()).data();
  assert.equal(attempt.status, "success");
  assert.equal(attempt.paymentStatus, "Paid");
  assert.equal(attempt.razorpayPaymentId, "pay_success");
  assert.equal(attempt.paymentMethod, "upi");
  assert.ok(attempt.verifiedAt);
  const advanceLedger = await db.collection("paymentLedger").doc("pay_success").get();
  assert.equal(advanceLedger.data().paymentStatus, "captured");
  assert.equal(advanceLedger.data().paymentType, "advance");
  assert.equal(advanceLedger.data().capturedAmountPaise, 50000);

  const duplicateVerify = await request("/api/payments/verify", {
    razorpay_order_id: order.orderId,
    razorpay_payment_id: "pay_success",
    razorpay_signature: successSignature,
  }, customerId);
  assert.equal(duplicateVerify.status, 200);
  assert.equal((await db.collection("bookings").doc(firstBookingId).get()).data().paymentStatus, "Advance Paid");
  const cancelAfterSuccess = await request(
    "/api/payments/cancel",
    { razorpay_order_id: order.orderId },
    customerId,
  );
  assert.equal((await cancelAfterSuccess.json()).paymentStatus, "Paid");
  assert.equal((await attemptRef.get()).data().paymentStatus, "Paid");

  providerPayments.set("pay_failed_after_success", {
    id: "pay_failed_after_success",
    order_id: order.orderId,
    amount: 50000,
    currency: "INR",
    status: "failed",
    captured: false,
    method: "card",
  });
  const lateFailure = await request("/api/payments/verify", {
    razorpay_order_id: order.orderId,
    razorpay_payment_id: "pay_failed_after_success",
    razorpay_signature: signPayment(order.orderId, "pay_failed_after_success"),
  }, customerId);
  assert.equal(lateFailure.status, 409);
  booking = (await db.collection("bookings").doc(firstBookingId).get()).data();
  assert.equal(booking.paymentStatus, "Advance Paid");
  assert.equal(booking.paidAmount, 500);
  assert.equal(booking.razorpayPaymentId, "pay_success");

  const duplicateOrder = await request("/api/payments/create-order", { bookingId: firstBookingId }, customerId);
  assert.equal(duplicateOrder.status, 409);
});

test("signed webhook reconciles a captured payment once", async () => {
  const create = await request("/api/payments/create-order", { bookingId: webhookBookingId }, customerId);
  assert.equal(create.status, 201);
  const order = await create.json();
  const attemptId = attemptDocumentId(webhookBookingId, `${webhookBookingId}:v2`);
  paymentRecords.add(attemptId);
  const existingCommissionId = `payment_${attemptId}`;
  commissionRecords.add(existingCommissionId);
  await db.collection("commissions").doc(existingCommissionId).set({
    paymentId: "legacy-payment",
    status: "collected",
  });
  const paymentId = "pay_webhook_success";
  providerPayments.set(paymentId, {
    id: paymentId,
    order_id: order.orderId,
    amount: 50000,
    currency: "INR",
    status: "captured",
    captured: true,
    method: "netbanking",
  });
  const eventId = `${fixtureId}-captured-event`;
  const payload = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: order.orderId,
          amount: 50000,
          currency: "INR",
        },
      },
    },
  });
  const rawBody = Buffer.from(payload);
  const signature = crypto.createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  const invalidWebhook = await fetch(`${apiBase}/api/payments/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-razorpay-signature": "0".repeat(64),
    },
    body: rawBody,
  });
  assert.equal(invalidWebhook.status, 401);

  const webhook = await sendWebhook(rawBody, signature, eventId);
  assert.equal(webhook.status, 200, await webhook.clone().text());
  assert.equal((await webhook.json()).outcome, "captured");
  const booking = (await db.collection("bookings").doc(webhookBookingId).get()).data();
  assert.equal(booking.paymentStatus, "Advance Paid");
  assert.equal(booking.advancePaymentStatus, "Paid");
  assert.equal(booking.customerId, customerId);
  assert.equal(booking.tailorId, tailorId);
  assert.equal(booking.advanceAmount, 500);
  assert.equal(booking.advancePaidAmount, 500);
  assert.equal(booking.paidAmount, 500);
  assert.equal(booking.remainingAmount, 1500);
  assert.equal(booking.totalQuotationAmount, 2000);
  assert.equal(booking.remainingBalance, 1500);
  assert.equal(booking.razorpayOrderId, order.orderId);
  assert.equal(booking.razorpayPaymentId, paymentId);
  assert.ok(booking.paymentDate);
  assert.equal(booking.advancePaidAt.toMillis(), booking.paymentDate.toMillis());
  const attempt = (await db.collection("payments").doc(attemptId).get()).data();
  assert.equal(attempt.paymentStatus, "Paid");
  assert.equal(attempt.status, "success");
  const webhookLedger = await db.collection("paymentLedger").doc(paymentId).get();
  assert.equal(webhookLedger.exists, true);
  assert.equal(webhookLedger.data().paymentStatus, "captured");
  assert.equal(webhookLedger.data().paymentType, "advance");
  assert.equal(webhookLedger.data().capturedAmountPaise, 50000);

  const duplicate = await sendWebhook(rawBody, signature, eventId);
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).outcome, "duplicate");

  providerPayments.set("pay_webhook_duplicate_capture", {
    id: "pay_webhook_duplicate_capture",
    order_id: order.orderId,
    amount: 50000,
    currency: "INR",
    status: "captured",
    captured: true,
    method: "card",
  });
  const duplicateCaptureBody = Buffer.from(JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_webhook_duplicate_capture",
          order_id: order.orderId,
          amount: 50000,
          currency: "INR",
        },
      },
    },
  }));
  const duplicateCaptureSignature = crypto.createHmac("sha256", webhookSecret)
    .update(duplicateCaptureBody)
    .digest("hex");
  const duplicateCapture = await sendWebhook(
    duplicateCaptureBody,
    duplicateCaptureSignature,
    `${eventId}-duplicate-capture`,
  );
  assert.equal(duplicateCapture.status, 200);
  assert.equal((await duplicateCapture.json()).outcome, "already_paid");
  let successfulAttempt = (await db.collection("payments").doc(attemptId).get()).data();
  assert.equal(successfulAttempt.paymentStatus, "Paid");
  assert.equal(successfulAttempt.razorpayPaymentId, paymentId);
  webhookRecords.add(crypto.createHash("sha256").update(`${eventId}-duplicate-capture`).digest("hex"));

  const orderPaidBody = Buffer.from(JSON.stringify({
    event: "order.paid",
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: order.orderId,
          amount: 50000,
          currency: "INR",
        },
      },
    },
  }));
  const orderPaidSignature = crypto.createHmac("sha256", webhookSecret)
    .update(orderPaidBody)
    .digest("hex");
  const orderPaid = await sendWebhook(
    orderPaidBody,
    orderPaidSignature,
    `${eventId}-order-paid`,
  );
  assert.equal(orderPaid.status, 200);
  assert.equal((await orderPaid.json()).outcome, "already_paid");
  assert.equal(
    (await db.collection("bookings").doc(webhookBookingId).get()).data().advancePaidAmount,
    500,
  );
  webhookRecords.add(crypto.createHash("sha256").update(`${eventId}-order-paid`).digest("hex"));

  providerPayments.set("pay_webhook_late_failure", {
    id: "pay_webhook_late_failure",
    order_id: order.orderId,
    amount: 50000,
    currency: "INR",
    status: "failed",
    captured: false,
    method: "card",
  });
  const lateFailureBody = Buffer.from(JSON.stringify({
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "pay_webhook_late_failure",
          order_id: order.orderId,
          amount: 50000,
          currency: "INR",
        },
      },
    },
  }));
  const lateFailureSignature = crypto.createHmac("sha256", webhookSecret).update(lateFailureBody).digest("hex");
  const lateFailure = await sendWebhook(lateFailureBody, lateFailureSignature, `${eventId}-late-failure`);
  assert.equal(lateFailure.status, 200);
  assert.equal((await lateFailure.json()).outcome, "already_paid");
  webhookRecords.add(crypto.createHash("sha256").update(`${eventId}-late-failure`).digest("hex"));
  const afterLateFailure = (await db.collection("bookings").doc(webhookBookingId).get()).data();
  assert.equal(afterLateFailure.paymentStatus, "Advance Paid");
  assert.equal(afterLateFailure.razorpayPaymentId, paymentId);
  webhookRecords.add(crypto.createHash("sha256").update(eventId).digest("hex"));
});

test("signed failed-payment webhook records failure but never marks booking paid", async () => {
  const create = await request(
    "/api/payments/create-order",
    { bookingId: failedWebhookBookingId },
    customerId,
  );
  assert.equal(create.status, 201);
  const order = await create.json();
  const attemptId = attemptDocumentId(failedWebhookBookingId, `${failedWebhookBookingId}:v2`);
  paymentRecords.add(attemptId);
  const paymentId = "pay_webhook_failed";
  providerPayments.set(paymentId, {
    id: paymentId,
    order_id: order.orderId,
    amount: 50000,
    currency: "INR",
    status: "failed",
    captured: false,
    method: "card",
  });
  const eventId = `${fixtureId}-failed-event`;
  const rawBody = Buffer.from(JSON.stringify({
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: order.orderId,
          amount: 50000,
          currency: "INR",
        },
      },
    },
  }));
  const signature = crypto.createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  const webhook = await sendWebhook(rawBody, signature, eventId);
  assert.equal(webhook.status, 200);
  assert.equal((await webhook.json()).outcome, "failed");
  assert.equal(
    (await db.collection("bookings").doc(failedWebhookBookingId).get()).data().paymentStatus,
    "Awaiting Payment",
  );
  assert.equal(
    (await db.collection("payments").doc(attemptId).get()).data().paymentStatus,
    "Failed",
  );
  const duplicate = await sendWebhook(rawBody, signature, eventId);
  assert.equal((await duplicate.json()).outcome, "duplicate");
  webhookRecords.add(crypto.createHash("sha256").update(eventId).digest("hex"));
});

test("balance routes authorize, request, create, and verify a balance payment", async () => {
  const advanceAttemptId = `advance_attempt_${fixtureId}`;
  const advancePaymentId = `pay_advance_${fixtureId}`;
  const advanceOrderId = `order_advance_${fixtureId}`;
  await db.collection("payments").doc(advanceAttemptId).set({
    bookingId: balanceBookingId,
    customerId,
    tailorId,
    paymentType: "advance",
    razorpayOrderId: advanceOrderId,
    razorpayPaymentId: advancePaymentId,
    amountPaise: 44000,
    amount: 440,
    currency: "INR",
    paymentStatus: "Paid",
    status: "success",
  });
  paymentRecords.add(advanceAttemptId);
  providerPayments.set(advancePaymentId, {
    id: advancePaymentId,
    order_id: advanceOrderId,
    amount: 44000,
    currency: "INR",
    status: "captured",
    captured: true,
  });

  const customerDenied = await request(
    "/api/payments/request-balance",
    { bookingId: balanceBookingId },
    customerId,
  );
  assert.equal(customerDenied.status, 403);

  const requestResponse = await request(
    "/api/payments/request-balance",
    { bookingId: balanceBookingId },
    tailorId,
  );
  assert.equal(requestResponse.status, 200);
  let booking = (await db.collection("bookings").doc(balanceBookingId).get()).data();
  assert.equal(booking.balancePaymentRequested, true);
  assert.equal(booking.balancePaymentStatus, "Requested");
  assert.equal(booking.balanceAmount, 660);

  const createResponse = await request(
    "/api/payments/create-balance-order",
    { bookingId: balanceBookingId },
    customerId,
  );
  assert.equal(createResponse.status, 201);
  const order = await createResponse.json();
  assert.equal(order.amountPaise, 66000);
  const savedBalanceOrder = await db.collection("payments")
    .where("razorpayOrderId", "==", order.orderId)
    .get();
  assert.equal(savedBalanceOrder.size, 1, JSON.stringify(savedBalanceOrder.docs.map((entry) => entry.id)));
  paymentRecords.add(savedBalanceOrder.docs[0].id);

  const paymentId = `pay_balance_${fixtureId}`;
  providerPayments.set(paymentId, {
    id: paymentId,
    order_id: order.orderId,
    amount: 66000,
    currency: "INR",
    status: "captured",
    captured: true,
  });
  const verifyResponse = await request(
    "/api/payments/verify-balance",
    {
      razorpay_order_id: order.orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signPayment(order.orderId, paymentId),
    },
    customerId,
  );
  const verifyResult = await verifyResponse.json();
  assert.equal(verifyResponse.status, 200, JSON.stringify(verifyResult));
  assert.equal(verifyResult.verified, true);

  booking = (await db.collection("bookings").doc(balanceBookingId).get()).data();
  assert.equal(booking.paymentStatus, "Fully Paid");
  assert.equal(booking.balancePaidAmount, 660);
  assert.equal(booking.balancePaymentStatus, "Paid");
  assert.equal(booking.balancePaymentRequested, false);
  assert.equal(booking.razorpayBalancePaymentId, paymentId);

  const attempts = await db.collection("payments").where("razorpayOrderId", "==", order.orderId).limit(2).get();
  assert.equal(attempts.size, 1);
  const commission = await db.collection("commissions")
    .doc(`payment_${attempts.docs[0].id}_${paymentId}`)
    .get();
  assert.equal(commission.exists, true);
  assert.equal(commission.data().amount, 66);
  const balanceLedger = await db.collection("paymentLedger").doc(paymentId).get();
  assert.equal(balanceLedger.exists, true);
  assert.equal(balanceLedger.data().paymentStatus, "captured");
  assert.equal(balanceLedger.data().paymentType, "balance");
  assert.equal(balanceLedger.data().capturedAmountPaise, 66000);
});

test("unknown API routes return JSON 404", async () => {
  const response = await request("/api/payments/not-a-route", {}, customerId);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "route_not_found");
});

test("balance request rejects failed and uncaptured advance payments", async () => {
  const failedBookingId = `${fixtureId}-failed-advance`;
  const uncapturedBookingId = `${fixtureId}-uncaptured-advance`;
  await Promise.all([
    db.collection("bookings").doc(failedBookingId).set({
      customerId, tailorId, status: "Ready for Delivery", stage: "Ready for Delivery",
      paymentStatus: "Advance Paid", advancePaymentStatus: "Paid", advancePaidAmount: 440,
      totalQuotationAmount: 1100,
    }),
    db.collection("bookings").doc(uncapturedBookingId).set({
      customerId, tailorId, status: "Ready for Delivery", stage: "Ready for Delivery",
      paymentStatus: "Advance Paid", advancePaymentStatus: "Paid", advancePaidAmount: 440,
      totalQuotationAmount: 1100,
    }),
  ]);
  await db.collection("payments").doc(`failed_${fixtureId}`).set({
    bookingId: failedBookingId, paymentType: "advance", status: "failed",
    paymentStatus: "Failed",
  });
  paymentRecords.add(`failed_${fixtureId}`);
  await db.collection("payments").doc(`uncaptured_${fixtureId}`).set({
    bookingId: uncapturedBookingId, paymentType: "advance", status: "success",
    paymentStatus: "Paid", razorpayOrderId: `order_uncaptured_${fixtureId}`,
    razorpayPaymentId: `pay_uncaptured_${fixtureId}`, amountPaise: 44000, currency: "INR",
  });
  paymentRecords.add(`uncaptured_${fixtureId}`);
  providerPayments.set(`pay_uncaptured_${fixtureId}`, {
    id: `pay_uncaptured_${fixtureId}`, order_id: `order_uncaptured_${fixtureId}`,
    amount: 44000, currency: "INR", status: "authorized", captured: false,
  });

  assert.equal((await request("/api/payments/request-balance", { bookingId: failedBookingId }, tailorId)).status, 409);
  assert.equal((await request("/api/payments/request-balance", { bookingId: uncapturedBookingId }, tailorId)).status, 409);
  await Promise.all([
    db.collection("bookings").doc(failedBookingId).delete(),
    db.collection("bookings").doc(uncapturedBookingId).delete(),
  ]);
});

test("admin payment recovery verifies Razorpay captures and creates one ledger and settlement", async () => {
  const advanceAttemptId = `${fixtureId}-recovery-advance-attempt`;
  const balanceAttemptId = `${fixtureId}-recovery-balance-attempt`;
  const uncapturedAttemptId = `${fixtureId}-recovery-uncaptured-attempt`;
  const attemptIds = [advanceAttemptId, balanceAttemptId, uncapturedAttemptId];
  attemptIds.forEach((id) => paymentRecords.add(id));

  await Promise.all([
    db.collection("bookings").doc(recoveryBookingId).set({
      customerId,
      tailorId,
      status: "Delivered",
      totalQuotationAmount: 1100,
      advanceAmount: 440,
      advancePaidAmount: 440,
      stitchingCharges: 500,
      designCharges: 100,
      fabricCharges: 400,
      deliveryCharges: 100,
      deliveryAcceptanceStatus: "accepted",
      customerAcceptedAt: new Date(),
    }),
    db.collection("payments").doc(advanceAttemptId).set({
      bookingId: recoveryBookingId,
      customerId,
      tailorId,
      paymentType: "advance",
      razorpayOrderId: `order_${advanceAttemptId}`,
      razorpayPaymentId: recoveryAdvancePaymentId,
      amountPaise: 44000,
      paymentStatus: "Paid",
      status: "success",
    }),
    db.collection("payments").doc(balanceAttemptId).set({
      bookingId: recoveryBookingId,
      customerId,
      tailorId,
      razorpayOrderId: `order_${balanceAttemptId}`,
      transactionId: recoveryBalancePaymentId,
      capturedAmountPaise: 66000,
      paymentStatus: "Paid",
      status: "success",
    }),
    db.collection("payments").doc(uncapturedAttemptId).set({
      bookingId: recoveryBookingId,
      customerId,
      tailorId,
      paymentType: "balance",
      razorpayOrderId: `order_${uncapturedAttemptId}`,
      razorpayPaymentId: recoveryUncapturedPaymentId,
      amountPaise: 1,
      paymentStatus: "Paid",
      status: "success",
    }),
  ]);
  providerPayments.set(recoveryAdvancePaymentId, {
    id: recoveryAdvancePaymentId,
    order_id: `order_${advanceAttemptId}`,
    amount: 44000,
    currency: "INR",
    status: "captured",
    captured: true,
    created_at: Math.floor(Date.now() / 1000),
  });
  providerPayments.set(recoveryBalancePaymentId, {
    id: recoveryBalancePaymentId,
    order_id: `order_${balanceAttemptId}`,
    amount: 66000,
    currency: "INR",
    status: "captured",
    captured: true,
    created_at: Math.floor(Date.now() / 1000),
  });
  providerPayments.set(recoveryUncapturedPaymentId, {
    id: recoveryUncapturedPaymentId,
    order_id: `order_${uncapturedAttemptId}`,
    amount: 1,
    currency: "INR",
    status: "authorized",
    captured: false,
  });

  const payoutListOptions = { headers: { Authorization: `Bearer ${adminId}` } };
  const beforeRecoveryResponse = await fetch(`${apiBase}/api/admin/tailor-payments`, payoutListOptions);
  const beforeRecovery = await beforeRecoveryResponse.json();
  const missingLedgerRecord = beforeRecovery.records.find((record) => record.bookingId === recoveryBookingId);
  assert.equal(missingLedgerRecord.ledgerRecoveryRequired, true);
  assert.equal(missingLedgerRecord.amountReceivedPaise, 0);

  const path = `/api/admin/bookings/${recoveryBookingId}/backfill-payment-ledger`;
  assert.equal((await request(path, {})).status, 401);
  assert.equal((await request(path, {}, roleOnlyAdminId)).status, 403);
  const recoveryResponse = await request(path, {}, adminId);
  assert.equal(recoveryResponse.status, 200);
  const recovery = await recoveryResponse.json();
  assert.equal(recovery.ledgerDocumentsCreated, 2);
  assert.equal(recovery.ledgerDocumentsAlreadyPresent, 0);
  assert.equal(recovery.rejectedPayments.length, 1);
  assert.equal(recovery.settlement.eligible, true);

  const [advanceLedger, balanceLedger, uncapturedLedger, settlementSnapshot] = await Promise.all([
    db.collection("paymentLedger").doc(recoveryAdvancePaymentId).get(),
    db.collection("paymentLedger").doc(recoveryBalancePaymentId).get(),
    db.collection("paymentLedger").doc(recoveryUncapturedPaymentId).get(),
    db.collection("tailorSettlements").doc(recoveryBookingId).get(),
  ]);
  assert.equal(advanceLedger.data().paymentType, "advance");
  assert.equal(advanceLedger.data().capturedAmountPaise, 44000);
  assert.equal(balanceLedger.data().paymentType, "balance");
  assert.equal(balanceLedger.data().capturedAmountPaise, 66000);
  assert.equal(uncapturedLedger.exists, false);
  assert.equal(settlementSnapshot.data().totalCollectedPaise, 110000);
  assert.equal(settlementSnapshot.data().commissionPaise, 11000);
  assert.equal(settlementSnapshot.data().tailorPayablePaise, 99000);
  const afterRecoveryResponse = await fetch(`${apiBase}/api/admin/tailor-payments`, payoutListOptions);
  const afterRecovery = await afterRecoveryResponse.json();
  const payoutRecord = afterRecovery.records.find((record) => record.bookingId === recoveryBookingId);
  assert.equal(payoutRecord.amountReceivedPaise, 110000);
  assert.equal(payoutRecord.commissionAmountPaise, 11000);
  assert.equal(payoutRecord.tailorPayoutAmountPaise, 99000);
  assert.equal(payoutRecord.payoutStatus, "pending_admin_approval");

  await db.collection("tailorSettlements").doc(recoveryBookingId).delete();
  const pendingSettlementResponse = await fetch(
    `${apiBase}/api/admin/tailor-payments`,
    payoutListOptions,
  );
  const pendingSettlementList = await pendingSettlementResponse.json();
  const pendingSettlementRecord = pendingSettlementList.records
    .find((record) => record.bookingId === recoveryBookingId);
  assert.equal(pendingSettlementRecord.payoutStatus, "settlement_pending");
  assert.equal(pendingSettlementRecord.tailorPayoutAmountPaise, 99000);

  const duplicateLedgerRef = db.collection("paymentLedger")
    .doc(`${recoveryAdvancePaymentId}-duplicate`);
  await duplicateLedgerRef.set({
    bookingId: recoveryBookingId,
    customerUid: customerId,
    tailorUid: tailorId,
    razorpayPaymentId: recoveryAdvancePaymentId,
    paymentType: "advance",
    paymentStatus: "captured",
    amountPaise: 1,
    capturedAmountPaise: 1,
  });
  const duplicateLedgerResponse = await fetch(
    `${apiBase}/api/admin/tailor-payments`,
    payoutListOptions,
  );
  const duplicateLedgerList = await duplicateLedgerResponse.json();
  const invalidLedgerRecord = duplicateLedgerList.records
    .find((record) => record.bookingId === recoveryBookingId);
  assert.equal(invalidLedgerRecord.paymentDataInvalid, true);
  assert.equal(invalidLedgerRecord.paymentCollectionComplete, false);
  await duplicateLedgerRef.delete();

  const reconcilePath = `/api/admin/bookings/${recoveryBookingId}/reconcile-settlement`;
  assert.equal((await request(reconcilePath, {}, roleOnlyAdminId)).status, 403);
  const reconciledResponse = await request(reconcilePath, {}, adminId);
  const reconciled = await reconciledResponse.json();
  assert.equal(reconciledResponse.status, 200);
  assert.equal(reconciled.eligible, true);
  assert.equal(reconciled.totalCollectedPaise, 110000);
  assert.equal(reconciled.commissionPaise, 11000);
  assert.equal(reconciled.tailorPayablePaise, 99000);

  const retryResponse = await request(path, {}, adminId);
  const retry = await retryResponse.json();
  assert.equal(retry.ledgerDocumentsCreated, 0);
  assert.equal(retry.ledgerDocumentsAlreadyPresent, 2);
  assert.equal((await db.collection("paymentLedger").where("bookingId", "==", recoveryBookingId).get()).size, 2);
});

test("customer delivery acceptance is owner-checked, idempotent, and creates the verified settlement", async () => {
  await Promise.all([
    db.collection("bookings").doc(deliveryBookingId).set({
      customerId,
      tailorId,
      status: "DELIVERED",
      totalQuotationAmount: 1100,
      stitchingCharges: 500,
      designCharges: 100,
      fabricCharges: 400,
      deliveryCharges: 100,
      deliveryAcceptanceStatus: "AWAITING CUSTOMER",
      deliveredAt: new Date(),
      deliveryAcceptanceDeadline: new Date(Date.now() + 72 * 60 * 60 * 1000),
    }),
    db.collection("paymentLedger").doc(deliveryAdvanceLedgerId).set({
      bookingId: deliveryBookingId,
      paymentType: "advance",
      paymentStatus: "captured",
      capturedAmountPaise: 44000,
    }),
    db.collection("paymentLedger").doc(deliveryBalanceLedgerId).set({
      bookingId: deliveryBookingId,
      paymentType: "balance",
      paymentStatus: "captured",
      capturedAmountPaise: 66000,
    }),
  ]);

  const endpoint = `/api/customer/bookings/${encodeURIComponent(deliveryBookingId)}/accept-delivery`;
  const nonOwner = await request(endpoint, {}, otherCustomerId);
  assert.equal(nonOwner.status, 403);

  const accepted = await request(endpoint, {}, customerId);
  assert.equal(accepted.status, 200);
  const acceptanceResult = await accepted.json();
  assert.equal(acceptanceResult.accepted, true);
  assert.equal(acceptanceResult.acceptanceType, "manual");
  assert.equal(acceptanceResult.settlementCreated, true);
  assert.equal(acceptanceResult.settlementId, deliveryBookingId);
  assert.equal(acceptanceResult.payoutStatus, "pending_admin_approval");

  const booking = (await db.collection("bookings").doc(deliveryBookingId).get()).data();
  assert.equal(booking.deliveryAcceptanceStatus, "accepted");
  assert.equal(booking.deliveryAcceptedBy, "customer");
  assert.ok(booking.customerAcceptedAt);
  const settlement = (await db.collection("tailorSettlements").doc(deliveryBookingId).get()).data();
  assert.equal(settlement.totalCollectedPaise, 110000);
  assert.equal(settlement.commissionPaise, 11000);
  assert.equal(settlement.tailorPayablePaise, 99000);
  assert.equal(settlement.payoutStatus, "pending_admin_approval");
  const payoutNotificationId = crypto.createHash("sha256")
    .update(`admin-payout-review:${deliveryBookingId}:${adminId}`)
    .digest("hex");
  const deliveryNotifications = await db.collection("notifications")
    .where("bookingId", "==", deliveryBookingId).get();
  const payoutNotifications = deliveryNotifications.docs.filter((entry) =>
    entry.id === payoutNotificationId);
  assert.equal(payoutNotifications.length, 1,
    "The payment backend and settlement trigger must share one deterministic payout notification.");
  assert.equal(payoutNotifications[0].data().userId, adminId);
  assert.equal(payoutNotifications[0].data().url, "/admin/payouts.html");
  const payoutListResponse = await fetch(`${apiBase}/api/admin/tailor-payments`, {
    headers: { Authorization: `Bearer ${adminId}` },
  });
  assert.equal(payoutListResponse.status, 200);
  const payoutList = await payoutListResponse.json();
  const payoutRecord = payoutList.records.find((record) => record.bookingId === deliveryBookingId);
  assert.equal(payoutRecord.payoutStatus, "pending_admin_approval");
  assert.equal(payoutRecord.acceptanceType, "manual");
  assert.equal(payoutRecord.amountReceivedPaise, 110000);
  assert.equal(payoutRecord.commissionAmountPaise, 11000);
  assert.equal(payoutRecord.tailorPayoutAmountPaise, 99000);
  assert.equal((await fetch(`${apiBase}/api/admin/tailor-payments`, {
    headers: { Authorization: `Bearer ${roleOnlyAdminId}` },
  })).status, 403);

  const duplicate = await request(endpoint, {}, customerId);
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).alreadyAccepted, true);
  assert.equal((await db.collection("tailorSettlements").where("bookingId", "==", deliveryBookingId).get()).size, 1);

  await db.collection("tailorPayoutProfiles").doc(tailorId).set({ verificationStatus: "verified" });
  const approvePath = `/api/admin/settlements/${encodeURIComponent(deliveryBookingId)}/approve`;
  assert.equal((await request(approvePath, {}, roleOnlyAdminId)).status, 403);
  const approved = await request(approvePath, {}, adminId);
  assert.equal(approved.status, 200);
  const approvalResult = await approved.json();
  assert.equal(approvalResult.released, false);
  assert.equal(approvalResult.providerConfigured, false);
  assert.equal(approvalResult.payoutStatus, "approved_pending_provider");
  const duplicateApproval = await request(approvePath, {}, adminId);
  assert.equal((await duplicateApproval.json()).alreadyApproved, true);

  const blockedRelease = await request(`/api/admin/settlements/${deliveryBookingId}/release`, {}, adminId);
  assert.equal(blockedRelease.status, 503);
  const payPath = `/api/admin/settlements/${deliveryBookingId}/pay`;
  const transferDate = new Date().toISOString().slice(0, 10);
  const payoutRequest = {
    reference: `TEST-UTR-${fixtureId}`,
    amountPaise: 99000,
    transferDate,
    transferCompleted: true,
  };
  assert.equal((await request(payPath, payoutRequest, roleOnlyAdminId)).status, 403);
  const invalidPayout = await request(payPath, {
    ...payoutRequest,
    amountPaise: 1,
  }, adminId);
  assert.equal(invalidPayout.status, 409);
  const payoutResponse = await request(payPath, payoutRequest, adminId);
  assert.equal(payoutResponse.status, 200);
  assert.equal((await payoutResponse.json()).payoutStatus, "paid");
  const payoutRetry = await request(payPath, payoutRequest, adminId);
  assert.equal((await payoutRetry.json()).alreadyRecorded, true);
  const finalSettlement = (await db.collection("tailorSettlements").doc(deliveryBookingId).get()).data();
  assert.equal(finalSettlement.payoutStatus, "paid");
  assert.equal(finalSettlement.payoutReference, payoutRequest.reference);
  assert.equal(finalSettlement.paidAmountPaise, 99000);
  assert.equal(finalSettlement.payoutTransactionId, null);
  assert.equal(finalSettlement.payoutDate.toDate().toISOString().slice(0, 10), transferDate);
  assert.equal((await db.collection("tailorSettlements").doc(deliveryBookingId).collection("payoutHistory").get()).size, 2);
});

test("a customer delivery dispute blocks manual acceptance and settlement", async () => {
  const bookingData = () => ({
    customerId,
    tailorId,
    status: "Delivered",
    totalQuotationAmount: 1100,
    stitchingCharges: 500,
    designCharges: 100,
    fabricCharges: 400,
    deliveryCharges: 100,
    deliveryAcceptanceStatus: "awaiting_customer",
    deliveryAcceptanceDeadline: new Date(Date.now() + 72 * 60 * 60 * 1000),
  });
  await Promise.all([
    db.collection("bookings").doc(disputedDeliveryBookingId).set(bookingData()),
    db.collection("bookings").doc(upheldDisputeBookingId).set(bookingData()),
    db.collection("paymentLedger").doc(disputeAdvanceLedgerId).set({
      bookingId: disputedDeliveryBookingId,
      paymentType: "advance",
      paymentStatus: "captured",
      capturedAmountPaise: 44000,
    }),
    db.collection("paymentLedger").doc(disputeBalanceLedgerId).set({
      bookingId: disputedDeliveryBookingId,
      paymentType: "balance",
      paymentStatus: "captured",
      capturedAmountPaise: 66000,
    }),
  ]);

  const dispute = await request("/api/bookings/delivery/dispute", {
    bookingId: disputedDeliveryBookingId,
    reason: "The delivered garment has an issue.",
  }, customerId);
  assert.equal(dispute.status, 200);
  const disputeNotifications = await db.collection("notifications")
    .where("bookingId", "==", disputedDeliveryBookingId).get();
  assert.equal(disputeNotifications.size, 1);
  assert.equal(disputeNotifications.docs[0].data().userId, adminId);
  assert.equal(disputeNotifications.docs[0].data().url, "/admin/payouts.html");

  const acceptance = await request(
    `/api/customer/bookings/${encodeURIComponent(disputedDeliveryBookingId)}/accept-delivery`,
    {},
    customerId,
  );
  assert.equal(acceptance.status, 409);
  assert.equal((await db.collection("bookings").doc(disputedDeliveryBookingId).get()).data().deliveryAcceptanceStatus, "disputed");
  assert.equal((await db.collection("tailorSettlements").doc(disputedDeliveryBookingId).get()).exists, false);

  const resolvePath = `/api/admin/bookings/${encodeURIComponent(disputedDeliveryBookingId)}/delivery-dispute/resolve`;
  assert.equal((await request(resolvePath, { resolution: "reject" }, roleOnlyAdminId)).status, 403);
  assert.equal((await request(resolvePath, { resolution: "reject" }, adminId)).status, 200);
  const resolvedBooking = (await db.collection("bookings").doc(disputedDeliveryBookingId).get()).data();
  assert.equal(resolvedBooking.deliveryAcceptanceStatus, "accepted");
  assert.equal(resolvedBooking.deliveryAcceptedBy, "admin_resolution");
  const resolvedSettlement = (await db.collection("tailorSettlements").doc(disputedDeliveryBookingId).get()).data();
  assert.equal(resolvedSettlement.totalCollectedPaise, 110000);
  assert.equal(resolvedSettlement.payoutStatus, "pending_admin_approval");
  assert.equal((await request(resolvePath, { resolution: "reject" }, adminId)).status, 409);

  await request("/api/bookings/delivery/dispute", {
    bookingId: upheldDisputeBookingId,
    reason: "The delivered garment has an issue.",
  }, customerId);
  const upholdPath = `/api/admin/bookings/${encodeURIComponent(upheldDisputeBookingId)}/delivery-dispute/resolve`;
  assert.equal((await request(upholdPath, { resolution: "accept" }, adminId)).status, 200);
  const upheldBooking = (await db.collection("bookings").doc(upheldDisputeBookingId).get()).data();
  assert.equal(upheldBooking.deliveryAcceptanceStatus, "dispute_upheld");
  assert.equal(upheldBooking.payoutStatus, "on_hold");
  assert.equal((await db.collection("tailorSettlements").doc(upheldDisputeBookingId).get()).exists, false);
});

test("expired confirmation is rejected and an unpaid balance cannot create a settlement", async () => {
  const deliveredBooking = {
    customerId,
    tailorId,
    status: "Delivered",
    totalQuotationAmount: 1100,
    stitchingCharges: 500,
    designCharges: 100,
    fabricCharges: 400,
    deliveryCharges: 100,
    deliveryAcceptanceStatus: "awaiting_customer",
  };
  await Promise.all([
    db.collection("bookings").doc(expiredDeliveryBookingId).set({
      ...deliveredBooking,
      deliveryAcceptanceDeadline: new Date(Date.now() - 1),
    }),
    db.collection("bookings").doc(unpaidDeliveryBookingId).set({
      ...deliveredBooking,
      deliveryAcceptanceDeadline: new Date(Date.now() + 72 * 60 * 60 * 1000),
    }),
    db.collection("paymentLedger").doc(unpaidAdvanceLedgerId).set({
      bookingId: unpaidDeliveryBookingId,
      paymentType: "advance",
      paymentStatus: "captured",
      capturedAmountPaise: 44000,
    }),
  ]);
  const expiredResponse = await request(
    `/api/customer/bookings/${encodeURIComponent(expiredDeliveryBookingId)}/accept-delivery`,
    {},
    customerId,
  );
  assert.equal(expiredResponse.status, 409);
  assert.equal((await db.collection("bookings").doc(expiredDeliveryBookingId).get()).data().deliveryAcceptanceStatus, "awaiting_customer");

  const unpaidResponse = await request(
    `/api/customer/bookings/${encodeURIComponent(unpaidDeliveryBookingId)}/accept-delivery`,
    {},
    customerId,
  );
  assert.equal(unpaidResponse.status, 200);
  assert.equal((await db.collection("tailorSettlements").doc(unpaidDeliveryBookingId).get()).exists, false);
  const adminListResponse = await fetch(`${apiBase}/api/admin/tailor-payments`, {
    headers: { Authorization: `Bearer ${adminId}` },
  });
  const adminList = await adminListResponse.json();
  const unpaidRecord = adminList.records.find((record) => record.bookingId === unpaidDeliveryBookingId);
  assert.equal(unpaidRecord.payoutStatus, "payment_incomplete");
  assert.equal(unpaidRecord.remainingBalancePaise, 66000);
});

test("settlement creation uses the configured commission percentage", async () => {
  const bookingId = `${fixtureId}-configured-commission`;
  const paymentId = `${fixtureId}-configured-commission-payment`;
  const settingRef = db.collection("platformSettings").doc("commission");
  const previousSetting = await settingRef.get();
  await Promise.all([
    settingRef.set({ percent: 12.5 }),
    db.collection("bookings").doc(bookingId).set({
      customerId,
      tailorId,
      status: "Delivered",
      totalQuotationAmount: 1100,
      stitchingCharges: 500,
      designCharges: 100,
      fabricCharges: 400,
      deliveryCharges: 100,
      deliveryAcceptanceStatus: "accepted",
      customerAcceptedAt: new Date(),
    }),
    db.collection("paymentLedger").doc(paymentId).set({
      bookingId,
      paymentType: "advance",
      paymentStatus: "captured",
      capturedAmountPaise: 110000,
    }),
  ]);
  try {
    const result = await createEligibleSettlement(db, bookingId);
    assert.equal(result.eligible, true);
    const settlement = (await db.collection("tailorSettlements").doc(bookingId).get()).data();
    assert.equal(settlement.commissionPercent, 12.5);
    assert.equal(settlement.commissionPaise, 13750);
    assert.equal(settlement.tailorPayablePaise, 96250);
  } finally {
    await Promise.all([
      db.collection("bookings").doc(bookingId).delete(),
      db.collection("paymentLedger").doc(paymentId).delete(),
      db.collection("tailorSettlements").doc(bookingId).delete(),
      previousSetting.exists ? settingRef.set(previousSetting.data()) : settingRef.delete(),
    ]);
  }
});

test("legacy delivered bookings initialize securely without resetting recovered delivery dates", async () => {
  const recoveredDeliveredAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await Promise.all([
    db.collection("bookings").doc(legacyDeliveryBookingId).set({
      customerId,
      tailorId,
      status: "DELIVERED",
      deliveryAcceptanceStatus: "Not initialized",
    }),
    db.collection("bookings").doc(timestampedLegacyDeliveryBookingId).set({
      customerId,
      tailorId,
      status: "Delivered",
      deliveredAt: recoveredDeliveredAt,
    }),
  ]);
  const initPath = (id) =>
    `/api/customer/bookings/${encodeURIComponent(id)}/initialize-delivery-acceptance`;
  assert.equal((await request(initPath(legacyDeliveryBookingId), {}, otherCustomerId)).status, 403);

  const initializedResponse = await request(initPath(legacyDeliveryBookingId), {}, customerId);
  assert.equal(initializedResponse.status, 200);
  const initialized = (await db.collection("bookings").doc(legacyDeliveryBookingId).get()).data();
  assert.equal(initialized.status, "DELIVERED");
  assert.equal(initialized.deliveryAcceptanceStatus, "awaiting_customer");
  assert.equal(initialized.payoutStatus, "pending_confirmation");
  assert.equal(initialized.deliveryAcceptanceInitializationSource, "initialization_time_used");
  assert.equal(
    initialized.deliveryAcceptanceDeadline.toDate().getTime() - initialized.deliveredAt.toDate().getTime(),
    72 * 60 * 60 * 1000,
  );
  assert.equal(
    initialized.deliveryWindowStartedAt.toDate().getTime(),
    initialized.deliveredAt.toDate().getTime(),
  );

  const duplicateInitialization = await request(initPath(legacyDeliveryBookingId), {}, customerId);
  assert.equal((await duplicateInitialization.json()).initialized, false);
  const acceptance = await request(
    `/api/customer/bookings/${encodeURIComponent(legacyDeliveryBookingId)}/accept-delivery`,
    {},
    customerId,
  );
  assert.equal(acceptance.status, 200);
  const acceptedBooking = (await db.collection("bookings").doc(legacyDeliveryBookingId).get()).data();
  assert.equal(acceptedBooking.deliveryAcceptanceStatus, "accepted");
  assert.equal(acceptedBooking.payoutStatus, "pending_admin_approval");

  const recoveredResponse = await request(initPath(timestampedLegacyDeliveryBookingId), {}, customerId);
  assert.equal(recoveredResponse.status, 200);
  const timestampedBooking = (await db.collection("bookings").doc(timestampedLegacyDeliveryBookingId).get()).data();
  assert.equal(timestampedBooking.deliveredAt.toDate().getTime(), recoveredDeliveredAt.getTime());
  assert.equal(
    timestampedBooking.deliveryAcceptanceDeadline.toDate().getTime(),
    recoveredDeliveredAt.getTime() + 72 * 60 * 60 * 1000,
  );
  assert.equal(timestampedBooking.deliveryAcceptanceInitializationSource, "existing_delivery_timestamp");
});

async function createAcceptedBooking(bookingId, customerIdValue) {
  await db.collection("bookings").doc(bookingId).set({
    customerId: customerIdValue,
    tailorId,
    status: "Awaiting Payment",
    paymentStatus: "Awaiting Payment",
    quotationStatus: "Accepted",
    quotationBookingId: bookingId,
    quotationCustomerId: customerIdValue,
    quotationTailorId: tailorId,
    quotationVisibility: "customer",
    quotationVersion: 2,
    quotationAcceptedAt: new Date(),
    advanceAmount: 500,
    totalAmount: 2000,
  });
}

async function createPendingBooking(bookingId, customerIdValue) {
  await db.collection("bookings").doc(bookingId).set({
    customerId: customerIdValue,
    tailorId,
    status: "Quotation Sent",
    paymentStatus: "Not Due",
    quotationStatus: "Sent",
    quotationBookingId: bookingId,
    quotationCustomerId: customerIdValue,
    quotationTailorId: tailorId,
    quotationVisibility: "customer",
    quotationVersion: 2,
    advanceAmount: 500,
    totalAmount: 2000,
  });
}

async function request(path, body, token) {
  const response = await fetch(`${apiBase}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return response;
}

function requestHealthWithHost(port, hostname) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: "127.0.0.1",
      port,
      path: "/health",
      headers: { host: `${hostname}:${port}` },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({
        status: response.statusCode,
        body: JSON.parse(body),
      }));
    });
    request.on("error", reject);
    request.end();
  });
}

function signPayment(orderId, paymentId) {
  return crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex");
}

function sendWebhook(rawBody, signature, eventId) {
  return fetch(`${apiBase}/api/payments/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-razorpay-signature": signature,
      "x-razorpay-event-id": eventId,
    },
    body: rawBody,
  });
}
