(() => {
  const githubPagesPrefix = window.location.hostname === "manju102006.github.io"
    ? "/Stitch-Hub"
    : "";

  window.siteBasePath = githubPagesPrefix;
  window.sitePath = (path) => {
    const url = new URL(String(path), window.location.origin);
    if (url.origin !== window.location.origin) return url.href;

    let pathname = url.pathname;
    if (githubPagesPrefix && pathname !== githubPagesPrefix && !pathname.startsWith(`${githubPagesPrefix}/`)) {
      pathname = `${githubPagesPrefix}${pathname}`;
    }

    return `${pathname}${url.search}${url.hash}`;
  };

  const urlAttributes = ["href", "src", "action", "poster"];
  const rewriteElement = (element) => {
    if (!(element instanceof Element)) return;
    for (const attribute of urlAttributes) {
      const value = element.getAttribute(attribute);
      if (value?.startsWith("/") && !value.startsWith("//")) {
        const path = window.sitePath(value);
        if (path !== value) element.setAttribute(attribute, path);
      }
    }
  };
  const rewriteTree = (node) => {
    if (!(node instanceof Element)) return;
    rewriteElement(node);
    node.querySelectorAll("*").forEach(rewriteElement);
  };

  rewriteTree(document.documentElement);
  new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      if (mutation.type === "attributes") rewriteElement(mutation.target);
      mutation.addedNodes.forEach(rewriteTree);
    });
  }).observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: urlAttributes,
  });
})();
