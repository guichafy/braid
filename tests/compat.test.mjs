import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compatibilityInputs, testFilters } from "../scripts/compat.mjs";

test("the local compatibility run uses the Travel export and selection", () => {
  const figma = join(homedir(), "Braid-Compat-Figma");
  const original = join(figma, "Travel Website Landing Page (Community).fig");
  assert.deepEqual(compatibilityInputs({}), {
    BRAID_FIG: original,
    BRAID_SOURCE_FIG: original,
    BRAID_SELECTION_FIG: join(figma, "selecao.fig"),
    BRAID_CLIPBOARD: join(figma, "selecao.clipboard.html"),
    BRAID_PROTOTYPE_DIR: join(figma, "prototipo"),
  });
});

test("a different export also supplies the images unless a separate source was specified", () => {
  const original = join(homedir(), "another project.fig");
  assert.equal(compatibilityInputs({ BRAID_FIG: original }).BRAID_SOURCE_FIG, original);
  const overrides = {
    BRAID_FIG: original,
    BRAID_SOURCE_FIG: join(homedir(), "images.fig"),
    BRAID_SELECTION_FIG: join(homedir(), "selection.fig"),
    BRAID_CLIPBOARD: join(homedir(), "clipboard.html"),
    BRAID_PROTOTYPE_DIR: join(homedir(), "prototype files"),
  };
  assert.deepEqual(compatibilityInputs(overrides), overrides);
});

test("checking exported files never writes the prototype ones", () => {
  assert.deepEqual(testFilters("figma", ["external_clipboard"]), ["--skip", "write_prototype_files", "external_clipboard"]);
  assert.deepEqual(testFilters("prototype", []), ["write_prototype_files", "--nocapture"]);
});
