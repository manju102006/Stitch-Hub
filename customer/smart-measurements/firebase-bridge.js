import { auth, db } from "../../js/firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const CANONICAL_SUBCOLLECTION = "measurementProfiles";
const LEGACY_COLLECTION = "measurements";

function userProfilesCollection(uid) {
  return collection(db, "users", uid, CANONICAL_SUBCOLLECTION);
}

function userProfileDoc(uid, profileId) {
  return doc(db, "users", uid, CANONICAL_SUBCOLLECTION, profileId);
}

function toMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.toDate === "function") return value.toDate().getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeNumericMap(input) {
  const out = {};
  if (!isPlainObject(input)) return out;
  for (const [key, raw] of Object.entries(input)) {
    if (raw === null || raw === undefined || raw === "") continue;
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0 && num <= 300) {
      out[key] = num;
    }
  }
  return out;
}

function sanitizeStringMap(input) {
  const out = {};
  if (!isPlainObject(input)) return out;
  for (const [key, raw] of Object.entries(input)) {
    if (raw === null || raw === undefined) continue;
    out[key] = String(raw);
  }
  return out;
}

function normalizeUnit(value) {
  return value === "in" ? "in" : "cm";
}

function normalizeVerificationStatus(profile) {
  const valid = ["unverified", "partially-verified", "verified"];
  if (valid.includes(profile.verificationStatus)) {
    return profile.verificationStatus;
  }
  if (profile.verifiedByCustomer === true) {
    return "partially-verified";
  }
  return "unverified";
}

function normalizeHeightCm(value) {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 100 || num > 230) return null;
  return num;
}

let authReadyResolved = false;
let authReadyPromise = new Promise((resolve) => {
  const unsubscribe = onAuthStateChanged(auth, (user) => {
    authReadyResolved = true;
    unsubscribe();
    resolve(user);
  });
  setTimeout(() => {
    if (!authReadyResolved) {
      authReadyResolved = true;
      resolve(auth.currentUser);
    }
  }, 4000);
});

async function getReadyAuthUser() {
  if (auth.currentUser) return auth.currentUser;
  if (!authReadyResolved) {
    return authReadyPromise;
  }
  return auth.currentUser;
}

function stripUndefined(obj) {
  if (!isPlainObject(obj)) return obj;
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    out[key] = isPlainObject(value) ? stripUndefined(value) : value;
  }
  return out;
}

function formatFirestoreError(error, fallback) {
  const code = error?.code || "";
  let message = fallback;
  if (code === "permission-denied") {
    message = "Permission denied. Please make sure you are signed in to the correct customer account and that your measurement profile details are valid.";
  } else if (code === "unauthenticated") {
    message = "Please sign in to access your measurement profiles.";
  } else if (code === "unavailable") {
    message = "Unable to reach StitchHub servers right now. Check your internet connection and try again.";
  } else if (error?.message) {
    message = error.message;
  }
  const wrapped = new Error(message);
  wrapped.code = code;
  wrapped.cause = error;
  return wrapped;
}

function deriveConfidenceStatus(profile, measurements) {
  if (isPlainObject(profile.confidenceStatus)) {
    return sanitizeStringMap(profile.confidenceStatus);
  }
  const out = {};
  const sources = isPlainObject(profile.measurementSources) ? profile.measurementSources : {};
  for (const key of Object.keys(measurements)) {
    const src = sources[key];
    if (src === "customer-verified" || (profile.verifiedByCustomer && (src === "manual" || src === "edited_estimate"))) {
      out[key] = "customer-verified";
    } else if (src === "camera_estimate" || src === "pose-landmarks") {
      out[key] = "low";
    } else {
      out[key] = "unverified";
    }
  }
  return out;
}

function buildCanonicalProfilePayload(profile, uid, { forUpdate = false, existingData = null } = {}) {
  const rawName = String(profile.profileName ?? profile.name ?? "").trim();
  if (!rawName) {
    throw new Error("Enter a profile name before saving.");
  }
  const profileName = rawName.slice(0, 100);

  const dressType = String(profile.dressType ?? profile.garment ?? "").trim().slice(0, 60);
  if (!dressType) {
    throw new Error("Select a dress type before saving.");
  }

  const measurementUnit = normalizeUnit(profile.measurementUnit ?? profile.unit);
  const measurements = sanitizeNumericMap(profile.measurements);
  if (!Object.keys(measurements).length) {
    throw new Error("Add at least one valid measurement before saving.");
  }

  const heightCm = normalizeHeightCm(profile.heightCm ?? profile.height);
  const calibrationHeightCm = normalizeHeightCm(profile.calibrationHeightCm ?? profile.heightCm ?? profile.height);
  const measurementSources = sanitizeStringMap(profile.measurementSources);
  const confidenceStatus = deriveConfidenceStatus(profile, measurements);
  const verificationStatus = normalizeVerificationStatus(profile);
  const estimatedMeasurements = sanitizeNumericMap(
    profile.estimatedMeasurements ?? profile.originalEstimates,
  );
  const avatarParameters = isPlainObject(profile.avatarParameters)
    ? {
        ...stripUndefined(profile.avatarParameters),
        heightCm: normalizeHeightCm(profile.avatarParameters.heightCm ?? heightCm),
        measurementUnit: normalizeUnit(profile.avatarParameters.measurementUnit ?? measurementUnit),
        measurements: { ...measurements },
      }
    : {
        heightCm,
        measurementUnit,
        measurements: { ...measurements },
      };

  const payload = {
    customerId: uid,
    profileName,
    dressType,
    measurementUnit,
    measurements,
    heightCm,
    measurementSources,
    confidenceStatus,
    verificationStatus,
    avatarParameters,
    estimatedMeasurements,
    rawPhotosUploaded: false,
    updatedAt: serverTimestamp(),
  };

  if (calibrationHeightCm !== null) {
    payload.calibrationHeightCm = calibrationHeightCm;
  }
  if (typeof profile.measurementDate === "string" && profile.measurementDate.trim()) {
    payload.measurementDate = profile.measurementDate.trim();
  }
  if (profile.avatarGender === "female" || profile.avatarGender === "male") {
    payload.avatarGender = profile.avatarGender;
  }
  if (typeof profile.avatarModel === "string") {
    payload.avatarModel = profile.avatarModel;
  }
  if (typeof profile.avatarType === "string") {
    payload.avatarType = profile.avatarType;
  }
  if (typeof profile.avatarMorphTargetsApplied === "boolean") {
    payload.avatarMorphTargetsApplied = profile.avatarMorphTargetsApplied;
  }
  if (typeof profile.avatarMorphTargetsCount === "number" && Number.isFinite(profile.avatarMorphTargetsCount)) {
    payload.avatarMorphTargetsCount = profile.avatarMorphTargetsCount;
  }
  if (typeof profile.measurementSourceType === "string") {
    payload.measurementSourceType = profile.measurementSourceType;
  }
  if (typeof profile.method === "string") {
    payload.method = profile.method;
  }
  if (isPlainObject(profile.suggestedSize)) {
    payload.suggestedSize = stripUndefined(profile.suggestedSize);
  } else if (profile.suggestedSize === null) {
    payload.suggestedSize = null;
  }
  if (typeof profile.scanMode === "string") {
    payload.scanMode = profile.scanMode;
  }
  if (typeof profile.posesCaptured === "number" && Number.isFinite(profile.posesCaptured)) {
    payload.posesCaptured = profile.posesCaptured;
  }
  if (typeof profile.verifiedByCustomer === "boolean") {
    payload.verifiedByCustomer = profile.verifiedByCustomer;
  }
  if (profile.migratedFromLegacy === true) {
    payload.migratedFromLegacy = true;
  }

  if (forUpdate && existingData) {
    const previousEntry = {
      profileName: existingData.profileName || "",
      dressType: existingData.dressType || "",
      measurementUnit: normalizeUnit(existingData.measurementUnit),
      measurements: { ...(existingData.measurements || {}) },
      estimatedMeasurements: { ...(existingData.estimatedMeasurements || {}) },
      verificationStatus: existingData.verificationStatus || "unverified",
      recordedAt: new Date().toISOString(),
    };
    const priorHistory = Array.isArray(existingData.measurementHistory)
      ? existingData.measurementHistory
      : [];
    payload.measurementHistory = [...priorHistory, previousEntry].slice(-10);
    // Preserve immutable ownership and createdAt on updates.
    delete payload.customerId;
  } else {
    payload.measurementHistory = Array.isArray(profile.measurementHistory)
      ? profile.measurementHistory.slice(-10)
      : [];
  }

  return payload;
}

function normalizeProfileFromFirestore(id, data, fallbackUid = "") {
  const measurementUnit = normalizeUnit(data.measurementUnit ?? data.unit);
  const dressType = data.dressType || data.garment || "General";
  const profileName = data.profileName || data.name || "Measurement profile";
  const heightCm = normalizeHeightCm(data.heightCm ?? data.height);
  const estimatedMeasurements = isPlainObject(data.estimatedMeasurements)
    ? { ...data.estimatedMeasurements }
    : isPlainObject(data.originalEstimates)
      ? { ...data.originalEstimates }
      : {};
  const createdAtMs = toMillis(data.createdAt) || Date.now();
  const updatedAtMs = toMillis(data.updatedAt) || createdAtMs;

  return {
    ...data,
    id,
    customerId: data.customerId || data.ownerUid || fallbackUid,
    // Canonical fields
    profileName,
    dressType,
    measurementUnit,
    measurements: isPlainObject(data.measurements) ? { ...data.measurements } : {},
    heightCm,
    estimatedMeasurements,
    measurementSources: isPlainObject(data.measurementSources) ? { ...data.measurementSources } : {},
    confidenceStatus: isPlainObject(data.confidenceStatus) ? { ...data.confidenceStatus } : {},
    verificationStatus: normalizeVerificationStatus(data),
    avatarParameters: isPlainObject(data.avatarParameters) ? { ...data.avatarParameters } : null,
    // UI convenience aliases used by Smart Measurements Studio
    name: profileName,
    garment: dressType,
    unit: measurementUnit,
    height: heightCm,
    originalEstimates: estimatedMeasurements,
    createdAt: createdAtMs,
    updatedAt: updatedAtMs,
    cloudSynced: true,
  };
}

async function migrateLegacyProfilesForUser(uid, canonicalIds) {
  let legacyDocs = [];
  try {
    const legacySnap = await getDocs(
      query(collection(db, LEGACY_COLLECTION), where("customerId", "==", uid)),
    );
    legacyDocs = legacySnap.docs;
  } catch (err) {
    // Legacy collection may be empty or restricted; do not block canonical reads.
    console.warn("Legacy measurement check skipped:", err?.code || err?.message);
    return [];
  }

  const migrated = [];
  for (const legacyDoc of legacyDocs) {
    if (canonicalIds.has(legacyDoc.id)) continue;
    const data = legacyDoc.data();
    if (!data || data.customerId !== uid || !isPlainObject(data.measurements) || !Object.keys(data.measurements).length) {
      continue;
    }
    try {
      const payload = buildCanonicalProfilePayload(
        { ...data, migratedFromLegacy: true },
        uid,
        { forUpdate: false },
      );
      const preservedCreatedAt =
        data.createdAt && typeof data.createdAt.toMillis === "function"
          ? data.createdAt
          : serverTimestamp();
      await setDoc(userProfileDoc(uid, legacyDoc.id), {
        ...payload,
        customerId: uid,
        createdAt: preservedCreatedAt,
        updatedAt: serverTimestamp(),
      });
      canonicalIds.add(legacyDoc.id);
      migrated.push(normalizeProfileFromFirestore(legacyDoc.id, {
        ...payload,
        createdAt: data.createdAt || Date.now(),
        updatedAt: Date.now(),
      }, uid));
    } catch (err) {
      console.warn(`Could not migrate legacy profile ${legacyDoc.id}:`, err?.code || err?.message);
    }
  }
  return migrated;
}

// 1. Expose current signed-in user (no secrets exposed)
window.stitchHubGetAuthUser = () => {
  const user = auth.currentUser;
  if (!user) return null;
  return {
    uid: user.uid,
    displayName: user.displayName || "",
    email: user.email || "",
  };
};

// 2. Save / update a measurement profile under users/{uid}/measurementProfiles/{profileId}
window.stitchHubSaveMeasurementProfile = async (profile) => {
  const user = await getReadyAuthUser();
  if (!user) {
    console.warn("stitchHubSaveMeasurementProfile: no authenticated Firebase user.");
    throw formatFirestoreError(
      { code: "unauthenticated" },
      "Please sign in to save measurements to your account.",
    );
  }

  try {
    const profileId =
      typeof profile.id === "string" && profile.id.trim()
        ? profile.id.trim()
        : doc(userProfilesCollection(user.uid)).id;
    const profileRef = userProfileDoc(user.uid, profileId);
    console.info("Saving measurement profile to Firestore:", {
      uid: user.uid,
      path: `users/${user.uid}/measurementProfiles/${profileId}`,
    });
    const existingSnap = await getDoc(profileRef);

    if (existingSnap.exists()) {
      const existingData = existingSnap.data();
      if (existingData.customerId && existingData.customerId !== user.uid) {
        throw formatFirestoreError(
          { code: "permission-denied" },
          "You do not have permission to edit another customer's measurement profile.",
        );
      }
      const updatePayload = buildCanonicalProfilePayload(profile, user.uid, {
        forUpdate: true,
        existingData,
      });
      await updateDoc(profileRef, updatePayload);
      return normalizeProfileFromFirestore(
        profileId,
        {
          ...existingData,
          ...updatePayload,
          customerId: user.uid,
          createdAt: existingData.createdAt,
          updatedAt: Date.now(),
        },
        user.uid,
      );
    }

    const createPayload = buildCanonicalProfilePayload(profile, user.uid, {
      forUpdate: false,
    });
    await setDoc(profileRef, {
      ...createPayload,
      customerId: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return normalizeProfileFromFirestore(
      profileId,
      {
        ...createPayload,
        customerId: user.uid,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      user.uid,
    );
  } catch (error) {
    throw formatFirestoreError(error, "Could not save your measurement profile.");
  }
};

// 3. Load all saved measurement profiles for the signed-in customer
window.stitchHubLoadMeasurementProfiles = async () => {
  const user = await getReadyAuthUser();
  if (!user) return [];

  try {
    let snap;
    try {
      snap = await getDocs(
        query(userProfilesCollection(user.uid), orderBy("updatedAt", "desc")),
      );
    } catch (orderError) {
      // Fallback if any legacy/partial document lacks updatedAt
      if (orderError?.code === "permission-denied" || orderError?.code === "unauthenticated") {
        throw orderError;
      }
      snap = await getDocs(userProfilesCollection(user.uid));
    }

    const canonicalIds = new Set();
    const results = snap.docs.map((d) => {
      canonicalIds.add(d.id);
      return normalizeProfileFromFirestore(d.id, d.data(), user.uid);
    });

    // Safely migrate any unmigrated legacy top-level `measurements` docs owned by this user
    const migrated = await migrateLegacyProfilesForUser(user.uid, canonicalIds);
    const combined = [...results, ...migrated];
    combined.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    return combined;
  } catch (error) {
    throw formatFirestoreError(error, "Could not load your saved measurement profiles.");
  }
};

// 4. Fetch a single canonical measurement profile for the signed-in customer
window.stitchHubGetMeasurementProfile = async (profileId) => {
  const user = auth.currentUser;
  if (!user) {
    throw formatFirestoreError(
      { code: "unauthenticated" },
      "Please sign in to view your measurement profile.",
    );
  }
  if (!profileId || typeof profileId !== "string") {
    throw new Error("A valid measurement profile ID is required.");
  }
  try {
    const snap = await getDoc(userProfileDoc(user.uid, profileId));
    if (!snap.exists()) return null;
    const data = snap.data();
    if (data.customerId !== user.uid) {
      throw formatFirestoreError(
        { code: "permission-denied" },
        "You do not have permission to access this measurement profile.",
      );
    }
    return normalizeProfileFromFirestore(snap.id, data, user.uid);
  } catch (error) {
    throw formatFirestoreError(error, "Could not load the selected measurement profile.");
  }
};

// 5. Delete a saved measurement profile (and its legacy copy if migrated)
window.stitchHubDeleteMeasurementProfile = async (profileId) => {
  const user = auth.currentUser;
  if (!user) {
    throw formatFirestoreError(
      { code: "unauthenticated" },
      "Please sign in to delete your measurement profile.",
    );
  }
  if (!profileId || typeof profileId !== "string") {
    throw new Error("A valid measurement profile ID is required.");
  }
  try {
    await deleteDoc(userProfileDoc(user.uid, profileId));
    // Also clean up any matching legacy copy owned by this user so it does not re-migrate.
    try {
      const legacyRef = doc(db, LEGACY_COLLECTION, profileId);
      const legacySnap = await getDoc(legacyRef);
      if (legacySnap.exists() && legacySnap.data().customerId === user.uid) {
        await deleteDoc(legacyRef);
      }
    } catch {
      // Non-fatal if legacy doc does not exist or is already deleted.
    }
  } catch (error) {
    throw formatFirestoreError(error, "Could not delete your measurement profile.");
  }
};

// 6. Bookings lock measurement snapshots at creation time so edits cannot alter existing orders.
window.stitchHubAttachProfileToBooking = async (bookingId) => {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in to use your measurement profiles.");
  if (!bookingId) throw new Error("Booking ID is required.");
  throw new Error(
    "For accuracy, measurement snapshots are locked when a booking is created and cannot be overwritten later. Please choose this profile when creating a new booking.",
  );
};

// 7. Customer view: fetch tailor correction requests linked to customer's bookings
window.stitchHubGetCorrectionRequests = async () => {
  const user = auth.currentUser;
  if (!user) return [];

  try {
    const bookingsSnap = await getDocs(
      query(collection(db, "bookings"), where("customerId", "==", user.uid)),
    );
    const results = [];
    for (const bDoc of bookingsSnap.docs) {
      try {
        const corrSnap = await getDocs(
          query(
            collection(db, "bookings", bDoc.id, "measurementCorrections"),
            where("status", "==", "open"),
          ),
        );
        corrSnap.docs.forEach((cDoc) => {
          results.push({ id: cDoc.id, bookingId: bDoc.id, ...cDoc.data() });
        });
      } catch {
        // Subcollection may not have rules/documents yet; skip cleanly.
      }
    }
    return results;
  } catch (err) {
    console.warn("Could not load correction requests:", err?.code || err?.message);
    return [];
  }
};

// 8. Tailor dashboard helper: read measurement snapshot for an assigned booking
window.stitchHubGetBookingMeasurementsForTailor = async (bookingId) => {
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in as a tailor to view booking measurements.");
  const snap = await getDoc(doc(db, "bookings", bookingId));
  if (!snap.exists()) throw new Error("Booking not found.");
  const data = snap.data();
  if (data.tailorId !== user.uid && data.customerId !== user.uid) {
    throw new Error("Unauthorized: only the assigned tailor can view these measurements.");
  }
  return data.measurementSnapshot || null;
};

// 9. Notify the Smart Measurements UI whenever Firebase auth state changes
onAuthStateChanged(auth, (user) => {
  window.stitchHubRefreshMeasurementsUI?.(user);
});
