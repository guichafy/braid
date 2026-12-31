import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

export function compatibilityInputs(env) {
  const figma = join(homedir(), "Braid-Compat-Figma");
  const original = env.BRAID_FIG ?? join(figma, "Travel Website Landing Page (Community).fig");
  return {
    BRAID_FIG: original,
    BRAID_SOURCE_FIG: env.BRAID_SOURCE_FIG ?? original,
    BRAID_SELECTION_FIG: env.BRAID_SELECTION_FIG ?? join(figma, "selecao.fig"),
    BRAID_CLIPBOARD: env.BRAID_CLIPBOARD ?? join(figma, "selecao.clipboard.html"),
    BRAID_PROTOTYPE_DIR: env.BRAID_PROTOTYPE_DIR ?? join(figma, "prototipo"),
  };
}

/** Only the `prototype` suite writes files. The others read the ones that are already there. */
export function testFilters(suite, filters) {
  return suite === "prototype" ? ["write_prototype_files", "--nocapture"] : ["--skip", "write_prototype_files", ...filters];
}

if (import.meta.filename === process.argv[1]) {
  const [suite, ...filters] = process.argv.slice(2);
  const targets = {
    all: ["figma_compat"],
    figma: ["figma_compat"],
    prototype: ["figma_compat"],
  };
  const result = spawnSync("cargo", [
    "test", "--manifest-path", "src-tauri/Cargo.toml", "--locked",
    "--features", "integration-inputs", "--no-fail-fast",
    ...targets[suite].flatMap(target => ["--test", target]),
    "--", "--ignored", ...testFilters(suite, filters),
  ], {
    stdio: "inherit",
    env: { ...process.env, ...compatibilityInputs(process.env) },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
