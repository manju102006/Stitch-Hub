import { protectPortal } from "./role-guard.js";
import { auth, isFirebaseConfigured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  markAllNotificationsRead,
  startNotificationCenter,
  stopNotificationCenter,
  subscribeToNotifications,
} from "./notifications.js";
import { notificationDestination } from "./notification-destinations.mjs";
import {
  startPushNotificationSession,
  stopPushNotificationSession,
} from "./push-notifications.js";
import { logout } from "./auth.js";
import { attachImageFallback, showToast } from "./utils.js";
import { initRoleAssistant } from "./role-assistant.js";

const portalLinks = {};

const adminPortalGroups = [
  {
    label: "Overview",
    links: [
      { href: "/admin/dashboard.html", label: "Dashboard", icon: "layout-dashboard" },
      { href: "/admin/reports.html", label: "Reports", icon: "chart-no-axes-combined" },
    ],
  },
  {
    label: "Marketplace",
    links: [
      { href: "/admin/customers.html", label: "Customers", icon: "users" },
      { href: "/admin/tailors.html", label: "Tailors", icon: "store" },
      { href: "/admin/tailors.html#bank-account-verification", label: "Bank Account Verification", icon: "badge-check" },
      { href: "/admin/tailor-verification.html", label: "Verification", icon: "badge-check" },
      { href: "/admin/bookings.html", label: "Bookings", icon: "calendar-check" },
      { href: "/admin/orders.html", label: "Orders", icon: "package-check" },
      { href: "/admin/quotations.html", label: "Quotations", icon: "file-text" },
    ],
  },
  {
    label: "Financial Management",
    links: [
      { href: "/admin/payments.html", label: "Payments & Commission", icon: "receipt-text" },
      { href: "/admin/payouts.html", label: "Tailor Payment Management", icon: "banknote" },
    ],
  },
  {
    label: "Catalog",
    links: [
      { href: "/admin/designs.html", label: "Designs", icon: "palette" },
      { href: "/admin/categories.html", label: "Categories", icon: "tags" },
      { href: "/admin/services.html", label: "Services", icon: "scissors" },
    ],
  },
  {
    label: "System",
    links: [
      { href: "/admin/settings.html", label: "Settings", icon: "settings" },
    ],
  },
];

const tailorPortalGroups = [
  {
    label: "Workspace",
    links: [
      { href: "/tailor/dashboard.html", label: "Dashboard", icon: "layout-dashboard" },
      { href: "/tailor/booking-requests.html", label: "Booking Requests", icon: "inbox" },
      { href: "/tailor/my-orders.html", label: "My Orders", icon: "package-check" },
      { href: "/tailor/quotations.html", label: "Quotations", icon: "file-text" },
      { href: "/tailor/payments.html", label: "Payments", icon: "receipt" },
      { href: "/tailor/payment-details.html", label: "Payment Details", icon: "wallet-cards" },
      { href: "/tailor/measurements.html", label: "Measurements", icon: "ruler" },
      { href: "/tailor/my-designs.html", label: "My Designs", icon: "palette" },
      { href: "/tailor/services.html", label: "Services", icon: "scissors" },
    ],
  },
  {
    label: "Business",
    links: [
      { href: "/tailor/profile.html", label: "My Profile", icon: "store" },
      { href: "/tailor/verification.html", label: "Verification", icon: "badge-check" },
      { href: "/tailor/availability.html", label: "Availability", icon: "calendar-days" },
      { href: "/tailor/specializations.html", label: "Specialisations", icon: "shapes" },
      { href: "/tailor/reviews.html", label: "Reviews", icon: "star" },
    ],
  },
  {
    label: "Account",
    links: [
      { href: "/tailor/notifications.html", label: "Notifications", icon: "bell" },
      { href: "/messages.html", label: "Messages", icon: "message-circle" },
      { href: "/index.html", label: "Public Website", icon: "house" },
    ],
  },
];

const customerPortalGroups = [
  {
    label: "Workspace",
    links: [
      { href: "/customer/dashboard.html", label: "Dashboard", icon: "layout-dashboard" },
      { href: "/customer/find-tailors.html", label: "Find Tailors", icon: "search" },
      { href: "/customer/bookings.html", label: "My Bookings", icon: "calendar-check" },
      { href: "/customer/measurements.html", label: "My Measurements", icon: "ruler" },
      { href: "/customer/designs.html", label: "My Designs", icon: "palette" },
      { href: "/customer/quotations.html", label: "Quotations", icon: "file-text" },
      { href: "/customer/payments.html", label: "Payments", icon: "receipt" },
    ],
  },
  {
    label: "Account",
    links: [
      { href: "/customer/profile.html", label: "My Profile", icon: "user-round" },
      { href: "/customer/notifications.html", label: "Notifications", icon: "bell" },
    ],
  },
  {
    label: "More",
    links: [
      { href: "/customer/saved-tailors.html", label: "Saved Tailors", icon: "heart" },
      { href: "/customer/wishlist.html", label: "Design Wishlist", icon: "bookmark" },
      { href: "/customer/reviews.html", label: "Reviews", icon: "star" },
      { href: "/messages.html", label: "Messages", icon: "message-circle" },
      { href: "/customer/support.html", label: "Help & Support", icon: "life-buoy" },
      { href: "/index.html", label: "Public Website", icon: "house" },
    ],
  },
];

export function initPortal(role) {
  let activeNotificationUid = null;
  const unsubscribeAuth = auth
    ? onAuthStateChanged(auth, (user) => {
      if (!user || (activeNotificationUid && user.uid !== activeNotificationUid)) {
        activeNotificationUid = null;
        stopNotificationCenter();
        stopPushNotificationSession();
      }
    })
    : null;
  document.addEventListener(
    "portalready",
    (event) => {
      const profile = event.detail;

      if (!profile || profile.role !== role) {
        stopNotificationCenter();
        stopPushNotificationSession();
        return;
      }

      const user = auth?.currentUser;

      if (user) {
        activeNotificationUid = user.uid;
        startNotificationCenter(user);
        startPushNotificationSession(user, profile.role);
        if (profile.uid === user.uid && ["customer", "tailor"].includes(role)) {
          setupPortalThemePreference(user.uid);
        }
        if (profile.uid === user.uid) initRoleAssistant(profile.role, user.uid);
      }
    }
  );
  protectPortal(role);
  if (role === "customer") {
    setupCustomerPortalShell();
  } else if (role === "tailor") {
    setupTailorPortalShell();
  } else if (role === "admin") {
    setupAdminPortalShell();
  } else {
    addPortalLinks(role);
  }
  if (["customer", "tailor", "admin"].includes(role)) setupNotificationDropdown(role);
  document.querySelectorAll("[data-logout]").forEach((button) => button.addEventListener("click", () => logout()));
  document.querySelectorAll("[data-mobile-menu]").forEach((button) => button.addEventListener("click", () => {
    const sidebar = button.closest(".portal-layout")?.querySelector(".portal-sidebar");
    if (!sidebar) return;
    button.setAttribute("aria-expanded", String(sidebar.classList.toggle("open")));
  }));
  document.querySelectorAll("[data-sidebar-overlay]").forEach((button) => button.addEventListener("click", () => {
    const layout = button.closest(".portal-layout");
    layout?.querySelector(".portal-sidebar")?.classList.remove("open");
    layout?.querySelector("[data-mobile-menu]")?.setAttribute("aria-expanded", "false");
  }));
  document.querySelectorAll("[data-sidebar-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      const roleClass = document.documentElement.classList.contains("tailor-portal")
        ? "tailor"
        : document.documentElement.classList.contains("admin-portal")
          ? "admin"
          : "customer";
      if (roleClass === "tailor") toggleTailorSidebar(button);
      else if (roleClass === "admin") toggleAdminSidebar(button);
      else toggleCustomerSidebar(button);
    });
  });
  document.querySelectorAll("[data-profile-menu-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      const menu = button.closest(".portal-profile-menu");
      const dropdown = menu?.querySelector(".portal-profile-dropdown");
      if (!dropdown) return;
      const isOpen = !dropdown.hidden;
      dropdown.hidden = isOpen;
      button.setAttribute("aria-expanded", String(!isOpen));
    });
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".portal-profile-menu")) closeProfileDropdowns();
    if (!event.target.closest("[data-notification-menu]")) closeNotificationDropdowns();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    closeNotificationDropdowns(true);
    closeProfileDropdowns();
  });
  window.addEventListener("pagehide", () => {
    unsubscribeAuth?.();
    stopNotificationCenter();
    stopPushNotificationSession();
  }, { once: true });
  if (!isFirebaseConfigured) {
    document.querySelector("[data-profile-name]")?.replaceChildren(document.createTextNode("Firebase setup required"));
  }
  document.addEventListener("portalready", async (event) => {
    const profile = event.detail;
    document.querySelectorAll("[data-profile-name]").forEach((element) => element.textContent = profile.fullName || profile.name || "StitchHub member");
    document.querySelectorAll("[data-profile-email]").forEach((element) => element.textContent = profile.email || "");
  });
  attachImageFallback();
  if (window.lucide) window.lucide.createIcons();
}

function setupCustomerPortalShell() {
  const layout = document.querySelector(".portal-layout");
  const sidebar = document.querySelector(".portal-sidebar");
  const topbar = document.querySelector(".portal-topbar");
  if (!layout || !sidebar || !topbar) return;

  layout.classList.add("customer-portal");
  document.documentElement.classList.add("customer-portal");
  ensureCustomerStylesheet();

  const pageTitle = document.body.dataset.portalTitle
    || document.querySelector(".portal-content h1")?.textContent?.trim()
    || document.title.replace(/\s+[—-]\s+StitchHub$/i, "");

  topbar.innerHTML = `
    <div class="portal-topbar-left">
      <button class="icon-btn portal-mobile-menu" data-mobile-menu aria-label="Open customer menu" aria-expanded="false" type="button">
        <i data-lucide="menu"></i>
      </button>
      <button class="icon-btn portal-sidebar-toggle" data-sidebar-toggle aria-label="Collapse sidebar" aria-expanded="true" type="button">
        <i data-lucide="panel-left-close"></i>
      </button>
      <div class="portal-page-heading">
        <span class="portal-breadcrumb">Customer Portal <i data-lucide="chevron-right"></i> ${escapeShellText(pageTitle)}</span>
        <strong data-topbar-title>${escapeShellText(pageTitle)}</strong>
      </div>
    </div>
    <div class="portal-topbar-actions">
      ${notificationMenuMarkup("customer")}
      <div class="portal-profile-menu">
        <button class="portal-profile-button" data-profile-menu-toggle aria-expanded="false" aria-haspopup="true" type="button">
          <span class="portal-avatar"><i data-lucide="user"></i></span>
          <span class="portal-profile-copy">
            <strong data-profile-name>Loading…</strong>
            <small data-profile-email></small>
          </span>
          <i data-lucide="chevron-down"></i>
        </button>
        <div class="portal-profile-dropdown" hidden>
          <a href="/customer/profile.html"><i data-lucide="user-round"></i>My Profile</a>
          <a href="/customer/notifications.html"><i data-lucide="bell"></i>Notifications</a>
          ${themeToggleMarkup()}
          <button data-logout type="button"><i data-lucide="log-out"></i>Log out</button>
        </div>
      </div>
    </div>
  `;

  addPortalLinks("customer");
  applySavedSidebarState(layout);
}

function setupTailorPortalShell() {
  const layout = document.querySelector(".portal-layout");
  const sidebar = document.querySelector(".portal-sidebar");
  const topbar = document.querySelector(".portal-topbar");
  if (!layout || !sidebar || !topbar) return;

  layout.classList.add("tailor-portal");
  document.documentElement.classList.add("tailor-portal");
  ensurePortalStylesheet("tailor");

  const pageTitle = document.body.dataset.portalTitle
    || document.querySelector(".portal-content h1")?.textContent?.trim()
    || document.title.replace(/\s+[—-]\s+StitchHub$/i, "");

  topbar.innerHTML = `
    <div class="portal-topbar-left">
      <button class="icon-btn portal-mobile-menu" data-mobile-menu aria-label="Open tailor menu" type="button">
        <i data-lucide="menu"></i>
      </button>
      <button class="icon-btn portal-sidebar-toggle" data-sidebar-toggle aria-label="Collapse sidebar" aria-expanded="true" type="button">
        <i data-lucide="panel-left-close"></i>
      </button>
      <div class="portal-page-heading">
        <span class="portal-breadcrumb">Tailor Portal <i data-lucide="chevron-right"></i> ${escapeShellText(pageTitle)}</span>
        <strong data-topbar-title>${escapeShellText(pageTitle)}</strong>
      </div>
    </div>
    <div class="portal-topbar-actions">
      ${notificationMenuMarkup("tailor")}
      <div class="portal-profile-menu">
        <button class="portal-profile-button" data-profile-menu-toggle aria-expanded="false" aria-haspopup="true" type="button">
          <span class="portal-avatar"><i data-lucide="store"></i></span>
          <span class="portal-profile-copy">
            <strong data-profile-name>Loading…</strong>
            <small data-profile-email></small>
          </span>
          <i data-lucide="chevron-down"></i>
        </button>
        <div class="portal-profile-dropdown" hidden>
          <a href="/tailor/profile.html"><i data-lucide="store"></i>My Profile</a>
          <a href="/tailor/verification.html"><i data-lucide="badge-check"></i>Verification</a>
          <a href="/tailor/notifications.html"><i data-lucide="bell"></i>Notifications</a>
          ${themeToggleMarkup()}
          <button data-logout type="button"><i data-lucide="log-out"></i>Log out</button>
        </div>
      </div>
    </div>
  `;

  addPortalLinks("tailor");
  applySavedSidebarState(layout, "tailor");
}

function setupAdminPortalShell() {
  const layout = document.querySelector(".portal-layout");
  const sidebar = document.querySelector(".portal-sidebar");
  const topbar = document.querySelector(".portal-topbar");
  if (!layout || !sidebar || !topbar) return;

  layout.classList.add("admin-portal");
  document.documentElement.classList.add("admin-portal");
  ensurePortalStylesheet("admin");

  const pageTitle = document.body.dataset.portalTitle
    || document.querySelector(".portal-content h1")?.textContent?.trim()
    || document.title.replace(/\s+[—-]\s+StitchHub$/i, "");

  topbar.innerHTML = `
    <div class="portal-topbar-left">
      <button class="icon-btn portal-mobile-menu" data-mobile-menu aria-label="Open admin menu" type="button">
        <i data-lucide="menu"></i>
      </button>
      <button class="icon-btn portal-sidebar-toggle" data-sidebar-toggle aria-label="Collapse sidebar" aria-expanded="true" type="button">
        <i data-lucide="panel-left-close"></i>
      </button>
      <div class="portal-page-heading">
        <span class="portal-breadcrumb">Admin Portal <i data-lucide="chevron-right"></i> ${escapeShellText(pageTitle)}</span>
        <strong data-topbar-title>${escapeShellText(pageTitle)}</strong>
      </div>
    </div>
    <div class="portal-topbar-actions">
      ${notificationMenuMarkup("admin")}
      <div class="portal-profile-menu">
        <button class="portal-profile-button" data-profile-menu-toggle aria-expanded="false" aria-haspopup="true" type="button">
          <span class="portal-avatar"><i data-lucide="shield-check"></i></span>
          <span class="portal-profile-copy">
            <strong data-profile-name>Loading…</strong>
            <small data-profile-email></small>
          </span>
          <i data-lucide="chevron-down"></i>
        </button>
        <div class="portal-profile-dropdown" hidden>
          <a href="/admin/settings.html"><i data-lucide="settings"></i>Settings</a>
          <button data-logout type="button"><i data-lucide="log-out"></i>Log out</button>
        </div>
      </div>
    </div>
  `;

  addPortalLinks("admin");
  applySavedSidebarState(layout, "admin");
}

function notificationMenuMarkup(role) {
  const historyUrl = `/${role}/notifications.html`;
  const dropdownId = `${role}-notification-dropdown`;
  const headingId = `${role}-notification-dropdown-heading`;
  return `
    <div class="portal-notification-menu" data-notification-menu="${role}">
      <button class="portal-notification-link" data-notification-toggle type="button" aria-label="Notifications" aria-haspopup="true" aria-expanded="false" aria-controls="${dropdownId}">
        <i data-lucide="bell"></i>
        <span data-notification-count hidden>0</span>
      </button>
      <section class="portal-notification-dropdown" id="${dropdownId}" data-notification-dropdown role="region" aria-labelledby="${headingId}" hidden>
        <header class="portal-notification-dropdown-header">
          <h2 id="${headingId}">Notifications</h2>
          <button class="portal-notification-mark-all" data-dropdown-mark-all type="button" hidden>Mark all as read</button>
        </header>
        <p class="portal-notification-dropdown-status" data-dropdown-status role="status" aria-live="polite"></p>
        <ul class="portal-notification-preview-list" data-dropdown-list></ul>
        <p class="portal-notification-dropdown-action-status" data-dropdown-action-status role="status" aria-live="polite"></p>
        <footer><a href="${historyUrl}">View all notifications</a></footer>
      </section>
    </div>
  `;
}

function themeToggleMarkup() {
  return `
    <div class="portal-theme-setting-wrap">
      <label class="sewing-toggle-setting portal-theme-setting">
        <input class="sewing-toggle-input" type="checkbox" role="switch" data-portal-theme-toggle aria-label="Dark theme">
        <span class="sewing-toggle-track" aria-hidden="true"><span class="sewing-toggle-thumb"></span></span>
        <span class="sewing-toggle-label">Dark theme</span>
      </label>
      <span class="portal-theme-setting-status" data-portal-theme-status role="status" aria-live="polite">Saved on this browser.</span>
    </div>
  `;
}

function setupPortalThemePreference(uid) {
  const toggle = document.querySelector("[data-portal-theme-toggle]");
  const status = document.querySelector("[data-portal-theme-status]");
  if (!toggle || auth.currentUser?.uid !== uid) return;
  const key = `stitchhub:theme:${uid}`;
  const applyTheme = (enabled) => {
    toggle.checked = enabled;
    toggle.setAttribute("aria-checked", String(enabled));
    if (enabled) document.documentElement.dataset.stitchhubTheme = "dark";
    else delete document.documentElement.dataset.stitchhubTheme;
  };

  try {
    applyTheme(localStorage.getItem(key) === "dark");
  } catch (error) {
    console.error("The saved portal theme could not be read.", error);
    toggle.disabled = true;
    if (status) status.textContent = "Theme preference storage is unavailable.";
    return;
  }

  if (toggle.dataset.preferenceBound) return;
  toggle.dataset.preferenceBound = "true";
  toggle.addEventListener("change", () => {
    const enabled = toggle.checked;
    toggle.disabled = true;
    try {
      if (auth.currentUser?.uid !== uid) {
        throw new Error("Sign in again before changing your theme preference.");
      }
      localStorage.setItem(key, enabled ? "dark" : "light");
      applyTheme(enabled);
      if (status) status.textContent = `Dark theme ${enabled ? "on" : "off"} for this browser.`;
    } catch (error) {
      applyTheme(!enabled);
      console.error("The portal theme preference could not be saved.", error);
      if (status) status.textContent = error.message || "The theme preference could not be saved.";
      showToast(error.message || "The theme preference could not be saved.", "error");
    } finally {
      toggle.disabled = false;
    }
  });
}

function setupNotificationDropdown(role) {
  const menu = document.querySelector(`[data-notification-menu="${role}"]`);
  const toggle = menu?.querySelector("[data-notification-toggle]");
  const dropdown = menu?.querySelector("[data-notification-dropdown]");
  const list = menu?.querySelector("[data-dropdown-list]");
  const status = menu?.querySelector("[data-dropdown-status]");
  const actionStatus = menu?.querySelector("[data-dropdown-action-status]");
  const markAllButton = menu?.querySelector("[data-dropdown-mark-all]");
  if (!menu || !toggle || !dropdown || !list || !status || !actionStatus || !markAllButton) {
    throw new Error("The notification dropdown could not be initialized.");
  }

  toggle.addEventListener("click", () => {
    const shouldOpen = dropdown.hidden;
    closeProfileDropdowns();
    closeNotificationDropdowns();
    dropdown.hidden = !shouldOpen;
    toggle.setAttribute("aria-expanded", String(shouldOpen));
  });
  markAllButton.addEventListener("click", async () => {
    markAllButton.disabled = true;
    actionStatus.textContent = "";
    try {
      const count = await markAllNotificationsRead();
      actionStatus.textContent = `${count} notification(s) marked as read.`;
    } catch (error) {
      actionStatus.textContent = error.message || "Notifications could not be updated.";
    } finally {
      markAllButton.disabled = false;
    }
  });

  const unsubscribe = subscribeToNotifications(({
    notifications,
    unreadCount,
    error,
    loading,
  }) => {
    markAllButton.hidden = unreadCount === 0;
    status.textContent = error
      ? "Notifications could not be loaded. Check your connection and try again."
      : loading && !notifications.length
        ? "Loading notifications…"
        : "";
    list.replaceChildren();

    const latest = notifications.slice(0, 5);
    if (!latest.length && !loading && !error) {
      const emptyItem = document.createElement("li");
      emptyItem.className = "portal-notification-preview-empty";
      emptyItem.textContent = "You’re all caught up. No notifications yet.";
      list.append(emptyItem);
      return;
    }
    if (!latest.length && loading) return;
    if (!latest.length && error) return;

    latest.forEach((notification) => {
      const item = document.createElement("li");
      item.className = `portal-notification-preview${notification.read === true ? "" : " is-unread"}`;
      const link = document.createElement("a");
      link.className = "portal-notification-preview-link";
      link.href = window.sitePath(notificationDestination(notification, role, window.location.origin));
      const heading = document.createElement("span");
      heading.className = "portal-notification-preview-heading";
      const title = document.createElement("strong");
      title.textContent = notification.title || "StitchHub update";
      heading.append(title);
      if (notification.read !== true) {
        const unread = document.createElement("span");
        unread.className = "portal-notification-preview-unread";
        unread.textContent = "Unread";
        heading.append(unread);
      }
      const message = document.createElement("span");
      message.className = "portal-notification-preview-message";
      message.textContent = notification.message || notification.description || "";
      const date = document.createElement("time");
      date.className = "portal-notification-preview-date";
      date.textContent = notificationDate(notification.createdAt);
      link.append(heading, message, date);
      item.append(link);
      list.append(item);
    });
  });
  window.addEventListener("pagehide", unsubscribe, { once: true });
}

function notificationDate(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function closeNotificationDropdowns(returnFocus = false) {
  document.querySelectorAll("[data-notification-dropdown]").forEach((dropdown) => {
    if (returnFocus && !dropdown.hidden) {
      dropdown.closest("[data-notification-menu]")?.querySelector("[data-notification-toggle]")?.focus();
    }
    dropdown.hidden = true;
    dropdown.closest("[data-notification-menu]")
      ?.querySelector("[data-notification-toggle]")
      ?.setAttribute("aria-expanded", "false");
  });
}

function closeProfileDropdowns() {
  document.querySelectorAll(".portal-profile-dropdown").forEach((dropdown) => {
    dropdown.hidden = true;
  });
  document.querySelectorAll("[data-profile-menu-toggle]").forEach((button) => {
    button.setAttribute("aria-expanded", "false");
  });
}

function ensureCustomerStylesheet() {
  ensurePortalStylesheet("customer");
}

function ensurePortalStylesheet(role) {
  const href = `/css/${role}-portal.css`;
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = window.sitePath(href);
  document.head.append(link);
}

function escapeShellText(value) {
  const element = document.createElement("span");
  element.textContent = value || "";
  return element.innerHTML;
}

function applySavedSidebarState(layout, role = "customer") {
  try {
    const key = `stitchhub-${role}-sidebar`;
    const collapsed = localStorage.getItem(key) === "collapsed";
    layout.classList.toggle("sidebar-collapsed", collapsed);
    updateSidebarToggle(layout);
  } catch (error) {
    console.warn(`Could not restore the ${role} sidebar preference.`, error);
    layout.classList.remove("sidebar-collapsed");
  }
}

function toggleTailorSidebar(button) {
  const layout = document.querySelector(".portal-layout.tailor-portal");
  const sidebar = document.querySelector(".portal-sidebar");
  if (!layout || !sidebar) return;

  if (window.matchMedia("(max-width: 900px)").matches) {
    sidebar.classList.toggle("open");
    button.setAttribute("aria-expanded", String(sidebar.classList.contains("open")));
    return;
  }

  layout.classList.toggle("sidebar-collapsed");
  try {
    localStorage.setItem(
      "stitchhub-tailor-sidebar",
      layout.classList.contains("sidebar-collapsed") ? "collapsed" : "expanded",
    );
  } catch (error) {
    console.warn("Could not save the tailor sidebar preference.", error);
  }
  updateSidebarToggle(layout);
}

function toggleCustomerSidebar(button) {
  const layout = document.querySelector(".portal-layout.customer-portal");
  const sidebar = document.querySelector(".portal-sidebar");
  if (!layout || !sidebar) return;

  if (window.matchMedia("(max-width: 900px)").matches) {
    sidebar.classList.toggle("open");
    button.setAttribute("aria-expanded", String(sidebar.classList.contains("open")));
    return;
  }

  layout.classList.toggle("sidebar-collapsed");
  try {
    localStorage.setItem(
      "stitchhub-customer-sidebar",
      layout.classList.contains("sidebar-collapsed") ? "collapsed" : "expanded",
    );
  } catch (error) {
    console.warn("Could not save the customer sidebar preference.", error);
  }
  updateSidebarToggle(layout);
}

function toggleAdminSidebar(button) {
  const layout = document.querySelector(".portal-layout.admin-portal");
  const sidebar = document.querySelector(".portal-sidebar");
  if (!layout || !sidebar) return;

  if (window.matchMedia("(max-width: 900px)").matches) {
    sidebar.classList.toggle("open");
    button.setAttribute("aria-expanded", String(sidebar.classList.contains("open")));
    return;
  }

  layout.classList.toggle("sidebar-collapsed");
  try {
    localStorage.setItem(
      "stitchhub-admin-sidebar",
      layout.classList.contains("sidebar-collapsed") ? "collapsed" : "expanded",
    );
  } catch (error) {
    console.warn("Could not save the admin sidebar preference.", error);
  }
  updateSidebarToggle(layout);
}

function updateSidebarToggle(layout) {
  const button = document.querySelector("[data-sidebar-toggle]");
  if (!button) return;
  const collapsed = layout.classList.contains("sidebar-collapsed");
  button.setAttribute("aria-expanded", String(!collapsed));
  button.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
  button.innerHTML = `<i data-lucide="${collapsed ? "panel-left-open" : "panel-left-close"}"></i>`;
  if (window.lucide) window.lucide.createIcons();
}

export function addPortalLinks(role) {
  const nav = document.querySelector(".portal-nav");
  if (!nav) return;

  if (role === "customer") {
    nav.replaceChildren();
    customerPortalGroups.forEach((group) => {
      const section = document.createElement("section");
      section.className = "portal-nav-group";
      const label = document.createElement("span");
      label.className = "portal-nav-group-label";
      label.textContent = group.label;
      section.append(label);
      group.links.forEach(({ href, label: linkLabel, icon }) => {
        const link = document.createElement("a");
        link.href = window.sitePath(href);
        link.innerHTML = `<i data-lucide="${icon}" aria-hidden="true"></i><span>${linkLabel}</span>`;
        section.append(link);
      });
      nav.append(section);
    });
  } else if (role === "tailor") {
    nav.replaceChildren();
    tailorPortalGroups.forEach((group) => {
      const section = document.createElement("section");
      section.className = "portal-nav-group";
      const label = document.createElement("span");
      label.className = "portal-nav-group-label";
      label.textContent = group.label;
      section.append(label);
      group.links.forEach(({ href, label: linkLabel, icon }) => {
        const link = document.createElement("a");
        link.href = href;
        link.innerHTML = `<i data-lucide="${icon}" aria-hidden="true"></i><span>${linkLabel}</span>`;
        section.append(link);
      });
      nav.append(section);
    });
  } else if (role === "admin") {
    nav.replaceChildren();
    adminPortalGroups.forEach((group) => {
      const section = document.createElement("section");
      section.className = "portal-nav-group";
      const label = document.createElement("span");
      label.className = "portal-nav-group-label";
      label.textContent = group.label;
      section.append(label);
      group.links.forEach(({ href, label: linkLabel, icon }) => {
        const link = document.createElement("a");
        link.href = href;
        link.innerHTML = `<i data-lucide="${icon}" aria-hidden="true"></i><span>${linkLabel}</span>`;
        section.append(link);
      });
      nav.append(section);
    });
  } else {
    const links = portalLinks[role];
    if (!links) return;
    const existingHrefs = new Set(
      [...nav.querySelectorAll("a")].map((link) => new URL(link.href, location.href).pathname + new URL(link.href, location.href).hash)
    );
    links.forEach(({ href, label, icon }) => {
      const target = new URL(window.sitePath(href), location.origin);
      const key = target.pathname + target.hash;
      if (existingHrefs.has(key)) return;
      const link = document.createElement("a");
      link.href = window.sitePath(href);
      link.innerHTML = `<i data-lucide="${icon}" aria-hidden="true"></i>${label}`;
      nav.append(link);
      existingHrefs.add(key);
    });
  }

  const currentPath = location.pathname.slice((window.siteBasePath || "").length) || "/";
  const activePath = currentPath === "/customer/tailor-details.html"
    || currentPath === "/customer/booking.html"
      ? "/customer/find-tailors.html"
      : currentPath === "/customer/booking-details.html"
        ? "/customer/bookings.html"
        : currentPath === "/tailor/order-details.html"
          ? "/tailor/my-orders.html"
          : currentPath;
  nav.querySelectorAll("a").forEach((link) => {
    const target = new URL(link.href, location.href);
    const active = target.pathname === activePath;
    link.classList.toggle("active", active);
  });
  if (window.lucide) window.lucide.createIcons();
}
