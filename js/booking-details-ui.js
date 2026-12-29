import { escapeHtml, formatCurrency } from "./utils.js";

export function showBookingDetailsDialog(host, bookingId, title, content) {
  let dialog = Array.from(host.children).find((child) =>
    child.matches("[data-booking-details-dialog]"),
  );

  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.className = "booking-details-dialog";
    dialog.dataset.bookingDetailsDialog = "";
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog || event.target.closest("[data-close-booking-details]")) {
        dialog.close();
      }
    });
    dialog.addEventListener("close", () => {
      dialog.querySelector("[data-booking-details-content]")?.replaceChildren();
    });
    host.append(dialog);
  }

  dialog.innerHTML = `
    <header class="booking-details-dialog-header">
      <div><span class="eyebrow">Booking ${escapeHtml(bookingId)}</span><h2>${escapeHtml(title || "Order details")}</h2></div>
      <button class="icon-btn" type="button" data-close-booking-details aria-label="Close booking details"><i data-lucide="x"></i></button>
    </header>
    <div class="booking-details-dialog-content" data-booking-details-content>${content}</div>
  `;
  if (!dialog.open) dialog.showModal();
  if (window.lucide) window.lucide.createIcons();
  return dialog;
}

export function renderBookingDetails(booking, {
  customer = booking.customerDetails || {},
  tailor = {},
  referenceImage = null,
  designImage = null,
  fabricTracking = null,
  settlement = null,
  paymentLedger = [],
  payoutHistory = [],
  extraMarkup = "",
} = {}) {
  const orderAmount = booking.totalQuotationAmount ?? booking.totalAmount;
  const customerAddress = [customer.address, customer.city, customer.state, customer.pincode]
    .filter(Boolean)
    .join(", ");
  const tailorAddress = [tailor.address, tailor.city, tailor.state, tailor.pincode]
    .filter(Boolean)
    .join(", ");
  const fabricArrangement = objectRows(booking.fabricArrangement);
  const images = referenceImages(booking, referenceImage, designImage);
  const ledgerCommission = sumLedgerPaise(paymentLedger, "commissionAmountPaise");
  const ledgerTailorShare = sumLedgerPaise(paymentLedger, "tailorSharePaise");
  const commissionPaise = settlement?.commissionPaise ?? ledgerCommission;
  const tailorPayablePaise = settlement?.tailorPayablePaise ?? ledgerTailorShare;
  const commissionPercent = settlement?.commissionPercent
    ?? settlement?.commissionPercentage
    ?? paymentLedger.find((entry) => Number.isFinite(entry.commissionPercentage))?.commissionPercentage;
  const paymentRows = [
    ["Order amount", currencyValue(orderAmount)],
    ["Payment status", booking.paymentStatus || booking.balancePaymentStatus],
    ["Advance paid", currencyValue(booking.advanceAmount)],
    ["Balance paid", currencyValue(booking.balancePaidAmount)],
    ["Balance remaining", currencyValue(booking.remainingAmount)],
    ["Platform commission", paiseValue(commissionPaise) || currencyValue(booking.commissionAmount)],
    ["Commission rate", commissionPercent === undefined ? "" : `${commissionPercent}%`],
    ["Tailor net payable", paiseValue(tailorPayablePaise) || currencyValue(booking.tailorPayableAmount)],
    ["Payout status", settlement?.payoutStatus || booking.payoutStatus],
    ["Payment released", settlement?.payoutDate || settlement?.payoutApprovedAt || booking.payoutDate],
    ["Payment reference", settlement?.payoutReference || settlement?.payoutTransactionId || booking.payoutReference],
    ["Payment approved by", settlement?.payoutApprovedBy],
  ];

  return `
    <div class="booking-details-sections">
      ${section("Booking information", [
        ["Booking ID", booking.id],
        ["Booking date", dateValue(booking.createdAt)],
        ["Current status", booking.status],
        ["Order stage", booking.stage],
        ["Expected delivery", booking.expectedDeliveryDate],
        ["Order amount", currencyValue(orderAmount)],
      ])}
      ${section("Customer & tailor", [
        ["Customer name", customer.fullName || booking.customerName],
        ["Customer phone", customer.phone],
        ["Customer email", customer.email],
        ["Customer address", customerAddress],
        ["Boutique", tailor.shopName || booking.tailorName],
        ["Tailor name", tailor.fullName || tailor.ownerName],
        ["Tailor phone", tailor.phone || tailor.contactNumber],
        ["Tailor email", tailor.email],
        ["Boutique address", tailorAddress],
      ])}
      ${section("Garment details", [
        ["Dress type", booking.dressType],
        ["Selected design", booking.selectedDesign?.title || booking.designName],
        ["Design category", booking.selectedDesign?.category],
        ["Fabric type", booking.fabricType],
        ["Fabric colour", booking.colour],
        ["Quantity", booking.quantity],
        ["Sleeve type", booking.sleeveType],
        ["Neck design", booking.neckDesign],
        ["Estimated budget", currencyValue(booking.estimatedBudget)],
        ["Additional requirements", booking.additionalRequirements || booking.requirements],
      ])}
      ${measurementSection(booking.measurementSnapshot, booking.id)}
      ${fabricArrangement.length ? section("Fabric arrangement", fabricArrangement) : ""}
      ${fabricTracking ? fabricTrackingSections(fabricTracking) : ""}
      ${imageSection(images, booking)}
      ${section("Delivery information", [
        ["Delivery address", displayValue(booking.deliveryAddress) || customerAddress],
        ["Expected delivery", booking.expectedDeliveryDate],
        ["Delivery status", booking.deliveryStatus || booking.status],
        ["Customer confirmation", booking.deliveryAcceptanceStatus || booking.acceptanceStatus],
        ["Confirmation date", booking.customerAcceptedAt || booking.deliveryAcceptedAt || booking.autoAcceptedAt],
        ["Confirmation deadline", booking.deliveryAcceptanceDeadline || booking.acceptanceDeadline],
        ["Delivered at", booking.deliveredAt || booking.deliveryDate],
        ["Dispute status", booking.deliveryDisputeStatus],
        ["Delivery issue", booking.deliveryDisputeReason || booking.deliveryIssueReason],
        ["Disputed at", booking.deliveryDisputedAt],
      ])}
      ${section("Payment information", paymentRows)}
      ${payoutHistory.length ? section("Payment transaction history", payoutHistory.map((record) => [
        `${record.paymentType || record.action || record.type || "Payment"} · ${dateValue(record.capturedAt || record.createdAt) || "Date not recorded"}`,
        [
          paiseValue(record.capturedAmountPaise ?? record.amountPaise) || currencyValue(record.amount),
          record.paymentStatus || record.status,
          record.razorpayPaymentId || record.transactionId || record.reference,
        ].filter(Boolean).join(" · "),
      ])) : ""}
      ${extraMarkup}
    </div>
  `;
}

function sumLedgerPaise(records, key) {
  let total = 0;
  let found = false;
  for (const record of records) {
    if (!Number.isSafeInteger(record[key]) || record[key] < 0) continue;
    total += record[key];
    if (!Number.isSafeInteger(total)) return null;
    found = true;
  }
  return found ? total : null;
}

function fabricTrackingSections(tracking) {
  const fabricRows = objectRows(tracking.fabric);
  if (tracking.provider) fabricRows.unshift(["Fabric provider", tracking.provider]);
  if (tracking.customerPhotos?.length) {
    fabricRows.push(["Customer fabric photos", tracking.customerPhotos.map((photo) => photo.filename || "Fabric photo").join(", ")]);
  }
  const statusRows = [
    ["Handover status", tracking.status],
    ["Procurement status", tracking.procurementStatus],
    ["Inspection status", tracking.inspectionStatus],
    ["Stitching status", tracking.stitchingStatus],
    ["Delivery status", tracking.deliveryStatus],
    ["Received quantity", tracking.actualReceivedQuantity],
    ["Issue type", tracking.issueType],
    ["Issue description", tracking.issueDescription],
  ];
  const history = Array.isArray(tracking.timeline) ? tracking.timeline : [];
  return `${fabricRows.length ? section("Fabric details", fabricRows) : ""}
    ${section("Fabric tracking", statusRows)}
    ${history.length ? section("Fabric handover history", history.map((entry) => [
      `${entry.kind || "Update"} · ${entry.status || "Status"} · ${dateValue(entry.at) || "Date not recorded"}`,
      entry.note || "",
    ])) : ""}`;
}

function section(title, rows) {
  const visibleRows = rows.filter(([, value]) => value !== null && value !== undefined && value !== "");
  return `<section class="booking-detail-section"><h3>${escapeHtml(title)}</h3><dl>${visibleRows.length
    ? visibleRows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(displayValue(value))}</dd></div>`).join("")
    : `<div><dt>Details</dt><dd>Not provided</dd></div>`}</dl></section>`;
}

function measurementSection(snapshot, bookingId) {
  const directMeasurements = snapshot?.measurements;
  const savedMeasurements = directMeasurements && typeof directMeasurements === "object"
    && Object.keys(directMeasurements).length
    ? directMeasurements
    : snapshot?.avatarParameters?.measurements;
  const measurements = savedMeasurements && typeof savedMeasurements === "object"
    ? Object.entries(savedMeasurements)
    : [];
  const rawUnit = snapshot?.measurementUnit || snapshot?.unit
    || snapshot?.avatarParameters?.measurementUnit || snapshot?.avatarParameters?.unit || "";
  const unit = rawUnit === "in" ? "inches" : rawUnit;
  const height = snapshot?.heightCm ?? snapshot?.height ?? snapshot?.avatarParameters?.heightCm;
  const rows = measurements.map(([name, value]) => {
    const estimate = snapshot.estimatedMeasurements?.[name];
    const confidence = snapshot.confidenceStatus?.[name]
      || snapshot.measurementSources?.[name]
      || "";
    return `<div class="booking-measurement-value"><dt>${escapeHtml(humanize(name))}</dt><dd>${escapeHtml(displayValue(value))}${unit ? ` ${escapeHtml(unit)}` : ""}</dd>${confidence ? `<small>${escapeHtml(humanize(confidence))}</small>` : ""}${estimate !== undefined && estimate !== null && estimate !== "" ? `<small>Estimate: ${escapeHtml(displayValue(estimate))}${unit ? ` ${escapeHtml(unit)}` : ""}</small>` : ""}</div>`;
  }).join("");
  const hasSavedAvatarData = measurements.length > 0
    || height !== null && height !== undefined && height !== "";

  return `<section class="booking-detail-section"><h3>Measurements</h3>
    ${snapshot ? `<p class="booking-measurement-meta">${escapeHtml(snapshot.profileName || "Booking measurement snapshot")} · ${escapeHtml(snapshot.dressType || "Custom garment")} · ${escapeHtml(unit || "Unit not specified")}${height !== null && height !== undefined && height !== "" ? ` · Height: ${escapeHtml(displayValue(height))} cm` : ""}${snapshot.verificationStatus ? ` · ${escapeHtml(humanize(snapshot.verificationStatus))}` : ""}</p>` : ""}
    <dl class="booking-measurement-grid">${rows || `<div><dt>Measurements</dt><dd>Not provided for this booking.</dd></div>`}</dl>
    ${snapshot && hasSavedAvatarData ? `<button class="btn btn-secondary booking-avatar-open" type="button" data-open-booking-avatar data-booking-avatar-id="${escapeHtml(bookingId)}"><i data-lucide="scan-face"></i>View 3D avatar</button>` : ""}
  </section>`;
}

function imageSection(images, booking) {
  const emptyMessage = booking.selectedDesign
    ? `The preview for ${booking.selectedDesign.title || "the selected design"} is unavailable.`
    : booking.referenceDesign?.imageDocumentId
      ? "The uploaded reference image could not be loaded."
      : "No reference images were attached to this booking.";
  return `<section class="booking-detail-section"><h3>Reference images</h3>
    ${images.length ? `<div class="booking-reference-gallery">${images.map((image) => `
      <a href="${escapeHtml(image.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${escapeHtml(image.label)} in a new tab">
        <img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.label)}" loading="lazy">
        <span>${escapeHtml(image.label)}</span>
      </a>`).join("")}</div>` : `<p class="booking-detail-muted">${escapeHtml(emptyMessage)}</p>`}
  </section>`;
}

function referenceImages(booking, uploadedImage, designImage) {
  const candidates = [];
  const add = (label, value) => {
    const url = safeImageUrl(value);
    if (url && !candidates.some((candidate) => candidate.url === url)) candidates.push({ label, url });
  };
  const reference = booking.referenceDesign;
  if (typeof reference === "string") add("Reference design", reference);
  else if (reference && typeof reference === "object") {
    add("Reference design", reference.url || reference.imageUrl || reference.imageDataUrl);
  }
  add("Uploaded reference", uploadedImage?.imageDataUrl);
  add(booking.selectedDesign?.title || "Selected design", designImage?.imageDataUrl || booking.selectedDesign?.imageDataUrl);
  if (Array.isArray(booking.referenceImages)) {
    booking.referenceImages.forEach((image, index) => {
      const source = typeof image === "string" ? image : image?.url || image?.imageUrl || image?.imageDataUrl;
      add(image?.title || `Reference image ${index + 1}`, source);
    });
  }
  return candidates;
}

function objectRows(value, prefix = "") {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const label = prefix ? `${prefix} · ${humanize(key)}` : humanize(key);
    if (child && typeof child === "object" && typeof child.toDate !== "function" && !Array.isArray(child)) {
      return objectRows(child, label);
    }
    if (child === null || child === undefined || child === "") return [];
    return [[label, Array.isArray(child) ? child.map(displayValue).join(", ") : displayValue(child)]];
  });
}

function currencyValue(value) {
  if (value === null || value === undefined || value === "") return "";
  const amount = Number(value);
  return Number.isFinite(amount) ? formatCurrency(amount) : "";
}

function paiseValue(value) {
  return Number.isSafeInteger(value) ? formatCurrency(value / 100) : "";
}

function dateValue(value) {
  if (!value) return "";
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime())
    ? displayValue(value)
    : new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function displayValue(value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value?.toDate === "function") return dateValue(value);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function humanize(value) {
  return String(value || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (letter) => letter.toUpperCase());
}

function safeImageUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  if (/^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/]+=*$/i.test(value)) return value;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
