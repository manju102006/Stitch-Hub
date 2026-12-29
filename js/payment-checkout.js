import { auth } from "./firebase-config.js";
import { paymentApiBaseUrl } from "./payment-api-config.js";
import { setButtonLoading, showToast } from "./utils.js";

let checkoutScriptPromise;
let checkoutActive = false;

export async function payQuotationAdvance(button) {
  if (checkoutActive) return;
  const bookingId = button.dataset.bookingId;
  const user = auth.currentUser;
  if (!bookingId || !user) {
    showToast("Sign in again before starting payment.", "error");
    return;
  }

  checkoutActive = true;
  setButtonLoading(button, true, "Opening checkout");
  try {
    const token = await user.getIdToken();
    const order = await paymentApiRequest("/api/payments/create-order", token, { bookingId });
    await loadRazorpayCheckout();
    await openCheckout(order, token);
  } catch (error) {
    showToast(error.message || "The payment could not be started.", "error");
  } finally {
    checkoutActive = false;
    if (button.isConnected) setButtonLoading(button, false);
  }
}

export async function payBookingBalance(button) {
  if (checkoutActive) return;
  const bookingId = button.dataset.bookingId;
  const user = auth.currentUser;
  if (!bookingId || !user) {
    showToast("Sign in again before starting payment.", "error");
    return;
  }
  checkoutActive = true;
  setButtonLoading(button, true, "Opening checkout");
  try {
    const token = await user.getIdToken();
    const order = await paymentApiRequest("/api/payments/create-balance-order", token, { bookingId });
    await loadRazorpayCheckout();
    await openBalanceCheckout(order, token);
  } catch (error) {
    showToast(error.message || "The balance payment could not be started.", "error");
  } finally {
    checkoutActive = false;
    if (button.isConnected) setButtonLoading(button, false);
  }
}

async function openBalanceCheckout(order, token) {
  if (!order?.keyId || !order?.orderId || !Number.isSafeInteger(order.amountPaise)
    || order.currency !== "INR") {
    throw new Error("The payment service returned an invalid balance order.");
  }
  await new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      resolve();
    };
    const checkout = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amountPaise,
      currency: order.currency,
      name: "StitchHub",
      description: `Balance for booking ${order.bookingId}`,
      theme: { color: "#7c3aed" },
      modal: { ondismiss: finish },
      async handler(paymentResponse) {
        try {
          const result = await paymentApiRequest("/api/payments/verify-balance", token, {
            razorpay_order_id: paymentResponse.razorpay_order_id,
            razorpay_payment_id: paymentResponse.razorpay_payment_id,
            razorpay_signature: paymentResponse.razorpay_signature,
          });
          if (result.verified !== true) throw new Error("Balance payment verification is still pending.");
          showToast(`Balance payment confirmed: ${formatInr(result.amount)}.`, "success");
        } catch (error) {
          showToast(error.message || "The balance payment could not be verified.", "error");
        } finally {
          finish();
        }
      },
    });
    checkout.on("payment.failed", (event) => {
      showToast(`${event?.error?.description || "Payment was not completed."} The balance remains unpaid.`, "error");
    });
    checkout.open();
  });
}

export async function requestBalancePayment(bookingId) {
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in again.");
  const token = await user.getIdToken();
  return paymentApiRequest("/api/payments/request-balance", token, { bookingId });
}

async function openCheckout(order, token) {
  if (!order?.keyId || !order?.orderId || !Number.isSafeInteger(order.amountPaise)
    || order.currency !== "INR") {
    throw new Error("The payment service returned an invalid order.");
  }

  await new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      resolve();
    };
    const checkout = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amountPaise,
      currency: order.currency,
      name: "StitchHub",
      description: `Advance for booking ${order.bookingId}`,
      theme: { color: "#7c3aed" },
      modal: {
        async ondismiss() {
          if (finished) return;
          try {
            const result = await paymentApiRequest(
              "/api/payments/cancel",
              token,
              { razorpay_order_id: order.orderId },
            );
            if (result.paymentStatus === "Paid") {
              showToast("Payment was already verified by the payment service.", "success");
            } else if (result.paymentStatus === "Failed") {
              showToast("The payment failed. The booking remains unpaid.", "error");
            } else if (result.paymentStatus === "Cancelled") {
              showToast("Checkout cancelled. The booking remains unpaid.", "error");
            } else {
              showToast("Payment is awaiting server confirmation.", "error");
            }
          } catch (error) {
            console.error("Could not record the checkout cancellation:", error);
            showToast("Checkout closed. Payment status is awaiting server confirmation.", "error");
          } finally {
            finish();
          }
        },
      },
      async handler(paymentResponse) {
        try {
          const result = await paymentApiRequest(
            "/api/payments/verify",
            token,
            {
              razorpay_order_id: paymentResponse.razorpay_order_id,
              razorpay_payment_id: paymentResponse.razorpay_payment_id,
              razorpay_signature: paymentResponse.razorpay_signature,
            },
          );
          if (result.verified !== true || result.paymentStatus !== "Advance Paid") {
            throw new Error("Payment verification is still pending. The booking has not been marked paid.");
          }
          showToast(`Advance payment confirmed: ${formatInr(result.amount)}.`, "success");
        } catch (error) {
          showToast(error.message || "The payment could not be verified.", "error");
        } finally {
          finish();
        }
      },
    });

    checkout.on("payment.failed", (event) => {
      const description = event?.error?.description || "Payment was not completed.";
      showToast(`${description} The booking remains unpaid.`, "error");
    });
    checkout.open();
  });
}

async function paymentApiRequest(path, token, body) {
  const baseUrl = paymentApiBaseUrl();
  const endpoint = `${baseUrl}${path}`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    const detail = error?.message || "The browser did not provide more detail.";
    throw new Error(
      `Could not reach the payment API at ${baseUrl}. Confirm the backend is running and reachable from this page. Browser error: ${detail}`,
    );
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Payment API returned a non-JSON response (HTTP ${response.status}) from ${endpoint}. Check the deployed backend revision and logs.`);
  }
  if (!response.ok) {
    const code = result?.error?.code ? ` ${result.error.code}` : "";
    const message = result?.error?.message || "The server could not complete the request.";
    throw new Error(`Payment request failed (HTTP ${response.status}${code}) at ${endpoint}: ${message}`);
  }
  return result;
}

function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  if (!checkoutScriptPromise) {
    checkoutScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.async = true;
      script.onload = () => {
        if (window.Razorpay) resolve();
        else reject(new Error("Razorpay Checkout loaded but is unavailable."));
      };
      script.onerror = () => reject(new Error("Razorpay Checkout could not be loaded."));
      document.head.appendChild(script);
    }).catch((error) => {
      checkoutScriptPromise = null;
      throw error;
    });
  }
  return checkoutScriptPromise;
}

function formatInr(amount) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(amount) || 0);
}
