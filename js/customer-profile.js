import { auth, db, isFirebaseConfigured } from "./firebase-config.js";
import { compressImageFile } from "./image-utils.js";
import { imageFallback, escapeHtml, showToast, setButtonLoading } from "./utils.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

let customerUser = null;
let savedProfile = null;
let selectedPhotoUrl = null;
let photoRemoved = false;
let photoProcessing = false;

export function loadCustomerProfile() {
  const status = document.querySelector("#customerProfileStatus");
  const editButton = document.querySelector("#editCustomerProfile");
  const form = document.querySelector("#customerProfileForm");
  if (!status || !editButton || !form) return;

  if (!isFirebaseConfigured || !auth || !db) {
    status.textContent = "Firebase is not configured. Your profile cannot be loaded.";
    return;
  }

  editButton.addEventListener("click", openProfileEditor);
  form.addEventListener("submit", saveCustomerProfile);
  document.querySelector("#cancelCustomerProfileEdit")?.addEventListener("click", closeProfileEditor);
  document.querySelector("#customerProfilePhotoInput")?.addEventListener("change", handlePhotoSelection);
  document.querySelector("#removeCustomerPhoto")?.addEventListener("click", removeProfilePhoto);

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      window.location.replace(window.sitePath("/login.html"));
      return;
    }

    customerUser = user;
    status.textContent = "Loading your profile...";
    try {
      const profileSnapshot = await getDoc(doc(db, "users", user.uid));
      if (!profileSnapshot.exists()) {
        throw new Error("Your customer profile could not be found.");
      }
      savedProfile = profileSnapshot.data();
      if (savedProfile.role !== "customer" || savedProfile.uid !== user.uid) {
        throw new Error("This account does not have a customer profile.");
      }
      renderCustomerProfile();
      editButton.disabled = false;
      status.hidden = true;
      await loadMeasurementProfiles(user.uid);
    } catch (error) {
      console.error("Could not load customer profile:", error);
      status.textContent = error.message || "Your profile could not be loaded. Please try again.";
      status.hidden = false;
      showToast(status.textContent, "error");
    }
  });
}

function renderCustomerProfile() {
  const profile = savedProfile;
  document.querySelector("#customerProfileView").hidden = false;
  document.querySelector("#customerProfilePhoto").src = imageFallback(profile.profileImageUrl);
  document.querySelector("#customerProfileName").textContent = profile.fullName || "Customer";
  document.querySelector("#customerProfileEmail").textContent = profile.email || customerUser.email || "";
  document.querySelectorAll("[data-profile-name]").forEach((element) => {
    element.textContent = profile.fullName || "Customer";
  });
  document.querySelectorAll("[data-profile-email]").forEach((element) => {
    element.textContent = profile.email || customerUser.email || "";
  });
  setProfileValue("#customerProfilePhone", profile.phone);
  setProfileValue("#customerProfileAddress", profile.address);
  setProfileValue("#customerProfileCity", profile.city);
  setProfileValue("#customerProfileState", profile.state);
  setProfileValue("#customerProfilePincode", profile.pincode);
  setProfileValue("#customerProfileCreated", formatDate(profile.createdAt));
  setProfileValue("#customerProfileRole", profile.role || "customer");
}

function setProfileValue(selector, value) {
  document.querySelector(selector).textContent = value || "Not provided";
}

function openProfileEditor() {
  if (!savedProfile) return;
  const form = document.querySelector("#customerProfileForm");
  form.elements.namedItem("fullName").value = savedProfile.fullName || "";
  form.elements.namedItem("email").value = savedProfile.email || customerUser.email || "";
  form.elements.namedItem("phone").value = savedProfile.phone || "";
  form.elements.namedItem("address").value = savedProfile.address || "";
  form.elements.namedItem("city").value = savedProfile.city || "";
  form.elements.namedItem("state").value = savedProfile.state || "";
  form.elements.namedItem("pincode").value = savedProfile.pincode || "";
  selectedPhotoUrl = null;
  photoRemoved = false;
  photoProcessing = false;
  document.querySelector("#customerProfilePhotoInput").value = "";
  document.querySelector("#customerProfilePhotoPreview").src = imageFallback(savedProfile.profileImageUrl);
  document.querySelector("#removeCustomerPhoto").hidden = !savedProfile.profileImageUrl;
  document.querySelector("#customerProfileFormMessage").textContent = "";
  form.hidden = false;
  document.querySelector("#customerProfileView").hidden = true;
  document.querySelector("#editCustomerProfile").hidden = true;
  form.scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeProfileEditor() {
  document.querySelector("#customerProfileForm").hidden = true;
  document.querySelector("#customerProfileView").hidden = false;
  document.querySelector("#editCustomerProfile").hidden = false;
  selectedPhotoUrl = null;
  photoRemoved = false;
  photoProcessing = false;
  document.querySelector("#customerProfileFormMessage").textContent = "";
}

async function handlePhotoSelection(event) {
  const input = event.currentTarget;
  const file = input.files?.[0];
  if (!file) return;
  const message = document.querySelector("#customerProfileFormMessage");
  photoRemoved = false;
  photoProcessing = true;
  message.textContent = "Preparing photo...";
  try {
    const processed = await compressImageFile(file, { maxBytes: 250 * 1024, maxDimension: 800 });
    selectedPhotoUrl = processed.dataUrl;
    photoRemoved = false;
    document.querySelector("#customerProfilePhotoPreview").src = processed.dataUrl;
    document.querySelector("#removeCustomerPhoto").hidden = false;
    message.textContent = "";
  } catch (error) {
    input.value = "";
    selectedPhotoUrl = null;
    photoRemoved = false;
    document.querySelector("#customerProfilePhotoPreview").src = imageFallback(savedProfile.profileImageUrl);
    document.querySelector("#removeCustomerPhoto").hidden = !savedProfile.profileImageUrl;
    message.textContent = error.message;
    showToast(error.message, "error");
  } finally {
    photoProcessing = false;
  }
}

function removeProfilePhoto() {
  selectedPhotoUrl = "";
  photoRemoved = true;
  document.querySelector("#customerProfilePhotoPreview").src = imageFallback("");
  document.querySelector("#customerProfilePhotoInput").value = "";
  document.querySelector("#removeCustomerPhoto").hidden = true;
}

async function saveCustomerProfile(event) {
  event.preventDefault();
  if (!customerUser || !savedProfile) return;
  if (photoProcessing) {
    showToast("Wait for the profile photo to finish processing.", "error");
    return;
  }
  const form = event.currentTarget;
  const submitButton = document.querySelector("#saveCustomerProfile");
  const message = document.querySelector("#customerProfileFormMessage");
  const fullName = form.elements.namedItem("fullName").value.trim();
  if (!fullName) {
    message.textContent = "Enter your full name.";
    return;
  }

  const changes = {
    fullName,
    phone: form.elements.namedItem("phone").value.trim(),
    address: form.elements.namedItem("address").value.trim(),
    city: form.elements.namedItem("city").value.trim(),
    state: form.elements.namedItem("state").value.trim(),
    pincode: form.elements.namedItem("pincode").value.trim(),
    updatedAt: serverTimestamp()
  };
  if (selectedPhotoUrl !== null || photoRemoved) {
    changes.profileImageUrl = selectedPhotoUrl ?? "";
  }

  setButtonLoading(submitButton, true, "Saving changes");
  form.setAttribute("aria-busy", "true");
  message.textContent = "";
  try {
    await updateDoc(doc(db, "users", customerUser.uid), changes);
    savedProfile = { ...savedProfile, ...changes, updatedAt: new Date() };
    renderCustomerProfile();
    closeProfileEditor();
    showToast("Profile updated successfully.", "success");
  } catch (error) {
    console.error("Could not save customer profile:", error);
    message.textContent = error.message || "Your profile could not be saved. Please try again.";
    showToast(message.textContent, "error");
  } finally {
    setButtonLoading(submitButton, false);
    form.removeAttribute("aria-busy");
  }
}

async function loadMeasurementProfiles(uid) {
  const container = document.querySelector("#customerMeasurementProfiles");
  try {
    const canonicalSnap = await getDocs(
      collection(db, "users", uid, "measurementProfiles"),
    );
    const byId = new Map();
    canonicalSnap.docs.forEach((measurementDoc) => {
      byId.set(measurementDoc.id, { id: measurementDoc.id, ...measurementDoc.data() });
    });
    // Include any legacy profiles not yet migrated
    try {
      const legacySnap = await getDocs(
        query(collection(db, "measurements"), where("customerId", "==", uid)),
      );
      legacySnap.docs.forEach((measurementDoc) => {
        if (!byId.has(measurementDoc.id)) {
          byId.set(measurementDoc.id, { id: measurementDoc.id, ...measurementDoc.data() });
        }
      });
    } catch {
      // Legacy collection check is optional.
    }
    const profiles = [...byId.values()]
      .sort((a, b) => timestampValue(b.updatedAt) - timestampValue(a.updatedAt));
    if (!profiles.length) {
      container.innerHTML = `<p class="customer-measurement-empty">No saved measurement profiles yet.</p>`;
      return;
    }
    container.innerHTML = profiles.map((profile) => `
      <article class="customer-measurement-summary">
        <h3>${escapeHtml(profile.profileName || profile.name || "Measurement profile")}</h3>
        <p>${escapeHtml(profile.dressType || profile.garment || "General")}</p>
        <dl>
          <div><dt>Unit</dt><dd>${(profile.measurementUnit || profile.unit) === "in" ? "Inches" : "Centimetres"}</dd></div>
          <div><dt>Verification</dt><dd>${escapeHtml(profile.verificationStatus || "unverified")}</dd></div>
        </dl>
      </article>
    `).join("");
  } catch (error) {
    console.error("Could not load measurement profiles:", error);
    container.innerHTML = `<p class="customer-measurement-empty customer-measurement-error">Saved measurements could not be loaded. <a href="/customer/measurements.html">Open measurement manager</a>.</p>`;
  }
}

function timestampValue(value) {
  if (value?.toDate) return value.toDate().getTime();
  const time = new Date(value || 0).getTime();
  return Number.isNaN(time) ? 0 : time;
}

function formatDate(value) {
  const time = timestampValue(value);
  return time ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(time)) : "Not available";
}
