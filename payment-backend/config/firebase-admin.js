const { readFileSync } = require("node:fs");
const { applicationDefault, getApps, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

function getProjectId() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId || !PROJECT_ID_PATTERN.test(projectId)) {
    throw new Error("FIREBASE_PROJECT_ID must be a valid Firebase project ID.");
  }
  return projectId;
}

function validateCredentialsFile(projectId) {
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!credentialsPath) return;

  let credentials;
  try {
    credentials = JSON.parse(readFileSync(credentialsPath, "utf8"));
  } catch {
    throw new Error("GOOGLE_APPLICATION_CREDENTIALS must point to a readable JSON credentials file.");
  }

  if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) {
    throw new Error("GOOGLE_APPLICATION_CREDENTIALS must point to a readable JSON credentials file.");
  }
  if (credentials.project_id && credentials.project_id !== projectId) {
    throw new Error("The Firebase service-account project_id does not match FIREBASE_PROJECT_ID.");
  }
}

function getFirebaseAdmin() {
  if (!getApps().length) {
    const projectId = getProjectId();
    if (!process.env.FIRESTORE_EMULATOR_HOST) validateCredentialsFile(projectId);
    const options = { projectId };
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      options.credential = applicationDefault();
    }

    initializeApp(options);
  }

  return {
    auth: getAuth(),
    db: getFirestore(),
  };
}

async function validateFirebaseAdminCredentials() {
  if (process.env.FIRESTORE_EMULATOR_HOST) return;

  const app = getApps()[0];
  if (!app?.options.credential?.getAccessToken) {
    throw new Error("Firebase Admin credentials are unavailable.");
  }

  try {
    await app.options.credential.getAccessToken();
  } catch {
    throw new Error(
      "Firebase Admin credentials are unavailable. Configure GOOGLE_APPLICATION_CREDENTIALS or Application Default Credentials.",
    );
  }
}

module.exports = { getFirebaseAdmin, validateFirebaseAdminCredentials };
