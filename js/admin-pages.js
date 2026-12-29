import { auth, db } from "./firebase-config.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  deleteField,
  query,
  setDoc,
  updateDoc,
  serverTimestamp,
  where,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { paymentApiBaseUrl } from "./payment-api-config.js";
import { escapeHtml, formatCurrency, showToast } from "./utils.js";
import { quotationPanel } from "./booking-portals.js";
import { tailorPaymentDetails } from "./tailor-payment-details.mjs";
import {
  renderBookingDetails,
  showBookingDetailsDialog,
} from "./booking-details-ui.js";
import { bindBookingAvatarButtons } from "./booking-avatar-viewer.js";

export function initAdminPage(page) {
  document.addEventListener("portalready", () => {
    const loaders = {
      customers: () => loadAccounts("customer"),
      tailors: () => loadAccounts("tailor"),
      verification: loadVerification,
      bookings: () => loadBookings("all"),
      orders: () => loadBookings("orders"),
      quotations: loadQuotations,
      categories: loadCategories,
      services: loadServices,
    };
    loaders[page]?.().catch((error) => {
      console.error(`Could not load admin ${page}:`, error);
      setStatus(`Could not load ${page}: ${error.message}`, true);
    });
  }, { once: true });
}

async function loadTailorBankVerifications() {
  const section = document.querySelector("#bank-account-verification");
  if (!section) return;
  const statusFilter = section.querySelector("#bankVerificationStatus")?.value || "pending";
  section.querySelector("#bankVerificationLoading").hidden = false;
  section.querySelector("#bankVerificationError").textContent = "";
  try {
    const token = await auth.currentUser?.getIdToken(true);
    const response = await fetch(
      `${paymentApiBaseUrl()}/api/admin/tailor-bank-details?status=${encodeURIComponent(statusFilter)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result?.error?.message || "Bank verification records could not be loaded.");
    section.dataset.records = JSON.stringify(result.records || []);
    renderTailorBankVerifications();
  } catch (error) {
    section.querySelector("#bankVerificationError").textContent = error.message || "Bank verification records could not be loaded.";
  } finally {
    section.querySelector("#bankVerificationLoading").hidden = true;
  }
}

function renderTailorBankVerifications() {
  const section = document.querySelector("#bank-account-verification");
  if (!section) return;
  let records;
  try { records = JSON.parse(section.dataset.records || "[]"); } catch { records = []; }
  const search = (section.querySelector("#bankVerificationSearch")?.value || "").trim().toLowerCase();
  const filtered = records.filter((record) =>
    !search || [record.tailorName, record.tailorId].some((value) => String(value || "").toLowerCase().includes(search)));
  section.querySelector("#bankVerificationResults").innerHTML = filtered.length
    ? table(
      ["Tailor", "Tailor ID", "Account holder", "Bank", "Account", "IFSC", "Submitted", "Status", "Action"],
      filtered.map((record) => [
        escapeHtml(record.tailorName || "—"),
        escapeHtml(record.tailorId),
        escapeHtml(record.accountHolderName || "—"),
        escapeHtml(record.bankName || "—"),
        escapeHtml(record.accountNumberMasked || "****"),
        escapeHtml(record.ifsc || "—"),
        record.submittedAt ? new Date(record.submittedAt).toLocaleString() : "—",
        escapeHtml(record.verificationStatus || "pending"),
        `<button class="btn btn-secondary" type="button" data-bank-view="${escapeHtml(record.tailorId)}">View</button>
         ${record.verificationStatus === "pending" ? `<button class="btn btn-primary" type="button" data-bank-verify="${escapeHtml(record.tailorId)}">Verify</button><button class="btn btn-secondary" type="button" data-bank-reject="${escapeHtml(record.tailorId)}">Reject</button>` : "—"}`,
      ]),
    )
    : `<div class="portal-page-empty">No bank accounts match this filter.</div>`;
}

async function adminBankRequest(path, method, body) {
  const token = await auth.currentUser?.getIdToken(true);
  const response = await fetch(`${paymentApiBaseUrl()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error?.message || "Bank request failed.");
  return result;
}

async function loadAccounts(role) {
  setStatus(`Loading ${role} accounts...`);
  const [usersSnapshot, tailorSnapshot, bookingsSnapshot, bankSnapshot] = await Promise.all([
    getDocs(collection(db, "users")),
    role === "tailor" ? getDocs(collection(db, "tailors")) : Promise.resolve(null),
    role === "customer" ? getDocs(collection(db, "bookings")) : Promise.resolve(null),
    role === "tailor" ? getDocs(collection(db, "tailorPayoutProfiles")) : Promise.resolve(null),
  ]);
  const records = usersSnapshot.docs
    .map((entry) => ({ id: entry.id, ...entry.data() }))
    .filter((entry) => entry.role === role);
  const tailorMap = new Map(tailorSnapshot?.docs.map((entry) => [entry.id, entry.data()]) || []);
  const bankMap = new Map(bankSnapshot?.docs.map((entry) => [entry.id, entry.data()]) || []);
  const bookingCounts = new Map();
  bookingsSnapshot?.docs.forEach((entry) => {
    const customerId = entry.data().customerId;
    if (typeof customerId === "string") bookingCounts.set(customerId, (bookingCounts.get(customerId) || 0) + 1);
  });

  container().innerHTML = `
    ${role === "tailor" ? `
      <section id="bank-account-verification" class="portal-panel" style="margin-bottom:18px">
        <div class="section-heading"><div><span class="eyebrow">Tailor management</span><h2>Bank Account Verification</h2></div><button id="bankVerificationRefresh" class="btn btn-secondary" type="button">Refresh</button></div>
        <div class="admin-toolbar">
          <input id="bankVerificationSearch" type="search" placeholder="Search tailor name or UID">
          <select id="bankVerificationStatus"><option value="pending">Pending</option><option value="verified">Verified</option><option value="rejected">Rejected</option><option value="all">All</option></select>
        </div>
        <p id="bankVerificationLoading" role="status">Loading bank accounts…</p>
        <p id="bankVerificationError" class="error" role="alert"></p>
        <div id="bankVerificationDetails" class="portal-panel" hidden></div>
        <div id="bankVerificationResults"></div>
      </section>` : ""}
    <div class="admin-toolbar">
      <input id="accountSearch" type="search" placeholder="Search name, email or UID" aria-label="Search accounts">
      <select id="accountStatus"><option value="">All statuses</option><option>active</option><option>suspended</option><option>pending</option></select>
    </div>
    <div id="accountResults"></div>
  `;
  if (role === "tailor") {
    container().querySelector("#bankVerificationRefresh")?.addEventListener("click", loadTailorBankVerifications);
    container().querySelector("#bankVerificationStatus")?.addEventListener("change", loadTailorBankVerifications);
    container().querySelector("#bankVerificationSearch")?.addEventListener("input", renderTailorBankVerifications);
    await loadTailorBankVerifications();
    if (location.hash === "#bank-account-verification") {
      requestAnimationFrame(() => document.querySelector("#bank-account-verification")?.scrollIntoView());
    }
  }
  const render = () => {
    const search = container().querySelector("#accountSearch")?.value.trim().toLowerCase() || "";
    const status = container().querySelector("#accountStatus")?.value || "";
    const filtered = records.filter((entry) => {
      const tailor = tailorMap.get(entry.id) || {};
      return (!status || (entry.accountStatus || "active") === status)
        && (!search || [entry.fullName, entry.email, entry.id, tailor.shopName].some((value) => String(value || "").toLowerCase().includes(search)));
    });
    container().querySelector("#accountResults").innerHTML = table(
      role === "tailor"
        ? ["Tailor", "Email", "Verification", "Bank verification", "Account", "Specializations", "Action"]
        : ["Customer", "Email", "Account", "Bookings", "Action"],
      filtered.map((entry) => {
        const tailor = tailorMap.get(entry.id) || {};
        const accountStatus = entry.accountStatus || "active";
        const action = accountStatus === "suspended" ? "Reactivate" : "Suspend";
        const history = role === "customer"
          ? `<a class="btn btn-secondary" href="/admin/bookings.html?customerId=${encodeURIComponent(entry.id)}">Booking history (${bookingCounts.get(entry.id) || 0})</a>`
          : "";
        const tailorLink = role === "tailor"
          ? `<a class="btn btn-secondary" href="/admin/tailor-verification.html?tailorId=${encodeURIComponent(entry.id)}">Verification</a>`
          : "";
        const bank = bankMap.get(entry.id);
        const bankStatus = bank?.verificationStatus || "not submitted";
        const controls = `${history}${tailorLink}<button class="btn btn-secondary" type="button" data-account-id="${escapeHtml(entry.id)}" data-account-status="${escapeHtml(accountStatus)}">${action}</button>`;
        if (role === "tailor") {
          return [
            escapeHtml(tailor.shopName || entry.fullName || "—"),
            escapeHtml(entry.email || tailor.email || "—"),
            escapeHtml(tailor.verificationStatus || entry.approvalStatus || "unknown"),
            `${escapeHtml(bankStatus)}${bank?.accountNumberLast4 ? ` · ****${escapeHtml(bank.accountNumberLast4)}` : ""}`,
            escapeHtml(accountStatus),
            escapeHtml(Array.isArray(tailor.specializations) ? tailor.specializations.join(", ") : "—"),
            controls,
          ];
        }
        return [
          escapeHtml(entry.fullName || "—"),
          escapeHtml(entry.email || "—"),
          escapeHtml(accountStatus),
          String(bookingCounts.get(entry.id) || 0),
          controls,
        ];
      }),
    );
  };
  container().oninput = render;
  container().onchange = render;
  container().onclick = async (event) => {
    const viewButton = event.target.closest("[data-bank-view]");
    if (viewButton) {
      try {
        const detail = await adminBankRequest(
          `/api/admin/tailor-bank-details/${encodeURIComponent(viewButton.dataset.bankView)}`,
          "GET",
        );
        const panel = container().querySelector("#bankVerificationDetails");
        panel.hidden = false;
        panel.innerHTML = `<h3>${escapeHtml(detail.tailorName || "Tailor")}</h3>
          <p><b>Tailor ID:</b> ${escapeHtml(detail.tailorId)}</p>
          <p><b>Account holder:</b> ${escapeHtml(detail.accountHolderName || "—")}</p>
          <p><b>Bank:</b> ${escapeHtml(detail.bankName || "—")}</p>
          <p><b>Account number:</b> ${escapeHtml(detail.accountNumber || "—")}</p>
          <p><b>IFSC:</b> ${escapeHtml(detail.ifsc || "—")}</p>
          <p><b>Submitted:</b> ${detail.submittedAt ? escapeHtml(new Date(detail.submittedAt).toLocaleString()) : "—"}</p>
          <p><b>Status:</b> ${escapeHtml(detail.verificationStatus || "pending")}</p>
          ${detail.rejectionReason ? `<p><b>Rejection reason:</b> ${escapeHtml(detail.rejectionReason)}</p>` : ""}`;
      } catch (error) {
        showToast(error.message || "Bank details could not be loaded.", "error");
      }
      return;
    }
    const verifyButton = event.target.closest("[data-bank-verify]");
    if (verifyButton) {
      if (!window.confirm("Verify this tailor bank account?")) return;
      try {
        await adminBankRequest(
          `/api/admin/tailor-bank-details/${encodeURIComponent(verifyButton.dataset.bankVerify)}/verify`,
          "PATCH",
        );
        showToast("Bank details verified.", "success");
        await loadTailorBankVerifications();
      } catch (error) {
        showToast(error.message || "Bank details could not be verified.", "error");
      }
      return;
    }
    const rejectButton = event.target.closest("[data-bank-reject]");
    if (rejectButton) {
      const reason = window.prompt("Enter a rejection reason:");
      if (!reason?.trim()) return;
      try {
        await adminBankRequest(
          `/api/admin/tailor-bank-details/${encodeURIComponent(rejectButton.dataset.bankReject)}/reject`,
          "PATCH",
          { rejectionReason: reason.trim() },
        );
        showToast("Bank details rejected.", "success");
        await loadTailorBankVerifications();
      } catch (error) {
        showToast(error.message || "Bank details could not be rejected.", "error");
      }
      return;
    }
    const viewBankButton = event.target.closest("[data-view-bank-tailor-id]");
    if (viewBankButton) {
      try {
        const token = await auth.currentUser?.getIdToken(true);
        const response = await fetch(`${paymentApiBaseUrl()}/api/admin/tailor-bank/${encodeURIComponent(viewBankButton.dataset.viewBankTailorId)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result?.error?.message || "Bank details could not be loaded.");
        window.alert(`Account holder: ${result.accountHolderName}\nBank: ${result.bankName}\nAccount: ${result.accountNumber}\nIFSC: ${result.ifsc}`);
      } catch (error) {
        showToast(error.message || "Bank details could not be loaded.", "error");
      }
      return;
    }
    const bankButton = event.target.closest("[data-bank-tailor-id]");
    if (bankButton) {
      const status = bankButton.dataset.bankStatus;
      let rejectionReason = "";
      if (status === "rejected") {
        rejectionReason = window.prompt("Enter a rejection reason:");
        if (!rejectionReason?.trim()) return;
      }
      if (!window.confirm(`${status === "verified" ? "Verify" : "Reject"} this tailor's bank details?`)) return;
      try {
        const token = await auth.currentUser?.getIdToken(true);
        const response = await fetch(`${paymentApiBaseUrl()}/api/admin/tailor-bank/${encodeURIComponent(bankButton.dataset.bankTailorId)}/verify`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ verificationStatus: status, rejectionReason: rejectionReason.trim() }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result?.error?.message || "Bank status could not be updated.");
        showToast(`Bank details ${status}.`, "success");
        await loadAccounts(role);
      } catch (error) {
        showToast(error.message || "Bank status could not be updated.", "error");
      }
      return;
    }
    const button = event.target.closest("[data-account-id]");
    if (!button) return;
    const uid = button.dataset.accountId;
    const nextStatus = button.dataset.accountStatus === "suspended" ? "active" : "suspended";
    if (!window.confirm(`${nextStatus === "suspended" ? "Suspend" : "Reactivate"} this account?`)) return;
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, "users", uid), { accountStatus: nextStatus, updatedAt: serverTimestamp() });
      if (role === "tailor") {
        const tailor = tailorMap.get(uid) || {};
        const changes = { accountStatus: nextStatus, updatedAt: serverTimestamp() };
        if (nextStatus === "suspended" && tailor.verificationStatus === "approved") {
          changes.verificationStatus = "suspended";
          changes.suspendedVerificationStatus = "approved";
        } else if (nextStatus === "active" && tailor.verificationStatus === "suspended") {
          changes.verificationStatus = tailor.suspendedVerificationStatus || "pending";
          changes.suspendedVerificationStatus = deleteField();
        }
        batch.update(doc(db, "tailors", uid), changes);
      }
      await batch.commit();
      showToast(`Account ${nextStatus}.`, "success");
      await loadAccounts(role);
    } catch (error) {
      showToast(error.message || "Account status could not be changed.", "error");
    }
  };
  render();
  setStatus(`${records.length} ${role} account(s).`);
}

function container() {
  return document.querySelector("#adminPageContent");
}

function setStatus(message, isError = false) {
  const status = document.querySelector("#admin-page-status");
  if (!status) return;
  status.hidden = !message;
  status.textContent = message;
  status.classList.toggle("error", isError);
}

function table(headers, rows) {
  return rows.length
    ? `<div class="portal-page-table-wrap"><table class="portal-page-table"><thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    : `<div class="portal-page-empty">No records found.</div>`;
}

function timestampValue(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function timeValue(value) {
  const date = timestampValue(value);
  return date ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(date) : "—";
}

async function loadVerification() {
  setStatus("Loading applications...");
  const selectedTailorId = new URLSearchParams(location.search).get("tailorId");
  const [applications, users, tailors] = await Promise.all([
    selectedTailorId
      ? getDoc(doc(db, "tailorVerifications", selectedTailorId)).then((snapshot) =>
        snapshot.exists()
          ? { docs: [{ id: snapshot.id, data: snapshot.data }] }
          : { docs: [] })
      : getDocs(collection(db, "tailorVerifications")),
    getDocs(collection(db, "users")),
    getDocs(collection(db, "tailors")),
  ]);
  const userMap = new Map(users.docs.map((entry) => [entry.id, entry.data()]));
  const tailorMap = new Map(tailors.docs.map((entry) => [entry.id, entry.data()]));
  const records = (await Promise.all(applications.docs.map(async (entry) => {
    const applicationId = entry.id;
    const applicationData = typeof entry.data === "function" ? entry.data() : entry.data;
    const filesSnapshot = await getDocs(collection(db, "tailorVerifications", applicationId, "files"));
    return {
      id: applicationId,
      ...applicationData,
      verificationFiles: filesSnapshot.docs.map((file) => ({ id: file.id, ...file.data() })),
    };
  })))
    .sort((left, right) => (timestampValue(right.createdAt)?.getTime() || 0) - (timestampValue(left.createdAt)?.getTime() || 0));

  container().innerHTML = `
    <div class="admin-toolbar">
      <input id="verificationSearch" type="search" placeholder="Search tailor or business" aria-label="Search applications">
      <select id="verificationStatus"><option value="">All statuses</option><option>pending</option><option>approved</option><option>rejected</option></select>
    </div>
    <div id="verificationResults"></div>
  `;
  const render = () => {
    const search = container().querySelector("#verificationSearch").value.trim().toLowerCase();
    const status = container().querySelector("#verificationStatus").value;
    const filtered = records.filter((entry) => {
      const user = userMap.get(entry.id) || {};
      const tailor = tailorMap.get(entry.id) || {};
      const personal = entry.personalDetails || {};
      const business = entry.businessDetails || {};
      return (!status || (entry.verificationStatus || "unknown") === status)
        && (!search || [personal.fullName, user.fullName, business.shopName, tailor.shopName, entry.id].some((value) => String(value || "").toLowerCase().includes(search)));
    });
    container().querySelector("#verificationResults").innerHTML = filtered.length
      ? `<div class="portal-page-card-grid">${filtered.map((entry) => verificationCard(entry, userMap.get(entry.id), tailorMap.get(entry.id))).join("")}</div>`
      : `<div class="portal-page-empty">No applications found.</div>`;
  };
  container().addEventListener("input", render);
  container().addEventListener("change", render);
  container().querySelector("#verificationResults").addEventListener("click", handleVerificationAction);
  render();
  setStatus(selectedTailorId
    ? `${records.length} verification record(s) for selected tailor${records.length ? "" : " (no application found)"}.`
    : `${records.length} application record(s).`);
}

function verificationCard(application, user = {}, tailor = {}) {
  const personal = application.personalDetails || {};
  const business = application.businessDetails || {};
  const professional = application.professionalDetails || {};
  const address = application.addressDetails || {};
  const status = application.verificationStatus || "unknown";
  return `<article class="portal-page-card" data-verification-card="${escapeHtml(application.id)}">
    <h2>${escapeHtml(business.shopName || tailor.shopName || "Tailor application")}</h2>
    <dl>
      <div><dt>Applicant</dt><dd>${escapeHtml(personal.fullName || user.fullName || "—")}</dd></div>
      <div><dt>Status</dt><dd>${escapeHtml(status)}</dd></div>
      <div><dt>Experience</dt><dd>${escapeHtml(professional.experience ?? tailor.experience ?? "—")}</dd></div>
      <div><dt>Specializations</dt><dd>${escapeHtml(
        Array.isArray(professional.specializations)
          ? professional.specializations.join(", ")
          : professional.specializations ||
              (Array.isArray(tailor.specializations)
                ? tailor.specializations.join(", ")
                : tailor.specializations || "—"),
      )}</dd></div>
      <div><dt>Location</dt><dd>${escapeHtml([address.city || tailor.city, address.state || tailor.state].filter(Boolean).join(", ") || "—")}</dd></div>
      <div><dt>Submitted</dt><dd>${timeValue(application.createdAt)}</dd></div>
    </dl>
    ${application.rejectionReason ? `<p><strong>Rejection reason:</strong> ${escapeHtml(application.rejectionReason)}</p>` : ""}
    ${
      application.verificationFiles?.length
        ? `<div class="admin-document-grid">${application.verificationFiles
            .map((file) => {
              const isImage = String(file.contentType || "").startsWith(
                "image/",
              );
              return `<article class="admin-document-card"><h3>${escapeHtml(file.category || file.fileName || "Document")}</h3>${isImage && file.dataUrl ? `<img src="${escapeHtml(file.dataUrl)}" alt="${escapeHtml(file.category || "Verification document")}">` : `<p>${escapeHtml(file.fileName || file.contentType || "Document")}</p>`}</article>`;
            })
            .join("")}</div>`
        : `<p>No submitted documents found.</p>`
    }
    ${status === "pending" ? `<div class="admin-verification-actions"><button class="btn btn-primary" type="button" data-verification-action="approve" data-uid="${escapeHtml(application.id)}">Approve</button><button class="btn btn-secondary" type="button" data-verification-action="reject" data-uid="${escapeHtml(application.id)}">Reject</button></div>` : ""}
  </article>`;
}

async function handleVerificationAction(event) {
  const button = event.target.closest("[data-verification-action]");
  if (!button) return;
  const uid = button.dataset.uid;
  const approve = button.dataset.verificationAction === "approve";
  let rejectionReason = "";
  if (!approve) {
    rejectionReason = window.prompt("Enter a rejection reason for this tailor application:");
    if (!rejectionReason?.trim()) return;
  }
  if (!window.confirm(`${approve ? "Approve" : "Reject"} this tailor application?`)) return;
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) throw new Error("Sign in again.");
    const token = await currentUser.getIdTokenResult(true);
    if (token.claims.admin !== true || token.claims.role !== "admin") throw new Error("Trusted admin access required.");
    const status = approve ? "approved" : "rejected";
    const batch = writeBatch(db);
    batch.update(doc(db, "tailors", uid), {
      verificationStatus: status,
      updatedAt: serverTimestamp(),
      ...(approve ? {} : { rejectionReason: rejectionReason.trim() }),
    });
    batch.update(doc(db, "users", uid), {
      approvalStatus: status,
      updatedAt: serverTimestamp(),
      ...(approve ? {} : { rejectionReason: rejectionReason.trim() }),
    });
    batch.update(doc(db, "tailorVerifications", uid), {
      verificationStatus: status,
      reviewedAt: serverTimestamp(),
      reviewedBy: currentUser.uid,
      updatedAt: serverTimestamp(),
      ...(approve ? {} : { rejectionReason: rejectionReason.trim() }),
    });
    await batch.commit();
    showToast(`Application ${status}.`, "success");
    await loadVerification();
  } catch (error) {
    showToast(error.message || "Application could not be updated.", "error");
  }
}

async function loadBookings(mode) {
  setStatus("Loading bookings...");
  try {
    await loadBookingsData(mode);
  } catch (error) {
    console.error(`Could not load admin ${mode}:`, error);
    container().innerHTML = `<div class="portal-page-empty">Could not load ${mode === "orders" ? "orders" : "bookings"}: ${escapeHtml(error?.message || "Unknown error")}</div>`;
    setStatus(`${mode === "orders" ? "Orders" : "Bookings"} could not be loaded.`, true);
  }
}

async function loadBookingsData(mode) {
  const params = new URLSearchParams(location.search);
  const selectedCustomerId = params.get("customerId");
  const selectedBookingId = params.get("bookingId");
  const [snapshot, usersSnapshot, tailorsSnapshot] = await Promise.all([
    getDocs(collection(db, "bookings")),
    getDocs(collection(db, "users")),
    getDocs(collection(db, "tailors")),
  ]);
  const userMap = new Map((usersSnapshot.docs || []).map((entry) => [entry.id, entry.data() || {}]));
  const tailorMap = new Map((tailorsSnapshot.docs || []).map((entry) => [entry.id, entry.data() || {}]));
  const bookings = (snapshot.docs || []).map((entry) => ({ id: entry.id, ...(entry.data() || {}) }));
  let records = mode === "orders"
    ? bookings.filter((entry) => [
      "Accepted",
      "Quotation Sent",
      "Awaiting Payment",
      "In Progress",
      "Measurements Received",
      "Fabric Received",
      "Cutting Started",
      "Stitching in Progress",
      "Quality Checking",
      "Ready for Trial",
      "Ready for Delivery",
      "Completed",
      "Delivered",
    ].includes(entry.status))
    : bookings;
  if (selectedCustomerId) records = records.filter((entry) => entry.customerId === selectedCustomerId);
  if (selectedBookingId) records = records.filter((entry) => entry.id === selectedBookingId);
  const customerOptionsArray = records
    .filter((entry) => entry && entry.customerId)
    .reduce((options, entry) => {
      if (!options.some((option) => option.id === entry.customerId)) {
        options.push({
          id: entry.customerId,
          name: userMap.get(entry.customerId)?.fullName
            || entry.customerDetails?.fullName || entry.customerName || entry.customerId,
        });
      }
      return options;
    }, []);
  const tailorOptionsArray = records
    .filter((entry) => entry && entry.tailorId)
    .reduce((options, entry) => {
      if (!options.some((option) => option.id === entry.tailorId)) {
        options.push({
          id: entry.tailorId,
          name: tailorMap.get(entry.tailorId)?.shopName || entry.tailorName || entry.tailorId,
        });
      }
      return options;
    }, []);
  const customerOptions = customerOptionsArray
    .map(({ id, name }) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
  const tailorOptions = tailorOptionsArray
    .map(({ id, name }) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
  container().innerHTML = `
    <div class="admin-toolbar">
      <input id="adminRecordSearch" type="search" placeholder="Search booking, customer or tailor" aria-label="Search records">
      <select id="adminRecordStatus"><option value="">All statuses</option>${[...new Set(records.map((entry) => entry.status).filter(Boolean))].sort().map((status) => `<option>${escapeHtml(status)}</option>`).join("")}</select>
      <select id="adminCustomerFilter"><option value="">All customers</option>${customerOptions}</select>
      <select id="adminTailorFilter"><option value="">All tailors</option>${tailorOptions}</select>
      <input id="adminRecordDate" type="date" aria-label="Filter by date">
    </div>
    <div id="adminRecordResults"></div>
  `;
  const render = () => {
    const search = container().querySelector("#adminRecordSearch").value.trim().toLowerCase();
    const status = container().querySelector("#adminRecordStatus").value;
    const customerId = container().querySelector("#adminCustomerFilter").value;
    const tailorId = container().querySelector("#adminTailorFilter").value;
    const date = container().querySelector("#adminRecordDate").value;
    const customerName = (entry) => userMap.get(entry.customerId)?.fullName
      || entry.customerDetails?.fullName || entry.customerName || entry.customerId || "";
    const tailorName = (entry) => tailorMap.get(entry.tailorId)?.shopName
      || entry.tailorName || entry.tailorId || "";
    const dateMatches = (entry) => {
      if (!date) return true;
      const created = timestampValue(entry.createdAt);
      return created ? created.toISOString().slice(0, 10) === date : false;
    };
    const filtered = records.filter((entry) =>
      (!status || entry.status === status)
      && (!customerId || entry.customerId === customerId)
      && (!tailorId || entry.tailorId === tailorId)
      && dateMatches(entry)
      && (!search || [entry.id, customerName(entry), tailorName(entry)].some((value) => String(value || "").toLowerCase().includes(search))));
    container().querySelector("#adminRecordResults").innerHTML = filtered.length
      ? `<div class="booking-grid admin-booking-grid">${filtered.map((entry) => `
        <article class="booking-card" data-admin-booking data-status="${escapeHtml(entry.status || "")}">
          <div class="booking-card-header"><div><span class="booking-id">${escapeHtml(entry.id)}</span><h3>${escapeHtml(entry.dressType || "Custom garment")}</h3></div><span class="booking-status">${escapeHtml(entry.status || "Unknown")}</span></div>
          <dl class="booking-details booking-summary-details">
            <div><dt>Customer</dt><dd>${escapeHtml(customerName(entry) || "—")}</dd></div>
            <div><dt>Tailor</dt><dd>${escapeHtml(tailorName(entry) || "—")}</dd></div>
            <div><dt>Booking date</dt><dd>${timeValue(entry.createdAt)}</dd></div>
            <div><dt>Delivery date</dt><dd>${escapeHtml(entry.expectedDeliveryDate || "Not set")}</dd></div>
            <div><dt>Order amount</dt><dd>${Number.isFinite(entry.totalAmount) ? formatCurrency(entry.totalAmount) : "Not quoted"}</dd></div>
            <div><dt>Payment</dt><dd>${escapeHtml(entry.paymentStatus || "Not due")}</dd></div>
          </dl>
          <div class="booking-card-actions"><button class="btn btn-secondary" type="button" data-admin-record-detail="${escapeHtml(entry.id)}">View details</button></div>
        </article>`).join("")}</div>`
      : `<div class="portal-page-empty">No ${mode === "orders" ? "orders" : "bookings"} match the selected filters.</div>`;
  };
  container().addEventListener("input", render);
  container().addEventListener("change", render);
  const openAdminBookingDetails = async (booking) => {
    const customerProfile = userMap.get(booking.customerId) || {};
    const customer = {
      ...booking.customerDetails,
      ...Object.fromEntries(Object.entries(customerProfile).filter(([, value]) => value !== "" && value !== undefined && value !== null)),
    };
    const tailorProfile = tailorMap.get(booking.tailorId) || {};
    const tailorOwner = userMap.get(booking.tailorId) || {};
    const tailor = {
      ...tailorProfile,
      email: tailorProfile.email || tailorOwner.email,
      phone: tailorProfile.phone || tailorOwner.phone,
      fullName: tailorProfile.fullName || tailorProfile.ownerName || tailorOwner.fullName,
    };
    const dialog = showBookingDetailsDialog(
      container(),
      booking.id,
      booking.dressType || "Custom garment",
      renderBookingDetails(booking, {
        customer,
        tailor,
        extraMarkup: quotationPanel(booking, "admin"),
      }),
    );
    bindBookingAvatarButtons(dialog, [booking]);
    const loadDocument = async (collectionName, documentId, label) => {
      if (!documentId) return null;
      try {
        const snapshot = await getDoc(doc(db, collectionName, documentId));
        return snapshot.exists() ? snapshot.data() : null;
      } catch (error) {
        console.error(`${label} could not be loaded for booking ${booking.id}:`, error);
        showToast(`${label} could not be loaded.`, "error");
        return null;
      }
    };
    const [referenceImage, designImage, settlement, ledgerSnapshot, fabricSnapshot] = await Promise.all([
      loadDocument("bookingImages", booking.id, "Reference image"),
      loadDocument("designImages", booking.selectedDesign?.imageDocumentId, "Selected design preview"),
      loadDocument("tailorSettlements", booking.id, "Payment details"),
      getDocs(query(collection(db, "paymentLedger"), where("bookingId", "==", booking.id)))
        .catch((error) => {
          console.error(`Payment transactions could not be loaded for booking ${booking.id}:`, error);
          showToast("Payment transaction history could not be loaded.", "error");
          return null;
        }),
      getDocs(query(collection(db, "fabricTracking"), where("bookingId", "==", booking.id)))
        .catch((error) => {
          console.error(`Fabric tracking could not be loaded for booking ${booking.id}:`, error);
          showToast("Fabric tracking details could not be loaded.", "error");
          return null;
        }),
    ]);
    const paymentLedger = ledgerSnapshot?.docs.map((entry) => ({ id: entry.id, ...entry.data() })) || [];
    let payoutHistory = [...paymentLedger];
    const fabricTracking = fabricSnapshot?.docs[0]?.data() || null;
    if (settlement) {
      try {
        const historySnapshot = await getDocs(
          collection(db, "tailorSettlements", booking.id, "payoutHistory"),
        );
        payoutHistory = [
          ...payoutHistory,
          ...historySnapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() })),
        ];
      } catch (error) {
        console.error(`Payment history could not be loaded for booking ${booking.id}:`, error);
        showToast("Payment transaction history could not be loaded.", "error");
      }
    }
    if (!dialog.open) return;
    dialog.querySelector("[data-booking-details-content]").innerHTML = renderBookingDetails(
      booking,
      {
        customer,
        tailor,
        referenceImage,
        designImage,
        fabricTracking,
        settlement,
        paymentLedger,
        payoutHistory,
        extraMarkup: quotationPanel(booking, "admin"),
      },
    );
    bindBookingAvatarButtons(dialog, [booking]);
    if (window.lucide) window.lucide.createIcons();
  };
  container().onclick = async (event) => {
    const button = event.target.closest("[data-admin-record-detail]");
    if (!button) return;
    const booking = records.find((entry) => entry.id === button.dataset.adminRecordDetail);
    if (!booking) return;
    await openAdminBookingDetails(booking);
  };
  render();
  if (selectedBookingId) {
    const selectedBooking = records.find((entry) => entry.id === selectedBookingId);
    if (selectedBooking) void openAdminBookingDetails(selectedBooking);
  }
  setStatus(selectedCustomerId
    ? `${records.length} booking record(s) for selected customer.`
    : `${records.length} ${mode === "orders" ? "order" : "booking"} record(s).`);
}

async function loadQuotations() {
  setStatus("Loading quotations...");
  const snapshot = await getDocs(collection(db, "bookings"));
  const records = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() })).filter((entry) => entry.quotationStatus);
  container().innerHTML = table(
    ["Booking", "Customer", "Tailor", "Status", "Total", "Advance", "Balance", "Updated"],
    records.map((entry) => [
      escapeHtml(entry.id),
      escapeHtml(entry.customerDetails?.fullName || entry.customerName || "—"),
      escapeHtml(entry.tailorName || "—"),
      escapeHtml(entry.quotationStatus || "—"),
      typeof entry.totalAmount === "number" ? formatCurrency(entry.totalAmount) : "—",
      typeof entry.advanceAmount === "number" ? formatCurrency(entry.advanceAmount) : "—",
      typeof entry.remainingAmount === "number" ? formatCurrency(entry.remainingAmount) : "—",
      timeValue(entry.quotationUpdatedAt || entry.updatedAt),
    ]),
  );
  setStatus(`${records.length} quotation record(s).`);
}

async function loadCategories() {
  setStatus("Loading categories...");
  const snapshot = await getDocs(collection(db, "categories"));
  const records = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  container().innerHTML = `
    <form id="categoryForm" class="portal-page-form">
      <h2>Add category</h2>
      <div class="form-grid">
        <label class="field">Name<input name="name" maxlength="80" required></label>
        <label class="field">Group<input name="group" maxlength="80" required></label>
      </div>
      <button class="btn btn-primary" type="submit">Add category</button>
    </form>
    ${table(["Category", "Group", "Status", "Action"], records.map((entry) => [
      escapeHtml(entry.name || entry.id),
      escapeHtml(entry.group || "—"),
      escapeHtml(entry.active === false ? "inactive" : "active"),
      `<button class="btn btn-secondary" type="button" data-category-toggle="${escapeHtml(entry.id)}" data-active="${entry.active !== false}">${entry.active === false ? "Activate" : "Deactivate"}</button>`,
    ]))}
  `;
  container().querySelector("#categoryForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const name = form.elements.name.value.trim();
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!id) return;
    try {
      await setDoc(doc(db, "categories", id), {
        name,
        normalizedName: name.toLowerCase().replace(/[^a-z0-9]/g, ""),
        group: form.elements.group.value.trim(),
        active: true,
        status: "approved",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      showToast("Category added.", "success");
      await loadCategories();
    } catch (error) {
      showToast(error.message || "Category could not be added.", "error");
    }
  });
  container().querySelectorAll("[data-category-toggle]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await updateDoc(doc(db, "categories", button.dataset.categoryToggle), {
          active: button.dataset.active !== "true",
          updatedAt: serverTimestamp(),
        });
        showToast("Category updated.", "success");
        await loadCategories();
      } catch (error) {
        showToast(error.message || "Category could not be updated.", "error");
      }
    });
  });
  setStatus(`${records.length} category record(s).`);
}

async function loadServices() {
  setStatus("Loading services...");
  const snapshot = await getDocs(collection(db, "services"));
  const records = snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
  container().innerHTML = table(
    ["Service", "Tailor", "Category", "Price", "Status"],
    records.map((entry) => [
      escapeHtml(entry.name || "—"),
      escapeHtml(entry.tailorId || "—"),
      escapeHtml(entry.category || "—"),
      typeof entry.price === "number" ? formatCurrency(entry.price) : "—",
      escapeHtml(entry.active ? "active" : "inactive"),
    ]),
  );
  setStatus(`${records.length} service record(s).`);
}
