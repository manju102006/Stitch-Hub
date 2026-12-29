import { auth, db } from "./firebase-config.js";
import {
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

const collectionName = "specializationRequests";

export const DEFAULT_SPECIALIZATION_CATEGORIES = [
  { name: "Blouse Stitching", group: "Traditional Wear" },
  { name: "Bridal Wear", group: "Bridal Wear" },
  { name: "Designer Wear", group: "Designer Wear" },
  { name: "Aari Work", group: "Embroidery & Handwork" },
  { name: "Chudi / Salwar", group: "Traditional Wear" },
  { name: "Lehenga", group: "Bridal Wear" },
  { name: "Gown", group: "Designer Wear" },
  { name: "Kids Wear", group: "Traditional Wear" },
  { name: "Men's Wear", group: "Traditional Wear" },
  { name: "Alterations", group: "Other Expertise" },
  { name: "Traditional Wear", group: "Traditional Wear" },
  { name: "Western Wear", group: "Designer Wear" },
];

const normalize = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

function requestIdFor(tailorId, specializationName) {
  return `${tailorId}_${normalize(specializationName)}`;
}

function categoryIdFor(specializationName) {
  return normalize(specializationName);
}

function formatRequestDate(value) {
  if (!value) return "Date unavailable";
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
}

function escapeText(value) {
  return String(value || "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[character],
  );
}

export function initSpecializationRequest() {
  const form = document.querySelector("#specialization-request-form");
  const message = document.querySelector("#specialization-request-message");
  if (!form || !message) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitButton = form.querySelector("[type='submit']");
    const name = form.elements.specializationName.value.trim();
    const description = form.elements.description.value.trim();
    const group = form.elements.group.value;

    try {
      const user = auth?.currentUser;
      if (!user) throw new Error("Please log in before submitting a request.");

      const userRef = doc(db, "users", user.uid);
      const userSnapshot = await getDoc(userRef);

      if (!userSnapshot.exists()) {
        throw new Error(
          "User profile not found. Please complete your profile.",
        );
      }

      const userData = userSnapshot.data();

      if (userData.role !== "tailor") {
        throw new Error(
          "Only tailor accounts can submit specialization requests.",
        );
      }
      if (name.length < 3 || name.length > 60) {
        throw new Error("Specialization must contain 3–60 characters.");
      }
      if (description.length > 300) {
        throw new Error("Description must contain 300 characters or fewer.");
      }
      if (![
        "Traditional Wear",
        "Designer Wear",
        "Bridal Wear",
        "Embroidery & Handwork",
        "Other Expertise",
      ].includes(group)) {
        throw new Error("Select a valid specialization group.");
      }

      const normalizedName = normalize(name);
      if (!normalizedName) {
        throw new Error("Enter a specialization name containing letters or numbers.");
      }

      submitButton.disabled = true;
      message.textContent = "Submitting request...";
      message.className = "tailor-profile-form-message";

      const approvedCategories = await getDocs(
        query(
          collection(db, "categories"),
          where("normalizedName", "==", normalizedName),
        ),
      );
      const hasApprovedCategory = approvedCategories.docs.some(
        (categoryDoc) => {
          const category = categoryDoc.data();
          return category.status === "approved" && category.active !== false;
        },
      );
      if (hasApprovedCategory) {
        throw new Error("This specialization is already approved and available.");
      }

      const duplicateRequests = await getDocs(
        query(
          collection(db, collectionName),
          where("tailorId", "==", user.uid),
          where("normalizedName", "==", normalizedName),
        ),
      );

      if (!duplicateRequests.empty) {
        throw new Error("A request for this specialization already exists.");
      }

      const requestRef = doc(db, collectionName, requestIdFor(user.uid, name));

      await setDoc(requestRef, {
        tailorId: user.uid,
        ownerId: user.uid,
        tailorName: user.displayName || "",
        specializationName: name,
        normalizedName,
        description,
        group,
        status: "pending",
        submittedAt: serverTimestamp(),
      });

      message.textContent =
        "Your request was submitted. It will appear after an administrator approves it.";
      message.className = "tailor-profile-form-message success";
      form.reset();
      await loadMySpecializationRequests();
    } catch (error) {
      message.textContent = error.message || "Unable to submit the request.";
      message.className = "tailor-profile-form-message error";
      console.error("Specialization request submission failed:", error);
    } finally {
      submitButton.disabled = false;
    }
  });

  if (auth?.currentUser) loadMySpecializationRequests();
  if (auth) {
    onAuthStateChanged(auth, (user) => {
      if (user) loadMySpecializationRequests();
    });
  }
}

async function loadMySpecializationRequests() {
  const container = document.querySelector("#my-specialization-requests");
  if (!container || !auth?.currentUser) return;

  try {
    const requests = await getDocs(
      query(
        collection(db, collectionName),
        where("tailorId", "==", auth.currentUser.uid),
      ),
    );

    container.innerHTML = requests.docs
      .map((requestDoc) => {
        const data = requestDoc.data();
        const status = ["pending", "approved", "rejected"].includes(data.status)
          ? data.status
          : "unknown";
        return `
          <article class="specialization-request-card">
            <div>
              <strong>${escapeText(data.specializationName)}</strong>
              <span class="status-badge status-${escapeText(status)}">${escapeText(status)}</span>
            </div>
            <p>${escapeText(data.description || "No description provided.")}</p>
            <small>Submitted ${escapeText(formatRequestDate(data.submittedAt))}</small>
            ${
              data.rejectionReason
                ? `<p>Reason: ${escapeText(data.rejectionReason)}</p>`
                : ""
            }
          </article>
        `;
      })
      .join("") || "<p>No specialization requests yet.</p>";
  } catch (error) {
    container.textContent = "Unable to load your specialization requests.";
    console.error("Specialization request list could not be loaded:", error);
  }
}

export function initAdminSpecializations() {
  const container = document.querySelector("#admin-specialization-requests");
  if (!container) return;

  container.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-specialization-action]");
    if (!button) return;

    const requestId = button.dataset.id;
    const action = button.dataset.specializationAction;
    if (!requestId || !["approve", "reject"].includes(action)) return;

    const actionButtons =
      button.closest(".admin-application-card")?.querySelectorAll(
        "[data-specialization-action]",
      ) || [];
    actionButtons.forEach((item) => {
      item.disabled = true;
    });

    try {
      const user = auth?.currentUser;
      if (!user) throw new Error("Administrator login required.");
      const token = await user.getIdTokenResult(true);
      if (token.claims.admin !== true || token.claims.role !== "admin") {
        throw new Error("Administrator permission required.");
      }

      const requestRef = doc(db, collectionName, requestId);
      const requestSnapshot = await getDoc(requestRef);
      if (!requestSnapshot.exists()) throw new Error("Request not found.");

      const request = requestSnapshot.data();
      if (request.status !== "pending") {
        throw new Error("This request has already been reviewed.");
      }

      const batch = writeBatch(db);
      if (action === "approve") {
        const tailorRef = doc(db, "tailors", request.tailorId);
        const tailorSnapshot = await getDoc(tailorRef);
        if (
          !tailorSnapshot.exists() ||
          tailorSnapshot.data().ownerId !== request.tailorId
        ) {
          throw new Error("The requesting tailor profile could not be found.");
        }

        batch.set(doc(db, "categories", requestId), {
          requestId,
          name: request.specializationName,
          normalizedName: request.normalizedName,
          group: request.group || "Other Expertise",
          categoryType: "specialization",
          active: true,
          status: "approved",
          createdBy: request.tailorId,
          approvedBy: user.uid,
          createdAt: serverTimestamp(),
          approvedAt: serverTimestamp(),
        });
        batch.update(tailorRef, {
          specializations: arrayUnion(request.specializationName),
          specializationIds: arrayUnion(requestId),
          specializationRequestId: requestId,
          updatedAt: serverTimestamp(),
        });
        batch.update(requestRef, {
          status: "approved",
          reviewedBy: user.uid,
          reviewedAt: serverTimestamp(),
        });
      } else {
        const reason = prompt("Enter the rejection reason:");
        if (!reason?.trim()) return;
        batch.update(requestRef, {
          status: "rejected",
          rejectionReason: reason.trim().slice(0, 300),
          reviewedBy: user.uid,
          reviewedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      await loadAdminSpecializations();
    } catch (error) {
      container.insertAdjacentHTML(
        "afterbegin",
        `<p class="admin-applications-message error">${escapeText(
          error.message || "Unable to review the request.",
        )}</p>`,
      );
      console.error("Specialization request review failed:", error);
    } finally {
      actionButtons.forEach((item) => {
        item.disabled = false;
      });
    }
  });

  if (auth?.currentUser) loadAdminSpecializations();
  if (auth) {
    onAuthStateChanged(auth, (user) => {
      if (user) loadAdminSpecializations();
    });
  }
}

export function initAdminSpecializationManagement() {
  const button = document.querySelector("#initialize-specializations");
  const message = document.querySelector("#specialization-management-message");
  if (!button || !message) return;

  button.addEventListener("click", async () => {
    button.disabled = true;
    message.className = "admin-applications-message";
    message.textContent = "Checking administrator access...";

    try {
      const user = auth?.currentUser;
      if (!user) {
        throw new Error("Sign in with an administrator account to initialize categories.");
      }

      const token = await user.getIdTokenResult(true);
      if (token.claims.admin !== true || token.claims.role !== "admin") {
        throw new Error("This account does not have trusted administrator access.");
      }

      message.textContent = "Creating missing approved specializations...";
      const createdCount = await runTransaction(db, async (transaction) => {
        const missingCategories = [];

        for (const category of DEFAULT_SPECIALIZATION_CATEGORIES) {
          const categoryId = categoryIdFor(category.name);
          const categoryRef = doc(db, "categories", categoryId);
          const categorySnapshot = await transaction.get(categoryRef);
          if (!categorySnapshot.exists()) {
            missingCategories.push({ ...category, categoryId, categoryRef });
          }
        }

        missingCategories.forEach((category) => {
          transaction.set(category.categoryRef, {
            name: category.name,
            normalizedName: normalize(category.name),
            group: category.group,
            categoryType: "specialization",
            active: true,
            status: "approved",
            createdAt: serverTimestamp(),
            approvedBy: user.uid,
          });
        });

        return missingCategories.length;
      });

      message.className = "admin-applications-message success";
      message.textContent = createdCount
        ? `${createdCount} default specializations created. Existing categories were preserved.`
        : "All default specializations already exist. No categories were changed.";
    } catch (error) {
      message.className = "admin-applications-message error";
      message.textContent =
        error.code === "permission-denied"
          ? "Permission denied. Confirm that your account has administrator custom claims."
          : error.message || "Unable to initialize default specializations.";
      console.error("Default specialization initialization failed:", error);
    } finally {
      button.disabled = false;
    }
  });
}

async function loadAdminSpecializations() {
  const container = document.querySelector("#admin-specialization-requests");
  if (!container) return;

  try {
    const requests = await getDocs(
      query(collection(db, collectionName), where("status", "==", "pending")),
    );
    container.innerHTML = requests.docs
      .map((requestDoc) => {
        const data = requestDoc.data();
        return `
          <article class="admin-application-card">
            <h3>${escapeText(data.specializationName)}</h3>
            <p>${escapeText(data.description || "No description provided.")}</p>
            <dl>
              <div><dt>Requested by</dt><dd>${escapeText(data.tailorName || data.tailorId)}</dd></div>
              <div><dt>Submitted</dt><dd>${escapeText(formatRequestDate(data.submittedAt))}</dd></div>
              <div><dt>Status</dt><dd>Pending</dd></div>
            </dl>
            <div class="admin-application-actions">
              <button class="btn btn-primary" type="button"
                data-specialization-action="approve"
                data-id="${escapeText(requestDoc.id)}">Approve</button>
              <button class="btn btn-secondary" type="button"
                data-specialization-action="reject"
                data-id="${escapeText(requestDoc.id)}">Reject</button>
            </div>
          </article>
        `;
      })
      .join("") || "<p>No pending specialization requests.</p>";
  } catch (error) {
    container.textContent = "Unable to load specialization requests.";
    console.error("Admin specialization requests could not be loaded:", error);
  }
}
