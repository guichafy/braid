import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// Since Chrome 159 the scroll methods return a Promise. React takes what an effect returns for its
// cleanup, so `useEffect(() => window.scrollTo(0, 0))` leaves the page blank there. The types still
// say `void`, and `pnpm test:template`, which opens the apps, is not part of the usual suite.
const returned = /(=>|\breturn\b)(?!\s*void\b)\s*[^;{}\n]*\bscroll(To|By|IntoView)?\(/;

test("no function hands over what a scroll method returns", () => {
  for (const folder of ["../src/", "../src-tauri/templates/web/"]) {
    const root = new URL(folder, import.meta.url);
    const files = readdirSync(root, { recursive: true }).filter((path) => /\.tsx?$/.test(path));
    assert.ok(files.length, folder);
    const found = files.filter((path) => returned.test(readFileSync(new URL(path, root), "utf8")));
    assert.deepEqual(found, [], folder);
  }
});
