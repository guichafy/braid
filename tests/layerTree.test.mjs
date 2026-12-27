import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activePage,
  branchKeys,
  findLayer,
  layerKey,
  nodeMatchesQuery,
  resolveSelection,
  searchPages,
} from "../src/lib/layerTree.ts";

const node = (id, name, children = [], extra = {}) => ({ id, name, children, ...extra });
const doc = (id, pages) => ({ id, pages });

// Both files repeat the same layer ids, as two real .fig files may.
const screens = doc("a", [
  node("p0", "Capa"),
  node("p1", "Telas", [node("f1", "Login", [node("g1", "Form", [node("t1", "Entrar")])])]),
]);
const library = doc("b", [
  node("p1", "Componentes", [node("f1", "Button", [node("t1", "Label", [], { text: { characters: "Enviar" } })])]),
  node("p2", "Ícones", [node("i1", "plus"), node("i2", "search")]),
]);
const documents = [screens, library];

test("findLayer returns the ancestors from the top-level item down to the parent", () => {
  assert.deepEqual(findLayer(documents, "a", "t1"), { docId: "a", pageId: "p1", ancestorIds: ["f1", "g1"] });
  assert.deepEqual(findLayer(documents, "b", "t1"), { docId: "b", pageId: "p1", ancestorIds: ["f1"] });
  assert.deepEqual(findLayer(documents, "b", "i2"), { docId: "b", pageId: "p2", ancestorIds: [] });
  assert.equal(findLayer(documents, "a", "i2"), null);
  assert.equal(findLayer(documents, null, "t1"), null);
});

test("activePage follows the item on the canvas and falls back to a page with layers", () => {
  assert.deepEqual(activePage(documents, "b", "i1"), { docId: "b", pageId: "p2" });
  // Stale selection: first page with layers of the selected file, not its empty cover.
  assert.deepEqual(activePage(documents, "a", "gone"), { docId: "a", pageId: "p1" });
  assert.deepEqual(activePage(documents, "removed", "f1"), { docId: "a", pageId: "p1" });
  assert.deepEqual(activePage([doc("c", [node("p9", "Vazia")])], "c", null), { docId: "c", pageId: "p9" });
  assert.equal(activePage([], null, null), null);
});

test("searchPages keeps only pages with results, across files", () => {
  assert.deepEqual(
    searchPages(documents, "enviar").map(({ docId, pageId, frames }) => [docId, pageId, frames.map((f) => f.name)]),
    [["b", "p1", ["Button"]]],
  );
  assert.deepEqual(searchPages(documents, "l").map((p) => `${p.docId}/${p.pageId}`), ["a/p1", "b/p1", "b/p2"]);
  assert.deepEqual(searchPages(documents, "inexistente"), []);
  assert.equal(nodeMatchesQuery(screens.pages[1].children[0], "entrar"), true);
});

test("branchKeys lists only layers with children, scoped by file", () => {
  assert.deepEqual(branchKeys("a", screens.pages[1].children), [layerKey("a", "f1"), layerKey("a", "g1")]);
  assert.notEqual(layerKey("a", "f1"), layerKey("b", "f1"));
});

test("selecting the frame never reads its 10,000 children, even to check its parent", () => {
  let reads = 0;
  const children = Array.from({ length: 10_000 }, (_, i) => node(String(i), "Child"));
  const frame = { id: "root", get children() { reads++; return children; } };
  for (const id of ["root", null]) {
    const selected = resolveSelection(frame, id);
    assert.equal(selected.node, frame);
    assert.equal(selected.parent, null);
  }
  assert.equal(reads, 0);
});

test("a missing selection visits each node once and falls back to the frame", () => {
  let visits = 0;
  const counted = (children = []) => ({ get id() { visits++; return "other"; }, children });
  const frame = counted([counted([counted()]), counted()]);
  const selected = resolveSelection(frame, "gone");
  assert.equal(selected.node, frame);
  assert.equal(selected.parent, null);
  assert.equal(visits, 4);
  assert.deepEqual(resolveSelection(null, "gone"), { node: null, parent: null });
});

test("repeated ids use the immediate parent of the current document and frame revision", () => {
  for (const doc of documents) {
    const frame = doc.pages.find(page => page.id === "p1").children[0];
    const child = node("t1", doc.id);
    for (const autoLayout of [null, { direction: "vertical" }]) {
      const parent = node("g1", "Group", [child], { autoLayout });
      const updated = { ...frame, children: [parent], autoLayout: { direction: "horizontal" } };
      const selected = resolveSelection(updated, "t1");
      assert.equal(selected.node, child);
      assert.equal(selected.parent, parent);
      assert.equal(!!selected.parent.autoLayout, !!autoLayout);
    }
  }
});
