import assert from "node:assert/strict";
import { test } from "node:test";
import { readProjectValue, saveProjectValue } from "../src/lib/projectMemory.ts";
import { initialView, rememberView, savedView } from "../src/lib/views.ts";

function useStorage(t, descriptor) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, ...descriptor });
}

function memoryStorage(t) {
  const data = new Map();
  useStorage(t, { value: { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) } });
  return data;
}

test("a saved view wins over everything else", () => {
  assert.equal(initialView({ saved: "designer", origin: "code", screens: 0, targets: 1 }), "designer");
});

test("a new project opens where it began", () => {
  assert.equal(initialView({ saved: null, origin: "code", screens: 0, targets: 0 }), "developer");
  assert.equal(initialView({ saved: null, origin: "design", screens: 1, targets: 1 }), "designer");
});

test("without history, an app without screens opens for the developer", () => {
  const open = (screens, targets) => initialView({ saved: null, origin: "open", screens, targets });
  assert.deepEqual([open(0, 1), open(1, 1), open(0, 0)], ["developer", "designer", "designer"]);
});

test("remembers one view per project", (t) => {
  const data = memoryStorage(t);
  assert.equal(savedView("/a"), null);
  rememberView("/a", "developer");
  rememberView("/b", "designer");
  assert.equal(savedView("/a"), "developer");
  assert.equal(savedView("/b"), "designer");
  rememberView("/a", "designer");
  assert.equal(savedView("/a"), "designer");
  assert.equal(JSON.parse(data.get("figmify.project-views")).length, 2);
  saveProjectValue("figmify.project-views", "/a", "tokens");
  assert.equal(savedView("/a"), null);
});

test("project_memory_survives_broken_storage", (t) => {
  const data = memoryStorage(t);
  data.set("k", "{not json");
  assert.equal(readProjectValue("k", "/a"), undefined);
  data.set("k", '{"project":"/a"}');
  assert.equal(readProjectValue("k", "/a"), undefined);
  data.set("k", '[null,{"project":1},{"project":"/a","value":false}]');
  assert.equal(readProjectValue("k", "/a"), false);
  for (let i = 0; i < 101; i++) saveProjectValue("many", `/p${i}`, true);
  assert.equal(readProjectValue("many", "/p0"), undefined);
  assert.equal(readProjectValue("many", "/p1"), true);
  assert.equal(readProjectValue("many", "/p100"), true);
  useStorage(t, { get() { throw new Error("unavailable"); } });
  saveProjectValue("k", "/a", true);
  assert.equal(readProjectValue("k", "/a"), undefined);
});
