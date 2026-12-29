const assert = require("node:assert/strict");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;

if (!firestoreHost || !authHost) {
  throw new Error(
    "Run this test through Firebase emulators: firebase emulators:exec --config ../firebase.json --project demo-stitchhub --only auth,firestore \"node test/measurement-profiles-rules.test.js\"",
  );
}

admin.initializeApp({ projectId });
const db = admin.firestore();
const auth = admin.auth();

const testId = `meas-${Date.now()}`;
const customerAUid = `${testId}-customer-a`;
const customerBUid = `${testId}-customer-b`;
const tailorUid = `${testId}-tailor`;
const adminUid = `${testId}-admin`;
const profileAId = `${testId}-profile-a`;
const profileBId = `${testId}-profile-b`;
const bookingId = `${testId}-booking`;
const password = "TestPassword!123";

const userDocPath = (uid) => `projects/${projectId}/databases/(default)/documents/users/${uid}`;
const profileDocName = (uid, id) => `${userDocPath(uid)}/measurementProfiles/${id}`;
const bookingDocName = (id) => `projects/${projectId}/databases/(default)/documents/bookings/${id}`;
const firestoreBaseUrl = `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents`;

const customerADetails = {
  fullName: "Customer A",
  email: `${customerAUid}@example.test`,
  phone: "9876543210",
  address: "12 Silk Street",
  city: "Chennai",
  state: "Tamil Nadu",
  pincode: "600001",
};

function stringMap(obj) {
  return {
    mapValue: {
      fields: Object.fromEntries(
        Object.entries(obj).map(([k, v]) => [k, { stringValue: String(v) }]),
      ),
    },
  };
}

function numericMap(obj) {
  return {
    mapValue: {
      fields: Object.fromEntries(
        Object.entries(obj).map(([k, v]) => [
          k,
          Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: Number(v) },
        ]),
      ),
    },
  };
}

function initialBoutiqueArrangement() {
  return {
    mapValue: {
      fields: {
        provider: { stringValue: "Boutique" },
        method: { stringValue: "Boutique Provides" },
        status: { stringValue: "Awaiting Handover" },
        boutiqueAddress: { stringValue: "" },
        boutiqueInstructions: { stringValue: "" },
        pickupAddress: { stringValue: "" },
        preferredPickupDate: { stringValue: "" },
        contactNumber: { stringValue: "" },
        pickupNotes: { stringValue: "" },
        courierCompany: { stringValue: "" },
        trackingNumber: { stringValue: "" },
        dispatchDate: { stringValue: "" },
        courierNotes: { stringValue: "" },
        pickupDecision: { stringValue: "Not Required" },
        pickupDate: { stringValue: "" },
        issueNotes: { stringValue: "" },
        receivedAt: { nullValue: null },
        receivedBy: { stringValue: "" },
      },
    },
  };
}

async function signIn(email) {
  const res = await fetch(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  const body = await res.json();
  assert.equal(res.status, 200, `Failed to sign in ${email}: ${JSON.stringify(body)}`);
  return body.idToken;
}

async function commitWrites(token, writes) {
  return fetch(`${firestoreBaseUrl}:commit`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ writes }),
  });
}

async function getDocRest(token, relativePath) {
  return fetch(`${firestoreBaseUrl}/${relativePath}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

async function listDocsRest(token, relativePath) {
  return fetch(`${firestoreBaseUrl}/${relativePath}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

function buildBookingWrite(id, measurementProfileId, snapshotFields) {
  return {
    update: {
      name: bookingDocName(id),
      fields: {
        customerId: { stringValue: customerAUid },
        customerDetails: stringMap(customerADetails),
        tailorId: { stringValue: tailorUid },
        dressType: { stringValue: "Blouse" },
        fabricType: { stringValue: "Silk" },
        colour: { stringValue: "Maroon" },
        quantity: { integerValue: "1" },
        expectedDeliveryDate: { stringValue: "2030-06-15" },
        measurementProfileId: { stringValue: measurementProfileId },
        measurementSnapshot: { mapValue: { fields: snapshotFields } },
        fabricArrangement: initialBoutiqueArrangement(),
        status: { stringValue: "Booking Received" },
        stage: { stringValue: "Booking Confirmed" },
      },
    },
    currentDocument: { exists: false },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
  };
}

async function setup() {
  const users = [
    { uid: customerAUid, email: customerADetails.email, role: "customer", fullName: "Customer A" },
    { uid: customerBUid, email: `${customerBUid}@example.test`, role: "customer", fullName: "Customer B" },
    { uid: tailorUid, email: `${tailorUid}@example.test`, role: "tailor", fullName: "Tailor One" },
    { uid: adminUid, email: `${adminUid}@example.test`, role: "admin", fullName: "Admin", claims: { admin: true, role: "admin" } },
  ];

  for (const u of users) {
    await auth.createUser({ uid: u.uid, email: u.email, password });
    if (u.claims) await auth.setCustomUserClaims(u.uid, u.claims);
    await db.collection("users").doc(u.uid).set({
      uid: u.uid,
      fullName: u.fullName,
      email: u.email,
      phone: "9876543210",
      role: u.role,
      address: "12 Silk Street",
      city: "Chennai",
      state: "Tamil Nadu",
      pincode: "600001",
      profileImageUrl: "",
      accountStatus: "active",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }

  await db.collection("tailors").doc(tailorUid).set({
    ownerId: tailorUid,
    shopName: "Royal Silks",
    email: `${tailorUid}@example.test`,
    phone: "9876543210",
    experience: 8,
    specializations: ["Blouse"],
    address: "12 Silk Street",
    city: "Chennai",
    state: "Tamil Nadu",
    pincode: "600001",
    description: "Custom tailoring",
    portfolioImageUrls: [],
    verificationStatus: "approved",
    subscriptionPlan: "FREE",
    rating: 5,
    totalReviews: 1,
    services: [],
    pricing: "Standard",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

async function cleanup() {
  const deletes = [
    db.collection("users").doc(customerAUid).collection("measurementProfiles").doc(profileAId).delete(),
    db.collection("users").doc(customerBUid).collection("measurementProfiles").doc(profileBId).delete(),
    db.collection("bookings").doc(bookingId).delete(),
    db.collection("tailors").doc(tailorUid).delete(),
    db.collection("users").doc(customerAUid).delete(),
    db.collection("users").doc(customerBUid).delete(),
    db.collection("users").doc(tailorUid).delete(),
    db.collection("users").doc(adminUid).delete(),
  ];
  await Promise.allSettled(deletes);
  for (const uid of [customerAUid, customerBUid, tailorUid, adminUid]) {
    await auth.deleteUser(uid).catch(() => {});
  }
}

async function runTests() {
  await setup();
  const [tokenA, tokenB, tailorToken, adminToken] = await Promise.all([
    signIn(customerADetails.email),
    signIn(`${customerBUid}@example.test`),
    signIn(`${tailorUid}@example.test`),
    signIn(`${adminUid}@example.test`),
  ]);

  // 1. Customer A saves a valid canonical measurement profile
  const createA = await commitWrites(tokenA, [{
    update: {
      name: profileDocName(customerAUid, profileAId),
      fields: {
        customerId: { stringValue: customerAUid },
        profileName: { stringValue: "Festive Blouse" },
        dressType: { stringValue: "Blouse" },
        measurementUnit: { stringValue: "in" },
        measurements: numericMap({ bust: 36, waist: 30.5, shoulder: 14.5 }),
        heightCm: { doubleValue: 162 },
        verificationStatus: { stringValue: "partially-verified" },
        measurementSources: stringMap({ bust: "customer-verified", waist: "manual" }),
        confidenceStatus: stringMap({ bust: "customer-verified", waist: "unverified" }),
        rawPhotosUploaded: { booleanValue: false },
      },
    },
    currentDocument: { exists: false },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
  }]);
  assert.equal(createA.status, 200, "Customer A must be able to save a valid canonical measurement profile.");

  // Invalid creates rejected
  const invalidUnit = await commitWrites(tokenA, [{
    update: {
      name: profileDocName(customerAUid, `${profileAId}-badunit`),
      fields: {
        customerId: { stringValue: customerAUid },
        profileName: { stringValue: "Bad Unit" },
        dressType: { stringValue: "Blouse" },
        measurementUnit: { stringValue: "mm" },
        measurements: numericMap({ bust: 36 }),
      },
    },
    currentDocument: { exists: false },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
  }]);
  assert.equal(invalidUnit.status, 403, "Invalid measurementUnit must be rejected.");

  const forgedOwner = await commitWrites(tokenA, [{
    update: {
      name: profileDocName(customerAUid, `${profileAId}-forged`),
      fields: {
        customerId: { stringValue: customerBUid },
        profileName: { stringValue: "Forged Owner" },
        dressType: { stringValue: "Blouse" },
        measurementUnit: { stringValue: "cm" },
        measurements: numericMap({ bust: 90 }),
      },
    },
    currentDocument: { exists: false },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
  }]);
  assert.equal(forgedOwner.status, 403, "Creating a profile with another user's customerId must be rejected.");

  const nonMapMeasurements = await commitWrites(tokenA, [{
    update: {
      name: profileDocName(customerAUid, `${profileAId}-badmap`),
      fields: {
        customerId: { stringValue: customerAUid },
        profileName: { stringValue: "Bad Map" },
        dressType: { stringValue: "Blouse" },
        measurementUnit: { stringValue: "cm" },
        measurements: { stringValue: "bust:90" },
      },
    },
    currentDocument: { exists: false },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
  }]);
  assert.equal(nonMapMeasurements.status, 403, "Non-map measurements must be rejected.");

  // Seed Customer B profile for cross-customer tests
  const createB = await commitWrites(tokenB, [{
    update: {
      name: profileDocName(customerBUid, profileBId),
      fields: {
        customerId: { stringValue: customerBUid },
        profileName: { stringValue: "B Blouse" },
        dressType: { stringValue: "Blouse" },
        measurementUnit: { stringValue: "in" },
        measurements: numericMap({ bust: 38 }),
      },
    },
    currentDocument: { exists: false },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
  }]);
  assert.equal(createB.status, 200, "Customer B must be able to create their own profile.");

  // 2. Customer A reads and lists their profiles
  const readA = await getDocRest(tokenA, `users/${customerAUid}/measurementProfiles/${profileAId}`);
  assert.equal(readA.status, 200, "Customer A must read their saved profile.");
  const origProfileA = await readA.json();
  const listA = await listDocsRest(tokenA, `users/${customerAUid}/measurementProfiles`);
  assert.equal(listA.status, 200, "Customer A must list their saved profiles.");

  // 5. Customer B & Tailor cannot read, edit, or delete Customer A's profile
  assert.equal(
    (await getDocRest(tokenB, `users/${customerAUid}/measurementProfiles/${profileAId}`)).status,
    403,
    "Customer B must not read Customer A's profile.",
  );
  assert.equal(
    (await listDocsRest(tokenB, `users/${customerAUid}/measurementProfiles`)).status,
    403,
    "Customer B must not list Customer A's profiles.",
  );
  assert.equal(
    (await getDocRest(tailorToken, `users/${customerAUid}/measurementProfiles/${profileAId}`)).status,
    403,
    "Tailor must not read Customer A's editable profile directly.",
  );
  assert.equal(
    (await commitWrites(tokenB, [{
      update: {
        name: profileDocName(customerAUid, profileAId),
        fields: { profileName: { stringValue: "Hacked" } },
      },
      updateMask: { fieldPaths: ["profileName"] },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
    }])).status,
    403,
    "Customer B must not edit Customer A's profile.",
  );
  assert.equal(
    (await commitWrites(tokenB, [{ delete: profileDocName(customerAUid, profileAId) }])).status,
    403,
    "Customer B must not delete Customer A's profile.",
  );

  // Admin can read Customer A's profile
  assert.equal(
    (await getDocRest(adminToken, `users/${customerAUid}/measurementProfiles/${profileAId}`)).status,
    200,
    "Admin must be able to read measurement profiles.",
  );

  // 6 & 7. Customer A creates a booking using their canonical profile + valid snapshot
  const validBooking = await commitWrites(tokenA, [
    buildBookingWrite(bookingId, profileAId, {
      profileId: { stringValue: profileAId },
      profileName: { stringValue: "Festive Blouse" },
      dressType: { stringValue: "Blouse" },
      measurementUnit: { stringValue: "in" },
      measurements: numericMap({ bust: 36, waist: 30.5, shoulder: 14.5 }),
    }),
  ]);
  assert.equal(validBooking.status, 200, "Customer A must create a booking using their canonical profile.");

  // 9. Reject invalid profile ID, another customer's profile ID, and mismatched snapshot
  const missingProfileBooking = await commitWrites(tokenA, [
    buildBookingWrite(`${bookingId}-missing`, "nonexistent-profile", {
      profileId: { stringValue: "nonexistent-profile" },
      profileName: { stringValue: "Ghost" },
      dressType: { stringValue: "Blouse" },
      measurementUnit: { stringValue: "in" },
      measurements: numericMap({ bust: 36 }),
    }),
  ]);
  assert.equal(missingProfileBooking.status, 403, "Booking with nonexistent profile ID must be rejected.");

  const otherCustomerProfileBooking = await commitWrites(tokenA, [
    buildBookingWrite(`${bookingId}-stolen`, profileBId, {
      profileId: { stringValue: profileBId },
      profileName: { stringValue: "B Blouse" },
      dressType: { stringValue: "Blouse" },
      measurementUnit: { stringValue: "in" },
      measurements: numericMap({ bust: 38 }),
    }),
  ]);
  assert.equal(otherCustomerProfileBooking.status, 403, "Booking with another customer's profile ID must be rejected.");

  const tamperedSnapshotBooking = await commitWrites(tokenA, [
    buildBookingWrite(`${bookingId}-tampered`, profileAId, {
      profileId: { stringValue: profileAId },
      profileName: { stringValue: "Festive Blouse" },
      dressType: { stringValue: "Blouse" },
      measurementUnit: { stringValue: "in" },
      measurements: numericMap({ bust: 99, waist: 30.5, shoulder: 14.5 }),
    }),
  ]);
  assert.equal(tamperedSnapshotBooking.status, 403, "Booking with mismatched measurementSnapshot must be rejected.");

  // Assigned tailor reads the booking snapshot; Customer B cannot
  const tailorBookingRead = await getDocRest(tailorToken, `bookings/${bookingId}`);
  assert.equal(tailorBookingRead.status, 200, "Assigned tailor must read the booking snapshot.");
  assert.equal(
    (await getDocRest(tokenB, `bookings/${bookingId}`)).status,
    403,
    "Unrelated customer must not read the booking snapshot.",
  );

  // 3. Customer A edits their profile (preserving createdAt)
  const badOwnerUpdate = await commitWrites(tokenA, [{
    update: {
      name: profileDocName(customerAUid, profileAId),
      fields: { customerId: { stringValue: customerBUid } },
    },
    updateMask: { fieldPaths: ["customerId"] },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
  }]);
  assert.equal(badOwnerUpdate.status, 403, "Owner must not change customerId.");

  const badCreatedAtUpdate = await commitWrites(tokenA, [{
    update: {
      name: profileDocName(customerAUid, profileAId),
      fields: { createdAt: { timestampValue: "2020-01-01T00:00:00Z" } },
    },
    updateMask: { fieldPaths: ["createdAt"] },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
  }]);
  assert.equal(badCreatedAtUpdate.status, 403, "Owner must not overwrite createdAt.");

  const validEdit = await commitWrites(tokenA, [{
    update: {
      name: profileDocName(customerAUid, profileAId),
      fields: {
        profileName: { stringValue: "Festive Blouse v2" },
        measurements: numericMap({ bust: 37.5, waist: 31, shoulder: 14.5 }),
      },
    },
    updateMask: { fieldPaths: ["profileName", "measurements"] },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
  }]);
  assert.equal(validEdit.status, 200, "Customer A must be able to edit their own profile.");

  // 8. Verify editing the profile did NOT change the booking's measurementSnapshot
  const bookingAfterEdit = await (await getDocRest(tokenA, `bookings/${bookingId}`)).json();
  assert.equal(
    bookingAfterEdit.fields.measurementSnapshot.mapValue.fields.measurements.mapValue.fields.bust.integerValue,
    "36",
    "Booking measurementSnapshot bust must remain 36 after profile edit.",
  );
  assert.equal(
    bookingAfterEdit.fields.measurementSnapshot.mapValue.fields.profileName.stringValue,
    "Festive Blouse",
    "Booking measurementSnapshot profileName must remain unchanged after profile edit.",
  );
  assert.equal(
    (await (await getDocRest(tokenA, `users/${customerAUid}/measurementProfiles/${profileAId}`)).json()).fields.createdAt.timestampValue,
    origProfileA.fields.createdAt.timestampValue,
    "Profile createdAt must be preserved across updates.",
  );

  // Also ensure direct rewrite of booking measurementSnapshot is rejected
  const rewriteSnapshot = await commitWrites(tokenA, [{
    update: {
      name: bookingDocName(bookingId),
      fields: {
        measurementSnapshot: { mapValue: { fields: { profileId: { stringValue: profileAId } } } },
      },
    },
    updateMask: { fieldPaths: ["measurementSnapshot"] },
  }]);
  assert.equal(rewriteSnapshot.status, 403, "Booking measurementSnapshot must remain immutable after creation.");

  // 4. Customer A deletes their own profile
  const deleteA = await commitWrites(tokenA, [{ delete: profileDocName(customerAUid, profileAId) }]);
  assert.equal(deleteA.status, 200, "Customer A must be able to delete their own profile.");

  // Booking snapshot still intact even after deleting the profile
  const bookingAfterDelete = await (await getDocRest(tailorToken, `bookings/${bookingId}`)).json();
  assert.equal(
    bookingAfterDelete.fields.measurementSnapshot.mapValue.fields.measurements.mapValue.fields.bust.integerValue,
    "36",
    "Booking measurementSnapshot must persist even after the original profile is deleted.",
  );

  console.log("PASS: All measurement profile security rules and booking snapshot tests passed.");
}

runTests()
  .catch((err) => {
    console.error("FAIL:", err);
    process.exitCode = 1;
  })
  .finally(cleanup);
