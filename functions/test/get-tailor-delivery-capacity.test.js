const assert = require("node:assert/strict");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
const app = admin.initializeApp({ projectId }, `availability-capacity-test-${Date.now()}`);
const db = app.firestore();
const auth = app.auth();
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const functionsHost = process.env.FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001";
const testId = `availability-capacity-${Date.now()}`;
const customerId = `${testId}-customer`;
const tailorId = `${testId}-tailor`;
const deliveryDate = "2030-01-10";
const bookingIds = [
  `${testId}-received`,
  `${testId}-accepted`,
  `${testId}-legacy-delivery`,
  `${testId}-completed`,
  `${testId}-delivered`,
  `${testId}-cancelled`,
  `${testId}-rejected`,
];

async function signInWithCustomToken() {
  const customToken = await auth.createCustomToken(customerId);
  const response = await fetch(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    },
  );
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.idToken;
}

async function callCapacity(idToken, date = deliveryDate) {
  const response = await fetch(
    `http://${functionsHost}/${projectId}/us-central1/getTailorDeliveryCapacity`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ data: { tailorId, deliveryDate: date } }),
    },
  );
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.result || body.data;
}

async function cleanup() {
  await Promise.all([
    db.collection("users").doc(customerId).delete(),
    db.collection("tailors").doc(tailorId).delete(),
    db.collection("tailorAvailability").doc(tailorId).delete(),
    ...bookingIds.map((id) => db.collection("bookings").doc(id).delete()),
  ]);
  try {
    await auth.deleteUser(customerId);
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
  }
}

async function run() {
  assert.ok(firestoreHost && authHost, "Run this test with Auth and Firestore emulators.");
  await Promise.all([
    auth.createUser({ uid: customerId, email: `${customerId}@example.test` }),
    db.collection("users").doc(customerId).set({
      role: "customer",
      accountStatus: "active",
    }),
    db.collection("tailors").doc(tailorId).set({
      verificationStatus: "approved",
    }),
    db.collection("tailorAvailability").doc(tailorId).set({
      tailorId,
      deliverySettings: { maxOrdersPerDate: 3 },
    }),
    ...[
      ["Booking Received", "expectedDeliveryDate"],
      ["Accepted", "expectedDeliveryDate"],
      ["In Progress", "deliveryDate"],
      ["Completed", "expectedDeliveryDate"],
      ["Delivered", "expectedDeliveryDate"],
      ["Cancelled", "expectedDeliveryDate"],
      ["Rejected", "expectedDeliveryDate"],
    ].map(([status, dateField], index) =>
      db.collection("bookings").doc(bookingIds[index]).set({
        tailorId,
        status,
        [dateField]: deliveryDate,
      }),
    ),
  ]);

  try {
    const result = await callCapacity(await signInWithCustomToken());
    assert.deepEqual(result, {
      configured: true,
      maximum: 3,
      activeCount: 3,
      remaining: 0,
    });
    const emptyDate = await callCapacity(
      await signInWithCustomToken(),
      "2030-01-11",
    );
    assert.equal(emptyDate.activeCount, 0);
    assert.equal(emptyDate.remaining, 3);
  } finally {
    await cleanup();
  }
}

run().then(() => {
  console.log("Delivery capacity callable counts active bookings and excludes terminal statuses.");
}).catch(async (error) => {
  await cleanup();
  console.error(error);
  process.exitCode = 1;
});
