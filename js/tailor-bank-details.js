import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { doc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { paymentApiBaseUrl } from "./payment-api-config.js";
import { setButtonLoading, showToast } from "./utils.js";

export function initTailorBankDetails() {
  const form = document.querySelector("#tailor-bank-details-form");
  if (!form || !auth) return;
  const status = document.querySelector("#tailor-bank-verification-status");
  const message = document.querySelector("#tailor-bank-message");

  const load = async () => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return;
    const response = await fetch(`${paymentApiBaseUrl()}/api/tailor/bank-details`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const result = await response.json();
    if (response.status === 404 && result?.error?.code === "route_not_found") {
      throw new Error("The configured payment backend is outdated. Redeploy payment-backend with the latest server.js.");
    }
    if (!response.ok) throw new Error(result?.error?.message || "Bank details could not be loaded.");
    if (result.exists) {
      form.elements.accountHolderName.value = result.accountHolderName || "";
      form.elements.bankName.value = result.bankName || "";
      form.elements.ifsc.value = result.ifsc || "";
      form.elements.accountNumber.value = "";
      form.elements.confirmAccountNumber.value = "";
      form.elements.accountNumber.placeholder = result.accountNumberMasked || "****";
      form.elements.confirmAccountNumber.placeholder = result.accountNumberMasked || "****";
      status.textContent = result.verificationStatus || "pending";
    } else {
      status.textContent = "Not submitted";
    }
  };

  onAuthStateChanged(auth, (user) => {
    if (user) {
      load().catch((error) => showToast(error.message || "Bank details could not be loaded.", "error"));
      onSnapshot(doc(db, "tailorPayoutProfiles", user.uid), (snapshot) => {
        if (!snapshot.exists()) {
          status.textContent = "Not submitted";
          return;
        }
        const profile = snapshot.data();
        status.textContent = profile.verificationStatus || "pending";
        if (profile.verificationStatus === "rejected") {
          message.textContent = profile.rejectionReason
            ? `Rejected: ${profile.rejectionReason}`
            : "Rejected";
        } else if (profile.verificationStatus === "verified") {
          message.textContent = "Bank details verified.";
        } else if (profile.verificationStatus === "pending") {
          message.textContent = "Bank details are pending verification.";
        }
      }, (error) => console.error("Could not watch bank verification status:", error));
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form).entries());
    values.ifsc = String(values.ifsc || "").trim().toUpperCase();
    if (values.accountNumber !== values.confirmAccountNumber) {
      message.textContent = "Account numbers do not match.";
      showToast("Account numbers do not match.", "error");
      return;
    }
    if (!/^[0-9]{9,18}$/.test(values.accountNumber)
      || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(values.ifsc)
      || String(values.accountHolderName).trim().length < 2
      || String(values.bankName).trim().length < 2) {
      message.textContent = "Enter valid account holder, bank, account number and IFSC details.";
      showToast("Enter valid bank details.", "error");
      return;
    }
    const button = form.querySelector("[type=submit]");
    setButtonLoading(button, true, "Saving");
    try {
      const token = await auth.currentUser?.getIdToken(true);
      const response = await fetch(`${paymentApiBaseUrl()}/api/tailor/bank-details`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const result = await response.json();
      if (response.status === 404 && result?.error?.code === "route_not_found") {
        throw new Error("The configured payment backend is outdated. Redeploy payment-backend with the latest server.js.");
      }
      if (!response.ok) throw new Error(result?.error?.message || "Bank details could not be saved.");
      message.textContent = "Bank details saved. Verification is pending.";
      status.textContent = "pending";
      form.elements.accountNumber.value = "";
      form.elements.confirmAccountNumber.value = "";
      form.elements.accountNumber.placeholder = result.accountNumberMasked || "****";
      form.elements.confirmAccountNumber.placeholder = result.accountNumberMasked || "****";
      showToast("Bank details saved for verification.", "success");
    } catch (error) {
      message.textContent = error.message || "Bank details could not be saved.";
      showToast(error.message || "Bank details could not be saved.", "error");
    } finally {
      setButtonLoading(button, false);
    }
  });
}
