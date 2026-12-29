const fs = require("node:fs");
const path = require("node:path");
const admin = require("firebase-admin");

function getFrontendProjectId() {
  const configPath = path.resolve(__dirname, "../../js/firebase-config.js");
  const config = fs.readFileSync(configPath, "utf8");
  const match = config.match(/\bprojectId\s*:\s*["']([^"']+)["']/);
  if (!match || !match[1] || match[1].includes("YOUR_")) {
    throw new Error("Could not read the configured Firebase project ID from js/firebase-config.js.");
  }
  return match[1];
}

function validateUid(uid) {
  if (!uid || uid.length > 128 || /\s/.test(uid)) {
    throw new Error("Provide exactly one valid Firebase Authentication UID (1 to 128 characters, no whitespace).");
  }
}

function validateCredentialsLocation() {
  const credentialsFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!credentialsFile) return;

  const projectRoot = path.resolve(__dirname, "../..");
  const credentialPath = path.resolve(credentialsFile);
  const relativePath = path.relative(projectRoot, credentialPath);
  const isWithinProject =
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath));
  if (isWithinProject) {
    throw new Error("Keep service-account credentials outside the project directory.");
  }
}

async function main() {
  const uid = process.argv[2];
  if (process.argv.length !== 3) {
    console.error("Usage: node scripts/promote-admin.js <AUTH_UID>");
    process.exitCode = 2;
    return;
  }

  validateUid(uid);
  validateCredentialsLocation();
  const projectId = getFrontendProjectId();

  admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId
  });

  const auth = admin.auth();
  const user = await auth.getUser(uid);
  const profileRef = admin.firestore().collection("users").doc(uid);
  const profileSnapshot = await profileRef.get();
  if (!profileSnapshot.exists) {
    throw new Error(`No Firestore users/${uid} profile exists. No profile was created.`);
  }

  const profile = profileSnapshot.data();
  if (profile.role !== "customer" && profile.role !== "admin") {
    throw new Error("Only an existing customer profile can be promoted by this script.");
  }

  await profileRef.update({
    role: "admin",
    accountStatus: "active",
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  await auth.setCustomUserClaims(uid, {
    ...(user.customClaims || {}),
    admin: true,
    role: "admin"
  });

  console.log(`Promoted UID ${uid} to StitchHub admin in Firebase project ${projectId}.`);
  console.log("The user must sign out and sign in again to refresh the ID token.");
}

main().catch((error) => {
  console.error(`Admin promotion failed: ${error.message}`);
  process.exitCode = 1;
});
