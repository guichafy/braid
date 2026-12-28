// Separate CDP world. The page cannot supply screenshot coordinates or call IPC.
async function clip(dark) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.classList.toggle("light", !dark);
  root.dataset.theme = dark ? "dark" : "light";
  root.style.colorScheme = root.dataset.theme;
  const deadline = performance.now() + 4200;
  for (let retry = 0; retry < 35 && performance.now() < deadline; retry++) {
    await wait(100);
    const tab = Array.from(document.querySelectorAll('[role="tab"]'))
      .find(node => /^(preview|demo|example)$/i.test(node.textContent.trim()));
    let demo = document.querySelector('[data-slot="preview-stage"]') ||
      document.querySelector(".preview, .preview-surface, [data-component-preview]") ||
      document.querySelector('[data-slot="preview"]') ||
      (tab && (document.getElementById(tab.getAttribute("aria-controls")) ||
        tab.closest('[data-slot="tabs"]')?.querySelector('[role="tabpanel"]'))) ||
      document.querySelector('[data-slot="component-preview"]');
    if (!demo) continue;
    // In configurable demos, frame the drawing without the adjacent settings panel.
    const surface = demo.querySelector("canvas");
    if (surface && demo.querySelector('[role="tablist"]')) {
      let frame = surface;
      while (frame.parentElement !== demo && !frame.parentElement.querySelector('[role="tablist"]')) {
        frame = frame.parentElement;
      }
      if (frame !== surface) {
        demo = frame.parentElement;
        for (const sibling of demo.children) {
          if (sibling !== frame) sibling.style.setProperty("display", "none", "important");
        }
        frame.style.width = "100%";
      }
    }
    demo.scrollIntoView({ block: "center" });
    if (demo.querySelector('[aria-busy="true"], [data-slot="skeleton"]') ||
        !Array.from(demo.children).some(node => node.getBoundingClientRect().height &&
          node.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}))) continue;
    for (let node = demo; node.parentElement; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling !== node && sibling instanceof HTMLElement) sibling.style.setProperty("display", "none", "important");
      }
      node.style.cssText += ";transform:none!important;overflow:visible!important;contain:none!important;filter:none!important;";
    }
    const stage = demo.matches('[data-slot="preview-stage"]');
    const stageHeight = stage ? Math.min(500, demo.offsetHeight) : 0;
    demo.style.cssText += `;position:fixed!important;inset:0 auto auto 0!important;display:flex!important;
      box-sizing:border-box!important;align-items:center!important;justify-content:center!important;
      width:520px!important;max-width:none!important;min-height:180px!important;height:${stageHeight ? stageHeight + "px" : "auto"}!important;
      max-height:500px!important;padding:24px!important;margin:0!important;overflow:hidden!important;
      background:${dark ? "#0a0a0a" : "white"}!important;color:${dark ? "white" : "black"}!important;`;
    await wait(stage ? 2200 : demo.querySelector("canvas") ? 900 : 300);
    if (/this demo didn['’]t load|this page couldn['’]t load/i.test(demo.innerText)) return null;
    if (!demo.isConnected || !demo.offsetHeight) continue;
    const canvases = [...demo.querySelectorAll("canvas")];
    if (!canvases.length) return {height: demo.offsetHeight};
    for (const canvas of canvases) {
      if (!canvas.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) continue;
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, rect.left), y = Math.max(0, rect.top);
      const w = Math.min(520, rect.right) - x, h = Math.min(demo.offsetHeight, rect.bottom) - y;
      if (w > 0 && h > 0) return {height: demo.offsetHeight, region: [x*2, y*2, w*2, h*2]};
    }
  }
  return null;
}
