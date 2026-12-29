/**
 * StitchHub Smart Body Measurement Engine
 * Local browser-only pose analysis, lighting checks, height-calibrated
 * measurement estimation, unit conversion, and size-chart matching.
 *
 * IMPORTANT HONESTY NOTE:
 * MediaPipe Pose provides 2D/normalized skeletal joint landmarks, NOT a 3D body
 * surface scan. Linear distances (shoulder, sleeve, inseam, torso length) are
 * estimates calibrated from customer height. Circumferences (bust/chest, waist,
 * hip) cannot be measured accurately from pose landmarks alone; when both front
 * and side poses are available, rough anthropometric ellipse approximations are
 * produced as starting points only and clearly labelled as estimates.
 */

export const MEASUREMENT_META = {
  Bust: { kind: "circumference", estimableWith: "front_and_side", label: "Bust" },
  "Under bust": { kind: "circumference", estimableWith: "manual_only", label: "Under bust" },
  Chest: { kind: "circumference", estimableWith: "front_and_side", label: "Chest" },
  "Chest / Bust": { kind: "circumference", estimableWith: "front_and_side", label: "Chest / Bust" },
  Waist: { kind: "circumference", estimableWith: "front_and_side", label: "Waist" },
  Hip: { kind: "circumference", estimableWith: "front_and_side", label: "Hip" },
  Shoulder: { kind: "length", estimableWith: "front", label: "Shoulder" },
  "Arm length": { kind: "length", estimableWith: "front", label: "Arm length" },
  "Sleeve length": { kind: "length", estimableWith: "front", label: "Sleeve length" },
  "Body length": { kind: "length", estimableWith: "front", label: "Body length" },
  "Blouse length": { kind: "length", estimableWith: "front", label: "Blouse length" },
  "Kurti length": { kind: "length", estimableWith: "front", label: "Kurti length" },
  "Shirt length": { kind: "length", estimableWith: "front", label: "Shirt length" },
  Inseam: { kind: "length", estimableWith: "front", label: "Inseam" },
  Outseam: { kind: "length", estimableWith: "front", label: "Outseam" },
  Armhole: { kind: "circumference", estimableWith: "manual_only", label: "Armhole" },
  Neck: { kind: "circumference", estimableWith: "manual_only", label: "Neck" },
 "Neck width": {
  kind: "length",
  estimableWith: "front",
  label: "Neck width"
},
  "Neck depth": { kind: "length", estimableWith: "manual_only", label: "Neck depth" },
  "Front neck depth": { kind: "length", estimableWith: "manual_only", label: "Front neck depth" },
  "Back neck depth": { kind: "length", estimableWith: "manual_only", label: "Back neck depth" },
  Thigh: { kind: "circumference", estimableWith: "manual_only", label: "Thigh" },
  Knee: { kind: "circumference", estimableWith: "manual_only", label: "Knee" },
  Ankle: { kind: "circumference", estimableWith: "manual_only", label: "Ankle" },
  Rise: { kind: "length", estimableWith: "manual_only", label: "Rise" },
};

export const CM_PER_INCH = 2.54;

export function cmToIn(cm) {
  return cm / CM_PER_INCH;
}

export function inToCm(inches) {
  return inches * CM_PER_INCH;
}

export function round1(val) {
  return Math.round(val * 10) / 10;
}

export function convertValue(value, fromUnit, toUnit) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  if (fromUnit === toUnit) return num;
  return fromUnit === "in" ? inToCm(num) : cmToIn(num);
}

export function toCentimetres(value, unit) {
  return convertValue(value, unit, "cm");
}

export function fromCentimetres(cm, unit) {
  return convertValue(cm, "cm", unit);
}

/**
 * Check video brightness and contrast locally on a tiny offscreen canvas.
 */
let _lightCanvas = null;
export function analyzeLighting(video) {
  if (!video || !video.videoWidth || !video.videoHeight || video.readyState < 2) {
    return {
      ok: true,
      status: "unknown",
      brightness: null,
      message: "Checking lighting…",
    };
  }

  try {
    if (!_lightCanvas) {
      _lightCanvas = document.createElement("canvas");
      _lightCanvas.width = 48;
      _lightCanvas.height = 48;
    }
    const ctx = _lightCanvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, 48, 48);
    const data = ctx.getImageData(0, 0, 48, 48).data;

    let sum = 0;
    let sumSq = 0;
    let darkCount = 0;
    let brightCount = 0;
    const total = 48 * 48;

    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sum += lum;
      sumSq += lum * lum;
      if (lum < 38) darkCount++;
      if (lum > 235) brightCount++;
    }

    const mean = sum / total;
    const variance = Math.max(0, sumSq / total - mean * mean);
    const stdDev = Math.sqrt(variance);
    const darkRatio = darkCount / total;
    const brightRatio = brightCount / total;

    if (mean < 58 || darkRatio > 0.55) {
      return {
        ok: false,
        status: "too_dark",
        brightness: Math.round(mean),
        message: "Lighting is too dark. Face a window or turn on a bright room light.",
      };
    }

    if (mean > 228 || brightRatio > 0.55) {
      return {
        ok: false,
        status: "too_bright",
        brightness: Math.round(mean),
        message: "Camera view is overexposed. Step away from direct glare or strong light.",
      };
    }

    if (brightRatio > 0.2 && darkRatio > 0.2) {
      return {
        ok: false,
        status: "backlit",
        brightness: Math.round(mean),
        message: "Strong backlight detected. Put the light source in front of you, not behind.",
      };
    }

    if (stdDev < 18) {
      return {
        ok: true,
        status: "flat",
        brightness: Math.round(mean),
        message: "Low contrast background. A plain, contrasting wall helps detection.",
      };
    }

    return {
      ok: true,
      status: "good",
      brightness: Math.round(mean),
      message: "Lighting looks good.",
    };
  } catch {
    return {
      ok: true,
      status: "unknown",
      brightness: null,
      message: "Lighting check unavailable.",
    };
  }
}

function pointOk(p, minVis = 0.45) {
  return (
    Boolean(p) &&
    (p.visibility ?? 1) >= minVis &&
    p.x > 0.015 &&
    p.x < 0.985 &&
    p.y > 0.015 &&
    p.y < 0.985
  );
}

function avgPoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z || 0) + (b.z || 0)) / 2 };
}

function distIso(a, b, aspect = 1) {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

/**
 * Evaluate body visibility, camera distance, posture, arms, lighting, and
 * front/side orientation for the AI Scanning Assistant.
 */
export function analyzePoseFrame({
  landmarks,
  targetView = "front",
  aspect = 0.5625,
  lighting = null,
}) {
  const checks = [];

  if (!landmarks || landmarks.length < 29) {
    return {
      ready: false,
      score: 0,
      orientation: "none",
      checks: [
        {
          id: "full_body",
          label: "Full body visible",
          ok: false,
          level: "error",
          tip: "Step back so your full body from head to ankles is inside the frame.",
        },
      ],
      primaryInstruction: "No body detected. Step into frame so your whole body is visible.",
      lighting,
    };
  }

  const nose = landmarks[0];
  const lShoulder = landmarks[11];
  const rShoulder = landmarks[12];
  const lElbow = landmarks[13];
  const rElbow = landmarks[14];
  const lWrist = landmarks[15];
  const rWrist = landmarks[16];
  const lHip = landmarks[23];
  const rHip = landmarks[24];
  const lKnee = landmarks[25];
  const rKnee = landmarks[26];
  const lAnkle = landmarks[27];
  const rAnkle = landmarks[28];

  const isSideTarget = targetView === "side";

  // On side view, one side of the body may be slightly occluded, so require at least one visible joint per pair.
  const coreVisible = isSideTarget
    ? pointOk(nose, 0.35) &&
      (pointOk(lShoulder, 0.45) || pointOk(rShoulder, 0.45)) &&
      (pointOk(lHip, 0.45) || pointOk(rHip, 0.45)) &&
      (pointOk(lKnee, 0.4) || pointOk(rKnee, 0.4)) &&
      (pointOk(lAnkle, 0.4) || pointOk(rAnkle, 0.4))
    : [nose, lShoulder, rShoulder, lHip, rHip, lKnee, rKnee, lAnkle, rAnkle].every((p) =>
        pointOk(p, 0.5),
      );

  checks.push({
    id: "full_body",
    label: "Full body visible",
    ok: coreVisible,
    level: coreVisible ? "ok" : "error",
    tip: coreVisible
      ? "Full body is inside the frame."
      : "Move backward so your full body (head to ankles) is visible.",
  });

  // Lighting check
  const lightOk = !lighting || lighting.ok;
  checks.push({
    id: "lighting",
    label: "Even lighting",
    ok: lightOk,
    level: lightOk ? "ok" : "warn",
    tip: lighting?.message || "Checking lighting…",
  });

  // Estimate body vertical span & distance
  const shoulderMid = avgPoint(lShoulder, rShoulder);
  const hipMid = avgPoint(lHip, rHip);
  const ankleMid = avgPoint(lAnkle, rAnkle);
  const headTopY = nose.y - Math.max(0.02, (shoulderMid.y - nose.y) * 0.6);
  const feetY = Math.max(
    lAnkle.y,
    rAnkle.y,
    landmarks[29]?.y ?? 0,
    landmarks[30]?.y ?? 0,
  );
  const bodySpan = Math.max(0.01, feetY - headTopY);

  let distanceOk = true;
  let distanceTip = "Camera distance looks good.";
  if (headTopY < 0.015 || feetY > 0.985 || bodySpan > 0.9) {
    distanceOk = false;
    distanceTip = "Move backward so your full body fits comfortably with space above and below.";
  } else if (bodySpan < 0.48) {
    distanceOk = false;
    distanceTip = "Move slightly closer so your body fills about two-thirds of the frame.";
  }

  checks.push({
    id: "distance",
    label: "Camera distance",
    ok: distanceOk,
    level: distanceOk ? "ok" : "warn",
    tip: distanceTip,
  });

  // Determine orientation (front vs side) using shoulder width / torso height ratio
  const shoulderWidthIso = Math.abs(lShoulder.x - rShoulder.x) * aspect;
  const torsoHeightIso = Math.max(0.05, Math.abs(hipMid.y - shoulderMid.y));
  const orientationRatio = shoulderWidthIso / torsoHeightIso;

  let detectedOrientation = "angled";
  if (orientationRatio >= 0.48) detectedOrientation = "front";
  else if (orientationRatio <= 0.38) detectedOrientation = "side";

  const orientationOk = isSideTarget
    ? detectedOrientation === "side"
    : detectedOrientation === "front";

  checks.push({
    id: "orientation",
    label: isSideTarget ? "Sideways pose" : "Facing camera",
    ok: orientationOk,
    level: orientationOk ? "ok" : "warn",
    tip: orientationOk
      ? isSideTarget
        ? "Side profile detected."
        : "Front pose detected."
      : isSideTarget
        ? "Turn sideways (90°) for the side scan."
        : "Face the camera straight-on for the front scan.",
  });

  // Posture check
  let postureOk = true;
  let postureTip = "Posture is upright and level.";
  if (isSideTarget) {
    const leanIso = Math.abs(shoulderMid.x - hipMid.x) * aspect;
    if (leanIso > torsoHeightIso * 0.24) {
      postureOk = false;
      postureTip = "Stand straight without leaning forward or backward.";
    }
  } else {
    const shoulderTilt = Math.abs(lShoulder.y - rShoulder.y);
    const hipTilt = Math.abs(lHip.y - rHip.y);
    if (shoulderTilt > 0.048 || hipTilt > 0.048) {
      postureOk = false;
      postureTip = "Stand straight and keep your shoulders and hips level.";
    }
  }

  checks.push({
    id: "posture",
    label: "Standing straight",
    ok: postureOk,
    level: postureOk ? "ok" : "warn",
    tip: postureTip,
  });

  // Arm separation check (important on front scan so torso contour isn't obscured)
  let armsOk = true;
  let armsTip = "Arms position is clear.";
  if (!isSideTarget && pointOk(lWrist, 0.35) && pointOk(rWrist, 0.35)) {
    const leftGap = Math.abs(lWrist.x - lHip.x) * aspect;
    const rightGap = Math.abs(rWrist.x - rHip.x) * aspect;
    const minGap = torsoHeightIso * 0.14;
    if (leftGap < minGap || rightGap < minGap) {
      armsOk = false;
      armsTip = "Keep both arms slightly away from your body.";
    }
  } else if (!isSideTarget && pointOk(lElbow, 0.35) && pointOk(rElbow, 0.35)) {
    const leftGap = Math.abs(lElbow.x - lHip.x) * aspect;
    const rightGap = Math.abs(rElbow.x - rHip.x) * aspect;
    if (leftGap < torsoHeightIso * 0.08 || rightGap < torsoHeightIso * 0.08) {
      armsOk = false;
      armsTip = "Keep both arms slightly away from your body.";
    }
  }

  checks.push({
    id: "arms",
    label: "Arms slightly away",
    ok: armsOk,
    level: armsOk ? "ok" : "warn",
    tip: armsTip,
  });

  // Lighting is a warning rather than hard block when slightly dim? Keep critical checks mandatory for auto-capture.
  const ready = coreVisible && distanceOk && orientationOk && postureOk && armsOk && lightOk;
  const passedCount = checks.filter((c) => c.ok).length;
  const score = Math.round((passedCount / checks.length) * 100);

  let primaryInstruction = "Great posture! Hold still for automatic capture.";
  if (!coreVisible) {
    primaryInstruction = "Move backward so your full body is visible.";
  } else if (!lightOk) {
    primaryInstruction = lighting?.message || "Adjust lighting so your body is evenly lit.";
  } else if (!distanceOk) {
    primaryInstruction = distanceTip;
  } else if (!orientationOk) {
    primaryInstruction = isSideTarget
      ? "Turn sideways for the side scan."
      : "Turn to face the camera directly for the front scan.";
  } else if (!postureOk) {
    primaryInstruction = postureTip;
  } else if (!armsOk) {
    primaryInstruction = armsTip;
  }

  // Helpful subtle reminder on side ankle spacing
  const ankleSpan = distIso(lAnkle, rAnkle, aspect);
  if (ready && !isSideTarget && ankleSpan > torsoHeightIso * 1.15) {
    primaryInstruction = "Bring your feet closer together (about shoulder-width apart).";
  }

  return {
    ready,
    score,
    orientation: detectedOrientation,
    checks,
    primaryInstruction,
    lighting,
  };
}

/**
 * Ramanujan's approximation for ellipse perimeter given full width (W) and depth (D).
 */
function ellipseCircumference(widthCm, depthCm) {
  const a = widthCm / 2;
  const b = depthCm / 2;
  if (a <= 0 || b <= 0) return null;
  const h = Math.pow(a - b, 2) / Math.pow(a + b, 2);
  return Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

function getHeightScale(landmarks, aspect, heightCm) {
  const nose = landmarks[0];
  const lEar = landmarks[7];
  const rEar = landmarks[8];
  const lShoulder = landmarks[11];
  const rShoulder = landmarks[12];
  const lAnkle = landmarks[27];
  const rAnkle = landmarks[28];

  const shoulderMid = avgPoint(lShoulder, rShoulder);
  const headRefY =
    pointOk(lEar, 0.3) && pointOk(rEar, 0.3)
      ? Math.min(nose.y, (lEar.y + rEar.y) / 2)
      : nose.y;

  // Approximate top of skull above eye/ear/nose line using standard head proportions.
  const headToShoulder = Math.max(0.03, shoulderMid.y - headRefY);
  const topOfHeadY = headRefY - headToShoulder * 0.58;

  const bottomCandidates = [lAnkle.y, rAnkle.y];
  if (pointOk(landmarks[29], 0.3)) bottomCandidates.push(landmarks[29].y);
  if (pointOk(landmarks[30], 0.3)) bottomCandidates.push(landmarks[30].y);
  const bottomY = Math.max(...bottomCandidates);

  // Add slight ankle-to-sole height when heels are low-visibility
  const ankleOnly = !pointOk(landmarks[29], 0.3) && !pointOk(landmarks[30], 0.3);
  const rawSpan = Math.max(0.1, bottomY - topOfHeadY);
  const fullSpan = ankleOnly ? rawSpan * 1.04 : rawSpan * 1.01;

  return {
    cmPerUnit: heightCm / fullSpan,
    bodySpanIso: fullSpan,
    aspect,
  };
}

/**
 * Compute height-calibrated body measurement estimates from front & side poses.
 *
 * Returns:
 * {
 *   unit: 'cm' | 'in',
 *   heightCm,
 *   hasFront: boolean,
 *   hasSide: boolean,
 *   estimates: { [fieldName]: { value, valueCm, source: 'camera_estimate', confidence: 'medium'|'low', note } },
 *   manualOnly: string[],
 *   warnings: string[]
 * }
 */
export function estimateMeasurementsFromPoses({
  frontPose,
  sidePose,
  heightCm,
  garmentFieldsList = [],
  unit = "in",
  avatarGender = "female",
}) {
  const result = {
    unit,
    heightCm: Number(heightCm) || null,
    hasFront: Boolean(frontPose?.landmarks),
    hasSide: Boolean(sidePose?.landmarks),
    estimates: {},
    manualOnly: [],
    warnings: [],
  };

  if (!result.heightCm || result.heightCm < 100 || result.heightCm > 230) {
    result.warnings.push("Enter your height in centimetres (100–230 cm) to calibrate camera estimates.");
    return result;
  }

  if (!frontPose?.landmarks) {
    result.warnings.push("Capture a front pose to generate height-calibrated estimates.");
    return result;
  }

  const f = frontPose.landmarks;
  const fAspect = frontPose.aspect || 0.5625;
  const fScale = getHeightScale(f, fAspect, result.heightCm);
  const toCmFront = (a, b) => distIso(a, b, fAspect) * fScale.cmPerUnit;

  const lS = f[11];
  const rS = f[12];
  const lE = f[13];
  const rE = f[14];
  const lW = f[15];
  const rW = f[16];
  const lH = f[23];
  const rH = f[24];
  const lA = f[27];
  const rA = f[28];

  const shoulderMid = avgPoint(lS, rS);
  const hipMid = avgPoint(lH, rH);
  const ankleMid = avgPoint(lA, rA);

  // Linear estimates from front pose (calibrated to height)
  const shoulderJointWidthCm = toCmFront(lS, rS);
  // MediaPipe shoulder landmarks lie slightly inside the acromion outer edge.
  const shoulderCm = clampRange(shoulderJointWidthCm * 1.12, 28, 62);
  const neckWidthCm = clampRange(shoulderCm / 3, 7, 22);

  const torsoCm = Math.abs(hipMid.y - shoulderMid.y) * fScale.cmPerUnit;

  const armLengths = [];
  if (pointOk(lE, 0.35) && pointOk(lW, 0.35)) {
    armLengths.push(toCmFront(lS, lE) + toCmFront(lE, lW));
  }
  if (pointOk(rE, 0.35) && pointOk(rW, 0.35)) {
    armLengths.push(toCmFront(rS, rE) + toCmFront(rE, rW));
  }
  const armLengthCm = armLengths.length
    ? clampRange((armLengths.reduce((a, b) => a + b, 0) / armLengths.length) * 1.03, 38, 82)
    : null;

  const hipWidthJointCm = toCmFront(lH, rH);
  // Outseam from hip joint to ankle + slight floor offset
  const outseamCm = clampRange(Math.abs(ankleMid.y - hipMid.y) * fScale.cmPerUnit * 1.04, 55, 130);
  // Crotch sits ~12-16% of hip-to-ankle below hip joint landmarks.
  const inseamCm = clampRange(outseamCm * 0.84, 45, 108);

  const blouseLengthCm = clampRange(torsoCm * 0.78, 28, 52);
  const shirtLengthCm = clampRange(torsoCm * 1.28, 50, 92);
  const kurtiLengthCm = clampRange(torsoCm * 1.75, 70, 135);
  const bodyLengthCm = clampRange(torsoCm * 1.1, 42, 78);

  // Circumference rough estimates require BOTH front AND side poses and remain explicitly LOW confidence.
  let chestCm = null;
  let waistCm = null;
  let hipCm = null;

  if (sidePose?.landmarks) {
    const s = sidePose.landmarks;
    const sAspect = sidePose.aspect || fAspect;
    const sScale = getHeightScale(s, sAspect, result.heightCm);
    const sShoulderMid = avgPoint(s[11], s[12]);
    const sHipMid = avgPoint(s[23], s[24]);
    const sTorsoCm = Math.max(25, Math.abs(sHipMid.y - sShoulderMid.y) * sScale.cmPerUnit);

    // MediaPipe only tracks skeletal centers; use shoulder/hip ratios plus anthropometric
    // depth bounds so we produce a clearly-flagged rough starting estimate (never exact).
    const zDiffShoulder = Math.abs((lS.z || 0) - (rS.z || 0));
    const genderFactor = avatarGender === "female" ? { chest: 0.92, waist: 0.78, hip: 1.08 } : { chest: 0.98, waist: 0.86, hip: 0.96 };

    const chestWidthCm = clampRange(shoulderJointWidthCm * genderFactor.chest, 25, 55);
    const waistWidthCm = clampRange(chestWidthCm * (avatarGender === "female" ? 0.77 : 0.86), 20, 50);
    const hipWidthCm = clampRange(Math.max(hipWidthJointCm * 1.38, chestWidthCm * (avatarGender === "female" ? 1.06 : 0.95)), 24, 58);

    // Side-view depth estimate: blend torso proportion with landmark z-stability hint
    const baseDepthFactor = avatarGender === "female" ? 0.44 : 0.46;
    const chestDepthCm = clampRange(sTorsoCm * baseDepthFactor * (1 + Math.min(0.1, zDiffShoulder * 0.15)), 16, 38);
    const waistDepthCm = clampRange(chestDepthCm * 0.82, 13, 35);
    const hipDepthCm = clampRange(chestDepthCm * (avatarGender === "female" ? 1.04 : 0.94), 16, 40);

    chestCm = clampRange(ellipseCircumference(chestWidthCm, chestDepthCm), 65, 160);
    waistCm = clampRange(ellipseCircumference(waistWidthCm, waistDepthCm), 52, 150);
    hipCm = clampRange(ellipseCircumference(hipWidthCm, hipDepthCm), 70, 170);

    result.warnings.push(
      "Bust/chest, waist, and hip values are rough estimates only — pose landmarks cannot measure exact body circumference. Please verify with a flexible measuring tape.",
    );
  } else {
    result.warnings.push(
      "Side pose not captured. Linear estimates are shown below; bust/chest, waist, and hip require either a side scan (rough estimate) or manual tape entry.",
    );
  }

  const candidateMapCm = {
    Shoulder: {
      valueCm: shoulderCm,
      confidence: "medium",
      note: "Height-calibrated front landmark estimate",
    },
    "Neck width": {
      valueCm: neckWidthCm,
      confidence: "low",
      note: "Suggested neckline width based on shoulder width — verify manually",
    },
    "Arm length": {
      valueCm: armLengthCm,
      confidence: "medium",
      note: "Shoulder-to-wrist landmark estimate",
    },
    "Sleeve length": {
      valueCm: armLengthCm,
      confidence: "medium",
      note: "Shoulder-to-wrist estimate (verify desired sleeve style)",
    },
    "Body length": {
      valueCm: bodyLengthCm,
      confidence: "low",
      note: "Estimated from torso height",
    },
    "Blouse length": {
      valueCm: blouseLengthCm,
      confidence: "low",
      note: "Estimated from shoulder-to-hip proportion",
    },
    "Shirt length": {
      valueCm: shirtLengthCm,
      confidence: "low",
      note: "Estimated from torso height",
    },
    "Kurti length": {
      valueCm: kurtiLengthCm,
      confidence: "low",
      note: "Estimated from torso height (verify preferred length)",
    },
    Inseam: {
      valueCm: inseamCm,
      confidence: "medium",
      note: "Estimated hip/crotch to ankle",
    },
    Outseam: {
      valueCm: outseamCm,
      confidence: "medium",
      note: "Estimated hip to ankle",
    },
    Chest: {
      valueCm: chestCm,
      confidence: "low",
      note: "Rough front+side ellipse estimate — verify with tape",
    },
    Bust: {
      valueCm: chestCm,
      confidence: "low",
      note: "Rough front+side ellipse estimate — verify with tape",
    },
    "Chest / Bust": {
      valueCm: chestCm,
      confidence: "low",
      note: "Rough front+side ellipse estimate — verify with tape",
    },
    Waist: {
      valueCm: waistCm,
      confidence: "low",
      note: "Rough front+side ellipse estimate — verify with tape",
    },
    Hip: {
      valueCm: hipCm,
      confidence: "low",
      note: "Rough front+side ellipse estimate — verify with tape",
    },
  };

  const fields = garmentFieldsList.length ? garmentFieldsList : Object.keys(candidateMapCm);

  for (const fieldName of fields) {
    const meta = MEASUREMENT_META[fieldName];
    const candidate = candidateMapCm[fieldName];

    if (!meta || meta.estimableWith === "manual_only" || !candidate || candidate.valueCm == null) {
      result.manualOnly.push(fieldName);
      continue;
    }

    const displayVal = round1(fromCentimetres(candidate.valueCm, unit));
    result.estimates[fieldName] = {
      value: displayVal,
      valueCm: round1(candidate.valueCm),
      unit,
      source: "camera_estimate",
      confidence: candidate.confidence,
      note: candidate.note,
    };
  }

  return result;
}

function clampRange(val, min, max) {
  if (val == null || !Number.isFinite(val)) return null;
  return Math.min(max, Math.max(min, val));
}

/**
 * Validate whether a size chart object is usable before calculating a suggestion.
 * Expected shape:
 * {
 *   name: string,
 *   source: 'tailor_chart' | 'standard_reference',
 *   unit: 'in' | 'cm',
 *   primaryField: string,
 *   ranges: [{ size: 'S', min: 32, max: 35, label?: string }, ...]
 * }
 */
export function isValidSizeChart(chart) {
  if (!chart || typeof chart !== "object") return false;
  if (!chart.primaryField || (chart.unit !== "in" && chart.unit !== "cm")) return false;
  if (!Array.isArray(chart.ranges) || chart.ranges.length === 0) return false;
  return chart.ranges.every(
    (r) =>
      r &&
      typeof r.size === "string" &&
      r.size.trim().length > 0 &&
      Number.isFinite(Number(r.min)) &&
      Number.isFinite(Number(r.max)) &&
      Number(r.max) > Number(r.min),
  );
}

/**
 * Suggest garment size ONLY when a valid size chart exists (from window.stitchHubSizeCharts
 * or passed in explicitly). Never invents sizes when no valid chart is configured.
 */
export function suggestGarmentSize({ garment, measurements = {}, unit = "in", customCharts = null }) {
  const chartSource = customCharts || (typeof window !== "undefined" ? window.stitchHubSizeCharts : null);
  const chart = chartSource?.[garment] || chartSource?.General || null;

  if (!isValidSizeChart(chart)) {
    return {
      hasChart: false,
      size: null,
      chartName: null,
      message: "No valid size chart is configured for this garment. Custom-tailored measurements will be used directly.",
    };
  }

  const aliases = [chart.primaryField, ...(chart.aliases || [])];
  let rawVal = null;
  let matchedField = null;
  for (const key of aliases) {
    const v = Number(measurements[key]);
    if (Number.isFinite(v) && v > 0) {
      rawVal = v;
      matchedField = key;
      break;
    }
  }

  if (rawVal == null) {
    return {
      hasChart: true,
      size: null,
      chartName: chart.name || "Configured size chart",
      source: chart.source || "tailor_chart",
      message: `Enter ${chart.primaryField} to match against ${chart.name || "the size chart"}.`,
    };
  }

  const valueInChartUnit = convertValue(rawVal, unit, chart.unit);
  const match = chart.ranges.find(
    (r) => valueInChartUnit >= Number(r.min) && valueInChartUnit <= Number(r.max),
  );

  if (!match) {
    return {
      hasChart: true,
      size: null,
      chartName: chart.name || "Configured size chart",
      source: chart.source || "tailor_chart",
      matchedField,
      message: `Custom fit recommended (${round1(valueInChartUnit)} ${chart.unit} ${matchedField} falls outside standard chart ranges).`,
    };
  }

  return {
    hasChart: true,
    size: match.size,
    chartName: chart.name || "Configured size chart",
    source: chart.source || "tailor_chart",
    matchedField,
    range: `${match.min}–${match.max} ${chart.unit}`,
    message: `Suggested size ${match.size} based on ${matchedField} (${round1(valueInChartUnit)} ${chart.unit}) from ${chart.name || "configured size chart"}.`,
  };
}
