import { auth, db, isFirebaseConfigured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

async function readAccountDocument(collectionName, uid) {
  try {
    return await getDoc(doc(db, collectionName, uid));
  } catch (error) {
    const contextualError = new Error(error?.message || "Firestore account read failed.");
    contextualError.code = error?.code;
    contextualError.firestorePath = `${collectionName}/${uid}`;
    console.error(`Account document read failed at ${collectionName}/${uid}.`, {
      code: error?.code || "unknown",
    });
    throw contextualError;
  }
}

export async function getCurrentProfile(user = auth?.currentUser) {
  if (!isFirebaseConfigured || !user || !db) return null;
  const userSnapshot = await readAccountDocument("users", user.uid);
  return userSnapshot.exists() ? { uid: user.uid, ...userSnapshot.data() } : null;
}

export function protectPortal(expectedRole) {
  if (!isFirebaseConfigured || !auth || !db) {
    document.body.classList.add("firebase-unconfigured");
    return;
  }

  let redirectStarted = false;
  onAuthStateChanged(auth, async (user) => {
    if (redirectStarted) return;
    if (!user) {
      redirectStarted = true;
      window.location.replace(window.sitePath("/login.html"));
      return;
    }

    try {
      const currentUser = user;
      const tokenResult = await currentUser.getIdTokenResult(true);
      const isAdmin =
        tokenResult.claims.admin === true && tokenResult.claims.role === "admin";
      const profile = await getCurrentProfile(user);
      if (!profile) {
        redirectStarted = true;
        window.location.replace(window.sitePath("/login.html?complete=1"));
        return;
      }

      if (isAdmin) {
        if (expectedRole !== "admin") {
          redirectStarted = true;
          window.location.replace(window.sitePath("/admin/dashboard.html"));
          return;
        }
      } else {
        if (profile.role === "admin") {
          redirectStarted = true;
          window.location.replace(window.sitePath("/login.html?error=admin-unauthorized"));
          return;
        }
        const isStatusPage = window.location.pathname.endsWith("/tailor/status.html");
        if (profile.accountStatus !== "active") {
          redirectStarted = true;
          if (profile.role === "tailor" && isStatusPage) {
            document.documentElement.dataset.authReady = "true";
            document.dispatchEvent(new CustomEvent("portalready", { detail: profile }));
            return;
          }
          window.location.replace(window.sitePath(profile.role === "tailor" ? "/tailor/status.html?status=suspended" : "/login.html"));
          return;
        }
        if (profile.role !== expectedRole) {
          const route = getDefaultRoute(profile);
          if (!route) {
            redirectStarted = true;
            window.location.replace(window.sitePath("/login.html"));
            return;
          }
          redirectStarted = true;
          window.location.replace(window.sitePath(route));
          return;
        }
      }

      if (expectedRole === "tailor") {
        const tailorSnapshot = await readAccountDocument("tailors", user.uid);
        if (!tailorSnapshot.exists()) {
          redirectStarted = true;
          window.location.replace(window.sitePath("/login.html?complete=1"));
          return;
        }
        const status = tailorSnapshot.data().verificationStatus;
        const path = window.location.pathname;
        const isVerificationPage = path.endsWith("/tailor/verification.html");
        const isTailorStatusPage = path.endsWith("/tailor/status.html");
        if (status === "pending" && !isVerificationPage) {
          redirectStarted = true;
          window.location.replace(window.sitePath("/tailor/verification.html"));
          return;
        }
        // Approved tailors can still open the Verification page
        // to view their verification status.
        if (status === "approved" && isTailorStatusPage) {
          redirectStarted = true;
          window.location.replace(window.sitePath("/tailor/dashboard.html"));
          return;
        }
        if (
          (status === "rejected" || profile.accountStatus === "suspended") &&
          !isTailorStatusPage
        ) {
          redirectStarted = true;
          const reason = status === "rejected" ? "rejected" : "suspended";
          window.location.replace(window.sitePath(`/tailor/status.html?status=${reason}`));
          return;
        }
        if (!["pending", "approved", "rejected"].includes(status)) {
          throw new Error("Tailor verification status is missing or invalid.");
        }
      }

      document.documentElement.dataset.authReady = "true";
      document.dispatchEvent(new CustomEvent("portalready", { detail: profile }));
    } catch (error) {
      console.error("Portal authorization failed:", error);
      if (!redirectStarted) {
        redirectStarted = true;
        window.location.replace(window.sitePath("/login.html?error=portal-access"));
      }
    }
  });
}

export function getDefaultRoute(profile) {
  if (profile?.role === "customer") return "/customer/dashboard.html";
  if (profile?.role === "tailor") {
    return profile.accountStatus === "suspended" ? "/tailor/status.html" : "/tailor/dashboard.html";
  }
  return null;
}
