const assert = require("node:assert/strict");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
const app = admin.initializeApp({ projectId }, `admin-approval-tests-${Date.now()}`);
const db = app.firestore();
const auth = app.auth();
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const testId = `approval-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const adminUid = `${testId}-admin`;
const tailorUid = `${testId}-tailor`;
const submissionTailorUid = `${testId}-submission-tailor`;
const customerUid = `${testId}-customer`;
const otherCustomerUid = `${testId}-other-customer`;
const paymentId = `${testId}-payment`;
const tailorCommissionId = `${testId}-tailor-commission`;
const otherTailorCommissionId = `${testId}-other-tailor-commission`;
const notificationId = `${testId}-own-notification`;
const announcementNotificationId = `${testId}-admin-announcement`;
const fcmTokenId = `${testId}-customer-token`;
const measurementId = `${testId}-measurement`;
const bookingId = `${testId}-booking`;
const serviceId = `${testId}-service`;
const savedTailorId = `${customerUid}_${tailorUid}`;
const availabilityId = tailorUid;
const appointmentBookingId = `${testId}-appointment-booking`;
const appointmentId = `${testId}-appointment`;
const duplicateAppointmentId = `${testId}-duplicate-appointment`;
const duplicateAppointmentBookingId = `${testId}-duplicate-appointment-booking`;
const appointmentDate = "2030-01-02";
const appointmentStart = "10:00";
const appointmentEnd = "10:30";
const appointmentSlotId = `${tailorUid}_${appointmentDate}_${appointmentStart}`;
const reviewId = `${customerUid}_${bookingId}`;
const bookingDetailsId = `${testId}-booking-details`;
const quotationNotificationId = `${testId}-quotation-notification`;
const revisedQuotationNotificationId = `${testId}-revised-quotation-notification`;
const forgedBookingDetailsId = `${testId}-forged-booking-details`;
const forgedDesignBookingId = `${testId}-forged-design-booking`;
const designId = `${testId}-design`;
const favouriteId = `${customerUid}_${designId}`;
const profilePhotoId = `${testId}-profile-photo`;
const privateDocumentId = `${testId}-private-document`;
const oldVerificationFileId = `${testId}-old-verification-file`;
const updatedVerificationFileId = `${testId}-updated-verification-file`;
const specializationRequestId = `${tailorUid}_customembroidery`;
const rejectedSpecializationRequestId = `${tailorUid}_rejectedcraft`;
const defaultSpecializationId = "blousestitching";
const password = "test-password-123";
const touchedUserUids = [
  adminUid,
  tailorUid,
  submissionTailorUid,
  customerUid,
  otherCustomerUid,
];

function documentName(collectionName, uid) {
  return `projects/${projectId}/databases/(default)/documents/${collectionName}/${uid}`;
}

function statusUpdate(collectionName, uid, statusField, status) {
  return {
    update: {
      name: documentName(collectionName, uid),
      fields: { [statusField]: { stringValue: status } }
    },
    updateMask: { fieldPaths: [statusField] },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
  };
}

function stringMap(fields) {
  return {
    mapValue: {
      fields: Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, { stringValue: value }])
      )
    }
  };
}

function mapValue(fields) {
  return { mapValue: { fields } };
}

function firestoreValue(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") return Number.isInteger(value)
    ? { integerValue: String(value) }
    : { doubleValue: String(value) };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(firestoreValue) } };
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return {
      mapValue: {
        fields: Object.fromEntries(
          Object.entries(value).map(([key, nestedValue]) => [key, firestoreValue(nestedValue)])
        )
      }
    };
  }
  throw new TypeError(`Unsupported Firestore test value: ${String(value)}`);
}

function createDocumentWrite(collectionName, id, fields, timestampFields = []) {
  return {
    update: {
      name: documentName(collectionName, id),
      fields: Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, firestoreValue(value)])
      ),
    },
    currentDocument: { exists: false },
    updateTransforms: timestampFields.map((fieldPath) => ({
      fieldPath,
      setToServerValue: "REQUEST_TIME",
    })),
  };
}

function fabricArrangementValue(arrangement) {
  return firestoreValue(arrangement);
}

function initialPickupArrangement() {
  return {
    provider: "Customer",
    method: "Boutique Pickup",
    status: "Pickup Requested",
    boutiqueAddress: "",
    boutiqueInstructions: "",
    pickupAddress: "12 Test Street, Chennai",
    preferredPickupDate: "2030-01-02",
    contactNumber: "9876543210",
    pickupNotes: "",
    courierCompany: "",
    trackingNumber: "",
    dispatchDate: "",
    courierNotes: "",
    pickupDecision: "Requested",
    pickupDate: "",
    issueNotes: "",
    receivedAt: null,
    receivedBy: ""
  };
}

function createBookingWrite(id, customerDetails, selectedDesign = null, appointment = null) {
  const selectedDesignField = selectedDesign
    ? {
        selectedDesign: mapValue({
          designId: { stringValue: selectedDesign.designId },
          title: { stringValue: selectedDesign.title },
          category: { stringValue: selectedDesign.category },
          imageDocumentId: { stringValue: selectedDesign.imageDocumentId },
          tailorId: { stringValue: selectedDesign.tailorId },
        }),
      }
    : {};
  return {
    update: {
      name: documentName("bookings", id),
      fields: {
        customerId: { stringValue: customerUid },
        customerDetails: stringMap(customerDetails),
        tailorId: { stringValue: tailorUid },
        dressType: { stringValue: "Blouse" },
        fabricType: { stringValue: "Cotton" },
        colour: { stringValue: "Blue" },
        quantity: { integerValue: "1" },
        expectedDeliveryDate: { stringValue: "2030-01-01" },
        measurementProfileId: { stringValue: measurementId },
        measurementSnapshot: {
          mapValue: {
            fields: {
              profileId: { stringValue: measurementId },
              profileName: { stringValue: "Emulator test profile" },
              dressType: { stringValue: "General" },
              measurementUnit: { stringValue: "cm" },
              measurements: {
                mapValue: {
                  fields: {
                    chestCircumference: { integerValue: "92" }
                  }
                }
              }
            }
          }
        },
        fabricArrangement: fabricArrangementValue(initialPickupArrangement()),
        ...(appointment ? { appointment: firestoreValue(appointment) } : {}),
        status: { stringValue: "Booking Received" },
        stage: { stringValue: "Booking Confirmed" },
        ...selectedDesignField,
      }
    },
    currentDocument: { exists: false },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
    ]
  };
}

async function signIn(email) {
  const response = await fetch(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    }
  );
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.idToken;
}

async function commitWrites(idToken, writes) {
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents:commit`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ writes })
    }
  );
}

async function runQuery(idToken, collectionId, field, value) {
  const structuredQuery = { from: [{ collectionId }] };
  if (field) {
    structuredQuery.where = {
      fieldFilter: {
        field: { fieldPath: field },
        op: "EQUAL",
        value: firestoreValue(value)
      }
    };
  }
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents:runQuery`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ structuredQuery })
    }
  );
}

async function runProfilePhotoQuery(idToken, uid) {
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/tailorVerifications/${uid}:runQuery`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "files" }],
          where: {
            compositeFilter: {
              op: "AND",
              filters: [
                {
                  fieldFilter: {
                    field: { fieldPath: "category" },
                    op: "EQUAL",
                    value: { stringValue: "profile_photo" }
                  }
                },
                {
                  fieldFilter: {
                    field: { fieldPath: "contentType" },
                    op: "IN",
                    value: {
                      arrayValue: {
                        values: [
                          { stringValue: "image/jpeg" },
                          { stringValue: "image/png" },
                          { stringValue: "image/webp" }
                        ]
                      }
                    }
                  }
                }
              ]
            }
          }
        }
      })
    }
  );
}

async function countQueryResults(idToken, collectionId, field, value) {
  const response = await runQuery(idToken, collectionId, field, value);
  assert.equal(response.status, 200, `${collectionId} count query failed`);
  const rows = await response.json();
  return rows.filter((row) => row.document).length;
}

async function getDocument(idToken, collectionId, documentId) {
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/${collectionId}/${documentId}`,
    { headers: { Authorization: `Bearer ${idToken}` } }
  );
}

async function seedData() {
  await Promise.all([
    auth.createUser({ uid: adminUid, email: `${adminUid}@example.invalid`, password }),
    auth.createUser({ uid: tailorUid, email: `${tailorUid}@example.invalid`, password }),
    auth.createUser({
      uid: submissionTailorUid,
      email: `${submissionTailorUid}@example.invalid`,
      password,
    }),
    auth.createUser({ uid: customerUid, email: `${customerUid}@example.invalid`, password }),
    auth.createUser({ uid: otherCustomerUid, email: `${otherCustomerUid}@example.invalid`, password })
  ]);
  await auth.setCustomUserClaims(adminUid, { admin: true, role: "admin" });
  await auth.setCustomUserClaims(otherCustomerUid, { admin: true });

  await Promise.all([
    db.collection("users").doc(adminUid).set({ uid: adminUid, role: "admin" }),
    db.collection("users").doc(tailorUid).set({ uid: tailorUid, role: "tailor", accountStatus: "active" }),
    db.collection("users").doc(submissionTailorUid).set({
      uid: submissionTailorUid,
      role: "tailor",
      accountStatus: "active",
    }),
    db.collection("users").doc(customerUid).set({
      uid: customerUid,
      role: "customer",
      accountStatus: "active",
      fullName: "Emulator Customer",
      email: `${customerUid}@example.invalid`,
      phone: "9876543210",
      address: "12 Test Street",
      city: "Chennai",
      state: "Tamil Nadu",
      pincode: "600001"
    }),
    db.collection("users").doc(otherCustomerUid).set({
      uid: otherCustomerUid,
      role: "customer",
      accountStatus: "active",
    }),
    db.collection("tailors").doc(tailorUid).set({
      ownerId: tailorUid,
      verificationStatus: "pending",
      shopName: "Emulator test shop"
    }),
    db.collection("tailors").doc(submissionTailorUid).set({
      ownerId: submissionTailorUid,
      verificationStatus: "pending",
      shopName: "Submission test shop",
    }),
    db.collection("tailorVerifications").doc(tailorUid).set({
      ownerId: tailorUid,
      personalDetails: {},
      businessDetails: {},
      professionalDetails: {},
      addressDetails: {},
      verificationStatus: "pending",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }),
    db.collection("payments").doc(paymentId).set({
      customerId: customerUid,
      bookingId,
      tailorId: tailorUid,
      status: "success",
      amount: 125
    }),
    db.collection("commissions").doc(tailorCommissionId).set({
      tailorId: tailorUid,
      bookingId,
      amount: 12.5,
      status: "collected",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    }),
    db.collection("commissions").doc(otherTailorCommissionId).set({
      tailorId: submissionTailorUid,
      bookingId,
      amount: 7.5,
      status: "collected",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    }),
    db.collection("users").doc(customerUid).collection("measurementProfiles").doc(measurementId).set({
      customerId: customerUid,
      profileName: "Emulator test profile",
      dressType: "General",
      measurementUnit: "cm",
      measurements: { chestCircumference: 92 },
      measurementSources: { chestCircumference: "silhouette-estimate" },
      confidenceStatus: { chestCircumference: "low" },
      verificationStatus: "unverified",
      heightCm: 168,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }),
    db.collection("measurements").doc(measurementId).set({
      customerId: customerUid,
      profileName: "Emulator test profile",
      dressType: "General",
      measurementUnit: "cm",
      measurements: { chestCircumference: 92 },
      measurementSources: { chestCircumference: "silhouette-estimate" },
      confidenceStatus: { chestCircumference: "low" },
      verificationStatus: "unverified",
      heightCm: 168,
      allowedTailorIds: [tailorUid],
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }),
    db.collection("bookings").doc(bookingId).set({
      customerId: customerUid,
      tailorId: tailorUid,
      status: "Booking Received",
      stage: "Booking Confirmed",
      paymentStatus: "Advance Paid",
      advancePaymentStatus: "Paid",
      advanceAmount: 25,
      paidAmount: 25,
      remainingAmount: 100,
      totalQuotationAmount: 125,
      remainingBalance: 100,
      razorpayOrderId: `${testId}-razorpay-order`,
      razorpayPaymentId: `${testId}-razorpay-payment`,
      advancePaidAt: admin.firestore.FieldValue.serverTimestamp(),
      paymentDate: admin.firestore.FieldValue.serverTimestamp(),
      totalAmount: 125,
      measurementProfileId: measurementId,
      measurementSnapshot: {
        profileId: measurementId,
        profileName: "Emulator test profile",
        dressType: "General",
        measurementUnit: "cm",
        measurements: { chestCircumference: 92 },
        verificationStatus: "unverified",
        measurementSources: { chestCircumference: "silhouette-estimate" },
        confidenceStatus: { chestCircumference: "low" }
      },
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    })
  ]);
}

async function testAdminQueries(adminToken, customerToken, tailorToken) {
  for (const [collectionId, field, value] of [
    ["users", "role", "customer"],
    ["users", "role", "tailor"],
    ["tailors", "verificationStatus", "pending"],
    ["payments", "status", "success"]
  ]) {
    const adminResponse = await runQuery(adminToken, collectionId, field, value);
    assert.equal(adminResponse.status, 200, `${collectionId} admin query failed`);
    const customerResponse = await runQuery(customerToken, collectionId, field, value);
    assert.equal(customerResponse.status, 403, `${collectionId} query was not protected`);
  }

  const customerMarksBookingPaid = await commitWrites(customerToken, [
    statusUpdate("bookings", bookingId, "paymentStatus", "Paid")
  ]);
  assert.equal(customerMarksBookingPaid.status, 403, "Customers must not mark their booking as paid.");

  const adminMarksBookingPaid = await commitWrites(adminToken, [
    statusUpdate("bookings", bookingId, "paymentStatus", "Paid")
  ]);
  assert.equal(adminMarksBookingPaid.status, 403, "Client updates must not mark a booking as paid.");

  const adminEditsVerifiedPayment = await commitWrites(adminToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: { paidAmount: { integerValue: "999" } }
    },
    updateMask: { fieldPaths: ["paidAmount"] }
  }]);
  assert.equal(adminEditsVerifiedPayment.status, 403, "Client updates must not alter verified payment details.");

  for (const [field, value] of [
    ["advancePaymentStatus", { stringValue: "Failed" }],
    ["advanceAmount", { integerValue: "1" }],
    ["paidAmount", { integerValue: "999" }],
    ["advancePaidAt", { stringValue: "client-controlled" }],
    ["razorpayOrderId", { stringValue: "client-controlled" }],
    ["razorpayPaymentId", { stringValue: "client-controlled" }],
    ["totalAmount", { integerValue: "1" }],
    ["totalQuotationAmount", { integerValue: "1" }],
    ["remainingAmount", { integerValue: "0" }],
    ["remainingBalance", { integerValue: "0" }],
    ["paymentDate", { stringValue: "client-controlled" }],
  ]) {
    const forgedPaymentField = await commitWrites(customerToken, [{
      update: {
        name: documentName("bookings", bookingId),
        fields: { [field]: value },
      },
      updateMask: { fieldPaths: [field] },
    }]);
    assert.equal(forgedPaymentField.status, 403, `Customers must not modify verified ${field}.`);
  }

  const adminEditsAdvancePaymentStatus = await commitWrites(adminToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: { advancePaymentStatus: { stringValue: "Failed" } },
    },
    updateMask: { fieldPaths: ["advancePaymentStatus"] },
  }]);
  assert.equal(adminEditsAdvancePaymentStatus.status, 403, "Administrators must not forge verified payment status from a client.");

  const tailorEditsVerifiedPayment = await commitWrites(tailorToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: { advancePaymentStatus: { stringValue: "Failed" } },
    },
    updateMask: { fieldPaths: ["advancePaymentStatus"] },
  }]);
  assert.equal(tailorEditsVerifiedPayment.status, 403, "Tailors must not modify verified payment fields.");

  const customerEditsDeliveryAcceptance = await commitWrites(customerToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: {
        deliveryAcceptanceStatus: { stringValue: "accepted" },
        payoutStatus: { stringValue: "paid" },
      },
    },
    updateMask: { fieldPaths: ["deliveryAcceptanceStatus", "payoutStatus"] },
  }]);
  assert.equal(customerEditsDeliveryAcceptance.status, 403, "Customers must use the authenticated delivery endpoint.");

  const tailorEditsPayoutStatus = await commitWrites(tailorToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: { payoutStatus: { stringValue: "paid" } },
    },
    updateMask: { fieldPaths: ["payoutStatus"] },
  }]);
  assert.equal(tailorEditsPayoutStatus.status, 403, "Tailors must not modify payout status.");

  for (const [stage, status] of [
    ["Booking Confirmed", "In Progress"],
    ["Measurements Received", "In Progress"],
    ["Fabric Received", "In Progress"],
    ["Cutting Started", "In Progress"],
    ["Stitching in Progress", "In Progress"],
    ["Quality Checking", "In Progress"],
    ["Ready for Trial", "In Progress"],
    ["Ready for Delivery", "Ready for Delivery"],
    ["Completed", "Completed"],
    ["Delivered", "Delivered"],
  ]) {
    const stageUpdate = await commitWrites(tailorToken, [{
      update: {
        name: documentName("bookings", bookingId),
        fields: {
          status: { stringValue: status },
          stage: { stringValue: stage },
          progressNotes: { stringValue: `Progress: ${stage}` },
        },
      },
      updateMask: { fieldPaths: ["status", "stage", "progressNotes"] },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
    }]);
    assert.equal(
      stageUpdate.status,
      stage === "Delivered" ? 403 : 200,
      stage === "Delivered"
        ? "Delivery timestamps must be recorded through the trusted backend."
        : `Assigned tailor must be able to set ${stage}.`,
    );
  }
  const adminMarksDelivered = await commitWrites(adminToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: { status: { stringValue: "Delivered" }, stage: { stringValue: "Delivered" } },
    },
    updateMask: { fieldPaths: ["status", "stage"] },
  }]);
  assert.equal(adminMarksDelivered.status, 403, "Administrators must use the trusted delivery endpoint.");
  await db.collection("bookings").doc(bookingId).update({
    status: "Booking Received",
    stage: "Booking Confirmed",
  });

  const adminEditsPayment = await commitWrites(adminToken, [
    statusUpdate("payments", paymentId, "status", "failed")
  ]);
  assert.equal(adminEditsPayment.status, 403, "Payment records may only be changed by trusted server credentials.");

  const forgedPayment = await commitWrites(customerToken, [
    createDocumentWrite("payments", `${paymentId}-forged`, {
      customerId: customerUid,
      bookingId,
      amount: 1,
      status: "success",
    }, ["createdAt"])
  ]);
  assert.equal(forgedPayment.status, 403, "Customers must not create payment records or claim a payment succeeded.");
}

async function testAccountProfileReads(
  adminToken,
  customerToken,
  otherCustomerToken,
  tailorToken,
) {
  const customerOwnProfile = await getDocument(customerToken, "users", customerUid);
  assert.equal(customerOwnProfile.status, 200, "A customer may read users/{their UID}.");

  const customerOtherProfile = await getDocument(customerToken, "users", otherCustomerUid);
  assert.equal(customerOtherProfile.status, 403, "A customer may not read another user's profile.");

  const tailorOwnProfile = await getDocument(tailorToken, "users", tailorUid);
  assert.equal(tailorOwnProfile.status, 200, "A tailor may read users/{their UID}.");

  const tailorCustomerProfile = await getDocument(tailorToken, "users", customerUid);
  assert.equal(tailorCustomerProfile.status, 403, "A tailor may not read a customer's private profile.");

  const adminOwnProfile = await getDocument(adminToken, "users", adminUid);
  assert.equal(adminOwnProfile.status, 200, "A claimed administrator may read users/{their UID}.");

  const adminOtherProfile = await getDocument(adminToken, "users", customerUid);
  assert.equal(adminOtherProfile.status, 200, "A claimed administrator may read user profiles.");

  const partialAdminOtherProfile = await getDocument(otherCustomerToken, "users", customerUid);
  assert.equal(
    partialAdminOtherProfile.status,
    403,
    "The admin claim without the required admin role claim must not grant admin profile access.",
  );

  const customerRoleChange = await commitWrites(customerToken, [{
    update: {
      name: documentName("users", customerUid),
      fields: { role: { stringValue: "admin" } },
    },
    updateMask: { fieldPaths: ["role"] },
  }]);
  assert.equal(customerRoleChange.status, 403, "A user may not change their own role.");

  const customerAdminGrant = await commitWrites(customerToken, [{
    update: {
      name: documentName("users", customerUid),
      fields: { admin: { booleanValue: true } },
    },
    updateMask: { fieldPaths: ["admin"] },
  }]);
  assert.equal(customerAdminGrant.status, 403, "A user may not grant themselves admin privileges.");
}

async function testMeasurementAccess(adminToken, customerToken, otherCustomerToken, tailorToken, submissionTailorToken) {
  const adminList = await runQuery(adminToken, "measurements", "customerId", customerUid);
  assert.equal(adminList.status, 200, "An authorized administrator may list measurement profiles.");
  const ownerList = await runQuery(customerToken, "measurements", "customerId", customerUid);
  assert.equal(ownerList.status, 200, "A customer may list their own measurement profiles.");
  const otherCustomerList = await runQuery(otherCustomerToken, "measurements", "customerId", customerUid);
  assert.equal(otherCustomerList.status, 403, "Another customer must not list measurement profiles.");
  const ownerRead = await getDocument(customerToken, "measurements", measurementId);
  assert.equal(ownerRead.status, 200, "A customer must be able to read their measurement profile.");
  const otherCustomerRead = await getDocument(otherCustomerToken, "measurements", measurementId);
  assert.equal(otherCustomerRead.status, 403, "Another customer must not read the profile.");
  const tailorProfileRead = await getDocument(tailorToken, "measurements", measurementId);
  assert.equal(tailorProfileRead.status, 403, "Tailors must receive measurement data through authorized booking snapshots only.");

  const ownerProfileEdit = await commitWrites(customerToken, [{
    update: {
      name: documentName("measurements", measurementId),
      fields: {
        heightCm: { doubleValue: "168" },
        verificationStatus: { stringValue: "partially-verified" },
        measurementSources: { mapValue: { fields: { chestCircumference: { stringValue: "manual-entry" } } } },
        confidenceStatus: { mapValue: { fields: { chestCircumference: { stringValue: "unverified" } } } },
        estimatedMeasurements: { mapValue: { fields: { chestCircumference: { doubleValue: "92" } } } },
        avatarParameters: { mapValue: { fields: { measurementUnit: { stringValue: "cm" } } } },
        measurementHistory: { arrayValue: { values: [] } }
      }
    },
    updateMask: {
      fieldPaths: [
        "heightCm", "verificationStatus", "measurementSources",
        "confidenceStatus", "estimatedMeasurements", "avatarParameters", "measurementHistory"
      ]
    },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
  }]);
  assert.equal(ownerProfileEdit.status, 200, "The owner may save validated scan metadata.");

  const tailorProfileEdit = await commitWrites(tailorToken, [{
    update: {
      name: documentName("measurements", measurementId),
      fields: { verificationStatus: { stringValue: "verified" } }
    },
    updateMask: { fieldPaths: ["verificationStatus"] }
  }]);
  assert.equal(tailorProfileEdit.status, 403, "A tailor must not edit the customer's original profile.");
  const otherCustomerEdit = await commitWrites(otherCustomerToken, [{
    update: {
      name: documentName("measurements", measurementId),
      fields: { profileName: { stringValue: "Unauthorized edit" } }
    },
    updateMask: { fieldPaths: ["profileName"] }
  }]);
  assert.equal(otherCustomerEdit.status, 403, "Another customer must not edit the profile.");

  const assignedBookingRead = await getDocument(tailorToken, "bookings", bookingId);
  assert.equal(assignedBookingRead.status, 200, "The assigned tailor may read the booking snapshot.");
  const assignedBooking = await assignedBookingRead.json();
  assert.equal(assignedBooking.fields.paymentStatus.stringValue, "Advance Paid");
  assert.equal(assignedBooking.fields.advancePaymentStatus.stringValue, "Paid");
  assert.equal(assignedBooking.fields.paidAmount.integerValue, "25");
  assert.equal(assignedBooking.fields.totalQuotationAmount.integerValue, "125");
  assert.equal(assignedBooking.fields.remainingBalance.integerValue, "100");
  assert.equal(assignedBooking.fields.razorpayOrderId.stringValue, `${testId}-razorpay-order`);
  assert.equal(assignedBooking.fields.razorpayPaymentId.stringValue, `${testId}-razorpay-payment`);
  const otherBookingRead = await getDocument(otherCustomerToken, "bookings", bookingId);
  assert.equal(otherBookingRead.status, 403, "An unrelated customer must not read the booking snapshot.");
  const assignedPaymentRead = await getDocument(tailorToken, "payments", paymentId);
  assert.equal(assignedPaymentRead.status, 200, "The assigned tailor may read payment attempts for their bookings.");
  const unrelatedTailorPaymentRead = await getDocument(submissionTailorToken, "payments", paymentId);
  assert.equal(unrelatedTailorPaymentRead.status, 403, "Another tailor must not read the payment attempt.");
  const assignedPaymentList = await runQuery(tailorToken, "payments", "tailorId", tailorUid);
  assert.equal(assignedPaymentList.status, 200, "The assigned tailor may query their own payment attempts.");
  const tailorPaymentEdit = await commitWrites(tailorToken, [
    statusUpdate("payments", paymentId, "status", "failed")
  ]);
  assert.equal(tailorPaymentEdit.status, 403, "A tailor must not alter a payment attempt.");
  const tailorSnapshotEdit = await commitWrites(tailorToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: { measurementSnapshot: { mapValue: { fields: {} } } }
    },
    updateMask: { fieldPaths: ["measurementSnapshot"] }
  }]);
  assert.equal(tailorSnapshotEdit.status, 403, "A tailor must not rewrite a booking's measurement snapshot.");
  const customerSnapshotEdit = await commitWrites(customerToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: { measurementSnapshot: { mapValue: { fields: {} } } }
    },
    updateMask: { fieldPaths: ["measurementSnapshot"] }
  }]);
  assert.equal(customerSnapshotEdit.status, 403, "Profile edits must not rewrite a submitted booking snapshot.");

  const directQuotationEdit = await commitWrites(tailorToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: {
        quotationStatus: { stringValue: "Sent" },
        stitchingCharges: { doubleValue: "100" },
        totalAmount: { doubleValue: "1" },
        paymentStatus: { stringValue: "Awaiting Payment" }
      }
    },
    updateMask: { fieldPaths: ["quotationStatus", "stitchingCharges", "totalAmount", "paymentStatus"] }
  }]);
  assert.equal(directQuotationEdit.status, 403, "Incomplete quotation updates must be rejected.");

  const directCustomerQuotationEdit = await commitWrites(customerToken, [{
    update: {
      name: documentName("bookings", bookingId),
      fields: {
        quotationStatus: { stringValue: "Accepted" },
        designCharges: { doubleValue: "0" },
        totalAmount: { doubleValue: "0" },
        paymentStatus: { stringValue: "Paid" }
      }
    },
    updateMask: { fieldPaths: ["quotationStatus", "designCharges", "totalAmount", "paymentStatus"] }
  }]);
  assert.equal(directCustomerQuotationEdit.status, 403, "Customers must not edit a tailor quotation or payment state.");

}

async function testApprovalBatch(adminToken, customerToken, otherCustomerToken, tailorToken) {
  assert.equal(
    await countQueryResults(adminToken, "tailorVerifications", "verificationStatus", "pending"),
    1,
    "The pending application count must include a pending tailor."
  );
  const approveWrites = [
    statusUpdate("tailors", tailorUid, "verificationStatus", "approved"),
    statusUpdate("users", tailorUid, "approvalStatus", "approved"),
    statusUpdate("tailorVerifications", tailorUid, "verificationStatus", "approved")
  ];
  const approved = await commitWrites(adminToken, approveWrites);
  assert.equal(approved.status, 200, await approved.text());

  let tailor = await db.collection("tailors").doc(tailorUid).get();
  let user = await db.collection("users").doc(tailorUid).get();
  let verification = await db.collection("tailorVerifications").doc(tailorUid).get();
  assert.equal(tailor.data().verificationStatus, "approved");
  assert.equal(user.data().approvalStatus, "approved");
  assert.equal(verification.data().verificationStatus, "approved");
  assert.equal(
    await countQueryResults(adminToken, "tailorVerifications", "verificationStatus", "pending"),
    0,
    "An approved application must no longer count as pending."
  );
  await testBookingCustomerDetails(customerToken, otherCustomerToken, tailorToken);
  const updatedAtValues = [
    tailor.data().updatedAt,
    user.data().updatedAt,
    verification.data().updatedAt
  ];
  updatedAtValues.forEach((updatedAt) => {
    assert.ok(updatedAt instanceof admin.firestore.Timestamp);
  });
  assert.equal(new Set(updatedAtValues.map((updatedAt) => updatedAt.toMillis())).size, 1);

  const tailorRef = db.collection("tailors").doc(tailorUid);
  const userRef = db.collection("users").doc(tailorUid);
  const verificationRef = db.collection("tailorVerifications").doc(tailorUid);
  const reviewedAgain = await commitWrites(adminToken, [
    statusUpdate("tailors", tailorUid, "verificationStatus", "rejected"),
    statusUpdate("users", tailorUid, "approvalStatus", "rejected"),
    statusUpdate("tailorVerifications", tailorUid, "verificationStatus", "rejected")
  ]);
  assert.equal(reviewedAgain.status, 403, "An approved application must not be reviewed again.");
  const approvedTailorResubmission = await commitWrites(tailorToken, [
    statusUpdate("tailors", tailorUid, "verificationStatus", "pending"),
    statusUpdate("users", tailorUid, "approvalStatus", "pending"),
    statusUpdate("tailorVerifications", tailorUid, "verificationStatus", "pending")
  ]);
  assert.equal(approvedTailorResubmission.status, 403, "An approved tailor must not resubmit.");

  const filesRef = db.collection("tailorVerifications").doc(tailorUid).collection("files");
  await filesRef.doc(oldVerificationFileId).set({
    ownerId: tailorUid,
    category: "gst_certificate",
    fileName: "old-certificate.pdf",
    contentType: "application/pdf",
    dataUrl: "data:application/pdf;base64,ZmFrZQ==",
    sizeBytes: 4,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  const standaloneApprovedDocumentDelete = await commitWrites(tailorToken, [
    { delete: documentName(`tailorVerifications/${tailorUid}/files`, oldVerificationFileId) }
  ]);
  assert.equal(standaloneApprovedDocumentDelete.status, 403, "Approved documents must not be deleted outside a re-review batch.");

  const editTimestamp = new Date().toISOString();
  const approvedProfileEdit = await commitWrites(tailorToken, [
    {
      update: {
        name: documentName("users", tailorUid),
        fields: {
          fullName: { stringValue: "Updated Tailor" },
          phone: { stringValue: "9876543210" },
          address: { stringValue: "Updated address" },
          city: { stringValue: "Chennai" },
          state: { stringValue: "Tamil Nadu" },
          pincode: { stringValue: "600001" },
          profileImageUrl: { stringValue: "" },
          approvalStatus: { stringValue: "pending" }
        }
      },
      updateMask: {
        fieldPaths: [
          "fullName", "phone", "address", "city", "state", "pincode",
          "profileImageUrl", "approvalStatus"
        ]
      },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
    },
    {
      update: {
        name: documentName("tailors", tailorUid),
        fields: {
          shopName: { stringValue: "Updated shop" },
          phone: { stringValue: "9876543210" },
          experience: { integerValue: "8" },
          specializations: { arrayValue: { values: [{ stringValue: "Blouse Stitching" }] } },
          specializationIds: {
            arrayValue: {
              values: [{ stringValue: defaultSpecializationId }]
            }
          },
          address: { stringValue: "Updated address" },
          city: { stringValue: "Chennai" },
          district: { stringValue: "Chennai" },
          state: { stringValue: "Tamil Nadu" },
          pincode: { stringValue: "600001" },
          description: { stringValue: "Updated description" },
          services: { arrayValue: { values: [{ stringValue: "Blouse stitching" }] } },
          pricing: { stringValue: "Blouse stitching: INR 500-1200" },
          profileImageUrl: { stringValue: "" },
          verificationStatus: { stringValue: "pending" }
        }
      },
      updateMask: {
        fieldPaths: [
          "shopName", "phone", "experience", "specializations", "specializationIds", "address",
          "city", "district", "state", "pincode", "description",
          "services", "pricing", "profileImageUrl", "verificationStatus"
        ]
      },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
    },
    {
      update: {
        name: documentName("tailorVerifications", tailorUid),
        fields: {
          personalDetails: {
            mapValue: {
              fields: {
                fullName: { stringValue: "Updated Tailor" },
                phone: { stringValue: "9876543210" },
                email: { stringValue: `${tailorUid}@example.invalid` }
              }
            }
          },
          identityVerification: {
            mapValue: {
              fields: {
                aadhaarLastFour: { stringValue: "1234" },
                consentGiven: { booleanValue: true },
                consentedAt: { timestampValue: editTimestamp }
              }
            }
          },
          businessDetails: {
            mapValue: {
              fields: {
                shopName: { stringValue: "Updated shop" },
                description: { stringValue: "Updated description" },
                services: { arrayValue: { values: [{ stringValue: "Blouse stitching" }] } },
                pricing: { stringValue: "Blouse stitching: INR 500-1200" }
              }
            }
          },
          professionalDetails: {
            mapValue: {
              fields: {
                experience: { integerValue: "8" },
                specializations: { stringValue: "Blouse Stitching" }
              }
            }
          },
          addressDetails: {
            mapValue: {
              fields: {
                businessAddress: { stringValue: "Updated address" },
                city: { stringValue: "Chennai" },
                district: { stringValue: "Chennai" },
                state: { stringValue: "Tamil Nadu" },
                pincode: { stringValue: "600001" }
              }
            }
          },
          verificationStatus: { stringValue: "pending" }
        }
      },
      updateMask: {
        fieldPaths: [
          "personalDetails", "identityVerification", "businessDetails",
          "professionalDetails", "addressDetails", "verificationStatus"
        ]
      },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
    },
    {
      update: {
        name: documentName(`tailorVerifications/${tailorUid}/files`, updatedVerificationFileId),
        fields: {
          ownerId: { stringValue: tailorUid },
          category: { stringValue: "gst_certificate" },
          fileName: { stringValue: "updated-certificate.pdf" },
          contentType: { stringValue: "application/pdf" },
          dataUrl: { stringValue: "data:application/pdf;base64,bmV3" },
          sizeBytes: { integerValue: "3" }
        }
      },
      updateMask: {
        fieldPaths: ["ownerId", "category", "fileName", "contentType", "dataUrl", "sizeBytes"]
      },
      updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
    },
    { delete: documentName(`tailorVerifications/${tailorUid}/files`, oldVerificationFileId) }
  ]);
  assert.equal(approvedProfileEdit.status, 200, await approvedProfileEdit.text());
  const reReviewedApplication = await db.collection("tailorVerifications").doc(tailorUid).get();
  assert.equal(reReviewedApplication.data().verificationStatus, "pending", "Approved profile edits must enter admin review.");
  assert.deepEqual(reReviewedApplication.data().businessDetails.services, ["Blouse stitching"]);
  assert.equal(reReviewedApplication.data().businessDetails.pricing, "Blouse stitching: INR 500-1200");
  assert.deepEqual((await tailorRef.get()).data().services, ["Blouse stitching"]);
  assert.equal((await tailorRef.get()).data().pricing, "Blouse stitching: INR 500-1200");
  assert.equal((await filesRef.doc(oldVerificationFileId).get()).exists, false, "Replacement must remove the old document.");
  assert.equal((await filesRef.doc(updatedVerificationFileId).get()).exists, true, "Replacement must save the new document.");

  await tailorRef.update({ verificationStatus: "pending" });
  await userRef.update({ approvalStatus: admin.firestore.FieldValue.delete() });
  await verificationRef.update({ verificationStatus: "pending" });
  assert.equal(
    await countQueryResults(adminToken, "tailorVerifications", "verificationStatus", "pending"),
    1,
    "Resetting the test application to pending must restore its count."
  );

  const incompleteBatch = await commitWrites(adminToken, approveWrites.slice(0, 2));
  assert.equal(incompleteBatch.status, 403, "The rules must reject batches missing one application document.");
  tailor = await tailorRef.get();
  user = await userRef.get();
  verification = await verificationRef.get();
  assert.equal(tailor.data().verificationStatus, "pending");
  assert.equal(user.data().approvalStatus, undefined);
  assert.equal(verification.data().verificationStatus, "pending");

  const oneSided = await commitWrites(adminToken, [approveWrites[0]]);
  assert.equal(oneSided.status, 403, "A tailor-only status update must be denied.");
  const oneSidedUser = await commitWrites(adminToken, [approveWrites[1]]);
  assert.equal(oneSidedUser.status, 403, "A user-only approval update must be denied.");
  const oneSidedVerification = await commitWrites(adminToken, [approveWrites[2]]);
  assert.equal(oneSidedVerification.status, 403, "A verification-only status update must be denied.");
  tailor = await tailorRef.get();
  assert.equal(tailor.data().verificationStatus, "pending");
  user = await userRef.get();
  verification = await verificationRef.get();
  assert.equal(user.data().approvalStatus, undefined);
  assert.equal(verification.data().verificationStatus, "pending");

  const customerAttempt = await commitWrites(customerToken, approveWrites);
  assert.equal(customerAttempt.status, 403, "A non-admin approval batch must be denied.");

  const tailorAttempt = await commitWrites(tailorToken, approveWrites);
  assert.equal(tailorAttempt.status, 403, "A tailor must not approve their own application.");

  const selfPromotion = await commitWrites(customerToken, [
    statusUpdate("users", customerUid, "approvalStatus", "approved")
  ]);
  assert.equal(selfPromotion.status, 403, "A customer must not change approvalStatus.");

  const invalidFields = [
    approveWrites[0],
    {
      update: {
        name: documentName("users", tailorUid),
        fields: {
          approvalStatus: { stringValue: "approved" },
          role: { stringValue: "admin" }
        }
      },
      updateMask: { fieldPaths: ["approvalStatus", "role"] },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
    }
  ];
  const roleChangeAttempt = await commitWrites(adminToken, invalidFields);
  assert.equal(roleChangeAttempt.status, 403, "Approval batch must not change the user role.");

  const rejectWrites = [
    statusUpdate("tailors", tailorUid, "verificationStatus", "rejected"),
    statusUpdate("users", tailorUid, "approvalStatus", "rejected"),
    statusUpdate("tailorVerifications", tailorUid, "verificationStatus", "rejected")
  ];
  const rejected = await commitWrites(adminToken, rejectWrites);
  assert.equal(rejected.status, 200, await rejected.text());
  tailor = await tailorRef.get();
  user = await userRef.get();
  verification = await verificationRef.get();
  assert.equal(tailor.data().verificationStatus, "rejected");
  assert.equal(user.data().approvalStatus, "rejected");
  assert.equal(verification.data().verificationStatus, "rejected");
  const rejectedUpdatedAt = [
    tailor.data().updatedAt,
    user.data().updatedAt,
    verification.data().updatedAt
  ];
  for (const updatedAt of rejectedUpdatedAt) {
    assert.ok(updatedAt instanceof admin.firestore.Timestamp);
  }
  assert.equal(new Set(rejectedUpdatedAt.map((updatedAt) => updatedAt.toMillis())).size, 1);
  assert.equal(
    await countQueryResults(adminToken, "tailorVerifications", "verificationStatus", "pending"),
    0,
    "A rejected application must no longer count as pending."
  );

  const reviewedRejectedAgain = await commitWrites(adminToken, [
    statusUpdate("tailors", tailorUid, "verificationStatus", "approved"),
    statusUpdate("users", tailorUid, "approvalStatus", "approved"),
    statusUpdate("tailorVerifications", tailorUid, "verificationStatus", "approved")
  ]);
  assert.equal(reviewedRejectedAgain.status, 403, "A rejected application must not be reviewed again.");

  const resubmitted = await commitWrites(tailorToken, [
    statusUpdate("tailors", tailorUid, "verificationStatus", "pending"),
    statusUpdate("users", tailorUid, "approvalStatus", "pending"),
    statusUpdate("tailorVerifications", tailorUid, "verificationStatus", "pending")
  ]);
  assert.equal(resubmitted.status, 200, await resubmitted.text());
  tailor = await tailorRef.get();
  user = await userRef.get();
  verification = await verificationRef.get();
  assert.equal(tailor.data().verificationStatus, "pending");
  assert.equal(user.data().approvalStatus, "pending");
  assert.equal(verification.data().verificationStatus, "pending");

  const tailorOnlyResubmission = await commitWrites(tailorToken, [
    statusUpdate("tailors", tailorUid, "verificationStatus", "rejected")
  ]);
  assert.equal(tailorOnlyResubmission.status, 403, "A tailor must not change review status outside the complete submission batch.");
}

async function testBookingCustomerDetails(customerToken, otherCustomerToken, tailorToken) {
  const profile = (await db.collection("users").doc(customerUid).get()).data();
  const customerDetails = {
    fullName: profile.fullName,
    email: profile.email,
    phone: profile.phone,
    address: profile.address,
    city: profile.city,
    state: profile.state,
    pincode: profile.pincode
  };
  const selectedDesign = {
    designId,
    title: "Gallery Blouse",
    category: "Blouse",
    imageDocumentId: designId,
    tailorId: tailorUid,
  };
  await db.collection("designs").doc(designId).set({
    tailorId: tailorUid,
    title: selectedDesign.title,
    category: selectedDesign.category,
    dressType: "Blouse",
    description: "Gallery test design",
    startingPrice: 1200,
    public: true,
    imageDocumentId: designId,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  const publicDesignRead = await getDocument(customerToken, "designs", designId);
  assert.equal(
    publicDesignRead.status,
    200,
    "Customers must be able to read public design documents.",
  );
  const publicDesignQuery = await runQuery(customerToken, "designs", "public", true);
  assert.equal(publicDesignQuery.status, 200, "Customers may query published designs for the gallery.");
  assert.ok(
    (await publicDesignQuery.json()).some((row) => row.document?.name.endsWith(`/${designId}`)),
    "The gallery query must include published designs.",
  );
  const created = await commitWrites(customerToken, [
    createBookingWrite(bookingDetailsId, customerDetails, selectedDesign)
  ]);
  assert.equal(created.status, 200, await created.text());
  await db.collection("bookings").doc(bookingDetailsId).update({ status: "Accepted" });
  await testDirectQuotationWorkflow(customerToken, otherCustomerToken, tailorToken);

  const forgedInitialQuotation = createBookingWrite(`${bookingId}-forged-quotation`, customerDetails);
  forgedInitialQuotation.update.fields.quotationStatus = { stringValue: "Sent" };
  forgedInitialQuotation.update.fields.totalAmount = { doubleValue: "1" };
  const customerCreatedQuotation = await commitWrites(customerToken, [forgedInitialQuotation]);
  assert.equal(customerCreatedQuotation.status, 403, "Customers must not attach a quotation to a new booking.");

  const forged = await commitWrites(customerToken, [
    createBookingWrite(forgedBookingDetailsId, {
      ...customerDetails,
      phone: "0000000000"
    })
  ]);
  assert.equal(forged.status, 403, "Customers may not submit another set of profile details with an order.");

  const tailorRead = await getDocument(tailorToken, "bookings", bookingDetailsId);
  assert.equal(tailorRead.status, 200, "The assigned tailor may read the order's customer details.");
  const booking = await tailorRead.json();
  const savedDetails = booking.fields.customerDetails.mapValue.fields;
  assert.equal(savedDetails.fullName.stringValue, customerDetails.fullName);
  assert.equal(savedDetails.email.stringValue, customerDetails.email);
  assert.equal(savedDetails.phone.stringValue, customerDetails.phone);
  assert.equal(savedDetails.address.stringValue, customerDetails.address);
  const savedSelectedDesign =
    booking.fields.selectedDesign.mapValue.fields;
  assert.equal(savedSelectedDesign.designId.stringValue, designId);
  assert.equal(savedSelectedDesign.tailorId.stringValue, tailorUid);

  const forgedDesign = await commitWrites(customerToken, [
    createBookingWrite(forgedDesignBookingId, customerDetails, {
      ...selectedDesign,
      tailorId: customerUid,
    }),
  ]);
  assert.equal(
    forgedDesign.status,
    403,
    "Customers must not attach a design owned by another tailor.",
  );

  const pickup = {
    ...initialPickupArrangement(),
    status: "Pickup Scheduled",
    pickupDecision: "Accepted",
    pickupDate: "2030-01-03"
  };
  const alteredRequest = await commitWrites(tailorToken, [{
    update: {
      name: documentName("bookings", bookingDetailsId),
      fields: {
        fabricArrangement: fabricArrangementValue({
          ...pickup,
          pickupAddress: "Changed by tailor"
        })
      }
    },
    updateMask: { fieldPaths: ["fabricArrangement"] },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
  }]);
  assert.equal(alteredRequest.status, 403, "The assigned tailor must not rewrite customer handover details.");

  const schedulePickup = await commitWrites(tailorToken, [{
    update: {
      name: documentName("bookings", bookingDetailsId),
      fields: { fabricArrangement: fabricArrangementValue(pickup) }
    },
    updateMask: { fieldPaths: ["fabricArrangement"] },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
  }]);
  assert.equal(schedulePickup.status, 200, await schedulePickup.text());

  const unauthorizedReceipt = await commitWrites(customerToken, [{
    update: {
      name: documentName("bookings", bookingDetailsId),
      fields: {
        fabricArrangement: fabricArrangementValue({
          ...pickup,
          status: "Fabric Received",
          receivedAt: null,
          receivedBy: customerUid
        })
      }
    },
    updateMask: { fieldPaths: ["fabricArrangement"] },
    updateTransforms: [
      { fieldPath: "fabricArrangement.receivedAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
    ]
  }]);
  assert.equal(unauthorizedReceipt.status, 403, "Only the assigned tailor may confirm fabric receipt.");

  const confirmReceipt = await commitWrites(tailorToken, [{
    update: {
      name: documentName("bookings", bookingDetailsId),
      fields: {
        fabricArrangement: fabricArrangementValue({
          ...pickup,
          status: "Fabric Received",
          receivedAt: null,
          receivedBy: tailorUid
        })
      }
    },
    updateMask: { fieldPaths: ["fabricArrangement"] },
    updateTransforms: [
      { fieldPath: "fabricArrangement.receivedAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
    ]
  }]);
  assert.equal(confirmReceipt.status, 200, await confirmReceipt.text());

  const privateProfileRead = await getDocument(tailorToken, "users", customerUid);
  assert.equal(privateProfileRead.status, 403, "The customer profile itself remains private to the assigned tailor.");
  const unrelatedBookingRead = await getDocument(otherCustomerToken, "bookings", bookingDetailsId);
  assert.equal(unrelatedBookingRead.status, 403, "An unrelated customer must not read the order details.");
}

async function testSpecializationApproval(
  adminToken,
  customerToken,
  tailorToken,
  submissionTailorToken,
) {
  const requestName = "Custom Embroidery";
  const requestFields = {
    tailorId: { stringValue: tailorUid },
    ownerId: { stringValue: tailorUid },
    tailorName: { stringValue: "Emulator Tailor" },
    specializationName: { stringValue: requestName },
    normalizedName: { stringValue: "customembroidery" },
    description: { stringValue: "Decorative hand embroidery services." },
    group: { stringValue: "Embroidery & Handwork" },
    status: { stringValue: "pending" }
  };
  const requestCreate = {
    update: {
      name: documentName("specializationRequests", specializationRequestId),
      fields: requestFields
    },
    updateTransforms: [{ fieldPath: "submittedAt", setToServerValue: "REQUEST_TIME" }],
    currentDocument: { exists: false }
  };

  const customerCreate = await commitWrites(customerToken, [requestCreate]);
  assert.equal(customerCreate.status, 403, "Customers must not create specialization requests.");

  const tailorCreate = await commitWrites(tailorToken, [requestCreate]);
  assert.equal(tailorCreate.status, 200, await tailorCreate.text());

  const adminRequestUpdate = await commitWrites(adminToken, [{
    update: {
      name: documentName("specializationRequests", specializationRequestId),
      fields: {
        status: { stringValue: "approved" },
        reviewedBy: { stringValue: adminUid }
      }
    },
    updateMask: { fieldPaths: ["status", "reviewedBy"] },
    updateTransforms: [{ fieldPath: "reviewedAt", setToServerValue: "REQUEST_TIME" }],
    currentDocument: { exists: true }
  }]);
  assert.equal(adminRequestUpdate.status, 200, await adminRequestUpdate.text());

  await (async (submissionTailorToken) => {
        const tailorRef = db.collection("tailors").doc(submissionTailorUid);
        const userRef = db.collection("users").doc(submissionTailorUid);
        const verificationRef = db.collection("tailorVerifications").doc(submissionTailorUid);
        const createBatch = [
          {
            update: {
              name: documentName("tailors", submissionTailorUid),
              fields: {
                specializationIds: {
                  arrayValue: {
                    values: [{ stringValue: "blousestitching" }]
                  }
                },
                specializations: {
                  arrayValue: {
                    values: [{ stringValue: "Blouse Stitching" }]
                  }
                },
                verificationStatus: { stringValue: "pending" }
              }
            },
            updateMask: {
              fieldPaths: ["specializationIds", "specializations", "verificationStatus"]
            },
            updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
          },
          {
            update: {
              name: documentName("users", submissionTailorUid),
              fields: { approvalStatus: { stringValue: "pending" } }
            },
            updateMask: { fieldPaths: ["approvalStatus"] },
            updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
          },
          {
            update: {
              name: documentName("tailorVerifications", submissionTailorUid),
              fields: {
                ownerId: { stringValue: submissionTailorUid },
                personalDetails: mapValue({
                  fullName: { stringValue: "Submission Tailor" },
                  phone: { stringValue: "9876543210" },
                  email: { stringValue: `${submissionTailorUid}@example.invalid` }
                }),
                identityVerification: mapValue({
                  aadhaarLastFour: { stringValue: "1234" },
                  consentGiven: { booleanValue: true }
                }),
                businessDetails: mapValue({
                  shopName: { stringValue: "Submission test shop" }
                }),
                professionalDetails: mapValue({
                  experience: { integerValue: "5" },
                  specializationIds: {
                    arrayValue: {
                      values: [{ stringValue: "blousestitching" }]
                    }
                  },
                  specializations: { stringValue: "Blouse Stitching" }
                }),
                addressDetails: mapValue({
                  businessAddress: { stringValue: "12 Test Street" },
                  city: { stringValue: "Chennai" },
                  district: { stringValue: "Chennai" },
                  state: { stringValue: "Tamil Nadu" },
                  pincode: { stringValue: "600001" }
                }),
                verificationStatus: { stringValue: "pending" }
              }
            },
            updateTransforms: [
              { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
              { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
              {
                fieldPath: "identityVerification.consentedAt",
                setToServerValue: "REQUEST_TIME"
              }
            ],
            currentDocument: { exists: false }
          }
        ];

        const firstSubmission = await commitWrites(submissionTailorToken, createBatch);
        assert.equal(firstSubmission.status, 200, await firstSubmission.text());

        const fileWrites = [
          "profile_photo",
          "portfolio_photo",
        ].map((category, index) => ({
          update: {
            name: documentName(
              `tailorVerifications/${submissionTailorUid}/files`,
              `submission-${category}`,
            ),
            fields: {
              ownerId: { stringValue: submissionTailorUid },
              category: { stringValue: category },
              fileName: { stringValue: `${category}.jpg` },
              contentType: { stringValue: "image/jpeg" },
              dataUrl: { stringValue: "data:image/jpeg;base64,ZmFrZQ==" },
              sizeBytes: { integerValue: "4" },
              ...(category === "portfolio_photo"
                ? { portfolioOrder: { integerValue: String(index + 1) } }
                : {})
            }
          },
          updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }],
          currentDocument: { exists: false }
        }));
        const fileUploads = await commitWrites(submissionTailorToken, fileWrites);
        assert.equal(fileUploads.status, 200, await fileUploads.text());

        await Promise.all([
          tailorRef.update({ verificationStatus: "rejected" }),
          userRef.update({ approvalStatus: "rejected" }),
          verificationRef.update({ verificationStatus: "rejected" }),
        ]);

        const resubmissionBatch = [
          {
            update: {
              name: documentName("tailors", submissionTailorUid),
              fields: {
                specializationIds: {
                  arrayValue: {
                    values: [{ stringValue: "blousestitching" }]
                  }
                },
                specializations: {
                  arrayValue: {
                    values: [{ stringValue: "Blouse Stitching" }]
                  }
                },
                verificationStatus: { stringValue: "pending" }
              }
            },
            updateMask: {
              fieldPaths: ["specializationIds", "specializations", "verificationStatus"]
            },
            updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
          },
          {
            update: {
              name: documentName("users", submissionTailorUid),
              fields: { approvalStatus: { stringValue: "pending" } }
            },
            updateMask: { fieldPaths: ["approvalStatus"] },
            updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
          },
          {
            update: {
              name: documentName("tailorVerifications", submissionTailorUid),
              fields: {
                ownerId: { stringValue: submissionTailorUid },
                personalDetails: mapValue({
                  fullName: { stringValue: "Submission Tailor" },
                  phone: { stringValue: "9876543210" },
                  email: { stringValue: `${submissionTailorUid}@example.invalid` }
                }),
                identityVerification: mapValue({
                  aadhaarLastFour: { stringValue: "1234" },
                  consentGiven: { booleanValue: true }
                }),
                businessDetails: mapValue({
                  shopName: { stringValue: "Submission test shop" }
                }),
                professionalDetails: mapValue({
                  experience: { integerValue: "5" },
                  specializationIds: {
                    arrayValue: {
                      values: [{ stringValue: "blousestitching" }]
                    }
                  },
                  specializations: { stringValue: "Blouse Stitching" }
                }),
                addressDetails: mapValue({
                  businessAddress: { stringValue: "12 Test Street" },
                  city: { stringValue: "Chennai" },
                  district: { stringValue: "Chennai" },
                  state: { stringValue: "Tamil Nadu" },
                  pincode: { stringValue: "600001" }
                }),
                verificationStatus: { stringValue: "pending" }
              }
            },
            updateMask: {
              fieldPaths: [
                "personalDetails",
                "identityVerification",
                "businessDetails",
                "professionalDetails",
                "addressDetails",
                "verificationStatus"
              ]
            },
            updateTransforms: [
              { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
              {
                fieldPath: "identityVerification.consentedAt",
                setToServerValue: "REQUEST_TIME"
              }
            ],
            currentDocument: { exists: true }
          }
        ];

        const resubmission = await commitWrites(submissionTailorToken, resubmissionBatch);
        assert.equal(resubmission.status, 200, await resubmission.text());
        assert.equal((await tailorRef.get()).data().verificationStatus, "pending");
        assert.equal((await userRef.get()).data().approvalStatus, "pending");
        assert.equal((await verificationRef.get()).data().verificationStatus, "pending");
      })(submissionTailorToken);

  await db.collection("specializationRequests").doc(specializationRequestId).update({
    status: "pending",
    reviewedBy: admin.firestore.FieldValue.delete(),
    reviewedAt: admin.firestore.FieldValue.delete()
  });

  const tailorStatusUpdate = await commitWrites(tailorToken, [{
    update: {
      name: documentName("specializationRequests", specializationRequestId),
      fields: { status: { stringValue: "approved" }, reviewedBy: { stringValue: tailorUid } }
    },
    updateMask: { fieldPaths: ["status", "reviewedBy"] },
    updateTransforms: [{ fieldPath: "reviewedAt", setToServerValue: "REQUEST_TIME" }],
    currentDocument: { exists: true }
  }]);
  assert.equal(tailorStatusUpdate.status, 403, "Tailors must not approve their own requests.");

  const approvalBatch = await commitWrites(adminToken, [
    {
      update: {
        name: documentName("specializationRequests", specializationRequestId),
        fields: {
          status: { stringValue: "approved" },
          reviewedBy: { stringValue: adminUid }
        }
      },
      updateMask: { fieldPaths: ["status", "reviewedBy"] },
      updateTransforms: [{ fieldPath: "reviewedAt", setToServerValue: "REQUEST_TIME" }],
      currentDocument: { exists: true }
    },
    {
      update: {
        name: documentName("categories", specializationRequestId),
        fields: {
          requestId: { stringValue: specializationRequestId },
          name: { stringValue: requestName },
          normalizedName: { stringValue: "customembroidery" },
          group: { stringValue: "Embroidery & Handwork" },
          categoryType: { stringValue: "specialization" },
          active: { booleanValue: true },
          status: { stringValue: "approved" },
          createdBy: { stringValue: tailorUid },
          approvedBy: { stringValue: adminUid }
        }
      },
      updateTransforms: [
        { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
        { fieldPath: "approvedAt", setToServerValue: "REQUEST_TIME" }
      ],
      currentDocument: { exists: false }
    },
    {
      update: {
        name: documentName("tailors", tailorUid),
        fields: {
          specializations: {
            arrayValue: {
              values: [
                { stringValue: "Blouse Stitching" },
                { stringValue: requestName }
              ]
            }
          },
          specializationIds: {
            arrayValue: {
              values: [{ stringValue: specializationRequestId }]
            }
          },
          specializationRequestId: { stringValue: specializationRequestId }
        }
      },
      updateMask: {
        fieldPaths: ["specializations", "specializationIds", "specializationRequestId"]
      },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
      currentDocument: { exists: true }
    }
  ]);
  assert.equal(approvalBatch.status, 200, await approvalBatch.text());

  const [request, category, tailor] = await Promise.all([
    db.collection("specializationRequests").doc(specializationRequestId).get(),
    db.collection("categories").doc(specializationRequestId).get(),
    db.collection("tailors").doc(tailorUid).get()
  ]);
  assert.equal(request.data().status, "approved");
  assert.equal(category.data().status, "approved");
  assert.ok(tailor.data().specializations.includes(requestName));

  const rejectedRequestId = documentName(
    "specializationRequests",
    rejectedSpecializationRequestId,
  );
  const rejectedCreate = await commitWrites(tailorToken, [{
    update: {
      name: rejectedRequestId,
      fields: {
        tailorId: { stringValue: tailorUid },
        ownerId: { stringValue: tailorUid },
        tailorName: { stringValue: "Emulator Tailor" },
        specializationName: { stringValue: "Rejected Craft" },
        normalizedName: { stringValue: "rejectedcraft" },
        description: { stringValue: "A rejected custom craft request." },
        group: { stringValue: "Other Expertise" },
        status: { stringValue: "pending" }
      }
    },
    updateTransforms: [{ fieldPath: "submittedAt", setToServerValue: "REQUEST_TIME" }],
    currentDocument: { exists: false }
  }]);
  assert.equal(rejectedCreate.status, 200, await rejectedCreate.text());

  const rejectedUpdate = await commitWrites(adminToken, [{
    update: {
      name: rejectedRequestId,
      fields: {
        status: { stringValue: "rejected" },
        reviewedBy: { stringValue: adminUid },
        rejectionReason: { stringValue: "This craft is not supported." }
      }
    },
    updateMask: {
      fieldPaths: ["status", "reviewedBy", "rejectionReason"]
    },
    updateTransforms: [{ fieldPath: "reviewedAt", setToServerValue: "REQUEST_TIME" }],
    currentDocument: { exists: true }
  }]);
  assert.equal(rejectedUpdate.status, 200, await rejectedUpdate.text());
  const rejectedRequest = await db
    .collection("specializationRequests")
    .doc(rejectedSpecializationRequestId)
    .get();
  assert.equal(rejectedRequest.data().status, "rejected");
}

async function testDefaultCategoryInitialization(adminToken, customerToken, tailorToken) {
  const categoryCreate = {
    update: {
      name: documentName("categories", defaultSpecializationId),
      fields: {
        name: { stringValue: "Blouse Stitching" },
        normalizedName: { stringValue: "blousestitching" },
        group: { stringValue: "Traditional Wear" },
        categoryType: { stringValue: "specialization" },
        active: { booleanValue: true },
        status: { stringValue: "approved" },
        approvedBy: { stringValue: adminUid }
      }
    },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }
    ],
    currentDocument: { exists: false }
  };

  const customerCreate = await commitWrites(customerToken, [categoryCreate]);
  assert.equal(customerCreate.status, 403, "Customers must not initialize categories.");
  const tailorCreate = await commitWrites(tailorToken, [categoryCreate]);
  assert.equal(tailorCreate.status, 403, "Tailors must not initialize categories.");

  const adminCreate = await commitWrites(adminToken, [categoryCreate]);
  assert.equal(adminCreate.status, 200, await adminCreate.text());

  const category = await db.collection("categories").doc(defaultSpecializationId).get();
  assert.equal(category.data().categoryType, "specialization");
  assert.equal(category.data().active, true);
  assert.equal(category.data().status, "approved");
  assert.equal(category.data().approvedBy, adminUid);

  const customerQuery = await runQuery(customerToken, "categories", "status", "approved");
  assert.equal(customerQuery.status, 200, "Customers must be able to read approved categories.");
  const queryRows = await customerQuery.json();
  assert.ok(
    queryRows.some((row) =>
      row.document?.name?.endsWith(`/categories/${defaultSpecializationId}`),
    ),
    "Approved default categories must appear in the customer filter source.",
  );
}

async function testPublicProfilePhotoAccess(customerToken, tailorToken) {
  const tailorRef = db.collection("tailors").doc(tailorUid);
  const filesRef = db.collection("tailorVerifications").doc(tailorUid).collection("files");
  await tailorRef.update({ verificationStatus: "approved" });
  await Promise.all([
    filesRef.doc(profilePhotoId).set({
      category: "profile_photo",
      contentType: "image/png",
      dataUrl: "data:image/png;base64,ZmFrZQ=="
    }),
    filesRef.doc(privateDocumentId).set({
      category: "gst_certificate",
      contentType: "application/pdf",
      dataUrl: "data:application/pdf;base64,ZmFrZQ=="
    })
  ]);

  const photo = await getDocument(
    customerToken,
    `tailorVerifications/${tailorUid}/files`,
    profilePhotoId
  );
  assert.equal(photo.status, 200, "Approved tailor profile photos should be publicly readable.");

  const photoQuery = await runProfilePhotoQuery(customerToken, tailorUid);
  const photoQueryBody = await photoQuery.json();
  assert.equal(
    photoQuery.status,
    200,
    `Approved profile photo queries should be allowed: ${JSON.stringify(photoQueryBody)}`
  );
  const photoRows = photoQueryBody.filter((row) => row.document);
  assert.equal(photoRows.length, 1, "The public profile photo query should return only the photo.");
  assert.ok(photoRows[0].document.name.endsWith(`/${profilePhotoId}`));

  const document = await getDocument(
    customerToken,
    `tailorVerifications/${tailorUid}/files`,
    privateDocumentId
  );
  assert.equal(document.status, 403, "Submitted verification documents must remain private.");

  const application = await getDocument(customerToken, "tailorVerifications", tailorUid);
  assert.equal(application.status, 403, "Verification application details must remain private.");

  const ownerApplication = await getDocument(tailorToken, "tailorVerifications", tailorUid);
  assert.equal(ownerApplication.status, 200, "Tailors should be able to view their own verification details.");
  const ownerDocument = await getDocument(
    tailorToken,
    `tailorVerifications/${tailorUid}/files`,
    privateDocumentId
  );
  assert.equal(ownerDocument.status, 200, "Tailors should be able to view their own submitted documents.");

  await tailorRef.update({ verificationStatus: "pending" });
  const pendingPhoto = await getDocument(
    customerToken,
    `tailorVerifications/${tailorUid}/files`,
    profilePhotoId
  );
  assert.equal(pendingPhoto.status, 403, "Profile photos should not be public before approval.");
}

async function testConfirmationActions(adminToken, customerToken, otherCustomerToken) {
  const otherCustomerCancellation = await commitWrites(otherCustomerToken, [
    statusUpdate("bookings", bookingId, "status", "Cancelled")
  ]);
  assert.equal(otherCustomerCancellation.status, 403, "Another customer must not cancel this booking.");

  const ownerCancellation = await commitWrites(customerToken, [
    statusUpdate("bookings", bookingId, "status", "Cancelled")
  ]);
  assert.equal(ownerCancellation.status, 200, "The owner may cancel a newly received booking.");

  const advanceBooking = await commitWrites(adminToken, [
    statusUpdate("bookings", bookingId, "status", "Accepted")
  ]);
  assert.equal(advanceBooking.status, 200, "The admin test actor may advance the booking for the next check.");
  const lateOwnerCancellation = await commitWrites(customerToken, [
    statusUpdate("bookings", bookingId, "status", "Cancelled")
  ]);
  assert.equal(lateOwnerCancellation.status, 403, "The owner must not cancel a booking after it has been accepted.");

  const otherCustomerDeletion = await commitWrites(otherCustomerToken, [
    { delete: documentName("measurements", measurementId) }
  ]);
  assert.equal(otherCustomerDeletion.status, 403, "Another customer must not delete the measurement profile.");
  const ownerDeletion = await commitWrites(customerToken, [
    { delete: documentName("measurements", measurementId) }
  ]);
  assert.equal(ownerDeletion.status, 200, "The owner may delete their measurement profile after confirming.");
}

async function testDirectQuotationWorkflow(customerToken, otherCustomerToken, tailorToken) {
  const bookingRef = db.collection("bookings").doc(bookingDetailsId);

  async function sendQuotation(token, version, notes, notificationId) {
    const items = [
      { key: "stitchingCharges", label: "Stitching charges", amount: 1200 },
      { key: "designCharges", label: "Design charges", amount: 200 },
      { key: "fabricCharges", label: "Fabric charges", amount: 0 },
      { key: "deliveryCharges", label: "Delivery charges", amount: 100 },
    ];
    const fields = {
      quotationBookingId: bookingDetailsId,
      quotationVisibility: "customer",
      stitchingCharges: 1200,
      designCharges: 200,
      fabricCharges: 0,
      deliveryCharges: 100,
      quotationStatus: "Sent",
      quotationItems: items,
      totalAmount: 1500,
      advancePercentage: 30,
      advanceAmount: 450,
      remainingAmount: 1050,
      estimatedCompletionDays: 12,
      quotationNotes: notes,
      pricingNotes: notes,
      quotationTailorId: tailorUid,
      quotationCustomerId: customerUid,
      quotationVersion: version,
      quotationSubmissionId: `${testId}-quotation-submission-${version}`,
      paymentStatus: "Not Due",
      status: "Quotation Sent",
    };
    const encodedFields = Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, firestoreValue(value)])
    );
    const updateWrite = {
      update: {
        name: documentName("bookings", bookingDetailsId),
        fields: encodedFields,
      },
      updateMask: { fieldPaths: Object.keys(encodedFields) },
      updateTransforms: [
        ...(version === 1 ? [{ fieldPath: "quotationCreatedAt", setToServerValue: "REQUEST_TIME" }] : []),
        { fieldPath: "quotationUpdatedAt", setToServerValue: "REQUEST_TIME" },
        { fieldPath: "quotationSentAt", setToServerValue: "REQUEST_TIME" },
        { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
      ],
    };
    const notificationWrite = createDocumentWrite("notifications", notificationId, {
      userId: customerUid,
      recipientId: customerUid,
      customerId: customerUid,
      tailorId: tailorUid,
      bookingId: bookingDetailsId,
      type: "quotation_received",
      title: "Quotation Received",
      message: `Your tailor sent a quotation for booking ${bookingDetailsId}. Total: INR 1500.00.`,
      quotationStatus: "Sent",
      quotationVersion: version,
      read: false,
    }, ["createdAt", "updatedAt"]);
    return commitWrites(token, [updateWrite, notificationWrite]);
  }

  const firstSend = await sendQuotation(tailorToken, 1, "Customer-supplied fabric.", quotationNotificationId);
  assert.equal(firstSend.status, 200, `The assigned tailor should send a customer-visible quotation: ${await firstSend.text()}`);
  const customerBooking = await getDocument(customerToken, "bookings", bookingDetailsId);
  assert.equal(customerBooking.status, 200);
  const sentFields = (await customerBooking.json()).fields;
  assert.equal(sentFields.quotationVisibility.stringValue, "customer");
  assert.equal(sentFields.totalAmount.integerValue, "1500");
  assert.equal(sentFields.quotationStatus.stringValue, "Sent");
  assert.equal((await getDocument(customerToken, "notifications", quotationNotificationId)).status, 200);
  assert.equal((await getDocument(otherCustomerToken, "notifications", quotationNotificationId)).status, 403);

  const duplicateSend = await sendQuotation(
    tailorToken,
    2,
    "Customer-supplied fabric.",
    revisedQuotationNotificationId
  );
  assert.equal(duplicateSend.status, 403, "The same quotation must not be sent again as a new version.");

  const duplicateNotification = await commitWrites(tailorToken, [
    createDocumentWrite("notifications", `${quotationNotificationId}-duplicate`, {
      userId: customerUid,
      recipientId: customerUid,
      customerId: customerUid,
      tailorId: tailorUid,
      bookingId: bookingDetailsId,
      type: "quotation_received",
      title: "Quotation Received",
      message: "Duplicate notification.",
      quotationStatus: "Sent",
      quotationVersion: 1,
      read: false,
    }, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(duplicateNotification.status, 403, "A quotation notification must be committed with a new quotation version.");

  const rejection = await commitWrites(customerToken, [{
    update: {
      name: documentName("bookings", bookingDetailsId),
      fields: {
        quotationStatus: { stringValue: "Rejected" },
        status: { stringValue: "Accepted" },
        paymentStatus: { stringValue: "Not Due" },
      },
    },
    updateMask: { fieldPaths: ["quotationStatus", "status", "paymentStatus"] },
    updateTransforms: [
      { fieldPath: "quotationResponseAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
  }]);
  assert.equal(rejection.status, 200, "The customer may reject a quotation without changing its prices.");

  const customerPriceEdit = await commitWrites(customerToken, [{
    update: {
      name: documentName("bookings", bookingDetailsId),
      fields: { totalAmount: { integerValue: "1" } },
    },
    updateMask: { fieldPaths: ["totalAmount"] },
  }]);
  assert.equal(customerPriceEdit.status, 403, "Customers may not modify quotation prices.");

  const revision = await sendQuotation(
    tailorToken,
    2,
    "Updated pricing, customer-supplied fabric.",
    revisedQuotationNotificationId
  );
  assert.equal(revision.status, 200, `The assigned tailor should be able to revise a rejected quotation: ${await revision.text()}`);

  const acceptance = await commitWrites(customerToken, [{
    update: {
      name: documentName("bookings", bookingDetailsId),
      fields: {
        quotationStatus: { stringValue: "Accepted" },
        status: { stringValue: "Awaiting Payment" },
        paymentStatus: { stringValue: "Awaiting Payment" },
      },
    },
    updateMask: { fieldPaths: ["quotationStatus", "status", "paymentStatus"] },
    updateTransforms: [
      { fieldPath: "quotationResponseAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "quotationAcceptedAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
  }]);
  assert.equal(acceptance.status, 200, "The customer may accept the sent quotation.");
  const finalBooking = await getDocument(tailorToken, "bookings", bookingDetailsId);
  assert.equal(finalBooking.status, 200);
  const finalFields = (await finalBooking.json()).fields;
  assert.equal(finalFields.quotationStatus.stringValue, "Accepted");
  assert.equal(finalFields.status.stringValue, "Awaiting Payment");
}

async function testNewPortalPageRules(adminToken, customerToken, otherCustomerToken, tailorToken, submissionTailorToken) {
  await db.collection("tailors").doc(tailorUid).update({ verificationStatus: "approved" });
  const customerProfile = (await db.collection("users").doc(customerUid).get()).data();
  const customerDetails = {
    fullName: customerProfile.fullName,
    email: customerProfile.email,
    phone: customerProfile.phone,
    address: customerProfile.address,
    city: customerProfile.city,
    state: customerProfile.state,
    pincode: customerProfile.pincode,
  };

  await db.collection("notifications").doc(notificationId).set({
    userId: customerUid,
    recipientId: customerUid,
    title: "Rules test notification",
    message: "This notification belongs only to the test customer.",
    type: "booking_update",
    read: false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  assert.equal(
    (await getDocument(customerToken, "notifications", notificationId)).status,
    200,
    "A user may read their own notifications."
  );
  assert.equal(
    (await getDocument(otherCustomerToken, "notifications", notificationId)).status,
    403,
    "A user must not read another account's notifications."
  );
  const markNotificationRead = await commitWrites(customerToken, [{
    update: {
      name: documentName("notifications", notificationId),
      fields: { read: { booleanValue: true } },
    },
    updateMask: { fieldPaths: ["read", "readAt", "updatedAt"] },
    updateTransforms: [
      { fieldPath: "readAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
    currentDocument: { exists: true },
  }]);
  assert.equal(markNotificationRead.status, 200, "A user may mark their own notification as read.");
  const otherUserNotificationUpdate = await commitWrites(otherCustomerToken, [{
    update: {
      name: documentName("notifications", notificationId),
      fields: { read: { booleanValue: true } },
    },
    updateMask: { fieldPaths: ["read", "readAt", "updatedAt"] },
    updateTransforms: [
      { fieldPath: "readAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
    ],
    currentDocument: { exists: true },
  }]);
  assert.equal(otherUserNotificationUpdate.status, 403, "A user cannot mark another user's notification as read.");
  assert.equal(
    (await commitWrites(customerToken, [
      createDocumentWrite("notifications", `${testId}-forged-notification`, {
        userId: otherCustomerUid,
        recipientId: otherCustomerUid,
        title: "Forged",
        message: "A customer must not create notifications for other users.",
        type: "announcement",
        read: false,
      }, ["createdAt", "updatedAt"]),
    ])).status,
    403,
    "Customers cannot create notifications for arbitrary recipients."
  );
  const adminAnnouncement = await commitWrites(adminToken, [
    createDocumentWrite("notifications", announcementNotificationId, {
      userId: tailorUid,
      recipientId: tailorUid,
      title: "Rules test announcement",
      message: "Only a trusted admin can publish this notification.",
      type: "announcement",
      read: false,
    }, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(adminAnnouncement.status, 200, "Admins may create announcements for intended recipients.");
  assert.equal(
    (await getDocument(tailorToken, "notifications", announcementNotificationId)).status,
    200,
    "The announcement recipient may read the announcement."
  );
  assert.equal(
    (await getDocument(customerToken, "notifications", announcementNotificationId)).status,
    403,
    "A different user cannot read the announcement."
  );

  const tokenCreate = await commitWrites(customerToken, [
    createDocumentWrite("fcmTokens", fcmTokenId, {
      userId: customerUid,
      token: fcmTokenId,
    }, ["updatedAt"]),
  ]);
  assert.equal(tokenCreate.status, 200, "A user may register an FCM token for their own UID.");
  assert.equal((await getDocument(customerToken, "fcmTokens", fcmTokenId)).status, 200);
  assert.equal(
    (await getDocument(otherCustomerToken, "fcmTokens", fcmTokenId)).status,
    403,
    "Another user must not read an FCM token."
  );
  assert.equal(
    (await commitWrites(customerToken, [
      createDocumentWrite("fcmTokens", `${testId}-wrong-token-id`, {
        userId: customerUid,
        token: fcmTokenId,
      }, ["updatedAt"]),
    ])).status,
    403,
    "An FCM token document ID must match its token."
  );
  assert.equal(
    (await commitWrites(otherCustomerToken, [{
      delete: documentName("fcmTokens", fcmTokenId),
      currentDocument: { exists: true },
    }])).status,
    403,
    "Another user must not delete an FCM registration.",
  );
  assert.equal(
    (await commitWrites(customerToken, [{
      delete: documentName("fcmTokens", fcmTokenId),
      currentDocument: { exists: true },
    }])).status,
    200,
    "The owner must be able to remove their FCM registration.",
  );

  const tailorCommissionQuery = await runQuery(tailorToken, "commissions", "tailorId", tailorUid);
  assert.equal(tailorCommissionQuery.status, 200, "An approved tailor may query their own commission records.");
  const tailorCommissionRows = (await tailorCommissionQuery.json()).filter((row) => row.document);
  assert.deepEqual(
    tailorCommissionRows.map((row) => row.document.name.split("/").pop()),
    [tailorCommissionId],
    "A tailor's commission query must return only records carrying their authenticated UID."
  );
  assert.equal(
    (await getDocument(tailorToken, "commissions", otherTailorCommissionId)).status,
    403,
    "A tailor must not read another tailor's commission document by ID."
  );
  assert.equal(
    (await runQuery(tailorToken, "commissions", "tailorId", submissionTailorUid)).status,
    403,
    "A tailor must not query another tailor's commission records."
  );
  assert.equal(
    (await runQuery(submissionTailorToken, "commissions", "tailorId", submissionTailorUid)).status,
    403,
    "A non-approved tailor must not read commission records."
  );
  assert.equal(
    (await runQuery(customerToken, "commissions", "tailorId", tailorUid)).status,
    403,
    "Customers must not read tailor commission records."
  );
  const adminCommissionQuery = await runQuery(adminToken, "commissions");
  assert.equal(adminCommissionQuery.status, 200, "Admins may query commission records across all tailors.");
  const adminCommissionIds = (await adminCommissionQuery.json())
    .filter((row) => row.document)
    .map((row) => row.document.name.split("/").pop());
  assert.ok(adminCommissionIds.includes(tailorCommissionId));
  assert.ok(adminCommissionIds.includes(otherTailorCommissionId));

  const quoteValues = {
    bookingId,
    customerId: customerUid,
    tailorId: tailorUid,
    stitchingCharges: 1200,
    designCharges: 200,
    fabricCharges: 0,
    deliveryCharges: 100,
    advancePercentage: 30,
    totalAmount: 1500,
    advanceAmount: 450,
    remainingAmount: 1050,
    estimatedCompletionDays: 12,
    pricingNotes: "Fabric supplied by customer.",
    quotationStatus: "Sent",
  };
  const quotationCreate = await commitWrites(tailorToken, [
    createDocumentWrite("quotations", bookingId, quoteValues, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(quotationCreate.status, 200, "The assigned approved tailor may create a customer-linked quotation.");
  assert.equal((await getDocument(customerToken, "quotations", bookingId)).status, 200);
  assert.equal((await getDocument(otherCustomerToken, "quotations", bookingId)).status, 403);
  const customerQuotationPriceEdit = await commitWrites(customerToken, [{
    update: {
      name: documentName("quotations", bookingId),
      fields: {
        quotationStatus: { stringValue: "Accepted" },
        totalAmount: { doubleValue: "0" },
      },
    },
    updateMask: { fieldPaths: ["quotationStatus", "totalAmount"] },
  }]);
  assert.equal(customerQuotationPriceEdit.status, 403, "Customers may respond to a quotation but must not change its prices.");
  const unrelatedTailorQuotation = await commitWrites(submissionTailorToken, [
    createDocumentWrite("quotations", `${bookingId}-unrelated`, {
      ...quoteValues,
      tailorId: submissionTailorUid,
    }, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(unrelatedTailorQuotation.status, 403, "A different tailor may not create a quotation for this booking.");

  assert.equal(
    (await getDocument(customerToken, "savedTailors", savedTailorId)).status,
    404,
    "Customers may check their own deterministic saved-tailor document before it exists.",
  );
  assert.equal(
    (await getDocument(otherCustomerToken, "savedTailors", savedTailorId)).status,
    403,
    "A different customer may not probe another customer's saved-tailor document.",
  );
  const savedTailorCreate = await commitWrites(customerToken, [
    createDocumentWrite("savedTailors", savedTailorId, {
      customerId: customerUid,
      tailorId: tailorUid,
    }, ["createdAt"]),
  ]);
  assert.equal(savedTailorCreate.status, 200, "Customers may save approved tailors.");
  assert.equal((await getDocument(customerToken, "savedTailors", savedTailorId)).status, 200);
  const tailorSavedTailorCreate = await commitWrites(tailorToken, [
    createDocumentWrite("savedTailors", `${tailorUid}_${tailorUid}`, {
      customerId: tailorUid,
      tailorId: tailorUid,
    }, ["createdAt"]),
  ]);
  assert.equal(tailorSavedTailorCreate.status, 403, "Tailor accounts may not create customer saved-tailor records.");

  const privateSavedTailorRead = await getDocument(
    otherCustomerToken,
    "savedTailors",
    savedTailorId,
  );
  assert.equal(privateSavedTailorRead.status, 403, "Saved tailor records must remain private to their customer.");
  const savedTailorQuery = await runQuery(customerToken, "savedTailors", "customerId", customerUid);
  assert.equal(savedTailorQuery.status, 200);
  assert.ok(
    (await savedTailorQuery.json()).some((row) => row.document?.name.endsWith(`/${savedTailorId}`)),
    "A customer may query their own saved-tailor records.",
  );
  assert.equal(
    (await runQuery(otherCustomerToken, "savedTailors", "customerId", customerUid)).status,
    403,
    "A different customer may not query another customer's saved-tailor records.",
  );
  const removeSavedTailor = await fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/savedTailors/${savedTailorId}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${customerToken}` },
    },
  );
  assert.equal(removeSavedTailor.status, 200, "Customers may remove their own saved tailors.");
  const savedTailorsAfterRemoval = await runQuery(customerToken, "savedTailors", "customerId", customerUid);
  assert.equal(savedTailorsAfterRemoval.status, 200);
  assert.equal((await savedTailorsAfterRemoval.json()).filter((row) => row.document).length, 0);

  assert.equal(
    (await getDocument(customerToken, "favourites", favouriteId)).status,
    404,
    "Customers may check their own deterministic wishlist document before it exists.",
  );
  assert.equal(
    (await getDocument(otherCustomerToken, "favourites", favouriteId)).status,
    403,
    "A different customer may not probe another customer's wishlist document.",
  );
  const favouriteCreate = await commitWrites(customerToken, [
    createDocumentWrite("favourites", favouriteId, {
      customerId: customerUid,
      designId,
      tailorId: tailorUid,
    }, ["createdAt"]),
  ]);
  assert.equal(favouriteCreate.status, 200, "Customers may save public designs to their wishlist.");
  const tailorFavouriteCreate = await commitWrites(tailorToken, [
    createDocumentWrite("favourites", `${tailorUid}_${designId}`, {
      customerId: tailorUid,
      designId,
      tailorId: tailorUid,
    }, ["createdAt"]),
  ]);
  assert.equal(tailorFavouriteCreate.status, 403, "Tailor accounts may not create customer wishlist records.");
  assert.equal((await getDocument(customerToken, "favourites", favouriteId)).status, 200);
  assert.equal(
    (await getDocument(otherCustomerToken, "favourites", favouriteId)).status,
    403,
    "Wishlist records must remain private to their customer.",
  );
  const customerFavourites = await runQuery(customerToken, "favourites", "customerId", customerUid);
  assert.equal(customerFavourites.status, 200);
  assert.ok(
    (await customerFavourites.json()).some((row) => row.document?.name.endsWith(`/${favouriteId}`)),
    "A customer may query their own wishlist records.",
  );
  assert.equal(
    (await runQuery(otherCustomerToken, "favourites", "customerId", customerUid)).status,
    403,
    "A different customer may not query another customer's wishlist records.",
  );
  const removeFavourite = await fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/favourites/${favouriteId}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${customerToken}` },
    },
  );
  assert.equal(removeFavourite.status, 200, "Customers may remove their own wishlist records.");
  const favouritesAfterRemoval = await runQuery(customerToken, "favourites", "customerId", customerUid);
  assert.equal(favouritesAfterRemoval.status, 200);
  assert.equal((await favouritesAfterRemoval.json()).filter((row) => row.document).length, 0);

  const serviceCreate = await commitWrites(tailorToken, [
    createDocumentWrite("services", serviceId, {
      tailorId: tailorUid,
      name: "Blouse stitching",
      description: "Custom blouse stitching",
      category: "Blouse",
      price: 1200,
      active: true,
    }, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(serviceCreate.status, 200, "Approved tailors may create their own services.");

  const customerServiceCreate = await commitWrites(customerToken, [
    createDocumentWrite("services", `${serviceId}-customer`, {
      tailorId: customerUid,
      name: "Invalid service",
      description: "",
      category: "",
      price: 10,
      active: true,
    }, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(customerServiceCreate.status, 403, "Customers may not create services.");

  const weeklySchedule = Object.fromEntries(
    ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
      .map((day) => [day, {
        enabled: day !== "Sunday",
        startTime: "09:00",
        endTime: "18:00",
        breakStart: "13:00",
        breakEnd: "14:00",
      }]),
  );
  const availabilityCreate = await commitWrites(tailorToken, [
    createDocumentWrite("tailorAvailability", availabilityId, {
      tailorId: tailorUid,
      workingDays: ["Monday", "Tuesday"],
      startTime: "09:00",
      endTime: "17:00",
      unavailableDates: ["2030-01-01"],
      weeklySchedule,
      deliverySettings: { maxOrdersPerDate: 5 },
      appointmentSettings: { durationMinutes: 30 },
    }, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(availabilityCreate.status, 200, `Approved tailors may save their availability: ${await availabilityCreate.text()}`);
  const customerAvailabilityUpdate = await commitWrites(customerToken, [{
    update: {
      name: documentName("tailorAvailability", availabilityId),
      fields: {
        deliverySettings: {
          mapValue: { fields: { maxOrdersPerDate: { integerValue: "1" } } },
        },
      },
    },
    updateMask: { fieldPaths: ["deliverySettings"] },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
  }]);
  assert.equal(customerAvailabilityUpdate.status, 403, "Customers may not edit tailor availability.");

  const appointmentLink = {
    appointmentId,
    slotId: appointmentSlotId,
    appointmentDate,
    startTime: appointmentStart,
    endTime: appointmentEnd,
    status: "reserved",
  };
  const reservation = await commitWrites(customerToken, [
    createBookingWrite(appointmentBookingId, customerDetails, null, appointmentLink),
    createDocumentWrite("tailorAppointments", appointmentId, {
      ...appointmentLink,
      tailorId: tailorUid,
      customerId: customerUid,
      bookingId: appointmentBookingId,
    }, ["createdAt", "updatedAt"]),
    createDocumentWrite("tailorAppointmentSlots", appointmentSlotId, {
      slotId: appointmentSlotId,
      appointmentId,
      tailorId: tailorUid,
      appointmentDate,
      startTime: appointmentStart,
      endTime: appointmentEnd,
      status: "reserved",
    }, ["updatedAt"]),
  ]);
  assert.equal(reservation.status, 200, await reservation.text());
  assert.equal((await getDocument(otherCustomerToken, "tailorAppointments", appointmentId)).status, 403,
    "Other customers must not read a private appointment record.");
  const publicSlots = await runQuery(customerToken, "tailorAppointmentSlots", "tailorId", tailorUid);
  assert.equal(publicSlots.status, 200, "Customers may read sanitized appointment slot availability.");
  const visibleSlot = (await publicSlots.json()).find((row) => row.document?.name.endsWith(`/${appointmentSlotId}`));
  assert.ok(visibleSlot, "The reserved slot is visible to customers.");
  assert.equal(visibleSlot.document.fields.customerId, undefined,
    "Public appointment slot data must not contain customer identity.");

  const duplicateReservation = await commitWrites(customerToken, [
    createBookingWrite(duplicateAppointmentBookingId, customerDetails, null, {
      ...appointmentLink,
      appointmentId: duplicateAppointmentId,
    }),
    createDocumentWrite("tailorAppointments", duplicateAppointmentId, {
      ...appointmentLink,
      appointmentId: duplicateAppointmentId,
      tailorId: tailorUid,
      customerId: customerUid,
      bookingId: duplicateAppointmentBookingId,
    }, ["createdAt", "updatedAt"]),
    {
      update: {
        name: documentName("tailorAppointmentSlots", appointmentSlotId),
        fields: firestoreValue({
          slotId: appointmentSlotId,
          appointmentId: duplicateAppointmentId,
          tailorId: tailorUid,
          appointmentDate,
          startTime: appointmentStart,
          endTime: appointmentEnd,
          status: "reserved",
        }).mapValue.fields,
      },
      updateMask: {
        fieldPaths: [
          "slotId", "appointmentId", "tailorId", "appointmentDate",
          "startTime", "endTime", "status",
        ],
      },
      currentDocument: { exists: true },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
    },
  ]);
  assert.equal(duplicateReservation.status, 403,
    "A customer cannot claim an already reserved deterministic slot again.");
  const releasedReservation = await commitWrites(customerToken, [
    statusUpdate("bookings", appointmentBookingId, "status", "Cancelled"),
    statusUpdate("tailorAppointments", appointmentId, "status", "cancelled"),
    statusUpdate("tailorAppointmentSlots", appointmentSlotId, "status", "available"),
  ]);
  assert.equal(releasedReservation.status, 200,
    "Cancelling an owned booking releases its linked appointment slot atomically.");
  const releasedSlot = await getDocument(customerToken, "tailorAppointmentSlots", appointmentSlotId);
  assert.equal((await releasedSlot.json()).fields.status.stringValue, "available");

  await db.collection("bookings").doc(bookingId).update({ status: "Completed" });
  const reviewCreate = await commitWrites(customerToken, [
    createDocumentWrite("reviews", reviewId, {
      customerId: customerUid,
      customerName: "Emulator Customer",
      tailorId: tailorUid,
      bookingId,
      rating: 5,
      text: "Good stitching service.",
    }, ["createdAt"]),
  ]);
  assert.equal(reviewCreate.status, 200, "Customers may review their own completed booking.");

  const prematureOrForeignReview = await commitWrites(otherCustomerToken, [
    createDocumentWrite("reviews", `${otherCustomerUid}_${bookingId}`, {
      customerId: otherCustomerUid,
      tailorId: tailorUid,
      bookingId,
      rating: 5,
      text: "Forged review.",
    }, ["createdAt"]),
  ]);
  assert.equal(prematureOrForeignReview.status, 403, "A different customer may not review another customer's booking.");

  await db.collection("bookings").doc(bookingDetailsId).set({
    customerId: customerUid,
    tailorId: tailorUid,
    status: "Completed",
  });
  const invalidRating = await commitWrites(customerToken, [
    createDocumentWrite("reviews", `${customerUid}_${bookingDetailsId}`, {
      customerId: customerUid,
      tailorId: tailorUid,
      bookingId: bookingDetailsId,
      rating: 6,
      text: "Invalid rating.",
    }, ["createdAt"]),
  ]);
  assert.equal(invalidRating.status, 403, "Reviews must use a rating from one to five.");

  const adminSuspend = await commitWrites(adminToken, [
    statusUpdate("users", customerUid, "accountStatus", "suspended"),
  ]);
  assert.equal(adminSuspend.status, 200, "Admins may suspend a user account.");
  const adminReactivate = await commitWrites(adminToken, [
    statusUpdate("users", customerUid, "accountStatus", "active"),
  ]);
  assert.equal(adminReactivate.status, 200, "Admins may reactivate a user account.");

  const suspendTailor = await commitWrites(adminToken, [
    statusUpdate("users", tailorUid, "accountStatus", "suspended"),
    {
      update: {
        name: documentName("tailors", tailorUid),
        fields: {
          accountStatus: { stringValue: "suspended" },
          verificationStatus: { stringValue: "suspended" },
          suspendedVerificationStatus: { stringValue: "approved" },
        },
      },
      updateMask: {
        fieldPaths: ["accountStatus", "verificationStatus", "suspendedVerificationStatus"],
      },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
    },
  ]);
  assert.equal(suspendTailor.status, 200, "Admins may suspend a tailor and hide the profile from public listings.");
  const suspendedTailorService = await commitWrites(tailorToken, [
    createDocumentWrite("services", `${serviceId}-suspended`, {
      tailorId: tailorUid,
      name: "Suspended service",
      description: "",
      category: "Blouse",
      price: 100,
      active: true,
    }, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(suspendedTailorService.status, 403, "Suspended tailors may not create services.");

  const reactivateTailor = await commitWrites(adminToken, [
    statusUpdate("users", tailorUid, "accountStatus", "active"),
    {
      update: {
        name: documentName("tailors", tailorUid),
        fields: {
          accountStatus: { stringValue: "active" },
          verificationStatus: { stringValue: "approved" },
        },
      },
      updateMask: {
        fieldPaths: ["accountStatus", "verificationStatus", "suspendedVerificationStatus"],
      },
      updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
    },
  ]);
  assert.equal(reactivateTailor.status, 200, "Admins may restore a suspended tailor's approved status.");
  const reactivatedTailorService = await commitWrites(tailorToken, [
    createDocumentWrite("services", `${serviceId}-reactivated`, {
      tailorId: tailorUid,
      name: "Restored service",
      description: "",
      category: "Blouse",
      price: 100,
      active: true,
    }, ["createdAt", "updatedAt"]),
  ]);
  assert.equal(reactivatedTailorService.status, 200, "Reactivated approved tailors may create services.");
}

async function cleanup() {
  const removeTestUser = async (uid) => {
    try {
      await auth.deleteUser(uid);
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
    }
  };
  await Promise.all([
    db.collection("tailors").doc(tailorUid).delete(),
    db.collection("tailors").doc(submissionTailorUid).delete(),
    db.collection("tailorVerifications").doc(tailorUid).delete(),
    db.collection("tailorVerifications").doc(submissionTailorUid).delete(),
    db.collection("tailorVerifications").doc(submissionTailorUid)
      .collection("files").doc("submission-profile_photo").delete(),
    db.collection("tailorVerifications").doc(submissionTailorUid)
      .collection("files").doc("submission-portfolio_photo").delete(),
    db.collection("tailorVerifications").doc(tailorUid).collection("files").doc(profilePhotoId).delete(),
    db.collection("tailorVerifications").doc(tailorUid).collection("files").doc(privateDocumentId).delete(),
    db.collection("tailorVerifications").doc(tailorUid).collection("files").doc(oldVerificationFileId).delete(),
    db.collection("tailorVerifications").doc(tailorUid).collection("files").doc(updatedVerificationFileId).delete(),
    db.collection("payments").doc(paymentId).delete(),
    db.collection("commissions").doc(tailorCommissionId).delete(),
    db.collection("commissions").doc(otherTailorCommissionId).delete(),
    db.collection("notifications").doc(notificationId).delete(),
    db.collection("notifications").doc(announcementNotificationId).delete(),
    db.collection("fcmTokens").doc(fcmTokenId).delete(),
    db.collection("measurements").doc(measurementId).delete(),
    db.collection("users").doc(customerUid).collection("measurementProfiles").doc(measurementId).delete(),
    db.collection("services").doc(serviceId).delete(),
    db.collection("quotations").doc(bookingId).delete(),
    db.collection("tailorAvailability").doc(availabilityId).delete(),
    db.collection("savedTailors").doc(savedTailorId).delete(),
    db.collection("favourites").doc(favouriteId).delete(),
    db.collection("reviews").doc(reviewId).delete(),
    db.collection("bookings").doc(bookingId).delete(),
    db.collection("bookings").doc(appointmentBookingId).delete(),
    db.collection("bookings").doc(duplicateAppointmentBookingId).delete(),
    db.collection("bookings").doc(bookingDetailsId).delete(),
    db.collection("bookings").doc(forgedBookingDetailsId).delete(),
    db.collection("bookings").doc(forgedDesignBookingId).delete(),
    db.collection("tailorAppointments").doc(appointmentId).delete(),
    db.collection("tailorAppointments").doc(duplicateAppointmentId).delete(),
    db.collection("tailorAppointmentSlots").doc(appointmentSlotId).delete(),
    db.collection("designs").doc(designId).delete(),
    db.collection("specializationRequests").doc(specializationRequestId).delete(),
    db.collection("specializationRequests").doc(rejectedSpecializationRequestId).delete(),
    db.collection("categories").doc(specializationRequestId).delete(),
    db.collection("categories").doc(defaultSpecializationId).delete(),
    ...touchedUserUids.map((uid) => db.collection("users").doc(uid).delete()),
    ...touchedUserUids.map(removeTestUser)
  ]);
}

async function main() {
  assert.ok(firestoreHost && authHost, "Run this test with Firestore and Auth emulators.");
  try {
    await seedData();
    const [
      adminToken,
      customerToken,
      otherCustomerToken,
      tailorToken,
      submissionTailorToken,
    ] = await Promise.all([
      signIn(`${adminUid}@example.invalid`),
      signIn(`${customerUid}@example.invalid`),
      signIn(`${otherCustomerUid}@example.invalid`),
      signIn(`${tailorUid}@example.invalid`),
      signIn(`${submissionTailorUid}@example.invalid`)
    ]);
    await testAdminQueries(adminToken, customerToken, tailorToken);
    await testAccountProfileReads(
      adminToken,
      customerToken,
      otherCustomerToken,
      tailorToken,
    );
    await testMeasurementAccess(
      adminToken,
      customerToken,
      otherCustomerToken,
      tailorToken,
      submissionTailorToken,
    );
    await testApprovalBatch(adminToken, customerToken, otherCustomerToken, tailorToken);
    await testDefaultCategoryInitialization(adminToken, customerToken, tailorToken);
    await testSpecializationApproval(
      adminToken,
      customerToken,
      tailorToken,
      submissionTailorToken,
    );
    await testPublicProfilePhotoAccess(customerToken, tailorToken);
    await testConfirmationActions(adminToken, customerToken, otherCustomerToken);
    await testNewPortalPageRules(adminToken, customerToken, otherCustomerToken, tailorToken, submissionTailorToken);
    console.log("Portal account, service, availability, review, measurement, booking, verification, saved-tailor and wishlist rules passed.");
  } finally {
    await cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
