import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
  assert.deepEqual(affectedCommands(["src-tauri/src/dev_server/mod.rs"]), [...quick, `${cargo} dev_server::`]);
  assert.deepEqual(affectedCommands(["src-tauri/src/prompt_tests.rs"]), [...quick, `${cargo} prompt_tests::`]);
  assert.deepEqual(affectedCommands(["src-tauri/templates/web/common/a.ts"]), [...quick, `${cargo} workspace::web_app::`]);
});

test("shared files widen the selection without running the complete pipeline", () => {
  for (const file of ["unknown", "pnpm-lock.yaml", "package.json", "src-tauri/src/lib.rs", "src/lib/tauri.ts", "src/types/index.ts"]) {
    assert.deepEqual(affectedCommands([file, "src/agent/useAgent.ts"]), [...quick, "pnpm build", studio, ...allRust], file);
  }
  assert.deepEqual(affectedCommands(["tests/studio/app.mjs"]), [...quick, "pnpm build", studio]);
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
    assert.ok(commands.includes(`${cargo} ${module}::`), file);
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

test("Git includes branch commits, both sides of staged moves, unstaged edits and untracked paths", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "braid-affected-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd });
  const write = (name, body = "data") => writeFileSync(join(cwd, name), body);
  const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "test");
  git("init", "-q");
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
