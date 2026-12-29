function sameOriginDestination(url, origin) {
  if (typeof url !== "string" || !url.trim()) return null;
  try {
    const destination = new URL(url.trim(), origin);
    if (destination.origin !== origin) return null;
    return `${destination.pathname}${destination.search}${destination.hash}`;
  } catch {
    return null;
  }
}

function adminNotificationDestination(entry, origin) {
  const type = String(entry.type || "").toLowerCase();
  const bookingId = typeof entry.bookingId === "string" ? entry.bookingId : "";
  if (type.includes("delivery") || type.includes("payout")) return "/admin/payouts.html";
  if (type.includes("payment")) return "/admin/payments.html";
  if (type.includes("bank_verification")) return "/admin/tailors.html#bank-account-verification";
  if (type.includes("verification")) {
    const destination = sameOriginDestination(entry.url, origin);
    return destination?.startsWith("/admin/")
      ? destination
      : "/admin/tailor-verification.html";
  }
  if (type.includes("quotation")) return "/admin/quotations.html";
  if (type.includes("booking") || bookingId) {
    return bookingId
      ? `/admin/bookings.html?bookingId=${encodeURIComponent(bookingId)}`
      : "/admin/bookings.html";
  }
  const destination = sameOriginDestination(entry.url, origin);
  return destination?.startsWith("/admin/")
    ? destination
    : "/admin/notifications.html";
}

export function notificationDestination(entry, role, origin) {
  if (role === "admin") return adminNotificationDestination(entry, origin);

  const destination = sameOriginDestination(entry.url, origin);
  if (destination) return destination;

  const type = String(entry.type || "").toLowerCase();
  const bookingId = typeof entry.bookingId === "string" ? entry.bookingId : "";
  if (type === "message" && typeof entry.conversationId === "string") {
    return `/messages.html?conversationId=${encodeURIComponent(entry.conversationId)}`;
  }
  if (type.includes("verification")) {
    return role === "tailor" ? "/tailor/verification.html" : "/customer/notifications.html";
  }
  if (bookingId && type.includes("payment")) {
    return role === "tailor"
      ? "/tailor/payment-details.html"
      : "/customer/payments.html";
  }
  if (bookingId) {
    return role === "tailor"
      ? `/tailor/order-details.html?id=${encodeURIComponent(bookingId)}`
      : `/customer/booking-details.html?id=${encodeURIComponent(bookingId)}`;
  }
  return role === "tailor" ? "/tailor/notifications.html"
    : "/customer/notifications.html";
}
