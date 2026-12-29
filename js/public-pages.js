import { renderHeader, renderFooter } from "./public.js";
import { attachImageFallback, showToast } from "./utils.js";

renderHeader();
renderFooter();
attachImageFallback();
if (window.lucide) window.lucide.createIcons();

document.querySelectorAll("[data-copy]").forEach((button) => {
  button.addEventListener("click", async () => {
    await navigator.clipboard?.writeText(button.dataset.copy);
    showToast("Copied to clipboard.", "success");
  });
});
