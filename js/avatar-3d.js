import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";

export function mountMeasurementAvatar(canvas, avatarParameters) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#f6eef1");
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  camera.position.set(0, 0.15, 8);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  scene.add(new THREE.HemisphereLight("#fff7fa", "#7b5d69", 2.2));
  const light = new THREE.DirectionalLight("#ffffff", 2);
  light.position.set(4, 6, 5);
  scene.add(light);

  const measurements = avatarParameters.measurements || {};
  const unitFactor = avatarParameters.measurementUnit === "in" ? 2.54 : 1;
  const cm = (key, fallback) => {
    const value = Number(measurements[key]);
    return Number.isFinite(value) && value > 0 ? value * unitFactor : fallback;
  };
  const model = new THREE.Group();
  model.position.y = -0.15;
  model.scale.y = THREE.MathUtils.clamp((Number(avatarParameters.heightCm) || 165) / 165, 0.78, 1.35);
  scene.add(model);
  const skin = new THREE.MeshStandardMaterial({ color: "#d4b5a6", roughness: 0.78 });
  const addEllipsoid = (name, x, y, z, scaleX, scaleY, scaleZ) => {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 20), skin);
    mesh.name = name;
    mesh.position.set(x, y, z);
    mesh.scale.set(scaleX, scaleY, scaleZ);
    model.add(mesh);
    return mesh;
  };
  const torsoRatio = Math.sqrt(cm("chestCircumference", cm("chest", cm("bust", 95))) / 95);
  const waistRatio = Math.sqrt(cm("waistCircumference", cm("waist", 80)) / 80);
  const hipRatio = Math.sqrt(cm("hipCircumference", cm("hip", 100)) / 100);
  addEllipsoid("chest", 0, 1.12, 0, 0.88 * torsoRatio, 1.05, 0.52 * torsoRatio);
  addEllipsoid("waist", 0, 0.26, 0, 0.62 * waistRatio, 0.42, 0.42 * waistRatio);
  addEllipsoid("hips", 0, -0.18, 0, 0.82 * hipRatio, 0.48, 0.52 * hipRatio);
  addEllipsoid("head", 0, 2.62, 0, 0.42, 0.52, 0.4);
  addEllipsoid("neck", 0, 2.12, 0, 0.22, 0.38, 0.22);

  const shoulderRatio = cm("shoulderWidth", cm("shoulder", 40)) / 40;
  [-1, 1].forEach((side) => {
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 1.2, 8, 18), skin);
    arm.position.set(side * 0.88 * shoulderRatio, 0.9, 0);
    arm.rotation.z = -side * 0.12;
    arm.scale.y = THREE.MathUtils.clamp(cm(side < 0 ? "leftArmLength" : "rightArmLength", cm("sleeveLength", 58)) / 58, 0.75, 1.35);
    model.add(arm);

    const thighRatio = Math.sqrt(cm("thighCircumference", cm("thigh", 55)) / 55);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 1.55, 8, 18), skin);
    leg.position.set(side * 0.36, -1.55, 0);
    leg.scale.set(thighRatio, 1, thighRatio);
    model.add(leg);
  });

  [
    [0, 1.55, cm("chestCircumference", 95) / 95],
    [0, 0.45, cm("waistCircumference", 80) / 80],
    [0, -0.12, cm("hipCircumference", 100) / 100]
  ].forEach(([x, y, ratio]) => {
    const marker = new THREE.Mesh(
      new THREE.TorusGeometry(0.58 * Math.sqrt(ratio), 0.018, 6, 48),
      new THREE.MeshBasicMaterial({ color: "#713b55" })
    );
    marker.position.set(x, y, 0);
    marker.rotation.x = Math.PI / 2;
    model.add(marker);
  });

  let dragging = false;
  let previousX = 0;
  let previousY = 0;
  const interactionController = new AbortController();
  canvas.addEventListener("pointerdown", (event) => {
    dragging = true;
    previousX = event.clientX;
    previousY = event.clientY;
    canvas.setPointerCapture?.(event.pointerId);
  }, { signal: interactionController.signal });
  canvas.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    model.rotation.y += (event.clientX - previousX) * 0.008;
    model.rotation.x = THREE.MathUtils.clamp(model.rotation.x + (event.clientY - previousY) * 0.004, -0.35, 0.35);
    previousX = event.clientX;
    previousY = event.clientY;
  }, { signal: interactionController.signal });
  canvas.addEventListener("pointerup", () => { dragging = false; }, { signal: interactionController.signal });
  canvas.addEventListener("pointercancel", () => { dragging = false; }, { signal: interactionController.signal });
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    camera.position.z = THREE.MathUtils.clamp(camera.position.z + event.deltaY * 0.008, 5.2, 11);
  }, { passive: false, signal: interactionController.signal });

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    renderer.setSize(Math.max(rect.width, 1), Math.max(rect.height, 1), false);
    camera.aspect = rect.width / Math.max(rect.height, 1);
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  let frame = 0;
  const animate = () => {
    frame = requestAnimationFrame(animate);
    renderer.render(scene, camera);
  };
  animate();

  return {
    setView(view) {
      model.rotation.set(0, view === "side" ? Math.PI / 2 : view === "back" ? Math.PI : 0, 0);
      camera.position.set(0, 0.15, 8);
    },
    destroy() {
      cancelAnimationFrame(frame);
      interactionController.abort();
      observer.disconnect();
      renderer.dispose();
      scene.traverse((object) => {
        if (object.geometry) object.geometry.dispose();
        if (object.material) {
          if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
          else object.material.dispose();
        }
      });
    }
  };
}
