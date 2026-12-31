import { auth, db, isFirebaseConfigured } from "./firebase-config.js";
import { collection, deleteDoc, doc, getDoc, getDocs, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc, where } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { attachImageFallback, imageFallback, escapeHtml, showToast } from "./utils.js";
import { loadApprovedSpecializations as loadApprovedSpecializationCategories } from "./specialization-selection.js";
import { startNotificationCenter, stopNotificationCenter } from "./notifications.js";
import {
  startPushNotificationSession,
  stopPushNotificationSession,
} from "./push-notifications.js";

let authHeaderUnsubscribe = null;

export function renderHeader() {
  const header = document.querySelector("[data-site-header]");
  if (!header) return;
  header.innerHTML = `
    <div class="nav container">
      <a class="brand" href="/index.html" aria-label="StitchHub home">
        <span class="brand-mark"><i data-lucide="scissors"></i></span>
        <span>StitchHub <small>YOUR STYLE. OUR STITCH.</small></span>
      </a>
      <nav class="nav-links" aria-label="Primary navigation">
        <a href="/index.html" data-nav="home">Home</a>
        <a href="/find-tailors.html" data-nav="tailors">Find Tailors</a>
        <a href="/design-gallery.html" data-nav="gallery">Design Gallery</a>
        <a href="/how-it-works.html" data-nav="how">How It Works</a>
        <a href="/pricing.html" data-nav="pricing">Pricing</a>
      </nav>
      <div class="nav-actions">
      <a class="icon-btn notification-bell" id="header-notifications-link"
         href="/login.html" aria-label="Notifications" hidden>
        <i data-lucide="bell"></i>
        <span id="notification-count" hidden>0</span>
      </a>
        <a class="btn btn-secondary" href="/login.html" id="header-login">Login</a>
        <a class="btn btn-primary" href="/signup.html" id="header-signup">Sign Up</a>
        <button class="icon-btn menu-btn" type="button" aria-label="Open navigation" aria-expanded="false" data-menu-button>
          <i data-lucide="menu"></i>
        </button>
      </div>
    </div>
    <nav class="mobile-drawer" aria-label="Mobile navigation" data-mobile-drawer>
      <a href="/index.html">Home</a>
      <a href="/find-tailors.html">Find Tailors</a>
      <a href="/design-gallery.html">Design Gallery</a>
      <a href="/how-it-works.html">How It Works</a>
      <a href="/pricing.html">Pricing</a>
      <a href="/login.html" id="mobile-header-login">Login</a>
      <a href="/signup.html" id="mobile-header-signup">Sign Up</a>
    </nav>`;
  const menuButton = header.querySelector("[data-menu-button]");
  const drawer = header.querySelector("[data-mobile-drawer]");
  menuButton?.addEventListener("click", () => {
    const open = drawer.classList.toggle("open");
    menuButton.setAttribute("aria-expanded", String(open));
    menuButton.innerHTML = `<i data-lucide="${open ? "x" : "menu"}"></i>`;
    if (window.lucide) window.lucide.createIcons();
  });
  const active = document.body.dataset.page;
  if (active) header.querySelector(`[data-nav="${active}"]`)?.classList.add("active");
  if (window.lucide) window.lucide.createIcons();
  attachAuthHeader();
}

function attachAuthHeader() {
  if (!isFirebaseConfigured) return;
  authHeaderUnsubscribe?.();
  authHeaderUnsubscribe = onAuthStateChanged(auth, async (user) => {
    if (!user) {
      stopNotificationCenter();
      stopPushNotificationSession();
      const notificationsLink = document.querySelector("#header-notifications-link");
      if (notificationsLink) notificationsLink.hidden = true;
      return;
    }

    const login = document.querySelector("#header-login");
    const signup = document.querySelector("#header-signup");
    let dashboardUrl = window.sitePath("/customer/dashboard.html");
    let notificationsUrl = window.sitePath("/customer/notifications.html");
    let dashboardLabel = "My account";
    let canViewNotifications = false;
    try {
      const tokenResult = await user.getIdTokenResult();
      if (tokenResult.claims.admin === true && tokenResult.claims.role === "admin") {
        dashboardUrl = window.sitePath("/admin/dashboard.html");
        notificationsUrl = window.sitePath("/admin/notifications.html");
        dashboardLabel = "Admin dashboard";
        canViewNotifications = true;
        startNotificationCenter(user);
      } else {
        const profileSnapshot = await getDoc(doc(db, "users", user.uid));
        if (profileSnapshot.exists()) {
          const profile = profileSnapshot.data();
          if (profile.role === "tailor") {
            dashboardUrl = window.sitePath("/tailor/dashboard.html");
            notificationsUrl = window.sitePath("/tailor/notifications.html");
            dashboardLabel = "Tailor dashboard";
          }
          if (profile.accountStatus === "active"
              && ["customer", "tailor"].includes(profile.role)) {
            canViewNotifications = true;
            startNotificationCenter(user);
            startPushNotificationSession(user, profile.role);
          }
        }
      }
    } catch (error) {
      console.error(error);
    }
    if (auth.currentUser?.uid !== user.uid) return;
    const notificationsLink = document.querySelector("#header-notifications-link");
    if (notificationsLink) {
      notificationsLink.href = notificationsUrl;
      notificationsLink.hidden = !canViewNotifications;
    }
    login?.replaceWith(Object.assign(document.createElement("a"), {
      className: "btn btn-secondary",
      textContent: dashboardLabel,
      href: dashboardUrl
    }));
    signup?.replaceWith(Object.assign(document.createElement("a"), {
      className: "btn btn-primary",
      textContent: "Dashboard",
      href: dashboardUrl
    }));
    const mobileLogin = document.querySelector("#mobile-header-login");
    const mobileSignup = document.querySelector("#mobile-header-signup");
    if (mobileLogin) {
      mobileLogin.textContent = dashboardLabel;
      mobileLogin.href = dashboardUrl;
    }
    if (mobileSignup) {
      mobileSignup.textContent = "Dashboard";
      mobileSignup.href = dashboardUrl;
    }
  });
}

export function renderFooter() {
  const footer = document.querySelector("[data-site-footer]");
  if (!footer) return;
  footer.innerHTML = `
    <div class="container">
      <div class="footer-grid">
        <div>
          <a class="brand" href="/index.html" style="color:#fff"><span class="brand-mark"><i data-lucide="scissors"></i></span><span>StitchHub <small>YOUR STYLE. OUR STITCH.</small></span></a>
          <p>India's modern marketplace for custom tailoring, professional boutiques and independent designers.</p>
        </div>
        <div><h3>Discover</h3><div class="footer-links"><a href="/find-tailors.html">Find tailors</a><a href="/design-gallery.html">Design gallery</a><a href="/services.html">Services</a><a href="/how-it-works.html">How it works</a></div></div>
        <div><h3>For professionals</h3><div class="footer-links"><a href="/signup.html">Join as a tailor</a><a href="/pricing.html">Subscription plans</a><a href="/contact.html">Partner support</a></div></div>
        <div><h3>Company</h3><div class="footer-links"><a href="/about.html">About us</a><a href="/contact.html">Contact</a><a href="/privacy-policy.html">Privacy</a><a href="/terms-and-conditions.html">Terms</a></div></div>
      </div>
      <div class="footer-bottom"><span>© ${new Date().getFullYear()} StitchHub. All rights reserved.</span><span>Tamil Nadu, India</span></div>
    </div>`;
  if (window.lucide) window.lucide.createIcons();
}

export async function loadFeaturedTailors(container) {
  if (!container) return;
  container.innerHTML = Array.from({ length: 4 }, () => `<div class="card"><div class="skeleton" style="height:210px"></div><div style="padding:16px"><div class="skeleton" style="height:20px;width:70%;margin-bottom:10px"></div><div class="skeleton" style="height:14px;width:45%"></div></div></div>`).join("");
  if (!isFirebaseConfigured) {
    container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="store"></i><h3>Tailor discovery is ready</h3><p>Connect Firebase to publish and browse approved tailoring businesses.</p><a class="btn btn-primary" href="/signup.html">Create an account</a></div>`;
    if (window.lucide) window.lucide.createIcons();
    return;
  }
  try {
    const q = query(collection(db, "tailors"), where("verificationStatus", "==", "approved"), orderBy("rating", "desc"), limit(4));
    const snapshot = await getDocs(q);
    if (snapshot.empty) {
      container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="store"></i><h3>No approved tailors yet</h3><p>New verified professionals will appear here as they join.</p></div>`;
    } else {
      const tailorCards = await Promise.all(snapshot.docs.map(async (tailorDoc) => {
        const tailor = tailorDoc.data();
        const profileImage =
          tailor.profileImageUrl || await loadTailorProfilePhoto(tailor.ownerId || tailorDoc.id);
        return `<article class="card tailor-card">
          <img src="${escapeHtml(imageFallback(profileImage))}" alt="${escapeHtml(tailor.shopName)}">
          <div class="tailor-card-body"><span class="badge"><i data-lucide="badge-check" style="width:14px"></i> Verified</span><h3>${escapeHtml(tailor.shopName)}</h3><p class="tailor-meta"><span>${escapeHtml(tailor.city || tailor.state || "Tamil Nadu")}</span><span>★ ${Number(tailor.rating || 0).toFixed(1)}</span></p><a class="btn btn-secondary" href="/tailor-details.html?id=${tailorDoc.id}" style="width:100%;margin-top:12px">View profile</a></div>
        </article>`;
      }));
      container.innerHTML = tailorCards.join("");
    }
  } catch (error) {
    console.error(error);
    container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="triangle-alert"></i><h3>Tailors could not be loaded</h3><p>Check Firestore configuration and required indexes.</p></div>`;
  }
  attachImageFallback(container);
  if (window.lucide) window.lucide.createIcons();
}

export function setupNewsletter() {
  const form = document.querySelector("#newsletter-form");
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    showToast("You're subscribed to StitchHub updates.", "success");
    form.reset();
  });
}

export function setupSearch() {
  const form = document.querySelector("#home-search");
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    const service = form.elements.namedItem("service")?.value || "";
    const location = form.elements.namedItem("location")?.value.trim() || "";
    const params = new URLSearchParams();
    if (service) params.set("category", service);
    if (location) params.set("location", location);
    window.location.href = window.sitePath(`/find-tailors.html${params.size ? `?${params}` : ""}`);
  });
}

export async function setupDiscoverTailors(options = {}) {
  const profileBasePath = options.profileBasePath || window.sitePath("/tailor-details.html");
  const normalizeCategory = (value) =>
    String(value || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const container = document.querySelector("#discover-tailors");
  if (!container) return;
  const form = document.querySelector("#tailor-filters");
  if (!isFirebaseConfigured || !db) return;
  let signedInCustomerId = null;
  let savedTailorIds = new Set();
  let savedTailorsUnsubscribe = null;
  const updateSavedTailorButtons = () => {
    container.querySelectorAll("[data-save-tailor]").forEach((button) => {
      const saved = savedTailorIds.has(button.dataset.saveTailor);
      button.dataset.saved = String(saved);
      button.textContent = saved ? "Remove saved tailor" : "Save tailor";
      button.classList.toggle("btn-primary", !saved);
      button.classList.toggle("btn-secondary", saved);
      button.setAttribute("aria-pressed", String(saved));
    });
  };
  const authUnsubscribe = onAuthStateChanged(auth, (user) => {
    savedTailorsUnsubscribe?.();
    savedTailorsUnsubscribe = null;
    signedInCustomerId = user?.uid || null;
    savedTailorIds = new Set();
    updateSavedTailorButtons();
    if (!user) return;
    savedTailorsUnsubscribe = onSnapshot(
      query(collection(db, "savedTailors"), where("customerId", "==", user.uid)),
      (snapshot) => {
        if (auth.currentUser?.uid !== user.uid) return;
        savedTailorIds = new Set(snapshot.docs.map((entry) => entry.data().tailorId));
        updateSavedTailorButtons();
      },
      (error) => {
        console.error("Saved tailor status could not be loaded:", error);
        showToast("Saved tailor status could not be loaded.", "error");
      },
    );
  });
  container.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-save-tailor]");
    if (!button || button.disabled) return;
    const user = auth?.currentUser;
    if (!user) {
      window.location.href = window.sitePath(`/login.html?returnTo=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
      return;
    }
    if (signedInCustomerId !== user.uid) {
      showToast("Please wait for your account status to finish loading.", "error");
      return;
    }
    button.disabled = true;
    const tailorId = button.dataset.saveTailor;
    const savedRef = doc(db, "savedTailors", `${user.uid}_${tailorId}`);
    try {
      const userSnapshot = await getDoc(doc(db, "users", user.uid));
      if (!userSnapshot.exists() || userSnapshot.data().role !== "customer") {
        throw new Error("Only customers can save tailors.");
      }
      if ((await getDoc(savedRef)).exists()) {
        await deleteDoc(savedRef);
        savedTailorIds.delete(tailorId);
        showToast("Tailor removed from saved tailors.", "success");
      } else {
        await setDoc(savedRef, {
          customerId: user.uid,
          tailorId,
          createdAt: serverTimestamp(),
        });
        savedTailorIds.add(tailorId);
        showToast("Tailor saved.", "success");
      }
      updateSavedTailorButtons();
    } catch (error) {
      console.error("Saved tailor could not be updated:", error);
      showToast(error.message || "Saved tailor could not be updated.", "error");
    } finally {
      button.disabled = false;
    }
  });
  window.addEventListener("pagehide", () => {
    authUnsubscribe();
    savedTailorsUnsubscribe?.();
  }, { once: true });
  let approvedSpecializations = [];
  // Load admin-approved active specializations.
  async function loadApprovedSpecializations() {
    if (!form) return;

    const categorySelect = form.elements.namedItem("category");
    if (!categorySelect) return;

    const currentValue = categorySelect.value;

    approvedSpecializations = await loadApprovedSpecializationCategories();

    approvedSpecializations.forEach((category) => {
      const option = document.createElement("option");
      option.value = category.id;
      option.textContent = category.name;

      categorySelect.appendChild(option);
    });

    const currentCategory = approvedSpecializations.find(
      (category) =>
        category.id === currentValue ||
        normalizeCategory(category.name) === normalizeCategory(currentValue),
    );
    categorySelect.value = currentCategory?.id || "";
  }

  await loadApprovedSpecializations();
  const params = new URLSearchParams(location.search);
  if (form && params.get("location")) {
    form.elements.namedItem("location").value = params.get("location");
  }
  if (form && params.get("category")) {
    const requestedCategory = params.get("category");
    const categorySelect = form.elements.namedItem("category");
    const matchingOption = [...categorySelect.options].find(
      (option) =>
        option.value === requestedCategory ||
        normalizeCategory(option.textContent) ===
          normalizeCategory(requestedCategory),
    );
    categorySelect.value = matchingOption?.value || "";
  }

  async function run() {
    container.innerHTML = Array.from(
      { length: 6 },
      () =>
        `<div class="card"><div class="skeleton" style="height:210px"></div><div style="padding:16px"><div class="skeleton" style="height:20px;width:70%;margin-bottom:10px"></div></div></div>`,
    ).join("");
    if (!isFirebaseConfigured) {
      container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="store"></i><h3>Firebase is not connected</h3><p>Approved tailor profiles will appear here after Firebase configuration.</p></div>`;
      if (window.lucide) window.lucide.createIcons();
      return;
    }
    try {
      const snapshot = await getDocs(
        query(
          collection(db, "tailors"),
          where("verificationStatus", "==", "approved"),
        ),
      );
      const fieldValue = (name) => form?.elements.namedItem(name)?.value || "";
      const name = fieldValue("name").trim().toLowerCase();
      const location = fieldValue("location").trim().toLowerCase();
      const category = fieldValue("category");
      const rating = Number(fieldValue("rating") || 0);
      const sort = fieldValue("sort") || "rating";
      let tailors = snapshot.docs.map((tailorDoc) => ({
        id: tailorDoc.id,
        ...tailorDoc.data(),
      }));

      

      const toArray = (value) => {
        if (Array.isArray(value)) return value;
        if (typeof value === "string" && value.trim()) {
          return value.split(",").map((item) => item.trim());
        }
        return [];
      };

      tailors = tailors.filter((tailor) => {
        const nameText = String(tailor.shopName || "").toLowerCase();
        const locationText = [
          tailor.city,
          tailor.state,
          tailor.district,
        ]
          .join(" ")
          .toLowerCase();

        const matchesName = !name || nameText.includes(name);
        const matchesLocation = !location || locationText.includes(location);

        // Specializations are used only for matching.
        const specializationIds = toArray(tailor.specializationIds)
          .map(String);
        const specializationNames = toArray(tailor.specializations).map(
          normalizeCategory,
        );
        const selectedCategory = approvedSpecializations.find(
          (item) => item.id === category,
        );
        const matchesCategory =
          !selectedCategory ||
          specializationIds.includes(selectedCategory.id) ||
          specializationNames.includes(
            normalizeCategory(selectedCategory.name),
          );

        const matchesRating = Number(tailor.rating || 0) >= rating;

        return (
          matchesName && matchesLocation && matchesCategory && matchesRating
        );
      });

      if (sort === "rating")
        tailors.sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));
      if (sort === "reviews")
        tailors.sort(
          (a, b) => Number(b.totalReviews || 0) - Number(a.totalReviews || 0),
        );
      if (!tailors.length) {
        container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="search-x"></i><h3>No matching tailors</h3><p>Try removing a filter or searching a nearby city.</p></div>`;
      } else {
        const tailorCards = await Promise.all(
          tailors.map(async (tailor) => {
            const imageUrl =
              tailor.profileImageUrl ||
              (await loadTailorProfilePhoto(tailor.ownerId || tailor.id));

            return `
              <article class="card tailor-card">
                <img
                  src="${escapeHtml(imageFallback(imageUrl))}"
                  alt="${escapeHtml(tailor.shopName)}"
                >
                <div class="tailor-card-body">
                  <span class="badge">
                    <i data-lucide="badge-check" style="width:14px"></i>
                    Verified
                  </span>
                  <h3>${escapeHtml(tailor.shopName)}</h3>
                  <p class="tailor-meta">
                    <span>${escapeHtml(tailor.city || tailor.state || "")}</span>
                    <span>★ ${Number(tailor.rating || 0).toFixed(1)}</span>
                  </p>
                  <p class="tailor-specializations">${escapeHtml(toArray(tailor.specializations).join(", ") || "Specializations not listed")}</p>
                  <p class="tailor-experience">${Number(tailor.experience || 0)} years of experience</p>
                  <a class="btn btn-secondary"
                    href="${profileBasePath}?id=${tailor.id}"
                    style="width:100%;margin-top:12px">
                    View profile
                  </a>
                  <button class="btn btn-primary" type="button"
                    data-save-tailor="${escapeHtml(tailor.id)}"
                    data-saved="false" aria-pressed="false"
                    style="width:100%;margin-top:8px">
                    Save tailor
                  </button>
                </div>
              </article>
            `;
          }),
        );

        container.innerHTML = tailorCards.join("");
        updateSavedTailorButtons();
      }
    } catch (error) {
      console.error(error);
      container.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i data-lucide="triangle-alert"></i><h3>Could not load tailors</h3><p>Verify Firestore rules and the approved-tailor index.</p></div>`;
    }
    attachImageFallback(container);
    if (window.lucide) window.lucide.createIcons();
  }
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    run();
  });
  run();
}

export async function loadTailorProfilePhoto(tailorId) {
  try {
    const files = await getDocs(query(
      collection(db, "tailorVerifications", tailorId, "files"),
      where("category", "==", "profile_photo"),
      where("contentType", "in", ["image/jpeg", "image/png", "image/webp"]),
      limit(1),
    ));
    const data = files.docs[0]?.data();
    return data?.contentType?.startsWith("image/") ? data.dataUrl || "" : "";
  } catch (error) {
    console.error("Could not load tailor profile photo:", error);
    return "";
  }
}
