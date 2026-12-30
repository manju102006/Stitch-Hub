import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { escapeHtml, showToast, setButtonLoading } from "./utils.js";
import {
  renderBookingDetails,
  showBookingDetailsDialog,
} from "./booking-details-ui.js";
import { bindBookingAvatarButtons } from "./booking-avatar-viewer.js";
import { payQuotationAdvance, payBookingBalance, requestBalancePayment } from "./payment-checkout.js";
import { paymentApiBaseUrl } from "./payment-api-config.js";
import {
  latestTailorPaymentAttempt,
  tailorPaymentDetails,
} from "./tailor-payment-details.mjs";

export { tailorPaymentDetails };

export const stages = [
  "Booking Confirmed",
  "Measurements Received",
  "Fabric Received",
  "Cutting Started",
  "Stitching in Progress",
  "Quality Checking",
  "Ready for Trial",
  "Ready for Delivery",
  "Completed",
  "Delivered"
];

function isSuccessfulPaymentAttempt(attempt) {
  return attempt?.paymentStatus === "Paid" || attempt?.status === "success";
}

export function initCustomerBookings(options = {}) {
  if (!db || !auth) return;
  let started = false;
  let authUnsubscribe = null;
  let bookingUnsubscribe = null;
  let bookingImagesUnsubscribe = null;
  const bookingLimit = Number.isSafeInteger(options.limit) && options.limit > 0
    ? options.limit
    : null;
  let customerBookings = [];
  let referenceImages = new Map();
  document.addEventListener("portalready", () => {
    if (started) return;
    started = true;
    authUnsubscribe = onAuthStateChanged(auth, (user) => {
      bookingUnsubscribe?.();
      bookingImagesUnsubscribe?.();
      if (!user) return;
      customerBookings = [];
      referenceImages = new Map();
      bookingUnsubscribe = onSnapshot(
        query(collection(db, "bookings"), where("customerId", "==", user.uid), orderBy("createdAt", "desc")),
        (snapshot) => {
          customerBookings = snapshot.docs.map((bookingDoc) => ({ id: bookingDoc.id, ...bookingDoc.data() }));
          renderCustomerBookings(customerBookings, referenceImages, bookingLimit, user.uid);
        },
        (error) => renderBookingError("customer-bookings", error)
      );
      bookingImagesUnsubscribe = onSnapshot(
        query(collection(db, "bookingImages"), where("customerId", "==", user.uid)),
        (snapshot) => {
          referenceImages = new Map(snapshot.docs.map((imageDoc) => [imageDoc.data().bookingId, imageDoc.data()]));
          renderCustomerBookings(customerBookings, referenceImages, bookingLimit, user.uid);
        },
        (error) => renderBookingError("customer-bookings", error)
      );
    });
  });
  window.addEventListener("beforeunload", () => {
    bookingUnsubscribe?.();
    bookingImagesUnsubscribe?.();
    authUnsubscribe?.();
  }, { once: true });
  document.querySelector("#customerBookingFilter")?.addEventListener("change", () => {
    const filter = document.querySelector("#customerBookingFilter").value;
    document.querySelectorAll("[data-customer-booking]").forEach((card) => {
      card.hidden = Boolean(filter) && card.dataset.status !== filter;
    });
  });
}

function renderCustomerBookings(bookings, referenceImages, bookingLimit = null, customerId = "") {
  const container = document.querySelector("#customer-bookings");
  if (!container) return;
  setMetric("stat-bookings", bookings.length);
  setMetric("stat-active", bookings.filter((booking) => ["Accepted", "Quotation Sent", "Awaiting Payment", "In Progress", "Measurements Received", "Fabric Received", "Stitching in Progress"].includes(booking.status)).length);
  setMetric("stat-completed", bookings.filter((booking) => ["Completed", "Delivered"].includes(booking.status)).length);
  setMetric("stat-payments", bookings.filter((booking) => booking.paymentStatus === "Awaiting Payment").length);
  if (!bookings.length) {
    container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="calendar-x"></i><h3>No bookings yet</h3><p>Find a tailor and submit your first booking.</p><a class="btn btn-primary" href="/find-tailors.html">Find a tailor</a></div>`;
    if (window.lucide) window.lucide.createIcons();
    return;
  }
  const visibleBookings = bookingLimit ? bookings.slice(0, bookingLimit) : bookings;
  container.innerHTML = visibleBookings.map((booking) => customerBookingCard(booking)).join("");
  container.querySelectorAll("[data-view-customer-booking]").forEach((button) => {
    button.addEventListener("click", async () => {
      const booking = visibleBookings.find((item) => item.id === button.dataset.viewCustomerBooking);
      if (!booking) return;
      try {
        const [designResult, fabricResult] = await Promise.allSettled([
          loadBookingDesignImage(booking),
          loadBookingFabricTracking(booking, "customer", customerId),
        ]);
        const designImage = designResult.status === "fulfilled" ? designResult.value : null;
        const fabricTracking = fabricResult.status === "fulfilled" ? fabricResult.value : null;
        if (designResult.status === "rejected") {
          console.error(`Could not load the selected design for booking ${booking.id}:`, designResult.reason);
          showToast("The selected design preview could not be loaded.", "error");
        }
        if (fabricResult.status === "rejected") {
          console.error(`Could not load fabric tracking for booking ${booking.id}:`, fabricResult.reason);
          showToast("Fabric tracking details could not be loaded.", "error");
        }
        const extraMarkup = `${quotationPanel(booking, "customer")}
          ${balanceCustomerPanel(booking)}
          <section class="booking-detail-section"><h3>Order progress</h3><p>${escapeHtml(booking.stage || "Booking Confirmed")}</p><a class="btn btn-secondary" href="/customer/booking-details.html?id=${encodeURIComponent(booking.id)}">Track order</a></section>`;
        const dialog = showBookingDetailsDialog(
          container.parentElement,
          booking.id,
          booking.dressType || "Custom garment",
          renderBookingDetails(booking, {
            referenceImage: referenceImages.get(booking.id),
            designImage,
            fabricTracking,
            extraMarkup,
          }),
        );
        bindBookingAvatarButtons(dialog, [booking]);
        dialog.querySelectorAll("[data-quotation-response]").forEach((action) => {
          action.addEventListener("click", () => respondToQuotation(action));
        });
        dialog.querySelectorAll("[data-pay-quotation]").forEach((action) => {
          action.addEventListener("click", () => payQuotationAdvance(action));
        });
        dialog.querySelectorAll("[data-pay-balance]").forEach((action) => {
          action.addEventListener("click", () => payBookingBalance(action));
        });
      } catch (error) {
        console.error(`Could not load details for booking ${booking.id}:`, error);
        showToast(error.message || "Booking details could not be loaded.", "error");
      }
    });
  });
  container.querySelectorAll("[data-cancel-booking]").forEach((button) => {
    button.addEventListener("click", () => cancelCustomerBooking(button.dataset.cancelBooking));
  });
  container.querySelectorAll("[data-quotation-response]").forEach((button) => {
    button.addEventListener("click", () => respondToQuotation(button));
  });
  container.querySelectorAll("[data-pay-quotation]").forEach((button) => {
    button.addEventListener("click", () => payQuotationAdvance(button));
  });
  container.querySelectorAll("[data-pay-balance]").forEach((button) => {
    button.addEventListener("click", () => payBookingBalance(button));
  });
  if (window.lucide) window.lucide.createIcons();
}

function customerBookingCard(booking) {
  const status = booking.status || "Booking Received";
  return `<article class="booking-card" data-customer-booking data-status="${escapeHtml(status)}" data-quotation-status="${escapeHtml(booking.quotationStatus || "")}" data-payment-status="${escapeHtml(booking.paymentStatus || "")}">
    <div class="booking-card-header"><div><span class="booking-id">${escapeHtml(booking.id)}</span><h3>${escapeHtml(booking.dressType || "Custom garment")}</h3></div><span class="booking-status ${statusClass(status)}">${escapeHtml(status)}</span></div>
    <dl class="booking-details booking-summary-details">
      <div><dt>Customer</dt><dd>${escapeHtml(booking.customerDetails?.fullName || "You")}</dd></div>
      <div><dt>Boutique</dt><dd>${escapeHtml(booking.tailorName || "Assigned tailor")}</dd></div>
      <div><dt>Booking date</dt><dd>${formatDate(booking.createdAt)}</dd></div>
      <div><dt>Delivery date</dt><dd>${escapeHtml(booking.expectedDeliveryDate || "Not set")}</dd></div>
      <div><dt>Order amount</dt><dd>${Number.isFinite(booking.totalAmount) ? formatQuotationCurrency(booking.totalAmount) : "Not quoted"}</dd></div>
      <div><dt>Payment</dt><dd>${escapeHtml(booking.paymentStatus || "Not due")}</dd></div>
    </dl>
    <div class="booking-card-actions"><button class="btn btn-secondary" type="button" data-view-customer-booking="${escapeHtml(booking.id)}"><i data-lucide="eye"></i>View details</button>
    <a class="btn btn-secondary" href="/messages.html?bookingId=${encodeURIComponent(booking.id)}"><i data-lucide="message-circle"></i>Chat with tailor</a>
    ${status === "Booking Received" ? `<button class="btn btn-secondary" type="button" data-cancel-booking="${escapeHtml(booking.id)}">Cancel booking</button>` : ""}</div>
  </article>`;
}

async function loadBookingDesignImage(booking) {
  const imageId = booking.selectedDesign?.imageDocumentId;
  if (!imageId) return null;
  const snapshot = await getDoc(doc(db, "designImages", imageId));
  return snapshot.exists() ? snapshot.data() : null;
}

async function loadBookingFabricTracking(booking, role, userId) {
  const ownershipField = role === "customer" ? "customerId" : "tailorId";
  const snapshot = await getDocs(query(
    collection(db, "fabricTracking"),
    where("bookingId", "==", booking.id),
    where(ownershipField, "==", userId),
  ));
  return snapshot.docs[0]?.data() || null;
}

function balanceCustomerPanel(booking) {
  const payment = tailorPaymentDetails(booking);
  const total = payment.totalAmount;
  const advance = payment.advanceAmountReceived;
  const balance = payment.remainingAmount;
  if (total === null || balance === null) return "";
  const eligible =
    ["Ready for Trial", "Ready for Delivery"].includes(booking.status) ||
    ["Ready for Trial", "Ready for Delivery"].includes(booking.stage);
  const requested =
    booking.balancePaymentRequested === true &&
    booking.balancePaymentStatus === "Requested";
  return `<section class="quotation-summary booking-payment-summary">
    <h4>Payment breakdown</h4>
    <dl class="quotation-breakdown">
      <div><dt>Total quotation</dt><dd>${formatQuotationCurrency(total)}</dd></div>
      <div><dt>Advance paid</dt><dd>${formatQuotationCurrency(advance)}</dd></div>
      <div><dt>Balance pending</dt><dd>${formatQuotationCurrency(balance)}</dd></div>
    </dl>
    ${requested && eligible && balance > 0 ? `<p>Tailor has requested balance payment.</p><button class="btn btn-primary" type="button" data-pay-balance data-booking-id="${escapeHtml(booking.id)}">Pay Balance</button>` : requested ? `<p>Balance payment requested. Waiting for an eligible order stage.</p>` : `<p>No balance payment request is pending.</p>`}
  </section>`;
}

async function cancelCustomerBooking(bookingId) {
  if (!window.confirm("Cancel this booking?")) return;
  try {
    await updateBookingAndReleaseAppointment(bookingId, "Cancelled");
    showToast("Booking cancelled.", "success");
  } catch (error) {
    showToast(error.message || "Booking could not be cancelled.", "error");
  }
}

export async function updateBookingAndReleaseAppointment(bookingId, status) {
  if (!["Cancelled", "Rejected"].includes(status)) {
    throw new Error("Unsupported booking status change.");
  }
  const bookingRef = doc(db, "bookings", bookingId);
  await runTransaction(db, async (transaction) => {
    const bookingSnapshot = await transaction.get(bookingRef);
    if (!bookingSnapshot.exists()) throw new Error("The booking could not be found.");
    const booking = bookingSnapshot.data();
    const appointmentId = booking.appointment?.appointmentId;
    let appointmentRef = null;
    let appointmentSnapshot = null;
    let slotRef = null;
    let slotSnapshot = null;

    if (appointmentId) {
      appointmentRef = doc(db, "tailorAppointments", appointmentId);
      appointmentSnapshot = await transaction.get(appointmentRef);
      if (!appointmentSnapshot.exists()) {
        throw new Error("The linked appointment could not be found.");
      }
      const appointment = appointmentSnapshot.data();
      if (appointment.status === "reserved") {
        if (!appointment.slotId) throw new Error("The appointment slot link is missing.");
        slotRef = doc(db, "tailorAppointmentSlots", appointment.slotId);
        slotSnapshot = await transaction.get(slotRef);
        if (!slotSnapshot.exists()
          || slotSnapshot.data().status !== "reserved"
          || slotSnapshot.data().appointmentId !== appointmentId) {
          throw new Error("The appointment reservation could not be released safely.");
        }
      }
    }

    transaction.update(bookingRef, {
      status,
      updatedAt: serverTimestamp(),
    });
    if (appointmentSnapshot?.data().status === "reserved" && slotRef && slotSnapshot) {
      transaction.update(appointmentRef, {
        status: "cancelled",
        updatedAt: serverTimestamp(),
      });
      transaction.update(slotRef, {
        status: "available",
        updatedAt: serverTimestamp(),
      });
    }
  });
}

export function initTailorBookings(options = {}) {
  if (!db || !auth) return;
  const containerId = options.containerId || "tailor-bookings";
  const mode = options.mode || "all";
  const bookingId = options.bookingId || null;
  const limit = Number.isSafeInteger(options.limit) && options.limit > 0
    ? options.limit
    : null;
  let started = false;
  let authUnsubscribe = null;
  let bookingUnsubscribe = null;
  let bookingImagesUnsubscribe = null;
  let paymentAttemptsUnsubscribe = null;
  let tailorBookings = [];
  let referenceImages = new Map();
  let paymentAttempts = [];
  document.querySelector("[data-close-quotation]")?.addEventListener("click", closeTailorQuotation);
  document.querySelector("#tailorQuotationDialog")?.addEventListener("close", closeTailorQuotation);
  document.querySelector("#tailorQuotationForm")?.addEventListener("input", updateQuotationTotals);
  document.querySelector("#tailorQuotationForm")?.addEventListener("submit", submitTailorQuotation);
  updateQuotationTotals();
  document.addEventListener("portalready", () => {
    if (started) return;
    started = true;
    authUnsubscribe = onAuthStateChanged(auth, (user) => {
      bookingUnsubscribe?.();
      bookingImagesUnsubscribe?.();
      paymentAttemptsUnsubscribe?.();
      if (!user) return;
      tailorBookings = [];
      referenceImages = new Map();
      paymentAttempts = [];
      bookingUnsubscribe = onSnapshot(
        query(collection(db, "bookings"), where("tailorId", "==", user.uid), orderBy("createdAt", "desc")),
        async (snapshot) => {
          tailorBookings = snapshot.docs.map((bookingDoc) => ({ id: bookingDoc.id, ...bookingDoc.data() }));
          await renderTailorBookings(tailorBookings, referenceImages, paymentAttempts, {
            containerId, mode, bookingId, limit,
          });
        },
        (error) => renderBookingError(containerId, error)
      );
      bookingImagesUnsubscribe = onSnapshot(
        query(collection(db, "bookingImages"), where("tailorId", "==", user.uid)),
        async (snapshot) => {
          referenceImages = new Map(snapshot.docs.map((imageDoc) => [imageDoc.data().bookingId, imageDoc.data()]));
          await renderTailorBookings(tailorBookings, referenceImages, paymentAttempts, {
            containerId, mode, bookingId, limit,
          });
        },
        (error) => renderBookingError(containerId, error)
      );
      paymentAttemptsUnsubscribe = onSnapshot(
        query(collection(db, "payments"), where("tailorId", "==", user.uid)),
        (snapshot) => {
          paymentAttempts = snapshot.docs.map((paymentDoc) => ({
            id: paymentDoc.id,
            ...paymentDoc.data(),
          }));
          void renderTailorBookings(tailorBookings, referenceImages, paymentAttempts, {
            containerId, mode, bookingId, limit,
          });
        },
        (error) => renderBookingError(containerId, error)
      );
    });
  });
  window.addEventListener("beforeunload", () => {
    bookingUnsubscribe?.();
    bookingImagesUnsubscribe?.();
    paymentAttemptsUnsubscribe?.();
    authUnsubscribe?.();
  }, { once: true });
  document.querySelector("#tailorBookingFilter")?.addEventListener("change", () => {
    const filter = document.querySelector("#tailorBookingFilter").value;
    document.querySelectorAll("[data-tailor-booking]").forEach((card) => {
      card.hidden = Boolean(filter) && card.dataset.status !== filter;
    });
  });
}

async function renderTailorBookings(bookings, referenceImages, paymentAttempts, options = {}) {
  const containerId = options.containerId || "tailor-bookings";
  const container = document.querySelector(`#${containerId}`);
  if (!container) return;
  setMetric("tailor-stat-total", bookings.length);
  setMetric("tailor-stat-pending", bookings.filter((booking) => ["Booking Received"].includes(booking.status)).length);
  setMetric("tailor-stat-progress", bookings.filter((booking) => ["Accepted", "In Progress", "Stitching in Progress"].includes(booking.status)).length);
  setMetric("tailor-stat-completed", bookings.filter((booking) => ["Completed", "Delivered"].includes(booking.status)).length);
  let visibleBookings = bookings;
  if (options.mode === "requests") {
    visibleBookings = visibleBookings.filter(
      (booking) => booking.status === "Booking Received",
    );
  } else if (options.mode === "orders") {
    visibleBookings = visibleBookings.filter((booking) =>
      [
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
        "Completed",
        "Delivered",
      ].includes(booking.status),
    );
  } else if (options.mode === "quotations") {
    visibleBookings = visibleBookings.filter((booking) =>
      canManageTailorQuotation(booking),
    );
  } else if (options.mode === "details") {
    visibleBookings = options.bookingId
      ? visibleBookings.filter((booking) => booking.id === options.bookingId)
      : [];
  }
  if (options.limit) visibleBookings = visibleBookings.slice(0, options.limit);
  if (!visibleBookings.length) {
    const emptyCopy = options.mode === "requests"
      ? ["No booking requests", "New customer requests assigned to this boutique will appear here."]
      : options.mode === "orders"
        ? ["No accepted orders", "Accepted and active orders will appear here."]
        : options.mode === "quotations"
          ? ["No quotations", "Accepted bookings that need quotations will appear here."]
          : options.mode === "details"
            ? ["Order not found", "Open an order from My Orders to view its details."]
            : ["No incoming bookings", "New customer requests assigned to this boutique will appear here."];
    container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="inbox"></i><h3>${emptyCopy[0]}</h3><p>${emptyCopy[1]}</p></div>`;
    if (window.lucide) window.lucide.createIcons();
    return;
  }
  const rendered = await Promise.all(visibleBookings.map(async (booking) => tailorBookingCard(
    booking,
    referenceImages,
    latestTailorPaymentAttempt(paymentAttempts, booking.id),
    options,
    latestTailorPaymentAttempt(paymentAttempts, booking.id, "balance"),
  )));
  container.innerHTML = rendered.join("");
  bindBookingAvatarButtons(container, visibleBookings);
  container.querySelectorAll("[data-view-tailor-booking]").forEach((button) => {
    button.addEventListener("click", async () => {
      const booking = visibleBookings.find((item) => item.id === button.dataset.viewTailorBooking);
      if (!booking) return;
      await openTailorBookingDetails(
        container.parentElement,
        booking,
        referenceImages.get(booking.id),
        latestTailorPaymentAttempt(paymentAttempts, booking.id),
        latestTailorPaymentAttempt(paymentAttempts, booking.id, "balance"),
      );
    });
  });
  container.querySelectorAll("[data-tailor-action]").forEach((button) => {
    button.addEventListener("click", () => tailorAction(button));
  });
  container.querySelectorAll("[data-fabric-action]").forEach((button) => {
    button.addEventListener("click", () => tailorFabricAction(button));
  });
  container.querySelectorAll("[data-open-quotation]").forEach((button) => {
    button.addEventListener("click", () => {
      const booking = visibleBookings.find((item) => item.id === button.dataset.bookingId);
      if (booking) openTailorQuotation(booking);
    });
  });
  if (window.lucide) window.lucide.createIcons();
}
function canManageTailorQuotation(booking) {
  const status = String(booking.status || "")
    .trim()
    .toLowerCase();

  const quotationStatus = String(booking.quotationStatus || "")
    .trim()
    .toLowerCase();

  const eligibleStatuses = [
    "accepted",
    "in progress",
    "measurements received",
    "fabric received",
    "cutting started",
    "stitching in progress"
  ];

  return quotationStatus !== "accepted" &&
    (
      eligibleStatuses.includes(status) ||
      ["sent", "changes requested", "rejected"].includes(quotationStatus)
    );
}
async function tailorBookingCard(booking, referenceImages, paymentAttempt, options = {}, balancePaymentAttempt = null) {
  if (options.mode !== "details") {
    const status = booking.status || "Booking Received";
    return `<article class="booking-card" data-tailor-booking data-status="${escapeHtml(status)}">
      <div class="booking-card-header"><div><span class="booking-id">${escapeHtml(booking.id)}</span><h3>${escapeHtml(booking.dressType || "Custom garment")}</h3></div><span class="booking-status ${statusClass(status)}">${escapeHtml(status)}</span></div>
      <dl class="booking-details booking-summary-details">
        <div><dt>Customer</dt><dd>${escapeHtml(booking.customerDetails?.fullName || "Customer")}</dd></div>
        <div><dt>Boutique</dt><dd>${escapeHtml(booking.tailorName || "Your boutique")}</dd></div>
        <div><dt>Booking date</dt><dd>${formatDate(booking.createdAt)}</dd></div>
        <div><dt>Delivery date</dt><dd>${escapeHtml(booking.expectedDeliveryDate || "Not set")}</dd></div>
        <div><dt>Order amount</dt><dd>${Number.isFinite(booking.totalAmount) ? formatQuotationCurrency(booking.totalAmount) : "Not quoted"}</dd></div>
        <div><dt>Payment</dt><dd>${escapeHtml(booking.paymentStatus || "Not due")}</dd></div>
      </dl>
      <div class="booking-card-actions"><button class="btn btn-secondary" type="button" data-view-tailor-booking="${escapeHtml(booking.id)}"><i data-lucide="eye"></i>View details</button>
      <a class="btn btn-secondary" href="/messages.html?bookingId=${encodeURIComponent(booking.id)}"><i data-lucide="message-circle"></i>Chat with customer</a></div>
    </article>`;
  }
  const customer = booking.customerDetails || {};
  const customerAddress = [customer.address, customer.city, customer.state, customer.pincode]
    .filter(Boolean)
    .join(", ");
  const status = booking.status || "Booking Received";
  const canUpdateProgress =
    !["Booking Received", "Rejected", "Cancelled"].includes(status)
    && !booking.deliveryAcceptanceStatus;
  const deliveryAcceptanceLabel = {
    awaiting_customer: "Pending customer confirmation",
    accepted: "Customer confirmed",
    auto_accepted: "Automatically confirmed",
    disputed: "Disputed — awaiting admin review",
    dispute_rejected: "Dispute reviewed",
    dispute_upheld: "Delivery issue upheld — payout on hold",
  }[booking.deliveryAcceptanceStatus] || "";
  return `<article class="booking-card" data-tailor-booking data-status="${escapeHtml(status)}">
    <div class="booking-card-header"><div><span class="booking-id">${escapeHtml(booking.id)}</span><h3>${escapeHtml(booking.dressType || "Custom garment")}</h3></div><span class="booking-status ${statusClass(status)}">${escapeHtml(status)}</span></div>
    <dl class="booking-details">
      <div><dt>Customer</dt><dd>${escapeHtml(customer.fullName || "Customer")}</dd></div>
      <div><dt>Phone</dt><dd>${escapeHtml(customer.phone || "Not provided")}</dd></div>
      <div><dt>Email</dt><dd>${escapeHtml(customer.email || "Not provided")}</dd></div>
      <div><dt>Address</dt><dd>${escapeHtml(customerAddress || "Not provided")}</dd></div>
    </dl>
    ${garmentRequestDetails(booking, referenceImages)}
    ${booking.deliveryAcceptanceStatus ? `<section class="booking-request-panel"><h4>Delivery confirmation</h4><dl class="booking-details"><div><dt>Acceptance status</dt><dd>${escapeHtml(deliveryAcceptanceLabel || booking.deliveryAcceptanceStatus)}</dd></div><div><dt>Delivered at</dt><dd>${escapeHtml(booking.deliveredAt ? formatDate(booking.deliveredAt) : "—")}</dd></div><div><dt>Payout status</dt><dd>${escapeHtml(booking.payoutStatus || "Awaiting settlement eligibility")}</dd></div></dl></section>` : ""}
    ${fabricArrangementPanel(booking, "tailor")}
    ${snapshotRows(booking.measurementSnapshot)}
    ${status === "Booking Received" ? `<div class="booking-actions"><button class="btn btn-primary" type="button" data-tailor-action="accept" data-booking-id="${escapeHtml(booking.id)}">Accept</button><button class="btn btn-secondary" type="button" data-tailor-action="reject" data-booking-id="${escapeHtml(booking.id)}">Reject</button></div>` : ""}
    ${quotationPanel(booking, "tailor")}
    ${tailorPaymentPanel(booking, paymentAttempt)}
    ${tailorBalanceRequestMarkup(booking, balancePaymentAttempt || paymentAttempt)}
    ${options.mode === "details" ? "" : `<a class="btn btn-secondary" href="/tailor/order-details.html?id=${encodeURIComponent(booking.id)}"><i data-lucide="calendar-days"></i>View details</a>`}
    <a class="btn btn-secondary" href="/messages.html?bookingId=${encodeURIComponent(booking.id)}"><i data-lucide="message-circle"></i>Chat with customer</a>
 ${
   canManageTailorQuotation(booking)
     ? `<button class="btn btn-primary"
      type="button"
      data-open-quotation
      data-booking-id="${escapeHtml(booking.id)}">
      ${
        booking.quotationStatus === "Sent"
          ? "Edit Quotation"
          : "Create Quotation"
      }
    </button>`
     : ""
 }
    ${canUpdateProgress ? `<div class="booking-status-controls"><label>Stitching stage<select data-stage>${stages.map((stageOption) => `<option ${stageOption === (booking.stage || "Booking Confirmed") ? "selected" : ""}>${stageOption}</option>`).join("")}</select></label><label>Progress notes<input data-progress value="${escapeHtml(booking.progressNotes || "")}" maxlength="500"></label><button class="btn btn-secondary" type="button" data-tailor-action="update" data-booking-id="${escapeHtml(booking.id)}">Update progress</button></div>` : ""}
  </article>`;
}

async function openTailorBookingDetails(host, booking, referenceImage, paymentAttempt, balancePaymentAttempt) {
  let designImage = null;
  let fabricTracking = null;
  let settlement = null;
  let payoutHistory = [];
  try {
    designImage = await loadBookingDesignImage(booking);
  } catch (error) {
    console.error(`Could not load the selected design for booking ${booking.id}:`, error);
    showToast("The selected design preview could not be loaded.", "error");
  }
  try {
    fabricTracking = await loadBookingFabricTracking(booking, "tailor", auth.currentUser?.uid || "");
  } catch (error) {
    console.error(`Could not load fabric tracking for booking ${booking.id}:`, error);
    showToast("Fabric tracking details could not be loaded.", "error");
  }
  try {
    const acceptance = String(booking.deliveryAcceptanceStatus || "")
      .trim()
      .toLowerCase()
      .replace(/[\s_-]/g, "");
    if (["accepted", "autoaccepted"].includes(acceptance)) {
      const settlementSnapshot = await getDoc(doc(db, "tailorSettlements", booking.id));
      if (settlementSnapshot.exists()) {
        settlement = settlementSnapshot.data();
        const historySnapshot = await getDocs(
          collection(db, "tailorSettlements", booking.id, "payoutHistory"),
        );
        payoutHistory = historySnapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
      }
    }
  } catch (error) {
    console.error(`Could not load payout details for booking ${booking.id}:`, error);
    showToast("Payout details could not be loaded.", "error");
  }

  const customer = booking.customerDetails || {};
  const extraMarkup = `
    ${booking.deliveryAcceptanceStatus ? `<section class="booking-detail-section"><h3>Delivery confirmation</h3><p>${escapeHtml(booking.deliveryAcceptanceStatus)}${booking.deliveredAt ? ` · ${formatDate(booking.deliveredAt)}` : ""}</p></section>` : ""}
    ${fabricArrangementPanel(booking, "tailor", true)}
    ${booking.status === "Booking Received" ? `<div class="booking-card-actions"><button class="btn btn-primary" type="button" data-tailor-action="accept" data-booking-id="${escapeHtml(booking.id)}">Accept booking</button><button class="btn btn-secondary" type="button" data-tailor-action="reject" data-booking-id="${escapeHtml(booking.id)}">Reject</button></div>` : ""}
    ${canManageTailorQuotation(booking) ? `<button class="btn btn-primary" type="button" data-open-quotation data-booking-id="${escapeHtml(booking.id)}">${booking.quotationStatus === "Sent" ? "Edit quotation" : "Create quotation"}</button>` : ""}
    ${quotationPanel(booking, "tailor")}
    ${tailorPaymentPanel(booking, paymentAttempt)}
    ${tailorBalanceRequestMarkup(booking, balancePaymentAttempt || paymentAttempt)}
    ${canUpdateTailorProgress(booking) ? `<section class="booking-detail-section"><h3>Stitching progress</h3><div class="booking-status-controls"><label>Stitching stage<select data-stage>${stages.map((stageOption) => `<option ${stageOption === (booking.stage || "Booking Confirmed") ? "selected" : ""}>${stageOption}</option>`).join("")}</select></label><label>Progress notes<input data-progress value="${escapeHtml(booking.progressNotes || "")}" maxlength="500"></label><button class="btn btn-secondary" type="button" data-tailor-action="update" data-booking-id="${escapeHtml(booking.id)}">Update progress</button></div></section>` : ""}
    <section class="booking-detail-section"><h3>Contact</h3><a class="btn btn-secondary" href="/messages.html?bookingId=${encodeURIComponent(booking.id)}">Chat with customer</a></section>`;
  const dialog = showBookingDetailsDialog(
    host,
    booking.id,
    booking.dressType || "Custom garment",
    renderBookingDetails(booking, {
      customer,
      tailor: { shopName: booking.tailorName || "Your boutique" },
      referenceImage,
      designImage,
      fabricTracking,
      settlement,
      payoutHistory,
      extraMarkup,
    }),
  );
  bindBookingAvatarButtons(dialog, [booking]);
  dialog.querySelectorAll("[data-tailor-action]").forEach((button) => {
    button.addEventListener("click", () => tailorAction(button));
  });
  dialog.querySelectorAll("[data-fabric-action]").forEach((button) => {
    button.addEventListener("click", () => tailorFabricAction(button));
  });
  dialog.querySelectorAll("[data-open-quotation]").forEach((button) => {
    button.addEventListener("click", () => openTailorQuotation(booking));
  });
}

function canUpdateTailorProgress(booking) {
  return !["Booking Received", "Rejected", "Cancelled"].includes(booking.status)
    && !booking.deliveryAcceptanceStatus;
}

export function tailorPaymentPanel(booking, paymentAttempt = null) {
  const payment = tailorPaymentDetails(booking, paymentAttempt);
  return `<section class="quotation-summary booking-payment-summary">
    <div class="quotation-heading"><h4>Booking Payment Details</h4><span class="booking-status ${statusClass(payment.paymentStatus)}">${escapeHtml(payment.paymentStatus)}</span></div>
    <dl class="quotation-breakdown">
      <div><dt>Customer Name</dt><dd>${escapeHtml(booking.customerDetails?.fullName || "Customer")}</dd></div>
      <div><dt>Booking ID</dt><dd>${escapeHtml(booking.id || "Not available")}</dd></div>
      <div><dt>Total quotation amount</dt><dd>${payment.totalAmount === null ? "Not set" : formatQuotationCurrency(payment.totalAmount)}</dd></div>
      <div><dt>Advance paid</dt><dd>${formatQuotationCurrency(payment.advanceAmountReceived)}</dd></div>
      <div><dt>Remaining balance</dt><dd>${payment.remainingAmount === null ? "Not set" : formatQuotationCurrency(payment.remainingAmount)}</dd></div>
      <div><dt>Payment date</dt><dd>${payment.paymentDate ? formatDate(payment.paymentDate) : "Not recorded"}</dd></div>
      <div><dt>Razorpay transaction ID</dt><dd>${escapeHtml(payment.transactionId || "Not available")}</dd></div>
    </dl>
  </section>`;
}


function tailorBalanceRequestMarkup(booking, paymentAttempt = null) {
  const payment = tailorPaymentDetails(booking, paymentAttempt);

  const balance = payment.remainingAmount;
  const balancePaymentCaptured =
    isSuccessfulPaymentAttempt(paymentAttempt)
    && paymentAttempt?.paymentType === "balance";
  const balanceReceived =
    booking.balancePaymentStatus === "Paid"
    || ["captured", "Captured"].includes(booking.balancePaymentStatus)
    || ["Balance Paid", "Fully Paid", "captured", "Captured"].includes(booking.paymentStatus)
    || balancePaymentCaptured
    || (Number.isFinite(Number(booking.balancePaidAmount))
      && Number(booking.balancePaidAmount) > 0);

  if (balanceReceived) {
    const receivedAmount = Number.isFinite(Number(booking.balancePaidAmount))
      ? Number(booking.balancePaidAmount)
      : (Number.isFinite(Number(paymentAttempt?.amount)) ? Number(paymentAttempt.amount) : balance);
    return `
      <div class="booking-payment-request">
        <span class="booking-status booking-status-success">
          Balance Payment Received
        </span>
        ${receivedAmount > 0 ? `<p>Amount collected: ${escapeHtml(formatQuotationCurrency(receivedAmount))}</p>` : ""}
      </div>`;
  }

  // Check both saved stage and status.
  const eligibleStages = ["Ready for Trial", "Ready for Delivery"];
  const eligible = [booking.stage, booking.status].some((value) =>
    eligibleStages.includes(String(value || "").trim()),
  );

  // Use the same payment calculation as Booking Payment Details.
  const advanceCaptured =
    payment.paymentStatus === "Paid" && payment.advanceAmountReceived > 0;

  const requestActive =
    booking.balancePaymentRequested === true ||
    ["Requested", "Pending"].includes(booking.balancePaymentStatus);

  if (!eligible || !advanceCaptured || !(balance > 0)) {
    return "";
  }

  if (requestActive) {
    return `
      <div class="booking-payment-request">
        <span class="booking-status">
          Balance Payment Requested
        </span>
      </div>`;
  }

  return auth.currentUser?.uid === booking.tailorId
    ? `
      <div class="booking-payment-request">
        <button
          class="btn btn-primary"
          type="button"
          data-tailor-action="request-balance"
          data-booking-id="${escapeHtml(booking.id)}">
          Request Balance Payment – ${escapeHtml(formatQuotationCurrency(balance))}
        </button>
      </div>`
    : "";
}


function fabricArrangementPanel(booking, viewer, controlsOnly = false) {
  const arrangement = booking.fabricArrangement;
  if (!arrangement || typeof arrangement !== "object") return "";
  const status = arrangement.status || "Awaiting Handover";
  const details = [
    ["Fabric provider", arrangement.provider],
    ["Handover method", arrangement.method],
    ["Handover status", status]
  ];
  if (arrangement.method === "Visit Boutique") {
    details.push(["Boutique address", arrangement.boutiqueAddress], ["Instructions", arrangement.boutiqueInstructions]);
  } else if (arrangement.method === "Boutique Pickup") {
    details.push(
      ["Pickup address", arrangement.pickupAddress],
      ["Preferred pickup date", arrangement.preferredPickupDate],
      ["Contact number", arrangement.contactNumber],
      ["Pickup notes", arrangement.pickupNotes],
      ["Pickup decision", arrangement.pickupDecision === "Not Required" ? "" : arrangement.pickupDecision],
      ["Scheduled pickup date", arrangement.pickupDate]
    );
  } else if (arrangement.method === "Courier Delivery") {
    details.push(
      ["Courier company", arrangement.courierCompany],
      ["Tracking number", arrangement.trackingNumber],
      ["Dispatch date", arrangement.dispatchDate],
      ["Courier notes", arrangement.courierNotes]
    );
  }
  const rows = controlsOnly ? "" : details
    .filter(([, value]) => value !== "")
    .map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(displayValue(value))}</dd></div>`)
    .join("");
  return `<section class="booking-request-panel fabric-handover-panel">
    <h4>${controlsOnly ? "Fabric handover actions" : "Fabric Arrangement"}</h4>
    ${rows ? `<dl class="booking-details booking-request-details">${rows}</dl>` : ""}
    ${!controlsOnly && arrangement.issueNotes ? `<p class="fabric-issue-note"><strong>Issue reported:</strong> ${escapeHtml(arrangement.issueNotes)}</p>` : ""}
    ${viewer === "tailor" ? tailorFabricControls(booking.id, arrangement) : ""}
  </section>`;
}

function tailorFabricControls(bookingId, arrangement) {
  const status = arrangement.status || "Awaiting Handover";
  const active = !["Fabric Received"].includes(status);
  if (!active) {
    return `<p class="fabric-received-note">Fabric receipt confirmed${arrangement.receivedAt ? ` on ${formatDate(arrangement.receivedAt)}` : ""}.</p>`;
  }
  const pickupRequest = arrangement.method === "Boutique Pickup" && status === "Pickup Requested";
  const canReceive = arrangement.method === "Boutique Pickup"
    ? ["Pickup Scheduled", "Issue Reported"].includes(status) && arrangement.pickupDecision === "Accepted"
    : arrangement.method === "Courier Delivery"
      ? ["In Transit", "Issue Reported"].includes(status)
      : ["Awaiting Handover", "Issue Reported"].includes(status);
  const canReportIssue = status !== "Issue Reported"
    && !(arrangement.method === "Boutique Pickup" && status === "Pickup Requested");
  const today = new Date().toISOString().slice(0, 10);
  return `<div class="fabric-tailor-controls">
    ${pickupRequest ? `<label class="field"><span>Pickup date</span><input type="date" data-fabric-pickup-date min="${today}" value="${escapeHtml(arrangement.preferredPickupDate || "")}" required></label>
      <div class="booking-actions"><button class="btn btn-primary" type="button" data-fabric-action="schedule-pickup" data-booking-id="${escapeHtml(bookingId)}">Accept &amp; schedule pickup</button>
      <button class="btn btn-secondary" type="button" data-fabric-action="reject-pickup" data-booking-id="${escapeHtml(bookingId)}">Reject pickup</button></div>` : ""}
    ${canReceive ? `<button class="btn btn-primary" type="button" data-fabric-action="receive-fabric" data-booking-id="${escapeHtml(bookingId)}">Confirm fabric received</button>` : ""}
    ${canReportIssue ? `<label class="field"><span>Issue details (required to report or reject)</span><textarea data-fabric-issue-notes maxlength="500" placeholder="Describe the issue"></textarea></label>
      <button class="btn btn-secondary" type="button" data-fabric-action="report-fabric-issue" data-booking-id="${escapeHtml(bookingId)}">Report issue</button>` : ""}
  </div>`;
}

async function tailorFabricAction(button) {
  const bookingId = button.dataset.bookingId;
  const action = button.dataset.fabricAction;
  const card = button.closest(".booking-card, .booking-details-dialog");
  setButtonLoading(button, true, "Saving");
  try {
    const bookingSnapshot = await getDoc(doc(db, "bookings", bookingId));
    if (!bookingSnapshot.exists()) throw new Error("This booking is no longer available.");
    const booking = bookingSnapshot.data();
    const currentUser = auth.currentUser;
    if (!currentUser || booking.tailorId !== currentUser.uid) {
      throw new Error("Only the assigned tailor can update fabric handover.");
    }
    const current = booking.fabricArrangement;
    if (!current || typeof current !== "object") throw new Error("Fabric arrangement details are unavailable.");
    const updated = { ...current };
    const issueNotes = card.querySelector("[data-fabric-issue-notes]")?.value.trim() || "";

    if (action === "schedule-pickup") {
      const pickupDate = card.querySelector("[data-fabric-pickup-date]")?.value || "";
      const today = new Date().toISOString().slice(0, 10);
      if (!pickupDate || pickupDate < today) throw new Error("Choose a valid pickup date.");
      updated.status = "Pickup Scheduled";
      updated.pickupDecision = "Accepted";
      updated.pickupDate = pickupDate;
      updated.issueNotes = "";
    } else if (action === "reject-pickup" || action === "report-fabric-issue") {
      if (issueNotes.length < 3 || issueNotes.length > 500) throw new Error("Enter issue details between 3 and 500 characters.");
      updated.status = "Issue Reported";
      updated.issueNotes = issueNotes;
      if (action === "reject-pickup") {
        if (current.method !== "Boutique Pickup" || current.status !== "Pickup Requested") {
          throw new Error("This pickup request can no longer be rejected.");
        }
        updated.pickupDecision = "Rejected";
        updated.pickupDate = "";
      }
    } else if (action === "receive-fabric") {
      const canReceive = current.method === "Boutique Pickup"
        ? ["Pickup Scheduled", "Issue Reported"].includes(current.status) && current.pickupDecision === "Accepted"
        : current.method === "Courier Delivery"
          ? ["In Transit", "Issue Reported"].includes(current.status)
          : ["Awaiting Handover", "Issue Reported"].includes(current.status);
      if (!canReceive || current.status === "Fabric Received") {
        throw new Error("Fabric can only be confirmed received after the handover is ready.");
      }
      updated.status = "Fabric Received";
      updated.receivedAt = serverTimestamp();
      updated.receivedBy = currentUser.uid;
    } else {
      throw new Error("Unsupported fabric handover action.");
    }

    await updateDoc(doc(db, "bookings", bookingId), {
      fabricArrangement: updated,
      updatedAt: serverTimestamp()
    });
    showToast(action === "receive-fabric" ? "Fabric receipt confirmed." : "Fabric handover updated.", "success");
  } catch (error) {
    showToast(error.message || "Fabric handover could not be updated.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function tailorAction(button) {
  const bookingId = button.dataset.bookingId;
  const action = button.dataset.tailorAction;
  setButtonLoading(button, true, action === "update" ? "Updating" : "Saving");
  try {
    if (action === "accept") {
      await updateDoc(doc(db, "bookings", bookingId), {
        status: "Accepted",
        stage: "Booking Confirmed",
        updatedAt: serverTimestamp()
      });
      showToast("Booking accepted.", "success");
    } else if (action === "request-balance") {
      await requestBalancePayment(bookingId);
      showToast("Balance payment requested.", "success");
    } else if (action === "reject") {
      await updateBookingAndReleaseAppointment(bookingId, "Rejected");
      showToast("Booking rejected.", "success");
    } else {
      const card = button.closest(".booking-card, .booking-details-dialog");
      if (!card) throw new Error("The order progress controls are unavailable.");
      const stage = card.querySelector("[data-stage]").value;
      const progressNotes = card.querySelector("[data-progress]").value.trim();
      if (!stages.includes(stage)) throw new Error("Choose a valid order stage.");
      const bookingSnapshot = await getDoc(doc(db, "bookings", bookingId));
      if (!bookingSnapshot.exists()) throw new Error("Booking not found.");
      const booking = bookingSnapshot.data();
      if (!auth.currentUser || booking.tailorId !== auth.currentUser.uid) {
        throw new Error("You do not own this booking.");
      }
      if (stage === "Delivered") {
        const token = await auth.currentUser.getIdToken();
        const response = await fetch(`${paymentApiBaseUrl()}/api/bookings/${encodeURIComponent(bookingId)}/delivered`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: "{}",
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result?.error?.message || "Delivery could not be recorded.");
        showToast("Order marked delivered. Customer confirmation started.", "success");
        return;
      }
      const status = stage === "Delivered" || stage === "Completed" || stage === "Ready for Delivery"
        ? stage
        : "In Progress";
      await updateDoc(doc(db, "bookings", bookingId), {
        status,
        stage,
        progressNotes,
        updatedAt: serverTimestamp()
      });
      showToast("Stitching progress updated.", "success");
    }
  } catch (error) {
    showToast(error.message || "The booking could not be updated.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function openTailorQuotation(booking) {
  const dialog = document.querySelector("#tailorQuotationDialog");
  const form = document.querySelector("#tailorQuotationForm");
  if (!dialog || !form) return;
  dialog.querySelector("h2").textContent = booking.quotationStatus ? "Edit quotation" : "Create quotation";
  form.dataset.bookingId = booking.id;
  const amounts = Array.isArray(booking.quotationItems)
    ? Object.fromEntries(booking.quotationItems.map((item) => [item.key, item.amount]))
    : Object.fromEntries(["stitchingCharges", "designCharges", "fabricCharges", "deliveryCharges"]
      .map((key) => [key, booking[key]]));
  ["stitchingCharges", "designCharges", "fabricCharges", "deliveryCharges"].forEach((key) => {
    form.elements.namedItem(key).value = amounts[key] ?? "";
  });
  form.elements.namedItem("advancePercentage").value = booking.advancePercentage ?? 30;
  form.elements.namedItem("estimatedCompletionDays").value = booking.estimatedCompletionDays ?? "";
  form.elements.namedItem("notes").value = booking.pricingNotes || booking.quotationNotes || "";
  updateQuotationTotals();
  dialog.showModal();
}

function closeTailorQuotation() {
  const form = document.querySelector("#tailorQuotationForm");
  if (form) delete form.dataset.bookingId;
  const dialog = document.querySelector("#tailorQuotationDialog");
  if (dialog?.open) dialog.close();
}

function updateQuotationTotals() {
  const form = document.querySelector("#tailorQuotationForm");
  if (!form) return;
  const amountKeys = ["stitchingCharges", "designCharges", "fabricCharges", "deliveryCharges"];
  const total = amountKeys.reduce((sum, key) => {
    const amount = Number(form.elements.namedItem(key).value);
    return sum + (Number.isFinite(amount) && amount >= 0 ? amount : 0);
  }, 0);
  const percentage = Number(form.elements.namedItem("advancePercentage").value);
  const validPercentage = Number.isFinite(percentage) && percentage >= 0 && percentage <= 100
    ? percentage
    : 0;
  const advance = Math.round(total * validPercentage) / 100;
  form.elements.namedItem("totalAmount").value = formatQuotationCurrency(total);
  form.elements.namedItem("advanceAmount").value = formatQuotationCurrency(advance);
  form.elements.namedItem("remainingAmount").value = formatQuotationCurrency(total - advance);
}

async function submitTailorQuotation(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const submitButton = form.querySelector("[type='submit']");
  const bookingId = form.dataset.bookingId;
  if (!bookingId) {
    showToast("Open a booking before sending a quotation.", "error");
    return;
  }
  const amountLabels = {
    stitchingCharges: "Stitching charges",
    designCharges: "Design charges",
    fabricCharges: "Fabric charges",
    deliveryCharges: "Delivery charges"
  };
  const amountKeys = Object.keys(amountLabels);
  const amountCents = Object.fromEntries(amountKeys.map((key) => {
    const amount = Number(form.elements.namedItem(key).value);
    return [key, Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : NaN];
  }));
  const advancePercentage = Number(form.elements.namedItem("advancePercentage").value);
  const estimatedCompletionDays = Number(form.elements.namedItem("estimatedCompletionDays").value);
  if (Object.values(amountCents).some((amount) => !Number.isSafeInteger(amount))
    || !Number.isFinite(advancePercentage) || advancePercentage < 0 || advancePercentage > 100
    || !Number.isInteger(estimatedCompletionDays) || estimatedCompletionDays < 1 || estimatedCompletionDays > 3650) {
    showToast("Enter valid quotation amounts, advance percentage, and completion days.", "error");
    return;
  }
  const totalCents = Object.values(amountCents).reduce((sum, amount) => sum + amount, 0);
  if (!Number.isSafeInteger(totalCents)) {
    showToast("The quotation total is too large.", "error");
    return;
  }
  const roundedAdvancePercentage = Math.round(advancePercentage * 100) / 100;
  const advanceCents = Math.round(totalCents * roundedAdvancePercentage / 100);
  const quotationItems = amountKeys.map((key) => ({
    key,
    label: amountLabels[key],
    amount: amountCents[key] / 100
  }));
  const totalAmount = totalCents / 100;
  const advanceAmount = advanceCents / 100;
  const remainingAmount = (totalCents - advanceCents) / 100;
  const pricingNotes = form.elements.namedItem("notes").value.trim();
  const submissionId = createSubmissionId();
  const bookingRef = doc(db, "bookings", bookingId);
  const notificationRef = doc(collection(db, "notifications"));
  setButtonLoading(submitButton, true, "Sending quotation");
  try {
    await runTransaction(db, async (transaction) => {
      const bookingSnapshot = await transaction.get(bookingRef);
      if (!bookingSnapshot.exists()) throw new Error("Booking not found.");
      const booking = bookingSnapshot.data();
      if (booking.tailorId !== auth.currentUser?.uid) {
        throw new Error("This booking belongs to another tailor.");
      }
     const canSend =
       [
         "Accepted",
         "In Progress",
         "Measurements Received",
         "Fabric Received",
         "Cutting Started",
         "Stitching in Progress",
       ].includes(booking.status) &&
       (!booking.quotationStatus ||
         ["Changes Requested", "Rejected"].includes(booking.quotationStatus));
      const canEdit = booking.status === "Quotation Sent" && booking.quotationStatus === "Sent";
      if (!canSend && !canEdit) {
        throw new Error("A quotation can only be sent for an accepted booking before customer acceptance.");
      }
      if (canEdit) {
        const previousItems = Array.isArray(booking.quotationItems) ? booking.quotationItems : [];
        const unchanged = totalAmount === booking.totalAmount
          && roundedAdvancePercentage === booking.advancePercentage
          && estimatedCompletionDays === booking.estimatedCompletionDays
          && pricingNotes === (booking.pricingNotes || booking.quotationNotes || "")
          && quotationItems.every((item) =>
            previousItems.some((previous) => previous.key === item.key && previous.amount === item.amount)
          );
        if (unchanged) throw new Error("This quotation has already been sent.");
      }

      const userId = auth.currentUser?.uid;
      if (!userId) throw new Error("Sign in again before sending the quotation.");
      const quotationVersion = (Number(booking.quotationVersion) || 0) + 1;
      transaction.update(bookingRef, {
        quotationBookingId: bookingId,
        quotationVisibility: "customer",
        stitchingCharges: amountCents.stitchingCharges / 100,
        designCharges: amountCents.designCharges / 100,
        fabricCharges: amountCents.fabricCharges / 100,
        deliveryCharges: amountCents.deliveryCharges / 100,
        quotationStatus: "Sent",
        quotationItems,
        totalAmount,
        advancePercentage: roundedAdvancePercentage,
        advanceAmount,
        remainingAmount,
        estimatedCompletionDays,
        quotationNotes: pricingNotes,
        pricingNotes,
        quotationTailorId: userId,
        quotationCustomerId: booking.customerId,
        quotationCreatedAt: booking.quotationCreatedAt || serverTimestamp(),
        quotationUpdatedAt: serverTimestamp(),
        quotationSentAt: serverTimestamp(),
        quotationVersion,
        quotationSubmissionId: submissionId,
        paymentStatus: "Not Due",
        status: "Quotation Sent",
        updatedAt: serverTimestamp()
      });
      transaction.set(notificationRef, {
        userId: booking.customerId,
        recipientId: booking.customerId,
        customerId: booking.customerId,
        tailorId: userId,
        bookingId,
        type: "quotation_received",
        title: "Quotation Received",
        message: `Your tailor sent a quotation for booking ${bookingId}. Total: INR ${totalAmount.toFixed(2)}.`,
        quotationStatus: "Sent",
        quotationVersion,
        read: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    });
    document.querySelector("#tailorQuotationDialog").close();
    showToast("Quotation sent to the customer.", "success");
  } catch (error) {
    showToast(error.message || "The quotation could not be sent.", "error");
  } finally {
    setButtonLoading(submitButton, false);
  }
}

export async function respondToQuotation(button) {
  const action = button.dataset.quotationResponse;
  const bookingId = button.dataset.bookingId;
  if (!bookingId || !["accept", "reject", "request_changes"].includes(action)) {
    showToast("This quotation response is invalid.", "error");
    return;
  }
  const busyLabel = action === "accept" ? "Accepting" : action === "reject" ? "Rejecting" : "Requesting changes";
  setButtonLoading(button, true, busyLabel);
  try {
    const bookingRef = doc(db, "bookings", bookingId);
    await runTransaction(db, async (transaction) => {
      const bookingSnapshot = await transaction.get(bookingRef);
      if (!bookingSnapshot.exists()) throw new Error("Booking not found.");
      const booking = bookingSnapshot.data();
      if (booking.customerId !== auth.currentUser?.uid) {
        throw new Error("This booking belongs to another customer.");
      }
      if (booking.quotationStatus !== "Sent" || booking.status !== "Quotation Sent") {
        throw new Error("There is no pending quotation to respond to.");
      }
      const accepted = action === "accept";
      const rejected = action === "reject";
      transaction.update(bookingRef, {
        quotationStatus: accepted ? "Accepted" : rejected ? "Rejected" : "Changes Requested",
        quotationResponseAt: serverTimestamp(),
        paymentStatus: accepted ? "Awaiting Payment" : "Not Due",
        status: accepted ? "Awaiting Payment" : "Accepted",
        ...(accepted ? { quotationAcceptedAt: serverTimestamp() } : {}),
        updatedAt: serverTimestamp()
      });
    });
    const message = action === "accept"
      ? "Quotation accepted."
      : action === "reject"
        ? "Quotation rejected."
        : "Changes requested from the tailor.";
    showToast(message, "success");
  } catch (error) {
    showToast(error.message || "Your quotation response could not be saved.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

export function quotationPanel(booking, viewer) {
 if (!booking.quotationStatus) {
   return viewer === "tailor"
     ? `<section class="quotation-summary">
        <div class="quotation-heading">
          <h4>Quotation</h4>
          <span class="booking-status booking-status-pending">
            Not Created
          </span>
        </div>
        <p>No quotation has been created for this booking yet.</p>
      </section>`
     : "";
 }
  const quotationItems = Array.isArray(booking.quotationItems)
    ? booking.quotationItems.filter((item) => item && typeof item === "object" && !Array.isArray(item))
    : ["stitchingCharges", "designCharges", "fabricCharges", "deliveryCharges"]
      .filter((key) => typeof booking[key] === "number")
      .map((key) => ({ key, amount: booking[key] }));
  const actions = viewer === "customer" && booking.quotationStatus === "Sent"
    ? `<div class="booking-actions"><button class="btn btn-primary" type="button" data-quotation-response="accept" data-booking-id="${escapeHtml(booking.id)}">Accept Quotation</button><button class="btn btn-secondary" type="button" data-quotation-response="reject" data-booking-id="${escapeHtml(booking.id)}">Reject Quotation</button><button class="btn btn-secondary" type="button" data-quotation-response="request_changes" data-booking-id="${escapeHtml(booking.id)}">Request Changes</button></div>`
    : "";
  const payButton = viewer === "customer"
    && booking.quotationStatus === "Accepted"
    && [undefined, null, "Not Due", "Awaiting Payment"].includes(booking.paymentStatus)
    ? `<div class="booking-actions"><button class="btn btn-primary" type="button" data-pay-quotation data-booking-id="${escapeHtml(booking.id)}">Pay Advance · ${formatQuotationCurrency(booking.advanceAmount)}</button></div>`
    : "";
  return `<section class="quotation-summary" data-quotation-status="${escapeHtml(booking.quotationStatus)}">
    <div class="quotation-heading"><h4>Quotation</h4><span class="booking-status ${statusClass(booking.quotationStatus)}">${escapeHtml(viewer === "tailor" && booking.quotationStatus === "Sent" ? "Sent to Customer" : booking.quotationStatus)}</span></div>
    ${viewer === "customer" && booking.quotationStatus === "Sent" ? `<p class="quotation-received" role="status"><strong>Quotation Received.</strong> Review the complete pricing below and respond when ready.</p>` : ""}
    <dl class="quotation-breakdown">
      ${quotationItems.map((item) => `<div><dt>${escapeHtml(item.label || item.key || "Charge")}</dt><dd>${formatQuotationCurrency(item.amount)}</dd></div>`).join("")}
      <div class="quotation-total"><dt>Total amount</dt><dd>${formatQuotationCurrency(booking.totalAmount)}</dd></div>
      <div><dt>Advance (${escapeHtml(booking.advancePercentage)}%)</dt><dd>${formatQuotationCurrency(booking.advanceAmount)}</dd></div>
      <div><dt>Remaining balance</dt><dd>${formatQuotationCurrency(booking.remainingAmount)}</dd></div>
      <div><dt>Estimated completion</dt><dd>${escapeHtml(booking.estimatedCompletionDays)} days</dd></div>
      <div><dt>Quotation sent</dt><dd>${formatDate(booking.quotationSentAt || booking.quotationCreatedAt)}</dd></div>
      ${viewer === "customer" ? `<div><dt>Payment status</dt><dd>${escapeHtml(booking.paymentStatus || "Not due")}</dd></div>` : ""}
    </dl>
    ${booking.pricingNotes || booking.quotationNotes ? `<p class="quotation-notes"><strong>Pricing notes</strong><br>${escapeHtml(booking.pricingNotes || booking.quotationNotes)}</p>` : ""}
    ${actions}${payButton}
  </section>`;
}

function formatQuotationCurrency(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  }).format(Number(value) || 0);
}

function createSubmissionId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function initAdminBookings() {
  if (!db || !auth) return;
  let started = false;
  let allBookings = [];
  const customerId = new URLSearchParams(window.location.search).get("customerId") || "";
  const searchInput = document.querySelector("#adminBookingSearch");
  if (searchInput && customerId) searchInput.value = customerId;
  document.addEventListener("portalready", () => {
    if (started) return;
    started = true;
    onSnapshot(query(collection(db, "bookings"), orderBy("createdAt", "desc")), async (snapshot) => {
      allBookings = snapshot.docs.map((bookingDoc) => ({ id: bookingDoc.id, ...bookingDoc.data() }));
      await populateAdminTailorFilter(allBookings);
      renderAdminBookings(allBookings);
    }, (error) => renderBookingError("admin-bookings", error));
  });
  ["adminBookingSearch", "adminBookingStatus", "adminBookingTailor", "adminBookingDate"].forEach((id) => {
    document.querySelector(`#${id}`)?.addEventListener("input", () => renderAdminBookings(allBookings));
  });
}

async function populateAdminTailorFilter(bookings) {
  const select = document.querySelector("#adminBookingTailor");
  if (!select) return;
  const ids = [...new Set(bookings.map((booking) => booking.tailorId).filter(Boolean))];
  const names = await Promise.all(ids.map(async (tailorId) => {
    try {
      const snapshot = await getDoc(doc(db, "tailors", tailorId));
      return [tailorId, snapshot.exists() ? (snapshot.data().shopName || tailorId) : tailorId];
    } catch {
      return [tailorId, tailorId];
    }
  }));
  const current = select.value;
  select.innerHTML = `<option value="">All tailors</option>${names.map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("")}`;
  select.value = names.some(([id]) => id === current) ? current : "";
}

async function renderAdminBookings(bookings) {
  const container = document.querySelector("#admin-bookings");
  if (!container) return;
  const search = (document.querySelector("#adminBookingSearch")?.value || "").trim().toLowerCase();
  const status = document.querySelector("#adminBookingStatus")?.value || "";
  const tailorId = document.querySelector("#adminBookingTailor")?.value || "";
  const date = document.querySelector("#adminBookingDate")?.value || "";
  const searchable = await Promise.all(bookings.map(async (booking) => {
    const [customerSnapshot, tailorSnapshot] = await Promise.all([
      booking.customerId ? getDoc(doc(db, "users", booking.customerId)).catch(() => null) : null,
      booking.tailorId ? getDoc(doc(db, "tailors", booking.tailorId)).catch(() => null) : null
    ]);
    return {
      ...booking,
      _customerName: booking.customerDetails?.fullName
        || (customerSnapshot?.exists?.() ? (customerSnapshot.data().fullName || "") : ""),
      _tailorName: tailorSnapshot?.exists?.() ? (tailorSnapshot.data().shopName || "") : (booking.tailorName || "")
    };
  }));
  const filtered = searchable.filter((booking) => {
    const idMatch = booking.id.toLowerCase().includes(search);
    const customerMatch = (booking.customerId || "").toLowerCase().includes(search)
      || (booking._customerName || "").toLowerCase().includes(search);
    const searchMatch = !search || idMatch || customerMatch;
    const statusMatch = !status || booking.status === status;
    const tailorMatch = !tailorId || booking.tailorId === tailorId;
    let dateMatch = true;
    if (date) {
      const created = toDate(booking.createdAt);
      dateMatch = Boolean(created) && created.toISOString().slice(0, 10) === date;
    }
    return searchMatch && statusMatch && tailorMatch && dateMatch;
  });
  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><h3>No bookings match</h3><p>Change the search or filters.</p></div>`;
    return;
  }
  const cards = await Promise.all(filtered.map(async (booking) => {
    const [customerSnapshot, tailorSnapshot] = await Promise.all([
      booking.customerId ? getDoc(doc(db, "users", booking.customerId)).catch(() => null) : null,
      booking.tailorId ? getDoc(doc(db, "tailors", booking.tailorId)).catch(() => null) : null
    ]);
    const customer = booking.customerDetails
      || (customerSnapshot?.exists?.() ? customerSnapshot.data() : {});
    const tailor = tailorSnapshot?.exists?.() ? tailorSnapshot.data() : {};
    const customerAddress = [customer.address, customer.city, customer.state, customer.pincode]
      .filter(Boolean)
      .join(", ");
    return `<article class="booking-card">
      <div class="booking-card-header"><div><span class="booking-id">${escapeHtml(booking.id)}</span><h3>${escapeHtml(booking.dressType || "Custom garment")}</h3></div><span class="booking-status ${statusClass(booking.status)}">${escapeHtml(booking.status || "Booking Received")}</span></div>
      <dl class="booking-details">
        <div><dt>Customer</dt><dd>${escapeHtml(customer.fullName || booking.customerId || "Unknown")}</dd></div>
        <div><dt>Customer email</dt><dd>${escapeHtml(customer.email || "Not provided")}</dd></div>
        <div><dt>Customer phone</dt><dd>${escapeHtml(customer.phone || "Not provided")}</dd></div>
        <div><dt>Customer address</dt><dd>${escapeHtml(customerAddress || "Not provided")}</dd></div>
        <div><dt>Tailor</dt><dd>${escapeHtml(tailor.shopName || booking.tailorName || booking.tailorId || "Unknown")}</dd></div>
        <div><dt>Booking date</dt><dd>${formatDate(booking.createdAt)}</dd></div>
        <div><dt>Delivery</dt><dd>${escapeHtml(booking.expectedDeliveryDate || "Not set")}</dd></div>
        <div><dt>Stage</dt><dd>${escapeHtml(booking.stage || "Booking Confirmed")}</dd></div>
      </dl>
      ${snapshotRows(booking.measurementSnapshot)}
    </article>`;
  }));
  container.innerHTML = cards.join("");
}

function garmentRequestDetails(booking, referenceImages) {
  const design = booking.referenceDesign || {};
  const selectedDesign = booking.selectedDesign || null;
  const imageDocumentId = typeof design === "object" ? design.imageDocumentId : "";
  const uploadedImage = referenceImages.get(imageDocumentId || booking.id);
  const uploadedImageUrl = safeImageDataUrl(uploadedImage?.imageDataUrl);
  const referenceUrl = safeHttpUrl(typeof design === "string" ? design : design.url);
  const referenceMarkup = uploadedImageUrl
    ? `<div class="booking-reference-preview"><img src="${escapeHtml(uploadedImageUrl)}" alt="Uploaded reference design" loading="lazy"><span>Uploaded reference image</span></div>`
    : referenceUrl
      ? `<div class="booking-reference-preview"><img src="${escapeHtml(referenceUrl)}" alt="Reference design preview" loading="lazy"><a href="${escapeHtml(referenceUrl)}" target="_blank" rel="noopener noreferrer">Open reference image</a></div>`
      : `<p>No reference image provided</p>`;

  return `<section class="booking-request-panel">
    <h4>Garment request</h4>
    <dl class="booking-details booking-request-details">
      <div><dt>Dress type</dt><dd>${escapeHtml(displayValue(booking.dressType))}</dd></div>
      ${
        selectedDesign
          ? `<div>
         <dt>Selected gallery design</dt>
         <dd>
           <strong>${escapeHtml(selectedDesign.title || "Selected design")}</strong>
           <br>
           ${escapeHtml(selectedDesign.category || "")}
         </dd>
       </div>`
          : ""
      }
      <div><dt>Fabric type</dt><dd>${escapeHtml(displayValue(booking.fabricType))}</dd></div>
      <div><dt>Colour</dt><dd>${escapeHtml(displayValue(booking.colour))}</dd></div>
      <div><dt>Quantity</dt><dd>${escapeHtml(displayValue(booking.quantity))}</dd></div>
      <div><dt>Estimated budget</dt><dd>${escapeHtml(displayBudget(booking.estimatedBudget))}</dd></div>
      <div><dt>Expected delivery date</dt><dd>${escapeHtml(displayValue(booking.expectedDeliveryDate))}</dd></div>
      <div><dt>Sleeve type</dt><dd>${escapeHtml(displayValue(booking.sleeveType))}</dd></div>
      <div><dt>Neck design</dt><dd>${escapeHtml(displayValue(booking.neckDesign))}</dd></div>
      <div class="booking-request-wide"><dt>Additional requirements</dt><dd>${escapeHtml(displayValue(booking.additionalRequirements))}</dd></div>
      <div class="booking-request-wide"><dt>Reference design</dt><dd>${referenceMarkup}</dd></div>
    </dl>
  </section>`;
}

function snapshotRows(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return `<section class="booking-measurements"><strong>Measurement details</strong><p>Not provided</p></section>`;
  }
  const measurements = snapshot.measurements && typeof snapshot.measurements === "object"
    ? Object.entries(snapshot.measurements)
    : [];
  const measurementUnit = snapshot.measurementUnit === "in"
    ? "inches"
    : snapshot.measurementUnit === "cm" ? "cm" : "Not provided";
  const unitSuffix = measurementUnit === "Not provided" ? "" : ` ${measurementUnit}`;
  const calibrationHeight = displayValue(snapshot.heightCm);

  return `<section class="booking-measurements">
    <strong>Measurement snapshot</strong>
    <div class="measurement-snapshot-meta">
      <span><b>Profile name:</b> ${escapeHtml(displayValue(snapshot.profileName))}</span>
      <span><b>Measurement dress type:</b> ${escapeHtml(displayValue(snapshot.dressType))}</span>
      <span><b>Measurement unit:</b> ${escapeHtml(measurementUnit)}</span>
      <span><b>Verification status:</b> ${escapeHtml(displayValue(snapshot.verificationStatus))}</span>
      <span><b>Calibration height:</b> ${escapeHtml(calibrationHeight)}${calibrationHeight === "Not provided" ? "" : " cm"}</span>
    </div>
    <div class="measurement-values">
      ${measurements.length ? measurements.map(([key, value]) => {
        const verification = snapshot.confidenceStatus?.[key]
          ? displayValue(snapshot.confidenceStatus[key])
          : snapshot.measurementSources?.[key] === "customer-verified" ? "customer-verified" : "Unverified";
        const source = displayValue(snapshot.measurementSources?.[key]);
        const estimate = snapshot.estimatedMeasurements?.[key];
        const hasEstimate = estimate !== null && estimate !== undefined && estimate !== ""
          && Number.isFinite(Number(estimate));
        const estimateLabel = key === "overallBodyHeight" ? "Calibration estimate" : "AI estimate";
        return `<div class="measurement-entry">
          <strong>${escapeHtml(key.replace(/([A-Z])/g, " $1").trim())}: ${escapeHtml(value)}${unitSuffix}</strong>
          <span>Verification: ${escapeHtml(verification)}</span>
          <span>Source: ${escapeHtml(source)}</span>
          ${hasEstimate ? `<span>${estimateLabel}: ${escapeHtml(estimate)}${unitSuffix}</span>` : ""}
        </div>`;
      }).join("") : `<p>Not provided</p>`}
    </div>
  </section>`;
}

function displayValue(value) {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) {
    return "Not provided";
  }
  return String(value);
}

function displayBudget(value) {
  if (value === null || value === undefined || value === "") return "Not provided";
  const amount = Number(value);
  return Number.isFinite(amount) ? formatQuotationCurrency(amount) : "Not provided";
}

function safeHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function safeImageDataUrl(value) {
  return typeof value === "string"
    && /^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/]+=*$/i.test(value)
    ? value
    : "";
}

function statusClass(status) {
  if (["Rejected", "Cancelled", "Failed", "Review Required"].includes(status)) return "booking-status-danger";
  if (["Completed", "Delivered", "Paid"].includes(status)) return "booking-status-success";
  if (["Booking Received", "Pending", "Awaiting Payment"].includes(status)) return "booking-status-pending";
  return "booking-status-active";
}

function formatDate(value) {
  const date = toDate(value);
  return date ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(date) : "Not available";
}

function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function setMetric(id, value) {
  const element = document.querySelector(`#${id}`);
  if (element) element.textContent = String(value);
}

function renderBookingError(containerId, error) {
  const container = document.querySelector(`#${containerId}`);
  if (container) container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><h3>Bookings could not be loaded</h3><p>${escapeHtml(error.message)}</p></div>`;
}
