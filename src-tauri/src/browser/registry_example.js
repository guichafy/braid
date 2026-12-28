// Runs in an isolated world on about:blank. Only this function is evaluated.
// Parse inert markup and rebuild a small static subtree, never adopt site nodes.
function registryExample(html, css, dark) {
  if (html !== null) {
    const page = new DOMParser().parseFromString(html, "text/html");
    const tab = Array.from(page.querySelectorAll('[role="tab"]'))
      .find(node => /^(preview|demo|example)$/i.test(node.textContent.trim()));
    const panel = tab && (page.getElementById(tab.getAttribute("aria-controls")) ||
      tab.closest('[data-slot="tabs"]')?.querySelector('[role="tabpanel"]'));
    const demo = page.querySelector(".preview, .preview-surface, [data-component-preview]") ||
      page.querySelector('[data-slot="preview"]') || panel || page.querySelector('[data-slot="component-preview"]');
    if (!demo || demo.querySelector('[aria-busy="true"]')) return null;
    // React streams some examples as inert segments after the initial shell.
    for (const marker of demo.querySelectorAll('template[id^="B:"]')) {
      const segment = page.getElementById("S:" + marker.id.slice(2));
      if (!segment) return null;
      let end = marker.nextSibling;
      while (end && !(end.nodeType === 8 && end.data === "/$")) end = end.nextSibling;
      if (!end) return null;
      while (marker.nextSibling !== end) marker.nextSibling.remove();
      marker.replaceWith(...segment.childNodes);
    }
    // An intentionally empty drawing input has a usable static frame and controls.
    if (demo.querySelector('canvas:not([aria-label$=", empty" i])') ||
        (demo.textContent.trim() === "0" && demo.querySelector(".tabular-nums"))) return null;
    const allowed = new Set(("a article aside b blockquote button code dd details div dl dt em fieldset " +
      "figcaption figure footer form h1 h2 h3 h4 h5 h6 header i input kbd label legend li main nav ol " +
      "option p pre progress section select small span strong summary table tbody td textarea th thead tr ul " +
      "svg g path circle ellipse line polygon polyline rect defs linearGradient stop").split(" "));
    let remaining = 3000;
    function copy(node) {
      if (--remaining < 0) throw new Error();
      if (node.nodeType === 3) return document.createTextNode(node.data);
      if (node.nodeType !== 1 || !allowed.has(node.localName)) return null;
      const result = node.namespaceURI === "http://www.w3.org/2000/svg"
        ? document.createElementNS(node.namespaceURI, node.localName) : document.createElement(node.localName);
      for (const { name, value } of node.attributes) {
        if (/^(class|style|role|type|checked|disabled|placeholder|open|hidden|dir|width|height|viewBox|d|points|fill|stroke|transform|[cr]?[xy][12]?|r|data-[\w-]+|aria-[\w-]+|stroke-[\w-]+)$/.test(name)) {
          result.setAttribute(name, value);
        }
      }
      for (const child of node.childNodes) {
        const safe = copy(child);
        if (safe) result.append(safe);
      }
      return result;
    }
    const wrapper = demo.firstElementChild;
    const root = copy(demo === panel && wrapper === demo.lastElementChild &&
      wrapper?.localName === "div" && wrapper.classList.contains("justify-center") && wrapper.classList.contains("overflow-auto") ? wrapper : demo);
    if (!root?.childElementCount || root.querySelector('[data-slot="skeleton"]')) return null;
    document.body.replaceChildren(root);
    document.documentElement.className = page.documentElement.className;
    const inline = Array.from(page.querySelectorAll("style"), node => node.textContent).join("\n");
    document.querySelector("style").textContent = inline;
    return Array.from(page.querySelectorAll('link[rel~="stylesheet"][href]'), node => node.getAttribute("href"))
      .filter(href => href.length <= 2048).slice(0, 12);
  }

  if (css !== null) {
    const style = document.querySelector("style");
    if (!css && !style.textContent.trim()) return null;
    style.textContent += "\n" + css + `
      *, *::before, *::after { animation: none !important; transition: none !important; }
      html, body { margin: 0 !important; padding: 0 !important; overflow: hidden !important; }
      body { display: block !important; height: auto !important; min-height: 0 !important; font-family: system-ui, sans-serif !important; }
      body > :first-child > div:only-child[class*="min-h-"][class~="justify-center"] {
        min-height: 0 !important; padding-block: 0 !important;
      }
      body > :first-child { display: flex !important; align-items: center !important; justify-content: center !important;
        position: relative !important; box-sizing: border-box !important; width: 100% !important; min-height: 180px !important;
        height: auto !important; max-height: 500px !important; margin: 0 !important; border: none !important;
        padding: 24px !important; overflow: hidden !important; visibility: visible !important; }`;
  }
  const htmlRoot = document.documentElement;
  htmlRoot.classList.toggle("dark", dark);
  htmlRoot.classList.toggle("light", !dark);
  htmlRoot.dataset.theme = dark ? "dark" : "light";
  htmlRoot.style.colorScheme = htmlRoot.dataset.theme;
  document.body.style.background = dark ? "#0a0a0a" : "#fff";
  document.body.style.color = dark ? "white" : "black";
  const root = document.body.firstElementChild;
  if (!Array.from(root.children).some(node => node.getBoundingClientRect().height > 0 &&
      node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return null;
  return root.offsetHeight;
}
