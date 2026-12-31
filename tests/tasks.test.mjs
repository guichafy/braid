import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  conflictRequest, contextSuggestions, COPY_GONE, differentLayers, differentScreens, diffRuns, fileIn, fileInProject, isCopyGone,
  layersOf, nextAction, projectPathOf, taskNotice, visibleTasks,
} from "../src/lib/tasks.ts";

const task = (id, state) => ({ id, state });
const inTask = { targetRepoPath: "/tasks/1/Loja", task: { id: "1", title: "Login", projectPath: "/projects/Loja" } };
const outside = { targetRepoPath: "/projects/Loja", task: null };

test("the list shows what is not over, and the filter shows the rest, in the order they came", () => {
  const tasks = [task("a", "active"), task("b", "done"), task("c", "draft"), task("d", "discarded")];
  assert.deepEqual(visibleTasks(tasks, "active").map(({ id }) => id), ["a", "c"]);
  assert.deepEqual(visibleTasks(tasks, "finished").map(({ id }) => id), ["b", "d"]);
});

test("a question comes before the work", () => {
  assert.equal(taskNotice(true, 0), "working");
  assert.equal(taskNotice(true, 1), "waiting");
  assert.equal(taskNotice(false, 0), null);
});

test("only an active task has a next step", () => {
  assert.equal(nextAction(task("a", "draft"), false), null);
  assert.equal(nextAction(task("a", "active"), false), "conclude");
  assert.equal(nextAction(task("a", "active"), true), "resolve");
  assert.equal(nextAction(task("a", "done"), false), null);
  assert.equal(nextAction(task("a", "discarded"), true), null);
});

test("the copy of a task is never the project", () => {
  assert.equal(projectPathOf(inTask), "/projects/Loja");
  assert.equal(projectPathOf(outside), "/projects/Loja");
  assert.equal(projectPathOf({ targetRepoPath: null, task: null }), null);
});

test("a file of the copy is known by its place in the project", () => {
  assert.equal(fileInProject(inTask, "/tasks/1/Loja/design/Telas.fig"), "/projects/Loja/design/Telas.fig");
  assert.equal(fileInProject(inTask, "/tasks/1/Loja 2/Telas.fig"), "/tasks/1/Loja 2/Telas.fig");
  assert.equal(fileInProject(inTask, "/elsewhere/Telas.fig"), "/elsewhere/Telas.fig");
  assert.equal(fileInProject(outside, "/projects/Loja/Telas.fig"), "/projects/Loja/Telas.fig");
});

test("a task keeps the path of a screen from the root of the project, on any system", () => {
  assert.equal(fileIn("/projects/Loja", "/projects/Loja/design/Telas.fig"), "design/Telas.fig");
  assert.equal(fileIn("C:\\Loja", "C:\\Loja\\design\\Telas.fig"), "design/Telas.fig");
  assert.equal(fileIn("/projects/Loja", "/projects/Loja 2/Telas.fig"), null);
  assert.equal(fileIn("/projects/Loja", "/elsewhere/Telas.fig"), null);
});

test("a diff is cut in runs of the same kind, and nothing of it is lost", () => {
  const diff = [
    "diff --git a/q.sql b/q.sql", "index 1..2 100644", "--- a/q.sql", "+++ b/q.sql", "@@ -1,3 +1,3 @@ select",
    " a", "--- an old comment", "-b", "+++c", "+d", "", "\\ No newline at end of file",
    "diff --git a/x.png b/x.png", "Binary files a/x.png and b/x.png differ", "",
  ].join("\n");
  const runs = diffRuns(diff);
  assert.deepEqual(runs.map(({ kind }) => kind), ["file", "place", "same", "removed", "added", "same", "file"]);
  assert.equal(runs[3].text, "--- an old comment\n-b\n");
  assert.equal(runs[4].text, "+++c\n+d\n");
  assert.equal(runs.map(({ text }) => text).join(""), diff);
  assert.deepEqual(diffRuns(""), []);
});

test("the refusal of a deleted copy is recognized by the text of the backend", () => {
  const refusal = readFileSync(new URL("../src-tauri/src/workspace/task/switch.rs", import.meta.url), "utf8")
    .match(/fn check_copy[\s\S]*?invalid\(\s*"([^"]+)"/)?.[1];
  assert.ok(refusal.startsWith(COPY_GONE), refusal);
  assert.ok(isCopyGone(`Invalid input: ${refusal}`));
  assert.ok(!isCopyGone("A cópia desta tarefa tinha sido apagada e foi recriada a partir da branch."));
});

/** A `.fig` as each reading gives it: with ids of its own for the document. */
const version = (docId, pages) => {
  const layer = ({ children = [], ...more }) => ({ docId, instanceRef: { sourceDocId: docId }, ...more, children: children.map(layer) });
  return { id: docId, pages: pages.map((children) => layer({ id: "0:1", children })) };
};
const checkout = { id: "1:1", name: "Checkout", x: 0, y: 0, children: [{ id: "1:2", name: "Total", boundVariables: { a: "1", b: "2" } }, { id: "1:3", name: "Pagar" }] };
const login = { id: "2:1", name: "Login", x: 500, y: 0 };

test("the different screens come in the order of the pages, whatever each reading changes", () => {
  const ids = (...versions) => differentScreens(...versions).map(({ id }) => id);
  const task = version("t", [[checkout], [login]]);
  // The keys of a map come in another order each time, and a frame moved in the page looks the same.
  const same = { ...checkout, x: 90, children: [{ ...checkout.children[0], boundVariables: { b: "2", a: "1" } }, checkout.children[1]] };
  assert.deepEqual(ids(task, version("b", [[same], [login]])), []);
  const inside = { ...checkout, children: [checkout.children[0], { ...checkout.children[1], name: "Comprar" }] };
  assert.deepEqual(ids(task, version("b", [[inside], [{ ...login, name: "Entrar" }]])), ["1:1", "2:1"]);
  assert.deepEqual(ids(version("t", [[checkout]]), version("b", [[login]])), ["1:1", "2:1"]);
  // A layer that moved inside the screen is a difference.
  const moved = { ...checkout, children: [checkout.children[0], { ...checkout.children[1], x: 9 }] };
  assert.deepEqual(ids(task, version("b", [[moved], [login]])), ["1:1"]);
});

test("a different screen tells its name, the only version that has it, and whether only names changed", () => {
  const renamed = { ...checkout, children: [checkout.children[0], { ...checkout.children[1], name: "Comprar" }] };
  const receipt = { id: "3:1", name: "Recibo" };
  assert.deepEqual(differentScreens(version("t", [[checkout, login]]), version("b", [[renamed, receipt]])), [
    { id: "1:1", name: "Checkout", only: null, looksSame: true },
    { id: "2:1", name: "Login", only: "task", looksSame: false },
    { id: "3:1", name: "Recibo", only: "base", looksSame: false },
  ]);
});

test("the layers that differ are counted once each", () => {
  const frame = (id, screen) => version(id, [[screen]]).pages[0].children[0];
  const task = frame("t", checkout);
  assert.equal(layersOf(task).size, 3);
  assert.equal(differentLayers(task, frame("b", checkout)), 0);
  // One changed, one that left and one that arrived. The screen that has them did not change by itself.
  const other = { ...checkout, x: 7, children: [{ ...checkout.children[0], name: "Soma" }, { id: "1:9", name: "Voltar" }] };
  assert.equal(differentLayers(task, frame("b", other)), 3);
});

test("the request about the conflicts names the files, the branches and what to do with the markers", () => {
  const text = conflictRequest(["src/Login.tsx", "src/App.tsx"], "main", "braid/login-1");
  for (const part of ["- src/Login.tsx\n- src/App.tsx\n", "“main”", "“braid/login-1”", "<<<<<<<", "=======", ">>>>>>>", "git add"]) {
    assert.ok(text.includes(part), part);
  }
});

test("context suggestions ignore layers that do not exist, repeated ones and broken JSON", () => {
  const layer = (id, name, children = []) => ({ id, name, children });
  const doc = (filePath, ...children) => ({ id: filePath, filePath, pages: [layer("0:1", "Página", children)] });
  const folder = "/tasks/1/Loja";
  const documents = [
    doc(`${folder}/design/Telas.fig`, layer("1:1", "Checkout", [layer("1:2", "Título"), layer("1:9", " ")]), ...[3, 4, 5, 6, 7].map((n) => layer(`1:${n}`, `Tela ${n}`))),
    doc("/elsewhere/Fora.fig", layer("1:1", "Fora")),
    doc(null, layer("1:1", "Sem arquivo")),
  ];
  const file = "design/Telas.fig";
  const suggest = (answer, chosen = []) => contextSuggestions(answer, documents, chosen, folder);
  const block = (value) => `Pronto.\n\n\`\`\`braid-context\n${typeof value === "string" ? value : JSON.stringify(value)}\n\`\`\`\n`;

  // The name is the one of the design, whatever the agent says.
  const [checkout, title] = [{ file, nodeId: "1:1", name: "Checkout" }, { file, nodeId: "1:2", name: "Título" }];
  assert.deepEqual(suggest(block([{ file, nodeId: "1:1", name: "Clique aqui", url: "https://x" }, { file, nodeId: "1:2" }])), [checkout, title]);
  assert.deepEqual(suggest(block([
    { file, nodeId: "9:9" }, { file, nodeId: "0:1" }, { file: "Telas.fig", nodeId: "1:1" }, { file: "/elsewhere/Fora.fig", nodeId: "1:1" },
    { file: "../../../elsewhere/Fora.fig", nodeId: "1:1" }, { file: null, nodeId: "1:1" }, { nodeId: "1:1" }, { file, nodeId: 1 }, null, "1:1", [],
  ])), []);
  assert.deepEqual(suggest(block([{ file, nodeId: "1:1" }, { file, nodeId: "1:1" }, { file, nodeId: "1:2" }]), [title]), [checkout]);
  assert.deepEqual(suggest(block([1, 2, 3, 4, 5, 6, 7].map((n) => ({ file, nodeId: `1:${n}` })))).map(({ nodeId }) => nodeId), ["1:1", "1:2", "1:3", "1:4", "1:5"]);
  // The limit is of the answer: no other one takes the place of the one that was added.
  assert.deepEqual(suggest(block([1, 2, 3, 4, 5, 6, 7].map((n) => ({ file, nodeId: `1:${n}` }))), [checkout, title]).map(({ nodeId }) => nodeId), ["1:3", "1:4", "1:5"]);
  assert.deepEqual(suggest(block([{ file, nodeId: "1:9" }])), [{ file, nodeId: "1:9", name: "1:9" }]);

  for (const broken of ["[{", "", "null", "7", { file, nodeId: "1:1" }]) assert.deepEqual(suggest(block(broken)), [], JSON.stringify(broken));
  assert.deepEqual(suggest("Sem sugestões."), []);
  assert.deepEqual(suggest(block([{ file, nodeId: "1:1" }]).replace("\n```\n", "")), []);
  assert.deepEqual(suggest(`\`\`\`\`md\n${block([{ file, nodeId: "1:1" }])}\`\`\`\``), []);
  assert.deepEqual(suggest(block([{ file, nodeId: "1:1" }]).replaceAll("```", "~~~")), [checkout]);
  // The last block is the one that counts, also when it is the broken one.
  assert.deepEqual(suggest(block([{ file, nodeId: "1:1" }]) + block([{ file, nodeId: "1:2" }])), [title]);
  assert.deepEqual(suggest(block([{ file, nodeId: "1:1" }]) + block("[{")), []);
});
