import assert from "node:assert/strict";
import test from "node:test";
import { absolutePath, CODE_EDITORS, editorName, openFailure, parseSourceLocation, rememberEditor, savedEditor } from "../src/lib/codeEditor.ts";

function withStorage(t, descriptor) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, ...descriptor });
}

test("reads the file, the line and the column of a source location", () => {
  assert.deepEqual(parseSourceLocation("src/Buy.tsx:4:7"), { path: "src/Buy.tsx", line: 4, column: 7 });
  assert.deepEqual(parseSourceLocation("src/Buy.tsx:4"), { path: "src/Buy.tsx", line: 4 });
  assert.deepEqual(parseSourceLocation("src/Buy.tsx"), { path: "src/Buy.tsx" });
  assert.deepEqual(parseSourceLocation(" src/Página [id].tsx:12:1 "), { path: "src/Página [id].tsx", line: 12, column: 1 });
  for (const nothing of ["", "  ", ":4", ":4:7"]) assert.equal(parseSourceLocation(nothing), null, nothing);
});

test("a position before the first is not sent, nor a column without its line", () => {
  assert.deepEqual(parseSourceLocation("src/Buy.tsx:0:7"), { path: "src/Buy.tsx" });
  assert.deepEqual(parseSourceLocation("src/Buy.tsx:4:0"), { path: "src/Buy.tsx", line: 4 });
  assert.deepEqual(parseSourceLocation("src/Buy.tsx:99999999999:7"), { path: "src/Buy.tsx" });
});

test("the editor is one choice for the whole computer, and an unknown one counts as none", (t) => {
  const saved = new Map();
  withStorage(t, { value: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } });
  assert.equal(savedEditor(), null);
  for (const { id } of CODE_EDITORS) {
    rememberEditor(id);
    assert.equal(savedEditor(), id);
  }
  assert.deepEqual([...saved.keys()], ["figmify.editor"]);
  saved.set("figmify.editor", "emacs");
  assert.equal(savedEditor(), null);
});

test("without storage the editor is asked again, with no error", (t) => {
  withStorage(t, { get() { throw new Error("unavailable"); } });
  rememberEditor("zed");
  assert.equal(savedEditor(), null);
});

test("a failure says which editor did not open and offers the path, without the text of the system", () => {
  assert.deepEqual(CODE_EDITORS.map(({ id }) => editorName(id)), ["VS Code", "Cursor", "Zed", "WebStorm"]);
  for (const error of ["Não foi possível abrir o editor.", new Error("Launcher \"open\" zed://file/Users/a/b.tsx failed")]) {
    assert.deepEqual(openFailure(error, "zed"), { text: "Não foi possível abrir o Zed.", copyPath: true });
  }
  assert.deepEqual(openFailure("O arquivo não foi encontrado neste projeto.", "zed"),
    { text: "O arquivo não foi encontrado neste projeto.", copyPath: false });
});

test("the copied path is the one of the file on this computer", () => {
  assert.equal(absolutePath("/Users/ana/Meu projeto", "src/Buy.tsx"), "/Users/ana/Meu projeto/src/Buy.tsx");
  assert.equal(absolutePath("/p/", "./src/A.tsx"), "/p/src/A.tsx");
  assert.equal(absolutePath("C:\\p", "src/A.tsx"), "C:\\p\\src\\A.tsx");
  assert.equal(absolutePath("\\\\?\\C:\\p", "src/A.tsx"), "C:\\p\\src\\A.tsx");
});
