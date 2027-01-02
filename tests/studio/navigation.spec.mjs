import { test, expect, holdAnswer, origin, serveApp, twoFrames, openDesigner, openDeveloper, openDeveloperStopped, viewSelect } from "./app.mjs";
import { join } from "node:path";
import { installTauri } from "./tauri.mjs";

// Run after pnpm build. Serve only the built app, without starting Tauri, a
// development server or a real agent. No external requests leave Chromium.
const button = (container, name) => container.getByRole("button", { name, exact: true });
const areas = (page) => page.getByRole("navigation", { name: "Visões do projeto" });
const pages = (page) => page.getByRole("navigation", { name: "Páginas do app" });
const server = (page) => page.getByRole("group", { name: "Servidor local" });
const tools = (page) => page.getByRole("navigation", { name: "Páginas do app" });
const prompt = (page) => page.getByRole("textbox", { name: "Pedido ao agente" });
const bar = (page) => page.getByRole("banner");

async function review(page, view) {
  const dir = process.env.BRAID_STUDIO_SCREENSHOTS;
  if (dir) {
    const name = `studio-${page.viewportSize().width}-${view}.png`;
    await page.screenshot({ path: join(dir, name), animations: "disabled" });
  }
}

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
  await expect(viewSelect(page)).toHaveValue("canvas");
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

test("the agent picker keeps the preview and separate drafts", async ({ page }) => {
  const agent = page.getByRole("combobox", { name: "Agente do pedido" });
  await expect(button(bar(page), "Tarefas")).toBeVisible();
  await prompt(page).fill("Meu pedido de design");
  await agent.selectOption("presentation");
  await expect(prompt(page)).toHaveValue("");
  await prompt(page).fill("Preparar slides");
  await agent.selectOption("code");
  await expect(prompt(page)).toHaveValue("");
  await agent.selectOption("design");
  await expect(prompt(page)).toHaveValue("Meu pedido de design");
  await expect(viewSelect(page)).toHaveValue("canvas");
});

test("tasks are independent of the canvas and project preview", async ({ page }) => {
  await expect(page.getByRole("combobox", { name: "Área do projeto" }).getByRole("option")).toHaveText(["Canvas", "Projeto"]);
});

test("opens an empty project on Canvas with the design chat and two project areas", async ({ page }) => {
  await expect(viewSelect(page).getByRole("option")).toHaveText(["Canvas", "Projeto"]);
  await expect(button(page, "Criar tela em branco")).toBeInViewport();
  await expect(page.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Chat de Designer" })).toBeVisible();
  await expect(prompt(page)).toBeInViewport({ ratio: 1 });
  await review(page, "canvas");
  await viewSelect(page).focus();
  await page.keyboard.type("proje");
  await expect(viewSelect(page)).toHaveValue("code");
  await expect(pages(page)).toBeVisible();
  await openDeveloper(page, "components");
  await expect(page.getByRole("region", { name: "Componentes", exact: true })).toBeVisible();
  await openDesigner(page, "tokens");
  await expect(page.getByRole("heading", { name: "Design tokens" })).toBeVisible();
  await openDesigner(page, "canvas");
  await expect(prompt(page)).toBeEditable();
});

test("refreshes the project guide and its color swatches when reopening Design Systems", async ({ page }) => {
  const header = page.getByRole("banner");
  const open = async () => {
    await button(header, "shadcn/ui").click();
    await header.getByRole("button", { name: /Gerenciar/ }).click();
  };
  await page.evaluate(() => { window.designGuide = { name: "Café", swatches: ["#ABC", "#0F1213"] }; });
  await open();
  const guide = page.getByRole("region", { name: "Guia do projeto" });
  await expect(guide.getByRole("heading", { name: "Café" })).toBeVisible();
  await expect(guide.getByRole("img", { name: "#0F1213" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(() => { window.designGuide = null; });
  await open();
  await expect(page.getByRole("dialog", { name: "Design Systems" })).toBeVisible();
  await expect(guide).toHaveCount(0);
});

test("registers an npm Design System and uses its exact named import in Code Connect", async ({ page }) => {
  const header = page.getByRole("banner");
  await button(header, "shadcn/ui").click();
  await header.getByRole("button", { name: /Gerenciar/ }).click();
  const manager = page.getByRole("dialog", { name: "Design Systems" });
  await button(manager, "Novo Design System").click();
  await manager.getByLabel("Nome do Design System").fill("Material UI");
  await manager.getByLabel("Especificação").selectOption("npm-package");
  await manager.getByLabel("Prefixo de importação").fill("@mui/material");
  await button(manager, "Criar e ativar").click();
  await expect(manager.getByRole("heading", { name: "Material UI" })).toBeVisible();
  await expect(manager.getByText("Componentes (0)", { exact: true })).toBeVisible();

  await manager.getByLabel("Nome do novo componente do DS").fill("Button");
  await manager.getByLabel("Caminho de importação do componente").fill("@mui/material");
  await manager.getByLabel("Exportação do componente").selectOption("named");
  await expect(manager.getByLabel("Variantes separadas por vírgula")).toHaveValue("");
  const statement = 'import { Button } from "@mui/material";';
  await expect(manager.getByText(statement, { exact: true })).toBeVisible();
  await button(manager, "+ Cadastrar").click();
  await expect(manager.getByText("Componentes (1)", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.designSystemRequests)).toMatchObject([
    {
      command: "create_design_system",
      input: { name: "Material UI", spec: "npm-package", packageScope: "@mui/material", cloneFromId: null },
    },
    {
      command: "add_ds_component", id: "custom-ui",
      component: {
        name: "Button", importPath: "@mui/material", exportType: "named", props: [],
        filePath: "", sourcePreview: statement,
      },
    },
  ]);
  await button(manager, "Fechar").click();
  await expect(button(header, "Material UI")).toBeVisible();
  await openDesigner(page, "links");
  await page.getByLabel("Selecionar componente do Design System").selectOption({
    label: "Button · @mui/material (named)",
  });
  await expect(page.getByLabel("Componente React", { exact: true })).toHaveValue("Button");
  await expect(page.getByLabel("Import Path")).toHaveValue("@mui/material");
  await expect(page.getByLabel("Tipo de exportação")).toHaveValue("named");
});

test("the top bar keeps the tools of each view and shows the shared ones in both", async ({ page }) => {
  const header = bar(page);
  const designOnly = [button(header, "Abrir .fig"), button(header, "Abrir .fig de Design System"), button(header, "Colar do Figma")];
  const shared = [
    button(header, "Projetos"),
    button(header, "shadcn/ui"),
    button(header, "Rodar projeto"),
    header.getByTitle(/repositório/),
    button(header, "Paleta de comandos"),
    header.getByRole("group", { name: "Aparência do Braid" }),
  ];
  await page.evaluate(() => {
    window.devServerPlan = {
      repoPath: "/projects/Loja", recommendedId: "root:dev", warnings: [],
      targets: [{
        id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite", packageManager: "npm",
        scriptName: "dev", scriptCommand: "vite", displayCommand: "npm run dev", cwdRelative: "",
        defaultPort: 5173, revision: "script-1", trusted: false, dependenciesInstalled: true, portBlocked: false,
      }],
    };
    window.emitDevServerUpdate({});
  });
  for (const item of [...designOnly, ...shared]) await expect(item).toBeVisible();
  await expect(pages(page)).toBeVisible();
  await expect(button(header, "Tema")).toBeVisible();

  await openDeveloper(page);
  for (const item of designOnly) await expect(item).toHaveCount(0);
  for (const item of shared) await expect(item).toBeVisible();
  await expect(pages(page).getByRole("button")).toHaveText(["Arquivos", "App", "Componentes"]);
  await expect(button(pages(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(button(header, "Tema")).toBeVisible();
  await button(header, "Tema").click();
  await expect(page.getByRole("dialog", { name: /Tema/ })).toBeVisible();
});

test("a pending permission and a running agent show on the view switch from both views", async ({ page }) => {
  await page.evaluate(() => {
    window.permissionRequests = [{ title: "Editar App.tsx?" }];
    window.agentThinking = new Promise((resolve) => { window.finishTurn = resolve; });
  });
  await openDeveloper(page);
  await prompt(page).fill("Ajuste o app");
  await prompt(page).press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  for (const view of ["developer", "designer"]) {
    await (view === "developer" ? openDeveloper(page) : openDesigner(page));
    await expect(viewSelect(page).locator('option[value="code"]')).toContainText("· Permissão");
    await expect(viewSelect(page).locator('option[value="canvas"]')).not.toContainText("· Permissão");
  }
  await openDeveloper(page);
  await button(page, "Permitir uma vez").click();
  await expect(viewSelect(page).locator('option[value="code"]')).not.toContainText("· Permissão");
  for (const view of ["developer", "designer"]) {
    await (view === "developer" ? openDeveloper(page) : openDesigner(page));
    await expect(viewSelect(page)).toHaveAttribute("title", "Projeto · Em execução");
    await expect(areas(page).getByTitle("Canvas · Em execução")).toHaveCount(0);
  }
  await page.evaluate(() => window.finishTurn());
  await expect(viewSelect(page)).not.toHaveAttribute("title", "Projeto · Em execução");
});

test("the theme stays in the bar of the app and waits for the agent", async ({ page }) => {
  await page.evaluate(() => {
    window.agentThinking = new Promise((resolve) => { window.finishTurn = resolve; });
  });
  await openDeveloper(page);
  const theme = button(bar(page), "Tema");
  // The pages of the app and the theme.
  const width = () => theme.locator("..").evaluate((group) => group.getBoundingClientRect().width);
  await expect(theme).toBeEnabled();
  await expect(theme).toHaveAttribute("title", "Tema");
  const before = await width();
  await prompt(page).fill("Ajuste o app");
  await prompt(page).press("Enter");
  await expect(viewSelect(page)).toHaveAttribute("title", "Projeto · Em execução");
  await expect(theme).toBeDisabled();
  await expect(theme).toHaveAttribute("title", "Aguarde o agente para mudar o tema");
  expect(await width()).toBe(before);

  await page.evaluate(() => window.finishTurn());
  await expect(theme).toBeEnabled();
  await theme.click();
  await expect(page.getByRole("dialog", { name: /Tema/ })).toBeVisible();
  await page.keyboard.press("Escape");

  // Only a shadcn profile has a theme to change.
  await page.evaluate(() => window.emitWorkspaceUpdate({
    designSystems: [{ id: "marca", name: "Minha marca", brandColor: "#336699", spec: "npm-package", packageScope: "@marca/ui",
      catalogComponents: [], codeConnect: { entries: [] }, referenceTokens: [] }],
    activeDesignSystemId: "marca",
  }));
  await expect(button(bar(page), "Minha marca")).toBeVisible();
  await expect(theme).toHaveCount(0);
});

test("the top bar fits in one line in the longest state", async ({ page }) => {
  const folder = "loja-virtual-de-calcados-e-acessorios-para-o-verao";
  await page.evaluate((folder) => {
    window.permissionRequests = [{ title: "Editar App.tsx?" }];
    window.emitWorkspaceUpdate({ targetRepoPath: `/projects/${folder}` });
  }, folder);
  await openDeveloper(page);
  await prompt(page).fill("Ajuste o app");
  await prompt(page).press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await page.evaluate((folder) => window.emitDevServerUpdate({ repoPath: `/projects/${folder}`, status: "installing", plan: {
    repoPath: `/projects/${folder}`, recommendedId: "root:dev", warnings: [],
    targets: [{
      id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite", packageManager: "npm",
      scriptName: "dev", scriptCommand: "vite", displayCommand: "npm run dev", cwdRelative: "",
      defaultPort: 5173, revision: "script-1", trusted: true, dependenciesInstalled: false, portBlocked: false,
    }],
  } }), folder);
  await expect(button(bar(page), "Instalando dependências…")).toBeVisible();
  const widths = [page.viewportSize().width, 1100, 1280, 1350, 1400, 1440, 1536];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 700 });
    for (const view of ["developer", "designer"]) {
      await (view === "developer" ? openDeveloper(page) : openDesigner(page));
      await twoFrames(page);
      const layout = await bar(page).evaluate((header) => {
        const controls = [...header.querySelectorAll("button, select")].map((node) => ({ node, box: node.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 0);
        const problems = [];
        if (header.scrollWidth > header.clientWidth) problems.push(`overflow ${header.scrollWidth}`);
        for (const [index, { node, box }] of controls.entries()) {
          const name = node.textContent || node.getAttribute("aria-label");
          if (box.left < 0 || box.right > header.clientWidth) problems.push(`outside: ${name}`);
          if (box.height > 56) problems.push(`wrapped: ${name}`);
          for (const { node: other, box: next } of controls.slice(index + 1)) {
            if (box.right > next.left + 1 && next.right > box.left + 1) {
              problems.push(`overlap: ${name} / ${other.textContent || other.getAttribute("aria-label")}`);
            }
          }
        }
        // A label that wraps is taller than one line of its own text.
        for (const { node } of controls) {
          const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          while (texts.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(texts.currentNode);
            // Text kept only for screen readers is one pixel wide.
            const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 1)
              .map((rect) => Math.round(rect.top)));
            if (texts.currentNode.parentElement.getBoundingClientRect().width > 1 && tops.size > 1) {
              problems.push(`two lines: ${node.textContent}`);
            }
          }
        }
        return problems;
      });
      expect(layout, `${view} at ${width}px`).toEqual([]);
      // Where the folder name is shown, it is cut with an ellipsis instead of wrapping or spilling over.
      if (width >= 1350) {
        const name = bar(page).getByText(folder, { exact: true });
        await expect(name).toHaveCSS("text-overflow", "ellipsis");
        await expect(name).toHaveCSS("white-space", "nowrap");
        const { width: shown } = await name.boundingBox();
        expect(shown).toBeLessThan(150);
        // Enough for some letters before the ellipsis.
        expect(shown, `folder at ${width}px`).toBeGreaterThanOrEqual(40);
      }
      expect((await button(bar(page), "shadcn/ui").boundingBox()).width).toBeLessThanOrEqual(40);
    }
  }
});

test("keeps drafts, ACP sessions and streamed responses separate", async ({ page }) => {
  const input = prompt(page);
  const log = page.getByRole("log");
  const model = page.getByRole("button", { name: /modelo-/ });
  await input.fill("Crie um login");
  await page.getByRole("tab", { name: /^Layers/ }).click();
  await expect(input).toBeHidden();
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(input).toHaveValue("Crie um login");

  await openDeveloper(page);
  await expect(input).toHaveValue("");
  await input.fill("Revise os imports");
  await openDesigner(page);
  await expect(input).toHaveValue("Crie um login");
  await input.press("Enter");
  await expect(log).toContainText("Resposta de design");
  await expect(model).toContainText("modelo-design");

  await openDeveloper(page);
  await expect(input).toHaveValue("Revise os imports");
  await expect(model).toHaveCount(0);
  await expect(log).not.toContainText("Resposta de design");
  await button(page, "Enviar pedido").click();
  await expect(log).toContainText("Resposta de code");
  await expect(model).toContainText("modelo-code");
  await openDesigner(page);
  await expect(log).toContainText("Resposta de design");
  await expect(log).not.toContainText("Resposta de code");
  await expect(model).toContainText("modelo-design");
  expect(await page.evaluate(() => window.prompts.map(({ mode, prompt }) => [mode, prompt]))).toEqual([
    ["design", "Crie um login"],
    ["code", "Revise os imports"],
  ]);
});

test("Canvas strokes preserve the Figma origin of nested children at any zoom", async ({ page }) => {
  await page.evaluate(() => { window.nestedStrokes = true; });
  await button(page, "Criar tela em branco").click();
  const canvas = page.getByRole("region", { name: /Canvas editor/ });
  await canvas.getByTitle(/Alternar engine|alternar para DOM/).click();
  // Identify the painted layers by their fixture fills, independent of the
  // implementation of the stroke or the canvas interaction overlays.
  const layer = (rgb) => canvas.locator(`div[style*="background-color: rgb(${rgb})"]`);
  const child = layer("255, 0, 255");
  await expect(child).toBeVisible();
  const root = await layer("0, 255, 255").boundingBox();
  const card = await layer("0, 0, 255").boundingBox();
  const action = await child.boundingBox();
  const zoom = root.width / 1040;
  const origin = (node, parent) => [
    Math.round((node.x - parent.x) / zoom),
    Math.round((node.y - parent.y) / zoom),
  ];
  expect(origin(action, card)).toEqual([20, 86]);
  expect(origin(card, root)).toEqual([72, 40]);
  expect(origin(action, root)).toEqual([92, 126]);
});

test("passes the selected Figma frame and design system to Code without sending the draft", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await prompt(page).fill("Ajuste a margem do título");
  await button(page, "Implementar").click();
  await expect(button(tools(page), "Figma e prévias")).toHaveCount(0);
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(prompt(page)).toHaveValue(/Implemente.*Checkout/);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  await expect(chat.getByRole("checkbox", { name: "Anexar" })).toBeChecked();
  await chat.getByRole("button", { name: "Ver referência do Figma" }).click();
  const figmaDialog = page.getByRole("dialog", { name: /Referência Figma · Checkout/ });
  await expect(figmaDialog).toBeVisible();
  await figmaDialog.getByRole("button", { name: "Fechar prévia" }).click();
  await expect(figmaDialog).toBeHidden();
  await chat.getByTitle("Revisar contexto da seleção").click();
  await expect(chat).toContainText("shadcn/ui · tailwind · radix-ui");
  await expect(chat).toContainText("# Checkout");
  expect(await page.evaluate(() => window.prompts)).toEqual([]);
  await button(page, "Enviar pedido").click();
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  expect(await page.evaluate(() => window.prompts[0])).toMatchObject({
    mode: "code", attachFrameDocId: "design", attachFrameNodeId: "1:1",
  });
  await openDesigner(page);
  await expect(prompt(page)).toHaveValue("Ajuste a margem do título");
});

test("Code measures an attached selection at 1x and keeps the comparison out of detached prompts", async ({ page }) => {
  await page.evaluate(() => { window.nestedStrokes = true; });
  await button(page, "Criar tela em branco").click();
  await button(page, "Implementar").click();
  await expect(viewSelect(page)).toHaveValue("code");
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await expect(browser.getByRole("img")).toBeVisible();
  expect(await page.evaluate(() => window.browserRequests[0])).toMatchObject({ width: 1040, height: 720 });
  await button(browser, "Inspecionar e corrigir").click();
  await button(browser, "Página inteira").click();
  await expect(prompt(page)).toHaveValue(/compare_preview_to_figma/);
  await expect(prompt(page)).toHaveValue(/Fast Refresh/);
  await expect(prompt(page)).toHaveValue(/autorização antes de recarregar/);
  await page.evaluate(() => {
    window.saveCapture = true;
    const report = { width:1040, height:720, total:748800, above16:1872, pctAbove16:0.25, maeRgb:0.14,
      regions: [{id:"1:3", name:"Action", x:92, y:126, width:180, height:48, above16:1872,pctAbove16:21.667}] };
    window.visualComparison = { initial:{...report,pctAbove16:10,above16:74880}, final:report, checks:2, measurements:[3.5,0.25] };
  });
  await button(page, "Enviar pedido").click();
  const log = page.getByRole("log");
  await expect(log).toContainText("0,25%");
  const reference = await page.evaluate(() => window.prompts.at(-1).visualReference);
  expect(reference).toMatchObject({docId:"design",nodeId:"1:1",width:1040,height:720});
  expect(reference.html).toContain("rgb(255, 0, 255)");
  const action = reference.layers.find((r) => r.id === "1:3");
  expect(action).toMatchObject({ x:92,y:126,width:180,height:48 });
  expect(action.style).toContain("rgb(255, 0, 255)");
  const report = log.getByLabel("Comparação visual com o Figma");
  await expect(report).toContainText("10% → 0,25%");
  await report.locator("summary").click();
  await expect(report).toContainText("Action");
  await expect(report).toContainText("3,5% → 0,25%");
  await expect(report).toContainText("1.872");
  await page.getByRole("region", { name: "Chat de Tarefas" }).getByRole("checkbox", {name:"Anexar"}).uncheck();
  await prompt(page).fill("Confira apenas o console");
  await prompt(page).press("Enter");
  await expect(log.getByText("Resposta de code")).toHaveCount(2);
  expect(await page.evaluate(() => window.prompts.at(-1).visualReference)).toBeFalsy();
});

test("Code chat shows the saved Chrome capture inline and opens it in a lightbox modal", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await button(page, "Implementar").click();
  await expect(viewSelect(page)).toHaveValue("code");
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  const saved = await browser.getByRole("img").getAttribute("src");
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1040;
    canvas.height = 720;
    const context = canvas.getContext("2d");
    const reference = canvas.toDataURL();
    context.fillRect(0, 0, 1040, 720);
    window.saveCapture = true;
    window.visualComparison = {
      reference, comparisonImage: canvas.toDataURL(), checks: 0, measurements: [],
      final: { width: 1040, height: 720, total: 748800, above16: 748800, pctAbove16: 100, maeRgb: 255, regions: [] },
    };
  });
  await button(browser, "Inspecionar e corrigir").click();
  await button(browser, "Página inteira").click();
  await button(page, "Enviar pedido").click();
  const log = page.getByRole("log");
  await expect(log).toContainText(".braid/preview-studio.png");
  const chrome = log.getByRole("img", { name: "Captura do Chrome" });
  const report = log.getByLabel("Comparação visual com o Figma");
  await expect(chrome).toHaveAttribute("src", saved);
  await expect(report).toBeVisible();
  await expect(report).toContainText("100%");
  await log.getByRole("button", { name: /Ampliar captura do Chrome/ }).click();
  const dialog = page.getByRole("dialog", { name: "Captura do Chrome" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Fechar prévia" }).click();
  await expect(dialog).toBeHidden();
});

test("manual comparison stays in App with comparison mode controls and never stretches a mismatch into a score", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await button(page, "Implementar").click();
  await expect(viewSelect(page)).toHaveValue("code");
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("Tamanho da página").selectOption("mobile");
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await expect(button(browser, "Inspecionar e corrigir")).toBeDisabled();
  await button(browser, "Comparar com Figma").click();
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(browser.getByText("Modo comparação", { exact: true })).toBeVisible();
  await expect(browser.getByLabel("Comparação visual com o Figma")).toHaveCount(0);
  await expect(browser.getByRole("alert")).toContainText("redimensionada para o frame");
  await button(browser, "Usar 1040 × 720").click();
  await expect(browser.getByText("Modo comparação", { exact: true })).toHaveCount(0);
  await expect(button(browser, "Inspecionar e corrigir")).toBeEnabled();
  await button(browser, "Comparar com Figma").click();
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(browser.getByText("Modo comparação", { exact: true })).toBeVisible();
  await review(page, "browser-compare");
  await expect(browser.getByLabel("Comparação visual com o Figma")).toContainText("0%");
  await expect(browser.getByRole("img", { name: "Referência medida do Canvas" })).toBeVisible();
  await expect(browser.getByRole("img", { name: "Captura do Chrome" })).toBeVisible();
  const diff = button(browser, "Diferença");
  await expect(diff).toHaveAttribute("aria-pressed", "false");
  await diff.click();
  await expect(diff).toHaveAttribute("aria-pressed", "true");
  await expect(browser.getByText("Preto indica pixels iguais")).toBeVisible();
  await diff.click();
  await expect(browser.getByLabel("Opacidade do preview")).toBeVisible();
  await button(browser, "Layout").click();
  expect(await page.evaluate(() => window.reportedVisualIssues)).toEqual(["layout"]);
  await expect(prompt(page)).toHaveValue(/Revise alinhamento/);
  await button(browser, "Sair da comparação").click();
  await expect(browser.getByText("Modo comparação", { exact: true })).toHaveCount(0);
  await expect(browser.getByLabel("Comparação visual com o Figma")).toHaveCount(0);
  await expect(browser.getByRole("img", { name: /Página interativa/ })).toBeVisible();
  expect(await page.evaluate(() => window.prompts)).toEqual([]);
});

test("manual and agent comparisons share the Figma reference across themes until the image changes", async ({ page }) => {
  const setImage = (color) => page.evaluate((color) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const src = canvas.toDataURL();
    window.setFrameImage(src);
    return src;
  }, color);
  await button(page, "Criar tela em branco").click();
  const initial = await setImage("red");
  await button(page, "Implementar").click();
  await expect(viewSelect(page)).toHaveValue("code");
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await button(browser, "Comparar com Figma").click();
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(browser.getByLabel("Comparação visual com o Figma")).toBeVisible();
  const manual = await page.evaluate(() => window.manualReference);
  const selection = { docId: "design", nodeId: "1:1", width: 1040, height: 720 };
  expect(manual).toMatchObject(selection);
  expect(manual.html).toContain(initial);

  await button(page, "Ativar modo escuro").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await button(page, "Enviar pedido").click();
  const replies = page.getByRole("log").getByText("Resposta de code");
  const agentReference = () => page.evaluate(() => window.prompts.at(-1).visualReference);
  await expect(replies).toHaveCount(1);
  expect(await agentReference()).toMatchObject({ ...selection, html: manual.html });

  const next = await setImage("blue");
  await prompt(page).fill("Confira a nova imagem");
  await prompt(page).press("Enter");
  await expect(replies).toHaveCount(2);
  const changed = await agentReference();
  expect(changed).toMatchObject(selection);
  expect(changed.html).toContain(next);
  expect(changed.html).not.toContain(initial);
});

test("a suspended comparison keeps the live page updating and lets the user retry", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await button(page, "Implementar").click();
  await expect(viewSelect(page)).toHaveValue("code");
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  const compare = button(browser, "Comparar com Figma");
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await expect(browser.getByRole("img")).toBeVisible();
  await page.evaluate(() => { window.comparisonError = "Medição suspensa por conteúdo em movimento."; });
  await compare.click();
  await expect(browser.getByRole("alert")).toContainText("Medição suspensa");
  await expect(browser.getByText("Modo comparação", { exact: true })).toHaveCount(0);
  const updated = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    window.liveImage = canvas.toDataURL();
    return window.liveImage;
  });
  await expect(browser.getByRole("img")).toHaveAttribute("src", updated);
  await page.evaluate(() => { window.comparisonError = ""; });
  await compare.click();
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(browser.getByText("Modo comparação", { exact: true })).toBeVisible();
  await expect(browser.getByLabel("Comparação visual com o Figma")).toBeVisible();
  await expect(browser.getByText(/Medição suspensa/)).toBeHidden();
  expect(await page.evaluate(() => window.browserRequests.length)).toBe(1);
});

async function openUnstablePreview(page, failures) {
  const start = new Date("2026-01-01T10:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 5000));
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  const image = browser.getByRole("img", { name: /Página interativa/ });
  const nextImage = await page.evaluate((count) => {
    window.frameFailures = count;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    window.liveImage = canvas.toDataURL();
    return window.liveImage;
  }, failures);
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await expect(image).toBeVisible();
  const initial = await image.getAttribute("src");
  const actions = () => page.evaluate(() => window.browserActions);
  // Fire at most one interval, regardless of the current retry delay.
  const tick = () => page.clock.fastForward(5000);
  return { browser, image, initial, nextImage, actions, tick };
}

test("recovers the live preview on the third retry without reloading or losing the shared session", async ({ page }) => {
  const { browser, image, initial, nextImage, actions, tick } = await openUnstablePreview(page, 3);
  await prompt(page).fill("Confira o projeto");
  await prompt(page).press("Enter");
  await expect(browser).toContainText("DevTools MCP enviado à sessão");
  await tick();
  await expect(browser.getByRole("status")).toBeVisible();
  await openDeveloper(page, "files");
  await tick();
  expect(await actions()).toEqual(["frame"]);
  await openDeveloper(page, "app");
  await tick();
  await tick();
  await expect(image).toHaveAttribute("src", initial);
  await tick();
  await expect(image).toHaveAttribute("src", nextImage);
  await expect(browser.getByRole("status")).toBeHidden();
  await expect(browser.getByRole("alert")).toBeHidden();
  await tick();
  expect(await actions()).toEqual(["frame", "frame", "frame", "frame", "frame"]);
  expect(await page.evaluate(() => window.browserRequests)).toHaveLength(1);
  await expect(browser).toContainText("DevTools MCP enviado à sessão");
});

test("stops after three frame retries and lets each manual retry request one fresh image", async ({ page }) => {
  const { browser, image, initial, nextImage, actions, tick } = await openUnstablePreview(page, 5);
  const retry = button(browser, "Tentar novamente");
  for (let i = 0; i < 4; i++) await tick();
  await expect(retry).toBeInViewport();
  await expect(browser.getByRole("alert")).toContainText("Chrome demorou");
  await expect(image).toHaveAttribute("src", initial);
  await tick();
  expect(await actions()).toEqual(["frame", "frame", "frame", "frame"]);
  await page.evaluate(() => {
    window.frameDelay = new Promise((resolve) => { window.releaseFrame = resolve; });
  });
  await retry.click();
  await expect(retry).toBeDisabled();
  await tick();
  await page.evaluate(() => window.releaseFrame());
  await expect(retry).toBeEnabled();
  await tick();
  expect(await actions()).toEqual(["frame", "frame", "frame", "frame", "frame"]);
  await retry.click();
  await expect(image).toHaveAttribute("src", nextImage);
  await expect(retry).toBeHidden();
  await expect(browser.getByRole("alert")).toBeHidden();
  await tick();
  expect(await actions()).toEqual(Array(7).fill("frame"));
  expect(await page.evaluate(() => window.browserRequests)).toHaveLength(1);
});

test("a failed frame keeps queued input and never repeats it", async ({ page }) => {
  const { browser, actions, tick } = await openUnstablePreview(page, 1);
  await page.evaluate(() => {
    window.frameDelay = new Promise((resolve) => { window.releaseFrame = resolve; });
  });
  await tick();
  await browser.getByLabel("Tamanho da página").selectOption("mobile");
  expect(await actions()).toEqual(["frame"]);
  await page.evaluate(() => window.releaseFrame());
  await expect(browser).toContainText("390 × 844");
  await expect(browser.getByRole("status")).toBeHidden();
  await tick();
  expect(await actions()).toEqual(["frame", "resize", "frame"]);
});

test("closing the browser cancels preview recovery and resets the retry budget", async ({ page }) => {
  const { browser, image, actions, tick } = await openUnstablePreview(page, 5);
  await tick();
  await tick();
  await expect(browser.getByRole("status")).toBeVisible();
  await button(browser, "Fechar preview local").click();
  await expect(image).toBeHidden();
  await tick();
  expect(await actions()).toEqual(["frame", "frame"]);
  await button(browser, "Abrir").click();
  await expect(image).toBeVisible();
  for (let i = 0; i < 4; i++) await tick();
  await expect(browser.getByRole("alert")).toBeHidden();
  await expect(browser.getByRole("status")).toBeHidden();
  expect(await actions()).toEqual(Array(6).fill("frame"));
});

test("browses repository files and opens Vínculos in Designer", async ({ page }) => {
  await openDeveloper(page, "files");
  const files = button(tools(page), "Arquivos");
  await expect(files).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("region", { name: "Chat de Tarefas" })).toBeVisible();
  await button(page, "src").click();
  await button(page, "Card.tsx").click();
  const source = page.getByRole("region", { name: "Conteúdo do arquivo" });
  await expect(source).toContainText("<h1>Produtos</h1>");
  await button(page, "Pedir ao agente").click();
  await expect(prompt(page)).toHaveValue(/src\/Card\.tsx/);
  await expect(prompt(page)).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.prompts)).toEqual([]);
  await review(page, "files");

  await openDesigner(page, "links");
  await expect(viewSelect(page)).toHaveValue("canvas");
  await expect(page.getByRole("searchbox", { name: /Buscar componentes/ })).toBeVisible();
  await review(page, "connect");
  await openDeveloper(page, "files");
  await expect(source).toBeVisible();
  await expect(prompt(page)).toHaveValue(/src\/Card\.tsx/);

  await openDesigner(page, "links");
  await page.getByLabel("Nome ou padrão no Figma").fill("AlertBanner");
  await button(page, "Criar no código").click();
  await expect(prompt(page)).toHaveValue(/AlertBanner.*shadcn\/ui/);
  expect(await page.evaluate(() => window.prompts)).toEqual([]);
  await review(page, "preview");
});

test("Fast Refresh requires confirmation and keeps the browser and files in sync", async ({ page }) => {
  const command = "pnpm add --ignore-workspace --ignore-pnpmfile --save-dev --save-exact --ignore-scripts @vitejs/plugin-react@4.7.0";
  await page.evaluate((command) => {
    window.fastRefreshPlan = {
      configFile: "vite.config.mjs", createConfig: true, plugin: "@vitejs/plugin-react",
      command, lockFile: "pnpm-lock.yaml", revision: "first",
    };
  }, command);
  // Designer is left on Vínculos, so that going there and back passes through no other page.
  await openDeveloper(page);
  await openDesigner(page, "links");
  await openDeveloper(page);
  const setup = button(page, "Configurar Fast Refresh");
  await expect(setup).toBeInViewport({ ratio: 1 });
  await button(page, "Dispensar aviso de Fast Refresh").click();
  await expect(setup).toBeHidden();
  // A visit to Vínculos is no reason to offer it again. Leaving for Canvas is.
  await openDesigner(page);
  await openDeveloper(page);
  await expect(setup).toBeHidden();
  await openDesigner(page, "canvas");
  await openDeveloper(page, "files");
  await button(page, "src").click();
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await expect(browser.getByRole("img")).toBeVisible();
  await review(page, "fast-refresh");
  await setup.click();
  const dialog = page.getByRole("dialog", { name: /Fast Refresh/ });
  for (const item of ["Loja", "vite.config.mjs", "package.json", "pnpm-lock.yaml", command]) {
    await expect(dialog).toContainText(item);
  }
  await expect(button(dialog, "Aplicar configuração")).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await review(page, "fast-refresh-dialog");
  await button(dialog, "Cancelar").click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.fastRefreshRequests)).toEqual([]);
  await page.evaluate(() => {
    window.configureDelay = new Promise((resolve) => { window.finishConfiguration = resolve; });
  });
  await setup.click();
  await button(dialog, "Aplicar configuração").click();
  await expect(button(dialog, "Cancelar")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.finishConfiguration());
  await expect(page.getByRole("status")).toContainText("Fast Refresh configurado");
  expect(await page.evaluate(() => window.fastRefreshRequests)).toEqual([{ revision: "first" }]);
  await expect(browser.getByRole("img")).toBeVisible();
  expect(await page.evaluate(() => window.browserActions.filter((a) => a !== "frame"))).toEqual([]);
  expect(await page.evaluate(() => window.browserRequests)).toHaveLength(1);
  await openDeveloper(page, "files");
  await expect(button(page, "Card.tsx")).toBeVisible();
  await expect(button(page, "vite.config.mjs")).toBeVisible();
});

test("Fast Refresh waits for Code edits and requires a new review after a stale plan", async ({ page }) => {
  await page.evaluate(() => {
    window.permissionRequests = [{ title: "Atualizar dependências?" }];
    window.fastRefreshPlan = {
      configFile: "vite.config.mjs", createConfig: true, plugin: "@vitejs/plugin-react",
      command: "npm install --save-dev @vitejs/plugin-react", lockFile: "package-lock.json", revision: "stale",
    };
  });
  await openDeveloper(page);
  const setup = button(page, "Configurar Fast Refresh");
  await expect(setup).toBeEnabled();
  await prompt(page).fill("Configure o projeto");
  await prompt(page).press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await expect(setup).toBeDisabled();
  await page.evaluate(() => {
    window.fastRefreshPlan = {
      configFile: "vite.config.ts", createConfig: false, plugin: "@vitejs/plugin-react-swc",
      command: null, lockFile: null, revision: "updated",
    };
    window.configureError = "O projeto mudou durante a revisão.";
  });
  await button(page, "Permitir uma vez").click();
  await setup.click();
  const dialog = page.getByRole("dialog", { name: /Fast Refresh/ });
  await expect(dialog).toContainText("vite.config.ts");
  await expect(dialog).toContainText("@vitejs/plugin-react-swc");
  await expect(dialog).not.toContainText("npm install");
  await button(dialog, "Aplicar configuração").click();
  await expect(page.getByRole("alert")).toContainText("O projeto mudou");
  await expect(setup).toBeHidden();
  await page.evaluate(() => { window.inspectionError = "Configuração dinâmica. Revise o Vite manualmente."; });
  await button(page, "Verificar novamente").click();
  await expect(page.getByRole("alert")).toContainText("Configuração dinâmica");
  await expect(setup).toBeHidden();
  await page.evaluate(() => {
    window.inspectionError = null;
    window.fastRefreshPlan = null;
  });
  await button(page, "Verificar novamente").click();
  await expect(page.getByRole("alert")).toBeHidden();
  await expect(setup).toBeHidden();
  expect(await page.evaluate(() => window.fastRefreshRequests)).toEqual([{ revision: "updated" }]);
});

test("routes a pending permission to its original chat and blocks simultaneous prompts", async ({ page }) => {
  await page.evaluate(() => { window.permissionRequests = [{ title: "Consultar as camadas?" }]; });
  await prompt(page).fill("Consulte as camadas");
  await prompt(page).press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await expect(page.getByText("Ver comando completo")).toHaveCount(0);
  await expect(page.getByText("Ver função JavaScript completa")).toHaveCount(0);
  await openDeveloper(page);
  await prompt(page).fill("Verifique o projeto");
  await expect(button(page, "Enviar pedido")).toBeDisabled();
  await expect(viewSelect(page).locator('option[value="canvas"]')).toContainText("Permissão");
  await openDesigner(page);
  await button(page, "Permitir uma vez").click();
  await expect(page.getByRole("log")).toContainText("Resposta de design");
  expect(await page.evaluate(() => window.permissionResponses)).toEqual([{
    mode: "design", requestId: "permit-1", optionId: "once",
  }]);
  await openDeveloper(page);
  await expect(button(page, "Enviar pedido")).toBeEnabled();
});

test("reveals a full command on demand and keeps each permission independent", async ({ page }) => {
  const command = `python3 - <<'PY'\nprint("${"x".repeat(5000)}")\nprint("última linha")\nPY`;
  await page.evaluate((command) => {
    window.permissionRequests = [
      { title: "Ran python3", description: "python3 - …", full_command: command },
      { title: "Ran node", description: "node -e …", full_command: "node -e 'console.log(2)'" },
    ];
  }, command);
  await openDeveloper(page);
  await prompt(page).fill("Revise a implementação");
  await prompt(page).press("Enter");
  const requests = page.getByRole("alert").locator("section");
  const python = requests.filter({ hasText: "Ran python3" });
  const node = requests.filter({ hasText: "Ran node" });
  const toggle = python.getByText("Ver comando completo");
  const full = page.getByRole("region", { name: "Comando completo" });
  await expect(python.getByText("python3 - …")).toBeVisible();
  await expect(toggle).toBeVisible();
  await expect(full).toHaveCount(0);
  await toggle.click();
  await expect(full).toHaveCount(1);
  expect(await full.textContent()).toBe(command);
  expect(await full.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight)).toBe(true);
  await full.press("End");
  await expect.poll(() => full.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)).toBe(true);
  await toggle.click();
  await expect(full).toHaveCount(0);
  expect(await page.evaluate(() => window.permissionResponses)).toEqual([]);
  await button(node, "Recusar").click();
  await expect(node).toHaveCount(0);
  await button(python, "Permitir uma vez").click();
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  expect(await page.evaluate(() => window.permissionResponses)).toEqual([
    { mode: "code", requestId: "permit-2", optionId: null },
    { mode: "code", requestId: "permit-1", optionId: "once" },
  ]);
});

for (const [name, repeated] of [["a command that is also the title", true], ["a title of any size", false]]) {
  test(`keeps the answers of a permission in view with ${name}`, async ({ page }) => {
    const command = `node -e '${"linha do comando\n".repeat(200)}'`;
    await page.evaluate(([command, repeated]) => {
      window.permissionRequests = [{
        title: command,
        ...(repeated && {
          description: JSON.stringify({ command: `${command.slice(0, 768)}…`, description: "Contar as linhas", timeout: 600000 }, null, 2),
          full_command: command,
        }),
        options: [
          { optionId: "always", kind: "allow_always", name: "Yes, and don't ask again" },
          { optionId: "once", kind: "allow_once", name: "Yes" },
          { optionId: "no", kind: "reject_once", name: "No" },
        ],
      }];
    }, [command, repeated]);
    await openDeveloper(page);
    await prompt(page).fill("Conte as linhas");
    await prompt(page).press("Enter");
    const card = page.getByRole("alert").locator("section");
    const answersInView = async () => {
      await expect(button(card, "Permitir uma vez")).toBeInViewport({ ratio: 1 });
      await expect(button(card, "Recusar")).toBeInViewport({ ratio: 1 });
    };
    await answersInView();
    if (repeated) {
      await expect(card.getByText("Rodar este comando?")).toBeVisible();
      const details = card.getByRole("group", { name: "Detalhes do pedido" });
      await expect(details).toHaveCount(2);
      expect(await details.first().textContent()).toBe(command);
      await expect(details.last()).toHaveText(/"description": "Contar as linhas",\s+"timeout": 600000/);
      await expect(card.getByText("Ver comando completo")).toHaveCount(0);
      await details.first().press("End");
      await expect.poll(() => details.first().evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)).toBe(true);
      await answersInView();
    }
    // Nothing of a long request shows below the answers.
    expect(await card.evaluate((section) => {
      const end = section.parentElement.getBoundingClientRect().bottom;
      const answers = section.querySelector(".agent-answers").getBoundingClientRect();
      return section.parentElement.scrollHeight <= section.parentElement.clientHeight || Math.abs(end - answers.bottom) < 1;
    })).toBe(true);
    await card.getByText("Outras opções de permissão").click();
    await expect(button(card, "Yes, and don't ask again")).toBeVisible();
    await answersInView();
    await button(card, "Recusar").click();
    await expect.poll(() => page.evaluate(() => window.permissionResponses)).toEqual([{ mode: "code", requestId: "permit-1", optionId: "no" }]);
  });
}

test("follows the end of the chat while a permission appears, grows and is answered", async ({ page }) => {
  await page.evaluate(() => { window.mockAgentReply = "linha da resposta\n\n".repeat(60); });
  await openDeveloper(page);
  const log = page.getByRole("log");
  const ask = async (text) => {
    await prompt(page).fill(text);
    await prompt(page).press("Enter");
  };
  const fromEnd = () => log.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
  await ask("Escreva bastante");
  await expect(log).toContainText("linha da resposta");
  await expect(button(page, "Enviar pedido")).toBeVisible();
  await expect.poll(fromEnd).toBe(0);

  await page.evaluate(() => {
    window.permissionWait = new Promise((resolve) => { window.askPermission = resolve; });
    window.permissionRequests = [{
      title: "Ran node",
      options: [
        { optionId: "once", kind: "allow_once", name: "Allow once" },
        { optionId: "always", kind: "allow_always", name: "Always allow node" },
      ],
    }];
    // The browser can report an earlier scroll as soon as the card takes its space from the chat.
    const log = [...document.querySelectorAll('[role="log"]')].find((el) => el.offsetParent);
    new MutationObserver(() => log.dispatchEvent(new Event("scroll"))).observe(log.parentElement, { childList: true });
  });
  await ask("Rode o comando");
  await expect(page.getByText("Em execução…")).toBeVisible();
  await expect.poll(fromEnd).toBe(0);
  await page.evaluate(() => window.askPermission());
  const card = page.getByRole("alert").locator("section");
  await expect(card).toBeVisible();
  await expect.poll(fromEnd).toBe(0);
  await card.getByText("Outras opções de permissão").click();
  await expect(button(card, "Always allow node")).toBeVisible();
  await expect.poll(fromEnd).toBe(0);
  await button(card, "Permitir uma vez").click();
  await expect(card).toHaveCount(0);
  await expect(button(page, "Enviar pedido")).toBeVisible();
  await expect.poll(fromEnd).toBe(0);

  await ask("Rode de novo");
  await expect(card).toBeVisible();
  await expect.poll(fromEnd).toBe(0);
  await log.evaluate((el) => { el.scrollTop = 200; });
  await card.getByText("Outras opções de permissão").click();
  await expect(button(card, "Always allow node")).toBeVisible();
  await button(card, "Permitir uma vez").click();
  await expect(card).toHaveCount(0);
  await expect(button(page, "Enviar pedido")).toBeVisible();
  await expect(log).toHaveJSProperty("scrollTop", 200);
});

test("reveals the JavaScript function for one permission without responding to either", async ({ page }) => {
  const source = `() => {\n  const html = "<div>${"x".repeat(5000)}</div>"\n  return html + "última linha"\n}`;
  await page.evaluate((source) => {
    window.permissionRequests = [
      { title: "Ran python3", full_command: "python3 -V" },
      { title: "evaluate_script", description: "function: () => …", full_function: source },
    ];
  }, source);
  await openDeveloper(page);
  await prompt(page).fill("Inspecione a página");
  await prompt(page).press("Enter");
  const requests = page.getByRole("alert").locator("section");
  const script = requests.filter({ hasText: "evaluate_script" });
  const toggle = script.getByText("Ver função JavaScript completa");
  const full = script.getByRole("region", { name: "Função JavaScript completa" });
  await expect(script.getByText("function: () => …")).toBeVisible();
  await expect(script.getByText("Ver comando completo")).toHaveCount(0);
  await expect(toggle).toBeVisible();
  await expect(full).toHaveCount(0);
  await toggle.click();
  expect(await full.textContent()).toBe(source);
  await expect(page.getByRole("region", { name: "Comando completo" })).toHaveCount(0);
  expect(await page.evaluate(() => window.permissionResponses)).toEqual([]);
  await button(requests.filter({ hasText: "Ran python3" }), "Recusar").click();
  await expect(full).toBeVisible();
  await button(script, "Permitir uma vez").click();
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  expect(await page.evaluate(() => window.permissionResponses)).toEqual([
    { mode: "code", requestId: "permit-1", optionId: null },
    { mode: "code", requestId: "permit-2", optionId: "once" },
  ]);
});

test("navigates a local site without a frame and prepares a DevTools review", async ({ page }) => {
  await openDeveloper(page);
  await prompt(page).fill("Confira o projeto");
  await prompt(page).press("Enter");
  const log = page.getByRole("log");
  const model = page.getByRole("button", { name: /modelo-code/ });
  await expect(log).toContainText("Resposta de code");
  await expect(model).toBeVisible();
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  const address = browser.getByRole("textbox", { name: "URL do servidor local" });
  await expect(address).toBeInViewport({ ratio: 1 });
  await review(page, "browser");
  await address.fill("https://example.com:5173");
  await address.press("Enter");
  await expect(browser.getByRole("alert")).toContainText("URL local");
  expect(await page.evaluate(() => window.browserRequests)).toEqual([]);

  const home = "http://localhost:5173/";
  const products = home + "produtos";
  const share = browser.getByRole("checkbox", { name: /Compartilhar/ });
  const warning = browser.getByText(/a sessão atual de Tarefas é encerrada/);
  await expect(share).toBeChecked();
  await expect(warning).toBeInViewport();
  await share.uncheck();
  await expect(warning).toBeHidden();
  await share.check();
  await browser.getByRole("combobox", { name: "Tamanho da página" }).selectOption("mobile");
  await address.fill(home);
  await button(browser, "Abrir").click();
  await expect(browser.getByRole("img", { name: /Chrome/ })).toBeVisible();
  await expect(model).toBeHidden();
  await expect(log).toContainText("Resposta de code");
  expect(await page.evaluate(() => window.browserRequests)).toEqual([
    { url: home, width: 390, height: 844, share: true },
  ]);
  await address.fill(products);
  await address.press("Enter");
  await browser.getByTitle("Voltar", { exact: true }).click();
  await expect(address).toHaveValue(home);
  await browser.getByTitle("Avançar", { exact: true }).click();
  await expect(address).toHaveValue(products);

  await button(browser, "Inspecionar e corrigir").click();
  await button(browser, "Página inteira").click();
  await expect(prompt(page)).toHaveValue(/Chrome DevTools MCP/);
  await expect(prompt(page)).toHaveValue(/autorização antes de recarregar/);
  expect(await page.evaluate(() => window.prompts.map((p) => p.prompt))).toEqual(["Confira o projeto"]);
  await page.evaluate(() => { window.saveCapture = true; });
  await button(page, "Enviar pedido").click();
  await expect(browser).toContainText("DevTools MCP enviado à sessão");
  await expect(model).toBeVisible();
  await expect(log).toContainText(".braid/preview-studio.png");
  await expect(log.getByRole("img", { name: "Captura do Chrome" })).toBeVisible();
  await button(browser, "Fechar preview local").click();
  await expect(model).toBeHidden();
  await share.uncheck();
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await expect(model).toBeVisible();
  await address.fill(home);
  await button(browser, "Abrir").click();
  await expect(browser).toContainText("Chrome isolado");
  await expect(model).toBeVisible();
  await expect(button(browser, "Inspecionar e corrigir")).toBeHidden();
  expect(await page.evaluate(() => window.browserRequests.at(-1).share)).toBe(false);
});

test("distinguishes ACP mode from Manual and confirms Bypass explicitly", async ({ page }) => {
  const chat = page.getByRole("region", { name: "Chat de Designer" });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await chat.getByTitle("Ver detalhes da sessão ACP").click();
  await expect(chat).toContainText("Permissão solicitada Manual");
  await expect(chat).toContainText("Modo anunciado Code (accept-edits)");
  await button(chat, "Configurar").click();

  const dialog = page.getByRole("dialog", { name: "Configurações" });
  const mode = dialog.getByRole("combobox", { name: "Modo de permissão" });
  const confirm = dialog.getByRole("checkbox", { name: /Confirmo o uso de Bypass/ });
  const save = button(dialog, "Salvar configuração");
  await expect(mode).toHaveValue("manual");
  await expect(mode.getByRole("option")).toHaveText(["Manual", "Edit", "Smart", "Bypass"]);
  await mode.selectOption("bypass");
  await expect(save).toBeDisabled();
  await confirm.scrollIntoViewIfNeeded();
  await review(page, "bypass");
  await confirm.check();
  await expect(save).toBeEnabled();
  await mode.selectOption("edit");
  await expect(confirm).toBeHidden();
  await mode.selectOption("bypass");
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.savedConfigs)).toMatchObject([
    { binary: "devin", args: ["acp"], permissionMode: "bypass" },
  ]);
});

test("migrates a Devin permission flag and never forwards the selector to another agent", async ({ page }) => {
  const settings = page.getByRole("button", { name: "Configurações do Harness ACP e Workspace" });
  await settings.click();
  const mode = page.getByRole("combobox", { name: "Modo de permissão" });
  const args = page.getByLabel("Argumentos", { exact: true });
  const save = button(page, "Salvar configuração");
  await args.fill("acp --sandbox");
  await expect(mode).toBeDisabled();
  await args.fill("acp --cloud");
  await expect(mode).toBeDisabled();
  await args.fill("--permission-mode=dangerous acp");
  await expect(mode).toHaveValue("bypass");
  await expect(save).toBeDisabled();
  await args.fill("--permission-mode smart acp --process-model=in-process");
  await expect(mode).toHaveValue("smart");
  await save.click();
  await expect(mode).toBeHidden();
  expect(await page.evaluate(() => window.savedConfigs[0])).toMatchObject({
    args: ["acp", "--process-model=in-process"], permissionMode: "smart",
  });
  await settings.click();
  await expect(mode).toHaveValue("smart");
  await page.getByLabel("Executável ACP").fill("outro-agente");
  await expect(mode).toBeDisabled();
  await save.click();
  await expect(mode).toBeHidden();
  const config = await page.evaluate(() => window.savedConfigs.at(-1));
  expect(config.binary).toBe("outro-agente");
  expect(config).not.toHaveProperty("permissionMode");
});

test("changing only permissions keeps the browser and transcript but reconnects Code", async ({ page }) => {
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  const address = browser.getByRole("textbox", { name: "URL do servidor local" });
  await address.fill("http://localhost:5173/produtos");
  await button(browser, "Abrir").click();
  await expect(browser.getByRole("img", { name: /Chrome/ })).toBeVisible();
  await prompt(page).fill("Revise os produtos");
  await prompt(page).press("Enter");
  await expect(page.getByRole("log")).toContainText("Resposta de code");

  await page.getByRole("button", { name: "Configurações do Harness ACP e Workspace" }).click();
  await page.getByRole("combobox", { name: "Modo de permissão" }).selectOption("edit");
  await button(page, "Salvar configuração").click();
  await expect(page.getByTitle("Conectar agente", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(address).toHaveValue("http://localhost:5173/produtos");
  await expect(browser.getByRole("img", { name: /Chrome/ })).toBeVisible();
  await expect(page.getByRole("log")).toContainText("Revise os produtos");
  await prompt(page).fill("Confira o console");
  await prompt(page).press("Enter");
  await expect(page.getByRole("button", { name: /modelo-code/ })).toBeVisible();
  await expect(page.getByRole("log").getByText("Resposta de code")).toHaveCount(2);
});

test("opens the browser in isolated mode during a Code turn and upgrades to shared after completion", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await page.evaluate(() => {
    window.devServerPlan = {
      repoPath: "/projects/Loja",
      recommendedId: "root:dev",
      warnings: [],
      targets: [
        {
          id: "root:dev",
          name: "dev",
          framework: "vite",
          frameworkLabel: "Vite",
          packageManager: "pnpm",
          scriptName: "dev",
          scriptCommand: "vite",
          displayCommand: "pnpm run dev",
          cwdRelative: "",
          defaultPort: 5173,
          revision: "rev-vite-isolated",
          trusted: true,
          dependenciesInstalled: true,
          portBlocked: false,
        },
      ],
    };
    window.permissionRequests = [{ title: "Editar App.tsx?" }];
  });

  await openDeveloperStopped(page);
  await button(server(page), "Iniciar Vite").click();
  await expect(server(page).getByText("Vite · :5173", { exact: true })).toBeVisible();

  await page.getByRole("checkbox", { name: "Anexar" }).check();
  await prompt(page).fill("Implemente a página inicial");
  await prompt(page).press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();

  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  const shareToggle = browser.getByRole("checkbox", { name: /Compartilhar/ });
  await expect(shareToggle).toBeChecked();
  await expect(shareToggle).toBeDisabled();
  await expect(browser.getByRole("status")).toContainText("modo isolado");
  await expect(button(browser, "Abrir")).toBeEnabled();
  await expect(button(browser, "Abrir em modo isolado")).toBeEnabled();

  await button(browser, "Abrir em modo isolado").click();
  await expect(browser.getByRole("img", { name: /Chrome/ })).toBeVisible();
  await expect(browser).toContainText("Chrome isolado");
  expect(await page.evaluate(() => window.browserRequests.at(-1))).toMatchObject({
    url: "http://localhost:5173/",
    share: false,
  });

  // While Code agent is still busy, isolated browser supports manual comparison and closing
  // without disrupting the active turn, while upgrade to shared waits for completion.
  const shareBtn = button(browser, "Compartilhar com o agente");
  await expect(shareBtn).toBeDisabled();
  await expect(button(browser, "Inspecionar e corrigir")).toHaveCount(0);
  await expect(button(browser, "Comparar com Figma")).toBeEnabled();
  await button(browser, "Comparar com Figma").click();
  await expect(browser.getByText("Modo comparação", { exact: true })).toBeVisible();
  await button(browser, "Sair da comparação").click();
  await expect(browser.getByRole("img", { name: /Chrome/ })).toBeVisible();

  await button(browser, "Fechar preview local").click();
  await expect(button(browser, "Abrir em modo isolado")).toBeVisible();
  await expect(button(page, "Permitir uma vez")).toBeVisible();

  // Reopen in isolated mode via the URL bar button while still busy, then finish the turn.
  await button(browser, "Abrir").click();
  await expect(browser).toContainText("Chrome isolado");
  await button(page, "Permitir uma vez").click();
  await expect(page.getByRole("log")).toContainText("Resposta de code");

  // Once idle, upgrading to shared attaches Chrome DevTools MCP in-place without relaunching Chrome.
  await expect(shareBtn).toBeEnabled();
  const openCountBeforeUpgrade = await page.evaluate(
    () => window.browserRequests.filter((r) => !r.command).length,
  );
  await shareBtn.click();
  await expect(browser).toContainText("DevTools MCP configurado");
  await expect(shareBtn).toHaveCount(0);
  await expect(button(browser, "Inspecionar e corrigir")).toBeVisible();
  const requestsAfter = await page.evaluate(() => window.browserRequests);
  expect(requestsAfter.filter((r) => !r.command)).toHaveLength(openCountBeforeUpgrade);
  expect(requestsAfter.at(-1)).toEqual({ command: "share_code_browser", id: "browser-1" });

  // Next Code turn automatically negotiates Chrome DevTools MCP on the upgraded tab.
  await prompt(page).fill("Inspecione a página");
  await prompt(page).press("Enter");
  await expect(browser).toContainText("DevTools MCP enviado à sessão");
});

test("blocks manual Figma comparison on an isolated browser while Canvas agent is mutating", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await page.evaluate(() => {
    window.permissionRequests = [{ title: "Atualizar camada no Canvas?" }];
  });
  // Comparing needs an attached screen, and nothing is attached while an agent works.
  await openDeveloper(page);
  await page.getByRole("checkbox", { name: "Anexar" }).check();
  await openDesigner(page);

  await prompt(page).fill("Ajuste o cabeçalho no Canvas");
  await prompt(page).press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();

  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await expect(browser).toContainText("Chrome isolado");
  await expect(button(browser, "Comparar com Figma")).toBeDisabled();
  await expect(button(browser, "Compartilhar com o agente")).toBeDisabled();
  await expect(button(browser, "Fechar preview local")).toBeEnabled();

  await expect(viewSelect(page).locator('option[value="canvas"]')).toContainText("Permissão");
  await openDesigner(page);
  await button(page, "Permitir uma vez").click();
  await expect(page.getByRole("log")).toContainText("Resposta de design");

  await openDeveloper(page);
  await expect(button(browser, "Comparar com Figma")).toBeEnabled();
  await expect(button(browser, "Compartilhar com o agente")).toBeEnabled();
});

const agentSettings = async (page) => {
  await page.getByRole("button", { name: "Configurações do Harness ACP e Workspace" }).click();
  return page.getByRole("dialog", { name: "Configurações" });
};

test("saving Claude Code or Codex installs what is missing, without the details of npm", async ({ page }) => {
  let dialog = await agentSettings(page);
  const save = button(dialog, "Salvar configuração");
  await dialog.getByRole("radio", { name: /Claude Code/ }).check();
  await expect(dialog).toContainText("Ao salvar, o Braid instala o que falta para usar o Claude Code");
  await expect(dialog).toContainText("CLI local detectada");
  await expect(dialog).not.toContainText(/npx|@agentclientprotocol/);

  // With a program of the person there is nothing to install, and the simulator needs none.
  const program = dialog.getByLabel("Executável ACP");
  await program.fill("/opt/bin/claude-agent-acp");
  await expect(dialog).toContainText("Executável manual");
  await expect(dialog).not.toContainText("Será instalado ao salvar");
  await program.fill("");
  await expect(dialog).toContainText("Será instalado ao salvar");
  await dialog.getByRole("checkbox", { name: /Usar simulador local/ }).check();
  await expect(dialog).toContainText("Ainda não instalado");
  await dialog.getByRole("checkbox", { name: /Usar simulador local/ }).uncheck();
  // Looking and testing do not download.
  await button(dialog, "Diagnóstico").click();
  await expect(dialog).toContainText("Salve a configuração para o Braid instalar o que falta");
  expect(await page.evaluate(() => window.installs)).toEqual([]);
  await save.click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.savedConfigs.at(-1)))
    .toMatchObject({ provider: "claude_code", binary: "", args: [], permissionMode: "manual" });

  dialog = await agentSettings(page);
  await expect(dialog).toContainText("Instalado pelo Braid");
  await dialog.getByRole("radio", { name: /Codex/ }).check();
  await dialog.getByRole("combobox", { name: "Modo de permissão" }).selectOption("bypass");
  await expect(save).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /Confirmo o uso de Bypass/ }).check();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.savedConfigs.at(-1))).toMatchObject({ provider: "codex", binary: "", permissionMode: "bypass" });
  expect(await page.evaluate(() => window.installs)).toEqual(["claude_code", "codex"]);
});

test("an install shows that it goes on, can be cancelled and can be tried again", async ({ page }) => {
  await page.evaluate(() => { window.slowInstall = true; });
  const dialog = await agentSettings(page);
  const codex = dialog.getByRole("radio", { name: /Codex/ });
  await codex.check();
  const save = button(dialog, "Salvar configuração");
  const progress = dialog.getByRole("status").filter({ hasText: "Instalando o Codex. Pode levar alguns minutos…" });
  const failure = dialog.getByRole("alert");

  await save.click();
  await expect(progress).toBeVisible();
  await expect(dialog.getByTitle("Tempo de instalação")).toHaveText(/^\d+ s$/);
  await expect(button(dialog, "Instalando…")).toBeDisabled();
  await expect(codex).toBeDisabled();
  await page.evaluate(() => window.finishInstall("Não foi possível instalar o Codex. Sem conexão com o registro do npm. Confira a rede e tente de novo."));
  await expect(failure).toContainText("Confira a rede e tente de novo.");
  await expect(progress).toHaveCount(0);

  await save.click();
  await expect(failure).toHaveCount(0);
  await button(dialog, "Cancelar instalação").click();
  await expect(failure).toHaveText("A instalação do Codex foi cancelada.");
  // Nothing was saved, and the choice is still there.
  await expect(codex).toBeChecked();
  expect(await page.evaluate(() => window.savedConfigs)).toEqual([]);

  await save.click();
  await expect(progress).toBeVisible();
  await page.evaluate(() => window.finishInstall());
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.savedConfigs.length)).toBe(1);
});

test("without Node.js the settings say what to install, and saving tries again", async ({ page }) => {
  await page.addInitScript(() => {
    window.detectedAgents = [
      { provider: "devin", adapterPath: null, cliPath: null, install: null },
      { provider: "claude_code", adapterPath: null, cliPath: null, install: "needs_node" },
      { provider: "codex", adapterPath: null, cliPath: null, install: "needs_node" },
    ];
  });
  await page.reload();
  await button(page, "Abrir projeto").click();
  await page.evaluate(() => { window.slowInstall = true; });
  const dialog = await agentSettings(page);
  await dialog.getByRole("radio", { name: /Claude Code/ }).check();
  await expect(dialog).toContainText("Falta o Node.js");
  await expect(dialog).toContainText("Instale a versão 22 ou mais nova em nodejs.org e salve.");
  const save = button(dialog, "Salvar configuração");
  await save.click();
  const refusal = "O Claude Code precisa do Node.js 22 ou mais novo. Instale em nodejs.org e tente de novo.";
  await page.evaluate((text) => window.finishInstall(text), refusal);
  await expect(dialog.getByRole("alert")).toHaveText(refusal);
  // The person installed Node.js with the window open.
  await save.click();
  await page.evaluate(() => window.finishInstall());
  await expect(dialog).toBeHidden();
});

test("an update of the adapter happens in the connection, without a question", async ({ page }) => {
  await configureAgent(page, /Codex/);
  await page.evaluate(() => { 
    window.openedWorkspace().detectedAgents.find((it) => it.provider === "codex").install = "pending";
    window.slowInstall = true;
  });
  await openDeveloper(page);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  const progress = chat.getByRole("status").filter({ hasText: "Instalando o Codex. Pode levar alguns minutos…" });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await expect(progress).toBeVisible();
  await expect(chat.getByTitle("Tempo de instalação")).toBeVisible();
  await button(chat, "Cancelar").click();
  await expect(page.getByText("A instalação do Codex foi cancelada.")).toBeVisible();
  await expect(progress).toHaveCount(0);

  await prompt(page).fill("Crie um botão");
  await prompt(page).press("Enter");
  await expect(progress).toBeVisible();
  await page.evaluate(() => window.finishInstall());
  await expect(chat.getByTitle("Desconectar agente", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.prompts.length)).toBe(1);
});

const signInCopy = "O Braid usa uma configuração do Codex separada da sua. Entre na conta uma vez. O Codex do terminal não muda.";
const signInCard = (container) => container.getByRole("region", { name: "Entrar no Codex" });
const signIns = (page) => page.evaluate(() => window.signInRequests);

async function configureAgent(page, provider) {
  await page.getByRole("button", { name: "Configurações do Harness ACP e Workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await dialog.getByRole("radio", { name: provider }).check();
  await button(dialog, "Salvar configuração").click();
  await expect(dialog).toBeHidden();
}

async function useCodexWithoutAccount(page) {
  await page.evaluate(() => { window.codexAccount = false; });
  await configureAgent(page, /Codex/);
}

test("Codex asks to sign in once and can be cancelled", async ({ page }) => {
  await useCodexWithoutAccount(page);
  await openDeveloper(page);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  const card = signInCard(chat);
  await expect(card).toHaveCount(0);
  await prompt(page).fill("Crie um botão");
  await prompt(page).press("Enter");
  await expect(chat.getByRole("alert").filter({ hasText: "Entre na sua conta do Codex pelo Braid para continuar." })).toBeVisible();
  await expect(card).toContainText(signInCopy);
  await review(page, "codex-sign-in");

  await button(card, "Entrar").click();
  await expect(button(card, "Entrar")).toBeDisabled();
  await review(page, "codex-sign-in-waiting");
  // The other area shows the same wait, so nobody starts a second one.
  await openDesigner(page);
  const canvas = page.getByRole("region", { name: "Chat de Designer" });
  await canvas.getByTitle("Conectar agente", { exact: true }).click();
  await expect(button(signInCard(canvas), "Cancelar")).toBeVisible();
  await expect(button(signInCard(canvas), "Entrar")).toBeDisabled();
  await openDeveloper(page);
  await button(card, "Cancelar").click();
  await expect(button(card, "Entrar")).toBeEnabled();
  // Giving up is not an error.
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await signIns(page)).toEqual(["start", "cancel"]);

  await button(card, "Entrar").click();
  await page.evaluate(() => window.finishSignIn("O tempo para entrar no Codex acabou. Tente de novo."));
  await expect(card.getByRole("alert")).toHaveText("O tempo para entrar no Codex acabou. Tente de novo.");

  await button(card, "Entrar").click();
  await expect(card.getByRole("alert")).toHaveCount(0);
  await page.evaluate(() => window.finishSignIn());
  await expect(card).toHaveCount(0);
  await expect(chat.getByTitle("Desconectar agente", { exact: true })).toBeVisible();
  expect(await signIns(page)).toEqual(["start", "cancel", "start", "start"]);
  // The request waits for the person: it may no longer be what they want.
  expect(await page.evaluate(() => window.prompts.length)).toBe(0);
  await button(chat, "Editar pedido").click();
  await expect(prompt(page)).toHaveValue("Crie um botão");

  // The account is the same in the other area.
  await openDesigner(page);
  await expect(signInCard(canvas)).toHaveCount(0);
  await canvas.getByTitle("Conectar agente", { exact: true }).click();
  await expect(canvas.getByTitle("Desconectar agente", { exact: true })).toBeVisible();
  expect(await signIns(page)).toHaveLength(4);
});

test("the sign-in to Codex goes on in every page of the chat", async ({ page }) => {
  await useCodexWithoutAccount(page);
  await openDeveloper(page);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  const card = signInCard(chat);
  await chat.getByTitle("Ver detalhes da sessão ACP").click();
  await button(chat, "Conectar agente").last().click();
  await button(card, "Entrar").click();
  for (const title of ["Eventos ACP", "Histórico de chats de Tarefas", "Histórico de chats de Tarefas"]) {
    await chat.getByTitle(title, { exact: true }).click();
    await expect(button(card, "Cancelar")).toBeVisible();
  }
  await expect(prompt(page)).toBeVisible();
  expect(await signIns(page)).toEqual(["start"]);
  await page.evaluate(() => window.finishSignIn());
  await expect(chat.getByTitle("Desconectar agente", { exact: true })).toBeVisible();
});

async function askForSignIn(page) {
  await useCodexWithoutAccount(page);
  await openDeveloper(page);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  return { chat, card: signInCard(chat), connected: chat.getByTitle("Desconectar agente", { exact: true }) };
}

test("another connection error does not end the sign-in to Codex", async ({ page }) => {
  const { chat, card, connected } = await askForSignIn(page);
  await button(card, "Entrar").click();
  await page.evaluate(() => { window.connectFailure = "ACP protocol error: falha qualquer"; window.codexAccount = true; });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await expect(page.getByText("falha qualquer")).toBeVisible();
  await expect(button(card, "Cancelar")).toBeVisible();
  expect(await signIns(page)).toEqual(["start"]);
  // After the login the card has nothing else to ask, even if the connection still fails.
  await page.evaluate(() => window.finishSignIn());
  await expect(card).toHaveCount(0);
  await page.evaluate(() => { window.connectFailure = null; });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await expect(connected).toBeVisible();
});

for (const kind of ["connection", "request"]) {
  test(`the sign-in to Codex reconnects after a ${kind} that was on its way`, async ({ page }) => {
    const { chat, card, connected } = await askForSignIn(page);
    await button(card, "Entrar").click();
    // Refused before the login ends, and delivered after it.
    const answer = await holdAnswer(page, "acp_connect");
    if (kind === "connection") await chat.getByTitle("Conectar agente", { exact: true }).click();
    else {
      await prompt(page).fill("Crie um botão");
      await prompt(page).press("Enter");
    }
    await answer.held();
    await page.evaluate(() => window.finishSignIn());
    await expect(card).toHaveCount(0);
    await answer.release();
    await expect(connected).toBeVisible();
    await expect(card).toHaveCount(0);
    expect(await page.evaluate(() => window.connections)).toBe(3);
    expect(await signIns(page)).toEqual(["start"]);
  });
}

test("a login that Codex still refuses asks again instead of reconnecting forever", async ({ page }) => {
  const { chat, card } = await askForSignIn(page);
  await page.evaluate(() => { window.accountAfterSignIn = false; });
  await button(card, "Entrar").click();
  const answer = await holdAnswer(page, "acp_connect");
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await answer.held();
  await page.evaluate(() => window.finishSignIn());
  await expect(card).toHaveCount(0);
  await answer.release();
  await expect(button(card, "Entrar")).toBeEnabled();
  await twoFrames(page);
  expect(await page.evaluate(() => window.connections)).toBe(3);
  expect(await signIns(page)).toEqual(["start"]);
});

test("the person can start again a sign-in that an earlier page left waiting", async ({ page }) => {
  // The page that started it is gone, and the backend still waits.
  await page.evaluate(() => { window.__TAURI_INTERNALS__.invoke("acp_sign_in", {}).catch(() => {}); });
  const { card, connected } = await askForSignIn(page);
  await button(card, "Entrar").click();
  await expect(button(card, "Cancelar")).toBeVisible();
  await expect.poll(() => signIns(page)).toEqual(["start", "cancel", "start"]);
  await expect(card.getByRole("alert")).toHaveCount(0);
  await page.evaluate(() => window.finishSignIn());
  await expect(connected).toBeVisible();
});

test("giving up while the earlier sign-in still ends does not start another", async ({ page }) => {
  const { card } = await askForSignIn(page);
  const ending = await holdAnswer(page, "acp_cancel_sign_in");
  await button(card, "Entrar").click();
  await ending.held();
  await button(card, "Cancelar").click();
  await ending.release();
  await expect(button(card, "Entrar")).toBeEnabled();
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await signIns(page)).toEqual([]);
});

test("the sign-in to Codex keeps the keyboard in the card", async ({ page }) => {
  const { card } = await askForSignIn(page);
  const enter = button(card, "Entrar");
  // A live region is only announced when it was already there.
  const status = await card.getByRole("status").elementHandle();
  await enter.focus();
  await page.keyboard.press("Enter");
  await expect(button(card, "Cancelar")).toBeVisible();
  await expect(card.getByRole("status")).toHaveText("Conclua o login no navegador.");
  await expect(enter).toBeFocused();
  await expect(enter).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter");
  expect(await signIns(page)).toEqual(["start"]);
  await page.keyboard.press("Tab");
  await expect(button(card, "Cancelar")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button(card, "Cancelar")).toHaveCount(0);
  await expect(enter).toBeFocused();
  expect(await status.evaluate((element) => element.isConnected && element.checkVisibility())).toBe(true);

  // Also when the wait ends by itself.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(button(card, "Cancelar")).toBeFocused();
  await page.evaluate(() => window.finishSignIn("O tempo para entrar no Codex acabou. Tente de novo."));
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(enter).toBeFocused();
});

test("choosing another agent gives up the sign-in to Codex", async ({ page }) => {
  await useCodexWithoutAccount(page);
  await openDeveloper(page);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await button(signInCard(chat), "Entrar").click();
  await configureAgent(page, /Claude Code/);
  await expect(signInCard(chat)).toHaveCount(0);
  expect(await signIns(page)).toEqual(["start", "cancel"]);
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await expect(chat.getByTitle("Desconectar agente", { exact: true })).toBeVisible();
});

test("a session of Codex that loses the account reconnects after the sign-in", async ({ page }) => {
  await useCodexWithoutAccount(page);
  await page.evaluate(() => { window.codexAccount = true; });
  await openDeveloper(page);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await expect(chat.getByTitle("Desconectar agente", { exact: true })).toBeVisible();
  await page.evaluate(() => { window.codexAccount = false; });
  await prompt(page).fill("Crie um botão");
  await prompt(page).press("Enter");
  await button(signInCard(chat), "Entrar").click();
  await page.evaluate(() => window.finishSignIn());
  await expect(signInCard(chat)).toHaveCount(0);
  await expect(chat.getByTitle("Desconectar agente", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.prompts.length)).toBe(1);
});

test("settings and diagnostics point to the account of Codex in Braid", async ({ page }) => {
  await page.evaluate(() => { window.diagnosedLogin = false; });
  await page.getByRole("button", { name: "Configurações do Harness ACP e Workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await dialog.getByRole("radio", { name: /Codex/ }).check();
  const key = dialog.getByLabel(/CODEX_API_KEY/);
  await expect(dialog).toContainText("CODEX_API_KEY (opcional — sem ela, a conta é pedida ao conectar)");
  await expect(key).toHaveAttribute("placeholder", "Deixe vazio para entrar na conta pelo Braid");
  const diagnostic = dialog.getByRole("region", { name: "Diagnóstico do agente" });
  await button(diagnostic, "Diagnóstico").click();
  await expect(diagnostic).toContainText("Login no Braid · Conecte o agente e use Entrar no Codex, no chat.");
  await key.fill("sk-PRIVATE");
  await page.evaluate(() => { window.diagnosedLogin = null; });
  await button(diagnostic, "Diagnóstico").click();
  await expect(diagnostic).toContainText("Login no Braid · Dispensado pela chave de API");
  await expect(dialog).not.toContainText("codex login");
  await expect(dialog).not.toContainText("sk-PRIVATE");
});

test("changes session model inline, updates the composer and persists it to settings", async ({ page }) => {
  await openDeveloper(page);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await chat.getByTitle("Ver detalhes da sessão ACP").click();

  await chat.getByRole("combobox", { name: "Alterar Modelo" }).selectOption("modelo-pro");
  await expect(chat.getByRole("heading", { name: "Modelo Pro" })).toBeVisible();
  await chat.getByRole("combobox", { name: "Alterar Esforço" }).selectOption("high");
  await chat.getByRole("checkbox", { name: "Alterar Modo rápido" }).check();

  expect(await page.evaluate(() => window.configOptionRequests)).toEqual([
    { mode: "code", configId: "model", value: "modelo-pro" },
    { mode: "code", configId: "effort", value: "high" },
    { mode: "code", configId: "fast", value: true },
  ]);

  await button(chat, "Configurar").click();
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await expect(dialog.getByLabel(/Modelo solicitado/)).toHaveValue("modelo-pro");
  await dialog.getByRole("button", { name: "Fechar configurações" }).click();
  await expect(dialog).toBeHidden();

  await chat.getByTitle("Desconectar agente", { exact: true }).click();
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await chat.getByTitle("Voltar à conversa").click();
  await expect(chat.getByTitle("Configurar agente")).toContainText("Modelo Pro");
});

test("keeps chat header, session panel and Tokens free of Devin labels for Claude Code and Codex", async ({ page }) => {
  const settings = page.getByRole("button", { name: "Configurações do Harness ACP e Workspace" });
  const cases = [
    {
      label: /Claude Code/,
      name: "Claude Code",
      adapter: "@agentclientprotocol/claude-agent-acp 1.0.0 · ACP v1",
    },
    {
      label: /Codex/,
      name: "Codex",
      adapter: "@agentclientprotocol/codex-acp 1.0.0 · ACP v1",
    },
  ];

  await openDeveloper(page);
  for (const agent of cases) {
    await settings.click();
    const dialog = page.getByRole("dialog", { name: "Configurações" });
    await dialog.getByRole("radio", { name: agent.label }).check();
    await button(dialog, "Salvar configuração").click();
    await expect(dialog).toBeHidden();

    const chat = page.getByRole("region", { name: "Chat de Tarefas" });
    await chat.getByTitle("Conectar agente", { exact: true }).click();
    const composer = chat.getByTitle("Configurar agente");
    await expect(composer.locator("strong")).toHaveText(agent.name);
    await expect(composer.locator("small")).toHaveText("modelo-code · Médio");

    await chat.getByTitle("Ver detalhes da sessão ACP").click();
    const panel = chat.locator(".session-info > section");
    await expect(panel.first().locator("small").first()).toHaveText(agent.name);
    await expect(panel.filter({ has: page.getByRole("heading", { name: "Conexão" }) })).toContainText(agent.adapter);
    await expect(chat.getByText("@agentclientprotocol")).toHaveCount(1);
    await expect(chat).toContainText("Recursos da sessão");
    await expect(chat).not.toContainText("Devin");
    await chat.getByTitle("Voltar à conversa").click();

    await openDesigner(page, "tokens");
    const tokensView = page.getByRole("region", { name: "Design Tokens e integração com Design System" });
    await expect(tokensView).toBeVisible();
    await expect(tokensView).not.toContainText("Devin");
    await button(tokensView, "Configurar com agente").click();
    const canvasChat = page.getByRole("region", { name: "Chat de Designer" });
    await expect(canvasChat).toBeVisible();
    await expect(canvasChat).toContainText("Configure tokens com o agente");
    await expect(canvasChat).not.toContainText("Devin");
    await button(tokensView, "Ocultar agente").click();
    await openDeveloper(page, "files");
  }
});

test("tells the skills that Braid sent from the ones of the agent", async ({ page }) => {
  await openDeveloper(page);
  await page.evaluate(async () => {
    const { invoke } = window.__TAURI_INTERNALS__;
    const setup = await invoke("get_agent_setup", { scope: { kind: "project" } });
    await invoke("connect_toolkit", { seen: setup.connects });
    window.agentCommands = [
      { name: "review", category: null, description: "Revisa as mudanças", sent: false },
      { name: "$shadcn", category: null, description: "Componentes do shadcn/ui", sent: true },
      { name: "$skill-creator", category: null, description: "Cria skills", sent: false },
    ];
  });
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  await chat.getByTitle("Conectar agente", { exact: true }).click();
  await chat.getByTitle("Ver detalhes da sessão ACP").click();

  const group = (name) => chat.locator(".session-info details").filter({ has: page.locator("summary", { hasText: name }) });
  await expect(group("Skills enviadas pelo Braid").getByRole("listitem", { includeHidden: true }))
    .toHaveText(["shadcnComponentes do shadcn/ui"]);
  await expect(group("Skills do agente").getByRole("listitem", { includeHidden: true }))
    .toHaveText(["$skill-creatorCria skills"]);
  await expect(group("Todos os comandos").getByRole("listitem", { includeHidden: true })).toHaveCount(3);
  await expect(group("Verificações do projeto ligadas")).toHaveCount(1);
  await expect(chat).not.toContainText("Skills do projeto habilitadas");
});

test("marks a baseline and prepares a focused Code update only on request", async ({ page }) => {
  await page.evaluate(() => { window.nestedStrokes = true; });
  await button(page, "Criar tela em branco").click();
  await button(page, "Marcar baseline").click();
  await expect.poll(() => page.evaluate(() => window.testBaseline)).toEqual({ docId: "design", nodeId: "1:1" });
  await page.evaluate(() => {
    window.testDelta.changed = [{ id: "1:2", path: "Checkout / Total", fields: [{ field: "width", before: 42, after: 48 }] }];
  });
  await button(page, "Implementar").click();
  const dialog = page.getByRole("dialog", { name: "Comparar alterações" });
  await expect(dialog).toContainText("42 → 48");
  await button(dialog, "Cancelar").click();
  await expect(dialog).toBeHidden();
  await button(page, "Implementar no código").click();
  await button(dialog, "Usar só alterações").click();
  await expect(prompt(page)).toHaveValue(/Atualize.*Checkout/);
  await expect(page.getByText("Atualizar só alterações do baseline")).toBeVisible();
  await openDesigner(page);
  await page.getByRole("tab", { name: /^Layers/ }).click();
  await page.getByText("Card", { exact: true }).first().click();
  await openDeveloper(page);
  await expect(button(page, "Enviar pedido")).toBeDisabled();
  await prompt(page).press("Enter");
  await expect(prompt(page)).toHaveValue(/Atualize.*Checkout/);
  await expect(page.getByText(/Selecione a camada original/)).toBeVisible();
  await openDesigner(page);
  await page.getByText("Checkout", { exact: true }).first().click();
  await openDeveloper(page);
  expect(await page.evaluate(() => window.prompts)).toEqual([]);
  await button(page, "Enviar pedido").click();
  await expect.poll(() => page.evaluate(() => window.prompts[0])).toMatchObject({
    mode: "code", taskKind: "design_diff", attachFrameDocId: "design", attachFrameNodeId: "1:1",
  });
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  await openDesigner(page);
  await page.getByText("Card", { exact: true }).first().click();
  await openDeveloper(page);
  await page.getByTitle("Reutilizar pedido").click();
  await expect(button(page, "Enviar pedido")).toBeDisabled();
  await page.getByRole("button", { name: /Seleção enviada ao agente/ }).click();
  await page.getByRole("treeitem", { name: /Card/ }).click();
  await expect(button(page, "Enviar pedido")).toBeDisabled();
  await page.getByTitle("Voltar ao modo geral").click();
  await expect(button(page, "Enviar pedido")).toBeEnabled();
  await expect(prompt(page)).toHaveValue(/Atualize.*Checkout/);
});

// The mock reopens `window.projectDocuments` for whatever folder the dialog answers with.
async function openFolder(page, path) {
  await button(page, "Projetos").click();
  await page.evaluate((value) => { window.dialogPath = value; }, path);
  await button(page, "Abrir projeto").click();
  await expect(page.getByTitle(`Trocar repositório de código · ${path}`)).toBeVisible();
}

const shop = "/projects/Loja";
const current = (page, view) => expect(viewSelect(page)).toHaveValue(view === "designer" ? "canvas" : "code");

// A folder that only has the library of the Design System, and an app to run.
async function openApp(page, path) {
  await page.evaluate((folder) => {
    window.projectDocuments = { documents: [{
      id: "ds", name: "Biblioteca.ds.fig", filePath: `${folder}/Biblioteca.ds.fig`, role: "design_system",
      images: {}, components: [], variableCollections: [], variables: [], nodeCount: 0, pages: [],
    }] };
    window.devServerPlans = { [folder]: {
      repoPath: folder, recommendedId: "root:dev", warnings: [],
      targets: [{
        id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite", packageManager: "npm",
        scriptName: "dev", scriptCommand: "vite", displayCommand: "npm run dev", cwdRelative: "",
        defaultPort: 5173, revision: "script-1", trusted: true, dependenciesInstalled: true, portBlocked: false,
      }],
    } };
  }, path);
  await openFolder(page, path);
}

test("reopens each project on its last view, and another project does not inherit it", async ({ page }) => {
  await openDeveloper(page, "components");
  await openFolder(page, "/projects/Blog");
  await current(page, "designer");

  // With a saved view the project opens on it, before the app of the folder is read.
  const reading = await holdAnswer(page, "dev_server_state");
  await openFolder(page, shop);
  await reading.held();
  await current(page, "developer");
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await reading.release();
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");

  await openDesigner(page);
  await openFolder(page, "/projects/Blog");
  await openFolder(page, shop);
  await current(page, "designer");
});

test("a folder with only a library and an app opens for the developer, and remembers the way back", async ({ page }) => {
  await openApp(page, "/projects/Vitrine");
  await current(page, "developer");
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");

  await openFolder(page, shop);
  // A remembered view is on screen before the app is read, while deciding again would wait for it.
  const reading = await holdAnswer(page, "dev_server_state");
  await openApp(page, "/projects/Vitrine");
  await reading.held();
  await current(page, "developer");
  await reading.release();
  await openDesigner(page);
  await openFolder(page, shop);
  await openApp(page, "/projects/Vitrine");
  await current(page, "designer");
});

test("the app found later does not take the focus from a field being written in", async ({ page }) => {
  const reading = await holdAnswer(page, "dev_server_state");
  await openApp(page, "/projects/Vitrine");
  await reading.held();
  await prompt(page).fill("Crie um login");
  await reading.release();
  await expect(bar(page).getByRole("button", { name: "Rodar projeto" }).first()).toBeVisible();
  await twoFrames(page);
  await current(page, "designer");
  await expect(prompt(page)).toBeFocused();
  await expect(prompt(page)).toHaveValue("Crie um login");
});

test("a pending permission only redirects a page without the chat", async ({ page }) => {
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar App.tsx?" }]; });
  await openDeveloper(page);
  await prompt(page).fill("Ajuste o app");
  await prompt(page).press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await button(tools(page), "Componentes").click();
  const ask = async (command) => {
    await page.keyboard.press("Control+k");
    const search = page.getByRole("combobox", { name: "Buscar comando" });
    await search.fill(command);
    await search.press("Enter");
  };
  await ask("arquivos");
  await expect(button(tools(page), "Arquivos")).toHaveAttribute("aria-current", "page");
  await ask("componentes");
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
});

test("remembers a Designer page chosen before the app of a new folder is known", async ({ page }) => {
  const canvasTools = page.getByRole("navigation", { name: "Ferramentas de Designer" });
  const reading = await holdAnswer(page, "dev_server_state");
  await openApp(page, "/projects/Vitrine");
  await reading.held();
  // The view does not change: the project is still on the Designer view that it opened with.
  await button(canvasTools, "Tokens").click();
  await reading.release();
  await current(page, "designer");

  await openFolder(page, shop);
  await openApp(page, "/projects/Vitrine");
  await expect(bar(page).getByRole("button", { name: "Rodar projeto" }).first()).toBeVisible();
  await twoFrames(page);
  await current(page, "designer");
});
