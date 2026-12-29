/**
 * StitchHub Smart 3D Avatar Viewer
 * - Loads licensed GLB models from models/female-avatar.glb or models/male-avatar.glb
 * - Applies compatible morph targets dynamically (Bust, Waist, Hips, Shoulder)
 * - Falls back to a clearly labelled generic parametric 3D mannequin shaped from
 *   the customer's confirmed measurements when GLB files are missing
 * - Renders 3D measurement guide lines (horizontal ellipses, vertical rulers,
 *   curved neck & shoulder arcs, armhole loop, and arm/sleeve tubes) attached
 *   directly to the avatar assembly so they follow position, scale, and rotation
 * - Projects crisp floating HTML labels with SVG leader lines and anti-overlap
 *   vertical spacing around the avatar for every actual customer-reviewed value
 *
 * NOTE: Visual proportion aid only — not a validated virtual garment fitting engine.
 */
import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.160.0/+esm";
import { OrbitControls } from "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/controls/OrbitControls.js/+esm";
import { GLTFLoader } from "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/loaders/GLTFLoader.js/+esm";
import { toCentimetres } from "./measurement-engine.js";

export const AVATAR_MODELS = {
  female: new URL("./models/female-avatar.glb", import.meta.url).href,
  male: new URL("./models/male-avatar.glb", import.meta.url).href,
};

// Cache-buster so browsers immediately load the updated GLB files containing Bust/Waist/Hips morph targets
const MODEL_CACHE_TAG = "morphs-v1";

function normalizeMeasurementKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Configurable baseline measurements (cm) and full-range delta span (cm at influence = +1.0)
 * matched to the authored Blender shape keys on models/female-avatar.glb & models/male-avatar.glb.
 * Influences are clamped to safe anatomical limits [-0.45, 1.0].
 */
export const AVATAR_MORPH_CONFIG = {
  female: {
    bust: { baselineCm: 86, spanCm: 18, min: -0.45, max: 1.0 },
    waist: { baselineCm: 74, spanCm: 18, min: -0.45, max: 1.0 },
    hip: { baselineCm: 96, spanCm: 18, min: -0.45, max: 1.0 },
    shoulder: { baselineCm: 39, spanCm: 16, min: -0.45, max: 0.6 },
  },
  male: {
    bust: { baselineCm: 95, spanCm: 22, min: -0.45, max: 1.0 },
    waist: { baselineCm: 82, spanCm: 18, min: -0.45, max: 1.0 },
    hip: { baselineCm: 98, spanCm: 18, min: -0.45, max: 1.0 },
    shoulder: { baselineCm: 44, spanCm: 16, min: -0.45, max: 0.6 },
  },
};

/**
 * Complete measurement guide catalogue covering all requested measurements
 * plus existing garment fields (Hip, Inseam, Shirt/Kurti/Body length).
 * Only measurements with an actual customer-reviewed value are ever drawn.
 */
export const MEASUREMENT_GUIDE_DEFS = [
  {
    id: "height",
    label: "Height",
    aliases: ["Height"],
    isHeight: true,
    color: "#2d6a4f",
    hex: 0x2d6a4f,
    side: "left",
    preferredView: "front",
    shape: "vertical_ruler",
  },
  {
    id: "back_neck_depth",
    label: "Back neck depth",
    aliases: ["Back neck depth"],
    color: "#5c7cfa",
    hex: 0x5c7cfa,
    side: "left",
    preferredView: "back",
    shape: "neck_back",
  },
  {
    id: "front_neck_depth",
    label: "Front neck depth",
    aliases: ["Front neck depth", "Neck depth"],
    color: "#e8590c",
    hex: 0xe8590c,
    side: "right",
    preferredView: "front",
    shape: "neck_front",
  },
  {
    id: "shoulder",
    label: "Shoulder",
    aliases: ["Shoulder"],
    color: "#6f42c1",
    hex: 0x6f42c1,
    side: "right",
    preferredView: "front",
    shape: "shoulder_arc",
  },
  {
    id: "armhole",
    label: "Armhole",
    aliases: ["Armhole"],
    color: "#d63384",
    hex: 0xd63384,
    side: "right",
    preferredView: "side",
    shape: "armhole_loop",
  },
  {
    id: "bust",
    label: "Bust",
    aliases: ["Bust", "Chest / Bust", "Chest"],
    color: "#d94848",
    hex: 0xd94848,
    side: "right",
    preferredView: "front",
    shape: "ellipse",
    yFrac: 0.72,
  },
  {
    id: "under_bust",
    label: "Under bust",
    aliases: ["Under bust"],
    color: "#c96f2e",
    hex: 0xc96f2e,
    side: "left",
    preferredView: "front",
    shape: "ellipse",
    yFrac: 0.675,
  },
  {
    id: "waist",
    label: "Waist",
    aliases: ["Waist"],
    color: "#b8860b",
    hex: 0xb8860b,
    side: "right",
    preferredView: "front",
    shape: "ellipse",
    yFrac: 0.615,
  },
  {
    id: "blouse_length",
    label: "Blouse length",
    aliases: ["Blouse length", "Shirt length", "Kurti length", "Body length"],
    color: "#7c4d25",
    hex: 0x7c4d25,
    side: "left",
    preferredView: "front",
    shape: "torso_length",
  },
  {
    id: "arm_length",
    label: "Arm length",
    aliases: ["Arm length"],
    color: "#0d6efd",
    hex: 0x0d6efd,
    side: "left",
    preferredView: "front",
    shape: "arm_left",
  },
  {
    id: "sleeve_length",
    label: "Sleeve length",
    aliases: ["Sleeve length"],
    color: "#087f8c",
    hex: 0x087f8c,
    side: "right",
    preferredView: "front",
    shape: "sleeve_right",
  },
  {
    id: "hip",
    label: "Hip",
    aliases: ["Hips", "Hip"],
    color: "#2a9d8f",
    hex: 0x2a9d8f,
    side: "left",
    preferredView: "front",
    shape: "ellipse",
    yFrac: 0.48,
  },
  {
    id: "inseam",
    label: "Inseam",
    aliases: ["Inseam"],
    color: "#495057",
    hex: 0x495057,
    side: "right",
    preferredView: "front",
    shape: "inseam",
  },
];

export class StitchHubAvatarViewer {
  constructor({ canvas, loadingEl, noticeEl, markersEl, badgeEl, labelsEl, leadersEl, onSelect }) {
    this.canvas = canvas;
    this.loadingEl = loadingEl;
    this.noticeEl = noticeEl;
    this.markersEl = markersEl;
    this.badgeEl = badgeEl;
    this.labelsEl = labelsEl;
    this.leadersEl = leadersEl;
    this.onSelect = onSelect || null;

    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.controls = null;
    this.avatarAssembly = null; // Parent group holding BOTH avatarRoot and guidesGroup
    this.avatarRoot = null;
    this.guidesGroup = null;
    this.resizeObserver = null;
    this.rafId = null;

    this.mode = "none"; // 'glb' | 'fallback_parametric'
    this.morphTargetsApplied = 0;
    this.availableMorphCount = 0;
    this.detectedMorphTargets = [];
    this.activeGender = "female";
    this.currentView = "front";
    this.guidesVisible = true;
    this.selectedMeasurementId = "all"; // 'all' or def.id
    this.state = { measurements: {}, unit: "in", heightCm: null };

    // Runtime guide entries for 3D-to-2D floating label projection
    this._activeGuides = []; // [{ id, label, valueText, color, anchorLocal, el, lineEl, dotEl, guideObj, materials, preferredView, side }]
    this._bodyProfile = null;
    this._lastProjectionSig = "";
    this._loadToken = 0;
  }

  _getActualHeightCm() {
    const h = Number(this.state.heightCm);
    return Number.isFinite(h) && h > 0 ? h : null;
  }

  _avatarHeightM() {
    const h = this._getActualHeightCm();
    const fallbackH = this.activeGender === "female" ? 165 : 174;
    return THREE.MathUtils.clamp(h || fallbackH, 100, 230) / 100;
  }

  _findEntry(def) {
    if (def.isHeight) {
      const h = this._getActualHeightCm();
      if (h == null) return null;
      return { value: h, displayName: "Height", unit: "cm", cm: h };
    }
    const { measurements, unit } = this.state;
    const aliases = new Set(def.aliases.map(normalizeMeasurementKey));
    const match = Object.entries(measurements || {}).find(([name, raw]) =>
      aliases.has(normalizeMeasurementKey(name))
      && raw !== null
      && raw !== ""
      && Number.isFinite(Number(raw))
      && Number(raw) > 0,
    );
    if (!match) return null;
    const [displayName, raw] = match;
    const value = Number(raw);
    return { value, displayName, unit, cm: toCentimetres(value, unit) };
  }

  _getCm(aliases, fallbackCm) {
    const { measurements, unit } = this.state;
    const normalizedAliases = new Set(aliases.map(normalizeMeasurementKey));
    const match = Object.entries(measurements || {}).find(([name, raw]) =>
      normalizedAliases.has(normalizeMeasurementKey(name))
      && raw !== null
      && raw !== ""
      && Number.isFinite(Number(raw))
      && Number(raw) > 0,
    );
    return match ? toCentimetres(Number(match[1]), unit) : fallbackCm;
  }

  _setNotice(text) {
    if (!this.noticeEl) return;
    if (!text) {
      this.noticeEl.hidden = true;
      this.noticeEl.textContent = "";
    } else {
      this.noticeEl.hidden = false;
      this.noticeEl.textContent = text;
    }
  }

  _setBadge(text, variant = "neutral") {
    if (!this.badgeEl) return;
    this.badgeEl.hidden = !text;
    this.badgeEl.textContent = text || "";
    this.badgeEl.dataset.variant = variant;
  }

  _disposeObject(obj) {
    if (!obj) return;
    obj.traverse((child) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach((m) => {
          if (m.map) m.map.dispose();
          m.dispose();
        });
      }
    });
  }

  _clearOverlayDom() {
    if (this.labelsEl) this.labelsEl.innerHTML = "";
    if (this.leadersEl) this.leadersEl.innerHTML = "";
    this._activeGuides = [];
    this._lastProjectionSig = "";
  }

  dispose() {
    this._loadToken++;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.resizeObserver) this.resizeObserver.disconnect();
    this.resizeObserver = null;
    this._clearOverlayDom();
    if (this.avatarAssembly) {
      this.scene?.remove(this.avatarAssembly);
      this._disposeObject(this.avatarAssembly);
      this.avatarAssembly = null;
    }
    this.avatarRoot = null;
    this.guidesGroup = null;
    if (this.controls) this.controls.dispose();
    this.controls = null;
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this.scene = null;
    this.camera = null;
    this.mode = "none";
    this.morphTargetsApplied = 0;
    this.availableMorphCount = 0;
    this.detectedMorphTargets = [];
    this._bodyProfile = null;
  }

  async init({ gender = "female", measurements = {}, unit = "in", heightCm = null }) {
    if (!this.canvas) return;
    this.activeGender = gender === "male" ? "male" : "female";
    this.state = {
      measurements: { ...(measurements || {}) },
      unit: unit || "in",
      heightCm: heightCm != null && heightCm !== "" && Number(heightCm) > 0 ? Number(heightCm) : null,
    };

    if (!this.renderer) {
      this._setupScene();
    }

    await this.loadAvatar(this.activeGender);
    this.rebuildGuides();
    this.setView(this.currentView);
  }

  _setupScene() {
    const parent = this.canvas.parentElement;
    const width = Math.max(280, parent?.clientWidth || 400);
    const height = Math.max(360, parent?.clientHeight || 500);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#eef1e9");

    this.camera = new THREE.PerspectiveCamera(34, width / height, 0.05, 100);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    // Soft studio lighting
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x899487, 1.9));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(3, 5, 4);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xe4eee5, 1.15);
    fill.position.set(-3.5, 2.2, -3);
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight(0xf6efe6, 0.75);
    rim.position.set(0, 3.5, -4);
    this.scene.add(rim);

    // Subtle fitting platform
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(1.15, 64),
      new THREE.MeshStandardMaterial({ color: 0xdce3d8, roughness: 0.92, metalness: 0.02 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.002;
    this.scene.add(floor);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.68, 0.7, 64),
      new THREE.MeshBasicMaterial({ color: 0xbcc9b7, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.001;
    this.scene.add(ring);

    // Parent group holding BOTH avatarRoot and guidesGroup so overlays follow any transform
    this.avatarAssembly = new THREE.Group();
    this.avatarAssembly.name = "avatar-assembly";
    this.scene.add(this.avatarAssembly);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.enablePan = false;
    this.controls.minDistance = 1.65;
    this.controls.maxDistance = 6.8;
    this.controls.minPolarAngle = 0.16;
    this.controls.maxPolarAngle = Math.PI - 0.16;

    const resize = () => {
      if (!this.renderer || !this.camera || !parent) return;
      const w = Math.max(260, parent.clientWidth);
      const h = Math.max(320, parent.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this._lastProjectionSig = "";
      this._updateFloatingLabels();
    };
    this.resizeObserver = new ResizeObserver(resize);
    if (parent) this.resizeObserver.observe(parent);

    const animate = () => {
      this.rafId = requestAnimationFrame(animate);
      this.controls?.update();
      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
        this._updateFloatingLabels();
      }
    };
    animate();
  }

  async loadAvatar(gender) {
    const token = ++this._loadToken;
    this.activeGender = gender === "male" ? "male" : "female";
    if (this.loadingEl) {
      this.loadingEl.hidden = false;
      this.loadingEl.textContent = "Loading 3D avatar…";
    }
    this._setNotice("");

    if (this.avatarRoot && this.avatarAssembly) {
      this.avatarAssembly.remove(this.avatarRoot);
      this._disposeObject(this.avatarRoot);
      this.avatarRoot = null;
    }

    const modelPath = AVATAR_MODELS[this.activeGender];
    const requestUrl = `${modelPath}?v=${MODEL_CACHE_TAG}`;
    try {
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(requestUrl);
      if (token !== this._loadToken || !this.avatarAssembly) return;

      const model = gltf.scene;
      model.name = "customer-avatar";
      const meshSummary = [];
      model.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.frustumCulled = false;
          if (obj.material) {
            obj.material = obj.material.clone();
            obj.material.needsUpdate = true;
          }
          const morphNames = obj.morphTargetDictionary
            ? Object.keys(obj.morphTargetDictionary)
            : [];
          meshSummary.push({
            mesh: obj.name || "(unnamed)",
            vertices: obj.geometry?.attributes?.position?.count || 0,
            morphTargets: morphNames,
          });
        }
      });

      console.info(
        `[StitchHub Avatar] Loaded ${modelPath} (${this.activeGender})`,
        meshSummary,
      );

      this._fitModelToHeight(model, this._avatarHeightM());
      this.avatarRoot = model;
      this.mode = "glb";
      this.avatarAssembly.add(model);

      this.resetMorphInfluences();
      const result = this._applyGlbMorphTargets();
      this.availableMorphCount = result.matchedCount;
      this.morphTargetsApplied = result.appliedCount;
      this.detectedMorphTargets = result.details;

      if (result.matchedCount > 0) {
        const label =
          result.appliedCount > 0
            ? `GLB model · ${result.appliedCount}/${result.matchedCount} morph targets active`
            : `GLB model · ${result.matchedCount} morph targets ready`;
        this._setBadge(label, "glb");
        this._setNotice("");
      } else {
        this._setBadge("GLB model · Generic shape", "glb");
        this._setNotice(
          "GLB avatar loaded without matching bust/waist/hip morph targets, so its mesh stays generic. Measurement guides reflect your entered values.",
        );
      }
    } catch (err) {
      if (token !== this._loadToken || !this.avatarAssembly) return;
      console.warn(`Could not load the GLB avatar at ${modelPath}; using the interactive proportional fallback.`, err);
      this.mode = "fallback_parametric";
      this.morphTargetsApplied = 0;
      this.availableMorphCount = 0;
      this.detectedMorphTargets = [];
      this.avatarRoot = this._buildFallbackMannequin();
      this.avatarAssembly.add(this.avatarRoot);
      this._setBadge("Generic fallback avatar", "fallback");
      this._setNotice(
        `The 3D model could not be loaded (${err?.message || "unknown model error"}). Showing an interactive proportional fallback built from available measurements.`,
      );
    } finally {
      if (token === this._loadToken && this.loadingEl) {
        this.loadingEl.hidden = true;
      }
    }
    this._bodyProfile = this._sampleBodyProfile();
  }

  _fitModelToHeight(model, targetHeightM) {
    model.scale.set(1, 1, 1);
    model.position.set(0, 0, 0);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3();
    box.getSize(size);
    if (size.y > 0) {
      model.scale.multiplyScalar(targetHeightM / size.y);
    }
    model.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(model);
    const center = new THREE.Vector3();
    scaledBox.getCenter(center);
    model.position.x -= center.x;
    model.position.z -= center.z;
    model.position.y -= scaledBox.min.y;
    model.updateMatrixWorld(true);
  }

  /**
   * Sample the actual torso & limb geometry of whichever avatar is loaded
   * (GLB or fallback mannequin) so guide lines hug the real mesh surface.
   */
  _sampleBodyProfile() {
    const H = this._avatarHeightM();
    const isFemale = this.activeGender === "female";

    const defaults = {
      height: H,
      maxX: H * 0.29,
      torsoSlices: {
        0.84: { halfX: H * 0.055, frontZ: H * 0.045, backZ: -H * 0.045, centerZ: 0 },
        0.815: { halfX: H * 0.115, frontZ: H * 0.068, backZ: -H * 0.058, centerZ: 0.005 },
        0.77: { halfX: H * 0.112, frontZ: H * 0.088, backZ: -H * 0.058, centerZ: 0.012 },
        0.72: { halfX: H * (isFemale ? 0.092 : 0.102), frontZ: H * 0.108, backZ: -H * 0.065, centerZ: 0.02 },
        0.675: { halfX: H * 0.085, frontZ: H * 0.098, backZ: -H * 0.056, centerZ: 0.018 },
        0.615: { halfX: H * 0.082, frontZ: H * 0.09, backZ: -H * 0.048, centerZ: 0.018 },
        0.48: { halfX: H * 0.114, frontZ: H * 0.088, backZ: -H * 0.072, centerZ: 0.008 },
      },
      armShoulder: new THREE.Vector3(H * 0.12, H * 0.8, 0.01),
      armElbow: new THREE.Vector3(H * 0.21, H * 0.65, 0.01),
      armWrist: new THREE.Vector3(H * 0.275, H * 0.54, 0.04),
    };

    if (!this.avatarRoot || !this.avatarAssembly) return defaults;

    this.avatarAssembly.updateMatrixWorld(true);
    const invAssembly = new THREE.Matrix4().copy(this.avatarAssembly.matrixWorld).invert();
    const tmp = new THREE.Vector3();
    const pts = [];

    this.avatarRoot.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
      const pos = obj.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / 5000));
      const toLocal = new THREE.Matrix4().multiplyMatrices(invAssembly, obj.matrixWorld);
      for (let i = 0; i < pos.count; i += step) {
        tmp.fromBufferAttribute(pos, i).applyMatrix4(toLocal);
        pts.push(tmp.clone());
      }
    });

    if (pts.length < 40) return defaults;

    const profile = {
      height: H,
      maxX: Math.max(...pts.map((p) => Math.abs(p.x))),
      torsoSlices: {},
      armShoulder: defaults.armShoulder.clone(),
      armElbow: defaults.armElbow.clone(),
      armWrist: defaults.armWrist.clone(),
    };

    for (const frac of [0.84, 0.815, 0.77, 0.72, 0.675, 0.615, 0.48]) {
      const yT = frac * H;
      const band = pts.filter((p) => Math.abs(p.y - yT) <= 0.022 * H);
      if (!band.length) {
        profile.torsoSlices[frac] = defaults.torsoSlices[frac];
        continue;
      }
      // Separate central torso from hanging arms using |x| gap detection
      const absXs = band.map((p) => Math.abs(p.x)).sort((a, b) => a - b);
      let gapCut = frac >= 0.78 ? 0.145 * H : 0.125 * H;
      if (frac < 0.76 && frac > 0.5) {
        let bestGap = 0;
        for (let i = 0; i < absXs.length - 1; i++) {
          if (absXs[i] >= 0.068 * H && absXs[i] <= 0.155 * H) {
            const g = absXs[i + 1] - absXs[i];
            if (g > bestGap && g > 0.008 * H) {
              bestGap = g;
              gapCut = (absXs[i] + absXs[i + 1]) / 2;
            }
          }
        }
      }
      const torso = band.filter((p) => Math.abs(p.x) <= gapCut);
      const use = torso.length >= 6 ? torso : band;
      const maxX = Math.max(...use.map((p) => Math.abs(p.x)));
      const frontZ = Math.max(...use.map((p) => p.z));
      const backZ = Math.min(...use.map((p) => p.z));
      profile.torsoSlices[frac] = {
        halfX: THREE.MathUtils.clamp(maxX, 0.04 * H, 0.16 * H),
        frontZ,
        backZ,
        centerZ: (frontZ + backZ) / 2,
      };
    }

    // Approximate left/right arm path (+X side; mirror for -X) from outer arm points
    const pickOuterArm = (yMin, yMax) => {
      const band = pts.filter((p) => p.x > 0.11 * H && p.y >= yMin * H && p.y <= yMax * H);
      if (!band.length) return null;
      const avgY = band.reduce((s, p) => s + p.y, 0) / band.length;
      const avgX = band.reduce((s, p) => s + p.x, 0) / band.length;
      const avgZ = band.reduce((s, p) => s + p.z, 0) / band.length;
      return new THREE.Vector3(avgX, avgY, avgZ);
    };

    const sPt = pickOuterArm(0.76, 0.82);
    const ePt = pickOuterArm(0.62, 0.68);
    const wPt = pickOuterArm(0.52, 0.58);
    if (sPt) profile.armShoulder = sPt.clone().add(new THREE.Vector3(0.015, 0.01, 0.01));
    if (ePt) profile.armElbow = ePt.clone().add(new THREE.Vector3(0.018, 0, 0.012));
    if (wPt) profile.armWrist = wPt.clone().add(new THREE.Vector3(0.018, 0, 0.018));

    return profile;
  }

  resetMorphInfluences() {
    if (!this.avatarRoot) return;
    this.avatarRoot.traverse((obj) => {
      if (obj.isMesh && Array.isArray(obj.morphTargetInfluences)) {
        for (let i = 0; i < obj.morphTargetInfluences.length; i++) {
          obj.morphTargetInfluences[i] = 0;
        }
      }
    });
    this.morphTargetsApplied = 0;
  }

  _classifyMorphName(name) {
    const key = String(name || "").toLowerCase().trim();
    if (key.includes("bust") || key.includes("chest")) return "bust";
    if (key.includes("waist")) return "waist";
    if (key.includes("hips") || key.includes("hip")) return "hip";
    if (key.includes("shoulder")) return "shoulder";
    return null;
  }

  _applyGlbMorphTargets() {
    if (!this.avatarRoot || this.mode !== "glb") {
      return { matchedCount: 0, appliedCount: 0, details: [] };
    }

    this.resetMorphInfluences();

    const vals = {
      bust: this._getCm(["Bust", "Chest / Bust", "Chest"], null),
      waist: this._getCm(["Waist"], null),
      hip: this._getCm(["Hips", "Hip"], null),
      shoulder: this._getCm(["Shoulder"], null),
    };
    const cfgMap = AVATAR_MORPH_CONFIG[this.activeGender] || AVATAR_MORPH_CONFIG.female;

    let matchedCount = 0;
    let appliedCount = 0;
    const details = [];

    this.avatarRoot.traverse((obj) => {
      if (!obj.isMesh || !obj.morphTargetDictionary || !obj.morphTargetInfluences) return;
      for (const [name, index] of Object.entries(obj.morphTargetDictionary)) {
        const target = this._classifyMorphName(name);
        if (!target) continue;
        matchedCount++;

        const cfg = cfgMap[target];
        const valueCm = vals[target];
        let influence = 0;
        if (valueCm != null && cfg) {
          influence = THREE.MathUtils.clamp(
            (valueCm - cfg.baselineCm) / cfg.spanCm,
            cfg.min,
            cfg.max,
          );
          obj.morphTargetInfluences[index] = influence;
          appliedCount++;
        } else {
          obj.morphTargetInfluences[index] = 0;
        }

        details.push({
          meshName: obj.name || "(unnamed)",
          morphName: name,
          matchedKey: target,
          index,
          valueCm: valueCm != null ? Number(valueCm.toFixed(1)) : null,
          influence: Number(influence.toFixed(3)),
        });
      }
    });

    if (details.length) {
      console.info(
        `[StitchHub Avatar] Morph targets updated (${this.activeGender}):`,
        details,
      );
    }

    return { matchedCount, appliedCount, details };
  }

  _buildFallbackMannequin() {
    const H = this._avatarHeightM();
    const isFemale = this.activeGender === "female";

    const bustCm = this._getCm(["Bust", "Chest / Bust", "Chest"], isFemale ? 90 : 98);
    const waistCm = this._getCm(["Waist"], isFemale ? 72 : 84);
    const hipCm = this._getCm(["Hips", "Hip"], isFemale ? 96 : 98);
    const shoulderCm = this._getCm(["Shoulder"], isFemale ? 39 : 44);
    const inseamCm = this._getCm(["Inseam"], H * 100 * 0.45);
    const armCm = this._getCm(["Arm length", "Sleeve length"], H * 100 * 0.34);

    const circToAxes = (circCm, aspect = 1.24) => {
      const rAvgM = THREE.MathUtils.clamp((circCm / 100) / (Math.PI * 2), 0.06, 0.3);
      return { rx: rAvgM * Math.sqrt(aspect), rz: rAvgM / Math.sqrt(aspect) };
    };

    const bust = circToAxes(bustCm, isFemale ? 1.2 : 1.28);
    const waist = circToAxes(waistCm, isFemale ? 1.22 : 1.25);
    const hip = circToAxes(hipCm, isFemale ? 1.3 : 1.24);
    const halfShoulder = THREE.MathUtils.clamp((shoulderCm / 100) / 2, 0.14, 0.3);
    const crotchY = THREE.MathUtils.clamp(inseamCm / 100, H * 0.38, H * 0.5);
    const armLen = THREE.MathUtils.clamp(armCm / 100, H * 0.25, H * 0.42);

    const group = new THREE.Group();
    group.name = "fallback-parametric-avatar";

    const bodyMat = new THREE.MeshStandardMaterial({
      color: isFemale ? 0x9ab099 : 0x8ea39a,
      roughness: 0.62,
      metalness: 0.04,
    });
    const skinMat = new THREE.MeshStandardMaterial({
      color: 0xd8c3b2,
      roughness: 0.72,
      metalness: 0.02,
    });
    const jointMat = new THREE.MeshStandardMaterial({
      color: 0x7b927d,
      roughness: 0.65,
      metalness: 0.06,
    });

    const torsoLevels = [
      { y: crotchY - 0.015, rx: hip.rx * 0.88, rz: hip.rz * 0.86 },
      { y: H * 0.48, rx: hip.rx, rz: hip.rz },
      { y: H * 0.56, rx: (waist.rx + hip.rx) * 0.49, rz: (waist.rz + hip.rz) * 0.48 },
      { y: H * 0.615, rx: waist.rx, rz: waist.rz },
      { y: H * 0.675, rx: (waist.rx + bust.rx) * 0.5, rz: (waist.rz + bust.rz) * 0.5 },
      { y: H * 0.72, rx: bust.rx, rz: bust.rz },
      { y: H * 0.78, rx: halfShoulder * 0.92, rz: bust.rz * 0.82 },
      { y: H * 0.82, rx: halfShoulder * 0.74, rz: bust.rz * 0.58 },
      { y: H * 0.845, rx: 0.056, rz: 0.056 },
    ];

    const segs = 40;
    const positions = [];
    const indices = [];
    torsoLevels.forEach((lvl) => {
      for (let i = 0; i <= segs; i++) {
        const theta = (i / segs) * Math.PI * 2;
        positions.push(Math.cos(theta) * lvl.rx, lvl.y, Math.sin(theta) * lvl.rz);
      }
    });
    const stride = segs + 1;
    for (let r = 0; r < torsoLevels.length - 1; r++) {
      for (let i = 0; i < segs; i++) {
        const a = r * stride + i;
        const b = a + 1;
        const c = (r + 1) * stride + i;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const torsoGeo = new THREE.BufferGeometry();
    torsoGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    torsoGeo.setIndex(indices);
    torsoGeo.computeVertexNormals();
    group.add(new THREE.Mesh(torsoGeo, bodyMat));

    // Neck + Head
    const neckH = H * 0.055;
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.058, neckH, 24), skinMat);
    neck.position.y = H * 0.845 + neckH * 0.4;
    group.add(neck);

    const headR = H * 0.062;
    const head = new THREE.Mesh(new THREE.SphereGeometry(headR, 32, 24), skinMat);
    head.scale.set(0.84, 1.12, 0.92);
    head.position.y = H - headR * 1.08;
    group.add(head);

    // Arms
    const armR = isFemale ? 0.036 : 0.044;
    const shoulderY = H * 0.805;
    [-1, 1].forEach((side) => {
      const shoulderBall = new THREE.Mesh(new THREE.SphereGeometry(armR * 1.25, 20, 16), jointMat);
      shoulderBall.position.set(side * halfShoulder * 0.95, shoulderY, 0);
      group.add(shoulderBall);

      const armGroup = new THREE.Group();
      armGroup.position.set(side * halfShoulder * 0.95, shoulderY, 0);
      armGroup.rotation.z = side * 0.24;

      const upperLen = armLen * 0.5;
      const lowerLen = armLen * 0.46;

      const upper = new THREE.Mesh(
        new THREE.CapsuleGeometry(armR, Math.max(0.08, upperLen - armR * 2), 8, 16),
        skinMat,
      );
      upper.position.y = -upperLen / 2;
      armGroup.add(upper);

      const elbow = new THREE.Mesh(new THREE.SphereGeometry(armR * 0.92, 16, 12), jointMat);
      elbow.position.y = -upperLen;
      armGroup.add(elbow);

      const lower = new THREE.Mesh(
        new THREE.CapsuleGeometry(armR * 0.82, Math.max(0.08, lowerLen - armR * 1.6), 8, 16),
        skinMat,
      );
      lower.position.y = -upperLen - lowerLen / 2;
      armGroup.add(lower);

      const hand = new THREE.Mesh(new THREE.SphereGeometry(armR * 0.85, 16, 12), skinMat);
      hand.scale.set(0.7, 1.35, 0.55);
      hand.position.y = -upperLen - lowerLen - 0.03;
      armGroup.add(hand);

      group.add(armGroup);
    });

    // Legs
    const legOffset = Math.max(0.085, hip.rx * 0.48);
    const thighR = THREE.MathUtils.clamp(hip.rx * 0.42, 0.06, 0.11);
    const ankleR = thighR * 0.46;
    const legLen = Math.max(0.35, crotchY);
    [-1, 1].forEach((side) => {
      const upperLeg = new THREE.Mesh(
        new THREE.CylinderGeometry(thighR, thighR * 0.72, legLen * 0.52, 24),
        bodyMat,
      );
      upperLeg.position.set(side * legOffset, crotchY - legLen * 0.25, 0);
      group.add(upperLeg);

      const knee = new THREE.Mesh(new THREE.SphereGeometry(thighR * 0.7, 18, 14), skinMat);
      knee.position.set(side * legOffset, crotchY - legLen * 0.51, 0.005);
      group.add(knee);

      const lowerLeg = new THREE.Mesh(
        new THREE.CylinderGeometry(thighR * 0.68, ankleR, legLen * 0.44, 24),
        skinMat,
      );
      lowerLeg.position.set(side * legOffset, crotchY - legLen * 0.74, 0);
      group.add(lowerLeg);

      const foot = new THREE.Mesh(new THREE.BoxGeometry(ankleR * 2.1, 0.04, 0.17), jointMat);
      foot.position.set(side * legOffset, 0.02, 0.04);
      group.add(foot);
    });

    return group;
  }

  updateMeasurements({ measurements, unit, heightCm }) {
    this.state = {
      measurements: { ...(measurements || {}) },
      unit: unit || this.state.unit,
      heightCm:
        heightCm != null && heightCm !== "" && Number(heightCm) > 0
          ? Number(heightCm)
          : null,
    };

    if (this.mode === "fallback_parametric" && this.avatarAssembly) {
      if (this.avatarRoot) {
        this.avatarAssembly.remove(this.avatarRoot);
        this._disposeObject(this.avatarRoot);
      }
      this.avatarRoot = this._buildFallbackMannequin();
      this.avatarAssembly.add(this.avatarRoot);
    } else if (this.mode === "glb" && this.avatarRoot) {
      this._fitModelToHeight(this.avatarRoot, this._avatarHeightM());
      const result = this._applyGlbMorphTargets();
      this.availableMorphCount = result.matchedCount;
      this.morphTargetsApplied = result.appliedCount;
      this.detectedMorphTargets = result.details;
      if (result.matchedCount > 0) {
        const label =
          result.appliedCount > 0
            ? `GLB model · ${result.appliedCount}/${result.matchedCount} morph targets active`
            : `GLB model · ${result.matchedCount} morph targets ready`;
        this._setBadge(label, "glb");
        this._setNotice("");
      }
    }

    this._bodyProfile = this._sampleBodyProfile();
    this.rebuildGuides();
    if (this.controls) {
      this.controls.target.set(0, this._avatarHeightM() / 2, 0);
      this.controls.update();
    }
  }

  getAvailableMeasurements() {
    return MEASUREMENT_GUIDE_DEFS.map((def) => {
      const entry = this._findEntry(def);
      return {
        id: def.id,
        label: entry?.displayName || def.label,
        color: def.color,
        available: Boolean(entry),
        valueText: entry ? this._formatEntry(entry) : null,
        preferredView: def.preferredView,
      };
    });
  }

  _formatEntry(entry) {
    if (!entry) return "";
    if (entry.unit === "cm") {
      return `${Number.isInteger(entry.value) ? entry.value : entry.value.toFixed(1)} cm`;
    }
    return `${entry.value.toFixed(1)} ${entry.unit}`;
  }

  showAllMeasurements() {
    this.guidesVisible = true;
    this.selectedMeasurementId = "all";
    if (this.guidesGroup) this.guidesGroup.visible = true;
    this._applyHighlightState();
    this._lastProjectionSig = "";
    this._updateFloatingLabels();
    this._updateSummaryHint();
  }

  hideMeasurements() {
    this.guidesVisible = false;
    if (this.guidesGroup) this.guidesGroup.visible = false;
    if (this.labelsEl) this.labelsEl.style.display = "none";
    if (this.leadersEl) this.leadersEl.style.display = "none";
    this._updateSummaryHint();
  }

  setGuidesVisible(visible) {
    if (visible) this.showAllMeasurements();
    else this.hideMeasurements();
  }

  selectMeasurement(id = "all", { autoRotate = false } = {}) {
    this.selectedMeasurementId = id || "all";
    if (id !== "all" && !this.guidesVisible) {
      this.guidesVisible = true;
      if (this.guidesGroup) this.guidesGroup.visible = true;
    }
    this._applyHighlightState();
    this._lastProjectionSig = "";
    this._updateFloatingLabels();
    this._updateSummaryHint();

    if (autoRotate && id !== "all") {
      const def = MEASUREMENT_GUIDE_DEFS.find((d) => d.id === id);
      if (def?.preferredView && def.preferredView !== this.currentView) {
        this.setView(def.preferredView);
      }
    }
  }

  _updateSummaryHint() {
    if (!this.markersEl) return;
    if (!this.guidesVisible) {
      this.markersEl.hidden = false;
      this.markersEl.innerHTML =
        '<span class="avatar-marker-label">Measurement overlays hidden.</span>';
      return;
    }
    if (!this._activeGuides.length) {
      this.markersEl.hidden = false;
      this.markersEl.innerHTML =
        '<span class="avatar-marker-label">Enter measurements to display visual guides on the avatar.</span>';
      return;
    }
    this.markersEl.hidden = true;
    this.markersEl.innerHTML = "";
  }

  _makeTube(points, radius, colorHex) {
    const curve = new THREE.CatmullRomCurve3(points);
    const geo = new THREE.TubeGeometry(curve, Math.max(18, points.length * 8), radius, 10, false);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.96,
      depthTest: true,
    });
    return { mesh: new THREE.Mesh(geo, mat), mat };
  }

  _makeEllipsePoints(rx, rz, y, centerZ = 0, segs = 64) {
    const pts = [];
    for (let i = 0; i < segs; i++) {
      const t = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(t) * rx, y, centerZ + Math.sin(t) * rz));
    }
    return pts;
  }

  _makeClosedLoop(points, radius, colorHex) {
    const curve = new THREE.CatmullRomCurve3(points, true);
    const geo = new THREE.TubeGeometry(curve, Math.max(48, points.length), radius, 8, true);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.95,
    });
    return { mesh: new THREE.Mesh(geo, mat), mat };
  }

  _makeDot(pos, radius, colorHex) {
    const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 1.0 });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 12), mat);
    mesh.position.copy(pos);
    return { mesh, mat };
  }

  rebuildGuides() {
    if (!this.avatarAssembly) return;
    if (this.guidesGroup) {
      this.avatarAssembly.remove(this.guidesGroup);
      this._disposeObject(this.guidesGroup);
      this.guidesGroup = null;
    }
    this._clearOverlayDom();

    const group = new THREE.Group();
    group.name = "measurement-guides";
    const bp = this._bodyProfile || this._sampleBodyProfile();
    const H = bp.height;

    const svgNS = "http://www.w3.org/2000/svg";

    for (const def of MEASUREMENT_GUIDE_DEFS) {
      const entry = this._findEntry(def);
      if (!entry) continue;

      const sub = new THREE.Group();
      sub.name = `guide-${def.id}`;
      const mats = [];
      let anchorLocal = new THREE.Vector3(0, H * 0.6, 0.12);
      const rTube = 0.0052;

      if (def.shape === "vertical_ruler") {
        // Height ruler placed neatly beside the left side of the avatar
        const x = -(bp.maxX + 0.085);
        const { mesh, mat } = this._makeTube(
          [new THREE.Vector3(x, 0.0, 0), new THREE.Vector3(x, H, 0)],
          0.0046,
          def.hex,
        );
        sub.add(mesh);
        mats.push(mat);

        // Top and bottom end ticks
        [0.0, H].forEach((yy) => {
          const tick = this._makeTube(
            [new THREE.Vector3(x - 0.035, yy, 0), new THREE.Vector3(x + 0.045, yy, 0)],
            0.004,
            def.hex,
          );
          sub.add(tick.mesh);
          mats.push(tick.mat);
        });
        // Subtle mid ticks at 25%, 50%, 75%
        [0.25, 0.5, 0.75].forEach((frac) => {
          const tick = this._makeTube(
            [new THREE.Vector3(x - 0.018, H * frac, 0), new THREE.Vector3(x + 0.018, H * frac, 0)],
            0.0028,
            def.hex,
          );
          sub.add(tick.mesh);
          mats.push(tick.mat);
        });
        anchorLocal = new THREE.Vector3(x, H * 0.55, 0);
      } else if (def.shape === "ellipse") {
        const slice = bp.torsoSlices[def.yFrac] || bp.torsoSlices[0.615];
        const y = H * def.yFrac;
        const rx = Math.max(slice.halfX + 0.009, 0.09);
        const rz = Math.max((slice.frontZ - slice.backZ) / 2 + 0.012, 0.075);
        const pts = this._makeEllipsePoints(rx, rz, y, slice.centerZ, 64);
        const loop = this._makeClosedLoop(pts, rTube, def.hex);
        sub.add(loop.mesh);
        mats.push(loop.mat);
        const sideSign = def.side === "left" ? -1 : 1;
        anchorLocal = new THREE.Vector3(sideSign * rx, y, slice.centerZ + rz * 0.25);
      } else if (def.shape === "shoulder_arc") {
        const slice = bp.torsoSlices[0.815] || bp.torsoSlices[0.77];
        const y = H * 0.812;
        const halfX = Math.max(slice.halfX * 1.16, H * 0.118);
        const pts = [
          new THREE.Vector3(-halfX, y - 0.012, slice.centerZ + 0.01),
          new THREE.Vector3(-halfX * 0.48, y + 0.018, slice.frontZ * 0.58 + 0.012),
          new THREE.Vector3(0, y + 0.025, slice.frontZ * 0.65 + 0.015),
          new THREE.Vector3(halfX * 0.48, y + 0.018, slice.frontZ * 0.58 + 0.012),
          new THREE.Vector3(halfX, y - 0.012, slice.centerZ + 0.01),
        ];
        const arc = this._makeTube(pts, rTube, def.hex);
        sub.add(arc.mesh);
        mats.push(arc.mat);
        const dL = this._makeDot(pts[0], 0.011, def.hex);
        const dR = this._makeDot(pts[4], 0.011, def.hex);
        sub.add(dL.mesh, dR.mesh);
        mats.push(dL.mat, dR.mat);
        anchorLocal = pts[4].clone();
      } else if (def.shape === "armhole_loop") {
        // Vertical tilted elliptical loop around the right shoulder/armpit opening
        const slice = bp.torsoSlices[0.77] || bp.torsoSlices[0.72];
        const cx = slice.halfX * 1.04 + 0.01;
        const cy = H * 0.768;
        const cz = slice.centerZ + 0.01;
        const ry = H * 0.056;
        const rz = H * 0.044;
        const pts = [];
        for (let i = 0; i < 40; i++) {
          const t = (i / 40) * Math.PI * 2;
          pts.push(
            new THREE.Vector3(
              cx + Math.cos(t) * 0.014,
              cy + Math.sin(t) * ry,
              cz + Math.cos(t) * rz,
            ),
          );
        }
        const loop = this._makeClosedLoop(pts, 0.0046, def.hex);
        sub.add(loop.mesh);
        mats.push(loop.mat);
        anchorLocal = new THREE.Vector3(cx + 0.018, cy + ry * 0.25, cz + rz * 0.6);
      } else if (def.shape === "arm_left") {
        // Follow LEFT arm (-X) shoulder -> elbow -> wrist
        const pts = [
          new THREE.Vector3(-bp.armShoulder.x, bp.armShoulder.y, bp.armShoulder.z),
          new THREE.Vector3(-bp.armElbow.x, bp.armElbow.y, bp.armElbow.z),
          new THREE.Vector3(-bp.armWrist.x, bp.armWrist.y, bp.armWrist.z),
        ];
        const tube = this._makeTube(pts, 0.0048, def.hex);
        sub.add(tube.mesh);
        mats.push(tube.mat);
        const d0 = this._makeDot(pts[0], 0.0095, def.hex);
        const d2 = this._makeDot(pts[2], 0.0095, def.hex);
        sub.add(d0.mesh, d2.mesh);
        mats.push(d0.mat, d2.mat);
        anchorLocal = pts[1].clone();
      } else if (def.shape === "sleeve_right") {
        // Follow RIGHT arm (+X) shoulder -> elbow -> lower forearm
        const midForearm = bp.armElbow.clone().lerp(bp.armWrist, 0.62);
        const pts = [
          bp.armShoulder.clone().add(new THREE.Vector3(0.008, 0.004, 0.01)),
          bp.armElbow.clone().add(new THREE.Vector3(0.012, 0, 0.01)),
          midForearm.add(new THREE.Vector3(0.012, 0, 0.012)),
        ];
        const tube = this._makeTube(pts, 0.0048, def.hex);
        sub.add(tube.mesh);
        mats.push(tube.mat);
        const d0 = this._makeDot(pts[0], 0.0095, def.hex);
        const d2 = this._makeDot(pts[2], 0.0095, def.hex);
        sub.add(d0.mesh, d2.mesh);
        mats.push(d0.mat, d2.mat);
        anchorLocal = pts[1].clone();
      } else if (def.shape === "torso_length") {
        // Vertical line hugging front torso from shoulder seam to garment hem
        const topSlice = bp.torsoSlices[0.815] || bp.torsoSlices[0.77];
        const bustSlice = bp.torsoSlices[0.72] || topSlice;
        const waistSlice = bp.torsoSlices[0.615] || bustSlice;
        const dn = entry.displayName.toLowerCase();
        const bottomFrac = dn.includes("kurti") ? 0.34 : dn.includes("shirt") ? 0.48 : dn.includes("body") ? 0.56 : 0.605;
        const x = -0.048;
        const zFront = Math.max(bustSlice.frontZ, waistSlice.frontZ) + 0.018;
        const pts = [
          new THREE.Vector3(x, H * 0.815, topSlice.frontZ * 0.55 + 0.018),
          new THREE.Vector3(x, H * 0.72, bustSlice.frontZ + 0.016),
          new THREE.Vector3(x, H * bottomFrac, zFront),
        ];
        const tube = this._makeTube(pts, 0.0048, def.hex);
        sub.add(tube.mesh);
        mats.push(tube.mat);
        const dTop = this._makeDot(pts[0], 0.009, def.hex);
        const dBot = this._makeDot(pts[2], 0.009, def.hex);
        sub.add(dTop.mesh, dBot.mesh);
        mats.push(dTop.mat, dBot.mat);
        anchorLocal = new THREE.Vector3(x, H * ((0.815 + bottomFrac) / 2), zFront + 0.005);
      } else if (def.shape === "neck_front") {
        const sTop = bp.torsoSlices[0.84] || bp.torsoSlices[0.815];
        const sLow = bp.torsoSlices[0.77] || bp.torsoSlices[0.72];
        const zTop = Math.max(sTop.frontZ + 0.014, 0.058);
        const zLow = Math.max(sLow.frontZ + 0.016, 0.088);
        const pts = [
          new THREE.Vector3(0.012, H * 0.842, zTop),
          new THREE.Vector3(0.012, H * 0.808, (zTop + zLow) / 2 + 0.012),
          new THREE.Vector3(0.012, H * 0.772, zLow),
        ];
        const tube = this._makeTube(pts, 0.0052, def.hex);
        sub.add(tube.mesh);
        mats.push(tube.mat);
        const d0 = this._makeDot(pts[0], 0.009, def.hex);
        const d2 = this._makeDot(pts[2], 0.009, def.hex);
        sub.add(d0.mesh, d2.mesh);
        mats.push(d0.mat, d2.mat);
        anchorLocal = pts[1].clone();
      } else if (def.shape === "neck_back") {
        const sTop = bp.torsoSlices[0.84] || bp.torsoSlices[0.815];
        const sLow = bp.torsoSlices[0.77] || bp.torsoSlices[0.72];
        const zTop = Math.min(sTop.backZ - 0.014, -0.052);
        const zLow = Math.min(sLow.backZ - 0.016, -0.068);
        const pts = [
          new THREE.Vector3(-0.012, H * 0.844, zTop),
          new THREE.Vector3(-0.012, H * 0.812, (zTop + zLow) / 2 - 0.008),
          new THREE.Vector3(-0.012, H * 0.778, zLow),
        ];
        const tube = this._makeTube(pts, 0.0052, def.hex);
        sub.add(tube.mesh);
        mats.push(tube.mat);
        const d0 = this._makeDot(pts[0], 0.009, def.hex);
        const d2 = this._makeDot(pts[2], 0.009, def.hex);
        sub.add(d0.mesh, d2.mesh);
        mats.push(d0.mat, d2.mat);
        anchorLocal = pts[1].clone();
      } else if (def.shape === "inseam") {
        const inseamM = THREE.MathUtils.clamp(entry.cm / 100, 0.35, H * 0.48);
        const pts = [
          new THREE.Vector3(0.025, 0.02, 0.06),
          new THREE.Vector3(0.025, inseamM, 0.06),
        ];
        const tube = this._makeTube(pts, 0.0045, def.hex);
        sub.add(tube.mesh);
        mats.push(tube.mat);
        const d0 = this._makeDot(pts[0], 0.009, def.hex);
        const d1 = this._makeDot(pts[1], 0.009, def.hex);
        sub.add(d0.mesh, d1.mesh);
        mats.push(d0.mat, d1.mat);
        anchorLocal = new THREE.Vector3(0.025, inseamM * 0.52, 0.06);
      }

      group.add(sub);

      // Build floating label pill & SVG leader line
      let labelEl = null;
      let lineEl = null;
      let dotEl = null;
      const valueText = this._formatEntry(entry);
      const displayLabel = entry.displayName;

      if (this.labelsEl) {
        labelEl = document.createElement("button");
        labelEl.type = "button";
        labelEl.className = "floating-measure-label";
        labelEl.dataset.measureId = def.id;
        labelEl.style.setProperty("--guide-color", def.color);
        labelEl.innerHTML = `<i style="background:${def.color}"></i><span>${displayLabel}</span><b>${valueText}</b>`;
        labelEl.addEventListener("click", (e) => {
          e.stopPropagation();
          const next = this.selectedMeasurementId === def.id ? "all" : def.id;
          this.selectMeasurement(next);
          this.onSelect?.(next);
        });
        this.labelsEl.appendChild(labelEl);
      }

      if (this.leadersEl) {
        lineEl = document.createElementNS(svgNS, "line");
        lineEl.setAttribute("stroke", def.color);
        lineEl.setAttribute("stroke-width", "1.6");
        lineEl.setAttribute("stroke-dasharray", "3 2");
        lineEl.setAttribute("opacity", "0.88");
        this.leadersEl.appendChild(lineEl);

        dotEl = document.createElementNS(svgNS, "circle");
        dotEl.setAttribute("r", "3.5");
        dotEl.setAttribute("fill", def.color);
        dotEl.setAttribute("stroke", "#ffffff");
        dotEl.setAttribute("stroke-width", "1.2");
        this.leadersEl.appendChild(dotEl);
      }

      this._activeGuides.push({
        id: def.id,
        label: displayLabel,
        valueText,
        color: def.color,
        side: def.side,
        preferredView: def.preferredView,
        anchorLocal,
        guideObj: sub,
        materials: mats,
        el: labelEl,
        lineEl,
        dotEl,
      });
    }

    group.visible = this.guidesVisible;
    this.guidesGroup = group;
    this.avatarAssembly.add(group);
    this._applyHighlightState();
    this._lastProjectionSig = "";
    this._updateFloatingLabels();
    this._updateSummaryHint();
  }

  _applyHighlightState() {
    const sel = this.selectedMeasurementId;
    for (const g of this._activeGuides) {
      const isFocused = sel === "all" || sel === g.id;
      g.materials.forEach((m) => {
        m.opacity = isFocused ? 0.96 : 0.16;
      });
      g.guideObj.scale.setScalar(sel === g.id ? 1.012 : 1.0);
      if (g.el) {
        g.el.classList.toggle("focused", sel === g.id);
        g.el.classList.toggle("dimmed", sel !== "all" && sel !== g.id);
      }
      if (g.lineEl) g.lineEl.setAttribute("opacity", isFocused ? "0.88" : "0.14");
      if (g.dotEl) g.dotEl.setAttribute("opacity", isFocused ? "1" : "0.18");
    }
  }

  /**
   * Project 3D anchor points to 2D canvas coordinates and lay out floating labels
   * in left/right anti-overlap columns connected by SVG leader lines.
   */
  _updateFloatingLabels() {
    if (!this.camera || !this.canvas || !this.labelsEl || !this.guidesGroup) return;

    if (!this.guidesVisible || !this._activeGuides.length) {
      this.labelsEl.style.display = "none";
      if (this.leadersEl) this.leadersEl.style.display = "none";
      return;
    }

    this.labelsEl.style.display = "block";
    if (this.leadersEl) this.leadersEl.style.display = "block";

    const w = this.canvas.clientWidth || 400;
    const h = this.canvas.clientHeight || 480;
    if (this.leadersEl) {
      this.leadersEl.setAttribute("viewBox", `0 0 ${w} ${h}`);
      this.leadersEl.setAttribute("width", String(w));
      this.leadersEl.setAttribute("height", String(h));
    }

    // Build quick signature to skip unnecessary DOM layout work when idle
    const cp = this.camera.position;
    const ct = this.controls?.target || new THREE.Vector3();
    const ar = this.avatarAssembly.rotation;
    const sig = `${cp.x.toFixed(3)},${cp.y.toFixed(3)},${cp.z.toFixed(3)}|${ct.y.toFixed(3)}|${ar.y.toFixed(3)}|${w}x${h}|${this.selectedMeasurementId}`;
    if (sig === this._lastProjectionSig) return;
    this._lastProjectionSig = sig;

    this.avatarAssembly.updateMatrixWorld(true);
    const worldPt = new THREE.Vector3();
    const proj = new THREE.Vector3();

    const leftItems = [];
    const rightItems = [];
    const isNarrow = w < 460;
    const labelGap = isNarrow ? 25 : 29;
    const padTop = 44;
    const padBottom = h - 22;

    for (const g of this._activeGuides) {
      worldPt.copy(g.anchorLocal).applyMatrix4(this.avatarAssembly.matrixWorld);
      proj.copy(worldPt).project(this.camera);

      // Keep off-frustum points safely inside canvas edges
      const sx = THREE.MathUtils.clamp((proj.x * 0.5 + 0.5) * w, 12, w - 12);
      const sy = THREE.MathUtils.clamp((-proj.y * 0.5 + 0.5) * h, padTop, padBottom);

      // Route to left or right column based on screen position so lines don't cross the body
      const item = { g, sx, sy, targetY: sy };
      const preferLeft = this.selectedMeasurementId === g.id ? g.side === "left" : sx < w * 0.5;
      if (preferLeft) leftItems.push(item);
      else rightItems.push(item);
    }

    // Anti-overlap relaxation pass per side column
    const relaxColumn = (items) => {
      items.sort((a, b) => a.sy - b.sy);
      for (let i = 1; i < items.length; i++) {
        if (items[i].targetY - items[i - 1].targetY < labelGap) {
          items[i].targetY = items[i - 1].targetY + labelGap;
        }
      }
      // Pull back upward if bottom overflows
      if (items.length && items[items.length - 1].targetY > padBottom) {
        let shift = items[items.length - 1].targetY - padBottom;
        for (let i = items.length - 1; i >= 0; i--) {
          items[i].targetY -= shift;
          if (i > 0 && items[i].targetY - items[i - 1].targetY < labelGap) {
            shift = labelGap - (items[i].targetY - items[i - 1].targetY);
          } else {
            shift = 0;
          }
        }
      }
      // Final clamp inside top boundary
      for (let i = 0; i < items.length; i++) {
        items[i].targetY = THREE.MathUtils.clamp(items[i].targetY, padTop, padBottom);
      }
    };

    relaxColumn(leftItems);
    relaxColumn(rightItems);

    const edgePad = isNarrow ? 6 : 12;
    const applyItem = (item, isLeft) => {
      const { g, sx, sy, targetY } = item;
      if (g.el) {
        g.el.style.top = `${targetY.toFixed(1)}px`;
        if (isLeft) {
          g.el.style.left = `${edgePad}px`;
          g.el.style.right = "auto";
          g.el.classList.add("side-left");
          g.el.classList.remove("side-right");
        } else {
          g.el.style.right = `${edgePad}px`;
          g.el.style.left = "auto";
          g.el.classList.add("side-right");
          g.el.classList.remove("side-left");
        }
      }
      if (g.lineEl && g.dotEl) {
        const labelX = isLeft ? Math.min(sx, edgePad + (isNarrow ? 98 : 138)) : Math.max(sx, w - edgePad - (isNarrow ? 98 : 138));
        g.lineEl.setAttribute("x1", sx.toFixed(1));
        g.lineEl.setAttribute("y1", sy.toFixed(1));
        g.lineEl.setAttribute("x2", labelX.toFixed(1));
        g.lineEl.setAttribute("y2", targetY.toFixed(1));
        g.dotEl.setAttribute("cx", sx.toFixed(1));
        g.dotEl.setAttribute("cy", sy.toFixed(1));
      }
    };

    leftItems.forEach((it) => applyItem(it, true));
    rightItems.forEach((it) => applyItem(it, false));
  }

  setView(view = "front") {
    if (!this.camera || !this.controls) return;
    this.currentView = view;
    const H = this._avatarHeightM();
    const targetY = H / 2;
    const dist = Math.max(3.05, H * 2.28);
    const positions = {
      front: [0, targetY + 0.06, dist],
      side: [dist, targetY + 0.06, 0],
      back: [0, targetY + 0.06, -dist],
      reset: [dist * 0.25, targetY + 0.14, dist * 0.96],
    };
    const pos = positions[view] || positions.front;
    this.camera.position.set(...pos);
    this.controls.target.set(0, targetY, 0);
    this.controls.update();
    this._lastProjectionSig = "";
    this._updateFloatingLabels();
  }

  zoomIn() {
    this._zoom(0.84);
  }

  zoomOut() {
    this._zoom(1.19);
  }

  _zoom(factor) {
    if (!this.camera || !this.controls) return;
    const offset = this.camera.position.clone().sub(this.controls.target);
    const distance = THREE.MathUtils.clamp(
      offset.length() * factor,
      this.controls.minDistance,
      this.controls.maxDistance,
    );
    this.camera.position.copy(
      this.controls.target.clone().add(offset.normalize().multiplyScalar(distance)),
    );
    this.controls.update();
    this._lastProjectionSig = "";
  }
}
