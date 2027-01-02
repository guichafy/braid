import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { affectedCommands, changedFiles } from "../scripts/test-affected.mjs";

const quick = ["pnpm check:harness", "pnpm test"];
const studio = "pnpm exec playwright test --config tests/studio/playwright.config.mjs --project=desktop";
const cargo = "cargo test --manifest-path src-tauri/Cargo.toml --locked --lib -- --include-ignored";
const allRust = ["pnpm test:rust", "cargo test --manifest-path src-tauri/Cargo.toml --locked --lib -- --ignored"];

test("a clean branch, docs and Node tests stay fast", () => {
  assert.deepEqual(affectedCommands([]), quick);
  assert.deepEqual(affectedCommands(["README.md", "docs/assets/demo.gif", "src/agent/AGENTS.md", "tests/agent.test.mjs", "scripts/test-affected.mjs"]), quick);
});

test("a helper used only by the component catalog keeps Studio focused", () => {
  assert.deepEqual(affectedCommands(["tests/studio/live-react.mjs", "tests/studio/library-harness.jsx"]), [
    ...quick, "pnpm build", `${studio} tests/studio/component-catalog.spec.mjs`,
  ]);
});

test("editor changes cover pending Grid and Auto Layout edits without touching the spec", () => {
  for (const file of ["useLayoutEdits.ts", "GridEditor.tsx", "InspectorPanel.tsx", "DesignEditorPanel.tsx"]) {
    const command = affectedCommands([`src/editor/${file}`]).at(-1);
    assert.match(command, /grid-prototype\.spec\.mjs/, file);
    assert.match(command, /design-panel\.spec\.mjs/, file);
  }
});

test("ACP changes also check turn isolation and configuration outside the acp module", () => {
  assert.deepEqual(affectedCommands(["src-tauri/src/acp/client.rs"]), [
    ...quick, `${cargo} acp:: prompt_tests:: acp_config_tests::`,
  ]);
});

for (const [file, included, excluded] of [
  ["src/lib/presentation.ts", ["prototype", "interactive", "grid-prototype", "html-export"], "tokens"],
  ["src/lib/prototypeActions.ts", ["prototype", "interactive", "grid-prototype", "html-export"], "tokens"],
  ["src/lib/prototypeEdges.ts", ["prototype", "interactive", "grid-prototype", "html-export"], "tokens"],
  ["src/canvas/exporter.ts", ["rendering", "masks", "tiles", "grid-renderers", "html-export"], "prototype"],
  ["src/agent/ScreenPicker.tsx", ["code-ux"], "run-project"],
  ["src/agent/AgentMarkdown.tsx", ["code-ux", "chat-history"], "dev-server"],
  ["src/agent/AgentPanel.tsx", ["chat-history", "code-ux", "commands", "plugins", "run-project", "dev-server", "navigation", "template", "shadcn-canvas"], "tokens"],
  ["src/agent/useAgent.ts", ["agent-session", "chat-history", "code-ux", "tasks"], "navigation"],
  ["src/agent/tasks/TaskList.tsx", ["tasks", "chat-history"], "navigation"],
  ["src/lib/tasks.ts", ["tasks", "chat-history"], "navigation"],
  ["src/agent/CodeBrowser.tsx", ["code-ux", "navigation", "run-project", "dev-server", "design-start"], "commands"],
  ["src/shell/RunProject.tsx", ["run-project", "new-project", "dev-server", "navigation"], "plugins"],
  ["src/shell/useLanding.ts", ["new-project", "navigation"], "plugins"],
  ["src/design-system/ComponentExplorer.tsx", ["component-catalog", "registry-preview", "navigation"], "tokens"],
  ["src/design-system/ThemeStudio.tsx", ["shadcn-canvas", "tokens"], "component-catalog"],
  ["src/design-system/DesignSystemsDialog.tsx", ["new-project", "navigation", "tokens"], "plugins"],
  ["src/shell/ToolkitDefaults.tsx", ["plugins"], "new-project"],
]) {
  test(`${file} selects related Studio flows without ${excluded}`, () => {
    const commands = affectedCommands([file]);
    assert.deepEqual(commands.slice(0, -1), [...quick, "pnpm build"]);
    const selected = commands.at(-1).split(" ");
    for (const spec of included) assert.ok(selected.includes(`tests/studio/${spec}.spec.mjs`), spec);
    assert.ok(!selected.includes(`tests/studio/${excluded}.spec.mjs`));
  });
}

test("prototype and canvas changes build once and combine specs with an edited test", () => {
  const commands = affectedCommands(["src/prototype/Player.tsx", "src/lib/prototype.ts", "src/canvas/tiles.ts", "tests/studio/tokens.spec.mjs"]);
  assert.deepEqual(commands.slice(0, -1), [...quick, "pnpm build"]);
  assert.ok(commands.at(-1).startsWith(studio));
  for (const spec of ["interactive", "prototype", "grid-prototype", "tiles", "masks", "rendering", "tokens"]) {
    assert.ok(commands.at(-1).includes(`/${spec}.spec.mjs`), spec);
  }
  assert.doesNotMatch(commands.at(-1), /plugins/);
});

test("the plugin helpers select the screens that use them", () => {
  assert.deepEqual(affectedCommands(["src/lib/pluginReview.ts"]), [...quick, "pnpm build", `${studio} tests/studio/plugins.spec.mjs`]);
  for (const file of ["src/lib/explore.ts", "src/lib/marketReads.ts"]) {
    const commands = affectedCommands([file]);
    for (const spec of ["component-catalog", "plugins"]) {
      assert.ok(commands.at(-1).includes(`/${spec}.spec.mjs`), `${file}: ${spec}`);
    }
  }
});

test("Rust combines module filters, local integrations and a single round-trip run", () => {
  assert.deepEqual(affectedCommands(["src-tauri/src/editor/mod.rs", "src-tauri/src/figma/grid.rs", "src-tauri/src/editor/images.rs"]), [
    ...quick, `${cargo} editor:: figma::`, "pnpm test:figma",
  ]);
  // Node reads the same cases, in `pnpm test`.
  assert.deepEqual(affectedCommands(["tests/variant-cases.json"]), [...quick, `${cargo} figma::`, "pnpm test:figma"]);
  assert.deepEqual(affectedCommands(["src-tauri/src/dev_server/mod.rs"]), [...quick, `${cargo} dev_server::`]);
  assert.deepEqual(affectedCommands(["src-tauri/src/github/api.rs"]), [...quick, `${cargo} github::`]);
  assert.deepEqual(affectedCommands(["src-tauri/src/prompt_tests.rs"]), [...quick, `${cargo} prompt_tests::`]);
  assert.deepEqual(affectedCommands(["src-tauri/templates/web/common/a.ts"]), [...quick, `${cargo} workspace::web_app::`]);
});

test("shared files widen the selection without running the complete pipeline", () => {
  for (const file of ["unknown", "pnpm-lock.yaml", "package.json", "src-tauri/src/lib.rs", "src/lib/tauri.ts", "src/types/index.ts"]) {
    assert.deepEqual(affectedCommands([file, "src/agent/useAgent.ts"]), [...quick, "pnpm build", studio, ...allRust], file);
  }
  for (const file of ["tests/studio/app.mjs", "tests/studio/tauri.mjs", "src/App.tsx"]) {
    assert.deepEqual(affectedCommands(["src/agent/ScreenPicker.tsx", file]), [...quick, "pnpm build", studio], file);
  }
});

test("embedded assets and shared runners cover both sides of the boundary", () => {
  for (const [file, spec, module] of [
    ["tests/studio/registry-probe.html", "registry-preview", "design_systems"],
    ["tests/studio/shadcn-metrics.json", "shadcn-canvas", "design_systems"],
    ["src/lib/componentParts.json", "component-catalog", "design_systems"],
    ["src/agent/providers.ts", "plugins", "acp"],
    ["src-tauri/src/storybook/workbench_runner.mjs", "component-catalog", "storybook"],
    ["src-tauri/src/design_systems/registry_preview/policy.txt", "registry-preview", "design_systems"],
  ]) {
    const commands = affectedCommands([file]);
    assert.ok(commands.some((command) => command.includes(`/${spec}.spec.mjs`)), file);
    assert.ok(commands.some((command) => command.startsWith(cargo) && command.split(" ").includes(`${module}::`)), file);
  }
  assert.deepEqual(affectedCommands(["src-tauri/marketplace/shadcn/SKILL.md"]), [...quick, `${cargo} design_systems::`]);
});

test("a broad Rust run still covers local services and Semgrep changes keep both checks", () => {
  const commands = affectedCommands(["src-tauri/Cargo.toml", "src-tauri/src/acp/mod.rs", ".semgrep/project.yml"]);
  assert.deepEqual(commands, [
    ...quick, ...allRust,
    "pnpm test:semgrep", "pnpm lint:semgrep",
  ]);
});

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), "braid-affected-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd });
  const write = (name, body = "data") => writeFileSync(join(cwd, name), body);
  const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "test");
  git("init", "-q");
  return { cwd, git, write, commit };
}

test("the CLI records the selection and timings, stops on failure and leaves dry runs out", (t) => {
  const { cwd, git, write, commit } = repository(t);
  write(".gitignore", "/test-results/");
  writeFileSync(join(cwd, "pnpm"), '#!/bin/sh\necho private-output\nexit "${STATUS:-0}"\n', { mode: 0o755 });
  git("add", ".");
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write("private-name.md");
  const log = join(cwd, "test-results/affected.jsonl");
  const run = (status, ...args) => spawnSync(process.execPath, [join(process.cwd(), "scripts/test-affected.mjs"), ...args], {
    cwd, env: { ...process.env, PATH: `${cwd}:${process.env.PATH}`, STATUS: String(status) },
  });
  assert.equal(run(7, "--dry-run").status, 0);
  assert.equal(existsSync(log), false);
  assert.equal(run(0).status, 0);
  assert.ok(existsSync(log), "the first run should create the history");
  assert.equal(run(7).status, 7);
  const history = readFileSync(log, "utf8");
  assert.doesNotMatch(history, /private-/);
  const [passed, failed] = history.trim().split("\n").map((line) => JSON.parse(line));
  for (const entry of [passed, failed]) {
    assert.deepEqual(entry.steps.map((step) => step.command), quick);
    assert.ok(Number.isFinite(Date.parse(entry.startedAt)));
    assert.ok(entry.durationMs >= 0 && entry.steps[0].durationMs >= 0);
  }
  assert.deepEqual(passed.steps.map((step) => step.exitCode), [0, 0]);
  assert.deepEqual(failed.steps.map((step) => step.exitCode), [7, undefined]);

  renameSync(log, join(cwd, "test-results/previous.jsonl"));
  mkdirSync(log);
  assert.equal(run(7).status, 7, "a log error must not mask a failing command");
  assert.equal(run(0).status, 0, "a log error must not fail a passing run");
});

test("Git includes branch commits, both sides of staged moves, unstaged edits and untracked paths", (t) => {
  const { cwd, git, write, commit } = repository(t);
  write("old");
  write("edited");
  write("package.json", '{"scripts":{}}');
  git("add", ".");
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write("committed");
  git("add", ".");
  commit();
  renameSync(join(cwd, "old"), join(cwd, "new"));
  git("add", ".");
  write("edited", "different");
  mkdirSync(join(cwd, "more"));
  write("more/with spaces");
  write("package.json", '{"scripts":{"test":"node --test"}}');
  assert.deepEqual(changedFiles(cwd).sort(), ["committed", "edited", "more/with spaces", "new", "old"]);
  write("package.json", '{"dependencies":{"react":"19"}}');
  assert.ok(changedFiles(cwd).includes("package.json"));
});
