import { auth, db, isFirebaseConfigured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { escapeHtml, imageFallback, showToast } from "./utils.js";
import { initSpecializationSelection } from "./specialization-selection.js";

const maxProfilePhotoBytes = 5 * 1024 * 1024;
const maxCompressedPhotoBytes = 120000;
const maxVerificationFileBytes = 256000;

const editableDocuments = [
  { input: "profilePhoto", category: "profile_photo", profilePhoto: true },
  { input: "shopFront", category: "shop_front" },
  { input: "shopInterior", category: "shop_interior" },
  { input: "gstCertificate", category: "gst_certificate", multiple: true },
  { input: "udyamCertificate", category: "udyam_certificate", multiple: true },
  { input: "portfolioPhotos", category: "portfolio_photo", multiple: true },
  { input: "experienceCertificate", category: "experience_certificate", multiple: true },
  { input: "addressProof", category: "address_proof", multiple: true },
];

const fileCategoryLabels = {
  address_proof: "Address proof",
  experience_certificate: "Experience certificate",
  gst_certificate: "GST certificate",
  profile_photo: "Profile photo",
  portfolio_photo: "Previous stitching work",
  shop_front: "Shop front",
  shop_interior: "Shop interior",
  udyam_certificate: "Udyam certificate",
};

export function loadTailorVerificationProfile() {
  const container = document.querySelector("#verification-profile");
  const form = document.querySelector("#edit-tailor-profile");
  const editButtons = [...document.querySelectorAll("[data-edit-profile]")];
  const message = document.querySelector("[data-profile-form-message]");
  const preview = document.querySelector("[data-profile-photo-preview]");
  if (!container || !form || !editButtons.length || !message || !preview) return;
  if (!isFirebaseConfigured || !auth || !db) {
    container.innerHTML = `<div class="empty-state"><h2>Firebase is not connected</h2><p>Verification details cannot be loaded right now.</p></div>`;
    return;
  }

  let profileData = null;
  let previewObjectUrl = "";
  const specializationSelectorPromise = initSpecializationSelection({
    container: document.querySelector("#profile-specialization-options"),
    hiddenInput: form.elements.specializations,
    requestHref: "#custom-specialization-heading",
  });

  const releasePreviewObjectUrl = () => {
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = "";
  };

  const showProfile = () => {
    if (!profileData) return;
    form.hidden = true;
    container.hidden = false;
    form.reset();
    message.textContent = "";
    releasePreviewObjectUrl();
    preview.src = imageFallback(getProfilePhoto(profileData));
  };

  const openProfileEditor = async () => {
    if (!profileData) return;
    const personal = profileData.application.personalDetails || {};
    const identity = profileData.application.identityVerification || {};
    const business = profileData.application.businessDetails || {};
    const professional = profileData.application.professionalDetails || {};
    const address = profileData.application.addressDetails || {};
    const specializationSelector = await specializationSelectorPromise;
    const fields = {
      fullName: personal.fullName || profileData.user.fullName || "",
      email: personal.email || profileData.user.email || auth.currentUser?.email || "",
      phone: personal.phone || profileData.tailor.phone || profileData.user.phone || "",
      shopName: business.shopName || profileData.tailor.shopName || "",
      description: business.description || profileData.tailor.description || "",
      services: formatTextList(business.services || profileData.tailor.services),
      pricing: business.pricing || profileData.tailor.pricing || "",
      experience: professional.experience ?? profileData.tailor.experience ?? "",
      businessAddress: address.businessAddress || profileData.tailor.address || profileData.user.address || "",
      city: address.city || profileData.tailor.city || profileData.user.city || "",
      district: address.district || "",
      state: address.state || profileData.tailor.state || profileData.user.state || "",
      pincode: address.pincode || profileData.tailor.pincode || profileData.user.pincode || "",
    };
    Object.entries(fields).forEach(([name, value]) => {
      form.elements.namedItem(name).value = value;
    });
    specializationSelector.setSelected({
      ids:
        professional.specializationIds ||
        profileData.tailor.specializationIds,
      names:
        professional.specializations ||
        profileData.tailor.specializations,
    });
    form.elements.aadhaarLastFour.value = identity.aadhaarLastFour || "";
    form.elements.identityConsent.checked = identity.consentGiven === true;
    form.elements.declaration.checked = false;
    renderEditableDocuments(form, profileData.files);
    editableDocuments.forEach(({ input }) => {
      form.elements[input].value = "";
    });
    message.textContent = "";
    preview.src = imageFallback(getProfilePhoto(profileData));
    container.hidden = true;
    form.hidden = false;
    form.elements.fullName.focus();
  };

  editButtons.forEach((button) => {
    button.addEventListener("click", openProfileEditor);
  });
  container.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("[data-edit-profile]")) {
      openProfileEditor();
    }
  });

  

  const cancelButton = form.querySelector("[data-cancel-profile]");
  if (cancelButton) cancelButton.addEventListener("click", showProfile);
  form.elements.profilePhoto.addEventListener("change", () => {
    const file = form.elements.profilePhoto.files[0];
    releasePreviewObjectUrl();
    if (!file) {
      preview.src = imageFallback(getProfilePhoto(profileData));
      return;
    }
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > maxProfilePhotoBytes) {
      message.textContent = "Choose a JPEG, PNG or WebP image smaller than 5 MB.";
      form.elements.profilePhoto.value = "";
      preview.src = imageFallback(getProfilePhoto(profileData));
      return;
    }
    previewObjectUrl = URL.createObjectURL(file);
    preview.src = previewObjectUrl;
    message.textContent = "";
  });
  form.addEventListener("change", (event) => {
    const target = event.target;
    if (
      target instanceof HTMLInputElement &&
      target.dataset.removeFileCategory === "profile_photo"
    ) {
      releasePreviewObjectUrl();
      preview.src = imageFallback(target.checked ? "" : getProfilePhoto(profileData));
    }
  });
  form.elements.aadhaarLastFour.addEventListener("input", () => {
    form.elements.aadhaarLastFour.value = form.elements.aadhaarLastFour.value
      .replace(/\D/g, "")
      .slice(-4);
  });

  form.elements.phone.addEventListener("input", () => {
    form.elements.phone.setCustomValidity("");
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const phone = form.elements.phone.value.trim().replace(/[\s()-]/g, "");
    const phoneDigits = phone.startsWith("+91") ? phone.slice(3) : phone;
    form.elements.phone.setCustomValidity(
      /^[6-9]\d{9}$/.test(phoneDigits) ? "" : "Enter a valid 10-digit Indian mobile number, optionally starting with +91.",
    );
    if (!form.reportValidity()) return;

    const saveButton = form.querySelector("[data-save-profile]");
    const formControls = form.querySelectorAll("input, textarea, select, button");
    form.setAttribute("aria-busy", "true");
    formControls.forEach((control) => {
      control.disabled = true;
    });
    saveButton.innerHTML = `<i data-lucide="loader-circle"></i> Saving changes`;
    if (window.lucide) window.lucide.createIcons();
    message.textContent = "";

    try {
      const currentUser = auth.currentUser;
      if (!currentUser || currentUser.uid !== profileData?.uid) {
        throw new Error("Your session has changed. Sign in again before editing this profile.");
      }

      const userRef = doc(db, "users", currentUser.uid);
      const tailorRef = doc(db, "tailors", currentUser.uid);
      const applicationRef = doc(db, "tailorVerifications", currentUser.uid);
      const filesRef = collection(db, "tailorVerifications", currentUser.uid, "files");
      const [userSnapshot, tailorSnapshot, applicationSnapshot, filesSnapshot] = await Promise.all([
        getDoc(userRef),
        getDoc(tailorRef),
        getDoc(applicationRef),
        getDocs(filesRef),
      ]);
      if (!userSnapshot.exists() || userSnapshot.data().role !== "tailor") {
        throw new Error("Only the authenticated tailor can edit this profile.");
      }
      if (!tailorSnapshot.exists() || tailorSnapshot.data().ownerId !== currentUser.uid) {
        throw new Error("Your tailor profile could not be found.");
      }
      if (!applicationSnapshot.exists() || applicationSnapshot.data().ownerId !== currentUser.uid) {
        throw new Error("Your verification profile could not be found, so changes were not saved.");
      }

      const userData = userSnapshot.data();
      const tailorData = tailorSnapshot.data();
      const applicationData = applicationSnapshot.data();
      const fileData = filesSnapshot.docs.map((fileDoc) => ({
        id: fileDoc.id,
        ...fileDoc.data(),
      }));
      const applicationStatus = applicationData.verificationStatus;
      const expectedStatus = applicationStatus === "pending"
        ? userData.approvalStatus === undefined || userData.approvalStatus === "pending"
        : applicationStatus;
      if (
        !["pending", "approved", "rejected"].includes(applicationStatus) ||
        !expectedStatus ||
        tailorData.verificationStatus !== applicationStatus ||
        (applicationStatus !== "pending" && userData.approvalStatus !== applicationStatus)
      ) {
        throw new Error("The verification status changed or is inconsistent. Refresh the page before editing.");
      }

      const fullName = form.elements.fullName.value.trim();
      const shopName = form.elements.shopName.value.trim();
      const phoneValue = form.elements.phone.value.trim();
      const email = form.elements.email.value.trim();
      const aadhaarLastFour = form.elements.aadhaarLastFour.value.trim();
      const experience = Number(form.elements.experience.value);
      const specializationSelector = await specializationSelectorPromise;
      const specializationIds = specializationSelector.getSelectedIds();
      const specializations = specializationSelector.getSelectedSpecializations();
      if (!specializations.length) {
        throw new Error("Select at least one approved specialization.");
      }
      const specializationsText = specializations.join(", ");
      const businessAddress = form.elements.businessAddress.value.trim();
      const city = form.elements.city.value.trim();
      const district = form.elements.district.value.trim();
      const state = form.elements.state.value.trim();
      const pincode = form.elements.pincode.value.trim();
      const description = form.elements.description.value.trim();
      const services = form.elements.services.value
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter(Boolean);
      const pricing = form.elements.pricing.value.trim();
      if (!form.elements.identityConsent.checked) {
        throw new Error("Identity verification consent is required.");
      }
      if (form.elements.addressProof.files.length) {
        const addressProofName = form.elements.addressProof.files[0].name;
        if (/aadhaar/i.test(addressProofName)) {
          throw new Error("Do not upload an Aadhaar document as address proof.");
        }
      }

      const deletedFileIds = new Set();
      const addedFiles = [];
      let profileImageUrl = userData.profileImageUrl || tailorData.profileImageUrl || "";
      let profilePhotoChanged = false;
      for (const definition of editableDocuments) {
        const existingFiles = fileData.filter((file) => file.category === definition.category);
        const selectedFiles = Array.from(form.elements[definition.input].files);
        const replacePortfolio = definition.category === "portfolio_photo" &&
          form.elements.replacePortfolio.checked;
        const replaceExisting = definition.profilePhoto ||
          definition.category === "shop_front" ||
          definition.category === "shop_interior" ||
          replacePortfolio;
        const removeFileCheckboxes = [...form.querySelectorAll("[data-remove-file-id]:checked")]
          .filter((checkbox) => checkbox.dataset.removeFileCategory === definition.category);
        removeFileCheckboxes.forEach((checkbox) => deletedFileIds.add(checkbox.dataset.removeFileId));
        if (replaceExisting && selectedFiles.length) {
          existingFiles.forEach((file) => deletedFileIds.add(file.id));
        }
        const retainedFiles = existingFiles.filter((file) => !deletedFileIds.has(file.id));
        const maxPortfolioOrder = retainedFiles.reduce(
          (maximum, file) => Math.max(maximum, Number(file.portfolioOrder) || 0),
          0,
        );

        if (!definition.multiple && selectedFiles.length > 1) {
          throw new Error(`Choose only one file for ${fileCategoryLabels[definition.category]}.`);
        }
        if (definition.category === "shop_front" || definition.category === "shop_interior") {
          if (!retainedFiles.length && !selectedFiles.length) {
            throw new Error(`Upload a ${definition.category === "shop_front" ? "shop front" : "shop interior"} photo before saving.`);
          }
        }
        if (definition.category === "portfolio_photo") {
          const portfolioCount = retainedFiles.length + selectedFiles.length;
          if (portfolioCount < 3 || portfolioCount > 5) {
            throw new Error("Keep between 3 and 5 stitching work photos after adding or removing files.");
          }
          if (replacePortfolio && (selectedFiles.length < 3 || selectedFiles.length > 5)) {
            throw new Error("Select 3 to 5 stitching work photos to replace your portfolio.");
          }
        }
        if (definition.profilePhoto && (removeFileCheckboxes.length || selectedFiles.length)) {
          profilePhotoChanged = true;
          if (!selectedFiles.length) {
            profileImageUrl = retainedFiles.find((file) => file.contentType?.startsWith("image/"))?.dataUrl || "";
          }
        }
        for (const [index, file] of selectedFiles.entries()) {
          if (definition.profilePhoto && (
            !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
            file.size > maxProfilePhotoBytes
          )) {
            throw new Error("Choose a JPEG, PNG or WebP profile photo up to 5 MB.");
          }
          const processed = definition.profilePhoto
            ? await compressProfilePhoto(file)
            : await processVerificationFile(file);
          if (processed.dataUrl.length > 350000 || processed.sizeBytes > maxVerificationFileBytes) {
            throw new Error(`${file.name} is too large after processing. Choose a smaller file.`);
          }
          if (definition.profilePhoto) profileImageUrl = processed.dataUrl;
          addedFiles.push({
            id: doc(filesRef).id,
            ownerId: currentUser.uid,
            category: definition.category,
            fileName: file.name,
            contentType: processed.contentType,
            dataUrl: processed.dataUrl,
            sizeBytes: processed.sizeBytes,
            ...(definition.category === "portfolio_photo"
              ? { portfolioOrder: maxPortfolioOrder + index + 1 }
              : {}),
            createdAt: new Date(),
          });
        }
      }

      const previousPersonal = applicationData.personalDetails || {};
      const previousBusiness = applicationData.businessDetails || {};
      const previousProfessional = applicationData.professionalDetails || {};
      const previousAddress = applicationData.addressDetails || {};
      const personalDetails = {
        ...previousPersonal,
        fullName,
        phone: phoneValue,
        email,
      };
      if (profilePhotoChanged) {
        if (profileImageUrl) personalDetails.profileImageUrl = profileImageUrl;
        else delete personalDetails.profileImageUrl;
      }
      const identityVerification = {
        aadhaarLastFour,
        consentGiven: true,
        consentedAt: serverTimestamp(),
      };
      const businessDetails = {
        ...previousBusiness,
        shopName,
        description,
        services,
        pricing,
      };
      const professionalDetails = {
        ...previousProfessional,
        experience,
        specializationIds,
        specializations: specializationsText,
      };
      const addressDetails = {
        ...previousAddress,
        businessAddress,
        city,
        district,
        state,
        pincode,
      };

      const batch = writeBatch(db);
      const userUpdates = {
        fullName,
        phone: phoneValue,
        address: businessAddress,
        city,
        state,
        pincode,
        profileImageUrl,
        approvalStatus: "pending",
        updatedAt: serverTimestamp(),
      };
      const tailorUpdates = {
        shopName,
        phone: phoneValue,
        experience,
        specializationIds,
        specializations,
        address: businessAddress,
        city,
        district,
        state,
        pincode,
        description,
        services,
        pricing,
        profileImageUrl,
        verificationStatus: "pending",
        updatedAt: serverTimestamp(),
      };
      const applicationUpdates = {
        personalDetails,
        identityVerification,
        businessDetails,
        professionalDetails,
        addressDetails,
        verificationStatus: "pending",
        updatedAt: serverTimestamp(),
      };

      batch.update(userRef, userUpdates);
      batch.update(tailorRef, tailorUpdates);
      batch.update(applicationRef, applicationUpdates);
      deletedFileIds.forEach((fileId) => {
        batch.delete(doc(db, "tailorVerifications", currentUser.uid, "files", fileId));
      });
      addedFiles.forEach((file) => {
        const { id, ...fileDataToSave } = file;
        batch.set(doc(db, "tailorVerifications", currentUser.uid, "files", id), {
          ...fileDataToSave,
          createdAt: serverTimestamp(),
        });
      });
      await batch.commit();

      const updatedAt = new Date();
      profileData.user = { ...userData, ...userUpdates, updatedAt };
      profileData.tailor = { ...tailorData, ...tailorUpdates, updatedAt };
      profileData.application = {
        ...applicationData,
        personalDetails,
        identityVerification: {
          aadhaarLastFour,
          consentGiven: true,
          consentedAt: updatedAt,
        },
        businessDetails,
        professionalDetails,
        addressDetails,
        verificationStatus: "pending",
        updatedAt,
      };
      profileData.files = [
        ...fileData.filter((file) => !deletedFileIds.has(file.id)),
        ...addedFiles,
      ];
      releasePreviewObjectUrl();
      renderVerificationProfile(container, profileData);
      showProfile();
      showToast("Your profile and documents were saved and are pending admin review.", "success");
    } catch (error) {
      console.error("Could not save tailor profile:", error);
      message.textContent = error.message || "Your profile could not be saved. Check your connection and try again.";
    } finally {
      form.removeAttribute("aria-busy");
      formControls.forEach((control) => {
        control.disabled = false;
      });
      saveButton.innerHTML = `<i data-lucide="save"></i>Save Changes`;
      if (window.lucide) window.lucide.createIcons();
    }
  });

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      window.location.replace(window.sitePath("/login.html"));
      return;
    }

    try {
      const [userSnapshot, tailorSnapshot, applicationSnapshot, filesSnapshot] = await Promise.all([
        getDoc(doc(db, "users", user.uid)),
        getDoc(doc(db, "tailors", user.uid)),
        getDoc(doc(db, "tailorVerifications", user.uid)),
        getDocs(collection(db, "tailorVerifications", user.uid, "files")),
      ]);

      if (!userSnapshot.exists() || userSnapshot.data().role !== "tailor") {
        throw new Error("Tailor account details could not be found.");
      }

      const userData = userSnapshot.data();
      const tailor = tailorSnapshot.exists() ? tailorSnapshot.data() : {};
      const application = applicationSnapshot.exists() ? applicationSnapshot.data() : {};
      const files = filesSnapshot.docs.map((fileDoc) => ({
        id: fileDoc.id,
        ...fileDoc.data(),
      }));

      profileData = {
        uid: user.uid,
        application,
        files,
        tailor,
        user: userData,
      };
      renderVerificationProfile(container, profileData);
      editButtons.forEach((button) => {
        button.hidden = false;
      });
    } catch (error) {
      console.error("Could not load tailor verification profile:", error);
      container.innerHTML = `<div class="empty-state"><h2>Profile could not be loaded</h2><p>${escapeHtml(error.message || "Check your connection and try again.")}</p></div>`;
    }
  });
}

function renderVerificationProfile(container, profile) {
  const {
    application,
    files,
    tailor,
    user,
  } = profile;
  const personal = application.personalDetails || {};
  const business = application.businessDetails || {};
  const professional = application.professionalDetails || {};
  const address = application.addressDetails || {};
  const profilePhoto = files.find((file) => file.category === "profile_photo" && file.contentType?.startsWith("image/"));
  const shopName = business.shopName || tailor.shopName || "Boutique profile";
  const profileStatus = application.verificationStatus || tailor.verificationStatus || "Not submitted";
  const serviceItems = profileList(business.services || tailor.services);
  const specializationItems = profileList(professional.specializations || tailor.specializations);
  const portfolioFiles = files.filter((file) => file.category === "portfolio_photo");
  const interiorFiles = files.filter((file) => file.category === "shop_interior");
  const shopFrontFiles = files.filter((file) => file.category === "shop_front");
  const galleryCategories = new Set(["profile_photo", "portfolio_photo", "shop_interior", "shop_front"]);
  const verificationFiles = files.filter((file) => !galleryCategories.has(file.category));
  const statusFields = [
    ["Application status", application.verificationStatus || "Not submitted"],
    ["Tailor profile status", tailor.verificationStatus || "Not available"],
    ["Account approval status", user.approvalStatus || "Not submitted"],
    ["Submitted", formatDate(application.createdAt)],
    ["Last updated", formatDate(application.updatedAt)],
  ];

  container.innerHTML = `
    <div class="verification-profile-layout">
      <header class="tailor-profile-hero">
        <img class="tailor-profile-hero-photo" src="${escapeHtml(imageFallback(getProfilePhoto(profile, profilePhoto)))}" alt="${escapeHtml(shopName)} profile">
        <div class="tailor-profile-hero-copy">
          <span class="eyebrow">Boutique portfolio</span>
          <h2>${escapeHtml(shopName)}</h2>
          <p>${escapeHtml([address.city || tailor.city, address.state || tailor.state].filter(Boolean).join(", ") || "Location not provided")}</p>
          ${business.description || tailor.description ? `<p>${escapeHtml(business.description || tailor.description)}</p>` : ""}
          <span class="profile-verification-badge">${escapeHtml(profileStatus)}</span>
          <div class="profile-heading-actions">
            <button class="btn btn-primary" type="button" data-edit-profile>
              <i data-lucide="pencil"></i>Edit Profile
            </button>
          </div>
        </div>
      </header>

      <section class="profile-page-section">
        <div class="profile-section-heading">
          <div><span class="eyebrow">Account standing</span><h2>Verification status</h2></div>
        </div>
        <div class="profile-status-grid">${renderProfileRows(statusFields)}</div>
      </section>

      <div class="tailor-profile-detail-grid">
        ${renderProfileSection("Personal details", [
          ["Full legal name", personal.fullName || user.fullName],
          ["Mobile number", personal.phone || user.phone || tailor.phone],
          ["Email address", personal.email || user.email],
        ])}
        ${renderProfileSection("Business details", [
          ["Shop / business name", shopName],
          ["Years of experience", professional.experience ?? tailor.experience],
          ["Pricing", business.pricing || tailor.pricing],
        ])}
        ${renderProfileSection("Business address", [
          ["Address", address.businessAddress || tailor.address || user.address],
          ["City", address.city || tailor.city],
          ["District", address.district],
          ["State", address.state || tailor.state],
          ["PIN code", address.pincode || tailor.pincode],
        ])}
        ${renderProfileChipSection("Services offered", serviceItems, "No services have been listed yet.")}
        ${renderProfileChipSection("Specialisations", specializationItems, "No specialisations have been listed yet.")}
      </div>

      <div class="tailor-profile-detail-grid tailor-profile-gallery-grid">
        ${renderProfileGallery("Previous stitching work", portfolioFiles, "No portfolio photos have been uploaded yet.")}
        ${renderProfileGallery("Shop interior", interiorFiles, "No shop interior photo has been uploaded yet.")}
        ${renderProfileGallery("Shop front", shopFrontFiles, "No shop front photo has been uploaded yet.")}
      </div>

      <section class="profile-page-section">
        <div class="profile-section-heading">
          <div><span class="eyebrow">Account documents</span><h2>Verification documents</h2></div>
          <button class="btn btn-secondary" type="button" data-edit-profile>
            <i data-lucide="pencil"></i>Edit documents
          </button>
        </div>
        <div class="verification-file-grid">
          ${verificationFiles.length
            ? verificationFiles.map(renderFile).join("")
            : `<p class="profile-empty-note">No verification documents have been uploaded.</p>`}
        </div>
      </section>
    </div>
  `;
  if (window.lucide) window.lucide.createIcons();
}

function getProfilePhoto(profile, uploadedPhoto = null) {
  const personal = profile.application.personalDetails || {};
  const filePhoto = uploadedPhoto ||
    profile.files.find((file) => file.category === "profile_photo" && file.contentType?.startsWith("image/"));
  return personal.profileImageUrl ||
    profile.user.profileImageUrl ||
    profile.tailor.profileImageUrl ||
    filePhoto?.dataUrl ||
    "";
}

function renderEditableDocuments(form, files) {
  editableDocuments.forEach(({ category }) => {
    const categoryFiles = files.filter((file) => file.category === category);
    const list = form.querySelector(`[data-current-documents="${category}"]`);
    const removeControl = form.querySelector(`[data-remove-control="${category}"]`);
    const removeCheckbox = form.querySelector(`[data-remove-category="${category}"]`);
    const selection = form.querySelector(`[data-selected-files="${category}"]`);

    list.innerHTML = categoryFiles.length
      ? categoryFiles.map((file) => {
        const fileName = file.fileName || fileCategoryLabels[category];
        const preview = file.contentType?.startsWith("image/") && file.dataUrl
          ? `<img src="${escapeHtml(file.dataUrl)}" alt="${escapeHtml(fileName)}">`
          : file.contentType === "application/pdf" && file.dataUrl
            ? `<a href="${escapeHtml(file.dataUrl)}" target="_blank" rel="noopener">${escapeHtml(fileName)}</a>`
            : "";
        return `<div class="profile-document-item">
          ${preview}
          <span>${escapeHtml(fileName)}</span>
          <label class="profile-document-remove">
            <input type="checkbox" data-remove-file-id="${escapeHtml(file.id)}" data-remove-file-category="${category}">
            Remove
          </label>
        </div>`;
      }).join("")
      : `<small>No file uploaded.</small>`;
    if (removeControl) removeControl.hidden = !categoryFiles.length;
    if (removeCheckbox) removeCheckbox.checked = false;
    selection.textContent = "No replacement selected.";
  });
}

function formatTextList(value, separator = "\n") {
  if (Array.isArray(value)) return value.join(separator);
  return typeof value === "string" ? value : "";
}

async function compressProfilePhoto(file) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > maxProfilePhotoBytes) {
    throw new Error("Choose a JPEG, PNG or WebP image smaller than 5 MB.");
  }
  return compressImage(file, 512, maxCompressedPhotoBytes);
}

async function processVerificationFile(file) {
  if (file.type === "application/pdf") {
    if (file.size > maxVerificationFileBytes) {
      throw new Error(`${file.name} exceeds the 256 KB PDF limit.`);
    }
    return {
      dataUrl: await readBlobAsDataUrl(file),
      sizeBytes: file.size,
      contentType: "application/pdf",
    };
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error(`Unsupported file type: ${file.name}`);
  }
  return compressImage(file, 1000, maxVerificationFileBytes);
}

async function compressImage(file, maxDimension, maxBytes) {
  const sourceUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("The selected profile photo could not be opened."));
      image.src = sourceUrl;
    });

    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image processing is unavailable in this browser.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    for (const quality of [0.84, 0.74, 0.64, 0.54]) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= maxBytes) {
        return {
          dataUrl: await readBlobAsDataUrl(blob),
          sizeBytes: blob.size,
          contentType: "image/jpeg",
        };
      }
    }
    throw new Error(`${file.name} could not be compressed enough. Choose a smaller image.`);
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

function readBlobAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("The selected file could not be read."));
    reader.readAsDataURL(blob);
  });
}

function renderProfileSection(title, fields) {
  return `<section class="profile-page-section">
    <h2>${escapeHtml(title)}</h2>
    ${renderProfileRows(fields)}
  </section>`;
}

function renderProfileRows(fields) {
  const rows = fields.map(([label, value]) => `
    <div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value == null || value === "" ? "Not provided" : value)}</dd></div>
  `).join("");
  return `<dl class="profile-data-list">${rows}</dl>`;
}

function renderProfileChipSection(title, items, emptyMessage) {
  return `<section class="profile-page-section">
    <h2>${escapeHtml(title)}</h2>
    ${items.length
      ? `<ul class="profile-chip-list">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
      : `<p class="profile-empty-note">${escapeHtml(emptyMessage)}</p>`}
  </section>`;
}

function renderProfileGallery(title, files, emptyMessage) {
  const images = files.filter((file) => file.contentType?.startsWith("image/") && file.dataUrl);
  return `<section class="profile-page-section">
    <h2>${escapeHtml(title)}</h2>
    ${images.length
      ? `<div class="profile-gallery-grid">${images.map((file) => {
        const fileName = file.fileName || title;
        return `<figure class="profile-gallery-item">
          <img src="${escapeHtml(imageFallback(file.dataUrl))}" alt="${escapeHtml(fileName)}" loading="lazy">
          <figcaption>${escapeHtml(fileName)}</figcaption>
        </figure>`;
      }).join("")}</div>`
      : `<p class="profile-empty-note">${escapeHtml(emptyMessage)}</p>`}
  </section>`;
}

function profileList(value) {
  const entries = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,\n]/)
      : [];
  return entries.map((entry) => String(entry).trim()).filter(Boolean);
}

function renderFile(file) {
  const category = fileCategoryLabels[file.category] || file.category?.replaceAll("_", " ") || "Uploaded file";
  const fileName = file.fileName || category;
  let preview = `<p>Preview unavailable.</p>`;
  if (file.dataUrl && file.contentType?.startsWith("image/")) {
    preview = `<img src="${escapeHtml(file.dataUrl)}" alt="${escapeHtml(fileName)}" class="verification-file-image">`;
  } else if (file.dataUrl && file.contentType === "application/pdf") {
    preview = `<a href="${escapeHtml(file.dataUrl)}" target="_blank" rel="noopener">Open submitted PDF</a>`;
  }
  return `<article class="verification-file-card">
    <div class="verification-file-category">${escapeHtml(category)}</div>
    <p class="verification-file-name">${escapeHtml(fileName)}</p>
    <div class="verification-file-preview">${preview}</div>
  </article>`;
}

function formatDate(value) {
  if (!value) return "Not available";
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
