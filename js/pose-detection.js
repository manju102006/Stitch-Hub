
const visionVersion = "0.10.32";
const mediaPipeSources = [
  {
    name: "local",
    bundleUrl: window.sitePath("/libs/mediapipe/vision_bundle.mjs"),
    wasmUrl: window.sitePath("/libs/mediapipe/wasm")
  },
  {
    name: "jsDelivr",
    bundleUrl: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${visionVersion}/vision_bundle.mjs`,
    wasmUrl: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${visionVersion}/wasm`
  },
  {
    name: "unpkg",
    bundleUrl: `https://unpkg.com/@mediapipe/tasks-vision@${visionVersion}/vision_bundle.mjs`,
    wasmUrl: `https://unpkg.com/@mediapipe/tasks-vision@${visionVersion}/wasm`
  }
];

const poseModelUrls = {
  full: [
    window.sitePath("/libs/mediapipe/models/pose_landmarker_full.task"),
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task"
  ],
  lite: [
    window.sitePath("/libs/mediapipe/models/pose_landmarker_lite.task"),
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task"
  ]
};

const skeleton = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27],
  [24, 26], [26, 28], [27, 29], [28, 30], [29, 31], [30, 32]
];

let visionPromise = null;
const detectorPromises = { IMAGE: null, VIDEO: null };
const activeDetectors = { IMAGE: null, VIDEO: null };

async function loadMediaPipe() {
  if (!visionPromise) {
    visionPromise = (async () => {
      const failures = [];
      for (const source of mediaPipeSources) {
        let vision;
        try {
          console.info(`[StitchHub] Loading MediaPipe ${source.name} bundle`, source.bundleUrl);
          vision = await import(source.bundleUrl);
          if (!vision?.FilesetResolver || !vision?.PoseLandmarker) {
            throw new Error("The downloaded bundle does not export FilesetResolver and PoseLandmarker.");
          }
        } catch (error) {
          failures.push({
            stage: "bundle",
            source: source.name,
            url: source.bundleUrl,
            error
          });
          console.error(
            `[StitchHub] MediaPipe ${source.name} bundle failed`,
            { bundleUrl: source.bundleUrl },
            error
          );
          continue;
        }

        try {
          console.info(`[StitchHub] Loading MediaPipe ${source.name} WASM`, source.wasmUrl);
          const files = await vision.FilesetResolver.forVisionTasks(source.wasmUrl);
          console.info(`[StitchHub] MediaPipe ${source.name} WASM loaded`);
          return { PoseLandmarker: vision.PoseLandmarker, files, source };
        } catch (error) {
          failures.push({
            stage: "wasm",
            source: source.name,
            url: source.wasmUrl,
            error
          });
          console.error(
            `[StitchHub] MediaPipe ${source.name} WASM failed`,
            { wasmUrl: source.wasmUrl },
            error
          );
        }
      }
      throw createMediaPipeLoadError("bundle-or-wasm", failures);
    })();
  }

  try {
    return await visionPromise;
  } catch (error) {
    visionPromise = null;
    throw error;
  }
}

function createMediaPipeLoadError(stage, failures) {
  const error = new Error(
    `MediaPipe ${stage === "model" ? "model" : "JavaScript/WASM"} loading failed.`
  );
  error.name = "MediaPipeLoadError";
  error.stage = stage;
  error.failures = failures;
  return error;
}

function mediaPipeError(error) {
  if (error?.name === "MediaPipeLoadError") {
    const failedUrls = error.failures
      .map((failure) => `${failure.stage}: ${failure.url}`)
      .join(", ");
    if (error.stage === "model") {
      return new Error(
        `The Pose Landmarker model could not be loaded from ${failedUrls}. Check the model URL and browser network access.`
      );
    }
    return new Error(
      `MediaPipe JavaScript or WASM could not be loaded. Failed resources: ${failedUrls}.`
    );
  }
  return new Error(
    "MediaPipe Pose Landmarker could not be initialized. Check the browser console for the original error."
  );
}

export async function createPoseDetector(runningMode = "IMAGE", modelVariant = "full") {
  if (!["IMAGE", "VIDEO"].includes(runningMode)) {
    throw new Error(`Unsupported Pose Landmarker mode: ${runningMode}`);
  }
  if (!poseModelUrls[modelVariant]) {
    throw new Error(`Unsupported Pose Landmarker model: ${modelVariant}`);
  }
  const detectorKey = `${runningMode}-${modelVariant}`;
  if (activeDetectors[detectorKey]) return activeDetectors[detectorKey];
  if (detectorPromises[detectorKey]) return detectorPromises[detectorKey];

  detectorPromises[detectorKey] = (async () => {
    const { PoseLandmarker, files } = await loadMediaPipe();

    const options = {
      runningMode,
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5
    };

    const failures = [];
    for (const modelUrl of poseModelUrls[modelVariant]) {
      for (const delegate of ["GPU", "CPU"]) {
        try {
          console.info(
            `[StitchHub] Creating Pose Landmarker (${delegate})`,
            modelUrl
          );
          activeDetectors[detectorKey] = await PoseLandmarker.createFromOptions(files, {
            ...options,
            baseOptions: { modelAssetPath: modelUrl, delegate }
          });
          console.info(
            `[StitchHub] Pose Landmarker ${runningMode} ready`,
            modelUrl,
            delegate
          );
          return activeDetectors[detectorKey];
        } catch (error) {
          failures.push({
            stage: delegate,
            source: delegate,
            url: modelUrl,
            error
          });
          console.error(
            `[StitchHub] Pose Landmarker ${delegate} initialization failed`,
            { modelUrl },
            error
          );
        }
      }
    }
    throw createMediaPipeLoadError("model", failures);
  })();

  try {
    return await detectorPromises[detectorKey];
  } catch (error) {
    detectorPromises[detectorKey] = null;
    activeDetectors[detectorKey] = null;
    throw mediaPipeError(error);
  }
}

export function closePoseDetector(detector) {
  if (detector?.close) detector.close();
  for (const key of Object.keys(activeDetectors)) {
    if (!detector || detector === activeDetectors[key]) {
      activeDetectors[key] = null;
      detectorPromises[key] = null;
    }
  }
}

export function detectVideoPose(detector, video) {
  if (!detector || typeof detector.detectForVideo !== "function") {
    throw new Error("MediaPipe VIDEO detector is not initialized.");
  }
  if (!(video instanceof HTMLVideoElement) || !video.videoWidth || !video.videoHeight) {
    throw new Error("The camera video is not ready.");
  }
  const startedAt = performance.now();
  const result = detector.detectForVideo(video, startedAt);
  const poses = result?.poseLandmarks || [];
  console.info(
    "[StitchHub] VIDEO inference",
    `${(performance.now() - startedAt).toFixed(1)} ms`,
    "poses:",
    poses.length
  );
  return poses[0] || null;
}

export function detectImagePose(detector, image) {
  return detectImagePoseDetailed(detector, image).landmarks;
}

export function detectImagePoseDetailed(detector, image) {
  if (!detector || typeof detector.detect !== "function") {
    throw new Error("MediaPipe Pose Landmarker is not initialized.");
  }
  const sourceType = image?.constructor?.name || typeof image;
  const width = image?.naturalWidth || image?.videoWidth || image?.width || 0;
  const height = image?.naturalHeight || image?.videoHeight || image?.height || 0;
  const isImage = image instanceof HTMLImageElement;
  const isCanvas = image instanceof HTMLCanvasElement;
  const isBitmap = typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap;
  if (!isImage && !isCanvas && !isBitmap) {
    throw new Error(`Unsupported MediaPipe image source: ${sourceType}`);
  }
  if ((isImage && (!image.complete || !image.naturalWidth || !image.naturalHeight)) ||
      (!isImage && (!width || !height))) {
    throw new Error("The uploaded image is not fully loaded.");
  }

  console.info(
    "[StitchHub] Detecting pose",
    sourceType,
    `${width}x${height}`
  );
  const startedAt = performance.now();
  const result = detector.detect(image);
  const inferenceMs = performance.now() - startedAt;
  const poses = result?.poseLandmarks || [];
  console.info(
    "[StitchHub] IMAGE inference",
    `${inferenceMs.toFixed(1)} ms`,
    "poses:",
    poses.length,
    "source:",
    sourceType
  );
  if (!poses.length) {
    return {
      landmarks: null,
      poseCount: 0,
      inferenceMs,
      sourceType,
      width,
      height
    };
  }

  const landmarks = poses[0];
  console.debug(
    "[StitchHub] Landmark coordinates and visibility",
    landmarks.map((point, index) => ({
      index,
      x: point.x,
      y: point.y,
      z: point.z,
      visibility: point.visibility
    }))
  );
  return {
    landmarks,
    poseCount: poses.length,
    inferenceMs,
    sourceType,
    width,
    height
  };
}

export function validateFullBody(landmarks, options = {}) {
  if (!landmarks) {
    return {
      valid: false,
      message: "No body pose found. Show your complete body."
    };
  }

  const required = [0, 25, 26, 27, 28];
  const visibilityMinimum = 0.25;
  const missing = required.some(
    index =>
      !landmarks[index] ||
      (landmarks[index].visibility ?? 0) < visibilityMinimum
  );

  const shoulderIndexes = options.requireBothSides ? [11, 12] : [11, 12];
  const hipIndexes = options.requireBothSides ? [23, 24] : [23, 24];
  const shouldersVisible = shoulderIndexes.filter(
    index => landmarks[index] && (landmarks[index].visibility ?? 0) >= visibilityMinimum
  );
  const hipsVisible = hipIndexes.filter(
    index => landmarks[index] && (landmarks[index].visibility ?? 0) >= visibilityMinimum
  );
  const hasRequiredSides = options.requireBothSides
    ? shouldersVisible.length === 2 && hipsVisible.length === 2
    : shouldersVisible.length > 0 && hipsVisible.length > 0;

  if (missing || !hasRequiredSides) {
    return {
      valid: false,
      message: "Some body landmarks are unclear. Adjust your position."
    };
  }

  const ankleY = Math.max(
    landmarks[27].y,
    landmarks[28].y
  );

  if (
    landmarks[0].y >= ankleY ||
    ankleY > 1.02 ||
    landmarks[0].y < -0.02
  ) {
    return {
      valid: false,
      message: "Your full body must be inside the image."
    };
  }

  return {
    valid: true,
    message: "Full body detected."
  };
}

export function validatePoseView(
  landmarks,
  view,
  referenceWidth = 0
) {
  const fullBody = validateFullBody(landmarks, {
    requireBothSides: view === "front"
  });

  if (!fullBody.valid) return fullBody;

  const shoulderWidth = Math.abs(
    landmarks[11].x - landmarks[12].x
  );

  const hipWidth = Math.abs(
    landmarks[23].x - landmarks[24].x
  );

  const projectedWidth = (shoulderWidth + hipWidth) / 2;
  const shoulderDepth = Math.abs(
    (landmarks[11]?.z ?? 0) - (landmarks[12]?.z ?? 0)
  );
  const hipDepth = Math.abs(
    (landmarks[23]?.z ?? 0) - (landmarks[24]?.z ?? 0)
  );
  const orientationDepth = (shoulderDepth + hipDepth) / 2;

  if (view === "front") {
    if (projectedWidth < 0.025 || orientationDepth > 0.12) {
      return {
        valid: false,
        message: "Upload a straight front-facing photo."
      };
    }

    return {
      valid: true,
      message: "Front view detected."
    };
  }

  if (view === "side") {
    if (
      projectedWidth >= 0.13 &&
      orientationDepth < 0.018
    ) {
      return {
        valid: false,
        message: "Turn sideways and upload a side-view photo."
      };
    }

    if (
      referenceWidth > 0 &&
      projectedWidth >= referenceWidth * 0.96 &&
      orientationDepth < 0.035
    ) {
      return {
        valid: false,
        message: "Upload a distinct side-view photo."
      };
    }

    return {
      valid: true,
      message: "Side view detected."
    };
  }

  return {
    valid: false,
    message: "Choose front or side view."
  };
}
