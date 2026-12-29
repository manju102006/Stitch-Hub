import { db } from "./firebase-config.js";
import {
  collection,
  getDocs,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { escapeHtml } from "./utils.js";

export const SPECIALIZATION_GROUPS = [
  "Traditional Wear",
  "Designer Wear",
  "Bridal Wear",
  "Embroidery & Handwork",
  "Other Expertise",
];

const normalize = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const toArray = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return [];
};

export async function loadApprovedSpecializations() {
  if (!db) return [];

  const snapshot = await getDocs(
    query(
      collection(db, "categories"),
      where("status", "==", "approved"),
    ),
  );

  const seenNames = new Set();
  return snapshot.docs
    .map((categoryDoc) => {
      const data = categoryDoc.data();
      return {
        id: categoryDoc.id,
        name: String(data.name || "").trim(),
        normalizedName: normalize(data.normalizedName || data.name),
        group: SPECIALIZATION_GROUPS.includes(data.group)
          ? data.group
          : "Other Expertise",
        categoryType: data.categoryType,
        active: data.active === true,
      };
    })
    .filter((category) =>
      category.name &&
      category.active &&
      (category.categoryType === "specialization" ||
        category.categoryType === undefined),
    )
    .filter((category) => {
      if (seenNames.has(category.normalizedName)) return false;
      seenNames.add(category.normalizedName);
      return true;
    })
    .sort((left, right) => {
      const groupDifference =
        SPECIALIZATION_GROUPS.indexOf(left.group) -
        SPECIALIZATION_GROUPS.indexOf(right.group);
      return groupDifference || left.name.localeCompare(right.name);
    });
}

export function resolveSpecializationNames(tailor, approvedSpecializations) {
  const categoriesById = new Map(
    approvedSpecializations.map((category) => [category.id, category]),
  );
  const categoriesByName = new Map(
    approvedSpecializations.map((category) => [
      normalize(category.name),
      category,
    ]),
  );
  const selected = new Map();

  toArray(tailor?.specializationIds).forEach((id) => {
    const category = categoriesById.get(String(id));
    if (category) selected.set(category.id, category);
  });

  toArray(tailor?.specializations).forEach((name) => {
    const category = categoriesByName.get(normalize(name));
    if (category) selected.set(category.id, category);
  });

  return [...selected.values()].map((category) => category.name);
}

export async function initSpecializationSelection({
  container,
  hiddenInput,
  requestHref = "",
} = {}) {
  if (!container || !hiddenInput) {
    throw new Error("Specialization selection controls are missing.");
  }

  container.innerHTML = "<p>Loading approved specializations...</p>";
  const approvedSpecializations = await loadApprovedSpecializations();
  const categoriesById = new Map(
    approvedSpecializations.map((category) => [category.id, category]),
  );
  let selectedIds = [];

  const updateHiddenInput = () => {
    hiddenInput.value = selectedIds.join(",");
    container.dispatchEvent(
      new CustomEvent("specializationschange", {
        bubbles: true,
        detail: {
          ids: [...selectedIds],
          specializations: selectedIds
            .map((id) => categoriesById.get(id)?.name)
            .filter(Boolean),
        },
      }),
    );
  };

  const render = () => {
    if (!approvedSpecializations.length) {
      container.innerHTML =
        "<p>No approved specializations are available yet.</p>";
      return;
    }

    container.innerHTML =
      SPECIALIZATION_GROUPS.map((group) => {
        const categories = approvedSpecializations.filter(
          (category) => category.group === group,
        );
        if (!categories.length) return "";

        return `
        <fieldset class="specialization-group">
          <legend>${escapeHtml(group)}</legend>
          <div class="specialization-options">
            ${categories
              .map(
                (category) => `
              <label>
                <input type="checkbox" value="${escapeHtml(category.id)}"
                  data-specialization-name="${escapeHtml(category.name)}">
                <span>${escapeHtml(category.name)}</span>
              </label>
            `,
              )
              .join("")}
          </div>
        </fieldset>
      `;
      }).join("") +
      `
      <a class="specialization-request-link" href="${requestHref || "/tailor/profile.html#custom-specialization-heading"}">
        Request New Specialisation
      </a>
    `;

    container.querySelectorAll("input[type='checkbox']").forEach((checkbox) => {
      checkbox.checked = selectedIds.includes(checkbox.value);
      checkbox.addEventListener("change", () => {
        const checkedIds = [
          ...container.querySelectorAll("input[type='checkbox']:checked"),
        ].map((input) => input.value);
        selectedIds = [...new Set(checkedIds)];
        updateHiddenInput();
      });
    });
  };

  const setSelected = ({ ids = [], names = [] } = {}) => {
    const requestedIds = new Set(toArray(ids).map(String));
    const requestedNames = new Set(
      toArray(names).map((name) => normalize(name)),
    );
    selectedIds = approvedSpecializations
      .filter(
        (category) =>
          requestedIds.has(category.id) ||
          requestedNames.has(normalize(category.name)),
      )
      .map((category) => category.id);
    render();
    updateHiddenInput();
  };

  const getSelectedIds = () => [...selectedIds];
  const getSelectedSpecializations = () =>
    selectedIds
      .map((id) => categoriesById.get(id))
      .filter(Boolean)
      .map((category) => category.name);

  render();
  updateHiddenInput();

  return {
    approvedSpecializations,
    setSelected,
    getSelectedIds,
    getSelectedSpecializations,
    hasSelection: () => selectedIds.length > 0,
  };
}
