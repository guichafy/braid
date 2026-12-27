(function inspectElementAt(x, y, requestedDepth, onlyCreation) {
  const parent = (node) => {
    const doc = node.ownerDocument;
    if (node.parentElement && node.parentElement !== doc.documentElement) return node.parentElement;
    return node.getRootNode().host || doc.defaultView.frameElement;
  };
  const frames = new Map();
  function hit(root, px, py, hops = 0) {
    if (hops > 16) return null;
    for (const node of root.elementsFromPoint(px, py)) {
      if (node.getRootNode() !== root || node === node.ownerDocument.documentElement ||
          node.closest("#__figmify-inspector-host,[data-figmify-inspector]")) continue;
      const win = node.ownerDocument.defaultView;
      const style = win.getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      if (+style.opacity === 0) continue;
      if (node.shadowRoot) {
        const child = hit(node.shadowRoot, px, py, hops + 1);
        if (child) return child;
      }
      if (node.localName === "iframe" && node.contentDocument && rect.width && rect.height) {
        const sx = rect.width / node.offsetWidth, sy = rect.height / node.offsetHeight;
        const dx = rect.left + node.clientLeft * sx, dy = rect.top + node.clientTop * sy;
        frames.set(node.contentDocument, { node, dx, dy, sx, sy });
        const child = hit(node.contentDocument, (px - dx) / sx, (py - dy) / sy, hops + 1);
        if (child) return child;
      }
      if (["absolute", "fixed", "sticky"].includes(style.position) &&
          rect.width >= win.innerWidth * .9 && rect.height >= win.innerHeight * .9 &&
          style.backgroundColor === "rgba(0, 0, 0, 0)" && style.backgroundImage === "none" &&
          !["iframe", "canvas", "img", "video"].includes(node.localName)) continue;
      return node;
    }
    return null;
  }
  let el = hit(document, x, y);
  if (!el) return null;
  let depth = 0;
  while (depth < requestedDepth && parent(el)) {
    el = parent(el);
    depth++;
  }
  const hasParent = !!parent(el);
  const tag = (el.tagName || "div").toLowerCase();
  const rawId = typeof el.id === "string" ? el.id.trim() : "";
  const id = rawId && rawId.length <= 80 ? rawId : null;

  const classes = [];
  if (el.classList && typeof el.classList.length === "number") {
    for (let i = 0; i < el.classList.length && classes.length < 12; i++) {
      const cls = String(el.classList[i] || "").trim();
      if (cls && cls.length <= 80) classes.push(cls);
    }
  }

  const escapeIdent = (value) =>
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(value)
      : value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");

  const attrString = (node, name, maxLen = 120) => {
    const val = node.getAttribute?.(name);
    if (typeof val !== "string") return null;
    const cleaned = val.replace(/\s+/g, " ").trim();
    return cleaned ? cleaned.slice(0, maxLen) : null;
  };

  const role = attrString(el, "role", 40);
  const ariaLabel = attrString(el, "aria-label", 120);
  const testId = attrString(el, "data-testid", 80) || attrString(el, "data-test-id", 80);

  function buildSegment(node) {
    const t = (node.tagName || "div").toLowerCase();
    const nid = typeof node.id === "string" ? node.id.trim() : "";
    if (nid && nid.length <= 64) {
      return `${t}#${escapeIdent(nid)}`;
    }
    const tid = attrString(node, "data-testid", 64);
    if (tid) {
      return `${t}[data-testid="${tid.replace(/"/g, '\\"')}"]`;
    }
    const segClasses = [];
    if (node.classList) {
      for (let i = 0; i < node.classList.length && segClasses.length < 2; i++) {
        const cls = String(node.classList[i] || "").trim();
        if (cls && cls.length <= 40 && !cls.includes("[") && !cls.includes(":")) {
          segClasses.push("." + escapeIdent(cls));
        }
      }
      if (!segClasses.length && node.classList.length > 0) {
        const first = String(node.classList[0] || "").trim();
        if (first && first.length <= 40) segClasses.push("." + escapeIdent(first));
      }
    }
    let nth = "";
    if (node.parentElement) {
      let sameTag = 0;
      let index = 0;
      for (const sibling of node.parentElement.children) {
        if (sibling.tagName === node.tagName) {
          sameTag += 1;
          if (sibling === node) index = sameTag;
        }
      }
      if (sameTag > 1) nth = `:nth-of-type(${index})`;
    }
    return t + segClasses.join("") + nth;
  }

  let selector = "";
  for (let node = el, hops = 0; node && hops < 40; hops++) {
    const segments = [];
    const root = node.getRootNode();
    for (let part = node; part && part !== part.ownerDocument.documentElement && segments.length < 5; part = part.parentElement) {
      segments.unshift(buildSegment(part));
      if (part.id || part.hasAttribute("data-testid")) break;
    }
    selector = segments.join(" > ") + selector;
    node = root.host || frames.get(root)?.node;
    if (node) selector = (root.host ? " >>> " : " >>iframe>> ") + selector;
  }
  selector = selector.slice(-640);

  const isSensitiveControl = (node) => {
    let curr = node;
    while (curr && curr !== document.documentElement) {
      const t = (curr.tagName || "").toLowerCase();
      if (t === "input" || t === "textarea" || t === "select" || curr.isContentEditable) {
        return true;
      }
      curr = parent(curr);
    }
    return false;
  };

  // `innerText` also repeats what was typed in the fields inside the element.
  function containsEditable(root) {
    if (root.querySelector("input, textarea, select, [contenteditable]:not([contenteditable='false' i])")) return true;
    if (root.shadowRoot && containsEditable(root.shadowRoot)) return true;
    for (const child of root.querySelectorAll("*")) {
      if (child.shadowRoot && containsEditable(child.shadowRoot)) return true;
    }
    return false;
  }

  let textPreview = null;
  if (!isSensitiveControl(el) && !containsEditable(el)) {
    const rawText = typeof el.innerText === "string" ? el.innerText : el.textContent || "";
    const collapsed = rawText.replace(/\s+/g, " ").trim();
    if (collapsed) textPreview = collapsed.slice(0, 120);
  }

  function extractComponentName(type) {
    if (!type) return null;
    let name = null;
    if (typeof type === "function") {
      name = type.displayName || type.name || null;
    } else if (typeof type === "object") {
      name =
        type.displayName ||
        type.render?.displayName ||
        type.render?.name ||
        type.type?.displayName ||
        type.type?.name ||
        null;
    }
    if (typeof name !== "string") return null;
    const trimmed = name.trim();
    if (
      !trimmed ||
      !/^[A-Z]/.test(trimmed) ||
      ["Fragment", "Suspense", "StrictMode", "Profiler", "Provider", "Consumer", "Context"].includes(trimmed)
    ) {
      return null;
    }
    return trimmed.slice(0, 80);
  }

  function formatDebugSource(source) {
    if (!source || typeof source.fileName !== "string") return null;
    const file = source.fileName.trim();
    if (!file) return null;
    const line = typeof source.lineNumber === "number" && source.lineNumber > 0 ? `:${source.lineNumber}` : "";
    const col = line && Number.isInteger(source.columnNumber) && source.columnNumber > 0 ? `:${source.columnNumber}` : "";
    return `${file}${line}${col}`.slice(0, 320);
  }

  // React keeps two versions of each fiber, and a link may lead to either. Of a path up to the
  // root, these are the versions on the page.
  function fibersOnPage(path) {
    let version = path.at(-1)?.stateNode?.current;
    const found = [version];
    for (const step of path.slice(0, -1).reverse()) {
      version = version?.child;
      while (version && version !== step && version !== step.alternate) version = version.sibling;
      found.unshift(version);
    }
    return version ? found : null;
  }

  // The element that `fiber` shows, among the children that its parent received.
  function elementOf(fiber, parent) {
    let left = 10000;
    const find = (item, depth) => {
      if (!item || typeof item !== "object" || depth > 20 || left-- <= 0) return null;
      if (Array.isArray(item)) {
        for (const child of item) {
          const found = find(child, depth + 1);
          if (found) return found;
        }
        return null;
      }
      if (item.props === fiber.memoizedProps) return item;
      return item.type === Symbol.for("react.fragment") ? find(item.props.children, depth + 1) : null;
    };
    // The root keeps its element apart. A fragment and a portal are their own children.
    const held = parent?.memoizedProps ?? parent?.memoizedState?.element;
    return find(held, 0) || find(held?.children, 0);
  }

  // The modules of the app in a stack, from where the element was created to the component.
  function appFrames(stack) {
    const frames = [];
    for (const line of stack.split("\n")) {
      // The address may have parentheses, as in `src/(app)/Home.tsx`.
      const frame = /^\s*at (?:(.*) \()?(https?:\S+):(\d+):(\d+)\)?$/.exec(line);
      if (!frame) continue;
      const { origin, pathname } = new URL(frame[2]);
      if (origin === location.origin && !pathname.includes("node_modules/") && /\.[jt]sx?$/.test(pathname)) {
        frames.push({ name: frame[1] || "", url: frame[2], position: [Number(frame[3]), Number(frame[4])] });
      }
    }
    return frames;
  }

  // Whether the component that shows the element now is the one that created the first.
  function sameOwner(fiber, frames) {
    const type = fiber._debugOwner?.type;
    const last = frames.at(-1);
    return last.url === frames[0].url && last.name.replace(/\.render$/, "") === (type?.render || type)?.name;
  }

  const componentStack = [];
  let sourceLocation = null;
  // Where the code that the page runs created the element. It is not a position of the file.
  let served = null;
  let creation = null;
  let fiberHost = el;
  const path = [];
  for (let hops = 0; fiberHost && fiberHost !== document.documentElement && hops < 6; hops++) {
    const key = Object.keys(fiberHost).find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
    );
    if (key) {
      for (let next = fiberHost[key]; next; next = next.return) path.push(next);
      break;
    }
    fiberHost = parent(fiberHost);
  }

  const onPage = fibersOnPage(path);
  let searching = true;
  for (const [index, fiber] of (onPage || path).slice(0, 40).entries()) {
    if (searching) {
      sourceLocation = formatDebugSource(fiber._debugSource) || formatDebugSource(fiber._debugOwner?._debugSource);
      searching = !sourceLocation;
    }
    // React 19 development builds retain a creation stack instead of _debugSource.
    if (searching && typeof fiber._debugStack?.stack === "string") {
      // React gives the fiber to the next element of the same type, but keeps the stack of the first.
      const element = onPage && elementOf(fiber, onPage[index + 1]);
      const error = element?._debugStack || fiber._debugStack;
      const frames = appFrames(error.stack);
      if (frames.length) {
        searching = false;
        if (element || !fiber.alternate) {
          served = frames[0];
          creation = error;
        } else if (sameOwner(fiber, frames)) {
          served = { url: frames[0].url, position: null };
        }
      } else if (error.stack.includes("UnknownOwner")) {
        // React stops recording above ten thousand elements in a second.
        searching = false;
      }
    }
    const name = extractComponentName(fiber.type);
    if (name && componentStack[componentStack.length - 1] !== name) {
      componentStack.push(name);
      if (componentStack.length >= 6) break;
    }
  }
  if (onlyCreation) return creation;

  const rect = el.getBoundingClientRect();
  for (let frame = frames.get(el.ownerDocument); frame; frame = frames.get(frame.node.ownerDocument)) {
    rect.x = frame.dx + rect.x * frame.sx;
    rect.y = frame.dy + rect.y * frame.sy;
    rect.width *= frame.sx;
    rect.height *= frame.sy;
  }
  const computed = el.ownerDocument.defaultView.getComputedStyle(el);
  const firstFont = computed.fontFamily
    ? computed.fontFamily.split(",")[0].trim().replace(/^['"]|['"]$/g, "").slice(0, 60)
    : null;
  const bg = computed.backgroundColor;
  const backgroundColor = bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent" ? bg : null;

  return {
    tag,
    id,
    classes,
    selector,
    role,
    ariaLabel,
    testId,
    textPreview,
    componentName: componentStack[0] || null,
    componentStack,
    sourceLocation,
    served,
    rect: {
      x: Number.isFinite(rect.x) ? rect.x : 0,
      y: Number.isFinite(rect.y) ? rect.y : 0,
      width: Number.isFinite(rect.width) ? rect.width : 0,
      height: Number.isFinite(rect.height) ? rect.height : 0,
    },
    styles: {
      display: computed.display || null,
      position: computed.position || null,
      color: computed.color || null,
      backgroundColor,
      fontFamily: firstFont || null,
      fontSize: computed.fontSize || null,
      fontWeight: computed.fontWeight || null,
      lineHeight: computed.lineHeight || null,
      padding: computed.padding || null,
      margin: computed.margin || null,
      gap: computed.gap || null,
      borderRadius: computed.borderRadius || null,
    },
    ancestorDepth: depth,
    hasParent,
    pageUrl: "",
  };
})
