/**
 * StitchHub Smart Body Measurement — Main Application
 * Extends existing MediaPipe pose detection, 4-step workflow, Three.js avatar,
 * local profiles, and Firebase bridge without removing existing capabilities.
 */
import {
  MEASUREMENT_META,
  analyzeLighting,
  analyzePoseFrame,
  estimateMeasurementsFromPoses,
  convertValue,
  round1,
  suggestGarmentSize,
} from "./measurement-engine.js";
import { StitchHubAvatarViewer, AVATAR_MODELS } from "./avatar-viewer.js";

// ======================================
// DOM HELPERS & CONSTANTS
// ======================================
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const STORE = "stitchhub_measurement_profiles_v1";
const HISTORY = "stitchhub_scan_history_v1";

const garmentFields = {
  Blouse: [
    "Bust",
    "Under bust",
    "Waist",
    "Shoulder",
    "Armhole",
    "Arm length",
    "Sleeve length",
    "Blouse length",
    "Front neck depth",
    "Back neck depth",
  ],
  Chudi: [
    "Bust",
    "Waist",
    "Hip",
    "Shoulder",
    "Armhole",
    "Arm length",
    "Sleeve length",
    "Kurti length",
    "Neck width",
    "Neck depth",
  ],
  Shirt: [
    "Chest",
    "Waist",
    "Shoulder",
    "Neck",
    "Armhole",
    "Arm length",
    "Sleeve length",
    "Shirt length",
  ],
  Pants: [
    "Waist",
    "Hip",
    "Thigh",
    "Knee",
    "Ankle",
    "Inseam",
    "Outseam",
    "Rise",
  ],
  General: [
    "Chest / Bust",
    "Waist",
    "Hip",
    "Shoulder",
    "Armhole",
    "Arm length",
    "Sleeve length",
    "Body length",
    "Thigh",
    "Inseam",
  ],
};

const POSE_CONNECTIONS = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27],
  [24, 26], [26, 28], [27, 29], [29, 31], [28, 30], [30, 32],
];

// ======================================
// APPLICATION STATE
// ======================================
let currentView = "dashboard";
let currentStep = 1;
let stream = null;
let currentFacingMode = "environment";
let videoDevices = [];

// MediaPipe state
let poseLandmarker = null;
let poseAnimationId = null;
let poseLoading = false;
let latestPose = null;
let latestAnalysis = null;
let lastVideoTime = -1;
let lastLightingCheckAt = 0;
let latestLighting = null;

// Guided Front & Side capture state
let targetPoseView = "front"; // 'front' | 'side'
let capturedPoses = { front: null, side: null }; // { landmarks, aspect, capturedAt, thumbUrl?, lighting, score }
let autoCaptureEnabled = true;
let autoCaptureTimer = null;
let stablePoseStarted = null;
let lastPoseSignature = null;
let autoCaptureLocked = false;
let countdownValue = 3;

// Measurement editing & profile state
let captureUnit = "in";
let editingProfileId = null;
let pendingEstimates = {}; // { [fieldName]: { value, valueCm, unit, confidence, note, source } }
let originalEstimateValues = {}; // { [fieldName]: number (in captureUnit) }
let pendingMeasurements = {}; // current confirmed/edited numeric values
let pendingSources = {}; // { [fieldName]: 'camera_estimate' | 'edited_estimate' | 'manual' }
let pendingHeightCm = null;
let pendingSizeSuggestion = null;
let usedCameraScan = false;
let attachingProfileId = null;
let isSavingProfile = false;
let activeAuthUid = null;

// Storage
let profiles = loadStorage(STORE, []);
let history = loadStorage(HISTORY, []);
let correctionRequests = [];

// 3D Avatar viewer instances
let avatarViewer = null;
let profileViewAvatar = null;
let viewingProfileId = null;

// ======================================
// UTILITY HELPERS
// ======================================
function loadStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function persistLocal() {
  try {
    localStorage.setItem(STORE, JSON.stringify(profiles));
    localStorage.setItem(HISTORY, JSON.stringify(history));
  } catch (err) {
    console.warn("Local storage write failed:", err);
  }
  renderStats();
}

function escapeHtml(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

let toastTimer = null;
function toast(message) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = message;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function revokeThumb(pose) {
  if (pose?.thumbUrl) {
    try {
      URL.revokeObjectURL(pose.thumbUrl);
    } catch {}
    pose.thumbUrl = null;
  }
}

function clearCapturedPoses() {
  revokeThumb(capturedPoses.front);
  revokeThumb(capturedPoses.side);
  capturedPoses = { front: null, side: null };
  updateCaptureUI();
}

// ======================================
// AI SCANNING ASSISTANT UI
// ======================================
function updateAssistant({ title, message, state = "loading", score = null, checks = null }) {
  const statusText = $("#poseStatusText");
  const statusTitle = $("#poseStatusTitle");
  const indicator = $("#poseIndicator");
  const qualityBadge = $("#poseQualityScore");
  const statusBox = $("#poseStatus");

  if (statusTitle && title) statusTitle.textContent = title;
  if (statusText && message) statusText.textContent = message;
  if (indicator) indicator.dataset.state = state;
  if (statusBox) {
    statusBox.classList.toggle("detected", state === "ready");
    statusBox.classList.toggle("warning", state === "warning");
    statusBox.classList.toggle("error", state === "error");
  }

  if (qualityBadge) {
    if (score == null) {
      qualityBadge.hidden = true;
    } else {
      qualityBadge.hidden = false;
      qualityBadge.textContent = `${score}%`;
    }
  }

  // Mirror friendly guidance in the right-hand Assistant panel
  const sideTitle = $("#assistantTitle");
  const sideMsg = $("#assistantMessage");
  if (sideTitle && title) sideTitle.textContent = title;
  if (sideMsg && message) sideMsg.textContent = message;

  // Update live checklist pills
  if (checks) {
    checks.forEach((c) => {
      const pill = $(`.check-pill[data-check="${c.id}"]`);
      if (!pill) return;
      pill.classList.remove("ok", "warn", "error");
      pill.classList.add(c.level || (c.ok ? "ok" : "warn"));
      pill.title = c.tip || "";
    });
  }

  const guideSvg = $("#bodyGuideSvg");
  if (guideSvg) guideSvg.classList.toggle("ready", state === "ready");
}

function resetCheckPills() {
  $$(".check-pill").forEach((pill) => {
    pill.classList.remove("ok", "warn", "error");
    pill.title = "";
  });
}

// ======================================
// MEDIAPIPE POSE DETECTION
// ======================================
async function initializePoseDetection() {
  if (poseLandmarker || poseLoading) return;
  poseLoading = true;
  updateAssistant({
    title: "Loading body detection…",
    message: "Preparing local MediaPipe pose model. Processing stays in your browser.",
    state: "loading",
  });

  try {
    const vision = await import(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/vision_bundle.mjs"
    );
    const fileset = await vision.FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm",
    );
    const modelUrl =
      "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

    poseLandmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: modelUrl, delegate: "CPU" },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

    updateAssistant({
      title: targetPoseView === "front" ? "Ready for Front Scan" : "Ready for Side Scan",
      message:
        targetPoseView === "front"
          ? "Stand straight facing the camera with both arms slightly away from your body."
          : "Turn sideways for the side scan so your profile is visible from head to ankles.",
      state: "ready",
    });
  } catch (error) {
    console.error("MediaPipe initialization failed:", error);
    poseLandmarker = null;
    updateAssistant({
      title: "Body detection unavailable",
      message:
        "Could not load the pose model (check your internet connection). You can still capture manually or switch to manual measurements.",
      state: "error",
    });
  } finally {
    poseLoading = false;
  }
}

function drawPoseLandmarks(landmarks, isReady) {
  const video = $("#camera");
  const canvas = $("#poseCanvas");
  if (!video || !canvas || !video.videoWidth) return;

  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!landmarks) return;

  ctx.lineWidth = Math.max(3, canvas.width * 0.0045);
  ctx.strokeStyle = isReady ? "#5cf08f" : "#f5cf76";

  for (const [start, end] of POSE_CONNECTIONS) {
    const a = landmarks[start];
    const b = landmarks[end];
    if (!a || !b || (a.visibility ?? 1) < 0.4 || (b.visibility ?? 1) < 0.4) continue;
    ctx.beginPath();
    ctx.moveTo(a.x * canvas.width, a.y * canvas.height);
    ctx.lineTo(b.x * canvas.width, b.y * canvas.height);
    ctx.stroke();
  }

  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = isReady ? "#246e42" : "#9c6d1b";
  ctx.lineWidth = 2;

  landmarks.forEach((p, idx) => {
    if (idx > 32 || (p.visibility ?? 1) < 0.4) return;
    ctx.beginPath();
    ctx.arc(p.x * canvas.width, p.y * canvas.height, Math.max(3, canvas.width * 0.0055), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });
}

function getPoseSignature(landmarks) {
  const pts = [0, 11, 12, 23, 24, 27, 28];
  return pts
    .map((i) => (landmarks[i] ? `${landmarks[i].x.toFixed(3)},${landmarks[i].y.toFixed(3)}` : "m"))
    .join("|");
}

function signatureMovement(sigA, sigB) {
  if (!sigA || !sigB) return 1;
  const a = sigA.split("|");
  const b = sigB.split("|");
  let sum = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const [ax, ay] = a[i].split(",").map(Number);
    const [bx, by] = b[i].split(",").map(Number);
    if (Number.isFinite(ax) && Number.isFinite(bx)) {
      sum += Math.hypot(ax - bx, ay - by);
    }
  }
  return sum;
}

function hideAutoCountdown() {
  const overlay = $("#autoCountdown");
  if (overlay) overlay.hidden = true;
  if (autoCaptureTimer) {
    clearInterval(autoCaptureTimer);
    autoCaptureTimer = null;
  }
}

function startAutoCountdown() {
  if (autoCaptureTimer || autoCaptureLocked || !autoCaptureEnabled) return;
  countdownValue = 3;
  const overlay = $("#autoCountdown");
  const num = $("#countdownNumber");
  const label = $("#countdownLabel");
  if (!overlay || !num) return;

  overlay.hidden = false;
  num.textContent = countdownValue;
  if (label) {
    label.textContent =
      targetPoseView === "front" ? "Hold front pose…" : "Hold side pose…";
  }

  autoCaptureTimer = setInterval(() => {
    countdownValue--;
    if (!stream || !latestPose || !latestAnalysis?.ready) {
      hideAutoCountdown();
      stablePoseStarted = null;
      return;
    }
    if (countdownValue > 0) {
      num.textContent = countdownValue;
    } else {
      hideAutoCountdown();
      autoCaptureLocked = true;
      stablePoseStarted = null;
      captureCurrentPose(true);
    }
  }, 1000);
}

function updateAutoCapture(analysis, landmarks) {
  if (!autoCaptureEnabled || !stream || !landmarks || !analysis) {
    hideAutoCountdown();
    stablePoseStarted = null;
    lastPoseSignature = null;
    return;
  }

  if (capturedPoses[targetPoseView]) {
    hideAutoCountdown();
    return;
  }

  if (!analysis.ready) {
    hideAutoCountdown();
    stablePoseStarted = null;
    lastPoseSignature = null;
    return;
  }

  const sig = getPoseSignature(landmarks);
  if (!lastPoseSignature) {
    lastPoseSignature = sig;
    stablePoseStarted = Date.now();
    return;
  }

  const movement = signatureMovement(lastPoseSignature, sig);
  lastPoseSignature = sig;

  if (autoCaptureLocked) {
    if (movement > 0.08) {
      autoCaptureLocked = false;
      stablePoseStarted = Date.now();
    }
    return;
  }

  if (movement > 0.04) {
    hideAutoCountdown();
    stablePoseStarted = Date.now();
    updateAssistant({
      title: "Hold still…",
      message: "Almost there! Stay still for automatic capture.",
      state: "loading",
      score: analysis.score,
      checks: analysis.checks,
    });
    return;
  }

  if (!stablePoseStarted) stablePoseStarted = Date.now();
  if (Date.now() - stablePoseStarted >= 1200) {
    startAutoCountdown();
  }
}

function runPoseDetection() {
  if (!stream || !poseLandmarker) return;
  const video = $("#camera");

  if (video && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const now = performance.now();

    // Sample lighting roughly every 400 ms to stay fast on mobile
    if (now - lastLightingCheckAt > 400) {
      lastLightingCheckAt = now;
      latestLighting = analyzeLighting(video);
    }

    try {
      const result = poseLandmarker.detectForVideo(video, now);
      const landmarks = result?.landmarks?.[0] || null;
      const aspect = video.videoHeight ? video.videoWidth / video.videoHeight : 0.5625;

      latestPose = landmarks;
      latestAnalysis = analyzePoseFrame({
        landmarks,
        targetView: targetPoseView,
        aspect,
        lighting: latestLighting,
      });

      drawPoseLandmarks(landmarks, latestAnalysis.ready);

      if (capturedPoses[targetPoseView]) {
        const nextView = targetPoseView === "front" ? "side" : "front";
        const otherDone = Boolean(capturedPoses[nextView]);
        updateAssistant({
          title: otherDone ? "Both poses captured!" : `${capitalize(targetPoseView)} pose saved`,
          message: otherDone
            ? "Review your photos below, retake if unclear, or continue to estimates."
            : `Switch to the ${nextView} pose tab to continue.`,
          state: "ready",
          score: latestAnalysis.score,
          checks: latestAnalysis.checks,
        });
      } else {
        updateAssistant({
          title: latestAnalysis.ready
            ? "Posture looks great!"
            : `${capitalize(targetPoseView)} pose check`,
          message: latestAnalysis.primaryInstruction,
          state: latestAnalysis.ready
            ? "ready"
            : latestAnalysis.orientation === "none"
              ? "error"
              : "warning",
          score: latestAnalysis.score,
          checks: latestAnalysis.checks,
        });
      }

      updateAutoCapture(latestAnalysis, landmarks);
    } catch (error) {
      console.error("Pose detection frame error:", error);
      updateAssistant({
        title: "Detection paused",
        message: "A temporary detection error occurred. You can capture manually or retry.",
        state: "warning",
      });
    }
  }

  poseAnimationId = requestAnimationFrame(runPoseDetection);
}

function stopPoseDetection() {
  if (poseAnimationId) {
    cancelAnimationFrame(poseAnimationId);
    poseAnimationId = null;
  }
  latestPose = null;
  latestAnalysis = null;
  lastVideoTime = -1;
  const canvas = $("#poseCanvas");
  if (canvas) {
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

// ======================================
// CAMERA MANAGEMENT
// ======================================
function showCameraError(title, message) {
  const banner = $("#cameraErrorBanner");
  if (!banner) return;
  banner.hidden = false;
  $("#cameraErrorTitle").textContent = title;
  $("#cameraErrorMsg").textContent = message;
}

function hideCameraError() {
  const banner = $("#cameraErrorBanner");
  if (banner) banner.hidden = true;
}

async function refreshVideoDevices() {
  try {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devices = await navigator.mediaDevices.enumerateDevices();
    videoDevices = devices.filter((d) => d.kind === "videoinput");
    const switchBtn = $("#switchCamera");
    if (switchBtn && stream) {
      switchBtn.disabled = videoDevices.length < 2 && !/Android|iPhone|iPad/i.test(navigator.userAgent);
      switchBtn.title =
        switchBtn.disabled ? "Only one camera detected on this device." : "Switch front/rear camera";
    }
  } catch {
    videoDevices = [];
  }
}

async function startCamera() {
  hideCameraError();
  if (!navigator.mediaDevices?.getUserMedia) {
    showCameraError(
      "Camera not available",
      "Your browser does not support camera access here. Open the app over HTTPS or localhost, or switch to manual measurements.",
    );
    updateAssistant({
      title: "Camera unavailable",
      message: "Use HTTPS/localhost for camera scanning, or enter measurements manually.",
      state: "error",
    });
    return;
  }

  try {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }

    $("#cameraStatus").textContent = "STARTING…";
    $("#startCamera").disabled = true;

    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: currentFacingMode },
        width: { ideal: 720 },
        height: { ideal: 1280 },
      },
    });

    const video = $("#camera");
    video.srcObject = stream;
    video.style.display = "block";
    // Mirror front camera preview for natural self-alignment
    video.style.transform = currentFacingMode === "user" ? "scaleX(-1)" : "none";
    const poseCanvas = $("#poseCanvas");
    if (poseCanvas) {
      poseCanvas.style.display = "block";
      poseCanvas.style.transform = currentFacingMode === "user" ? "scaleX(-1)" : "none";
    }

    await video.play();
    $("#cameraPlaceholder").style.display = "none";
    $("#cameraStatus").textContent = "CAMERA ON";
    $("#captureFrame").disabled = false;
    $("#stopCamera").disabled = false;
    $("#switchCamera").disabled = false;

    await refreshVideoDevices();
    await initializePoseDetection();
    runPoseDetection();
  } catch (error) {
    console.error("Camera startup error:", error);
    stopCamera();

    const isDenied =
      error.name === "NotAllowedError" || error.name === "PermissionDeniedError";
    const isNotFound = error.name === "NotFoundError" || error.name === "DevicesNotFoundError";

    if (isDenied) {
      showCameraError(
        "Camera permission denied",
        "Allow camera access in your browser settings to scan, or click \"Enter manually instead\" to continue without a camera.",
      );
      updateAssistant({
        title: "Permission denied",
        message: "Enable camera permission in your browser bar, or switch to manual entry.",
        state: "error",
      });
    } else if (isNotFound) {
      showCameraError(
        "No camera detected",
        "Connect a camera or switch to manual tape measurements.",
      );
      updateAssistant({
        title: "No camera found",
        message: "No video camera was detected on this device.",
        state: "error",
      });
    } else {
      showCameraError(
        "Could not start camera",
        `${error.message || "Unexpected camera error."} You can retry or enter measurements manually.`,
      );
      updateAssistant({
        title: "Camera error",
        message: "Could not start the camera preview. Try again or use manual entry.",
        state: "error",
      });
    }
  }
}

async function switchCamera() {
  hideAutoCountdown();
  stablePoseStarted = null;
  lastPoseSignature = null;
  autoCaptureLocked = false;
  currentFacingMode = currentFacingMode === "environment" ? "user" : "environment";
  stopCamera();
  await startCamera();
}

function stopCamera() {
  hideAutoCountdown();
  stablePoseStarted = null;
  lastPoseSignature = null;
  autoCaptureLocked = false;
  stopPoseDetection();

  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }

  const video = $("#camera");
  if (video) {
    video.srcObject = null;
    video.style.display = "none";
    video.style.transform = "none";
  }
  const poseCanvas = $("#poseCanvas");
  if (poseCanvas) poseCanvas.style.transform = "none";

  const placeholder = $("#cameraPlaceholder");
  if (placeholder) placeholder.style.display = "grid";
  const status = $("#cameraStatus");
  if (status) status.textContent = "CAMERA OFF";

  if ($("#startCamera")) $("#startCamera").disabled = false;
  if ($("#captureFrame")) $("#captureFrame").disabled = true;
  if ($("#stopCamera")) $("#stopCamera").disabled = true;
  if ($("#switchCamera")) $("#switchCamera").disabled = true;

  resetCheckPills();
}

function setPoseTarget(view) {
  targetPoseView = view === "side" ? "side" : "front";
  hideAutoCountdown();
  stablePoseStarted = null;
  lastPoseSignature = null;
  autoCaptureLocked = false;

  $("#tabFront")?.classList.toggle("active", targetPoseView === "front");
  $("#tabSide")?.classList.toggle("active", targetPoseView === "side");

  const guideFront = $("#guideFront");
  const guideSide = $("#guideSide");
  if (guideFront) guideFront.style.display = targetPoseView === "front" ? "inline" : "none";
  if (guideSide) guideSide.style.display = targetPoseView === "side" ? "inline" : "none";

  if (stream) {
    updateAssistant({
      title: targetPoseView === "front" ? "Front scan active" : "Side scan active",
      message:
        targetPoseView === "front"
          ? "Stand straight facing the camera with both arms slightly away."
          : "Turn sideways for the side scan and stand tall.",
      state: "loading",
    });
  }
}

function captureCurrentPose(fromAuto = false) {
  const video = $("#camera");
  if (!stream || !video?.videoWidth) {
    toast("Start the camera and wait for the preview.");
    return;
  }

  const slot = targetPoseView;
  const aspect = video.videoHeight ? video.videoWidth / video.videoHeight : 0.5625;
  const cloneLandmarks = latestPose
    ? latestPose.map((p) => ({ x: p.x, y: p.y, z: p.z || 0, visibility: p.visibility ?? 1 }))
    : null;

  if (!cloneLandmarks) {
    toast("No body detected yet. Step back so your full body is visible before capturing.");
    return;
  }

  revokeThumb(capturedPoses[slot]);

  const record = {
    view: slot,
    landmarks: cloneLandmarks,
    aspect,
    score: latestAnalysis?.score ?? 0,
    lighting: latestLighting?.status || "unknown",
    capturedAt: Date.now(),
    autoCaptured: fromAuto,
    thumbUrl: null,
  };

  // Respect explicit photo consent: only keep a local thumbnail blob URL if user opted in
  const keepPreview = Boolean($("#photoSaveConsent")?.checked);
  const finalize = () => {
    capturedPoses[slot] = record;
    usedCameraScan = true;
    updateCaptureUI();
    toast(`${capitalize(slot)} pose captured${fromAuto ? " automatically" : ""}.`);

    // Automatically advance from Front to Side after successful capture
    if (slot === "front" && !capturedPoses.side) {
      setTimeout(() => {
        setPoseTarget("side");
        updateAssistant({
          title: "Now turn sideways",
          message: "Front pose saved! Turn sideways (90°) for the side scan.",
          state: "loading",
        });
      }, 650);
    } else if (capturedPoses.front && capturedPoses.side) {
      updateAssistant({
        title: "Front & Side captured!",
        message: "Review both cards below. Retake if unclear, or generate estimates.",
        state: "ready",
      });
    }
  };

  if (keepPreview) {
    const c = $("#captureCanvas");
    c.width = Math.min(video.videoWidth, 360);
    c.height = Math.round((c.width * video.videoHeight) / video.videoWidth);
    const ctx = c.getContext("2d");
    ctx.drawImage(video, 0, 0, c.width, c.height);
    c.toBlob(
      (blob) => {
        if (blob) record.thumbUrl = URL.createObjectURL(blob);
        finalize();
      },
      "image/jpeg",
      0.72,
    );
  } else {
    finalize();
  }
}

function retakePose(slot) {
  revokeThumb(capturedPoses[slot]);
  capturedPoses[slot] = null;
  autoCaptureLocked = false;
  stablePoseStarted = null;
  lastPoseSignature = null;
  setPoseTarget(slot);
  updateCaptureUI();
  if (!stream) startCamera();
}

function updateCaptureUI() {
  const count = (capturedPoses.front ? 1 : 0) + (capturedPoses.side ? 1 : 0);
  const pct = Math.round((count / 2) * 100);
  $("#frameCount").textContent = `${count} / 2 POSES`;
  $("#capturePercent").textContent = `${pct}%`;
  $("#captureProgress").style.width = `${pct}%`;
  $("#captureProgressText").textContent =
    count === 2
      ? "Both front and side poses captured — ready to estimate!"
      : count === 1
        ? "One pose captured — capture the second pose for best estimate"
        : "Capture Front and Side poses to generate estimates";

  ["front", "side"].forEach((slot) => {
    const data = capturedPoses[slot];
    const cap = capitalize(slot);
    $(`#${slot}Dot`)?.classList.toggle("done", Boolean(data));
    $(`#${slot}TabState`).textContent = data ? `Captured (${data.score}%)` : "Pending";
    $(`#slot${cap}`)?.classList.toggle("done", Boolean(data));
    $(`#retake${cap}`).hidden = !data;

    const thumb = $(`#thumb${cap}`);
    const meta = $(`#meta${cap}`);
    if (data) {
      if (thumb) {
        thumb.innerHTML = data.thumbUrl
          ? `<img src="${data.thumbUrl}" alt="${cap} pose capture">`
          : `<span>✓ ${cap}</span>`;
      }
      if (meta) {
        meta.textContent = `${data.autoCaptured ? "Auto" : "Manual"} · ${data.score}% quality`;
      }
    } else {
      if (thumb) thumb.innerHTML = `<span>${cap}</span>`;
      if (meta) meta.textContent = "Not captured yet";
    }
  });
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

// ======================================
// ESTIMATION & STEP 3 MEASUREMENT FIELDS
// ======================================
function runMeasurementEstimation(heightCmInput) {
  const garment = $("#garmentType").value;
  const fieldsList = garmentFields[garment] || garmentFields.General;
  const gender = $("#avatarGender").value || "female";
  const h = Number(heightCmInput || $("#reviewHeight").value || $("#heightCm").value || 0);

  pendingEstimates = {};
  originalEstimateValues = {};
  pendingSources = {};
  pendingMeasurements = {};

  if (!capturedPoses.front && !capturedPoses.side) {
    renderEstimateBanner(null);
    return;
  }

  const est = estimateMeasurementsFromPoses({
    frontPose: capturedPoses.front,
    sidePose: capturedPoses.side,
    heightCm: h,
    garmentFieldsList: fieldsList,
    unit: captureUnit,
    avatarGender: gender,
  });

  pendingEstimates = est.estimates;
  for (const [name, info] of Object.entries(est.estimates)) {
    originalEstimateValues[name] = info.value;
    pendingMeasurements[name] = info.value;
    pendingSources[name] = "camera_estimate";
  }

  renderEstimateBanner(est);
}

function renderEstimateBanner(est) {
  const banner = $("#estimateBanner");
  const pill = $("#measurementSourcePill");
  const recalcBtn = $("#recalcEstimatesBtn");

  if (!banner) return;
  const hasPoses = Boolean(capturedPoses.front || capturedPoses.side);
  if (recalcBtn) recalcBtn.hidden = !hasPoses;

  if (!est || !hasPoses) {
    banner.hidden = true;
    if (pill) pill.textContent = "Manual tape entry";
    return;
  }

  const estCount = Object.keys(est.estimates).length;
  banner.hidden = false;
  banner.classList.toggle("warn", estCount === 0 || !est.hasSide || est.warnings.length > 0);
  if (pill) {
    pill.textContent = est.hasSide
      ? "Camera estimates (Front + Side) · Verify with tape"
      : "Camera estimates (Front only) · Verify with tape";
  }

  const warningItems = est.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("");
  banner.innerHTML = `
    <b>${estCount} estimate${estCount === 1 ? "" : "s"} generated</b> from ${est.hasFront ? "Front" : ""}${est.hasFront && est.hasSide ? " + " : ""}${est.hasSide ? "Side" : ""} pose${est.heightCm ? ` (calibrated to ${est.heightCm} cm)` : ""}.
    ${warningItems ? `<ul>${warningItems}</ul>` : ""}
  `;
}

function buildFields(preserveExisting = false) {
  const garment = $("#garmentType").value;
  const fieldsList = garmentFields[garment] || garmentFields.General;

  if (!preserveExisting) {
    // Keep existing prefilled values (e.g. from editing a profile or newly generated estimates)
  }

  const html = fieldsList
    .map((name, i) => {
      const est = pendingEstimates[name];
      const val = pendingMeasurements[name] ?? "";
      const orig = originalEstimateValues[name];
      const src = pendingSources[name] || (est ? "camera_estimate" : "manual");
      const meta = MEASUREMENT_META[name];
      const isEdited = orig != null && val !== "" && Math.abs(Number(val) - Number(orig)) > 0.04;

      let badgeHtml = `<span class="field-badge manual">Manual</span>`;
      if (isEdited) {
        badgeHtml = `<span class="field-badge edited">Edited</span>`;
      } else if (est) {
        badgeHtml =
          est.confidence === "medium"
            ? `<span class="field-badge est-med">Estimate</span>`
            : `<span class="field-badge est-low">Rough estimate</span>`;
      }

      const hint = est
        ? `${est.note} (${captureUnit})`
        : meta?.estimableWith === "manual_only"
          ? `Cannot be reliably estimated from pose — measure with tape (${captureUnit === "in" ? "in" : "cm"})`
          : `Enter tape reading in ${captureUnit === "in" ? "inches" : "centimetres"}`;

      const diffHtml = isEdited
        ? `<span class="diff-line">Original estimate: ${Number(orig).toFixed(1)} ${captureUnit} → Now: ${Number(val).toFixed(1)} ${captureUnit}</span>`
        : "";

      return `
        <div class="measure-field ${est ? "is-estimate" : ""} ${isEdited ? "is-edited" : ""}" data-field-wrap="${escapeHtml(name)}">
          <div class="field-head">
            <label for="m${i}">${escapeHtml(name)}</label>
            ${badgeHtml}
          </div>
          <input id="m${i}" type="number" step="0.1" min="0" placeholder="0.0" data-name="${escapeHtml(name)}" value="${val !== "" && val != null ? escapeHtml(val) : ""}">
          <small>${escapeHtml(hint)}</small>
          ${diffHtml}
        </div>`;
    })
    .join("");

  $("#measurementFields").innerHTML = html;

  // Bind live editing listeners for before/after comparison & size suggestion
  $$("#measurementFields input").forEach((input) => {
    input.addEventListener("input", () => {
      const name = input.dataset.name;
      const raw = input.value.trim();
      if (raw === "") {
        delete pendingMeasurements[name];
        pendingSources[name] = pendingEstimates[name] ? "cleared" : "manual";
      } else {
        const num = Number(raw);
        pendingMeasurements[name] = num;
        if (originalEstimateValues[name] != null) {
          pendingSources[name] =
            Math.abs(num - Number(originalEstimateValues[name])) > 0.04
              ? "edited_estimate"
              : "camera_estimate";
        } else {
          pendingSources[name] = "manual";
        }
      }
      updateFieldCardState(input);
      renderSizeSuggestion($("#sizeSuggestionBox"));
      if (avatarViewer && avatarViewer.mode !== "none") {
        avatarViewer.updateMeasurements({
          measurements: pendingMeasurements,
          unit: captureUnit,
          heightCm: Number($("#reviewHeight")?.value || $("#heightCm")?.value || 0) || null,
        });
        populateAvatarMeasureSelect();
      }
    });
  });

  $$(".unit-switch button").forEach((b) =>
    b.classList.toggle("active", b.dataset.unit === captureUnit),
  );
  renderSizeSuggestion($("#sizeSuggestionBox"));
}

function updateFieldCardState(input) {
  const name = input.dataset.name;
  const wrap = input.closest(".measure-field");
  if (!wrap) return;
  const orig = originalEstimateValues[name];
  const raw = input.value.trim();
  const isEdited = orig != null && raw !== "" && Math.abs(Number(raw) - Number(orig)) > 0.04;
  wrap.classList.toggle("is-edited", isEdited);

  const badge = wrap.querySelector(".field-badge");
  if (badge) {
    badge.className = "field-badge";
    if (isEdited) {
      badge.classList.add("edited");
      badge.textContent = "Edited";
    } else if (pendingEstimates[name]) {
      badge.classList.add(pendingEstimates[name].confidence === "medium" ? "est-med" : "est-low");
      badge.textContent =
        pendingEstimates[name].confidence === "medium" ? "Estimate" : "Rough estimate";
    } else {
      badge.classList.add("manual");
      badge.textContent = "Manual";
    }
  }

  let diff = wrap.querySelector(".diff-line");
  if (isEdited) {
    if (!diff) {
      diff = document.createElement("span");
      diff.className = "diff-line";
      wrap.appendChild(diff);
    }
    diff.textContent = `Original estimate: ${Number(orig).toFixed(1)} ${captureUnit} → Now: ${Number(raw).toFixed(1)} ${captureUnit}`;
  } else if (diff) {
    diff.remove();
  }
}

function renderSizeSuggestion(container) {
  if (!container) return;
  const garment = $("#garmentType").value;
  const result = suggestGarmentSize({
    garment,
    measurements: pendingMeasurements,
    unit: captureUnit,
  });
  pendingSizeSuggestion = result.size ? result : null;

  container.hidden = false;
  if (!result.hasChart) {
    container.innerHTML = `<span>Size suggestion:</span> ${escapeHtml(result.message)}`;
  } else if (result.size) {
    const srcLabel =
      result.source === "tailor_chart" ? "Tailor size chart" : "Configured size chart";
    container.innerHTML = `Suggested size: <strong>${escapeHtml(result.size)}</strong> <span class="mini-tag">${escapeHtml(srcLabel)}</span><br><small>${escapeHtml(result.message)}</small>`;
  } else {
    container.innerHTML = `<span>Size chart check:</span> ${escapeHtml(result.message)}`;
  }
}

function switchMeasurementUnit(newUnit) {
  if (newUnit === captureUnit) return;
  const oldUnit = captureUnit;
  captureUnit = newUnit;
  $("#unit").value = newUnit;

  // Convert current measurements
  for (const [key, val] of Object.entries(pendingMeasurements)) {
    if (val != null && val !== "" && Number.isFinite(Number(val))) {
      pendingMeasurements[key] = round1(convertValue(Number(val), oldUnit, newUnit));
    }
  }
  // Convert original estimates so before/after diff stays accurate
  for (const [key, val] of Object.entries(originalEstimateValues)) {
    if (val != null && Number.isFinite(Number(val))) {
      originalEstimateValues[key] = round1(convertValue(Number(val), oldUnit, newUnit));
    }
  }
  for (const info of Object.values(pendingEstimates)) {
    if (info.valueCm != null) {
      info.value = round1(convertValue(info.valueCm, "cm", newUnit));
      info.unit = newUnit;
    }
  }

  buildFields(true);
  if (avatarViewer && avatarViewer.mode !== "none") {
    avatarViewer.updateMeasurements({
      measurements: pendingMeasurements,
      unit: captureUnit,
      heightCm: Number($("#reviewHeight")?.value || $("#heightCm")?.value || 0) || null,
    });
    populateAvatarMeasureSelect();
  }
}

// ======================================
// STEP 4: REVIEW & 3D AVATAR
// ======================================
function buildReview() {
  pendingHeightCm = Number($("#reviewHeight").value || $("#heightCm").value || 0) || null;
  const inputs = $$("#measurementFields input");
  if (inputs.length) {
    pendingMeasurements = {};
    inputs.forEach((inp) => {
      const raw = inp.value.trim();
      if (raw !== "" && Number.isFinite(Number(raw)) && Number(raw) > 0) {
        pendingMeasurements[inp.dataset.name] = Number(raw);
      }
    });
  }

  const keys = Object.keys(pendingMeasurements);
  const rows = keys
    .map((name) => {
      const val = pendingMeasurements[name];
      const orig = originalEstimateValues[name];
      const src = pendingSources[name] || "manual";
      const srcLabel =
        src === "edited_estimate"
          ? "Edited from estimate"
          : src === "camera_estimate"
            ? "Camera estimate"
            : "Manual tape entry";
      const badgeCls =
        src === "edited_estimate" ? "edited" : src === "camera_estimate" ? "est-low" : "manual";

      return `
        <tr>
          <td><b>${escapeHtml(name)}</b></td>
          <td class="orig-val">${orig != null ? `${Number(orig).toFixed(1)} ${captureUnit}` : "—"}</td>
          <td class="final-val">${Number(val).toFixed(1)} ${captureUnit}</td>
          <td><span class="field-badge ${badgeCls}">${srcLabel}</span></td>
        </tr>`;
    })
    .join("");

  const heightRow = pendingHeightCm
    ? `<tr><td><b>Height</b></td><td class="orig-val">—</td><td class="final-val">${pendingHeightCm} cm</td><td><span class="field-badge manual">Customer entered</span></td></tr>`
    : "";

  $("#reviewSummary").innerHTML =
    rows || heightRow
      ? `<table class="review-table"><thead><tr><th>Measurement</th><th>Original estimate</th><th>Confirmed value</th><th>Source</th></tr></thead><tbody>${rows}${heightRow}</tbody></table>`
      : '<div class="empty-state">No measurements entered yet. Go back to add readings.</div>';

  renderSizeSuggestion($("#reviewSizeBox"));
  const fb = $("#saveFeedback");
  if (fb) fb.hidden = true;
}

function populateAvatarMeasureSelect() {
  const select = $("#avatarMeasureSelect");
  if (!select || !avatarViewer) return;
  const current = avatarViewer.selectedMeasurementId || "all";
  const list = avatarViewer.getAvailableMeasurements();
  select.innerHTML =
    `<option value="all">All measurements (${list.filter((x) => x.available).length} shown)</option>` +
    list
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${m.available ? "" : "disabled"}>${escapeHtml(m.label)}${m.available ? ` — ${escapeHtml(m.valueText)}` : " (not entered)"}</option>`,
      )
      .join("");
  select.value = current;
}

function syncAvatarToggleButtons() {
  const showBtn = $("#showAllMeasurementsBtn");
  const hideBtn = $("#hideMeasurementsBtn");
  const visible = avatarViewer ? avatarViewer.guidesVisible : true;
  showBtn?.classList.toggle("active", visible);
  hideBtn?.classList.toggle("active", !visible);
}

async function initOrUpdateAvatar() {
  const canvas = $("#avatarCanvas");
  if (!canvas) return;
  const gender = $("#avatarGender")?.value || "female";
  if (!avatarViewer) {
    avatarViewer = new StitchHubAvatarViewer({
      canvas,
      loadingEl: $("#avatarLoading"),
      noticeEl: $("#avatarNotice"),
      markersEl: $("#avatarMarkers"),
      badgeEl: $("#avatarBadge"),
      labelsEl: $("#avatarLabels"),
      leadersEl: $("#avatarLeaders"),
      onSelect: (id) => {
        const select = $("#avatarMeasureSelect");
        if (select) select.value = id;
        syncAvatarToggleButtons();
      },
    });
  }
  await avatarViewer.init({
    gender,
    measurements: pendingMeasurements,
    unit: captureUnit,
    heightCm: pendingHeightCm || null,
  });
  populateAvatarMeasureSelect();
  syncAvatarToggleButtons();
}

// ======================================
// FIREBASE INTEGRATION ADAPTER
// Reuses existing StitchHub Firebase config — never creates a second app.
// ======================================
function getFirebaseAuthUser() {
  if (typeof window.stitchHubGetAuthUser === "function") {
    return window.stitchHubGetAuthUser();
  }
  const auth = window.auth || (window.firebase?.auth ? window.firebase.auth() : null);
  return auth?.currentUser || null;
}

function refreshAccountStatusUI() {
  const user = getFirebaseAuthUser();
  const hasBridge = typeof window.stitchHubSaveMeasurementProfile === "function";
  const accountName = $("#accountName");
  const accountStatus = $("#accountStatus");
  const accountAvatar = $("#accountAvatar");
  const syncPill = $("#syncPill");

  if (user) {
    const label = user.displayName || user.email || "StitchHub account";
    if (accountName) accountName.textContent = label;
    if (accountAvatar) accountAvatar.textContent = label.charAt(0).toUpperCase();
    if (accountStatus) accountStatus.textContent = "Synced via Firebase";
    if (syncPill) syncPill.innerHTML = "<i></i> Cloud synced";
  } else if (hasBridge) {
    if (accountName) accountName.textContent = "Sign in to sync";
    if (accountStatus) accountStatus.textContent = "Firebase bridge ready";
    if (syncPill) syncPill.innerHTML = "<i></i> Local fallback";
  } else {
    if (accountName) accountName.textContent = "My workspace";
    if (accountStatus) accountStatus.textContent = "Local browser storage";
    if (syncPill) syncPill.innerHTML = "<i></i> Private session";
  }
}

async function saveProfileToCloud(profile) {
  if (typeof window.stitchHubSaveMeasurementProfile === "function") {
    const saved = await window.stitchHubSaveMeasurementProfile(profile);
    return { synced: true, mode: "bridge", profile: saved };
  }
  // Firebase compat fallback if parent page exposes globals
  const auth = window.auth || (window.firebase?.auth ? window.firebase.auth() : null);
  const db = window.db || (window.firebase?.firestore ? window.firebase.firestore() : null);
  const user = auth?.currentUser;
  if (!db || !user) return { synced: false, mode: "local" };

  const ref = db
    .collection("users")
    .doc(user.uid)
    .collection("measurementProfiles")
    .doc(profile.id);
  const existing = await ref.get();
  const payload = {
    customerId: user.uid,
    profileName: profile.name || profile.profileName || "My measurements",
    dressType: profile.garment || profile.dressType || "General",
    measurementUnit: profile.unit === "in" ? "in" : "cm",
    measurements: { ...(profile.measurements || {}) },
    heightCm: profile.height ?? profile.heightCm ?? null,
    measurementSources: { ...(profile.measurementSources || {}) },
    estimatedMeasurements: { ...(profile.originalEstimates || profile.estimatedMeasurements || {}) },
    rawPhotosUploaded: false,
    updatedAt: window.firebase?.firestore?.FieldValue?.serverTimestamp?.() || new Date(),
  };
  if (existing.exists) {
    delete payload.customerId;
    await ref.update(payload);
  } else {
    payload.createdAt = window.firebase?.firestore?.FieldValue?.serverTimestamp?.() || new Date();
    await ref.set(payload);
  }
  return { synced: true, mode: "compat" };
}

async function deleteProfileFromCloud(profileId) {
  if (typeof window.stitchHubDeleteMeasurementProfile === "function") {
    const user = getFirebaseAuthUser();
    if (!user) return false;
    await window.stitchHubDeleteMeasurementProfile(profileId);
    return true;
  }
  const auth = window.auth || (window.firebase?.auth ? window.firebase.auth() : null);
  const db = window.db || (window.firebase?.firestore ? window.firebase.firestore() : null);
  const user = auth?.currentUser;
  if (!db || !user) return false;
  await db
    .collection("users")
    .doc(user.uid)
    .collection("measurementProfiles")
    .doc(profileId)
    .delete();
  return true;
}

async function syncProfilesFromCloud() {
  refreshAccountStatusUI();
  const user = getFirebaseAuthUser();
  const subtitle = $("#profilesSubtitle");
  activeAuthUid = user?.uid || null;

  if (!user) {
    // Keep only local-only unsynced profiles when signed out so another account's data is never shown.
    profiles = profiles.filter((p) => !p.cloudSynced && !p.customerId);
    if (subtitle) {
      subtitle.textContent = "Sign in to sync your saved measurement profiles with StitchHub.";
    }
    return;
  }

  try {
    if (typeof window.stitchHubLoadMeasurementProfiles === "function") {
      const cloudProfiles = await window.stitchHubLoadMeasurementProfiles();
      if (Array.isArray(cloudProfiles)) {
        const cloudById = new Map(cloudProfiles.map((cp) => [cp.id, { ...cp, cloudSynced: true }]));
        const localOnly = profiles.filter(
          (p) => !p.cloudSynced && (!p.customerId || p.customerId === user.uid) && !cloudById.has(p.id),
        );
        profiles = [...cloudById.values(), ...localOnly].sort(
          (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0),
        );
        persistLocal();
      }
      if (subtitle) {
        subtitle.textContent = "Manage, edit, print, reuse, or delete your synced measurement profiles.";
      }
    }
    if (typeof window.stitchHubGetCorrectionRequests === "function") {
      correctionRequests = (await window.stitchHubGetCorrectionRequests()) || [];
    }
  } catch (err) {
    console.warn("Could not sync profiles from Firebase:", err);
    if (subtitle) {
      subtitle.textContent = err?.code === "permission-denied"
        ? "Permission denied while loading your saved measurement profiles."
        : `Could not sync profiles from Firebase: ${err.message || "Please try again."}`;
    }
    toast(err.message || "Could not load measurement profiles from Firebase.");
  }
}

async function attachProfileSnapshotToBooking(bookingId, profile) {
  const snapshot = {
    profileId: profile.id,
    profileName: profile.profileName || profile.name || "My measurements",
    dressType: profile.dressType || profile.garment || "General",
    measurementUnit: profile.measurementUnit === "in" || profile.unit === "in" ? "in" : "cm",
    heightCm: profile.heightCm ?? profile.height ?? null,
    measurements: { ...(profile.measurements || {}) },
    measurementSources: { ...(profile.measurementSources || {}) },
  };

  if (typeof window.stitchHubAttachProfileToBooking === "function") {
    await window.stitchHubAttachProfileToBooking(bookingId, snapshot);
    return { attached: true, cloud: true };
  }
  return { attached: false, cloud: false };
}

// ======================================
// PRINTABLE MEASUREMENT REPORT
// ======================================
function printProfileReport(profile) {
  const mount = $("#printReport");
  if (!mount || !profile) return;
  const rows = Object.entries(profile.measurements || {})
    .map(([name, val]) => {
      const orig = profile.originalEstimates?.[name];
      const src = profile.measurementSources?.[name] || "manual";
      const srcLabel =
        src === "edited_estimate"
          ? "Edited from camera estimate"
          : src === "camera_estimate"
            ? "Camera estimate"
            : "Manual tape entry";
      return `<tr><td>${escapeHtml(name)}</td><td>${orig != null ? `${Number(orig).toFixed(1)} ${profile.unit}` : "—"}</td><td><b>${Number(val).toFixed(1)} ${profile.unit}</b></td><td>${srcLabel}</td></tr>`;
    })
    .join("");

  mount.innerHTML = `
    <div class="print-header">
      <div>
        <h1>StitchHub Measurement Report</h1>
        <small>${escapeHtml(profile.name)} · ${escapeHtml(profile.garment)}</small>
      </div>
      <div style="text-align:right;font-size:12px;">
        <div>Date: ${escapeHtml(profile.measurementDate || new Date(profile.createdAt).toLocaleDateString())}</div>
        <div>Unit: ${profile.unit === "cm" ? "Centimetres (cm)" : "Inches (in)"}</div>
      </div>
    </div>
    <div class="print-meta">
      <div><b>Height:</b> ${profile.height ? `${profile.height} cm` : "Not provided"}</div>
      <div><b>Source:</b> ${escapeHtml(formatSourceLabel(profile.measurementSourceType || profile.method))}</div>
      <div><b>Suggested size:</b> ${profile.suggestedSize?.size ? escapeHtml(profile.suggestedSize.size) : "Custom / No chart"}</div>
    </div>
    <table class="print-table">
      <thead><tr><th>Measurement</th><th>Original estimate</th><th>Confirmed value</th><th>Source</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="print-disclaimer">
      <b>Disclaimer:</b> Camera-generated measurements are height-calibrated estimates based on 2D pose landmarks and cannot replace exact physical tape measurements for body circumferences. Confirm critical measurements with a flexible tape prior to cutting fabric.
    </p>
  `;

  window.print();
}

function formatSourceLabel(src) {
  switch (src) {
    case "camera_estimate_reviewed":
      return "Camera scan + customer review";
    case "camera_and_manual_hybrid":
      return "Camera estimates + manual tape";
    case "manual_tape_assisted":
    case "manual_entry":
      return "Manual tape entry";
    default:
      return String(src || "Manual entry");
  }
}

// ======================================
// VIEWS, PROFILES & HISTORY RENDERING
// ======================================
function renderStats() {
  $("#profileCount").textContent = profiles.length;
  $("#scanCount").textContent = history.length;
  $("#verifiedCount").textContent = profiles.reduce(
    (sum, p) =>
      sum +
      Object.values(p.measurements || {}).filter((v) => v !== null && v !== "").length,
    0,
  );
}

function renderCorrectionRequests() {
  const panel = $("#correctionRequestsPanel");
  if (!panel) return;
  if (!correctionRequests.length) {
    panel.hidden = true;
    panel.innerHTML = "";
    return;
  }
  panel.hidden = false;
  panel.innerHTML = `
    <h3>Tailor correction requests (${correctionRequests.length})</h3>
    ${correctionRequests
      .map(
        (req) =>
          `<p><b>Booking ${escapeHtml(req.bookingId || "")}:</b> ${escapeHtml(req.note || "Please review and update your measurements.")} ${req.fields?.length ? `<span class="mini-tag">Fields: ${escapeHtml(req.fields.join(", "))}</span>` : ""}</p>`,
      )
      .join("")}
  `;
}

function renderProfiles() {
  renderCorrectionRequests();
  const root = $("#profilesList");
  if (!profiles.length) {
    root.innerHTML =
      '<div class="empty-state"><div style="font-size:30px">▤</div><b>No profiles saved yet</b><p>Create your first garment measurement profile using the camera scanner or manual entry.</p><button class="primary-btn" data-go-inline="scan">Create profile</button></div>';
    root.querySelector("[data-go-inline]")?.addEventListener("click", () => {
      resetWizard();
      go("scan");
    });
    return;
  }

  root.innerHTML = profiles
    .map((p) => {
      const count = Object.keys(p.measurements || {}).length;
      const dateStr = p.measurementDate || new Date(p.createdAt).toLocaleDateString();
      const src = formatSourceLabel(p.measurementSourceType || p.method);
      const syncTag = p.cloudSynced
        ? '<span class="mini-tag synced">Synced</span>'
        : '<span class="mini-tag local">Local only</span>';
      const sizeTag = p.suggestedSize?.size
        ? `<span class="mini-tag">Size ${escapeHtml(p.suggestedSize.size)}</span>`
        : "";
      return `
        <article class="saved-card">
          <div class="saved-card-meta">
            <h3>${escapeHtml(p.name)} · ${escapeHtml(p.garment)}</h3>
            <p>${count} measurements · ${p.height ? `Height ${p.height} cm · ` : ""}${escapeHtml(p.unit || "in").toUpperCase()} · ${escapeHtml(dateStr)}</p>
            <div class="profile-badges">
              <span class="mini-tag">${escapeHtml(src)}</span>
              ${syncTag}
              ${sizeTag}
            </div>
          </div>
          <div class="saved-actions">
            ${!p.cloudSynced ? `<button type="button" class="primary-btn" data-sync-profile="${escapeHtml(p.id)}">Sync to cloud</button>` : ""}
            <button type="button" class="view-btn" data-view-profile="${escapeHtml(p.id)}">View</button>
            <button type="button" data-edit="${escapeHtml(p.id)}">Edit / Reuse</button>
            <button type="button" data-print="${escapeHtml(p.id)}">Print</button>
            <button type="button" data-booking="${escapeHtml(p.id)}">Attach to booking</button>
            <button type="button" class="danger" data-delete="${escapeHtml(p.id)}">Delete</button>
          </div>
        </article>`;
    })
    .join("");
}

function renderHistory() {
  const root = $("#historyList");
  if (!history.length) {
    root.innerHTML =
      '<div class="empty-state"><div style="font-size:30px">◷</div><b>No scan sessions yet</b><p>Completed front/side scan sessions will appear here.</p></div>';
    return;
  }
  root.innerHTML = history
    .map(
      (h) => `
        <article class="saved-card">
          <div class="saved-card-meta">
            <h3>${escapeHtml(h.garment)} · ${escapeHtml(h.mode)} scan</h3>
            <p>${escapeHtml(h.posesCaptured || h.frames || 0)} poses captured · ${new Date(h.at).toLocaleString()}</p>
          </div>
          <span class="step-chip">LOCAL SESSION</span>
        </article>`,
    )
    .join("");
}

function go(view) {
  stopCamera();
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === view));
  $$(".nav-item").forEach((n) => n.classList.toggle("active", n.dataset.view === view));
  currentView = view;
  $("#pageTitle").innerHTML =
    view === "dashboard"
      ? "Good day! <span>Let’s get your fit right.</span>"
      : view === "scan"
        ? "Smart measurement <span>studio</span>"
        : view === "profiles"
          ? "Your <span>measurement profiles</span>"
          : "Your <span>scan history</span>";

  if (view === "profiles") {
    syncProfilesFromCloud().then(renderProfiles);
    renderProfiles();
  }
  if (view === "history") renderHistory();
  if (view === "dashboard") renderStats();
  $("#sidebar").classList.remove("open");
}

function setStep(n) {
  currentStep = n;
  [1, 2, 3, 4].forEach((i) => {
    $("#wizard" + i)?.classList.toggle("active", i === n);
    const s = $(`.step[data-step="${i}"]`);
    if (s) {
      s.classList.toggle("active", i === n);
      s.classList.toggle("done", i < n);
    }
  });
  $("#stepChip").textContent = `STEP 0${n} / 04`;
  if (n === 2) {
    setPoseTarget(targetPoseView);
    updateCaptureUI();
  }
  if (n === 3) {
    buildFields(true);
  }
  if (n === 4) {
    buildReview();
    setTimeout(() => initOrUpdateAvatar(), 60);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetWizard() {
  stopCamera();
  clearCapturedPoses();
  editingProfileId = null;
  usedCameraScan = false;
  pendingEstimates = {};
  originalEstimateValues = {};
  pendingMeasurements = {};
  pendingSources = {};
  pendingHeightCm = null;
  pendingSizeSuggestion = null;
  targetPoseView = "front";
  captureUnit = "in";
  avatarViewer?.resetMorphInfluences();
  if ($("#avatarMeasureSelect")) $("#avatarMeasureSelect").value = "all";
  syncAvatarToggleButtons();

  $("#wizardHeading").textContent = "Create a measurement profile";
  $("#profileName").value = "My measurements";
  $("#heightCm").value = "";
  $("#reviewHeight").value = "";
  $("#measurementDate").value = todayIso();
  $("#consent").checked = false;
  $("#photoSaveConsent").checked = false;
  $("#confirmMeasurements").checked = false;
  $("#garmentType").value = "Blouse";
  $("#avatarGender").value = "female";
  $("#unit").value = "in";
  hideCameraError();
  setStep(1);
}

function loadProfileIntoEditor(profile) {
  resetWizard();
  editingProfileId = profile.id;
  $("#wizardHeading").textContent = `Edit profile: ${profile.name}`;
  $("#profileName").value = profile.name || "My measurements";
  $("#garmentType").value = profile.garment || "Blouse";
  $("#avatarGender").value = profile.avatarGender || "female";
  $("#unit").value = profile.unit || "in";
  captureUnit = profile.unit || "in";
  $("#measurementDate").value = profile.measurementDate || todayIso();
  $("#heightCm").value = profile.height || "";
  $("#reviewHeight").value = profile.height || "";
  pendingMeasurements = { ...(profile.measurements || {}) };
  originalEstimateValues = { ...(profile.originalEstimates || {}) };
  pendingSources = { ...(profile.measurementSources || {}) };
  pendingHeightCm = profile.height || null;

  go("scan");
  setStep(3);
  toast("Profile loaded. Review, edit, or save changes.");
}

// ======================================
// EVENT LISTENERS
// ======================================
$$(".nav-item").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));
$$("[data-go]").forEach((b) =>
  b.addEventListener("click", () => {
    if (b.dataset.go === "scan") resetWizard();
    go(b.dataset.go);
  }),
);
$("#heroManualBtn")?.addEventListener("click", () => {
  resetWizard();
  go("scan");
  setStep(3);
});
$$(".garment").forEach((b) =>
  b.addEventListener("click", () => {
    resetWizard();
    $("#garmentType").value = b.dataset.garment;
    go("scan");
  }),
);
$("#mobileMenu").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
$("#helpBtn").addEventListener("click", () => $("#helpModal").classList.add("open"));
$("#closeHelp").addEventListener("click", () => $("#helpModal").classList.remove("open"));
$("#gotHelp").addEventListener("click", () => $("#helpModal").classList.remove("open"));

// Step 1 actions
$("#toCapture").addEventListener("click", () => {
  if (!$("#consent").checked) {
    toast("Please provide camera consent to start scanning, or skip to manual entry.");
    return;
  }
  const h = Number($("#heightCm").value);
  if ($("#heightCm").value && (h < 100 || h > 230)) {
    toast("Please enter a height between 100 and 230 cm.");
    return;
  }
  captureUnit = $("#unit").value;
  setStep(2);
});

$("#skipToManual").addEventListener("click", () => {
  captureUnit = $("#unit").value;
  $("#reviewHeight").value = $("#heightCm").value;
  renderEstimateBanner(null);
  setStep(3);
  toast("Manual entry mode — enter readings using a measuring tape.");
});

// Step 2 actions
$("#tabFront").addEventListener("click", () => setPoseTarget("front"));
$("#tabSide").addEventListener("click", () => setPoseTarget("side"));
$("#startCamera").addEventListener("click", startCamera);
$("#stopCamera").addEventListener("click", () => {
  stopCamera();
  toast("Camera stopped.");
});
$("#switchCamera").addEventListener("click", switchCamera);
$("#captureFrame").addEventListener("click", () => captureCurrentPose(false));
$("#retryCameraBtn").addEventListener("click", startCamera);
$("#errorToManualBtn").addEventListener("click", () => {
  stopCamera();
  $("#reviewHeight").value = $("#heightCm").value;
  renderEstimateBanner(null);
  setStep(3);
});
$("#autoCaptureToggle").addEventListener("change", (e) => {
  autoCaptureEnabled = e.target.checked;
  if (!autoCaptureEnabled) hideAutoCountdown();
});
$("#retakeFront").addEventListener("click", () => retakePose("front"));
$("#retakeSide").addEventListener("click", () => retakePose("side"));

$("#toMeasurements").addEventListener("click", () => {
  const count = (capturedPoses.front ? 1 : 0) + (capturedPoses.side ? 1 : 0);
  if (count > 0) {
    history.unshift({
      id: crypto.randomUUID?.() || String(Date.now()),
      garment: $("#garmentType").value,
      mode: $('input[name="captureMode"]:checked')?.value || "tripod",
      posesCaptured: count,
      at: Date.now(),
    });
    persistLocal();
  }
  stopCamera();
  $("#reviewHeight").value = $("#heightCm").value;
  if (count > 0) {
    runMeasurementEstimation($("#heightCm").value);
  } else {
    renderEstimateBanner(null);
    toast("No poses captured. You can enter measurements manually.");
  }
  setStep(3);
});

// Step 3 actions
$$("[data-back]").forEach((b) => b.addEventListener("click", () => setStep(+b.dataset.back)));
$$(".unit-switch button").forEach((b) =>
  b.addEventListener("click", () => switchMeasurementUnit(b.dataset.unit)),
);
$("#recalcEstimatesBtn")?.addEventListener("click", () => {
  const h = Number($("#reviewHeight").value);
  if (!h || h < 100 || h > 230) {
    toast("Enter a height between 100 and 230 cm to recalculate.");
    return;
  }
  $("#heightCm").value = h;
  runMeasurementEstimation(h);
  buildFields(true);
  if (avatarViewer && avatarViewer.mode !== "none") {
    avatarViewer.updateMeasurements({
      measurements: pendingMeasurements,
      unit: captureUnit,
      heightCm: h,
    });
    populateAvatarMeasureSelect();
  }
  toast("Estimates recalculated for " + h + " cm.");
});
$("#reviewHeight")?.addEventListener("input", () => {
  const raw = $("#reviewHeight").value.trim();
  const h = raw ? Number(raw) : null;
  pendingHeightCm = h && h >= 100 && h <= 230 ? h : null;
  if (avatarViewer && avatarViewer.mode !== "none") {
    avatarViewer.updateMeasurements({
      measurements: pendingMeasurements,
      unit: captureUnit,
      heightCm: pendingHeightCm,
    });
    populateAvatarMeasureSelect();
  }
});
$("#toReview").addEventListener("click", () => {
  const inputs = $$("#measurementFields input");
  const invalid = inputs.find(
    (i) => i.value && (+i.value <= 0 || !Number.isFinite(+i.value)),
  );
  if (invalid) {
    toast("Check the measurement value for " + invalid.dataset.name);
    return;
  }
  if (!inputs.some((i) => i.value.trim())) {
    toast("Enter at least one measurement to continue.");
    return;
  }
  const h = Number($("#reviewHeight").value);
  if (h && (h < 100 || h > 230)) {
    toast("Height must be between 100 and 230 cm.");
    return;
  }
  setStep(4);
});

// Step 4 Avatar controls & save
$$("[data-avatar-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.avatarView;
    avatarViewer?.setView(view);
    if (view !== "reset") {
      $$("[data-avatar-view]").forEach((b) =>
        b.classList.toggle("active", b === btn),
      );
    }
  });
});

$("#avatarMeasureSelect")?.addEventListener("change", (e) => {
  const id = e.target.value || "all";
  avatarViewer?.selectMeasurement(id, { autoRotate: true });
  syncAvatarToggleButtons();
  // Sync view preset active pill if auto-rotated
  if (avatarViewer && id !== "all") {
    $$("[data-avatar-view]").forEach((b) =>
      b.classList.toggle("active", b.dataset.avatarView === avatarViewer.currentView),
    );
  }
});

$("#showAllMeasurementsBtn")?.addEventListener("click", () => {
  avatarViewer?.showAllMeasurements();
  const select = $("#avatarMeasureSelect");
  if (select) select.value = "all";
  syncAvatarToggleButtons();
});

$("#hideMeasurementsBtn")?.addEventListener("click", () => {
  avatarViewer?.hideMeasurements();
  syncAvatarToggleButtons();
});

$("#avatarGender")?.addEventListener("change", () => {
  if (currentStep === 4) initOrUpdateAvatar();
});

$("#printCurrentReportBtn")?.addEventListener("click", () => {
  printProfileReport(buildProfileObject(false));
});

function buildProfileObject(isVerified) {
  const hasEstimates = Object.keys(originalEstimateValues).length > 0;
  const hasManual = Object.values(pendingSources).some((s) => s === "manual");
  const sourceType = hasEstimates
    ? hasManual
      ? "camera_and_manual_hybrid"
      : "camera_estimate_reviewed"
    : "manual_entry";
  const existing = editingProfileId ? profiles.find((p) => p.id === editingProfileId) : null;
  const profileName = $("#profileName").value.trim() || "My measurements";
  const dressType = $("#garmentType").value;
  const heightCm = Number($("#reviewHeight").value || 0) || null;
  const nowMs = Date.now();

  return {
    id: editingProfileId || crypto.randomUUID?.() || String(nowMs),
    customerId: activeAuthUid || existing?.customerId || "",
    // Canonical fields
    profileName,
    dressType,
    measurementUnit: captureUnit,
    heightCm,
    estimatedMeasurements: { ...originalEstimateValues },
    // UI compatibility aliases
    name: profileName,
    garment: dressType,
    unit: captureUnit,
    height: heightCm,
    originalEstimates: { ...originalEstimateValues },
    measurementDate: $("#measurementDate").value || todayIso(),
    avatarGender: $("#avatarGender")?.value || "female",
    avatarModel: AVATAR_MODELS[$("#avatarGender")?.value || "female"],
    avatarType: avatarViewer?.mode || "fallback_parametric",
    avatarMorphTargetsApplied: Boolean(avatarViewer?.morphTargetsApplied > 0),
    avatarMorphTargetsCount: avatarViewer?.morphTargetsApplied || 0,
    measurements: { ...pendingMeasurements },
    measurementSources: { ...pendingSources },
    measurementSourceType: sourceType,
    method: usedCameraScan ? sourceType : "manual_tape_assisted",
    suggestedSize: pendingSizeSuggestion,
    scanMode: $('input[name="captureMode"]:checked')?.value || "tripod",
    posesCaptured: (capturedPoses.front ? 1 : 0) + (capturedPoses.side ? 1 : 0),
    rawPhotosUploaded: false,
    createdAt: existing?.createdAt || nowMs,
    updatedAt: nowMs,
    verifiedByCustomer: isVerified,
  };
}

$("#saveProfile").addEventListener("click", async () => {
  if (isSavingProfile) return;
  if (!$("#confirmMeasurements").checked) {
    toast("Please confirm that you reviewed your measurements before saving.");
    return;
  }

  const button = $("#saveProfile");
  const fb = $("#saveFeedback");
  const user = getFirebaseAuthUser();
  isSavingProfile = true;
  button.disabled = true;
  button.textContent = "Saving…";
  if (fb) {
    fb.hidden = true;
    fb.classList.remove("error", "success");
    fb.textContent = "";
  }

  let profile = buildProfileObject(true);
  let cloudResult = { synced: false, mode: "local" };

  try {
    cloudResult = await saveProfileToCloud(profile);
    if (cloudResult.profile) {
      profile = cloudResult.profile;
    } else {
      profile.cloudSynced = cloudResult.synced;
    }
  } catch (error) {
    console.error("Firebase profile save failed:", error);
    profile.cloudSynced = false;
    if (fb) {
      fb.hidden = false;
      fb.classList.add("error");
      fb.textContent = error.code === "permission-denied"
        ? `Could not save to your StitchHub account (permission denied). ${error.message}`
        : `Could not sync to Firebase: ${error.message}.`;
    }
    toast(error.message || "Could not save measurement profile.");
    button.disabled = false;
    button.textContent = "Save measurement profile";
    isSavingProfile = false;
    // If signed in, stay on the review step so the user clearly sees the cloud error and can retry.
    if (user) return;
  }

  const existingIdx = profiles.findIndex((p) => p.id === profile.id);
  if (existingIdx >= 0) profiles[existingIdx] = profile;
  else profiles.unshift(profile);

  persistLocal();
  clearCapturedPoses();
  editingProfileId = null;
  button.disabled = false;
  button.textContent = "Save measurement profile";
  isSavingProfile = false;

  toast(
    cloudResult.synced
      ? "Profile saved & synced to your StitchHub account."
      : "Saved on this device only (not synced to your StitchHub account). Sign in to use this profile for booking.",
  );

  const returnTo = new URLSearchParams(location.search).get("returnTo");
  if (returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//") && cloudResult.synced) {
    window.location.assign(window.sitePath(returnTo));
    return;
  }
  go("profiles");
});

// Profiles actions (View, Edit, Print, Booking snapshot, Delete)
$("#profilesList").addEventListener("click", async (e) => {
  const target = e.target;
  const syncId = target.dataset.syncProfile;
  const viewId = target.dataset.viewProfile;
  const editId = target.dataset.edit;
  const printId = target.dataset.print;
  const bookingId = target.dataset.booking;
  const deleteId = target.dataset.delete;

  if (syncId) {
    const p = profiles.find((x) => x.id === syncId);
    if (!p) return;
    if (!getFirebaseAuthUser()) {
      toast("Please sign in to your StitchHub account first to sync this profile.");
      return;
    }
    target.disabled = true;
    target.textContent = "Syncing…";
    try {
      const res = await saveProfileToCloud(p);
      if (res.synced) {
        const updated = res.profile || { ...p, cloudSynced: true };
        const idx = profiles.findIndex((x) => x.id === syncId);
        if (idx >= 0) profiles[idx] = updated;
        persistLocal();
        renderProfiles();
        toast("Profile synced to your StitchHub account! You can now use it when booking.");
      } else {
        toast("Could not sync profile. Please sign in and try again.");
      }
    } catch (err) {
      console.error("Manual cloud sync failed:", err);
      toast(err.message || "Could not sync profile to Firebase.");
    } finally {
      target.disabled = false;
      target.textContent = "Sync to cloud";
    }
    return;
  }

  if (viewId) {
    const p = profiles.find((x) => x.id === viewId);
    if (p) openProfilePreview(p);
    return;
  }

  if (editId) {
    const p = profiles.find((x) => x.id === editId);
    if (p) loadProfileIntoEditor(p);
    return;
  }

  if (printId) {
    const p = profiles.find((x) => x.id === printId);
    if (p) printProfileReport(p);
    return;
  }

  if (bookingId) {
    attachingProfileId = bookingId;
    $("#bookingIdInput").value = "";
    $("#bookingModal").classList.add("open");
    return;
  }

  if (deleteId) {
    if (!confirm("Delete this measurement profile? This cannot be undone.")) return;
    const user = getFirebaseAuthUser();
    const targetBtn = target;
    targetBtn.disabled = true;
    try {
      if (user) {
        await deleteProfileFromCloud(deleteId);
      }
      profiles = profiles.filter((p) => p.id !== deleteId);
      persistLocal();
      renderProfiles();
      renderStats();
      toast("Profile deleted.");
    } catch (err) {
      console.error("Could not delete remote profile:", err);
      toast(err.message || "Could not delete profile from Firebase.");
    } finally {
      targetBtn.disabled = false;
    }
  }
});

$("#deleteAllDataBtn")?.addEventListener("click", async () => {
  if (!confirm("Delete ALL locally saved measurement profiles and scan history from this device?")) {
    return;
  }
  profiles = [];
  history = [];
  persistLocal();
  renderProfiles();
  renderHistory();
  toast("All local measurement data deleted.");
});

$("#clearHistoryBtn")?.addEventListener("click", () => {
  if (!confirm("Clear local scan session history?")) return;
  history = [];
  persistLocal();
  renderHistory();
  toast("Scan history cleared.");
});

// Saved Profile View Modal (3D avatar + all measurements)
function populateViewAvatarSelect() {
  const select = $("#viewAvatarMeasureSelect");
  if (!select || !profileViewAvatar) return;
  const current = profileViewAvatar.selectedMeasurementId || "all";
  const list = profileViewAvatar.getAvailableMeasurements();
  select.innerHTML =
    `<option value="all">All measurements (${list.filter((x) => x.available).length} shown)</option>` +
    list
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${m.available ? "" : "disabled"}>${escapeHtml(m.label)}${m.available ? ` — ${escapeHtml(m.valueText)}` : " (not entered)"}</option>`,
      )
      .join("");
  select.value = current;
}

function syncViewAvatarToggles() {
  const visible = profileViewAvatar ? profileViewAvatar.guidesVisible : true;
  $("#viewShowAllBtn")?.classList.toggle("active", visible);
  $("#viewHideAllBtn")?.classList.toggle("active", !visible);
}

async function openProfilePreview(profile) {
  viewingProfileId = profile.id;
  const unit = profile.unit || "in";
  const dateStr = profile.measurementDate || new Date(profile.createdAt).toLocaleDateString();
  const srcLabel = formatSourceLabel(profile.measurementSourceType || profile.method);

  $("#viewProfileTitle").textContent = `${profile.name} · ${profile.garment}`;
  const badges = [
    `<span class="mini-tag">${escapeHtml(srcLabel)}</span>`,
    `<span class="mini-tag">${escapeHtml(dateStr)}</span>`,
    `<span class="mini-tag">Unit: ${unit.toUpperCase()}</span>`,
    profile.height ? `<span class="mini-tag">Height: ${escapeHtml(profile.height)} cm</span>` : "",
    profile.suggestedSize?.size ? `<span class="mini-tag">Size: ${escapeHtml(profile.suggestedSize.size)}</span>` : "",
    profile.cloudSynced
      ? '<span class="mini-tag synced">Synced</span>'
      : '<span class="mini-tag local">Local only</span>',
  ].filter(Boolean);
  $("#viewProfileMeta").innerHTML = badges.join("");

  const rows = Object.entries(profile.measurements || {})
    .map(([name, val]) => {
      const orig = profile.originalEstimates?.[name];
      const src = profile.measurementSources?.[name] || "manual";
      const sLabel =
        src === "edited_estimate"
          ? "Edited from estimate"
          : src === "camera_estimate"
            ? "Camera estimate"
            : "Manual tape entry";
      const badgeCls =
        src === "edited_estimate" ? "edited" : src === "camera_estimate" ? "est-low" : "manual";
      return `<tr><td><b>${escapeHtml(name)}</b></td><td class="orig-val">${orig != null ? `${Number(orig).toFixed(1)} ${unit}` : "—"}</td><td class="final-val">${Number(val).toFixed(1)} ${unit}</td><td><span class="field-badge ${badgeCls}">${sLabel}</span></td></tr>`;
    })
    .join("");
  const heightRow = profile.height
    ? `<tr><td><b>Height</b></td><td class="orig-val">—</td><td class="final-val">${escapeHtml(profile.height)} cm</td><td><span class="field-badge manual">Customer entered</span></td></tr>`
    : "";

  $("#viewProfileTable").innerHTML =
    rows || heightRow
      ? `<table class="review-table"><thead><tr><th>Measurement</th><th>Original estimate</th><th>Saved value</th><th>Source</th></tr></thead><tbody>${rows}${heightRow}</tbody></table>`
      : '<div class="empty-state">No measurements stored in this profile.</div>';

  // Reset preset buttons
  $$("[data-view-avatar-preset]").forEach((b) =>
    b.classList.toggle("active", b.dataset.viewAvatarPreset === "front"),
  );

  $("#viewProfileModal").classList.add("open");

  // Initialize isolated viewer after modal is visible so canvas dimensions are accurate
  if (profileViewAvatar) {
    profileViewAvatar.dispose();
    profileViewAvatar = null;
  }
  profileViewAvatar = new StitchHubAvatarViewer({
    canvas: $("#viewAvatarCanvas"),
    loadingEl: $("#viewAvatarLoading"),
    noticeEl: $("#viewAvatarNotice"),
    markersEl: $("#viewAvatarMarkers"),
    badgeEl: $("#viewAvatarBadge"),
    labelsEl: $("#viewAvatarLabels"),
    leadersEl: $("#viewAvatarLeaders"),
    onSelect: (id) => {
      const sel = $("#viewAvatarMeasureSelect");
      if (sel) sel.value = id;
      syncViewAvatarToggles();
    },
  });
  await profileViewAvatar.init({
    gender: profile.avatarGender || "female",
    measurements: profile.measurements || {},
    unit,
    heightCm: profile.height || null,
  });
  populateViewAvatarSelect();
  syncViewAvatarToggles();
}

function closeProfilePreview() {
  $("#viewProfileModal").classList.remove("open");
  if (profileViewAvatar) {
    profileViewAvatar.dispose();
    profileViewAvatar = null;
  }
  viewingProfileId = null;
}

$("#closeViewProfile")?.addEventListener("click", closeProfilePreview);
$("#viewProfileCloseBtn")?.addEventListener("click", closeProfilePreview);
$("#viewProfileModal")?.addEventListener("click", (e) => {
  if (e.target.id === "viewProfileModal") closeProfilePreview();
});
$("#viewProfilePrintBtn")?.addEventListener("click", () => {
  const p = profiles.find((x) => x.id === viewingProfileId);
  if (p) printProfileReport(p);
});
$("#viewProfileEditBtn")?.addEventListener("click", () => {
  const p = profiles.find((x) => x.id === viewingProfileId);
  closeProfilePreview();
  if (p) loadProfileIntoEditor(p);
});
$$("[data-view-avatar-preset]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.viewAvatarPreset;
    profileViewAvatar?.setView(view);
    if (view !== "reset") {
      $$("[data-view-avatar-preset]").forEach((b) =>
        b.classList.toggle("active", b === btn),
      );
    }
  });
});
$("#viewAvatarMeasureSelect")?.addEventListener("change", (e) => {
  const id = e.target.value || "all";
  profileViewAvatar?.selectMeasurement(id, { autoRotate: true });
  syncViewAvatarToggles();
  if (profileViewAvatar && id !== "all") {
    $$("[data-view-avatar-preset]").forEach((b) =>
      b.classList.toggle("active", b.dataset.viewAvatarPreset === profileViewAvatar.currentView),
    );
  }
});
$("#viewShowAllBtn")?.addEventListener("click", () => {
  profileViewAvatar?.showAllMeasurements();
  const sel = $("#viewAvatarMeasureSelect");
  if (sel) sel.value = "all";
  syncViewAvatarToggles();
});
$("#viewHideAllBtn")?.addEventListener("click", () => {
  profileViewAvatar?.hideMeasurements();
  syncViewAvatarToggles();
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("#viewProfileModal")?.classList.contains("open")) {
    closeProfilePreview();
  }
});

// Booking modal
$("#closeBookingModal")?.addEventListener("click", () => $("#bookingModal").classList.remove("open"));
$("#cancelBookingAttach")?.addEventListener("click", () => $("#bookingModal").classList.remove("open"));
$("#confirmBookingAttach")?.addEventListener("click", async () => {
  const bookingId = $("#bookingIdInput").value.trim();
  const profile = profiles.find((p) => p.id === attachingProfileId);
  if (!bookingId || !profile) {
    toast("Enter a valid Booking ID.");
    return;
  }
  try {
    const res = await attachProfileSnapshotToBooking(bookingId, profile);
    $("#bookingModal").classList.remove("open");
    if (res.attached) {
      toast(`Snapshot attached to booking ${bookingId}.`);
    } else {
      toast("Please sign in and select this profile when creating a booking.");
    }
  } catch (err) {
    console.error("Attach snapshot error:", err);
    toast(err.message || "Could not attach snapshot.");
  }
});

// Capture mode card styling
$$('input[name="captureMode"]').forEach((r) =>
  r.addEventListener("change", () =>
    $$(".choice").forEach((c) =>
      c.classList.toggle("selected", c.querySelector("input").checked),
    ),
  ),
);

window.addEventListener("pagehide", () => {
  stopCamera();
  clearCapturedPoses();
});

// Public hook so the parent StitchHub app can trigger a UI refresh after auth state changes
window.stitchHubRefreshMeasurementsUI = () => {
  syncProfilesFromCloud().then(() => {
    refreshAccountStatusUI();
    if (currentView === "profiles") renderProfiles();
    renderStats();
  });
};

// Initialize
$("#measurementDate").value = todayIso();
const initialDressType = new URLSearchParams(location.search).get("dressType");
if (initialDressType && garmentFields[initialDressType]) {
  resetWizard();
  $("#garmentType").value = initialDressType;
  go("scan");
}
deviceReport();
renderStats();
updateCaptureUI();
refreshAccountStatusUI();
syncProfilesFromCloud().then(() => {
  refreshAccountStatusUI();
  renderStats();
  if (currentView === "profiles") renderProfiles();
});

function deviceReport() {
  const ua = navigator.userAgent;
  const name = /Android/i.test(ua)
    ? "Android phone"
    : /iPhone|iPad/i.test(ua)
      ? "Apple mobile device"
      : "Desktop / browser";
  $("#deviceName").textContent = name;
  const bits = [
    navigator.mediaDevices?.getUserMedia ? "Camera API available" : "Camera API unavailable",
    "Secure context: " + (window.isSecureContext ? "yes" : "no"),
  ];
  $("#deviceDetails").textContent = bits.join(" · ");
}
