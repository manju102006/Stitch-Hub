export async function startCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera access is unavailable in this browser. Use a modern browser over HTTPS or localhost.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: "user",
      width: { ideal: 1280 },
      height: { ideal: 720 }
    }
  });
  video.srcObject = stream;
  await waitForVideoMetadata(video);
  await video.play();
  return stream;
}

function waitForVideoMetadata(video) {
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA &&
      video.videoWidth &&
      video.videoHeight) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error("The camera video did not provide usable dimensions."));
    }, 10000);
    const onMetadata = () => {
      if (!video.videoWidth || !video.videoHeight) return;
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("The camera video could not be opened."));
    };
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener("loadedmetadata", onMetadata);
      video.removeEventListener("error", onError);
    };
    video.addEventListener("loadedmetadata", onMetadata);
    video.addEventListener("error", onError);
  });
}

export function stopCamera(stream, video) {
  stream?.getTracks().forEach((track) => track.stop());
  if (video) {
    video.pause();
    video.srcObject = null;
  }
}

export function captureFrameCanvas(video, maxWidth = 1280) {
  if (!video.videoWidth || !video.videoHeight) {
    throw new Error("The camera is not ready yet. Wait for the preview and try again.");
  }
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser could not prepare the camera image.");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function captureFrame(video, maxWidth = 1280) {
  const canvas = captureFrameCanvas(video, maxWidth);
  return canvas.toDataURL("image/jpeg", 0.92);
}

export async function assessCapturedImage(dataUrl) {
  const image = await loadImage(dataUrl);
  if (image.naturalWidth < 320 || image.naturalHeight < 320) {
    return { valid: false, message: "The camera image resolution is too low. Move closer to the camera or use a higher-resolution camera." };
  }
  const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Image quality could not be checked in this browser.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let total = 0;
  let squaredTotal = 0;
  let horizontalEdges = 0;
  let edgeCount = 0;
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 2) {
      const index = (y * canvas.width + x) * 4;
      const luminance = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
      total += luminance;
      squaredTotal += luminance * luminance;
      if (x + 2 < canvas.width) {
        const nextIndex = index + 8;
        horizontalEdges += Math.abs(luminance - (
          0.2126 * data[nextIndex] + 0.7152 * data[nextIndex + 1] + 0.0722 * data[nextIndex + 2]
        ));
        edgeCount += 1;
      }
    }
  }
  const samples = Math.ceil(canvas.width / 2) * canvas.height;
  const average = total / samples;
  const contrast = Math.sqrt(Math.max(0, squaredTotal / samples - average * average));
  const sharpness = horizontalEdges / Math.max(edgeCount, 1);
  if (average < 28) return { valid: false, message: "The image is too dark. Improve the lighting and try again." };
  if (average > 232) return { valid: false, message: "The image is overexposed. Reduce backlighting and try again." };
  if (contrast < 12 || sharpness < 1.4) {
    return { valid: false, message: "The image is too flat or blurry for a useful silhouette. Use a clearer image with a contrasting plain background." };
  }
  return { valid: true, message: "Image quality is suitable for landmark review." };
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The captured photo could not be opened."));
    image.src = dataUrl;
  });
}
