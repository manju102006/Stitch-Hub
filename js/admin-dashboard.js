import { auth, db } from "./firebase-config.js";
import { escapeHtml, formatCurrency, setButtonLoading, showToast } from "./utils.js";
import {
  collection,
  collectionGroup,
  doc,
  getCountFromServer,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  writeBatch,
  where
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    console.log("User not logged in");
    return;
  }

  const token = await getIdTokenResult(user, true);

  console.log("Email:", user.email);
  console.log("UID:", user.uid);
  console.log("Admin Claim:", token.claims.admin);
  console.log("All Claims:", token.claims);
});
const successfulPaymentStatuses = ["success", "successful", "succeeded", "captured", "paid"];

function applicationReviewError(documentPath, message) {
  const error = new Error(message);
  error.reviewDocument = documentPath;
  return error;
}

export function initAdminDashboard() {
  const applicationsElement = document.querySelector("#pending-applications");
  const applicationMessage = document.querySelector("#pending-message");
  const detailsDialog = document.querySelector("#application-details");
  const detailsContent = document.querySelector("#application-details-content");
  const applicationsByUid = new Map();
  let listeningStarted = false;
  let pendingReadVersion = 0;

  if (!db || !auth) {
    setMetricError("customers", "Firebase is not configured.");
    setMetricError("tailors", "Firebase is not configured.");
    setMetricError("pending", "Firebase is not configured.");
    setMetricError("gross", "Firebase is not configured.");
    if (applicationMessage) applicationMessage.textContent = "Firebase is not configured.";
    return;
  }

  document.addEventListener("portalready", () => {
    if (listeningStarted) return;
    listeningStarted = true;
    listenToCount("users", "role", "customer", "customers");
    listenToCount("users", "role", "tailor", "tailors");
    listenToPendingApplications();
    listenToGrossTransactions();
    listenToAdditionalMarketplaceMetrics();
    loadMeasurementStatistics();
  });

  applicationsElement?.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;

    const application = applicationsByUid.get(button.dataset.uid);
    if (!application) return;
    if (button.dataset.action === "view") {
      showApplicationDetails(application, detailsDialog, detailsContent);
      return;
    }

    if (!["approve", "reject"].includes(button.dataset.action)) return;
    const status = button.dataset.action === "approve" ? "approved" : "rejected";
    const card = button.closest(".admin-application-card");
    card?.querySelectorAll("button[data-action='approve'], button[data-action='reject']")
      .forEach((actionButton) => { actionButton.disabled = true; });
    setButtonLoading(button, true, status === "approved" ? "Approving" : "Rejecting");

    const tailorUid = button.dataset.uid;
    let adminUid = null;
    let reviewDocuments = null;

    try {
      const currentUser = auth.currentUser;
      if (!currentUser) throw new Error("Sign in with an administrator account to review applications.");
      adminUid = currentUser.uid;
      console.info("Reviewing tailor application.", { adminUid, tailorUid, status });
      const tokenResult = await currentUser.getIdTokenResult(true);
      if (tokenResult.claims.admin !== true || tokenResult.claims.role !== "admin") {
        throw new Error("This account does not have trusted administrator access.");
      }

      if (!tailorUid || application.uid !== tailorUid) {
        throw new Error("The application ID does not match its tailor UID. Reload the applications and try again.");
      }

      const tailorRef = doc(db, "tailors", tailorUid);
      const userRef = doc(db, "users", tailorUid);
      const applicationRef = doc(db, "tailorVerifications", tailorUid);

      const [tailorSnapshot, userSnapshot, applicationSnapshot] = await Promise.all([
        getDocFromServer(tailorRef),
        getDocFromServer(userRef),
        getDocFromServer(applicationRef),
      ]);

      const tailorData = tailorSnapshot.exists() ? tailorSnapshot.data() : null;
      const userData = userSnapshot.exists() ? userSnapshot.data() : null;
      const applicationData = applicationSnapshot.exists() ? applicationSnapshot.data() : null;
      reviewDocuments = {
        tailor: { exists: tailorSnapshot.exists(), status: tailorData?.verificationStatus },
        user: { exists: userSnapshot.exists(), status: userData?.approvalStatus },
        verification: {
          exists: applicationSnapshot.exists(),
          status: applicationData?.verificationStatus,
        },
      };
      console.info("Current tailor application documents.", {
        adminUid,
        tailorUid,
        documents: reviewDocuments,
      });

      if (!tailorSnapshot.exists()) {
        throw applicationReviewError("tailors/{uid}", "Tailor profile does not exist.");
      }

      if (!userSnapshot.exists() || userData.role !== "tailor") {
        throw applicationReviewError("users/{uid}", "Tailor user profile is missing or invalid.");
      }

      if (tailorData.ownerId !== tailorUid) {
        throw applicationReviewError("tailors/{uid}", "Tailor profile owner does not match this application.");
      }

      if (!applicationSnapshot.exists()) {
        throw applicationReviewError("tailorVerifications/{uid}", "Tailor verification application not found.");
      }

      if (userData.uid !== tailorUid) {
        throw applicationReviewError("users/{uid}", "Tailor user profile owner does not match this application.");
      }
      if (applicationData.ownerId !== tailorUid) {
        throw applicationReviewError("tailorVerifications/{uid}", "Application owner does not match this tailor.");
      }
      if (tailorData.verificationStatus !== "pending") {
        const detail = tailorData.verificationStatus === "approved"
          ? "This tailor is already approved."
          : tailorData.verificationStatus === "rejected"
            ? "This tailor is already rejected."
            : `The tailor profile has an invalid review status: ${tailorData.verificationStatus || "missing"}.`;
        throw applicationReviewError("tailors/{uid}", detail);
      }
      if (applicationData.verificationStatus !== "pending") {
        const detail = applicationData.verificationStatus === "approved"
          ? "This application is already approved."
          : applicationData.verificationStatus === "rejected"
            ? "This application is already rejected."
            : `The application has an invalid review status: ${applicationData.verificationStatus || "missing"}.`;
        throw applicationReviewError("tailorVerifications/{uid}", detail);
      }
      if (
        userData.approvalStatus !== undefined &&
        userData.approvalStatus !== "pending"
      ) {
        const detail = userData.approvalStatus === "approved"
          ? "This tailor is already approved."
          : userData.approvalStatus === "rejected"
            ? "This tailor is already rejected."
            : `The user profile has an invalid approval status: ${userData.approvalStatus || "missing"}.`;
        throw applicationReviewError("users/{uid}", detail);
      }

      const batch = writeBatch(db);

      batch.update(tailorRef, {
        verificationStatus: status,
        updatedAt: serverTimestamp(),
      });

      batch.update(userRef, {
        approvalStatus: status,
        updatedAt: serverTimestamp(),
      });

      batch.update(applicationRef, {
        verificationStatus: status,
        updatedAt: serverTimestamp(),
      });

      await batch.commit();

      showToast(`Application ${status}.`, "success");
    } catch (error) {
      const errorCode = error.code || "unknown";
      console.error(`Tailor application ${status} failed.`, {
        operation: status,
        adminUid,
        tailorUid,
        documents: reviewDocuments,
        failedDocument: error.reviewDocument ||
          (errorCode === "permission-denied"
            ? "Firestore rejected one or more batch writes; see the logged document states."
            : "Authentication, server read, or setup before the batch commit"),
        message: error.message,
        code: errorCode,
      });
      const message = errorCode === "permission-denied"
        ? "Permission denied. Confirm your admin claims, deployed rules, and that all three documents are consistent."
        : ["unavailable", "deadline-exceeded", "network-request-failed"].includes(errorCode)
          ? "Network error: Firestore is unavailable. Check your connection and try again."
          : error.message || "An unexpected error occurred.";
      showToast(`Could not ${status === "approved" ? "approve" : "reject"} this application: ${message}`, "error");
    } finally {
      if (button.isConnected) setButtonLoading(button, false);
      card?.querySelectorAll("button[data-action='approve'], button[data-action='reject']")
        .forEach((actionButton) => { actionButton.disabled = false; });
    }
  });

  document.querySelector("[data-close-details]")?.addEventListener("click", () => {
    detailsDialog?.close();
  });

  function listenToCount(collectionName, field, value, metric) {
    const countQuery = query(
      collection(db, collectionName),
      where(field, "==", value)
    );
    onSnapshot(countQuery, (snapshot) => {
      setMetricValue(metric, String(snapshot.size));
    }, (error) => {
      setMetricError(metric, error.message);
    });
  }
async function loadMeasurementStatistics() {
            const totalElement = document.querySelector("#stat-measurement-total");
            const verifiedElement = document.querySelector("#stat-measurement-verified");
            const unverifiedElement = document.querySelector("#stat-measurement-unverified");
            const recentContainer = document.querySelector("#measurement-recent-profiles");
            const recentMessage = document.querySelector("#measurement-recent-message");
            try {
              let sourceRef = collectionGroup(db, "measurementProfiles");
              let totalSnapshot;
              let verifiedSnapshot;
              let recentSnapshot;
              try {
                const verifiedQuery = query(
                  sourceRef,
                  where("verificationStatus", "==", "verified")
                );
                [totalSnapshot, verifiedSnapshot, recentSnapshot] = await Promise.all([
                  getCountFromServer(sourceRef),
                  getCountFromServer(verifiedQuery),
                  getDocs(query(sourceRef, orderBy("createdAt", "desc"), limit(5)))
                ]);
              } catch (cgError) {
                console.warn("Falling back to legacy measurements collection:", cgError?.code || cgError?.message);
                sourceRef = collection(db, "measurements");
                const verifiedQuery = query(
                  sourceRef,
                  where("verificationStatus", "==", "verified")
                );
                [totalSnapshot, verifiedSnapshot, recentSnapshot] = await Promise.all([
                  getCountFromServer(sourceRef),
                  getCountFromServer(verifiedQuery),
                  getDocs(query(sourceRef, orderBy("createdAt", "desc"), limit(5)))
                ]);
              }
              const total = totalSnapshot.data().count;
              const verified = verifiedSnapshot.data().count;
              if (totalElement) totalElement.textContent = String(total);
              if (verifiedElement) verifiedElement.textContent = String(verified);
              if (unverifiedElement) unverifiedElement.textContent = String(Math.max(0, total - verified));
              if (!recentSnapshot.size) {
                if (recentMessage) recentMessage.textContent = "No measurement profiles have been created.";
                return;
              }
              if (recentMessage) recentMessage.textContent = `${recentSnapshot.size} most recently created profiles.`;
              if (recentContainer) {
                recentContainer.innerHTML = recentSnapshot.docs.map((profileDocument) => {
                  const profile = profileDocument.data();
                  return `<article class="admin-application-card"><h3>${escapeHtml(profile.profileName || "Measurement profile")}</h3><dl>
                    <div><dt>Customer UID</dt><dd>${escapeHtml(profile.customerId || "Unavailable")}</dd></div>
                    <div><dt>Profile type</dt><dd>${escapeHtml(profile.dressType || "Not specified")}</dd></div>
                    <div><dt>Verification</dt><dd>${escapeHtml(profile.verificationStatus || "unverified")}</dd></div>
                    <div><dt>Created</dt><dd>${escapeHtml(formatApplicationDate(profile.createdAt))}</dd></div>
                  </dl></article>`;
                }).join("");
              }
            } catch (error) {
              console.error("Measurement statistics could not be loaded:", error);
              ["measurement-total", "measurement-verified", "measurement-unverified"].forEach((metric) => {
                const element = document.querySelector(`#stat-${metric}`);
                const errorElement = document.querySelector(`#error-${metric}`);
                if (element) element.textContent = "Unavailable";
                if (errorElement) {
                  errorElement.hidden = false;
                  errorElement.textContent = `Could not load data: ${error.message}`;
                }
              });
              if (recentMessage) recentMessage.textContent = `Recent profiles could not be loaded: ${error.message}`;
              if (recentContainer) recentContainer.replaceChildren();
            }
          }

  function listenToGrossTransactions() {
    const paymentsQuery = query(
      collection(db, "payments"),
      where("status", "in", successfulPaymentStatuses),
    );
    onSnapshot(
      paymentsQuery,
      (snapshot) => {
        try {
          const total = snapshot.docs.reduce((sum, paymentDocument) => {
            const amount = paymentDocument.data().amount;
            if (
              typeof amount !== "number" ||
              !Number.isFinite(amount) ||
              amount < 0
            ) {
              throw new Error(
                `Payment ${paymentDocument.id} has no valid numeric amount.`,
              );
            }
            return sum + amount;
          }, 0);
          setMetricValue("gross", formatCurrency(total));
        } catch (error) {
          setMetricError("gross", error.message);
        }
      },
      (error) => {
        setMetricError("gross", error.message);
      },
    );
  }

  function listenToAdditionalMarketplaceMetrics() {
    listenToCount("tailors", "verificationStatus", "approved", "approved-tailors");
    listenToCount("tailorVerifications", "verificationStatus", "rejected", "rejected");
    onSnapshot(collection(db, "designs"), (snapshot) => {
      setMetricValue("total-designs", String(snapshot.size));
    }, (error) => setMetricError("total-designs", error.message));
    const bookingMetrics = [
      ["total-bookings", null],
      ["pending-bookings", ["Booking Received"]],
      ["active-orders", ["Accepted", "Quotation Sent", "Awaiting Payment", "In Progress", "Ready for Delivery"]],
      ["completed-orders", ["Completed", "Delivered"]],
      ["cancelled-bookings", ["Cancelled"]],
    ];
    bookingMetrics.forEach(([metric, statuses]) => {
      const bookingQuery = statuses
        ? query(collection(db, "bookings"), where("status", "in", statuses))
        : collection(db, "bookings");
      onSnapshot(bookingQuery, (snapshot) => {
        setMetricValue(metric, String(snapshot.size));
      }, (error) => {
        setMetricError(metric, error.message);
      });
    });
    onSnapshot(collection(db, "commissions"), (snapshot) => {
      try {
        const total = snapshot.docs.reduce((sum, entry) => {
          const data = entry.data();
          const amount = Number(data.amount ?? data.commissionAmount);
          if (!Number.isFinite(amount) || amount < 0) {
            throw new Error(`Commission ${entry.id} has no valid amount.`);
          }
          return sum + amount;
        }, 0);
        setMetricValue("platform-commission", formatCurrency(total));
      } catch (error) {
        setMetricError("platform-commission", error.message);
      }
    }, (error) => setMetricError("platform-commission", error.message));
  }
          
function listenToPendingApplications() {
  const pendingQuery = query(
    collection(db, "tailorVerifications"),
    where("verificationStatus", "==", "pending")
  );

  onSnapshot(pendingQuery, async (snapshot) => {
    const readVersion = ++pendingReadVersion;

    setMetricValue("pending", String(snapshot.size));

    if (applicationMessage) {
      applicationMessage.textContent = "Loading verification applications...";
    }

    try {
      const applications = await Promise.all(
        snapshot.docs.map(async (applicationDoc) => {
          const uid = applicationDoc.id;
          const application = applicationDoc.data();

          const userSnapshot = await getDoc(doc(db, "users", uid));

          const [tailorSnapshot, filesSnapshot] = await Promise.all([
            getDoc(doc(db, "tailors", uid)),
            getDocs(collection(db, "tailorVerifications", uid, "files")),
          ]);

          const personal = application.personalDetails || {};
          const business = application.businessDetails || {};
          const professional = application.professionalDetails || {};
          const address = application.addressDetails || {};

          const userData = userSnapshot.exists() ? userSnapshot.data() : {};
          const tailorData = tailorSnapshot.exists() ? tailorSnapshot.data() : {};

          const files = filesSnapshot.docs.map((fileDoc) => ({
            id: fileDoc.id,
            ...fileDoc.data(),
          }));

          return {
            uid,
            verificationStatus: application.verificationStatus || "unknown",
            tailorStatus: tailorData.verificationStatus || "unknown",
            approvalStatus: userData.approvalStatus || "not submitted",
            name: personal.fullName || userData.fullName || "Not provided",
            email: personal.email || userData.email || tailorData.email || "Not provided",
            phone: personal.phone || userData.phone || tailorData.phone || "Not provided",

            // Profile image
            profileImage:
              personal.profileImageUrl ||
              personal.profileImage ||
              personal.profile_photo ||
              userData.profileImageUrl ||
              userData.photoURL ||
              userData.profile_photo ||
              files.find(
                (file) =>
                  ["profile_photo", "profilephoto"].includes(
                    (file.category || "").toLowerCase(),
                  ) && (file.contentType || "").startsWith("image/"),
              )?.dataUrl ||
              "",
            businessName: business.shopName || tailorData.shopName || "Not provided",
            city: address.city || tailorData.city || "Not provided",
            state: address.state || tailorData.state || "Not provided",
            address: address.businessAddress || tailorData.address || "Not provided",
            district: address.district || "Not provided",
            pincode: address.pincode || tailorData.pincode || "Not provided",
            experience: professional.experience ?? tailorData.experience ?? "Not provided",
            specializations: professional.specializations || tailorData.specializations?.join(", ") || "Not provided",
            services: Array.isArray(business.services)
              ? business.services.join(", ")
              : business.services || tailorData.services?.join(", ") || "Not provided",
            pricing: business.pricing || tailorData.pricing || "Not provided",
            applicationDate: application.createdAt || null,
            profileExists: userSnapshot.exists(),

            files: filesSnapshot.docs.map((fileDoc) => ({
              id: fileDoc.id,
              ...fileDoc.data(),
            })),
          };
        })
      );

      if (readVersion !== pendingReadVersion) return;

      applicationsByUid.clear();

      applications.forEach((application) => {
        applicationsByUid.set(application.uid, application);
      });

      renderApplications(
        applications,
        applicationsElement,
        applicationMessage
      );

    } catch (error) {
      console.error("Verification applications loading error:", error);

      if (applicationMessage) {
        applicationMessage.textContent =
          `Could not load applications: ${error.message}`;
      }

      if (applicationsElement) {
        applicationsElement.replaceChildren();
      }
    }
  }, (error) => {
    console.error(error);

    setMetricError("pending", error.message);

    if (applicationMessage) {
      applicationMessage.textContent =
        `Could not load applications: ${error.message}`;
    }
  });
}


function renderApplications(applications, container, message) {
  if (!container) return;
  if (!applications.length) {
    container.innerHTML = '<div class="empty-state admin-empty-state"><h3>No pending applications</h3><p>New applications will appear here.</p></div>';
    if (message) message.textContent = "No pending applications right now.";
    return;
  }

  container.innerHTML = applications.map((application) => `
    <article class="admin-application-card">
      <h3>${escapeHtml(application.businessName)}</h3>
      <dl>
        <div><dt>Tailor</dt><dd>${escapeHtml(application.name)}</dd></div>
        <div><dt>Email</dt><dd>${escapeHtml(application.email)}</dd></div>
        <div><dt>Phone</dt><dd>${escapeHtml(application.phone)}</dd></div>
        <div><dt>Location</dt><dd>${escapeHtml([application.city, application.state].filter((value) => value !== "Not provided").join(", ") || "Not provided")}</dd></div>
        <div><dt>Applied</dt><dd>${escapeHtml(formatApplicationDate(application.applicationDate))}</dd></div>
      </dl>
      ${application.profileExists ? "" : '<p class="admin-application-warning">The matching user profile is missing; this application cannot be approved or rejected until it is restored.</p>'}
      <div class="admin-application-actions">
        <button class="btn btn-secondary" type="button" data-action="view" data-uid="${escapeHtml(application.uid)}">View details</button>
        <button class="btn btn-primary" type="button" data-action="approve" data-uid="${escapeHtml(application.uid)}" ${application.profileExists ? "" : "disabled"}>Approve</button>
        <button class="btn btn-secondary" type="button" data-action="reject" data-uid="${escapeHtml(application.uid)}" ${application.profileExists ? "" : "disabled"}>Reject</button>
      </div>
    </article>
  `).join("");
  if (message) message.textContent = `${applications.length} pending application${applications.length === 1 ? "" : "s"}.`;
  if (window.lucide) window.lucide.createIcons();
}


function showApplicationDetails(application, dialog, content) {
  if (!dialog || !content) return;

  const statusHTML = `
    <section class="verification-detail-section">
      <h3>Verification Status</h3>
      <dl>
        <div><dt>Application</dt><dd>${escapeHtml(application.verificationStatus)}</dd></div>
        <div><dt>Tailor profile</dt><dd>${escapeHtml(application.tailorStatus)}</dd></div>
        <div><dt>User approval</dt><dd>${escapeHtml(application.approvalStatus)}</dd></div>
      </dl>
    </section>
  `;

  const sections = [
    {
      title: "Personal Details",
      fields: [
        ["Full Name", application.name],
        ["Email", application.email],
        ["Phone", application.phone],
      ],
      image: application.profileImage,
    },
    {
      title: "Business Details",
      fields: [
        ["Shop Name", application.businessName],
        ["Services offered", application.services],
        ["Pricing", application.pricing],
      ],
    },
    {
      title: "Professional Details",
      fields: [
        ["Experience", application.experience],
        ["Specializations", application.specializations],
      ],
    },
    {
      title: "Business Address",
      fields: [
        ["Address", application.address],
        ["City", application.city],
        ["District", application.district],
        ["State", application.state],
        ["PIN Code", application.pincode],
      ],
    },
  ];

  const sectionHTML = sections
    .map(
      (section) => `
    <section class="verification-detail-section">
      <h3>${escapeHtml(section.title)}</h3>

      ${
        section.image
          ? `
        <div class="personal-details-layout">
          <img
            src="${escapeHtml(section.image)}"
            alt="Tailor profile photo"
            class="admin-profile-image"
          >

          <dl>
            ${section.fields
              .map(
                ([label, value]) => `
              <div>
                <dt>${escapeHtml(label)}</dt>
                <dd>${escapeHtml(String(value ?? "Not provided"))}</dd>
              </div>
            `,
              )
              .join("")}
          </dl>
        </div>
      `
          : `
        <dl>
          ${section.fields
            .map(
              ([label, value]) => `
            <div>
              <dt>${escapeHtml(label)}</dt>
              <dd>${escapeHtml(String(value ?? "Not provided"))}</dd>
            </div>
          `,
            )
            .join("")}
        </dl>
      `
      }
    </section>
  `,
    )
    .join("");


const filesHTML = application.files
  .filter((file) => {
    const category = (file.category || "").toLowerCase().trim();
    return !["profile_photo", "profilephoto"].includes(category);
  })
  .map((file) => {
    const safeName = escapeHtml(file.fileName || "Document");
    const safeCategory = escapeHtml(file.category || "Document");

    const isImage = (file.contentType || "").startsWith("image/");
    const isPDF = file.contentType === "application/pdf";

    let preview = "";

    if (isImage && file.dataUrl) {
      preview = `
        <img
          src="${escapeHtml(file.dataUrl)}"
          alt="${safeName}"
          class="verification-file-image"
        >
      `;
    } else if (isPDF && file.dataUrl) {
      preview = `
        <a href="${escapeHtml(file.dataUrl)}" target="_blank" rel="noopener">
          View PDF document
        </a>
      `;
    }

    return `
      <article class="verification-file-card">
        <div class="verification-file-category">${safeCategory}</div>
        <p class="verification-file-name">${safeName}</p>
        <div class="verification-file-preview">
          ${preview}
        </div>
      </article>
    `;
  })
  .join("");


  content.innerHTML = `
    ${statusHTML}
    ${sectionHTML}

    <section class="verification-detail-section">
      <h3>Uploaded Verification Documents</h3>
      <div class="verification-file-grid">
        ${filesHTML || "<p>No documents uploaded.</p>"}
      </div>
    </section>
  `;

  dialog.showModal();
}

function formatApplicationDate(value) {
  if (!value) return "Not provided";
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return "Not provided";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function setMetricValue(metric, value) {
  const element = document.querySelector(`#stat-${metric}`);
  const errorElement = document.querySelector(`#error-${metric}`);
  if (element) element.textContent = value;
  if (errorElement) {
    errorElement.hidden = true;
    errorElement.textContent = "";
  }
}

function setMetricError(metric, message) {
  const element = document.querySelector(`#stat-${metric}`);
  const errorElement = document.querySelector(`#error-${metric}`);
  if (element) element.textContent = "Unavailable";
  if (errorElement) {
    errorElement.hidden = false;
    errorElement.textContent = `Could not load data: ${message}`;
  }
}
}