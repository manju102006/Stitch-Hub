const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const admin = require("firebase-admin");
const { autoAcceptDeliveredBookings } = require("../index");

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error("Run this test with the Firestore emulator enabled.");
}

const db = admin.firestore();
const testId = `delivery-scheduler-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
const customerId = `${testId}-customer`;
const tailorId = `${testId}-tailor`;
const adminId = `${testId}-admin`;
const acceptedBookingId = `${testId}-expired-delivery`;
const disputedBookingId = `${testId}-disputed-delivery`;
const futureBookingId = `${testId}-future-delivery`;
const advancePaymentId = `${testId}-advance`;
const balancePaymentId = `${testId}-balance`;

async function seedBooking(bookingId, acceptanceStatus, deadline) {
  await db.collection("bookings").doc(bookingId).set({
    customerId,
    tailorId,
    status: "Delivered",
    stage: "Delivered",
    totalQuotationAmount: 1100,
    stitchingCharges: 500,
    designCharges: 100,
    fabricCharges: 400,
    deliveryCharges: 100,
    deliveredAt: admin.firestore.Timestamp.fromDate(new Date(Date.now() - 96 * 60 * 60 * 1000)),
    deliveryAcceptanceDeadline: admin.firestore.Timestamp.fromDate(deadline),
    deliveryAcceptanceStatus: acceptanceStatus,
    ...(acceptanceStatus === "disputed" ? { deliveryDisputeStatus: "open" } : {}),
  });
}

async function cleanup() {
  const notifications = await db.collection("notifications").where("bookingId", "==", acceptedBookingId).get();
  await Promise.all([
    db.collection("bookings").doc(acceptedBookingId).delete(),
    db.collection("bookings").doc(disputedBookingId).delete(),
    db.collection("bookings").doc(futureBookingId).delete(),
    db.collection("paymentLedger").doc(advancePaymentId).delete(),
    db.collection("paymentLedger").doc(balancePaymentId).delete(),
    db.collection("tailorSettlements").doc(acceptedBookingId).delete(),
    db.collection("users").doc(adminId).delete(),
    ...notifications.docs.flatMap((entry) => [
      entry.ref.delete(),
      db.collection("notificationPushDeliveries").doc(entry.id).delete(),
    ]),
  ]);
  try {
    await admin.auth().deleteUser(adminId);
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
  }
}

async function run() {
  await admin.auth().createUser({ uid: adminId, email: `${adminId}@example.test` });
  await admin.auth().setCustomUserClaims(adminId, { admin: true, role: "admin" });
  await Promise.all([
    db.collection("users").doc(adminId).set({ role: "admin", accountStatus: "active" }),
    seedBooking(acceptedBookingId, "awaiting_customer", new Date(Date.now() - 24 * 60 * 60 * 1000)),
    seedBooking(disputedBookingId, "disputed", new Date(Date.now() - 24 * 60 * 60 * 1000)),
    seedBooking(futureBookingId, "awaiting_customer", new Date(Date.now() + 60 * 60 * 1000)),
    db.collection("paymentLedger").doc(advancePaymentId).set({
      bookingId: acceptedBookingId,
      paymentType: "advance",
      paymentStatus: "captured",
      capturedAmountPaise: 44000,
    }),
    db.collection("paymentLedger").doc(balancePaymentId).set({
      bookingId: acceptedBookingId,
      paymentType: "balance",
      paymentStatus: "captured",
      capturedAmountPaise: 66000,
    }),
  ]);

  try {
    await autoAcceptDeliveredBookings.run();
    const accepted = (await db.collection("bookings").doc(acceptedBookingId).get()).data();
    const disputed = (await db.collection("bookings").doc(disputedBookingId).get()).data();
    const future = (await db.collection("bookings").doc(futureBookingId).get()).data();
    const settlement = (await db.collection("tailorSettlements").doc(acceptedBookingId).get()).data();
    assert.equal(accepted.deliveryAcceptanceStatus, "auto_accepted");
    assert.ok(accepted.autoAcceptedAt);
    assert.equal(disputed.deliveryAcceptanceStatus, "disputed");
    assert.equal(future.deliveryAcceptanceStatus, "awaiting_customer");
    assert.equal(settlement.deliveryAcceptanceType, "automatic");
    assert.equal(settlement.totalCollectedPaise, 110000);
    assert.equal(settlement.commissionPaise, 11000);
    assert.equal(settlement.tailorPayablePaise, 99000);
    const bookingNotifications = await db.collection("notifications")
      .where("bookingId", "==", acceptedBookingId).get();
    const adminNotifications = bookingNotifications.docs
      .filter((entry) => entry.data().userId === adminId);
    assert.equal(adminNotifications.length, 1,
      "The scheduler and settlement trigger must share one trusted Admin notification.");
    assert.equal(adminNotifications[0].data().url, "/admin/payouts.html");

    await autoAcceptDeliveredBookings.run();
    assert.equal(
      (await db.collection("tailorSettlements").where("bookingId", "==", acceptedBookingId).get()).size,
      1,
      "Repeated scheduler runs must not create duplicate settlements.",
    );
    assert.equal(
      (await db.collection("notifications").where("bookingId", "==", acceptedBookingId).get())
        .docs.filter((entry) => entry.data().userId === adminId).length,
      1,
      "Repeated scheduler runs and settlement events must not duplicate Admin notifications.",
    );
    assert.equal(
      (await db.collection("bookings").doc(acceptedBookingId).get()).data().deliveryAcceptanceStatus,
      "auto_accepted",
    );
  } finally {
    await cleanup();
  }
}

run().then(() => {
  console.log("Delivery scheduler expiry, dispute, future deadline, settlement, and idempotency checks passed.");
}).catch(async (error) => {
  await cleanup();
  console.error(error);
  process.exitCode = 1;
});
