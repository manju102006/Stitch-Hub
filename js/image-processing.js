const opencvUrl = "https://docs.opencv.org/4.10.0/opencv.js";

export function loadOpenCv() {
  if (window.cv?.Mat) return Promise.resolve(window.cv);
  if (window._stitchHubCvPromise) return window._stitchHubCvPromise;

  window._stitchHubCvPromise = new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error("OpenCV.js did not finish loading. You can enter measurements manually.")), 30000);
    const finish = (cv) => {
      if (!cv?.Mat) return;
      window.clearTimeout(timeout);
      resolve(cv);
    };
    const script = document.createElement("script");
    script.src = opencvUrl;
    script.async = true;
    script.onload = async () => {
      const runtime = window.cv;
      if (runtime?.Mat) return finish(runtime);
      if (runtime?.then) {
        try {
          window.cv = await runtime;
          finish(window.cv);
        } catch (error) {
          window.clearTimeout(timeout);
          reject(error);
        }
        return;
      }
      if (runtime) {
        const prior = runtime.onRuntimeInitialized;
        runtime.onRuntimeInitialized = () => {
          prior?.();
          finish(window.cv);
        };
      }
    };
    script.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error("OpenCV.js could not be downloaded. Check your connection or enter measurements manually."));
    };
    document.head.appendChild(script);
  }).catch((error) => {
    window._stitchHubCvPromise = null;
    throw error;
  });
  return window._stitchHubCvPromise;
}

export async function measureSilhouetteWidths(dataUrl, rows) {
  const cv = await loadOpenCv();
  const image = await loadImage(dataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const source = cv.imread(canvas);
  const lab = new cv.Mat();
  const mask = new cv.Mat(source.rows, source.cols, cv.CV_8UC1);
  let morphKernel = null;
  try {
    cv.cvtColor(source, lab, cv.COLOR_RGBA2Lab);
    const background = estimateCornerBackground(lab);
    const labData = lab.data;
    const maskData = mask.data;
    const threshold = 26;
    for (let pixel = 0, index = 0; pixel < source.rows * source.cols; pixel += 1, index += 3) {
      const dl = labData[index] - background[0];
      const da = labData[index + 1] - background[1];
      const db = labData[index + 2] - background[2];
      maskData[pixel] = Math.sqrt(dl * dl + da * da + db * db) > threshold ? 255 : 0;
    }
    morphKernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5));
    cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, morphKernel);

    const widths = {};
    for (const [key, point] of Object.entries(rows)) {
      const targetY = Math.round(point.y * source.rows);
      const centerX = Math.round(point.x * source.cols);
      const samples = [];
      const band = Math.max(2, Math.round(source.rows * 0.006));
      for (let y = Math.max(1, targetY - band); y <= Math.min(source.rows - 2, targetY + band); y += 1) {
        const width = foregroundRun(maskData, source.cols, source.rows, centerX, y);
        if (width) samples.push(width);
      }
      if (samples.length < 2) {
        widths[key] = null;
        continue;
      }
      samples.sort((a, b) => a - b);
      const median = samples[Math.floor(samples.length / 2)];
      const relativeWidth = median / source.cols;
      widths[key] = relativeWidth >= 0.025 && relativeWidth <= 0.72 ? median : null;
    }
    return { widths, width: source.cols, height: source.rows };
  } finally {
    source.delete();
    lab.delete();
    mask.delete();
    morphKernel?.delete();
  }
}

function estimateCornerBackground(lab) {
  const data = lab.data;
  const corners = [
    [Math.round(lab.cols * 0.03), Math.round(lab.rows * 0.03)],
    [Math.round(lab.cols * 0.97), Math.round(lab.rows * 0.03)],
    [Math.round(lab.cols * 0.03), Math.round(lab.rows * 0.97)],
    [Math.round(lab.cols * 0.97), Math.round(lab.rows * 0.97)]
  ];
  const values = [[], [], []];
  const radius = Math.max(2, Math.round(Math.min(lab.cols, lab.rows) * 0.008));
  corners.forEach(([cx, cy]) => {
    for (let y = Math.max(0, cy - radius); y < Math.min(lab.rows, cy + radius); y += 1) {
      for (let x = Math.max(0, cx - radius); x < Math.min(lab.cols, cx + radius); x += 1) {
        const index = (y * lab.cols + x) * 3;
        values[0].push(data[index]);
        values[1].push(data[index + 1]);
        values[2].push(data[index + 2]);
      }
    }
  });
  return values.map((channel) => {
    channel.sort((a, b) => a - b);
    return channel[Math.floor(channel.length / 2)] || 0;
  });
}

function foregroundRun(mask, width, height, centerX, y) {
  const search = Math.max(2, Math.round(width * 0.012));
  let seed = -1;
  for (let offset = 0; offset <= search; offset += 1) {
    for (const direction of offset ? [-1, 1] : [1]) {
      const x = centerX + offset * direction;
      if (x > 0 && x < width - 1 && mask[y * width + x] > 0) {
        seed = x;
        break;
      }
    }
    if (seed >= 0) break;
  }
  if (seed < 0) return null;
  let left = seed;
  let right = seed;
  while (left > 0 && mask[y * width + left - 1] > 0) left -= 1;
  while (right < width - 1 && mask[y * width + right + 1] > 0) right += 1;
  return right - left + 1;
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("A captured image could not be processed."));
    image.src = dataUrl;
  });
}
