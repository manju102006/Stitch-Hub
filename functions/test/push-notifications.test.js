const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const serviceWorkerPath = path.resolve(__dirname, "../../firebase-messaging-sw.js");
const serviceWorkerSource = readFileSync(serviceWorkerPath, "utf8");
const projectRoot = path.resolve(__dirname, "../..");

function createWorker() {
  const listeners = new Map();
  const backgroundMessages = [];
  const shownNotifications = [];
  const navigatedUrls = [];
  const openedUrls = [];
  const client = {
    url: "https://stitchhub.test/customer/notifications.html",
    async navigate(url) {
      this.url = url;
      navigatedUrls.push(url);
    },
    async focus() {},
  };
  const self = {
    location: { origin: "https://stitchhub.test" },
    registration: {
      async showNotification(title, options) {
        shownNotifications.push({ title, options });
      },
      async getNotifications({ tag }) {
        return shownNotifications
          .filter((entry) => entry.options.tag === tag)
          .map((entry) => ({ title: entry.title }));
      },
    },
    addEventListener(name, callback) {
      listeners.set(name, callback);
    },
  };
  const clients = {
    windows: [client],
    async matchAll() {
      return this.windows;
    },
    async openWindow(url) {
      openedUrls.push(url);
      return null;
    },
  };
  const firebase = {
    initializeApp(config) {
      this.config = config;
    },
    messaging() {
      return {
        onBackgroundMessage(callback) {
          backgroundMessages.push(callback);
        },
      };
    },
  };

  vm.runInNewContext(serviceWorkerSource, {
    URL,
    clients,
    firebase,
    importScripts() {},
    self,
  }, { filename: serviceWorkerPath });

  return {
    backgroundMessages,
    client,
    clients,
    listeners,
    navigatedUrls,
    openedUrls,
    self,
    shownNotifications,
  };
}

function clickNotification(worker, url) {
  let pending;
  let closed = false;
  worker.listeners.get("notificationclick")({
    notification: {
      close() {
        closed = true;
      },
      data: { url },
    },
    waitUntil(promise) {
      pending = promise;
    },
  });
  return Promise.resolve(pending).then(() => assert.equal(closed, true));
}

test("background data pushes display once with an existing icon and stable deduplication tag", async () => {
  const worker = createWorker();
  const onBackgroundMessage = worker.backgroundMessages[0];
  const payload = {
    data: {
      notificationId: "push-order-123",
      title: "Order ready",
      body: "Your order is ready.",
      url: "/customer/booking-details.html?id=booking-123",
    },
  };

  await onBackgroundMessage(payload);
  await onBackgroundMessage(payload);

  assert.equal(worker.shownNotifications.length, 1);
  assert.equal(worker.shownNotifications[0].title, "Order ready");
  assert.equal(worker.shownNotifications[0].options.icon, "/images/logo.png");
  assert.ok(existsSync(path.join(projectRoot, "images", "logo.png")));
  assert.equal(worker.shownNotifications[0].options.tag, "push-order-123");
  assert.equal(worker.shownNotifications[0].options.renotify, false);
  assert.equal(
    worker.shownNotifications[0].options.data.url,
    "/customer/booking-details.html?id=booking-123",
  );
});

test("background notification payloads are left to FCM's native display handler", async () => {
  const worker = createWorker();
  await worker.backgroundMessages[0]({
    notification: { title: "FCM-managed notification" },
    data: { notificationId: "native-push-123" },
  });
  assert.equal(worker.shownNotifications.length, 0);
});

test("notification clicks navigate to Customer, Tailor, and Admin destinations", async () => {
  const worker = createWorker();
  const destinations = [
    "/customer/booking-details.html?id=booking-123",
    "/tailor/order-details.html?id=booking-123",
    "/admin/payouts.html",
  ];

  for (const destination of destinations) {
    await clickNotification(worker, destination);
  }

  assert.deepEqual(worker.navigatedUrls, destinations.map(
    (destination) => `https://stitchhub.test${destination}`,
  ));
  assert.deepEqual(worker.openedUrls, []);
});

test("notification clicks open a new same-origin page and reject external destinations", async () => {
  const worker = createWorker();
  worker.clients.windows = [];
  await clickNotification(worker, "/admin/notifications.html");
  assert.deepEqual(worker.openedUrls, ["https://stitchhub.test/admin/notifications.html"]);

  const previousOpenCount = worker.openedUrls.length;
  await clickNotification(worker, "https://outside.example/steal");
  assert.equal(worker.openedUrls.length, previousOpenCount);
});

test("service worker contains no Firebase private credential fields", () => {
  assert.doesNotMatch(serviceWorkerSource, /private_key|client_email|serviceAccount/i);
});
