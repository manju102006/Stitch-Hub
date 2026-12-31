import { auth, db, isFirebaseConfigured } from "./firebase-config.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  onAuthStateChanged,
  signOut,
  updateProfile,
  GoogleAuthProvider,
  signInWithPopup
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { showToast, setButtonLoading, validateEmail, validateIndianPhone } from "./utils.js";
import { revokePushTokenForCurrentUser } from "./push-notifications.js";

let loginRouteTask = null;

async function readAccountDocument(collectionName, uid) {
  try {
    return await getDoc(doc(db, collectionName, uid));
  } catch (error) {
    const contextualError = new Error(error?.message || "Firestore account read failed.");
    contextualError.code = error?.code;
    contextualError.firestorePath = `${collectionName}/${uid}`;
    console.error(`Account document read failed at ${collectionName}/${uid}.`, {
      code: error?.code || "unknown",
    });
    throw contextualError;
  }
}

export function setupPasswordToggles(root = document) {
  root.querySelectorAll(".password-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.target);
      if (!input) return;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      button.innerHTML = `<i data-lucide="${show ? "eye-off" : "eye"}"></i>`;
      button.setAttribute("aria-label", show ? "Hide password" : "Show password");
      button.setAttribute("aria-pressed", String(show));
      if (window.lucide) window.lucide.createIcons();
    });
  });
}

export function setupLoginForm() {
  const form = document.querySelector("#login-form");
  if (!form) return;

  const handleUser = (user) => {
    if (!user || loginRouteTask) return;
    loginRouteTask = routeAuthenticatedUser(user)
      .catch((error) => {
        console.error(error);
        showToast(`Your account could not be loaded: ${authErrorMessage(error)}`, "error");
      })
      .finally(() => {
        loginRouteTask = null;
      });
  };

  setupGoogleAuthButton("google-login-button", async (user) => {
    handleUser(user);
    if (loginRouteTask) await loginRouteTask;
  });

  if (!auth || !db) return;

  if (isFirebaseConfigured) {
    onAuthStateChanged(auth, handleUser);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type='submit']");
    const email = form.elements.namedItem("email").value.trim();
    const password = form.elements.namedItem("password").value;
    if (!validateEmail(email)) {
      showToast("Enter a valid email address.", "error");
      return;
    }
    if (!isFirebaseConfigured) {
      showToast("Add your Firebase web configuration before login.", "error");
      return;
    }

    setButtonLoading(button, true, "Signing in");
    try {
      const credential = await signInWithEmailAndPassword(auth, email, password);
      handleUser(credential.user);
      if (loginRouteTask) await loginRouteTask;
    } catch (error) {
      showToast(authErrorMessage(error), "error");
    } finally {
      setButtonLoading(button, false);
    }
  });

  setupProfileCompletion();
  showLoginMessage();
}

async function routeAuthenticatedUser(user) {
  const tokenResult = await user.getIdTokenResult(true);
  const isAdmin =
    tokenResult.claims.admin === true && tokenResult.claims.role === "admin";
  const userSnapshot = await readAccountDocument("users", user.uid);
  if (!userSnapshot.exists()) {
    showProfileCompletion(isAdmin ? "admin" : "profile");
    return;
  }

  const profile = userSnapshot.data();
  if (isAdmin) {
    window.location.replace(window.sitePath("/admin/dashboard.html"));
    return;
  }
  if (profile.role === "admin") {
    showToast("This account is marked as admin but has no trusted admin authorization. Contact the administrator.", "error");
    return;
  }
  if (profile.accountStatus !== "active") {
    showToast("This account is not active. Contact StitchHub support.", "error");
    return;
  }
  if (profile.role === "customer") {
    const returnTo = new URLSearchParams(window.location.search).get(
      "returnTo",
    );

    if (returnTo && returnTo.startsWith("/customer/booking.html")) {
      window.location.replace(window.sitePath(returnTo));
    } else {
      window.location.replace(window.sitePath("/customer/dashboard.html"));
    }

    return;
  }
  if (profile.role !== "tailor") {
    showToast("Your account role is missing or invalid. Contact StitchHub support.", "error");
    return;
  }

  const tailorSnapshot = await readAccountDocument("tailors", user.uid);
  if (!tailorSnapshot.exists()) {
    showProfileCompletion("tailor");
    return;
  }

  const status = tailorSnapshot.data().verificationStatus;
  if (status === "pending") window.location.replace(window.sitePath("/tailor/verification.html"));
  else if (status === "approved") window.location.replace(window.sitePath("/tailor/dashboard.html"));
  else if (status === "rejected") {
    window.location.replace(window.sitePath("/tailor/verification.html"));
  } else if (profile.accountStatus === "suspended") {
    window.location.replace(window.sitePath("/tailor/status.html"));
  } else {
    showToast("Your tailor verification status is invalid. Contact StitchHub support.", "error");
  }
}

export function setupSignupForm() {
  const form = document.querySelector("#signup-form");
  if (!form) return;
  setupTailorFields(form);
  setupGoogleAuthButton("google-signup-button", async (user) => {
    const userSnapshot = await readAccountDocument("users", user.uid);
    const role = fieldValue(form, "role");
    const roleQuery = userSnapshot.exists()
      ? ""
      : `?googleRole=${encodeURIComponent(role)}`;
    window.location.replace(window.sitePath(`/login.html${roleQuery}`));
  }, {
    requireTerms: true,
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type='submit']");
    const fullName = fieldValue(form, "fullName").trim();
    const email = fieldValue(form, "email").trim();
    const phone = normalizeIndianPhone(fieldValue(form, "phone"));
    const password = fieldValue(form, "password");
    const role = fieldValue(form, "role");
    const terms = form.querySelector("input[type='checkbox']");
    if (terms && !terms.checked) return showToast("Agree to the Terms and Privacy Policy to continue.", "error");
    if (fullName.length < 2) return showToast("Enter your full name.", "error");
    if (!validateEmail(email)) return showToast("Enter a valid email address.", "error");
    if (!validateIndianPhone(phone)) return showToast("Enter a valid Indian mobile number.", "error");
    if (password.length < 8) return showToast("Password must be at least 8 characters.", "error");
    if (!["customer", "tailor"].includes(role)) return showToast("Choose customer or tailor to continue.", "error");
    if (!isFirebaseConfigured) return showToast("Add your Firebase web configuration before signup.", "error");
    if (role === "tailor" && !fieldValue(form, "shopName").trim()) {
      return showToast("Enter your business or shop name.", "error");
    }

    setButtonLoading(button, true, "Creating account");
    let accountCreated = false;
    try {
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      accountCreated = true;
      await updateProfile(credential.user, { displayName: fullName });

      const now = serverTimestamp();
      await setDoc(doc(db, "users", credential.user.uid), {
        uid: credential.user.uid,
        fullName,
        email,
        phone,
        role,
        address: fieldValue(form, "address").trim(),
        city: fieldValue(form, "city").trim(),
        state: fieldValue(form, "state").trim() || "Tamil Nadu",
        pincode: fieldValue(form, "pincode").trim(),
        profileImageUrl: "",
        accountStatus: "active",
        createdAt: now,
        updatedAt: now
      });

      if (role === "tailor") {
        await setDoc(doc(db, "tailors", credential.user.uid), {
          ownerId: credential.user.uid,
          shopName: fieldValue(form, "shopName").trim(),
          email,
          phone,
          experience: Number(fieldValue(form, "experience")) || 0,
          specializations: parseList(fieldValue(form, "specializations")),
          services: parseList(fieldValue(form, "services")),
          pricing: "",
          address:
            fieldValue(form, "businessAddress").trim() ||
            fieldValue(form, "address").trim(),
          city:
            fieldValue(form, "businessCity").trim() ||
            fieldValue(form, "city").trim(),
          state:
            fieldValue(form, "businessState").trim() ||
            fieldValue(form, "state").trim() ||
            "Tamil Nadu",
          pincode:
            fieldValue(form, "businessPincode").trim() ||
            fieldValue(form, "pincode").trim(),
          description: fieldValue(form, "description").trim(),
          portfolioImageUrls: [],
          verificationStatus: "pending",
          subscriptionPlan: "FREE",
          rating: 0,
          totalReviews: 0,
          createdAt: now,
          updatedAt: now,
        });
      }

      window.location.replace(window.sitePath(role === "tailor" ? "/tailor/verification.html" : "/customer/dashboard.html"));
    } catch (error) {
      const message = accountCreated
        ? `Your authentication account was created, but its Firestore profile could not be saved. Sign in again to complete your profile. ${authErrorMessage(error)}`
        : authErrorMessage(error);
      showToast(message, "error");
    } finally {
      setButtonLoading(button, false);
    }
  });
}

function setupTailorFields(form) {
  const roleInputs = form.querySelectorAll("input[name='role']");
  const tailorFields = form.querySelector("[data-tailor-fields]");
  const update = () => {
    const isTailor = fieldValue(form, "role") === "tailor";
    if (!tailorFields) return;
    tailorFields.hidden = !isTailor;
    tailorFields.querySelectorAll("[data-tailor-required]").forEach((input) => {
      input.required = isTailor;
    });
  };
  roleInputs.forEach((input) => input.addEventListener("change", update));
  update();
}

function setupGoogleAuthButton(buttonId, onSuccess, { requireTerms = false } = {}) {
  const button = document.getElementById(buttonId);
  if (!button) return;

  button.addEventListener("click", async () => {
    if (requireTerms) {
      const terms = document.querySelector("#signup-form input[type='checkbox']");
      if (!terms?.checked) {
        showToast("Agree to the Terms and Privacy Policy to continue.", "error");
        return;
      }
    }
    if (!isFirebaseConfigured || !auth || !db) {
      showToast("Add your Firebase web configuration before signing in with Google.", "error");
      return;
    }

    setButtonLoading(button, true, "Connecting to Google");
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const credential = await signInWithPopup(auth, provider);
      await onSuccess(credential.user);
    } catch (error) {
      showToast(authErrorMessage(error), "error");
    } finally {
      setButtonLoading(button, false);
    }
  });
}

function setupProfileCompletion() {
  const form = document.querySelector("#profile-completion-form");
  if (!form) return;
  const roleControl = form.elements.namedItem("role");
  roleControl?.addEventListener("change", () => updateCompletionFields(form));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const user = auth?.currentUser;
    const button = form.querySelector("[type='submit']");
    if (!user || !db) return showToast("Sign in again before completing your profile.", "error");
    const mode = form.dataset.mode;
    const role = mode === "tailor" ? "tailor" : fieldValue(form, "role");
    const fullName = fieldValue(form, "fullName").trim();
    const phone = normalizeIndianPhone(fieldValue(form, "phone"));
    if (!["customer", "tailor"].includes(role)) return showToast("Choose customer or tailor; admin access cannot be self-assigned.", "error");
    if (fullName.length < 2) return showToast("Enter your full name.", "error");
    if (!validateIndianPhone(phone)) return showToast("Enter a valid Indian mobile number.", "error");
    if (role === "tailor" && !fieldValue(form, "shopName").trim()) {
      return showToast("Enter your business or shop name.", "error");
    }

    setButtonLoading(button, true, "Saving profile");
    try {
      const existing = await readAccountDocument("users", user.uid);
      const tokenResult = await user.getIdTokenResult(true);
      if (tokenResult.claims.admin === true && tokenResult.claims.role === "admin") {
        showToast("Your trusted admin account is missing its user profile. Ask an administrator to restore it.", "error");
        return;
      }
      if (existing.exists() && existing.data().role === "admin") {
        showToast("This account requires trusted administrator authorization and cannot be completed here.", "error");
        return;
      }
      if (existing.exists() && existing.data().role !== role) {
        showToast("The saved account role does not match. Contact StitchHub support.", "error");
        return;
      }

      const now = serverTimestamp();
      if (!existing.exists()) {
        await setDoc(doc(db, "users", user.uid), {
          uid: user.uid,
          fullName,
          email: user.email || "",
          phone,
          role,
          address: fieldValue(form, "address").trim(),
          city: fieldValue(form, "city").trim(),
          state: fieldValue(form, "state").trim() || "Tamil Nadu",
          pincode: fieldValue(form, "pincode").trim(),
          profileImageUrl: "",
          accountStatus: "active",
          createdAt: now,
          updatedAt: now
        });
      }

      if (role === "tailor") {
        const tailorRef = doc(db, "tailors", user.uid);
        const tailorSnapshot = await readAccountDocument("tailors", user.uid);
        if (!tailorSnapshot.exists()) {
          await setDoc(tailorRef, {
            ownerId: user.uid,
            shopName: fieldValue(form, "shopName").trim(),
            email: user.email || "",
            phone,
            experience: Number(fieldValue(form, "experience")) || 0,
            specializations: parseList(fieldValue(form, "specializations")),
            services: parseList(fieldValue(form, "services")),
            categoryMappings: [],
            specializationMappingStatus: "pending",
            address:
              fieldValue(form, "businessAddress").trim() ||
              fieldValue(form, "address").trim(),
            city:
              fieldValue(form, "businessCity").trim() ||
              fieldValue(form, "city").trim(),
            state:
              fieldValue(form, "businessState").trim() ||
              fieldValue(form, "state").trim() ||
              "Tamil Nadu",
            pincode:
              fieldValue(form, "businessPincode").trim() ||
              fieldValue(form, "pincode").trim(),
            description: fieldValue(form, "description").trim(),
            portfolioImageUrls: [],
            verificationStatus: "pending",
            subscriptionPlan: "FREE",
            rating: 0,
            totalReviews: 0,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      await routeAuthenticatedUser(user);
    } catch (error) {
      console.error(error);
      showToast(`Profile could not be saved: ${authErrorMessage(error)}`, "error");
    } finally {
      setButtonLoading(button, false);
    }
  });
}

function showProfileCompletion(mode) {
  const panel = document.querySelector("#profile-completion");
  const loginForm = document.querySelector("#login-form");
  const loginSwitch = document.querySelector(".auth-switch");
  const googleButton = document.querySelector("#google-login-button");
  const googleDivider = googleButton?.previousElementSibling;
  if (!panel) {
    showToast("Your account has no StitchHub profile. Contact support to complete setup.", "error");
    return;
  }
  panel.hidden = false;
  if (loginForm) loginForm.hidden = true;
  if (loginSwitch) loginSwitch.hidden = true;
  if (googleButton) googleButton.hidden = true;
  if (googleDivider) googleDivider.hidden = true;
  const form = panel.querySelector("#profile-completion-form");
  form.dataset.mode = mode;
  const message = panel.querySelector("[data-completion-message]");
  const roleInput = form.elements.namedItem("role");
  const nameInput = form.elements.namedItem("fullName");
  if (nameInput && !nameInput.value && auth?.currentUser?.displayName) {
    nameInput.value = auth.currentUser.displayName;
  }
  if (mode === "tailor") {
    message.textContent = "Your tailor account is missing its business record. Complete the details below to create a pending verification profile.";
    roleInput.value = "tailor";
    roleInput.disabled = true;
  } else if (mode === "admin") {
    message.textContent = "This account has trusted administrator authorization but its profile is missing. Ask an administrator to restore the profile; it cannot be self-created.";
    form.hidden = true;
    return;
  } else {
    message.textContent = "Your authentication account exists, but its StitchHub profile is missing. Choose customer or tailor to safely complete setup. Admin access cannot be selected.";
    roleInput.disabled = false;
    const requestedRole = new URLSearchParams(window.location.search).get("googleRole");
    if (["customer", "tailor"].includes(requestedRole)) {
      roleInput.value = requestedRole;
    }
  }
  updateCompletionFields(form);
}

function updateCompletionFields(form) {
  const role = form.dataset.mode === "tailor" ? "tailor" : fieldValue(form, "role");
  const tailorFields = form.querySelector("[data-tailor-fields]");
  if (tailorFields) {
    tailorFields.hidden = role !== "tailor";
    tailorFields.querySelectorAll("[data-tailor-required]").forEach((input) => {
      input.required = role === "tailor";
    });
  }
}

function showLoginMessage() {
  const message = new URLSearchParams(window.location.search).get("error");
  if (message === "admin-unauthorized") {
    showToast("Admin access requires a trusted Firebase custom claim.", "error");
  } else if (message === "portal-access") {
    showToast("We could not verify your account access. Check Firestore rules and try again.", "error");
  }
}

export function setupResetForm() {
  const form = document.querySelector("#reset-form");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type='submit']");
    const email = fieldValue(form, "email").trim();
    if (!validateEmail(email)) return showToast("Enter a valid email address.", "error");
    if (!isFirebaseConfigured) return showToast("Add your Firebase web configuration before password reset.", "error");
    setButtonLoading(button, true, "Sending link");
    try {
      await sendPasswordResetEmail(auth, email);
      showToast("Password reset link sent.", "success");
      form.reset();
    } catch (error) {
      showToast(authErrorMessage(error), "error");
    } finally {
      setButtonLoading(button, false);
    }
  });
}

export async function logout() {
  if (!isFirebaseConfigured) return;
  try {
    await revokePushTokenForCurrentUser();
  } catch (error) {
    console.warn("Browser push token cleanup failed during sign out:", error);
  }
  await signOut(auth);
  window.location.replace(window.sitePath("/login.html"));
}

function fieldValue(form, name) {
  const field = form.elements.namedItem(name);
  return field?.value || "";
}

function parseList(value) {
  if (!value) return [];

  return String(value)
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeIndianPhone(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  return digits;
}

function authErrorMessage(error) {
  if (["auth/permission-denied", "permission-denied"].includes(error.code)) {
    return error.firestorePath
      ? `Firestore denied access to ${error.firestorePath}. Confirm the signed-in UID matches the document ID and the deployed rules allow this read.`
      : "Firestore denied the request. Confirm the signed-in UID matches the requested document and the deployed rules allow this read.";
  }

  const messages = {
    "auth/email-already-in-use": "This email is already registered. Sign in to continue.",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/user-not-found": "No account exists with this email.",
    "auth/wrong-password": "Email or password is incorrect.",
    "auth/weak-password": "Password is too weak.",
    "auth/too-many-requests": "Too many attempts. Try again later.",
    "auth/popup-closed-by-user": "Google sign-in was cancelled.",
    "auth/cancelled-popup-request": "A Google sign-in request is already in progress.",
    "auth/popup-blocked": "Your browser blocked the sign-in popup. Allow popups and try again.",
    "auth/unauthorized-domain": "This site is not authorized for Google sign-in in Firebase Authentication settings.",
    "auth/operation-not-allowed": "Google sign-in is not enabled for this Firebase project."
  };
  return messages[error.code] || error.message || "Authentication failed.";
}
