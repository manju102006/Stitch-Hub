import { auth, db, isFirebaseConfigured, storage } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFunctions,
  httpsCallable,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  ref,
  uploadBytes,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { escapeHtml, showToast, setButtonLoading } from "./utils.js";
import { compressImageFile } from "./image-utils.js";

let compressedReference = null;
let savedMeasurementProfiles = [];
let measurementListenersBound = false;
let submissionInProgress = false;
let selectedGalleryDesign = null;
// Tailor availability configuration
const BOOKING_WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday"
];

function isDateAvailable(dateValue, availability) {
  if (!dateValue) {
    return {
      available: false,
      message: "Please select a delivery date."
    };
  }

  if (!availability) {
    return {
      available: true,
      message: ""
    };
  }
  const selectedDate = new Date(`${dateValue}T12:00:00`);

  if (Number.isNaN(selectedDate.getTime())) {
    return {
      available: false,
      message: "Invalid delivery date."
    };
  }

  const dayName = BOOKING_WEEKDAYS[selectedDate.getDay()];
  const weeklySchedule = availability.weeklySchedule
    && typeof availability.weeklySchedule === "object"
    && Object.keys(availability.weeklySchedule).length
    ? availability.weeklySchedule
    : null;
  if (weeklySchedule) {
    const day = weeklySchedule[dayName];
    if (!day || day.enabled !== true) {
      return {
        available: false,
        message: `The tailor is unavailable on ${dayName}. Please select another date.`
      };
    }
  } else if (Array.isArray(availability.workingDays) && availability.workingDays.length
    && !availability.workingDays.includes(dayName)) {
    return {
      available: false,
      message: `The tailor is unavailable on ${dayName}. Please select another date.`
    };
  }
  const unavailableDates = Array.isArray(availability.unavailableDates)
    ? availability.unavailableDates
    : [];
  const blocked = unavailableDates.some((entry) =>
    typeof entry === "string" ? entry === dateValue : entry?.date === dateValue
  );
  if (blocked) {
    return {
      available: false,
      message: "The tailor has blocked this date. Please select another date."
    };
  }

  return {
    available: true,
    message: `Available on ${dayName}.`
  };
}

function renderTailorAvailability(availability) {
  const info = document.querySelector("#tailor-availability-info");

  if (!info) {
    console.error(
      "Availability display element #tailor-availability-info not found.",
    );
    return;
  }

  if (!availability) {
    info.innerHTML = `
      <p style="color:var(--muted)">
        This tailor has not published a working schedule yet.
        Please confirm availability with the boutique.
      </p>
    `;
    return;
  }

  const weeklySchedule = availability.weeklySchedule
    && typeof availability.weeklySchedule === "object"
    ? availability.weeklySchedule
    : null;
  const days = weeklySchedule
    ? BOOKING_WEEKDAYS.slice(1).concat(BOOKING_WEEKDAYS[0])
      .filter((day) => weeklySchedule[day]?.enabled)
    : Array.isArray(availability.workingDays) ? availability.workingDays : [];
  const unavailable = Array.isArray(availability.unavailableDates)
    ? availability.unavailableDates
    : [];

  info.innerHTML = `
    <div style="margin-bottom:14px">
      <strong>Working Days</strong>

      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
        ${days.length
          ? days.map((day) => {
              const hours = weeklySchedule?.[day];
              const label = hours?.startTime && hours?.endTime
                ? `${day} ${hours.startTime}–${hours.endTime}`
                : day;
              return `<span class="badge">${escapeHtml(label)}</span>`;
            }).join("")
          : "<span>No working days configured</span>"}
      </div>
    </div>

    <div style="margin-bottom:14px">
      <strong>Working Hours</strong>

      <p style="margin-top:6px">
        ${weeklySchedule
          ? "See the weekday hours above."
          : `${escapeHtml(availability.startTime || "Not specified")} – ${escapeHtml(availability.endTime || "Not specified")}`}
      </p>
    </div>

    <div style="margin-bottom:14px">
      <strong>Unavailable Dates / Holidays</strong>

      <p style="margin-top:6px">
        ${
          unavailable.length
            ? escapeHtml(unavailable.map((entry) =>
                typeof entry === "string" ? entry : `${entry.date}${entry.reason ? ` (${entry.reason})` : ""}`
              ).join(", "))
            : "No holidays currently blocked"
        }
      </p>
    </div>

    <small style="color:var(--muted)">
      Delivery dates must fall on a working day and cannot be a blocked date.
    </small>
  `;

  if (window.lucide) {
    window.lucide.createIcons();
  }
}
function setupDeliveryDateValidation(form, availability) {
  const dateInput = form.elements.namedItem("deliveryDate");
  let validationRequest = 0;

  const validateDate = async () => {
    const requestId = ++validationRequest;
    let result = isDateAvailable(dateInput.value, availability);
    if (result.available && dateInput.value && availability?.deliverySettings?.maxOrdersPerDate) {
      try {
        const capacity = await calculateDeliveryCapacity(
          availability.tailorId || form.elements.namedItem("tailorId").value,
          dateInput.value,
          availability,
        );
        if (capacity && capacity.remaining <= 0) {
          result = {
            available: false,
            message: `This delivery date is fully booked (${capacity.maximum} order maximum).`,
          };
        } else if (capacity) {
          result.message = `${capacity.remaining} of ${capacity.maximum} delivery slots remaining.`;
        }
      } catch (error) {
        console.error("Could not calculate delivery capacity:", error);
        result = {
          available: false,
          message: "Delivery capacity could not be verified. Please try again.",
        };
      }
    }
    if (requestId !== validationRequest) return;

    dateInput.setCustomValidity(
      result.available ? "" : result.message
    );

    let message = form.querySelector("#delivery-date-feedback");

    if (!message) {
      message = document.createElement("small");
      message.id = "delivery-date-feedback";
      message.style.display = "block";
      message.style.marginTop = "6px";
      dateInput.parentElement.appendChild(message);
    }

    message.textContent = result.message;

    message.style.color = result.available
      ? "var(--success, #16803c)"
      : "var(--danger, #b42318)";
  };

  dateInput.addEventListener("change", validateDate);
  dateInput.addEventListener("input", validateDate);

  validateDate();
}

function localDateString(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function timeToMinutes(value) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function formatTime(value) {
  const [hours, minutes] = value.split(":").map(Number);
  const suffix = hours >= 12 ? "PM" : "AM";
  const displayHours = hours % 12 || 12;
  return `${displayHours}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

function minutesToTime(value) {
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function appointmentSlotId(tailorId, dateValue, startTime) {
  return `${tailorId}_${dateValue}_${startTime}`;
}

async function calculateDeliveryCapacity(tailorId, dateValue, availability) {
  if (!availability?.deliverySettings?.maxOrdersPerDate) return null;
  const getCapacity = httpsCallable(
    getFunctions(auth.app),
    "getTailorDeliveryCapacity",
  );
  const response = await getCapacity({ tailorId, deliveryDate: dateValue });
  return response.data.configured ? response.data : null;
}

function setupSmartAppointmentSelection(form, availability, tailorId) {
  const dateInput = form.elements.namedItem("appointmentDate");
  const slotField = document.querySelector("#appointmentSlotField");
  const slotSelect = form.elements.namedItem("appointmentTime");
  const feedback = document.querySelector("#appointment-slot-feedback");
  if (!availability?.weeklySchedule && !availability?.appointmentSettings) {
    dateInput.disabled = true;
    return;
  }
  dateInput.disabled = false;
  dateInput.min = localDateString(new Date());
  let slotRequest = 0;

  const renderSlots = async () => {
    const requestId = ++slotRequest;
    const dateValue = dateInput.value;
    slotSelect.innerHTML = `<option value="">No appointment</option>`;
    if (!dateValue) {
      slotField.hidden = true;
      return;
    }
    slotField.hidden = false;
    slotSelect.disabled = true;
    feedback.textContent = "Loading available slots...";
    const date = new Date(`${dateValue}T12:00:00`);
    const dayName = BOOKING_WEEKDAYS[date.getDay()];
    const day = availability.weeklySchedule?.[dayName];
    const blocked = (availability.unavailableDates || []).some((entry) =>
      typeof entry === "string" ? entry === dateValue : entry?.date === dateValue
    );
    if (!day?.enabled || blocked) {
      feedback.textContent = "This date is unavailable for appointments.";
      slotSelect.disabled = false;
      return;
    }
    const duration = Number(availability.appointmentSettings?.durationMinutes || 30);
    try {
      const slotSnapshot = await getDocs(query(
      collection(db, "tailorAppointmentSlots"),
      where("tailorId", "==", tailorId),
      where("appointmentDate", "==", dateValue),
      ));
      if (requestId !== slotRequest) return;
      const reserved = new Set(slotSnapshot.docs
      .map((entry) => entry.data())
      .filter((entry) => entry.status === "reserved")
      .map((entry) => entry.startTime));
      let generated = 0;
      const now = new Date();
      const opensAt = timeToMinutes(day.startTime);
      const closesAt = timeToMinutes(day.endTime);
      for (let cursor = opensAt; cursor + duration <= closesAt; cursor += duration) {
        const start = minutesToTime(cursor);
        const end = minutesToTime(cursor + duration);
        if (day.breakStart && day.breakEnd
          && cursor < timeToMinutes(day.breakEnd)
          && cursor + duration > timeToMinutes(day.breakStart)) continue;
        const slotDate = new Date(`${dateValue}T${start}:00`);
        if (slotDate <= now || reserved.has(start)) continue;
        slotSelect.insertAdjacentHTML("beforeend", `<option value="${start}|${end}">${escapeHtml(formatTime(start))} – ${escapeHtml(formatTime(end))}</option>`);
        generated++;
      }
      slotSelect.disabled = false;
      feedback.textContent = generated
        ? `${generated} available appointment slot${generated === 1 ? "" : "s"}.`
        : "No available appointment slots on this date.";
    } catch (error) {
      console.error("Could not load appointment availability:", error);
      if (requestId === slotRequest) {
        slotSelect.disabled = false;
        feedback.textContent = "Appointment availability could not be loaded. Please try again.";
      }
    }
  };
  dateInput.addEventListener("change", () => { void renderSlots(); });
}
export function setupBookingPage() {
  if (!isFirebaseConfigured) {
    showToast("Firebase is not configured.", "error");
    return;
  }
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      const current = `/customer/booking.html${window.location.search}`;
      window.location.replace(
        window.sitePath(`/login.html?returnTo=${encodeURIComponent(current)}`),
      );
      return;
    }
    const profileSnapshot = await getDoc(doc(db, "users", user.uid));
    if (!profileSnapshot.exists()) {
      window.location.replace(window.sitePath("/login.html?complete=1"));
      return;
    }
    const profile = profileSnapshot.data();
    if (profile.role !== "customer" || profile.accountStatus !== "active") {
      window.location.replace(
        window.sitePath(profile.role === "tailor" ? "/tailor/dashboard.html" : "/login.html"),
      );
      return;
    }
    await initializeBooking(user, profile);
  });
}

async function initializeBooking(user, profile) {
  const tailorId = new URLSearchParams(location.search).get("tailorId");
  if (!tailorId) {
    document.querySelector("#selected-tailor").innerHTML =
      `<div class="empty-state"><h3>No tailor selected</h3><a class="btn btn-primary" href="/find-tailors.html">Find a tailor</a></div>`;
    document.querySelector("#booking-form").hidden = true;
    return;
  }

  const form = document.querySelector("#booking-form");
  form.elements.namedItem("tailorId").value = tailorId;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  form.elements.namedItem("deliveryDate").min = localDateString(tomorrow);

  try {
    const tailorSnapshot = await getDoc(doc(db, "tailors", tailorId));
    if (
      !tailorSnapshot.exists() ||
      tailorSnapshot.data().verificationStatus !== "approved"
    ) {
      throw new Error("The selected tailor is not approved.");
    }
    const tailor = tailorSnapshot.data();
    // Load selected tailor's availability from Firestore
    const availabilitySnapshot = await getDoc(
      doc(db, "tailorAvailability", tailorId),
    );

    const tailorAvailability = availabilitySnapshot.exists()
      ? availabilitySnapshot.data()
      : null;

    // Display availability to customer
    renderTailorAvailability(tailorAvailability);

    // Validate the customer's delivery date
    setupDeliveryDateValidation(form, tailorAvailability);
    setupSmartAppointmentSelection(form, tailorAvailability, tailorId);
    document.querySelector("#selected-tailor").innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:18px;align-items:center">
        <div><span class="badge"><i data-lucide="badge-check"></i> Approved boutique</span><h2 style="margin:8px 0 4px">${escapeHtml(tailor.shopName)}</h2><p style="color:var(--muted);margin:0">${escapeHtml([tailor.city, tailor.state].filter(Boolean).join(", "))}</p></div>
        <strong>${escapeHtml(tailor.specializations?.join(", ") || "Custom tailoring")}</strong>
      </div>`;
    if (window.lucide) window.lucide.createIcons();

    selectedGalleryDesign = null;
    const designId = new URLSearchParams(location.search).get("designId");
    const selectedPanel = document.querySelector("#selected-design");

    if (designId) {
      selectedPanel.hidden = false;
      selectedPanel.innerHTML =
        '<p style="color:var(--muted)">Loading selected design...</p>';

      try {
        const designSnapshot = await getDoc(doc(db, "designs", designId));
        const design = designSnapshot.exists() ? designSnapshot.data() : null;

        if (!design || design.public !== true || design.tailorId !== tailorId) {
          throw new Error(
            "The selected design is unavailable or does not belong to this approved tailor.",
          );
        }

        selectedGalleryDesign = {
          id: designId,
          title: design.title || "",
          category: design.category || "",
          imageDocumentId: design.imageDocumentId || designId,
          tailorId: design.tailorId,
        };

        const imageSnapshot = await getDoc(
          doc(db, "designImages", selectedGalleryDesign.imageDocumentId),
        );
        const imageUrl = imageSnapshot.exists()
          ? imageSnapshot.data().imageDataUrl || ""
          : "";

        selectedPanel.innerHTML = `
          <span class="eyebrow">Selected Gallery Design</span>
          <h2>${escapeHtml(design.title || "Selected Design")}</h2>
          ${
            imageUrl
              ? `<img src="${escapeHtml(imageUrl)}"
                   alt="${escapeHtml(design.title || "Selected design")}"
                   style="width:150px;height:180px;object-fit:cover;border-radius:12px">`
              : '<div style="width:150px;height:180px;display:grid;place-items:center;border-radius:12px;background:#F0EAFB;color:#77718B">Design image unavailable</div>'
          }
          <p><strong>Category:</strong> ${escapeHtml(design.category || "Not specified")}</p>
          <p><strong>Garment type:</strong> ${escapeHtml(design.dressType || "Not specified")}</p>
          <p>${escapeHtml(design.description || "No description provided.")}</p>
          <p><strong>Price:</strong> ${
            Number(design.startingPrice) > 0 &&
            Number.isFinite(Number(design.startingPrice))
              ? `Starting at ₹${Number(design.startingPrice).toLocaleString("en-IN")}`
              : "Contact tailor for price"
          }</p>
          <p style="color:var(--muted)">This design will be attached to your booking request.</p>
        `;
        const selectedDesignImage = selectedPanel.querySelector("img");
        selectedDesignImage?.addEventListener(
          "error",
          () => {
            const placeholder = document.createElement("div");
            placeholder.style.cssText =
              "width:150px;height:180px;display:grid;place-items:center;border-radius:12px;background:#F0EAFB;color:#77718B";
            placeholder.textContent = "Design image unavailable";
            selectedDesignImage.replaceWith(placeholder);
          },
          { once: true },
        );

        const dressTypeField = document.querySelector("#dressType");
        if (dressTypeField) {
          const possibleType = design.dressType || design.category;
          const normalizeType = (value) =>
            String(value || "")
              .toLowerCase()
              .replace(/[^a-z0-9]/g, "");
          const normalizedPossibleType = normalizeType(possibleType);
          const matchingOption = [...dressTypeField.options].find(
            (option) =>
              normalizeType(option.value) === normalizedPossibleType ||
              normalizeType(option.textContent) === normalizedPossibleType,
          );
          if (matchingOption) dressTypeField.value = matchingOption.value;
        }
      } catch (designError) {
        console.error("Selected design loading error:", designError);
        selectedPanel.innerHTML = `
          <div class="empty-state">
            <h3>Selected design unavailable</h3>
            <p>${escapeHtml(designError.message || "The design could not be verified.")}</p>
          </div>
        `;
        showToast(
          "The selected design could not be verified. Please choose a design again.",
          "error",
        );
        form.hidden = true;
        return;
      }
    }

    renderBookingCustomerProfile(profile);
    setupFabricArrangement(form, tailor);
    await loadMeasurementProfiles(user.uid);
    setupReferenceImage();
    form.addEventListener("submit", (event) =>
      submitBooking(event, user, tailor, profile),
    );
  } catch (error) {
    console.error(error);
    document.querySelector("#selected-tailor").innerHTML =
      `<div class="empty-state"><h3>Tailor unavailable</h3><p>${escapeHtml(error.message)}</p></div>`;
    form.hidden = true;
  }
}

function setupFabricArrangement(form, tailor) {
  const provider = form.elements.namedItem("fabricProvider");
  const method = form.elements.namedItem("fabricMethod");
  const customerFabricPanel = form.querySelector(
    "[data-customer-fabric-details]",
  );
  const tailorFabricNote = form.querySelector("[data-tailor-fabric-note]");
  const methodField = form.querySelector("[data-fabric-method-field]");
  const visitPanel = form.querySelector("[data-fabric-visit]");
  const pickupPanel = form.querySelector("[data-fabric-pickup]");
  const courierPanel = form.querySelector("[data-fabric-courier]");
  const today = new Date().toISOString().slice(0, 10);
  form.elements.namedItem("preferredPickupDate").min = today;
  form.elements.namedItem("dispatchDate").min = today;
  form.elements.namedItem("expectedHandoverDate").min = today;

  const address = [tailor.address, tailor.city, tailor.state, tailor.pincode]
    .filter(Boolean)
    .join(", ");
  form.querySelector("[data-boutique-address]").textContent =
    address || "Contact the boutique to confirm the address before visiting.";
  form.querySelector("[data-boutique-instructions]").textContent =
    tailor.fabricInstructions ||
    "Please contact the boutique to confirm visiting hours before bringing your fabric.";

  const updateFields = () => {
    const customerProvides = provider.value === "Customer";
    customerFabricPanel.hidden = !customerProvides;
    tailorFabricNote.hidden = customerProvides;
    methodField.hidden = !customerProvides;
    visitPanel.hidden = !customerProvides || method.value !== "Visit Boutique";
    pickupPanel.hidden =
      !customerProvides || method.value !== "Boutique Pickup";
    courierPanel.hidden =
      !customerProvides || method.value !== "Courier Delivery";
    method.required = customerProvides;
    for (const name of [
      "customerFabricName",
      "customerFabricColour",
      "customerFabricQuantity",
      "customerFabricUnit",
      "customerFabricDescription",
      "expectedHandoverDate",
    ]) {
      form.elements.namedItem(name).required = customerProvides;
    }
    if (!customerProvides)
      form.elements.namedItem("customerFabricPhotos").value = "";
    for (const [panel, names] of [
      [
        pickupPanel,
        ["pickupAddress", "preferredPickupDate", "pickupContactNumber"],
      ],
      [courierPanel, ["courierCompany", "dispatchDate"]],
    ]) {
      for (const name of names)
        form.elements.namedItem(name).required = !panel.hidden;
    }
  };
  provider.addEventListener("change", updateFields);
  method.addEventListener("change", updateFields);
  updateFields();
}

function renderBookingCustomerProfile(profile) {
  const panel = document.querySelector("#bookingCustomerProfile");
  const details = document.querySelector("#bookingCustomerProfileDetails");
  const rows = [
    ["Full name", profile.fullName],
    ["Email", profile.email],
    ["Phone", profile.phone],
    ["Address", profile.address],
    ["City", profile.city],
    ["State", profile.state],
    ["Pincode", profile.pincode],
  ];
  details.replaceChildren(
    ...rows.flatMap(([label, value]) => {
      const wrapper = document.createElement("div");
      const term = document.createElement("dt");
      const description = document.createElement("dd");
      term.textContent = label;
      description.textContent = value || "Not provided";
      wrapper.append(term, description);
      return [wrapper];
    }),
  );
  panel.hidden = false;
}

function normalizeMeasurementDressType(value) {
  const key = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const aliases = {
    chudithar: "chudi",
    churidar: "chudi",
    chudidar: "chudi",
    salwar: "salwarsuit",
    salwarkameez: "salwarsuit",
    kurta: "kurti",
    pant: "pants",
    trouser: "pants",
    trousers: "pants",
    bridal: "bridalwear",
    generalbody: "general",
    generalbodymeasurements: "general",
    alltypes: "general",
  };
  return aliases[key] || key;
}

function toTimestampMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.toDate === "function") return value.toDate().getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function isValidMeasurementMap(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0;
}

function normalizeLoadedMeasurementProfile(id, data, fallbackCustomerId) {
  const measurements = isValidMeasurementMap(data.measurements)
    ? { ...data.measurements }
    : {};
  const rawHeight = data.heightCm ?? data.height;
  const numericHeight = rawHeight === null || rawHeight === undefined || rawHeight === ""
    ? null
    : Number(rawHeight);
  const heightCm = Number.isFinite(numericHeight) && numericHeight >= 100 && numericHeight <= 230
    ? numericHeight
    : null;
  const rawUnit = data.measurementUnit ?? data.unit;
  const measurementUnit = rawUnit === "in" ? "in" : "cm";
  const createdAtMs = toTimestampMillis(data.createdAt);
  const updatedAtMs = toTimestampMillis(data.updatedAt) || createdAtMs;

  return {
    ...data,
    id,
    customerId: data.customerId || data.ownerUid || fallbackCustomerId,
    profileName: String(data.profileName || data.name || "My measurements").trim() || "My measurements",
    dressType: String(data.dressType || data.garment || "General").trim() || "General",
    measurementUnit,
    measurements,
    heightCm,
    estimatedMeasurements:
      data.estimatedMeasurements && typeof data.estimatedMeasurements === "object"
        ? { ...data.estimatedMeasurements }
        : data.originalEstimates && typeof data.originalEstimates === "object"
          ? { ...data.originalEstimates }
          : {},
    measurementSources:
      data.measurementSources && typeof data.measurementSources === "object"
        ? { ...data.measurementSources }
        : {},
    confidenceStatus:
      data.confidenceStatus && typeof data.confidenceStatus === "object"
        ? { ...data.confidenceStatus }
        : {},
    verificationStatus: data.verificationStatus || "unverified",
    avatarParameters:
      data.avatarParameters && typeof data.avatarParameters === "object"
        ? { ...data.avatarParameters }
        : null,
    createdAtMs,
    updatedAtMs,
  };
}

function buildMeasurementsManagerLink(dressTypeValue, labelText) {
  const link = document.createElement("a");
  const params = new URLSearchParams();
  if (dressTypeValue) params.set("dressType", dressTypeValue);
  params.set("returnTo", `/customer/booking.html${window.location.search}`);
  link.href = window.sitePath(`/customer/measurements.html?${params.toString()}`);
  link.textContent = labelText;
  return link;
}

function isProfileCompatibleWithDressType(profile, selectedDressTypeNorm) {
  if (!selectedDressTypeNorm) return true;
  const profileTypeNorm = normalizeMeasurementDressType(profile.dressType);
  return profileTypeNorm === "general" || profileTypeNorm === selectedDressTypeNorm;
}

function autoMatchDressTypeFromProfile(profile, dressTypeSelect) {
  if (!profile || !dressTypeSelect || dressTypeSelect.value) return;
  const targetNorm = normalizeMeasurementDressType(profile.dressType);
  if (!targetNorm || targetNorm === "general") return;
  const matchingOption = [...dressTypeSelect.options].find(
    (option) =>
      option.value &&
      normalizeMeasurementDressType(option.value) === targetNorm,
  );
  if (matchingOption) {
    dressTypeSelect.value = matchingOption.value;
  }
}

async function loadMeasurementProfiles(customerId) {
  const select = document.querySelector("#measurementProfile");
  const dressTypeSelect = document.querySelector("#dressType");
  const help = document.querySelector("#measurementSelectionHelp");
  if (!select || !dressTypeSelect) return;

  const activeUid = auth.currentUser?.uid || customerId;
  if (!activeUid) {
    select.disabled = true;
    select.innerHTML = '<option value="">Please sign in to load saved profiles</option>';
    if (help) {
      help.textContent = "Sign in to your customer account to view your saved measurement profiles.";
    }
    return;
  }

  let legacyMigrationError = "";
  let skippedCount = 0;

  const setHelperMessage = (text, linkLabel, isError = false) => {
    if (!help) return;
    help.replaceChildren();
    if (text) {
      const span = document.createElement("span");
      span.textContent = `${text} `;
      if (isError) span.style.color = "var(--danger, #b42318)";
      help.appendChild(span);
    }
    if (linkLabel) {
      help.appendChild(buildMeasurementsManagerLink(dressTypeSelect.value, linkLabel));
    }
  };

  const refreshProfiles = () => {
    const previousId = select.value;
    const selectedType = normalizeMeasurementDressType(dressTypeSelect.value);
    const matching = savedMeasurementProfiles.filter((profile) =>
      isProfileCompatibleWithDressType(profile, selectedType),
    );
    const incompatible = selectedType
      ? savedMeasurementProfiles.filter(
          (profile) => !isProfileCompatibleWithDressType(profile, selectedType),
        )
      : [];

    select.replaceChildren();
    select.disabled = false;

    const placeholder = document.createElement("option");
    placeholder.value = "";
    if (!savedMeasurementProfiles.length) {
      placeholder.textContent = "No saved measurement profiles found";
    } else if (!selectedType) {
      placeholder.textContent = "Select saved measurements";
    } else if (matching.length) {
      placeholder.textContent = "Select saved measurements";
    } else {
      placeholder.textContent = `No saved profiles for ${dressTypeSelect.value}`;
    }
    select.appendChild(placeholder);

    const createProfileOption = (profile, { disabled = false, suffix = "" } = {}) => {
      const option = document.createElement("option");
      option.value = profile.id;
      option.disabled = disabled;
      option.textContent = `${profile.profileName} (${profile.dressType} · ${profile.measurementUnit})${suffix}`;
      return option;
    };

    if (selectedType && matching.length && incompatible.length) {
      const matchingGroup = document.createElement("optgroup");
      matchingGroup.label = `Matching (${dressTypeSelect.value} / General)`;
      matching.forEach((profile) => matchingGroup.appendChild(createProfileOption(profile)));
      select.appendChild(matchingGroup);

      const otherGroup = document.createElement("optgroup");
      otherGroup.label = "Other saved profiles";
      incompatible.forEach((profile) =>
        otherGroup.appendChild(
          createProfileOption(profile, {
            disabled: true,
            suffix: ` — saved for ${profile.dressType}`,
          }),
        ),
      );
      select.appendChild(otherGroup);
    } else {
      matching.forEach((profile) => select.appendChild(createProfileOption(profile)));
      incompatible.forEach((profile) =>
        select.appendChild(
          createProfileOption(profile, {
            disabled: true,
            suffix: ` — saved for ${profile.dressType}`,
          }),
        ),
      );
    }

    select.value = matching.some((profile) => profile.id === previousId)
      ? previousId
      : "";

    if (!savedMeasurementProfiles.length) {
      const emptyMsg = skippedCount > 0
        ? `Found ${skippedCount} saved profile(s), but none contain valid measurement data. Please re-save your profile in My Measurements.`
        : legacyMigrationError
          ? `No saved profiles loaded (${legacyMigrationError}).`
          : "No saved measurement profiles found.";
      setHelperMessage(
        emptyMsg,
        "Create a measurement profile",
        skippedCount > 0 || Boolean(legacyMigrationError),
      );
    } else if (selectedType && !matching.length) {
      setHelperMessage(
        `You have ${savedMeasurementProfiles.length} saved profile(s) for other dress types.`,
        "Create a profile for this dress type",
      );
    } else if (legacyMigrationError) {
      setHelperMessage(legacyMigrationError, "Manage measurement profiles", true);
    } else {
      setHelperMessage(
        !selectedType
          ? `${savedMeasurementProfiles.length} saved profile(s) available.`
          : "",
        "Manage measurement profiles",
      );
    }
    updateMeasurementPreview();
  };

  try {
    select.disabled = true;
    select.innerHTML =
      '<option value="">Loading saved measurement profiles...</option>';
    if (help) help.textContent = "Loading your saved measurement profiles...";

    const canonicalRef = collection(db, "users", activeUid, "measurementProfiles");
    const canonicalSnap = await getDocs(canonicalRef);
    const seenIds = new Set();
    const loadedProfiles = [];
    skippedCount = 0;

    canonicalSnap.docs.forEach((item) => {
      seenIds.add(item.id);
      const data = item.data();
      if (!data) {
        skippedCount++;
        return;
      }
      if (data.customerId && data.customerId !== activeUid) {
        skippedCount++;
        console.warn(`Skipping profile ${item.id}: customerId (${data.customerId}) !== activeUid (${activeUid}).`);
        return;
      }
      if (!isValidMeasurementMap(data.measurements)) {
        skippedCount++;
        console.warn(`Skipping profile ${item.id}: missing/empty measurements map. Keys:`, Object.keys(data));
        return;
      }
      loadedProfiles.push(normalizeLoadedMeasurementProfile(item.id, data, activeUid));
    });

    console.info("Booking measurement profiles loaded", {
      uid: activeUid,
      path: `users/${activeUid}/measurementProfiles`,
      canonicalCount: canonicalSnap.size,
      loadedCount: loadedProfiles.length,
      skippedCount,
    });

    // Safe backward-compatibility check: migrate any unmigrated legacy `measurements` profiles
    // owned by this customer so they appear in booking and pass canonical security rules.
    try {
      const legacySnap = await getDocs(
        query(
          collection(db, "measurements"),
          where("customerId", "==", activeUid),
        ),
      );
      const failedMigrations = [];
      for (const legacyDoc of legacySnap.docs) {
        if (seenIds.has(legacyDoc.id)) continue;
        const data = legacyDoc.data();
        if (
          !data ||
          data.customerId !== activeUid ||
          !isValidMeasurementMap(data.measurements)
        ) {
          continue;
        }
        try {
          const rawHeight = Number(data.heightCm ?? data.height);
          const validHeight =
            Number.isFinite(rawHeight) && rawHeight >= 100 && rawHeight <= 230
              ? rawHeight
              : null;
          const preservedCreatedAt =
            data.createdAt && typeof data.createdAt.toMillis === "function"
              ? data.createdAt
              : serverTimestamp();
          const canonicalPayload = {
            customerId: activeUid,
            profileName: String(data.profileName || data.name || "My measurements").trim().slice(0, 100),
            dressType: String(data.dressType || data.garment || "General").trim().slice(0, 60),
            measurementUnit: data.measurementUnit === "in" || data.unit === "in" ? "in" : "cm",
            measurements: { ...data.measurements },
            heightCm: validHeight,
            measurementSources: data.measurementSources && typeof data.measurementSources === "object"
              ? { ...data.measurementSources }
              : {},
            confidenceStatus: data.confidenceStatus && typeof data.confidenceStatus === "object"
              ? { ...data.confidenceStatus }
              : {},
            verificationStatus: ["unverified", "partially-verified", "verified"].includes(data.verificationStatus)
              ? data.verificationStatus
              : "unverified",
            estimatedMeasurements: data.estimatedMeasurements && typeof data.estimatedMeasurements === "object"
              ? { ...data.estimatedMeasurements }
              : {},
            avatarParameters: data.avatarParameters && typeof data.avatarParameters === "object"
              ? { ...data.avatarParameters }
              : null,
            measurementHistory: Array.isArray(data.measurementHistory)
              ? data.measurementHistory.slice(-10)
              : [],
            migratedFromLegacy: true,
            createdAt: preservedCreatedAt,
            updatedAt: serverTimestamp(),
          };
          await setDoc(
            doc(db, "users", activeUid, "measurementProfiles", legacyDoc.id),
            canonicalPayload,
          );
          seenIds.add(legacyDoc.id);
          loadedProfiles.push(
            normalizeLoadedMeasurementProfile(legacyDoc.id, {
              ...canonicalPayload,
              updatedAt: Date.now(),
            }, activeUid),
          );
        } catch (docErr) {
          console.error(`Failed to migrate legacy profile ${legacyDoc.id}:`, docErr);
          failedMigrations.push(legacyDoc.id);
        }
      }
      if (failedMigrations.length) {
        legacyMigrationError = `Could not migrate ${failedMigrations.length} legacy measurement profile(s). Please open My Measurements and re-save them.`;
      }
    } catch (legacyErr) {
      console.error("Legacy measurement migration query failed:", legacyErr);
      if (legacyErr?.code !== "permission-denied") {
        legacyMigrationError = `Could not check older measurement profiles: ${legacyErr?.message || "unknown error"}.`;
      }
    }

    loadedProfiles.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    savedMeasurementProfiles = loadedProfiles;

    if (!measurementListenersBound) {
      dressTypeSelect.addEventListener("change", refreshProfiles);
      select.addEventListener("change", () => {
        const chosen = savedMeasurementProfiles.find((item) => item.id === select.value);
        if (chosen && !dressTypeSelect.value) {
          autoMatchDressTypeFromProfile(chosen, dressTypeSelect);
          refreshProfiles();
          return;
        }
        updateMeasurementPreview();
      });
      measurementListenersBound = true;
    }
    refreshProfiles();
  } catch (error) {
    console.error("Could not load measurement profiles:", error);
    savedMeasurementProfiles = [];
    select.disabled = false;
    select.innerHTML = '<option value="">Unable to load measurement profiles</option>';
    const message =
      error.code === "permission-denied"
        ? "Permission denied while loading your saved measurement profiles. Please make sure you are signed in to your customer account."
        : `Could not load saved measurement profiles: ${error.message || "Please refresh and try again."}`;
    setHelperMessage(message, "Open My Measurements", true);
    showToast(message, "error");
  }
}

function updateMeasurementPreview() {
  const select = document.querySelector("#measurementProfile");
  const preview = document.querySelector("#measurementPreview");
  if (!select || !preview) return;
  const profile = savedMeasurementProfiles.find(
    (item) => item.id === select.value,
  );
  if (!profile) {
    preview.hidden = true;
    preview.replaceChildren();
    return;
  }
  const unit = profile.measurementUnit === "in" ? "in" : "cm";
  preview.hidden = false;
  preview.innerHTML = Object.entries(profile.measurements || {})
    .map(
      ([key, value]) =>
        `<span>${escapeHtml(measurementLabel(profile.dressType, key))}${profile.confidenceStatus?.[key] === "customer-verified" ? " · verified" : " · unverified"}</span><strong>${escapeHtml(value)} ${unit}${Number.isFinite(Number(profile.estimatedMeasurements?.[key])) ? `<small>${key === "overallBodyHeight" ? "Calibration height" : "AI estimate"}: ${escapeHtml(profile.estimatedMeasurements[key])} ${unit}</small>` : ""}</strong>`,
    )
    .join("");
  if (profile.heightCm) {
    preview.insertAdjacentHTML(
      "afterbegin",
      `<span><strong>Height</strong></span><strong>${escapeHtml(profile.heightCm)} cm</strong>`,
    );
  }
  preview.insertAdjacentHTML(
    "afterbegin",
    `<span><strong>Unit</strong></span><strong>${unit === "in" ? "Inches" : "Centimetres"}</strong>`,
  );
  preview.insertAdjacentHTML(
    "afterbegin",
    `<span><strong>Profile</strong></span><strong>${escapeHtml(profile.profileName)} · ${escapeHtml(profile.dressType)}</strong>`,
  );
  if (profile.verificationStatus) {
    preview.insertAdjacentHTML(
      "afterbegin",
      `<span><strong>Profile verification</strong></span><strong>${escapeHtml(profile.verificationStatus)}</strong>`,
    );
  }
}

function measurementLabel(dressType, key) {
  const labels = {
    Blouse: {
      bust: "Bust",
      underBust: "Under bust",
      waist: "Waist",
      shoulder: "Shoulder",
      armhole: "Armhole",
      sleeveLength: "Sleeve length",
      blouseLength: "Blouse length",
      frontNeckDepth: "Front neck depth",
      backNeckDepth: "Back neck depth",
    },
    Chudi: {
      bust: "Bust",
      waist: "Waist",
      hip: "Hip",
      shoulder: "Shoulder",
      sleeveLength: "Sleeve length",
      armhole: "Armhole",
      topLength: "Top length",
      bottomLength: "Bottom length",
    },
    Shirt: {
      chest: "Chest",
      waist: "Waist",
      shoulder: "Shoulder",
      neck: "Neck",
      sleeveLength: "Sleeve length",
      shirtLength: "Shirt length",
      armhole: "Armhole",
    },
    Pants: {
      waist: "Waist",
      hip: "Hip",
      thigh: "Thigh",
      knee: "Knee",
      inseam: "Inseam",
      outseam: "Outseam",
      ankle: "Ankle",
      pantLength: "Pant length",
    },
  };
  return labels[dressType]?.[key] || key.replace(/([A-Z])/g, " $1").trim();
}

function setupReferenceImage() {
  const fileInput = document.querySelector("#referenceFile");
  const preview = document.querySelector("#referencePreview");
  const removeButton = document.querySelector("#removeReference");
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const result = await compressImageFile(file);
      compressedReference = result;
      preview.replaceChildren();
      const image = document.createElement("img");
      image.src = result.dataUrl;
      image.alt = "Compressed booking reference preview";
      image.style.cssText =
        "width:min(320px,100%);height:220px;object-fit:cover;border-radius:12px;border:1px solid var(--border)";
      preview.appendChild(image);
      removeButton.hidden = false;
      showToast(
        `Reference image ready (${Math.round(result.bytes / 1024)} KB).`,
        "success",
      );
    } catch (error) {
      compressedReference = null;
      fileInput.value = "";
      preview.replaceChildren();
      removeButton.hidden = true;
      showToast(error.message, "error");
    }
  });
  removeButton.addEventListener("click", () => {
    compressedReference = null;
    fileInput.value = "";
    preview.replaceChildren();
    removeButton.hidden = true;
  });
}

async function submitBooking(event, user, tailor, profile) {
  event.preventDefault();
  if (submissionInProgress) return;
  const form = event.currentTarget;
  const button = form.querySelector("[type='submit']");
  const values = Object.fromEntries(new FormData(form).entries());

  const deliveryDate = values.deliveryDate;
  const quantity = Number(values.quantity);
  if (!values.dressType || !values.fabricType.trim() || !values.colour.trim()) {
    showToast("Enter dress type, fabric type and colour.", "error");
    return;
  }
  if (
    !deliveryDate ||
    deliveryDate < form.elements.namedItem("deliveryDate").min
  ) {
    showToast("Choose a valid future delivery date.", "error");
    return;
  }
  if (values.appointmentTime) {
    if (!values.appointmentDate) {
      showToast("Choose an appointment date.", "error");
      return;
    }
    const appointmentDateTime = new Date(`${values.appointmentDate}T${values.appointmentTime.split("|")[0]}:00`);
    if (Number.isNaN(appointmentDateTime.getTime()) || appointmentDateTime <= new Date()) {
      showToast("Choose a future appointment time.", "error");
      return;
    }
  }
  // Recheck the latest tailor availability before booking
  try {
    const latestAvailabilitySnapshot = await getDoc(
      doc(db, "tailorAvailability", values.tailorId),
    );

    const latestAvailability = latestAvailabilitySnapshot.exists()
      ? latestAvailabilitySnapshot.data()
      : null;

    const availabilityCheck = isDateAvailable(deliveryDate, latestAvailability);

    if (!availabilityCheck.available) {
      showToast(availabilityCheck.message, "error");
      return;
    }
    const capacity = await calculateDeliveryCapacity(values.tailorId, deliveryDate, latestAvailability);
    if (capacity && capacity.remaining <= 0) {
      showToast(`This delivery date is fully booked (${capacity.maximum} order maximum).`, "error");
      return;
    }
    if (values.appointmentTime && values.appointmentDate) {
      const appointmentDate = new Date(`${values.appointmentDate}T12:00:00`);
      const appointmentDay = BOOKING_WEEKDAYS[appointmentDate.getDay()];
      const daySchedule = latestAvailability?.weeklySchedule?.[appointmentDay];
      const blocked = (latestAvailability?.unavailableDates || []).some((entry) =>
        typeof entry === "string"
          ? entry === values.appointmentDate
          : entry?.date === values.appointmentDate
      );
      const [startTime, endTime] = values.appointmentTime.split("|");
      const appointmentDuration = Number(
        latestAvailability?.appointmentSettings?.durationMinutes || 30,
      );
      const startMinutes = timeToMinutes(startTime);
      const endMinutes = timeToMinutes(endTime);
      const openingMinutes = daySchedule ? timeToMinutes(daySchedule.startTime) : NaN;
      if (!daySchedule?.enabled || blocked
        || !Number.isFinite(startMinutes)
        || endMinutes - startMinutes !== appointmentDuration
        || startMinutes < openingMinutes
        || (startMinutes - openingMinutes) % appointmentDuration !== 0
        || endMinutes > timeToMinutes(daySchedule.endTime)
        || (daySchedule.breakStart
          && timeToMinutes(startTime) < timeToMinutes(daySchedule.breakEnd)
          && timeToMinutes(endTime) > timeToMinutes(daySchedule.breakStart))) {
        showToast("The selected appointment slot is no longer available.", "error");
        return;
      }
    }
  } catch (error) {
    console.error("Availability validation failed:", error);

    showToast(
      "Could not verify tailor availability. Please try again.",
      "error",
    );

    return;
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    showToast("Quantity must be between 1 and 20.", "error");
    return;
  }
  if (
    values.budget &&
    (!Number.isFinite(Number(values.budget)) || Number(values.budget) < 0)
  ) {
    showToast("Estimated budget must be zero or more.", "error");
    return;
  }
  if (!values.measurementProfile) {
    showToast("Select a saved measurement profile.", "error");
    return;
  }
  const fabricArrangement = createFabricArrangement(values, tailor);
  if (typeof fabricArrangement === "string") {
    showToast(fabricArrangement, "error");
    return;
  }
  const customerFabricPhotos =
    values.fabricProvider === "Customer"
      ? [...(form.elements.namedItem("customerFabricPhotos").files || [])]
      : [];
  const fabricTrackingError = validateFabricTrackingInput(
    values,
    customerFabricPhotos,
  );
  if (fabricTrackingError) {
    showToast(fabricTrackingError, "error");
    return;
  }
  if (values.referenceUrl) {
    try {
      const url = new URL(values.referenceUrl);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    } catch {
      showToast("Enter a valid HTTP(S) reference image URL.", "error");
      return;
    }
  }
  setButtonLoading(button, true, "Saving booking");
  submissionInProgress = true;
  let bookingSaved = false;
  try {
    const bookingRef = doc(collection(db, "bookings"));
    const trackingRef = doc(db, "fabricTracking", bookingRef.id);
    const notificationRef = doc(
      db,
      "notifications",
      `booking_${bookingRef.id}`,
    );
    const now = serverTimestamp();
    const measurementSnapshot = await getDoc(
      doc(
        db,
        "users",
        user.uid,
        "measurementProfiles",
        values.measurementProfile,
      ),
    );
    if (
      !measurementSnapshot.exists() ||
      measurementSnapshot.data().customerId !== user.uid
    ) {
      throw new Error(
        "The selected measurement profile is unavailable or does not belong to your account.",
      );
    }
    const profileData = measurementSnapshot.data();
    const snapshotUnit = profileData.measurementUnit || profileData.unit;
    const snapshotDressType = profileData.dressType || profileData.garment;
    const snapshotMeasurements =
      profileData.measurements && typeof profileData.measurements === "object"
        ? { ...profileData.measurements }
        : null;
    if (
      !snapshotDressType ||
      !["cm", "in"].includes(snapshotUnit) ||
      !snapshotMeasurements ||
      !Object.keys(snapshotMeasurements).length
    ) {
      throw new Error(
        "The selected measurement profile is incomplete. Please edit and re-save it before booking.",
      );
    }
    const selectedMeasurementType =
      normalizeMeasurementDressType(snapshotDressType);
    if (
      selectedMeasurementType !== "general" &&
      selectedMeasurementType !==
        normalizeMeasurementDressType(values.dressType)
    ) {
      throw new Error(
        "The selected measurement profile does not match the dress type.",
      );
    }
    const bookingData = {
      customerId: user.uid,
      customerDetails: {
        fullName: profile.fullName,
        email: profile.email,
        phone: profile.phone,
        address: profile.address,
        city: profile.city,
        state: profile.state,
        pincode: profile.pincode,
      },
      tailorId: values.tailorId,
      tailorName: tailor.shopName || "",
      dressType: values.dressType,
      fabricType: values.fabricType.trim(),
      colour: values.colour.trim(),
      quantity,
      estimatedBudget: values.budget ? Number(values.budget) : null,
      expectedDeliveryDate: deliveryDate,
      sleeveType: values.sleeveType.trim(),
      neckDesign: values.neckDesign.trim(),
      measurementProfileId: values.measurementProfile,
      measurementSnapshot: {
        profileId: values.measurementProfile,
        profileName: profileData.profileName || profileData.name || "",
        dressType: snapshotDressType,
        measurementUnit: snapshotUnit,
        measurements: snapshotMeasurements,
        estimatedMeasurements: {
          ...(profileData.estimatedMeasurements ||
            profileData.originalEstimates ||
            {}),
        },
        heightCm: profileData.heightCm ?? profileData.height ?? null,
        measurementSources: {
          ...(profileData.measurementSources || {}),
        },
        confidenceStatus: {
          ...(profileData.confidenceStatus || {}),
        },
        verificationStatus: profileData.verificationStatus || "unverified",
        avatarParameters:
          profileData.avatarParameters &&
          typeof profileData.avatarParameters === "object"
            ? { ...profileData.avatarParameters }
            : null,
      },
      additionalRequirements: values.requirements.trim(),
      fabricArrangement,
      referenceDesign: {
        url: values.referenceUrl.trim(),
        imageDocumentId: compressedReference ? bookingRef.id : "",
      },
      selectedDesign: selectedGalleryDesign
        ? {
            designId: selectedGalleryDesign.id,
            title: selectedGalleryDesign.title,
            category: selectedGalleryDesign.category,
            imageDocumentId: selectedGalleryDesign.imageDocumentId,
            tailorId: selectedGalleryDesign.tailorId,
          }
        : null,
      status: "Booking Received",
      stage: "Booking Confirmed",
      createdAt: now,
      updatedAt: now,
    };
    const trackingData = createFabricTrackingRecord({
      trackingId: trackingRef.id,
      bookingId: bookingRef.id,
      customerId: user.uid,
      customerName: profile.fullName || "",
      tailorId: values.tailorId,
      tailorName: tailor.shopName || "",
      provider: fabricArrangement.provider,
      values,
      photos: customerFabricPhotos,
    });
    const appointmentValue = values.appointmentTime || "";
    let appointmentRef = null;
    let appointmentData = null;
    let appointmentSlotRef = null;
    let appointmentSlotData = null;
    if (appointmentValue) {
      const [startTime, endTime] = appointmentValue.split("|");
      const slotId = appointmentSlotId(values.tailorId, values.appointmentDate, startTime);
      appointmentRef = doc(collection(db, "tailorAppointments"));
      appointmentSlotRef = doc(db, "tailorAppointmentSlots", slotId);
      const appointmentId = appointmentRef.id;
      appointmentData = {
        appointmentId,
        slotId,
        tailorId: values.tailorId,
        customerId: user.uid,
        bookingId: bookingRef.id,
        appointmentDate: values.appointmentDate,
        startTime,
        endTime,
        status: "reserved",
        createdAt: now,
        updatedAt: now,
      };
      appointmentSlotData = {
        slotId,
        appointmentId,
        tailorId: values.tailorId,
        appointmentDate: values.appointmentDate,
        startTime,
        endTime,
        status: "reserved",
        updatedAt: now,
      };
      bookingData.appointment = {
        appointmentId,
        slotId,
        appointmentDate: values.appointmentDate,
        startTime,
        endTime,
        status: "reserved",
      };
    }
    const notificationData = {
      userId: bookingData.tailorId,
      recipientId: bookingData.tailorId,
      customerId: bookingData.customerId,
      tailorId: bookingData.tailorId,
      bookingId: bookingRef.id,
      type: "new_booking",
      title: "New Booking Request",
      message: `New booking request from ${bookingData.customerDetails.fullName} for ${bookingData.dressType}.`,
      read: false,
      createdAt: now,
      updatedAt: now,
    };
    await runTransaction(db, async (transaction) => {
      if (appointmentSlotRef && appointmentSlotData) {
        const existingSlot = await transaction.get(appointmentSlotRef);
        if (existingSlot.exists() && existingSlot.data().status === "reserved") {
          throw new Error("That appointment slot was just reserved. Please choose another time.");
        }
      }
      transaction.set(bookingRef, bookingData);
      transaction.set(trackingRef, trackingData);
      transaction.set(notificationRef, notificationData);
      if (appointmentRef && appointmentData && appointmentSlotRef && appointmentSlotData) {
        transaction.set(appointmentRef, appointmentData);
        transaction.set(appointmentSlotRef, appointmentSlotData);
      }
    });
    bookingSaved = true;

    await Promise.all(
      customerFabricPhotos.map((file, index) => {
        const photoPath = trackingData.customerPhotos[index].path;
        return uploadBytes(ref(storage, photoPath), file, {
          contentType: file.type,
          customMetadata: { trackingId: trackingRef.id, uploaderId: user.uid },
        });
      }),
    );

    if (compressedReference) {
      await setDoc(doc(db, "bookingImages", bookingRef.id), {
        bookingId: bookingRef.id,
        customerId: user.uid,
        tailorId: values.tailorId,
        imageDataUrl: compressedReference.dataUrl,
        mimeType: compressedReference.mimeType,
        sizeBytes: compressedReference.bytes,
        createdAt: now,
      });
    }
    showToast("Booking submitted successfully.", "success");
    window.location.replace(window.sitePath("/customer/dashboard.html"));
  } catch (error) {
    console.error(error);
    if (bookingSaved) {
      showToast(
        `Booking saved, but an image could not be uploaded. Check your connection and contact the tailor: ${error.message || "upload failed"}`,
        "error",
      );
      window.setTimeout(
        () => window.location.replace(window.sitePath("/customer/dashboard.html")),
        1400,
      );
    } else {
      showToast(
        error.code === "permission-denied"
          ? "Permission denied while creating booking. Please verify your selected measurement profile and try again."
          : error.message || "The booking could not be saved.",
        "error",
      );
    }
  } finally {
    submissionInProgress = false;
    setButtonLoading(button, false);
  }
}

function validateFabricTrackingInput(values, photos) {
  if (values.fabricProvider !== "Customer") return "";
  const name = String(values.customerFabricName || "").trim();
  const colour = String(values.customerFabricColour || "").trim();
  const quantity = Number(values.customerFabricQuantity);
  const description = String(values.customerFabricDescription || "").trim();
  const handoverDate = String(values.expectedHandoverDate || "");
  const today = new Date().toISOString().slice(0, 10);

  if (!name || name.length > 100 || !colour || colour.length > 80) {
    return "Enter the customer fabric name and colour.";
  }
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10000) {
    return "Enter a fabric quantity greater than zero.";
  }
  if (!values.customerFabricUnit) return "Choose the fabric quantity unit.";
  if (!description || description.length > 500) {
    return "Enter a fabric description (up to 500 characters).";
  }
  if (!handoverDate || handoverDate < today) {
    return "Choose a valid expected fabric handover date.";
  }
  if (photos.length > 5) return "Upload no more than 5 fabric photos.";
  if (
    photos.some(
      (file) =>
        !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
        file.size > 5 * 1024 * 1024,
    )
  ) {
    return "Each fabric photo must be JPG, PNG or WebP and no larger than 5 MB.";
  }
  return "";
}

function createFabricTrackingRecord({
  trackingId,
  bookingId,
  customerId,
  customerName,
  tailorId,
  tailorName,
  provider,
  values,
  photos,
}) {
  const customerProvides = provider === "Customer";
  const customerPhotos = photos.map((file, index) => {
    const extension =
      file.type === "image/png"
        ? "png"
        : file.type === "image/webp"
          ? "webp"
          : "jpg";
    return {
      path: `fabricTracking/${trackingId}/${customerId}/customer-${index + 1}.${extension}`,
      filename: String(file.name || `Fabric photo ${index + 1}`).slice(0, 120),
      contentType: file.type,
      sizeBytes: file.size,
    };
  });
  const eventTime = Timestamp.now();
  const timeline = [
    {
      kind: "tracking",
      status: "Awaiting Handover",
      at: eventTime,
      actorId: customerId,
      actorRole: "customer",
      note: "Fabric tracking created with the booking.",
    },
  ];
  const procurementStatus = customerProvides ? "Not Required" : "Requested";
  if (!customerProvides) {
    timeline.push({
      kind: "procurement",
      status: procurementStatus,
      at: eventTime,
      actorId: customerId,
      actorRole: "customer",
      note: "Tailor fabric procurement requested.",
    });
  }

  return {
    trackingId,
    bookingId,
    customerId,
    customerName,
    tailorId,
    tailorName,
    provider,
    fabric: {
      name: customerProvides
        ? String(values.customerFabricName).trim()
        : String(values.fabricType || "").trim(),
      colour: customerProvides
        ? String(values.customerFabricColour).trim()
        : String(values.colour || "").trim(),
      quantity: customerProvides ? Number(values.customerFabricQuantity) : 0,
      unit: customerProvides
        ? String(values.customerFabricUnit)
        : "Not applicable",
      description: customerProvides
        ? String(values.customerFabricDescription).trim()
        : "",
      expectedHandoverDate: customerProvides
        ? String(values.expectedHandoverDate)
        : "",
    },
    customerPhotos,
    receiptPhotos: [],
    status: "Awaiting Handover",
    inspectionStatus: "Not Started",
    stitchingStatus: "Not Started",
    deliveryStatus: "Not Ready",
    procurementStatus,
    actualReceivedQuantity: null,
    issueType: "",
    issueDescription: "",
    timeline,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function createFabricArrangement(values, tailor) {
  const provider = String(values.fabricProvider || "");
  const method =
    provider === "Boutique"
      ? "Boutique Provides"
      : String(values.fabricMethod || "");
  const boutiqueAddress = (
    [tailor.address, tailor.city, tailor.state, tailor.pincode]
      .filter(Boolean)
      .join(", ") ||
    "Contact the boutique to confirm the address before visiting."
  ).slice(0, 500);
  const arrangement = {
    provider,
    method,
    status: "Awaiting Handover",
    boutiqueAddress: method === "Visit Boutique" ? boutiqueAddress : "",
    boutiqueInstructions:
      method === "Visit Boutique"
        ? String(
            tailor.fabricInstructions ||
              "Please contact the boutique to confirm visiting hours before bringing your fabric.",
          )
            .trim()
            .slice(0, 500)
        : "",
    pickupAddress: "",
    preferredPickupDate: "",
    contactNumber: "",
    pickupNotes: "",
    courierCompany: "",
    trackingNumber: "",
    dispatchDate: "",
    courierNotes: "",
    pickupDecision: "Not Required",
    pickupDate: "",
    issueNotes: "",
    receivedAt: null,
    receivedBy: "",
  };

  if (!["Customer", "Boutique"].includes(provider))
    return "Choose who will provide the fabric.";
  if (provider === "Boutique") return arrangement;
  if (
    !["Visit Boutique", "Boutique Pickup", "Courier Delivery"].includes(method)
  ) {
    return "Choose how you will hand over the fabric.";
  }
  if (method === "Boutique Pickup") {
    arrangement.status = "Pickup Requested";
    arrangement.pickupDecision = "Requested";
    arrangement.pickupAddress = String(values.pickupAddress || "").trim();
    arrangement.preferredPickupDate = String(values.preferredPickupDate || "");
    arrangement.contactNumber = String(values.pickupContactNumber || "").trim();
    arrangement.pickupNotes = String(values.pickupNotes || "").trim();
    if (!arrangement.pickupAddress || arrangement.pickupAddress.length > 500)
      return "Enter a pickup address (up to 500 characters).";
    if (
      !arrangement.preferredPickupDate ||
      arrangement.preferredPickupDate < new Date().toISOString().slice(0, 10)
    )
      return "Choose a valid preferred pickup date.";
    if (
      !/^[0-9+() -]{7,20}$/.test(arrangement.contactNumber) ||
      arrangement.contactNumber.replace(/\D/g, "").length < 7
    )
      return "Enter a valid pickup contact number.";
    if (arrangement.pickupNotes.length > 500)
      return "Pickup notes must be 500 characters or fewer.";
  } else if (method === "Courier Delivery") {
    arrangement.status = "In Transit";
    arrangement.courierCompany = String(values.courierCompany || "").trim();
    arrangement.trackingNumber = String(values.trackingNumber || "").trim();
    arrangement.dispatchDate = String(values.dispatchDate || "");
    arrangement.courierNotes = String(values.courierNotes || "").trim();
    if (!arrangement.courierCompany || arrangement.courierCompany.length > 100)
      return "Enter a courier company (up to 100 characters).";
    if (
      !arrangement.dispatchDate ||
      arrangement.dispatchDate > new Date().toISOString().slice(0, 10)
    )
      return "Choose a valid dispatch date.";
    if (arrangement.trackingNumber.length > 100)
      return "Tracking number must be 100 characters or fewer.";
    if (arrangement.courierNotes.length > 500)
      return "Courier notes must be 500 characters or fewer.";
  }
  return arrangement;
}
