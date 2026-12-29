const assert = require("node:assert/strict");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
const bucketId = `${projectId}.appspot.com`;
const app = admin.initializeApp(
  { projectId, storageBucket: bucketId },
  `fabric-tracking-tests-${Date.now()}`,
);
const db = app.firestore();
const auth = app.auth();
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const storageHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST
  || process.env.STORAGE_EMULATOR_HOST;
const testId = `fabric-tracking-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const customerUid = `${testId}-customer`;
const otherCustomerUid = `${testId}-other-customer`;
const tailorUid = `${testId}-tailor`;
const otherTailorUid = `${testId}-other-tailor`;
const customerBookingId = `${testId}-customer-booking`;
const tailorBookingId = `${testId}-tailor-booking`;
const password = "test-password-123";
const uploadedStoragePaths = [];

function documentName(collectionName, id) {
  return `projects/${projectId}/databases/(default)/documents/${collectionName}/${id}`;
}

function firestoreValue(value) {
  if (value === null) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") return Number.isInteger(value)
    ? { integerValue: String(value) }
    : { doubleValue: String(value) };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(firestoreValue) } };
  }
  if (typeof value === "object") {
    return {
      mapValue: {
        fields: Object.fromEntries(
          Object.entries(value).map(([key, child]) => [key, firestoreValue(child)]),
        ),
      },
    };
  }
  throw new TypeError(`Unsupported Firestore test value: ${String(value)}`);
}

function createTrackingRecord(id, provider) {
  const timestamp = new Date();
  const customerProvided = provider === "Customer";
  const customerPhotoPath = `fabricTracking/${id}/${customerUid}/customer-1.jpg`;
  const record = {
    trackingId: id,
    bookingId: id,
    customerId: customerUid,
    customerName: "Test Customer",
    tailorId: tailorUid,
    tailorName: "Test Tailor",
    provider,
    fabric: customerProvided
      ? {
          name: "Cotton",
          colour: "Blue",
          quantity: 4,
          unit: "metre",
          description: "Blue cotton for a test garment.",
          expectedHandoverDate: "2030-01-02",
        }
      : {
          name: "Silk",
          colour: "Green",
          quantity: 0,
          unit: "Not applicable",
          description: "",
          expectedHandoverDate: "",
        },
    customerPhotos: customerProvided
      ? [{
          path: customerPhotoPath,
          filename: "fabric.jpg",
          contentType: "image/jpeg",
          sizeBytes: 4,
        }]
      : [],
    receiptPhotos: [],
    status: "Awaiting Handover",
    inspectionStatus: "Not Started",
    stitchingStatus: "Not Started",
    deliveryStatus: "Not Ready",
    procurementStatus: customerProvided ? "Not Required" : "Requested",
    actualReceivedQuantity: null,
    issueType: "",
    issueDescription: "",
    timeline: [{
      kind: "tracking",
      status: "Awaiting Handover",
      at: timestamp,
      actorId: customerUid,
      actorRole: "customer",
      note: "Tracking started.",
    }],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  if (!customerProvided) {
    record.timeline.push({
      kind: "procurement",
      status: "Requested",
      at: timestamp,
      actorId: customerUid,
      actorRole: "customer",
      note: "Fabric procurement requested.",
    });
  }
  return record;
}

function createDocumentWrite(collectionName, id, fields) {
  return {
    update: {
      name: documentName(collectionName, id),
      fields: Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, firestoreValue(value)]),
      ),
    },
    currentDocument: { exists: false },
  };
}

function createTrackingWrite(record) {
  return createDocumentWrite("fabricTracking", record.trackingId, record);
}

function updateTrackingWrite(id, fields) {
  return {
    update: {
      name: documentName("fabricTracking", id),
      fields: Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, firestoreValue(value)]),
      ),
    },
    updateMask: { fieldPaths: Object.keys(fields) },
    updateTransforms: [{
      fieldPath: "updatedAt",
      setToServerValue: "REQUEST_TIME",
    }],
  };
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

async function getDocument(token, collectionName, id) {
  return fetch(
    `http://${firestoreHost}/v1/${documentName(collectionName, id)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
}

async function queryTracking(token, ownerField, ownerId) {
  const response = await fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents:runQuery`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "fabricTracking" }],
          where: {
            fieldFilter: {
              field: { fieldPath: ownerField },
              op: "EQUAL",
              value: { stringValue: ownerId },
            },
          },
          orderBy: [{
            field: { fieldPath: "createdAt" },
            direction: "DESCENDING",
          }],
        },
      }),
    },
  );
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return JSON.parse(body)
    .filter((result) => result.document)
    .map((result) => result.document.name);
}

async function uploadStorageObject(token, objectPath, metadata) {
  const boundary = `stitchhub-${Date.now()}`;
  const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({
        name: objectPath,
        contentType: "image/jpeg",
        metadata,
      })}\r\n--${boundary}\r\nContent-Type: image/jpeg\r\n\r\n`,
    ),
    imageBytes,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const response = await fetch(
    `http://${storageHost}/v0/b/${bucketId}/o?name=${encodeURIComponent(objectPath)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
        "x-goog-upload-protocol": "multipart",
      },
      body,
    },
  );
  if (response.ok) uploadedStoragePaths.push(objectPath);
  return response;
}

async function deleteStorageObject(path) {
  if (!storageHost) return;
  await fetch(
    `http://${storageHost}/internal/buckets/${encodeURIComponent(bucketId)}/o/${encodeURIComponent(path)}`,
    { method: "DELETE" },
  ).catch(() => {});
}

async function cleanup() {
  await Promise.all([
    db.collection("fabricTracking").doc(customerBookingId).delete().catch(() => {}),
    db.collection("fabricTracking").doc(tailorBookingId).delete().catch(() => {}),
    db.collection("bookings").doc(customerBookingId).delete().catch(() => {}),
    db.collection("bookings").doc(tailorBookingId).delete().catch(() => {}),
    ...[customerUid, otherCustomerUid, tailorUid, otherTailorUid].map(async (uid) => {
      await db.collection("users").doc(uid).delete().catch(() => {});
      await db.collection("tailors").doc(uid).delete().catch(() => {});
      await auth.deleteUser(uid).catch((error) => {
        if (error.code !== "auth/user-not-found") throw error;
      });
    }),
    ...uploadedStoragePaths.map(deleteStorageObject),
  ]);
}

async function main() {
  assert.ok(firestoreHost && authHost && storageHost, "Run this test with Auth, Firestore and Storage emulators.");
  try {
    await Promise.all(
      [customerUid, otherCustomerUid, tailorUid, otherTailorUid].map((uid) =>
        auth.createUser({ uid, email: `${uid}@example.invalid`, password }),
      ),
    );
    await Promise.all([
      db.collection("users").doc(customerUid).set({
        uid: customerUid, role: "customer", accountStatus: "active",
      }),
      db.collection("users").doc(otherCustomerUid).set({
        uid: otherCustomerUid, role: "customer", accountStatus: "active",
      }),
      db.collection("users").doc(tailorUid).set({
        uid: tailorUid, role: "tailor", accountStatus: "active",
      }),
      db.collection("users").doc(otherTailorUid).set({
        uid: otherTailorUid, role: "tailor", accountStatus: "active",
      }),
      db.collection("tailors").doc(tailorUid).set({
        ownerId: tailorUid, verificationStatus: "approved",
      }),
      db.collection("tailors").doc(otherTailorUid).set({
        ownerId: otherTailorUid, verificationStatus: "approved",
      }),
      db.collection("bookings").doc(customerBookingId).set({
        customerId: customerUid,
        tailorId: tailorUid,
        fabricArrangement: { provider: "Customer" },
      }),
      db.collection("bookings").doc(tailorBookingId).set({
        customerId: customerUid,
        tailorId: tailorUid,
        fabricArrangement: { provider: "Boutique" },
      }),
    ]);

    const [customerToken, otherCustomerToken, tailorToken, otherTailorToken] =
      await Promise.all(
        [customerUid, otherCustomerUid, tailorUid, otherTailorUid].map(signIn),
      );
    const customerRecord = createTrackingRecord(customerBookingId, "Customer");
    const created = await commitWrites(customerToken, [
      createTrackingWrite(customerRecord),
    ]);
    assert.equal(created.status, 200, await created.text());

    assert.equal((await getDocument(customerToken, "fabricTracking", customerBookingId)).status, 200);
    assert.equal((await getDocument(tailorToken, "fabricTracking", customerBookingId)).status, 200);
    assert.equal((await getDocument(otherCustomerToken, "fabricTracking", customerBookingId)).status, 403);
    assert.equal((await getDocument(otherTailorToken, "fabricTracking", customerBookingId)).status, 403);

    const trackingDocumentName = documentName("fabricTracking", customerBookingId);
    const customerTracking = await queryTracking(customerToken, "customerId", customerUid);
    const tailorTracking = await queryTracking(tailorToken, "tailorId", tailorUid);
    assert.ok(customerTracking.includes(trackingDocumentName), "Customers can query their own tracking record.");
    assert.ok(tailorTracking.includes(trackingDocumentName), "Assigned tailors can query the same tracking record.");
    assert.deepEqual(await queryTracking(otherCustomerToken, "customerId", otherCustomerUid), []);
    assert.deepEqual(await queryTracking(otherTailorToken, "tailorId", otherTailorUid), []);

    const photoPath = customerRecord.customerPhotos[0].path;
    const customerUpload = await uploadStorageObject(customerToken, photoPath, {
      trackingId: customerBookingId,
      uploaderId: customerUid,
    });
    assert.equal(customerUpload.status, 200, await customerUpload.text());
    const tailorsPhotoRead = await fetch(
      `http://${storageHost}/v0/b/${bucketId}/o/${encodeURIComponent(photoPath)}?alt=media`,
      { headers: { Authorization: `Bearer ${tailorToken}` } },
    );
    assert.equal(tailorsPhotoRead.status, 200, "The assigned tailor may read customer fabric photos.");
    const unrelatedPhotoRead = await fetch(
      `http://${storageHost}/v0/b/${bucketId}/o/${encodeURIComponent(photoPath)}?alt=media`,
      { headers: { Authorization: `Bearer ${otherCustomerToken}` } },
    );
    assert.equal(unrelatedPhotoRead.status, 403, "Unrelated customers may not read fabric photos.");
    const wrongUploader = await uploadStorageObject(otherCustomerToken, photoPath, {
      trackingId: customerBookingId,
      uploaderId: otherCustomerUid,
    });
    assert.equal(wrongUploader.status, 403, "A customer may not upload into another customer's record.");

    const unauthorizedReceipt = await commitWrites(customerToken, [
      updateTrackingWrite(customerBookingId, {
        status: "Received",
        actualReceivedQuantity: 3,
        timeline: [
          ...customerRecord.timeline,
          {
            kind: "tracking",
            status: "Received",
            at: new Date(),
            actorId: customerUid,
            actorRole: "customer",
            note: "Forged receipt.",
          },
        ],
      }),
    ]);
    assert.equal(unauthorizedReceipt.status, 403, "Customers may not confirm receipt or change tracking status.");

    const received = {
      kind: "tracking",
      status: "Received",
      at: new Date(),
      actorId: tailorUid,
      actorRole: "tailor",
      note: "Receipt confirmed.",
    };
    const validReceipt = await commitWrites(tailorToken, [
      updateTrackingWrite(customerBookingId, {
        status: "Received",
        actualReceivedQuantity: 3,
        timeline: [...customerRecord.timeline, received],
      }),
    ]);
    assert.equal(validReceipt.status, 200, await validReceipt.text());

    const skipStep = await commitWrites(tailorToken, [
      updateTrackingWrite(customerBookingId, {
        status: "Stitching Completed",
        stitchingStatus: "Completed",
        timeline: [
          ...customerRecord.timeline,
          received,
          {
            ...received,
            status: "Stitching Completed",
            at: new Date(),
          },
        ],
      }),
    ]);
    assert.equal(skipStep.status, 403, "Tailors must follow the configured tracking order.");

    const procurementRecord = createTrackingRecord(tailorBookingId, "Boutique");
    const procurementCreated = await commitWrites(customerToken, [
      createTrackingWrite(procurementRecord),
    ]);
    assert.equal(procurementCreated.status, 200, await procurementCreated.text());
    const procurementEvent = {
      kind: "procurement",
      status: "Sourcing",
      at: new Date(),
      actorId: tailorUid,
      actorRole: "tailor",
      note: "Procurement updated to Sourcing.",
    };
    const procurementUpdate = await commitWrites(tailorToken, [
      updateTrackingWrite(tailorBookingId, {
        procurementStatus: "Sourcing",
        timeline: [...procurementRecord.timeline, procurementEvent],
      }),
    ]);
    assert.equal(procurementUpdate.status, 200, await procurementUpdate.text());
    const wrongTailorUpdate = await commitWrites(otherTailorToken, [
      updateTrackingWrite(tailorBookingId, {
        procurementStatus: "Procured",
        timeline: [...procurementRecord.timeline, procurementEvent],
      }),
    ]);
    assert.equal(wrongTailorUpdate.status, 403, "Only the assigned tailor may update procurement.");

    console.log("Fabric tracking ownership, receipt, ordered progress, procurement and Storage access rules passed.");
  } finally {
    await cleanup();
    await app.delete();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
