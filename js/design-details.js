import { db, isFirebaseConfigured } from "./firebase-config.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { escapeHtml, imageFallback } from "./utils.js";

const detailsContent = document.getElementById("designDetailsContent");
const designId = new URLSearchParams(window.location.search).get("designId") || "";

function showUnavailable(message) {
  detailsContent.setAttribute("aria-busy", "false");
  detailsContent.innerHTML = `
    <a class="design-details-back" href="/design-gallery.html">
      <span aria-hidden="true">←</span> Back to Design Gallery
    </a>
    <div class="empty-state design-details-error" role="alert">
      <h1>Design unavailable</h1>
      <p>${escapeHtml(message)}</p>
      <a class="btn btn-primary" href="/design-gallery.html">Browse all designs</a>
    </div>
  `;
}

async function loadDesignDetails() {
  if (!isFirebaseConfigured) {
    showUnavailable("Design details are temporarily unavailable because Firebase is not configured.");
    return;
  }
  if (!designId) {
    showUnavailable("No design was selected. Choose a design from the gallery.");
    return;
  }

  try {
    const designSnapshot = await getDoc(doc(db, "designs", designId));
    if (!designSnapshot.exists()) {
      throw new Error("This design could not be found.");
    }

    const design = designSnapshot.data();
    if (design.public !== true || !design.tailorId) {
      throw new Error("This design is no longer available.");
    }

    const tailorSnapshot = await getDoc(doc(db, "tailors", design.tailorId));
    if (!tailorSnapshot.exists() || tailorSnapshot.data().verificationStatus !== "approved") {
      throw new Error("The tailor for this design is unavailable.");
    }

    let imageUrl = design.imageDataUrl || design.imageUrl || "";
    if (!imageUrl) {
      const imageSnapshot = await getDoc(
        doc(db, "designImages", design.imageDocumentId || designId),
      );
      imageUrl = imageSnapshot.exists()
        ? imageSnapshot.data().imageDataUrl || ""
        : "";
    }
    const tailor = tailorSnapshot.data();
    const location = [tailor.city, tailor.state].filter(Boolean).join(", ");
    const parsedPrice = Number(design.startingPrice || 0);
    const price = Number.isFinite(parsedPrice) ? parsedPrice : 0;
    const bookingUrl = `/customer/booking.html?designId=${encodeURIComponent(designId)}&tailorId=${encodeURIComponent(design.tailorId)}`;

    document.title = `${design.title || "Design"} — StitchHub`;
    detailsContent.setAttribute("aria-busy", "false");
    detailsContent.innerHTML = `
      <a class="design-details-back" href="/design-gallery.html">
        <span aria-hidden="true">←</span> Back to Design Gallery
      </a>
      <div class="design-details-layout">
        <div class="design-details-image">
          ${
            imageUrl
              ? `<img data-design-image src="${escapeHtml(imageUrl)}" alt="${escapeHtml(design.title || "Selected design")}" loading="eager">`
              : '<div class="design-details-placeholder">Design image unavailable</div>'
          }
        </div>
        <article class="design-details-copy">
          <span class="eyebrow">Selected design</span>
          <h1>${escapeHtml(design.title || "Untitled design")}</h1>
          <div class="design-details-meta">
            <span><strong>Category</strong>${escapeHtml(design.category || "Not specified")}</span>
            <span><strong>Garment type</strong>${escapeHtml(design.dressType || "Not specified")}</span>
          </div>
          <p class="design-details-description">${escapeHtml(design.description || "No description provided.")}</p>
          <p class="design-details-price">
            ${price > 0 ? `Starting at ₹${price.toLocaleString("en-IN")}` : "Contact tailor for price"}
          </p>
          <div class="design-details-tailor">
            <img src="${escapeHtml(imageFallback(tailor.profileImageUrl || ""))}" alt="${escapeHtml(tailor.shopName || "Tailor")}">
            <div>
              <span class="badge">Verified tailor</span>
              <h2>${escapeHtml(tailor.shopName || "Approved tailor")}</h2>
              <p>${escapeHtml(location || "Location not provided")}</p>
            </div>
          </div>
          <a class="btn btn-primary design-details-action" href="${bookingUrl}">
            Stitch This Design / Book Tailor
          </a>
        </article>
      </div>
    `;

    const designImage = detailsContent.querySelector("[data-design-image]");
    designImage?.addEventListener("error", () => {
      const placeholder = document.createElement("div");
      placeholder.className = "design-details-placeholder";
      placeholder.textContent = "Design image unavailable";
      designImage.replaceWith(placeholder);
    }, { once: true });
    if (window.lucide) window.lucide.createIcons();
  } catch (error) {
    console.error("Design details loading error:", error);
    showUnavailable(error.message || "This design could not be loaded.");
  }
}

loadDesignDetails();
