export const MAX_REFERENCE_BYTES = 250 * 1024;

export async function compressImageFile(file, options = {}) {
  const maxBytes = options.maxBytes || MAX_REFERENCE_BYTES;
  const maxDimension = options.maxDimension || 1600;
  if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG or WebP image.");
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error("The selected image is too large. Choose an image smaller than 12 MB.");
  }

  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);

  const supportsWebP = canvas.toDataURL("image/webp").startsWith("data:image/webp");
  const mimeType = supportsWebP ? "image/webp" : "image/jpeg";
  let quality = 0.86;
  let dataUrl = canvas.toDataURL(mimeType, quality);
  while (estimateDataUrlBytes(dataUrl) > maxBytes && quality > 0.42) {
    quality -= 0.08;
    dataUrl = canvas.toDataURL(mimeType, quality);
  }
  if (estimateDataUrlBytes(dataUrl) > maxBytes) {
    throw new Error("This image cannot be compressed safely below 250 KB. Remove it or provide an external image URL.");
  }
  return {
    dataUrl,
    bytes: estimateDataUrlBytes(dataUrl),
    mimeType,
    width,
    height
  };
}

export function estimateDataUrlBytes(dataUrl) {
  if (!dataUrl || !dataUrl.includes(",")) return 0;
  const base64 = dataUrl.split(",")[1] || "";
  return Math.ceil(base64.length * 0.75);
}
