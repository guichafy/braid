import test from "node:test";
import assert from "node:assert/strict";
import { filterCards, installedTargets, libraryCards, localGroups } from "../src/lib/componentLibrary.ts";
import { providerKey } from "../src/lib/previewContext.ts";

function component(name, filePath = `src/components/${name}.tsx`, extra = {}) {
  return { id: "repo-" + name, name, filePath, exportType: "named",
    importPath: filePath.replace(/^src/, "@").replace(/\.tsx$/, ""), ...extra };
}

function inventory(localComponents, evidence = {}) {
  const byId = Object.fromEntries(localComponents.map(c => [c.id, {
    role: "control", react: true, consumerCount: 0, publicEntry: false, parentId: null, ...evidence[c.name],
  }]));
  return { localComponents, discovery: { partial: false, byId } };
}

test("groups compound exports and finds unused local controls", () => {
  const avatarFile = "src/components/ui/avatar.tsx";
  const raw = inventory([
    component("UserCard"), component("AvatarImage", avatarFile), component("Avatar", avatarFile),
    component("AvatarFallback", avatarFile), component("CurrencyInput"), component("HomePage"),
    component("LandingHero"), component("ThemeProvider"), component("Compiled", "node_modules/pkg/ui.tsx"),
    component("Helper"), component("Maybe", "src/features/Maybe.tsx"),
  ], { HomePage: { role: "page", consumerCount: 3 }, LandingHero: { role: "section" },
    ThemeProvider: { role: "provider" }, Helper: { react: false } });
  raw.localComponents.push(component("Declared", undefined, { id: "profile-only" }));
  const before = structuredClone(raw);
  const groups = localGroups(raw, null, null, {});
  const visibleNames = groups.filter(g => g.visible).map(g => g.root.name);
  assert.deepEqual(visibleNames, ["Avatar", "CurrencyInput", "UserCard"]);
  const avatar = groups.find(g => g.root.name === "Avatar");
  assert.deepEqual(avatar.parts.map(p => p.name), ["AvatarFallback", "AvatarImage"]);
  assert.deepEqual(groups.filter(g => !g.visible).map(g => g.root.name), ["LandingHero", "Maybe"]);
  const hero = raw.localComponents.find(c => c.name === "LandingHero");
  assert.ok(localGroups(raw, null, null, { [providerKey(hero)]: "include" }).find(g => g.root === hero)?.visible);
  assert.deepEqual(raw, before);
  raw.discovery.byId[hero.id].consumerCount = 2;
  assert.ok(localGroups(raw, null, null, {}).find(g => g.root === hero)?.visible);
});

test("choices survive reordered ids but not moves", () => {
  const card = component("Card");
  const choices = { [providerKey(card)]: "hide" };
  const [reordered] = localGroups(inventory([{ ...card, id: "repo-41" }]), null, null, choices);
  assert.equal(reordered.visible, false);
  const [moved] = localGroups(inventory([component("Card", "src/components/new/card.tsx")]), null, null, choices);
  assert.equal(moved.visible, true);
  const candidate = component("Banner", "src/offers.tsx");
  assert.equal(localGroups(inventory([candidate]), null, null, { [providerKey(candidate)]: "include" })[0].visible, true);
});

test("combines exact registration, aliases, public entries and distinct consumers", () => {
  const exports = ["Single", "Double", "Public", "Registered", "Scoped", "Alias", "Shared", "Almost"]
    .map(name => component(name, "src/features/" + name + ".tsx"));
  const raw = inventory(exports, { Single: { consumerCount: 1 }, Double: { consumerCount: 2 }, Public: { publicEntry: true } });
  const profile = { packageScope: "@/features/Scoped", catalogComponents: [exports[3], { ...exports[7], exportType: "default" }] };
  const config = { uiAlias: "@/features/Alias", componentsAlias: "@/features/Shared" };
  assert.deepEqual(localGroups(raw, profile, config, {}).filter(g => g.visible).map(g => g.root.name),
    ["Alias", "Double", "Public", "Registered", "Scoped", "Shared"]);
});

test("only verified parts in the same module join the root", () => {
  const raw = inventory(["Card", "CardHeader", "CardEditor", "CustomBody"].map(name => component(name, "ui/card.tsx"))
    .concat(component("CardFooter")), { CustomBody: { role: "part", parentId: "repo-Card" } });
  const groups = localGroups(raw, null, null, {});
  assert.deepEqual(groups.map(g => g.root.name), ["Card", "CardEditor", "CardFooter"]);
  assert.deepEqual(groups[0].parts.map(p => p.name), ["CardHeader", "CustomBody"]);
});

test("legacy catalogs exclude landing sections and keep compound providers with the root", () => {
  const localComponents = [
    component("LandingHero", "src/components/landing/Hero.tsx"),
    component("Tooltip", "src/ui/tooltip.tsx"),
    component("TooltipProvider", "src/ui/tooltip.tsx"),
    component("TooltipTrigger", "src/ui/tooltip.tsx"),
  ];
  const groups = localGroups({ localComponents }, null, null, {});
  assert.deepEqual(groups.filter(g => g.visible).map(g => g.root.name), ["Tooltip"]);
  assert.deepEqual(groups.find(g => g.root.name === "Tooltip").parts.map(c => c.name), ["TooltipProvider", "TooltipTrigger"]);
});

test("keeps BreadcrumbPage with Breadcrumb without admitting standalone pages", () => {
  const components = [component("Breadcrumb", "src/ui/breadcrumb.tsx"),
    component("BreadcrumbPage", "src/ui/breadcrumb.tsx"), component("HomePage"),
    component("BreadcrumbPage", "src/components/page-link.tsx", { id: "repo-orphan" })];
  const raw = inventory(components, { HomePage: { role: "page" }, BreadcrumbPage: { role: "page" } });
  for (const catalog of [raw, { localComponents: components }]) {
    const groups = localGroups(catalog, null, null, {});
    assert.deepEqual(groups.map(g => g.root.name), ["Breadcrumb"]);
    assert.deepEqual(groups[0].parts, [components[1]]);
  }
});

test("resolves configured component aliases against the scanner's actual import path", () => {
  const box = component("Box", "src/controls/Box.tsx");
  const raw = inventory([box, component("Other", "src/controls-old/Other.tsx")], { Box: { componentAlias: "~/controls" } });
  assert.equal(box.importPath, "@/controls/Box");
  for (const config of [{ uiAlias: "~/controls" }, { componentsAlias: "~/controls" }]) {
    assert.deepEqual(localGroups(raw, null, config, {}).filter(g => g.visible).map(g => g.root.name), ["Box"]);
  }
  assert.equal(localGroups(raw, null, { uiAlias: "~/elsewhere" }, {})[0].visible, false);
});

test("same name never proves ownership", () => {
  const button = component("Button", "src/components/ui/button.tsx", { sourcePreview: "edited" });
  const groups = localGroups(inventory([button]), null, null, {});
  const items = ["@shadcn/button", "@equipe/button"].map(id => ({
    id, kind: "registry:ui", description: "", destinations: [button.filePath],
  }));
  const installs = { [providerKey(button)]: "@shadcn/button" };
  const buttons = libraryCards(groups, items, installs);
  assert.deepEqual(buttons.map(c => [c.source, c.status]).sort(), [["@equipe", "available"], ["@shadcn", "installed"]]);
  assert.equal(buttons.find(c => c.source === "@equipe").conflict, true);
  const cards = libraryCards(groups, items, {});
  assert.equal(cards.filter(c => c.status === "local").length, 1);
  assert.equal(cards.filter(c => c.conflict).length, 2);
  assert.deepEqual(libraryCards(groups, [], installs).map(c => c.status), ["installed"]);
  assert.deepEqual(libraryCards(groups, [], {}).map(c => c.status), ["local"]);
  groups[0].visible = false;
  assert.deepEqual(libraryCards(groups, items, installs).map(c => c.source), ["@equipe"]);
});

test("finds parts on the root card", () => {
  const groups = localGroups(inventory(["Avatar", "AvatarFallback"].map(name =>
    component(name, "src/components/ui/avatar.tsx"))), null, null, {});
  const cards = libraryCards(groups, [{ id: "@equipe/alert-dialog", parts: ["AlertDialogHeader"] }], {});
  assert.deepEqual(filterCards(cards, "AvatarFallback", null, null).map(c => c.name), ["Avatar"]);
  assert.deepEqual(filterCards(cards, "@/components/UI", "local", null).map(c => c.name), ["Avatar"]);
  assert.deepEqual(filterCards(cards, "dialogheader", "available", "@equipe").map(c => c.name), ["AlertDialog"]);
  assert.deepEqual(filterCards(cards, "dialogheader", "local", "@equipe"), []);
  assert.deepEqual(filterCards(cards, "dialogheader", "available", "@shadcn"), []);
});

test("one registry item can own several independent roots", () => {
  const groups = localGroups(inventory(["Badge", "Alert"].map(name =>
    component(name, "src/components/ui/bundle.tsx"))), null, null, {});
  const item = { id: "@team/bundle" };
  const installs = Object.fromEntries(groups.map(group => [group.key, item.id]));
  const cards = libraryCards(groups, [item, item], installs);
  assert.deepEqual(cards.map(c => [c.name, c.item.id]), [["Alert", item.id], ["Badge", item.id]]);
  assert.deepEqual(libraryCards(groups, [item, item], {}).map(c => c.name), ["Alert", "Badge", "Bundle"]);
});

test("installedTargets maps two roots without duplicating the item", () => {
  const groups = localGroups(inventory(["DatePicker", "Calendar", "Button"].map(name =>
    component(name, "src/components/ui/bundle.tsx"))), null, null, {});
  const item = "@team/calendar";
  const installs = Object.fromEntries(groups.filter(g => g.root.name !== "Button").map(g => [g.key, item]));
  const targets = installedTargets(item, groups, installs);
  assert.deepEqual(targets.map(t => t.root.name), ["Calendar", "DatePicker"]);
});
