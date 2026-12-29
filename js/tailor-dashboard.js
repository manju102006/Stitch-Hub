import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  onSnapshot,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { escapeHtml, formatCurrency } from "./utils.js";
import {
  latestTailorPaymentAttempt,
  tailorPaymentDetails,
} from "./tailor-payment-details.mjs";

const activeStatuses = new Set([
  "Accepted",
  "Quotation Sent",
  "Awaiting Payment",
  "In Progress",
  "Measurements Received",
  "Fabric Received",
  "Cutting Started",
  "Stitching in Progress",
  "Quality Checking",
  "Ready for Trial",
  "Ready for Delivery",
]);

export function initTailorDashboard() {
  if (!auth || !db) return;
  let started = false;
  let authUnsubscribe = null;
  let bookingUnsubscribe = null;
  let paymentUnsubscribe = null;
  let commissionUnsubscribe = null;
  let bookings = [];
  let payments = [];
  let commissions = [];

  document.addEventListener("portalready", () => {
    if (started) return;
    started = true;
    authUnsubscribe = onAuthStateChanged(auth, (user) => {
      bookingUnsubscribe?.();
      paymentUnsubscribe?.();
      commissionUnsubscribe?.();
      if (!user) return;

      const render = () => renderDashboard(bookings, payments, commissions);
      bookingUnsubscribe = onSnapshot(
        query(collection(db, "bookings"), where("tailorId", "==", user.uid)),
        (snapshot) => {
          bookings = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
          render();
        },
        (error) => showDashboardError(error),
      );
      paymentUnsubscribe = onSnapshot(
        query(collection(db, "payments"), where("tailorId", "==", user.uid)),
        (snapshot) => {
          payments = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
          render();
        },
        (error) => showDashboardError(error),
      );
      commissionUnsubscribe = onSnapshot(
        query(collection(db, "commissions"), where("tailorId", "==", user.uid)),
        (snapshot) => {
          commissions = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
          render();
        },
        (error) => showDashboardError(error),
      );
    });
  });

  window.addEventListener("beforeunload", () => {
    bookingUnsubscribe?.();
    paymentUnsubscribe?.();
    commissionUnsubscribe?.();
    authUnsubscribe?.();
  }, { once: true });
}

function renderDashboard(bookings, payments, commissions) {
  const sorted = [...bookings].sort((left, right) => timestampMillis(right.createdAt) - timestampMillis(left.createdAt));
  const requests = sorted.filter((booking) => booking.status === "Booking Received");
  const orders = sorted.filter((booking) => activeStatuses.has(booking.status)
    || ["Completed", "Delivered"].includes(booking.status));
  const completed = sorted.filter((booking) => ["Completed", "Delivered"].includes(booking.status));
  const completedValue = completed.reduce((sum, booking) =>
    sum + validAmount(booking.totalAmount), 0);
  const commissionValue = commissions.reduce((sum, entry) =>
    sum + validAmount(entry.amount ?? entry.commissionAmount), 0);
  const paidAmount = bookings.reduce((sum, booking) => {
    const details = tailorPaymentDetails(
      booking,
      latestTailorPaymentAttempt(payments, booking.id),
    );
    return sum + details.advanceAmountReceived;
  }, 0);
  const outstanding = bookings.reduce((sum, booking) => {
    const details = tailorPaymentDetails(
      booking,
      latestTailorPaymentAttempt(payments, booking.id),
    );
    return sum + (details.remainingAmount ?? 0);
  }, 0);

  setMetric("tailor-dashboard-total", sorted.length);
  setMetric("tailor-dashboard-pending", requests.length);
  setMetric("tailor-dashboard-active", orders.filter((booking) => activeStatuses.has(booking.status)).length);
  setMetric("tailor-dashboard-completed", completed.length);
  setMetric("tailor-dashboard-earnings", formatCurrency(Math.max(0, completedValue - commissionValue)));
  setMetric("tailor-dashboard-advance", formatCurrency(paidAmount));
  setMetric("tailor-dashboard-outstanding", formatCurrency(outstanding));

  renderRecentList(
    "tailor-dashboard-requests",
    requests.slice(0, 5),
    "/tailor/booking-requests.html",
    "No pending booking requests.",
  );
  renderRecentList(
    "tailor-dashboard-orders",
    orders.slice(0, 5),
    "/tailor/order-details.html",
    "No accepted or active orders.",
  );
  renderPendingTasks(bookings, payments);
}

function renderRecentList(containerId, records, baseHref, emptyMessage) {
  const container = document.querySelector(`#${containerId}`);
  if (!container) return;
  container.innerHTML = records.length
    ? records.map((record) => `
      <a class="tailor-dashboard-item" href="${baseHref}?id=${encodeURIComponent(record.id)}">
        <span>
          <strong>${escapeHtml(record.dressType || "Custom garment")}</strong>
          <span>${escapeHtml(record.customerDetails?.fullName || record.customerName || "Customer")} · ${escapeHtml(record.status || "Booking Received")}</span>
        </span>
        <i data-lucide="chevron-right"></i>
      </a>
    `).join("")
    : `<div class="portal-page-empty">${escapeHtml(emptyMessage)}</div>`;
  if (window.lucide) window.lucide.createIcons();
}

function renderPendingTasks(bookings, payments) {
  const container = document.querySelector("#tailor-dashboard-tasks");
  if (!container) return;
  const tasks = [];
  bookings.forEach((booking) => {
    if (booking.status === "Booking Received") {
      tasks.push({
        label: "Respond to booking request",
        detail: `${booking.dressType || "Custom garment"} · ${booking.id}`,
        href: "/tailor/booking-requests.html",
      });
    } else if (booking.status === "Accepted" && !booking.quotationStatus) {
      tasks.push({
        label: "Create quotation",
        detail: `${booking.dressType || "Custom garment"} · ${booking.id}`,
        href: "/tailor/quotations.html",
      });
    } else if (booking.quotationStatus === "Accepted"
      && booking.paymentStatus === "Awaiting Payment") {
      tasks.push({
        label: "Waiting for advance payment",
        detail: `${booking.dressType || "Custom garment"} · ${booking.id}`,
        href: "/tailor/payments.html",
      });
    } else if (activeStatuses.has(booking.status)
      && (!booking.quotationStatus
        || ["Advance Paid", "Paid"].includes(booking.paymentStatus)
        || latestTailorPaymentAttempt(payments, booking.id))) {
      tasks.push({
        label: "Update order progress",
        detail: `${booking.dressType || "Custom garment"} · ${booking.stage || booking.status}`,
        href: `/tailor/order-details.html?id=${encodeURIComponent(booking.id)}`,
      });
    }
  });

  container.innerHTML = tasks.length
    ? tasks.slice(0, 6).map((task) => `
      <a class="tailor-dashboard-item" href="${task.href}">
        <span><strong>${escapeHtml(task.label)}</strong><span>${escapeHtml(task.detail)}</span></span>
        <i data-lucide="chevron-right"></i>
      </a>
    `).join("")
    : `<div class="portal-page-empty">No pending tasks.</div>`;
  if (window.lucide) window.lucide.createIcons();
}

function setMetric(id, value) {
  const element = document.querySelector(`#${id}`);
  if (element) element.textContent = String(value);
}

function validAmount(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

function timestampMillis(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.getTime() : 0;
}

function showDashboardError(error) {
  console.error("Could not load tailor dashboard:", error);
  document.querySelectorAll("[data-tailor-dashboard-status]").forEach((element) => {
    element.textContent = "Dashboard data could not be loaded. Please try again.";
    element.hidden = false;
  });
}
