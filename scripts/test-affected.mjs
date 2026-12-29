import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

export function changedFiles(cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const base = git("merge-base", "origin/main", "HEAD").trim();
  const tracked = git("diff", "--no-renames", "--name-only", "-z", base, "--");
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
  const files = new Set((tracked + untracked).split("\0").filter(Boolean));

  // Editing pnpm commands alone does not change the application build.
  const manifest = join(cwd, "package.json");
  if (files.has("package.json") && existsSync(manifest)) {
    const before = JSON.parse(git("show", `${base}:package.json`));
    const after = JSON.parse(readFileSync(manifest, "utf8"));
    delete before.scripts;
    delete after.scripts;
    if (isDeepStrictEqual(before, after)) files.delete("package.json");
  }
  return [...files];
}

// First match wins. Some Studio inputs are embedded in Rust too.
const areas = [
  [/^tests\/studio\/(live-react\.mjs|library-harness\.jsx)$/, ["component-catalog"]],
  [/^tests\/studio\/shadcn-metrics\.json$/, ["shadcn-canvas"], "design_systems"],
  [/^(tests\/studio\/registry-probe\.html|src-tauri\/src\/design_systems\/registry_preview\/policy\.txt)$/, ["registry-preview"], "design_systems"],
  [/^src\/lib\/componentParts\.json$/, ["component-catalog", "registry-preview"], "design_systems"],
  [/^src\/agent\/providers\.ts$/, ["plugins", "code-ux"], "acp"],
  [/^src-tauri\/src\/storybook\/workbench_runner\.mjs$/, ["component-catalog"], "storybook"],
  [/^src-tauri\/marketplace\/shadcn\//, [], "design_systems"],
  [/^(src-tauri\/(templates\/web|src\/workspace\/web_app)\/|scripts\/test-web-app\.mjs$)/, [], "workspace::web_app"],
  [/^scripts\/test-fast-refresh\.mjs$/, [], "fast_refresh"],
  [/^src-tauri\/src\/prompt_tests\.rs$/, [], "prompt_tests"],
  [/\.md$|^(docs\/assets\/|\.agents\/|tests\/[^/]+\.test\.mjs$|scripts\/[^/]+\.mjs$)/, []],
  [/^src\/(prototype\/|lib\/(interactive|prototype|prototypeState)\.ts$)/, ["prototype", "interactive", "grid-prototype"]],
  [/^src\/(canvas\/|lib\/(fonts|figImages|figmaGeometry|textLayout)\.ts$)/, ["rendering", "masks", "tiles", "grid-renderers"]],
  [/^src\/(editor\/|lib\/layerTree\.ts$)/, ["layers", "design-panel", "grid-renderers", "save-fig", "unsaved"]],
  [/^src\/(projects\/|lib\/(designStart|projects|projectMemory|startScreen)\.ts$)/, ["new-project", "design-start", "template", "unsaved"]],
  [/^src\/agent\/(useRunProject|runProject)\.ts$/, ["run-project", "new-project", "dev-server"]],
  [/^src\/agent\/(useDevServer|devServer|DevServerControl)\./, ["dev-server", "run-project"]],
  [/^src\/(design-system\/plugins\/|lib\/(agentSetup|pluginReview)\.ts$)/, ["plugins"]],
  [/^src\/(agent\/|lib\/(agentMarkdown|commands|codeEditor|codeHighlight|previewContext)\.ts$)/, ["chat-history", "code-ux", "commands", "plugins", "run-project", "dev-server"]],
  [/^src\/(design-system\/|lib\/(component|connect|codeConnect|designSystems|explore|marketReads|shadcn|registry|theme|token|linkedStyles))/, ["component-catalog", "registry-preview", "shadcn-canvas", "tokens", "navigation", "plugins"]],
];

export function affectedCommands(files) {
  const commands = ["pnpm check:harness", "pnpm test"];
  const specs = new Set();
  const modules = new Set();
  let allStudio = false;
  let allRust = false;
  let semgrep = false;
  for (const file of files) {
    if (/^(\.semgrep|tests\/semgrep)\//.test(file)) {
      semgrep = true;
      continue;
    }
    const area = areas.find(([pattern]) => pattern.test(file));
    if (area) {
      const [, names, module] = area;
      for (const name of names) specs.add(`tests/studio/${name}.spec.mjs`);
      if (module) modules.add(module + "::");
    } else if (/^tests\/studio\/[\w-]+\.spec\.mjs$/.test(file) && existsSync(file)) {
      specs.add(file);
    } else if (/^(src\/(lib\/tauri\.ts|types\/index\.ts)|src-tauri\/(src\/lib\.rs|tauri\.conf\.json))$/.test(file)) {
      allStudio = allRust = true;
    } else if (/^(src\/|tests\/studio\/|index\.html$|tsconfig\.json$|vite\.config\.ts$)/.test(file)) {
      allStudio = true;
    } else if (/^src-tauri\/src\/(acp|browser|code_connect|design_systems|dev_server|editor|fast_refresh|figma|mcp_server|storybook|workspace)\//.test(file)) {
      modules.add(`${file.split("/")[2]}::`);
    } else if (file.startsWith("src-tauri/")) {
      allRust = true;
    } else {
      allStudio = allRust = true;
    }
  }

  if (allStudio || specs.size) {
    commands.push("pnpm build");
    const studio = "pnpm exec playwright test --config tests/studio/playwright.config.mjs --project=desktop";
    commands.push(allStudio ? studio : [studio, ...specs].join(" "));
  }
  const cargo = "cargo test --manifest-path src-tauri/Cargo.toml --locked --lib --";
  if (allRust) {
    commands.push("pnpm test:rust", cargo + " --ignored");
  } else if (modules.size) {
    commands.push([cargo, "--include-ignored", ...modules].join(" "));
    if (modules.has("figma::") || modules.has("editor::")) commands.push("pnpm test:figma");
  }
  if (semgrep) commands.push("pnpm test:semgrep", "pnpm lint:semgrep");
  return commands;
}

if (import.meta.main) {
  const commands = affectedCommands(changedFiles());
  console.log("Validação local desde a base comum com origin/main");
  for (const command of commands) console.log(`  ${command}`);
  if (!process.argv.includes("--dry-run")) {
    for (const command of commands) {
      const [program, ...args] = command.split(" ");
      const result = spawnSync(program, args, { stdio: "inherit" });
      if (result.error) throw result.error;
      if (result.status !== 0) process.exit(result.status ?? 1);
    }
  }
}
