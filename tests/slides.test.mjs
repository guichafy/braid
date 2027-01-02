import test from "node:test";
import assert from "node:assert/strict";
import { isPresentation, presentationName, slideFrames } from "../src/agent/slideFrames.ts";

test("decks are regular .fig documents with the slides suffix, not arbitrary names", () => {
  assert.equal(isPresentation({ name: "Produto.SLIDES.FIG" }), true);
  assert.equal(isPresentation({ name: "Slides de componentes.fig" }), false);
  assert.equal(isPresentation({ name: "Venda", filePath: "/repo/Venda.slides.fig" }), true);
  assert.equal(isPresentation(null), false);
  const files = [{ name: "Apresentação.slides.fig" }, { name: "Apresentação 2.SLIDES.FIG" }];
  assert.equal(presentationName(files), "Apresentação 3.slides.fig");
  assert.equal(presentationName([]), "Apresentação.slides.fig");
});

test("slides use the visible top-level frames of all pages in document order", () => {
  const frame = (id, props) => ({ id, visible: true, width: 1600, height: 900, nodeType: "FRAME", ...props });
  const pages = [
    { children: [frame("cover", { children: [frame("nested")] }), frame("hidden", { visible: false }), frame("note", { nodeType: "TEXT" })] },
    { children: [frame("invalid", { width: 0 }), frame("end")] },
  ];
  assert.deepEqual(slideFrames({ pages }).map(node => node.id), ["cover", "end"]);
  assert.deepEqual(slideFrames({ pages: [] }), []);
});

test("the folder belongs to the open project, and a library is never a deck", () => {
  assert.equal(isPresentation({ name: "Tela.fig", filePath: "/apresentacoes/repo/Tela.fig" }, "/apresentacoes/repo"), false);
  assert.equal(isPresentation({ name: "Tela.fig", filePath: "/repo/Apresentações/Tela.fig" }, "/repo"), true);
  assert.equal(isPresentation({ name: "Tela.ds.fig", filePath: "/repo/apresentacoes/Tela.ds.fig" }, "/repo"), false);
  assert.equal(isPresentation({ name: "Tema.slides.fig", role: "design_system" }), false);
  assert.equal(isPresentation({ name: "Apresentação 2.fig" }), true);
  assert.equal(isPresentation({ name: "Slides.fig" }), true);
});
