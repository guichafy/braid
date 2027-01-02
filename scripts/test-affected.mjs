import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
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

const agentSpecs = ["agent-session", "chat-history", "code-ux", "commands", "plugins", "run-project", "dev-server", "tasks"];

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
  [/^tests\/variant-cases\.json$/, [], "figma"],
  [/\.md$|^(docs\/assets\/|\.agents\/|tests\/[^/]+\.test\.mjs$|scripts\/[^/]+\.mjs$)/, []],
  [/^src\/(prototype\/|lib\/(interactive|presentation|prototype|prototypeActions|prototypeEdges|prototypeState|scale)\.ts$)/, ["prototype", "interactive", "grid-prototype", "html-export"]],
  [/^src\/canvas\/exporter\.ts$/, ["rendering", "masks", "tiles", "grid-renderers", "html-export"]],
  [/^src\/(canvas\/|lib\/(fonts|figImages|figmaGeometry|textLayout)\.ts$)/, ["rendering", "masks", "tiles", "grid-renderers"]],
  [/^src\/(editor\/|lib\/layerTree\.ts$)/, ["layers", "design-panel", "grid-renderers", "grid-prototype", "save-fig", "unsaved"]],
  [/^src\/(projects\/|lib\/(designStart|projects|projectMemory|startScreen)\.ts$)/, ["new-project", "design-start", "template", "unsaved"]],
  [/^src\/shell\/useLanding\.ts$/, ["new-project", "navigation"]],
  [/^src\/shell\/RunProject\.tsx$/, ["run-project", "new-project", "dev-server", "navigation"]],
  [/^src\/agent\/(useRunProject|runProject)\.ts$/, ["run-project", "new-project", "dev-server", "design-start"]],
  [/^src\/agent\/(useDevServer|devServer|DevServerControl)\./, ["dev-server", "run-project"]],
  [/^src\/agent\/ScreenPicker\.tsx$/, ["code-ux"]],
  [/^src\/(agent\/AgentMarkdown\.tsx|lib\/agentMarkdown\.ts)$/, ["code-ux", "chat-history"]],
  [/^src\/agent\/(CodeBrowser\.tsx|browser\.ts)$/, ["code-ux", "navigation", "run-project", "dev-server", "design-start"]],
  [/^src\/(design-system\/plugins\/|lib\/(agentSetup|pluginReview)\.ts$|shell\/ToolkitDefaults\.tsx$)/, ["plugins"]],
  [/^src\/agent\/AgentPanel\.tsx$/, [...agentSpecs, "navigation", "template", "shadcn-canvas"]],
  [/^src\/(agent\/|lib\/(commands|codeEditor|codeHighlight|previewContext|tasks)\.ts$)/, agentSpecs],
  [/^src\/design-system\/(ComponentExplorer|LibraryDetail|LibraryGallery|LibraryManage|LibraryPreview|RegistryPreview)\.tsx$/, ["component-catalog", "registry-preview", "navigation"]],
  [/^src\/design-system\/(ShadcnThemeDialog\.tsx|SavedThemes\.tsx|Theme\w+\.tsx|useThemeDraft\.ts)$/, ["shadcn-canvas", "tokens", "navigation"]],
  [/^src\/design-system\/DesignSystemsDialog\.tsx$/, ["new-project", "navigation", "tokens"]],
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
    } else if (/^src-tauri\/src\/(acp|browser|code_connect|design_systems|dev_server|editor|fast_refresh|figma|github|mcp_server|storybook|workspace)\//.test(file)) {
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
    if (modules.has("acp::")) {
      modules.add("prompt_tests::");
      modules.add("acp_config_tests::");
    }
    commands.push([cargo, "--include-ignored", ...modules].join(" "));
    if (modules.has("figma::") || modules.has("editor::")) commands.push("pnpm test:figma");
  }
  if (semgrep) commands.push("pnpm test:semgrep", "pnpm lint:semgrep");
  return commands;
}

if (import.meta.main) {
  const startedAt = new Date();
  const start = performance.now();
  const commands = affectedCommands(changedFiles());
  console.log("Validação local desde a base comum com origin/main");
  for (const command of commands) console.log(`  ${command}`);
  if (!process.argv.includes("--dry-run")) {
    const steps = commands.map((command) => ({ command }));
    for (const step of steps) {
      const [program, ...args] = step.command.split(" ");
      const before = performance.now();
      const result = spawnSync(program, args, { stdio: "inherit" });
      step.durationMs = Math.round(performance.now() - before);
      step.exitCode = result.status ?? 1;
      if (result.error) console.error(result.error);
      if (step.exitCode !== 0) {
        process.exitCode = step.exitCode;
        break;
      }
    }
    const durationMs = Math.round(performance.now() - start);
    console.log(`Validação local em ${(durationMs / 1000).toFixed(2)} s`);
    try {
      mkdirSync("test-results", { recursive: true });
      appendFileSync("test-results/affected.jsonl", JSON.stringify({ startedAt, durationMs, steps }) + "\n");
    } catch (error) {
      console.warn("Não foi possível gravar o histórico da validação local.", error.code);
    }
  }
}
