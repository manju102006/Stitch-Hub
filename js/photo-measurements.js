import {
  closePoseDetector,
  createPoseDetector,
  detectImagePoseDetailed,
  validatePoseView
} from "./pose-detection.js";
import {
  captureFrameCanvas,
  startCamera,
  stopCamera
} from "./body-camera.js";
import { calculateBodyMeasurements } from "./measurement-calculator.js";
import {
  applyBodyScanResult,
  getProfileEstimatePreview
} from "./measurements.js";
import { escapeHtml, showToast } from "./utils.js";

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MIN_DIMENSION = 320;
const MAX_PIXELS = 24_000_000;
const MAX_PROCESSING_DIMENSION = 1600;
const supportedExtensions = ["jpg", "jpeg", "png", "webp"];

const state = {
  detector: null,
  captures: { front: null, side: null },
  previewUrls: { front: null, side: null },
  frontWidth: 0,
  result: null,
  cameraStream: null,
  cameraView: "front",
  cameraCaptureCanvas: null
};

export function setupPhotoMeasurements() {
  const dialog = document.querySelector("#bodyScanDialog");
  if (!dialog) return;

  document.querySelector("#startBodyScan")?.addEventListener("click", openScan);
  document.querySelector("#photoFrontInput")?.addEventListener("change", (event) => handleUpload("front", event));
  document.querySelector("#photoSideInput")?.addEventListener("change", (event) => handleUpload("side", event));
  document.querySelector("#frontChoose")?.addEventListener("click", () => chooseFile("front"));
  document.querySelector("#sideChoose")?.addEventListener("click", () => chooseFile("side"));
  document.querySelector("#frontCamera")?.addEventListener("click", () => openCamera("front"));
  document.querySelector("#sideCamera")?.addEventListener("click", () => openCamera("side"));
  document.querySelector("#cameraCapture")?.addEventListener("click", captureCamera);
  document.querySelector("#cameraCancel")?.addEventListener("click", closeCamera);
  document.querySelector("#testMediaPipeDetection")?.addEventListener("click", runMediaPipeDiagnostic);
  document.querySelector("#frontReplace")?.addEventListener("click", () => chooseFile("front"));
  document.querySelector("#sideReplace")?.addEventListener("click", () => chooseFile("side"));
  document.querySelector("#frontRemove")?.addEventListener("click", () => removeUpload("front"));
  document.querySelector("#sideRemove")?.addEventListener("click", () => removeUpload("side"));
  document.querySelector("#processPhotos")?.addEventListener("click", processPhotos);
  document.querySelector("#usePhotoResults")?.addEventListener("click", usePhotoResults);
  document.querySelector("#retryPhotoScan")?.addEventListener("click", resetScan);
  dialog.querySelector("[data-close-scan]")?.addEventListener("click", closeScan);
  dialog.addEventListener("close", releaseResources);
  window.addEventListener("pagehide", releaseResources, { once: true });
}

function openScan() {
  const dressType = document.querySelector("#dressType")?.value;
  if (!dressType) {
    showToast("Select a tailoring profile before starting photo measurements.", "error");
    return;
  }
  releaseResources();
  document.querySelector("#scanHeightCm").value =
    document.querySelector("#profileHeightCm")?.value || "";
  document.querySelector("#scanUnit").value =
    document.querySelector("#measurementUnit")?.value || "cm";
  document.querySelector("#photoConsent").checked = false;
  document.querySelector("#photoStatus").textContent =
    "Choose one front-view and one side-view full-body photograph.";
  setProgress(0);
  setStep("upload");
  document.querySelector("#bodyScanDialog").showModal();
}

function chooseFile(view) {
  document.querySelector(`#photo${capitalize(view)}Input`)?.click();
}

async function handleUpload(view, event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;

  const status = document.querySelector(`#${view}PhotoStatus`);
  const preview = document.querySelector(`#${view}PhotoPreview`);
  setProgress(10);
  status.textContent = "Checking file type and size…";
  status.classList.remove("error");

  const fileError = validateFile(file);
  if (fileError) {
    status.textContent = fileError;
    status.classList.add("error");
    return;
  }

  let objectUrl = null;
  try {
    objectUrl = URL.createObjectURL(file);
    const image = await loadImage(objectUrl);
    const dimensionError = validateDimensions(image);
    if (dimensionError) throw new Error(dimensionError);
    console.info(
      "[StitchHub] Uploaded image dimensions",
      `${view}: ${image.naturalWidth}x${image.naturalHeight}`
    );

    if (state.previewUrls[view]) URL.revokeObjectURL(state.previewUrls[view]);
    state.previewUrls[view] = objectUrl;
    preview.src = objectUrl;
    preview.hidden = false;
    document.querySelector(`#${view}Replace`).hidden = false;
    document.querySelector(`#${view}Remove`).hidden = false;

    setProgress(35);
    status.textContent = "Compressing image in memory…";
    const dataUrl = await compressImage(image);
    setProgress(60);
    status.textContent = "Loading MediaPipe Pose Landmarker…";
    const detector = await getDetector();
    const processingImage = await loadImage(dataUrl);
    const diagnosticCanvas = imageToCanvas(processingImage);
    const imageResult = detectImagePoseDetailed(detector, processingImage);
    const canvasResult = detectImagePoseDetailed(detector, diagnosticCanvas);
    const selected = canvasResult.poseCount > 0 ? canvasResult : imageResult;
    console.info(
      "[StitchHub] HTMLImageElement vs HTMLCanvasElement",
      { image: imageResult, canvas: canvasResult }
    );
    showDiagnosticPreview(diagnosticCanvas, selected);
    const landmarks = selected.landmarks;
    const referenceWidth = view === "side" ? state.frontWidth : 0;
    const quality = validatePoseView(landmarks, view, referenceWidth);
    console.info(
      `[StitchHub] ${view === "front" ? "Front" : "Side"} view validation`,
      quality
    );
    if (!quality.valid) {
      state.captures[view] = null;
      status.textContent = quality.message;
      status.classList.add("error");
      setProgress(0);
      updateProcessButton();
      return;
    }

    state.captures[view] = {
      dataUrl,
      landmarks,
      width: projectedBodyWidth(landmarks)
    };
    if (view === "front") state.frontWidth = state.captures.front.width;
    status.textContent = quality.message;
    setProgress(100);
    updateProcessButton();

    if (view === "front" && state.captures.side) {
      await revalidateSide();
    }
  } catch (error) {
    if (objectUrl && state.previewUrls[view] !== objectUrl) URL.revokeObjectURL(objectUrl);
    state.captures[view] = null;
    status.textContent = friendlyImageError(error);
    status.classList.add("error");
    setProgress(0);
    updateProcessButton();
  }
}

async function openCamera(view) {
  state.cameraView = view;
  const section = document.querySelector("#cameraCaptureSection");
  const video = document.querySelector("#cameraVideo");
  const status = document.querySelector("#cameraStatus");
  const captureButton = document.querySelector("#cameraCapture");
  section.hidden = false;
  document.querySelector("#cameraCaptureTitle").textContent =
    `Capture ${view === "front" ? "front" : "side"} view`;
  status.textContent = "Starting camera…";
  status.classList.remove("error");
  captureButton.disabled = true;
  try {
    state.cameraStream = await startCamera(video);
    status.textContent = "Camera ready. Position the full body in frame.";
    captureButton.disabled = false;
  } catch (error) {
    status.textContent = error.message || "The camera could not be started.";
    status.classList.add("error");
    closeCamera();
  }
}

async function captureCamera() {
  const view = state.cameraView;
  const video = document.querySelector("#cameraVideo");
  const status = document.querySelector("#cameraStatus");
  try {
    const canvas = captureFrameCanvas(video);
    state.cameraCaptureCanvas = canvas;
    showDiagnosticPreview(canvas, {
      sourceType: "HTMLCanvasElement",
      width: canvas.width,
      height: canvas.height
    });
    const dataUrl = canvasToDataUrl(canvas);
    const image = await loadImage(dataUrl);
    const processingCanvas = imageToCanvas(image);
    const detector = await getDetector();
    const imageResult = detectImagePoseDetailed(detector, image);
    const canvasResult = detectImagePoseDetailed(detector, processingCanvas);
    const selected = canvasResult.poseCount > 0 ? canvasResult : imageResult;
    showDiagnosticPreview(processingCanvas, selected);
    const landmarks = selected.landmarks;
    const quality = validatePoseView(
      landmarks,
      view,
      view === "side" ? state.frontWidth : 0
    );
    if (!quality.valid) {
      status.textContent = quality.message;
      status.classList.add("error");
      return;
    }
    state.captures[view] = {
      dataUrl,
      landmarks,
      width: projectedBodyWidth(landmarks)
    };
    if (view === "front") state.frontWidth = state.captures.front.width;
    const viewStatus = document.querySelector(`#${view}PhotoStatus`);
    viewStatus.textContent = quality.message;
    viewStatus.classList.remove("error");
    const preview = document.querySelector(`#${view}PhotoPreview`);
    preview.src = dataUrl;
    preview.hidden = false;
    updateProcessButton();
    closeCamera();
  } catch (error) {
    status.textContent = friendlyImageError(error);
    status.classList.add("error");
  }
}

function closeCamera() {
  stopCamera(state.cameraStream, document.querySelector("#cameraVideo"));
  state.cameraStream = null;
  document.querySelector("#cameraCaptureSection").hidden = true;
  document.querySelector("#cameraCapture").disabled = true;
}

async function revalidateSide() {
  const capture = state.captures.side;
  if (!capture) return;
  const quality = validatePoseView(capture.landmarks, "side", state.frontWidth);
  const status = document.querySelector("#sidePhotoStatus");
  if (!quality.valid) {
    state.captures.side = null;
    status.textContent = quality.message;
    status.classList.add("error");
  } else {
    status.textContent = quality.message;
    status.classList.remove("error");
  }
  updateProcessButton();
}

function removeUpload(view) {
  if (state.previewUrls[view]) URL.revokeObjectURL(state.previewUrls[view]);
  state.previewUrls[view] = null;
  state.captures[view] = null;
  if (view === "front") state.frontWidth = 0;
  const preview = document.querySelector(`#${view}PhotoPreview`);
  preview.removeAttribute("src");
  preview.hidden = true;
  document.querySelector(`#${view}Replace`).hidden = true;
  document.querySelector(`#${view}Remove`).hidden = true;
  const status = document.querySelector(`#${view}PhotoStatus`);
  status.textContent = "No image selected.";
  status.classList.remove("error");
  updateProcessButton();
}

async function processPhotos() {
  const heightCm = Number(document.querySelector("#scanHeightCm").value);
  if (!Number.isFinite(heightCm) || heightCm < 120 || heightCm > 230) {
    document.querySelector("#photoStatus").textContent =
      "Enter your measured height between 120 and 230 cm.";
    document.querySelector("#photoStatus").classList.add("error");
    return;
  }
  if (!document.querySelector("#photoConsent").checked) {
    document.querySelector("#photoStatus").textContent =
      "Confirm temporary on-device processing before continuing.";
    document.querySelector("#photoStatus").classList.add("error");
    return;
  }
  if (!state.captures.front || !state.captures.side) {
    document.querySelector("#photoStatus").textContent =
      "Upload and validate both a front and side full-body photograph.";
    document.querySelector("#photoStatus").classList.add("error");
    return;
  }

  setStep("processing");
  setProgress(15);
  try {
    setProgress(55);
    const result = await calculateBodyMeasurements(
      state.captures.front,
      state.captures.side,
      heightCm
    );
    console.info("[StitchHub] Measurement calculation result", result);
    setProgress(90);
    state.result = { ...result, heightCm };
    renderReview(result);
    setProgress(100);
    setStep("review");
  } catch (error) {
    setProgress(0);
    setStep("review");
    const message = friendlyImageError(error);
    console.error("[StitchHub] Measurement calculation failed", error);
    document.querySelector("#photoResults").innerHTML =
      `<p class="scan-error">${escapeHtml(message)}</p>`;
    document.querySelector("#usePhotoResults").disabled = true;
  }
}

function renderReview(result) {
  const dressType = document.querySelector("#dressType").value;
  const unit = document.querySelector("#scanUnit").value === "in" ? "in" : "cm";
  const factor = unit === "in" ? 1 / 2.54 : 1;
  const entries = getProfileEstimatePreview(dressType, result);
  const rows = entries.map((entry) => {
    const hasEstimate = Number.isFinite(entry.estimatedValue);
    const estimated = hasEstimate
      ? `${(entry.estimatedValue * factor).toFixed(1)} ${unit}`
      : "Missing";
    const confidence = hasEstimate
      ? `${escapeHtml(entry.confidence)} · unverified`
      : "Manual input required";
    const source = hasEstimate ? sourceLabel(entry.source) : "No reliable calculation";
    return `<tr>
      <th scope="row">${escapeHtml(entry.label)}</th>
      <td>${estimated}</td>
      <td>${unit}</td>
      <td><span class="scan-badge">${confidence}</span></td>
      <td>${escapeHtml(source)}</td>
      <td><input class="photo-correction" type="number" min="0.1" max="300" step="0.1" inputmode="decimal" data-photo-correction="${entry.key}" aria-label="Manual correction for ${escapeHtml(entry.label)}" placeholder="Manual ${unit}"></td>
      <td><label class="measurement-verification"><input type="checkbox" data-photo-verify="${entry.key}"> Verified</label></td>
    </tr>`;
  }).join("");

  const warning = result.processingWarning
    ? `<p class="scan-error">${escapeHtml(result.processingWarning)}</p>`
    : "";
  document.querySelector("#photoResults").innerHTML =
    `${warning}<p class="photo-review-note">AI values are unverified estimates, not tailoring-grade measurements. Correct or leave missing values for manual tape measurement.</p>
    <div class="scan-results-scroll"><table class="photo-review-table"><thead><tr>
      <th>Measurement</th><th>AI estimate</th><th>Unit</th><th>Confidence</th><th>Source</th><th>Manual correction</th><th>Verify</th>
    </tr></thead><tbody>${rows}</tbody></table></div>`;
  document.querySelector("#usePhotoResults").disabled = false;
  document.querySelector("#photoStatus").textContent =
    "Review every estimate, correct as needed, and verify only after tape measurement.";
  document.querySelector("#photoStatus").classList.remove("error");
}

function usePhotoResults() {
  if (!state.result) return;
  const corrections = {};
  const verifiedKeys = [];
  document.querySelectorAll("[data-photo-correction]").forEach((input) => {
    const value = Number(input.value);
    if (Number.isFinite(value) && value > 0) corrections[input.dataset.photoCorrection] = value;
  });
  document.querySelectorAll("[data-photo-verify]").forEach((checkbox) => {
    if (checkbox.checked) verifiedKeys.push(checkbox.dataset.photoVerify);
  });
  const applied = applyBodyScanResult(
    { ...state.result, measurementUnit: document.querySelector("#scanUnit").value },
    corrections,
    verifiedKeys
  );
  if (!applied) return;
  showToast("Photo estimates added to the selected profile. Review and save when ready.", "success");
  closeScan();
}

function resetScan() {
  releaseResources();
  document.querySelector("#scanHeightCm").value = "";
  document.querySelector("#photoConsent").checked = false;
  document.querySelector("#photoStatus").textContent =
    "Choose one front-view and one side-view full-body photograph.";
  document.querySelector("#photoStatus").classList.remove("error");
  document.querySelector("#photoResults").replaceChildren();
  setProgress(0);
  setStep("upload");
}

function closeScan() {
  document.querySelector("#bodyScanDialog").close();
}

function releaseResources() {
  closeCamera();
  closePoseDetector(state.detector);
  state.detector = null;
  Object.values(state.previewUrls).forEach((url) => {
    if (url) URL.revokeObjectURL(url);
  });
  state.previewUrls = { front: null, side: null };
  state.captures = { front: null, side: null };
  state.frontWidth = 0;
  state.result = null;
  state.cameraCaptureCanvas = null;
  ["front", "side"].forEach((view) => {
    const preview = document.querySelector(`#${view}PhotoPreview`);
    preview?.removeAttribute("src");
    if (preview) preview.hidden = true;
    const replace = document.querySelector(`#${view}Replace`);
    const remove = document.querySelector(`#${view}Remove`);
    if (replace) replace.hidden = true;
    if (remove) remove.hidden = true;
    const input = document.querySelector(`#photo${capitalize(view)}Input`);
    if (input) input.value = "";
    const status = document.querySelector(`#${view}PhotoStatus`);
    if (status) {
      status.textContent = "No image selected.";
      status.classList.remove("error");
    }
  });
  document.querySelector("#usePhotoResults")?.setAttribute("disabled", "");
  document.querySelector("#processPhotos")?.setAttribute("disabled", "");
}

function validateFile(file) {
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (!supportedExtensions.includes(extension) &&
      !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    return "Unsupported file. Choose a JPG, JPEG, PNG or WEBP image.";
  }
  if (file.size <= 0) return "The selected file is empty.";
  if (file.size > MAX_FILE_BYTES) {
    return "The image is larger than 12 MB. Choose a smaller photograph.";
  }
  return "";
}

function validateDimensions(image) {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (width < MIN_DIMENSION || height < MIN_DIMENSION) {
    return `The image is too small. Use a photo at least ${MIN_DIMENSION} × ${MIN_DIMENSION} pixels.`;
  }
  if (width * height > MAX_PIXELS) {
    return "The image has too many pixels. Choose a photograph under 24 megapixels.";
  }
  return "";
}

async function compressImage(image) {
  const scale = Math.min(1, MAX_PROCESSING_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser could not prepare the image.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvasToDataUrl(canvas);
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

function canvasToDataUrl(canvas) {
  return canvas.toDataURL("image/jpeg", 0.88);
}

function imageToCanvas(image) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("The diagnostic canvas could not be created.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function showDiagnosticPreview(canvas, result) {
  const preview = document.querySelector("#mediaPipeDiagnosticCanvas");
  preview.width = canvas.width;
  preview.height = canvas.height;
  preview.hidden = false;
  preview.getContext("2d").drawImage(canvas, 0, 0);
  document.querySelector("#mediaPipeDiagnosticResults").textContent =
    JSON.stringify({
      sourceType: result.sourceType,
      dimensions: `${result.width || canvas.width}x${result.height || canvas.height}`,
      poseCount: result.poseCount,
      inferenceMs: result.inferenceMs
    }, null, 2);
}

async function runMediaPipeDiagnostic() {
  const output = document.querySelector("#mediaPipeTestResults");
  output.textContent = "Running MediaPipe diagnostic tests…";
  const tests = [
    ["Known front sample", window.sitePath("/libs/mediapipe/samples/pose.jpg"), "front"],
    ["Known side sample", window.sitePath("/libs/mediapipe/samples/pose.jpg"), "side"],
    ["User upload", null, "front"],
    ["Camera capture", null, "front"]
  ];
  const results = [];
  try {
    const fullDetector = await getDetector();
    const liteDetector = await createPoseDetector("IMAGE", "lite");
    for (const [label, url, view] of tests) {
      let source = null;
      if (url) {
        source = await loadImage(url);
      } else if (label === "User upload") {
        source = document.querySelector(`#${view}PhotoPreview`);
        if (source.hidden || !source.src) {
          results.push({ label, status: "Skipped", detail: "Upload a photograph first." });
          continue;
        }
      } else {
        if (!state.cameraCaptureCanvas) {
          results.push({ label, status: "Skipped", detail: "Capture a camera photo first." });
          continue;
        }
        source = state.cameraCaptureCanvas;
      }
      const canvas = imageToCanvas(source);
      const fullResult = detectImagePoseDetailed(fullDetector, canvas);
      const liteResult = detectImagePoseDetailed(liteDetector, canvas);
      results.push(
        {
          label: `${label} (Full)`,
          status: fullResult.poseCount ? "PASS" : "FAIL",
          poseCount: fullResult.poseCount,
          inferenceMs: fullResult.inferenceMs,
          dimensions: `${fullResult.width}x${fullResult.height}`
        },
        {
          label: `${label} (Lite)`,
          status: liteResult.poseCount ? "PASS" : "FAIL",
          poseCount: liteResult.poseCount,
          inferenceMs: liteResult.inferenceMs,
          dimensions: `${liteResult.width}x${liteResult.height}`
        }
      );
    }
    closePoseDetector(liteDetector);
  } catch (error) {
    results.push({ label: "Diagnostic", status: "ERROR", detail: friendlyImageError(error) });
  }
  output.textContent = JSON.stringify(results, null, 2);
}

async function getDetector() {
  if (!state.detector) state.detector = await createPoseDetector();
  return state.detector;
}

function updateProcessButton() {
  const button = document.querySelector("#processPhotos");
  if (button) button.disabled = !(state.captures.front && state.captures.side);
}

function setStep(step) {
  document.querySelectorAll("[data-photo-step]").forEach((element) => {
    element.hidden = element.dataset.photoStep !== step;
  });
  const progress = ["upload", "processing", "review"];
  const current = progress.indexOf(step);
  document.querySelectorAll("[data-photo-progress]").forEach((element) => {
    const index = progress.indexOf(element.dataset.photoProgress);
    element.classList.toggle("active", index === current);
    element.classList.toggle("complete", index < current);
  });
}

function setProgress(value) {
  const progress = document.querySelector("#photoProgress");
  if (progress) progress.value = value;
}

function sourceLabel(source) {
  const labels = {
    "pose-landmarks": "MediaPipe pose landmarks",
    "front-side-silhouette-ellipse-estimate": "Front/side silhouette estimate",
    "customer-provided-height": "Customer-provided height"
  };
  return labels[source] || source;
}

function friendlyImageError(error) {
  const message = String(error?.message || error || "");
  if (/MediaPipe|Pose Landmarker|WASM|CDN|downloaded|initialized/i.test(message)) {
    return message;
  }
  if (/No body pose|pose was detected|complete body/i.test(message)) {
    return "No body pose was detected. Use a clear full-body photo with the head, shoulders, hips, knees and ankles visible.";
  }
  if (/not fully loaded|could not be opened/i.test(message)) {
    return "The photograph could not be opened. Choose a different JPG, JPEG, PNG or WEBP image.";
  }
  return message || "The photograph could not be processed. You can enter measurements manually.";
}

function projectedBodyWidth(landmarks) {
  const shoulder = Math.abs(landmarks[11].x - landmarks[12].x);
  const hip = Math.abs(landmarks[23].x - landmarks[24].x);
  return (shoulder + hip) / 2;
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The photograph could not be opened."));
    image.src = src;
  });
}
