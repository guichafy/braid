import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// Since Chrome 159 the scroll methods return a Promise. React takes what an effect returns for its
// cleanup, so `useEffect(() => window.scrollTo(0, 0))` leaves the page blank there. The types still
// say `void`, and `pnpm test:template`, which opens the apps, is not part of the usual suite.
// This reads text, not code: what comes after an object or a block in the same expression goes unseen.
const returned = /(=>|\breturn\b)(?!\s*void\b)(\$\{[^{}]*\}|[^;{}])*\bscroll(To|By|IntoView)?\(/;

test("the expression tells a returned scroll call from a statement", () => {
  for (const code of [
    "useEffect(() => window.scrollTo(0, 0), [current]);",
    "useEffect(() => () => ref.current?.scrollBy({ top: 1 }), []);",
    "() => document.querySelector(`#${id}`)?.scrollIntoView()",
    "() => (\n  window.scrollTo(0, 0)\n)",
    "() =>\n  open && element.scroll(0, 0)",
    "() => { return window.scrollTo(0, 0); }",
  ]) assert.match(code, returned);
  for (const code of [
    "useEffect(() => { window.scrollTo(0, 0); }, [current]);",
    "useEffect(() => {\n  if (!open) return;\n  window.scrollTo(0, 0);\n}, [open]);",
    "useEffect(() => void window.scrollTo(0, 0), []);",
    "() => element.scrollTop",
  ]) assert.doesNotMatch(code, returned);
});

test("no function hands over what a scroll method returns", () => {
  for (const folder of ["../src/", "../src-tauri/templates/web/"]) {
    const root = new URL(folder, import.meta.url);
    const files = readdirSync(root, { recursive: true }).filter((path) => /\.tsx?$/.test(path));
    assert.ok(files.length, folder);
    const found = files.filter((path) => returned.test(readFileSync(new URL(path, root), "utf8")));
    assert.deepEqual(found, [], folder);
  }
});
