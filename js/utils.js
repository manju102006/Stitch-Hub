export function formatCurrency(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0
  }).format(Number(value) || 0);
}

export function escapeHtml(value = "") {
  const element = document.createElement("div");
  element.textContent = String(value);
  return element.innerHTML;
}

const DEFAULT_AVATAR = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="64" fill="#F7EDF1"/><circle cx="64" cy="46" r="23" fill="#C9A6B5"/><path d="M22 116c3-25 19-39 42-39s39 14 42 39" fill="#713B55"/></svg>',
)}`;

export function imageFallback(imageUrl) {
  const validUrl = typeof imageUrl === "string" && /^https?:\/\//i.test(imageUrl)
    ? imageUrl
    : "";
  if (validUrl) return validUrl;
  if (
    typeof imageUrl === "string" &&
    /^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/]+=*$/i.test(imageUrl)
  ) {
    return imageUrl;
  }
  return DEFAULT_AVATAR;
}

export function attachImageFallback(scope = document) {
  scope.querySelectorAll("img").forEach((image) => {
    image.addEventListener("error", () => {
      if (image.dataset.fallbackApplied) return;
      image.dataset.fallbackApplied = "true";
      image.src = imageFallback("", "StitchHub");
    }, { once: true });
  });
}

export function showToast(message, type = "default") {
  let region = document.querySelector(".toast-region");
  if (!region) {
    region = document.createElement("div");
    region.className = "toast-region";
    region.setAttribute("aria-live", "polite");
    document.body.appendChild(region);
  }
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  region.appendChild(toast);
  window.setTimeout(() => toast.remove(), 4200);
}

export function setButtonLoading(button, loading, label = "Please wait") {
  if (!button) return;
  if (loading) {
    button.dataset.originalText = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<i data-lucide="loader-circle"></i> ${label}`;
  } else {
    button.disabled = false;
    button.innerHTML = button.dataset.originalText || button.innerHTML;
  }
  if (window.lucide) window.lucide.createIcons();
}

export function validateEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function validateIndianPhone(phone) {
  return /^\+91[6-9]\d{9}$|^[6-9]\d{9}$/.test(phone);
}
