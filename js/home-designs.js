import { db } from "./firebase-config.js";

import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { escapeHtml } from "./utils.js";

export async function loadHomeLatestDesigns() {
  const container = document.getElementById("home-latest-designs");

  if (!container) return;

  try {
    // Get designs that tailors have made public.
    const designsQuery = query(
      collection(db, "designs"),
      where("public", "==", true),
    );

    const snapshot = await getDocs(designsQuery);

    const designs = snapshot.docs
      .map((designDoc) => ({
        id: designDoc.id,
        ...designDoc.data(),
      }))
      .sort((a, b) => {
        const dateA = a.createdAt?.toMillis?.() || 0;
        const dateB = b.createdAt?.toMillis?.() || 0;
        return dateB - dateA;
      })
      .slice(0, 8);

    if (!designs.length) {
      container.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1">
          <h3>No designs uploaded yet</h3>
          <p>New public designs from our tailors will appear here.</p>
        </div>
      `;
      return;
    }

    const cards = await Promise.all(
      designs.map(async (design) => {
        if (!design.tailorId) return null;

        let tailor = null;
        try {
          const tailorSnapshot = await getDoc(doc(db, "tailors", design.tailorId));
          if (
            tailorSnapshot.exists() &&
            tailorSnapshot.data().verificationStatus === "approved"
          ) {
            tailor = tailorSnapshot.data();
          }
        } catch (tailorError) {
          console.error("Could not load uploading tailor:", tailorError);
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
          console.error("Could not load design image:", imageError);
        }

        const title = escapeHtml(design.title || "Untitled design");
        const category = escapeHtml(design.category || "Fashion design");
        const parsedPrice = Number(design.startingPrice || 0);
        const price = Number.isFinite(parsedPrice) ? parsedPrice : 0;
        const detailsUrl = `/design-details.html?designId=${encodeURIComponent(design.id)}`;

        return `
          <article class="card latest-design-card">
            <a class="latest-design-image-link" href="${detailsUrl}" aria-label="Explore ${title}">
              ${
                imageUrl
                  ? `<img src="${escapeHtml(imageUrl)}" alt="${title}" loading="lazy">`
                  : `<div class="latest-design-placeholder">No image available</div>`
              }
            </a>

            <div class="latest-design-info">
              <span class="latest-design-category">${category}</span>
              <h3>${title}</h3>
              ${
                price > 0
                  ? `<p class="latest-design-price">Starting at ₹${price.toLocaleString("en-IN")}</p>`
                  : `<p class="latest-design-price">Contact tailor for price</p>`
              }
              <a class="btn btn-primary" href="${detailsUrl}">
                Explore design
              </a>
            </div>
          </article>
        `;
      }),
    );

    const approvedCards = cards.filter(Boolean);
    container.innerHTML = approvedCards.length
      ? approvedCards.join("")
      : `
        <div class="empty-state" style="grid-column:1/-1">
          <h3>No designs uploaded yet</h3>
          <p>New public designs from approved tailors will appear here.</p>
        </div>
      `;
    container.querySelectorAll(".latest-design-image-link img").forEach((image) => {
      image.addEventListener("error", () => {
        const placeholder = document.createElement("div");
        placeholder.className = "latest-design-placeholder";
        placeholder.textContent = "Design image unavailable";
        image.replaceWith(placeholder);
      }, { once: true });
    });
  } catch (error) {
    console.error("Latest designs loading error:", error);

    container.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <h3>Designs could not be loaded</h3>
        <p>Please check your Firestore rules and connection.</p>
      </div>
    `;
  }

  if (window.lucide) {
    window.lucide.createIcons();
  }
}
