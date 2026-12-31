import { auth, db, isFirebaseConfigured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  deleteDoc,
  doc,
  deleteField,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { escapeHtml, showToast, setButtonLoading } from "./utils.js";
import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";

const templates = {
  General: [
    ["shoulderWidth", "Shoulder width"],
    ["chestCircumference", "Chest circumference"],
    ["waistCircumference", "Waist circumference"],
    ["hipCircumference", "Hip circumference"],
    ["neckCircumference", "Neck circumference"],
    ["leftArmLength", "Left arm length"],
    ["rightArmLength", "Right arm length"],
    ["sleeveLength", "Sleeve length"],
    ["inseam", "Inseam"],
    ["thighCircumference", "Thigh circumference"],
    ["kneeCircumference", "Knee circumference"],
    ["calfCircumference", "Calf circumference"],
    ["overallBodyHeight", "Overall body height"],
  ],
  Blouse: [
    ["bust", "Bust"],
    ["underBust", "Under bust"],
    ["waist", "Waist"],
    ["shoulder", "Shoulder"],
    ["armhole", "Armhole"],
    ["sleeveLength", "Sleeve length"],
    ["blouseLength", "Blouse length"],
    ["neckWidth", "Neck width"],
    ["frontNeckDepth", "Front neck depth"],
    ["backNeckDepth", "Back neck depth"],
  ],
  Chudi: [
    ["bust", "Bust"],
    ["waist", "Waist"],
    ["hip", "Hip"],
    ["shoulder", "Shoulder"],
    ["sleeveLength", "Sleeve length"],
    ["armhole", "Armhole"],
    ["topLength", "Top length"],
    ["bottomLength", "Bottom length"],
  ],
  Chudithar: [
    ["bust", "Bust"],
    ["waist", "Waist"],
    ["hip", "Hip"],
    ["shoulder", "Shoulder"],
    ["sleeveLength", "Sleeve length"],
    ["armhole", "Armhole"],
    ["topLength", "Top length"],
    ["bottomLength", "Bottom length"],
  ],
  Kurti: [
    ["bust", "Bust"],
    ["waist", "Waist"],
    ["hip", "Hip"],
    ["shoulder", "Shoulder"],
    ["sleeveLength", "Sleeve length"],
    ["armhole", "Armhole"],
    ["kurtiLength", "Kurti length"],
  ],
  Lehenga: [
    ["waist", "Waist"],
    ["hip", "Hip"],
    ["thigh", "Thigh"],
    ["knee", "Knee"],
    ["ankle", "Ankle"],
    ["lehengaLength", "Lehenga length"],
  ],
  "Salwar Suit": [
    ["bust", "Bust"],
    ["waist", "Waist"],
    ["hip", "Hip"],
    ["shoulder", "Shoulder"],
    ["sleeveLength", "Sleeve length"],
    ["armhole", "Armhole"],
    ["kameezLength", "Kameez length"],
    ["salwarLength", "Salwar length"],
  ],
  Saree: [
    ["bust", "Bust"],
    ["waist", "Waist"],
    ["hip", "Hip"],
    ["shoulder", "Shoulder"],
    ["sleeveLength", "Sleeve length"],
    ["blouseLength", "Blouse length"],
    ["petticoatLength", "Petticoat length"],
  ],
  Shirt: [
    ["chest", "Chest"],
    ["waist", "Waist"],
    ["shoulder", "Shoulder"],
    ["neck", "Neck"],
    ["sleeveLength", "Sleeve length"],
    ["shirtLength", "Shirt length"],
    ["armhole", "Armhole"],
  ],
  Pants: [
    ["waist", "Waist"],
    ["hip", "Hip"],
    ["thigh", "Thigh"],
    ["knee", "Knee"],
    ["inseam", "Inseam"],
    ["outseam", "Outseam"],
    ["ankle", "Ankle"],
    ["pantLength", "Pant length"],
  ],
  "Bridal Wear": [
    ["bust", "Bust"],
    ["waist", "Waist"],
    ["hip", "Hip"],
    ["shoulder", "Shoulder"],
    ["sleeveLength", "Sleeve length"],
    ["armhole", "Armhole"],
    ["garmentLength", "Garment length"],
  ],
  Other: [
    ["shoulderWidth", "Shoulder width"],
    ["chestCircumference", "Chest circumference"],
    ["waistCircumference", "Waist circumference"],
    ["hipCircumference", "Hip circumference"],
    ["neckCircumference", "Neck circumference"],
    ["sleeveLength", "Sleeve length"],
    ["inseam", "Inseam"],
    ["outseam", "Outseam"],
    ["thighCircumference", "Thigh circumference"],
    ["kneeCircumference", "Knee circumference"],
    ["calfCircumference", "Calf circumference"],
  ],
};

const profileMeasurementMap = {
  General: [
    ["shoulderWidth", "shoulderWidth"],
    ["chestCircumference", "chestCircumference"],
    ["waistCircumference", "waistCircumference"],
    ["hipCircumference", "hipCircumference"],
    ["neckCircumference", "neckCircumference"],
    ["leftArmLength", "leftArmLength"],
    ["rightArmLength", "rightArmLength"],
    ["sleeveLength", "sleeveLength"],
    ["inseam", "inseam"],
    ["thighCircumference", "thighCircumference"],
    ["kneeCircumference", "kneeCircumference"],
    ["calfCircumference", "calfCircumference"],
    ["overallBodyHeight", "overallBodyHeight"],
  ],
  Blouse: [
    ["bust", "chestCircumference"],
    ["underBust", "underBust"],
    ["waist", "waistCircumference"],
    ["shoulder", "shoulderWidth"],
    ["armhole", "armhole"],
    ["sleeveLength", "sleeveLength"],
    ["blouseLength", "blouseLength"],
    ["neckWidth", "neckWidth"],
    ["frontNeckDepth", "frontNeckDepth"],
    ["backNeckDepth", "backNeckDepth"],
  ],
  Chudi: [
    ["bust", "chestCircumference"],
    ["waist", "waistCircumference"],
    ["hip", "hipCircumference"],
    ["shoulder", "shoulderWidth"],
    ["sleeveLength", "sleeveLength"],
  ],
  Chudithar: [
    ["bust", "chestCircumference"],
    ["waist", "waistCircumference"],
    ["hip", "hipCircumference"],
    ["shoulder", "shoulderWidth"],
    ["sleeveLength", "sleeveLength"],
  ],
  Kurti: [
    ["bust", "chestCircumference"],
    ["waist", "waistCircumference"],
    ["hip", "hipCircumference"],
    ["shoulder", "shoulderWidth"],
    ["sleeveLength", "sleeveLength"],
  ],
  Lehenga: [
    ["waist", "waistCircumference"],
    ["hip", "hipCircumference"],
    ["thigh", "thighCircumference"],
    ["knee", "kneeCircumference"],
  ],
  "Salwar Suit": [
    ["bust", "chestCircumference"],
    ["waist", "waistCircumference"],
    ["hip", "hipCircumference"],
    ["shoulder", "shoulderWidth"],
    ["sleeveLength", "sleeveLength"],
  ],
  Saree: [
    ["bust", "chestCircumference"],
    ["waist", "waistCircumference"],
    ["hip", "hipCircumference"],
    ["shoulder", "shoulderWidth"],
    ["sleeveLength", "sleeveLength"],
  ],
  Shirt: [
    ["chest", "chestCircumference"],
    ["waist", "waistCircumference"],
    ["shoulder", "shoulderWidth"],
    ["neck", "neckCircumference"],
    ["sleeveLength", "sleeveLength"],
  ],
  Pants: [
    ["waist", "waistCircumference"],
    ["hip", "hipCircumference"],
    ["thigh", "thighCircumference"],
    ["knee", "kneeCircumference"],
    ["inseam", "inseam"],
    ["outseam", "outseam"],
  ],
  "Bridal Wear": [
    ["bust", "chestCircumference"],
    ["waist", "waistCircumference"],
    ["hip", "hipCircumference"],
    ["shoulder", "shoulderWidth"],
    ["sleeveLength", "sleeveLength"],
  ],
  Other: [
    ["shoulderWidth", "shoulderWidth"],
    ["chestCircumference", "chestCircumference"],
    ["waistCircumference", "waistCircumference"],
    ["hipCircumference", "hipCircumference"],
    ["neckCircumference", "neckCircumference"],
    ["sleeveLength", "sleeveLength"],
    ["inseam", "inseam"],
    ["outseam", "outseam"],
    ["thighCircumference", "thighCircumference"],
    ["kneeCircumference", "kneeCircumference"],
    ["calfCircumference", "calfCircumference"],
  ],
};

let currentUser = null;
let editingId = null;
let savingProfile = false;
let allProfiles = [];
let mannequin = null;
let scanEstimateValues = {};
let scanMeasurementSources = {};
let scanConfidenceStatus = {};
let scanCalibrationHeightCm = 0;
let lastSelectedUnit = "cm";

export function setupMeasurementManager() {
  if (!isFirebaseConfigured) {
    showToast("Firebase is not configured.", "error");
    return;
  }
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      window.location.replace(window.sitePath("/login.html"));
      return;
    }
    currentUser = user;
    bindManagerEvents();
    await loadProfiles();
  });
}

function bindManagerEvents() {
  document.querySelector("#newProfileButton")?.addEventListener("click", () => openEditor());
  document.querySelector("#closeMeasurementEditor")?.addEventListener("click", () => closeEditor());
  document.querySelector("#dressType")?.addEventListener("change", (event) => {
    renderMeasurementFields(event.target.value);
  });
  document.querySelector("#measurementUnit")?.addEventListener("change", handleMeasurementUnitChange);
  document.querySelector("#profileHeightCm")?.addEventListener("input", updateGeneralHeight);
  document.querySelector("#measurementSearch")?.addEventListener("input", renderProfileCards);
  document.querySelector("#measurementFilter")?.addEventListener("change", renderProfileCards);
  document.querySelector("#measurementForm")?.addEventListener("submit", saveProfile);
  document.querySelector("[data-close-details]")?.addEventListener("click", () => {
    document.querySelector("#measurementDetailsDialog").close();
  });
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => setAvatarView(button.dataset.view));
  });
}

function updateMeasurementEstimateLabels() {
  const unit = document.querySelector("#measurementUnit").value;
  document.querySelectorAll("[data-estimate]").forEach((element) => {
    const estimate = scanEstimateValues[element.dataset.estimate];
    element.hidden = !Number.isFinite(Number(estimate));
    if (!element.hidden) {
      const label = element.dataset.estimate === "overallBodyHeight" ? "Height used for calibration" : "AI scan estimate";
      element.textContent = `${label}: ${Number(estimate).toFixed(1)} ${unit} · unverified`;
    }
  });
}

async function loadProfiles() {
  const cards = document.querySelector("#measurementCards");
  cards.innerHTML = `<div class="skeleton" style="height:180px"></div>`;
  try {
    const snapshot = await getDocs(collection(db, "users", currentUser.uid, "measurementProfiles"));
    allProfiles = snapshot.docs.map((measurementDoc) => ({ id: measurementDoc.id, ...measurementDoc.data() }));
    allProfiles.sort((a, b) => toDate(b.updatedAt) - toDate(a.updatedAt));
    renderProfileCards();
    const requestedDressType = new URLSearchParams(location.search).get("dressType");
    if (requestedDressType && templates[requestedDressType]) {
      openEditor();
      document.querySelector("#dressType").value = requestedDressType;
      renderMeasurementFields(requestedDressType);
    }
  } catch (error) {
    console.error(error);
    cards.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><h3>Profiles could not be loaded</h3><p>${escapeHtml(error.message)}</p></div>`;
  }
}

function renderProfileCards() {
  const cards = document.querySelector("#measurementCards");
  const search = document.querySelector("#measurementSearch").value.trim().toLowerCase();
  const filter = document.querySelector("#measurementFilter").value;
  const profiles = allProfiles.filter((profile) =>
    (!filter || profile.dressType === filter) &&
    (!search || (profile.profileName || "").toLowerCase().includes(search))
  );
  if (!profiles.length) {
    cards.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="ruler"></i><h3>No measurement profiles</h3><p>Create a profile to use it with your next booking.</p><button class="btn btn-primary" type="button" data-create-empty>New profile</button></div>`;
    cards.querySelector("[data-create-empty]")?.addEventListener("click", () => openEditor());
    if (window.lucide) window.lucide.createIcons();
    return;
  }
  cards.innerHTML = profiles.map((profile) => {
    const count = Object.keys(profile.measurements || {}).length;
    return `<article class="measurement-card">
      <span class="badge">${escapeHtml(profile.dressType || "General")}</span>
      <h3>${escapeHtml(profile.profileName || "Measurement profile")}</h3>
      <div class="measurement-card-meta">${count} measurements · ${profile.measurementUnit === "in" ? "Inches" : "Centimetres"}</div>
      <div class="measurement-card-meta">Verification: ${escapeHtml(profile.verificationStatus || "unverified")}</div>
      <div class="measurement-card-meta">Created ${formatDate(profile.createdAt)}</div>
      <div class="measurement-card-meta">Updated ${formatDate(profile.updatedAt)}</div>
      <div class="measurement-card-actions">
        <button class="btn btn-secondary" type="button" data-view-profile="${profile.id}">View</button>
        <button class="btn btn-secondary" type="button" data-edit-profile="${profile.id}">Edit</button>
        <button class="btn btn-secondary" type="button" data-delete-profile="${profile.id}">Delete</button>
      </div>
    </article>`;
  }).join("");
  cards.querySelectorAll("[data-view-profile]").forEach((button) => button.addEventListener("click", () => viewProfile(button.dataset.viewProfile)));
  cards.querySelectorAll("[data-edit-profile]").forEach((button) => button.addEventListener("click", () => openEditor(button.dataset.editProfile)));
  cards.querySelectorAll("[data-delete-profile]").forEach((button) => button.addEventListener("click", () => deleteProfile(button.dataset.deleteProfile)));
  if (window.lucide) window.lucide.createIcons();
}

function openEditor(profileId = null) {
  editingId = profileId;
  const profile = allProfiles.find((item) => item.id === profileId);
  document.querySelector("#measurementEditor").hidden = false;
  document.querySelector("#measurementEditorTitle").textContent = profile ? "Edit measurement profile" : "Create measurement profile";
  document.querySelector("#saveMeasurementLabel").textContent = profile ? "Update profile" : "Save profile";
  document.querySelector("#profileName").value = profile?.profileName || "";
  document.querySelector("#dressType").value = profile?.dressType || "";
  document.querySelector("#measurementUnit").value = profile?.measurementUnit || "cm";
  lastSelectedUnit = document.querySelector("#measurementUnit").value;
  document.querySelector("#profileHeightCm").value =
    profile?.calibrationHeightCm || profile?.heightCm || "";
  scanCalibrationHeightCm = Number(profile?.calibrationHeightCm || profile?.heightCm || 0);
  document.querySelector("#generalProfileOptions").hidden = profile?.dressType !== "General";
  scanEstimateValues = { ...(profile?.estimatedMeasurements || {}) };
  scanMeasurementSources = { ...(profile?.measurementSources || {}) };
  scanConfidenceStatus = { ...(profile?.confidenceStatus || {}) };
  renderMeasurementFields(profile?.dressType || "", profile?.measurements || {}, profile || {});
  document.querySelector("#measurementEditor").scrollIntoView({ behavior: "smooth", block: "start" });
  window.setTimeout(initMannequin, 50);
}

function closeEditor() {
  editingId = null;
  document.querySelector("#measurementEditor").hidden = true;
  document.querySelector("#measurementForm").reset();
  document.querySelector("#measurementFields").replaceChildren();
  scanEstimateValues = {};
  scanMeasurementSources = {};
  scanConfidenceStatus = {};
  scanCalibrationHeightCm = 0;
  mannequin?.destroy?.();
  mannequin = null;
}

function renderMeasurementFields(dressType, existing = {}, profile = {}) {
  const container = document.querySelector("#measurementFields");
  container.replaceChildren();
  document.querySelector("#generalProfileOptions").hidden = dressType !== "General";
  if (!dressType) {
    container.innerHTML = `<p style="color:var(--muted);grid-column:1/-1">Select a dress type to show the required measurement fields.</p>`;
    updateAvatarLabels();
    return;
  }
  if (!templates[dressType]) return;
  if (dressType === "General") {
    container.insertAdjacentHTML("beforeend", `<p class="measurement-meta-note">AI scan estimates are unverified. Missing values stay blank for manual tape measurement. Check a box only after confirming that value yourself.</p>`);
  }
  templates[dressType].forEach(([key, label]) => {
    const wrapper = document.createElement("div");
    wrapper.className = "field";
    const verified = profile.confidenceStatus?.[key] === "customer-verified";
    wrapper.innerHTML = `<label for="measurement-${key}">${escapeHtml(label)}</label><input id="measurement-${key}" name="${key}" type="number" min="0.1" max="300" step="0.1" inputmode="decimal" value="${escapeHtml(existing[key] ?? "")}"><small class="measurement-field-meta" data-unit>cm</small><small class="measurement-estimate" data-estimate="${key}" hidden></small><label class="measurement-verification"><input type="checkbox" data-verify="${key}" ${verified ? "checked" : ""}> I verified this with a tape</label>`;
    container.appendChild(wrapper);
  });
  updateUnitLabels();
  container.querySelectorAll("input").forEach((input) => {
    input.addEventListener("focus", () => updateAvatarLabels(input.name));
    input.addEventListener("input", () => {
      if (input.type === "number") {
        const verified = container.querySelector(`[data-verify="${input.name}"]`);
        if (!Number.isFinite(Number(input.value)) || Number(input.value) !== Number(scanEstimateValues[input.name])) {
          scanMeasurementSources[input.name] = "manual-entry";
          scanConfidenceStatus[input.name] = "unverified";
          if (verified) verified.checked = false;
        }
      }
      updateAvatarLabels(input.name);
    });
  });
  container.querySelectorAll("[data-verify]").forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const key = checkbox.dataset.verify;
      scanMeasurementSources[key] = checkbox.checked ? "customer-verified" : (scanMeasurementSources[key] || "manual-entry");
      scanConfidenceStatus[key] = checkbox.checked ? "customer-verified" : "unverified";
    });
  });
  updateAvatarLabels();
}

function updateUnitLabels() {
  const unit = document.querySelector("#measurementUnit").value;
  document.querySelectorAll(".measurement-field-meta").forEach((element) => element.textContent = unit);
  updateMeasurementEstimateLabels();
  updateAvatarLabels();
}

function handleMeasurementUnitChange() {
  const nextUnit = document.querySelector("#measurementUnit").value;
  if (nextUnit !== lastSelectedUnit) {
    const factor = nextUnit === "in" ? 1 / 2.54 : 2.54;
    document.querySelectorAll("#measurementFields input[type='number']").forEach((input) => {
      const value = Number(input.value);
      if (Number.isFinite(value) && value > 0) input.value = (value * factor).toFixed(1);
    });
    Object.keys(scanEstimateValues).forEach((key) => {
      const value = Number(scanEstimateValues[key]);
      if (Number.isFinite(value)) scanEstimateValues[key] = Number((value * factor).toFixed(1));
    });
    lastSelectedUnit = nextUnit;
  }
  updateUnitLabels();
}

function updateGeneralHeight() {
  if (document.querySelector("#dressType")?.value !== "General") return;
  const height = Number(document.querySelector("#profileHeightCm").value);
  const field = document.querySelector('[name="overallBodyHeight"]');
  if (!field || !Number.isFinite(height) || height < 120 || height > 230) return;
  const unit = document.querySelector("#measurementUnit").value;
  field.value = (unit === "in" ? height / 2.54 : height).toFixed(1);
  scanMeasurementSources.overallBodyHeight = "customer-provided-height";
  scanConfidenceStatus.overallBodyHeight = "customer-provided";
  updateAvatarLabels("overallBodyHeight");
}

export function getProfileEstimatePreview(dressType, result) {
  const mappings = profileMeasurementMap[dressType];
  if (!mappings || !templates[dressType] || !result?.measurements) return [];
  return templates[dressType].map(([profileKey, label]) => {
    const genericKey = mappings.find(([key]) => key === profileKey)?.[1];
    if (!genericKey) {
      return {
        key: profileKey,
        genericKey: null,
        label,
        estimatedValue: null,
        source: "not-calculated",
        confidence: "missing"
      };
    }
    const rawValue = result.measurements[genericKey];

    const value =
      rawValue === null || rawValue === undefined || rawValue === ""
        ? NaN
        : Number(rawValue);
    return {
      key: profileKey,
      genericKey,
      label,
      estimatedValue: Number.isFinite(value) ? value : null,
      source: result.measurementSources?.[genericKey] || "not-calculated",
      confidence: result.confidenceStatus?.[genericKey] || "missing"
    };
  });
}

export function applyBodyScanResult(result, manualCorrections = {}, verifiedKeys = []) {
  const dressType = document.querySelector("#dressType").value;
  if (!profileMeasurementMap[dressType]) {
    showToast("Select a tailoring profile before applying AI estimates.", "error");
    return false;
  }
  const unit = result.measurementUnit === "in" ? "in" : "cm";
  document.querySelector("#measurementUnit").value = unit;
  lastSelectedUnit = unit;
  scanCalibrationHeightCm = Number(result.heightCm);
  if (dressType === "General") {
    document.querySelector("#profileHeightCm").value = String(result.heightCm);
  }
  document.querySelector("#profileName").value ||= "My body profile";
  scanEstimateValues = {};
  scanMeasurementSources = {};
  scanConfidenceStatus = {};
  profileMeasurementMap[dressType].forEach(([profileKey, genericKey]) => {
    const input = document.querySelector(`[name="${profileKey}"]`);
    if (!input) return;
    const rawEstimate = result.measurements?.[genericKey];
    const rawManualValue = manualCorrections?.[profileKey];

    const estimate =
      rawEstimate === null || rawEstimate === undefined || rawEstimate === ""
        ? NaN
        : Number(rawEstimate);

    const manualValue =
      rawManualValue === null ||
      rawManualValue === undefined ||
      rawManualValue === ""
        ? NaN
        : Number(rawManualValue);
    if (Number.isFinite(estimate)) {
      const converted = unit === "in" ? estimate / 2.54 : estimate;
      scanEstimateValues[profileKey] = Number(converted.toFixed(1));
      scanMeasurementSources[profileKey] = result.measurementSources?.[genericKey] || "pose-landmarks";
      scanConfidenceStatus[profileKey] = result.confidenceStatus?.[genericKey] || "low";
    }
    if (Number.isFinite(manualValue) && manualValue > 0) {
      input.value = manualValue.toFixed(1);
      scanMeasurementSources[profileKey] = "manual-entry";
      scanConfidenceStatus[profileKey] = "unverified";
    } else if (Number.isFinite(estimate)) {
      input.value = scanEstimateValues[profileKey].toFixed(1);
    } else {
      input.value = "";
    }
    const checkbox = document.querySelector(`[data-verify="${profileKey}"]`);
    const verified = verifiedKeys.includes(profileKey) && Number(input.value) > 0;
    if (checkbox) checkbox.checked = verified;
    if (verified) {
      scanMeasurementSources[profileKey] = "customer-verified";
      scanConfidenceStatus[profileKey] = "customer-verified";
    }
  });
  updateUnitLabels();
  updateAvatarLabels();
  document.querySelector("#measurementEditor").scrollIntoView({ behavior: "smooth", block: "start" });
  return true;
}

async function saveProfile(event) {
  event.preventDefault();
  if (savingProfile) return;
  const form = event.currentTarget;
  const button = form.querySelector("[type='submit']");
  const profileName = form.elements.namedItem("profileName").value.trim();
  const dressType = form.elements.namedItem("dressType").value;
  const measurementUnit = form.elements.namedItem("measurementUnit").value;
  if (!profileName) return showToast("Enter a profile name.", "error");
  if (!templates[dressType]) return showToast("Select a dress type.", "error");

  const measurements = {};
  const measurementSources = {};
  const confidenceStatus = {};
  for (const [key] of templates[dressType]) {
    const input = form.elements.namedItem(key);
    if (!input.value.trim()) continue;
    const value = Number(input.value);
    if (!Number.isFinite(value) || value <= 0) return showToast(`Enter a valid ${key.replace(/([A-Z])/g, " $1").toLowerCase()} measurement.`, "error");
    if (value > 300) return showToast("Each measurement must be 300 or less.", "error");
    measurements[key] = value;
    const verified = form.querySelector(`[data-verify="${key}"]`)?.checked;
    measurementSources[key] = verified ? "customer-verified" : (scanMeasurementSources[key] || "manual-entry");
    confidenceStatus[key] = verified ? "customer-verified" : (scanConfidenceStatus[key] || "unverified");
  }
  const heightCm = Number(form.elements.namedItem("heightCm")?.value);
  if (dressType === "General") {
    if (!Number.isFinite(heightCm) || heightCm < 120 || heightCm > 230) {
      return showToast("Enter a measured height between 120 and 230 cm for a general profile.", "error");
    }
    if (!Object.keys(measurements).length) return showToast("Add at least one measurement or use the body scan.", "error");
  }
  if (!Object.keys(measurements).length) {
    return showToast("Add at least one measurement or use AI photo measurements.", "error");
  }
  const measuredKeys = Object.keys(measurements);
  const verifiedCount = measuredKeys.filter((key) => confidenceStatus[key] === "customer-verified").length;
  const allMeasurementsPresent = templates[dressType].every(([key]) => Number.isFinite(measurements[key]));
  const verificationStatus = verifiedCount === measuredKeys.length && allMeasurementsPresent
      ? "verified"
      : verifiedCount
        ? "partially-verified"
        : "unverified";
  savingProfile = true;
  setButtonLoading(button, true, editingId ? "Updating" : "Saving");
  try {
    const now = serverTimestamp();
    const payload = {
      customerId: currentUser.uid,
      profileName,
      dressType,
      measurementUnit,
      measurements,
      updatedAt: now
    };
    if (dressType === "General") {
      payload.heightCm = heightCm;
    } else if (editingId) {
      payload.heightCm = deleteField();
    }
    payload.measurementSources = measurementSources;
    payload.confidenceStatus = confidenceStatus;
    payload.verificationStatus = verificationStatus;
    if (Number.isFinite(scanCalibrationHeightCm) && scanCalibrationHeightCm > 0) {
      payload.calibrationHeightCm = scanCalibrationHeightCm;
    }
    payload.estimatedMeasurements = { ...scanEstimateValues };
    payload.avatarParameters = {
      heightCm: dressType === "General" ? heightCm : null,
      measurementUnit,
      measurements: { ...measurements }
    };
    if (editingId) {
      const previous = allProfiles.find((profile) => profile.id === editingId);
      if (previous) {
        const history = [...(previous.measurementHistory || []), {
          profileName: previous.profileName || "",
          dressType: previous.dressType || "",
          measurementUnit: previous.measurementUnit || "cm",
          measurements: { ...(previous.measurements || {}) },
          estimatedMeasurements: { ...(previous.estimatedMeasurements || {}) },
          verificationStatus: previous.verificationStatus || "unverified",
          recordedAt: new Date().toISOString()
        }];
        payload.measurementHistory = history.slice(-10);
      }
      delete payload.customerId;
      await updateDoc(doc(db, "users", currentUser.uid, "measurementProfiles", editingId), payload);
      showToast("Measurement profile updated.", "success");
    } else {
      const profileRef = doc(collection(db, "users", currentUser.uid, "measurementProfiles"));
      await setDoc(profileRef, { ...payload, measurementHistory: [], createdAt: now });
      showToast("Measurement profile created.", "success");
    }
    closeEditor();
    await loadProfiles();
  } catch (error) {
    console.error(error);
    showToast(error.code === "permission-denied"
      ? "Permission denied. Please sign in to the correct customer account."
      : error.message || "The profile could not be saved.", "error");
  } finally {
    savingProfile = false;
    setButtonLoading(button, false);
  }
}

async function deleteProfile(profileId) {
  const profile = allProfiles.find((item) => item.id === profileId);
  if (!profile || !window.confirm(`Delete "${profile.profileName}"? This cannot be undone.`)) return;
  try {
    await deleteDoc(doc(db, "users", currentUser.uid, "measurementProfiles", profileId));
    allProfiles = allProfiles.filter((item) => item.id !== profileId);
    renderProfileCards();
    showToast("Measurement profile deleted.", "success");
  } catch (error) {
    console.error(error);
    showToast(error.code === "permission-denied"
      ? "Permission denied. You can only delete your own measurement profiles."
      : error.message || "The profile could not be deleted.", "error");
  }
}

function viewProfile(profileId) {
  const profile = allProfiles.find((item) => item.id === profileId);
  if (!profile) return;
  const unit = profile.measurementUnit === "in" ? "in" : "cm";
  document.querySelector("#measurementDetails").innerHTML = `
    <dl>
      <div><dt>Profile</dt><dd>${escapeHtml(profile.profileName)}</dd></div>
      <div><dt>Dress type</dt><dd>${escapeHtml(profile.dressType)}</dd></div>
      <div><dt>Unit</dt><dd>${unit === "in" ? "Inches" : "Centimetres"}</dd></div>
      <div><dt>Verification</dt><dd>${escapeHtml(profile.verificationStatus || "Unverified")}</dd></div>
      ${profile.heightCm ? `<div><dt>Height calibration</dt><dd>${escapeHtml(profile.heightCm)} cm (customer provided)</dd></div>` : ""}
      ${profile.calibrationHeightCm && profile.calibrationHeightCm !== profile.heightCm ? `<div><dt>Photo calibration height</dt><dd>${escapeHtml(profile.calibrationHeightCm)} cm (customer provided)</dd></div>` : ""}
      <div><dt>Created</dt><dd>${formatDate(profile.createdAt)}</dd></div>
      <div><dt>Updated</dt><dd>${formatDate(profile.updatedAt)}</dd></div>
      ${Object.entries(profile.measurements || {}).map(([key, value]) => `<div><dt>${escapeHtml(templateLabel(profile.dressType, key))}</dt><dd>${escapeHtml(value)} ${unit}${profile.confidenceStatus?.[key] === "customer-verified" ? " · Verified by customer" : " · Unverified"}${Number.isFinite(Number(profile.estimatedMeasurements?.[key])) ? `<br>${key === "overallBodyHeight" ? "Calibration height" : "AI estimate"}: ${escapeHtml(profile.estimatedMeasurements[key])} ${unit}` : ""}</dd></div>`).join("")}
    </dl>
    <h3>Measurement history</h3>
    ${profile.measurementHistory?.length ? `<ol class="measurement-history">${profile.measurementHistory.slice().reverse().map((entry) => `<li><strong>${escapeHtml(entry.profileName || "Previous version")}</strong> · ${escapeHtml(entry.dressType || "Profile")} · ${escapeHtml(entry.verificationStatus || "unverified")} · ${escapeHtml(formatDate(entry.recordedAt))}<div>${Object.entries(entry.measurements || {}).map(([key, value]) => `${escapeHtml(templateLabel(entry.dressType, key))}: ${escapeHtml(value)} ${entry.measurementUnit === "in" ? "in" : "cm"}`).join(" · ")}</div></li>`).join("")}</ol>` : `<p>No previous edits have been recorded.</p>`}
    <button class="btn btn-primary" type="button" data-open-avatar="${escapeHtml(profile.id)}">Open interactive 3D avatar</button>`;
  document.querySelector("[data-open-avatar]")?.addEventListener("click", () => {
    document.querySelector("#measurementDetailsDialog").close();
    openEditor(profile.id);
  });
  document.querySelector("#measurementDetailsDialog").showModal();
}

function templateLabel(dressType, key) {
  return templates[dressType]?.find(([field]) => field === key)?.[1] || key;
}

function formatDate(value) {
  const date = toDate(value);
  return date ? new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric"
  }).format(date) : "Just now";
}

function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function initMannequin() {
  const canvas = document.querySelector("#measurementCanvas");
  if (!canvas) return;
  if (mannequin) {
    mannequin.resize();
    return;
  }

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#f6eef1");
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  camera.position.set(0, 0.1, 8);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const ambient = new THREE.HemisphereLight("#fff7fa", "#7b5d69", 2.2);
  scene.add(ambient);
  const keyLight = new THREE.DirectionalLight("#ffffff", 2.2);
  keyLight.position.set(4, 6, 5);
  scene.add(keyLight);

  const model = new THREE.Group();
  model.position.y = -0.2;
  scene.add(model);
  const skin = new THREE.MeshStandardMaterial({
    color: "#d4b5a6",
    roughness: 0.72,
    metalness: 0,
    emissive: "#000000",
    emissiveIntensity: 0.12
  });
  const modelMeshes = {};
  const armMeshes = [];
  const legMeshes = [];
  const interactionController = new AbortController();
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let dragDistance = 0;

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.58, 32, 24), skin.clone());
  head.name = "head";
  head.position.set(0, 2.72, 0);
  model.add(head);
  modelMeshes.head = head;

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.82, 1.75, 8, 24), skin.clone());
  torso.name = "torso";
  torso.position.set(0, 1.15, 0);
  torso.scale.set(1.08, 1, 0.58);
  model.add(torso);
  modelMeshes.torso = torso;
  modelMeshes.chest = torso;
  modelMeshes.bust = torso;
  modelMeshes.underBust = torso;

  const waist = new THREE.Mesh(new THREE.SphereGeometry(0.62, 24, 16), skin.clone());
  waist.name = "waist";
  waist.position.set(0, 0.28, 0);
  waist.scale.set(1.05, 0.16, 0.52);
  model.add(waist);
  modelMeshes.waist = waist;

  const hips = new THREE.Mesh(new THREE.SphereGeometry(0.82, 24, 16), skin.clone());
  hips.name = "hips";
  hips.position.set(0, -0.12, 0);
  hips.scale.set(1.15, 0.38, 0.58);
  model.add(hips);
  modelMeshes.hip = hips;
  modelMeshes.hips = hips;

  [-1, 1].forEach((side) => {
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.23, 1.45, 8, 18), skin.clone());
    arm.position.set(side * 1.02, 1.05, 0);
    arm.rotation.z = side * 0.12;
    arm.name = side < 0 ? "leftArm" : "rightArm";
    arm.userData.baseX = side * 1.02;
    model.add(arm);
    armMeshes.push(arm);
    modelMeshes.armhole = arm;
    modelMeshes.shoulder = arm;
    modelMeshes.sleeveLength = arm;

    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 1.75, 8, 18), skin.clone());
    leg.position.set(side * 0.38, -1.55, 0);
    leg.name = side < 0 ? "leftLeg" : "rightLeg";
    model.add(leg);
    legMeshes.push(leg);
    modelMeshes.thigh = leg;
    modelMeshes.knee = leg;
    modelMeshes.inseam = leg;
    modelMeshes.outseam = leg;
    modelMeshes.ankle = leg;
    modelMeshes.pantLength = leg;
  });

  const labelGroup = new THREE.Group();
  model.add(labelGroup);
  modelMeshes._labels = labelGroup;
  modelMeshes.leftArmLength = armMeshes[0];
  modelMeshes.rightArmLength = armMeshes[1];
  modelMeshes.leftArm = armMeshes[0];
  modelMeshes.rightArm = armMeshes[1];
  modelMeshes.chestCircumference = torso;
  modelMeshes.waistCircumference = waist;
  modelMeshes.hipCircumference = hips;
  modelMeshes.neckCircumference = head;
  modelMeshes.neckWidth = head;
  modelMeshes.neckDepth = head;
  modelMeshes.frontNeckDepth = head;
  modelMeshes.backNeckDepth = head;
  modelMeshes.shoulderWidth = torso;
  modelMeshes.thighCircumference = legMeshes[0];
  modelMeshes.kneeCircumference = legMeshes[0];
  modelMeshes.calfCircumference = legMeshes[0];

  let isDragging = false;
  let previousX = 0;
  let previousY = 0;
  canvas.addEventListener("pointerdown", (event) => {
    isDragging = true;
    dragDistance = 0;
    previousX = event.clientX;
    previousY = event.clientY;
    canvas.setPointerCapture?.(event.pointerId);
  }, { signal: interactionController.signal });
  canvas.addEventListener("pointermove", (event) => {
    if (!isDragging) return;
    const dx = event.clientX - previousX;
    const dy = event.clientY - previousY;
    dragDistance += Math.abs(dx) + Math.abs(dy);
    model.rotation.y += dx * 0.008;
    model.rotation.x = THREE.MathUtils.clamp(model.rotation.x + dy * 0.004, -0.35, 0.35);
    previousX = event.clientX;
    previousY = event.clientY;
  }, { signal: interactionController.signal });
  canvas.addEventListener("pointerup", (event) => {
    const clicked = isDragging && dragDistance < 8;
    isDragging = false;
    if (!clicked) return;
    const rect = canvas.getBoundingClientRect();
    pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(pointer, camera);
    const meshes = [...new Set(Object.values(modelMeshes).filter((mesh) => mesh?.isMesh))];
    const hit = raycaster.intersectObjects(meshes, false)[0]?.object;
    const keysByRegion = {
      head: [
        "neckCircumference",
        "neck",
        "neckWidth",
        "frontNeckDepth",
        "backNeckDepth",
      ],
      torso: [
        "chestCircumference",
        "chest",
        "bust",
        "shoulderWidth",
        "shoulder",
      ],
      waist: ["waistCircumference", "waist"],
      hips: ["hipCircumference", "hip"],
      leftArm: ["leftArmLength", "sleeveLength", "sleeveLength"],
      rightArm: ["rightArmLength", "sleeveLength", "sleeveLength"],
      leftLeg: ["thighCircumference", "thigh", "inseam", "pantLength"],
      rightLeg: ["thighCircumference", "thigh", "inseam", "pantLength"],
    };
    const field = (keysByRegion[hit?.name] || [])
      .map((key) => document.querySelector(`[name="${key}"]`))
      .find(Boolean);
    field?.focus();
  }, { signal: interactionController.signal });
  canvas.addEventListener("pointercancel", () => { isDragging = false; }, { signal: interactionController.signal });
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    camera.position.z = THREE.MathUtils.clamp(camera.position.z + event.deltaY * 0.008, 5.2, 11);
  }, { passive: false, signal: interactionController.signal });

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    renderer.setSize(Math.max(1, rect.width), Math.max(1, rect.height), false);
    camera.aspect = rect.width / Math.max(1, rect.height);
    camera.updateProjectionMatrix();
  };
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  resize();

  let animationFrame = 0;
  const animate = () => {
    animationFrame = requestAnimationFrame(animate);
    renderer.render(scene, camera);
  };
  animate();

  mannequin = {
    scene, camera, renderer, model, modelMeshes, labelGroup, armMeshes, legMeshes,
    resize,
    destroy() {
      cancelAnimationFrame(animationFrame);
      interactionController.abort();
      resizeObserver.disconnect();
      renderer.dispose();
    }
  };
  updateAvatarLabels();
}

function updateAvatarLabels(activeKey = null) {
  if (!mannequin) {
    initMannequin();
    if (!mannequin) return;
  }
  const { modelMeshes, labelGroup } = mannequin;
  Object.values(modelMeshes).forEach((mesh) => {
    if (mesh?.material?.emissive) {
      mesh.material.emissive.set("#000000");
      mesh.material.emissiveIntensity = 0.12;
    }
  });
  while (labelGroup.children.length) labelGroup.remove(labelGroup.children[0]);

  const dressType = document.querySelector("#dressType")?.value;
  if (!dressType || !templates[dressType]) return;
  const unit = document.querySelector("#measurementUnit")?.value === "in" ? "in" : "cm";
  updateAvatarDimensions(unit);
  templates[dressType].forEach(([key, label]) => {
    const input = document.querySelector(`#measurement-${key}`);
    if (!input) return;
    const value = input.value;
    if (!value) return;
    const position = markerPosition(key);
    const sprite = createTextSprite(`${label}: ${value} ${unit}`);
    sprite.position.copy(position);
    sprite.scale.set(1.15, 0.28, 1);
    labelGroup.add(sprite);

    const matchingMesh = modelMeshes[key];
    if (matchingMesh?.material?.emissive) {
      matchingMesh.material.emissive.set(key === activeKey ? "#c77d96" : "#713b55");
      matchingMesh.material.emissiveIntensity = key === activeKey ? 0.65 : 0.32;
    }
  });
  if (activeKey) {
    const target = modelMeshes[activeKey];
    if (target?.material?.emissive) {
      target.material.emissive.set("#c77d96");
      target.material.emissiveIntensity = 0.75;
    }
  }
}

function markerPosition(key) {
  const positions = {
    bust: [-1.12, 1.65, 0.15],
    underBust: [1.05, 0.95, 0.15],
    waist: [1.05, 0.28, 0.15],
    hip: [1.15, -0.12, 0.15],
    shoulder: [-1.05, 1.95, 0.15],
    armhole: [-1.35, 1.45, 0.15],
    sleeveLength: [1.45, 0.9, 0.15],
    chest: [-1.12, 1.65, 0.15],
    neck: [0.95, 2.25, 0.15],
    neckWidth: [-0.95, 2.25, 0.8],
    neckDepth: [0.95, 2.05, 0.8],
    blouseLength: [1.05, 0.65, 0.15],
    topLength: [1.05, 0.65, 0.15],
    shirtLength: [1.05, 0.45, 0.15],
    frontNeckDepth: [-0.95, 2.05, 0.15],
    backNeckDepth: [0.95, 2.05, -0.15],
    bottomLength: [0.95, -1.9, 0.15],
    thigh: [1.05, -1.25, 0.15],
    knee: [1.05, -1.75, 0.15],
    inseam: [-1.05, -1.95, 0.15],
    outseam: [1.05, -1.95, 0.15],
    ankle: [-0.95, -2.55, 0.15],
    pantLength: [0.95, -2.35, 0.15],
    shoulderWidth: [-1.05, 1.95, 0.15],
    chestCircumference: [-1.12, 1.55, 0.15],
    waistCircumference: [1.05, 0.28, 0.15],
    hipCircumference: [1.15, -0.12, 0.15],
    neckCircumference: [0.95, 2.25, 0.15],
    leftArmLength: [-1.45, 0.95, 0.15],
    rightArmLength: [1.45, 0.95, 0.15],
    thighCircumference: [1.05, -1.25, 0.15],
    kneeCircumference: [1.05, -1.75, 0.15],
    calfCircumference: [1.05, -2.25, 0.15],
    overallBodyHeight: [0, 2.95, 0.15],
  };
  const position = positions[key] || [1.2, 1.2, 0.15];
  return new THREE.Vector3(position[0], position[1], position[2]);
}

function updateAvatarDimensions(unit) {
  const measurements = {};
  const measurementKeys = new Set(Object.values(templates).flatMap((fields) => fields.map(([key]) => key)));
  measurementKeys.forEach((key) => {
    const value = Number(document.querySelector(`[name="${key}"]`)?.value);
    if (Number.isFinite(value) && value > 0) measurements[key] = unit === "in" ? value * 2.54 : value;
  });
  const get = (...keys) => keys.map((key) => measurements[key]).find((value) => Number.isFinite(value));
  const chestRatio = (get("chestCircumference", "chest", "bust") || 95) / 95;
  const waistRatio = (get("waistCircumference", "waist") || 80) / 80;
  const hipRatio = (get("hipCircumference", "hip") || 100) / 100;
  const shoulderRatio = (get("shoulderWidth", "shoulder") || 40) / 40;
  const heightCm = Number(document.querySelector("#profileHeightCm")?.value)
    || measurements.overallBodyHeight
    || 165;
  mannequin.model.scale.set(1, THREE.MathUtils.clamp(heightCm / 165, 0.78, 1.35), 1);
  mannequin.modelMeshes.torso.scale.set(1.08 * Math.sqrt(chestRatio), 1, 0.58 * Math.sqrt(chestRatio));
  mannequin.modelMeshes.waist.scale.set(1.05 * Math.sqrt(waistRatio), 0.16, 0.52 * Math.sqrt(waistRatio));
  mannequin.modelMeshes.hips.scale.set(1.15 * Math.sqrt(hipRatio), 0.38, 0.58 * Math.sqrt(hipRatio));
  mannequin.armMeshes.forEach((arm) => {
    arm.position.x = Math.sign(arm.userData.baseX) * (1.02 * shoulderRatio);
    const length = arm.name === "leftArm" ? measurements.leftArmLength : measurements.rightArmLength;
    arm.scale.set(1, length ? THREE.MathUtils.clamp(length / 60, 0.75, 1.35) : 1, 1);
  });
  mannequin.legMeshes.forEach((leg) => {
    const thighRatio = (measurements.thighCircumference || 55) / 55;
    leg.scale.set(Math.sqrt(thighRatio), 1, Math.sqrt(thighRatio));
  });
}

function createTextSprite(text) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  const context = canvas.getContext("2d");
  context.fillStyle = "rgba(36,26,32,.92)";
  context.beginPath();
  context.roundRect(8, 8, 496, 112, 22);
  context.fill();
  context.fillStyle = "#ffffff";
  context.font = "700 36px DM Sans, Arial";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text, 256, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
  map: texture,
  depthTest: false,
  depthWrite: false
});
}
function setAvatarView(view) {
  if (!mannequin) {
    initMannequin();
  }
  if (!mannequin) return;
  if (view === "front") {
    mannequin.model.rotation.set(0, 0, 0);
    mannequin.camera.position.set(0, 0.1, 8);
  } else if (view === "side") {
    mannequin.model.rotation.set(0, Math.PI / 2, 0);
    mannequin.camera.position.set(0, 0.1, 8);
  } else if (view === "back") {
    mannequin.model.rotation.set(0, Math.PI, 0);
    mannequin.camera.position.set(0, 0.1, 8);
  } else {
    mannequin.model.rotation.set(0, 0, 0);
    mannequin.camera.position.set(0, 0.1, 8);
  }
}
