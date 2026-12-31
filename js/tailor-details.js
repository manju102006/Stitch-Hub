import { auth, db, isFirebaseConfigured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  attachImageFallback,
  escapeHtml,
  imageFallback,
} from "./utils.js";
import { loadTailorProfilePhoto } from "./public.js";
import {
  loadApprovedSpecializations,
  resolveSpecializationNames,
} from "./specialization-selection.js";

export async function setupTailorDetails(options = {}) {
  const container = document.querySelector("#tailor-profile");
  if (!container) return;

  const id = new URLSearchParams(location.search).get("id");
  const bookingBasePath = options.bookingBasePath || "/customer/booking.html";
  const includeDesignsAndReviews = options.includeDesignsAndReviews === true;

  if (!isFirebaseConfigured || !db || !id) {
    showUnavailable(container, "Tailor profile unavailable", "Connect Firebase and open a profile from Find Tailors.");
    return;
  }

  try {
    const snapshot = await getDoc(doc(db, "tailors", id));
    if (!snapshot.exists() || snapshot.data().verificationStatus !== "approved") {
      showUnavailable(container, "Tailor not available", "This tailoring profile is not currently approved.");
      return;
    }

    const tailor = snapshot.data();
    let approvedSpecializations = [];
    try {
      approvedSpecializations = await loadApprovedSpecializations();
    } catch (error) {
      console.error("Could not load approved specializations:", error);
    }

    const specializationNames = resolveSpecializationNames(tailor, approvedSpecializations);
    const profileImage = tailor.profileImageUrl || await loadTailorProfilePhoto(tailor.ownerId || id);
    container.innerHTML = `
      <div class="profile-hero">
        <img src="${escapeHtml(imageFallback(profileImage))}" alt="${escapeHtml(tailor.shopName || "Tailoring studio")}">
        <div class="profile-copy">
          <span class="badge">Verified tailor</span>
          <h1>${escapeHtml(tailor.shopName || "Tailoring studio")}</h1>
          <p>${escapeHtml([tailor.address, tailor.city, tailor.state, tailor.pincode].filter(Boolean).join(", "))}</p>
          <p>${escapeHtml(tailor.description || "")}</p>
          <p>${Number(tailor.experience || 0)} years experience · ★ ${Number(tailor.rating || 0).toFixed(1)}</p>
          <a class="btn btn-primary" id="booking-action" href="#"><i data-lucide="calendar-plus"></i>Checking account...</a>
          <a class="btn btn-secondary" id="chat-action" href="#" hidden><i data-lucide="message-circle"></i>Chat with tailor</a>
        </div>
      </div>
      <section class="tailor-verification-panel" aria-labelledby="verification-heading">
        <div class="verification-heading">
          <i data-lucide="shield-check"></i>
          <div><h2 id="verification-heading">Tailor Verification Details</h2><p>Verification information reviewed by StitchHub.</p></div>
        </div>
        <div class="verification-status">
          <i data-lucide="badge-check"></i>
          <div><strong>Verified Tailor</strong><span>Profile approved by StitchHub admin</span></div>
        </div>
        <div class="verification-grid">
          ${detailItem("Shop Name", tailor.shopName)}
          ${detailItem("Contact Number", tailor.phone)}
          ${detailItem("Email Address", tailor.email)}
          ${detailItem("Experience", `${Number(tailor.experience || 0)} years`)}
          ${detailItem("Specialization", specializationNames.join(", ") || "Not provided")}
          ${detailItem("Services Offered", Array.isArray(tailor.services) ? tailor.services.join(", ") : tailor.services)}
          ${detailItem("Pricing", tailor.pricing)}
          ${detailItem("Business Address", [tailor.address, tailor.city, tailor.state, tailor.pincode].filter(Boolean).join(", ") || "Not provided")}
        </div>
        <p class="verification-note">This tailor's profile has been reviewed and approved by the StitchHub administration team.</p>
      </section>
      <section class="tailor-photo-gallery" aria-label="Tailor shop and portfolio photos">
        ${photoSection("Shop Front Photo", "shop_front")}
        ${photoSection("Shop Interior Photo", "shop_interior")}
        ${photoSection("Previous Stitching Works", "portfolio_photo", true)}
      </section>
      ${includeDesignsAndReviews ? `
        <section class="customer-tailor-extra">
          <article class="portal-panel">
            <span class="eyebrow">Published work</span>
            <h2>Tailor Designs</h2>
            <div id="tailor-designs" class="customer-tailor-design-grid"><p>Loading designs...</p></div>
          </article>
          <article class="portal-panel">
            <span class="eyebrow">Customer feedback</span>
            <h2>Reviews</h2>
            <div id="tailor-reviews" class="customer-tailor-review-grid"><p>Loading reviews...</p></div>
          </article>
        </section>
      ` : ""}
    `;

    attachImageFallback(container);
    void loadTailorVerificationPhotos(container, tailor.ownerId || id);
    if (includeDesignsAndReviews) {
      void loadTailorDesignsAndReviews(container, id);
    }

    const bookingButton = container.querySelector("#booking-action");
    const chatButton = container.querySelector("#chat-action");
    bindAccountActions({
      bookingButton,
      chatButton,
      tailorId: id,
      bookingBasePath,
    });

    if (window.lucide) window.lucide.createIcons();
  } catch (error) {
    console.error("Could not load tailor profile:", error);
    showUnavailable(container, "Profile could not be loaded", "Please try again later.");
  }
}

function detailItem(label, value) {
  return `<div class="verification-item"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value || "Not provided")}</strong></div>`;
}

function photoSection(title, category, portfolio = false) {
  return `<article class="tailor-photo-card ${portfolio ? "tailor-portfolio-card" : ""}">
    <h2>${escapeHtml(title)}</h2>
    <div class="tailor-photo-content" data-photo-category="${category}" aria-live="polite">
      <p class="tailor-photo-state">Loading photos...</p>
    </div>
  </article>`;
}

function showUnavailable(container, title, message) {
  container.innerHTML = `<div class="empty-state"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p></div>`;
}

function bindAccountActions({ bookingButton, chatButton, tailorId, bookingBasePath }) {
  if (!bookingButton || !chatButton) return;
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      const returnTo = `${bookingBasePath}?tailorId=${encodeURIComponent(tailorId)}`;
      bookingButton.href = window.sitePath(`/login.html?returnTo=${encodeURIComponent(returnTo)}`);
      bookingButton.innerHTML = '<i data-lucide="calendar-plus"></i>Book Tailor';
      chatButton.href = window.sitePath(`/login.html?returnTo=${encodeURIComponent(`/messages.html?tailorId=${tailorId}`)}`);
      chatButton.hidden = false;
      chatButton.innerHTML = '<i data-lucide="message-circle"></i>Chat with tailor';
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    try {
      const profileSnapshot = await getDoc(doc(db, "users", user.uid));
      if (!profileSnapshot.exists()) {
        bookingButton.href = window.sitePath("/login.html");
        bookingButton.textContent = "Complete your profile";
        return;
      }
      const profile = profileSnapshot.data();
      if (profile.role === "customer" && profile.accountStatus === "active") {
        bookingButton.href = window.sitePath(`${bookingBasePath}?tailorId=${encodeURIComponent(tailorId)}`);
        bookingButton.innerHTML = '<i data-lucide="calendar-plus"></i>Book Tailor';
        chatButton.href = window.sitePath(`/messages.html?tailorId=${encodeURIComponent(tailorId)}`);
        chatButton.hidden = false;
        chatButton.innerHTML = '<i data-lucide="message-circle"></i>Chat with tailor';
      } else {
        const tokenResult = await user.getIdTokenResult();
        if (tokenResult.claims.admin === true && tokenResult.claims.role === "admin") {
          bookingButton.href = window.sitePath("/admin/dashboard.html");
          bookingButton.textContent = "Open admin dashboard";
        } else if (profile.role === "tailor") {
          bookingButton.href = window.sitePath("/tailor/dashboard.html");
          bookingButton.textContent = "Open tailor dashboard";
        } else {
          bookingButton.href = window.sitePath("/login.html");
          bookingButton.textContent = "Customer account required";
        }
        chatButton.hidden = true;
      }
      if (window.lucide) window.lucide.createIcons();
    } catch (error) {
      console.error("Could not verify tailor profile account:", error);
      bookingButton.textContent = "Unable to verify account";
    }
  });
}

async function loadTailorVerificationPhotos(container, tailorId) {
  const photoCategories = ["shop_front", "shop_interior", "portfolio_photo"];
  const imageTypes = ["image/jpeg", "image/png", "image/webp"];
  const photoContainers = new Map(photoCategories.map((category) => [
    category,
    container.querySelector(`[data-photo-category="${category}"]`),
  ]));

  try {
    const filesSnapshot = await getDocs(query(
      collection(db, "tailorVerifications", tailorId, "files"),
      where("category", "in", photoCategories),
      where("contentType", "in", imageTypes),
    ));
    const photos = filesSnapshot.docs
      .map((fileDoc) => ({ id: fileDoc.id, ...fileDoc.data() }))
      .filter((file) => typeof file.dataUrl === "string" && file.dataUrl)
      .sort((a, b) => (a.portfolioOrder || 0) - (b.portfolioOrder || 0));

    for (const category of ["shop_front", "shop_interior"]) {
      const photo = photos.find((file) => file.category === category);
      const photoContainer = photoContainers.get(category);
      if (!photoContainer) continue;
      photoContainer.innerHTML = photo
        ? `<img class="tailor-shop-photo" src="${escapeHtml(imageFallback(photo.dataUrl))}" alt="${escapeHtml(category === "shop_front" ? "Shop front" : "Shop interior")}">`
        : `<p class="tailor-photo-state">No ${category === "shop_front" ? "shop front" : "shop interior"} photo has been uploaded.</p>`;
    }

    const portfolioContainer = photoContainers.get("portfolio_photo");
    const portfolioPhotos = photos.filter((file) => file.category === "portfolio_photo").slice(0, 5);
    if (portfolioContainer) {
      portfolioContainer.innerHTML = portfolioPhotos.length
        ? `<div class="tailor-portfolio-grid">${portfolioPhotos.map((photo, index) => `
            <img src="${escapeHtml(imageFallback(photo.dataUrl))}"
                 alt="${escapeHtml(photo.fileName || `Previous stitching work ${index + 1}`)}"
                 loading="lazy">
          `).join("")}</div>`
        : `<p class="tailor-photo-state">No previous stitching photos have been uploaded.</p>`;
    }
    attachImageFallback(container);
  } catch (error) {
    console.error("Could not load approved tailor photos:", error);
    for (const photoContainer of photoContainers.values()) {
      if (photoContainer) {
        photoContainer.innerHTML = `<p class="tailor-photo-state">Photos could not be loaded. Please try again later.</p>`;
      }
    }
  }
}

async function loadTailorDesignsAndReviews(container, tailorId) {
  const designContainer = container.querySelector("#tailor-designs");
  const reviewContainer = container.querySelector("#tailor-reviews");
  try {
    const [designSnapshot, reviewSnapshot] = await Promise.all([
      getDocs(query(collection(db, "designs"), where("public", "==", true))),
      getDocs(query(collection(db, "reviews"), where("tailorId", "==", tailorId))),
    ]);
    const designs = designSnapshot.docs
      .map((designDoc) => ({ id: designDoc.id, ...designDoc.data() }))
      .filter((design) => design.tailorId === tailorId);
    const reviews = reviewSnapshot.docs
      .map((reviewDoc) => ({ id: reviewDoc.id, ...reviewDoc.data() }))
      .sort((left, right) => timestampMillis(right.createdAt) - timestampMillis(left.createdAt));

    designContainer.innerHTML = designs.length
      ? (await Promise.all(designs.map((design) => renderDesignCard(design)))).join("")
      : `<p>No published designs are available yet.</p>`;
    reviewContainer.innerHTML = reviews.length
      ? reviews.map(renderReviewCard).join("")
      : `<p>No customer reviews are available yet.</p>`;
  } catch (error) {
    console.error("Could not load tailor designs and reviews:", error);
    if (designContainer) designContainer.innerHTML = `<p>Designs could not be loaded.</p>`;
    if (reviewContainer) reviewContainer.innerHTML = `<p>Reviews could not be loaded.</p>`;
  }
}

async function renderDesignCard(design) {
  let imageUrl = design.imageDataUrl || design.imageUrl || "";
  if (!imageUrl) {
    const imageId = design.imageDocumentId || design.id;
    try {
      const imageSnapshot = await getDoc(doc(db, "designImages", imageId));
      imageUrl = imageSnapshot.exists() ? imageSnapshot.data().imageDataUrl || "" : "";
    } catch (error) {
      console.error("Could not load tailor design image:", error);
    }
  }
  return `<article class="customer-tailor-design-card">
    <img src="${escapeHtml(imageFallback(imageUrl))}" alt="${escapeHtml(design.title || "Tailoring design")}">
    <h3>${escapeHtml(design.title || "Tailoring design")}</h3>
    <p>${escapeHtml(design.category || "Uncategorised")}</p>
    <a class="btn btn-secondary" href="/design-details.html?designId=${encodeURIComponent(design.id)}">View design</a>
  </article>`;
}

function renderReviewCard(review) {
  return `<article class="customer-tailor-review-card">
    <strong>${Number(review.rating || 0).toFixed(1)} / 5</strong>
    <p>${escapeHtml(review.text || "")}</p>
    <small>${escapeHtml(review.customerName || "Customer")} · ${formatDate(review.createdAt)}</small>
  </article>`;
}

function timestampMillis(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.getTime() : 0;
}

function formatDate(value) {
  const time = timestampMillis(value);
  return time ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(new Date(time)) : "Date unavailable";
}
