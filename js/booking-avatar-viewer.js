import { escapeHtml } from "./utils.js";

let dialog = null;
let viewer = null;
let loadGeneration = 0;

export function bindBookingAvatarButtons(root, bookings) {
  const bookingMap = new Map(bookings.map((booking) => [booking.id, booking]));
  root.querySelectorAll("[data-open-booking-avatar], [data-avatar-booking]").forEach((button) => {
    if (button.dataset.avatarHandlerBound) return;
    button.dataset.avatarHandlerBound = "true";
    button.addEventListener("click", () => {
      const bookingId = button.dataset.bookingAvatarId || button.dataset.avatarBooking;
      const booking = bookingMap.get(bookingId);
      if (!booking || booking.id !== bookingId) {
        console.error(`The booking for avatar preview ${bookingId || "(missing ID)"} is unavailable.`);
        return;
      }
      void openBookingAvatarViewer(booking);
    });
  });
}

async function openBookingAvatarViewer(booking) {
  const currentDialog = ensureDialog();
  if (currentDialog.open) currentDialog.close();
  const previousViewer = viewer;
  viewer = null;
  previousViewer?.dispose();
  const generation = ++loadGeneration;
  const snapshot = booking.measurementSnapshot;
  const avatarParameters = snapshot?.avatarParameters || {};
  const directMeasurements = snapshot?.measurements;
  const savedMeasurements = directMeasurements && typeof directMeasurements === "object"
    && Object.keys(directMeasurements).length
    ? snapshot.measurements
    : avatarParameters.measurements || {};
  const entries = Object.entries(savedMeasurements);
  const rawUnit = String(snapshot?.measurementUnit || snapshot?.unit
    || avatarParameters.measurementUnit || avatarParameters.unit || "").trim().toLowerCase();
  const unitIsKnown = rawUnit === "in" || rawUnit === "cm";
  const unit = unitIsKnown ? rawUnit : "cm";
  const explicitHeight = snapshot?.heightCm ?? avatarParameters.heightCm;
  const savedHeight = entries.find(([name]) => normalizeKey(name) === "height");
  const savedHeightCm = savedHeight
    ? Number(savedHeight[1]) * (unit === "in" ? 2.54 : 1)
    : null;
  const explicitHeightNumber = Number(explicitHeight);
  const heightCm = isValidHeight(explicitHeightNumber)
    ? explicitHeightNumber
    : isValidHeight(savedHeightCm) ? savedHeightCm : null;
  if (explicitHeight !== null && explicitHeight !== undefined && !savedHeight) {
    entries.push(["Height", explicitHeight, "cm"]);
  }
  const modelGender = [
    snapshot?.gender,
    snapshot?.avatarGender,
    avatarParameters.gender,
    avatarParameters.avatarGender,
  ]
    .map((value) => String(value || "").trim().toLowerCase())
    .find((value) => value === "male" || value === "female") || "female";
  const validMeasurements = {};
  let invalidCount = 0;
  for (const [name, value, rowUnit] of entries) {
    const numeric = Number(value);
    const measurementUnit = rowUnit || unit;
    const valid = value !== "" && value !== null && value !== undefined
      && Number.isFinite(numeric) && numeric > 0
      && (normalizeKey(name) !== "height"
        || isValidHeight(numeric * (measurementUnit === "in" ? 2.54 : 1)));
    if (valid) {
      validMeasurements[name] = Number(value);
    } else {
      invalidCount++;
    }
  }

  currentDialog.querySelector("[data-booking-avatar-heading]").textContent =
    `${booking.dressType || "Custom garment"} · ${booking.id}`;
  currentDialog.querySelector("[data-booking-avatar-error]").hidden = true;
  currentDialog.querySelector("[data-booking-avatar-notice]").hidden = true;
  currentDialog.querySelector("[data-booking-avatar-badge]").hidden = true;
  currentDialog.querySelector("[data-booking-avatar-loading]").hidden = false;
  currentDialog.querySelector("[data-booking-avatar-loading]").textContent = "Loading the 3D model and saved measurements…";
  renderSavedMeasurements(currentDialog, entries, rawUnit);
  currentDialog.showModal();

  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (generation !== loadGeneration || !currentDialog.open) return;

  let activeViewer = null;
  try {
    const { StitchHubAvatarViewer } = await import("../customer/smart-measurements/avatar-viewer.js");
    if (generation !== loadGeneration || !currentDialog.open) return;
    activeViewer = new StitchHubAvatarViewer({
      canvas: currentDialog.querySelector("#bookingAvatarCanvas"),
      loadingEl: currentDialog.querySelector("[data-booking-avatar-loading]"),
      noticeEl: currentDialog.querySelector("[data-booking-avatar-notice]"),
      badgeEl: currentDialog.querySelector("[data-booking-avatar-badge]"),
      markersEl: currentDialog.querySelector("[data-booking-avatar-markers]"),
      labelsEl: currentDialog.querySelector("[data-booking-avatar-labels]"),
      leadersEl: currentDialog.querySelector("[data-booking-avatar-leaders]"),
    });
    viewer = activeViewer;
    await activeViewer.init({
      gender: modelGender,
      measurements: validMeasurements,
      unit,
      heightCm,
    });
    if (generation !== loadGeneration || !currentDialog.open) {
      activeViewer.dispose();
      if (viewer === activeViewer) viewer = null;
      return;
    }
    const notice = [
      currentDialog.querySelector("[data-booking-avatar-notice]").textContent,
      entries.length === 0 ? "No saved measurements are available; standard avatar proportions are shown." : "",
      invalidCount ? `${invalidCount} invalid or empty saved measurement(s) were excluded from the avatar.` : "",
      !unitIsKnown ? `The booking's measurement unit is ${rawUnit ? "unsupported" : "not recorded"}; centimeters are assumed for the model.` : "",
      ![
        snapshot?.gender,
        snapshot?.avatarGender,
        avatarParameters.gender,
        avatarParameters.avatarGender,
      ].some((value) =>
        ["male", "female"].includes(String(value || "").trim().toLowerCase()))
        ? "The booking did not save a body-model preference; the default model is shown." : "",
      activeViewer.mode === "glb"
        ? "This GLB supports body-shape morphs for bust/chest, waist, and hip only. Other saved measurements are listed here; supported guide lines do not reshape the GLB."
        : "",
    ].filter(Boolean).join(" ");
    setNotice(currentDialog, notice);
  } catch (error) {
    if (generation !== loadGeneration || !currentDialog.open) {
      activeViewer?.dispose();
      if (viewer === activeViewer) viewer = null;
      return;
    }
    console.error(`Could not initialize the 3D avatar for booking ${booking.id}:`, error);
    currentDialog.querySelector("[data-booking-avatar-loading]").hidden = true;
    const errorElement = currentDialog.querySelector("[data-booking-avatar-error]");
    errorElement.textContent = `The interactive avatar could not be initialized: ${error.message || "WebGL or 3D rendering is unavailable in this browser."}`;
    errorElement.hidden = false;
    activeViewer?.dispose();
    if (viewer === activeViewer) viewer = null;
  }
}

function ensureDialog() {
  if (dialog?.isConnected) return dialog;
  dialog = document.createElement("dialog");
  dialog.className = "booking-avatar-dialog";
  dialog.innerHTML = `
    <header class="booking-avatar-header">
      <div><span class="eyebrow">Measurement preview</span><h2 data-booking-avatar-heading></h2></div>
      <button class="icon-btn" type="button" data-close-booking-avatar aria-label="Close 3D avatar"><i data-lucide="x"></i></button>
    </header>
    <div class="booking-avatar-content">
      <div class="booking-avatar-toolbar" role="toolbar" aria-label="3D avatar controls">
        <div class="booking-avatar-views">
          <button class="btn btn-secondary" type="button" data-avatar-view="front">Front</button>
          <button class="btn btn-secondary" type="button" data-avatar-view="side">Side</button>
          <button class="btn btn-secondary" type="button" data-avatar-view="back">Back</button>
          <button class="btn btn-secondary" type="button" data-avatar-view="reset">Reset</button>
        </div>
        <div class="booking-avatar-zoom">
          <button class="icon-btn" type="button" data-avatar-zoom="out" aria-label="Zoom out">−</button>
          <button class="icon-btn" type="button" data-avatar-zoom="in" aria-label="Zoom in">+</button>
        </div>
      </div>
      <div class="booking-avatar-layout">
        <div class="booking-avatar-stage">
          <canvas id="bookingAvatarCanvas" aria-label="Interactive 3D avatar with saved booking measurements"></canvas>
          <svg data-booking-avatar-leaders class="avatar-leaders" aria-hidden="true"></svg>
          <div data-booking-avatar-labels class="avatar-floating-labels" aria-live="polite"></div>
          <div data-booking-avatar-badge class="avatar-badge" hidden></div>
          <div data-booking-avatar-loading class="avatar-loading">Loading the 3D model…</div>
          <div data-booking-avatar-notice class="booking-avatar-notice" hidden></div>
          <div data-booking-avatar-error class="booking-avatar-error" role="alert" hidden></div>
          <div data-booking-avatar-markers class="avatar-markers" aria-live="polite"></div>
        </div>
        <aside class="booking-avatar-measurements">
          <h3>Saved measurements</h3>
          <p>Drag to rotate; use the controls or pinch/scroll to zoom.</p>
          <ul data-booking-avatar-measurement-list></ul>
        </aside>
      </div>
      <p class="booking-avatar-disclaimer">The avatar is a visual proportion aid, not a validated virtual garment-fitting simulation. Only measurements supported by the model change its shape; the remaining values are shown as guides.</p>
    </div>
  `;
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog || event.target.closest("[data-close-booking-avatar]")) {
      dialog.close();
    }
    const viewButton = event.target.closest("[data-avatar-view]");
    if (viewButton) viewer?.setView(viewButton.dataset.avatarView);
    const zoomButton = event.target.closest("[data-avatar-zoom]");
    if (zoomButton) {
      if (zoomButton.dataset.avatarZoom === "in") viewer?.zoomIn();
      else viewer?.zoomOut();
    }
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    loadGeneration++;
    const closingViewer = viewer;
    viewer = null;
    closingViewer?.dispose();
  });
  document.body.append(dialog);
  if (window.lucide) window.lucide.createIcons();
  return dialog;
}

function renderSavedMeasurements(host, entries, savedUnit) {
  const list = host.querySelector("[data-booking-avatar-measurement-list]");
  if (!entries.length) {
    list.innerHTML = "<li>No measurements were saved with this booking.</li>";
    return;
  }
  const unitLabel = savedUnit === "in" ? "in" : savedUnit === "cm" ? "cm" : "";
  list.innerHTML = entries.map(([name, value, rowUnit]) => {
    const numeric = Number(value);
    const actualUnit = rowUnit || unitLabel;
    const isHeight = normalizeKey(name) === "height";
    const valid = value !== "" && value !== null && value !== undefined
      && Number.isFinite(numeric) && numeric > 0
      && (!isHeight || isValidHeight(numeric * (actualUnit === "in" ? 2.54 : 1)));
    const rawValue = value === "" || value === null || value === undefined
      ? "Empty"
      : typeof value === "object" ? JSON.stringify(value) : String(value);
    const display = valid
      ? `${escapeHtml(rawValue)}${actualUnit ? ` ${escapeHtml(actualUnit)}` : ""}`
      : `${escapeHtml(rawValue)}${actualUnit ? ` ${escapeHtml(actualUnit)}` : ""} · not used`;
    return `<li><span>${escapeHtml(name)}</span><strong>${display}</strong></li>`;
  }).join("");
}

function setNotice(host, message) {
  const notice = host.querySelector("[data-booking-avatar-notice]");
  notice.textContent = message;
  notice.hidden = !message;
}

function normalizeKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isValidHeight(value) {
  return Number.isFinite(value) && value >= 100 && value <= 230;
}
