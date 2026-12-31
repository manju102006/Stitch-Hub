import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { escapeHtml, showToast } from "./utils.js";

const gallery = document.getElementById("publicDesignGrid");
const status = document.getElementById("designGalleryStatus");

const params = new URLSearchParams(window.location.search);
const requestedDesignId = params.get("designId") || "";
let savedDesignIds = new Set();
let savedDesignsUnsubscribe = null;
let galleryAuthUnsubscribe = null;

function updateSaveDesignButtons() {
  gallery?.querySelectorAll("[data-save-design]").forEach((button) => {
    const saved = savedDesignIds.has(button.dataset.saveDesign);
    button.dataset.saved = String(saved);
    button.setAttribute("aria-pressed", String(saved));
    button.setAttribute(
      "aria-label",
      `${saved ? "Remove" : "Save"} ${button.dataset.designTitle || "design"} ${saved ? "from" : "to"} wishlist`,
    );
    button.title = saved ? "Remove from wishlist" : "Save to wishlist";
    button.textContent = saved ? "♥" : "♡";
  });
}

async function loadDesignGallery() {
  if (requestedDesignId) {
    window.location.replace(
      window.sitePath(`/design-details.html?designId=${encodeURIComponent(requestedDesignId)}`),
    );
    return;
  }

  if (!gallery || !status) {
    console.error("Design gallery elements not found.");
    return;
  }

  status.textContent = "Loading designs...";
  gallery.innerHTML = "";

  document.querySelector("#designGalleryFilters")?.removeAttribute("hidden");

  try {
    if (!db) {
      throw new Error("The design gallery is unavailable because Firebase is not configured.");
    }

    if (auth) {
      galleryAuthUnsubscribe = onAuthStateChanged(auth, (user) => {
        savedDesignsUnsubscribe?.();
        savedDesignsUnsubscribe = null;
        savedDesignIds = new Set();
        updateSaveDesignButtons();
        if (!user) return;
        savedDesignsUnsubscribe = onSnapshot(
          query(collection(db, "favourites"), where("customerId", "==", user.uid)),
          (snapshot) => {
            if (auth.currentUser?.uid !== user.uid) return;
            savedDesignIds = new Set(snapshot.docs.map((entry) => entry.data().designId));
            updateSaveDesignButtons();
          },
          (error) => {
            console.error("Wishlist status could not be loaded:", error);
            showToast("Wishlist status could not be loaded.", "error");
          },
        );
      });
      window.addEventListener("pagehide", () => {
        galleryAuthUnsubscribe?.();
        savedDesignsUnsubscribe?.();
      }, { once: true });
    }

    const designsQuery = query(
      collection(db, "designs"),
      where("public", "==", true),
    );

    const snapshot = await getDocs(designsQuery);

    let designs = snapshot.docs.map((item) => ({
      id: item.id,
      ...item.data(),
    }));

    // Sort newest designs first.
    designs.sort((a, b) => {
      const dateA = a.createdAt?.toMillis?.() || 0;
      const dateB = b.createdAt?.toMillis?.() || 0;
      return dateB - dateA;
    });

    // Filter by selected category.
    const selectedCategory = new URLSearchParams(window.location.search).get(
      "category",
    );

    
const categoryMap = {
  "blouse designs": ["blouse"],
  "chudithar & salwar": ["chudithar", "salwar suit"],
  "kurti designs": ["kurti"],
  "lehenga designs": ["lehenga"],
  "saree & blouse styling": ["saree", "blouse"],
  "bridal wear": ["bridal wear"],
  "western wear": ["western wear"],
  "kids wear": ["kids wear"],
  "men's wear": ["mens wear", "men's wear"],
  "traditional wear": ["traditional wear"],
};

if (selectedCategory) {
  const normalizedCategory = selectedCategory.trim().toLowerCase();

  const allowedCategories = categoryMap[normalizedCategory] || [
    normalizedCategory,
  ];

  designs = designs.filter((design) => {
    const savedCategory = String(design.category || "")
      .trim()
      .toLowerCase();

    return allowedCategories.includes(savedCategory);
  });
}

    if (designs.length === 0) {
      status.textContent = selectedCategory
        ? `No designs found in ${selectedCategory}.`
        : "No public designs available yet.";

      return;
    }

    const cards = await Promise.all(
      designs.map(async (design) => {
        let tailor = null;

        try {
          if (design.tailorId) {
            const tailorSnapshot = await getDoc(doc(db, "tailors", design.tailorId));

            if (
              tailorSnapshot.exists() &&
              tailorSnapshot.data().verificationStatus === "approved"
            ) {
              tailor = tailorSnapshot.data();
            }
          }
        } catch (tailorError) {
          console.error("Design uploader details could not be loaded:", tailorError);
        }

        if (!tailor) return null;

        let imageUrl = design.imageDataUrl || design.imageUrl || "";

        try {
          const imageId = design.imageDocumentId || design.id;

          if (!imageUrl) {
            const imageSnapshot = await getDoc(doc(db, "designImages", imageId));

            if (imageSnapshot.exists()) {
              imageUrl = imageSnapshot.data().imageDataUrl || "";
            }
          }
        } catch (imageError) {
          console.error("Design image loading error:", imageError);
        }

        const title = escapeHtml(design.title || "Untitled Design");

        const category = escapeHtml(design.category || "Fashion Design");

        const description = escapeHtml(
          design.description || "Custom stitching design",
        );

        const price = Number(design.startingPrice || 0);
        const numericPrice = Number.isFinite(price) ? price : 0;
        const tailorName = tailor.shopName || design.tailorName || "Approved tailor";
        const tailorLocation = [tailor.city, tailor.state]
          .filter(Boolean)
          .join(", ");
        const tailorSpecializations = Array.isArray(tailor.specializations)
          ? tailor.specializations.join(", ")
          : tailor.specializations || "";
        const bookingUrl =
          `/customer/booking.html?tailorId=${encodeURIComponent(design.tailorId)}&designId=${encodeURIComponent(design.id)}`;
        const detailsUrl = `/design-details.html?designId=${encodeURIComponent(design.id)}`;
        const canStitch = Boolean(design.tailorId);

        return `
          <article class="card design-card gallery-design-card"
            data-design-card="${escapeHtml(design.id)}"
            data-category="${escapeHtml(design.category || "")}"
            data-price="${numericPrice}"
            data-tailor-id="${escapeHtml(design.tailorId)}"
            data-tailor-name="${escapeHtml(tailorName)}"
            data-search="${escapeHtml(`${design.title || ""} ${tailorName} ${design.description || ""}`.toLowerCase())}">

            <button
              type="button"
              class="wishlist-heart"
              data-save-design="${escapeHtml(design.id)}"
              data-save-tailor="${escapeHtml(design.tailorId || "")}"
              data-design-title="${title}"
              data-saved="false"
              aria-label="Save ${title} to wishlist"
              aria-pressed="false"
              title="Save to wishlist"
            >♡</button>

            <a class="gallery-design-image-link" href="${detailsUrl}" aria-label="Explore ${title}">
              ${
                imageUrl
                  ? `<img src="${escapeHtml(imageUrl)}" alt="${title}" loading="lazy">`
                  : `<div class="gallery-image-placeholder"><span>No image available</span></div>`
              }
            </a>

            <div class="gallery-design-info">

              <span class="latest-design-category">
                ${category}
              </span>

              <h3>${title}</h3>

              <p>${description}</p>

              <p class="latest-design-price">
                ${
                  price > 0
                    ? `Starting at ₹${price.toLocaleString("en-IN")}`
                    : "Contact tailor for price"
                }
              </p>

              <div class="gallery-tailor-summary">
                <span>Uploaded by</span>
                <strong>${escapeHtml(tailorName)}</strong>
                <p>${escapeHtml(tailorLocation || "Location not provided")}</p>
                <p>${escapeHtml(tailor.description || tailorSpecializations || "Custom tailoring professional")}</p>
              </div>

              <a class="btn btn-secondary" href="${detailsUrl}">
                Explore design
              </a>

              ${canStitch
                ? `<button
                    type="button"
                    class="btn btn-primary"
                    data-stitch-design
                    data-design-id="${escapeHtml(design.id)}"
                    data-tailor-id="${escapeHtml(design.tailorId)}"
                  >
                    Stitch This Design
                  </button>
                  <div class="gallery-tailor-confirmation" data-tailor-confirmation hidden>
                    <strong>Confirm this uploading tailor</strong>
                    <p>${escapeHtml(tailorName)}</p>
                    <p>${escapeHtml(tailorLocation || "Location not provided")}</p>
                    <a
                      class="btn btn-secondary"
                      href="${bookingUrl}"
                      data-confirm-tailor
                    >
                      Confirm Tailor & Continue
                    </a>
                  </div>`
                : `<p>Stitching is currently unavailable for this design.</p>`}

            </div>
          </article>
        `;
      }),
    );

    const renderedCards = cards.filter(Boolean);
    gallery.innerHTML = renderedCards.join("");
    if (!renderedCards.length) {
      gallery.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><h3>No approved public designs found</h3><p>Designs from approved tailors will appear here.</p></div>`;
    }
    gallery.querySelectorAll(".gallery-design-image-link img").forEach((image) => {
      image.addEventListener("error", () => {
        const placeholder = document.createElement("div");
        placeholder.className = "gallery-image-placeholder";
        placeholder.textContent = "Design image unavailable";
        image.replaceWith(placeholder);
      }, { once: true });
    });

    status.textContent = `${renderedCards.length} design(s) available`;
    updateSaveDesignButtons();

    setupGalleryFilters(selectedCategory);
    gallery.addEventListener("click", (event) => {
      const button = event.target.closest("[data-stitch-design]");
      if (button) {
        gallery.querySelectorAll("[data-tailor-confirmation]").forEach((confirmation) => {
          confirmation.hidden = true;
        });
        const card = button.closest("[data-design-card]");
        const confirmation = card?.querySelector("[data-tailor-confirmation]");
        if (confirmation) {
          confirmation.hidden = false;
          confirmation.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      const saveButton = event.target.closest("[data-save-design]");
      if (saveButton) void saveDesignToWishlist(saveButton);
    });
  } catch (error) {
    console.error("Design gallery loading error:", error);

    status.textContent = "Unable to load designs. Please try again.";

    gallery.innerHTML = `
      <div class="empty-state">
        <h3>Something went wrong</h3>
        <p>${escapeHtml(error.message || "Please check your Firebase connection and permissions.")}</p>
        <button
          class="btn btn-primary"
          onclick="location.reload()"
        >
          Try Again
        </button>
      </div>
    `;
  }
}

function setupGalleryFilters(selectedCategory) {
  const filters = document.querySelector("#designGalleryFilters");
  if (!filters) return;
  const categorySelect = filters.querySelector("#galleryCategory");
  const tailorSelect = filters.querySelector("#galleryTailor");
  const cards = [...gallery.querySelectorAll("[data-design-card]")];
  const categories = [...new Set(cards.map((card) => card.dataset.category).filter(Boolean))].sort();
  const tailors = new Map(cards.map((card) => [card.dataset.tailorId, card.dataset.tailorName]));
  categorySelect.innerHTML = `<option value="">All categories</option>${categories.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("")}`;
  tailorSelect.innerHTML = `<option value="">All tailors</option>${[...tailors].map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("")}`;

  if (selectedCategory) {
    const categoryMap = {
      "blouse designs": ["blouse"],
      "chudithar & salwar": ["chudithar", "salwar suit"],
      "kurti designs": ["kurti"],
      "lehenga designs": ["lehenga"],
      "saree & blouse styling": ["saree", "blouse"],
      "bridal wear": ["bridal wear"],
      "western wear": ["western wear"],
      "kids wear": ["kids wear"],
      "men's wear": ["mens wear", "men's wear"],
      "traditional wear": ["traditional wear"],
    };
    const normalized = selectedCategory.trim().toLowerCase();
    const match = categories.find((category) =>
      (categoryMap[normalized] || [normalized]).includes(category.toLowerCase()));
    if (match) categorySelect.value = match;
  }

  const applyFilters = () => {
    const category = categorySelect.value.toLowerCase();
    const tailorId = tailorSelect.value;
    const minValue = filters.querySelector("#galleryMinPrice").value;
    const maxValue = filters.querySelector("#galleryMaxPrice").value;
    const min = minValue === "" ? 0 : Number(minValue);
    const max = maxValue === "" ? Number.POSITIVE_INFINITY : Number(maxValue);
    const search = filters.querySelector("#gallerySearch").value.trim().toLowerCase();
    let visible = 0;
    cards.forEach((card) => {
      const price = Number(card.dataset.price);
      const matches = (!category || card.dataset.category.toLowerCase() === category)
        && (!tailorId || card.dataset.tailorId === tailorId)
        && price >= min
        && price <= max
        && (!search || card.dataset.search.includes(search));
      card.hidden = !matches;
      if (matches) visible += 1;
    });
    status.textContent = `${visible} design(s) match your filters.`;
  };
  filters.addEventListener("input", applyFilters);
  filters.addEventListener("change", applyFilters);
  applyFilters();
}

async function saveDesignToWishlist(button) {
  const user = auth?.currentUser;
  if (!user) {
    window.location.href = window.sitePath(`/login.html?returnTo=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
    return;
  }
  if (button.disabled) return;
  button.disabled = true;
  try {
    const userSnapshot = await getDoc(doc(db, "users", user.uid));
    if (!userSnapshot.exists() || userSnapshot.data().role !== "customer") {
      throw new Error("Only customers can save designs to a wishlist.");
    }
    const designId = button.dataset.saveDesign;
    const ref = doc(db, "favourites", `${user.uid}_${designId}`);
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await deleteDoc(ref);
      savedDesignIds.delete(designId);
      showToast("Design removed from wishlist.", "success");
    } else {
      await setDoc(ref, {
        customerId: user.uid,
        designId,
        tailorId: button.dataset.saveTailor,
        createdAt: serverTimestamp(),
      });
      savedDesignIds.add(designId);
      showToast("Design added to your wishlist.", "success");
    }
    updateSaveDesignButtons();
  } catch (error) {
    console.error("Design could not be saved to wishlist:", error);
    showToast(error.message || "Design could not be saved.", "error");
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

loadDesignGallery();
