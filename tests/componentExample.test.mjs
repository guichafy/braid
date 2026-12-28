import test from "node:test";
import assert from "node:assert/strict";
import { buildExample } from "../src/lib/componentExample.ts";
import { localGroups } from "../src/lib/componentLibrary.ts";
import { exampleJsx } from "../src/lib/componentSnippet.ts";
import { providerKey } from "../src/lib/previewContext.ts";

function group(name, props = [], parts = []) {
  const root = { name, props, filePath: name + ".tsx", importPath: "@/ui/" + name, exportType: "named" };
  return { key: providerKey(root), root, parts: parts.map(suffix => ({ ...root, name: name + suffix, props: [] })) };
}

test("avatar uses actual parts and typed values", () => {
  const avatar = group("Avatar", [{ name: "size", options: ["sm", "lg"], defaultValue: "sm" }], ["Fallback"]);
  const { tree } = buildExample(avatar, { size: "lg", fallback: "LM" });
  const jsx = exampleJsx(tree, [avatar.root, ...avatar.parts]);
  assert.match(jsx, /<AvatarFallback>LM<\/AvatarFallback>/);
  assert.ok(jsx.includes('size="lg"'));
  assert.match(jsx, /import .*AvatarFallback.* from "@\/ui\/Avatar"/);
  assert.deepEqual(buildExample(avatar, {}).tree.props, {});
  const button = group("Button", [{ name: "disabled", propType: "boolean" }, { name: "count", propType: "number" }]);
  button.root.exportType = "default";
  button.key = providerKey(button.root);
  const { tree: buttonTree } = buildExample(button, { disabled: "false", count: "0", children: "<Teste>" });
  assert.equal(buttonTree.props.disabled, false);
  assert.equal(buttonTree.props.count, 0);
  const snippet = exampleJsx(buttonTree, [button.root]);
  assert.ok(snippet.includes('import Button from "@/ui/Button"'));
  assert.ok(snippet.includes('disabled={false} count={0}>{"<Teste>"}</Button>'));
});

test("missing parts and complex required props are explicit issues", () => {
  assert.match(buildExample(group("Avatar", [], ["Image"]), {}).issue, /AvatarFallback/);
  const item = group("Custom", [{ name: "data", propType: "Product[]", required: true }]);
  assert.ok(buildExample(item, { data: "[]" }).issue);
  assert.ok(buildExample(item, {}).issue);
});

test("rejects a render prop instead of replacing it with a child string", () => {
  const item = group("Custom", [{ name: "children", propType: "() => ReactNode", required: true }]);
  assert.ok(buildExample(item, { children: "Texto" }).issue);
});

test("project recipes render only real parts from the root file", () => {
  for (const [name, suffixes] of Object.entries({
    Accordion: "Item Trigger Content", Alert: "Title Description", Card: "Header Title Content", Select: "Trigger Value Content Item",
    Table: "Header Row Head Body Cell", Tabs: "List Trigger", Dialog: "Trigger Content Title Description",
    DropdownMenu: "Trigger Content Item", Tooltip: "Provider Trigger Content",
  })) {
    const item = group(name, [], suffixes.split(" "));
    const { tree } = buildExample(item, {});
    const jsx = exampleJsx(tree, [item.root, ...item.parts]);
    for (const part of item.parts) assert.ok(jsx.includes("<" + part.name));
    item.parts[0].filePath = "AnotherModule.tsx";
    assert.ok(buildExample(item, {}).issue);
  }
});

test("accordion uses the actual module base even in a mixed project", () => {
  const { root, parts } = group("Accordion", [], ["Item", "Trigger", "Content"]);
  const localComponents = [root, ...parts].map(entry => ({ ...entry, id: "repo-" + entry.name }));
  for (const base of ["base", "radix"]) {
    const libraries = { byFile: { [root.filePath]: [base] } };
    const [accordion] = localGroups({ localComponents, libraries }, null, { base: base === "base" ? "radix" : "base" }, {});
    const { tree } = buildExample(accordion, { title: "Resumo", description: "Detalhes" });
    assert.deepEqual(tree.props, base === "radix" ? { type: "single", collapsible: true } : {});
    const jsx = exampleJsx(tree, localComponents);
    assert.match(jsx, /<AccordionTrigger>Resumo<\/AccordionTrigger>/);
    assert.match(jsx, /<AccordionContent>Detalhes<\/AccordionContent>/);
  }
});

test("independent components with compound names use their own API", () => {
  for (const [name, property] of [["Avatar", "src"], ["Select", "value"], ["Card", "title"]]) {
    const item = group(name, [{ name: property, propType: "string", required: true }]);
    const { tree } = buildExample(item, { [property]: "demo" });
    assert.ok(tree);
    assert.deepEqual(tree.children, []);
    assert.ok(exampleJsx(tree, [item.root]).includes(`<${name} ${property}="demo" />`));
  }
});
