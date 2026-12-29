const LOCAL_PAYMENT_API_URL = "http://127.0.0.1:3001";
const RENDER_PAYMENT_API_URL = "https://stitchhub-qfpa.onrender.com";

export function paymentApiBaseUrl() {
  const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

  if (localHosts.has(window.location.hostname)) {
    return LOCAL_PAYMENT_API_URL;
  }

  const apiUrl = new URL(RENDER_PAYMENT_API_URL);

  if (apiUrl.protocol !== "https:") {
    throw new Error("Payment API must use HTTPS.");
  }

  return apiUrl.toString().replace(/\/+$/, "");
}
