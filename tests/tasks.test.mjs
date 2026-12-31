import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { COPY_GONE, diffRuns, fileIn, fileInProject, isCopyGone, nextAction, projectPathOf, taskNotice, visibleTasks } from "../src/lib/tasks.ts";

const task = (id, state) => ({ id, state });
const inTask = { targetRepoPath: "/tasks/1/Loja", task: { id: "1", title: "Login", projectPath: "/projects/Loja" } };
const outside = { targetRepoPath: "/projects/Loja", task: null };

test("the list shows what is not over, and the filter shows the rest, in the order they came", () => {
  const tasks = [task("a", "active"), task("b", "done"), task("c", "draft"), task("d", "discarded")];
  assert.deepEqual(visibleTasks(tasks, "active").map(({ id }) => id), ["a", "c"]);
  assert.deepEqual(visibleTasks(tasks, "finished").map(({ id }) => id), ["b", "d"]);
});

test("only the open task has a notice, and a question comes before the work", () => {
  assert.equal(taskNotice(true, true, 0), "working");
  assert.equal(taskNotice(true, true, 1), "waiting");
  assert.equal(taskNotice(true, false, 0), null);
  assert.equal(taskNotice(false, true, 1), null);
});

test("each state has one next step", () => {
  assert.equal(nextAction(task("a", "draft"), 0), "start");
  assert.equal(nextAction(task("a", "active"), 0), "conclude");
  assert.equal(nextAction(task("a", "active"), 2), "resolve");
  assert.equal(nextAction(task("a", "done"), 0), null);
  assert.equal(nextAction(task("a", "discarded"), 2), null);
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
  assert.ok(!isCopyGone("A cópia desta tarefa tinha sido apagada e foi recriada a partir do branch."));
});
