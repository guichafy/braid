import test from "node:test";
import assert from "node:assert/strict";
import { captureContext, prepareContext, addContext, CONTEXT_HEADER, messageOnly } from "../src/agent/requestContext.ts";

const code = { kind: "file", path: "src/Page.tsx" };
const layer = { kind: "layer", docId: "site", nodeId: "1:2" };

function fixture() {
  const node = { id: "1:2", name: "Título", nodeType: "TEXT", text: { characters: "Ontem" }, children: [] };
  const doc = { id: "site", filePath: "/app/Site.fig", name: "Site.fig", pages: [{ name: "Início", children: [node] }] };
  const workspace = { targetRepoPath: "/app", documents: [doc] };
  return { node, workspace };
}

test("request context freezes independent attachments, deduplicates, and stores metadata only", async () => {
  const { node, workspace } = fixture();
  let content = "old-content";
  const read = async () => content;
  const file = await captureContext(code, workspace, read);
  const title = await captureContext(layer, workspace, read);
  const quote = await captureContext({ kind: "message", text: "a chosen answer" }, workspace, read);
  content = "new-content";
  node.text.characters = "Hoje";
  const selected = addContext([file, title, quote], await captureContext(code, workspace, read));
  assert.deepEqual(selected, [file, title, quote]);
  const frozen = await prepareContext("Faça o ajuste", selected, workspace, read);
  assert.match(frozen.privateContext, /old-content/);
  assert.match(frozen.privateContext, /Ontem/);
  assert.match(frozen.privateContext, /a chosen answer/);
  assert.ok(frozen.request.includes(CONTEXT_HEADER));
  assert.match(frozen.request, /Arquivo anexado · src\/Page.tsx/);
  assert.match(frozen.request, /Título/);
  assert.doesNotMatch(frozen.request, /old-content|Ontem|a chosen answer|\/app\//);
  assert.equal(messageOnly(frozen.request), "Faça o ajuste");
  const fresh = await prepareContext("Faça o ajuste", selected.map(item => ({ ...item, version: "send" })), workspace, read);
  assert.match(fresh.privateContext, /new-content/);
  assert.match(fresh.privateContext, /Hoje/);
  assert.notEqual(fresh.request, frozen.request);
  assert.equal(quote.version, "attach");
  assert.match(frozen.privateContext, /Ontem/);
});

test("updated context never falls back to a stale source or leaks a read error", async () => {
  const { workspace } = fixture();
  const file = await captureContext(code, workspace, async () => "file");
  const title = await captureContext(layer, workspace, async () => "");
  workspace.documents = [];
  const read = async () => { throw new Error("internal details"); };
  for (const item of [file, title]) {
    await assert.rejects(prepareContext("Pedido", [{ ...item, version: "send" }], workspace, read), /indisponível/);
    assert.ok((await prepareContext("Pedido", [item], workspace, read)).privateContext);
  }
});

test("context rejects hidden, sensitive and invalid paths before IPC and reads .fig only from the open worktree", async () => {
  const { workspace } = fixture();
  let calls = 0;
  const read = async () => { calls++; return ""; };
  for (const path of ["../outside", "/root", ".env.local", "src/.tool/file", "cert.pem", "Other.fig", "src\\foo"]) {
    await assert.rejects(captureContext({ kind: "file", path }, workspace, read));
  }
  const item = await captureContext({ kind: "file", path: "Site.fig" }, workspace, read);
  const { privateContext } = await prepareContext("Pedido", [item], workspace, read);
  assert.match(privateContext, /Início/);
  assert.equal(calls, 0);
  assert.deepEqual(await prepareContext("Simples", [], workspace, read), { request: "Simples" });
});

test("a second selection of the same layer cannot overwrite the original snapshot", async () => {
  const { node, workspace } = fixture();
  const first = await captureContext(layer, workspace);
  node.name = "Novo título";
  const second = await captureContext({ docId: layer.docId, nodeId: layer.nodeId, kind: "layer" }, workspace);
  assert.deepEqual(addContext([first], second), [first]);
  assert.notEqual(first.digest, second.digest);
});
