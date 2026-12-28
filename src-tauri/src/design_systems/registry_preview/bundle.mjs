// The host only runs this entry point and pinned tools. Item modules stay virtual.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve, posix } from "node:path";
import { build } from "esbuild";
import { compile } from "tailwindcss";

const app = realpathSync("../app");
const packages = JSON.parse(readFileSync(app + "/package.json")).dependencies;
const { files, revision, snapshot, theme, tokens, exports: entries, utils } = JSON.parse(readFileSync(app + "/input.json"));
function refuse() { throw new Error("Unsupported preview resource"); }

const aliases = new Map();
const virtual = new Map();
const icons = new Set();
const candidates = new Set();
for (const [path, file] of Object.entries(files)) {
  for (const alias of [file.import, "@/registry/" + file.source.replace(/^registry\//, "").replace(/\.tsx?$/, ""),
    "./" + path.replace(/\.tsx?$/, "")]) {
    if (aliases.has(alias) && aliases.get(alias) !== path) refuse();
    aliases.set(alias, path);
  }
  virtual.set(path, file.content);
  for (const [, icon] of file.content.matchAll(/\blucide=["']([A-Z][a-zA-Z0-9]{0,70})["']/g)) icons.add(icon);
  for (const token of file.content.split(/[\s"'`]+/)) {
    if (token.length > 0 && token.length < 180 && !/[;{}<>\\]/.test(token)) candidates.add(token);
  }
}
if (candidates.size > 18000 || icons.size > 100) refuse();
virtual.set("utils", 'import { clsx } from "clsx"; import { twMerge } from "tailwind-merge"; export const cn = (...values) => twMerge(clsx(values));');
for (const name of [utils, "@/lib/utils", "cn"].filter(Boolean)) aliases.set(name, "utils");
if (icons.size) {
  const names = Array.from(icons).join(", ");
  virtual.set("icons", `import { ${names} } from "lucide-react";
    const icons = { ${names} };
    export function IconPlaceholder({ lucide, hugeicons, remixicon, phosphor, tabler, ...props }) {
      const Icon = icons[lucide];
      return <Icon {...props} />;
    }`);
  aliases.set("@/app/(create)/components/icon-placeholder", "icons");
}

const isolate = {
  name: "braid",
  setup(builder) {
    builder.onResolve({ filter: /.*/ }, async args => {
      if (args.pluginData?.resolved || args.importer.startsWith(app + "/node_modules/")) return;
      let name = args.path;
      if (name.startsWith("./")) name = "./" + posix.join(posix.dirname(args.importer), name);
      const path = aliases.get(name.replace(/\.tsx?$/, ""));
      if (path) return { path, namespace: "item" };
      if (!/^(?:@[\w-]+\/)?[a-zA-Z0-9_-]+(?:\/[\w.-]+)*$/.test(name) || name.includes("..")) refuse();
      const pkg = name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/");
      if (!Object.hasOwn(packages, pkg)) refuse();
      const result = await builder.resolve(name, {
        resolveDir: app, kind: args.kind, pluginData: { resolved: true },
      });
      if (!result.path.startsWith(app + "/node_modules/") || result.external) refuse();
      return { path: result.path };
    });
    builder.onLoad({ filter: /.*/, namespace: "item" }, ({ path }) =>
      ({ contents: virtual.get(path), loader: "tsx" }));
    builder.onLoad({ filter: /.*/, namespace: "file" }, ({ path }) => {
      if (!realpathSync(path).startsWith(app + "/node_modules/")) refuse();
    });
  },
};

// Serialized into the browser entry point, never called in Node.
function mount(revision, components, React, createRoot) {
  const root = createRoot(document.getElementById("root"), { onUncaughtError: fail });
  let port, previous;
  function fail() { port?.postMessage({ revision, type: "error" }); }
  function render(node) {
    if (typeof node === "string") return node;
    return React.createElement(components.get(node.exportKey), node.props, ...node.children.map(render));
  }
  window.addEventListener("error", fail);
  window.addEventListener("unhandledrejection", fail);
  window.addEventListener("message", event => {
    if (port || event.source !== parent || event.data !== revision || event.ports.length !== 1) return;
    port = event.ports[0];
    port.onmessage = ({ data }) => {
      if (data?.revision !== revision || data.type !== "example") return;
      try {
        const current = JSON.stringify(data.tree);
        if (current === previous) return;
        previous = current;
        root.render(React.createElement(React.Fragment, { key: data.tree.generation }, render(data.tree)));
      } catch { fail(); }
    };
    port.postMessage({ revision, type: "ready" });
  });
}

let source = 'import * as React from "react"; import {createRoot} from "react-dom/client"; const components = new Map();';
for (const [i, [key, [path, name]]] of Object.entries(entries).entries()) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) refuse();
  source += `import { ${name} as C${i} } from ${JSON.stringify(path)}; components.set(${JSON.stringify(key)}, C${i});`;
}
if (snapshot) {
  source += `createRoot(document.getElementById("root")).render(React.createElement(components.get("root"), ${JSON.stringify(snapshot)}));`;
} else source += `(${mount})(${JSON.stringify(revision)}, components, React, createRoot);`;
const result = await build({
  stdin: { contents: source, resolveDir: app, loader: "tsx" },
  absWorkingDir: app, bundle: true, jsx: "automatic", platform: "browser", format: "iife",
  write: false, logLevel: "silent", minify: true, legalComments: "none", tsconfigRaw: "{}",
  define: { "process.env.NODE_ENV": '"production"' }, plugins: [isolate],
});
if (result.outputFiles.length !== 1 || result.warnings.length) refuse();
const script = result.outputFiles[0].text;
const builtIn = file => readFileSync(resolve("node_modules/tailwindcss", file + ".css"), "utf8");
const css = (await compile(`
@layer theme, base, utilities;
@layer theme { ${builtIn("theme")} }
@layer base { ${builtIn("preflight")} * { border-color:var(--border) } }
@custom-variant dark (&:where(.dark,.dark *));
@theme inline {
  ${tokens.map(([name]) => "--color-" + name.slice(2) + ": var(" + name + ");").join("\n")}
  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);
}
:root { --radius: .625rem; ${tokens.map(([name, light]) => name + ":" + light + ";").join("\n")} }
${snapshot ? ".dark {" + tokens.map(([name,,dark]) => name + ":" + dark + ";").join("") + "}" : theme}
body { background: var(--background); color: var(--foreground); }
#root { display:grid; min-height:100vh; place-items:safe center; padding:12px; }
@layer utilities { @tailwind utilities; }
`)).build([...candidates]);
if (/<\/?(?:style|script)\b/i.test(css) || /<\/script\b|<!--|\r/i.test(script)) refuse();
writeFileSync("../page.html", `<style>${css}</style><div id="root"${snapshot ? ' class="preview"' : ""}></div><script>${script}</script>`);
