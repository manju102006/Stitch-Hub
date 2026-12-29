const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
const app = admin.initializeApp({ projectId }, `quotation-tests-${Date.now()}`);
const db = app.firestore();
const auth = app.auth();
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const functionsHost = process.env.FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001";
const testId = `quotation-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const customerUid = `${testId}-customer`;
const otherCustomerUid = `${testId}-other-customer`;
const tailorUid = `${testId}-tailor`;
const otherTailorUid = `${testId}-other-tailor`;
const bookingId = `${testId}-booking`;
const rejectedBookingId = `${testId}-rejected-booking`;
const password = "test-password-123";

function documentName(collectionName, id) {
  return `projects/${projectId}/databases/(default)/documents/${collectionName}/${id}`;
}

async function signIn(uid) {
  const response = await fetch(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `${uid}@example.invalid`,
        password,
        returnSecureToken: true,
      }),
    },
  );
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.idToken;
}

async function callFunction(name, token, data) {
  return fetch(`http://${functionsHost}/${projectId}/us-central1/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ data }),
  });
}

async function commitWrites(token, writes) {
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents:commit`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ writes }),
    },
  );
}

async function queryNotifications(token, uid) {
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents:runQuery`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "notifications" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "userId" },
              op: "EQUAL",
              value: { stringValue: uid },
            },
          },
        },
      }),
    },
  );
}

async function createBooking(id) {
  await db.collection("bookings").doc(id).set({
    customerId: customerUid,
    tailorId: tailorUid,
    status: "Accepted",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

async function cleanup() {
  const notifications = await db.collection("notifications").where("userId", "==", customerUid).get();
  await Promise.all([
    ...notifications.docs.map((entry) => entry.ref.delete()),
    db.collection("bookings").doc(bookingId).delete(),
    db.collection("bookings").doc(rejectedBookingId).delete(),
    db.collection("users").doc(customerUid).delete(),
    db.collection("users").doc(otherCustomerUid).delete(),
    db.collection("users").doc(tailorUid).delete(),
    db.collection("users").doc(otherTailorUid).delete(),
    db.collection("tailors").doc(tailorUid).delete(),
    db.collection("tailors").doc(otherTailorUid).delete(),
    ...[customerUid, otherCustomerUid, tailorUid, otherTailorUid].map(async (uid) => {
      try {
        await auth.deleteUser(uid);
      } catch (error) {
        if (error.code !== "auth/user-not-found") throw error;
      }
    }),
  ]);
}

async function main() {
  assert.ok(firestoreHost && authHost, "Run this test with Auth, Firestore, and Functions emulators.");
  try {
    await Promise.all(
      [customerUid, otherCustomerUid, tailorUid, otherTailorUid].map((uid) =>
        auth.createUser({ uid, email: `${uid}@example.invalid`, password }),
      ),
    );
    await Promise.all([
      db.collection("users").doc(customerUid).set({ uid: customerUid, role: "customer", accountStatus: "active" }),
      db.collection("users").doc(otherCustomerUid).set({ uid: otherCustomerUid, role: "customer", accountStatus: "active" }),
      db.collection("users").doc(tailorUid).set({ uid: tailorUid, role: "tailor", accountStatus: "active" }),
      db.collection("users").doc(otherTailorUid).set({ uid: otherTailorUid, role: "tailor", accountStatus: "active" }),
      db.collection("tailors").doc(tailorUid).set({ ownerId: tailorUid, verificationStatus: "approved" }),
      db.collection("tailors").doc(otherTailorUid).set({ ownerId: otherTailorUid, verificationStatus: "approved" }),
      createBooking(bookingId),
      createBooking(rejectedBookingId),
    ]);

    const [customerToken, otherCustomerToken, tailorToken, otherTailorToken] = await Promise.all(
      [customerUid, otherCustomerUid, tailorUid, otherTailorUid].map(signIn),
    );
    const baseQuote = {
      bookingId,
      items: {
        stitchingCharges: 1200,
        designCharges: 200,
        fabricCharges: 0,
        deliveryCharges: 100,
      },
      advancePercentage: 30,
      estimatedCompletionDays: 12,
      notes: "Fabric supplied by customer.",
      submissionId: `${testId}-submission-1`,
    };

    const sent = await callFunction("sendQuotation", tailorToken, baseQuote);
    assert.equal(sent.status, 200, await sent.text());
    const sentBooking = (await db.collection("bookings").doc(bookingId).get()).data();
    assert.equal(sentBooking.quotationBookingId, bookingId);
    assert.equal(sentBooking.quotationCustomerId, customerUid);
    assert.equal(sentBooking.quotationTailorId, tailorUid);
    assert.equal(sentBooking.stitchingCharges, 1200);
    assert.equal(sentBooking.designCharges, 200);
    assert.equal(sentBooking.fabricCharges, 0);
    assert.equal(sentBooking.deliveryCharges, 100);
    assert.equal(sentBooking.totalAmount, 1500);
    assert.equal(sentBooking.advancePercentage, 30);
    assert.equal(sentBooking.advanceAmount, 450);
    assert.equal(sentBooking.remainingAmount, 1050);
    assert.equal(sentBooking.estimatedCompletionDays, 12);
    assert.equal(sentBooking.quotationNotes, baseQuote.notes);
    assert.equal(sentBooking.pricingNotes, baseQuote.notes);
    assert.equal(sentBooking.quotationStatus, "Sent");
    assert.equal(sentBooking.quotationVisibility, "customer");
    assert.ok(sentBooking.quotationCreatedAt instanceof admin.firestore.Timestamp);
    assert.ok(sentBooking.quotationSentAt instanceof admin.firestore.Timestamp);

    const notifications = await db.collection("notifications").where("userId", "==", customerUid).get();
    assert.equal(notifications.size, 1);
    assert.equal(notifications.docs[0].data().title, "Quotation Received");
    assert.equal(notifications.docs[0].data().recipientId, customerUid);
    assert.equal(notifications.docs[0].data().bookingId, bookingId);
    assert.equal(notifications.docs[0].data().isInternal, undefined);
    assert.equal(
      notifications.docs[0].id,
      crypto.createHash("sha256")
        .update(`quotation-sent:${bookingId}:${baseQuote.submissionId}:${customerUid}`)
        .digest("hex"),
      "The callable and booking trigger must share the submission's deterministic notification ID.",
    );
    const visibleNotifications = await queryNotifications(customerToken, customerUid);
    assert.equal(visibleNotifications.status, 200);
    assert.equal((await visibleNotifications.json()).filter((entry) => entry.document).length, 1);

    const retry = await callFunction("sendQuotation", tailorToken, baseQuote);
    assert.equal(retry.status, 200, await retry.text());
    assert.equal((await db.collection("notifications").where("userId", "==", customerUid).get()).size, 1);
    const duplicateQuote = await callFunction("sendQuotation", tailorToken, {
      ...baseQuote,
      submissionId: `${testId}-submission-duplicate`,
    });
    assert.notEqual(duplicateQuote.status, 200, "A second identical quotation must be rejected.");

    const wrongTailor = await callFunction("sendQuotation", otherTailorToken, {
      ...baseQuote,
      submissionId: `${testId}-wrong-tailor`,
    });
    assert.equal(wrongTailor.status, 403, await wrongTailor.text());

    const customerRead = await fetch(
      `http://${firestoreHost}/v1/${documentName("bookings", bookingId)}`,
      { headers: { Authorization: `Bearer ${customerToken}` } },
    );
    assert.equal(customerRead.status, 200);
    const unrelatedRead = await fetch(
      `http://${firestoreHost}/v1/${documentName("bookings", bookingId)}`,
      { headers: { Authorization: `Bearer ${otherCustomerToken}` } },
    );
    assert.equal(unrelatedRead.status, 403);
    const priceEdit = await commitWrites(customerToken, [{
      update: {
        name: documentName("bookings", bookingId),
        fields: { stitchingCharges: { doubleValue: "1" } },
      },
      updateMask: { fieldPaths: ["stitchingCharges"] },
    }]);
    assert.equal(priceEdit.status, 403, "Customers must not edit quotation prices.");

    const rejected = await callFunction("respondToQuotation", customerToken, {
      bookingId,
      action: "reject",
    });
    assert.equal(rejected.status, 200, await rejected.text());
    assert.equal((await db.collection("bookings").doc(bookingId).get()).data().quotationStatus, "Rejected");

    const revised = await callFunction("sendQuotation", tailorToken, {
      ...baseQuote,
      items: { ...baseQuote.items, stitchingCharges: 1300 },
      submissionId: `${testId}-submission-2`,
    });
    assert.equal(revised.status, 200, await revised.text());
    const revisedBooking = (await db.collection("bookings").doc(bookingId).get()).data();
    assert.equal(revisedBooking.quotationStatus, "Sent");
    assert.equal(revisedBooking.stitchingCharges, 1300);
    assert.equal((await db.collection("notifications").where("userId", "==", customerUid).get()).size, 2);

    const accepted = await callFunction("respondToQuotation", customerToken, {
      bookingId,
      action: "accept",
    });
    assert.equal(accepted.status, 200, await accepted.text());
    const acceptedBooking = (await db.collection("bookings").doc(bookingId).get()).data();
    assert.equal(acceptedBooking.quotationStatus, "Accepted");
    assert.equal(acceptedBooking.paymentStatus, "Awaiting Payment");

    const secondQuote = await callFunction("sendQuotation", tailorToken, {
      ...baseQuote,
      bookingId: rejectedBookingId,
      submissionId: `${testId}-submission-rejected`,
    });
    assert.equal(secondQuote.status, 200, await secondQuote.text());
    const changesRequested = await callFunction("respondToQuotation", customerToken, {
      bookingId: rejectedBookingId,
      action: "request_changes",
    });
    assert.equal(changesRequested.status, 200, await changesRequested.text());
    assert.equal(
      (await db.collection("bookings").doc(rejectedBookingId).get()).data().quotationStatus,
      "Changes Requested",
    );

    console.log("Quotation send, customer visibility, notification, duplicate protection, rejection, revision, acceptance, and price security passed.");
  } finally {
    await cleanup();
    await app.delete();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
