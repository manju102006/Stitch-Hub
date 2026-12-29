import { auth, db } from "./firebase-config.js";
import { compressImageFile } from "./image-utils.js";

import {
  collection,
  addDoc,
  getDocs,
  getDoc,
  doc,
  query,
  where,
  updateDoc,
  deleteDoc,
  setDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { escapeHtml, showToast, setButtonLoading } from "./utils.js";

let tailorUid = null;
let editingDesignId = null;
let currentDesigns = [];

export function initTailorDesigns() {
  const form = document.getElementById("tailorDesignForm");
  const list = document.getElementById("tailorDesignList");
  const imageInput = document.getElementById("designImage");
  const preview = document.getElementById("tailorDesignPreview");
  const cancelButton = document.querySelector("[data-design-cancel]");

  if (!form || !list) {
    console.error("Design form or design list not found.");
    return;
  }

  // Wait until the tailor is authenticated.
  document.addEventListener("portalready", async (event) => {
    tailorUid = event.detail?.uid || auth?.currentUser?.uid;

    if (!tailorUid) {
      list.textContent = "Please sign in again.";
      return;
    }

    await loadTailorDesigns();
  });

  // Preview selected image.
  imageInput?.addEventListener("change", () => {
    const file = imageInput.files?.[0];

    if (!file) return;

    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      showToast("Choose a JPG, PNG or WebP image.", "error");
      imageInput.value = "";
      preview.hidden = true;
      return;
    }

    if (file.size > 12 * 1024 * 1024) {
      showToast("Choose an image smaller than 12 MB.", "error");
      imageInput.value = "";
      return;
    }

    preview.src = URL.createObjectURL(file);
    preview.hidden = false;
  });

  form.addEventListener("submit", saveDesign);

  cancelButton?.addEventListener("click", resetForm);

  // Edit and delete buttons.
  list.addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit-design]");
    const deleteButton = event.target.closest("[data-delete-design]");

    if (editButton) {
      editDesign(editButton.dataset.editDesign);
    }

    if (deleteButton) {
      deleteDesign(deleteButton.dataset.deleteDesign);
    }
  });

  // SAVE DESIGN
  async function saveDesign(event) {
    event.preventDefault();

    if (!auth?.currentUser || auth.currentUser.uid !== tailorUid) {
      showToast("Please sign in again.", "error");
      return;
    }

    const formData = new FormData(form);
    const imageFile = imageInput?.files?.[0];

    if (!editingDesignId && !imageFile) {
      showToast("Please choose a design photograph.", "error");
      return;
    }

    const button = form.querySelector('[type="submit"]');
    setButtonLoading(button, true);

    try {
      const title = String(formData.get("title") || "").trim();
      const category = String(formData.get("category") || "").trim();
      const startingPrice = Number(formData.get("startingPrice") || 0);

      if (!title || !category) {
        throw new Error("Enter a design title and category.");
      }

      if (!Number.isFinite(startingPrice) || startingPrice < 0) {
        throw new Error("Enter a valid starting price.");
      }

      const designData = {
        title,
        category,
        dressType: String(formData.get("dressType") || "").trim(),
        fabricType: String(formData.get("fabricType") || "").trim(),
        colour: String(formData.get("colour") || "").trim(),
        description: String(formData.get("description") || "").trim(),
        startingPrice,
        public: formData.get("public") === "on",
        tailorId: tailorUid,
        updatedAt: serverTimestamp(),
      };

      let designId = editingDesignId;

      // Compress the selected image.
      let compressedImage = null;

      if (imageFile) {
        compressedImage = await compressImageFile(imageFile, {
          maxBytes: 250 * 1024,
          maxDimension: 1200,
        });
      }

      if (editingDesignId) {
        const designRef = doc(db, "designs", editingDesignId);
        const existing = await getDoc(designRef);

        if (!existing.exists() || existing.data().tailorId !== tailorUid) {
          throw new Error("You cannot edit this design.");
        }

        await updateDoc(designRef, designData);
      } else {
        designData.createdAt = serverTimestamp();

        const newDesign = await addDoc(collection(db, "designs"), designData);

        designId = newDesign.id;

        await updateDoc(newDesign, {
          imageDocumentId: designId,
        });
      }

      // Save the image in Firestore, not Firebase Storage.
      if (compressedImage) {
        const imageRef = doc(db, "designImages", designId);

        const imageData = {
          designId,
          tailorId: tailorUid,
          imageDataUrl: compressedImage.dataUrl,
          mimeType: compressedImage.mimeType,
          sizeBytes: compressedImage.bytes,
        };

        await setDoc(imageRef, imageData, { merge: true });
      }

      showToast(
        editingDesignId
          ? "Design updated successfully!"
          : "Design uploaded successfully!",
        "success",
      );

      resetForm();
      await loadTailorDesigns();
    } catch (error) {
      console.error("Design saving error:", error);
      showToast(error.message || "Unable to save design.", "error");
    } finally {
      setButtonLoading(button, false);
    }
  }

  // LOAD TAILOR DESIGNS
  async function loadTailorDesigns() {
    list.innerHTML = "<p>Loading your designs...</p>";

    try {
      const designsQuery = query(
        collection(db, "designs"),
        where("tailorId", "==", tailorUid),
      );

      const snapshot = await getDocs(designsQuery);

      currentDesigns = [];

      for (const designDoc of snapshot.docs) {
        const design = {
          id: designDoc.id,
          ...designDoc.data(),
        };

        const imageId = design.imageDocumentId || design.id;

        const imageSnapshot = await getDoc(doc(db, "designImages", imageId));

        design.imageDataUrl = imageSnapshot.exists()
          ? imageSnapshot.data().imageDataUrl
          : "";

        currentDesigns.push(design);
      }

      renderDesigns();
    } catch (error) {
      console.error("Loading designs error:", error);

      list.innerHTML = `
        <p>Unable to load designs.</p>
        <p>Please check your Firebase permissions.</p>
      `;
    }
  }

  // DISPLAY DESIGNS
  function renderDesigns() {
    if (!currentDesigns.length) {
      list.innerHTML = `
        <div class="empty-state">
          <h3>No designs uploaded yet</h3>
          <p>Add your first stitching design above.</p>
        </div>
      `;
      return;
    }

    list.innerHTML = currentDesigns
      .map(
        (design) => `
      <article class="tailor-design-card">

        ${
          design.imageDataUrl
            ? `<img
                 src="${design.imageDataUrl}"
                 alt="${escapeHtml(design.title)}"
                 class="tailor-design-card-image">`
            : `<div class="tailor-design-card-placeholder">
                 No image
               </div>`
        }

        <div class="tailor-design-card-content">

          <h3>${escapeHtml(design.title)}</h3>

          <p>${escapeHtml(design.category)}</p>

          <p>${escapeHtml(design.description || "")}</p>

          <p>
            Starting price:
            ₹${Number(design.startingPrice || 0).toLocaleString("en-IN")}
          </p>

          <span class="design-status">
            ${design.public ? "Published" : "Private"}
          </span>

          <div class="tailor-design-actions">

            <button
              type="button"
              class="btn btn-secondary"
              data-edit-design="${escapeHtml(design.id)}">
              Edit
            </button>

            <button
              type="button"
              class="btn btn-secondary"
              data-delete-design="${escapeHtml(design.id)}">
              Delete
            </button>

          </div>
        </div>
      </article>
    `,
      )
      .join("");
  }

  // EDIT DESIGN
  function editDesign(id) {
    const design = currentDesigns.find((item) => item.id === id);

    if (!design) return;

    editingDesignId = id;

    form.elements.title.value = design.title || "";
    form.elements.category.value = design.category || "";
    form.elements.dressType.value = design.dressType || "";
    form.elements.fabricType.value = design.fabricType || "";
    form.elements.colour.value = design.colour || "";
    form.elements.startingPrice.value = design.startingPrice || "";
    form.elements.description.value = design.description || "";
    form.elements.public.checked = design.public === true;

    if (design.imageDataUrl) {
      preview.src = design.imageDataUrl;
      preview.hidden = false;
    }

    form.querySelector('[type="submit"]').textContent = "Update Design";
    cancelButton.hidden = false;

    form.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  // DELETE DESIGN
  async function deleteDesign(id) {
    if (!confirm("Are you sure you want to delete this design?")) {
      return;
    }

    try {
      const designRef = doc(db, "designs", id);
      const imageRef = doc(db, "designImages", id);

      const designSnapshot = await getDoc(designRef);

      if (
        !designSnapshot.exists() ||
        designSnapshot.data().tailorId !== tailorUid
      ) {
        throw new Error("You cannot delete this design.");
      }

      const imageSnapshot = await getDoc(imageRef);

      if (imageSnapshot.exists()) {
        await deleteDoc(imageRef);
      }

      await deleteDoc(designRef);

      showToast("Design deleted successfully.", "success");

      await loadTailorDesigns();
    } catch (error) {
      console.error("Delete design error:", error);
      showToast(error.message || "Could not delete design.", "error");
    }
  }

  // RESET FORM
  function resetForm() {
    editingDesignId = null;

    form.reset();

    preview.hidden = true;
    preview.removeAttribute("src");

    form.querySelector('[type="submit"]').textContent = "Save Design";

    if (cancelButton) {
      cancelButton.hidden = true;
    }
  }
}
