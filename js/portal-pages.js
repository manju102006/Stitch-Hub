import { auth, db } from "./firebase-config.js";
import {
  addDoc,
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { escapeHtml, formatCurrency, setButtonLoading, showToast } from "./utils.js";
import {
  quotationPanel,
  respondToQuotation,
  stages,
  tailorPaymentDetails,
  updateBookingAndReleaseAppointment,
} from "./booking-portals.js";
import { latestTailorPaymentAttempt } from "./tailor-payment-details.mjs";
import { payQuotationAdvance } from "./payment-checkout.js";
import { paymentApiBaseUrl } from "./payment-api-config.js";
import {
  loadMoreNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  subscribeToNotifications,
} from "./notifications.js";
import {
  getPushNotificationPreference,
  setPushNotificationPreference,
} from "./push-notifications.js";
import { notificationDestination } from "./notification-destinations.mjs";
import {
  renderBookingDetails,
  showBookingDetailsDialog,
} from "./booking-details-ui.js";
import { bindBookingAvatarButtons } from "./booking-avatar-viewer.js";

async function deliveryApiRequest(path, body, method = "POST") {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Sign in again.");
  const response = await fetch(`${paymentApiBaseUrl()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let result = {};
  try { result = text ? JSON.parse(text) : {}; } catch {
    throw new Error(`Backend returned a non-JSON response (HTTP ${response.status}).`);
  }
  if (!response.ok) throw new Error(result?.error?.message || `Request failed (HTTP ${response.status}).`);
  return result;
}

const successfulPaymentStatuses = new Set(["success", "successful", "succeeded", "captured", "paid"]);
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const normalizedPayoutStatus = (value) => String(value || "").trim().toLowerCase().replace(/[\s_-]/g, "");

export function initPortalPage() {
  const page = document.body.dataset.portalPage;
  if (!page) return;
  if (!content()) {
    console.error(`Portal page ${page} is missing #portalPageContent.`);
    return;
  }
  document.addEventListener("portalready", (event) => {
    const profile = event.detail;
    const role = page.split("-")[0];
    if (!profile || profile.role !== role || !auth?.currentUser || !db) {
      showPageError("This page is unavailable for the current account.");
      return;
    }
    loadPage(page, profile, auth.currentUser).catch((error) => {
      console.error(`Could not load ${page}:`, error);
      showPageError(error.message || "The page could not be loaded.");
    });
  }, { once: true });
}

async function loadPage(page, profile, user) {
  const loaders = {
    "customer-bookings": () => loadCustomerBookings(user.uid),
    "customer-booking-details": () => loadCustomerBookingDetails(user.uid),
    "customer-quotations": () => loadCustomerQuotations(user.uid),
    "customer-designs": () => loadCustomerDesigns(user.uid),
    "customer-saved-tailors": () => loadSavedTailors(user.uid),
    "customer-wishlist": () => loadWishlist(user.uid),
    "customer-reviews": () => loadCustomerReviews(user, profile),
    "customer-payments": () => loadCustomerPayments(user.uid),
    "customer-notifications": () => loadNotifications(user.uid),
    "customer-support": () => loadSupportTickets(user, profile),
    "tailor-measurements": () => loadTailorMeasurements(user.uid),
    "tailor-services": () => loadTailorServices(user.uid),
    "tailor-availability": () => loadTailorAvailability(user.uid),
    "tailor-earnings": () => loadTailorEarnings(user.uid),
    "tailor-payments": () => loadTailorEarnings(user.uid),
    "tailor-reviews": () => loadTailorReviews(user.uid),
    "tailor-notifications": () => loadNotifications(user.uid),
    "admin-measurements": loadAdminMeasurements,
    "admin-customers": () => loadAdminAccounts("customer"),
    "admin-tailors": () => loadAdminAccounts("tailor"),
    "admin-designs": loadAdminDesigns,
    "admin-complaints": loadAdminComplaints,
    "admin-payments": loadAdminPayments,
    "admin-reports": loadAdminReports,
    "admin-notifications": loadAdminNotifications,
    "admin-settings": loadAdminSettings,
    "admin-payouts": loadAdminPayouts,
    "admin-payout-details": loadAdminPayoutDetails,
    "tailor-payment-details": () => loadTailorPaymentDetails(user.uid),
    "tailor-payout-details": () => loadTailorPayoutDetails(user.uid),
  };
  const loader = loaders[page];
  if (!loader) throw new Error("This portal page has no data loader.");
  await loader();
}

function content() {
  return document.querySelector("#portalPageContent");
}

function setPageStatus(message, isError = false) {
  const element = document.querySelector("#portal-page-status");
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("error", isError);
  element.hidden = !message;
}

function showPageError(message) {
  setPageStatus(message, true);
  const container = content();
  if (container) container.replaceChildren();
}

function timeValue(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(date)
    : "—";
}

function currency(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? formatCurrency(amount) : "—";
}

function sumAmounts(records, selectAmount, recordType) {
  return records.reduce((sum, record) => {
    const amount = selectAmount(record);
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
      throw new Error(`${recordType} ${record.id || "record"} has no valid numeric amount.`);
    }
    return sum + amount;
  }, 0);
}

function card(title, body, actions = "") {
  return `<article class="portal-page-card"><h2>${escapeHtml(title || "Record")}</h2>${body}${actions ? `<div class="portal-page-actions">${actions}</div>` : ""}</article>`;
}

function empty(message) {
  return `<div class="portal-page-empty">${escapeHtml(message)}</div>`;
}

function statusBadge(value) {
  return `<span class="portal-page-badge">${escapeHtml(value || "unknown")}</span>`;
}

function table(headers, rows) {
  if (!rows.length) return empty("No records found.");
  return `<div class="portal-page-table-wrap"><table class="portal-page-table"><thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

async function queryDocs(name, field, value, sortField = "createdAt") {
  const snapshot = await getDocs(query(collection(db, name), where(field, "==", value)));
  const records = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  if (sortField) {
    records.sort((left, right) => timestampMillis(right[sortField]) - timestampMillis(left[sortField]));
  }
  return records;
}

function timestampMillis(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.getTime() : 0;
}

async function loadCustomerBookings(uid) {
  const container = content();
  let bookings = [];
  container.onclick = async (event) => {
    const detailsButton = event.target.closest("[data-view-customer-booking]");
    if (detailsButton) {
      const booking = bookings.find((entry) => entry.id === detailsButton.dataset.viewCustomerBooking);
      if (!booking) return;
      const [referenceImage, designImage, tailor, fabricTracking] = await Promise.all([
        optionalBookingDetailDocument("bookingImages", booking.referenceDesign?.imageDocumentId, "Reference image"),
        optionalBookingDetailDocument("designImages", booking.selectedDesign?.imageDocumentId, "Selected design preview"),
        optionalBookingDetailDocument("tailors", booking.tailorId, "Tailor profile"),
        loadCustomerFabricTracking(booking, uid),
      ]);
      const dialog = showBookingDetailsDialog(
        container.parentElement,
        booking.id,
        booking.dressType || "Custom garment",
        renderBookingDetails(booking, {
          referenceImage,
          designImage,
          fabricTracking,
          tailor: tailor || { shopName: booking.tailorName },
          extraMarkup: `${quotationPanel(booking, "customer")}
            <section class="booking-detail-section"><h3>Order progress</h3><p>${escapeHtml(booking.stage || "Booking Confirmed")}</p><a class="btn btn-secondary" href="/customer/booking-details.html?id=${encodeURIComponent(booking.id)}">Open tracking page</a></section>`,
        }),
      );
      bindBookingAvatarButtons(dialog, [booking]);
      dialog.querySelectorAll("[data-pay-quotation]").forEach((button) => {
        button.addEventListener("click", () => payQuotationAdvance(button));
      });
      dialog.querySelectorAll("[data-quotation-response]").forEach((button) => {
        button.addEventListener("click", () => respondToQuotation(button));
      });
      return;
    }
    const paymentButton = event.target.closest("[data-pay-quotation]");
    if (paymentButton) {
      await payQuotationAdvance(paymentButton);
      return;
    }
    const responseButton = event.target.closest("[data-quotation-response]");
    if (responseButton) {
      await respondToQuotation(responseButton);
      return;
    }
    const button = event.target.closest("[data-cancel-booking]");
    if (!button || !window.confirm("Cancel this booking request?")) return;
    try {
      await updateBookingAndReleaseAppointment(button.dataset.cancelBooking, "Cancelled");
      button.closest(".portal-page-card")?.remove();
      showToast("Booking cancelled.", "success");
    } catch (error) {
      showToast(error.message || "Booking could not be cancelled.", "error");
    }
  };
  onSnapshot(
    query(collection(db, "bookings"), where("customerId", "==", uid)),
    (snapshot) => {
      bookings = snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((left, right) => timestampMillis(right.createdAt) - timestampMillis(left.createdAt));
      const requests = bookings.filter((booking) => ["Booking Received", "Rejected", "Cancelled"].includes(booking.status));
      const orders = bookings.filter((booking) => !requests.includes(booking));
      const renderGroup = (items) => items.map((booking) => {
        const cancel = booking.status === "Booking Received"
          ? `<button class="btn btn-secondary" type="button" data-cancel-booking="${escapeHtml(booking.id)}">Cancel booking</button>`
          : "";
        return `<article class="portal-page-card booking-card" data-customer-booking data-status="${escapeHtml(booking.status || "")}">
          <div class="booking-card-header"><div><span class="booking-id">${escapeHtml(booking.id)}</span><h3>${escapeHtml(booking.dressType || "Custom garment")}</h3></div>${statusBadge(booking.status)}</div>
          <dl class="booking-details booking-summary-details">
            <div><dt>Customer</dt><dd>${escapeHtml(booking.customerDetails?.fullName || "You")}</dd></div>
            <div><dt>Boutique</dt><dd>${escapeHtml(booking.tailorName || "Assigned tailor")}</dd></div>
            <div><dt>Booking date</dt><dd>${timeValue(booking.createdAt)}</dd></div>
            <div><dt>Delivery date</dt><dd>${escapeHtml(booking.expectedDeliveryDate || "Not set")}</dd></div>
            <div><dt>Order amount</dt><dd>${Number.isFinite(booking.totalAmount) ? currency(booking.totalAmount) : "Not quoted"}</dd></div>
            <div><dt>Payment</dt><dd>${escapeHtml(booking.paymentStatus || "Not due")}</dd></div>
          </dl>
          <div class="booking-card-actions"><button class="btn btn-secondary" type="button" data-view-customer-booking="${escapeHtml(booking.id)}">View details</button>
            <a class="btn btn-secondary" href="/messages.html?bookingId=${encodeURIComponent(booking.id)}">Message tailor</a>${cancel}</div>
        </article>`;
      }).join("");
      container.innerHTML = `<section><h2>Booking requests</h2><div class="portal-page-card-grid">${renderGroup(requests) || empty("No booking requests.")}</div></section><section><h2>Active & past orders</h2><div class="portal-page-card-grid">${renderGroup(orders) || empty("No active or past orders.")}</div></section>`;
      setPageStatus(bookings.length ? `${bookings.length} booking record(s).` : "No bookings yet.");
    },
    (error) => setPageStatus(`Bookings could not be loaded: ${error.message}`, true),
  );
}

async function optionalBookingDetailDocument(collectionName, documentId, label) {
  if (!documentId) return null;
  try {
    const snapshot = await getDoc(doc(db, collectionName, documentId));
    return snapshot.exists() ? snapshot.data() : null;
  } catch (error) {
    console.error(`${label} could not be loaded:`, error);
    showToast(`${label} could not be loaded.`, "error");
    return null;
  }
}

async function loadCustomerFabricTracking(booking, uid) {
  try {
    const snapshot = await getDocs(query(
      collection(db, "fabricTracking"),
      where("bookingId", "==", booking.id),
      where("customerId", "==", uid),
    ));
    return snapshot.docs[0]?.data() || null;
  } catch (error) {
    console.error(`Fabric tracking could not be loaded for booking ${booking.id}:`, error);
    showToast("Fabric tracking details could not be loaded.", "error");
    return null;
  }
}

async function loadCustomerBookingDetails(uid) {
  const bookingId = new URLSearchParams(location.search).get("id");
  const pageContainer = content();
  const container = pageContainer.querySelector("#bookingDetailsContent") || pageContainer;
  const deliverySection = pageContainer.querySelector("#delivery-confirmation-section");
  if (!bookingId) {
    throw new Error("A booking ID is required.");
  }

  const snapshot = await getDoc(doc(db, "bookings", bookingId));
  if (!snapshot.exists()) {
    throw new Error("This booking could not be found.");
  }
  let booking = { id: snapshot.id, ...snapshot.data() };
  if (booking.customerId !== uid) {
    throw new Error("This booking does not belong to your customer account.");
  }
  const [referenceImage, designImage, tailor, fabricTracking] = await Promise.all([
    optionalBookingDetailDocument("bookingImages", booking.referenceDesign?.imageDocumentId, "Reference image"),
    optionalBookingDetailDocument("designImages", booking.selectedDesign?.imageDocumentId, "Selected design preview"),
    optionalBookingDetailDocument("tailors", booking.tailorId, "Tailor profile"),
    loadCustomerFabricTracking(booking, uid),
  ]);
  const normalizeStatus = (value) => String(value || "").trim().toLowerCase().replace(/[\s_-]/g, "");
  const bookingIsDelivered = (record) =>
    [record.deliveryStatus, record.status, record.orderStatus, record.stage]
      .some((value) => normalizeStatus(value) === "delivered");
  let deliveryInitializationError = null;
  const initialAcceptanceStatus = normalizeStatus(
    booking.deliveryAcceptanceStatus ?? booking.acceptanceStatus,
  );
  const hasDeliveryDate = Boolean(parseBookingDate(booking.deliveredAt || booking.deliveryDate));
  const hasAcceptanceDeadline = Boolean(parseBookingDate(
    booking.deliveryAcceptanceDeadline || booking.acceptanceDeadline,
  ));
  if (bookingIsDelivered(booking)
    && (!initialAcceptanceStatus
      || ["notinitialized", "notset", "pending"].includes(initialAcceptanceStatus)
      || !hasDeliveryDate
      || !hasAcceptanceDeadline)) {
    try {
      await deliveryApiRequest(
        `/api/customer/bookings/${encodeURIComponent(bookingId)}/initialize-delivery-acceptance`,
        {},
      );
      const refreshedSnapshot = await getDoc(doc(db, "bookings", bookingId));
      if (refreshedSnapshot.exists() && refreshedSnapshot.data().customerId === uid) {
        booking = { id: refreshedSnapshot.id, ...refreshedSnapshot.data() };
      }
    } catch (error) {
      deliveryInitializationError = error.message || "Delivery confirmation could not be initialized.";
    }
  }

  pageContainer.onclick = async (event) => {
    const paymentButton = event.target.closest("[data-pay-quotation]");
    if (paymentButton) {
      await payQuotationAdvance(paymentButton);
      return;
    }
    const responseButton = event.target.closest("[data-quotation-response]");
    if (responseButton) await respondToQuotation(responseButton);
    const acceptButton = event.target.closest("[data-confirm-delivery]");
    if (acceptButton) {
      if (!window.confirm("Confirm that you have received and inspected this order?")) return;
      try {
        setButtonLoading(acceptButton, true, "Confirming");
        await deliveryApiRequest(`/api/customer/bookings/${encodeURIComponent(bookingId)}/accept-delivery`, {});
        showToast("Delivery confirmed and accepted.", "success");
        await loadCustomerBookingDetails(uid);
      } catch (error) {
        showToast(error.message || "Delivery could not be confirmed.", "error");
      } finally {
        setButtonLoading(acceptButton, false);
      }
      return;
    }
    const disputeButton = event.target.closest("[data-report-delivery]");
    if (disputeButton) {
      const reason = window.prompt("Describe the delivery issue:");
      if (!reason?.trim()) return;
      try {
        await deliveryApiRequest("/api/bookings/delivery/dispute", { bookingId, reason: reason.trim() });
        showToast("Delivery dispute submitted.", "success");
        await loadCustomerBookingDetails(uid);
      } catch (error) {
        showToast(error.message || "Delivery issue could not be submitted.", "error");
      }
    }
  };

  const currentStage = booking.stage || "Booking Confirmed";
  const currentStageIndex = Math.max(0, stages.indexOf(currentStage));
  const progress = stages.map((stage, index) => `
    <li class="${index < currentStageIndex ? "complete" : index === currentStageIndex ? "current" : ""}">
      <span>${index + 1}</span><strong>${escapeHtml(stage)}</strong>
    </li>
  `).join("");
  const rawStatus = [booking.deliveryStatus, booking.status, booking.orderStatus, booking.stage]
    .find((value) => normalizeStatus(value) === "delivered")
    ?? booking.status ?? booking.orderStatus ?? booking.stage ?? "";
  const normalizedStatus = normalizeStatus(rawStatus);
  const acceptanceStatus = booking.deliveryAcceptanceStatus ?? booking.acceptanceStatus ?? "Not initialized";
  const normalizedAcceptanceStatus = normalizeStatus(acceptanceStatus);
  const ownsBooking = booking.customerId === uid;
  const deliveredAt = parseBookingDate(booking.deliveredAt || booking.deliveryDate);
  const storedDeadline = parseBookingDate(
    booking.deliveryAcceptanceDeadline || booking.acceptanceDeadline,
  );
  const deadline = storedDeadline || (deliveredAt ? new Date(deliveredAt.getTime() + 72 * 60 * 60 * 1000) : null);
  const unresolvedDispute = normalizedAcceptanceStatus === "disputed"
    || booking.deliveryDisputeStatus === "open"
    || Boolean(booking.deliveryDisputedAt && booking.deliveryDisputeStatus !== "resolved");
  const canRenderAcceptanceButton =
    bookingIsDelivered(booking)
    && ownsBooking
    && ["awaitingcustomer", "pending"].includes(normalizedAcceptanceStatus)
    && !unresolvedDispute
    && Boolean(deadline && deadline.getTime() > Date.now());
  const isDelivered = bookingIsDelivered(booking);
  console.info("Customer delivery diagnostics", {
    bookingId,
    rawStatus: booking.deliveryStatus ?? booking.status ?? booking.orderStatus ?? booking.stage ?? "",
    normalizedStatus: isDelivered ? "delivered" : normalizedStatus,
    acceptanceStatus,
    authenticatedUid: uid,
    ownsBooking,
    acceptanceButtonRendered: Boolean(deliverySection && canRenderAcceptanceButton),
  });
  const remaining = deadline ? Math.max(0, deadline.getTime() - Date.now()) : null;
  const formatDateTime = (date) => date
    ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(date)
    : "—";
  const formatRemaining = (milliseconds) => {
    if (milliseconds === null) return "—";
    if (milliseconds === 0) return "Confirmation period ended";
    const totalHours = Math.floor(milliseconds / 36e5);
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    const minutes = Math.floor((milliseconds % 36e5) / 60000);
    return [days ? `${days} day(s)` : "", hours ? `${hours} hour(s)` : "", `${minutes} minute(s)`]
      .filter(Boolean)
      .join(" ");
  };

  container.innerHTML = `
    <div class="section-heading">
      <div><span class="eyebrow">Booking ${escapeHtml(booking.id)}</span><h2>${escapeHtml(booking.dressType || "Custom garment")}</h2></div>
      <a class="btn btn-secondary" href="/customer/bookings.html"><i data-lucide="arrow-left"></i>Back to My Bookings</a>
    </div>
    ${renderBookingDetails(booking, {
      referenceImage,
      designImage,
      fabricTracking,
      tailor: tailor || { shopName: booking.tailorName },
      extraMarkup: `<section class="booking-detail-section"><h3>Order progress</h3><p>Current stage: ${escapeHtml(currentStage)}</p><ol class="customer-booking-progress">${progress}</ol><a class="btn btn-secondary" href="/messages.html?bookingId=${encodeURIComponent(booking.id)}">Message tailor</a></section>`,
    })}
    ${quotationPanel(booking, "customer")}
  `;
  bindBookingAvatarButtons(container, [booking]);
  if (deliverySection) {
    deliverySection.hidden = !isDelivered;
    const acceptanceLabels = {
      awaitingcustomer: "Pending",
      pending: "Pending",
      accepted: "Customer confirmed",
      autoaccepted: "Automatically confirmed",
      disputed: "Disputed — awaiting admin review",
      disputerejected: "Dispute reviewed",
      disputeupheld: "Delivery issue upheld — payout on hold",
    };
    pageContainer.querySelector("#delivery-status").textContent = isDelivered ? String(rawStatus) : "—";
    pageContainer.querySelector("#delivery-acceptance-status").textContent =
      acceptanceLabels[normalizedAcceptanceStatus]
      || (booking.deliveryAcceptanceStatus ? String(booking.deliveryAcceptanceStatus).replace(/[_-]/g, " ") : "Not initialized");
    pageContainer.querySelector("#delivery-date").textContent = formatDateTime(deliveredAt);
    pageContainer.querySelector("#delivery-acceptance-deadline").textContent = formatDateTime(deadline);
    pageContainer.querySelector("#delivery-remaining-time").textContent = formatRemaining(remaining);
    const confirmationMessage = pageContainer.querySelector("#delivery-confirmation-message");
    if (normalizedAcceptanceStatus === "accepted" || normalizedAcceptanceStatus === "autoaccepted") {
      confirmationMessage.textContent = "Delivery confirmed. Your order is awaiting admin payment processing.";
    } else if (normalizedAcceptanceStatus === "disputed") {
      confirmationMessage.textContent = "Your delivery issue has been reported and is awaiting admin review.";
    } else if (normalizedAcceptanceStatus === "disputeupheld") {
      confirmationMessage.textContent = "Your delivery issue was upheld by admin review. The payout remains on hold.";
    } else {
      confirmationMessage.textContent = "Your order has been delivered. Please inspect your dress and confirm within 3 days.";
    }
    const acceptButton = pageContainer.querySelector("#confirmDeliveryAcceptanceBtn");
    const disputeButton = pageContainer.querySelector("#reportDeliveryIssueBtn");
    acceptButton.hidden = !canRenderAcceptanceButton;
    disputeButton.hidden = !canRenderAcceptanceButton;
    const initializationNotice = pageContainer.querySelector("#delivery-initialization-notice");
    const usedInitializationTime = booking.deliveryAcceptanceInitializationSource === "initialization_time_used";
    initializationNotice.hidden = !usedInitializationTime;
    initializationNotice.textContent = usedInitializationTime
      ? "The original delivery time was unavailable. Your 72-hour confirmation period starts from this initialization time."
      : "";
    if (window.lucide) window.lucide.createIcons();
  }
  setPageStatus(
    deliveryInitializationError
      ? `Booking ${booking.id} loaded, but delivery confirmation could not be initialized: ${deliveryInitializationError}`
      : `Booking ${booking.id} loaded.`,
    Boolean(deliveryInitializationError),
  );
}

function parseBookingDate(value) {
  if (!value) return null;
  const date = value?.toDate ? value.toDate() : new Date(value);
  return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
}

async function loadCustomerQuotations(uid) {
  const bookings = await queryDocs("bookings", "customerId", uid);
  const quotations = bookings.filter((booking) => booking.quotationStatus);
  const container = content();
  container.onclick = async (event) => {
    const paymentButton = event.target.closest("[data-pay-quotation]");
    if (paymentButton) {
      await payQuotationAdvance(paymentButton);
      return;
    }
    const responseButton = event.target.closest("[data-quotation-response]");
    if (responseButton) await respondToQuotation(responseButton);
  };
  container.innerHTML = `<div class="portal-page-card-grid">${quotations.map((booking) =>
    card(
      `${booking.dressType || "Custom garment"} · ${booking.tailorName || "Tailor"}`,
      `<p>Booking ${escapeHtml(booking.id)} · ${timeValue(booking.createdAt)}</p>${quotationPanel(booking, "customer")}`,
      `<a class="btn btn-secondary" href="/customer/booking-details.html?id=${encodeURIComponent(booking.id)}">View booking details</a>`,
    )
  ).join("") || empty("No quotations have been received yet.")}</div>`;
  setPageStatus(`${quotations.length} quotation record(s).`);
}

async function loadSavedTailors(uid) {
  const container = content();
  const [tailorsSnapshot, saved] = await Promise.all([
    getDocs(query(collection(db, "tailors"), where("verificationStatus", "==", "approved"))),
    queryDocs("savedTailors", "customerId", uid, null),
  ]);
  const approvedTailors = new Map(tailorsSnapshot.docs.map((entry) => [
    entry.id,
    { id: entry.id, ...entry.data() },
  ]));
  let savedEntries = saved;
  const render = () => {
    container.innerHTML = savedEntries.length
      ? `<div class="portal-page-card-grid">${savedEntries.map((entry) => {
        const tailor = approvedTailors.get(entry.tailorId);
        const actions = [
          tailor
            ? `<a class="btn btn-secondary" href="/customer/tailor-details.html?id=${encodeURIComponent(tailor.id)}">View profile</a>`
            : "",
          `<button class="btn btn-secondary" type="button" data-remove-saved-tailor="${escapeHtml(entry.id)}">Remove saved tailor</button>`,
        ].filter(Boolean).join("");
        return card(
          tailor?.shopName || "Saved tailor unavailable",
          tailor
            ? `<p>${escapeHtml(tailor.description || "Tailoring services")}</p><p>${escapeHtml([tailor.city, tailor.state].filter(Boolean).join(", ") || "Location not provided")}</p><p>${escapeHtml((tailor.specializations || []).join?.(", ") || tailor.specializations || "")}</p>`
            : `<p>This tailor profile is no longer available. You can remove the saved entry.</p>`,
          actions,
        );
      }).join("")}</div>`
      : favouriteEmptyState(
        "No saved tailors yet. Explore tailors and save your favourites.",
        "/find-tailors.html",
        "Find tailors",
      );
    setPageStatus(`${savedEntries.length} saved tailor(s).`);
    if (window.lucide) window.lucide.createIcons();
  };
  container.onclick = async (event) => {
    const removeButton = event.target.closest("[data-remove-saved-tailor]");
    if (!removeButton || removeButton.disabled) return;
    removeButton.disabled = true;
    try {
      await deleteDoc(doc(db, "savedTailors", removeButton.dataset.removeSavedTailor));
      savedEntries = savedEntries.filter((entry) => entry.id !== removeButton.dataset.removeSavedTailor);
      render();
      showToast("Tailor removed.", "success");
    } catch (error) {
      console.error("Saved tailor could not be removed:", error);
      removeButton.disabled = false;
      showToast(error.message || "Saved tailor could not be updated.", "error");
    }
  };
  render();
}

async function loadWishlist(uid) {
  const container = content();
  let favourites = await queryDocs("favourites", "customerId", uid, null);
  const designSnapshot = favourites.length
    ? await getDocs(query(collection(db, "designs"), where("public", "==", true)))
    : null;
  const designs = new Map((designSnapshot?.docs || []).map((entry) => [
    entry.id,
    { id: entry.id, ...entry.data() },
  ]));
  const render = () => {
    container.innerHTML = favourites.length
      ? `<div class="portal-page-card-grid">${favourites.map((favourite) => {
        const design = designs.get(favourite.designId);
        return card(
          design?.title || "Saved design unavailable",
          design
            ? `<p>${escapeHtml(design.category || "Uncategorised")} · ${currency(design.startingPrice)}</p><p>${escapeHtml(design.description || "")}</p>`
            : `<p>This design is no longer public. You can remove the saved entry.</p>`,
          `${design ? `<a class="btn btn-secondary" href="/design-gallery.html?designId=${encodeURIComponent(design.id)}">View design</a>` : ""}<button class="wishlist-heart" data-remove-saved-design="${escapeHtml(favourite.id)}" type="button" aria-label="Remove ${escapeHtml(design?.title || "saved design")} from wishlist" aria-pressed="true" title="Remove from wishlist">♥</button>`,
        );
      }).join("")}</div>`
      : favouriteEmptyState(
        "No saved designs yet. Explore the design gallery and save your favourites.",
        "/design-gallery.html",
        "Design gallery",
      );
    setPageStatus(`${favourites.length} saved design(s).`);
    if (window.lucide) window.lucide.createIcons();
  };
  container.onclick = async (event) => {
    const button = event.target.closest("[data-remove-saved-design]");
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      await deleteDoc(doc(db, "favourites", button.dataset.removeSavedDesign));
      favourites = favourites.filter((entry) => entry.id !== button.dataset.removeSavedDesign);
      render();
      showToast("Design removed from wishlist.", "success");
    } catch (error) {
      console.error("Saved design could not be removed:", error);
      button.disabled = false;
      showToast(error.message || "Wishlist could not be updated.", "error");
    }
  };
  render();
}

async function loadCustomerDesigns(uid) {
  const container = content();
  const [designSnapshot, favourites] = await Promise.all([
    getDocs(query(collection(db, "designs"), where("public", "==", true))),
    queryDocs("favourites", "customerId", uid, null),
  ]);
  const favouriteByDesignId = new Map(favourites.map((entry) => [entry.designId, entry]));
  const designs = designSnapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  let favouriteCount = favourites.length;
  const render = () => {
    container.innerHTML = `<div class="portal-page-card-grid">${designs.map((design) => {
      const favourite = favouriteByDesignId.get(design.id);
      return card(
        design.title || "Design",
        `<p>${escapeHtml(design.category || "Uncategorised")} · ${currency(design.startingPrice)}</p><p>${escapeHtml(design.description || "")}</p>`,
        `<a class="btn btn-secondary" href="/design-gallery.html?designId=${encodeURIComponent(design.id)}">View design</a><button class="btn ${favourite ? "btn-secondary" : "btn-primary"}" data-toggle-customer-design="${escapeHtml(design.id)}" data-tailor-id="${escapeHtml(design.tailorId || "")}" data-saved="${Boolean(favourite)}" type="button">${favourite ? "Remove from wishlist" : "Save design"}</button>`,
      );
    }).join("") || empty("No public designs are available.")}</div>`;
    setPageStatus(`${favouriteCount} saved design(s).`);
    if (window.lucide) window.lucide.createIcons();
  };
  container.onclick = async (event) => {
    const button = event.target.closest("[data-toggle-customer-design]");
    if (!button || button.disabled) return;
    button.disabled = true;
    const designId = button.dataset.toggleCustomerDesign;
    const favouriteRef = doc(db, "favourites", `${uid}_${designId}`);
    try {
      if (button.dataset.saved === "true") {
        await deleteDoc(favouriteRef);
        favouriteByDesignId.delete(designId);
        favouriteCount = Math.max(0, favouriteCount - 1);
      } else {
        const favourite = {
          id: `${uid}_${designId}`,
          customerId: uid,
          designId,
          tailorId: button.dataset.tailorId,
        };
        await setDoc(doc(db, "favourites", favourite.id), {
          ...favourite,
          createdAt: serverTimestamp(),
        });
        favouriteByDesignId.set(designId, favourite);
        favouriteCount++;
      }
      showToast(button.dataset.saved === "true" ? "Design removed from wishlist." : "Design added to wishlist.", "success");
      render();
    } catch (error) {
      button.disabled = false;
      showToast(error.message || "Wishlist could not be updated.", "error");
    }
  };
  render();
}

function favouriteEmptyState(message, href, label) {
  return `<div class="portal-page-empty"><p>${escapeHtml(message)}</p><a class="btn btn-primary" href="${escapeHtml(href)}">${escapeHtml(label)}</a></div>`;
}

async function loadCustomerReviews(user, profile) {
  const container = content();
  const [bookings, reviews] = await Promise.all([
    queryDocs("bookings", "customerId", user.uid),
    queryDocs("reviews", "customerId", user.uid),
  ]);
  const reviewByBooking = new Map(reviews.map((review) => [review.bookingId, review]));
  const eligible = bookings.filter((booking) =>
    ["Completed", "Delivered"].includes(booking.status) && !reviewByBooking.has(booking.id));
  container.innerHTML = `
    <form class="portal-page-form" id="customerReviewForm">
      <h2>Leave a review</h2>
      <label>Completed order<select name="bookingId" required><option value="">Select an order</option>${eligible.map((booking) => `<option value="${escapeHtml(booking.id)}">${escapeHtml(booking.dressType || "Order")} — ${escapeHtml(booking.tailorName || "Tailor")}</option>`).join("")}</select></label>
      <label>Rating<select name="rating" required><option value="">Choose rating</option><option value="5">5 — Excellent</option><option value="4">4 — Good</option><option value="3">3 — Okay</option><option value="2">2 — Poor</option><option value="1">1 — Very poor</option></select></label>
      <label>Feedback<textarea name="text" maxlength="1000" required></textarea></label>
      <button class="btn btn-primary" type="submit" ${eligible.length ? "" : "disabled"}>Submit review</button>
    </form>
    <h2>Your reviews</h2><div class="portal-page-card-grid">${reviews.map((review) => card(`${review.rating}/5 — ${review.tailorName || "Tailor"}`, `<p>${escapeHtml(review.text || "")}</p><small>${timeValue(review.createdAt)}</small>`)).join("") || empty("You have not submitted any reviews.")}</div>`;
  container.querySelector("#customerReviewForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const booking = eligible.find((entry) => entry.id === form.elements.bookingId.value);
    if (!booking) return showToast("Select a completed order.", "error");
    const button = form.querySelector("[type=submit]");
    setButtonLoading(button, true, "Submitting");
    try {
      const reviewId = `${user.uid}_${booking.id}`;
      await setDoc(doc(db, "reviews", reviewId), {
        customerId: user.uid,
        customerName: profile.fullName || "Customer",
        tailorId: booking.tailorId,
        tailorName: booking.tailorName || "",
        bookingId: booking.id,
        rating: Number(form.elements.rating.value),
        text: form.elements.text.value.trim(),
        createdAt: serverTimestamp(),
      });
      showToast("Review submitted.", "success");
      await loadCustomerReviews(user, profile);
    } catch (error) {
      showToast(error.message || "Review could not be submitted.", "error");
    } finally {
      if (button.isConnected) setButtonLoading(button, false);
    }
  });
  setPageStatus(`${reviews.length} review(s) submitted.`);
}

async function loadCustomerPayments(uid) {
  const [payments, bookings] = await Promise.all([
    queryDocs("payments", "customerId", uid),
    queryDocs("bookings", "customerId", uid),
  ]);
  const payableBookings = bookings.filter((booking) => booking.quotationStatus);
  const paymentRows = payableBookings.map((booking) => {
    const details = tailorPaymentDetails(
      booking,
      latestTailorPaymentAttempt(payments, booking.id),
    );
    return [
      escapeHtml(booking.id),
      escapeHtml(booking.tailorName || "Tailor"),
      details.totalAmount === null ? "—" : currency(details.totalAmount),
      currency(details.advanceAmountReceived),
      currency(details.paidAmount),
      details.remainingAmount === null ? "—" : currency(details.remainingAmount),
      statusBadge(details.paymentStatus),
      details.paymentDate ? timeValue(details.paymentDate) : "—",
      escapeHtml(details.transactionId || "—"),
    ];
  });
  content().innerHTML = `
    <h2>Advance and balance status</h2>
    ${table(["Booking", "Tailor", "Total quotation", "Advance received", "Paid so far", "Remaining balance", "Payment status", "Payment date", "Transaction"], paymentRows)}
    <h2>Payment history</h2>
    ${table(
      ["Transaction", "Booking", "Amount", "Status", "Date"],
      payments.map((payment) => [
        escapeHtml(payment.transactionId || payment.id),
        escapeHtml(payment.bookingId || "—"),
        currency(payment.amount),
        statusBadge(payment.status),
        timeValue(payment.createdAt),
      ]),
    )}
  `;
  setPageStatus(payments.length ? `${payments.length} payment record(s).` : "No payment records have been recorded.");
}

async function loadNotifications(uid) {
  if (auth.currentUser?.uid !== uid) {
    throw new Error("Your signed-in account could not be verified.");
  }
  const container = content();
  const role = document.body.dataset.portalPage.split("-")[0];
  container.innerHTML = notificationFeedMarkup(role, uid);
  bindNotificationFeed(container, container.querySelector("[data-notification-feed]"), role);
  setPageStatus("Loading notifications...");
}

async function loadSupportTickets(user, profile) {
  const tickets = await queryDocs("supportTickets", "userId", user.uid);
  const container = content();
  container.innerHTML = `<form class="portal-page-form" id="supportTicketForm"><h2>Submit a request</h2><label>Category<select name="category" required><option value="">Choose category</option><option>Booking</option><option>Payment</option><option>Account</option><option>Complaint</option><option>Other</option></select></label><label>Subject<input name="subject" maxlength="120" required></label><label>Details<textarea name="description" maxlength="2000" required></textarea></label><button class="btn btn-primary" type="submit">Submit request</button></form><h2>Your requests</h2><div class="portal-page-card-grid">${tickets.map((ticket) => card(ticket.subject || "Support request",
    `<p>${escapeHtml(ticket.description || "")}</p><p>Status: ${statusBadge(ticket.status)}</p><p>Response: ${escapeHtml(ticket.resolution || "No response yet")}</p><small>${timeValue(ticket.createdAt)}</small>`)).join("") || empty("No support requests yet.")}</div>`;
  container.querySelector("#supportTicketForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("[type=submit]");
    setButtonLoading(button, true, "Submitting");
    try {
      await addDoc(collection(db, "supportTickets"), {
        userId: user.uid,
        userRole: profile.role,
        category: form.elements.category.value,
        subject: form.elements.subject.value.trim(),
        description: form.elements.description.value.trim(),
        status: "open",
        resolution: "",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      showToast("Support request submitted.", "success");
      await loadSupportTickets(user, profile);
    } catch (error) {
      showToast(error.message || "Support request could not be submitted.", "error");
    } finally {
      if (button.isConnected) setButtonLoading(button, false);
    }
  });
  setPageStatus(`${tickets.length} request(s).`);
}

async function loadTailorMeasurements(uid) {
  const bookings = await queryDocs("bookings", "tailorId", uid);
  const records = bookings.filter((booking) => booking.measurementSnapshot);
  content().innerHTML = `<div class="portal-page-card-grid">${records.map((booking) => {
    const snapshot = booking.measurementSnapshot || {};
    const values = snapshot.measurements && typeof snapshot.measurements === "object"
      ? Object.entries(snapshot.measurements).map(([name, value]) => `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)} ${escapeHtml(snapshot.measurementUnit || "")}</dd></div>`).join("")
      : "";
    return card(`${booking.dressType || "Booking"} · ${booking.customerName || "Customer"}`,
      `<p>Booking ${escapeHtml(booking.id)} · ${statusBadge(booking.status)}</p><p>Profile: ${escapeHtml(snapshot.profileName || "Booking snapshot")}</p><dl>${values || "<div><dt>Measurements</dt><dd>Not provided</dd></div>"}</dl><p class="portal-page-note">This snapshot is fixed to the booking and does not expose the customer's editable profile.</p>`);
  }).join("") || empty("No assigned bookings contain measurement snapshots.")}</div>`;
  setPageStatus(`${records.length} authorized measurement snapshot(s).`);
}

async function loadTailorServices(uid) {
  const services = await queryDocs("services", "tailorId", uid);
  const container = content();
  container.innerHTML = `<form class="portal-page-form" id="serviceForm"><h2 id="serviceFormTitle">Add a service</h2><input name="serviceId" type="hidden"><label>Service name<input name="name" maxlength="100" required></label><label>Description<textarea name="description" maxlength="800"></textarea></label><div class="form-grid"><label>Category<input name="category" maxlength="80"></label><label>Price (INR)<input name="price" type="number" min="0" step="0.01" required></label></div><label><span><input name="active" type="checkbox" checked> Available for booking</span></label><button class="btn btn-primary" type="submit">Save service</button><button class="btn btn-secondary" type="button" id="cancelServiceEdit" hidden>Cancel edit</button></form><div class="portal-page-card-grid" id="serviceList">${renderServiceCards(services)}</div>`;
  const form = container.querySelector("#serviceForm");
  const reset = () => { form.reset();form.elements.serviceId.value = "";container.querySelector("#serviceFormTitle").textContent = "Add a service";container.querySelector("#cancelServiceEdit").hidden = true; };
  container.querySelector("#cancelServiceEdit").addEventListener("click", reset);
  container.querySelector("#serviceList").addEventListener("click", async (event) => {
    const edit = event.target.closest("[data-edit-service]");
    const toggle = event.target.closest("[data-toggle-service]");
    const remove = event.target.closest("[data-delete-service]");
    if (edit) {
      const entry = services.find((service) => service.id === edit.dataset.editService);
      if (!entry) return;
      form.elements.serviceId.value = entry.id;
      form.elements.name.value = entry.name || "";
      form.elements.description.value = entry.description || "";
      form.elements.category.value = entry.category || "";
      form.elements.price.value = entry.price ?? "";
      form.elements.active.checked = entry.active === true;
      container.querySelector("#serviceFormTitle").textContent = "Edit service";
      container.querySelector("#cancelServiceEdit").hidden = false;
      form.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    try {
      if (toggle) {
        const entry = services.find((service) => service.id === toggle.dataset.toggleService);
        await updateDoc(doc(db, "services", entry.id), { active: !entry.active, updatedAt: serverTimestamp() });
      } else if (remove && window.confirm("Delete this service?")) {
        await deleteDoc(doc(db, "services", remove.dataset.deleteService));
      } else return;
      await loadTailorServices(uid);
    } catch (error) {
      showToast(error.message || "Service could not be updated.", "error");
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type=submit]");
    setButtonLoading(button, true, "Saving");
    const serviceId = form.elements.serviceId.value;
    const payload = {
      tailorId: uid,
      name: form.elements.name.value.trim(),
      description: form.elements.description.value.trim(),
      category: form.elements.category.value.trim(),
      price: Number(form.elements.price.value),
      active: form.elements.active.checked,
      updatedAt: serverTimestamp(),
    };
    try {
      if (serviceId) await updateDoc(doc(db, "services", serviceId), payload);
      else await setDoc(doc(collection(db, "services")), { ...payload, createdAt: serverTimestamp() });
      showToast("Service saved.", "success");
      await loadTailorServices(uid);
    } catch (error) {
      showToast(error.message || "Service could not be saved.", "error");
    } finally {
      if (button.isConnected) setButtonLoading(button, false);
    }
  });
  setPageStatus(`${services.length} service(s).`);
}

function renderServiceCards(services) {
  return services.map((service) => card(service.name,
    `<p>${escapeHtml(service.description || "No description")}</p><p>${escapeHtml(service.category || "Uncategorised")} · ${currency(service.price)}</p><p>${statusBadge(service.active ? "active" : "inactive")}</p>`,
    `<button class="btn btn-secondary" data-edit-service="${escapeHtml(service.id)}" type="button">Edit</button><button class="btn btn-secondary" data-toggle-service="${escapeHtml(service.id)}" type="button">${service.active ? "Disable" : "Enable"}</button><button class="btn btn-secondary" data-delete-service="${escapeHtml(service.id)}" type="button">Delete</button>`)).join("") || empty("No services yet. Add your first service above.");
}

async function loadTailorAvailability(uid) {
  const ref = doc(db, "tailorAvailability", uid);
  const snapshot = await getDoc(ref);
  const saved = snapshot.exists() ? snapshot.data() : {};
  const weekly = saved.weeklySchedule && typeof saved.weeklySchedule === "object"
    ? saved.weeklySchedule
    : {};
  const schedule = {};
  weekdays.forEach((day) => {
    const legacyEnabled = Array.isArray(saved.workingDays) ? saved.workingDays.includes(day) : false;
    const legacyStart = saved.startTime || "09:00";
    const legacyEnd = saved.endTime || "17:00";
    const daySaved = weekly[day] && typeof weekly[day] === "object" ? weekly[day] : {};
    schedule[day] = {
      enabled: typeof daySaved.enabled === "boolean" ? daySaved.enabled : legacyEnabled,
      startTime: daySaved.startTime || (legacyEnabled ? legacyStart : "09:00"),
      endTime: daySaved.endTime || (legacyEnabled ? legacyEnd : "17:00"),
      breakStart: daySaved.breakStart || "",
      breakEnd: daySaved.breakEnd || "",
    };
  });
  if (!Object.keys(weekly).length && snapshot.exists() && !saved.workingDays) {
    weekdays.forEach((day) => { schedule[day].enabled = false; });
  }

  const deliverySettings = saved.deliverySettings && typeof saved.deliverySettings === "object"
    ? saved.deliverySettings
    : {};
  const appointmentSettings = saved.appointmentSettings && typeof saved.appointmentSettings === "object"
    ? saved.appointmentSettings
    : {};
  let calendarDate = new Date();
  calendarDate.setHours(12, 0, 0, 0);
  let selectedDate = calendarDate;
  let unavailableEntries = {};
  (Array.isArray(saved.unavailableDates) ? saved.unavailableDates : []).forEach((entry) => {
    if (typeof entry === "string") unavailableEntries[entry] = { reason: "Unavailable" };
    else if (entry && typeof entry.date === "string") unavailableEntries[entry.date] = entry;
  });

  const [bookingSnapshot, appointmentSnapshot] = await Promise.all([
    getDocs(query(collection(db, "bookings"), where("tailorId", "==", uid))),
    getDocs(query(collection(db, "tailorAppointments"), where("tailorId", "==", uid))),
  ]);
  const bookings = bookingSnapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const appointments = appointmentSnapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));

  const localDateValue = (date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };
  const parseLocalDate = (value) => new Date(`${value}T12:00:00`);
  const minutes = (time) => {
    const [hours, mins] = time.split(":").map(Number);
    return hours * 60 + mins;
  };
  const activeBookingStatuses = new Set(["Completed", "Delivered", "Cancelled", "Rejected"]);
  const isActiveBooking = (booking) => !activeBookingStatuses.has(booking.status);
  const countDeliveryBookings = (dateValue) => bookings.filter((booking) =>
    (booking.expectedDeliveryDate === dateValue || booking.deliveryDate === dateValue)
    && isActiveBooking(booking)
  ).length;
  const readSchedule = () => Object.fromEntries(weekdays.map((day) => [
    day,
    {
      enabled: form.elements[`enabled_${day}`].checked,
      startTime: form.elements[`${day}_start`].value,
      endTime: form.elements[`${day}_end`].value,
      breakStart: form.elements[`${day}_breakStart`].value,
      breakEnd: form.elements[`${day}_breakEnd`].value,
    },
  ]));

  content().innerHTML = `
    <form id="availabilityForm" class="smart-calendar availability-dashboard">
      <article class="portal-page-card availability-schedule-card">
        <div class="availability-card-heading">
          <div><span class="eyebrow">Weekly working schedule</span><h2>Set hours by weekday</h2><p>Choose working days, opening and closing times, and optional breaks.</p></div>
          <span class="availability-today"><span>Today</span><strong>${escapeHtml(new Date().toLocaleDateString(undefined, { weekday:"short", day:"numeric", month:"short" }))}</strong></span>
        </div>
        <div class="weekly-schedule-head" aria-hidden="true"><span>Day</span><span>Opening</span><span>Closing</span><span>Break starts</span><span>Break ends</span></div>
        <div>${weekdays.map((day) => `
          <div class="weekly-schedule-row">
            <label class="day-toggle">
              <input class="sewing-toggle-input" type="checkbox" role="switch" name="enabled_${day}" aria-label="${day} working day" ${schedule[day].enabled ? "checked" : ""}>
              <span class="sewing-toggle-track" aria-hidden="true"><span class="sewing-toggle-thumb"></span></span>
              <span class="day-toggle-label">${day}</span>
            </label>
            <label class="schedule-time-label"><span>Opening</span><input type="time" name="${day}_start" value="${escapeHtml(schedule[day].startTime)}"></label>
            <label class="schedule-time-label"><span>Closing</span><input type="time" name="${day}_end" value="${escapeHtml(schedule[day].endTime)}"></label>
            <label class="schedule-time-label"><span>Break starts</span><input type="time" name="${day}_breakStart" value="${escapeHtml(schedule[day].breakStart)}"></label>
            <label class="schedule-time-label"><span>Break ends</span><input type="time" name="${day}_breakEnd" value="${escapeHtml(schedule[day].breakEnd)}"></label>
          </div>`).join("")}</div>
        <div class="availability-copy-row"><label>Copy hours from
          <select id="copyScheduleSource">${weekdays.map((day) => `<option>${day}</option>`).join("")}</select>
        </label><label>Copy to
          <select id="copyScheduleTarget">${weekdays.map((day) => `<option>${day}</option>`).join("")}</select>
        </label><button class="btn btn-secondary" id="copyScheduleButton" type="button">Copy schedule</button></div>
      </article>

      <div class="availability-two-column">
        <article class="portal-page-card availability-calendar-card">
          <div class="availability-section-heading"><div><span class="eyebrow">Monthly overview</span><h2>Availability calendar</h2></div>
          <div class="availability-date-heading">
            <button class="icon-btn" id="calendarPrev" type="button" aria-label="Previous month">‹</button>
            <h3 id="calendarMonth"></h3>
            <button class="icon-btn" id="calendarNext" type="button" aria-label="Next month">›</button>
          </div></div>
          <div id="monthlyCalendar"></div>
          <div class="availability-legend">
            <span><i class="legend-dot"></i>Available</span><span><i class="legend-dot closed"></i>Weekly closed</span>
            <span><i class="legend-dot leave"></i>Holiday / leave</span><span><i class="legend-dot booked"></i>Fully booked</span>
            <span><i class="legend-dot appointment"></i>Appointments</span>
          </div>
        </article>
        <article class="portal-page-card selected-date-panel">
          <span class="eyebrow">Selected date</span><h2 id="selectedDateHeading"></h2>
          <div id="selectedDateDetails"></div>
          <label>Leave reason<input id="leaveReason" maxlength="120" value="${escapeHtml(unavailableEntries[localDateValue(selectedDate)]?.reason || "")}" placeholder="Holiday, travel, medical leave..."></label>
          <button class="btn btn-secondary" id="toggleDateButton" type="button">Block date</button>
        </article>
      </div>

      <div class="availability-two-column">
        <article class="portal-page-card availability-setting-card">
          <span class="eyebrow">Order workload</span><h2>Delivery availability</h2>
          <p>Limit how many active orders can share a delivery date.</p>
          <label>Maximum new orders per delivery date
            <input type="number" id="maxDeliveryOrders" min="1" max="100" value="${escapeHtml(String(deliverySettings.maxOrdersPerDate ?? 5))}">
          </label>
          <p class="portal-page-note">Delivery dates and capacity are independent of visits.</p>
        </article>
        <article class="portal-page-card availability-setting-card">
          <span class="eyebrow">Boutique visits</span><h2>Appointment availability</h2>
          <p>Offer visit times based on the weekday hours and breaks above.</p>
          <label>Appointment duration
            <select id="appointmentDuration">${[15,30,45,60].map((value) => `<option value="${value}" ${Number(appointmentSettings.durationMinutes || 30) === value ? "selected" : ""}>${value} minutes</option>`).join("")}</select>
          </label>
        </article>
      </div>

      <article class="portal-page-card availability-bookings-card">
        <div class="availability-section-heading"><div><span class="eyebrow">Daily workload</span><h2>Existing booking overview</h2></div></div>
        <div id="bookingOverview"></div>
      </article>
      <div class="availability-toolbar"><button class="btn btn-primary" type="submit">Save Changes</button></div>
    </form>`;

  const form = content().querySelector("#availabilityForm");
  const renderCalendar = () => {
    const currentSchedule = readSchedule();
    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    content().querySelector("#calendarMonth").textContent = calendarDate.toLocaleDateString(undefined, { month:"long", year:"numeric" });
    const first = new Date(year, month, 1, 12);
    const gridStart = new Date(first);
    gridStart.setDate(1 - first.getDay());
    let html = `<div class="availability-grid">${["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map((day) => `<div class="availability-weekday">${day}</div>`).join("")}`;
    for (let index = 0; index < 42; index++) {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + index);
      const dateValue = localDateValue(date);
      const dayName = weekdays[(date.getDay() + 6) % 7];
      const isLeave = Boolean(unavailableEntries[dateValue]);
      const isClosed = !currentSchedule[dayName]?.enabled;
      const blocked = isLeave || isClosed;
      const deliveryCount = countDeliveryBookings(dateValue);
      const maxOrders = Number(form.elements.maxDeliveryOrders?.value || deliverySettings.maxOrdersPerDate || 5);
      const remaining = Math.max(0, maxOrders - deliveryCount);
      const appointmentCount = appointments.filter((entry) =>
        entry.appointmentDate === dateValue && String(entry.status).toLowerCase() === "reserved"
      ).length;
      let status = isLeave ? "Holiday / leave" : isClosed ? "Closed" : remaining === 0 ? "Fully booked" : remaining < maxOrders ? `${remaining} delivery slots left` : "Available";
      if (!blocked && appointmentCount) status += ` · ${appointmentCount} appt`;
      const statusClass = isLeave ? "is-leave" : isClosed ? "is-closed" : remaining === 0 ? "is-fully-booked" : "is-available";
      html += `<button type="button" class="availability-day ${date.getMonth() !== month ? "is-outside" : ""} ${dateValue === localDateValue(selectedDate) ? "is-selected" : ""} ${statusClass}" data-calendar-date="${dateValue}" aria-label="${dateValue}: ${escapeHtml(status)}"><span class="availability-day-number">${date.getDate()}</span><span class="availability-day-status">${escapeHtml(status)}</span></button>`;
    }
    html += "</div>";
    content().querySelector("#monthlyCalendar").innerHTML = html;
  };
  const renderSelectedDate = () => {
    const currentSchedule = readSchedule();
    const dateValue = localDateValue(selectedDate);
    const dayName = weekdays[(selectedDate.getDay() + 6) % 7];
    content().querySelector("#selectedDateHeading").textContent = selectedDate.toLocaleDateString(undefined, { weekday:"long", day:"numeric", month:"long", year:"numeric" });
    const count = countDeliveryBookings(dateValue);
    const maxOrders = Number(form.elements.maxDeliveryOrders?.value || deliverySettings.maxOrdersPerDate || 5);
    const dateAppointments = appointments.filter((entry) =>
      entry.appointmentDate === dateValue && String(entry.status).toLowerCase() === "reserved"
    );
    const dateBookings = bookings.filter((booking) => (booking.expectedDeliveryDate === dateValue || booking.deliveryDate === dateValue) && isActiveBooking(booking));
    content().querySelector("#selectedDateDetails").innerHTML = `
      <p>Delivery capacity: <strong>${Math.max(0, maxOrders - count)} remaining</strong> (${count}/${maxOrders})</p>
      <p>Appointments: <strong>${dateAppointments.length} reserved</strong></p>
      <p>Bookings on this date: <strong>${dateBookings.length}</strong></p>`;
    const blocked = Boolean(unavailableEntries[dateValue]) || !currentSchedule[dayName]?.enabled;
    content().querySelector("#toggleDateButton").textContent = unavailableEntries[dateValue] ? "Unblock date" : blocked && !currentSchedule[dayName]?.enabled ? "Add leave for date" : "Block date";
    content().querySelector("#leaveReason").value = unavailableEntries[dateValue]?.reason || "";
  };
  const renderBookings = () => {
    const dateValue = localDateValue(selectedDate);
    const rows = bookings.filter((booking) => (booking.expectedDeliveryDate === dateValue || booking.deliveryDate === dateValue));
    content().querySelector("#bookingOverview").innerHTML = rows.length
      ? rows.map((booking) => `<div class="booking-overview-item"><span>${escapeHtml(booking.dressType || "Booking")} · ${escapeHtml(booking.customerDetails?.fullName || "Customer")}</span><strong>${escapeHtml(booking.status || "Active")}</strong></div>`).join("")
      : `<p class="portal-page-empty">No bookings on ${escapeHtml(dateValue)}.</p>`;
  };
  renderCalendar();
  renderSelectedDate();
  renderBookings();

  content().querySelector("#copyScheduleButton").addEventListener("click", () => {
    const source = content().querySelector("#copyScheduleSource").value;
    const target = content().querySelector("#copyScheduleTarget").value;
    ["start","end","breakStart","breakEnd"].forEach((field) => {
      const sourceName = `${source}_${field}`;
      const targetName = `${target}_${field}`;
      form.elements[targetName].value = form.elements[sourceName].value;
    });
    form.elements[`enabled_${target}`].checked = form.elements[`enabled_${source}`].checked;
    renderCalendar();
    renderSelectedDate();
    showToast(`Copied ${source} hours to ${target}.`, "success");
  });
  content().querySelector("#calendarPrev").addEventListener("click", () => { calendarDate = new Date(calendarDate.getFullYear(), calendarDate.getMonth() - 1, 1, 12); renderCalendar(); });
  content().querySelector("#calendarNext").addEventListener("click", () => { calendarDate = new Date(calendarDate.getFullYear(), calendarDate.getMonth() + 1, 1, 12); renderCalendar(); });
  content().querySelector("#monthlyCalendar").addEventListener("click", (event) => {
    const button = event.target.closest("[data-calendar-date]");
    if (!button) return;
    selectedDate = parseLocalDate(button.dataset.calendarDate);
    if (selectedDate.getMonth() !== calendarDate.getMonth()
      || selectedDate.getFullYear() !== calendarDate.getFullYear()) {
      calendarDate = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1, 12);
    }
    renderCalendar();
    renderSelectedDate();
    renderBookings();
  });
  content().querySelector("#toggleDateButton").addEventListener("click", () => {
    const dateValue = localDateValue(selectedDate);
    if (unavailableEntries[dateValue]) {
      if (!window.confirm(`Unblock ${dateValue}?`)) return;
      delete unavailableEntries[dateValue];
      showToast("Date unblocked.", "success");
    } else {
      if (!window.confirm(`Block ${dateValue}?`)) return;
      unavailableEntries[dateValue] = { date: dateValue, reason: content().querySelector("#leaveReason").value.trim() || "Unavailable", type:"leave" };
      showToast("Date blocked.", "success");
    }
    renderCalendar();
    renderSelectedDate();
  });
  content().querySelector("#leaveReason").addEventListener("input", (event) => {
    const dateValue = localDateValue(selectedDate);
    if (unavailableEntries[dateValue]) {
      unavailableEntries[dateValue].reason = event.target.value.trim().slice(0, 120);
    }
  });
  form.elements.maxDeliveryOrders.addEventListener("input", () => { renderCalendar(); renderSelectedDate(); });
  form.addEventListener("input", (event) => {
    if (event.target.matches('input[type="time"], input[type="checkbox"]')) {
      renderCalendar();
      renderSelectedDate();
    }
  });
  form.addEventListener("change", (event) => {
    if (event.target.matches('input[type="time"], input[type="checkbox"]')) {
      renderCalendar();
      renderSelectedDate();
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type=submit]");
    const weeklySchedule = {};
    const workingDays = [];
    for (const day of weekdays) {
      const enabled = form.elements[`enabled_${day}`].checked;
      const startTime = form.elements[`${day}_start`].value;
      const endTime = form.elements[`${day}_end`].value;
      const breakStart = form.elements[`${day}_breakStart`].value;
      const breakEnd = form.elements[`${day}_breakEnd`].value;
      if (enabled) {
        if (!startTime || !endTime || minutes(endTime) <= minutes(startTime)) return showToast(`${day}: closing time must be after opening time.`, "error");
        if (Boolean(breakStart) !== Boolean(breakEnd)) return showToast(`${day}: enter both break times or leave both blank.`, "error");
        if (breakStart && minutes(breakEnd) <= minutes(breakStart)) return showToast(`${day}: break end must be after break start.`, "error");
        if (breakStart && (minutes(breakStart) < minutes(startTime) || minutes(breakEnd) > minutes(endTime))) return showToast(`${day}: break must fall within working hours.`, "error");
        workingDays.push(day);
      }
      weeklySchedule[day] = { enabled, startTime, endTime, breakStart, breakEnd };
    }
    const maxOrders = Number(form.elements.maxDeliveryOrders.value);
    const durationMinutes = Number(form.elements.appointmentDuration.value);
    if (!Number.isInteger(maxOrders) || maxOrders < 1 || maxOrders > 100) return showToast("Maximum delivery orders must be between 1 and 100.", "error");
    if (![15, 30, 45, 60].includes(durationMinutes)) return showToast("Choose a valid appointment duration.", "error");
    const unavailableDates = Object.entries(unavailableEntries).map(([date, entry]) => ({
      date,
      reason: String(entry.reason || "Unavailable").slice(0,120),
      type: entry.type || "leave",
    }));
    setButtonLoading(button, true, "Saving");
    try {
      await setDoc(ref, {
        tailorId: uid,
        workingDays,
        startTime: weeklySchedule.Monday?.enabled ? weeklySchedule.Monday.startTime : (saved.startTime || "09:00"),
        endTime: weeklySchedule.Monday?.enabled ? weeklySchedule.Monday.endTime : (saved.endTime || "17:00"),
        unavailableDates,
        weeklySchedule,
        deliverySettings: { maxOrdersPerDate: maxOrders },
        appointmentSettings: { durationMinutes },
        updatedAt: serverTimestamp(),
        ...(snapshot.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      showToast("Availability saved.", "success");
      setPageStatus("Availability saved.");
    } catch (error) {
      showToast(error.message || "Availability could not be saved.", "error");
    } finally {
      setButtonLoading(button, false);
    }
  });
  setPageStatus(snapshot.exists() ? "Saved availability loaded." : "No schedule saved yet.");
}

async function loadTailorEarnings(uid) {
  setPageStatus("Loading your tailor earnings and commission records...");
  const authenticatedUid = auth.currentUser?.uid;
  if (!authenticatedUid || uid !== authenticatedUid) {
    throw new Error("Your signed-in tailor account could not be verified. Please sign in again.");
  }
  const [bookings, queriedCommissions, paymentAttempts] = await Promise.all([
    queryDocs("bookings", "tailorId", authenticatedUid),
    queryDocs("commissions", "tailorId", authenticatedUid),
    queryDocs("payments", "tailorId", authenticatedUid),
  ]);
  const commissions = queriedCommissions.filter((entry) => entry.tailorId === authenticatedUid);
 console.log("Current tailor UID:", authenticatedUid);

 console.table(
   queriedCommissions.map((c) => ({
     record: c.id,
     tailorId: c.tailorId,
     bookingId: c.bookingId,
     amount: c.amount,
   })),
 );

 console.log("Filtered commission count:", commissions.length);
  const completed = bookings.filter((booking) => ["Completed", "Delivered"].includes(booking.status));

  console.log("LOGGED-IN TAILOR UID:", authenticatedUid);

console.table(
    queriedCommissions.map((entry) => ({
        recordId: entry.id,
        tailorId: entry.tailorId,
        bookingId: entry.bookingId,
        amount: entry.amount ?? entry.commissionAmount
    }))
);
  const gross = sumAmounts(completed, (booking) => booking.totalAmount, "booking");
  const commissionTotal = sumAmounts(commissions, (entry) => entry.amount ?? entry.commissionAmount, "commission");
  const paymentRows = bookings
    .filter((booking) => booking.quotationStatus
      || paymentAttempts.some((attempt) => attempt.bookingId === booking.id))
    .map((booking) => {
      const payment = tailorPaymentDetails(
        booking,
        latestTailorPaymentAttempt(paymentAttempts, booking.id),
      );
      return [
        escapeHtml(booking.id),
        escapeHtml(booking.customerName || "Customer"),
        payment.totalAmount === null ? "—" : currency(payment.totalAmount),
        currency(payment.advanceAmountReceived),
        currency(payment.paidAmount),
        payment.remainingAmount === null ? "—" : currency(payment.remainingAmount),
        statusBadge(payment.paymentStatus),
        payment.paymentDate ? timeValue(payment.paymentDate) : "—",
        escapeHtml(payment.transactionId || "—"),
      ];
    });
  const commissionRows = commissions.map((entry) => [
    escapeHtml(entry.id),
    escapeHtml(entry.bookingId || "—"),
    currency(entry.amount ?? entry.commissionAmount),
    statusBadge(entry.status),
    timeValue(entry.createdAt),
  ]);
  const commissionContent = commissionRows.length
    ? table(["Record", "Booking", "Amount", "Status", "Date"], commissionRows)
    : empty("No commission records are available for your tailor account yet.");
  content().innerHTML = `<div class="portal-grid"><article class="stat-card"><span>Completed booking value</span><strong>${currency(gross)}</strong></article><article class="stat-card"><span>Recorded commission</span><strong>${currency(commissionTotal)}</strong></article></div><h2>Advance payments</h2>${table(["Booking", "Customer", "Total quotation", "Advance received", "Paid so far", "Remaining balance", "Payment status", "Payment date", "Razorpay transaction ID"], paymentRows)}<h2>Completed bookings</h2>${table(["Booking", "Customer", "Status", "Amount", "Date"], completed.map((booking) => [escapeHtml(booking.id), escapeHtml(booking.customerName || "Customer"), statusBadge(booking.status), currency(booking.totalAmount), timeValue(booking.updatedAt || booking.createdAt)]))}<h2>Commission records</h2>${commissionContent}`;
  setPageStatus("Earnings are calculated from completed booking totals and recorded commission documents.");
}

async function loadTailorReviews(uid) {
  const reviews = await queryDocs("reviews", "tailorId", uid);
  const average = reviews.length ? reviews.reduce((sum, entry) => sum + (Number(entry.rating) || 0), 0) / reviews.length : 0;
  content().innerHTML = `<div class="portal-grid"><article class="stat-card"><span>Average rating</span><strong>${reviews.length ? average.toFixed(1) : "—"}</strong></article><article class="stat-card"><span>Total reviews</span><strong>${reviews.length}</strong></article></div><div class="portal-page-card-grid">${reviews.map((entry) => card(`${entry.rating || "—"}/5 · ${entry.customerName || "Customer"}`, `<p>${escapeHtml(entry.text || "")}</p><small>${timeValue(entry.createdAt)}</small>`)).join("") || empty("No customer reviews yet.")}</div>`;
  setPageStatus(`${reviews.length} review(s).`);
}

async function loadAdminMeasurements() {
  const byKey = new Map();
  try {
    const canonicalSnap = await getDocs(
      query(collectionGroup(db, "measurementProfiles"), orderBy("createdAt", "desc"), limit(500)),
    );
    canonicalSnap.docs.forEach((entry) => {
      const data = entry.data();
      byKey.set(`${data.customerId || ""}:${entry.id}`, { id: entry.id, ...data });
    });
  } catch (err) {
    console.warn("Canonical measurementProfiles query unavailable:", err?.code || err?.message);
  }
  try {
    const legacySnap = await getDocs(
      query(collection(db, "measurements"), orderBy("createdAt", "desc"), limit(500)),
    );
    legacySnap.docs.forEach((entry) => {
      const data = entry.data();
      const key = `${data.customerId || ""}:${entry.id}`;
      if (!byKey.has(key)) byKey.set(key, { id: entry.id, ...data });
    });
  } catch (err) {
    console.warn("Legacy measurements query unavailable:", err?.code || err?.message);
  }
  const records = [...byKey.values()].sort(
    (a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0),
  );
  const container = content();
  container.innerHTML = `<div class="portal-page-toolbar"><input id="measurementSearch" type="search" placeholder="Search customer, profile or category"><select id="measurementStatus"><option value="">All verification states</option><option>verified</option><option>partially-verified</option><option>unverified</option></select></div><div id="measurementResults"></div>`;
  const render = () => {
    const search = container.querySelector("#measurementSearch").value.trim().toLowerCase();
    const status = container.querySelector("#measurementStatus").value;
    const filtered = records.filter((entry) =>
      (!status || (entry.verificationStatus || "unverified") === status) &&
      (!search || [entry.customerId, entry.profileName, entry.dressType].some((value) => String(value || "").toLowerCase().includes(search))));
    container.querySelector("#measurementResults").innerHTML = table(
      ["Customer", "Profile", "Category", "Verification", "Processing", "Measurements", "Updated"],
      filtered.map((entry) => [
        escapeHtml(entry.customerId || "—"),
        escapeHtml(entry.profileName || "Measurement profile"),
        escapeHtml(entry.dressType || "—"),
        statusBadge(entry.verificationStatus || "unverified"),
        statusBadge(entry.confidenceStatus ? "processed" : "manual / unknown"),
        `<details><summary>View values</summary><dl>${Object.entries(entry.measurements || {}).map(([name, value]) => `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)} ${escapeHtml(entry.measurementUnit || "")}</dd></div>`).join("") || "<div><dt>Measurements</dt><dd>Not provided</dd></div>"}</dl></details>`,
        timeValue(entry.updatedAt || entry.createdAt),
      ]),
    );
    setPageStatus(`${filtered.length} of ${records.length} measurement profiles. Access is limited to authorized administrators.`);
  };
  container.addEventListener("input", render);
  container.addEventListener("change", render);
  render();
}

async function loadAdminAccounts(role) {
  const pageContainer = content();
  if (!pageContainer) {
    throw new Error("This page is missing its content container.");
  }
  const users = await getDocs(query(collection(db, "users"), where("role", "==", role)));
  const tailorSnapshot = role === "tailor"
    ? await getDocs(collection(db, "tailors"))
    : null;
  const tailors = new Map(tailorSnapshot?.docs.map((entry) => [entry.id, entry.data()]) || []);
  const bookingCounts = new Map();
  if (role === "customer" && users.size) {
    const bookings = await getDocs(collection(db, "bookings"));
    bookings.docs.forEach((booking) => {
      const customerId = booking.data().customerId;
      if (typeof customerId === "string") {
        bookingCounts.set(customerId, (bookingCounts.get(customerId) || 0) + 1);
      }
    });
  }
  const records = users.docs.map((entry) => ({
    ...entry.data(),
    id: entry.id,
    tailor: tailors.get(entry.id),
    bookingCount: bookingCounts.get(entry.id) || 0,
  }));
  const tailorSpecializations = (entry) => Array.isArray(entry.tailor?.specializations)
    ? entry.tailor.specializations.filter((value) => typeof value === "string")
    : [];
  const specializationOptions = role === "tailor"
    ? [...new Set(records.flatMap(tailorSpecializations))].sort()
    : [];
  pageContainer.innerHTML = `<div class="portal-page-toolbar"><input id="accountSearch" type="search" placeholder="Search by name, email or UID"><select id="accountStatus"><option value="">All account statuses</option><option>active</option><option>suspended</option><option>pending</option></select>${role === "tailor" ? `<select id="tailorVerificationStatus"><option value="">All verification statuses</option><option>approved</option><option>pending</option><option>rejected</option><option>suspended</option></select><select id="tailorSpecialization"><option value="">All specialisations</option>${specializationOptions.map((value) => `<option>${escapeHtml(value)}</option>`).join("")}</select>` : ""}</div><div id="accountResults"></div><div id="accountDetail" class="portal-page-card" hidden></div>`;
  const render = () => {
    const accountSearch = pageContainer.querySelector("#accountSearch");
    const accountStatus = pageContainer.querySelector("#accountStatus");
    const verificationStatusSelect = pageContainer.querySelector("#tailorVerificationStatus");
    const specializationSelect = pageContainer.querySelector("#tailorSpecialization");
    const term = accountSearch?.value.trim().toLowerCase() || "";
    const status = accountStatus?.value || "";
    const verificationStatus = verificationStatusSelect?.value || "";
    const specialization = specializationSelect?.value || "";
    const filtered = records.filter((entry) =>
      (!status || (entry.accountStatus || "active") === status) &&
      (!verificationStatus || (entry.tailor?.verificationStatus || entry.approvalStatus) === verificationStatus) &&
      (!specialization || tailorSpecializations(entry).includes(specialization)) &&
      (!term || [entry.fullName, entry.email, entry.uid, entry.id, entry.tailor?.shopName].some((value) => String(value || "").toLowerCase().includes(term))));
    const rows = filtered.map((entry) => {
      const accountStatus = entry.accountStatus || "active";
      const action = accountStatus === "suspended" ? "Reactivate" : "Suspend";
      const historyLink = role === "customer"
        ? `<a class="btn btn-secondary" href="/admin/dashboard.html?customerId=${encodeURIComponent(entry.id)}#booking-management">Booking history (${entry.bookingCount})</a>`
        : "";
      const viewButton = `<button class="btn btn-secondary" data-account-view="${escapeHtml(entry.id)}" type="button">${role === "tailor" ? "View profile &amp; verification" : "View profile"}</button>`;
      const accountAction = `${viewButton}${historyLink}<button class="btn btn-secondary" data-account-id="${escapeHtml(entry.id)}" data-account-status="${escapeHtml(accountStatus)}" type="button">${action}</button>`;
      const name = escapeHtml(entry.fullName || entry.tailor?.shopName || "—");
      const email = escapeHtml(entry.email || entry.tailor?.email || "—");
      const uid = escapeHtml(entry.id);
      if (role === "tailor") {
        return [
          name,
          email,
          uid,
          statusBadge(accountStatus),
          statusBadge(entry.tailor?.verificationStatus || entry.approvalStatus || "unknown"),
          statusBadge(entry.approvalStatus || "unknown"),
          escapeHtml(tailorSpecializations(entry).join(", ") || "—"),
          `${escapeHtml(entry.tailor?.rating ?? "—")} (${escapeHtml(entry.tailor?.totalReviews ?? 0)} reviews)`,
          accountAction,
        ];
      }
      return [
        name,
        email,
        uid,
        statusBadge(accountStatus),
        String(entry.bookingCount),
        accountAction,
      ];
    });
    const headers = role === "tailor"
      ? ["Tailor", "Email", "UID", "Account", "Verification", "Approval", "Specialisations", "Rating", "Action"]
      : ["Name", "Email", "UID", "Account", "Bookings", "Action"];
    pageContainer.querySelector("#accountResults").innerHTML = table(headers, rows);
    setPageStatus(`${filtered.length} of ${records.length} ${role} accounts.`);
  };
  const showAccountDetails = async (entry) => {
    const detail = pageContainer.querySelector("#accountDetail");
    if (!detail) return;
    detail.hidden = false;
    detail.innerHTML = `<h2>${escapeHtml(entry.fullName || entry.tailor?.shopName || "Account profile")}</h2><p>Loading account details…</p>`;
    try {
      let sections;
      if (role === "tailor") {
        const [applicationSnapshot, filesSnapshot] = await Promise.all([
          getDoc(doc(db, "tailorVerifications", entry.id)),
          getDocs(collection(db, "tailorVerifications", entry.id, "files")),
        ]);
        const application = applicationSnapshot.exists() ? applicationSnapshot.data() : {};
        const personal = application.personalDetails && typeof application.personalDetails === "object" && !Array.isArray(application.personalDetails)
          ? application.personalDetails
          : {};
        const business = application.businessDetails && typeof application.businessDetails === "object" && !Array.isArray(application.businessDetails)
          ? application.businessDetails
          : {};
        const professional = application.professionalDetails && typeof application.professionalDetails === "object" && !Array.isArray(application.professionalDetails)
          ? application.professionalDetails
          : {};
        const address = application.addressDetails && typeof application.addressDetails === "object" && !Array.isArray(application.addressDetails)
          ? application.addressDetails
          : {};
        const profile = entry.tailor || {};
        const specializations = Array.isArray(professional.specializations)
          ? professional.specializations
          : typeof professional.specializations === "string"
            ? professional.specializations
            : tailorSpecializations(entry);
        const services = Array.isArray(business.services)
          ? business.services
          : typeof business.services === "string"
            ? business.services
            : Array.isArray(profile.services)
              ? profile.services
              : typeof profile.services === "string"
                ? profile.services
                : null;
        sections = [
          ["Profile", [
            ["Shop name", profile.shopName || business.shopName],
            ["Email", entry.email || profile.email || personal.email],
            ["Phone", entry.phone || profile.phone || personal.phone],
            ["Experience", professional.experience ?? profile.experience],
            ["Specialisations", specializations],
            ["Services", services],
            ["Pricing", business.pricing || profile.pricing],
            ["Description", business.description || profile.description],
            ["Address", address.businessAddress || profile.address],
            ["City", address.city || profile.city],
            ["District", address.district || profile.district],
            ["State", address.state || profile.state],
            ["PIN code", address.pincode || profile.pincode],
          ]],
          ["Verification", [
            ["Application status", application.verificationStatus],
            ["Tailor profile status", profile.verificationStatus],
            ["Account approval status", entry.approvalStatus],
            ["Submitted", application.createdAt ? timeValue(application.createdAt) : null],
          ]],
        ];
        const files = filesSnapshot.docs.map((file) => ({ id: file.id, ...file.data() }));
        sections.push(["Verification documents", files.length
          ? files.map((file) => [`${file.category || "Document"} · ${file.fileName || file.id}`, file.contentType || "File details unavailable"])
          : [["Documents", "No verification documents found."]]]);
      } else {
        sections = [
          ["Customer profile", [
            ["Full name", entry.fullName],
            ["Email", entry.email],
            ["Phone", entry.phone],
            ["Address", entry.address],
            ["City", entry.city],
            ["State", entry.state],
            ["PIN code", entry.pincode],
            ["Account status", entry.accountStatus || "active"],
            ["Bookings", entry.bookingCount],
            ["Registered", entry.createdAt ? timeValue(entry.createdAt) : null],
          ]],
        ];
      }
      detail.innerHTML = `<h2>${escapeHtml(entry.fullName || entry.tailor?.shopName || "Account profile")}</h2>${sections.map(([title, fields]) => `<section><h3>${escapeHtml(title)}</h3><dl>${fields.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(Array.isArray(value) ? value.filter((item) => typeof item === "string" || typeof item === "number").join(", ") || "—" : value === null || value === undefined || value === "" ? "—" : String(value))}</dd></div>`).join("")}</dl></section>`).join("")}`;
    } catch (error) {
      console.error(`Could not load ${role} profile details:`, error);
      detail.innerHTML = `<h2>${escapeHtml(entry.fullName || entry.tailor?.shopName || "Account profile")}</h2><p class="portal-page-note">Profile details could not be loaded: ${escapeHtml(error.message || "Unknown error")}</p>`;
    }
  };
  pageContainer.oninput = render;
  pageContainer.onchange = render;
  pageContainer.onclick = async (event) => {
    const viewButton = event.target.closest("[data-account-view]");
    if (viewButton) {
      const entry = records.find((record) => record.id === viewButton.dataset.accountView);
      if (entry) await showAccountDetails(entry);
      return;
    }
    const button = event.target.closest("[data-account-id]");
    if (!button) return;
    const uid = button.dataset.accountId;
    const nextStatus = button.dataset.accountStatus === "suspended" ? "active" : "suspended";
    if (!window.confirm(`${nextStatus === "suspended" ? "Suspend" : "Reactivate"} this account?`)) return;
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, "users", uid), { accountStatus: nextStatus, updatedAt: serverTimestamp() });
      if (role === "tailor") {
        const tailor = records.find((entry) => entry.id === uid)?.tailor || {};
        const tailorChanges = { accountStatus: nextStatus, updatedAt: serverTimestamp() };
        if (nextStatus === "suspended" && tailor.verificationStatus === "approved") {
          tailorChanges.verificationStatus = "suspended";
          tailorChanges.suspendedVerificationStatus = "approved";
        } else if (nextStatus === "active" && tailor.verificationStatus === "suspended") {
          tailorChanges.verificationStatus = tailor.suspendedVerificationStatus || "pending";
          tailorChanges.suspendedVerificationStatus = deleteField();
        }
        batch.update(doc(db, "tailors", uid), tailorChanges);
      }
      await batch.commit();
      showToast(`Account ${nextStatus}.`, "success");
      await loadAdminAccounts(role);
    } catch (error) {
      showToast(error.message || "Account status could not be changed.", "error");
    }
  };
  render();
}

async function loadAdminDesigns() {
  const designs = (await getDocs(query(collection(db, "designs"), orderBy("createdAt", "desc"), limit(500))))
    .docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  content().innerHTML = `<div class="portal-page-card-grid">${designs.map((design) => card(design.title || "Untitled design",
    `<p>${escapeHtml(design.category || "Uncategorised")} · ${currency(design.startingPrice)}</p><p>Tailor: ${escapeHtml(design.tailorId || "—")}</p><p>${statusBadge(design.public ? "public" : "hidden")} ${design.featured ? statusBadge("featured") : ""}</p>`,
    `<button class="btn btn-secondary" data-design-public="${escapeHtml(design.id)}" data-public="${design.public === true}" type="button">${design.public ? "Hide design" : "Publish design"}</button><button class="btn btn-secondary" data-design-featured="${escapeHtml(design.id)}" data-featured="${design.featured === true}" type="button">${design.featured ? "Unfeature" : "Feature"}</button><button class="btn btn-secondary" data-design-delete="${escapeHtml(design.id)}" type="button">Remove</button>`)).join("") || empty("No designs found.")}</div>`;
  content().onclick = async (event) => {
    const button = event.target.closest("[data-design-public], [data-design-featured], [data-design-delete]");
    if (!button) return;
    const id = button.dataset.designPublic || button.dataset.designFeatured || button.dataset.designDelete;
    try {
      if (button.hasAttribute("data-design-delete")) {
        if (!window.confirm("Permanently remove this design?")) return;
        const design = designs.find((entry) => entry.id === id);
        const imageId = design?.imageDocumentId || id;
        const imageRef = doc(db, "designImages", imageId);
        if ((await getDoc(imageRef)).exists()) await deleteDoc(imageRef);
        await deleteDoc(doc(db, "designs", id));
      } else {
        const changes = button.hasAttribute("data-design-public")
          ? { public: button.dataset.public !== "true", updatedAt: serverTimestamp() }
          : { featured: button.dataset.featured !== "true", updatedAt: serverTimestamp() };
        await updateDoc(doc(db, "designs", id), changes);
      }
      showToast("Design updated.", "success");
      await loadAdminDesigns();
    } catch (error) {
      showToast(error.message || "Design could not be updated.", "error");
    }
  };
  setPageStatus(`${designs.length} design record(s).`);
}

async function loadAdminComplaints() {
  const tickets = (await getDocs(query(collection(db, "supportTickets"), orderBy("createdAt", "desc"), limit(500))))
    .docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const container = content();
  container.innerHTML = `<div class="portal-page-card-grid">${tickets.map((ticket) => card(ticket.subject || "Support ticket",
    `<p>${escapeHtml(ticket.description || "")}</p><dl><div><dt>User</dt><dd>${escapeHtml(ticket.userId || "—")}</dd></div><div><dt>Category</dt><dd>${escapeHtml(ticket.category || "—")}</dd></div><div><dt>Status</dt><dd>${statusBadge(ticket.status)}</dd></div><div><dt>Resolution</dt><dd>${escapeHtml(ticket.resolution || "—")}</dd></div></dl><form class="portal-page-form" data-ticket-form="${escapeHtml(ticket.id)}"><label>Status<select name="status"><option ${ticket.status === "open" ? "selected" : ""}>open</option><option ${ticket.status === "in_progress" ? "selected" : ""}>in_progress</option><option ${ticket.status === "resolved" ? "selected" : ""}>resolved</option><option ${ticket.status === "closed" ? "selected" : ""}>closed</option></select></label><label>Resolution<textarea name="resolution" maxlength="2000">${escapeHtml(ticket.resolution || "")}</textarea></label><button class="btn btn-primary" type="submit">Save resolution</button></form>`)).join("") || empty("No support tickets.")}</div>`;
  container.onsubmit = async (event) => {
    const form = event.target.closest("[data-ticket-form]");
    if (!form) return;
    event.preventDefault();
    try {
      await updateDoc(doc(db, "supportTickets", form.dataset.ticketForm), {
        status: form.elements.status.value,
        resolution: form.elements.resolution.value.trim(),
        updatedAt: serverTimestamp(),
      });
      showToast("Ticket updated.", "success");
      await loadAdminComplaints();
    } catch (error) {
      showToast(error.message || "Ticket could not be updated.", "error");
    }
  };
  setPageStatus(`${tickets.length} support ticket(s).`);
}

async function loadAdminPayouts() {
  const container = content();
  setPageStatus("Loading Tailor Payment Management…");
  const records = [];
  try {
    const token = await auth.currentUser?.getIdToken(true);
    if (!token) throw new Error("Sign in again.");
    let cursor = null;
    do {
      const path = cursor
        ? `/api/admin/tailor-payments?cursor=${encodeURIComponent(cursor)}`
        : "/api/admin/tailor-payments";
      const response = await fetch(`${paymentApiBaseUrl()}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Tailor payments could not be loaded.");
      records.push(...(result.records || []));
      cursor = result.nextCursor || null;
    } while (cursor);
  } catch (error) {
    showPageError(error.message || "Tailor payments could not be loaded.");
    return;
  }

  const rows = records.map((record) => {
    const canApprove = record.payoutStatus === "pending_admin_approval"
      && record.settlementId
      && record.paymentCollectionComplete
      && !record.paymentDataInvalid
      && record.beneficiaryVerified;
    const actions = [];
    if (record.ledgerRecoveryRequired) {
      actions.push(`<button class="btn btn-secondary" type="button" data-recover-payment="${escapeHtml(record.bookingId)}">Verify and recover payments</button>`);
    } else if (record.payoutStatus === "settlement_pending") {
      actions.push(`<button class="btn btn-secondary" type="button" data-reconcile-settlement="${escapeHtml(record.bookingId)}">Reconcile settlement</button>`);
    }
    if (record.payoutStatus === "disputed") {
      actions.push(`<button class="btn btn-secondary" type="button" data-resolve-dispute="${escapeHtml(record.bookingId)}" data-resolution="accept">Uphold issue</button> <button class="btn btn-primary" type="button" data-resolve-dispute="${escapeHtml(record.bookingId)}" data-resolution="reject">Reject issue</button>`);
    } else if (canApprove) {
      actions.push(`<button class="btn btn-primary" type="button" data-approve-payout="${escapeHtml(record.settlementId)}">Approve</button>`);
    } else if (record.payoutStatus === "approved_pending_provider") {
      actions.push(`<button class="btn btn-primary" type="button" data-record-payout="${escapeHtml(record.settlementId)}">Record completed payout</button>`);
    }
    if (record.settlementId) {
      actions.push(`<a class="btn btn-secondary" href="/admin/payout-details.html?id=${encodeURIComponent(record.settlementId)}">Details</a>`);
    }
    const action = actions.join(" ") || "—";
    const chargeSummary = [
      ["Stitching", record.stitchingChargesPaise],
      ["Design", record.designChargesPaise],
      ["Fabric", record.fabricChargesPaise],
      ["Delivery", record.deliveryChargesPaise],
    ].map(([label, amount]) => `${label}: ${amount === null ? "—" : formatCurrency(amount / 100)}`).join("<br>");
    return {
      record,
      cells: [
        escapeHtml(record.bookingId),
        escapeHtml(record.customerName),
        escapeHtml(record.tailorName),
        record.totalBookingAmountPaise === null ? "—" : formatCurrency(record.totalBookingAmountPaise / 100),
        formatCurrency(record.amountReceivedPaise / 100),
        chargeSummary,
        `${escapeHtml(record.commissionPercent)}%`,
        formatCurrency(record.commissionAmountPaise / 100),
        formatCurrency(record.tailorPayoutAmountPaise / 100),
        statusBadge(record.acceptanceStatus),
        escapeHtml(record.disputeReason || "—"),
        statusBadge(record.payoutStatus),
        record.payoutDate ? timeValue(record.payoutDate) : "—",
        action,
      ],
    };
  });
  const pendingApproval = rows.filter((row) => row.record.payoutStatus === "pending_admin_approval");
  const released = rows.filter((row) => row.record.payoutStatus === "paid");
  const commissionTotal = rows
    .filter((row) =>
      (row.record.settlementId || row.record.payoutStatus === "settlement_pending")
      && row.record.paymentCollectionComplete
      && !row.record.paymentDataInvalid)
    .reduce((sum, row) => sum + row.record.commissionAmountPaise, 0);
  const pendingTotal = rows
    .filter((row) => ["pending_admin_approval", "approved_pending_provider", "settlement_pending"].includes(row.record.payoutStatus))
    .reduce((sum, row) => sum + row.record.tailorPayoutAmountPaise, 0);
  const acceptedCount = rows.filter((row) =>
    ["accepted", "autoaccepted"].includes(normalizedPayoutStatus(row.record.acceptanceStatus))).length;
  const releasedTotal = released.reduce((sum, row) => sum + row.record.tailorPayoutAmountPaise, 0);
  container.innerHTML = `
    <div class="portal-grid">
      <article class="stat-card"><span>Pending customer confirmation</span><strong>${rows.filter((row) => row.record.payoutStatus === "pending_customer_confirmation").length}</strong></article>
      <article class="stat-card"><span>Customer confirmed</span><strong>${acceptedCount}</strong></article>
      <article class="stat-card"><span>Eligible payouts</span><strong>${pendingApproval.length}</strong></article>
      <article class="stat-card"><span>Pending payable</span><strong>${formatCurrency(pendingTotal / 100)}</strong></article>
      <article class="stat-card"><span>Commission deducted</span><strong>${formatCurrency(commissionTotal / 100)}</strong></article>
      <article class="stat-card"><span>Total payouts released</span><strong>${formatCurrency(releasedTotal / 100)}</strong></article>
    </div>
    <div class="portal-page-toolbar">
      <input id="payoutSearch" type="search" placeholder="Search booking or tailor">
      <select id="payoutStatusFilter">
        <option value="">All statuses</option>
        <option value="pending_customer_confirmation">Pending customer confirmation</option>
        <option value="customer_confirmed">Customer confirmed</option>
        <option value="pending_admin_approval">Pending admin approval</option>
        <option value="disputed">Disputed</option>
        <option value="paid">Paid</option>
        <option value="approved_pending_provider">Approved — provider unavailable</option>
        <option value="payment_incomplete">Payment incomplete</option>
        <option value="on_hold">On hold</option>
      </select>
    </div>
    <div id="payoutTable"></div>
    <div class="portal-page-actions"><button class="btn btn-secondary" type="button" id="payoutPrev">Previous</button><span id="payoutPage">Page 1</span><button class="btn btn-secondary" type="button" id="payoutNext">Next</button></div>
    <p class="portal-page-note">No payout provider is configured. Approval does not transfer funds. Record a payout only after you have completed the bank transfer outside StitchHub.</p>`;

  let payoutPage = 1;
  const renderRows = () => {
    const search = (container.querySelector("#payoutSearch")?.value || "").trim().toLowerCase();
    const selectedStatus = container.querySelector("#payoutStatusFilter")?.value || "";
    const filtered = rows.filter((row) => {
      const statusMatches = !selectedStatus
        || row.record.payoutStatus === selectedStatus
        || (selectedStatus === "disputed" && row.record.acceptanceStatus === "disputed")
        || (selectedStatus === "customer_confirmed"
          && ["accepted", "autoaccepted"].includes(normalizedPayoutStatus(row.record.acceptanceStatus)));
      return statusMatches
        && (!search || `${row.record.bookingId} ${row.record.tailorName}`.toLowerCase().includes(search));
    });
    const pages = Math.max(1, Math.ceil(filtered.length / 10));
    payoutPage = Math.min(payoutPage, pages);
    container.querySelector("#payoutTable").innerHTML = table(
      ["Booking ID", "Customer", "Tailor", "Booking amount", "Received", "Charges", "Commission %", "Commission", "Net tailor payout", "Customer acceptance", "Reported issue", "Payout status", "Payout date", "Action"],
      filtered.slice((payoutPage - 1) * 10, payoutPage * 10).map((row) => row.cells),
    );
    container.querySelector("#payoutPage").textContent = `Page ${payoutPage} of ${pages}`;
  };
  container.querySelector("#payoutSearch")?.addEventListener("input", () => { payoutPage = 1; renderRows(); });
  container.querySelector("#payoutStatusFilter")?.addEventListener("change", () => { payoutPage = 1; renderRows(); });
  container.querySelector("#payoutPrev")?.addEventListener("click", () => { payoutPage = Math.max(1, payoutPage - 1); renderRows(); });
  container.querySelector("#payoutNext")?.addEventListener("click", () => { payoutPage += 1; renderRows(); });
  renderRows();

  container.onclick = async (event) => {
    const settlementButton = event.target.closest("[data-reconcile-settlement]");
    if (settlementButton) {
      setButtonLoading(settlementButton, true, "Reconciling");
      try {
        const token = await auth.currentUser?.getIdToken(true);
        if (!token) throw new Error("Sign in again.");
        const response = await fetch(
          `${paymentApiBaseUrl()}/api/admin/bookings/${encodeURIComponent(settlementButton.dataset.reconcileSettlement)}/reconcile-settlement`,
          { method: "POST", headers: { Authorization: `Bearer ${token}` } },
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result?.error?.message || "Settlement reconciliation failed.");
        if (!result.eligible) {
          showToast(result.reason || "This booking is not eligible for settlement.", "error");
        } else {
          showToast("Settlement reconciled from captured payment records.", "success");
        }
        await loadAdminPayouts();
      } catch (error) {
        showToast(error.message || "Settlement reconciliation failed.", "error");
      } finally {
        setButtonLoading(settlementButton, false);
      }
      return;
    }

    const recoveryButton = event.target.closest("[data-recover-payment]");
    if (recoveryButton) {
      if (!window.confirm("StitchHub will fetch every candidate payment directly from Razorpay and recover only captured payments. Continue?")) return;
      setButtonLoading(recoveryButton, true, "Verifying");
      try {
        const token = await auth.currentUser?.getIdToken(true);
        if (!token) throw new Error("Sign in again.");
        const response = await fetch(
          `${paymentApiBaseUrl()}/api/admin/bookings/${encodeURIComponent(recoveryButton.dataset.recoverPayment)}/backfill-payment-ledger`,
          { method: "POST", headers: { Authorization: `Bearer ${token}` } },
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result?.error?.message || "Payment recovery failed.");
        const rejectedCount = result.rejectedPayments?.length || 0;
        showToast(
          `${result.ledgerDocumentsCreated || 0} ledger record(s) recovered; ${rejectedCount} candidate(s) rejected or skipped.`,
          rejectedCount ? "error" : "success",
        );
        await loadAdminPayouts();
      } catch (error) {
        showToast(error.message || "Payment recovery failed.", "error");
      } finally {
        setButtonLoading(recoveryButton, false);
      }
      return;
    }

    const disputeButton = event.target.closest("[data-resolve-dispute]");
    if (disputeButton) {
      const uphold = disputeButton.dataset.resolution === "accept";
      const message = uphold
        ? "Uphold the customer's delivery issue? The payout will remain on hold."
        : "Reject the customer's delivery issue and authorize delivery acceptance? Settlement creation still requires verified full payment.";
      if (!window.confirm(message)) return;
      setButtonLoading(disputeButton, true, "Saving");
      try {
        const token = await auth.currentUser?.getIdToken(true);
        if (!token) throw new Error("Sign in again.");
        const response = await fetch(
          `${paymentApiBaseUrl()}/api/admin/bookings/${encodeURIComponent(disputeButton.dataset.resolveDispute)}/delivery-dispute/resolve`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ resolution: disputeButton.dataset.resolution }),
          },
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result?.error?.message || "Delivery issue could not be resolved.");
        showToast(uphold ? "Delivery issue upheld; payout remains on hold." : "Delivery issue rejected; payout eligibility will be rechecked.", "success");
        await loadAdminPayouts();
      } catch (error) {
        showToast(error.message || "Delivery issue could not be resolved.", "error");
      } finally {
        setButtonLoading(disputeButton, false);
      }
      return;
    }

    const recordButton = event.target.closest("[data-record-payout]");
    if (recordButton) {
      const record = rows.find((row) => row.record.settlementId === recordButton.dataset.recordPayout)?.record;
      if (!record) return;
      const reference = window.prompt("Enter the bank transfer reference after completing the actual transfer:");
      if (!reference?.trim()) return;
      const transferDate = window.prompt("Enter the transfer date (YYYY-MM-DD):", new Date().toISOString().slice(0, 10));
      if (!transferDate) return;
      const confirmed = window.confirm(
        `Confirm that ₹${formatCurrency(record.tailorPayoutAmountPaise / 100)} was actually transferred to the verified tailor bank account? StitchHub will record the transfer but will not initiate it.`,
      );
      if (!confirmed) return;
      setButtonLoading(recordButton, true, "Recording");
      try {
        const token = await auth.currentUser?.getIdToken(true);
        if (!token) throw new Error("Sign in again.");
        const response = await fetch(
          `${paymentApiBaseUrl()}/api/admin/settlements/${encodeURIComponent(record.settlementId)}/pay`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              reference: reference.trim(),
              amountPaise: record.tailorPayoutAmountPaise,
              transferDate,
              transferCompleted: true,
            }),
          },
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result?.error?.message || "Payout could not be recorded.");
        showToast(result.message || "Completed payout recorded.", "success");
        await loadAdminPayouts();
      } catch (error) {
        showToast(error.message || "Payout could not be recorded.", "error");
      } finally {
        setButtonLoading(recordButton, false);
      }
      return;
    }

    const button = event.target.closest("[data-approve-payout]");
    if (!button) return;
    const record = rows.find((row) => row.record.settlementId === button.dataset.approvePayout)?.record;
    if (!record) return;
    const breakdown = [
      `Booking: ${record.bookingId}`,
      `Collected: ${formatCurrency(record.amountReceivedPaise / 100)}`,
      `Commission (${record.commissionPercent}%): ${formatCurrency(record.commissionAmountPaise / 100)}`,
      `Tailor payout: ${formatCurrency(record.tailorPayoutAmountPaise / 100)}`,
      "",
      "Approval will not release funds because no payout provider is configured.",
      "Continue with approval only?",
    ].join("\n");
    if (!window.confirm(breakdown)) return;
    setButtonLoading(button, true, "Approving");
    try {
      const token = await auth.currentUser?.getIdToken(true);
      if (!token) throw new Error("Sign in again.");
      const response = await fetch(
        `${paymentApiBaseUrl()}/api/admin/settlements/${encodeURIComponent(record.settlementId)}/approve`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` } },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Payout approval failed.");
      showToast(result.releaseMessage || "Approval recorded. No funds were transferred.", "success");
      await loadAdminPayouts();
    } catch (error) {
      showToast(error.message || "Payout approval failed.", "error");
    } finally {
      setButtonLoading(button, false);
    }
  };
  setPageStatus(`${records.length} delivered or completed booking(s).`);
}

async function loadAdminPayoutDetails() {
  const container = content();
  const settlementId = new URLSearchParams(location.search).get("id");
  if (!settlementId) {
    container.innerHTML = empty("A settlement is required.");
    return;
  }
  const settlementSnapshot = await getDoc(doc(db, "tailorSettlements", settlementId));
  if (!settlementSnapshot.exists()) {
    container.innerHTML = empty("Settlement not found.");
    return;
  }
  const settlement = { id: settlementSnapshot.id, ...settlementSnapshot.data() };
  const [bookingSnapshot, customerSnapshot, tailorSnapshot, ledgerSnapshot, historySnapshot] = await Promise.all([
    getDoc(doc(db, "bookings", settlement.bookingId)),
    getDoc(doc(db, "users", settlement.customerId)),
    getDoc(doc(db, "users", settlement.tailorId)),
    getDocs(query(collection(db, "paymentLedger"), where("bookingId", "==", settlement.bookingId))),
    getDocs(collection(db, "tailorSettlements", settlementId, "payoutHistory")),
  ]);
  const booking = bookingSnapshot.exists() ? bookingSnapshot.data() : {};
  const customer = customerSnapshot.exists() ? customerSnapshot.data() : {};
  const tailor = tailorSnapshot.exists() ? tailorSnapshot.data() : {};
  const ledger = ledgerSnapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const advance = ledger.find((entry) => entry.paymentType === "advance");
  const balance = ledger.find((entry) => entry.paymentType === "balance");
  const paiseToCurrency = (paise) => formatCurrency((typeof paise === "number" ? paise : 0) / 100);
  const bankSnapshot = await getDoc(doc(db, "tailorPayoutProfiles", settlement.tailorId));
  const bankProfile = bankSnapshot.exists() ? bankSnapshot.data() : null;
  let secureBank = null;
  if (bankProfile?.verificationStatus === "verified") {
    const token = await auth.currentUser?.getIdToken();
    const bankResponse = await fetch(`${paymentApiBaseUrl()}/api/admin/tailor-bank/${encodeURIComponent(settlement.tailorId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (bankResponse.ok) secureBank = await bankResponse.json();
  }
  container.innerHTML = `
    <div class="portal-page-card-grid">
      <article class="portal-page-card"><h2>Settlement</h2><p><b>Settlement ID:</b> ${escapeHtml(settlement.id)}</p><p><b>Booking:</b> ${escapeHtml(settlement.bookingId || "—")}</p><p><b>Status:</b> ${statusBadge(settlement.payoutStatus === "eligible" ? "pending_admin_approval" : settlement.payoutStatus || "pending")}</p><p><b>Customer acceptance:</b> ${statusBadge(booking.deliveryAcceptanceStatus || "pending")}</p></article>
      <article class="portal-page-card"><h2>Booking & delivery</h2><p><b>Customer:</b> ${escapeHtml(customer.fullName || settlement.customerId)}</p><p><b>Tailor:</b> ${escapeHtml(tailor.fullName || settlement.tailorId)}</p><p><b>Order status:</b> ${escapeHtml(booking.status || "—")}</p><p><b>Stage:</b> ${escapeHtml(booking.stage || "—")}</p></article>
      <article class="portal-page-card"><h2>Payments</h2><p><b>Advance:</b> ${paiseToCurrency(settlement.advanceCollectedPaise)} (${escapeHtml(advance?.razorpayPaymentId || "—")})</p><p><b>Balance:</b> ${paiseToCurrency(settlement.balanceCollectedPaise)} (${escapeHtml(balance?.razorpayPaymentId || "—")})</p></article>
      <article class="portal-page-card"><h2>Commission and payout breakdown</h2><p><b>Stitching:</b> ${paiseToCurrency(settlement.stitchingChargesPaise)}</p><p><b>Design:</b> ${paiseToCurrency(settlement.designChargesPaise)}</p><p><b>Fabric:</b> ${paiseToCurrency(settlement.fabricChargesPaise)}</p><p><b>Delivery:</b> ${paiseToCurrency(settlement.deliveryChargesPaise)}</p><p><b>Collected:</b> ${paiseToCurrency(settlement.totalCollectedPaise)}</p><p><b>Commission (${escapeHtml(settlement.commissionPercent ?? 10)}%):</b> ${paiseToCurrency(settlement.commissionPaise)}</p><p><b>Tailor payout:</b> ${paiseToCurrency(settlement.tailorPayablePaise)}</p><p><b>Approved by:</b> ${escapeHtml(settlement.payoutApprovedBy || "Not approved")}</p><p><b>Approval date:</b> ${timeValue(settlement.payoutApprovedAt)}</p><p><b>Provider transaction ID:</b> ${escapeHtml(settlement.payoutTransactionId || "Not released")}</p></article>
      <article class="portal-page-card"><h2>Verified bank beneficiary</h2><p><b>Status:</b> ${escapeHtml(bankProfile?.verificationStatus || "pending")}</p>${secureBank ? `<p><b>Account holder:</b> ${escapeHtml(secureBank.accountHolderName)}</p><p><b>Bank:</b> ${escapeHtml(secureBank.bankName)}</p><p><b>Account:</b> ${escapeHtml(secureBank.accountNumber)}</p><p><b>IFSC:</b> ${escapeHtml(secureBank.ifsc)}</p>` : "<p>Verified bank details are unavailable until verification is complete.</p>"}</article>
    </div>
    <div class="portal-page-actions">
      <button class="btn btn-primary" type="button" data-bank-status="verified">Verify bank details</button>
      <button class="btn btn-secondary" type="button" data-bank-status="rejected">Reject bank details</button>
    </div>
    <h2>Bank transfer</h2>
    ${table(["Reference", "Amount", "Transfer date", "Notes", "Recorded"], historySnapshot.docs.map((entry) => {
      const record = entry.data();
      return [escapeHtml(record.reference || "—"), paiseToCurrency(record.amountPaise), escapeHtml(record.transferDate || "—"), escapeHtml(record.notes || "—"), timeValue(record.createdAt)];
    }).map((row) => row))}
    ${settlement.payoutStatus === "paid" ? `<p><b>UTR/reference:</b> ${escapeHtml(settlement.payoutReference || "—")}<br><b>Payout date:</b> ${timeValue(settlement.payoutDate)}</p>` : ""}
  `;
  container.querySelectorAll("[data-bank-status]").forEach((button) => {
    button.addEventListener("click", async () => {
      setButtonLoading(button, true, "Updating");
      try {
        const token = await auth.currentUser?.getIdToken(true);
        const response = await fetch(`${paymentApiBaseUrl()}/api/admin/tailor-bank/${encodeURIComponent(settlement.tailorId)}/verify`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ verificationStatus: button.dataset.bankStatus }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result?.error?.message || "Bank status could not be updated.");
        showToast(`Bank details ${result.verificationStatus}.`, "success");
        await loadAdminPayoutDetails();
      } catch (error) {
        showToast(error.message || "Bank status could not be updated.", "error");
      } finally {
        setButtonLoading(button, false);
      }
    });
  });
  setPageStatus("Payout details loaded.");
}

async function loadTailorPaymentDetails(uid) {
  const container = content();
  onSnapshot(query(collection(db, "tailorSettlements"), where("tailorId", "==", uid)), (snapshot) => {
    const settlements = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }))
      .sort((left, right) => timestampMillis(right.createdAt) - timestampMillis(left.createdAt));
    const paise = (entry, field) => typeof entry[field] === "number" ? entry[field] : 0;
    const collected = settlements.reduce((sum, entry) => sum + paise(entry, "totalCollectedPaise"), 0);
    const commission = settlements.reduce((sum, entry) => sum + paise(entry, "commissionPaise"), 0);
    const earned = settlements.reduce((sum, entry) => sum + paise(entry, "tailorPayablePaise"), 0);
    const eligible = settlements.filter((entry) => ["eligible", "pending_admin_approval"].includes(entry.payoutStatus)).reduce((sum, entry) => sum + paise(entry, "tailorPayablePaise"), 0);
    const paid = settlements
      .filter((entry) => entry.payoutStatus === "paid")
      .reduce((sum, entry) => sum + (paise(entry, "paidAmountPaise") || paise(entry, "tailorPayablePaise")), 0);
    const pending = settlements
      .filter((entry) => ["eligible", "pending_admin_approval", "approved_pending_provider"].includes(entry.payoutStatus))
      .reduce((sum, entry) => sum + paise(entry, "tailorPayablePaise"), 0);
    container.innerHTML = `
      <div class="portal-grid">
        <article class="stat-card"><span>Total collected</span><strong>${formatCurrency(collected / 100)}</strong></article>
        <article class="stat-card"><span>Commission deducted</span><strong>${formatCurrency(commission / 100)}</strong></article>
        <article class="stat-card"><span>Tailor earnings</span><strong>${formatCurrency(earned / 100)}</strong></article>
        <article class="stat-card"><span>Eligible payout</span><strong>${formatCurrency(eligible / 100)}</strong></article>
        <article class="stat-card"><span>Pending payout</span><strong>${formatCurrency(pending / 100)}</strong></article>
        <article class="stat-card"><span>Total received</span><strong>${formatCurrency(paid / 100)}</strong></article>
      </div>
      ${table(
        ["Booking", "Advance", "Balance", "Collected", "Commission", "Payable", "Acceptance", "Acceptance date", "Payout status", "Paid amount", "Transaction ID", "Payout date", "Details"],
        settlements.map((entry) => [
          escapeHtml(entry.bookingId || entry.id),
          formatCurrency(paise(entry, "advanceCollectedPaise") / 100),
          formatCurrency(paise(entry, "balanceCollectedPaise") / 100),
          formatCurrency(paise(entry, "totalCollectedPaise") / 100),
          formatCurrency(paise(entry, "commissionPaise") / 100),
          formatCurrency(paise(entry, "tailorPayablePaise") / 100),
          statusBadge(entry.deliveryAcceptanceType || "—"),
          entry.deliveryAcceptedAt ? timeValue(entry.deliveryAcceptedAt) : "—",
          statusBadge(entry.payoutStatus || "pending"),
          formatCurrency(paise(entry, "paidAmountPaise") / 100),
          escapeHtml(entry.payoutTransactionId || "—"),
          entry.payoutDate ? timeValue(entry.payoutDate) : "—",
          `<a class="btn btn-secondary" href="/tailor/payout-details.html?id=${encodeURIComponent(entry.id)}">View</a>`,
        ]),
      )}
    `;
  }, (error) => showPageError(error.message || "Settlement records could not be loaded."));
  setPageStatus("Live settlement records.");
}

async function loadTailorPayoutDetails(uid) {
  const container = content();
  const id = new URLSearchParams(location.search).get("id");
  if (!id) {
    container.innerHTML = empty("A settlement is required.");
    return;
  }
  const snapshot = await getDoc(doc(db, "tailorSettlements", id));
  if (!snapshot.exists() || snapshot.data().tailorId !== uid) {
    container.innerHTML = empty("Settlement not found.");
    return;
  }
  const entry = { id: snapshot.id, ...snapshot.data() };
  const paise = (field) => typeof entry[field] === "number" ? entry[field] : 0;
  container.innerHTML = `
    <div class="portal-page-card-grid">
      <article class="portal-page-card"><h2>Booking</h2><p>${escapeHtml(entry.bookingId || entry.id)}</p></article>
      <article class="portal-page-card"><h2>Payments</h2><p>Advance: ${formatCurrency(paise("advanceCollectedPaise") / 100)}</p><p>Balance: ${formatCurrency(paise("balanceCollectedPaise") / 100)}</p></article>
      <article class="portal-page-card"><h2>Settlement</h2><p>Collected: ${formatCurrency(paise("totalCollectedPaise") / 100)}</p><p>Commission (${escapeHtml(entry.commissionPercent ?? 10)}%): ${formatCurrency(paise("commissionPaise") / 100)}</p><p>Payable: ${formatCurrency(paise("tailorPayablePaise") / 100)}</p></article>
      <article class="portal-page-card"><h2>Delivery acceptance</h2><p>Type: ${statusBadge(entry.deliveryAcceptanceType || "—")}</p><p>Accepted at: ${entry.deliveryAcceptedAt ? timeValue(entry.deliveryAcceptedAt) : "—"}</p></article>
      <article class="portal-page-card"><h2>Payout</h2><p>Status: ${statusBadge(entry.payoutStatus || "pending")}</p><p>Approved: ${entry.payoutApprovedAt ? timeValue(entry.payoutApprovedAt) : "Not approved"}</p><p>Paid amount: ${formatCurrency(paise("paidAmountPaise") / 100)}</p><p>Provider transaction ID: ${escapeHtml(entry.payoutTransactionId || "—")}</p><p>Date: ${entry.payoutDate ? timeValue(entry.payoutDate) : "—"}</p></article>
    </div>`;
  setPageStatus("Payout details loaded.");
}

async function loadAdminPayments() {
  const [payments, commissions, bookings, users, tailors] = await Promise.all([
    getDocs(query(collection(db, "payments"), orderBy("createdAt", "desc"), limit(500))),
    getDocs(query(collection(db, "commissions"), orderBy("createdAt", "desc"), limit(500))),
    getDocs(query(collection(db, "bookings"), limit(500))),
    getDocs(query(collection(db, "users"), limit(5000))),
    getDocs(query(collection(db, "tailors"), limit(5000))),
  ]);
  const paymentRecords = payments.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const bookingRecords = bookings.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const userMap = new Map(users.docs.map((entry) => [entry.id, entry.data()]));
  const tailorMap = new Map(tailors.docs.map((entry) => [entry.id, entry.data()]));
  const paymentRows = bookingRecords.map((booking) => {
    const attempt = latestTailorPaymentAttempt(paymentRecords, booking.id);
    const details = tailorPaymentDetails(booking, attempt);
    const transaction = attempt || {};
    return [
      escapeHtml(booking.id),
      escapeHtml(booking.customerDetails?.fullName || booking.customerName || "—"),
      escapeHtml(booking.tailorName || "—"),
      details.totalAmount === null ? "—" : currency(details.totalAmount),
      currency(details.advanceAmountReceived),
      details.remainingAmount === null ? "—" : currency(details.remainingAmount),
      statusBadge(details.paymentStatus),
      escapeHtml(transaction.razorpayPaymentId || booking.razorpayPaymentId || "—"),
      details.paymentDate ? timeValue(details.paymentDate) : "—",
    ];
  });
  const uniqueCommissions = commissions.docs
    .map((entry) => ({ id: entry.id, ...entry.data() }))
    .filter((entry, index, records) => {
      const key = entry.paymentId || entry.paymentAttemptId || entry.id;
      return records.findIndex((record) => (record.paymentId || record.paymentAttemptId || record.id) === key) === index;
    });
  const commissionRows = uniqueCommissions.map((data) => {
    const booking = bookingRecords.find((item) => item.id === data.bookingId);
    return [
      escapeHtml(data.bookingId || "—"),
      escapeHtml(userMap.get(data.customerId)?.fullName || booking?.customerDetails?.fullName || booking?.customerName || data.customerId || "—"),
      escapeHtml(tailorMap.get(data.tailorId)?.shopName || booking?.tailorName || data.tailorId || "—"),
      escapeHtml(data.paymentType || "advance"),
      currency(data.collectedAmount ?? data.orderAmount),
      `${escapeHtml(data.percent ?? "—")}%`,
      currency(data.amount ?? data.commissionAmount),
      currency(Math.max(0, (data.collectedAmount ?? 0) - (data.amount ?? data.commissionAmount ?? 0))),
      statusBadge(data.status),
    ];
  });
  const commissionRecords = uniqueCommissions;
  const collected = commissionRecords
    .filter((entry) => entry.status === "collected")
    .reduce((sum, entry) => sum + (typeof entry.amount === "number" ? entry.amount : 0), 0);
  const reversed = commissionRecords
    .filter((entry) => entry.status === "reversed")
    .reduce((sum, entry) => sum + (typeof entry.amount === "number" ? entry.amount : 0), 0);
  const pending = commissionRecords
    .filter((entry) => entry.status === "pending")
    .reduce((sum, entry) => sum + (typeof entry.amount === "number" ? entry.amount : 0), 0);
  const settled = commissionRecords
    .filter((entry) => entry.status === "settled")
    .reduce((sum, entry) => sum + (typeof entry.amount === "number" ? entry.amount : 0), 0);
  const advanceCommission = commissionRecords
    .filter((entry) => (entry.paymentType || "advance") === "advance" && entry.status !== "reversed")
    .reduce((sum, entry) => sum + (typeof entry.amount === "number" ? entry.amount : 0), 0);
  const balanceCommission = commissionRecords
    .filter((entry) => entry.paymentType === "balance" && entry.status !== "reversed")
    .reduce((sum, entry) => sum + (typeof entry.amount === "number" ? entry.amount : 0), 0);
  const monthlyCommission = new Map();
  commissionRecords.filter((entry) => entry.status === "collected" || entry.status === "settled").forEach((entry) => {
    const date = entry.createdAt?.toDate ? entry.createdAt.toDate() : entry.createdAt ? new Date(entry.createdAt) : null;
    if (!date || Number.isNaN(date.getTime())) return;
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    monthlyCommission.set(key, (monthlyCommission.get(key) || 0) + (typeof entry.amount === "number" ? entry.amount : 0));
  });
  const tailorCommission = new Map();
  commissionRecords.filter((entry) => entry.status === "collected" || entry.status === "settled").forEach((entry) => {
    const name = tailorMap.get(entry.tailorId)?.shopName || entry.tailorId || "Unknown tailor";
    tailorCommission.set(name, (tailorCommission.get(name) || 0) + (typeof entry.amount === "number" ? entry.amount : 0));
  });
  const monthlyRows = [...monthlyCommission.entries()].sort(([left], [right]) => left.localeCompare(right))
    .map(([month, amount]) => [escapeHtml(month), currency(amount)]);
  const tailorRows = [...tailorCommission.entries()].sort((left, right) => right[1] - left[1])
    .map(([name, amount]) => [escapeHtml(name), currency(amount)]);
  const commissionTailorOptions = [...new Map(uniqueCommissions
    .filter((entry) => entry.tailorId)
    .map((entry) => [entry.tailorId, tailorMap.get(entry.tailorId)?.shopName || entry.tailorId]))
    .entries()]
    .map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
  content().innerHTML = `<h2>Verified booking payments</h2>${table(["Order", "Customer", "Tailor", "Total quotation", "Advance paid", "Balance", "Status", "Razorpay payment ID", "Payment date"], paymentRows)}<div class="portal-grid"><article class="stat-card"><span>Total collected commission</span><strong>${currency(collected)}</strong></article><article class="stat-card"><span>Pending settlement</span><strong>${currency(collected)}</strong></article><article class="stat-card"><span>Settled commission</span><strong>${currency(settled)}</strong></article><article class="stat-card"><span>Pending commission</span><strong>${currency(pending)}</strong></article><article class="stat-card"><span>Advance commission</span><strong>${currency(advanceCommission)}</strong></article><article class="stat-card"><span>Balance commission</span><strong>${currency(balanceCommission)}</strong></article><article class="stat-card"><span>Reversed commission</span><strong>${currency(reversed)}</strong></article></div><h2>Commission records</h2><div class="portal-page-toolbar"><input id="commissionSearch" type="search" placeholder="Search booking or payment ID"><select id="commissionTailor"><option value="">All tailors</option>${commissionTailorOptions}</select><select id="commissionType"><option value="">All payment types</option><option value="advance">Advance</option><option value="balance">Balance</option></select><input id="commissionDate" type="date" aria-label="Filter commission date"></div><div id="commissionHistoryTable"></div><h2>Commission by month</h2>${table(["Month", "Collected commission"], monthlyRows)}<h2>Commission by tailor</h2>${table(["Tailor", "Collected commission"], tailorRows)}<p class="portal-page-note">Commission is fixed at 10% of the actual verified collected amount. Commission records are de-duplicated by Razorpay payment ID/payment attempt. Advance and balance commissions are shown separately; balance records appear only when balance payment records exist in the existing payment integration.</p>`;
  const renderCommissionHistory = () => {
    const search = content().querySelector("#commissionSearch")?.value.trim().toLowerCase() || "";
    const tailorId = content().querySelector("#commissionTailor")?.value || "";
    const paymentType = content().querySelector("#commissionType")?.value || "";
    const date = content().querySelector("#commissionDate")?.value || "";
    const filtered = uniqueCommissions.filter((entry) => {
      const created = entry.createdAt?.toDate ? entry.createdAt.toDate() : entry.createdAt ? new Date(entry.createdAt) : null;
      const dateMatches = !date || (created && !Number.isNaN(created.getTime()) && created.toISOString().slice(0, 10) === date);
      const haystack = [entry.bookingId, entry.paymentId, entry.razorpayPaymentId].map((value) => String(value || "").toLowerCase()).join(" ");
      return (!tailorId || entry.tailorId === tailorId)
        && (!paymentType || (entry.paymentType || "advance") === paymentType)
        && (!search || haystack.includes(search))
        && dateMatches;
    });
    content().querySelector("#commissionHistoryTable").innerHTML = table(
      ["Order", "Customer", "Tailor", "Payment type", "Collected", "Commission", "Tailor net", "Status", "Razorpay payment ID", "Date"],
      filtered.map((entry) => {
        const booking = bookingRecords.find((item) => item.id === entry.bookingId);
        return [
          escapeHtml(entry.bookingId || "—"),
          escapeHtml(userMap.get(entry.customerId)?.fullName || booking?.customerDetails?.fullName || booking?.customerName || entry.customerId || "—"),
          escapeHtml(tailorMap.get(entry.tailorId)?.shopName || entry.tailorId || "—"),
          escapeHtml(entry.paymentType || "advance"),
          currency(entry.collectedAmount ?? entry.orderAmount),
          currency(entry.amount ?? entry.commissionAmount),
          currency(entry.tailorNetAmount ?? Math.max(0, (entry.collectedAmount ?? 0) - (entry.amount ?? entry.commissionAmount ?? 0))),
          statusBadge(entry.status),
          escapeHtml(entry.paymentId || entry.razorpayPaymentId || "—"),
          timeValue(entry.createdAt),
        ];
      }),
    );
  };
  ["commissionSearch", "commissionTailor", "commissionType", "commissionDate"].forEach((id) => {
    content().querySelector(`#${id}`)?.addEventListener("input", renderCommissionHistory);
    content().querySelector(`#${id}`)?.addEventListener("change", renderCommissionHistory);
  });
  renderCommissionHistory();
  setPageStatus(`${payments.size} payment(s), ${uniqueCommissions.length} unique commission record(s).`);
}

async function loadAdminReports() {
  const [users, bookings, designs, payments, tailors, applications, commissions] = await Promise.all([
    getDocs(query(collection(db, "users"), limit(5000))),
    getDocs(query(collection(db, "bookings"), limit(5000))),
    getDocs(query(collection(db, "designs"), limit(5000))),
    getDocs(query(collection(db, "payments"), limit(5000))),
    getDocs(query(collection(db, "tailors"), limit(5000))),
    getDocs(query(collection(db, "tailorVerifications"), limit(5000))),
    getDocs(query(collection(db, "commissions"), limit(5000))),
  ]);
  const userRows = users.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const bookingRows = bookings.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const paymentRows = payments.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const designRows = designs.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  const tailorRows = tailors.docs.map((entry) => entry.data());
  const applicationRows = applications.docs.map((entry) => entry.data());
  const commissionRows = commissions.docs.map((entry) => entry.data());
  const now = new Date();
  const monthLabels = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1);
    return { key: `${date.getFullYear()}-${date.getMonth()}`, label: date.toLocaleDateString("en-IN", { month: "short" }), date };
  });
  const countRecent = (items, dateField) => monthLabels.map(({ date }, index) => {
    const start = new Date(date.getFullYear(), date.getMonth(), 1);
    const end = new Date(date.getFullYear(), date.getMonth() + 1, 1);
    return items.filter((item) => {
      const value = item[dateField]?.toDate ? item[dateField].toDate() : new Date(item[dateField] || 0);
      return value >= start && value < end;
    }).length;
  });
  const revenueByMonth = monthLabels.map(({ date }) => {
    const start = new Date(date.getFullYear(), date.getMonth(), 1);
    const end = new Date(date.getFullYear(), date.getMonth() + 1, 1);
    const monthPayments = paymentRows.filter((payment) => {
      const created = payment.createdAt?.toDate ? payment.createdAt.toDate() : new Date(payment.createdAt || 0);
      return successfulPaymentStatuses.has(payment.status) && created >= start && created < end;
    });
    return sumAmounts(monthPayments, (payment) => payment.amount, "payment");
  });
  const charts = [
    { title: "Customer registrations", values: countRecent(userRows.filter((item) => item.role === "customer"), "createdAt") },
    { title: "Tailor registrations", values: countRecent(userRows.filter((item) => item.role === "tailor"), "createdAt") },
    { title: "Bookings", values: countRecent(bookingRows, "createdAt") },
    { title: "Recorded revenue", values: revenueByMonth, format: currency },
  ];
  const categoryCounts = new Map();
  bookingRows.forEach((booking) => categoryCounts.set(booking.dressType || "Other", (categoryCounts.get(booking.dressType || "Other") || 0) + 1));
  const maxCategory = Math.max(1, ...categoryCounts.values());
  const totalRevenue = sumAmounts(
    paymentRows.filter((payment) => successfulPaymentStatuses.has(payment.status)),
    (payment) => payment.amount,
    "payment",
  );
  const totalCommission = sumAmounts(commissionRows, (entry) => entry.amount ?? entry.commissionAmount, "commission");
  const approvedTailors = tailorRows.filter((entry) => entry.verificationStatus === "approved").length;
  const pendingApplications = applicationRows.filter((entry) => entry.verificationStatus === "pending").length;
  const rejectedApplications = applicationRows.filter((entry) => entry.verificationStatus === "rejected").length;
  const pendingBookings = bookingRows.filter((entry) => entry.status === "Booking Received").length;
  const activeOrders = bookingRows.filter((entry) => ["Accepted", "Quotation Sent", "Awaiting Payment", "In Progress", "Ready for Delivery"].includes(entry.status)).length;
  const completedOrders = bookingRows.filter((entry) => ["Completed", "Delivered"].includes(entry.status)).length;
  const cancelledBookings = bookingRows.filter((entry) => entry.status === "Cancelled").length;
  const chartMarkup = charts.map(({ title, values, format }) => {
    const maximum = Math.max(1, ...values);
    return `<article class="portal-panel"><h2>${title}</h2><div class="portal-page-chart">${values.map((value, index) => `<div class="portal-page-chart-row"><span>${monthLabels[index].label}</span><div class="portal-page-chart-track"><div class="portal-page-chart-bar" style="width:${Math.round(value / maximum * 100)}%"></div></div><strong>${escapeHtml(format ? format(value) : value)}</strong></div>`).join("")}</div></article>`;
  }).join("");
  const categoriesMarkup = [...categoryCounts.entries()].sort((a, b) => b[1] - a[1]).map(([category, count]) => `<div class="portal-page-chart-row"><span>${escapeHtml(category)}</span><div class="portal-page-chart-track"><div class="portal-page-chart-bar" style="width:${Math.round(count / maxCategory * 100)}%"></div></div><strong>${count}</strong></div>`).join("") || empty("No booking categories yet.");
  const activities = [
    ...userRows.map((entry) => ({ kind: `${entry.role || "User"} registered`, detail: entry.fullName || entry.email || entry.id, date: entry.createdAt })),
    ...bookingRows.map((entry) => ({ kind: `Booking ${entry.status || "received"}`, detail: `${entry.dressType || "Garment"} · ${entry.id}`, date: entry.createdAt })),
    ...designRows.map((entry) => ({ kind: "Design published", detail: entry.title || entry.id, date: entry.createdAt })),
  ].sort((a, b) => timestampMillis(b.date) - timestampMillis(a.date)).slice(0, 10);
  const activityRows = activities.map((entry) => [escapeHtml(entry.kind), escapeHtml(entry.detail), timeValue(entry.date)]);
  content().innerHTML = `<div class="portal-grid"><article class="stat-card"><span>Total customers</span><strong>${userRows.filter((entry) => entry.role === "customer").length}</strong></article><article class="stat-card"><span>Total tailors</span><strong>${userRows.filter((entry) => entry.role === "tailor").length}</strong></article><article class="stat-card"><span>Approved tailors</span><strong>${approvedTailors}</strong></article><article class="stat-card"><span>Pending applications</span><strong>${pendingApplications}</strong></article><article class="stat-card"><span>Rejected applications</span><strong>${rejectedApplications}</strong></article><article class="stat-card"><span>Total bookings</span><strong>${bookingRows.length}</strong></article><article class="stat-card"><span>Pending bookings</span><strong>${pendingBookings}</strong></article><article class="stat-card"><span>Active orders</span><strong>${activeOrders}</strong></article><article class="stat-card"><span>Completed orders</span><strong>${completedOrders}</strong></article><article class="stat-card"><span>Cancelled bookings</span><strong>${cancelledBookings}</strong></article><article class="stat-card"><span>Total designs</span><strong>${designs.size}</strong></article><article class="stat-card"><span>Recorded platform revenue</span><strong>${currency(totalRevenue)}</strong></article><article class="stat-card"><span>Recorded commission</span><strong>${currency(totalCommission)}</strong></article></div>${chartMarkup}<article class="portal-panel"><h2>Popular tailoring categories</h2><div class="portal-page-chart">${categoriesMarkup}</div></article><article class="portal-panel"><h2>Recent activity</h2>${table(["Activity", "Record", "Date"], activityRows)}</article>`;
  setPageStatus("Reports use up to 5,000 current Firestore records per collection. Revenue and commission include only records already written by trusted systems.");
}

async function loadAdminNotifications() {
  const container = content();
  container.innerHTML = `<form class="portal-page-form" id="announcementForm"><h2>Send announcement</h2><label>Audience<select name="role" required><option value="">Choose audience</option><option value="customer">Customers</option><option value="tailor">Tailors</option></select></label><label>Title<input name="title" maxlength="120" required></label><label>Message<textarea name="message" maxlength="1000" required></textarea></label><button class="btn btn-primary" type="submit">Send announcement</button></form><div id="announcementStatus" role="status" aria-live="polite"></div><section class="portal-notification-section"><h2>Your notifications</h2>${notificationFeedMarkup("admin")}</section>`;
  bindNotificationFeed(container, container.querySelector("[data-notification-feed]"), "admin");
  container.querySelector("#announcementForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("[type=submit]");
    setButtonLoading(button, true, "Sending");
    try {
      const recipients = await getDocs(query(collection(db, "users"), where("role", "==", form.elements.role.value)));
      const recipientIds = recipients.docs
        .filter((entry) => entry.data().accountStatus === "active")
        .map((entry) => entry.id);
      for (let offset = 0; offset < recipientIds.length; offset += 450) {
        const batch = writeBatch(db);
        recipientIds.slice(offset, offset + 450).forEach((userId) => {
          batch.set(doc(collection(db, "notifications")), {
            userId,
            title: form.elements.title.value.trim(),
            message: form.elements.message.value.trim(),
            type: "announcement",
            read: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        });
        await batch.commit();
      }
      showToast(`Announcement sent to ${recipientIds.length} account(s).`, "success");
      form.reset();
    } catch (error) {
      showToast(error.message || "Announcement could not be sent.", "error");
    } finally {
      setButtonLoading(button, false);
    }
  });
  setPageStatus("Announcements are stored as individual recipient notifications. Your admin alerts update in real time.");
}

function notificationFeedMarkup(role, uid = auth.currentUser?.uid) {
  const pushControl = ["customer", "tailor", "admin"].includes(role)
    ? `<div class="portal-notification-push">
        <label class="sewing-toggle-setting">
          <input class="sewing-toggle-input" type="checkbox" role="switch" data-push-preference aria-label="Browser push notifications" aria-describedby="pushNotificationStatus" ${getPushNotificationPreference(uid) ? "checked" : ""}>
          <span class="sewing-toggle-track" aria-hidden="true"><span class="sewing-toggle-thumb"></span></span>
          <span class="sewing-toggle-label">Browser push notifications</span>
        </label>
        <span id="pushNotificationStatus" data-push-status role="status" aria-live="polite">${getPushNotificationPreference(uid) ? "On for this browser." : "Off for this browser. Enable browser permission to turn it on."}</span>
      </div>`
    : "";
  return `${pushControl}<div class="portal-notification-toolbar"><span data-unread-summary>Loading unread count…</span><button class="btn btn-secondary" type="button" data-mark-all-notifications hidden>Mark all as read</button></div><div data-notification-error class="portal-notification-error" role="alert" hidden></div><div class="portal-notification-list" data-notification-feed aria-live="polite"></div><div class="portal-notification-pagination"><button class="btn btn-secondary" type="button" data-load-more-notifications hidden>Load more notifications</button><span data-notification-pagination-status role="status" aria-live="polite"></span></div>`;
}

function bindNotificationFeed(container, feed, role) {
  if (!feed) throw new Error("The notification list could not be initialized.");
  let unsubscribe = subscribeToNotifications(({
    notifications,
    unreadCount,
    error,
    loading,
    hasMoreNotifications,
    loadingMoreNotifications,
  }) => {
    const unreadSummary = container.querySelector("[data-unread-summary]");
    const markAllButton = container.querySelector("[data-mark-all-notifications]");
    const loadMoreButton = container.querySelector("[data-load-more-notifications]");
    const paginationStatus = container.querySelector("[data-notification-pagination-status]");
    const errorElement = container.querySelector("[data-notification-error]");
    if (unreadSummary) unreadSummary.textContent = `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`;
    if (markAllButton) markAllButton.hidden = unreadCount === 0;
    if (loadMoreButton) {
      loadMoreButton.hidden = !hasMoreNotifications && !loadingMoreNotifications;
      loadMoreButton.disabled = loadingMoreNotifications;
      loadMoreButton.textContent = loadingMoreNotifications ? "Loading…" : "Load more notifications";
    }
    if (paginationStatus) {
      paginationStatus.textContent = loadingMoreNotifications
        ? "Loading older notifications…"
        : !hasMoreNotifications && notifications.length
          ? "You’ve reached the end."
          : "";
    }
    if (errorElement) {
      errorElement.hidden = !error;
      errorElement.textContent = error
        ? "Notifications could not be loaded. Check your connection and try again."
        : "";
    }
    feed.innerHTML = loading
      ? `<div class="portal-page-empty">Loading notifications…</div>`
      : error
      ? ""
      : notifications.length
        ? notifications.map((entry) => notificationCard(entry, role)).join("")
        : empty("You’re all caught up. No notifications yet.");
    if (window.lucide) window.lucide.createIcons();
    if (error) setPageStatus("Notifications could not be loaded. Please try again.", true);
    else setPageStatus(`${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}.`);
  });
  container.onclick = async (event) => {
    const loadMoreButton = event.target.closest("[data-load-more-notifications]");
    if (loadMoreButton) {
      try {
        await loadMoreNotifications();
      } catch (error) {
        showToast(error.message || "Older notifications could not be loaded.", "error");
      }
      return;
    }
    const markAllButton = event.target.closest("[data-mark-all-notifications]");
    if (markAllButton) {
      setButtonLoading(markAllButton, true, "Updating");
      try {
        const count = await markAllNotificationsRead();
        showToast(`${count} notification(s) marked as read.`, "success");
      } catch (error) {
        showToast(error.message || "Notifications could not be updated.", "error");
      } finally {
        setButtonLoading(markAllButton, false);
      }
      return;
    }
    const readButton = event.target.closest("[data-mark-notification]");
    if (!readButton) return;
    setButtonLoading(readButton, true, "Updating");
    try {
      await markNotificationRead(readButton.dataset.markNotification);
      showToast("Notification marked as read.", "success");
    } catch (error) {
      showToast(error.message || "Notification could not be updated.", "error");
    } finally {
      setButtonLoading(readButton, false);
    }
  };
  container.onchange = async (event) => {
    const toggle = event.target.closest("[data-push-preference]");
    if (!toggle) return;
    const wasEnabled = !toggle.checked;
    const status = container.querySelector("[data-push-status]");
    toggle.disabled = true;
    toggle.setAttribute("aria-busy", "true");
    if (status) status.textContent = "Saving browser notification preference…";
    try {
      await setPushNotificationPreference(auth.currentUser?.uid, role, toggle.checked);
      toggle.checked = getPushNotificationPreference(auth.currentUser?.uid);
      if (status) status.textContent = toggle.checked
        ? "On for this browser."
        : "Off for this browser.";
      showToast(`Browser notifications ${toggle.checked ? "enabled" : "disabled"} for this browser.`, "success");
    } catch (error) {
      toggle.checked = wasEnabled;
      if (status) status.textContent = error.message || "Browser notification preference could not be saved.";
      showToast(error.message || "Browser notification preference could not be saved.", "error");
    } finally {
      toggle.disabled = false;
      toggle.removeAttribute("aria-busy");
    }
  };
  window.addEventListener("pagehide", () => unsubscribe?.(), { once: true });
}

function notificationCard(entry, role) {
  const type = String(entry.type || "update").toLowerCase();
  const icon = type.includes("message") ? "message-circle"
    : type.includes("payment") ? "receipt"
      : type.includes("verification") ? "badge-check"
        : type.includes("quotation") ? "file-text"
          : type.includes("delivery") ? "package-check"
            : type.includes("booking") ? "calendar-check"
              : type.includes("announcement") ? "megaphone"
                : "bell";
  const destination = window.sitePath(notificationDestination(entry, role, window.location.origin));
  const title = escapeHtml(entry.title || "StitchHub update");
  const description = escapeHtml(entry.message || entry.description || "");
  const readState = entry.read === true ? "Read" : "Unread";
  const unreadClass = entry.read === true ? "" : " is-unread";
  return `<article class="portal-notification-card${unreadClass}" data-notification-card="${escapeHtml(entry.id)}"><div class="portal-notification-icon" aria-hidden="true"><i data-lucide="${icon}"></i></div><div class="portal-notification-content"><div class="portal-notification-heading"><a href="${escapeHtml(destination)}">${title}</a><span class="portal-notification-state">${readState}</span></div><p>${description}</p><small>${escapeHtml(relativeTime(entry.createdAt))} · ${escapeHtml(type.replace(/[_-]/g, " "))}</small><div class="portal-notification-actions"><a class="btn btn-secondary" href="${escapeHtml(destination)}">View update</a>${entry.read === true ? "" : `<button class="btn btn-secondary" type="button" data-mark-notification="${escapeHtml(entry.id)}">Mark as read</button>`}</div></div></article>`;
}

function relativeTime(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "Time unavailable";
  const elapsed = date.getTime() - Date.now();
  const seconds = Math.round(elapsed / 1000);
  if (Math.abs(seconds) < 60) return "Just now";
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(hours, "hour");
  const days = Math.round(hours / 24);
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(days, "day");
}

async function loadAdminSettings() {
  const [categories, settings] = await Promise.all([
    getDocs(collection(db, "categories")),
    getDocs(collection(db, "platformSettings")),
  ]);
  const settingsById = new Map(settings.docs.map((entry) => [entry.id, entry.data()]));
  const commission = settingsById.get("commission")?.percent ?? "";
  const container = content();
  container.innerHTML = `<form id="categoryForm" class="portal-page-form"><h2>Add category</h2><div class="form-grid"><label>Name<input name="name" maxlength="80" required></label><label>Group<input name="group" maxlength="80" required></label></div><button class="btn btn-primary" type="submit">Add category</button></form><form id="commissionForm" class="portal-page-form"><h2>Commission setting</h2><label>Commission percent<input name="percent" type="number" min="0" max="100" step="0.01" value="${escapeHtml(commission)}" required></label><button class="btn btn-primary" type="submit">Save setting</button><p class="portal-page-note">This value is configuration only; existing payment records are not recalculated.</p></form><h2>Categories</h2><div class="portal-page-card-grid">${categories.docs.map((entry) => {
    const category = entry.data();
    return card(category.name || entry.id, `<p>${escapeHtml(category.group || "Unassigned group")}</p><p>${statusBadge(category.active === false ? "inactive" : "active")}</p>`,
      `<button class="btn btn-secondary" data-category-toggle="${escapeHtml(entry.id)}" data-active="${category.active !== false}" type="button">${category.active === false ? "Activate" : "Deactivate"}</button><button class="btn btn-secondary" data-category-delete="${escapeHtml(entry.id)}" type="button">Delete</button>`);
  }).join("") || empty("No categories configured.")}</div>`;
  container.querySelector("#categoryForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const name = form.elements.name.value.trim();
    const categoryId = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    try {
      await setDoc(doc(db, "categories", categoryId), { name, normalizedName: name.toLowerCase().replace(/[^a-z0-9]/g, ""), group: form.elements.group.value.trim(), active: true, status: "approved", updatedAt: serverTimestamp(), createdAt: serverTimestamp() });
      showToast("Category saved.", "success");
      await loadAdminSettings();
    } catch (error) {
      showToast(error.message || "Category could not be saved.", "error");
    }
  });
  container.querySelector("#commissionForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await setDoc(doc(db, "platformSettings", "commission"), { percent: Number(event.currentTarget.elements.percent.value), updatedAt: serverTimestamp() }, { merge: true });
      showToast("Commission setting saved.", "success");
    } catch (error) {
      showToast(error.message || "Setting could not be saved.", "error");
    }
  });
  container.onclick = async (event) => {
    const toggle = event.target.closest("[data-category-toggle]");
    const remove = event.target.closest("[data-category-delete]");
    if (!toggle && !remove) return;
    try {
      if (toggle) await updateDoc(doc(db, "categories", toggle.dataset.categoryToggle), { active: toggle.dataset.active !== "true", updatedAt: serverTimestamp() });
      else if (window.confirm("Delete this category?")) await deleteDoc(doc(db, "categories", remove.dataset.categoryDelete));
      await loadAdminSettings();
    } catch (error) {
      showToast(error.message || "Category could not be changed.", "error");
    }
  };
  setPageStatus(`${categories.size} platform category record(s).`);
}
