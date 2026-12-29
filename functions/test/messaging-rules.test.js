const assert = require("node:assert/strict");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "demo-stitchhub";
const app = admin.initializeApp({ projectId }, `messaging-tests-${Date.now()}`);
const db = app.firestore();
const auth = app.auth();
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const testId = `messaging-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const customerUid = `${testId}-customer`;
const otherCustomerUid = `${testId}-other-customer`;
const tailorUid = `${testId}-tailor`;
const password = "test-password-123";
const conversationId = `${customerUid}_${tailorUid}`;
const messageId = `${testId}-message`;

function documentName(collectionName, uid) {
  return `projects/${projectId}/databases/(default)/documents/${collectionName}/${uid}`;
}

function stringValue(value) {
  return { stringValue: value };
}

function arrayValue(values) {
  return {
    arrayValue: {
      values: values.map((value) => ({ stringValue: value }))
    }
  };
}

function mapValue(fields) {
  return {
    mapValue: {
      fields: Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, { integerValue: String(value) }])
      )
    }
  };
}

async function createAuthUser(uid) {
  await auth.createUser({
    uid,
    email: `${uid}@example.invalid`,
    password,
    emailVerified: true
  });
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

async function getDocument(idToken, path) {
  return fetch(
    `http://${firestoreHost}/v1/${path}`,
    {
      headers: { Authorization: `Bearer ${idToken}` }
    }
  );
}

async function runConversationQuery(idToken, uid) {
  return fetch(
    `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents:runQuery`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "conversations" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "participants" },
              op: "ARRAY_CONTAINS",
              value: { stringValue: uid }
            }
          },
          orderBy: [
            {
              field: { fieldPath: "updatedAt" },
              direction: "DESCENDING"
            }
          ]
        }
      })
    }
  );
}

async function seedProfiles() {
  await Promise.all([
    createAuthUser(customerUid),
    createAuthUser(otherCustomerUid),
    createAuthUser(tailorUid)
  ]);
  await db.collection("users").doc(customerUid).set({
    uid: customerUid,
    role: "customer",
    accountStatus: "active",
    fullName: "Test Customer"
  });
  await db.collection("users").doc(otherCustomerUid).set({
    uid: otherCustomerUid,
    role: "customer",
    accountStatus: "active",
    fullName: "Other Customer"
  });
  await db.collection("users").doc(tailorUid).set({
    uid: tailorUid,
    role: "tailor",
    accountStatus: "active",
    fullName: "Test Tailor"
  });
  await db.collection("tailors").doc(tailorUid).set({
    ownerId: tailorUid,
    shopName: "Test Boutique",
    verificationStatus: "approved"
  });
}

function conversationCreateWrite() {
  return {
    update: {
      name: documentName("conversations", conversationId),
      fields: {
        customerId: stringValue(customerUid),
        tailorId: stringValue(tailorUid),
        participants: arrayValue([customerUid, tailorUid]),
        customerName: stringValue("Test Customer"),
        tailorName: stringValue("Test Boutique"),
        lastMessage: stringValue(""),
        lastMessageSenderId: stringValue(""),
        lastMessageTime: { nullValue: null },
        unreadCount: mapValue({ [customerUid]: 0, [tailorUid]: 0 }),
        relatedBookingIds: { arrayValue: { values: [] } }
      }
    },
    currentDocument: { exists: false },
    updateTransforms: [
      { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
    ]
  };
}

function messageSendWrites(messageDocumentId = messageId) {
  const unreadFieldPath = `unreadCount.\`${tailorUid}\``;
  return [
    {
      update: {
        name: documentName("conversations", conversationId) +
          `/messages/${messageDocumentId}`,
        fields: {
          senderId: stringValue(customerUid),
          receiverId: stringValue(tailorUid),
          text: stringValue("Hello tailor"),
          isRead: { booleanValue: false }
        }
      },
      currentDocument: { exists: false },
      updateTransforms: [
        { fieldPath: "timestamp", setToServerValue: "REQUEST_TIME" }
      ]
    },
    {
      update: {
        name: documentName("conversations", conversationId),
        fields: {
          lastMessage: stringValue("Hello tailor"),
          lastMessageSenderId: stringValue(customerUid)
        }
      },
      updateMask: {
        fieldPaths: [
          "lastMessage",
          "lastMessageSenderId",
          "lastMessageTime",
          "updatedAt",
          unreadFieldPath
        ]
      },
      updateTransforms: [
        { fieldPath: "lastMessageTime", setToServerValue: "REQUEST_TIME" },
        { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
        {
          fieldPath: unreadFieldPath,
          increment: { integerValue: "1" }
        }
      ]
    }
  ];
}

function bookingLinkWrite(bookingId) {
  return {
    update: {
      name: documentName("conversations", conversationId),
      fields: {
        relatedBookingIds: {
          arrayValue: { values: [{ stringValue: bookingId }] }
        }
      }
    },
    updateMask: {
      fieldPaths: ["relatedBookingIds", "updatedAt"]
    },
    updateTransforms: [
      {
        fieldPath: "relatedBookingIds",
        appendMissingElements: {
          values: [{ stringValue: bookingId }]
        }
      },
      { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
    ]
  };
}

function markReadWrites() {
  const unreadFieldPath = `unreadCount.\`${tailorUid}\``;
  return [
    {
      update: {
        name: documentName("conversations", conversationId),
        fields: {
          unreadCount: mapValue({ [tailorUid]: 0 })
        }
      },
      updateMask: { fieldPaths: [unreadFieldPath] },
      currentDocument: { exists: true }
    },
    {
      update: {
        name: documentName("conversations", conversationId) +
          `/messages/${messageId}`,
        fields: {
          isRead: { booleanValue: true }
        }
      },
      updateMask: { fieldPaths: ["isRead"] },
      currentDocument: { exists: true }
    }
  ];
}

async function testMessagingRules() {
  const [customerToken, otherCustomerToken, tailorToken] = await Promise.all([
    signIn(`${customerUid}@example.invalid`),
    signIn(`${otherCustomerUid}@example.invalid`),
    signIn(`${tailorUid}@example.invalid`)
  ]);

  const missingConversation = await getDocument(
    customerToken,
    documentName("conversations", conversationId)
  );
  assert.equal(missingConversation.status, 404, await missingConversation.text());

  const otherMissingConversation = await getDocument(
    otherCustomerToken,
    documentName("conversations", conversationId)
  );
  assert.equal(otherMissingConversation.status, 403, await otherMissingConversation.text());

  const createResponse = await commitWrites(customerToken, [conversationCreateWrite()]);
  assert.equal(createResponse.status, 200, await createResponse.text());

  const bookingLinkResponse = await commitWrites(
    customerToken,
    [bookingLinkWrite(`${testId}-booking`)]
  );
  assert.equal(bookingLinkResponse.status, 200, await bookingLinkResponse.text());

  const tailorRead = await getDocument(
    tailorToken,
    documentName("conversations", conversationId)
  );
  assert.equal(tailorRead.status, 200, await tailorRead.text());

  const customerQuery = await runConversationQuery(customerToken, customerUid);
  assert.equal(customerQuery.status, 200, await customerQuery.text());

  const otherCustomerQuery = await runConversationQuery(
    otherCustomerToken,
    otherCustomerUid
  );
  assert.equal(otherCustomerQuery.status, 200, await otherCustomerQuery.text());

  const unauthorizedRead = await getDocument(
    otherCustomerToken,
    documentName("conversations", conversationId)
  );
  assert.equal(unauthorizedRead.status, 403, await unauthorizedRead.text());

  const sendResponse = await commitWrites(customerToken, messageSendWrites());
  assert.equal(sendResponse.status, 200, await sendResponse.text());

  const unauthorizedSend = await commitWrites(
    otherCustomerToken,
    messageSendWrites(`${testId}-unauthorized-message`)
  );
  assert.equal(unauthorizedSend.status, 403, await unauthorizedSend.text());

  const invalidMessage = messageSendWrites(`${testId}-invalid-message`)[0];
  invalidMessage.update.fields.text = stringValue("x".repeat(2001));
  const invalidResponse = await commitWrites(customerToken, [invalidMessage]);
  assert.equal(invalidResponse.status, 403, await invalidResponse.text());

  const readResponse = await commitWrites(tailorToken, markReadWrites());
  assert.equal(readResponse.status, 200, await readResponse.text());

  const unauthorizedReadUpdate = await commitWrites(
    otherCustomerToken,
    markReadWrites()
  );
  assert.equal(unauthorizedReadUpdate.status, 403, await unauthorizedReadUpdate.text());

  console.log("Messaging conversation, participant, sending, read receipt and length rules passed.");
}

async function cleanup() {
  await Promise.all([
    auth.deleteUser(customerUid),
    auth.deleteUser(otherCustomerUid),
    auth.deleteUser(tailorUid)
  ]);
  await db.collection("users").doc(customerUid).delete();
  await db.collection("users").doc(otherCustomerUid).delete();
  await db.collection("users").doc(tailorUid).delete();
  await db.collection("tailors").doc(tailorUid).delete();
  await db.collection("conversations").doc(conversationId).delete();
  await db.collection("conversations").doc(conversationId)
    .collection("messages").doc(messageId).delete();
  await app.delete();
}

async function main() {
  try {
    await seedProfiles();
    await testMessagingRules();
  } finally {
    await cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
