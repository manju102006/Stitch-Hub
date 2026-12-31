import { app, db } from "./firebase-config.js";

import {
  getAuth,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

import {
  doc,
  getDoc,
  getDocFromServer,
  addDoc,
  collection,
  serverTimestamp,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { initSpecializationSelection } from "./specialization-selection.js";

const auth = getAuth(app);

const form = document.getElementById("verificationForm");
const panels = [...document.querySelectorAll(".step-panel")];
const indicators = [...document.querySelectorAll("[data-step-indicator]")];

const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const submitBtn = document.getElementById("submitBtn");
const message = document.getElementById("formMessage");
const stepProgress = document.getElementById("step-progress");
const stepProgressFill = document.getElementById("step-progress-fill");
const stepProgressLabel = document.getElementById("step-progress-label");
const stepProgressPercent = document.getElementById("step-progress-percent");

const portfolioInput = form.elements.portfolioPhotos;
const portfolioBox = portfolioInput.closest(".upload-box");
const portfolioInfo = portfolioBox.querySelector(".file-info");
const portfolioPreview = portfolioBox.querySelector(".preview-list");
const aadhaarLastFourInput = form.elements.aadhaarLastFour;
const specializationSelectorPromise = initSpecializationSelection({
  container: document.querySelector("#verification-specialization-options"),
  hiddenInput: form.elements.specializations,
  requestHref: window.sitePath("/tailor/profile.html#custom-specialization-heading"),
});

// Store selected portfolio files separately.
// This prevents a new file selection from replacing previous selections.
let selectedPortfolioFiles = [];

let currentStep = 0;
let currentUser = null;
let submitting = false;
let specializationSelector = null;

// The portfolio input is validated manually because we reset it
// after each selection to allow adding more files.
portfolioInput.required = false;

aadhaarLastFourInput.addEventListener("input", () => {
  aadhaarLastFourInput.value = aadhaarLastFourInput.value
    .replace(/\D/g, "")
    .slice(-4);
});

aadhaarLastFourInput.addEventListener("paste", (event) => {
  const pastedDigits = event.clipboardData?.getData("text").replace(/\D/g, "");
  if (!pastedDigits || pastedDigits.length <= 4) return;

  event.preventDefault();
  aadhaarLastFourInput.value = pastedDigits.slice(-4);
});

// --------------------------------------------------
// STEP NAVIGATION
// --------------------------------------------------

function showStep(index) {
  currentStep = index;

  panels.forEach((panel, i) => {
    panel.classList.toggle("active", i === index);
  });

  indicators.forEach((step, i) => {
    step.classList.toggle("active", i === index);
    step.classList.toggle("completed", i < index);
    step.setAttribute("aria-current", i === index ? "step" : "false");
  });

  const completion = Math.round(((index + 1) / panels.length) * 100);
  const progressText = `Step ${index + 1} of ${panels.length}, ${completion}% complete`;
  stepProgress.setAttribute("aria-valuenow", completion);
  stepProgress.setAttribute("aria-valuetext", progressText);
  stepProgressFill.style.width = `${completion}%`;
  stepProgressLabel.textContent = `Step ${index + 1} of ${panels.length}`;
  stepProgressPercent.textContent = `${completion}% complete`;

  prevBtn.hidden = index === 0;
  nextBtn.hidden = index === 3;
  submitBtn.hidden = index !== 3;

  if (window.lucide) {
    window.lucide.createIcons();
  }

  window.scrollTo({ top: 0, behavior: "smooth" });
}

// --------------------------------------------------
// PORTFOLIO PHOTO PREVIEW AND SELECTION
// --------------------------------------------------

function renderPortfolioPreviews() {
  // Remove old preview URLs to prevent memory leaks.
  portfolioPreview.querySelectorAll("img").forEach((img) => {
    if (img.dataset.previewUrl) {
      URL.revokeObjectURL(img.dataset.previewUrl);
    }
  });

  portfolioPreview.innerHTML = "";

  selectedPortfolioFiles.forEach((file, index) => {
    const container = document.createElement("div");

    container.style.display = "inline-flex";
    container.style.flexDirection = "column";
    container.style.alignItems = "center";
    container.style.gap = "6px";
    container.style.margin = "8px";
    container.style.padding = "8px";
    container.style.border = "1px solid #dedee5";
    container.style.borderRadius = "10px";
    container.style.background = "#fff";

    const img = document.createElement("img");

    const imageUrl = URL.createObjectURL(file);

    img.src = imageUrl;
    img.dataset.previewUrl = imageUrl;
    img.alt = `Stitching work photo ${index + 1}`;

    img.style.width = "110px";
    img.style.height = "110px";
    img.style.objectFit = "cover";
    img.style.borderRadius = "8px";

    const fileName = document.createElement("span");

    fileName.textContent = file.name;
    fileName.style.fontSize = "11px";
    fileName.style.maxWidth = "110px";
    fileName.style.overflowWrap = "anywhere";
    fileName.style.textAlign = "center";

    const removeButton = document.createElement("button");

    removeButton.type = "button";
    removeButton.textContent = "Remove";
    removeButton.style.padding = "5px 12px";
    removeButton.style.border = "0";
    removeButton.style.borderRadius = "20px";
    removeButton.style.background = "#ffe5e5";
    removeButton.style.color = "#b42318";
    removeButton.style.cursor = "pointer";

    removeButton.addEventListener("click", () => {
      selectedPortfolioFiles.splice(index, 1);
      renderPortfolioPreviews();
    });

    container.appendChild(img);
    container.appendChild(fileName);
    container.appendChild(removeButton);

    portfolioPreview.appendChild(container);
  });

  portfolioInfo.textContent = `${selectedPortfolioFiles.length} of 3–5 images selected`;

  if (selectedPortfolioFiles.length === 5) {
    portfolioInfo.textContent += " (Maximum reached)";
  }
}

portfolioInput.addEventListener("change", () => {
  const newFiles = Array.from(portfolioInput.files);

  for (const file of newFiles) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      alert(`${file.name} is not a supported image.`);
      continue;
    }

    // Prevent selecting the same file twice.
    const alreadySelected = selectedPortfolioFiles.some(
      (existing) =>
        existing.name === file.name &&
        existing.size === file.size &&
        existing.lastModified === file.lastModified,
    );

    if (alreadySelected) {
      continue;
    }

    if (selectedPortfolioFiles.length >= 5) {
      alert("You can select a maximum of 5 stitching work photos.");
      break;
    }

    selectedPortfolioFiles.push(file);
  }

  // Important: clear the input so another selection can be added.
  // Previously selected files remain in selectedPortfolioFiles.
  portfolioInput.value = "";

  renderPortfolioPreviews();
});

// --------------------------------------------------
// VALIDATE EACH STEP
// --------------------------------------------------

function validateStep(index) {
  const panel = panels[index];

  const fields = [...panel.querySelectorAll("input, select, textarea")];

  for (const field of fields) {
    if (field === portfolioInput) {
      continue;
    }

    if (index === 2) {
      if (
        !specializationSelector ||
        !specializationSelector.hasSelection()
      ) {
        alert("Select at least one approved specialization.");
        return false;
      }
    }

    if (!field.checkValidity()) {
      field.reportValidity();
      return false;
    }
  }

  // Step 3: validate portfolio photos.
  if (index === 2) {
    if (
      selectedPortfolioFiles.length < 3 ||
      selectedPortfolioFiles.length > 5
    ) {
      alert(
        `Please select 3 to 5 stitching work photos. Currently selected: ${selectedPortfolioFiles.length}.`,
      );

      return false;
    }
  }

  return true;
}

nextBtn.addEventListener("click", () => {
  if (!validateStep(currentStep)) {
    return;
  }

  showStep(currentStep + 1);
});

prevBtn.addEventListener("click", () => {
  showStep(currentStep - 1);
});

// --------------------------------------------------
// OTHER FILE SELECTION PREVIEWS
// --------------------------------------------------

document.querySelectorAll('input[type="file"]').forEach((input) => {
  // Portfolio photos have their own selection and preview logic.
  if (input.name === "portfolioPhotos") {
    return;
  }

  input.addEventListener("change", () => {
    const box = input.closest(".upload-box");
    const info = box.querySelector(".file-info");
    const preview = box.querySelector(".preview");
    const previewList = box.querySelector(".preview-list");

    const files = Array.from(input.files);

    if (info) {
      info.textContent = files.map((file) => file.name).join(", ");
    }

    if (preview) {
      if (preview.dataset.previewUrl) {
        URL.revokeObjectURL(preview.dataset.previewUrl);
        delete preview.dataset.previewUrl;
      }

      preview.hidden = true;
      preview.removeAttribute("src");
    }

    if (previewList) {
      previewList.innerHTML = "";
    }

    files.forEach((file) => {
      if (!file.type.startsWith("image/")) {
        return;
      }

      const url = URL.createObjectURL(file);

      const img = document.createElement("img");

      img.src = url;
      img.className = "preview";
      img.alt = "Selected document preview";
      img.dataset.previewUrl = url;

      if (previewList) {
        previewList.appendChild(img);
      } else if (preview) {
        preview.src = url;
        preview.dataset.previewUrl = url;
        preview.hidden = false;
      }
    });
  });
});

// --------------------------------------------------
// COMPRESS IMAGE TO JPEG BASE64
// --------------------------------------------------

async function compressImage(file) {
  const image = await createImageBitmap(file);

  const maxDimension = 1000;

  const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));

  const canvas = document.createElement("canvas");

  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);

  const ctx = canvas.getContext("2d");

  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  image.close();

  let quality = 0.65;
  let blob;

  do {
    blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", quality);
    });

    if (!blob) {
      throw new Error("Image compression failed.");
    }

    if (blob.size <= 256000) {
      break;
    }

    quality -= 0.1;
  } while (quality >= 0.25);

  if (blob.size > 256000) {
    throw new Error(
      `${file.name} is too large. Please select a smaller image.`,
    );
  }

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;

    reader.readAsDataURL(blob);
  });

  return {
    dataUrl,
    sizeBytes: blob.size,
    contentType: "image/jpeg",
  };
}

// --------------------------------------------------
// PROCESS IMAGE AND PDF WITHOUT FIREBASE STORAGE
// --------------------------------------------------

async function processFile(file) {
  if (file.type === "application/pdf") {
    if (file.size > 256000) {
      throw new Error(`${file.name} exceeds the 256 KB PDF limit.`);
    }

    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;

      reader.readAsDataURL(file);
    });

    return {
      dataUrl,
      sizeBytes: file.size,
      contentType: "application/pdf",
    };
  }

  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error(`Unsupported file type: ${file.name}`);
  }

  return compressImage(file);
}

// --------------------------------------------------
// AUTHENTICATED TAILOR CHECK
// --------------------------------------------------

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = window.sitePath("/login.html");
    return;
  }

  try {
    currentUser = user;
    specializationSelector = await specializationSelectorPromise;

    const userRef = doc(db, "users", user.uid);
    const userSnap = await getDoc(userRef);

    if (!userSnap.exists() || userSnap.data().role !== "tailor") {
      alert("Only registered tailor accounts can submit verification.");

      window.location.href = window.sitePath("/index.html");
      return;
    }

    const profile = userSnap.data();

    form.elements.fullName.value = profile.fullName || "";
    form.elements.phone.value = profile.phone || "";
    form.elements.email.value = user.email || profile.email || "";

    form.elements.email.readOnly = true;

    const profileName = document.querySelector("[data-profile-name]");

    if (profileName) {
      profileName.textContent = profile.fullName || "Tailor";
    }

    // Restore previously submitted details.
    const verificationRef = doc(db, "tailorVerifications", user.uid);
    const verificationSnap = await getDocFromServer(verificationRef);

    if (verificationSnap.exists()) {
      const data = verificationSnap.data();
      const identityVerification = data.identityVerification || {};
      aadhaarLastFourInput.value = identityVerification.aadhaarLastFour || "";
      form.elements.identityConsent.checked =
        identityVerification.consentGiven === true;

      if (data.verificationStatus === "approved") {
        message.textContent = "Your verification is already approved.";

        form
          .querySelectorAll("input, select, textarea, button")
          .forEach((element) => {
            element.disabled = true;
          });

        return;
      }

      const personal = data.personalDetails || {};
      const business = data.businessDetails || {};
      const professional = data.professionalDetails || {};
      const address = data.addressDetails || {};

      form.elements.fullName.value =
        personal.fullName || profile.fullName || "";

      form.elements.phone.value = personal.phone || profile.phone || "";

      form.elements.shopName.value = business.shopName || "";

      form.elements.experience.value = professional.experience ?? "";

      specializationSelector.setSelected({
        ids: professional.specializationIds,
        names: professional.specializations,
      });

      form.elements.businessAddress.value = address.businessAddress || "";

      form.elements.city.value = address.city || "";
      form.elements.district.value = address.district || "";
      form.elements.state.value = address.state || "";
      form.elements.pincode.value = address.pincode || "";

      message.textContent =
        "Previous details loaded. Please review and update your application.";
      return;
    }

    const tailorSnapshot = await getDoc(doc(db, "tailors", user.uid));
    const tailorData = tailorSnapshot.exists() ? tailorSnapshot.data() : {};
    specializationSelector.setSelected({
      ids: tailorData.specializationIds,
      names: tailorData.specializations,
    });
  } catch (error) {
    console.error("Authentication/profile loading error:", error);

    message.textContent =
      "Unable to load your profile. Please refresh the page.";
  }
});

// --------------------------------------------------
// FILE CATEGORY MAPPING
// --------------------------------------------------

function collectFiles() {
  return [
    ["profilePhoto", "profile_photo"],
    ["shopFront", "shop_front"],
    ["shopInterior", "shop_interior"],
    ["gstCertificate", "gst_certificate"],
    ["udyamCertificate", "udyam_certificate"],
    ["experienceCertificate", "experience_certificate"],
    ["addressProof", "address_proof"],
  ];
}

// --------------------------------------------------
// FINAL FORM SUBMISSION
// --------------------------------------------------

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  if (submitting) {
    return;
  }

  if (!validateStep(3)) {
    return;
  }

  if (!currentUser) {
    alert("Please log in again.");
    return;
  }

  submitting = true;

  submitBtn.disabled = true;
  submitBtn.textContent = "Submitting...";

  message.textContent = "Preparing your verification documents...";

  try {
    const uid = currentUser.uid;

    const userRef = doc(db, "users", uid);
    const tailorRef = doc(db, "tailors", uid);
    const existingRef = doc(db, "tailorVerifications", uid);
    const [userSnap, tailorSnap, existingSnap] = await Promise.all([
      getDocFromServer(userRef),
      getDocFromServer(tailorRef),
      getDocFromServer(existingRef),
    ]);

    const userData = userSnap.exists() ? userSnap.data() : null;
    const tailorData = tailorSnap.exists() ? tailorSnap.data() : null;
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const currentStatuses = {
      user: userData?.approvalStatus,
      tailor: tailorData?.verificationStatus,
      verification: existingData?.verificationStatus,
    };
    console.info("Preparing tailor verification submission.", {
      tailorUid: uid,
      documents: {
        user: { exists: userSnap.exists(), status: currentStatuses.user },
        tailor: { exists: tailorSnap.exists(), status: currentStatuses.tailor },
        verification: {
          exists: existingSnap.exists(),
          status: currentStatuses.verification,
        },
      },
    });

    if (!userSnap.exists()) {
      throw new Error("Your user profile is missing. Contact support before resubmitting.");
    }
    if (!tailorSnap.exists()) {
      throw new Error("Your tailor profile is missing. Contact support before resubmitting.");
    }

    if (
      userData.uid !== uid ||
      userData.role !== "tailor" ||
      tailorData.ownerId !== uid ||
      (existingData && existingData.ownerId !== uid)
    ) {
      throw new Error("Your profile ownership is inconsistent. Contact support before resubmitting.");
    }

    if (Object.values(currentStatuses).includes("approved")) {
      throw new Error("Your verification is already approved and cannot be resubmitted.");
    }

    const isNewApplication = !existingSnap.exists();
    const isPendingApplication =
      currentStatuses.tailor === "pending" &&
      currentStatuses.verification === "pending" &&
      (currentStatuses.user === undefined || currentStatuses.user === "pending");
    const isRejectedApplication =
      currentStatuses.tailor === "rejected" &&
      currentStatuses.user === "rejected" &&
      currentStatuses.verification === "rejected";
    const isFirstSubmission =
      isNewApplication &&
      currentStatuses.tailor === "pending" &&
      (currentStatuses.user === undefined || currentStatuses.user === "pending");

    if (!isFirstSubmission && !isPendingApplication && !isRejectedApplication) {
      throw new Error(
        `Invalid application status combination. Current statuses: user=${currentStatuses.user || "missing"}, tailor=${currentStatuses.tailor || "missing"}, verification=${currentStatuses.verification || "missing"}.`,
      );
    }

    // PERSONAL DETAILS
    const personalDetails = {
      fullName: form.elements.fullName.value.trim(),
      phone: form.elements.phone.value.trim(),
      email: form.elements.email.value.trim(),
    };

    const identityVerification = {
      aadhaarLastFour: aadhaarLastFourInput.value,
      consentGiven: form.elements.identityConsent.checked,
      consentedAt: serverTimestamp(),
    };

    // BUSINESS DETAILS
    const businessDetails = {
      shopName: form.elements.shopName.value.trim(),
    };

    // PROFESSIONAL DETAILS
    const specializationIds = form.elements.specializations.value
      .split(",")
      .filter(Boolean);
    const specializationNames = specializationSelector
      .getSelectedSpecializations();
    const professionalDetails = {
      experience: Number(form.elements.experience.value),
      specializationIds,
      specializations: specializationNames.join(", "),
    };

    // ADDRESS DETAILS
    const addressDetails = {
      businessAddress: form.elements.businessAddress.value.trim(),
      city: form.elements.city.value.trim(),
      district: form.elements.district.value.trim(),
      state: form.elements.state.value.trim(),
      pincode: form.elements.pincode.value.trim(),
    };

    const application = {
      ownerId: uid,
      personalDetails,
      identityVerification,
      businessDetails,
      professionalDetails,
      addressDetails,
      verificationStatus: "pending",
      updatedAt: serverTimestamp(),
    };

    const batch = writeBatch(db);
    batch.update(tailorRef, {
      specializationIds,
      specializations: specializationNames,
      verificationStatus: "pending",
      updatedAt: serverTimestamp(),
    });
    batch.update(userRef, {
      approvalStatus: "pending",
      updatedAt: serverTimestamp(),
    });
    if (existingSnap.exists()) {
      batch.update(existingRef, application);
    } else {
      batch.set(existingRef, {
        ...application,
        createdAt: serverTimestamp(),
      });
    }
    console.info("Verification batch commit started.", {
      collectionPath: "users/{uid}, tailors/{uid}, tailorVerifications/{uid}",
      uid,
      isNewApplication,
    });
    try {
      await batch.commit();
      console.info("Verification batch commit succeeded.", {
        collectionPath: "users/{uid}, tailors/{uid}, tailorVerifications/{uid}",
        uid,
      });
    } catch (error) {
      console.error("Verification batch commit failed.", {
        collectionPath: "users/{uid}, tailors/{uid}, tailorVerifications/{uid}",
        uid,
        code: error.code,
        message: error.message,
      });
      throw error;
    }

    // --------------------------------------------------
    // UPLOAD DOCUMENTS TO FIRESTORE
    // --------------------------------------------------

    message.textContent = "Uploading verification documents...";

    let totalFiles = 0;

    // Process normal document inputs.
    for (const [inputName, category] of collectFiles()) {
      const input = form.elements[inputName];

      for (const file of Array.from(input.files)) {
        message.textContent = `Processing ${file.name}...`;

        const processed = await processFile(file);

        if (processed.dataUrl.length > 350000) {
          throw new Error(`${file.name} is too large after processing.`);
        }

        const fileCollectionPath = `tailorVerifications/${uid}/files`;
        console.info("Verification document upload started.", {
          collectionPath: fileCollectionPath,
          uid,
          category,
          fileName: file.name,
        });
        try {
          await addDoc(collection(db, "tailorVerifications", uid, "files"), {
            ownerId: uid,
            category,
            fileName: file.name,
            contentType: processed.contentType,
            dataUrl: processed.dataUrl,
            sizeBytes: processed.sizeBytes,
            createdAt: serverTimestamp(),
          });
          console.info("Verification document upload succeeded.", {
            collectionPath: fileCollectionPath,
            uid,
            category,
            fileName: file.name,
          });
        } catch (error) {
          console.error("Verification document upload failed.", {
            collectionPath: fileCollectionPath,
            uid,
            category,
            fileName: file.name,
            code: error.code,
            message: error.message,
          });
          throw error;
        }

        totalFiles++;
      }
    }

    // Process ALL selected portfolio photos.
    for (let i = 0; i < selectedPortfolioFiles.length; i++) {
      const file = selectedPortfolioFiles[i];

      message.textContent = `Uploading stitching work photo ${i + 1} of ${selectedPortfolioFiles.length}...`;

      const processed = await processFile(file);

      if (processed.dataUrl.length > 350000) {
        throw new Error(`${file.name} is too large after processing.`);
      }

      const portfolioCollectionPath = `tailorVerifications/${uid}/files`;
      console.info("Portfolio photo upload started.", {
        collectionPath: portfolioCollectionPath,
        uid,
        category: "portfolio_photo",
        fileName: file.name,
      });
      try {
        await addDoc(collection(db, "tailorVerifications", uid, "files"), {
          ownerId: uid,
          category: "portfolio_photo",
          fileName: file.name,
          contentType: processed.contentType,
          dataUrl: processed.dataUrl,
          sizeBytes: processed.sizeBytes,
          portfolioOrder: i + 1,
          createdAt: serverTimestamp(),
        });
        console.info("Portfolio photo upload succeeded.", {
          collectionPath: portfolioCollectionPath,
          uid,
          category: "portfolio_photo",
          fileName: file.name,
        });
      } catch (error) {
        console.error("Portfolio photo upload failed.", {
          collectionPath: portfolioCollectionPath,
          uid,
          category: "portfolio_photo",
          fileName: file.name,
          code: error.code,
          message: error.message,
        });
        throw error;
      }

      totalFiles++;
    }

    message.textContent = `Successfully submitted! ${totalFiles} documents saved.`;

    alert("Your verification application has been submitted successfully!");

    window.location.href = window.sitePath("/tailor/dashboard.html");
  } catch (error) {
    console.error("Verification submission error:", error);

    const errorCode = error.code || "unknown";
    const userMessage = errorCode === "permission-denied"
      ? "Permission denied. Your application was not changed; verify that the latest Firestore rules are deployed."
      : errorCode === "unavailable" ||
          errorCode === "deadline-exceeded" ||
          errorCode === "network-request-failed"
        ? "Network error: Firestore is unavailable. Check your connection and try again."
        : error.message || "Submission failed.";
    message.textContent = userMessage;

    alert(userMessage);
  } finally {
    submitting = false;

    submitBtn.disabled = false;
    submitBtn.textContent = "Submit for Verification";
  }
});

// --------------------------------------------------
// INITIALIZE
// --------------------------------------------------

showStep(0);
