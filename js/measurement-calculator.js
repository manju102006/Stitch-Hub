import { measureSilhouetteWidths } from "./image-processing.js";

export const bodyMeasurementLabels = {
  shoulderWidth: "Shoulder width",
  armhole: "Armhole",
  neckWidth: "Neck width",
  neckDepth: "Neck depth",
  chestCircumference: "Chest circumference",
  waistCircumference: "Waist circumference",
  hipCircumference: "Hip circumference",
  neckCircumference: "Neck circumference",
  leftArmLength: "Left arm length",
  rightArmLength: "Right arm length",
  sleeveLength: "Sleeve length",
  inseam: "Inseam",
  outseam: "Outseam",
  thighCircumference: "Thigh circumference",
  kneeCircumference: "Knee circumference",
  calfCircumference: "Calf circumference",
  overallBodyHeight: "Overall body height",
};
export async function calculateBodyMeasurements(
  frontCapture,
  sideCapture,
  heightCm,
) {
  const frontPose = frontCapture.landmarks;
  const sidePose = sideCapture.landmarks;
  const [frontSize, sideSize] = await Promise.all([
    imageSize(frontCapture.dataUrl),
    imageSize(sideCapture.dataUrl),
  ]);
  const frontScale = bodyHeightPixels(frontPose, frontSize.height) / heightCm;
  const sideScale = bodyHeightPixels(sidePose, sideSize.height) / heightCm;
  const measurements = {};
  const measurementSources = {};
  const confidenceStatus = {};

  const addLength = (key, pixels, scale, confidence = "moderate") => {
    if (!Number.isFinite(pixels) || !Number.isFinite(scale) || scale <= 0)
      return;
    measurements[key] = round(pixels / scale);
    measurementSources[key] = "pose-landmarks";
    confidenceStatus[key] = confidence;
  };

  addLength(
    "shoulderWidth",
    distance(frontPose[11], frontPose[12], frontSize),
    frontScale,
    "low",
  );
  addLength(
    "leftArmLength",
    distance(frontPose[11], frontPose[13], frontSize) +
      distance(frontPose[13], frontPose[15], frontSize),
    frontScale,
    "low",
  );
  addLength(
    "rightArmLength",
    distance(frontPose[12], frontPose[14], frontSize) +
      distance(frontPose[14], frontPose[16], frontSize),
    frontScale,
    "low",
  );
  addLength(
    "sleeveLength",
    (distance(frontPose[11], frontPose[15], frontSize) +
      distance(frontPose[12], frontPose[16], frontSize)) /
      2,
    frontScale,
    "low",
  );
  addLength(
    "inseam",
    verticalDistance(sidePose[23], sidePose[27], sideSize),
    sideScale,
    "low",
  );
  const sideShoulderY = average(sidePose[11].y, sidePose[12].y);
  const sideHipY = average(sidePose[23].y, sidePose[24].y);
  const sideWaistY = sideShoulderY + (sideHipY - sideShoulderY) * 0.72;
  const sideAnkleY = Math.max(sidePose[27].y, sidePose[28].y);
  addLength(
    "outseam",
    (sideAnkleY - sideWaistY) * sideSize.height,
    sideScale,
    "low",
  );
  measurements.overallBodyHeight = round(heightCm);
  measurementSources.overallBodyHeight = "customer-provided-height";
  confidenceStatus.overallBodyHeight = "customer-provided";

  const frontRows = silhouetteRows(frontPose);
  const sideRows = silhouetteRows(sidePose);
  let front;
  let side;
  let processingWarning = "";
  try {
    [front, side] = await Promise.all([
      measureSilhouetteWidths(frontCapture.dataUrl, frontRows),
      measureSilhouetteWidths(sideCapture.dataUrl, sideRows),
    ]);
  } catch (error) {
    processingWarning =
      error.message ||
      "Silhouette processing failed; circumferences require manual entry.";
  }
  const circumferenceRegions = {
    chestCircumference: "chest",
    waistCircumference: "waist",
    hipCircumference: "hip",
    neckCircumference: "neck",
    thighCircumference: "thigh",
    kneeCircumference: "knee",
    calfCircumference: "calf",
  };
  if (front && side) {
    const frontCmPerPixel =
      heightCm / bodyHeightPixels(frontPose, front.height);
    const sideCmPerPixel = heightCm / bodyHeightPixels(sidePose, side.height);
    Object.entries(circumferenceRegions).forEach(([key, region]) => {
      const frontWidth = front.widths[region];
      const sideWidth = side.widths[region];
      if (
        !frontWidth ||
        !sideWidth ||
        !Number.isFinite(frontCmPerPixel) ||
        !Number.isFinite(sideCmPerPixel)
      )
        return;
      const frontDiameter = frontWidth * frontCmPerPixel;
      const sideDiameter = sideWidth * sideCmPerPixel;
      const perimeter = ellipseCircumference(
        frontDiameter / 2,
        sideDiameter / 2,
      );
      if (perimeter < 15 || perimeter > 220) return;
      measurements[key] = round(perimeter);
      measurementSources[key] = "front-side-silhouette-ellipse-estimate";
      confidenceStatus[key] = "low";
    });
  }
  const shoulderCm = measurements.shoulderWidth;

  if (Number.isFinite(shoulderCm) && shoulderCm > 0) {
    measurements.neckWidth = round(shoulderCm / 3);
    measurementSources.neckWidth = "shoulder-based-design-suggestion";
    confidenceStatus.neckWidth = "low";
  }
  return {
    measurements,
    measurementSources,
    confidenceStatus,
    missingMeasurements: Object.keys(bodyMeasurementLabels).filter(
      (key) => !(key in measurements),
    ),
    processingWarning,
  };
}

function silhouetteRows(landmarks) {
  const shoulderY = average(landmarks[11].y, landmarks[12].y);
  const hipY = average(landmarks[23].y, landmarks[24].y);
  const kneeY = average(landmarks[25].y, landmarks[26].y);
  const ankleY = average(landmarks[27].y, landmarks[28].y);
  const shoulderX = average(landmarks[11].x, landmarks[12].x);
  const hipX = average(landmarks[23].x, landmarks[24].x);
  const kneeX = average(landmarks[25].x, landmarks[26].x);
  const torsoY = (fraction) => shoulderY + (hipY - shoulderY) * fraction;
  return {
    neck: { y: (landmarks[0].y + shoulderY) / 2, x: shoulderX },
    chest: { y: torsoY(0.35), x: (shoulderX + hipX) / 2 },
    waist: { y: torsoY(0.72), x: (shoulderX + hipX) / 2 },
    hip: { y: hipY, x: hipX },
    thigh: { y: (hipY + kneeY) / 2, x: (hipX + kneeX) / 2 },
    knee: { y: kneeY, x: kneeX },
    calf: {
      y: (kneeY + ankleY) / 2,
      x: (kneeX + average(landmarks[27].x, landmarks[28].x)) / 2,
    },
  };
}

function bodyHeightPixels(landmarks, imageHeight) {
  const noseY = landmarks[0].y * imageHeight;
  const shoulderY = average(landmarks[11].y, landmarks[12].y) * imageHeight;
  const ankleY = Math.max(landmarks[27].y, landmarks[28].y) * imageHeight;
  const estimatedTopY =
    noseY - Math.max((shoulderY - noseY) * 1.25, imageHeight * 0.035);
  return ankleY - estimatedTopY;
}

function distance(first, second, image) {
  if (
    !first ||
    !second ||
    (first.visibility ?? 0) < 0.4 ||
    (second.visibility ?? 0) < 0.4
  )
    return NaN;
  const dx = (first.x - second.x) * image.width;
  const dy = (first.y - second.y) * image.height;
  return Math.hypot(dx, dy);
}

function verticalDistance(first, second, image) {
  if (
    !first ||
    !second ||
    (first.visibility ?? 0) < 0.4 ||
    (second.visibility ?? 0) < 0.4
  )
    return NaN;
  return Math.abs((first.y - second.y) * image.height);
}

function imageSize(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () =>
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () =>
      reject(new Error("A captured image could not be opened."));
    image.src = dataUrl;
  });
}

function ellipseCircumference(a, b) {
  const sum = a + b;
  if (!sum) return 0;
  const h = (a - b) ** 2 / (a + b) ** 2;
  return Math.PI * sum * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

function average(first, second) {
  return (first + second) / 2;
}

function round(value) {
  return Math.round(value * 10) / 10;
}
function calculateAdditionalMeasurements(bustCm, shoulderCm) {
  const armholeDepth =
    Number.isFinite(bustCm) && bustCm > 0 ? round(bustCm / 4 + 2.54) : null;

  const neckWidth =
    Number.isFinite(shoulderCm) && shoulderCm > 0
      ? round(shoulderCm / 3)
      : null;

  return {
    armholeDepth,
    neckWidth,
  };
}