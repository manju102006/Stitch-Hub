import { auth, db, storage } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  getBlob,
  ref,
  uploadBytes,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { escapeHtml, setButtonLoading, showToast } from "./utils.js";

const photoObjectUrls = new WeakMap();
const photoRenderGenerations = new WeakMap();

const nextTrackingStatus = {
  Received: "Under Inspection",
  "Under Inspection": "Inspection Completed",
  "Inspection Completed": "Stitching Started",
  "Stitching Started": "Stitching Completed",
  "Stitching Completed": "Ready for Delivery",
  "Ready for Delivery": "Delivered",
};

const nextProcurementStatus = {
  Requested: "Sourcing",
  Sourcing: "Procured",
  Procured: "Ready for Stitching",
};

export function initCustomerFabricTracking() {
  initTrackingFeed("customer");
}

export function initTailorFabricTracking() {
  initTrackingFeed("tailor");
}

function initTrackingFeed(role) {
  const selector = role === "customer"
    ? "#customer-fabric-tracking"
    : "#tailor-fabric-tracking";
  const container = document.querySelector(selector);
  if (!container) {
    console.error("[FabricTracking] Dashboard container is missing.", {
      role,
      selector,
    });
    return;
  }
  if (!db || !auth) {
    showTrackingLoadError(container, new Error("Firebase Auth or Firestore is not initialized."), {
      role,
      operation: "initialize",
      ownerField: role === "customer" ? "customerId" : "tailorId",
    });
    return;
  }

  let authUnsubscribe;
  let trackingUnsubscribe;
  let started = false;
  let currentUser = null;
  const ownerField = role === "customer" ? "customerId" : "tailorId";

  const subscribeToTracking = (user) => {
    trackingUnsubscribe?.();
    trackingUnsubscribe = null;
    currentUser = user;
    if (!user) {
      container.innerHTML = `<p class="fabric-tracking-empty">Sign in to view fabric tracking.</p>`;
      return;
    }

    container.innerHTML = `<p class="fabric-tracking-loading" role="status">Loading fabric tracking...</p>`;
    const trackingQuery = query(
      collection(db, "fabricTracking"),
      where(ownerField, "==", user.uid),
      orderBy("createdAt", "desc"),
    );
    try {
      trackingUnsubscribe = onSnapshot(
        trackingQuery,
        (snapshot) => {
          renderTrackingRecords(container, snapshot.docs.map((item) => ({
            id: item.id,
            ...item.data(),
          })), role).catch((error) => {
            showTrackingLoadError(container, error, {
              role,
              ownerField,
              userId: user.uid,
              operation: "render",
            });
          });
        },
        (error) => {
          trackingUnsubscribe = null;
          showTrackingLoadError(container, error, {
            role,
            ownerField,
            userId: user.uid,
            operation: "listen",
          });
        },
      );
    } catch (error) {
      showTrackingLoadError(container, error, {
        role,
        ownerField,
        userId: user.uid,
        operation: "query",
      });
    }
  };

  const startAfterPortalReady = () => {
    if (started) return;
    started = true;
    authUnsubscribe = onAuthStateChanged(
      auth,
      subscribeToTracking,
      (error) => showTrackingLoadError(container, error, {
        role,
        ownerField,
        operation: "authenticate",
      }),
    );
  };

  document.addEventListener("portalready", startAfterPortalReady, { once: true });
  if (document.documentElement.dataset.authReady === "true") {
    startAfterPortalReady();
  }

  container.addEventListener("click", (event) => {
    const retryButton = event.target instanceof Element
      ? event.target.closest("[data-tracking-retry]")
      : null;
    if (retryButton && currentUser) {
      subscribeToTracking(currentUser);
      return;
    }
    if (role === "tailor") {
      const button = event.target.closest("[data-tracking-action]");
      if (button) updateTracking(button);
    }
  });

  window.addEventListener("beforeunload", () => {
    trackingUnsubscribe?.();
    authUnsubscribe?.();
  }, { once: true });
}

function showTrackingLoadError(container, error, context) {
  const code = error?.code || "unknown";
  console.error("[FabricTracking] Failed to load tracking records.", {
    ...context,
    firebaseCode: code,
    message: error?.message || String(error),
  }, error);

  let explanation = "Check your connection and Firebase configuration, then retry.";
  if (code.endsWith("permission-denied")) {
    explanation = "Firestore denied this query. Check the deployed rules and this account's access to the assigned record.";
  } else if (code.endsWith("failed-precondition")) {
    explanation = "Firestore requires a query index. Deploy the indexes from firestore.indexes.json.";
  } else if (code.endsWith("unauthenticated")) {
    explanation = "Your sign-in session has expired. Sign in again to continue.";
  } else if (code.endsWith("unavailable")) {
    explanation = "Firestore is temporarily unavailable. Check your connection and retry.";
  }

  container.innerHTML = `<div class="fabric-tracking-error" role="alert">
    <p>Fabric tracking could not be loaded. ${explanation}</p>
    <p class="fabric-tracking-error-code">Firebase error: ${escapeHtml(code)}</p>
    <button class="btn btn-secondary" type="button" data-tracking-retry>Retry</button>
  </div>`;
}

async function renderTrackingRecords(container, records, role) {
  const generation = (photoRenderGenerations.get(container) || 0) + 1;
  photoRenderGenerations.set(container, generation);
  const objectUrls = new Set();
  if (!records.length) {
    releasePhotoUrls(photoObjectUrls.get(container));
    photoObjectUrls.set(container, objectUrls);
    container.innerHTML = `<p class="fabric-tracking-empty">${role === "customer"
      ? "Fabric tracking details will appear here after you submit a booking."
      : "Customer fabric records and tailor procurement requests will appear here."}</p>`;
    return;
  }

  const cards = await Promise.all(records.map(async (record) => {
    const [customerPhotos, receiptPhotos] = await Promise.all([
      renderPhotos(record.customerPhotos, "Customer fabric photo", objectUrls),
      renderPhotos(record.receiptPhotos, "Received fabric photo", objectUrls),
    ]);
    return role === "customer"
      ? customerTrackingCard(record, customerPhotos, receiptPhotos)
      : tailorTrackingCard(record, customerPhotos, receiptPhotos);
  }));
  if (photoRenderGenerations.get(container) !== generation) {
    releasePhotoUrls(objectUrls);
    return;
  }
  releasePhotoUrls(photoObjectUrls.get(container));
  photoObjectUrls.set(container, objectUrls);
  container.innerHTML = cards.join("");

  container.querySelectorAll(".fabric-tracking-photos img").forEach((image) => {
    image.addEventListener("error", () => {
      const placeholder = document.createElement("span");
      placeholder.className = "fabric-photo-unavailable";
      placeholder.textContent = "Photo unavailable";
      image.replaceWith(placeholder);
    }, { once: true });
  });
  if (window.lucide) window.lucide.createIcons();
}

async function renderPhotos(photos, altPrefix, objectUrls) {
  if (!Array.isArray(photos) || !photos.length) {
    return `<span class="fabric-photo-unavailable">No photos uploaded</span>`;
  }
  const rendered = await Promise.all(photos.map(async (photo) => {
    try {
      const blob = await getBlob(ref(storage, photo.path));
      const url = URL.createObjectURL(blob);
      objectUrls.add(url);
      return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener"><img src="${escapeHtml(url)}" alt="${escapeHtml(photo.filename || altPrefix)}" loading="lazy"></a>`;
    } catch (error) {
      console.error("Fabric photo could not be loaded:", error);
      return `<span class="fabric-photo-unavailable">${escapeHtml(photo.filename || "Photo unavailable")}</span>`;
    }
  }));
  return rendered.join("");
}

function releasePhotoUrls(urls) {
  if (!urls) return;
  urls.forEach((url) => URL.revokeObjectURL(url));
  urls.clear();
}

function customerTrackingCard(record, customerPhotos, receiptPhotos) {
  const fabric = record.fabric || {};
  const tailorProvided = record.provider === "Boutique";
  const timeline = renderTimeline(record.timeline);
  return `<article class="fabric-tracking-card">
    <header class="fabric-tracking-card-header">
      <div><span class="eyebrow">Tracking ID ${escapeHtml(record.trackingId || record.id)}</span><h3>Booking ${escapeHtml(record.bookingId)}</h3></div>
      <span class="fabric-tracking-status">${escapeHtml(record.status)}</span>
    </header>
    <dl class="fabric-tracking-details">
      <div><dt>Fabric provider</dt><dd>${tailorProvided ? "Tailor provides fabric" : "Customer provides fabric"}</dd></div>
      <div><dt>Tailor</dt><dd>${escapeHtml(record.tailorName || "Assigned tailor")}</dd></div>
      <div><dt>Fabric name</dt><dd>${escapeHtml(fabric.name || "Not specified")}</dd></div>
      <div><dt>Colour</dt><dd>${escapeHtml(fabric.colour || "Not specified")}</dd></div>
      ${!tailorProvided ? `<div><dt>Quantity</dt><dd>${escapeHtml(fabric.quantity)} ${escapeHtml(fabric.unit)}</dd></div>
        <div><dt>Expected handover</dt><dd>${escapeHtml(fabric.expectedHandoverDate || "Not set")}</dd></div>
        <div class="fabric-tracking-details-wide"><dt>Description</dt><dd>${escapeHtml(fabric.description || "Not provided")}</dd></div>` : ""}
      <div><dt>Actual quantity received</dt><dd>${record.actualReceivedQuantity == null ? "Not received" : `${escapeHtml(record.actualReceivedQuantity)} ${escapeHtml(fabric.unit || "")}`}</dd></div>
      <div><dt>Tailor receipt confirmation</dt><dd>${record.status === "Awaiting Handover" ? "Awaiting tailor confirmation" : "Received"}</dd></div>
      <div><dt>Inspection</dt><dd>${escapeHtml(record.inspectionStatus || "Not started")}</dd></div>
      <div><dt>Stitching</dt><dd>${escapeHtml(record.stitchingStatus || "Not started")}</dd></div>
      <div><dt>Delivery</dt><dd>${escapeHtml(record.deliveryStatus || "Not ready")}</dd></div>
      ${tailorProvided ? `<div><dt>Procurement</dt><dd>${escapeHtml(record.procurementStatus || "Requested")}</dd></div>` : ""}
    </dl>
    ${record.issueDescription ? `<p class="fabric-tracking-issue"><strong>${escapeHtml(record.issueType || "Issue reported")}:</strong> ${escapeHtml(record.issueDescription)}</p>` : ""}
    ${photoSection("Your fabric photos", customerPhotos)}
    ${photoSection("Photos recorded by tailor", receiptPhotos)}
    ${timeline}
  </article>`;
}

function tailorTrackingCard(record, customerPhotos, receiptPhotos) {
  const fabric = record.fabric || {};
  const tailorProvided = record.provider === "Boutique";
  return `<article class="fabric-tracking-card" data-tracking-card="${escapeHtml(record.id)}">
    <header class="fabric-tracking-card-header">
      <div><span class="eyebrow">Tracking ID ${escapeHtml(record.trackingId || record.id)}</span><h3>Booking ${escapeHtml(record.bookingId)}</h3></div>
      <span class="fabric-tracking-status">${escapeHtml(record.status)}</span>
    </header>
    <dl class="fabric-tracking-details">
      <div><dt>Fabric provider</dt><dd>${tailorProvided ? "Tailor procurement" : "Customer"}</dd></div>
      <div><dt>Customer</dt><dd>${escapeHtml(record.customerName || "Customer")}</dd></div>
      <div><dt>Fabric name</dt><dd>${escapeHtml(fabric.name || "Not specified")}</dd></div>
      <div><dt>Colour</dt><dd>${escapeHtml(fabric.colour || "Not specified")}</dd></div>
      ${!tailorProvided ? `<div><dt>Requested quantity</dt><dd>${escapeHtml(fabric.quantity)} ${escapeHtml(fabric.unit)}</dd></div>
        <div><dt>Expected handover</dt><dd>${escapeHtml(fabric.expectedHandoverDate || "Not set")}</dd></div>
        <div class="fabric-tracking-details-wide"><dt>Description</dt><dd>${escapeHtml(fabric.description || "Not provided")}</dd></div>` : ""}
      <div><dt>Actual quantity received</dt><dd>${record.actualReceivedQuantity == null ? "Not received" : `${escapeHtml(record.actualReceivedQuantity)} ${escapeHtml(fabric.unit || "")}`}</dd></div>
      <div><dt>Inspection</dt><dd>${escapeHtml(record.inspectionStatus || "Not started")}</dd></div>
      <div><dt>Stitching</dt><dd>${escapeHtml(record.stitchingStatus || "Not started")}</dd></div>
      <div><dt>Delivery</dt><dd>${escapeHtml(record.deliveryStatus || "Not ready")}</dd></div>
      ${tailorProvided ? `<div><dt>Procurement status</dt><dd>${escapeHtml(record.procurementStatus || "Requested")}</dd></div>` : ""}
    </dl>
    ${record.issueDescription ? `<p class="fabric-tracking-issue"><strong>${escapeHtml(record.issueType || "Issue reported")}:</strong> ${escapeHtml(record.issueDescription)}</p>` : ""}
    ${photoSection("Customer fabric photos", customerPhotos)}
    ${photoSection("Received fabric photos", receiptPhotos)}
    ${tailorTrackingControls(record)}
    ${renderTimeline(record.timeline)}
  </article>`;
}

function photoSection(title, photos) {
  return `<section class="fabric-tracking-photo-section"><h4>${title}</h4><div class="fabric-tracking-photos">${photos}</div></section>`;
}

function tailorTrackingControls(record) {
  if (record.provider === "Boutique") {
    const next = nextProcurementStatus[record.procurementStatus];
    if (next) {
      return `<div class="fabric-tracking-controls">
        <p>Procurement workflow: ${escapeHtml(record.procurementStatus)} → ${escapeHtml(next)}</p>
        <button class="btn btn-primary" type="button" data-tracking-action="procurement" data-next="${escapeHtml(next)}" data-id="${escapeHtml(record.id)}">Update procurement</button>
      </div>`;
    }
  }

  if (record.status === "Awaiting Handover") {
    const canConfirm = record.provider !== "Boutique"
      || record.procurementStatus === "Ready for Stitching";
    if (!canConfirm) {
      return `<p class="fabric-tracking-pending">Complete procurement before confirming fabric receipt.</p>`;
    }
    return `<div class="fabric-tracking-controls">
      <label class="field"><span>Actual received quantity${record.provider === "Boutique" ? " (optional)" : " *"}</span><input type="number" min="0.01" step="0.01" data-actual-quantity ${record.provider === "Boutique" ? "" : "required"}></label>
      <label class="field"><span>Receipt photos (optional)</span><input type="file" accept="image/jpeg,image/png,image/webp" multiple data-receipt-photos><small>Up to 5 photos, maximum 5 MB each.</small></label>
      <label class="field"><span>Fabric issue</span><select data-issue-type><option value="">No issue</option><option>Damaged</option><option>Insufficient</option><option>Incorrect</option><option>Other</option></select></label>
      <label class="field"><span>Issue details</span><textarea maxlength="500" data-issue-description placeholder="Describe damage, shortage or incorrect fabric"></textarea></label>
      <button class="btn btn-primary" type="button" data-tracking-action="receive" data-id="${escapeHtml(record.id)}">Confirm fabric received</button>
    </div>`;
  }

  const nextStatus = nextTrackingStatus[record.status];
  const progressButton = nextStatus
    ? `<button class="btn btn-primary" type="button" data-tracking-action="progress" data-next="${escapeHtml(nextStatus)}" data-id="${escapeHtml(record.id)}">Update to ${escapeHtml(nextStatus)}</button>`
    : "";
  const issueForm = record.status !== "Delivered"
    ? `<div class="fabric-tracking-issue-form">
        <label class="field"><span>Report an issue</span><select data-issue-type><option value="">Choose issue type</option><option>Damaged</option><option>Insufficient</option><option>Incorrect</option><option>Other</option></select></label>
        <label class="field"><span>Issue details</span><textarea maxlength="500" data-issue-description></textarea></label>
        <button class="btn btn-secondary" type="button" data-tracking-action="issue" data-id="${escapeHtml(record.id)}">Save issue report</button>
      </div>` : "";
  return `<div class="fabric-tracking-controls">${progressButton}${issueForm}</div>`;
}

function renderTimeline(events) {
  const timeline = Array.isArray(events) ? [...events] : [];
  timeline.sort((left, right) => timestampMillis(left.at) - timestampMillis(right.at));
  if (!timeline.length) return `<p class="fabric-tracking-pending">No tracking updates yet.</p>`;
  return `<section class="fabric-tracking-timeline"><h4>Tracking timeline</h4><ol>${timeline.map((event) => `
    <li><span class="fabric-timeline-dot"></span><div><strong>${escapeHtml(event.status)}</strong>
      <span>${escapeHtml(event.kind === "procurement" ? "Procurement" : event.actorRole === "customer" ? "Customer update" : "Tailor update")} · ${escapeHtml(formatTrackingDate(event.at))}</span>
      ${event.note ? `<p>${escapeHtml(event.note)}</p>` : ""}
    </div></li>`).join("")}</ol></section>`;
}

async function updateTracking(button) {
  const action = button.dataset.trackingAction;
  const trackingId = button.dataset.id;
  const card = button.closest("[data-tracking-card]");
  const user = auth.currentUser;
  if (!user || !trackingId || !card) return;

  setButtonLoading(button, true, "Saving");
  try {
    const trackingRef = doc(db, "fabricTracking", trackingId);
    const snapshot = await getDoc(trackingRef);
    if (!snapshot.exists() || snapshot.data().tailorId !== user.uid) {
      throw new Error("Only the assigned tailor can update this fabric record.");
    }
    const record = snapshot.data();
    if (action === "receive") {
      await confirmFabricReceipt(trackingRef, trackingId, record, user.uid, card);
    } else if (action === "procurement") {
      await updateProcurement(trackingRef, record, user.uid, button.dataset.next);
    } else if (action === "progress") {
      await updateProgress(trackingRef, record, user.uid, button.dataset.next);
    } else if (action === "issue") {
      await reportIssue(trackingRef, record, user.uid, card);
    } else {
      throw new Error("Unsupported fabric tracking action.");
    }
    showToast("Fabric tracking updated.", "success");
  } catch (error) {
    console.error("Fabric tracking update failed:", error);
    showToast(error.message || "Fabric tracking could not be updated.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function confirmFabricReceipt(trackingRef, trackingId, record, tailorId, card) {
  if (record.status !== "Awaiting Handover") {
    throw new Error("Fabric receipt can only be confirmed once.");
  }
  if (record.provider === "Boutique" && record.procurementStatus !== "Ready for Stitching") {
    throw new Error("Complete the procurement workflow before confirming receipt.");
  }
  const quantityValue = card.querySelector("[data-actual-quantity]")?.value || "";
  const quantity = quantityValue === "" ? null : Number(quantityValue);
  if (record.provider !== "Boutique" && (!Number.isFinite(quantity) || quantity <= 0)) {
    throw new Error("Enter the actual quantity received.");
  }
  if (quantity !== null && (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10000)) {
    throw new Error("Enter a valid actual received quantity.");
  }
  const photos = [...(card.querySelector("[data-receipt-photos]")?.files || [])];
  validatePhotos(photos);
  const issueType = card.querySelector("[data-issue-type]")?.value || "";
  const issueDescription = card.querySelector("[data-issue-description]")?.value.trim() || "";
  if (issueType && (issueDescription.length < 3 || issueDescription.length > 500)) {
    throw new Error("Describe the fabric issue in 3 to 500 characters.");
  }

  const uploadedPhotos = await uploadTailorPhotos(trackingId, tailorId, photos);
  await runTransaction(db, async (transaction) => {
    const currentSnapshot = await transaction.get(trackingRef);
    if (!currentSnapshot.exists()) throw new Error("Fabric tracking record was removed.");
    const current = currentSnapshot.data();
    if (current.tailorId !== tailorId || current.status !== "Awaiting Handover") {
      throw new Error("This fabric record has already changed.");
    }
    if (current.provider === "Boutique" && current.procurementStatus !== "Ready for Stitching") {
      throw new Error("Complete procurement before confirming receipt.");
    }
    transaction.update(trackingRef, {
      status: "Received",
      actualReceivedQuantity: quantity,
      receiptPhotos: [...(current.receiptPhotos || []), ...uploadedPhotos],
      issueType,
      issueDescription,
      timeline: [...(current.timeline || []), createEvent(
        "tracking",
        "Received",
        tailorId,
        issueType ? `Receipt confirmed; issue reported: ${issueType}.` : "Tailor confirmed fabric receipt.",
      )],
      updatedAt: serverTimestamp(),
    });
  });
}

async function uploadTailorPhotos(trackingId, tailorId, photos) {
  validatePhotos(photos);
  return Promise.all(photos.map(async (file, index) => {
    const extension = file.type === "image/png" ? "png"
      : file.type === "image/webp" ? "webp" : "jpg";
    const path = `fabricTracking/${trackingId}/${tailorId}/received-${Date.now()}-${index}.${extension}`;
    await uploadBytes(ref(storage, path), file, {
      contentType: file.type,
      customMetadata: { trackingId, uploaderId: tailorId },
    });
    return {
      path,
      filename: String(file.name || `Received fabric photo ${index + 1}`).slice(0, 120),
      contentType: file.type,
      sizeBytes: file.size,
    };
  }));
}

function validatePhotos(photos) {
  if (photos.length > 5) throw new Error("Upload no more than 5 photos at a time.");
  if (photos.some((file) =>
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
    || file.size > 5 * 1024 * 1024
  )) {
    throw new Error("Each fabric photo must be JPG, PNG or WebP and no larger than 5 MB.");
  }
}

async function updateProcurement(trackingRef, record, tailorId, next) {
  if (record.provider !== "Boutique" || nextProcurementStatus[record.procurementStatus] !== next) {
    throw new Error("This procurement step is no longer available.");
  }
  await appendTrackingEvent(trackingRef, tailorId, (current) => {
    if (current.provider !== "Boutique" || nextProcurementStatus[current.procurementStatus] !== next) {
      throw new Error("This procurement step has already changed.");
    }
    return {
      procurementStatus: next,
      timeline: [...(current.timeline || []), createEvent(
        "procurement",
        next,
        tailorId,
        `Procurement updated to ${next}.`,
      )],
    };
  });
}

async function updateProgress(trackingRef, record, tailorId, next) {
  if (nextTrackingStatus[record.status] !== next) {
    throw new Error("Fabric tracking must move to the next status in order.");
  }
  await appendTrackingEvent(trackingRef, tailorId, (current) => {
    if (nextTrackingStatus[current.status] !== next) {
      throw new Error("This tracking step has already changed.");
    }
    const update = {
      status: next,
      timeline: [...(current.timeline || []), createEvent(
        "tracking",
        next,
        tailorId,
        `Fabric status updated to ${next}.`,
      )],
    };
    if (next === "Under Inspection") update.inspectionStatus = "In Progress";
    if (next === "Inspection Completed") update.inspectionStatus = "Completed";
    if (next === "Stitching Started") update.stitchingStatus = "Started";
    if (next === "Stitching Completed") update.stitchingStatus = "Completed";
    if (next === "Ready for Delivery") update.deliveryStatus = "Ready";
    if (next === "Delivered") update.deliveryStatus = "Delivered";
    return update;
  });
}

async function reportIssue(trackingRef, record, tailorId, card) {
  if (record.status === "Awaiting Handover" || record.status === "Delivered") {
    throw new Error("Use the receipt form to report handover issues.");
  }
  const issueType = card.querySelector("[data-issue-type]")?.value || "";
  const issueDescription = card.querySelector("[data-issue-description]")?.value.trim() || "";
  if (!["Damaged", "Insufficient", "Incorrect", "Other"].includes(issueType)
    || issueDescription.length < 3 || issueDescription.length > 500) {
    throw new Error("Choose an issue type and enter details between 3 and 500 characters.");
  }
  await appendTrackingEvent(trackingRef, tailorId, (current) => ({
    issueType,
    issueDescription,
    timeline: [...(current.timeline || []), createEvent(
      "issue",
      current.status,
      tailorId,
      `${issueType}: ${issueDescription}`,
    )],
  }));
}

async function appendTrackingEvent(trackingRef, tailorId, createUpdate) {
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(trackingRef);
    if (!snapshot.exists() || snapshot.data().tailorId !== tailorId) {
      throw new Error("Only the assigned tailor can update this fabric record.");
    }
    transaction.update(trackingRef, {
      ...createUpdate(snapshot.data()),
      updatedAt: serverTimestamp(),
    });
  });
}

function createEvent(kind, status, actorId, note) {
  return {
    kind,
    status,
    at: Timestamp.now(),
    actorId,
    actorRole: "tailor",
    note: String(note || "").slice(0, 500),
  };
}

function timestampMillis(timestamp) {
  if (timestamp?.toMillis) return timestamp.toMillis();
  const parsed = new Date(timestamp || 0).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatTrackingDate(value) {
  const date = value?.toDate ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
