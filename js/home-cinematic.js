// Homepage only: scroll-scrubbed story, media fallbacks, header state. No Firebase here.
(() => {
  // A missing image is removed so the burgundy backdrop shows instead of a broken icon.
  document.querySelectorAll("img[data-media]").forEach((img) => {
    const drop = () => img.remove();
    if (img.complete && !img.naturalWidth && img.loading !== "lazy") drop();
    else img.addEventListener("error", drop, { once: true });
  });

  const header = document.querySelector("[data-site-header]");
  const story = document.querySelector(".story");
  const scenes = [...story.querySelectorAll(".scene")];
  const thread = story.querySelector(".thread");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const saveData = navigator.connection?.saveData;
  let current = 0, target = 0, frame = 0;

  const isStatic = () => reduced.matches;
  const clamp = (n) => Math.min(1, Math.max(0, n));

  function load(scene) {
    const video = scene.querySelector("video");
    if (!video || video.src || saveData) return;
    const fail = () => video.remove(); // poster image underneath becomes the scene
    video.addEventListener("error", fail, { once: true });
    video.addEventListener("loadeddata", () => { video.classList.add("ready"); request(); }, { once: true });
    video.addEventListener("seeked", request);
    video.preload = "auto";
    video.src = scene.dataset.video;
    video.load();
  }

  function measure() {
    const box = story.getBoundingClientRect();
    target = clamp(-box.top / (box.height - innerHeight)) * scenes.length;
    header.classList.toggle("solid", scrollY > 40);
    if (!isStatic() && box.top < innerHeight * 1.5 && box.bottom > -innerHeight) {
      const i = Math.min(scenes.length - 1, Math.floor(target));
      [i - 1, i, i + 1].forEach((n) => scenes[n] && load(scenes[n]));
    }
    request();
  }

  function request() { if (!frame) frame = requestAnimationFrame(render); }

  function render() {
    frame = 0;
    if (isStatic()) return;
    current += (target - current) * 0.18; // easing, in both scroll directions
    if (Math.abs(target - current) < 0.001) current = target;
    const index = Math.min(scenes.length - 1, Math.floor(current));
    const local = clamp(current - index);
    const mix = index < scenes.length - 1 ? clamp((local - 0.85) / 0.15) : 0;

    scenes.forEach((scene, i) => {
      // The incoming scene fades in over the outgoing one, so the stage never dims.
      const opacity = i === index ? 1 : i === index + 1 ? mix : 0;
      scene.style.opacity = opacity;
      scene.style.visibility = opacity ? "visible" : "hidden";
      scene.querySelector(".scene-text").style.opacity =
        i === index ? 1 - clamp(mix * 2) : i === index + 1 ? clamp(mix * 2 - 1) : 0;
      const video = scene.querySelector("video");
      if (!opacity || !video?.duration || video.seeking) return;
      const progress = i === index ? clamp(local / 0.85) : 0;
      const time = progress * Math.max(0, video.duration - 0.05);
      if (Math.abs(video.currentTime - time) > 0.03) video.currentTime = time;
    });
    thread.style.transform = `scaleX(${current / scenes.length})`;
    if (current !== target) request();
  }

  // iOS needs a user gesture before it will decode frames for seeking.
  addEventListener("touchstart", () => {
    story.querySelectorAll("video[src]").forEach((v) => v.play()?.then(() => v.pause()).catch(() => {}));
  }, { once: true, passive: true });

  addEventListener("scroll", measure, { passive: true });
  addEventListener("resize", measure);
  reduced.addEventListener("change", () => {
    scenes.forEach((s) => s.querySelectorAll("[style], .scene-text").forEach((e) => e.removeAttribute("style")));
    scenes.forEach((s) => s.removeAttribute("style"));
    measure();
  });
  measure();

  // Gallery cards borrow a real photo from the designs already loaded from Firestore.
  const latest = document.querySelector("#home-latest-designs");
  new MutationObserver(() => {
    latest.querySelectorAll(".latest-design-card").forEach((card) => {
      const category = card.querySelector(".latest-design-category")?.textContent.trim().toLowerCase();
      const image = card.querySelector("img");
      const look = [...document.querySelectorAll(".look")]
        .find((l) => l.dataset.match.split("|").includes(category));
      if (image && look && !look.querySelector("img")) {
        const copy = new Image();
        copy.src = image.src;
        copy.alt = "";
        look.prepend(copy);
      }
    });
  }).observe(latest, { childList: true });
})();
