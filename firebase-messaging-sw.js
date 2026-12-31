importScripts(
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js",
);
importScripts(
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js",
);

firebase.initializeApp({
  apiKey: "AIzaSyBb5YK7FmZNjPB_v3ujt4Y2eU5FaFcV6ro",
  authDomain: "stitch-hub-7890a.firebaseapp.com",
  projectId: "stitch-hub-7890a",
  storageBucket: "stitch-hub-7890a.firebasestorage.app",
  messagingSenderId: "820482666241",
  appId: "1:820482666241:web:bf7c0fd96d1cebba033500",
});

const messaging = firebase.messaging();

function scopedUrl(path) {
  const target = new URL(path || "/", self.location.origin);
  const scopePath = new URL(self.registration.scope).pathname.replace(/\/$/, "");
  if (
    target.origin === self.location.origin &&
    scopePath &&
    target.pathname !== scopePath &&
    !target.pathname.startsWith(`${scopePath}/`)
  ) {
    target.pathname = `${scopePath}${target.pathname}`;
  }
  return target;
}

messaging.onBackgroundMessage((payload) => {
  if (payload.notification) return;
  const data = payload.data || {};
  const title = data.title || "StitchHub Notification";
  const notificationId = data.notificationId;

  return (async () => {
    if (notificationId && typeof self.registration.getNotifications === "function") {
      try {
        const existing = await self.registration.getNotifications({ tag: notificationId });
        if (existing.length) return;
      } catch (error) {
        console.warn("Could not check for an existing push notification:", error);
      }
    }
    await self.registration.showNotification(title, {
      body: data.body || "You have a new update.",
      icon: scopedUrl("/images/logo.png").href,
      tag: notificationId || undefined,
      renotify: false,
      data: { url: scopedUrl(data.url || "/").href },
    });
  })();
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = scopedUrl(event.notification.data?.url || "/");
    if (target.origin !== self.location.origin) return;
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin) {
        if ("navigate" in client) await client.navigate(target.href);
        await client.focus();
        return;
      }
    }
    await clients.openWindow(target.href);
  })());
});
