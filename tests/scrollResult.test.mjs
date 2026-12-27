import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// Since Chrome 159 the scroll methods return a Promise. React takes what an effect returns for its
// cleanup, so `useEffect(() => window.scrollTo(0, 0))` leaves the page blank there. The types still
// say `void`, and `pnpm test:template`, which opens the apps, is not part of the usual suite.
const RULE = "A scroll method returns a Promise, and React takes what an effect returns for its cleanup. "
  + "Write `() => { element.scrollTo(0, 0); }` or `() => void element.scrollTo(0, 0)`.";

/** The calls that may give an expression its value. */
function results(node) {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node)) {
    return results(node.expression);
  }
  if (ts.isConditionalExpression(node)) return [...results(node.whenTrue), ...results(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return [...results(node.left), ...results(node.right)];
  return ts.isCallExpression(node) ? [node] : [];
}

/** The lines where a function hands over what a scroll method returns. */
function returned(code) {
  const source = ts.createSourceFile("code.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = [];
  const visit = (node) => {
    const value = ts.isReturnStatement(node) ? node.expression
      : ts.isArrowFunction(node) && !ts.isBlock(node.body) ? node.body : undefined;
    for (const call of value ? results(value) : []) {
      if (/^scroll(To|By|IntoView)?$/.test((call.expression.name ?? call.expression).text)) {
        lines.push(source.getLineAndCharacterOfPosition(call.getStart()).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

test("the syntax tells a returned scroll call from a statement", () => {
  for (const code of [
    "useEffect(() => window.scrollTo(0, 0), [current]);",
    "useEffect(() => () => ref.current?.scrollBy({ top: 1 }), []);",
    "() => document.querySelector(`#${id}`)?.scrollIntoView()",
    "() => (\n  window.scrollTo(0, 0)\n)",
    "() =>\n  open && element.scroll(0, 0)",
    "() => { return window.scrollTo(0, 0); }",
    "() => { return (\n  window.scrollTo(0, 0)\n); }",
    "() => (open ? element.scrollTo({ top: 1 }) : undefined)",
    "() => show({ open }) || element!.scrollTo({ top: 1 })",
    "function reset() {\n  return scrollTo(0, 0);\n}",
  ]) assert.equal(returned(code).length, 1, code);
  for (const code of [
    "useEffect(() => { window.scrollTo(0, 0); }, [current]);",
    "useEffect(() => {\n  if (!open) return;\n  window.scrollTo(0, 0);\n}, [open]);",
    "useEffect(() => void window.scrollTo(0, 0), []);",
    "() => element.scrollTop",
    "() => {\n  // return early\n  window.scrollTo(0, 0);\n}",
    "() => {\n  if (!open) return\n  window.scrollTo(0, 0)\n}",
    "const close = () => setOpen(false)\nwindow.scrollTo(0, 0)",
  ]) assert.deepEqual(returned(code), [], code);
});

test("no function hands over what a scroll method returns", () => {
  for (const folder of ["../src/", "../src-tauri/templates/web/"]) {
    const root = new URL(folder, import.meta.url);
    const files = readdirSync(root, { recursive: true }).filter((path) => /\.tsx?$/.test(path));
    assert.ok(files.length, folder);
    const found = files.flatMap((path) => returned(readFileSync(new URL(path, root), "utf8")).map((line) => `${folder}${path}:${line}`));
    assert.deepEqual(found, [], RULE);
  }
});
