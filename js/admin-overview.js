import { auth, db } from "./firebase-config.js";
import { collection, getDocs } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { escapeHtml, formatCurrency } from "./utils.js";
import { tailorPaymentDetails } from "./tailor-payment-details.mjs";

const successfulStatuses = new Set(["success", "successful", "succeeded", "captured", "paid", "Advance Paid", "Paid"]);

export function initAdminOverview() {
  if (!auth || !db) return;
  document.addEventListener("portalready", () => loadOverview(), { once: true });
  document.querySelector("#admin-dashboard-refresh")?.addEventListener("click", loadOverview);
}

async function loadOverview() {
  const status = document.querySelector("#admin-dashboard-status");
  if (status) {
    status.hidden = false;
    status.textContent = "Loading platform data...";
  }
  try {
    const [users, tailors, applications, bookings, payments] = await Promise.all([
      getDocs(collection(db, "users")),
      getDocs(collection(db, "tailors")),
      getDocs(collection(db, "tailorVerifications")),
      getDocs(collection(db, "bookings")),
      getDocs(collection(db, "payments")),
    ]);
    const userRows = users.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
    const tailorRows = tailors.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
    const applicationRows = applications.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
    const bookingRows = bookings.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
    const paymentRows = payments.docs.map((entry) => ({ id: entry.id, ...entry.data() }));

    const customers = userRows.filter((entry) => entry.role === "customer").length;
    const registeredTailors = userRows.filter((entry) => entry.role === "tailor").length;
    const pending = applicationRows.filter((entry) => entry.verificationStatus === "pending").length;
    const approved = tailorRows.filter((entry) => entry.verificationStatus === "approved").length;
    const rejected = applicationRows.filter((entry) => entry.verificationStatus === "rejected").length;
    const activeStatuses = new Set(["Accepted", "Quotation Sent", "Awaiting Payment", "In Progress", "Measurements Received", "Fabric Received", "Cutting Started", "Stitching in Progress", "Quality Checking", "Ready for Trial", "Ready for Delivery"]);
    const active = bookingRows.filter((entry) => activeStatuses.has(entry.status)).length;
    const completed = bookingRows.filter((entry) => ["Completed", "Delivered"].includes(entry.status)).length;
    const verifiedPayments = paymentRows.filter((entry) => successfulStatuses.has(entry.status) || successfulStatuses.has(entry.paymentStatus));
    const advance = verifiedPayments.reduce((sum, entry) => sum + validAmount(entry.amount), 0);
    const outstanding = bookingRows.reduce((sum, booking) => {
      const details = tailorPaymentDetails(booking);
      return sum + (details.remainingAmount ?? 0);
    }, 0);

    setText("admin-customers", customers);
    setText("admin-tailors", registeredTailors);
    setText("admin-pending-verifications", pending);
    setText("admin-approved-tailors", approved);
    setText("admin-rejected-tailors", rejected);
    setText("admin-bookings", bookingRows.length);
    setText("admin-active-orders", active);
    setText("admin-completed-orders", completed);
    setText("admin-verified-payments", formatCurrency(verifiedPayments.reduce((sum, entry) => sum + validAmount(entry.amount), 0)));
    setText("admin-advance-payments", formatCurrency(advance));
    setText("admin-outstanding", formatCurrency(outstanding));

    renderMonthlyBookings(bookingRows);
    renderMonthlyRevenue(paymentRows);
    renderOrderStatus(bookingRows);
    renderGrowth(userRows);
    renderRecentActivity(userRows, bookingRows, applicationRows);
    if (status) {
      status.hidden = false;
      status.textContent = `Data refreshed. ${bookingRows.length} bookings and ${paymentRows.length} payment records loaded.`;
    }
  } catch (error) {
    console.error("Admin overview could not be loaded:", error);
    if (status) {
      status.hidden = false;
      status.textContent = `Platform data could not be loaded: ${error.message}`;
    }
  }
}

function setText(id, value) {
  const element = document.querySelector(`#${id}`);
  if (element) element.textContent = String(value);
}

function validAmount(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function monthLabels(count = 6) {
  const now = new Date();
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - (count - 1 - index), 1);
    return {
      key: `${date.getFullYear()}-${date.getMonth()}`,
      label: date.toLocaleDateString("en-IN", { month: "short" }),
      start: new Date(date.getFullYear(), date.getMonth(), 1),
      end: new Date(date.getFullYear(), date.getMonth() + 1, 1),
    };
  });
}

function timestampValue(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function renderBars(containerId, rows, format = (value) => value) {
  const container = document.querySelector(`#${containerId}`);
  if (!container) return;
  const maximum = Math.max(1, ...rows.map((entry) => Number(entry.value) || 0));
  container.innerHTML = rows.map((entry) => `
    <div class="admin-chart-row">
      <span>${escapeHtml(entry.label)}</span>
      <div class="admin-chart-track"><div class="admin-chart-bar" style="width:${Math.round((Number(entry.value) || 0) / maximum * 100)}%"></div></div>
      <strong>${escapeHtml(format(entry.value))}</strong>
    </div>
  `).join("");
}

function renderMonthlyBookings(bookings) {
  renderBars("admin-monthly-bookings", monthLabels().map((month) => ({
    label: month.label,
    value: bookings.filter((entry) => {
      const date = timestampValue(entry.createdAt);
      return date && date >= month.start && date < month.end;
    }).length,
  })));
}

function renderMonthlyRevenue(payments) {
  renderBars("admin-monthly-revenue", monthLabels().map((month) => ({
    label: month.label,
    value: payments
      .filter((entry) => successfulStatuses.has(entry.status) || successfulStatuses.has(entry.paymentStatus))
      .filter((entry) => {
        const date = timestampValue(entry.createdAt);
        return date && date >= month.start && date < month.end;
      })
      .reduce((sum, entry) => sum + validAmount(entry.amount), 0),
  })), (value) => formatCurrency(value));
}

function renderOrderStatus(bookings) {
  const container = document.querySelector("#admin-order-status");
  if (!container) return;
  const statuses = [
    ["Booking received", "Booking Received"],
    ["Active", "In Progress"],
    ["Quotation sent", "Quotation Sent"],
    ["Completed", "Completed"],
    ["Delivered", "Delivered"],
    ["Cancelled", "Cancelled"],
  ];
  container.innerHTML = statuses.map(([label, status]) => {
    const count = bookings.filter((entry) => entry.status === status
      || (status === "Active" && ["Accepted", "Awaiting Payment", "Measurements Received", "Fabric Received", "Cutting Started", "Stitching in Progress", "Quality Checking", "Ready for Trial", "Ready for Delivery"].includes(entry.status))).length;
    return `<div class="admin-status-item"><span>${escapeHtml(label)}</span><strong>${count}</strong></div>`;
  }).join("");
}

function renderGrowth(users) {
  const labels = monthLabels();
  const customerRows = labels.map((month) => ({
    label: `${month.label} customers`,
    value: users.filter((entry) => entry.role === "customer" && inMonth(entry.createdAt, month)).length,
  }));
  const tailorRows = labels.map((month) => ({
    label: `${month.label} tailors`,
    value: users.filter((entry) => entry.role === "tailor" && inMonth(entry.createdAt, month)).length,
  }));
  renderBars("admin-growth", [...customerRows, ...tailorRows]);
}

function inMonth(value, month) {
  const date = timestampValue(value);
  return date && date >= month.start && date < month.end;
}

function renderRecentActivity(users, bookings, applications) {
  const container = document.querySelector("#admin-recent-activity");
  if (!container) return;
  const activities = [
    ...users
      .filter((entry) => entry.role === "customer" || entry.role === "tailor")
      .map((entry) => ({
        kind: `${entry.role === "customer" ? "Customer" : "Tailor"} registered`,
        detail: entry.fullName || entry.email || entry.id,
        timestamp: timestampValue(entry.createdAt),
      })),
    ...bookings.map((entry) => ({
      kind: `Booking ${entry.status || "received"}`,
      detail: `${entry.dressType || "Garment"} · ${entry.id}`,
      timestamp: timestampValue(entry.updatedAt || entry.createdAt),
    })),
    ...applications.map((entry) => ({
      kind: `Verification ${entry.verificationStatus || "updated"}`,
      detail: entry.id,
      timestamp: timestampValue(entry.updatedAt || entry.createdAt),
    })),
  ].sort((left, right) => (right.timestamp?.getTime() || 0) - (left.timestamp?.getTime() || 0)).slice(0, 8);
  const dateFormatter = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });
  container.innerHTML = activities.length
    ? activities.map((entry) => `
      <article class="portal-page-card">
        <h2>${escapeHtml(entry.kind)}</h2>
        <p>${escapeHtml(entry.detail)}</p>
        <small>${entry.timestamp ? dateFormatter.format(entry.timestamp) : "Date unavailable"}</small>
      </article>
    `).join("")
    : `<div class="portal-page-empty">No recent platform activity.</div>`;
}
