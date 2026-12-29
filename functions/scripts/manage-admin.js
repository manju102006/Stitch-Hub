const path = require("node:path");
const admin = require("firebase-admin");

const [action, uidArgument, projectIdArgument, restoreRole] = process.argv.slice(2);
const uid = uidArgument || process.env.STITCHHUB_ADMIN_UID;
const projectId =
  projectIdArgument || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
const allowedActions = ["grant", "revoke", "verify"];

function usage() {
  console.error(
    "Usage: node scripts/manage-admin.js <grant|revoke|verify> [AUTH_UID] [FIREBASE_PROJECT_ID] [customer|tailor]\n" +
      "Alternatively set STITCHHUB_ADMIN_UID and GCLOUD_PROJECT."
  );
  process.exitCode = 2;
}

function validateArguments() {
  if (!allowedActions.includes(action) || !uid || !projectId) {
    usage();
    return false;
  }
  if (uid.length > 128 || /\s/.test(uid)) {
    throw new Error("AUTH_UID must be a valid Firebase Authentication UID.");
  }
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
    throw new Error("Provide a valid Firebase project ID.");
  }
  if (restoreRole && !["customer", "tailor"].includes(restoreRole)) {
    throw new Error("The optional role must be customer or tailor.");
  }

  const credentialsFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (credentialsFile) {
    const repositoryRoot = path.resolve(__dirname, "../..");
    const credentialPath = path.resolve(credentialsFile);
    const relativePath = path.relative(repositoryRoot, credentialPath);
    if (relativePath && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath)) {
      throw new Error("Keep service-account credentials outside the project directory.");
    }
  }
  return true;
}

async function main() {
  if (!validateArguments()) return;

  admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId
  });

  const auth = admin.auth();
  const user = await auth.getUser(uid);
  const profileRef = admin.firestore().collection("users").doc(uid);
  const profileSnapshot = await profileRef.get();
  if (!profileSnapshot.exists) {
    throw new Error("This Auth user has no users/{uid} Firestore profile. Complete a normal customer/tailor signup first.");
  }

  const profile = profileSnapshot.data();
  const claims = { ...(user.customClaims || {}) };

  if (action === "verify") {
    const verified = claims.admin === true && claims.role === "admin";
    console.log(`Project: ${projectId}`);
    console.log(`UID: ${uid}`);
    console.log(`Admin claim: ${claims.admin === true}`);
    console.log(`Role claim: ${claims.role === "admin" ? "admin" : "not admin"}`);
    console.log(`Firestore profile role: ${profile.role || "missing"}`);
    if (!verified) throw new Error("This user does not have both required admin custom claims.");
    return;
  }

  if (action === "grant") {
    if (!["customer", "tailor", "admin"].includes(profile.role) || profile.accountStatus !== "active") {
      throw new Error("The existing account must have an active customer, tailor or admin profile.");
    }
    claims.admin = true;
    claims.role = "admin";
    await auth.setCustomUserClaims(uid, claims);
    console.log(`Admin custom claims assigned to UID ${uid} in project ${projectId}.`);
    console.log("The existing users/{uid} role was not changed. Sign out and sign in again to refresh the ID token.");
    return;
  }

  if (profile.role === "admin") {
    const roleToRestore = restoreRole || profile.previousRole;
    if (!["customer", "tailor"].includes(roleToRestore)) {
      throw new Error(
        "This profile is marked admin. Supply its original role as the final argument (customer or tailor) before revoking."
      );
    }
    await profileRef.update({
      role: roleToRestore,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  }

  delete claims.admin;
  if (claims.role === "admin") {
    const roleToRestore = restoreRole || profile.role;
    if (["customer", "tailor"].includes(roleToRestore)) claims.role = roleToRestore;
    else delete claims.role;
  }
  await auth.setCustomUserClaims(uid, claims);
  console.log(`Admin custom claim revoked for UID ${uid} in project ${projectId}.`);
  console.log("Have the user sign out and sign in again so the updated claims take effect.");
}

main().catch((error) => {
  console.error(`Admin setup failed: ${error.message}`);
  process.exitCode = 1;
});
