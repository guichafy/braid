import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { mountLibrary, projectFiles, withReactPreview } from "./live-react.mjs";
import { test, expect, holdAnswer, origin, readPixels, serveApp, openDesigner, openDeveloper, viewSelect } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const tools = (page) => page.getByRole("navigation", { name: "Páginas do app" });
const explorer = (page) => page.getByRole("region", { name: "Componentes React" });
const canvasTools = (page) => page.getByRole("navigation", { name: "Ferramentas de Designer" });
const linksTab = (page) => button(canvasTools(page), "Vínculos");
const sections = (page) => page.getByRole("group", { name: "Seções de Componentes" });

// The React components are the first section of Componentes.
async function explore(page) {
  await openDeveloper(page, "components");
  await button(sections(page), "No projeto").click();
}

const sampleCatalog = () => ({
  localComponents: [
    {
      id: "repo-app-0",
      name: "App",
      filePath: "src/App.tsx",
      importPath: "@/App",
      exportType: "default",
      description: null,
      props: [],
      sourcePreview: "export default function App() { return <main />; }",
    },
    {
      id: "repo-button-1",
      name: "Button",
      filePath: "src/components/ui/Button.tsx",
      importPath: "@/components/ui/Button",
      exportType: "named",
      description: null,
      props: [
        { name: "children", propType: "string", required: true, options: [], defaultValue: "Continuar" },
      ],
      sourcePreview: "export function Button() { return <button />; }",
    },
    {
      id: "repo-christmas-2",
      name: "ChristmasScene",
      filePath: "src/components/landing/ChristmasScene.tsx",
      importPath: "@/components/landing/ChristmasScene",
      exportType: "named",
      description: null,
      props: [],
      sourcePreview: "const ornaments = [{ x: 1048, y: 207 }];",
    },
    {
      id: "repo-textlayer-3",
      name: "TextLayer",
      filePath: "src/components/landing/TextLayer.tsx",
      importPath: "@/components/landing/TextLayer",
      exportType: "named",
      description: null,
      props: [],
      sourcePreview: "export function TextLayer({ text }) { return <span>{text}</span>; }",
    },
    {
      id: "repo-metric-card",
      name: "MetricCard",
      filePath: "src/components/ui/MetricCard.tsx",
      importPath: "@/components/ui/MetricCard",
      exportType: "named",
      description: null,
      props: [],
      sourcePreview: "export function MetricCard() { return <article />; }",
    },
    {
      id: "profile-mui-chip",
      name: "Chip",
      filePath: "",
      importPath: "@mui/material",
      exportType: "named",
      description: null,
      props: [],
      sourcePreview: "",
    },
  ],
});

const samplePreviewPlan = () => ({
  repoPath: "/projects/Loja",
  projectRootRelative: "",
  frameworkLabel: "Vite",
  viteConfigFile: "vite.config.ts",
  entryHtmlFile: "index.html",
  displayCommand: "node + Vite local (app real + inspetor React)",
  dependenciesInstalled: true,
  revision: "rev-wb-2",
  trusted: false,
  approvalLasts: true,
  warnings: [],
});

const MOCK_INSPECTOR_APP_HTML = `<!doctype html>
<html>
  <body style="margin:0;background:#0b1120;color:#fff;font-family:sans-serif">
    <main id="app-root">
      <div id="hero">App real montado</div>
      <div id="christmas">Cena de Natal</div>
      <button id="cta">Comprar</button>
    </main>
    <script>
      const token = new URLSearchParams(location.search).get("__braid_token") || "";
      const rects = {
        "repo-app-0": [{ left: 0, top: 0, width: 1440, height: 900 }],
        "repo-christmas-2": [{ left: 830, top: 150, width: 510, height: 216 }],
        "repo-textlayer-3": [
          { left: 500, top: 24, width: 80, height: 24 },
          { left: 590, top: 24, width: 60, height: 24 },
        ],
        "repo-button-1": [{ left: 120, top: 410, width: 168, height: 44 }],
      };
      const propsById = {
        "repo-textlayer-3": [
          [{ name: "text", value: '"Ofertas"' }, { name: "x", value: "500" }],
          [{ name: "text", value: '"Kits"' }, { name: "x", value: "590" }],
        ],
      };
      const counts = {
        "repo-app-0": 1,
        "repo-christmas-2": 1,
        "repo-textlayer-3": 2,
        "repo-button-1": 1,
      };
      let pickActive = false;
      window.addEventListener("message", (event) => {
        const d = event.data;
        if (!d || d.token !== token) return;
        if (d.type === "braid:inspector-update") {
          pickActive = !!d.pickMode;
          const list = rects[d.componentId] || [];
          const idx = Math.max(0, Math.min(d.instanceIndex || 0, Math.max(0, list.length - 1)));
          const rProps = (propsById[d.componentId] || [])[idx] || [];
          window.parent.postMessage({
            type: "braid:inspector-state",
            componentId: d.componentId,
            instanceIndex: idx,
            instanceCount: list.length,
            rect: list[idx] || null,
            viewportWidth: 1440,
            viewportHeight: 900,
            runtimeProps: rProps,
            mountedCounts: counts,
            currentPath: "/",
          }, "*");
        }
      });
      document.getElementById("cta").addEventListener("click", (e) => {
        if (!pickActive) return;
        e.preventDefault();
        pickActive = false;
        window.parent.postMessage({
          type: "braid:inspector-pick",
          componentId: "repo-button-1",
          instanceIndex: 0,
        }, "*");
      });
      window.parent.postMessage({ type: "braid:inspector-ready" }, "*");
    </script>
  </body>
</html>`;

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.route("http://127.0.0.1:54321/**", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: MOCK_INSPECTOR_APP_HTML,
    }),
  );
  await page.goto(origin);
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

async function manyCards(page) {
  await setupColorProject(page);
  await page.evaluate(plan => {
    window.workbenchPreviewPlan = plan;
    const { localComponents } = window.projectDocuments.componentCatalog;
    for (let i = 0; i < 60; i++) {
      const name = `Widget${i}`;
      localComponents.push({ ...localComponents[1], props: [], id: "repo-" + name, name,
        importPath: `@/widgets/${name}`, filePath: `src/widgets/${name}.tsx` });
    }
  }, samplePreviewPlan());
  await button(page, "Abrir projeto").click();
  await explore(page);
}

test("library gallery returns to the same card", async ({ page }) => {
  await manyCards(page);
  const grid = explorer(page).getByRole("list", { name: "Galeria de componentes" });
  await expect(grid).toBeVisible();
  const search = explorer(page).getByRole("searchbox");
  await search.fill("widget");
  const card = grid.getByRole("button", { name: /^Widget59 / });
  await expect(card).not.toBeInViewport();
  await card.scrollIntoViewIfNeeded();
  const previousTop = await grid.evaluate(el => el.scrollTop);
  expect(previousTop).toBeGreaterThan(0);
  await card.press("Enter");
  await button(page, "Voltar à galeria").click();
  await expect(card).toBeFocused();
  expect(await grid.evaluate(el => el.scrollTop)).toBe(previousTop);
  await expect(search).toHaveValue("widget");
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize().height);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(explorer(page).getByText("Prévia simulada")).toHaveCount(0);
});

test("library gallery groups hidden linked parts", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    const { componentCatalog, codeConnect } = window.projectDocuments;
    const importPath = "@/components/ui/avatar";
    for (const name of ["Avatar", "AvatarFallback"]) {
      componentCatalog.localComponents.push({ ...componentCatalog.localComponents[1], id: "repo-" + name,
        name, importPath, filePath: "src/components/ui/avatar.tsx", props: name === "Avatar"
          ? [{ name: "size", propType: "enum", required: false, options: ["sm", "lg"], defaultValue: null }] : [] });
    }
    Object.assign(codeConnect.entries[0], { componentName: "AvatarFallback", importPath });
  });
  await button(page, "Abrir projeto").click();
  await explore(page);
  const search = explorer(page).getByRole("searchbox");
  await search.fill("AvatarFallback");
  const avatar = explorer(page).getByRole("button", { name: /^Avatar / });
  await expect(avatar).toHaveCount(1);
  await expect(explorer(page).getByRole("button", { name: /^AvatarFallback/ })).toHaveCount(0);
  await avatar.click();
  await explorer(page).getByLabel("Tamanho").selectOption("lg");
  await explorer(page).getByLabel("Iniciais").fill("BR");
  await button(page, "Ver JSX").click();
  await expect(explorer(page).getByRole("tabpanel")).toContainText('<Avatar size="lg">');
  await expect(explorer(page).getByRole("tabpanel")).toContainText("<AvatarFallback>BR</AvatarFallback>");
  await componentAction(page, "Adicionar ao template");
  const confirm = page.getByRole("dialog", { name: "Adicionar à composição" });
  await expect(confirm).toContainText("filhos configurados");
  await expect(button(confirm, "Copiar JSX completo")).toBeEnabled();
  await button(confirm, "Cancelar").click();
  await button(page, "Voltar à galeria").click();
  await button(page, "Gerenciar").click();
  await page.getByRole("combobox", { name: /Exibição de Avatar/ }).selectOption("hide");
  await button(page.getByRole("dialog"), "Fechar").click();
  await expect(avatar).toHaveCount(0);
  await openDesigner(page, "links");
  await button(page, "Ver componente").click();
  const partsTab = explorer(page).getByRole("tab", { name: /Partes/ });
  await expect(partsTab).toHaveAttribute("aria-selected", "true");
  await expect(button(explorer(page), "AvatarFallback")).toHaveAttribute("aria-pressed", "true");
  await expect(button(explorer(page), "Button/Primary")).toBeVisible();
});

test("library gallery keeps the edited example across a rescan only for the same export and profile", async ({ page }) => {
  const catalog = sampleCatalog();
  const item = catalog.localComponents[1];
  catalog.localComponents.push({ ...item, id: "repo-badge", name: "Badge",
    importPath: "@/components/ui/badge", filePath: "src/components/ui/badge.tsx" });
  await page.evaluate(componentCatalog => { window.projectDocuments = { componentCatalog }; }, catalog);
  await button(page, "Abrir projeto").click();
  await explore(page);
  await galleryCard(page, "Button").click();
  const content = explorer(page).getByLabel("Conteúdo");
  await content.fill("Comprar");
  await button(page, "Ver JSX").click();
  const jsx = explorer(page).getByRole("tabpanel", { name: "JSX" }).locator("pre");
  await expect(jsx).toContainText("<Button>Comprar</Button>");
  const index = await holdAnswer(page, "library_state");
  item.id = "repo-button-99";
  await page.evaluate(componentCatalog => window.emitCatalogUpdate({ componentCatalog }), catalog);
  await index.held();
  await index.release();
  await expect(jsx).toContainText("<Button>Comprar</Button>");
  await button(page, "Voltar à galeria").click();
  await galleryCard(page, "Badge").click();
  await expect(content).toHaveValue("");
  await content.fill("Promoção");
  await page.evaluate(() => window.emitWorkspaceUpdate({ activeDesignSystemId: "shadcn-base-ui" }));
  await galleryCard(page, "Badge").click();
  await expect(content).toHaveValue("");
});

test("library gallery limits concurrent mounts", async ({ page }) => {
  await manyCards(page);
  const tiles = page.locator('iframe[title="Miniatura do componente"]');
  await button(explorer(page), "Iniciar prévia").first().click();
  await button(page.getByRole("dialog"), "Confiar e iniciar").click();
  // The fixture never answers a render request. All attached documents are still starting.
  await expect(tiles.first()).toBeAttached();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  const peakStarts = await tiles.count();
  expect(peakStarts).toBeLessThanOrEqual(4);
  const first = explorer(page).getByRole("listitem").first().locator("iframe");
  await expect(first).toHaveCount(1);
  await galleryCard(page, "Widget59").scrollIntoViewIfNeeded();
  await expect(first).toHaveCount(0);
  await expect(tiles.first()).toBeAttached();
  await explorer(page).getByRole("searchbox").fill("inexistente");
  await expect(tiles).toHaveCount(0);
  const activeAfterExit = await tiles.count();
  expect(activeAfterExit).toBe(0);
  await button(page, "Limpar filtros").click();
  await expect(galleryCard(page, "Button")).toBeVisible();
});

const galleryCard = (page, name) => explorer(page).getByRole("button", { name: new RegExp("^" + name + " ") });
async function componentAction(page, name) {
  await button(explorer(page), "Mais ações").click();
  await button(explorer(page), name).click();
}

async function setupNestedExamples(page) {
  await setupColorProject(page);
  await page.evaluate(() => {
    const { componentCatalog, codeConnect } = window.projectDocuments;
    for (const name of ["Avatar", "AvatarImage", "AvatarFallback", "Tooltip", "TooltipProvider", "TooltipTrigger", "TooltipContent"]) {
      const file = name.startsWith("Avatar") ? "avatar" : "tooltip";
      componentCatalog.localComponents.push({ ...componentCatalog.localComponents[1], id: "repo-" + name,
        name, importPath: "@/components/ui/" + file, filePath: "src/components/ui/" + file + ".tsx",
        props: name === "Tooltip" ? [{ name: "delayDuration", propType: "number", required: false, options: [], defaultValue: null }] : [] });
    }
    Object.assign(codeConnect.entries[0], { componentName: "AvatarImage", importPath: "@/components/ui/avatar" });
  });
  await button(page, "Abrir projeto").click();
}

test("library actions preserve nested root props and part text in compositions", async ({ page }) => {
  await setupNestedExamples(page);
  await explore(page);
  const add = async () => {
    await componentAction(page, "Adicionar ao template");
    await button(page.getByRole("dialog", { name: "Adicionar à composição" }), "Adicionar").click();
  };
  await galleryCard(page, "Tooltip").click();
  await explorer(page).getByLabel("delayDuration").fill("370");
  await add();
  await button(page, "Voltar à galeria").click();
  await galleryCard(page, "Avatar").click();
  await explorer(page).getByLabel("Iniciais").fill("BR");
  await explorer(page).getByRole("tab", { name: /Partes/ }).click();
  await button(explorer(page), "AvatarFallback").click();
  await add();
  await button(sections(page), "Composições").click();
  const jsx = page.getByRole("region", { name: "Composição do template" }).locator("pre");
  await expect(jsx).toContainText("<Tooltip delayDuration={370} />");
  await expect(jsx).toContainText("<AvatarFallback>BR</AvatarFallback>");
});

test("library actions request the linked part even when the example omits it", async ({ page }) => {
  await setupNestedExamples(page);
  await openDesigner(page, "links");
  await button(page, "Ver componente").click();
  await expect(button(explorer(page), "AvatarImage")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Usar no código").click();
  const request = page.getByRole("textbox", { name: "Pedido ao agente" });
  await expect(request).toHaveValue(/Implemente a seleção com AvatarImage de @\/components\/ui\/avatar/);
  await expect(request).toHaveValue(/<AvatarFallback>LM<\/AvatarFallback>/);
});

test("library actions explain an incomplete example before adding the export", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    window.projectDocuments.componentCatalog.localComponents[1].props.push({
      name: "onPress", propType: "() => void", required: true, options: [], defaultValue: null,
    });
  });
  await button(page, "Abrir projeto").click();
  await explore(page);
  await galleryCard(page, "Button").click();
  await expect(explorer(page).getByRole("tab", { name: /Partes/ })).toHaveCount(0);
  await componentAction(page, "Adicionar ao template");
  const confirm = page.getByRole("dialog", { name: "Adicionar à composição" });
  await expect(confirm).toContainText("onPress");
  await expect(confirm).toContainText("sem valores");
  await button(confirm, "Cancelar").click();
});

test("library gallery runs local exports without the app route and restores values", async ({ page }) => {
  const catalog = sampleCatalog();
  await page.evaluate(({ catalog, plan }) => {
    window.projectDocuments = { componentCatalog: catalog };
    window.workbenchPreviewPlan = plan;
  }, { catalog, plan: samplePreviewPlan() });
  await withReactPreview(page, catalog, async () => {
    await button(page, "Abrir projeto").click();
    await explore(page);
    await expect(galleryCard(page, "Button")).toBeVisible();
    await expect(galleryCard(page, "Chip")).toHaveCount(0);
    await expect(galleryCard(page, "ChristmasScene")).toHaveCount(0);
    await expect(galleryCard(page, "App")).toHaveCount(0);
    const start = button(explorer(page), "Iniciar prévia").first();
    await start.click();
    const dialog = page.getByRole("dialog", { name: /Iniciar prévia real com inspetor React/ });
    await expect(dialog).toContainText("/projects/Loja");
    await button(dialog, "Cancelar").click();
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => window.workbenchPreviewRequests)).toEqual([]);
    await start.click();
    await button(dialog, "Confiar e iniciar").click();
    const tile = explorer(page).getByRole("listitem").filter({ hasText: "Button" });
    await expect(tile.frameLocator("iframe").getByText("Continuar")).toBeVisible({ timeout: 12000 });
    await expect(tile.locator("iframe")).toHaveAttribute("inert", "");
    await expect(explorer(page)).toContainText("O export não está disponível");
    await galleryCard(page, "Button").click();
    const detail = page.frameLocator('iframe[title="Prévia do componente"]');
    await explorer(page).getByLabel("Conteúdo").fill("Comprar");
    await expect(detail.getByText("Comprar")).toBeVisible();
    await button(page, "Ver JSX").click();
    await expect(explorer(page).getByRole("tabpanel").locator("pre")).toContainText("<Button>Comprar</Button>");
    await button(page, "Restaurar valores").click();
    await expect(detail.getByText("Continuar")).toBeVisible();
    await expect(explorer(page).getByText("Prévia simulada")).toHaveCount(0);
    await button(page, "Parar prévia").click();
    await expect(page.locator('iframe[title="Contexto da biblioteca"]')).toHaveCount(0);
    await button(page, "Saída").click();
    await expect(page.getByRole("region", { name: "Saída da prévia real" })).toContainText("encerrada");
    await start.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(detail.getByText("Continuar")).toBeVisible();
    await button(page, "Parar prévia").click();
  }, { library: true, themeButton: true });
});

test("library gallery keeps filters and safe diagnostics when Vite fails", async ({ page }) => {
  await manyCards(page);
  await explorer(page).getByRole("combobox", { name: "Origem" }).selectOption("Projeto");
  await explorer(page).getByRole("button", { name: /^Locais/ }).click();
  await page.evaluate(() => window.emitWorkbenchPreviewUpdate({
    status: "error", logs: [{ id: 1, stream: "stderr", text: "Raw runner output" }],
  }));
  await expect(explorer(page).getByRole("alert")).toContainText("Falha ao iniciar");
  await button(explorer(page), "Saída").click();
  await expect(explorer(page)).not.toContainText("Raw runner output");
  await expect(explorer(page).getByRole("combobox", { name: "Origem" })).toHaveValue("Projeto");
  await expect(explorer(page).getByRole("button", { name: /^Locais/ })).toHaveAttribute("aria-pressed", "true");
  await expect(explorer(page).getByText("Prévia simulada")).toHaveCount(0);
});

test("library gallery explains unsupported projects and removed exports", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => { window.workbenchPreviewUnsupported = "Projeto sem Vite."; });
  await button(page, "Abrir projeto").click();
  await explore(page);
  await galleryCard(page, "Button").click();
  await expect(explorer(page)).toContainText("Projeto sem Vite.");
  await expect(button(explorer(page), "Iniciar prévia")).toHaveCount(0);
  await page.evaluate(() => {
    const catalog = window.projectDocuments.componentCatalog;
    catalog.localComponents[1].id = "repo-button-99";
    window.emitCatalogUpdate({ componentCatalog: catalog });
  });
  await expect(explorer(page).getByRole("heading")).toHaveText("Button");
  await page.evaluate(() => {
    const catalog = window.projectDocuments.componentCatalog;
    catalog.localComponents.splice(1, 1);
    window.emitCatalogUpdate({ componentCatalog: catalog });
  });
  await expect(explorer(page)).toContainText("não está mais na biblioteca");
});

test("opens repository component code and node_modules dependency code in Desenvolvedor → Arquivos", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await explore(page);
  await button(page, "Gerenciar").click();
  await page.getByRole("combobox", { name: /Exibição de ChristmasScene/ }).selectOption("include");
  await button(page.getByRole("dialog"), "Fechar").click();
  await galleryCard(page, "ChristmasScene").click();
  await componentAction(page, "Abrir código");
  await expect(page.getByRole("region", { name: "Arquivos do repositório" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Conteúdo do arquivo" })).toContainText("export function ChristmasScene()");
  await openDesigner(page, "links");
  await page.getByLabel("Selecionar componente do Design System").selectOption("profile-mui-chip");
  await button(page, "Abrir código").click();
  await expect(page.getByText("Dependência · node_modules")).toBeVisible();
  await expect(page.getByRole("region", { name: "Conteúdo do arquivo" })).toContainText("export declare function Chip()");
});

test("saves a composition with edited props and restores its imports from the catalog", async ({ page }) => {
  await page.evaluate((catalog) => {
    window.projectDocuments = { componentCatalog: catalog };
  }, sampleCatalog());
  await button(page, "Abrir projeto").click();
  await explore(page);
  await galleryCard(page, "Button").click();
  await componentAction(page, "Adicionar ao template");
  // Adding stays with the components.
  await expect(page.getByRole("heading", { name: "Button" })).toBeVisible();
  await expect(page.getByText(/Button adicionado ao template/)).toBeVisible();
  await button(sections(page), "Composições").click();
  await page.getByLabel("Nome do template").fill("Ofertas");
  await page.getByLabel("children", { exact: true }).fill("Ver ofertas");

  // The template being edited survives a visit to the components.
  await button(page, "Ver componentes").click();
  await expect(explorer(page)).toBeVisible();
  await button(sections(page), "Composições").click();
  await expect(page.getByLabel("Nome do template")).toHaveValue("Ofertas");

  await page.getByLabel("Componente do template").selectOption("repo-metric-card");
  await button(page, "Adicionar").click();
  await button(page, "Subir MetricCard").click();
  await button(page, "Salvar template").click();
  await expect(page.getByText("Template salvo.")).toBeVisible();
  await openDeveloper(page, "files");
  await openDeveloper(page, "components");
  await button(page, "Novo template").click();
  await page.getByRole("button", { name: /^Ofertas/ }).click();
  const composition = page.getByRole("region", { name: "Composição do template" });
  await expect(composition.locator("pre")).toContainText('import { Button } from "@/components/ui/Button";');
  await expect(composition.locator("pre")).toContainText(/<MetricCard \/>\s+<Button>Ver ofertas<\/Button>/);
});

test("Componentes keeps No projeto, Registries, Composições and Plugins, in that order", async ({ page }) => {
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "components");
  await expect(sections(page).getByRole("button")).toHaveText(["No projeto", "Registries", "Composições", "Plugins"]);
  await expect(button(sections(page), "No projeto")).toHaveAttribute("aria-pressed", "true");
  await expect(explorer(page)).toBeVisible();
});

test("Vínculos sits beside Tokens and shows nothing of the Code tools", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "app");
  await expect(tools(page).getByRole("button")).not.toContainText(["Code Connect"]);
  await openDesigner(page, "canvas");
  await expect(canvasTools(page).getByRole("button", { name: /^(Canvas|Protótipo|Tokens|Vínculos)$/ }))
    .toHaveText(["Canvas", "Protótipo", "Tokens", "Vínculos"]);
  await page.keyboard.press("ControlOrMeta+7");
  await expect(linksTab(page)).toHaveAttribute("aria-current", "page");
  await expect(viewSelect(page)).toHaveValue("canvas");
  await expect(page.getByRole("textbox", { name: "Nome ou padrão no Figma" })).toHaveValue("Button/Primary");
  await expect(tools(page)).toBeHidden();
  await expect(page.getByRole("region", { name: "App local", exact: true })).toBeHidden();
  await expect(page.getByRole("region", { name: "Arquivos do repositório" })).toBeHidden();
  await expect(page.getByRole("region", { name: "Saída do servidor local" })).toBeHidden();
  await expect(page.getByRole("region", { name: "Chat de Desenvolvedor" })).toBeHidden();
  await expect(page.getByRole("region", { name: "Chat de Designer" })).toBeHidden();
  await expect(page.getByRole("button", { name: /painel de Design/ })).toHaveCount(0);
});

test("asking to create a component in Vínculos prepares the request in Code, not in the Canvas chat", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  await button(page, "Novo").click();
  await page.getByLabel("Nome ou padrão no Figma").fill("AlertBanner");
  await button(page, "Criar no código").click();
  await expect(viewSelect(page)).toHaveValue("code");
  const request = page.getByRole("textbox", { name: "Pedido ao agente" });
  await expect(request).toHaveValue(/AlertBanner/);
  await openDesigner(page, "canvas");
  await expect(page.getByRole("region", { name: "Chat de Designer" })).toBeVisible();
  await expect(request).toHaveValue("");
});

test("a pending Code permission leads from Componentes to the app", async ({ page }) => {
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "files");
  await page.evaluate(() => { window.permissionRequests = [{ title: "Ler src/App.tsx?" }]; });
  const request = page.getByRole("textbox", { name: "Pedido ao agente" });
  await request.fill("Revise o app");
  await request.press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await openDeveloper(page, "components");
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
});

test("a pending Canvas permission leads from Vínculos to the Canvas chat without losing a new link", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "canvas");
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.evaluate(() => { window.permissionRequests = [{ title: "Ler src/index.css?" }]; });
  const request = page.getByRole("textbox", { name: "Pedido ao agente" });
  await request.fill("Revise a tela");
  await request.press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await canvasTools(page).getByRole("button", { name: "Vínculos", exact: true }).click();
  await expect(button(canvasTools(page), "Canvas")).toHaveAttribute("aria-current", "page");
  await expect(button(page, "Permitir uma vez")).toBeVisible();

  // Linking from Componentes lands on the chat too, and the link waits there.
  await explore(page);
  await galleryCard(page, "MetricCard").click();
  await componentAction(page, "Vincular ao Figma");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await button(page, "Permitir uma vez").click();
  await openDesigner(page, "links");
  await expect(page.getByRole("textbox", { name: "Componente React" })).toHaveValue("MetricCard");
});

async function setupColorProject(page) {
  await page.evaluate((catalog) => {
    const layer = {
      docId: "a", id: "1:1", nodeType: "SYMBOL", name: "Button/Primary", width: 136, height: 42, x: 0, y: 0, rotation: 0,
      opacity: 1, visible: true, strokes: [], effects: [], children: [], boundVariables: {}, variantProperties: {},
      fills: [{ paintType: "SOLID", visible: true, opacity: 1, color: { r: 0.8, g: 0, b: 0, a: 1 }, boundVariable: "Brand/Primary" }],
    };
    window.projectDocuments = {
      componentCatalog: catalog,
      codeConnect: { version: "1.0", framework: "react", styling: "tailwind", entries: [{
        id: "button", figmaNamePattern: "Button/Primary", componentName: "Button", importPath: "@/components/ui/Button",
        exportType: "named", slots: [], propMappings: [], notes: "", source: "manual",
      }] },
      documents: [{
        id: "a", name: "Telas.fig", role: "screen", images: {}, components: [], variableCollections: [], variables: [], nodeCount: 2,
        pages: [{ ...layer, id: "1:0", nodeType: "CANVAS", name: "Telas", children: [layer] }],
      }],
    };
    window.mockTokensBundle = {
      tokens: [{ id: "p", name: "Brand/Primary", cssVar: "--brand-primary", collection: "Brand", tokenType: "color",
        sourceKind: "figma_variable", sourceDoc: "Telas.fig", value: "#CC0000", modeValues: { Light: "#CC0000" } }],
      observedTokens: [], dtcgJson: "{}", cssVariables: "", tailwindTheme: "",
    };
    window.mockRepoTokensScan = { repoTokens: [
      { name: "--primary", value: "#6366F1", tokenType: "color", filePath: "src/index.css", mode: "Light" },
      { name: "--action", value: "#c00", tokenType: "color", filePath: "src/index.css", mode: "Light" },
    ] };
  }, sampleCatalog());
}

test("keeps token checks separate when Vite is unavailable and preserves drafts across Tokens", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  const picker = page.getByLabel("Token de cor no código");
  await picker.selectOption("0");
  await expect(page.getByText("Token diferente do Figma")).toBeVisible();
  await expect(page.getByText(/Prévia indisponível/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Cores medidas no React" })).toHaveCount(0);
  await expect(button(page, "Continue")).toHaveCount(0);
  await picker.selectOption("1");
  await expect(page.getByText("Token igual ao Figma")).toBeVisible();
  await button(page, "Vincular cor").click();
  await expect.poll(() => page.evaluate(() => window.tokenConfigRequests.at(-1)?.input.tokenConfig.mappings[0].codeToken)).toBe("--action");
  await page.getByLabel("Notas de uso para o agente").fill("Manter este rascunho");
  await picker.selectOption("0");
  await button(page, "Ver em Tokens").click();
  await expect(page.getByRole("navigation", { name: "Ferramentas de Designer" }).getByRole("button", { name: "Tokens", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByLabel("Filtrar tokens")).toHaveValue("Brand/Primary");
  await openDesigner(page, "links");
  await expect(page.getByLabel("Notas de uso para o agente")).toHaveValue("Manter este rascunho");
  // A choice not saved yet is still the chosen one.
  await expect(picker).toHaveValue("0");
  await expect(page.getByText("Token diferente do Figma")).toBeVisible();
  await picker.selectOption("1");
  await expect(page.getByText("Token igual ao Figma")).toBeVisible();
  await button(page, "Pedir ajuste ao agente").click();
  await expect(page.getByRole("textbox", { name: "Pedido ao agente" })).toHaveValue(/#CC0000.*--action/s);
});

test("a saved color choice gives way to a mapping changed afterwards", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  const picker = page.getByLabel("Token de cor no código");
  await picker.selectOption("1");
  await button(page, "Vincular cor").click();
  await expect.poll(() => page.evaluate(() => window.tokenConfigRequests.length)).toBe(1);
  // As if the mapping had been changed in Tokens.
  await button(page, "Ver em Tokens").click();
  await page.evaluate(async () => {
    const { input } = window.tokenConfigRequests[0];
    input.tokenConfig.mappings[0].codeToken = "--primary";
    await window.__TAURI_INTERNALS__.invoke("update_ds_token_config", { input });
    window.emitWorkspaceUpdate({});
  });
  await openDesigner(page, "links");
  await expect(picker).toHaveValue("0");
  await expect(button(page, "Vincular cor")).toHaveCount(0);
});

test("creates a local reference for a raw fill only after confirming its matching token", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    window.projectDocuments.documents[0].pages[0].children[0].fills[0].boundVariable = null;
    window.mockTokensBundle.tokens = [];
    window.mockRepoTokensScan.repoTokens[1].value = "#cc0000";
  });
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  await button(page, "Usar --action · mesma cor").click();
  expect(await page.evaluate(() => window.tokenConfigRequests)).toEqual([]);
  await button(page, "Criar referência e vincular").click();
  await expect.poll(() => page.evaluate(() => window.tokenConfigRequests[0]?.input)).toMatchObject({
    referenceTokens: [{ value: "#CC0000", sourceKind: "profile", name: "Observed/cc0000" }],
    tokenConfig: { mappings: [{ codeToken: "--action", figmaTokenName: "Observed/cc0000" }] },
  });
});

test("promises to remember the approval only when the configuration can be checked", async ({ page }) => {
  for (const approvalLasts of [true, false]) {
    await page.reload();
    await page.evaluate(({ catalog, plan }) => {
      window.projectDocuments = { componentCatalog: catalog };
      window.workbenchPreviewPlan = plan;
    }, { catalog: sampleCatalog(), plan: { ...samplePreviewPlan(), approvalLasts } });
    await button(page, "Abrir projeto").click();
    await openDeveloper(page);
    await explore(page);
    await button(explorer(page), "Iniciar prévia").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("o servidor da prévia é encerrado automaticamente");
    await expect(dialog.getByText("O Braid lembra esta aprovação")).toHaveCount(approvalLasts ? 1 : 0);
  }
});

test("a refused start shows the current plan, which can then be confirmed", async ({ page }) => {
  await page.evaluate(({ catalog, plan }) => {
    window.projectDocuments = { componentCatalog: catalog };
    window.workbenchPreviewPlan = plan;
  }, { catalog: sampleCatalog(), plan: samplePreviewPlan() });
  await button(page, "Abrir projeto").click();
  await explore(page);
  const start = button(explorer(page), "Iniciar prévia").first();
  const dialog = page.getByRole("dialog");
  const change = (patch) => page.evaluate((value) => {
    window.workbenchPreviewPlan = { ...window.workbenchPreviewPlan, ...value };
  }, patch);

  await start.click();
  await change({ revision: "rev-wb-3", viteConfigFile: "vite.config.js" });
  await button(dialog, "Confiar e iniciar").click();
  await expect(dialog.getByRole("alert")).toContainText("A configuração do projeto mudou.");
  await expect(dialog).toContainText("vite.config.js");
  await button(dialog, "Cancelar").click();

  // An approval that the change ended asks again instead of failing with the previous plan.
  await change({ trusted: true });
  await openDeveloper(page, "files");
  await explore(page);
  await change({ revision: "rev-wb-4", trusted: false });
  await start.click();
  await expect(dialog.getByRole("alert")).toContainText("A configuração do projeto mudou.");
  await button(dialog, "Confiar e iniciar").click();
  await expect(button(explorer(page), "Parar prévia")).toBeVisible();
  expect((await page.evaluate(() => window.workbenchPreviewRequests)).map(({ revision, trust }) => [revision, trust]))
    .toEqual([["rev-wb-2", true], ["rev-wb-3", false], ["rev-wb-4", true]]);
});

test("counts only the instances of each linked component, whatever file created them", async ({ page }) => {
  const catalog = sampleCatalog();
  const listed = catalog.localComponents.find((item) => item.name === "Button");
  catalog.localComponents.push({ ...listed, id: "repo-other", filePath: "Other.tsx", importPath: "@/Other" });
  await setupColorProject(page);
  await page.evaluate(({ catalog, plan }) => {
    window.projectDocuments.componentCatalog = catalog;
    window.workbenchPreviewPlan = plan;
  }, { catalog, plan: samplePreviewPlan() });
  await withReactPreview(page, catalog, async () => {
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    await button(page, "Iniciar prévia real").click();
    await button(page.getByRole("dialog"), "Confiar e iniciar").click();
    const instances = page.getByLabel("Instância React");
    await expect(instances.locator("option")).toHaveCount(3, { timeout: 12000 });
    await instances.selectOption("1");
    await expect(instances).toHaveValue("1");
    await page.getByLabel("Selecionar componente do Design System").selectOption("repo-other");
    await expect(instances.locator("option")).toHaveCount(2);
  });
});

test("measures the exact Vite export, tracks theme changes and invalidates stale colors", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate((plan) => {
    window.workbenchPreviewPlan = plan;
    const doc = window.projectDocuments;
    doc.codeConnect.entries[0].propMappings = [{
      figmaProp: "variant", codeProp: "variant", fixedValue: "primary", propType: "enum", defaultValue: null,
    }];
    const layer = doc.documents[0].pages[0].children[0];
    layer.strokeWeight = 1;
    layer.strokes = [{ ...layer.fills[0], color: { r: 0, g: 0, b: 0, a: 1 } }];
    layer.children.push({ ...layer, children: [], nodeType: "TEXT", id: "1:2", name: "Label",
      fills: [{ ...layer.fills[0], color: { r: 1, g: 1, b: 1, a: 1 } }] });
  }, samplePreviewPlan());
  await withReactPreview(page, sampleCatalog(), async () => {
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    await button(page, "Iniciar prévia real").click();
    await button(page.getByRole("dialog"), "Cancelar").click();
    expect(await page.evaluate(() => window.workbenchPreviewRequests)).toEqual([]);
    await button(page, "Iniciar prévia real").click();
    await button(page.getByRole("dialog"), "Confiar e iniciar").click();
    const readings = page.getByRole("region", { name: "Cores medidas no React" });
    await expect(readings).toContainText("#6366F1", { timeout: 12000 });
    await expect(readings).toContainText("#CC0000");
    await expect(readings.getByText("Diferente")).toHaveCount(1);
    await expect(readings.getByText("Igual")).toHaveCount(2);
    const instances = page.getByLabel("Instância React");
    await expect(instances.locator("option:checked")).toHaveText("Auto · 2/2");
    await page.getByLabel("Token de cor no código").selectOption("1");
    await expect(page.getByText("Token igual ao Figma")).toBeVisible();
    await expect(readings.getByText("Diferente")).toBeVisible();
    await instances.selectOption("0");
    await expect(page.getByText(/As props visuais/)).toBeVisible();
    await expect(readings).toHaveCount(0);
    await instances.selectOption("1");
    await expect(readings).toBeVisible();
    const app = page.frameLocator('iframe[title="Prévia real do app: Button"]');
    await app.locator("html").evaluate(() => history.pushState(null, "", "/checkout"));
    await button(page, "Pedir ajuste ao agente").click();
    await expect(page.getByRole("textbox", { name: "Pedido ao agente" })).toHaveValue(/Fundo no Figma #CC0000 e no React #6366F1/);
    await openDesigner(page, "links");
    await expect(readings).toContainText("#6366F1");
    await expect(instances).toHaveValue("1");
    expect(await app.locator("html").evaluate(() => location.pathname)).toBe("/checkout");
    // A CSSOM update bypasses MutationObserver, as can a change to a media query.
    await app.locator("html").evaluate(() => {
      const sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [sheet];
      sheet.insertRule("html { --action: #CC0000 !important }");
    });
    await expect(readings.getByText("Igual")).toHaveCount(3);
    await button(page, "Sobreposição").click();
    await expect(page.getByRole("slider", { name: /Opacidade React/ })).toBeVisible();
    await expect(readings.getByText("Igual")).toHaveCount(3);
    await button(page, "Lado a Lado").click();
    await app.locator("#primary").evaluate((el) => el.style.background = "linear-gradient(red, blue)");
    await expect(readings.getByText("Sem comparação")).toBeVisible();
    await app.locator("#primary").evaluate((el) => {
      el.style.removeProperty("background");
      el.style.opacity = "0.5";
    });
    await expect(readings).toHaveCount(0);
    await expect(page.getByText(/único elemento opaco/)).toBeVisible();
    await app.locator("html").evaluate(() => window.renderButtons(false));
    await expect(page.getByText(/não está montado/)).toBeVisible();
    await expect(readings).toHaveCount(0);
    await app.locator("html").evaluate(() => window.renderButtons(true));
    await expect(readings.getByText("Igual")).toHaveCount(3);
    await button(page, "Parar prévia").click();
    await expect(readings).toHaveCount(0);
    await expect(button(page, "Iniciar prévia real")).toBeVisible();
  });
});

// A component set whose React export the app never renders.
async function setupSelectProject(page) {
  await setupColorProject(page);
  const catalog = sampleCatalog();
  catalog.localComponents.push({ id: "repo-Select", name: "Select", filePath: "Select.tsx", importPath: "@/Select",
    exportType: "named", props: [], description: null, sourcePreview: "" });
  await page.evaluate(({ catalog, plan }) => {
    window.workbenchPreviewPlan = plan;
    const project = window.projectDocuments;
    project.componentCatalog = catalog;
    const layers = project.documents[0].pages[0].children;
    const variant = (state) => ({ ...layers[0], id: "select-" + state, name: "state=" + state, width: 240, height: 36,
      variantProperties: { state }, children: [] });
    layers[0] = { ...layers[0], id: "select", name: "Select", nodeType: "FRAME", isComponentSet: true,
      componentKey: "shadcn:select", width: 560, height: 36, fills: [],
      componentPropDefs: [{ id: "p", name: "placeholder", propType: "TEXT", defaultValue: "Escolha um estado", preferredValues: [] }],
      children: [variant("default"), variant("disabled")] };
    project.codeConnect.entries = [{ ...project.codeConnect.entries[0], id: "select", figmaNamePattern: "Select",
      componentName: "Select", importPath: "@/Select",
      propMappings: [{ figmaProp: "disabled", codeProp: "disabled", propType: "boolean", defaultValue: "false" }] }];
  }, { catalog, plan: samplePreviewPlan() });
  return catalog;
}

async function startPreview(page) {
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  await button(page, "Iniciar prévia real").click();
  await button(page.getByRole("dialog"), "Confiar e iniciar").click();
}

const isolatedDocument = (page, name) => page.frameLocator(`iframe[title="Prévia real do app: ${name}"]`)
  // A preview that mounts again keeps the old drawing until the new one, appended last, is ready.
  .locator("#__braid-inspector-host iframe").last().contentFrame();

test("previews the Figma variant of a component the app never renders", async ({ page }) => {
  const catalog = await setupSelectProject(page);
  await withReactPreview(page, catalog, async () => {
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    await button(page, "Iniciar prévia real").click();
    await button(page.getByRole("dialog"), "Confiar e iniciar").click();

    const trigger = page.frameLocator('iframe[title="Prévia real do app: Select"]')
      .locator("#__braid-inspector-host iframe").last().contentFrame().getByRole("button");
    await expect(trigger).toHaveText("Escolha um estado", { timeout: 12000 });
    await expect(trigger).toBeEnabled();
    await expect(page.getByText("Isolado via Vite")).toBeVisible();
    await expect(page.getByText(/não está montado/)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Cores medidas no React" })).toContainText("#123456");

    const variants = page.getByLabel("Variante do Figma");
    await expect(variants.locator("option")).toHaveText(["state: default", "state: disabled"]);
    await variants.selectOption({ label: "state: disabled" });
    await expect(trigger).toBeDisabled();
    // A preview that mounts again never takes the focus away from Braid.
    await variants.focus();
    await variants.selectOption({ label: "state: default" });
    await expect(trigger).toBeEnabled();
    await expect(variants).toBeFocused();
    await variants.selectOption({ label: "state: disabled" });

    // The report compares a variant too: the frame of the set has no colors of its own.
    await button(page, "Analisar todos (1)").click();
    const row = page.getByRole("dialog").getByRole("region", { name: "Select", exact: true });
    await expect(row).toContainText("Isolado via Vite", { timeout: 12000 });
    await expect(row).toContainText("#123456");
    await expect(row).toContainText("#CC0000");
  });
});

test("gives an isolated inline element the size that a flex parent would", async ({ page }) => {
  await setupColorProject(page);
  const catalog = sampleCatalog();
  catalog.localComponents.push({ id: "repo-Checkbox", name: "Checkbox", filePath: "Checkbox.tsx",
    importPath: "@/Checkbox", exportType: "named", props: [], description: null, sourcePreview: "" });
  await page.evaluate(({ catalog, plan }) => {
    window.workbenchPreviewPlan = plan;
    window.projectDocuments.componentCatalog = catalog;
    Object.assign(window.projectDocuments.codeConnect.entries[0], { componentName: "Checkbox", importPath: "@/Checkbox" });
  }, { catalog, plan: samplePreviewPlan() });
  await withReactPreview(page, catalog, async () => {
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    await button(page, "Iniciar prévia real").click();
    await button(page.getByRole("dialog"), "Confiar e iniciar").click();
    const box = page.frameLocator('iframe[title="Prévia real do app: Checkbox"]')
      .locator("#__braid-inspector-host iframe").contentFrame().getByRole("checkbox");
    await expect(box).toBeAttached({ timeout: 12000 });
    await expect.poll(() => box.evaluate((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height]))
      .toEqual([16, 16]);
  });
});

test("finds an instance that leaves the default variant unwritten", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate((plan) => {
    window.workbenchPreviewPlan = plan;
    window.projectDocuments.codeConnect.entries[0].propMappings = [
      { figmaProp: "label", codeProp: "children", propType: "string", defaultValue: "Continuar" },
      { figmaProp: "variant", codeProp: "variant", propType: "enum", defaultValue: "default" },
      { figmaProp: "checked", codeProp: "checked", propType: "boolean", defaultValue: "false" },
    ];
  }, samplePreviewPlan());
  await withReactPreview(page, sampleCatalog(), async () => {
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    await button(page, "Iniciar prévia real").click();
    await button(page.getByRole("dialog"), "Confiar e iniciar").click();
    const app = page.frameLocator('iframe[title="Prévia real do app: Button"]');
    await expect(page.getByText("Isolado via Vite")).toBeVisible({ timeout: 12000 });
    await app.locator("html").evaluate(() => window.renderDefaultButton());
    await expect(page.getByLabel("Instância React").locator("option:checked")).toHaveText("Auto · 1/1");
    await expect(page.getByText("Isolado via Vite")).toHaveCount(0);
    await expect(app.locator("#__braid-inspector-host iframe")).toHaveCount(0);
  });
});

test("opens the link of the component chosen in the chat context picker", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    const project = window.projectDocuments;
    const layers = project.documents[0].pages[0].children;
    for (const [id, name, componentName] of [["card", "Card/Metric", "MetricCard"], ["badge", "Badge/New", "Badge"]]) {
      layers.push({ ...layers[0], id, name });
      project.codeConnect.entries.push({ ...project.codeConnect.entries[0], id, figmaNamePattern: name, componentName });
    }
  });
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  const name = page.getByRole("textbox", { name: "Nome ou padrão no Figma" });
  const pick = async (layer) => {
    await page.getByRole("button", { name: /Seleção enviada ao agente/ }).click();
    await page.getByRole("combobox", { name: "Buscar em todos os arquivos" }).fill(layer);
    await page.keyboard.press("Enter");
  };
  // The link follows a layer chosen while the person is away from Vínculos.
  await openDesigner(page, "canvas");
  await page.getByRole("tab", { name: "Chat" }).click();
  await pick("Card/Metric");
  await openDesigner(page, "links");
  await expect(name).toHaveValue("Card/Metric");
  // An unsaved edit is never replaced.
  const notes = page.getByRole("textbox", { name: "Notas de uso para o agente" });
  await notes.fill("Em edição");
  await openDesigner(page, "canvas");
  await pick("Button/Primary");
  await openDesigner(page, "links");
  await expect(name).toHaveValue("Card/Metric");
  await expect(notes).toHaveValue("Em edição");
  // A saved link does not pin the screen once another layer is chosen.
  await button(page, "Atualizar vínculo").click();
  await openDesigner(page, "canvas");
  await pick("Badge/New");
  await openDesigner(page, "links");
  await expect(name).toHaveValue("Badge/New");
});

test("a layer chosen on Canvas wins over one that only waited for a component", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    const project = window.projectDocuments;
    const layers = project.documents[0].pages[0].children;
    layers.push({ ...layers[0], id: "card", name: "Card/Metric" });
    project.codeConnect.entries.push({ ...project.codeConnect.entries[0], id: "card",
      figmaNamePattern: "Card/Metric", componentName: "MetricCard" });
    project.documents[0].components = [{ name: "Badge/New", componentKey: "badge" }];
  });
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  const name = page.getByRole("textbox", { name: "Nome ou padrão no Figma" });
  await page.getByRole("button", { name: /^Badge\/New/ }).click();
  await expect(name).toHaveValue("Badge/New");
  await openDesigner(page, "canvas");
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.getByRole("button", { name: /Seleção enviada ao agente/ }).click();
  await page.getByRole("combobox", { name: "Buscar em todos os arquivos" }).fill("Card/Metric");
  await page.keyboard.press("Enter");
  await openDesigner(page, "links");
  await expect(name).toHaveValue("Card/Metric");
});

test("keeps a link typed by hand when another layer is chosen", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    const project = window.projectDocuments;
    const layers = project.documents[0].pages[0].children;
    layers.push({ ...layers[0], id: "card", name: "Card/Metric" });
    project.codeConnect.entries.push({ ...project.codeConnect.entries[0], id: "card",
      figmaNamePattern: "Card/Metric", componentName: "MetricCard" });
  });
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  const name = page.getByRole("textbox", { name: "Nome ou padrão no Figma" });
  await button(page, "Novo").click();
  await name.fill("AlertBanner");
  await openDesigner(page, "canvas");
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.getByRole("button", { name: /Seleção enviada ao agente/ }).click();
  await page.getByRole("combobox", { name: "Buscar em todos os arquivos" }).fill("Card/Metric");
  await page.keyboard.press("Enter");
  await openDesigner(page, "links");
  await expect(name).toHaveValue("AlertBanner");
});

test("follows a mapping started on Canvas after linking with a Canvas permission pending", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    const layers = window.projectDocuments.documents[0].pages[0].children;
    layers.push({ ...layers[0], id: "loose", name: "Date/Range", nodeType: "INSTANCE",
      instanceRef: { symbolId: "x", componentName: "Date/Range", overrides: {}, resolution: "unresolved_external",
        componentKey: null, sourceDocId: null } });
  });
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "canvas");
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.evaluate(() => { window.permissionRequests = [{ title: "Ler src/index.css?" }]; });
  const request = page.getByRole("textbox", { name: "Pedido ao agente" });
  await request.fill("Revise a tela");
  await request.press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await explore(page);
  await galleryCard(page, "MetricCard").click();
  await componentAction(page, "Vincular ao Figma");
  await page.getByRole("tab", { name: /^Layers/ }).click();
  await page.getByText("Date/Range", { exact: true }).first().click();
  await button(page.getByRole("region", { name: "Code Connect da camada" }), "+ Mapear no Code Connect").click();
  await button(page, "Permitir uma vez").click();
  await openDesigner(page, "links");
  await expect(page.getByRole("textbox", { name: "Nome ou padrão no Figma" })).toHaveValue("Date/Range");
});

test("links a React component to a Figma layer and opens each one from the other", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await explore(page);
  const list = explorer(page);
  await expect(list.getByRole("button", { name: /^Button/ })).toContainText("Vinculado");
  await expect(list.getByRole("button", { name: /^MetricCard/ })).not.toContainText("Vinculado");
  await list.getByRole("button", { name: /^MetricCard/ }).click();
  await componentAction(page, "Vincular ao Figma");

  await expect(viewSelect(page)).toHaveValue("canvas");
  await expect(linksTab(page)).toHaveAttribute("aria-current", "page");
  const name = page.getByRole("textbox", { name: "Nome ou padrão no Figma" });
  await expect(name).toHaveValue("");
  await expect(page.getByRole("textbox", { name: "Componente React" })).toHaveValue("MetricCard");
  await name.fill("Card/Metric");
  await button(page, "Salvar vínculo").click();

  await button(page, "Ver componente").click();
  await expect(page.getByRole("heading", { name: "MetricCard" })).toBeVisible();
  await expect(viewSelect(page)).toHaveValue("code");
  await expect(button(sections(page), "No projeto")).toHaveAttribute("aria-pressed", "true");
  await openDesigner(page, "links");
  await page.getByRole("button", { name: /^Button\/Primary/ }).click();
  await explore(page);
  await button(page.getByRole("group", { name: "Vínculos do componente" }), "Card/Metric").click();
  await expect(linksTab(page)).toHaveAttribute("aria-current", "page");
  await expect(name).toHaveValue("Card/Metric");
});

test("keeps an unsaved link across both views and asks before replacing it", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  const notes = page.getByRole("textbox", { name: "Notas de uso para o agente" });
  await notes.fill("Em edição");
  await explore(page);
  await galleryCard(page, "MetricCard").click();
  await componentAction(page, "Adicionar ao template");
  // Adding keeps the component on screen, for more to be added.
  await expect(page.getByRole("heading", { name: "MetricCard" })).toBeVisible();

  page.once("dialog", (dialog) => dialog.dismiss());
  await componentAction(page, "Vincular ao Figma");
  await expect(explorer(page)).toBeVisible();
  await openDesigner(page, "links");
  await expect(notes).toHaveValue("Em edição");

  await explore(page);
  page.once("dialog", (dialog) => dialog.accept());
  await componentAction(page, "Vincular ao Figma");
  await expect(page.getByRole("textbox", { name: "Componente React" })).toHaveValue("MetricCard");
  await expect(notes).toHaveValue("");
});

test("keeps an unsaved link while the person visits Composições, the chat and the code", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  const notes = page.getByRole("textbox", { name: "Notas de uso para o agente" });
  await notes.fill("Em edição");
  const unchanged = async () => {
    await openDesigner(page, "links");
    await expect(notes).toHaveValue("Em edição");
    await explore(page);
  };

  await explore(page);
  await galleryCard(page, "Button").click();
  await componentAction(page, "Adicionar ao template");
  await button(sections(page), "Composições").click();
  await button(page, "Ver componentes").click();
  await unchanged();

  await button(page, "Usar no código").click();
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await unchanged();

  await componentAction(page, "Abrir código");
  await expect(page.getByRole("region", { name: "Arquivos do repositório" })).toBeVisible();
  await unchanged();

  // Once saved, nothing is left to restore over it.
  await openDesigner(page, "links");
  await button(page, "Atualizar vínculo").click();
  await notes.fill("Segunda edição");
  await openDeveloper(page, "files");
  await openDesigner(page, "links");
  await expect(notes).toHaveValue("Segunda edição");
});

test("fills the Figma layer that was waiting for a component", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    window.projectDocuments.documents[0].components = [{ name: "Badge/New", componentKey: "badge" }];
  });
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  await page.getByRole("button", { name: /^Badge\/New/ }).click();
  await explore(page);
  await galleryCard(page, "MetricCard").click();
  await componentAction(page, "Vincular a “Badge/New”");
  await expect(page.getByRole("textbox", { name: "Nome ou padrão no Figma" })).toHaveValue("Badge/New");
  await expect(page.getByRole("textbox", { name: "Componente React" })).toHaveValue("MetricCard");
});

test("the Figma links are reached from the components through Designer, with no counter in Developer", async ({ page }) => {
  await setupColorProject(page);
  await button(page, "Abrir projeto").click();
  await explore(page);
  await expect(page.getByRole("banner")).not.toContainText("vínculos");
  await openDesigner(page, "links");
  await expect(linksTab(page)).toHaveAttribute("aria-current", "page");
  await expect(explorer(page)).toHaveCount(0);
});

test("starting the preview from the components does not open a hidden comparison", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate((plan) => { window.workbenchPreviewPlan = plan; }, samplePreviewPlan());
  await button(page, "Abrir projeto").click();
  await explore(page);
  await button(explorer(page), "Iniciar prévia").first().click();
  await button(page.getByRole("dialog"), "Confiar e iniciar").click();
  await expect(button(explorer(page), "Parar prévia")).toBeVisible();
  await expect(page.locator('iframe[title^="Prévia real do app:"]')).toHaveCount(0);
  await expect(page.locator('iframe[title="Contexto da biblioteca"]')).toHaveCount(1);
});

test("applies a suggested DS token to the real Vite component and undoes the change", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate((plan) => {
    window.workbenchPreviewPlan = plan;
    window.projectDocuments.codeConnect.entries[0].propMappings = [{
      figmaProp: "variant", codeProp: "variant", fixedValue: "primary", propType: "enum", defaultValue: null,
    }];
    window.mockComponentStylePlan = {
      filePath: "src/components/ui/Button.tsx", revision: "a",
      tokens: ["--brand-action", "--other", "--action"],
      metricTokens: {},
      edits: [{ channel: "background", tag: "button", property: "background", before: "var(--action)", line: 4 }],
    };
  }, samplePreviewPlan());
  await withReactPreview(page, sampleCatalog(), async (file) => {
    const source = await readFile(file, "utf8");
    const edits = [];
    await page.exposeFunction("testStyleChange", async (input) => {
      edits.push(input);
      if (edits.length > 1) throw new Error("O arquivo mudou. Releia as sugestões antes de aplicar.");
      await writeFile(file, source.replace("var(--action)", "var(--brand-action)"));
      return "undo-first";
    });
    await page.exposeFunction("testStyleUndo", async (id) => {
      if (id !== "undo-first") throw new Error("Unexpected undo id");
      await writeFile(file, source);
    });

    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    await button(page, "Iniciar prévia real").click();
    await button(page.getByRole("dialog"), "Confiar e iniciar").click();
    const readings = page.getByRole("region", { name: "Cores medidas no React" });
    await expect(readings).toContainText("#6366F1", { timeout: 12000 });
    await expect(readings).toContainText("Nenhum token CSS");
    const apply = button(page, "Aplicar token de fundo");
    await expect(apply).toHaveCount(0);
    const app = page.frameLocator('iframe[title="Prévia real do app: Button"]');
    await app.locator("html").evaluate((root) => {
      root.style.setProperty("--brand-action", "#CC0000");
      root.style.setProperty("--other", "#CC0000");
    });
    const selector = page.getByLabel("Token para fundo");
    await expect(selector).toHaveValue("");
    await expect(apply).toHaveCount(0);
    await app.locator("html").evaluate((root) => root.style.removeProperty("--other"));
    await expect(selector).toHaveValue("--brand-action");
    await expect(readings).toContainText("src/components/ui/Button.tsx:4");
    await expect(readings).toContainText("var(--brand-action)");
    expect(edits).toHaveLength(0);
    await apply.click();
    await expect(readings.getByText("Igual")).toBeVisible();
    await expect(page.getByText("Cor conferida no React.")).toBeVisible();
    expect(edits).toEqual([{ componentId: "repo-button-1", revision: "a", edits: [{ edit: 0, token: "--brand-action" }] }]);
    expect(await readFile(file, "utf8")).toContain("var(--brand-action)");
    // The preview, the chosen instance and the undo wait through the other Canvas pages.
    await app.locator("html").evaluate(() => history.pushState(null, "", "#loja"));
    const instance = page.getByLabel("Instância React");
    await instance.selectOption("0");
    for (const place of ["tokens", "canvas"]) {
      await openDesigner(page, place);
      await openDesigner(page, "links");
      await expect(instance).toHaveValue("0");
      expect(await app.locator("html").evaluate(() => location.hash)).toBe("#loja");
      await expect(button(page, "Desfazer")).toBeVisible();
    }
    await instance.selectOption("-1");
    await expect(readings.getByText("Igual")).toBeVisible();
    await button(page, "Desfazer").click();
    await expect(readings.getByText("Diferente")).toBeVisible();
    expect(await readFile(file, "utf8")).toEqual(source);
    await apply.click();
    await expect(page.getByRole("alert")).toContainText("O arquivo mudou");
    await expect(apply).toHaveCount(0);
    await button(page, "Reler sugestões").click();
    await expect(apply).toBeVisible();
    expect(await readFile(file, "utf8")).toEqual(source);
  });
});

async function withStyleProject(page, run) {
  await setupColorProject(page);
  await page.evaluate((plan) => {
    window.workbenchPreviewPlan = plan;
    const layer = window.projectDocuments.documents[0].pages[0].children[0];
    layer.cornerRadius = 12;
    layer.autoLayout = { mode: "HORIZONTAL", spacing: 8, paddingTop: 8, paddingRight: 16, paddingBottom: 8, paddingLeft: 16 };
    layer.children = [
      { ...layer, autoLayout: null, nodeType: "TEXT", name: "Label", id: "1:2", fills: [], text: {
        characters: "Comprar", fontFamily: "Arial", fontSize: 16, fontWeight: 400, lineHeight: 24, letterSpacing: 0,
      } },
      { ...layer, autoLayout: null, nodeType: "RECTANGLE", id: "1:3", name: "Icon", fills: [] },
    ];
    const edit = (property, before, kind, affects, numeric = true, slot = 0) => ({
      tag: "button", line: 5, channel: affects[0], property, before,
      metric: { kind, affects, numeric, slot, prefix: null, template: numeric ? '"var(--token)"' : "var(--token)" },
    });
    window.mockComponentStylePlan = {
      revision: "s1", filePath: "src/components/ui/Button.tsx", tokens: ["--brand-action", "--other"],
      metricTokens: { "--font-size-body": "fontSize", "--space-md": "spacing", "--space-sm": "spacing", "--radius-lg": "radius" },
      edits: [
        edit("fontSize", "14", "fontSize", ["fontSize"]),
        edit("padding", "10px", "spacing", ["paddingRight", "paddingLeft"], false, 1),
        edit("gap", "4", "spacing", ["rowGap", "columnGap"]),
        edit("borderRadius", "6", "radius", ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"]),
        { channel: "background", tag: "button", property: "background", before: "var(--action)", line: 4 },
      ],
    };
  }, samplePreviewPlan());
  await withReactPreview(page, sampleCatalog(), async (file) => {
    const source = await readFile(file, "utf8");
    const cases = [
      ["Tipografia", "tamanho da fonte", "--font-size-body", "fontSize: 14", 'fontSize: "var(--font-size-body)"'],
      ["Espaçamentos", "padding horizontal", "--space-md", "8px 10px", "8px var(--space-md)"],
      ["Espaçamentos", "distância horizontal", "--space-sm", "gap: 4", 'gap: "var(--space-sm)"'],
      ["Raio dos cantos", "raio", "--radius-lg", "borderRadius: 6", 'borderRadius: "var(--radius-lg)"'],
    ];
    const history = { previous: source, requests: [], undos: 0 };
    await page.exposeFunction("testStyleChange", async (input) => {
      history.requests.push(input);
      expect(input.componentId).toBe("repo-button-1");
      expect(input.revision).toBe("s1");
      history.previous = await readFile(file, "utf8");
      let next = history.previous;
      for (const { edit, token } of input.edits) {
        if (edit === 4) {
          expect(token).toBe("--brand-action");
          next = next.replace("var(--action)", "var(--brand-action)");
        } else {
          const [, , expected, before, after] = cases[edit];
          expect(token).toBe(expected);
          next = next.replace(before, after);
        }
      }
      await writeFile(file, next);
      return "undo-style";
    });
    await page.exposeFunction("testStyleUndo", async (id) => {
      expect(id).toBe("undo-style");
      history.undos++;
      await writeFile(file, history.previous);
    });
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    await button(page, "Iniciar prévia real").click();
    await button(page.getByRole("dialog"), "Confiar e iniciar").click();
    const panel = page.getByRole("region", { name: "Medidas do componente" });
    await expect(panel).toContainText("14px", { timeout: 12000 });
    const app = page.frameLocator('iframe[title="Prévia real do app: Button"]');
    await app.locator("html").evaluate((el) => {
      el.style.setProperty("--font-size-body", "1rem");
      el.style.setProperty("--space-md", "16px");
      el.style.setProperty("--space-sm", "0.5rem");
      el.style.setProperty("--radius-lg", "12px");
    });
    for (const [, label, token] of cases) {
      await expect(panel.getByLabel("Token para " + label)).toHaveValue(token);
    }
    await run({ app, panel, file, source, cases, history });
  });
}

test("compares live typography, spacing and radii and verifies each applied token in Vite", async ({ page }) => {
  await withStyleProject(page, async ({ app, panel, file, source, cases, history }) => {
    const icons = app.locator("button i");
    await icons.evaluateAll((items) => items.forEach((item) => item.hidden = true));
    await expect(panel.getByLabel("Token para distância horizontal")).toHaveCount(0);
    await expect(panel.getByRole("region", { name: "Espaçamentos" })).toContainText("Sem comparação");
    await icons.evaluateAll((items) => items.forEach((item) => item.hidden = false));
    await expect(panel.getByLabel("Token para distância horizontal")).toHaveValue("--space-sm");
    await panel.scrollIntoViewIfNeeded();
    expect(await readFile(file, "utf8")).toEqual(source);
    for (const [, label, , , after] of cases) {
      const apply = button(panel, "Aplicar token de " + label);
      await apply.click();
      await expect(apply).toHaveCount(0);
      await expect(page.getByText("Medida conferida no React.")).toBeVisible();
      expect(await readFile(file, "utf8")).toContain(after);
    }
    await expect(panel.getByText("Tudo igual")).toHaveCount(3);
    await button(page, "Desfazer").click();
    await expect(button(panel, "Aplicar token de raio")).toBeVisible();
    expect(await readFile(file, "utf8")).toBe(history.previous);
  });
});

test("reviews selected style changes and restores the whole batch in one undo", async ({ page }) => {
  await withStyleProject(page, async ({ app, file, source, cases, history }) => {
    const theme = app.locator("html");
    await theme.evaluate((el) => {
      el.style.setProperty("--brand-action", "#CC0000");
      el.style.setProperty("--other", "#CC0000");
    });
    const token = page.getByLabel("Token para fundo");
    await expect(token).toHaveValue("");
    const review = button(page, "Revisar lote");
    const dialog = page.getByRole("dialog", { name: /Revisar correções/ });
    await review.click();
    await expect(dialog.getByRole("checkbox")).toHaveCount(4);
    await expect(dialog).toContainText("Fundo");
    await button(dialog, "Cancelar").click();
    await token.selectOption("--brand-action");
    await review.click();
    await expect(dialog).toContainText("src/components/ui/Button.tsx");
    await expect(dialog).toContainText("var(--brand-action)");
    await expect(dialog).toContainText("var(--space-md)");
    await expect(dialog).toContainText("5 de 5 selecionadas");
    await button(dialog, "Limpar seleção").click();
    await expect(button(dialog, "Aplicar 0 correções")).toBeDisabled();
    await button(dialog, "Selecionar todas").click();
    await theme.evaluate((el) => el.style.setProperty("--space-md", "28px"));
    await expect(dialog.getByRole("alert")).toContainText("A prévia mudou");
    await expect(button(dialog, "Aplicar 5 correções")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(history.requests).toHaveLength(0);
    expect(await readFile(file, "utf8")).toEqual(source);
    await theme.evaluate((el) => {
      el.style.setProperty("--space-md", "16px");
      el.style.setProperty("--space-sm", "0.57142857em");
    });
    await expect(page.getByLabel("Token para padding horizontal")).toHaveValue("--space-md");
    await review.click();
    await expect(dialog.getByRole("alert")).toContainText("--space-sm");
    await expect(button(dialog, "Aplicar 5 correções")).toBeDisabled();
    await dialog.getByRole("checkbox", { name: "Distância horizontal" }).uncheck();
    await button(dialog, "Aplicar 4 correções").click();
    await expect(page.getByText("4 de 4 conferidas no React.")).toBeVisible();
    expect(history.requests).toHaveLength(1);
    expect(history.requests[0].edits.map(({ edit }) => edit)).toEqual([4, 0, 1, 3]);
    const applied = await readFile(file, "utf8");
    expect(applied).toContain("var(--brand-action)");
    expect(applied).toContain("gap: 4");
    for (const i of [0, 1, 3]) expect(applied).toContain(cases[i][4]);
    await button(page, "Desfazer tudo").click();
    await expect(page.getByLabel("Token para tamanho da fonte")).toHaveValue("--font-size-body");
    expect(history.undos).toBe(1);
    expect(await readFile(file, "utf8")).toEqual(source);
    await expect(button(page, "Desfazer tudo")).toHaveCount(0);
  });
});

test("audits saved links in one Vite page and applies and undoes a reviewed multi-file batch", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate((plan) => {
    window.workbenchPreviewPlan = plan;
    const { componentCatalog, codeConnect, documents } = window.projectDocuments;
    const entries = codeConnect.entries;
    const layers = documents[0].pages[0].children;
    const button = componentCatalog.localComponents.find((c) => c.name === "Button");
    componentCatalog.localComponents.push({ ...button, id: "repo-other", filePath: "Other.tsx", importPath: "@/Other" });
    entries[0].propMappings = [{ figmaProp: "variant", codeProp: "variant", propType: "enum", fixedValue: "primary" }];
    for (const [name, component, path] of [
      ["Button/Other", "Button", "@/Other"],
      ["Christmas", "ChristmasScene", "@/components/landing/ChristmasScene"],
      ["Lost layer", "Button", "@/Other"],
      ["Unknown", "Missing", "@/Missing"],
      ["Button/Secondary", "Button", "@/components/ui/Button"],
    ]) {
      entries.push({ ...entries[0], id: name, figmaNamePattern: name, componentName: component, importPath: path,
        propMappings: name === "Button/Secondary" ? [{ ...entries[0].propMappings[0], fixedValue: "secondary" }] : [] });
      if (name !== "Lost layer") layers.push({ ...layers[0], id: name, name });
    }
    const stylePlan = (filePath, before) => ({
      revision: filePath, filePath, tokens: ["--brand-action"], metricTokens: {},
      edits: [{ channel: "background", tag: "button", property: "background", before, line: 4 }],
    });
    window.mockLinkedPlans = {
      "repo-button-1": stylePlan(button.filePath, "var(--action)"),
      "repo-other": stylePlan("Other.tsx", "#ff0000"),
    };
  }, samplePreviewPlan());
  await withReactPreview(page, sampleCatalog(), async (first, second) => {
    const a = await readFile(first, "utf8");
    const b = await readFile(second, "utf8");
    const writes = [];
    await page.exposeFunction("testLinkedChanges", async (inputs) => {
      writes.push(inputs);
      await writeFile(first, a.replace("var(--action)", "var(--brand-action)"));
      await writeFile(second, b.replace("#ff0000", "var(--brand-action)"));
      return "multi-undo";
    });
    await page.exposeFunction("testStyleUndo", async (id) => {
      expect(id).toBe("multi-undo");
      await writeFile(first, a);
      await writeFile(second, b);
    });
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    const analyze = button(page, "Analisar todos (6)");
    const dialog = page.getByRole("dialog");
    await analyze.click();
    await expect(dialog).toContainText("Inicie a prévia real");
    await expect(dialog).toContainText("Camada não encontrada");
    await button(dialog, "Iniciar prévia real").click();
    await button(dialog, "Confiar e iniciar").click();
    await expect(page.getByRole("region", { name: "Cores medidas no React" })).toContainText("#6366F1", { timeout: 12000 });
    const html = page.frameLocator('iframe[title="Prévia real do app: Button"]').locator("html");
    await html.evaluate((el) => el.style.setProperty("--brand-action", "#CC0000"));
    await analyze.click();
    await expect(dialog).toContainText("Divergentes (3)");
    await expect(dialog).toContainText("Incompletos (3)");
    await expect(dialog).toContainText("Não montado nesta página");
    await expect(dialog).toContainText("TSX fora do catálogo");
    await expect(dialog.getByRole("region", { name: "Button/Other" })).toContainText("#FF0000");
    await expect(dialog.getByRole("region", { name: "Button/Primary" })).toContainText("#6366F1");
    await button(dialog, "Divergentes (3)").click();
    await expect(dialog.getByRole("region")).toHaveCount(3);
    await dialog.getByLabel("Filtrar relatório").fill("Other.tsx");
    await expect(dialog.getByRole("region")).toHaveCount(1);
    await dialog.getByLabel("Filtrar relatório").clear();
    const review = button(dialog, "Revisar lote completo (2)");
    await review.click();
    await expect(dialog).toContainText("2 de 2 selecionadas · 2 arquivos");
    await expect(dialog).toContainText("Button/Primary · Button/Secondary");
    await button(dialog, "Limpar seleção").click();
    await expect(button(dialog, "Aplicar 0 correções")).toBeDisabled();
    await button(dialog, "Selecionar todas").click();
    await button(dialog, "Voltar").click();
    expect(writes).toHaveLength(0);
    await review.click();
    await html.evaluate((el) => el.style.setProperty("--brand-action", "#FFFFFF"));
    await button(dialog, "Aplicar 2 correções").click();
    await expect(dialog.getByRole("alert")).toContainText("prévia mudou");
    expect(writes).toHaveLength(0);
    await html.evaluate((el) => el.style.setProperty("--brand-action", "#CC0000"));
    await button(dialog, "Analisar novamente").click();
    await review.click();
    await button(dialog, "Aplicar 2 correções").click();
    await expect(dialog).toContainText("Sem diferenças (3)", { timeout: 12000 });
    await expect(dialog).toContainText("2 de 2 correções confirmadas no React");
    expect(writes).toEqual([[
      { componentId: "repo-button-1", revision: "src/components/ui/Button.tsx", edits: [{ edit: 0, token: "--brand-action" }] },
      { componentId: "repo-other", revision: "Other.tsx", edits: [{ edit: 0, token: "--brand-action" }] },
    ]]);
    await button(dialog, "Desfazer tudo").click();
    await expect(dialog).toContainText("Divergentes (3)");
    expect(await readFile(first, "utf8")).toBe(a);
    expect(await readFile(second, "utf8")).toBe(b);
    await button(dialog, "Fechar relatório").click();
    await expect(dialog).toHaveCount(0);
    await html.evaluate(() => history.pushState(null, "", "/active-theme"));
    await page.getByRole("button", { name: /^Unknown/ }).click();
    await analyze.click();
    await expect(dialog).toContainText("Divergentes (3)");
    await expect(review).toBeVisible();
    expect(await page.frameLocator('iframe[title^="Prévia real do app:"]').locator("html")
      .evaluate(() => location.pathname)).toBe("/active-theme");
  });
});

test("measures unmounted exports and variants in isolated Vite frames with mapped props and the active theme", async ({ page }) => {
  await setupColorProject(page);
  const catalog = sampleCatalog();
  for (const name of ["Lazy", "WithProvider"]) {
    catalog.localComponents.push({
      id: "repo-" + name, name, filePath: "Lazy.tsx", importPath: "@/Lazy",
      exportType: name === "Lazy" ? "default" : "named", props: [], description: null, sourcePreview: "",
    });
  }
  await page.evaluate(({ catalog, plan }) => {
    window.workbenchPreviewPlan = plan;
    window.projectDocuments.componentCatalog = catalog;
    const { codeConnect, documents } = window.projectDocuments;
    const layers = documents[0].pages[0].children;
    const fixed = (codeProp, fixedValue, propType = "string") => ({ codeProp, fixedValue, figmaProp: codeProp, propType });
    codeConnect.entries[0].propMappings = [fixed("variant", "primary")];
    for (const name of ["Lazy", "WithProvider", "Button"]) {
      const item = catalog.localComponents.find((c) => c.name === name);
      const label = name === "Button" ? "Button/Ghost" : name;
      codeConnect.entries.push({ ...codeConnect.entries[0], id: label, figmaNamePattern: label, componentName: name,
        importPath: item.importPath, exportType: item.exportType,
        propMappings: name === "Lazy" ? [fixed("children", "Comprar"), fixed("count", "3", "number"),
          fixed("active", "false", "boolean"), { codeProp: "tone", figmaProp: "Tone", propType: "enum" }]
          : [fixed("variant", "ghost"), fixed("children", "Comprar")] });
      layers.push({ ...layers[0], id: label, name: label, variantProperties: { Tone: "sale" },
        ...(name === "Lazy" && { cornerRadius: 8 }) });
    }
    window.mockLinkedPlans = { "repo-Lazy": {
      revision: "r1", filePath: "Lazy.tsx", tokens: ["--brand-action"], metricTokens: {},
      edits: [{ channel: "background", tag: "button", property: "background", before: "var(--sale)", line: 7 }],
    } };
  }, { catalog, plan: samplePreviewPlan() });
  await withReactPreview(page, catalog, async (_, __, file) => {
    const before = await readFile(file, "utf8");
    await page.exposeFunction("testLinkedChanges", async (inputs) => {
      expect(inputs).toEqual([{ componentId: "repo-Lazy", revision: "r1", edits: [{ edit: 0, token: "--brand-action" }] }]);
      await writeFile(file, before.replace("var(--sale)", "var(--brand-action)"));
      return "lazy-undo";
    });
    await page.exposeFunction("testStyleUndo", async () => writeFile(file, before));
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    const dialog = page.getByRole("dialog");
    await button(page, "Iniciar prévia real").first().click();
    await button(dialog, "Confiar e iniciar").click();
    await expect(page.getByRole("region", { name: "Cores medidas no React" })).toContainText("#6366F1", { timeout: 12000 });
    const html = page.frameLocator('iframe[title="Prévia real do app: Button"]').locator("html");
    await html.evaluate((el) => {
      history.pushState(null, "", "/offers");
      document.head.appendChild(document.createElement("style")).textContent =
        '[data-theme="dark"] #root { --sale: #123456 } [data-theme="light"] #root { --sale: #654321 }';
      el.dataset.theme = "dark";
      el.style.setProperty("--brand-action", "#CC0000");
    });
    const analyze = button(page, "Analisar todos (4)");
    const frames = page.frameLocator('iframe[title="Prévia real do app: Button"]').locator("#__braid-inspector-host iframe");
    // Keep one React commit suspended independently of Vite's module cache.
    await html.evaluate(() => { window.holdLazyRender = true; });
    await analyze.click();
    await expect(frames.first()).toBeAttached();
    await expect(dialog.getByRole("status")).toContainText("Medindo vínculos no Vite");
    await button(dialog, "Fechar relatório").click();
    await expect(frames).toHaveCount(0);
    await html.evaluate(() => { window.holdLazyRender = false; });
    await analyze.click();
    const row = (name) => dialog.getByRole("region", { name, exact: true });
    await expect(row("Button/Primary")).toContainText("Na página", { timeout: 12000 });
    await expect(row("WithProvider")).toContainText("Falha ao renderizar");
    await expect(row("Button/Ghost")).toContainText("Isolado via Vite");
    await expect(row("Button/Ghost")).toContainText("#6366F1");
    await expect(row("Lazy")).toContainText("Isolado via Vite");
    await expect(row("Lazy")).toContainText("#123456");
    await expect(row("Lazy")).toContainText("17px");
    await html.evaluate((el) => el.dataset.theme = "light");
    await button(dialog, "Analisar novamente").click();
    await expect(row("Lazy")).toContainText("#654321");
    await button(dialog, "Revisar lote completo (1)").click();
    await dialog.getByRole("button", { name: /^Aplicar 1 corre/ }).click();
    await expect(dialog).toContainText("Correção confirmada no React", { timeout: 12000 });
    await button(dialog, "Desfazer tudo").click();
    await expect(row("Lazy")).toContainText("#654321");
    expect(await readFile(file, "utf8")).toBe(before);
    expect(await html.evaluate(() => [location.pathname, getComputedStyle(document.body).getPropertyValue("--isolated-only"),
      document.querySelector("#__braid-inspector-host").shadowRoot.querySelectorAll("iframe").length]))
      .toEqual(["/offers", "", 0]);
  });
});

test("configures ordered React providers and distinguishes inherited values and centered content from confirmed findings", async ({ page }) => {
  await setupColorProject(page);
  const catalog = sampleCatalog();
  for (const name of ["WithProvider", "ProjectProvider", "ThemeProvider"]) {
    catalog.localComponents.push({
      id: "repo-" + name, name, filePath: "Lazy.tsx", importPath: "@/Lazy",
      exportType: "named", props: [], description: null, sourcePreview: "",
    });
  }
  await page.evaluate(({ catalog, plan }) => {
    window.workbenchPreviewPlan = plan;
    const project = window.projectDocuments;
    project.componentCatalog = catalog;
    const { entries } = project.codeConnect;
    entries[0].propMappings = [{ figmaProp: "label", codeProp: "children", propType: "string", fixedValue: "Comprar" }];
    entries.push({ ...entries[0], id: "dependent", figmaNamePattern: "Offers", componentName: "WithProvider", importPath: "@/Lazy" });
    const layers = project.documents[0].pages[0].children;
    layers.push({ ...layers[0], id: "offers", name: "Offers",
      autoLayout: { mode: "HORIZONTAL", paddingTop: 10, paddingBottom: 10, paddingLeft: 0, paddingRight: 0 },
      children: [{ ...layers[0], nodeType: "TEXT", name: "Label", id: "label", fills: [], text: {
        characters: "Offers", fontSize: 14, fontWeight: 600, fontFamily: "Arial", lineHeight: 20,
      } }] });
  }, { catalog, plan: samplePreviewPlan() });
  await withReactPreview(page, catalog, async () => {
    await button(page, "Abrir projeto").click();
    await openDesigner(page, "links");
    const dialog = page.getByRole("dialog");
    await button(page, "Iniciar prévia real").click();
    await button(dialog, "Confiar e iniciar").click();
    await expect(page.getByRole("region", { name: "Cores medidas no React" })).toContainText("#6366F1", { timeout: 12000 });
    const html = page.frameLocator('iframe[title="Prévia real do app: Button"]').locator("html");
    await html.evaluate((el) => {
      el.style.font = "400 16px/24px Arial";
      document.querySelector("#secondary").style.background = "#00FF00";
    });
    await button(page, "Analisar todos (2)").click();
    const offers = dialog.getByRole("region", { name: "Offers" });
    const primary = dialog.getByRole("region", { name: "Button/Primary" });
    await expect(offers).toContainText("Falha ao renderizar");
    await expect(primary).toContainText("Instâncias com estilos diferentes");
    await expect(dialog).toContainText("Divergentes (0)");
    await button(dialog, "Contexto").click();
    await button(dialog, "Adicionar provider").click();
    await dialog.getByLabel("Provider 1", { exact: true }).selectOption({ label: "ProjectProvider · Lazy.tsx" });
    await dialog.getByLabel("Props do provider 1").fill("{");
    await button(dialog, "Salvar e analisar").click();
    await expect(dialog.getByRole("alert")).toContainText("JSON");
    await dialog.getByLabel("Props do provider 1").fill('{"initialEntries":["/shop"],"initialState":{"cart":[1,2]}}');
    await button(dialog, "Adicionar provider").click();
    await dialog.getByLabel("Provider 2", { exact: true }).selectOption({ label: "ThemeProvider · Lazy.tsx" });
    await dialog.getByLabel("Props do provider 2").fill('{"theme":"dark"}');
    await button(dialog, "Salvar e analisar").click();
    await expect(offers).toContainText("Confira a ordem");
    await button(dialog, "Contexto").click();
    await button(dialog, "Subir provider 2").click();
    await dialog.getByLabel("Isolar todos os vínculos").check();
    await button(dialog, "Salvar e analisar").click();
    await expect(primary).toContainText("Isolado via Vite");
    await expect(primary).toContainText("#6366F1");
    await expect(offers).toContainText("A conferir");
    await expect(offers).toContainText("5 medidas");
    await expect(offers).toContainText("Conteúdo centralizado");
    await expect(offers).toContainText("tipografia herdada");
    await expect(offers).not.toContainText("#111111");
    await expect(dialog).toContainText("Divergentes (1)");
    await expect(dialog).toContainText("Incompletos (1)");
    await button(dialog, "Contexto").click();
    await button(dialog, "Restaurar padrão").click();
    await button(dialog, "Cancelar").click();
    await expect(offers).toContainText("5 medidas");
    await button(offers, "Rever vínculo").click();
    await expect(dialog).toHaveCount(0);
    await openDeveloper(page, "files");
    await openDesigner(page, "links");
    await button(page, "Contexto das prévias (2)").click();
    await expect(dialog.getByLabel("Props do provider 1")).toHaveValue('{"theme":"dark"}');
    await button(dialog, "Restaurar padrão").click();
    await button(dialog, "Salvar e analisar").click();
    await expect(offers).toContainText("Falha ao renderizar");
    await button(primary, "Abrir TSX").click();
    await expect(page.getByRole("region", { name: "Arquivos do repositório" })).toBeVisible();
  });
});

async function openRegistries(page) {
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "components");
  await button(sections(page), "Registries").click();
}

const requests = (page) => page.evaluate(() => window.shadcnRequests);
const shadcnProject = (page) => page.evaluate(() => {
  window.projectDocuments = {
    detectedShadcn: { uiAlias: "@app/ui", registries: ["@studio"], base: "base", style: "base-nova" },
  };
  window.shadcnPages = () => ({ total: 2, items: [
    { id: "@studio/login-01", kind: "block", description: "A login form." },
    { id: "@studio/menu", kind: "ui", description: "" },
  ] });
});
const registry = (page, name) => page.getByRole("group", { name: "Registries do projeto" }).getByRole("button", { name, exact: true });
const searchOf = (source, query = "", kind = null, offset = 0) => ({ command: "search_shadcn_items", source, query, kind, offset });

test("shadcn shows the code, base and files of an item, then installs it keeping existing files", async ({ page }) => {
  await shadcnProject(page);
  await page.evaluate(() => {
    window.shadcnDetail = {
      description: "Entrada com e-mail.", bases: ["radix"], dependencies: ["radix-ui"], registryDependencies: ["button"],
      files: [{ path: "login-form.tsx", content: "export const LoginForm = 1;" }, { path: "login.css", content: ".login {}" }],
    };
  });
  await openRegistries(page);
  expect(await requests(page)).toEqual([]);
  await registry(page, "@studio").click();
  await page.getByLabel("Componente ou descrição").fill("login");
  await button(page, "Buscar").click();
  await page.getByRole("button", { name: /^login-01/ }).click();
  const item = page.getByRole("article", { name: "@studio/login-01" });
  await expect(item.locator("pre")).toHaveText("export const LoginForm = 1;");
  await item.getByLabel("Arquivo do item").selectOption("login.css");
  await expect(item.locator("pre")).toHaveText(".login {}");
  await expect(item).toContainText("radix-ui");
  await expect(item).toContainText("Este item usa Radix, e o projeto usa Base UI.");
  await expect(item.getByRole("region", { name: "Arquivos no projeto" })).toContainText("Já existesrc/components/ui/button.tsx");
  await expect(item).toContainText("Se forem mantidos, o item usa a versão do projeto");
  await button(item, "Revisar instalação").click();
  const review = page.getByRole("region", { name: "Revisão da instalação" });
  await expect(review.getByRole("listitem")).toHaveText(["Criarsrc/components/login-form.tsx", "Já existesrc/components/ui/button.tsx"]);
  await expect(review.getByRole("checkbox")).not.toBeChecked();
  await page.evaluate(() => { window.shadcnAddError = "O projeto mudou"; });
  await button(review, "Instalar no projeto").click();
  await expect(page.getByRole("alert")).toContainText("O projeto mudou");
  await page.evaluate(() => { window.shadcnAddError = ""; });
  await button(review, "Instalar no projeto").click();
  await expect(page.getByRole("status").filter({ hasText: "Instalação concluída" })).toContainText("Mantidos: 1");
  await expect(review).toHaveCount(0);
  // The item stays open and its files are read again.
  await expect(item).toBeVisible();
  const add = { command: "add_shadcn_items", items: ["@studio/login-01"], overwrite: false, revision: "r1" };
  const view = { command: "view_shadcn_item", id: "@studio/login-01" };
  const plan = { command: "plan_shadcn_add", items: ["@studio/login-01"] };
  await expect.poll(() => requests(page)).toEqual([
    searchOf("@studio"), searchOf("@studio", "login"), view, plan, plan, add, add, view, plan,
  ]);
});

test("shadcn reviews items of several registries together", async ({ page }) => {
  await shadcnProject(page);
  await page.evaluate(() => {
    window.shadcnPages = ({ source, offset }) => source
      ? { total: 1, items: [{ id: `${source}/card`, kind: "ui", description: "" }] }
      : { total: 2, failed: ["@studio"], next: offset ? null : 50, items: [{ id: offset ? "@shadcn/b" : "@shadcn/a", kind: "ui", description: "" }] };
  });
  await openRegistries(page);
  await registry(page, "Todos").click();
  await expect(page.getByRole("alert")).toContainText("Sem resposta de @studio");
  // What is typed after the search does not change the next page.
  await page.getByLabel("Componente ou descrição").fill("outra coisa");
  await button(page, "Carregar mais").click();
  await expect(page.getByText("2 de 2 itens")).toBeVisible();
  await page.getByLabel("Selecionar @shadcn/b").check();
  await registry(page, "@studio").click();
  await page.getByLabel("Selecionar @studio/card").check();
  await button(page, "Revisar seleção (2)").click();
  await expect(page.getByRole("region", { name: "Revisão da instalação" })).toBeVisible();
  await button(page, "Cancelar").click();
  await expect(page.getByLabel("Selecionar @studio/card")).toBeChecked();
  await page.getByLabel("Tipo de item").selectOption("block");
  await expect.poll(() => requests(page)).toEqual([
    searchOf(null), searchOf(null, "", null, 50), searchOf("@studio"),
    { command: "plan_shadcn_add", items: ["@shadcn/b", "@studio/card"] }, searchOf("@studio", "", "block"),
  ]);
});

test("shadcn ignores late answers and opens what it can of a broken item", async ({ page }) => {
  await shadcnProject(page);
  await page.evaluate(() => {
    window.shadcnPages = ({ source, query }) => ({ total: 1, items: [{ id: `${source}/${query || "first"}`, kind: "ui", description: "" }] });
    window.shadcnSearchDelay = ({ query }) => query === "slow" && new Promise((done) => { window.answerSlow = done; });
    window.shadcnPlanError = "O item grava em um caminho protegido";
  });
  await openRegistries(page);
  await registry(page, "@studio").click();
  await expect(page.getByLabel("Selecionar @studio/first")).toBeVisible();
  await page.getByLabel("Componente ou descrição").fill("slow");
  await button(page, "Buscar").click();
  await expect(page.getByText("Consultando @studio…")).toBeVisible();
  await registry(page, "@shadcn").click();
  await expect(page.getByLabel("Selecionar @shadcn/first")).toBeVisible();
  await page.evaluate(() => window.answerSlow());
  await expect(page.getByLabel(/^Selecionar/)).toHaveCount(1);
  await page.getByRole("button", { name: /^first/ }).click();
  const item = page.getByRole("article", { name: "@shadcn/first" });
  await expect(item.getByRole("region", { name: "Instruções do registry" })).toHaveCount(0);
  await expect(item).toContainText("O registry não publicou código para este item.");
  await expect(item).toContainText("BaseNão declarada");
  await expect(item).toContainText("Não foi possível simular a instalação. O item grava em um caminho protegido");
  await expect(item).not.toContainText("Este item usa");
});

test("shadcn recovers from an offline directory and lets a registry be seen before it is chosen", async ({ page }) => {
  await shadcnProject(page);
  await page.evaluate(() => { window.directoryOffline = true; });
  await openRegistries(page);
  await button(page, "Adicionar registry").click();
  await expect(page.getByRole("alert")).toContainText("Diretório indisponível");
  await page.evaluate(() => { window.directoryOffline = false; });
  await button(page, "Atualizar diretório").click();
  const community = page.getByRole("listitem", { name: "@community" });
  await expect(page.getByText(/seleção inicial do Braid no topo e os demais em ordem alfabética/)).toBeVisible();
  await expect(community).toContainText("Seleção inicial");
  await expect(community).toContainText("12 itens");
  await expect(page.getByRole("listitem", { name: "@offline" })).toContainText("Indisponível na última checagem");
  await page.getByLabel("Filtrar registries").fill("forms");
  await expect(page.getByText("1 de 2 registries")).toBeVisible();
  await button(community, "Ver itens").click();
  await button(page, "Usar no projeto").click();
  await expect(registry(page, "@community")).toBeVisible();
  await page.getByLabel("Componente ou descrição").fill("menu lateral");
  await button(page, "Pedir ao agente").click();
  await expect(page.getByRole("textbox", { name: "Pedido ao agente" })).toHaveValue(/@community.*menu lateral/);
  expect(await page.evaluate(() => window.prompts)).toEqual([]);
  const list = "list_shadcn_registries";
  expect(await requests(page)).toEqual([list, list, searchOf("@community"), { command: "use_shadcn_registry", name: "@community" }]);
});

test("shadcn keeps a long item inside the window and the typed names as they are", async ({ page }) => {
  await shadcnProject(page);
  await page.evaluate(() => {
    window.shadcnDetail = { files: [{ path: "menu.tsx", content: `const classes = "${"rounded-md ".repeat(200)}";` }] };
  });
  await openRegistries(page);
  await registry(page, "@studio").click();
  const literal = async (field) => {
    await expect(field).toHaveAttribute("autocorrect", "off");
    await expect(field).toHaveAttribute("autocapitalize", "none");
    await expect(field).toHaveAttribute("spellcheck", "false");
  };
  await literal(page.getByLabel("Componente ou descrição"));
  const list = page.getByRole("list", { name: "Itens encontrados" });
  const before = await list.boundingBox();
  await page.getByRole("button", { name: /^menu/ }).click();
  const code = page.getByRole("article", { name: "@studio/menu" }).locator("pre");
  await expect(code).toContainText("rounded-md");
  expect((await list.boundingBox()).width).toBe(before.width);
  const box = await code.boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
  await button(page, "Adicionar registry").click();
  await literal(page.getByLabel("Filtrar registries"));
  await page.getByText("Cadastrar outro endereço").click();
  await literal(page.getByLabel("Nome do registry"));
  await literal(page.getByLabel("Modelo de URL do registry"));
});

test("shadcn tells what is left to do by hand after an install", async ({ page }) => {
  await shadcnProject(page);
  await page.evaluate(() => {
    window.projectDocuments.detectedShadcn.tailwindCss = "src/styles/index.css";
    window.shadcnDetail = { docs: "Envolva o app com o TooltipProvider.\n<b>texto</b>" };
    // As in a second install: the first one left `macos.css`, and nobody imported it.
    window.shadcnPlanFiles = [
      { path: "src/app/macos.css", action: "skip" }, { path: "src/styles/extra.css", action: "create" },
      { path: "src/app/old.css", action: "overwrite" },
    ];
    window.shadcnUnimported = ["src/app/macos.css", "src/styles/extra.css"];
  });
  await openRegistries(page);
  await registry(page, "@studio").click();
  await page.getByRole("button", { name: /^menu/ }).click();
  const item = page.getByRole("article", { name: "@studio/menu" });
  await expect(item.getByRole("region", { name: "Instruções do registry" })).toContainText("<b>texto</b>");
  await expect(item).toContainText("acrescente em src/styles/index.css");
  await expect(item.getByText("@import \"")).toHaveText('@import "../app/macos.css";\n@import "./extra.css";');
  await button(item, "Revisar instalação").click();
  await button(page, "Instalar no projeto").click();
  await expect(page.getByRole("status").filter({ hasText: "Instalação concluída" })).toContainText('Falta acrescentar @import "../app/macos.css"; @import "./extra.css"; em src/styles/index.css.');
});

test("shadcn removes a registry only after a confirmation and explains a refusal", async ({ page }) => {
  await shadcnProject(page);
  await openRegistries(page);
  await registry(page, "@shadcn").click();
  await expect(button(page, "Remover")).toHaveCount(0);
  await registry(page, "@studio").click();
  await page.getByLabel("Selecionar @studio/menu").check();
  await button(page, "Remover").click();
  await button(page, "Cancelar").click();
  await button(page, "Remover").click();
  await page.evaluate(() => { window.shadcnConfigError = "Essa origem tem configuração própria"; });
  await button(page, "Remover registry").click();
  await expect(page.getByRole("alert")).toContainText("configuração própria");
  await expect(registry(page, "@studio")).toBeVisible();
  await page.evaluate(() => { window.shadcnConfigError = ""; });
  await button(page, "Remover registry").click();
  await expect(registry(page, "@studio")).toHaveCount(0);
  await expect(registry(page, "Todos")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Itens selecionados" })).toHaveCount(0);
  expect((await requests(page)).filter(({ command }) => command === "remove_shadcn_registry")).toHaveLength(2);
});

test("shadcn reflects external configuration changes automatically and keeps project origins separate", async ({ page }) => {
  await shadcnProject(page);
  await openRegistries(page);
  await button(page, "Configuração").click();
  await expect(page.getByText(/@app\/ui · base-nova/)).toBeVisible();
  await expect(button(page, "Atualizar projeto")).toHaveCount(0);
  await page.evaluate(() => window.emitCatalogUpdate({
    detectedShadcn: { uiAlias: "@app/ui", registries: ["@studio"], base: "radix", style: "radix-nova" },
  }));
  await expect(page.getByText(/@app\/ui · radix-nova/)).toBeVisible();
  await button(page, "Adicionar registry").click();
  await page.getByText("Cadastrar outro endereço").click();
  await page.getByLabel("Nome do registry").fill("@equipe");
  await page.getByLabel("Modelo de URL").fill("https://example.org/r/{name}.json");
  await button(page, "Salvar em components.json").click();
  await expect(page.getByRole("heading", { name: "@equipe" })).toBeVisible();
  await expect(registry(page, "@equipe")).toBeVisible();
  expect(await requests(page)).toEqual([
    "list_shadcn_registries", "add_shadcn_registry", searchOf("@equipe"),
  ]);
});

test("shadcn initializes a project and builds the registry that it publishes", async ({ page }) => {
  await page.evaluate(() => {
    window.shadcnProject.registry = {
      name: "studio", homepage: null, items: [{ name: "menu", kind: "ui" }], problems: ["Falta homepage"], built: false,
    };
  });
  await openRegistries(page);
  const own = page.getByRole("region", { name: "Registry deste projeto" });
  await expect(own.getByText("Falta homepage")).toBeVisible();
  await expect(button(own, "Gerar arquivos")).toBeDisabled();
  await expect(button(page, "Buscar")).toHaveCount(0);
  await page.evaluate(() => { window.shadcnProject.registry.problems = []; });
  await button(page, "Inicializar").click();
  await button(page, "Configuração").click();
  await expect(page.getByText(/@\/components\/ui · radix-nova/)).toBeVisible();
  await button(own, "Gerar arquivos").click();
  await expect(own.getByText(/Arquivos em public\/r/)).toBeVisible();
  expect(await requests(page)).toEqual([{ command: "init_shadcn_project" }, "build_shadcn_registry"]);
});

test("shadcn asks for the install consent of a project that has none, and sends what was shown", async ({ page }) => {
  await page.evaluate(() => { window.pendingInstall = { command: "pnpm add", revision: "i1" }; });
  await openRegistries(page);
  await expect(page.getByText(/A CLI usa pnpm add neste projeto/)).toBeVisible();
  await button(page, "Confiar e inicializar").click();
  await registry(page, "@shadcn").click();
  await expect(page.getByText("Nenhum item encontrado em @shadcn.")).toBeVisible();
  await page.evaluate(() => { window.shadcnPages = () => ({ total: 1, items: [{ id: "@shadcn/login-01", kind: "block", description: "" }] }); });
  await button(page, "Buscar").click();
  await page.getByLabel("Selecionar @shadcn/login-01").check();
  await button(page, "Revisar seleção (1)").click();
  const review = page.getByRole("region", { name: "Revisão da instalação" });
  await expect(review.getByText(/A CLI usa pnpm add neste projeto/)).toBeVisible();
  await button(review, "Confiar e instalar").click();
  await expect(review).toHaveCount(0);
  const sent = (await requests(page)).filter((request) => /init|add_shadcn/.test(request.command));
  expect(sent).toEqual([
    { command: "init_shadcn_project", confirmedInstall: "i1" },
    { command: "add_shadcn_items", items: ["@shadcn/login-01"], overwrite: false, revision: "r1", confirmedInstall: "i1" },
  ]);
});

test("only shadcn profiles have registries, even before the project is configured for them", async ({ page }) => {
  const open = async (spec) => {
    await page.evaluate((spec) => {
      window.projectDocuments = {
        detectedShadcn: null,
        activeDesignSystemId: "minha-marca",
        designSystems: [{
          id: "minha-marca", name: "Minha marca", brandColor: "#007AFF", spec,
          packageScope: "@/components/ui", primitives: "base-ui", styling: "tailwind", isBuiltin: false,
          description: "", promptGuidelines: "", registryUrl: null, utilsImport: null, framework: "react",
          codeConnect: { version: "1.0", framework: "react", styling: "tailwind", entries: [] },
          referenceTokens: [], catalogComponents: [],
        }],
      };
    }, spec);
    await button(page, "Abrir projeto").click();
    await openDeveloper(page, "components");
    await expect(button(page, "Composições")).toBeVisible();
  };
  await open("npm-package");
  await expect(button(page, "Registries")).toHaveCount(0);
  await expect(button(sections(page), "No projeto")).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await open("shadcn-registry");
  await expect(button(page, "Registries")).toBeVisible();
});

test("follows a code change while the preview is isolated", async ({ page }) => {
  const catalog = await setupSelectProject(page);
  await withReactPreview(page, catalog, async (_button, _other, _lazy, selectPath) => {
    await startPreview(page);
    const trigger = isolatedDocument(page, "Select").getByRole("button");
    const readings = page.getByRole("region", { name: "Cores medidas no React" });
    await expect(readings).toContainText("#123456", { timeout: 12000 });
    const original = await readFile(selectPath, "utf8");
    await writeFile(selectPath, original.replace("#123456", "#654321"));
    await expect(trigger).toHaveCSS("background-color", "rgb(101, 67, 33)", { timeout: 12000 });
    await expect(readings).toContainText("#654321");
    await writeFile(selectPath, original);
    await expect(trigger).toHaveCSS("background-color", "rgb(18, 52, 86)", { timeout: 12000 });
    await expect(readings).toContainText("#123456");
  });
});

test("keeps clicks away from the app under the isolated preview, which the person can leave", async ({ page }) => {
  const catalog = await setupSelectProject(page);
  await withReactPreview(page, catalog, async () => {
    await startPreview(page);
    const app = page.frameLocator('iframe[title="Prévia real do app: Select"]');
    await expect(isolatedDocument(page, "Select").getByRole("button")).toBeAttached({ timeout: 12000 });
    const hitOverAppButton = () => app.getByRole("button", { name: "Other module" }).evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return document.elementFromPoint(left + width / 2, top + height / 2)?.id;
    });
    await expect.poll(hitOverAppButton).toBe("__braid-inspector-host");

    await button(page, "Na página").click();
    await expect(app.locator("#__braid-inspector-host iframe")).toHaveCount(0);
    await expect(page.getByText(/não está montado/)).toBeVisible();
    await expect.poll(hitOverAppButton).not.toBe("__braid-inspector-host");

    await button(page, "Focar").click();
    await expect(page.getByText("Isolado via Vite")).toBeVisible();
  });
});

for (const { title, variant, mounted } of [
  { title: "reads an unwritten prop as the default that the link declares",
    variant: { defaultValue: "secondary" }, mounted: true },
  { title: "does not take an unwritten prop for a value that is not the declared default",
    variant: { defaultValue: "secondary", fixedValue: "default" }, mounted: false },
]) {
  test(title, async ({ page }) => {
    await setupColorProject(page);
    await page.evaluate(({ plan, variant }) => {
      window.workbenchPreviewPlan = plan;
      window.projectDocuments.codeConnect.entries[0].propMappings = [
        { figmaProp: "label", codeProp: "children", propType: "string", defaultValue: "Continuar" },
        { figmaProp: "variant", codeProp: "variant", propType: "enum", ...variant },
      ];
    }, { plan: samplePreviewPlan(), variant });
    await withReactPreview(page, sampleCatalog(), async () => {
      await startPreview(page);
      const app = page.frameLocator('iframe[title="Prévia real do app: Button"]');
      await expect(app.getByRole("button", { name: "Other module" })).toBeAttached({ timeout: 12000 });
      await app.locator("html").evaluate(() => window.renderDefaultButton());
      await expect(page.getByLabel("Instância React").locator("option:checked"))
        .toHaveText(mounted ? "Auto · 1/1" : "Auto · isolado", { timeout: 12000 });
    });
  });
}

test("gives an isolated vertical separator the height of the Figma layer", async ({ page }) => {
  await setupColorProject(page);
  const catalog = sampleCatalog();
  catalog.localComponents.push({ id: "repo-Separator", name: "Separator", filePath: "Separator.tsx",
    importPath: "@/Separator", exportType: "named", description: null, sourcePreview: "",
    props: [{ name: "orientation", propType: '"horizontal" | "vertical"', options: ["horizontal", "vertical"], required: false }] });
  await page.evaluate(({ catalog, plan }) => {
    window.workbenchPreviewPlan = plan;
    const project = window.projectDocuments;
    project.componentCatalog = catalog;
    Object.assign(project.documents[0].pages[0].children[0], { name: "Separator", width: 1, height: 48,
      variantProperties: { orientation: "vertical" } });
    Object.assign(project.codeConnect.entries[0], { figmaNamePattern: "Separator", componentName: "Separator",
      importPath: "@/Separator",
      propMappings: [{ figmaProp: "orientation", codeProp: "orientation", propType: "enum", defaultValue: "horizontal" }] });
  }, { catalog, plan: samplePreviewPlan() });
  await withReactPreview(page, catalog, async () => {
    await startPreview(page);
    const line = isolatedDocument(page, "Separator").getByRole("separator");
    await expect(line).toBeAttached({ timeout: 12000 });
    await expect.poll(() => line.evaluate((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height]))
      .toEqual([1, 48]);
  });
});

test("reads the state a control is drawn in when the code leaves checked out", async ({ page }) => {
  await setupColorProject(page);
  const catalog = sampleCatalog();
  catalog.localComponents.push({ id: "repo-Checkbox", name: "Checkbox", filePath: "Checkbox.tsx",
    importPath: "@/Checkbox", exportType: "named", props: [], description: null, sourcePreview: "" });
  await page.evaluate(({ catalog, plan }) => {
    window.workbenchPreviewPlan = plan;
    const project = window.projectDocuments;
    project.componentCatalog = catalog;
    project.documents[0].pages[0].children[0].variantProperties = { checked: "false" };
    Object.assign(project.codeConnect.entries[0], { componentName: "Checkbox", importPath: "@/Checkbox",
      propMappings: [{ figmaProp: "checked", codeProp: "checked", propType: "boolean", defaultValue: "false" }] });
  }, { catalog, plan: samplePreviewPlan() });
  await withReactPreview(page, catalog, async () => {
    await startPreview(page);
    const app = page.frameLocator('iframe[title="Prévia real do app: Checkbox"]');
    const chosen = page.getByLabel("Instância React").locator("option:checked");
    await expect(page.getByText("Isolado via Vite")).toBeVisible({ timeout: 12000 });
    // As `<Checkbox defaultChecked />`: there is no `checked` prop, yet the control is on.
    await app.locator("html").evaluate(() => window.renderCheckbox(true));
    await expect(chosen).toHaveText("Auto · isolado");
    await app.locator("html").evaluate(() => window.renderCheckbox(false));
    await expect(chosen).toHaveText("Auto · 1/1");
  });
});

test("shows ambiguous exports, missing props, native scales and SVG contracts", async ({ page }) => {
  await page.evaluate(() => {
    window.mockGrounding = {
      components: [{
        name: "Button", match: { importPath: "@/button" }, matchedProps: ["Size"],
        unmatchedProps: ["State"], ambiguousWith: [{ importPath: "@/other" }], staleOverride: true,
      }],
      tokens: [{ name: "spacing/4", status: "framework-builtin", target: "p-4 / gap-4", ambiguousWith: [], ambiguousFrom: [] }],
      icons: [{ name: "search", matches: [{ source: "search.svg", color: "currentColor", import: "url" }] }],
    };
  });
  await button(page, "Abrir projeto").click();
  await openDesigner(page, "links");
  await button(page, "Sugerir vínculos").click();
  await expect(page.getByText("Props ausentes · State")).toBeVisible();
  await expect(page.getByText("Verifique também · @/other")).toBeVisible();
  await expect(page.getByText(/vínculo salvo aponta/)).toBeVisible();
  await page.getByText("Escalas e tokens (1)").click();
  await expect(page.getByText(/Nativo do Tailwind/)).toBeVisible();
  await page.getByText("Ícones (1)").click();
  await expect(page.getByText(/img não herda/)).toBeVisible();
});

test("react_theme_preview_is_transient", async ({ page }) => {
  await setupColorProject(page);
  const catalog = sampleCatalog();
  catalog.localComponents.push({ id: "repo-provider", name: "ThemeProvider", filePath: "Lazy.tsx",
    importPath: "@/Lazy", exportType: "named", props: [], description: null, sourcePreview: "" });
  await page.evaluate(({ catalog, plan }) => {
    window.workbenchPreviewPlan = plan;
    window.projectDocuments.componentCatalog = catalog;
    localStorage.setItem('braid.previewContext.["/projects/Loja","shadcn"]', JSON.stringify({
      isolated: false, providers: [{ key: '["Lazy.tsx","ThemeProvider","named"]', props: '{"theme":"dark"}' }],
    }));
  }, { catalog, plan: samplePreviewPlan() });
  await withReactPreview(page, catalog, async (file) => {
    await startPreview(page);
    const original = await readFile(file, "utf8");
    const shared = page.frameLocator('iframe[title="Prévia real do app: Button"]');
    const primary = shared.locator("#primary");
    await expect(primary).toHaveCSS("background-color", "rgb(99, 102, 241)", { timeout: 12000 });
    await primary.evaluate(() => {
      history.pushState(null, "", "#loja");
      document.documentElement.classList.add("dark");
    });
    await openDesigner(page, "canvas");
    await button(page, "Tema shadcn").first().click();
    const modal = page.getByRole("dialog", { name: "Tema shadcn/ui" });
    await expect(button(modal, "Canvas")).toHaveAttribute("aria-pressed", "true", { timeout: 2500 });
    await expect(modal.locator("iframe")).toHaveCount(0);
    await button(modal, "Claro").click();
    await button(modal, "Verde").click();
    const react = button(modal, "React do projeto");
    await react.click();
    const host = modal.frameLocator("iframe");
    const isolated = host.locator("#__braid-inspector-host iframe").last().contentFrame();
    const real = isolated.locator("button");
    await expect(real).toHaveCSS("background-color", "rgb(22, 163, 74)", { timeout: 12000 });
    await expect(modal.locator("iframe")).toBeVisible();
    await expect(modal.getByRole("group", { name: "Amostra do Canvas" })).toHaveCount(0);
    await expect(real).toHaveCSS("height", "43px");
    await expect(real).toHaveCSS("border-radius", "8px");
    await expect(isolated.getByText("Outside the component")).toBeAttached();
    await expect(host.locator("#primary")).toHaveCSS("background-color", "rgb(99, 102, 241)");
    await expect(react).toBeFocused();
    await button(modal, "Escuro").click();
    await expect(real).toHaveCSS("background-color", "rgb(34, 197, 94)");
    await expect(isolated.locator("html")).toHaveClass(/dark/);
    await button(modal, "Atual").click();
    await expect(real).toHaveCSS("background-color", "rgb(250, 250, 250)");
    await button(modal, "Proposta").click();
    await button(modal, "Azul").click();
    await expect(real).toHaveCSS("background-color", "rgb(59, 130, 246)");
    expect(await readFile(file, "utf8")).toBe(original);
    await writeFile(file, original.replace("height: 43", "height: 47"));
    await expect(real).toHaveCSS("height", "47px", { timeout: 12000 });
    await expect(real).toHaveCSS("background-color", "rgb(59, 130, 246)");
    await expect(button(modal, "Azul")).toBeFocused();
    await page.keyboard.press("Escape");
    await button(modal, "Descartar ajustes").click();
    await expect(modal).toHaveCount(0);
    await openDesigner(page, "links");
    await expect(primary).toHaveCSS("background-color", "rgb(99, 102, 241)");
    expect(await primary.evaluate(() => [location.hash, document.documentElement.className])).toEqual(["#loja", "dark"]);
    expect(await page.evaluate(() => window.workbenchPreviewRequests.map((r) => r.command))).toEqual(["start_workbench_preview"]);
    expect(await page.evaluate(() => window.applyShadcnThemeRequests ?? [])).toEqual([]);
    expect(await readFile(file, "utf8")).toBe(original.replace("height: 43", "height: 47"));
  }, { themeButton: true });
});

test("theme preview checks the manifest and keeps Canvas available on missing exports", async ({ page }) => {
  await setupColorProject(page);
  const catalog = sampleCatalog();
  await page.evaluate((plan) => { window.workbenchPreviewPlan = plan; }, samplePreviewPlan());
  await withReactPreview(page, catalog, async () => {
    await button(page, "Abrir projeto").click();
    await button(page, "Tema shadcn").first().click();
    const modal = page.getByRole("dialog", { name: "Tema shadcn/ui" });
    await button(modal, "React do projeto").click({ timeout: 2500 });
    await modal.getByLabel("Componente do projeto").selectOption("repo-textlayer-3");
    await button(modal, "Iniciar prévia real").click();
    // A slow Vite startup can surface the same warning as a missing export.
    await page.evaluate(() => {
      window.addEventListener("message", ({ data }) => {
        if (data?.type === "braid:inspector-state" && data.componentId === "repo-textlayer-3" && data.themeRevision && data.issue) {
          window.themePreviewIssue = data.issue;
        }
      });
    });
    await button(page.getByRole("dialog", { name: /Iniciar prévia real/ }), "Confiar e iniciar").click();
    await expect.poll(() => page.evaluate(() => window.themePreviewIssue), { timeout: 12000 }).toBe("load");
    await expect(modal).toContainText("Prévia React indisponível");
    await expect(modal.getByLabel("Componente do projeto")).toBeFocused();
    await expect(modal.getByRole("group", { name: "Amostra do Canvas" })).toBeVisible();
    await modal.getByLabel("Componente do projeto").selectOption("repo-button-1");
    await expect(modal.frameLocator("iframe").locator("#__braid-inspector-host iframe").last()
      .contentFrame().locator("button")).toHaveCSS("height", "43px", { timeout: 12000 });
    await page.evaluate(() => window.emitWorkspaceUpdate({ targetRepoPath: "/projects/Outro" }));
    await expect(modal).toHaveCount(0);
    await expect(page.locator("iframe")).toHaveCount(0);
  }, { themeButton: true });
});

async function openThemeReact(page) {
  await button(page, "Abrir projeto").click();
  await button(page, "Tema shadcn").first().click();
  const modal = page.getByRole("dialog", { name: "Tema shadcn/ui" });
  await button(modal, "React do projeto").click();
  await button(modal, "Iniciar prévia real").click();
  await button(page.getByRole("dialog", { name: /Iniciar prévia real/ }), "Confiar e iniciar").click();
  const frame = modal.locator("iframe");
  const doc = frame.contentFrame().locator("#__braid-inspector-host iframe").last().contentFrame();
  await expect(frame).toBeVisible({ timeout: 12000 });
  return { modal, frame, doc };
}

for (const change of ["reindexed", "renamed"]) {
  test(`theme preview reads the refreshed manifest after an export is ${change}`, async ({ page }) => {
    await setupColorProject(page);
    const source = sampleCatalog().localComponents.find((item) => item.name === "Button");
    const catalog = { localComponents: [source, { ...source, name: "Badge", id: "repo-badge", filePath: "Badge.tsx" }] };
    await page.evaluate(({ plan, catalog }) => {
      window.workbenchPreviewPlan = plan;
      window.projectDocuments.componentCatalog = catalog;
    }, { plan: samplePreviewPlan(), catalog });
    await withReactPreview(page, catalog, async (_, other, _lazy, _select, updateManifest) => {
      const badge = join(dirname(other), "Badge.tsx");
      await writeFile(badge, 'import React from "react"; export function Badge() { return <span>Etiqueta</span>; }');
      await updateManifest(catalog.localComponents);
      const { modal, frame, doc } = await openThemeReact(page);
      const picker = modal.getByLabel("Componente do projeto");
      await expect(doc.locator("button")).toHaveText("Continuar");
      const app = await frame.elementHandle();
      const next = structuredClone(catalog);
      if (change === "reindexed") {
        await writeFile(join(dirname(other), "Card.tsx"), 'import React from "react"; export function Card() { return <article />; }');
        next.localComponents[0].id = "repo-button-2";
        next.localComponents.push({ ...source, name: "Card", id: "repo-card", filePath: "Card.tsx" });
      } else {
        next.localComponents[1].name = "Label";
        await writeFile(badge,
          'import React from "react"; export function Label() { return <label>Nova etiqueta</label>; }');
      }
      // Workbench refreshes its external manifest before the state request resolves.
      const gate = await holdAnswer(page, "workbench_preview_state");
      await page.evaluate((componentCatalog) => window.emitCatalogUpdate({ componentCatalog }), next);
      await gate.held();
      await updateManifest(next.localComponents);
      await gate.release();
      if (change === "reindexed") {
        await expect(picker).toHaveValue("repo-button-2");
        await expect(doc.locator("button")).toHaveText("Continuar");
      } else {
        await picker.selectOption("repo-badge");
        await expect(doc.locator("label")).toHaveText("Nova etiqueta");
      }
      await expect(frame).toBeVisible();
      expect(await app.evaluate((el) => el.isConnected)).toBe(true);
    }, { themeButton: true });
  });
}

test("the real theme preview shows the outline and shadow outside the button", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate((plan) => { window.workbenchPreviewPlan = plan; }, samplePreviewPlan());
  await withReactPreview(page, sampleCatalog(), async () => {
    const { modal, frame, doc } = await openThemeReact(page);
    await button(modal, "Claro").click();
    await button(modal, "Verde").click();
    await modal.getByRole("tab", { name: "Avançado" }).click();
    await modal.getByText("Tipografia e efeitos", { exact: true }).click();
    await modal.getByLabel("Sombras", { exact: true }).selectOption("3");
    await expect(doc.locator("button")).toHaveCSS("box-shadow", /6px 18px/);
    await expect(frame).toBeVisible();
    const stage = frame.locator("..");
    const { height } = await stage.boundingBox();
    // The unscaled TSX button is 43 px tall. Read its outer ring and the blur below that.
    const edges = async () => readPixels(page, (await stage.screenshot()).toString("base64"), [
      [0.5, 0.5 + 23 / height], [0.5, 0.5 + 29 / height],
    ]);
    const [outline, shadow] = await edges();
    expect(outline).toBe("22,163,74");
    expect(shadow).not.toBe("255,255,255");
    await modal.getByLabel("Sombras", { exact: true }).selectOption("0");
    await expect(doc.locator("button")).toHaveCSS("box-shadow", "none");
    await expect(frame).toBeVisible();
    expect(await edges()).toEqual([outline, "255,255,255"]);
  }, { themeButton: true });
});

const toolkitRequests = (page) => page.evaluate(() => window.toolkitRequests);

/** **Explorar** of a project that follows the default. */
async function openExplorer(page, listings = []) {
  await page.evaluate((found) => {
    window.projectToolkit.connected = [["shadcn", "shadcn"]];
    window.marketplaceListings = found;
  }, listings);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "components");
  await button(sections(page), "Plugins").click();
  await expect(page.getByRole("switch", { name: "Braid", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.marketplaceRefreshes ?? [])).toEqual([]);
  await button(page, "Explorar").click();
}

async function install(page, name) {
  await button(page, `Instalar ${name}`).click();
  await button(page.getByRole("dialog", { name: `Instalar ${name}` }), "Instalar").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

const sentPackages = (page) => page.evaluate(async () =>
  (await window.__TAURI_INTERNALS__.invoke("get_agent_delivery", {})).sent.map(({ kind, name }) => `${kind} ${name}`));

test("opening a project reads the Braid switch without scanning the repository twice", async ({ page }) => {
  await page.evaluate(() => {
    window.projectToolkit.braid = false;
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.setupReads = [];
    tauri.invoke = (command, ...rest) => {
      if (["get_agent_setup", "get_braid_switch"].includes(command)) window.setupReads.push(command);
      return invoke(command, ...rest);
    };
  });
  await button(page, "Abrir projeto").click();
  await expect(viewSelect(page)).toHaveValue("canvas");
  await expect.poll(() => page.evaluate(() => window.setupReads)).toEqual(["get_braid_switch"]);
});

test("the limit of custom sources explains how to make room before preview", async ({ page }) => {
  await page.evaluate(() => {
    for (let i = 0; i < 8; i++) {
      const id = "team/tools-" + i;
      window.marketplace.sources.push({ id, name: id, custom: true, enabled: false });
    }
  });
  await openExplorer(page);
  await page.getByText(/^Gerenciar fontes/).click();
  await expect(page.getByText("Limite de 8 fontes adicionadas. Remova uma fonte para adicionar outra.")).toBeVisible();
  await expect(button(page, "Adicionar fonte")).toHaveCount(0);
  await button(page, "Remover team/tools-0").click();
  await button(page, "Remover fonte").click();
  await button(page, "Adicionar fonte").click();
  await expect(page.getByLabel("Repositório público do GitHub")).toBeFocused();
});

test("Explorar filters and installs skills and MCP servers after a review", async ({ page }) => {
  await openExplorer(page);
  const market = page.getByRole("region", { name: "Explorar" });
  const search = market.getByLabel("Buscar em Explorar");
  await search.fill("guidelines");
  await expect(market.getByRole("article")).toHaveCount(1);
  await button(market, "Instalar Skill web-design-guidelines").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Os arquivos do repositório não mudam.");
  await expect(button(dialog, "Auditoria de web-design-guidelines")).toBeVisible();
  await button(dialog, "Cancelar").click();
  await expect(button(market, "Instalar Skill web-design-guidelines")).toBeFocused();
  expect(await toolkitRequests(page)).toEqual([]);
  // A refusal keeps the review open.
  await page.evaluate(() => { window.toolkitFailure = "Invalid input: Não foi possível baixar a skill."; });
  await button(market, "Instalar Skill web-design-guidelines").click();
  await button(dialog, "Instalar").click();
  await expect(dialog.getByRole("alert")).toHaveText("Não foi possível baixar a skill.");
  await page.evaluate(() => { window.toolkitFailure = null; });
  await button(dialog, "Instalar").click();
  await expect(market.getByText("No projeto", { exact: true })).toHaveCount(2);
  await market.getByLabel("Filtrar por tipo").selectOption("MCPs");
  await expect(market.getByText(/Nenhum recurso encontrado/)).toBeVisible();
  await search.fill("outro-mcp");
  await button(market, "Instalar MCP outro-mcp").click();
  await expect(dialog).toContainText("npx --yes outro-mcp@1.0.0");
  await expect(dialog).toContainText("As consultas saem deste computador.");
  await button(dialog, "Instalar").click();
  await search.fill("");
  await market.getByLabel("Filtrar por tipo").selectOption("No projeto");
  await expect(market.getByRole("article")).toHaveCount(2);
  expect((await toolkitRequests(page)).at(-1)).toEqual({
    command: "approve_marketplace_item", id: "outro-mcp", source: "modelcontextprotocol/servers", version: "1.0.0", package: "outro-mcp@1.0.0", scope: { kind: "project" },
  });
  expect(await sentPackages(page)).toEqual(expect.arrayContaining(["skill web-design-guidelines", "mcp outro-mcp", "mcp shadcn"]));
});

test("sources discover new resources, keep their choice and never take what is in the project", async ({ page }) => {
  await openExplorer(page, [
    { source: "anthropics/skills", id: "frontend-design", docs: "https://example.org/docs", version: "a".repeat(40), summary: "Contraste" },
    { source: "modelcontextprotocol/servers", server: true, id: "memory", package: "@modelcontextprotocol/server-memory@2.2.4", version: "2.2.4", summary: "Memória" },
    { source: "unknown/source", id: "unknown", summary: "Não permitido" },
  ]);
  const market = page.getByRole("region", { name: "Explorar" });
  const source = page.getByLabel("Anthropic", { exact: true });
  await expect(market.getByRole("article")).toHaveCount(5);
  // The sources stay closed until the person wants them.
  await expect(source).toBeHidden();
  const manage = page.getByText(/^Gerenciar fontes/);
  await manage.click();
  await source.uncheck();
  await expect(market.getByRole("article")).toHaveCount(4);
  await expect(source).toBeFocused();
  await button(page, "Instalados").click();
  await button(page, "Explorar").click();
  await manage.click();
  await expect(source).not.toBeChecked();
  await source.check();
  await market.getByLabel("Filtrar por fonte").selectOption("anthropics/skills");
  await expect(market.getByRole("article")).toHaveCount(1);
  await install(page, "Skill frontend-design");
  await source.uncheck();
  await expect(market.getByRole("article", { name: "Skill frontend-design" })).toContainText("No projeto");
  await install(page, "MCP memory");
  await page.evaluate(() => { window.marketplaceOffline = true; });
  await button(market, "Atualizar online").click();
  await expect(market.getByRole("status")).toContainText("nem todas as fontes foram lidas");
  await expect(market.getByRole("list", { name: "Fontes com problema" }).getByRole("listitem")).toHaveText([/^shadcn\/ui, .*Model Context Protocol: Offline$/]);
  await expect(market.getByRole("article", { name: "MCP memory" })).toContainText("No projeto");
  expect(await sentPackages(page)).toEqual(expect.arrayContaining(["skill frontend-design", "mcp memory"]));
});

test("plugins of a source are listed apart from the skills, and only a compatible one can be installed", async ({ page }) => {
  const source = "team/plugins";
  await page.evaluate((id) => {
    window.marketplace.sources.push({ id, name: "Plugins da equipe", enabled: true, custom: false });
  }, source);
  const plugin = { source, version: null, docs: "https://github.com/team/plugins", blocked: null };
  await openExplorer(page, [
    { ...plugin, name: "outra-skill", version: "1.2.0", summary: "<img src=x onerror=alert(1)> **Revisa**" },
    { ...plugin, name: "xcode", summary: "Compila", blocked: "Executa um comando para ser lido" },
  ]);
  const market = page.getByRole("region", { name: "Explorar" });
  await expect(market.getByRole("status")).toHaveText("5 de 5 recursos");
  await market.getByLabel("Filtrar por tipo").selectOption("Plugins");
  await expect(market.getByRole("article")).toHaveCount(2);
  const row = (name) => market.getByRole("article", { name: `Plugin ${name}`, exact: true });
  await expect(row("outra-skill")).toContainText("Plugin · team/plugins · versão 1.2.0");
  await expect(row("outra-skill")).toContainText("<img src=x onerror=alert(1)> **Revisa**");
  await expect(row("xcode")).toContainText("Não compatível com o Braid: Executa um comando para ser lido.");
  await expect(market.getByRole("button", { name: /Instalar/ })).toHaveText(["Instalar"]);
  await expect(button(row("outra-skill"), "Instalar Plugin outra-skill")).toBeVisible();
  await market.getByLabel("Filtrar por tipo").selectOption("Todos");
  // The skill with the same name is another thing.
  await install(page, "Skill outra-skill");
  await expect(row("outra-skill")).not.toContainText("No projeto");
  await market.getByLabel("Buscar em Explorar").fill("equipe");
  await expect(market.getByRole("article")).toHaveCount(2);
  await page.getByText(/^Gerenciar fontes/).click();
  await page.getByLabel("Plugins da equipe").uncheck();
  await expect(market.getByText(/Nenhum recurso encontrado/)).toBeVisible();
});

test("hundreds of plugins can be searched, and more rows come with the keyboard", async ({ page }) => {
  const source = "anthropics/skills";
  const plugin = (name, more) => ({ source, name, version: null, summary: "", docs: "https://github.com/anthropics/skills", blocked: null, ...more });
  await openExplorer(page, [
    plugin("a-blocked", { blocked: "Distribuído pelo npm" }),
    plugin("zeta-review", { summary: "Revisão de código" }),
    ...Array.from({ length: 300 }, (_, index) => plugin(`plugin-${index}`, { summary: index === 7 ? "Combina com review" : "" })),
  ]);
  const market = page.getByRole("region", { name: "Explorar" });
  const rows = market.getByRole("article");
  const status = market.getByRole("status");
  await expect(status).toHaveText("305 de 305 recursos · mostrando 40");
  await expect(rows).toHaveCount(40);
  await button(market, "Mostrar mais 40").focus();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(80);
  // The keyboard and the screen reader go on from the first new one.
  await expect(rows.nth(40)).toBeFocused();
  const search = market.getByLabel("Buscar em Explorar");
  await search.fill("plugin");
  await expect(rows).toHaveCount(40);
  // Without accents, and the one that has it in the name comes first.
  await search.fill("REVISAO");
  await expect(rows).toHaveCount(1);
  await search.fill("review");
  await expect(rows.first()).toHaveAccessibleName("Plugin zeta-review");
  await expect(rows).toHaveCount(2);
  await search.fill("nada-disso");
  await expect(market.getByText(/Nenhum recurso encontrado/)).toBeVisible();
  await search.fill("");
  await market.getByLabel("Filtrar por tipo").selectOption("Plugins");
  await expect(status).toHaveText("302 de 305 recursos · mostrando 40");
  while (await button(market, /^Mostrar mais/).count()) await button(market, /^Mostrar mais/).click();
  await expect(rows).toHaveCount(302);
  await expect(rows.last()).toHaveAccessibleName("Plugin a-blocked");
  await expect(status).toHaveText("302 de 305 recursos");
});

test("each source that failed says why, and so does a new one that was read in part", async ({ page }) => {
  await openExplorer(page, [{ source: "team/tools", id: "layout", docs: "https://example.org/docs", version: "a".repeat(40), summary: "Layout" }]);
  const market = page.getByRole("region", { name: "Explorar" });
  const failed = market.getByRole("list", { name: "Fontes com problema" }).getByRole("listitem");
  await expect(failed).toHaveCount(0);
  const [limit, plugins] = ["O GitHub recusou a consulta. Tente de novo em 12 minutos.", "Os plugins não foram lidos. O arquivo tem um erro."];
  await page.evaluate(([limit, plugins]) => {
    window.unavailableSources = [
      { source: "anthropics/skills", reason: limit }, { source: "vercel-labs/agent-skills", reason: limit },
      { source: "modelcontextprotocol/servers", reason: plugins },
    ];
  }, [limit, plugins]);
  await button(market, "Atualizar online").click();
  // The same reason is said once.
  await expect(failed).toHaveCount(2);
  await expect(failed.first()).toContainText("Anthropic");
  await expect(failed.first()).toContainText(limit);
  await expect(failed.last()).toContainText(plugins);
  await expect(market.getByRole("article")).toHaveCount(3);
  await page.evaluate((problem) => {
    window.unavailableSources = [];
    window.previewProblem = problem;
  }, plugins);
  await button(market, "Atualizar online").click();
  await expect(market.getByRole("status")).toHaveText("3 de 3 recursos");
  await expect(failed).toHaveCount(0);
  await page.getByText(/^Gerenciar fontes/).click();
  await button(page, "Adicionar fonte").click();
  await page.getByLabel("Repositório público do GitHub").fill("team/tools");
  await button(page, "Verificar fonte").click();
  await expect(page.getByText(`Só uma parte da fonte foi lida. ${plugins}`)).toBeVisible();
  await button(page, "Confiar e adicionar").click();
  await expect(failed).toHaveText([new RegExp(`^.*: ${plugins}$`)]);
});

test("a source of the person is previewed before it is trusted, and can be removed", async ({ page }) => {
  await openExplorer(page, [
    { source: "team/tools", id: "layout", docs: "https://example.org/docs", version: "a".repeat(40), summary: "Layout" },
    { source: "team/tools", id: "tools-mcp", server: true, package: "@team/tools-mcp@1.2.3", version: "1.2.3", summary: "Tools" },
    { source: "team/tools", id: "outra-skill", docs: "https://example.org/docs", version: "b".repeat(40), summary: "Outra" },
    { source: "team/tools", name: "review", docs: "https://example.org/docs", version: null, summary: "Revisão", blocked: null },
    { source: "team/tools", name: "from-npm", docs: "https://example.org/docs", version: null, summary: "", blocked: "Distribuído pelo npm" },
  ]);
  const market = page.getByRole("region", { name: "Explorar" });
  await expect(market.getByRole("status")).toHaveText("3 de 3 recursos");
  await install(page, "Skill outra-skill");
  await page.getByText(/^Gerenciar fontes/).click();
  const add = button(page, "Adicionar fonte");
  const address = page.getByLabel("Repositório público do GitHub");
  const check = button(page, "Verificar fonte");
  const trust = button(page, "Confiar e adicionar");
  const remove = button(page, "Remover team/tools");
  await add.click();
  await expect(address).toBeFocused();
  await address.fill("invalid");
  await check.click();
  await expect(page.getByRole("alert")).toContainText("recursos compatíveis");
  await address.fill("https://github.com/Team/Tools");
  await check.click();
  await expect(page.getByText("Skill · layout")).toBeVisible();
  await expect(page.getByText("MCP · @team/tools-mcp@1.2.3")).toBeVisible();
  await expect(page.getByText("Plugin · review")).toBeVisible();
  await expect(page.getByText("from-npm")).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await address.fill("team/tools");
  await expect(trust).toHaveCount(0);
  await check.click();
  await trust.click();
  await expect(remove).toBeVisible();
  await expect(market.getByRole("article")).toHaveCount(5);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  // A name means one thing in a project.
  await expect(market.getByRole("article", { name: "Skill outra-skill" })).toContainText("O projeto já tem uma skill com este nome, de outra fonte.");
  await expect(button(market, "Instalar Skill outra-skill")).toHaveCount(0);
  await add.click();
  await address.fill("team/tools");
  await check.click();
  await expect(page.getByRole("alert")).toContainText("já está cadastrada");
  await button(page, "Cancelar").click();
  await install(page, "MCP tools-mcp");
  await remove.click();
  await button(page, "Remover fonte").click();
  await expect(remove).toHaveCount(0);
  await expect(market.getByRole("article", { name: "Skill layout" })).toHaveCount(0);
  await expect(market.getByRole("article", { name: "MCP tools-mcp" })).toContainText("No projeto");
  expect(await sentPackages(page)).toContain("mcp tools-mcp");
});

function libraryTree(children) {
  return { exportKey: JSON.stringify(["Portal.tsx", "Portal", "named"]), props: {}, children: [children] };
}

async function withPortal(page, run) {
  await button(page, "Abrir projeto").click();
  const catalog = sampleCatalog();
  await withReactPreview(page, catalog, async (_, other, _lazy, _select, updateManifest) => {
    await writeFile(join(dirname(other), "Portal.tsx"), `
      import React from "react";
      import { createPortal } from "react-dom";
      export function Portal({ children }) {
        const [open, setOpen] = React.useState(false);
        return <><button onClick={() => setOpen(true)}>{children}</button>
          {open && createPortal(<div role="dialog"><input autoFocus /></div>, document.body)}</>;
      }
    `);
    await updateManifest([{ id: "repo-portal", name: "Portal", filePath: "Portal.tsx", exportType: "named", props: [] }]);
    await run();
  }, { library: true });
}

test("library preview opens a portal and releases focus", async ({ page }) => {
  await withPortal(page, async () => {
    const frame = await mountLibrary(page, libraryTree("Abrir"));
    await frame.getByRole("button", { name: "Abrir" }).click({ timeout: 12000 });
    const dialog = frame.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("textbox")).toBeFocused();
    await page.evaluate(() => window.renderLibrary(null));
    await expect(dialog).toHaveCount(0);
  });
});

test("library preview drops stale renders", async ({ page }) => {
  await withPortal(page, async () => {
    const earlier = await mountLibrary(page, libraryTree("Anterior"), "1", "tile");
    await expect(earlier.locator("button")).toBeVisible({ timeout: 12000 });
    const frame = await mountLibrary(page, libraryTree("Atual"), "2", "tile");
    const preview = frame.locator("button");
    await expect(preview).toHaveText("Atual");
    // The button can render inside a hidden frame before the host accepts the result.
    const tile = page.getByTitle("Miniatura do componente", { exact: true });
    await expect(tile).toBeVisible();
    await expect(preview).toBeVisible();
    await expect(frame.locator("body")).toHaveAttribute("inert", "");

    // The message comes from the active document, so only the revision distinguishes it.
    async function deliver(revision) {
      await page.evaluate(async ({ revision, exportKey }) => {
        const source = document.querySelector('iframe[title="Miniatura do componente"]').contentWindow;
        window.dispatchEvent(new MessageEvent("message", {
          source, origin: new URL(window.workbenchPreviewBaseUrl).origin,
          data: { type: "braid:library-result", revision, exportKey, token: window.workbenchPreviewToken, issue: "load" },
        }));
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, { revision, exportKey: libraryTree("Atual").exportKey });
    }
    await deliver("1");
    await expect(tile).toBeVisible();
    await expect(preview).toHaveText("Atual");
    await deliver("2");
    await expect(page.getByText("Confira o módulo e suas dependências.")).toBeVisible();
  });
});

test("library preview refreshes when the app root and nested theme change without a source update", async ({ page }) => {
  await withPortal(page, async () => {
    const frame = await mountLibrary(page, libraryTree("Tema"));
    const host = page.frameLocator('iframe[title="Contexto da biblioteca"]');
    await expect(frame.locator("button")).toBeVisible({ timeout: 12000 });
    await host.locator("#root").evaluate(el => el.dataset.theme = "dark");
    await expect(frame.locator("#root")).toHaveAttribute("data-theme", "dark");
    await host.locator("#root main section").evaluate(el => el.classList.add("contrast"));
    await expect(frame.locator("section.contrast button")).toHaveText("Tema");
  });
});

test("library registry stays offline until refresh", async ({ page }) => {
  await shadcnProject(page);
  await page.evaluate(() => {
    window.shadcnPages = ({ source }) => ({ items: [
      { id: source + "/calendar", kind: "ui", description: "Calendário da equipe." },
      { id: source + "/demo", kind: "block", description: "" },
    ] });
  });
  await button(page, "Abrir projeto").click();
  await explore(page);
  const region = explorer(page);
  await region.getByRole("searchbox").fill("calendar");
  const searchCalls = await requests(page);
  expect(searchCalls).toHaveLength(0);
  const refresh = button(region, "Atualizar registries");
  await expect(refresh).toBeVisible();
  await refresh.click();
  const calendar = region.getByRole("button", { name: /^Calendar @studio Disponível/ });
  await expect(calendar).toBeInViewport();
  expect(await region.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await requests(page)).toEqual([searchOf("@shadcn"), searchOf("@studio")]);
  await calendar.click();
  await expect(region.getByText("Calendário da equipe.")).toBeVisible();
  await button(region, "Voltar à galeria").click();
  await page.evaluate(() => { window.shadcnPages = ({ source }) => ({ failed: [source] }); });
  await refresh.click();
  await expect(region.getByRole("alert")).toContainText("@studio");
  await expect(calendar).toBeVisible();
  await region.getByRole("searchbox").clear();
  await expect(region.getByRole("button", { name: /^Demo / })).toHaveCount(0);
});

test("library registry cancels in-flight pages and keeps local browsing without configuration", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    window.projectDocuments.detectedShadcn = { uiAlias: "@/ui", registries: ["@studio"], base: "base" };
    window.shadcnPages = () => ({ items: [{ id: "calendar", kind: "ui", description: "" }] });
  });
  await button(page, "Abrir projeto").click();
  await explore(page);
  const region = explorer(page);
  const gate = await holdAnswer(page, "search_shadcn_items");
  await button(region, "Atualizar registries").click();
  await gate.held();
  await button(region, "Cancelar").click();
  await gate.release();
  expect(await requests(page)).toEqual([searchOf("@shadcn")]);
  await expect(region.getByRole("button", { name: /^Calendar / })).toHaveCount(0);
  await page.evaluate(() => window.emitCatalogUpdate({ detectedShadcn: null }));
  await expect(button(region, "Atualizar registries")).toHaveCount(0);
  await expect(region).toContainText("configure o shadcn na aba Registries");
  await galleryCard(page, "Button").click();
  await expect(region.getByRole("heading")).toHaveText("Button");
});

async function openInstall(page, slug = "bundle") {
  await shadcnProject(page);
  await page.evaluate(slug => {
    window.shadcnPages = ({ source }) => ({ items: [{ id: source + "/" + slug, kind: "ui", description: "" }] });
    const local = (name, file = slug) => ({ id: "repo-" + name, name, filePath: "src/components/ui/" + file + ".tsx",
      exportType: "named", importPath: "@/components/ui/" + file, props: [], sourcePreview: "" });
    const choices = ["DatePicker", "Calendar"].map(name => {
      const root = local(name);
      return { key: JSON.stringify([root.filePath, name, "named"]), root, parts: [], visible: true, reason: "" };
    });
    window.previewOffer = { choices };
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    window.appliedUpdates = [];
    ipc.invoke = async (command, args, ...rest) => {
      const result = await invoke(command, args, ...rest);
      if (command === "plan_shadcn_add" && slug !== "button") {
        result.files = [{ path: choices[0].root.filePath, action: "create" }];
      }
      if (command === "add_shadcn_items") {
        result.workspace.componentCatalog.localComponents = slug === "button" ? [local("Button")] : choices.map(c => c.root);
        if (slug !== "button") result.created = [choices[0].root.filePath];
        Object.assign(result, window.installFailure);
        window.installResult = result;
      }
      if (command === "library_state" && window.installResult && !window.swapping) {
        window.appliedUpdates.push(command);
        if (slug !== "button" && !window.installFailure) result.installs = Object.fromEntries(choices.map(c => [c.key, "@studio/" + slug]));
      }
      return result;
    };
  }, slug);
  await button(page, "Abrir projeto").click();
  await explore(page);
  const region = explorer(page);
  await button(region, "Atualizar registries").click();
  await region.getByRole("button", { name: /^Disponíveis/ }).click();
  await region.getByRole("button", { name: /@studio Disponível/ }).click();
  return region;
}

test("library install keeps a conflicting local button", async ({ page }) => {
  const region = await openInstall(page, "button");
  await button(region, "Instalar").click();
  await expect(region.getByRole("checkbox")).not.toBeChecked();
  await button(region, "Instalar no projeto").click();
  await expect(region.getByText(/Mantidos: 1/)).toBeVisible();
  const result = await page.evaluate(() => window.installResult);
  expect(result.kept).toContain("src/components/ui/button.tsx");
  expect(await page.evaluate(() => window.previewCalls ?? [])).toHaveLength(0);
  await expect(region.getByText("Disponível", { exact: true })).toBeVisible();
});

test("library install selects the chosen export", async ({ page }) => {
  const region = await openInstall(page);
  await button(region, "Testar componente").click();
  await region.getByRole("combobox").selectOption({ index: 2 });
  await button(region, "Autorizar prévia").click();
  await expect(region.getByLabel("Prévia externa")).toBeVisible();
  await button(region, "Instalar").click();
  await expect(region.getByLabel("Prévia externa")).toHaveCount(0);
  await button(region, "Instalar no projeto").click();
  const heading = region.getByRole("heading", { level: 1 });
  const installedBadge = region.getByText("Instalado", { exact: true });
  await expect(heading).toHaveText("Calendar");
  await expect(installedBadge).toBeVisible();
  await expect(button(region, "Instalar")).toHaveCount(0);
  await button(region, "Revisar instalação").click();
  await expect(region.getByRole("region", { name: "Revisão da instalação" })).toContainText("@studio/bundle");
  await button(region, "Cancelar").click();
  await expect(heading).toHaveText("Calendar");
  expect(await page.evaluate(() => window.previewCalls.at(-1).command)).toBe("stop_registry_preview");
  await button(region, "Voltar à galeria").click();
  await expect(region.getByRole("button", { name: /^Disponíveis/ })).toHaveAttribute("aria-pressed", "true");
  await button(region, "Ver instalados").click();
  await expect(region.getByRole("button", { name: /@studio Instalado/ })).toHaveCount(2);
  expect((await requests(page)).filter(r => r.command === "search_shadcn_items")).toHaveLength(2);
});

test("library install ignores another profile", async ({ page }) => {
  const region = await openInstall(page);
  const gate = await holdAnswer(page, "add_shadcn_items");
  await button(region, "Instalar").click();
  await button(region, "Instalar no projeto").click();
  await gate.held();
  await page.evaluate(() => {
    window.swapping = true;
    window.emitWorkspaceUpdate({ activeDesignSystemId: "shadcn-base-ui" });
  });
  await expect(region.getByRole("searchbox")).toBeVisible();
  await page.evaluate(() => { window.swapping = false; });
  await gate.release();
  const appliedUpdates = await page.evaluate(() => window.appliedUpdates);
  expect(appliedUpdates).toHaveLength(0);
  await expect(region.getByRole("button", { name: /^Calendar / })).toHaveCount(0);
});

test("library install declines packages then chooses between installed roots without preview", async ({ page }) => {
  const region = await openInstall(page);
  await page.evaluate(() => { window.pendingInstall = { command: "pnpm add", revision: "i1" }; });
  await button(region, "Instalar").click();
  await expect(button(region, "Confiar e instalar")).toBeVisible();
  await button(region, "Cancelar").click();
  expect((await requests(page)).some(r => r.command === "add_shadcn_items")).toBe(false);
  await button(region, "Instalar").click();
  await button(region, "Confiar e instalar").click();
  await region.getByRole("button", { name: /^DatePicker/ }).click();
  await expect(region.getByRole("heading", { level: 1 })).toHaveText("DatePicker");
  expect(await page.evaluate(() => window.previewCalls ?? [])).toHaveLength(0);
});

test("library install reports incomplete changes without claiming ownership or retrying", async ({ page }) => {
  const region = await openInstall(page);
  await page.evaluate(() => {
    window.previewError = "O item exige uma dependência fora do conjunto verificado.";
    window.installFailure = { partial: true, warning: "Instalação não confirmada." };
  });
  await button(region, "Testar componente").click();
  await expect(region.getByRole("alert")).toContainText("dependência");
  await button(region, "Instalar").click();
  await button(region, "Instalar no projeto").click();
  await expect(region.getByRole("alert")).toContainText("Instalação não confirmada");
  await expect(region.getByText("Disponível", { exact: true })).toBeVisible();
  await button(region, "Voltar à galeria").click();
  await region.getByRole("button", { name: /^Locais/ }).click();
  await expect(region.getByRole("button", { name: /^DatePicker / })).toBeVisible();
  expect((await requests(page)).filter(r => r.command === "add_shadcn_items")).toHaveLength(1);
});

test("shadcn applies a delayed install after navigating to configuration", async ({ page }) => {
  await shadcnProject(page);
  await openRegistries(page);
  await registry(page, "@studio").click();
  await page.getByLabel("Selecionar @studio/menu").check();
  await button(page, "Revisar seleção (1)").click();
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (command, ...rest) => {
      const result = await invoke(command, ...rest);
      if (command === "add_shadcn_items") {
        result.warning = "Arquivos aplicados. Não foi possível registrar as origens.";
        result.workspace.componentCatalog.localComponents = [{
          id: "repo-Menu", name: "Menu", filePath: "src/components/ui/menu.tsx",
          exportType: "named", importPath: "@/components/ui/menu", props: [], sourcePreview: "",
        }];
      }
      return result;
    };
  });
  const gate = await holdAnswer(page, "add_shadcn_items");
  await button(page, "Instalar no projeto").click();
  await gate.held();
  await button(page, "Configuração").click();
  await expect(page.getByRole("region", { name: "Revisão da instalação" })).toHaveCount(0);
  await gate.release();
  await expect(page.getByText(/Arquivos aplicados/)).toBeVisible();
  await expect(button(page, "Configuração")).toHaveAttribute("aria-pressed", "true");
  await button(sections(page), "No projeto").click();
  await expect(explorer(page).getByRole("button", { name: /^Menu Projeto Local/ })).toBeVisible();
});

test("shadcn refreshes library ownership after switching tabs during a delayed overwrite with identical keys", async ({ page }) => {
  await shadcnProject(page);
  await page.evaluate(() => {
    const component = {
      id: "repo-Button", name: "Button", filePath: "src/components/ui/button.tsx",
      exportType: "named", importPath: "@/components/ui/button", props: [], sourcePreview: "",
    };
    window.projectDocuments.componentCatalog = { localComponents: [component], libraries: { declared: [], byFile: {} } };
    window.shadcnPages = () => ({ total: 1, items: [{ id: "@studio/button", kind: "ui", description: "" }] });
    window.owner = "@shadcn/button";
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (command, ...rest) => {
      const result = await invoke(command, ...rest);
      if (command === "library_state") {
        result.installs[JSON.stringify([component.filePath, component.name, component.exportType])] = window.owner;
      }
      return result;
    };
  });
  await openRegistries(page);
  await registry(page, "@studio").click();
  await page.getByLabel("Selecionar @studio/button").check();
  await button(page, "Revisar seleção (1)").click();
  await page.getByLabel(/Substituir os arquivos/).check();
  const gate = await holdAnswer(page, "add_shadcn_items");
  await button(page, "Instalar no projeto").click();
  await gate.held();
  await button(sections(page), "No projeto").click();
  const old = explorer(page).getByRole("button", { name: /^Button @shadcn Instalado/ });
  await expect(old).toBeVisible();
  await page.evaluate(() => { window.owner = "@studio/button"; });
  await gate.release();
  await expect(explorer(page).getByRole("button", { name: /^Button @studio Instalado/ })).toBeVisible();
  await expect(old).toHaveCount(0);
  expect((await requests(page)).filter(r => r.command === "search_shadcn_items")).toHaveLength(1);
});

test("library journey discovers previews and installs without duplicates", async ({ page }) => {
  const catalog = sampleCatalog();
  const calendar = { ...catalog.localComponents[1], id: "repo-calendar", name: "Calendar",
    filePath: "src/controls/calendar.tsx", importPath: "~/controls/calendar", props: [], sourcePreview: "" };
  await withReactPreview(page, catalog, async (_, other, _lazy, _select, updateManifest) => {
    const project = dirname(other);
    const file = join(project, calendar.filePath);
    await writeFile(join(project, "index.css"), ":root { --radius: 13px }");
    await writeFile(join(project, "package-lock.json"), '{"lockfileVersion":3}');
    const beforePreview = await projectFiles(project);
    // Only the reviewed IPC action can materialize the fixture. The Workbench reads this TSX from disk.
    await page.exposeFunction("installCalendar", async () => {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'export function Calendar() { return <strong>Calendário do disco</strong>; }');
      await updateManifest([...catalog.localComponents, calendar]);
    });
    await page.evaluate(({ catalog, calendar, plan }) => {
      window.projectDocuments = {
        componentCatalog: catalog, detectedShadcn: { uiAlias: "~/controls", registries: [], base: "radix" },
      };
      window.workbenchPreviewPlan = plan;
      const key = JSON.stringify([calendar.filePath, calendar.name, calendar.exportType]);
      window.previewOffer = { choices: [{ key, root: calendar, parts: [], visible: true, reason: "" }] };
      window.shadcnPages = () => ({ items: [{ id: "@shadcn/calendar", kind: "ui", description: "" }] });
      const ipc = window.__TAURI_INTERNALS__;
      const invoke = ipc.invoke;
      let installed = false;
      ipc.invoke = async (command, ...args) => {
        const result = await invoke(command, ...args);
        if (command === "plan_shadcn_add") result.files = [{ path: calendar.filePath, action: "create" }];
        if (command === "add_shadcn_items") {
          await window.installCalendar();
          installed = true;
          result.workspace.componentCatalog.localComponents.push(calendar);
          result.created = [calendar.filePath];
        }
        if (command === "library_state" && installed) result.installs[key] = "@shadcn/calendar";
        return result;
      };
    }, { catalog, calendar, plan: samplePreviewPlan() });
    await button(page, "Abrir projeto").click();
    await explore(page);
    const region = explorer(page);
    const calendarCards = region.getByRole("button", { name: /^Calendar / });
    await region.getByRole("searchbox").fill("calendar");
    await expect(region.getByText("Nenhum componente encontrado.")).toBeVisible();
    await button(region, "Atualizar registries").click();
    await calendarCards.press("Enter");
    await button(region, "Testar componente").click();
    await button(region, "Autorizar prévia").click();
    await expect(region.getByLabel("Prévia externa")).toBeVisible();
    const generation = () => page.evaluate(() => window.previewCalls.findLast(call => call.tree)?.generation);
    await expect.poll(generation).toBe(0);
    await button(region, "Restaurar valores").click();
    await expect.poll(generation).toBe(1);
    await button(region, "Encerrar prévia").click();
    await button(region, "Testar componente").click();
    await button(region, "Autorizar prévia").click();
    await button(region, "Encerrar prévia").waitFor();
    await button(region, "Instalar").click();
    await expect(region.getByRole("region", { name: "Revisão da instalação" })).toContainText(calendar.filePath);
    const calls = await page.evaluate(() => window.previewCalls.filter(c => /^(start|stop)_/.test(c.command)));
    expect(calls.map(c => c.command)).toEqual(["start_registry_preview", "stop_registry_preview",
      "start_registry_preview", "stop_registry_preview"]);
    expect(calls[1].id).toBe(calls[0].id);
    expect(calls[3].id).toBe(calls[2].id);
    expect(calls[2].id).not.toBe(calls[0].id);
    const afterPreview = await projectFiles(project);
    expect(afterPreview).toEqual(beforePreview);
    await button(region, "Instalar no projeto").click();
    await expect(region.getByRole("heading", { level: 1 })).toHaveText("Calendar");
    await expect(region.getByText("Instalado", { exact: true })).toBeVisible();
    await button(region, "Ver JSX").click();
    await expect(region.getByRole("tabpanel")).toContainText('from "~/controls/calendar"');
    await button(region, "Iniciar prévia").click();
    await button(page.getByRole("dialog"), "Confiar e iniciar").click();
    const detail = region.frameLocator('iframe[title="Prévia do componente"]');
    await expect(detail.getByText("Calendário do disco")).toBeVisible({ timeout: 12000 });
    await writeFile(file, 'export function Calendar() { return <strong>Alterado no TSX</strong>; }');
    await expect(detail.getByText("Alterado no TSX")).toBeVisible({ timeout: 12000 });
    await button(region, "Parar prévia").click();
    await button(region, "Voltar à galeria").click();
    await expect(calendarCards).toHaveCount(1);
    await expect(calendarCards).toHaveAccessibleName("Calendar @shadcn Instalado");
    expect((await requests(page)).map(c => c.command)).toEqual(["search_shadcn_items", "plan_shadcn_add", "add_shadcn_items"]);
  }, { library: true });
});

test("library preview reports component failures with a valid provider neutrally", async ({ page }) => {
  await button(page, "Abrir projeto").click();
  const catalog = sampleCatalog();
  for (const name of ["Lazy", "ThemeProvider"]) catalog.localComponents.push({
    id: "repo-" + name, name, filePath: "Lazy.tsx", exportType: name === "Lazy" ? "default" : "named", props: [],
  });
  await withReactPreview(page, catalog, async () => {
    const key = JSON.stringify(["Lazy.tsx", "ThemeProvider", "named"]);
    const tree = { exportKey: JSON.stringify(["Lazy.tsx", "Lazy", "default"]), props: {}, children: [] };
    await mountLibrary(page, tree, "1", "detail", {
      providers: [{ key, componentId: "repo-ThemeProvider", props: { theme: "dark" } }],
    });
    await expect(page.getByText(/Não foi possível montar o componente/)).toBeVisible({ timeout: 8000 });
  }, { library: true });
});

test("library detail shows the actual fields of a standalone Avatar", async ({ page }) => {
  const catalog = sampleCatalog();
  catalog.localComponents.push({ ...catalog.localComponents[1], id: "repo-avatar", name: "Avatar",
    filePath: "src/components/Avatar.tsx", importPath: "@/components/Avatar",
    props: [{ name: "src", propType: "string", options: [], required: true, defaultValue: null }] });
  await page.evaluate(componentCatalog => { window.projectDocuments = { componentCatalog }; }, catalog);
  await button(page, "Abrir projeto").click();
  await explore(page);
  await galleryCard(page, "Avatar").click();
  await expect(explorer(page).getByLabel("Iniciais")).toHaveCount(0);
  await explorer(page).getByLabel("src *").fill("picture.png");
  await button(explorer(page), "Ver JSX").click();
  await expect(explorer(page).getByRole("tabpanel")).toContainText('<Avatar src="picture.png" />');
});

test("library install reviews a verified origin without an index and keeps local edits on cancel", async ({ page }) => {
  await setupColorProject(page);
  await page.evaluate(() => {
    window.projectDocuments.detectedShadcn = { uiAlias: "@/components/ui", registries: ["@cupertinoui"], base: "base" };
    const { filePath, name, exportType } = window.projectDocuments.componentCatalog.localComponents[1];
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (command, ...args) => {
      const result = await invoke(command, ...args);
      if (command === "library_state") result.installs[JSON.stringify([filePath, name, exportType])] = "@cupertinoui/button";
      return result;
    };
  });
  await button(page, "Abrir projeto").click();
  await explore(page);
  const region = explorer(page);
  await galleryCard(page, "Button").click();
  await expect(region.getByText("Instalado", { exact: true })).toBeVisible();
  await region.getByLabel("Conteúdo").fill("Salvar");
  await button(region, "Revisar instalação").click();
  await expect(region.getByRole("region", { name: "Revisão da instalação" })).toContainText("@cupertinoui/button");
  await button(region, "Cancelar").click();
  await expect(region.getByLabel("Conteúdo")).toHaveValue("Salvar");
  expect((await requests(page)).map(r => r.command)).toEqual(["plan_shadcn_add"]);
  await button(region, "Voltar à galeria").click();
  await region.getByRole("button", { name: /^Locais/ }).click();
  await galleryCard(page, "MetricCard").click();
  await expect(region.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(button(region, "Revisar instalação")).toHaveCount(0);
  await expect(button(region, "Instalar")).toHaveCount(0);
});
