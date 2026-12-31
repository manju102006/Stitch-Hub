import {
  app,
  auth,
  db,
  isFirebaseConfigured,
} from "./firebase-config.js";
import {
  deleteToken,
  getMessaging,
  getToken,
  isSupported,
  onMessage,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js";
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const VAPID_PUBLIC_KEY =
  "BIW7nnk_17CXFn9APJRChJcEg1Y6cdXSkHEKo6-Z_AL9GHw8VvpxRk8H07l-A4lHEMRZ0Jy3ZSUJR4YPAQsd-0M";
const PUSH_ENABLED_ROLES = new Set(["customer", "tailor", "admin"]);
const PUSH_PREFERENCE_PREFIX = "stitchhub:push-notifications:";

let messaging = null;
let activeUid = null;
let foregroundUnsubscribe = null;
let serviceWorkerRegistration = null;

export function getPushNotificationPreference(uid) {
  if (!uid) return false;
  const preference = localStorage.getItem(`${PUSH_PREFERENCE_PREFIX}${uid}`);
  if (preference === "disabled") return false;
  return "Notification" in window && Notification.permission === "granted";
}

export async function setPushNotificationPreference(uid, role, enabled) {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) {
    throw new Error("Sign in again before changing notification preferences.");
  }
  if (typeof enabled !== "boolean") {
    throw new Error("Choose whether browser notifications should be enabled.");
  }

  const key = `${PUSH_PREFERENCE_PREFIX}${uid}`;
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, enabled ? "enabled" : "disabled");
  try {
    if (enabled) await enablePushNotifications(role);
    else await disablePushNotifications();
  } catch (error) {
    try {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    } catch (restoreError) {
      console.error("The browser notification preference could not be restored after an error.", restoreError);
    }
    throw error;
  }
}

function validateConfiguration() {
  if (!isFirebaseConfigured || !app || !auth || !db) {
    throw new Error("Firebase Messaging is not configured for this site.");
  }
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(VAPID_PUBLIC_KEY)) {
    throw new Error("The Firebase Messaging public VAPID key is invalid.");
  }
}

async function getRegistration() {
  const registration = await navigator.serviceWorker.register(
    window.sitePath("/firebase-messaging-sw.js"),
    { scope: window.sitePath("/") },
  );
  await navigator.serviceWorker.ready;
  return registration;
}

async function saveCurrentToken(user) {
  if (!auth.currentUser || auth.currentUser.uid !== user.uid) {
    throw new Error("The signed-in account changed. Sign in again to enable notifications.");
  }
  messaging ||= getMessaging(app);
  serviceWorkerRegistration ||= await getRegistration();
  const token = await getToken(messaging, {
    vapidKey: VAPID_PUBLIC_KEY,
    serviceWorkerRegistration,
  });
  if (!token) throw new Error("Firebase did not return a browser notification token.");
  if (auth.currentUser?.uid !== user.uid) {
    throw new Error("The signed-in account changed before the notification token could be saved.");
  }
  await setDoc(doc(db, "fcmTokens", token), {
    userId: user.uid,
    token,
    updatedAt: serverTimestamp(),
  }, { merge: true });
  return token;
}

function startForegroundListener(user) {
  if (activeUid === user.uid && foregroundUnsubscribe) return;
  foregroundUnsubscribe?.();
  activeUid = user.uid;
  foregroundUnsubscribe = onMessage(messaging, async (payload) => {
    const data = payload.data || {};
    const title = data.title || "StitchHub";
    const options = {
      body: data.body || "You have a new update.",
      icon: window.sitePath("/images/logo.png"),
      tag: data.notificationId || undefined,
      renotify: false,
      data: { url: window.sitePath(data.url || "/") },
    };
    try {
      const registration = serviceWorkerRegistration || await getRegistration();
      let alreadyDisplayed = false;
      if (options.tag && typeof registration.getNotifications === "function") {
        try {
          const existing = await registration.getNotifications({ tag: options.tag });
          alreadyDisplayed = existing.length > 0;
        } catch (error) {
          console.warn("Could not check for an existing foreground push notification:", error);
        }
      }
      if (!alreadyDisplayed) await registration.showNotification(title, options);
    } catch (error) {
      console.error("Foreground push notification could not be displayed:", error);
    }
    document.dispatchEvent(new CustomEvent("stitchhub-push-notification", {
      detail: { title, body: options.body, data },
    }));
  });
}

export async function startPushNotificationSession(user, role) {
  if (!user?.uid || auth.currentUser?.uid !== user.uid ||
      !PUSH_ENABLED_ROLES.has(role)) {
    return;
  }
  if (!("Notification" in window) || !("serviceWorker" in navigator)) return;
  if (Notification.permission !== "granted") return;
  try {
    if (!getPushNotificationPreference(user.uid)) return;
    if (!(await isSupported())) return;
    validateConfiguration();
    await saveCurrentToken(user);
    if (auth.currentUser?.uid !== user.uid) return;
    if (!getPushNotificationPreference(user.uid)) {
      await disablePushNotifications();
      return;
    }
    startForegroundListener(user);
  } catch (error) {
    console.error("Saved browser push registration could not be refreshed:", error);
  }
}

export async function enablePushNotifications(userRole) {
  const user = auth.currentUser;
  if (!user || !db) throw new Error("Sign in before enabling browser notifications.");
  if (!PUSH_ENABLED_ROLES.has(userRole)) {
    throw new Error("Browser push notifications are available to customer, tailor, and admin accounts.");
  }
  if (!("Notification" in window) || !("serviceWorker" in navigator)) {
    throw new Error("This browser does not support browser notifications.");
  }
  if (!(await isSupported())) {
    throw new Error("Firebase Messaging is not supported in this browser.");
  }
  validateConfiguration();

  const permission = Notification.permission === "default"
    ? await Notification.requestPermission()
    : Notification.permission;
  if (permission !== "granted") {
    throw new Error(permission === "denied"
      ? "Browser notifications are blocked. Allow them in your browser's site settings to enable push."
      : "Browser notification permission was not granted.");
  }
  const token = await saveCurrentToken(user);
  startForegroundListener(user);
  return token;
}

async function disablePushNotifications() {
  const user = auth.currentUser;
  if (!user || !db) throw new Error("Sign in before changing browser notification settings.");
  if (!("Notification" in window) || Notification.permission !== "granted") return;

  validateConfiguration();
  messaging ||= getMessaging(app);
  serviceWorkerRegistration ||= await getRegistration();
  const token = await getToken(messaging, {
    vapidKey: VAPID_PUBLIC_KEY,
    serviceWorkerRegistration,
  });
  if (auth.currentUser?.uid !== user.uid) {
    throw new Error("The signed-in account changed. Sign in again.");
  }

  foregroundUnsubscribe?.();
  foregroundUnsubscribe = null;
  activeUid = null;
  if (token) await deleteDoc(doc(db, "fcmTokens", token));
  await deleteToken(messaging);
  messaging = null;
  serviceWorkerRegistration = null;
}

export function stopPushNotificationSession() {
  foregroundUnsubscribe?.();
  foregroundUnsubscribe = null;
  activeUid = null;
  serviceWorkerRegistration = null;
  messaging = null;
}

export async function revokePushTokenForCurrentUser() {
  if (!auth.currentUser || !messaging) return;
  try {
    const registration = serviceWorkerRegistration || await getRegistration();
    const token = await getToken(messaging, {
      vapidKey: VAPID_PUBLIC_KEY,
      serviceWorkerRegistration: registration,
    });
    if (token) {
      await deleteDoc(doc(db, "fcmTokens", token));
    }
    await deleteToken(messaging);
  } catch (error) {
    console.error("Browser push registration could not be removed:", error);
    throw error;
  }
}
