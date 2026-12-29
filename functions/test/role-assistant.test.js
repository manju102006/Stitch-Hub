const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const admin = require("firebase-admin");
const { createRoleAssistantHandler } = require("../role-assistant");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const app = admin.initializeApp({ projectId }, `role-assistant-tests-${Date.now()}`);
const db = app.firestore();
const auth = app.auth();
const testId = `assistant-test-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
const password = "assistant-test-password-123";
const customerUid = `${testId}-customer`;
const otherCustomerUid = `${testId}-other-customer`;
const tailorUid = `${testId}-tailor`;
const otherTailorUid = `${testId}-other-tailor`;
const adminUid = `${testId}-admin`;
const customerBookingId = `${testId}-customer-booking`;
const otherCustomerBookingId = `${testId}-other-customer-booking`;
const tailorBookingId = `${testId}-tailor-booking`;
const otherTailorBookingId = `${testId}-other-tailor-booking`;
const tailorPaymentId = `${testId}-tailor-payment`;
const otherTailorPaymentId = `${testId}-other-tailor-payment`;
const tailorCommissionId = `${testId}-tailor-commission`;
const otherTailorCommissionId = `${testId}-other-tailor-commission`;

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
  assert.equal(response.status, 200, `Could not authenticate ${uid} in the emulator.`);
  return response.json();
}

function callableRequest(uid, token, data) {
  const claims = typeof token?.idToken === "string"
    ? JSON.parse(Buffer.from(token.idToken.split(".")[1], "base64url").toString("utf8"))
    : token;
  return {
    auth: { uid, token: claims },
    data,
  };
}

async function getPrivateHistoryWithClientToken(idToken) {
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users/${customerUid}/assistantChat/primary`,
    { headers: { Authorization: `Bearer ${idToken}` } },
  );
}

async function updatePrivateHistoryWithClientToken(idToken) {
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users/${customerUid}/assistantChat/primary`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ fields: { role: { stringValue: "admin" } } }),
    },
  );
}

async function seedData() {
  const users = [
    [customerUid, { role: "customer", accountStatus: "active" }],
    [otherCustomerUid, { role: "customer", accountStatus: "active" }],
    [tailorUid, { role: "tailor", accountStatus: "active" }],
    [otherTailorUid, { role: "tailor", accountStatus: "active" }],
    [adminUid, { role: "admin" }],
  ];
  await Promise.all(users.map(([uid]) =>
    auth.createUser({ uid, email: `${uid}@example.invalid`, password })));
  await auth.setCustomUserClaims(adminUid, { admin: true, role: "admin" });
  await Promise.all(users.map(([uid, data]) =>
    db.collection("users").doc(uid).set({ uid, ...data })));
  await Promise.all([
    db.collection("tailors").doc(tailorUid).set({
      ownerId: tailorUid,
      shopName: "Test Boutique",
      verificationStatus: "approved",
      services: ["Blouse stitching"],
      specializations: ["Embroidery"],
    }),
    db.collection("tailors").doc(otherTailorUid).set({
      ownerId: otherTailorUid,
      shopName: "Other Boutique",
      verificationStatus: "approved",
    }),
    db.collection("bookings").doc(customerBookingId).set({
      customerId: customerUid,
      tailorId: tailorUid,
      dressType: "Blouse",
      status: "In Progress",
      paymentStatus: "Advance Paid",
      createdAt: admin.firestore.Timestamp.now(),
    }),
    db.collection("bookings").doc(otherCustomerBookingId).set({
      customerId: otherCustomerUid,
      tailorId: otherTailorUid,
      dressType: "Private Customer Design",
      status: "In Progress",
      createdAt: admin.firestore.Timestamp.now(),
    }),
    db.collection("bookings").doc(tailorBookingId).set({
      customerId: customerUid,
      tailorId: tailorUid,
      dressType: "Kurti",
      status: "Accepted",
      measurementSnapshot: {
        measurementUnit: "cm",
        measurements: { Bust: 88, Waist: 70 },
      },
      customerDetails: {
        email: "private-customer@example.invalid",
        phone: "9999999999",
      },
      createdAt: admin.firestore.Timestamp.now(),
    }),
    db.collection("bookings").doc(otherTailorBookingId).set({
      customerId: otherCustomerUid,
      tailorId: otherTailorUid,
      dressType: "Private Garment",
      status: "Accepted",
      measurementSnapshot: {
        measurementUnit: "cm",
        measurements: { Bust: 999 },
      },
      createdAt: admin.firestore.Timestamp.now(),
    }),
    db.collection("payments").doc(tailorPaymentId).set({
      tailorId: tailorUid,
      bookingId: tailorBookingId,
      amount: 125,
      status: "success",
    }),
    db.collection("payments").doc(otherTailorPaymentId).set({
      tailorId: otherTailorUid,
      bookingId: otherTailorBookingId,
      amount: 9000,
      status: "success",
    }),
    db.collection("commissions").doc(tailorCommissionId).set({
      tailorId: tailorUid,
      amount: 12.5,
    }),
    db.collection("commissions").doc(otherTailorCommissionId).set({
      tailorId: otherTailorUid,
      amount: 900,
    }),
  ]);
}

async function cleanup() {
  await Promise.all([
    db.collection("users").doc(customerUid).collection("assistantChat").doc("primary").delete(),
    db.collection("users").doc(otherCustomerUid).collection("assistantChat").doc("primary").delete(),
    db.collection("users").doc(tailorUid).collection("assistantChat").doc("primary").delete(),
    db.collection("users").doc(adminUid).collection("assistantChat").doc("primary").delete(),
    db.collection("bookings").doc(customerBookingId).delete(),
    db.collection("bookings").doc(otherCustomerBookingId).delete(),
    db.collection("bookings").doc(tailorBookingId).delete(),
    db.collection("bookings").doc(otherTailorBookingId).delete(),
    db.collection("payments").doc(tailorPaymentId).delete(),
    db.collection("payments").doc(otherTailorPaymentId).delete(),
    db.collection("commissions").doc(tailorCommissionId).delete(),
    db.collection("commissions").doc(otherTailorCommissionId).delete(),
    db.collection("tailors").doc(tailorUid).delete(),
    db.collection("tailors").doc(otherTailorUid).delete(),
    ...[customerUid, otherCustomerUid, tailorUid, otherTailorUid, adminUid]
      .map((uid) => db.collection("users").doc(uid).delete()),
    ...[customerUid, otherCustomerUid, tailorUid, otherTailorUid, adminUid]
      .map((uid) => auth.deleteUser(uid).catch((error) => {
        if (error.code !== "auth/user-not-found") throw error;
      })),
  ]);
}

async function run() {
  assert.ok(authHost && firestoreHost, "Run this test with the Auth and Firestore emulators.");
  await seedData();
  try {
    const aiRequests = [];
    const handler = createRoleAssistantHandler({
      db,
      getApiKey: () => "emulator-test-key",
      fetchImpl: async (_url, options) => {
        aiRequests.push(JSON.parse(options.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            output: [{
              content: [{ type: "output_text", text: "Here is a test assistant response." }],
            }],
          }),
        };
      },
    });
    const [customerAuth, otherCustomerAuth, tailorAuth, adminAuth] = await Promise.all([
      signIn(customerUid),
      signIn(otherCustomerUid),
      signIn(tailorUid),
      signIn(adminUid),
    ]);

    await assert.rejects(
      handler(callableRequest(adminUid, { role: "admin", admin: false }, { action: "history" })),
      (error) => error.code === "permission-denied",
      "An admin profile without the required admin claims must be denied.",
    );

    await assert.rejects(
      handler(callableRequest(
        customerUid,
        customerAuth,
        { action: "send", message: "My bust is 88 cm" },
      )),
      (error) => error.code === "invalid-argument",
      "Personal measurements must not be forwarded to the AI provider.",
    );
    const customerResult = await handler(callableRequest(
      customerUid,
      customerAuth,
      { action: "send", message: "How do I create a booking?", role: "admin" },
    ));
    assert.equal(customerResult.role, "customer", "The backend must ignore a client-supplied role.");
    assert.equal(customerResult.reply, "Here is a test assistant response.");
    assert.ok(aiRequests[0].instructions.includes("StitchHub Customer Assistant"));
    assert.ok(aiRequests[0].instructions.includes("live account records"));
    assert.ok(!JSON.stringify(aiRequests[0]).includes(customerBookingId));
    assert.ok(!JSON.stringify(aiRequests[0]).includes(otherCustomerBookingId));

    const customerHistory = await handler(callableRequest(
      customerUid,
      customerAuth,
      { action: "history" },
    ));
    assert.equal(customerHistory.messages.length, 2);
    const otherCustomerHistory = await handler(callableRequest(
      otherCustomerUid,
      otherCustomerAuth,
      { action: "history" },
    ));
    assert.deepEqual(otherCustomerHistory.messages, [], "Chat history must be isolated by authenticated UID.");

    const tailorResult = await handler(callableRequest(
      tailorUid,
      tailorAuth,
      { action: "send", message: "How do I update my business availability?" },
    ));
    assert.equal(tailorResult.role, "tailor");
    const tailorPrompt = JSON.stringify(aiRequests[1]);
    assert.ok(tailorPrompt.includes("StitchHub Tailor Assistant"));
    assert.ok(tailorPrompt.includes("live account records"));
    assert.ok(!tailorPrompt.includes(tailorBookingId));
    assert.ok(!tailorPrompt.includes(otherTailorBookingId));
    assert.ok(!tailorPrompt.includes("private-customer@example.invalid"));
    assert.ok(!tailorPrompt.includes('"Bust":88'));

    const adminResult = await handler(callableRequest(
      adminUid,
      adminAuth,
      { action: "send", message: "How do I review verification requests?" },
    ));
    assert.equal(adminResult.role, "admin");
    assert.ok(aiRequests[2].instructions.includes("StitchHub Admin Assistant"));
    assert.ok(aiRequests[2].instructions.includes("live account records"));

    const customerLiveData = await handler(callableRequest(
      customerUid,
      customerAuth,
      { action: "send", message: "Show my booking and payment status" },
    ));
    assert.equal(customerLiveData.source, "firestore");
    assert.ok(customerLiveData.reply.includes(customerBookingId));
    assert.ok(!customerLiveData.reply.includes(otherCustomerBookingId));

    const otherCustomerLiveData = await handler(callableRequest(
      otherCustomerUid,
      otherCustomerAuth,
      { action: "send", message: "Show my order status" },
    ));
    assert.equal(otherCustomerLiveData.source, "firestore");
    assert.ok(otherCustomerLiveData.reply.includes(otherCustomerBookingId));
    assert.ok(!otherCustomerLiveData.reply.includes(customerBookingId));

    const tailorLiveData = await handler(callableRequest(
      tailorUid,
      tailorAuth,
      { action: "send", message: "Show measurements for my assigned booking" },
    ));
    assert.equal(tailorLiveData.source, "firestore");
    assert.ok(tailorLiveData.reply.includes("Bust: 88"));
    assert.ok(!tailorLiveData.reply.includes(otherTailorBookingId));
    assert.ok(!tailorLiveData.reply.includes("999"));

    const tailorPayments = await handler(callableRequest(
      tailorUid,
      tailorAuth,
      { action: "send", message: "Show my payment history" },
    ));
    assert.equal(tailorPayments.source, "firestore");
    assert.ok(tailorPayments.reply.includes("INR 125.00"));
    assert.ok(tailorPayments.reply.includes("INR 12.50"));
    assert.ok(!tailorPayments.reply.includes("9000"));
    assert.ok(!tailorPayments.reply.includes("900.00"));

    const adminLiveData = await handler(callableRequest(
      adminUid,
      adminAuth,
      { action: "send", message: "Show booking statistics" },
    ));
    assert.equal(adminLiveData.source, "firestore");
    assert.ok(adminLiveData.reply.includes("Customers: 2."));
    assert.ok(adminLiveData.reply.includes("Bookings: 4"));
    assert.ok(adminLiveData.reply.includes("INR 9125.00"));
    assert.ok(adminLiveData.reply.includes("INR 912.50"));
    assert.equal(aiRequests.length, 3, "Live Firebase results must not be sent to the external AI provider.");

    await handler(callableRequest(
      customerUid,
      customerAuth,
      { action: "send", message: "How do I update my profile?" },
    ));
    const followupProviderRequest = JSON.stringify(aiRequests[3]);
    assert.ok(!followupProviderRequest.includes(customerBookingId));
    assert.ok(!followupProviderRequest.includes("Bust: 88"));
    assert.ok(!followupProviderRequest.includes("INR 9125.00"));

    const forbiddenClientRead = await getPrivateHistoryWithClientToken(customerAuth.idToken);
    assert.equal(forbiddenClientRead.status, 403, "Chat history must only be accessed through the authenticated backend.");
    const forbiddenClientWrite = await updatePrivateHistoryWithClientToken(customerAuth.idToken);
    assert.equal(forbiddenClientWrite.status, 403, "Clients must not write assistant history directly.");

    const clearResult = await handler(callableRequest(customerUid, customerAuth, { action: "clear" }));
    assert.deepEqual(clearResult.messages, []);
    assert.deepEqual(
      (await handler(callableRequest(customerUid, customerAuth, { action: "history" }))).messages,
      [],
    );
    console.log("Role assistant role gates, sensitive-input protection, mocked AI call, and private history tests passed.");
  } finally {
    await cleanup();
    await app.delete();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
