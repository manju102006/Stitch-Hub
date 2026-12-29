import { auth, db } from "./firebase-config.js";
import {
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  updateDoc,
  where,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const PAGE_SIZE = 50;
let activeUid = null;
let unsubscribeFeed = null;
let unsubscribeUnread = null;
let notifications = [];
let observedNotifications = [];
let olderNotifications = [];
let olderCursor = null;
let hasMoreNotifications = false;
let hasRequestedOlderNotifications = false;
let loadingMoreNotifications = false;
let unreadCount = 0;
let feedError = null;
let unreadError = null;
let loading = false;
const subscribers = new Set();

function currentError() {
  return feedError || unreadError;
}

function publish() {
  const state = {
    notifications,
    unreadCount,
    error: currentError(),
    loading,
    hasMoreNotifications,
    loadingMoreNotifications,
  };
  subscribers.forEach((subscriber) => subscriber(state));
  document.dispatchEvent(new CustomEvent("stitchhub-notifications-updated", {
    detail: state,
  }));
  document.querySelectorAll("#notification-count, [data-notification-count]").forEach((badge) => {
    badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
    badge.hidden = unreadCount === 0;
    badge.setAttribute("aria-label", `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`);
  });
}

export function startNotificationCenter(user) {
  if (!user?.uid || !db || auth.currentUser?.uid !== user.uid) return;
  if (activeUid === user.uid && unsubscribeFeed && unsubscribeUnread) return;
  stopNotificationCenter();
  activeUid = user.uid;
  feedError = null;
  unreadError = null;
  loading = true;
  publish();

  const userNotifications = collection(db, "notifications");
  unsubscribeFeed = onSnapshot(
    query(
      userNotifications,
      where("userId", "==", user.uid),
      orderBy("createdAt", "desc"),
      limit(PAGE_SIZE),
    ),
    (snapshot) => {
      if (activeUid !== user.uid) return;
      observedNotifications = mergeNotifications(observedNotifications, snapshot.docs.map((item) => ({
        id: item.id,
        ...item.data(),
      })));
      if (!hasRequestedOlderNotifications) {
        olderCursor = snapshot.docs[snapshot.docs.length - 1] || null;
        hasMoreNotifications = snapshot.docs.length === PAGE_SIZE;
      }
      notifications = mergeNotifications(olderNotifications, observedNotifications);
      loading = false;
      feedError = null;
      publish();
    },
    (error) => {
      if (activeUid !== user.uid) return;
      loading = false;
      feedError = error;
      console.error("Notification listener failed:", error);
      publish();
    },
  );
  unsubscribeUnread = onSnapshot(
    query(
      userNotifications,
      where("userId", "==", user.uid),
      where("read", "==", false),
    ),
    (snapshot) => {
      if (activeUid !== user.uid) return;
      unreadCount = snapshot.size;
      unreadError = null;
      publish();
    },
    (error) => {
      if (activeUid !== user.uid) return;
      unreadError = error;
      console.error("Unread notification count failed:", error);
      publish();
    },
  );
}

export function stopNotificationCenter() {
  unsubscribeFeed?.();
  unsubscribeUnread?.();
  unsubscribeFeed = null;
  unsubscribeUnread = null;
  activeUid = null;
  notifications = [];
  observedNotifications = [];
  olderNotifications = [];
  olderCursor = null;
  hasMoreNotifications = false;
  hasRequestedOlderNotifications = false;
  loadingMoreNotifications = false;
  unreadCount = 0;
  feedError = null;
  unreadError = null;
  loading = false;
  publish();
}

export function subscribeToNotifications(subscriber) {
  subscribers.add(subscriber);
  subscriber({
    notifications,
    unreadCount,
    error: currentError(),
    loading,
    hasMoreNotifications,
    loadingMoreNotifications,
  });
  return () => subscribers.delete(subscriber);
}

export async function loadMoreNotifications() {
  const uid = auth.currentUser?.uid;
  if (!uid || uid !== activeUid) {
    throw new Error("Sign in again before loading notifications.");
  }
  if (loadingMoreNotifications || !hasMoreNotifications || !olderCursor) return 0;

  loadingMoreNotifications = true;
  hasRequestedOlderNotifications = true;
  publish();
  try {
    const snapshot = await getDocs(query(
      collection(db, "notifications"),
      where("userId", "==", uid),
      orderBy("createdAt", "desc"),
      startAfter(olderCursor),
      limit(PAGE_SIZE),
    ));
    if (activeUid !== uid) return 0;
    olderNotifications = mergeNotifications(
      olderNotifications,
      snapshot.docs.map((item) => ({ id: item.id, ...item.data() })),
    );
    olderCursor = snapshot.docs[snapshot.docs.length - 1] || olderCursor;
    hasMoreNotifications = snapshot.docs.length === PAGE_SIZE;
    notifications = mergeNotifications(olderNotifications, observedNotifications);
    return snapshot.size;
  } finally {
    if (activeUid === uid) {
      loadingMoreNotifications = false;
      publish();
    }
  }
}

export async function markNotificationRead(notificationId) {
  const uid = auth.currentUser?.uid;
  if (!uid || uid !== activeUid || !notificationId) {
    throw new Error("Sign in again before updating notifications.");
  }
  const entry = notifications.find((item) => item.id === notificationId);
  if (!entry || entry.userId !== uid) {
    throw new Error("This notification is not available to your account.");
  }
  if (entry.read === true) return;
  await updateDoc(doc(db, "notifications", notificationId), {
    read: true,
    readAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  updateLoadedNotification(notificationId, { read: true });
}

export async function markAllNotificationsRead() {
  const uid = auth.currentUser?.uid;
  if (!uid || uid !== activeUid) {
    throw new Error("Sign in again before updating notifications.");
  }
  const snapshot = await getDocs(query(
    collection(db, "notifications"),
    where("userId", "==", uid),
    where("read", "==", false),
  ));
  for (let offset = 0; offset < snapshot.docs.length; offset += 450) {
    const batch = writeBatch(db);
    snapshot.docs.slice(offset, offset + 450).forEach((entry) => {
      batch.update(entry.ref, {
        read: true,
        readAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit();
  }
  const updatedIds = new Set(snapshot.docs.map((entry) => entry.id));
  observedNotifications = observedNotifications.map((entry) => (
    updatedIds.has(entry.id) ? { ...entry, read: true } : entry
  ));
  olderNotifications = olderNotifications.map((entry) => (
    updatedIds.has(entry.id) ? { ...entry, read: true } : entry
  ));
  notifications = mergeNotifications(olderNotifications, observedNotifications);
  publish();
  return snapshot.size;
}

function updateLoadedNotification(notificationId, updates) {
  const updated = notifications.find((entry) => entry.id === notificationId);
  if (!updated) return;
  const replacement = { ...updated, ...updates };
  observedNotifications = observedNotifications.map((entry) => (
    entry.id === notificationId ? replacement : entry
  ));
  olderNotifications = olderNotifications.map((entry) => (
    entry.id === notificationId ? replacement : entry
  ));
  notifications = mergeNotifications(olderNotifications, observedNotifications);
  publish();
}

function mergeNotifications(...groups) {
  const byId = new Map();
  groups.flat().forEach((notification) => byId.set(notification.id, notification));
  return [...byId.values()].sort((first, second) => {
    const firstTime = first.createdAt?.toMillis?.() ?? new Date(first.createdAt || 0).getTime();
    const secondTime = second.createdAt?.toMillis?.() ?? new Date(second.createdAt || 0).getTime();
    return secondTime - firstTime;
  });
}
