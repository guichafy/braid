import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

// Exercise the real exit status. Only the child sees the altered file contents.
function harness(scenario) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import path from "node:path";
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      const data = read(file, ...args);
      if (typeof data !== "string") return data;
      const name = path.relative(".", file).split(path.sep).join("/");
      if (process.argv[1] === "docs" && name === "README.md") return data + "\\n999 tools";
      if (process.argv[1] === "docs-pt" && name === "README.pt-BR.md") return data + "\\n999 ferramentas";
      if (process.argv[1] === "server" && name === "src-tauri/src/mcp_server/mod.rs") {
        return data.replaceAll("schemas_for", "new_catalog");
      }
      if (process.argv[1] === "list" && name === "src-tauri/src/mcp_server/mod.rs") {
        return data.replaceAll("CODE_TOOLS", "OTHER_LIST");
      }
      if (process.argv[1] === "context" && name === "src-tauri/src/mcp_server/code_context.rs") return "";
      return data;
    };
    await import("./scripts/check-harness.mjs");
  `, scenario], { encoding: "utf8" });
}

test("the harness reports both MCP catalogs", () => {
  const result = harness("current");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\d+ ferramentas MCP em Canvas e \d+ em Code/);
});

test("the harness rejects an outdated documented MCP count", () => {
  const en = harness("docs");
  assert.equal(en.status, 1);
  assert.match(en.stderr, /README\.md: contagem de ferramentas MCP desatualizada .*999 tools/);

  const pt = harness("docs-pt");
  assert.equal(pt.status, 1);
  assert.match(pt.stderr, /README\.pt-BR\.md: contagem de ferramentas MCP desatualizada .*999 ferramentas/);
});

for (const [scenario, expected] of [
  ["server", /mcp_server\/mod\.rs .*schemas_for.*tools.*writes/],
  ["list", /mcp_server\/mod\.rs .*CODE_TOOLS/],
  ["context", /mcp_server\/code_context\.rs .*schemas\(\)/],
]) {
  test(`the harness fails with a diagnostic for an unrecognized MCP ${scenario} catalog`, () => {
    const result = harness(scenario);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stdout, /Harness íntegro/);
  });
}
