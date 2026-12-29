const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const admin = require("firebase-admin");
const { sendNotificationPush } = require("../index");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
if (!admin.apps.length) admin.initializeApp({ projectId });
const db = admin.firestore();
const testId = `notification-workflow-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
const customerUid = `${testId}-customer`;
const tailorUid = `${testId}-tailor`;
const adminUid = `${testId}-admin`;
const roleOnlyAdminUid = `${testId}-role-only-admin`;
const verificationApplicantUid = `${testId}-verification-applicant`;
const adminTokenId = `${testId}-admin-token`;
const customerPushTokenId = `${testId}-customer-push-token`;
const tailorPushTokenId = `${testId}-tailor-push-token`;
const retrySuccessTokenId = `${testId}-retry-success-token`;
const retryTransientTokenId = `${testId}-retry-transient-token`;
const retryInvalidTokenId = `${testId}-retry-invalid-token`;
const retryPushNotificationId = `${testId}-retry-push`;
const customerPushNotificationId = `${testId}-customer-push`;
const tailorPushNotificationId = `${testId}-tailor-push`;
const bookingId = `${testId}-booking`;
const clientBookingId = `${testId}-client-booking`;
const rejectedBookingId = `${testId}-rejected-booking`;
const completedBookingId = `${testId}-completed-booking`;
const disputedBookingId = `${testId}-disputed-booking`;
const pendingSettlementId = `${testId}-pending-settlement`;
const eligibleSettlementId = `${testId}-eligible-settlement`;
const duplicateSettlementId = `${testId}-duplicate-settlement`;
const processingSettlementId = `${testId}-processing-settlement`;
const successfulSettlementId = `${testId}-successful-settlement`;
const failedSettlementId = `${testId}-failed-settlement`;
const rejectedSettlementId = `${testId}-rejected-settlement`;
const supportTicketId = `${testId}-support-ticket`;
const complaintId = `${testId}-complaint`;
const tailorSupportTicketId = `${testId}-tailor-support-ticket`;
const reviewId = `${testId}-review`;
const paymentId = `${testId}-payment`;
const transitionedPaymentId = `${testId}-transitioned-payment`;
const balancePaymentId = `${testId}-balance-payment`;
const messageId = `${testId}-message`;
const trackingId = `${testId}-tracking`;
const adminPushNotificationIds = [
  `${testId}-admin-booking-push`,
  `${testId}-admin-payment-push`,
  `${testId}-admin-auto-delivery-push`,
  `${testId}-admin-delivery-confirmed-push`,
  `${testId}-admin-delivery-dispute-push`,
  `${testId}-admin-tailor-verification-push`,
  `${testId}-admin-support-ticket-push`,
  `${testId}-admin-complaint-push`,
  `${testId}-admin-payout-review-push`,
  `${testId}-admin-bank-verification-push`,
  retryPushNotificationId,
];

async function findNotification(uid, predicate) {
  const snapshot = await db.collection("notifications").where("userId", "==", uid).get();
  return snapshot.docs.find((entry) => predicate(entry.data()));
}

async function waitForNotification(uid, predicate, description, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const notification = await findNotification(uid, predicate);
    if (notification) return notification;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function notificationsFor(uid) {
  return db.collection("notifications").where("userId", "==", uid).get();
}

function activityNotificationId(key, recipientUid) {
  return crypto.createHash("sha256").update(`${key}:${recipientUid}`).digest("hex");
}

async function setupAdminAccounts() {
  await Promise.all([
    admin.auth().createUser({ uid: adminUid }),
    admin.auth().createUser({ uid: roleOnlyAdminUid }),
  ]);
  await Promise.all([
    admin.auth().setCustomUserClaims(adminUid, { admin: true, role: "admin" }),
    admin.auth().setCustomUserClaims(roleOnlyAdminUid, { admin: false, role: "admin" }),
  ]);
  await Promise.all([
    db.collection("users").doc(adminUid).set({ role: "admin" }),
    db.collection("users").doc(roleOnlyAdminUid).set({ role: "admin" }),
    db.collection("users").doc(customerUid).set({ role: "customer" }),
    db.collection("users").doc(tailorUid).set({ role: "tailor" }),
    db.collection("users").doc(verificationApplicantUid).set({ role: "tailor" }),
  ]);
}

async function waitForPushState(notificationId, status, timeoutMs = 20000) {
  const ref = db.collection("notificationPushDeliveries").doc(notificationId);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = await ref.get();
    if (snapshot.exists && snapshot.data().status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for push state ${status} for ${notificationId}.`);
}

async function cleanup() {
  const [customerNotifications, tailorNotifications, adminNotifications,
    roleOnlyAdminNotifications, applicantNotifications] = await Promise.all([
    notificationsFor(customerUid),
    notificationsFor(tailorUid),
    notificationsFor(adminUid),
    notificationsFor(roleOnlyAdminUid),
    notificationsFor(verificationApplicantUid),
  ]);
  const notifications = [
    ...customerNotifications.docs,
    ...tailorNotifications.docs,
    ...adminNotifications.docs,
    ...roleOnlyAdminNotifications.docs,
    ...applicantNotifications.docs,
  ];
  const batch = db.batch();
  notifications.forEach((entry) => {
    batch.delete(entry.ref);
    batch.delete(db.collection("notificationPushDeliveries").doc(entry.id));
  });
  batch.delete(db.collection("bookings").doc(bookingId));
  batch.delete(db.collection("bookings").doc(clientBookingId));
  batch.delete(db.collection("bookings").doc(rejectedBookingId));
  batch.delete(db.collection("bookings").doc(completedBookingId));
  batch.delete(db.collection("bookings").doc(disputedBookingId));
  batch.delete(db.collection("paymentLedger").doc(paymentId));
  batch.delete(db.collection("paymentLedger").doc(transitionedPaymentId));
  batch.delete(db.collection("paymentLedger").doc(balancePaymentId));
  batch.delete(db.collection("payments").doc(`${testId}-failed-attempt`));
  batch.delete(db.collection("conversations").doc(`${customerUid}_${tailorUid}`)
    .collection("messages").doc(messageId));
  batch.delete(db.collection("tailorVerifications").doc(tailorUid));
  batch.delete(db.collection("tailorVerifications").doc(verificationApplicantUid));
  batch.delete(db.collection("tailorPayoutProfiles").doc(tailorUid));
  batch.delete(db.collection("tailorPayoutProfiles").doc(`${testId}-bank-request`));
  batch.delete(db.collection("tailorSettlements").doc(pendingSettlementId));
  batch.delete(db.collection("tailorSettlements").doc(eligibleSettlementId));
  batch.delete(db.collection("tailorSettlements").doc(duplicateSettlementId));
  batch.delete(db.collection("tailorSettlements").doc(processingSettlementId));
  batch.delete(db.collection("tailorSettlements").doc(successfulSettlementId));
  batch.delete(db.collection("tailorSettlements").doc(failedSettlementId));
  batch.delete(db.collection("tailorSettlements").doc(rejectedSettlementId));
  batch.delete(db.collection("supportTickets").doc(supportTicketId));
  batch.delete(db.collection("supportTickets").doc(complaintId));
  batch.delete(db.collection("supportTickets").doc(tailorSupportTicketId));
  batch.delete(db.collection("reviews").doc(reviewId));
  batch.delete(db.collection("fabricTracking").doc(trackingId));
  batch.delete(db.collection("users").doc(adminUid));
  batch.delete(db.collection("users").doc(roleOnlyAdminUid));
  batch.delete(db.collection("users").doc(customerUid));
  batch.delete(db.collection("users").doc(tailorUid));
  batch.delete(db.collection("users").doc(verificationApplicantUid));
  batch.delete(db.collection("fcmTokens").doc(adminTokenId));
  batch.delete(db.collection("fcmTokens").doc(customerPushTokenId));
  batch.delete(db.collection("fcmTokens").doc(tailorPushTokenId));
  batch.delete(db.collection("fcmTokens").doc(retrySuccessTokenId));
  batch.delete(db.collection("fcmTokens").doc(retryTransientTokenId));
  batch.delete(db.collection("fcmTokens").doc(retryInvalidTokenId));
  adminPushNotificationIds.forEach((notificationId) => {
    batch.delete(db.collection("notificationPushDeliveries").doc(notificationId));
  });
  batch.delete(db.collection("notificationPushDeliveries").doc(customerPushNotificationId));
  batch.delete(db.collection("notificationPushDeliveries").doc(tailorPushNotificationId));
  await batch.commit();
  await Promise.all([adminUid, roleOnlyAdminUid].map(async (uid) => {
    try {
      await admin.auth().deleteUser(uid);
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
    }
  }));
}

async function testNotificationDestinations() {
  const { notificationDestination } = await import("../../js/notification-destinations.mjs");
  const origin = "https://stitchhub.test";
  const adminCases = [
    {
      notification: {
        type: "booking_update",
        bookingId,
        url: `/customer/booking-details.html?id=${bookingId}`,
      },
      expected: `/admin/bookings.html?bookingId=${bookingId}`,
    },
    {
      notification: {
        type: "payment_captured",
        bookingId,
        url: "/customer/payments.html",
      },
      expected: "/admin/payments.html",
    },
    {
      notification: { type: "delivery_auto_accepted", bookingId },
      expected: "/admin/payouts.html",
    },
    {
      notification: { type: "delivery_customer_confirmed", bookingId },
      expected: "/admin/payouts.html",
    },
    {
      notification: { type: "delivery_dispute_created", bookingId },
      expected: "/admin/payouts.html",
    },
    {
      notification: {
        type: "tailor_verification_application",
        url: `/admin/tailor-verification.html?tailorId=${verificationApplicantUid}`,
      },
      expected: `/admin/tailor-verification.html?tailorId=${verificationApplicantUid}`,
    },
    {
      notification: {
        type: "support_ticket_created",
        url: "/admin/complaints.html",
      },
      expected: "/admin/complaints.html",
    },
    {
      notification: {
        type: "complaint_created",
        url: "/admin/complaints.html",
      },
      expected: "/admin/complaints.html",
    },
    {
      notification: {
        type: "payout_review",
        url: "/admin/payouts.html",
      },
      expected: "/admin/payouts.html",
    },
    {
      notification: {
        type: "bank_verification_requested",
        url: "/admin/tailors.html#bank-account-verification",
      },
      expected: "/admin/tailors.html#bank-account-verification",
    },
  ];

  for (const { notification, expected } of adminCases) {
    assert.equal(notificationDestination(notification, "admin", origin), expected);
  }
  assert.equal(
    notificationDestination(adminCases[0].notification, "customer", origin),
    `/customer/booking-details.html?id=${bookingId}`,
    "Customer destinations must remain unchanged.",
  );
  assert.equal(
    notificationDestination({ type: "booking_update", bookingId }, "tailor", origin),
    `/tailor/order-details.html?id=${bookingId}`,
  );
  assert.equal(
    notificationDestination({ type: "payment_captured", bookingId }, "tailor", origin),
    "/tailor/payment-details.html",
  );
  assert.equal(
    notificationDestination({ type: "verification_update" }, "customer", origin),
    "/customer/notifications.html",
  );

  await db.collection("users").doc(adminUid).set({ role: "admin" });
  await Promise.all([
    db.collection("fcmTokens").doc(adminTokenId).set({
      userId: adminUid,
      token: adminTokenId,
    }),
    db.collection("fcmTokens").doc(customerPushTokenId).set({
      userId: customerUid,
      token: customerPushTokenId,
    }),
    db.collection("fcmTokens").doc(tailorPushTokenId).set({
      userId: tailorUid,
      token: tailorPushTokenId,
    }),
  ]);
  const sentMessages = [];
  const messaging = admin.messaging();
  const originalSendEachForMulticast = messaging.sendEachForMulticast;
  messaging.sendEachForMulticast = async (message) => {
    sentMessages.push(message);
    return { responses: message.tokens.map(() => ({ success: true })) };
  };
  try {
    for (let index = 0; index < adminCases.length; index += 1) {
      const { notification, expected } = adminCases[index];
      const event = {
        data: { data: () => ({ ...notification, userId: adminUid }) },
        params: { notificationId: adminPushNotificationIds[index] },
      };
      await sendNotificationPush.run(event);
      assert.equal(
        sentMessages[sentMessages.length - 1].data.url,
        expected,
        `Admin browser push should navigate to ${expected}.`,
      );
      if (index === 0) {
        const successfulAttemptCount = sentMessages.length;
        await sendNotificationPush.run(event);
        assert.equal(sentMessages.length, successfulAttemptCount,
          "A delivered push event must not be sent again when its trigger is retried.");
      }
    }
    const rolePushCases = [
      {
        recipientUid: customerUid,
        token: customerPushTokenId,
        notificationId: customerPushNotificationId,
        notification: { type: "booking_update", bookingId },
        expected: `/customer/booking-details.html?id=${bookingId}`,
      },
      {
        recipientUid: tailorUid,
        token: tailorPushTokenId,
        notificationId: tailorPushNotificationId,
        notification: { type: "booking_update", bookingId },
        expected: `/tailor/order-details.html?id=${bookingId}`,
      },
    ];
    for (const pushCase of rolePushCases) {
      await sendNotificationPush.run({
        data: { data: () => ({ ...pushCase.notification, userId: pushCase.recipientUid }) },
        params: { notificationId: pushCase.notificationId },
      });
      assert.equal(sentMessages[sentMessages.length - 1].tokens[0], pushCase.token);
      assert.equal(sentMessages[sentMessages.length - 1].data.url, pushCase.expected);
    }
  } finally {
    messaging.sendEachForMulticast = originalSendEachForMulticast;
    await Promise.all([
      db.collection("fcmTokens").doc(adminTokenId).delete(),
      db.collection("fcmTokens").doc(customerPushTokenId).delete(),
      db.collection("fcmTokens").doc(tailorPushTokenId).delete(),
    ]);
  }
}

async function testPushDeliveryRetriesAndTokenCleanup() {
  const tokenEntries = [
    { id: retrySuccessTokenId, token: `${testId}-valid-fcm-token` },
    { id: retryTransientTokenId, token: `${testId}-temporary-failure-fcm-token` },
    { id: retryInvalidTokenId, token: `${testId}-expired-fcm-token` },
  ];
  await Promise.all(tokenEntries.map((entry) => db.collection("fcmTokens").doc(entry.id).set({
    userId: customerUid,
    token: entry.token,
  })));

  const messaging = admin.messaging();
  const originalSendEachForMulticast = messaging.sendEachForMulticast;
  const attempts = [];
  const notification = {
    userId: customerUid,
    type: "booking_update",
    title: "Booking updated",
    message: "Your booking has an update.",
    bookingId,
    url: `/customer/booking-details.html?id=${bookingId}`,
  };
  const event = {
    data: { data: () => notification },
    params: { notificationId: retryPushNotificationId },
  };
  const successfulHash = crypto.createHash("sha256").update(tokenEntries[0].token).digest("hex");
  const transientHash = crypto.createHash("sha256").update(tokenEntries[1].token).digest("hex");

  try {
    messaging.sendEachForMulticast = async (message) => {
      attempts.push(message);
      return {
        responses: message.tokens.map((token) => {
          if (token === tokenEntries[0].token) return { success: true };
          if (token === tokenEntries[2].token) {
            return {
              success: false,
              error: { code: "messaging/registration-token-not-registered" },
            };
          }
          return {
            success: false,
            error: { code: "messaging/server-unavailable" },
          };
        }),
      };
    };

    await assert.rejects(
      sendNotificationPush.run(event),
      /notification push delivery\(s\) failed and may be retried/,
    );
    const firstDelivery = (await db.collection("notificationPushDeliveries")
      .doc(retryPushNotificationId).get()).data();
    assert.equal(firstDelivery.status, "retryable");
    assert.ok(firstDelivery.deliveredTokenHashes.includes(successfulHash));
    assert.equal((await db.collection("fcmTokens").doc(retryInvalidTokenId).get()).exists, false,
      "Expired FCM registrations must be deleted.");

    messaging.sendEachForMulticast = async (message) => {
      attempts.push(message);
      return { responses: message.tokens.map(() => ({ success: true })) };
    };
    await sendNotificationPush.run(event);
    const retriedDelivery = (await db.collection("notificationPushDeliveries")
      .doc(retryPushNotificationId).get()).data();
    assert.equal(retriedDelivery.status, "delivered");
    assert.ok(retriedDelivery.deliveredTokenHashes.includes(successfulHash));
    assert.ok(retriedDelivery.deliveredTokenHashes.includes(transientHash));
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[1].tokens, [tokenEntries[1].token],
      "A retry must skip already-delivered tokens and send only to transient failures.");

    await sendNotificationPush.run(event);
    assert.equal(attempts.length, 2,
      "A completed delivery must remain idempotent across further trigger retries.");
  } finally {
    messaging.sendEachForMulticast = originalSendEachForMulticast;
    await Promise.all(tokenEntries.map((entry) => db.collection("fcmTokens").doc(entry.id).delete()));
  }
}

async function testAdminActionNotifications() {
  const verificationRef = db.collection("tailorVerifications").doc(verificationApplicantUid);
  await verificationRef.set({
    ownerId: verificationApplicantUid,
    verificationStatus: "pending",
    personalDetails: { fullName: "Private Applicant Name" },
    identityVerification: { aadhaarLastFour: "1234", consentGiven: true },
    updatedAt: new Date(),
  });
  const application = await waitForNotification(
    adminUid,
    (entry) => entry.type === "tailor_verification_application",
    "the tailor verification application alert",
  );
  assert.equal(application.data().url, `/admin/tailor-verification.html?tailorId=${verificationApplicantUid}`);
  assert.doesNotMatch(application.data().message, /Private Applicant Name|1234/);

  await verificationRef.update({
    verificationStatus: "rejected",
    rejectionReason: "private reviewer notes",
  });
  await verificationRef.update({
    verificationStatus: "pending",
    personalDetails: { fullName: "Updated Private Applicant Name" },
    identityVerification: { aadhaarLastFour: "9876", consentGiven: true, consentedAt: new Date() },
  });
  const resubmission = await waitForNotification(
    adminUid,
    (entry) => entry.type === "tailor_verification_resubmission",
    "the tailor verification resubmission alert",
  );
  assert.equal(resubmission.data().url, application.data().url);
  assert.doesNotMatch(resubmission.data().message, /Updated Private Applicant Name|9876|private reviewer notes/);
  await verificationRef.update({ updatedAt: new Date() });

  await db.collection("supportTickets").doc(supportTicketId).set({
    userId: customerUid,
    userRole: "customer",
    category: "Payment",
    subject: "Private support subject",
    description: "Private customer support details",
    status: "open",
    resolution: "",
  });
  const supportAlert = await waitForNotification(
    adminUid,
    (entry) => entry.type === "support_ticket_created",
    "the customer support ticket alert",
  );
  assert.equal(supportAlert.data().url, "/admin/complaints.html");
  assert.doesNotMatch(supportAlert.data().message, /Private support subject|Private customer support details/);

  await db.collection("supportTickets").doc(complaintId).set({
    userId: customerUid,
    userRole: "customer",
    category: "Complaint",
    subject: "Private complaint subject",
    description: "Private complaint details",
    status: "open",
    resolution: "",
  });
  const complaintAlert = await waitForNotification(
    adminUid,
    (entry) => entry.type === "complaint_created",
    "the customer complaint alert",
  );
  assert.equal(complaintAlert.data().url, "/admin/complaints.html");
  assert.doesNotMatch(complaintAlert.data().message, /Private complaint subject|Private complaint details/);

  await db.collection("tailorSettlements").doc(pendingSettlementId).set({
    bookingId: pendingSettlementId,
    payoutStatus: "pending_admin_approval",
    customerId: customerUid,
    tailorId: tailorUid,
    tailorPayablePaise: 250000,
  });
  const pendingPayoutAlert = await waitForNotification(
    adminUid,
    (entry) => entry.type === "payout_review" && entry.bookingId === pendingSettlementId,
    "the pending payout settlement alert",
  );
  assert.equal(pendingPayoutAlert.data().url, "/admin/payouts.html");
  assert.equal(pendingPayoutAlert.data().customerId, undefined);
  assert.equal(pendingPayoutAlert.data().tailorId, undefined);
  assert.doesNotMatch(pendingPayoutAlert.data().message, /250000/);
  assert.ok(!pendingPayoutAlert.data().message.includes(customerUid));
  await db.collection("tailorSettlements").doc(pendingSettlementId).update({ reviewNote: "unrelated" });
  await db.collection("tailorSettlements").doc(eligibleSettlementId).set({
    bookingId: eligibleSettlementId,
    payoutStatus: "eligible",
  });
  const eligiblePayoutAlert = await waitForNotification(
    adminUid,
    (entry) => entry.type === "payout_review" && entry.bookingId === eligibleSettlementId,
    "the eligible payout settlement alert",
  );
  assert.equal(eligiblePayoutAlert.data().url, "/admin/payouts.html");
  assert.equal(eligiblePayoutAlert.data().customerId, undefined);
  assert.equal(eligiblePayoutAlert.data().tailorId, undefined);
  assert.doesNotMatch(eligiblePayoutAlert.data().message, /250000/);
  assert.ok(!eligiblePayoutAlert.data().message.includes(customerUid));
  await db.collection("tailorSettlements").doc(eligibleSettlementId).update({ reviewNote: "unrelated" });

  const existingDeliveryAlert = db.collection("notifications").doc(activityNotificationId(
    `admin-payout-review:${duplicateSettlementId}`,
    adminUid,
  ));
  await existingDeliveryAlert.set({
    userId: adminUid,
    recipientId: adminUid,
    bookingId: duplicateSettlementId,
    type: "delivery_auto_accepted",
    title: "Delivery automatically confirmed",
    message: "Verify full collection before approving tailor payment.",
    url: "/admin/payouts.html",
    read: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.collection("tailorSettlements").doc(duplicateSettlementId).set({
    bookingId: duplicateSettlementId,
    payoutStatus: "pending_admin_approval",
  });
  const deduplicatedPayoutAlert = await waitForNotification(
    adminUid,
    (entry) => entry.bookingId === duplicateSettlementId,
    "the existing delivery alert shared with the payout review event",
  );
  assert.equal(deduplicatedPayoutAlert.id, existingDeliveryAlert.id,
    "The settlement trigger must reuse the delivery alert and avoid a duplicate.");

  const bankProfileId = `${testId}-bank-request`;
  const bankProfileRef = db.collection("tailorPayoutProfiles").doc(bankProfileId);
  await bankProfileRef.set({
    tailorId: tailorUid,
    accountHolderName: "Private Bank Account Holder",
    bankName: "Private Bank Name",
    ifsc: "TEST0001234",
    accountNumberEncrypted: "private-encrypted-account",
    accountNumberLast4: "4321",
    verificationStatus: "pending",
    submittedAt: new Date(),
  });
  const bankAlert = await waitForNotification(
    adminUid,
    (entry) => entry.type === "bank_verification_requested",
    "the bank account verification request alert",
  );
  assert.equal(bankAlert.data().url, "/admin/tailors.html#bank-account-verification");
  assert.doesNotMatch(
    `${bankAlert.data().title} ${bankAlert.data().message}`,
    /Private Bank Account Holder|Private Bank Name|TEST0001234|4321|private-encrypted-account/,
  );
  await bankProfileRef.update({
    accountNumberEncrypted: "replacement-private-encrypted-account",
    accountNumberLast4: "8765",
    submittedAt: new Date(),
  });
  await waitForNotification(
    adminUid,
    (entry) => entry.type === "bank_verification_requested"
      && entry.id !== bankAlert.id,
    "the bank account verification resubmission alert",
  );

  await new Promise((resolve) => setTimeout(resolve, 500));
  const adminAlerts = (await notificationsFor(adminUid)).docs.map((entry) => entry.data());
  assert.equal(
    adminAlerts.filter((entry) => entry.type === "tailor_verification_application"
      || entry.type === "tailor_verification_resubmission").length,
    2,
    "An unrelated verification update must not create another admin alert.",
  );
  assert.equal(
    adminAlerts.filter((entry) => entry.bookingId === pendingSettlementId
      || entry.bookingId === eligibleSettlementId
      || entry.bookingId === duplicateSettlementId).length,
    3,
    "Unrelated settlement updates must not create another payout alert.",
  );
  assert.equal((await notificationsFor(roleOnlyAdminUid)).size, 0,
    "A profile with an Admin role but without the Admin custom claims must not receive alerts.");
  const adminNotificationDocs = await notificationsFor(adminUid);
  for (const notification of adminNotificationDocs.docs) {
    await waitForPushState(notification.id, "no_tokens");
  }
}

async function testCustomerTailorNotifications() {
  const supportRef = db.collection("supportTickets").doc(supportTicketId);
  await supportRef.update({ status: "in_progress", updatedAt: new Date() });
  const supportStatus = await waitForNotification(
    customerUid,
    (entry) => entry.type === "support_ticket_status_updated",
    "the customer support ticket status notification",
  );
  assert.equal(supportStatus.data().url, "/customer/support.html");
  assert.match(supportStatus.data().message, /in progress/);

  await supportRef.update({
    resolution: "Private admin reply with sensitive information.",
    updatedAt: new Date(),
  });
  const supportReply = await waitForNotification(
    customerUid,
    (entry) => entry.type === "support_ticket_admin_reply",
    "the customer support reply notification",
  );
  assert.equal(supportReply.data().url, "/customer/support.html");
  assert.doesNotMatch(supportReply.data().message, /Private admin reply with sensitive information/);
  await supportRef.update({ updatedAt: new Date() });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const customerTicketAlerts = (await notificationsFor(customerUid)).docs
    .map((entry) => entry.data());
  assert.equal(customerTicketAlerts.filter((entry) => entry.type === "support_ticket_status_updated").length, 1);
  assert.equal(customerTicketAlerts.filter((entry) => entry.type === "support_ticket_admin_reply").length, 1);

  const complaintRef = db.collection("supportTickets").doc(complaintId);
  await complaintRef.update({ status: "in_progress", updatedAt: new Date() });
  const complaintStatus = await waitForNotification(
    customerUid,
    (entry) => entry.type === "complaint_status_updated",
    "the customer complaint status notification",
  );
  assert.equal(complaintStatus.data().url, "/customer/support.html");
  await complaintRef.update({
    resolution: "Private complaint resolution.",
    updatedAt: new Date(),
  });
  const complaintReply = await waitForNotification(
    customerUid,
    (entry) => entry.type === "complaint_admin_reply",
    "the customer complaint reply notification",
  );
  assert.equal(complaintReply.data().url, "/customer/support.html");
  assert.doesNotMatch(complaintReply.data().message, /Private complaint resolution/);

  const tailorTicketRef = db.collection("supportTickets").doc(tailorSupportTicketId);
  await tailorTicketRef.set({
    userId: tailorUid,
    userRole: "tailor",
    category: "Account",
    subject: "Private tailor support subject",
    description: "Private tailor support details",
    status: "open",
    resolution: "",
  });
  await tailorTicketRef.update({ status: "in_progress", updatedAt: new Date() });
  const tailorTicketStatus = await waitForNotification(
    tailorUid,
    (entry) => entry.type === "support_ticket_status_updated",
    "the tailor support ticket status notification",
  );
  assert.equal(tailorTicketStatus.data().url, "/tailor/notifications.html");
  await tailorTicketRef.update({
    resolution: "Private tailor support reply.",
    updatedAt: new Date(),
  });
  const tailorTicketReply = await waitForNotification(
    tailorUid,
    (entry) => entry.type === "support_ticket_admin_reply",
    "the tailor support reply notification",
  );
  assert.equal(tailorTicketReply.data().url, "/tailor/notifications.html");
  assert.doesNotMatch(tailorTicketReply.data().message, /Private tailor support reply/);
  await tailorTicketRef.update({
    status: "resolved",
    resolution: "Combined private tailor response.",
    updatedAt: new Date(),
  });
  const tailorTicketUpdate = await waitForNotification(
    tailorUid,
    (entry) => entry.type === "support_ticket_updated",
    "the combined tailor support update notification",
  );
  assert.equal(tailorTicketUpdate.data().url, "/tailor/notifications.html");
  assert.doesNotMatch(tailorTicketUpdate.data().message, /Combined private tailor response/);
  assert.equal(
    (await notificationsFor(customerUid)).docs.some((entry) =>
      entry.data().url === "/tailor/notifications.html"),
    false,
    "Tailor support updates must not be sent to customers.",
  );
  assert.equal(
    (await notificationsFor(tailorUid)).docs.some((entry) =>
      entry.data().url === "/customer/support.html"),
    false,
    "Customer support updates must not be sent to tailors.",
  );

  await db.collection("reviews").doc(reviewId).set({
    customerId: customerUid,
    customerName: "Private Customer Name",
    tailorId: tailorUid,
    bookingId: `${testId}-review-booking`,
    rating: 5,
    text: "Private review text",
    createdAt: new Date(),
  });
  const review = await waitForNotification(
    tailorUid,
    (entry) => entry.type === "review_received",
    "the tailor customer-review notification",
  );
  assert.equal(review.data().url, "/tailor/reviews.html");
  assert.doesNotMatch(review.data().message, /Private Customer Name|Private review text/);
  assert.equal(await findNotification(customerUid, (entry) => entry.type === "review_received"), undefined);

  const payoutTransitions = [
    { settlementId: processingSettlementId, finalStatus: null },
    { settlementId: successfulSettlementId, finalStatus: "paid", finalType: "payout_paid" },
    { settlementId: failedSettlementId, finalStatus: "failed", finalType: "payout_failed" },
    { settlementId: rejectedSettlementId, finalStatus: "rejected", finalType: "payout_failed" },
  ];
  for (const { settlementId, finalStatus, finalType } of payoutTransitions) {
    const settlementRef = db.collection("tailorSettlements").doc(settlementId);
    await settlementRef.set({
      bookingId: settlementId,
      tailorId: tailorUid,
      payoutStatus: "pending_admin_approval",
      tailorPayablePaise: 99000,
    });
    const settlementUrl = `/tailor/payout-details.html?id=${settlementId}`;
    const eligible = await waitForNotification(
      tailorUid,
      (entry) => entry.type === "payout_eligible" && entry.url === settlementUrl,
      "the tailor eligible settlement notification",
    );
    assert.equal(eligible.data().url, settlementUrl);
    await settlementRef.update({ payoutStatus: "eligible", updatedAt: new Date() });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(
      (await notificationsFor(tailorUid)).docs
        .filter((entry) => entry.data().type === "payout_eligible"
          && entry.data().url === settlementUrl).length,
      1,
      "Equivalent eligible statuses must not duplicate a tailor settlement alert.",
    );

    await settlementRef.update({ payoutStatus: "approved_pending_provider", updatedAt: new Date() });
    const processing = await waitForNotification(
      tailorUid,
      (entry) => entry.type === "payout_processing" && entry.url === settlementUrl,
      "the tailor payout processing notification",
    );
    assert.equal(processing.data().url, settlementUrl);
    assert.doesNotMatch(processing.data().message, /99000|bank|account|IFSC/i);
    if (finalStatus) {
      await settlementRef.update({ payoutStatus: finalStatus, updatedAt: new Date() });
      const completedPayout = await waitForNotification(
        tailorUid,
        (entry) => entry.type === finalType && entry.url === settlementUrl
          && entry.id !== processing.id,
        `the tailor payout ${finalStatus} notification`,
      );
      assert.equal(completedPayout.data().url, settlementUrl);
      assert.doesNotMatch(completedPayout.data().message, /99000|bank|account|IFSC/i);
    }
  }
  assert.equal(
    (await notificationsFor(customerUid)).docs.some((entry) =>
      entry.data().type.startsWith("payout_")),
    false,
    "Tailor payout updates must not be sent to customers.",
  );
}

async function run() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Run with the Firestore emulator.");
  try {
    await setupAdminAccounts();
    await testNotificationDestinations();
    await testPushDeliveryRetriesAndTokenCleanup();
    await testAdminActionNotifications();
    await testCustomerTailorNotifications();
    await db.collection("bookings").doc(bookingId).set({
      customerId: customerUid,
      tailorId: tailorUid,
      status: "Booking Received",
      stage: "Booking Confirmed",
    });
    const bookingCreated = await waitForNotification(
      tailorUid,
      (entry) => entry.bookingId === bookingId && entry.type === "booking_created",
      "the tailor booking request",
    );
    assert.equal(bookingCreated.data().userId, tailorUid);
    await waitForPushState(bookingCreated.id, "no_tokens");
    const adminBookingCreated = await waitForNotification(
      adminUid,
      (entry) => entry.bookingId === bookingId && entry.type === "booking_created",
      "the Admin booking request alert",
    );
    assert.equal(adminBookingCreated.data().url, `/admin/bookings.html?bookingId=${bookingId}`);
    assert.doesNotMatch(adminBookingCreated.data().message, new RegExp(customerUid));
    assert.equal(
      adminBookingCreated.id,
      activityNotificationId(`admin-booking-created:${bookingId}`, adminUid),
    );

    await db.collection("bookings").doc(rejectedBookingId).set({
      customerId: customerUid,
      tailorId: tailorUid,
      status: "Booking Received",
      stage: "Booking Confirmed",
    });
    await waitForNotification(
      tailorUid,
      (entry) => entry.bookingId === rejectedBookingId && entry.type === "booking_created",
      "the second tailor booking request",
    );

    const clientBookingNotification = db.collection("notifications").doc(`booking_${clientBookingId}`);
    const clientBookingBatch = db.batch();
    clientBookingBatch.set(db.collection("bookings").doc(clientBookingId), {
      customerId: customerUid,
      tailorId: tailorUid,
      status: "Booking Received",
      stage: "Booking Confirmed",
    });
    clientBookingBatch.set(clientBookingNotification, {
      userId: tailorUid,
      recipientId: tailorUid,
      customerId: customerUid,
      tailorId: tailorUid,
      bookingId: clientBookingId,
      type: "new_booking",
      title: "New Booking Request",
      message: "New booking request from customer for custom garment.",
      read: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await clientBookingBatch.commit();
    const clientBookingAlert = await waitForNotification(
      tailorUid,
      (entry) => entry.bookingId === clientBookingId && entry.type === "new_booking",
      "the client-created tailor booking request",
    );
    assert.equal(clientBookingAlert.id, `booking_${clientBookingId}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const clientBookingAlerts = (await notificationsFor(tailorUid)).docs
      .filter((entry) => entry.data().bookingId === clientBookingId);
    assert.equal(clientBookingAlerts.length, 1, "A client-created booking must produce one tailor alert.");
    assert.equal(clientBookingAlerts[0].data().recipientId, tailorUid);

    await db.collection("bookings").doc(bookingId).update({
      status: "Accepted",
      stage: "Booking Confirmed",
    });
    const bookingAccepted = await waitForNotification(
      customerUid,
      (entry) => entry.bookingId === bookingId && entry.type === "booking_update",
      "the customer booking acceptance",
    );
    assert.equal(bookingAccepted.data().title, "Booking accepted");

    await db.collection("bookings").doc(rejectedBookingId).update({ status: "Rejected" });
    const bookingRejected = await waitForNotification(
      customerUid,
      (entry) => entry.bookingId === rejectedBookingId && entry.type === "booking_update",
      "the customer booking rejection",
    );
    assert.equal(bookingRejected.data().title, "Booking declined");
    await db.collection("bookings").doc(rejectedBookingId).update({
      status: "Accepted",
      quotationStatus: "Sent",
    });
    const quotationSent = await waitForNotification(
      customerUid,
      (entry) => entry.bookingId === rejectedBookingId && entry.type === "quotation_sent",
      "the customer quotation notification",
    );
    assert.equal(quotationSent.data().url, `/customer/booking-details.html?id=${rejectedBookingId}`);
    await db.collection("bookings").doc(rejectedBookingId).update({
      status: "Accepted",
      quotationStatus: "Rejected",
    });
    const quotationRejected = await waitForNotification(
      tailorUid,
      (entry) => entry.bookingId === rejectedBookingId && entry.type === "quotation_response",
      "the tailor quotation rejection",
    );
    assert.equal(quotationRejected.data().title, "Quotation declined");

    await db.collection("bookings").doc(bookingId).update({
      status: "Awaiting Payment",
      quotationStatus: "Accepted",
    });
    const quotationResponse = await waitForNotification(
      tailorUid,
      (entry) => entry.bookingId === bookingId && entry.type === "quotation_response",
      "the tailor quotation response",
    );
    assert.equal(quotationResponse.data().title, "Quotation accepted");

    await db.collection("bookings").doc(bookingId).update({ updatedAt: new Date() });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const customerBookingUpdates = (await notificationsFor(customerUid)).docs
      .filter((entry) => entry.data().bookingId === bookingId && entry.data().type === "booking_update");
    assert.equal(customerBookingUpdates.length, 1, "A non-status booking edit must not create duplicate activity notifications.");

    await db.collection("paymentLedger").doc(paymentId).set({
      bookingId,
      customerUid,
      tailorUid,
      paymentType: "advance",
      paymentStatus: "captured",
      amountPaise: 25000,
      capturedAmountPaise: 25000,
    });
    const [customerPayment, tailorPayment] = await Promise.all([
      waitForNotification(customerUid, (entry) => entry.bookingId === bookingId && entry.type === "payment_captured", "the customer captured-payment notification"),
      waitForNotification(tailorUid, (entry) => entry.bookingId === bookingId && entry.type === "payment_captured", "the tailor captured-payment notification"),
    ]);
    assert.match(customerPayment.data().message, /INR 250\.00/);
    assert.equal(tailorPayment.data().recipientId, tailorUid);
    const adminAdvancePayment = await waitForNotification(
      adminUid,
      (entry) => entry.bookingId === bookingId
        && entry.type === "payment_captured"
        && entry.message.includes("captured advance payment"),
      "the Admin advance payment alert",
    );
    assert.equal(adminAdvancePayment.data().url, "/admin/payments.html");
    assert.equal(adminAdvancePayment.data().customerUid, undefined);
    assert.equal(adminAdvancePayment.data().tailorUid, undefined);

    const transitionedPaymentRef = db.collection("paymentLedger").doc(transitionedPaymentId);
    await transitionedPaymentRef.set({
      bookingId,
      customerUid,
      tailorUid,
      paymentType: "transition-test",
      paymentStatus: "pending",
      amountPaise: 50000,
      capturedAmountPaise: 50000,
    });
    await transitionedPaymentRef.update({ reconciliationNote: "Still pending." });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const transitionNotification = (entry) =>
      entry.type === "payment_captured" && entry.message.includes("transition-test");
    assert.equal(
      await findNotification(customerUid, transitionNotification),
      undefined,
      "Unrelated updates to an uncaptured ledger must not create payment notifications.",
    );

    await transitionedPaymentRef.update({ paymentStatus: "captured" });
    const [transitionedCustomerPayment, transitionedTailorPayment] = await Promise.all([
      waitForNotification(customerUid, transitionNotification, "the transitioned customer payment"),
      waitForNotification(tailorUid, transitionNotification, "the transitioned tailor payment"),
    ]);
    assert.match(transitionedCustomerPayment.data().message, /INR 500\.00/);
    assert.equal(transitionedTailorPayment.data().recipientId, tailorUid);

    await transitionedPaymentRef.update({ reconciliationNote: "Captured and reconciled." });
    await transitionedPaymentRef.update({ paymentStatus: "pending" });
    await transitionedPaymentRef.update({ paymentStatus: "captured" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(
      (await notificationsFor(customerUid)).docs.filter((entry) => transitionNotification(entry.data())).length,
      1,
      "Repeated captured transitions for one payment must not create duplicate notifications.",
    );
    assert.equal(
      (await notificationsFor(tailorUid)).docs.filter((entry) => transitionNotification(entry.data())).length,
      1,
      "Repeated captured transitions for one payment must not create duplicate notifications.",
    );
    assert.equal(
      (await db.collection("notifications").doc(activityNotificationId(
        `admin-payment-captured:${transitionedPaymentId}`,
        adminUid,
      )).get()).exists,
      true,
      "A captured transition must create one idempotent Admin alert.",
    );

    await db.collection("paymentLedger").doc(balancePaymentId).set({
      bookingId,
      customerUid,
      tailorUid,
      paymentType: "balance",
      paymentStatus: "captured",
      amountPaise: 75000,
      capturedAmountPaise: 75000,
    });
    const balanceNotification = await waitForNotification(
      customerUid,
      (entry) => entry.bookingId === bookingId
        && entry.type === "payment_captured"
        && entry.message.includes("balance payment"),
      "the balance payment confirmation",
    );
    assert.match(balanceNotification.data().message, /INR 750\.00/);
    const adminBalancePayment = await waitForNotification(
      adminUid,
      (entry) => entry.bookingId === bookingId
        && entry.type === "payment_captured"
        && entry.message.includes("captured balance payment"),
      "the Admin balance payment alert",
    );
    assert.equal(adminBalancePayment.data().url, "/admin/payments.html");

    const failedAttemptRef = db.collection("payments").doc(`${testId}-failed-attempt`);
    await failedAttemptRef.set({ bookingId, customerId: customerUid, status: "created" });
    await failedAttemptRef.update({ status: "failed", paymentStatus: "Failed" });
    const paymentFailure = await waitForNotification(
      customerUid,
      (entry) => entry.bookingId === bookingId && entry.type === "payment_failed",
      "the payment failure notification",
    );
    assert.equal(paymentFailure.data().userId, customerUid);

    await db.collection("conversations").doc(`${customerUid}_${tailorUid}`)
      .collection("messages").doc(messageId).set({
        senderId: customerUid,
        receiverId: tailorUid,
        text: "Private message content is not copied to the notification.",
      });
    const newMessage = await waitForNotification(
      tailorUid,
      (entry) => entry.conversationId === `${customerUid}_${tailorUid}` && entry.type === "message",
      "the recipient message notification",
    );
    assert.equal(newMessage.data().userId, tailorUid);
    assert.equal(
      (await findNotification(customerUid, (entry) => entry.type === "message")),
      undefined,
      "The message sender must not receive their own notification.",
    );

    const verificationRef = db.collection("tailorVerifications").doc(tailorUid);
    await verificationRef.set({ verificationStatus: "pending" });
    await verificationRef.update({ verificationStatus: "approved" });
    const verification = await waitForNotification(
      tailorUid,
      (entry) => entry.type === "verification_update",
      "the tailor verification decision",
    );
    assert.equal(verification.data().title, "Tailor verification approved");
    await verificationRef.update({
      verificationStatus: "rejected",
      rejectionReason: "Resubmit a clearer portfolio document.",
    });
    const verificationRejected = await waitForNotification(
      tailorUid,
      (entry) => entry.type === "verification_update"
        && entry.title === "Tailor verification update",
      "the tailor verification rejection",
    );
    assert.match(verificationRejected.data().message, /not approved/);
    assert.equal(verificationRejected.data().url, "/tailor/verification.html");

    const payoutProfileRef = db.collection("tailorPayoutProfiles").doc(tailorUid);
    await payoutProfileRef.set({ verificationStatus: "pending" });
    await payoutProfileRef.update({ verificationStatus: "verified" });
    const bankVerification = await waitForNotification(
      tailorUid,
      (entry) => entry.type === "verification_update" && entry.title === "Payout account verified",
      "the payout account verification decision",
    );
    assert.equal(bankVerification.data().userId, tailorUid);
    await payoutProfileRef.update({
      verificationStatus: "rejected",
      rejectionReason: "Private account number ending 4321 must not appear in notifications.",
    });
    const bankRejection = await waitForNotification(
      tailorUid,
      (entry) => entry.type === "verification_update" && entry.title === "Payout account update",
      "the tailor bank verification rejection notification",
    );
    assert.equal(bankRejection.data().url, "/tailor/payment-details.html");
    assert.doesNotMatch(bankRejection.data().message, /4321|Private account number/);

    await db.collection("fabricTracking").doc(trackingId).set({
      bookingId,
      customerId: customerUid,
      tailorId: tailorUid,
      status: "Stitching Completed",
      deliveryStatus: "In Progress",
    });
    await db.collection("fabricTracking").doc(trackingId).update({
      status: "Ready for Delivery",
      deliveryStatus: "Ready",
    });
    const delivery = await waitForNotification(
      customerUid,
      (entry) => entry.bookingId === bookingId && entry.type === "delivery_update",
      "the order-ready notification",
    );
    assert.equal(delivery.data().title, "Order ready");

    await db.collection("bookings").doc(bookingId).update({
      status: "Ready for Delivery",
      stage: "Ready for Delivery",
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const readyNotifications = (await notificationsFor(customerUid)).docs
      .filter((entry) => entry.data().bookingId === bookingId
        && entry.data().type === "delivery_update"
        && entry.data().title === "Order ready");
    assert.equal(readyNotifications.length, 1,
      "Booking and fabric-tracking updates for the same ready milestone must share one notification.");
    assert.equal(readyNotifications[0].id, activityNotificationId(`delivery:${bookingId}:ready`, customerUid));

    await db.collection("fabricTracking").doc(trackingId).update({
      status: "Delivered",
      deliveryStatus: "Delivered",
    });
    await waitForNotification(
      customerUid,
      (entry) => entry.bookingId === bookingId
        && entry.type === "delivery_update"
        && entry.title === "Order delivered",
      "the delivered tracking notification",
    );
    await db.collection("bookings").doc(bookingId).update({
      status: "Delivered",
      stage: "Delivered",
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const deliveredNotifications = (await notificationsFor(customerUid)).docs
      .filter((entry) => entry.data().bookingId === bookingId
        && entry.data().type === "delivery_update"
        && entry.data().title === "Order delivered");
    assert.equal(deliveredNotifications.length, 1,
      "Booking and fabric-tracking updates for the same delivered milestone must share one notification.");
    assert.equal(
      deliveredNotifications[0].id,
      activityNotificationId(`delivery:${bookingId}:delivered`, customerUid),
    );

    await db.collection("bookings").doc(bookingId).update({
      deliveryAcceptanceStatus: "accepted",
    });
    const deliveryAcceptance = await waitForNotification(
      tailorUid,
      (entry) => entry.bookingId === bookingId
        && entry.type === "delivery_update"
        && entry.title === "Delivery confirmed",
      "the tailor delivery acceptance notification",
    );
    assert.equal(deliveryAcceptance.data().recipientId, tailorUid);

    await db.collection("bookings").doc(completedBookingId).set({
      customerId: customerUid,
      tailorId: tailorUid,
      status: "Delivered",
      stage: "Delivered",
    });
    await db.collection("bookings").doc(completedBookingId).update({
      status: "Completed",
      stage: "Completed",
    });
    const [customerCompletion, tailorCompletion] = await Promise.all([
      waitForNotification(
        customerUid,
        (entry) => entry.bookingId === completedBookingId
          && entry.type === "delivery_update" && entry.title === "Order completed",
        "the customer order completion notification",
      ),
      waitForNotification(
        tailorUid,
        (entry) => entry.bookingId === completedBookingId
          && entry.type === "delivery_update" && entry.title === "Order completed",
        "the tailor order completion notification",
      ),
    ]);
    assert.equal(customerCompletion.data().url, `/customer/booking-details.html?id=${completedBookingId}`);
    assert.equal(tailorCompletion.data().url, `/tailor/order-details.html?id=${completedBookingId}`);

    await db.collection("bookings").doc(disputedBookingId).set({
      customerId: customerUid,
      tailorId: tailorUid,
      status: "Delivered",
      stage: "Delivered",
      deliveryAcceptanceStatus: "disputed",
      deliveryDisputeStatus: "open",
    });
    await db.collection("bookings").doc(disputedBookingId).update({
      deliveryAcceptanceStatus: "dispute_upheld",
      deliveryDisputeStatus: "resolved",
      deliveryDisputeResolution: "accept",
    });
    const disputeResolution = await waitForNotification(
      customerUid,
      (entry) => entry.bookingId === disputedBookingId
        && entry.type === "delivery_dispute_resolved",
      "the customer delivery dispute resolution notification",
    );
    assert.equal(disputeResolution.data().url, `/customer/booking-details.html?id=${disputedBookingId}`);

    const notificationRecipients = [
      customerUid,
      tailorUid,
      adminUid,
      roleOnlyAdminUid,
      verificationApplicantUid,
    ];
    for (const recipientUid of notificationRecipients) {
      const recipientNotifications = await notificationsFor(recipientUid);
      for (const notification of recipientNotifications.docs) {
        await waitForPushState(notification.id, "no_tokens");
      }
    }

    console.log("Customer and tailor booking, support, review, payout, payment, bank, and push notification workflows passed.");
  } finally {
    await cleanup();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
