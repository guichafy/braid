import { test, expect, holdAnswer, origin, serveApp, twoFrames, openDeveloper, openDesigner, viewSelect, chooseDesign } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const tools = (page) => page.getByRole("navigation", { name: "Páginas do app" });
const prompt = (page) => page.getByRole("textbox", { name: "Pedido ao agente" });
const experiment = (page) => page.getByLabel("Experimento de Tarefas");

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

test("renders ACP Markdown safely with GFM, highlighted code blocks, and external link handling", async ({
  page,
  violations,
}) => {
  await page.evaluate(() => {
    window.mockAgentReply = [
      "# Resumo da revisão\n\n",
      "## Ajustes aplicados\n\n",
      "### Botão\n\n",
      "#### Detalhes\n\n",
      "Ajustei o **botão principal** e o `padding`.\n\n",
      "- [x] Contraste conferido\n- [ ] Revisar mobile\n- Conferir espaçamento\n\n",
      "> Mantive os tokens do Design System.\n\n",
      "| Propriedade | Valor |\n| --- | --- |\n| `radius` | `8px` |\n",
      new Promise((resolve) => { window.appendTableRow = () => resolve("| `font` | `Inter` |\n\n"); }),
      "Veja a [documentação](https://example.com/ds) e ignore [link inválido](javascript:alert(1)).\n\n",
      "![Captura remota](https://example.com/pixel.png)\n\n",
      "<script>window.xssRan = true</script>\n\n",
      "```tsx\nexport function PrimaryButton() {\n  return <button className=\"btn\">Salvar</button>;\n}\n```\n\n",
      "```\n```\n\n",
      "```braid-token-proposal\n{\"format\":\"shadcn-css-vars\",\"targetFiles\":[\"src/index.css\"],\"mappings\":[]}\n```\n\n",
      "```ts\nconst unclosedStreamingFence = true;",
    ];
    window.replyHold = new Promise((resolve) => { window.finishReply = resolve; });
  });

  await openDeveloper(page);
  const chat = page.getByRole("region", { name: "Chat de Tarefas" });
  const log = chat.getByRole("log");

  await prompt(page).fill("Revise o botão principal");
  await prompt(page).press("Enter");

  const md = log.locator(".agent-md.typeset.typeset-chat").first();
  await expect(md).toBeVisible();
  await expect(log.getByRole("heading", { name: "Resumo da revisão" })).toBeVisible();
  await expect(log.locator("strong", { hasText: "botão principal" })).toBeVisible();
  await expect(log.locator("code.agent-md-inline-code", { hasText: "padding" })).toBeVisible();
  await expect(log.locator("blockquote")).toContainText("Mantive os tokens do Design System.");
  await expect(log.locator("table")).toContainText("radius");
  await expect(log.locator("input[type='checkbox'][checked]")).toHaveCount(1);

  const rows = md.locator("tbody tr");
  const firstCell = rows.first().getByRole("cell").first();
  await expect(rows).toHaveCount(1);
  await expect(firstCell).toHaveCSS("border-top-width", "1px");
  await expect(firstCell).toHaveCSS("border-bottom-width", "0px");
  await page.evaluate(() => window.appendTableRow());
  await expect(rows).toHaveCount(2);
  await expect(firstCell).toHaveCSS("border-top-width", "1px");
  await expect(firstCell).toHaveCSS("border-bottom-width", "0px");
  await expect(rows.last().getByRole("cell").first()).toHaveCSS("border-top-width", "1px");

  const headingStyles = await md.getByRole("heading").evaluateAll((headings) =>
    headings.map((heading) => {
      const { fontSize, color } = getComputedStyle(heading);
      return { size: parseFloat(fontSize), color };
    }),
  );
  const [h1, h2, h3, h4] = headingStyles;
  expect(h1.size).toBeGreaterThan(h2.size);
  expect(h2.size).toBeGreaterThan(h3.size);
  expect(h4.color).not.toBe(h3.color);
  await expect(md.getByRole("listitem").filter({ hasText: "Contraste conferido" })).toHaveCSS("list-style-type", "none");
  await expect(md.getByRole("listitem").filter({ hasText: "Conferir espaçamento" })).toHaveCSS("list-style-type", "disc");
  await expect(md.getByRole("link", { name: "documentação" })).toHaveCSS("display", "inline");
  await expect(md.locator(".agent-code-block.not-typeset")).toBeVisible();
  const emptyCode = md.locator("pre:not(.agent-code-block pre) code");
  await expect(emptyCode).not.toHaveClass(/agent-md-inline-code/);
  await expect(emptyCode).toHaveCSS("border-top-width", "0px");
  await expect(md.locator("p").first()).toHaveCSS("margin-bottom", "0px");

  await expect(log).not.toContainText("unclosedStreamingFence");
  await page.evaluate(() => window.finishReply());

  // Highlighted code block renders hljs spans and preserves exact code.
  const codeBlock = log.locator(".agent-code-block code").first();
  await expect(codeBlock).toHaveAttribute("data-language", "typescript");
  await expect(codeBlock).toHaveAttribute("data-highlighted", "true");
  await expect(codeBlock.locator(".hljs-keyword").first()).toContainText("export");
  await expect(codeBlock).toContainText("export function PrimaryButton()");

  // Safe external link opens via opener plugin without navigating away; unsafe link is inert.
  const safeLink = log.getByRole("link", { name: "documentação" });
  await expect(safeLink).toHaveAttribute("href", "https://example.com/ds");
  await safeLink.click();
  expect(await page.evaluate(() => window.openedPages)).toEqual(["https://example.com/ds"]);
  await expect(log.getByRole("link", { name: "link inválido" })).toHaveCount(0);
  await expect(log).toContainText("link inválido");

  // External image is not fetched as <img>, raw <script> never runs, the internal proposal stays hidden.
  await expect(log.locator("img[src*='example.com']")).toHaveCount(0);
  await expect(log).toContainText("[Imagem: Captura remota]");
  await expect(log).not.toContainText("shadcn-css-vars");
  // A finished answer shows everything, even if the agent never closed its last block.
  await expect(log).toContainText("unclosedStreamingFence");
  expect(await page.evaluate(() => Boolean(window.xssRan))).toBe(false);
  expect(violations).toEqual([]);
});

test("renders syntax highlighted code with aligned line numbers in Tarefas → Arquivos", async ({ page }) => {
  await openDeveloper(page, "files");
  await expect(button(tools(page), "Arquivos")).toHaveAttribute("aria-current", "page");

  await button(page, "src").click();
  await button(page, "Card.tsx").click();

  const source = page.getByRole("region", { name: "Conteúdo do arquivo" });
  const code = source.locator("code");
  await expect(code).toHaveAttribute("data-language", "typescript");
  await expect(code).toHaveAttribute("data-highlighted", "true");
  await expect(code.locator(".hljs-keyword").first()).toContainText("export");
  await expect(source).toContainText("<h1>Produtos</h1>");

  await button(page, "Anexar src/Card.tsx").click();
  await expect(button(page, "Escolher versão de src/Card.tsx")).toBeVisible();

  // Line numbers remain aligned 1:1 with code lines (4 lines including trailing newline).
  const gutter = source.locator("pre").first();
  await expect(gutter).toHaveText("1\n2\n3\n4");
});

test("Inspecionar e corrigir enters visual element selection mode, supports parent traversal, and sends element context to chat", async ({
  page,
}) => {
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });

  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/checkout");
  await button(browser, "Abrir").click();
  const previewImg = browser.getByRole("img", { name: /Chrome/ });
  await expect(previewImg).toBeVisible();

  // Clicking "Inspecionar e corrigir" enters element selection mode without dumping text into the chat yet.
  await button(browser, "Inspecionar e corrigir").click();
  await expect(prompt(page)).toHaveValue("");
  await expect(browser.getByText(/Clique em um componente na página/)).toBeVisible();

  // Escape exits selection mode cleanly.
  await page.keyboard.press("Escape");
  await expect(browser.getByText(/Clique em um componente na página/)).toBeHidden();
  await expect(prompt(page)).toHaveValue("");

  // Re-enter selection mode, hover and click an element on the preview without dispatching page mouse events.
  await button(browser, "Inspecionar e corrigir").click();
  const actionsBeforePick = await page.evaluate(() => window.browserActions.length);
  const box = await previewImg.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.25);
  await expect(browser.locator(".agent-inspect-box")).toBeVisible();

  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.25);
  const actionsAfterPick = await page.evaluate(
    (start) => window.browserActions.slice(start),
    actionsBeforePick,
  );
  expect(actionsAfterPick.includes("mouse")).toBe(false);

  // Selection confirmation bar shows the picked React component and source location.
  await expect(browser.getByText("PrimaryButton · button#checkout-cta", { exact: true })).toBeVisible();
  await expect(browser.locator(".agent-inspect-tag")).toContainText("PrimaryButton · button#checkout-cta · 180×48");
  await expect(browser.getByText("src/components/PrimaryButton.tsx:42:7", { exact: true })).toBeVisible();
  await expect(prompt(page)).toHaveValue("");

  // Walk up to parent element and confirm parent button disables at root.
  const parentBtn = button(browser, "Subir ao pai");
  await expect(parentBtn).toBeEnabled();
  await parentBtn.click();
  await expect(browser.getByText("CheckoutForm · section.checkout-card", { exact: true })).toBeVisible();
  await expect(browser.getByText("src/components/CheckoutForm.tsx:18:5", { exact: true })).toBeVisible();
  await expect(parentBtn).toBeDisabled();

  // Pick another element and send it to the chat input box (without auto-sending to the agent).
  await button(browser, "Escolher outro").click();
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.25);
  await expect(browser.getByText("PrimaryButton · button#checkout-cta", { exact: true })).toBeVisible();

  await button(browser, "Enviar para o chat").click();
  await expect(browser.getByText(/Clique em um componente na página/)).toBeHidden();
  await expect(prompt(page)).toHaveValue(/elemento selecionado/i);
  await expect(prompt(page)).toHaveValue(/PrimaryButton/);
  await expect(prompt(page)).toHaveValue(/CheckoutPage > CheckoutForm > PrimaryButton/);
  await expect(prompt(page)).toHaveValue(/src\/components\/PrimaryButton\.tsx:42:7/);
  await expect(prompt(page)).toHaveValue(/button#checkout-cta/);
  await expect(prompt(page)).toHaveValue(/180 × 48 px/);
  await expect(prompt(page)).toHaveValue(/http:\/\/localhost:5173\/checkout/);
  // Must stay in the input box for human review/edit before sending.
  expect(await page.evaluate(() => window.prompts)).toEqual([]);
});

test("keeps the text after a code block that shares its line with a list item, and copies code as written", async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.copied = text; } } });
    window.mockAgentReply = "1. ```js\n   const a = 1;\n\n\n   const b = 2;\n   ```\n2. Depois rode o projeto.\n\nTudo pronto.";
  });
  await openDeveloper(page);
  await prompt(page).fill("Como rodo?");
  await prompt(page).press("Enter");

  const log = page.getByRole("region", { name: "Chat de Tarefas" }).getByRole("log");
  await expect(log).toContainText("Depois rode o projeto.");
  await expect(log).toContainText("Tudo pronto.");
  await button(log, "Copiar código js").click();
  expect(await page.evaluate(() => window.copied)).toBe("const a = 1;\n\n\nconst b = 2;");
});

test("element selection never types in the page nor scrolls it away from the chosen element", async ({ page }) => {
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/checkout");
  await button(browser, "Abrir").click();
  const preview = browser.getByRole("img", { name: /Chrome/ });
  await expect(preview).toBeVisible();
  const sent = () => page.evaluate(() => window.browserActions.filter((kind) => kind !== "frame"));

  await button(browser, "Inspecionar e corrigir").click();
  await preview.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("a");
  await preview.evaluate((img) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "colado");
    img.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  expect(await sent()).toEqual([]);

  // The page may scroll while looking for the element, but not once it was chosen.
  await preview.hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(sent).toEqual(["mouse"]);
  await preview.click();
  await expect(button(browser, "Enviar para o chat")).toBeVisible();
  await page.mouse.wheel(0, 120);
  await button(browser, "Subir ao pai").click();
  await expect(browser.getByText("CheckoutForm · section.checkout-card", { exact: true })).toBeVisible();
  expect(await sent()).toEqual(["mouse"]);
});

test("Inspecionar e corrigir from the chat leaves an open comparison and starts the selection", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await button(page, "Implementar").click();
  await expect(viewSelect(page)).toHaveValue("code");
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("Tamanho da página").selectOption("frame");
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await button(browser, "Comparar com Figma").click();
  await expect(browser.getByText("Modo comparação", { exact: true })).toBeVisible();

  await openDeveloper(page, "files");
  await button(page.getByRole("region", { name: "Chat de Tarefas" }), "Inspecionar e corrigir").click();
  await expect(browser.getByText("Modo comparação", { exact: true })).toHaveCount(0);
  await expect(browser.getByText(/Clique em um componente na página/)).toBeVisible();
});

test("freezing releases on escape and failure, and sending diagnostics preserves the draft", async ({ page }) => {
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await page.evaluate(() => { window.previewDiagnostics = [{id: 1, kind: "TypeError", line: 12, column: 3}]; });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173");
  await button(browser, "Abrir").click();
  await button(browser, "Inspecionar e corrigir").click();
  await button(browser, "Congelar").click();
  await expect.poll(() => page.evaluate(() => window.pickerFrozen)).toBe(true);
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => window.pickerFrozen)).toBe(false);
  await button(browser, "Inspecionar e corrigir").click();
  await button(browser, "Congelar").click();
  await expect.poll(() => page.evaluate(() => window.pickerFrozen)).toBe(true);
  await page.evaluate(() => { window.inspectFailure = true; });
  await browser.getByRole("img", { name: /Chrome/ }).click();
  await expect.poll(() => page.evaluate(() => window.pickerFrozen)).toBe(false);
  await expect(button(browser, "Inspecionar e corrigir")).toHaveAttribute("aria-pressed", "false");
  await prompt(page).fill("Meu próximo pedido");
  await button(browser, "Diagnósticos da prévia (1)").click();
  await button(browser, "Enviar erros ao agente").click();
  await expect.poll(() => page.evaluate(() => window.prompts)).toEqual([
    expect.objectContaining({ mode: "code", attachFrameDocId: null, attachFrameNodeId: null,
      prompt: expect.stringMatching(/TypeError · linha 12, coluna 3/) }),
  ]);
  await expect(prompt(page)).toHaveValue("Meu próximo pedido");
});

test("capturing the local page opens a dirty editable Canvas document", async ({page}) => {
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173");
  await button(browser, "Abrir").click();
  await button(browser, "Capturar tela para o Canvas").click();
  await expect(page.getByRole("textbox", { name: "Nome da camada" })).toHaveValue("Captura local");
  await expect(page.getByRole("tab", {name: /^Layers/})).toHaveAttribute("aria-selected", "true");
});

test("live responsive previews keep the original browser viewport", async ({page}) => {
  await openDeveloper(page, "app");
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173");
  await button(browser, "Abrir").click();
  await button(browser, "Prévias lado a lado").click();
  await expect(browser.getByRole("img", { name: /Prévia em/ })).toHaveCount(3);
  await browser.getByLabel("Largura · Desktop").fill("1280");
  await button(browser, "Aplicar").click();
  await expect(browser.getByRole("img", { name: /Desktop com 1280/ })).toBeVisible();
  await button(browser, "Tela única").click();
  await expect(browser.getByRole("img", {name: /Página interativa/})).toBeVisible();
  expect(await page.evaluate(() => window.browserActions.includes("resize"))).toBe(false);
  await expect.poll(() => page.evaluate(() => window.gridRequests.at(-1))).toEqual([]);
});

test("Code checkpoint confirmation lists the diff and respects cancellation", async ({page}) => {
  await page.evaluate(() => {
    window.confirmAnswer = false;
    window.checkpoint = { id: "turn-one", files: [{path: "src/Buy.tsx", kind: "modified"}] };
  });
  await openDeveloper(page);
  await prompt(page).fill("Ajuste a ação");
  await prompt(page).press("Enter");
  await button(page, "Restaurar ponto anterior").click();
  await expect.poll(() => page.evaluate(() => window.confirmRequests[0]?.message)).toContain("Alterado · src/Buy.tsx");
  expect(await page.evaluate(() => window.restoredCheckpoint)).toBeUndefined();
  await page.evaluate(() => { window.confirmAnswer = true; });
  await button(page, "Restaurar ponto anterior").click();
  await expect(page.getByText("Arquivos restaurados.")).toBeVisible();
  expect(await page.evaluate(() => window.restoredCheckpoint)).toBe("turn-one");
});

test("the experiment bar only appears for one that already exists", async ({page}) => {
  const bar = experiment(page);
  const status = await holdAnswer(page, "code_experiment_status");
  await openDeveloper(page);
  await status.held();
  await status.release();
  await expect(bar).toHaveCount(0);
  await expect(page.getByText(/worktree isolado/i)).toHaveCount(0);

  await page.addInitScript(() => { window.resumeExperiment = true; });
  await page.reload();
  await button(page, "Abrir projeto").click();
  await openDeveloper(page);
  await expect(bar).toContainText("As tarefas substituíram os experimentos.");
  await expect(button(bar, "Retomar experimento")).toBeVisible();
  await expect(button(bar, "Descartar worktree")).toBeVisible();
});

test("the isolated Code environment requires review to apply or discard", async ({page}) => {
  await page.evaluate(() => {
    window.resumeExperiment = true;
    window.experimentFiles = [
      { path: ".braid/design-systems.json", kind: "modified" },
      { path: "new.tsx", kind: "added" },
    ];
    window.confirmAnswer = true;
  });
  await openDeveloper(page);
  await button(page, "Retomar experimento").click();
  await expect(button(page, "Aplicar no projeto original")).toBeVisible();
  await expect(experiment(page)).toContainText("As tarefas substituíram os experimentos.");
  await page.evaluate(() => { window.confirmAnswer = false; });
  await button(page, "Descartar worktree").click();
  await expect.poll(() => page.evaluate(() => window.confirmRequests.at(-1)?.message)).toContain("Criado · new.tsx");
  expect(await page.evaluate(() => window.experimentActions)).toEqual(["start"]);
  await page.evaluate(() => { window.confirmAnswer = true; });
  await button(page, "Aplicar no projeto original").click();
  await expect(experiment(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.confirmRequests.at(-1)?.message)).toContain("Alterado · .braid/design-systems.json");
  expect(await page.evaluate(() => window.experimentActions)).toEqual(["start", "apply"]);
});

test("an unreadable worktree blocks apply and needs explicit confirmation to discard without review", async ({page}) => {
  await page.evaluate(() => {
    window.resumeExperiment = true;
    window.confirmAnswer = true;
  });
  await openDeveloper(page);
  await button(page, "Retomar experimento").click();
  await expect(button(page, "Aplicar no projeto original")).toBeVisible();
  await page.evaluate(() => { window.experimentReviewError = "O arquivo excede o limite de 256 MiB."; });
  await button(page, "Aplicar no projeto original").click();
  await expect(page.getByRole("alert").filter({ hasText: "256 MiB" })).toContainText("A aplicação foi bloqueada.");
  await page.evaluate(() => { window.confirmAnswer = false; });
  await button(page, "Descartar worktree").click();
  await expect.poll(() => page.evaluate(() => window.confirmRequests.at(-1)?.message)).toContain("Todas as alterações da cópia serão perdidas.");
  expect(await page.evaluate(() => window.experimentActions)).toEqual(["start"]);
  await page.evaluate(() => { window.confirmAnswer = true; });
  await button(page, "Descartar worktree").click();
  await expect(experiment(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.experimentActions)).toEqual(["start", "discardWithoutReview"]);
});

test("a worktree that fails to resume can be discarded without leaving the original project", async ({page}) => {
  await page.evaluate(() => {
    window.resumeExperiment = true;
    window.experimentReviewError = "A configuração dos perfis de Design System é inválida.";
    window.confirmAnswer = true;
  });
  await openDeveloper(page);
  await prompt(page).fill("Rascunho da origem");
  await button(page, "Retomar experimento").click();
  await expect(page.getByRole("alert").filter({ hasText: "Design System" })).toBeVisible();
  await expect(button(page, "Aplicar no projeto original")).toHaveCount(0);
  await page.evaluate(() => { window.confirmAnswer = false; });
  await button(page, "Descartar worktree").click();
  await expect.poll(() => page.evaluate(() => window.confirmRequests.at(-1)?.title)).toBe("Descartar sem revisão");
  expect(await page.evaluate(() => window.confirmRequests.at(-1).message)).not.toContain("serão encerrados");
  expect(await page.evaluate(() => window.experimentActions)).toBeUndefined();
  await expect(button(page, "Retomar experimento")).toBeVisible();
  await page.evaluate(() => { window.confirmAnswer = true; });
  await button(page, "Descartar worktree").click();
  await expect(experiment(page)).toHaveCount(0);
  await expect(prompt(page)).toHaveValue("Rascunho da origem");
  expect(await page.evaluate(() => window.experimentActions)).toEqual(["discardWithoutReview"]);
});

const chat = (page) => page.getByRole("region", { name: "Chat de Tarefas" });
const appPage = (page) => page.getByRole("region", { name: "App local" });
const address = (page) => appPage(page).getByLabel("URL do servidor local");
const collapse = (page) => page.getByRole("button", { name: "Recolher conversa", exact: true });
const expand = (page) => page.getByRole("button", { name: "Mostrar conversa", exact: true });
const width = async (locator) => (await locator.boundingBox()).width;
const viteServer = {
  targets: [{ id: "root:dev", label: "dev · vite", framework: "vite", frameworkLabel: "Vite", packageDir: "",
    command: "vite", scriptCommand: "vite", packageManager: "npm", scriptName: "dev", trusted: false }],
  recommendedTargetId: "root:dev",
};
const newScreen = "Crie uma tela nova no app, com página e endereço próprios, usando os componentes do projeto. A tela é ";
const changeScreen = "Na tela aberta no app, mude ";

/** Chooses the folder and creates the project "Vitrine" named in the dialog. */
async function createIn(page, folder) {
  await page.evaluate((path) => { window.dialogPath = path; }, folder);
  await page.getByLabel("Local da nova pasta").click();
  await button(page, "Criar projeto").click();
  await expect(page.getByTitle(`Trocar repositório de código · ${folder}/Vitrine`)).toBeVisible();
}

/** How far the message field stays from the bottom of the panel. */
async function emptyBelowComposer(page) {
  const panel = await page.getByRole("complementary", { name: "Assistente de implementação" }).boundingBox();
  const composer = await chat(page).locator(".agent-compose").boundingBox();
  const project = await page.getByRole("region", { name: "Arquivos do projeto", exact: true }).boundingBox();
  expect(project.height).toBeLessThan(44);
  expect(Math.round(panel.y + panel.height - project.y - project.height)).toBe(0);
  return Math.abs(Math.round(project.y - composer.y - composer.height));
}

test("the conversation fills the height, with the message field at the bottom", async ({ page }) => {
  await openDeveloper(page);
  await expect(prompt(page)).toBeVisible();
  expect(await emptyBelowComposer(page)).toBeLessThanOrEqual(1);
});

test("collapsing the conversation gives its width to the app and keeps the draft and the running answer", async ({ page }) => {
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.finishReply = resolve; }); });
  await openDeveloper(page);
  await prompt(page).fill("Primeiro pedido");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await prompt(page).fill("Rascunho do próximo");
  const before = await width(appPage(page));

  await collapse(page).click();
  await expect(chat(page)).toBeHidden();
  await expect(expand(page)).toBeFocused();
  expect(await width(appPage(page))).toBeGreaterThan(before + 250);

  // Also reachable on Arquivos, and it stays collapsed across pages and views.
  await openDeveloper(page, "files");
  await expect(expand(page)).toBeVisible();
  await openDeveloper(page, "components");
  await expect(expand(page)).toBeHidden();
  await openDesigner(page);
  await expect(expand(page)).toBeHidden();
  await openDeveloper(page, "app");

  await page.evaluate(() => window.finishReply());
  await expand(page).press("Enter");
  await expect(collapse(page)).toBeFocused();
  await expect(chat(page).getByRole("log")).toContainText("Concluído");
  await expect(prompt(page)).toHaveValue("Rascunho do próximo");
  expect(await width(appPage(page))).toBe(before);
});

test("a permission request opens the collapsed conversation again", async ({ page }) => {
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar App.tsx?" }]; });
  await openDeveloper(page);
  const connection = await holdAnswer(page, "acp_connect");
  await prompt(page).fill("Ajuste o título");
  await prompt(page).press("Enter");
  await connection.held();
  await collapse(page).click();
  await connection.release();
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  // The focused button went away with the rail.
  await expect(collapse(page)).toBeFocused();

  // Collapsing with a request still open is possible; coming back to the view shows it.
  await collapse(page).click();
  await openDesigner(page);
  await openDeveloper(page);
  await expect(button(page, "Permitir uma vez")).toBeVisible();
});

test("a permission request that opens the conversation leaves the focus where the person is", async ({ page }) => {
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar App.tsx?" }]; });
  await openDeveloper(page);
  const connection = await holdAnswer(page, "acp_connect");
  await prompt(page).fill("Ajuste o título");
  await prompt(page).press("Enter");
  await connection.held();
  await collapse(page).click();
  await address(page).focus();
  await connection.release();
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await expect(address(page)).toBeFocused();
});

test("collapsing keeps the reading position and the attachment", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await page.evaluate(() => {
    window.mockAgentReply = Array.from({ length: 80 }, (_, line) => `Parágrafo ${line}.\n\n`).join("");
  });
  await openDeveloper(page);
  const attach = chat(page).getByRole("checkbox", { name: "Anexar" });
  await attach.check();
  await prompt(page).fill("Explique");
  await prompt(page).press("Enter");
  const log = chat(page).getByRole("log");
  await expect(log).toContainText("Concluído");
  await log.evaluate((element) => { element.scrollTop = 200; });
  await twoFrames(page);

  await collapse(page).click();
  await expand(page).click();
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(200);
  await expect(attach).toBeChecked();
});

test("the inspection action stays at the right with and without the comparison", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await address(page).fill("http://localhost:5173");
  await button(appPage(page), "Abrir").click();
  const inspect = button(appPage(page), "Inspecionar e corrigir");
  const fromRight = async () => {
    const [bar, action] = await Promise.all([appPage(page).boundingBox(), inspect.boundingBox()]);
    return Math.round(bar.x + bar.width - action.x - action.width);
  };
  await expect(inspect).toBeVisible();
  await attachBox(page).check();
  await expect(button(appPage(page), "Comparar com Figma")).toBeVisible();
  const before = await fromRight();
  await chat(page).getByRole("checkbox", { name: "Anexar" }).uncheck();
  await expect(button(appPage(page), "Comparar com Figma")).toHaveCount(0);
  expect(await fromRight()).toBe(before);
});

test("a text prepared for the chat opens the collapsed conversation, with the caret in the message", async ({ page }) => {
  await openDeveloper(page, "files");
  await button(page, "src").click();
  await button(page, "Card.tsx").click();
  await collapse(page).click();
  await button(page, "Pedir ao agente").click();
  await expect(prompt(page)).toHaveValue(/Card\.tsx/);
  await expect(prompt(page)).toBeFocused();
});

test("entering another project starts with the conversation open", async ({ page }) => {
  await openDeveloper(page);
  await collapse(page).click();
  await button(page, "Projetos").click();
  await chooseDesign(page, "Em branco");
  await page.getByLabel("Nome do projeto").fill("Vitrine");
  await createIn(page, "/projects");
  await openDeveloper(page);
  await expect(prompt(page)).toBeVisible();
  await expect(expand(page)).toHaveCount(0);
});

test("without an attached screen the suggestions start from the app, and nothing compares with Figma", async ({ page }) => {
  await openDeveloper(page);
  const log = chat(page).getByRole("log");
  for (const name of ["Explorar projeto", "Revisar mapeamentos", "Implementar em três etapas"]) {
    await expect(button(log, name)).toHaveCount(0);
  }
  await button(log, "Criar uma tela").click();
  await expect(prompt(page)).toHaveValue(newScreen);
  await expect(prompt(page)).toBeFocused();
  // The person completes the sentence.
  await prompt(page).pressSequentially("de login");
  await expect(prompt(page)).toHaveValue(newScreen + "de login");
  await button(log, "Mudar esta tela").click();
  await expect(prompt(page)).toHaveValue(changeScreen);
  await expect(prompt(page)).toBeFocused();
  await prompt(page).pressSequentially("o título");
  await expect(prompt(page)).toHaveValue(changeScreen + "o título");

  await address(page).fill("http://localhost:5173");
  await button(appPage(page), "Abrir").click();
  await expect(button(appPage(page), "Inspecionar e corrigir")).toBeVisible();
  await expect(button(appPage(page), "Comparar com Figma")).toHaveCount(0);
});

test("with an attached screen the suggestions and the comparison are the ones from Figma", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  const log = chat(page).getByRole("log");
  await attachBox(page).check();
  await expect(button(log, "Implementar tela")).toBeVisible();
  await expect(button(log, "Implementar em três etapas")).toBeVisible();
  await expect(button(log, "Criar uma tela")).toHaveCount(0);
  await address(page).fill("http://localhost:5173");
  await button(appPage(page), "Abrir").click();
  await expect(button(appPage(page), "Comparar com Figma")).toBeEnabled();

  // Unticking "Anexar" leaves no screen attached, and the new suggestions do not attach it again.
  const attach = chat(page).getByRole("checkbox", { name: "Anexar" });
  await attach.uncheck();
  await expect(button(appPage(page), "Comparar com Figma")).toHaveCount(0);
  await button(log, "Criar uma tela").click();
  await expect(attach).not.toBeChecked();
});

test("the next project does not inherit an attached screen", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await chat(page).getByRole("checkbox", { name: "Anexar" }).check();
  // The blank screen was never saved.
  await page.evaluate(() => { window.confirmAnswer = true; });
  await button(page, "Projetos").click();
  await chooseDesign(page, "Em branco");
  await page.getByLabel("Nome do projeto").fill("Vitrine");
  await createIn(page, "/projects");
  await openDeveloper(page);
  await expect(attachBox(page)).toBeEnabled();
  await expect(attachBox(page)).not.toBeChecked();
  await openSite(page);
  await expect(button(appPage(page), "Comparar com Figma")).toHaveCount(0);
});

/** A new page, so that the project is read for the first time. */
async function openProjectWithServer(page, before = async () => {}) {
  await page.goto(origin);
  await page.evaluate((plan) => { window.devServerPlan = plan; }, viteServer);
  await before();
  await button(page, "Abrir projeto").click();
  await openDeveloper(page);
}

test("opening Tarefas leaves the focus alone when there is an app to run", async ({ page }) => {
  await openProjectWithServer(page);
  await expect(button(appPage(page), "Rodar projeto")).toBeVisible();
  await twoFrames(page);
  await expect(address(page)).not.toBeFocused();
});

// Every read is held, because entering Tarefas asks again while the first one waits.
async function holdProjectReads(page) {
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    const released = new Promise((resolve) => { window.releaseReads = resolve; });
    tauri.invoke = async (name, ...args) => {
      const answer = invoke(name, ...args);
      if (name !== "dev_server_state") return answer;
      window.readAsked = true;
      await released;
      return answer;
    };
  });
  return async () => {
    await page.evaluate(() => window.releaseReads());
    await twoFrames(page);
  };
}
const asked = (page) => expect.poll(() => page.evaluate(() => window.readAsked)).toBe(true);

test("the address waits for the project to be read before taking the focus", async ({ page }) => {
  let release;
  await openProjectWithServer(page, async () => { release = await holdProjectReads(page); });
  await asked(page);
  await expect(address(page)).not.toBeFocused();
  await release();
  await expect(button(appPage(page), "Rodar projeto")).toBeVisible();
  await expect(address(page)).not.toBeFocused();
});

test("with no app to run, the address takes the focus once the project is read", async ({ page }) => {
  await page.goto(origin);
  const release = await holdProjectReads(page);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page);
  await asked(page);
  await expect(address(page)).not.toBeFocused();
  await release();
  await expect(address(page)).toBeFocused();
});

/** Opens a project whose only document is the Design System library, as one created from code. */
async function openLibraryProject(page) {
  await page.goto(origin);
  await page.evaluate(() => {
    const node = (id, nodeType, name, children) => ({
      docId: "ds", id, nodeType, name, width: 1440, height: 900, x: 0, y: 0, rotation: 0, opacity: 1, visible: true,
      fills: [], strokes: [], effects: [], children, boundVariables: {}, variantProperties: {},
    });
    window.projectDocuments = {
      documents: [{
        id: "ds", name: "Biblioteca.ds.fig", filePath: "/projects/Loja/Biblioteca.ds.fig", role: "design_system",
        images: {}, components: [], variableCollections: [], variables: [], nodeCount: 2,
        pages: [node("1:0", "CANVAS", "Componentes", [node("1:1", "FRAME", "Botões", [])])],
      }],
    };
  });
  await button(page, "Abrir projeto").click();
  await openDeveloper(page);
}

const attachBox = (page) => chat(page).getByRole("checkbox", { name: "Anexar" });
const lastPrompt = (page) => page.evaluate(() => window.prompts.at(-1));
const openSite = async (page) => {
  await address(page).fill("http://localhost:5173");
  await button(appPage(page), "Abrir").click();
  await expect(button(appPage(page), "Inspecionar e corrigir")).toBeVisible();
};

test("a frame of the library is not an attached screen, and is not attached by itself", async ({ page }) => {
  await openLibraryProject(page);
  const log = chat(page).getByRole("log");
  await expect(attachBox(page)).toBeEnabled();
  await expect(attachBox(page)).not.toBeChecked();
  await expect(button(log, "Criar uma tela")).toBeVisible();
  await expect(button(log, "Implementar tela")).toHaveCount(0);
  await expect(log.getByRole("heading", { name: "Explore o projeto" })).toBeVisible();
  await openSite(page);
  await expect(button(appPage(page), "Comparar com Figma")).toHaveCount(0);

  // A text prepared about a file of the repository does not bring the library along.
  await openDeveloper(page, "files");
  await button(page, "src").click();
  await button(page, "Card.tsx").click();
  await button(page, "Pedir ao agente").click();
  await expect(prompt(page)).toHaveValue(/Card\.tsx/);
  await expect(attachBox(page)).not.toBeChecked();
  await prompt(page).press("Enter");
  await expect.poll(() => lastPrompt(page)).toMatchObject({ attachFrameNodeId: null });
});

test("a library layer ticked on purpose goes with the request without becoming a screen", async ({ page }) => {
  await openLibraryProject(page);
  await attachBox(page).check();
  await expect(button(chat(page).getByRole("log"), "Criar uma tela")).toBeVisible();
  await openSite(page);
  await expect(button(appPage(page), "Comparar com Figma")).toHaveCount(0);
  await prompt(page).fill("Ajuste o botão");
  await prompt(page).press("Enter");
  await expect.poll(() => lastPrompt(page)).toMatchObject({ attachFrameDocId: "ds", attachFrameNodeId: "1:1" });
  // The layer goes, but it is not measured against the page.
  expect((await lastPrompt(page)).visualReference).toBeNull();
});

test("the wand does not offer to implement a frame of the library", async ({ page }) => {
  await openLibraryProject(page);
  await prompt(page).fill("Primeiro pedido");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Concluído");
  await button(chat(page), "Sugestões de pedido").click();
  await expect(button(chat(page), "Explorar projeto")).toBeVisible();
  await expect(button(chat(page), "Revisar mapeamentos")).toBeVisible();
  await expect(button(chat(page), "Implementar tela")).toHaveCount(0);
  await expect(button(chat(page), "Implementar em três etapas")).toHaveCount(0);
});

test("sending an inspected element keeps the screen unticked and the inspection available", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await openSite(page);
  await attachBox(page).uncheck();
  await appPage(page).getByLabel("Tamanho da página").selectOption("mobile");
  const inspect = button(appPage(page), "Inspecionar e corrigir");
  await inspect.click();
  await appPage(page).getByRole("img", { name: /Chrome/ }).click();
  await button(appPage(page), "Enviar para o chat").click();
  await expect(prompt(page)).toHaveValue(/elemento selecionado/i);
  await expect(attachBox(page)).not.toBeChecked();
  await expect(appPage(page).getByText("A medição 1:1 requer")).toHaveCount(0);
  await expect(inspect).toBeEnabled();
});

test("without an attached screen the inspection does not ask for the 1:1 size", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await openSite(page);
  await attachBox(page).check();
  const inspect = button(appPage(page), "Inspecionar e corrigir");
  const notice = appPage(page).getByText("A medição 1:1 requer");
  await appPage(page).getByLabel("Tamanho da página").selectOption("mobile");
  await expect(notice).toBeVisible();
  await expect(inspect).toBeDisabled();

  await attachBox(page).uncheck();
  await expect(notice).toHaveCount(0);
  await inspect.click();
  await expect(inspect).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(inspect).toHaveAttribute("aria-pressed", "false");

  // Also when it is asked from the chat.
  await openDeveloper(page, "files");
  await button(chat(page), "Criar uma tela").click();
  await button(chat(page).getByRole("log"), "Inspecionar e corrigir").click();
  await expect(inspect).toHaveAttribute("aria-pressed", "true");
});

test("unticking the attachment ends an open comparison", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await openSite(page);
  await attachBox(page).check();
  await button(appPage(page), "Comparar com Figma").click();
  const comparison = appPage(page).getByText("Modo comparação", { exact: true });
  await expect(comparison).toBeVisible();
  await attachBox(page).uncheck();
  await expect(comparison).toHaveCount(0);
  await attachBox(page).check();
  await expect(button(appPage(page), "Comparar com Figma")).toBeVisible();
  await expect(comparison).toHaveCount(0);
});

test("sending the errors to the agent opens the collapsed conversation", async ({ page }) => {
  await openDeveloper(page);
  await page.evaluate(() => { window.previewDiagnostics = [{ id: 1, kind: "TypeError", line: 12, column: 3 }]; });
  await openSite(page);
  await collapse(page).click();
  await button(appPage(page), "Diagnósticos da prévia (1)").click();
  await button(appPage(page), "Enviar erros ao agente").click();
  await expect(chat(page).getByRole("log")).toContainText("Verifique estes erros da prévia");
});

test("a message being written keeps the focus when the App page opens", async ({ page }) => {
  await openDeveloper(page, "files");
  await prompt(page).fill("Rascunho");
  await prompt(page).press("Control+5");
  await expect(address(page)).toBeVisible();
  await twoFrames(page);
  await expect(prompt(page)).toBeFocused();
});

test("a message being written keeps the focus when the project read ends", async ({ page }) => {
  await page.goto(origin);
  const release = await holdProjectReads(page);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "files");
  await prompt(page).focus();
  await prompt(page).press("Control+5");
  await asked(page);
  await release();
  await expect(prompt(page)).toBeFocused();
});

test("focus moved while the project is read stays where it was moved", async ({ page }) => {
  await page.goto(origin);
  const release = await holdProjectReads(page);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page);
  await asked(page);
  await prompt(page).focus();
  await release();
  await expect(prompt(page)).toBeFocused();
});

test("asking to implement a library layer from Designer attaches it", async ({ page }) => {
  await openLibraryProject(page);
  await openDesigner(page, "canvas");
  await button(page, "Implementar").click();
  await expect(prompt(page)).toHaveValue(/Implemente “Botões”/);
  await expect(attachBox(page)).toBeChecked();
});

/** A request of the app that goes without the screen: configuring the tokens in the repository. */
async function prepareTokensRequest(page) {
  await openDesigner(page, "tokens");
  // The panel of the agent stays open from one visit to the next.
  const agent = page.getByRole("region", { name: "Chat de Designer" });
  if (!await agent.isVisible()) await button(page, "Configurar com agente").click();
  const option = button(agent, "Configurar tokens no repositório (em Tarefas)");
  if (!await option.isVisible()) await button(agent, "Sugestões de pedido").click();
  await option.click();
  await expect(prompt(page)).toHaveValue(/Configure os tokens do Figma/);
  await expect(attachBox(page)).not.toBeChecked();
}

async function askAboutFile(page) {
  await openDeveloper(page, "files");
  await button(page, "src").click();
  await button(page, "Card.tsx").click();
  await button(page, "Pedir ao agente").click();
  await expect(prompt(page)).toHaveValue(/Card\.tsx/);
}

const sendAndRead = async (page) => {
  const before = await page.evaluate(() => window.prompts.length);
  await prompt(page).press("Enter");
  await expect.poll(() => page.evaluate(() => window.prompts.length)).toBe(before + 1);
  await expect(chat(page).getByRole("button", { name: "Cancelar", exact: true })).toHaveCount(0);
  return lastPrompt(page);
};

test("a screen goes with a request only after the person chooses it", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await expect(attachBox(page)).toBeEnabled();
  await expect(attachBox(page)).not.toBeChecked();
  const log = chat(page).getByRole("log");
  await expect(log.getByRole("heading", { name: "Explore o projeto" })).toBeVisible();
  await prompt(page).fill("Explique as rotas");
  expect(await sendAndRead(page)).toMatchObject({ attachFrameDocId: null, attachFrameNodeId: null });
  await attachBox(page).check();
  await prompt(page).fill("Implemente o cabeçalho");
  expect(await sendAndRead(page)).toMatchObject({ attachFrameNodeId: "1:1" });
  // The choice is about this screen, and goes on.
  await expect(attachBox(page)).toBeChecked();
});

test("with a screen at hand, the empty chat offers to implement it, and that attaches it", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  const log = chat(page).getByRole("log");
  await expect(button(log, "Criar uma tela")).toBeVisible();
  await button(log, "Implementar tela").click();
  await expect(prompt(page)).toHaveValue(/Implemente a seleção/);
  await expect(attachBox(page)).toBeChecked();
});

test("Implementar chooses the screen for the next requests too", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await button(page, "Implementar").click();
  await expect(attachBox(page)).toBeChecked();
  expect((await sendAndRead(page)).attachFrameNodeId).toBe("1:1");
  await expect(attachBox(page)).toBeChecked();
});

const designChat = (page) => page.getByRole("region", { name: "Chat de Designer" });
const designAttach = (page) => designChat(page).getByRole("checkbox", { name: "Anexar" });

/** Opens a project with two pages of screens and stays in Designer. */
async function openScreensProject(page) {
  await page.goto(origin);
  await page.evaluate(() => {
    const node = (id, nodeType, name, children = []) => ({
      docId: "screens", id, nodeType, name, width: 400, height: 300, x: 0, y: 0, rotation: 0, opacity: 1, visible: true,
      fills: [], strokes: [], effects: [], children, boundVariables: {}, variantProperties: {},
    });
    window.projectDocuments = {
      documents: [{
        id: "screens", name: "Telas.fig", filePath: "/projects/Loja/Telas.fig", role: "screen",
        images: {}, components: [], variableCollections: [], variables: [], nodeCount: 3,
        pages: [node("1:0", "CANVAS", "Telas", [
          node("1:1", "FRAME", "Entrada", [node("1:2", "FRAME", "Cartão")]),
        ]), node("2:0", "CANVAS", "Rascunhos", [node("2:1", "FRAME", "Teste")])],
      }],
    };
  });
  await button(page, "Abrir projeto").click();
  await openDesigner(page);
}
const sidebar = (page, name) => page.getByRole("tab", { name, exact: true });

test("in Designer the screen that the app opened is not attached, and a layer that the person picks is", async ({ page }) => {
  await openScreensProject(page);
  await expect(designAttach(page)).toBeEnabled();
  await expect(designAttach(page)).not.toBeChecked();
  await expect(designChat(page).getByRole("log")).toContainText("Selecione uma camada");

  await sidebar(page, "Layers").click();
  await page.getByText("Cartão", { exact: true }).first().click();
  await sidebar(page, "Chat").click();
  await expect(designAttach(page)).toBeChecked();
  await expect(designChat(page).getByRole("log")).toContainText("Peça ajustes em Cartão");

  // Opening a page only shows its first screen.
  await sidebar(page, "Layers").click();
  await page.getByText("Rascunhos", { exact: true }).first().click();
  await sidebar(page, "Chat").click();
  await expect(designChat(page)).toContainText("Teste");
  await expect(designAttach(page)).not.toBeChecked();

  // Unticking holds for the layers picked next.
  await designAttach(page).check();
  await designAttach(page).uncheck();
  await sidebar(page, "Layers").click();
  await page.getByText("Telas", { exact: true }).first().click();
  await page.getByText("Entrada", { exact: true }).first().click();
  await sidebar(page, "Chat").click();
  await expect(designAttach(page)).not.toBeChecked();
});

test("a request prepared about a screen does not take another one that is selected later", async ({ page }) => {
  await openScreensProject(page);
  await button(page, "Implementar").click();
  await expect(attachBox(page)).toBeChecked();
  await openDesigner(page);
  await sidebar(page, "Layers").click();
  await page.getByText("Rascunhos", { exact: true }).first().click();
  await openDeveloper(page);
  await expect(prompt(page)).toHaveValue(/Entrada/);
  await expect(attachBox(page)).not.toBeChecked();
});

test("the screen that the agent designs goes with the next request", async ({ page }) => {
  await openScreensProject(page);
  await page.evaluate(() => { window.permissionRequests = [{ title: "Criar tela no Canvas?" }]; });
  await prompt(page).fill("Crie uma tela de ajuda");
  await prompt(page).press("Enter");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  expect((await lastPrompt(page)).attachFrameNodeId).toBeNull();
  await page.evaluate(() => {
    const documents = structuredClone(window.projectDocuments.documents);
    const [entry] = documents[0].pages[0].children;
    documents[0].pages[0].children.push({ ...entry, id: "1:9", name: "Ajuda", x: 500, children: [] });
    window.permissionRequests = [];
    window.emitWorkspaceUpdate({ documents });
  });
  await button(page, "Permitir uma vez").click();
  await expect(designChat(page).getByRole("log")).toContainText("Concluído");
  await expect(designAttach(page)).toBeChecked();
  await prompt(page).fill("Aumente o título");
  await prompt(page).press("Enter");
  await expect.poll(() => lastPrompt(page)).toMatchObject({ attachFrameNodeId: "1:9" });
});

test("a detachment of the app does not outlive the text it came with", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await attachBox(page).check();
  await prepareTokensRequest(page);
  await askAboutFile(page);
  await expect(attachBox(page)).toBeChecked();
  expect((await sendAndRead(page)).attachFrameNodeId).not.toBeNull();
});

test("the tick of the person is back once a detached request is sent or its draft discarded", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await attachBox(page).check();
  await prepareTokensRequest(page);
  expect((await sendAndRead(page)).attachFrameNodeId).toBeNull();
  await expect(attachBox(page)).toBeChecked();

  await prepareTokensRequest(page);
  await prompt(page).fill("");
  await expect(attachBox(page)).toBeChecked();
  await prompt(page).fill("Ajuste o título");
  expect((await sendAndRead(page)).attachFrameNodeId).not.toBeNull();
});

test("a screen unticked by the person stays unticked through requests of the app", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await openDeveloper(page);
  await attachBox(page).check();
  await attachBox(page).uncheck();
  await askAboutFile(page);
  await expect(attachBox(page)).not.toBeChecked();
  expect((await sendAndRead(page)).attachFrameNodeId).toBeNull();
  await prepareTokensRequest(page);
  await prompt(page).fill("");
  await expect(attachBox(page)).not.toBeChecked();
});

test("ticking a detached request is a choice of the person", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  await prepareTokensRequest(page);
  await attachBox(page).check();
  expect((await sendAndRead(page)).attachFrameNodeId).not.toBeNull();
  await expect(attachBox(page)).toBeChecked();
});

test("asking for a component that no layer shows attaches no frame", async ({ page }) => {
  await openLibraryProject(page);
  await openDesigner(page, "links");
  await button(page, "Criar no código").click();
  await expect(prompt(page)).toHaveValue(/Confira no projeto se existe um componente/);
  await expect(attachBox(page)).not.toBeChecked();
});

const appUrl = "http://localhost:5173/";
const appRoutes = [
  { path: "/sign-in", name: "Sign In", file: "src/pages/SignIn.tsx" },
  { path: "/agenda", name: "Agenda", file: "src/pages/Agenda.tsx" },
];
const picker = (page) => appPage(page).getByRole("button", { name: /^Tela do app:/ });
const screens = (page) => appPage(page).getByRole("menu", { name: "Telas do app" });
const screenItem = (page, name) => screens(page).getByRole("menuitem", { name: new RegExp(`^${name}`) });
const navigated = (page) => page.evaluate(() => window.browserActions.filter((kind) => kind === "navigate").length);
const serve = (page) => page.evaluate((url) => window.emitDevServerUpdate({ status: "running", url, port: 5173 }), appUrl);

/** The App page of a project whose server answers and whose list of screens is `routes`. */
async function running(page, routes = appRoutes) {
  await page.evaluate((list) => { window.appRoutes = list; }, routes);
  await openDeveloper(page, "app");
  await serve(page);
}

async function openPage(page) {
  await button(appPage(page), "Abrir").click();
  await expect(appPage(page).getByRole("img", { name: /Chrome/ })).toBeVisible();
}

test("choosing a screen navigates the open tab without opening another", async ({ page }) => {
  await running(page);
  await openPage(page);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Página inicial");
  await expect(address(page)).toHaveCount(0);
  await picker(page).click();
  await expect(screenItem(page, "Página inicial")).toHaveAttribute("aria-current", "page");
  await screenItem(page, "Sign In").click();
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Sign In");
  await picker(page).click();
  await screenItem(page, "Página inicial").click();
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Página inicial");
  expect(await navigated(page)).toBe(2);
  expect(await page.evaluate(() => window.browserRequests.map((request) => request.url))).toEqual([appUrl]);
  expect(await page.evaluate(() => window.disconnections)).toEqual([]);
});

test("before the page is open, choosing a screen opens the app there", async ({ page }) => {
  await running(page);
  await picker(page).press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(screenItem(page, "Agenda")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(appPage(page).getByRole("img", { name: /Chrome/ })).toBeVisible();
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Agenda");
  await expect(picker(page)).toBeFocused();
  expect(await page.evaluate(() => window.browserRequests.map((request) => request.url))).toEqual([`${appUrl}#/agenda`]);
});

test("the button follows the page changed inside the app, and another server shows the address", async ({ page }) => {
  await running(page);
  await openPage(page);
  await expect(picker(page)).toBeVisible();
  await page.evaluate((url) => window.followLink(`${url}#/agenda`), appUrl);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Agenda");
  await page.evaluate((url) => window.followLink(`${url}#/pedidos/7`), appUrl);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: /pedidos/7");
  await page.evaluate(() => window.followLink("http://localhost:3000/painel"));
  await expect(address(page)).toHaveValue("http://localhost:3000/painel");
  await expect(picker(page)).toHaveCount(0);
});

test("the screens work by keyboard and Escape returns to the button", async ({ page }) => {
  await running(page);
  await openPage(page);
  await picker(page).focus();
  await page.keyboard.press("Enter");
  await expect(screenItem(page, "Página inicial")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(screenItem(page, "Sign In")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(screenItem(page, "Digitar endereço")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(screens(page)).toHaveCount(0);
  await expect(picker(page)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Sign In");
  await expect(picker(page)).toBeFocused();

  // Escape in the page returns to the bar, whatever it holds.
  await appPage(page).getByRole("img", { name: /Chrome/ }).focus();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toBeFocused();
});

test("the screens close outside them and when the person leaves the page", async ({ page }) => {
  await running(page);
  await picker(page).click();
  await prompt(page).click();
  await expect(screens(page)).toHaveCount(0);
  await expect(prompt(page)).toBeFocused();
  await picker(page).click();
  await openDeveloper(page, "files");
  await openDeveloper(page, "app");
  await expect(picker(page)).toBeVisible();
  await expect(screens(page)).toHaveCount(0);
});

test("typing an address is a choice that Escape or opening it ends", async ({ page }) => {
  await running(page);
  await openPage(page);
  const type = async () => {
    await picker(page).click();
    await screenItem(page, "Digitar endereço").click();
    await expect(address(page)).toBeFocused();
    await expect(address(page)).toHaveValue(appUrl);
  };

  await type();
  await address(page).fill(`${appUrl}rascunho`);
  await address(page).press("Escape");
  await expect(picker(page)).toBeFocused();
  // The abandoned text is not what "Abrir" opens.
  await button(appPage(page), "Abrir").click();
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Página inicial");

  await type();
  await address(page).fill("nada");
  await address(page).press("Enter");
  await expect(address(page)).toHaveValue("nada");
  await address(page).fill(`${appUrl}#/agenda`);
  await address(page).press("Enter");
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Agenda");
  await expect(picker(page)).toBeFocused();
});

test("opening the typed address of a closed app gives the focus back to the screens", async ({ page }) => {
  await running(page);
  await picker(page).click();
  await screenItem(page, "Digitar endereço").click();
  await address(page).press("Enter");
  await expect(appPage(page).getByRole("img", { name: /Chrome/ })).toBeVisible();
  await expect(picker(page)).toBeFocused();
});

test("a list that arrives while the person writes the address leaves the field and the text", async ({ page }) => {
  await page.evaluate((list) => { window.appRoutes = list; }, appRoutes);
  await openDeveloper(page, "app");
  await address(page).fill("http://localhost:5173/meu");
  await serve(page);
  await twoFrames(page);
  await expect(address(page)).toBeFocused();
  await expect(address(page)).toHaveValue("http://localhost:5173/meu");
  await expect(picker(page)).toHaveCount(0);
  await address(page).press("Escape");
  await expect(picker(page)).toBeFocused();
});

test("an empty list still offers the home page and typing an address", async ({ page }) => {
  await running(page, []);
  await picker(page).click();
  await expect(screens(page).getByRole("menuitem")).toHaveText(["Página inicial/", "Digitar endereço"]);
});

test("without a list to read the bar is the one with the address, with no error", async ({ page }) => {
  await running(page, null);
  await twoFrames(page);
  await expect(address(page)).toHaveValue(appUrl);
  await expect(picker(page)).toHaveCount(0);
  await expect(appPage(page).getByRole("alert")).toHaveCount(0);
});

test("a screen the agent creates is listed when its request ends", async ({ page }) => {
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.finishReply = resolve; }); });
  await running(page);
  await expect(picker(page)).toBeVisible();
  await openPage(page);
  await page.evaluate((url) => window.followLink(`${url}#/clientes`), appUrl);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: /clientes");
  await prompt(page).fill("Crie a tela de clientes");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await page.evaluate((list) => {
    window.appRoutes = [...list, { path: "/clientes", name: "Clientes", file: "src/pages/Clientes.tsx" }];
    window.finishReply();
  }, appRoutes);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Clientes");
});

test("a list that stops being readable during a request leaves the address, with no error", async ({ page }) => {
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.finishReply = resolve; }); });
  await running(page);
  await expect(picker(page)).toBeVisible();
  await prompt(page).fill("Reescreva as rotas");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await page.evaluate(() => { window.appRoutes = null; window.finishReply(); });
  await expect(address(page)).toHaveValue(appUrl);
  await expect(picker(page)).toHaveCount(0);
  await expect(appPage(page).getByRole("alert")).toHaveCount(0);
});

test("the list is read again when the menu opens, and a focused button passes to the field", async ({ page }) => {
  await running(page);
  await expect(picker(page)).toBeVisible();
  await page.evaluate(() => { window.appRoutes = null; });
  await picker(page).click();
  await expect(address(page)).toBeFocused();
  await expect(screens(page)).toHaveCount(0);
});

test("a late list of the previous project is ignored", async ({ page }) => {
  await page.evaluate((list) => { window.appRoutes = list; }, appRoutes);
  const late = await holdAnswer(page, "list_app_routes");
  await openDeveloper(page, "app");
  await late.held();
  await page.evaluate((plan) => {
    window.appRoutes = [{ path: "/outra", name: "Outra", file: null }];
    window.dialogPath = "/projects/Outra";
    // With an app to run, the address field of the new project is not focused.
    window.devServerPlans = { "/projects/Outra": plan };
  }, viteServer);
  await page.getByTitle(/^Trocar repositório de código/).click();
  await expect(page.getByTitle(/^Trocar repositório de código · \/projects\/Outra/)).toBeVisible();
  await serve(page);
  await picker(page).click();
  await expect(screenItem(page, "Outra")).toBeVisible();
  // Nothing reads the list again from here on.
  await late.release();
  await expect(screenItem(page, "Sign In")).toHaveCount(0);
  await expect(screenItem(page, "Outra")).toBeVisible();
});

test("an older read of the list never replaces a newer one", async ({ page }) => {
  await page.evaluate((list) => { window.appRoutes = list; }, appRoutes);
  const late = await holdAnswer(page, "list_app_routes");
  await openDeveloper(page, "app");
  await late.held();
  await page.evaluate(() => { window.appRoutes = [{ path: "/nova", name: "Nova", file: null }]; });
  await serve(page);
  await picker(page).click();
  await expect(screenItem(page, "Nova")).toBeVisible();
  await late.release();
  await expect(screenItem(page, "Sign In")).toHaveCount(0);
  await expect(screenItem(page, "Nova")).toBeVisible();
});

const seeApp = (page) => page.getByRole("banner").getByRole("button", { name: "Ver app", exact: true });

test("opening the app by another way ends the typing of an address", async ({ page }) => {
  // "Ver app" opens a project whose server script it knows.
  await page.evaluate((plan) => { window.devServerPlan = plan; }, viteServer);
  await running(page);
  await openPage(page);
  await picker(page).click();
  await screenItem(page, "Digitar endereço").click();
  await address(page).fill(`${appUrl}rascunho`);
  await seeApp(page).click();
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Página inicial");
  await expect(address(page)).toHaveCount(0);
  // The abandoned text is not what "Abrir" opens.
  await button(appPage(page), "Abrir").click();
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Página inicial");
});

test("leaving the address field without writing returns to the screens", async ({ page }) => {
  await running(page);
  await openPage(page);
  await picker(page).click();
  await screenItem(page, "Digitar endereço").click();
  await expect(address(page)).toBeFocused();
  // Going to another window, to copy an address, leaves the field where it is.
  await address(page).dispatchEvent("focusout");
  await twoFrames(page);
  await expect(address(page)).toBeFocused();
  await prompt(page).click();
  await expect(picker(page)).toBeVisible();
  await expect(prompt(page)).toBeFocused();
});

const editorButton = (container) => button(container, "Abrir no editor");
const editorQuestion = (page) => page.getByRole("dialog", { name: "Em qual editor abrir?" });
const opened = (page) => page.evaluate(() => window.openedInEditor);
const savedEditor = (page) => page.evaluate(() => localStorage.getItem("braid.editor"));

/** Opens a file in Arquivos and returns its section. */
async function openCard(page) {
  await openDeveloper(page, "files");
  await button(page, "src").click();
  await button(page, "Card.tsx").click();
  return page.getByRole("region", { name: "src/Card.tsx" });
}

async function useEditor(page, editor) {
  await page.evaluate((id) => localStorage.setItem("braid.editor", id), editor);
  await page.reload();
  await button(page, "Abrir projeto").click();
}

test("the first file asks for the editor and opens after the choice, and the next one does not ask", async ({ page }) => {
  const file = await openCard(page);
  await expect(editorButton(file)).toHaveAttribute("title", "Abrir no editor");
  await editorButton(file).click();
  const question = editorQuestion(page);
  await expect(question.getByRole("listitem")).toHaveText(["VS Code", "Cursor", "Zed", "WebStorm"]);

  // Giving up opens nothing and is not a choice.
  await button(question, "Cancelar").click();
  await expect(question).toHaveCount(0);
  await expect(editorButton(file)).toBeFocused();
  await editorButton(file).click();
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  expect([await opened(page), await savedEditor(page)]).toEqual([[], null]);

  await editorButton(file).click();
  await button(question, "Zed").click();
  await expect(question).toHaveCount(0);
  await expect.poll(() => opened(page)).toEqual([{ editor: "zed", path: "src/Card.tsx" }]);
  await expect(editorButton(file)).toHaveAttribute("title", "Abrir no Zed");
  await editorButton(file).click();
  await expect.poll(async () => (await opened(page)).length).toBe(2);
  await expect(question).toHaveCount(0);

  // It is a choice of the computer, so it outlives the window.
  await page.reload();
  await button(page, "Abrir projeto").click();
  await expect(editorButton(await openCard(page))).toHaveAttribute("title", "Abrir no Zed");
});

test("the screen on display opens in the editor, and only when its file is known", async ({ page }) => {
  await useEditor(page, "cursor");
  await running(page, [...appRoutes, { path: "/sobre", name: "Sobre", file: null }]);
  await openPage(page);
  // The home page is not in the list.
  await expect(editorButton(appPage(page))).toHaveCount(0);
  await picker(page).click();
  await screenItem(page, "Agenda").click();
  await editorButton(appPage(page)).click();
  await expect.poll(() => opened(page)).toEqual([{ editor: "cursor", path: "src/pages/Agenda.tsx" }]);
  expect(await navigated(page)).toBe(1);

  await page.evaluate((url) => window.followLink(`${url}#/sign-in`), appUrl);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Sign In");
  await editorButton(appPage(page)).click();
  await expect.poll(async () => (await opened(page)).at(-1).path).toBe("src/pages/SignIn.tsx");

  await page.evaluate((url) => window.followLink(`${url}#/sobre`), appUrl);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Sobre");
  await expect(editorButton(appPage(page))).toHaveCount(0);
  await page.evaluate((url) => window.followLink(`${url}#/agenda`), appUrl);
  await expect(editorButton(appPage(page))).toBeVisible();
  await picker(page).click();
  await screenItem(page, "Digitar endereço").click();
  await expect(editorButton(appPage(page))).toHaveCount(0);
});

test("a screen at the address of the home page takes its place, with its name and its file", async ({ page }) => {
  await useEditor(page, "cursor");
  await running(page, [...appRoutes, { path: "/", name: "Catálogo", file: "src/pages/Catalogo.tsx" }]);
  await openPage(page);
  // The app opened at an address without `#`.
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Catálogo");
  await editorButton(appPage(page)).click();
  await expect.poll(() => opened(page)).toEqual([{ editor: "cursor", path: "src/pages/Catalogo.tsx" }]);
  await picker(page).click();
  await expect(screens(page).getByRole("menuitem")).toHaveText([
    "Catálogo/", "Sign In/sign-in", "Agenda/agenda", "Digitar endereço",
  ]);
  await expect(screenItem(page, "Catálogo")).toHaveAttribute("aria-current", "page");
  await screenItem(page, "Agenda").click();
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Agenda");
  await picker(page).click();
  await screenItem(page, "Catálogo").click();
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Catálogo");
  await expect(editorButton(appPage(page))).toBeVisible();

  // An anchor of the page Agenda, which the app keeps open.
  await page.evaluate((url) => window.followLink(`${url}#/agenda`), appUrl);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Agenda");
  await page.evaluate((url) => window.followLink(`${url}#precos`), appUrl);
  await expect(picker(page)).toHaveAccessibleName("Tela do app: Página inicial");
  await expect(editorButton(appPage(page))).toHaveCount(0);
  await picker(page).click();
  await expect(screenItem(page, "Catálogo")).toBeVisible();
  await expect(screens(page).locator("[aria-current]")).toHaveCount(0);
});

test("the button of the screen takes no line of its own in the bar", async ({ page }) => {
  await running(page);
  await openPage(page);
  const bar = appPage(page).locator("form").first();
  const height = () => bar.evaluate((form) => form.getBoundingClientRect().height);
  const before = await height();
  await page.evaluate((url) => window.followLink(`${url}#/agenda`), appUrl);
  await expect(editorButton(appPage(page))).toBeVisible();
  expect(await height()).toBe(before);
  expect(await bar.evaluate((form) => form.scrollWidth <= form.clientWidth)).toBe(true);
  const [screen, editor] = await Promise.all([picker(page).boundingBox(), editorButton(appPage(page)).boundingBox()]);
  expect(editor.x).toBeGreaterThanOrEqual(screen.x + screen.width);
  expect(Math.abs(editor.y + editor.height / 2 - (screen.y + screen.height / 2))).toBeLessThan(2);
});

test("the inspected element opens at its line, and the question does not lose it", async ({ page }) => {
  await running(page);
  await openPage(page);
  const app = appPage(page);
  const preview = app.getByRole("img", { name: /Chrome/ });
  await button(app, "Inspecionar e corrigir").click();
  await preview.hover();
  await expect(app.locator(".agent-inspect-box")).toBeVisible();
  // The line costs a read of the code, so passing over the page does not ask for it.
  expect((await page.evaluate(() => window.inspectedPoints)).every(({ chosen }) => chosen === false)).toBe(true);
  await preview.click();
  // The bar may cut both.
  await expect(app.getByText("src/components/PrimaryButton.tsx:42:7", { exact: true })).toHaveAttribute("title", "src/components/PrimaryButton.tsx:42:7");
  await expect(app.getByText("PrimaryButton · button#checkout-cta", { exact: true })).toHaveAttribute("title", "PrimaryButton · button#checkout-cta");

  await editorButton(app).click();
  await expect(editorQuestion(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editorQuestion(page)).toHaveCount(0);
  await expect(app.getByText("PrimaryButton · button#checkout-cta", { exact: true })).toBeVisible();
  await editorButton(app).click();
  await button(editorQuestion(page), "VS Code").click();
  await expect.poll(() => opened(page)).toEqual([
    { editor: "vscode", path: "src/components/PrimaryButton.tsx", line: 42, column: 7 },
  ]);
  await button(app, "Subir ao pai").click();
  await expect(app.getByText("src/components/CheckoutForm.tsx:18:5", { exact: true })).toBeVisible();
  await editorButton(app).click();
  await expect.poll(async () => (await opened(page)).at(-1)).toEqual(
    { editor: "vscode", path: "src/components/CheckoutForm.tsx", line: 18, column: 5 });
});

test("an inspected element without a known file has no editor button, and one without a line opens the file", async ({ page }) => {
  await useEditor(page, "webstorm");
  await running(page);
  await openPage(page);
  const app = appPage(page);
  await page.evaluate(() => {
    const element = (id, sourceLocation) => ({
      tag: "div", id, classes: [], selector: `div#${id}`, role: null, ariaLabel: null, testId: null, textPreview: null,
      componentName: null, componentStack: [], sourceLocation, rect: { x: 10, y: 10, width: 80, height: 40 },
      styles: {}, ancestorDepth: 0, hasParent: true, pageUrl: "http://localhost:5173/",
    });
    window.mockInspectedElements = [element("nowhere", null), element("somewhere", "src/pages/Olá.tsx")];
  });
  await button(app, "Inspecionar e corrigir").click();
  await app.getByRole("img", { name: /Chrome/ }).click();
  await expect(app.getByText("div#nowhere", { exact: true })).toBeVisible();
  await expect(editorButton(app)).toHaveCount(0);
  await button(app, "Subir ao pai").click();
  await editorButton(app).click();
  await expect.poll(() => opened(page)).toEqual([{ editor: "webstorm", path: "src/pages/Olá.tsx" }]);
});

test("Configurações chooses the editor at once, whatever the form of the agent has", async ({ page }) => {
  const settings = page.getByRole("dialog", { name: "Configurações" });
  const editor = settings.getByRole("combobox", { name: "Editor de código" });
  const openSettings = () => button(page, "Configurações do Harness ACP e Workspace").click();
  await openSettings();
  await expect(editor.locator("option:checked")).toHaveText("Não escolhido");
  // An agent without its executable cannot be saved.
  await settings.getByRole("radio", { name: /^Personalizado/ }).check();
  await settings.getByRole("checkbox", { name: /Usar simulador local/ }).uncheck();
  await settings.getByLabel("Executável ACP").fill("");
  await expect(button(settings, "Salvar configuração")).toBeDisabled();
  await editor.selectOption("WebStorm");
  await button(settings, "Cancelar").click();
  expect(await savedEditor(page)).toBe("webstorm");

  const file = await openCard(page);
  await expect(editorButton(file)).toHaveAttribute("title", "Abrir no WebStorm");
  await editorButton(file).click();
  await expect.poll(() => opened(page)).toEqual([{ editor: "webstorm", path: "src/Card.tsx" }]);
  await openSettings();
  await expect(editor).toHaveValue("webstorm");
  await expect(editor.getByRole("option", { name: "Não escolhido" })).toHaveCount(0);
  await editor.selectOption("VS Code");
  await button(settings, "Cancelar").click();
  await expect(editorButton(file)).toHaveAttribute("title", "Abrir no VS Code");
});

test("an editor that does not open is named, and the path can be copied", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("braid.editor", "zed"));
  await page.reload();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.copied = text; } } });
    window.editorFailure = "Launcher \"/usr/bin/open\" \"zed://file/repo/src/Card.tsx\" failed";
  });
  await button(page, "Abrir projeto").click();
  const file = await openCard(page);
  await editorButton(file).click();
  const failure = page.getByText("Não foi possível abrir o Zed.", { exact: true });
  await expect(failure).toBeVisible();
  await expect(page.locator("body")).not.toContainText("zed://");
  await button(page, "Copiar caminho").click();
  await expect(button(page, "Caminho copiado")).toBeVisible();
  expect(await page.evaluate(() => window.copied)).toBe("/projects/Loja/src/Card.tsx");
  await button(page, "Fechar aviso").click();
  await expect(failure).toHaveCount(0);

  // The editor is not to blame for a file that the project does not have.
  await page.evaluate(() => { window.editorFailure = "O arquivo não foi encontrado neste projeto."; });
  await editorButton(file).click();
  await expect(page.getByText("O arquivo não foi encontrado neste projeto.", { exact: true })).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(button(page, "Copiar caminho")).toHaveCount(0);

  await page.evaluate(() => { window.editorFailure = null; });
  await editorButton(file).click();
  await expect(page.getByText("O arquivo não foi encontrado neste projeto.", { exact: true })).toHaveCount(0);
});

test("neither the question nor the notice of the editor follows to the next project", async ({ page }) => {
  await page.evaluate(() => {
    window.dialogPath = "/projects/Vitrine";
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    tauri.invoke = async (name, ...args) => {
      const answer = await invoke(name, ...args);
      if (name === "set_target_repository") await new Promise((resolve) => { window.finishSwitch = resolve; });
      return answer;
    };
  });
  const switching = () => page.evaluate(() => typeof window.finishSwitch === "function");
  const next = async (path) => {
    await page.evaluate(() => { window.finishSwitch(); window.finishSwitch = null; });
    await expect(page.locator(`button[title="Trocar repositório de código · ${path}"]`)).toBeVisible();
  };
  const file = await openCard(page);
  const repository = page.locator('button[title^="Trocar repositório de código"]');

  // The dialog covers the window, so the project is already on its way when it opens.
  await repository.click();
  await expect.poll(switching).toBe(true);
  await editorButton(file).click();
  await expect(editorQuestion(page)).toBeVisible();
  await next("/projects/Vitrine");
  await expect(editorQuestion(page)).toHaveCount(0);
  expect([await opened(page), await savedEditor(page)]).toEqual([[], null]);

  await page.evaluate(() => { window.editorFailure = "Launcher failed"; window.dialogPath = "/projects/Loja"; });
  await button(page, "src").click();
  await button(page, "Card.tsx").click();
  await editorButton(file).click();
  await button(editorQuestion(page), "Zed").click();
  const failure = page.getByText("Não foi possível abrir o Zed.", { exact: true });
  await expect(failure).toBeVisible();
  await repository.click();
  await expect.poll(switching).toBe(true);
  await expect(failure).toBeVisible();
  await next("/projects/Loja");
  await expect(failure).toHaveCount(0);
});

test("a file opens in the editor while the agent works", async ({ page }) => {
  await useEditor(page, "vscode");
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.finishReply = resolve; }); });
  const file = await openCard(page);
  await prompt(page).fill("Ajuste o cartão");
  await prompt(page).press("Enter");
  await expect(button(file, "Pedir ao agente")).toBeDisabled();
  await editorButton(file).click();
  await expect.poll(() => opened(page)).toEqual([{ editor: "vscode", path: "src/Card.tsx" }]);
  expect(await page.evaluate(() => window.prompts.length)).toBe(1);
  await page.evaluate(() => window.finishReply());
  await expect(button(file, "Pedir ao agente")).toBeEnabled();
});

const reachChoice = (chat) => chat.getByRole("combobox", { name: "Protótipo" });

/** Two files, and only one of them has a prototype. */
async function openPrototypeProject(page) {
  await page.goto(origin);
  await page.evaluate(() => {
    const file = (docId, name, screens) => {
      const node = (id, nodeType, name, children = [], fields = {}) => ({
        docId, id, nodeType, name, width: 400, height: 300, x: 0, y: 0, rotation: 0, opacity: 1, visible: true,
        fills: [], strokes: [], effects: [], children, boundVariables: {}, variantProperties: {}, ...fields,
      });
      return {
        id: docId, name, filePath: `/projects/Loja/${name}`, role: "screen",
        images: {}, components: [], variableCollections: [], variables: [], nodeCount: 3,
        pages: [node("1:0", "CANVAS", "Telas", screens(node))],
      };
    };
    const link = {
      id: "l", trigger: "ON_CLICK", action: "NAVIGATE", destinationId: "1:3",
      transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC",
    };
    window.projectDocuments = {
      documents: [
        file("app", "App.fig", (node) => [
          node("1:1", "FRAME", "Entrada", [node("1:2", "FRAME", "Avançar", [], { interactions: [link] })]),
          node("1:3", "FRAME", "Fim"),
        ]),
        file("site", "Site.fig", (node) => [node("1:1", "FRAME", "Capa")]),
      ],
    };
  });
  await button(page, "Abrir projeto").click();
}

test("the person chooses between the prototype of the selection and the one of the whole file", async ({ page }) => {
  const ask = async () => {
    await prompt(page).fill("Implemente");
    return sendAndRead(page);
  };
  await openPrototypeProject(page);
  await openDeveloper(page);
  const choice = reachChoice(chat(page));
  const pick = async (name) => {
    await chat(page).getByRole("button", { name: /^Seleção enviada ao agente/ }).click();
    await page.getByRole("combobox", { name: "Buscar em todos os arquivos" }).fill(name);
    await page.getByRole("treeitem", { name }).first().click();
  };
  // Without an attached layer there is no document to read.
  await expect(choice).toBeDisabled();
  // A disabled field takes no focus, so the reason is a text of the page.
  await expect(chat(page).getByText("Anexe para escolher.")).toBeVisible();
  await expect(choice).toHaveAccessibleDescription("Anexe para escolher.");
  await attachBox(page).check();
  await expect(chat(page).getByText("Anexe para escolher.")).toHaveCount(0);
  await expect(choice).toHaveValue("selection");
  await expect(choice.locator("option")).toHaveText(["Só a seleção", "Arquivo inteiro"]);
  expect((await ask()).prototypeReach).toBe("selection");

  await choice.selectOption("Arquivo inteiro");
  expect(await ask()).toMatchObject({ attachFrameDocId: "app", prototypeReach: "file" });
  // It holds for the next requests, and for the other layers of this file.
  await pick("Fim");
  await expect(choice).toHaveValue("file");
  expect(await ask()).toMatchObject({ attachFrameNodeId: "1:3", prototypeReach: "file" });

  // Another file never receives a choice that the person did not make for it.
  await pick("Capa");
  await expect(choice).toHaveCount(0);
  expect(await ask()).toMatchObject({ attachFrameDocId: "site", prototypeReach: "selection" });
  await pick("Entrada");
  await expect(choice).toHaveValue("file");

  await attachBox(page).uncheck();
  await expect(choice).toBeDisabled();
  expect(await ask()).toMatchObject({ attachFrameDocId: null, prototypeReach: null });

  // The files stay open in another project, which starts with the selection.
  await attachBox(page).check();
  await expect(choice).toHaveValue("file");
  await page.evaluate(() => window.emitWorkspaceUpdate({ targetRepoPath: "/projects/Outro" }));
  await expect(choice).toHaveValue("selection");
});

test("a request that continues follows the reach that the person has chosen now", async ({ page }) => {
  const ask = async () => {
    await prompt(page).fill("Implemente");
    return sendAndRead(page);
  };
  await openPrototypeProject(page);
  await openDeveloper(page);
  await attachBox(page).check();
  const choice = reachChoice(chat(page));
  await choice.selectOption("Arquivo inteiro");
  await page.evaluate(() => { window.emptyResponses = 1; });
  await ask();
  await choice.selectOption("Só a seleção");
  await button(chat(page), "Continuar").click();
  await expect.poll(() => page.evaluate(() => window.prompts.length)).toBe(2);
  expect(await lastPrompt(page)).toMatchObject({ attachFrameNodeId: "1:1", prototypeReach: "selection" });
});

test("Designer has no reach to choose", async ({ page }) => {
  await openPrototypeProject(page);
  await openDesigner(page);
  await expect(designAttach(page)).toBeEnabled();
  await expect(reachChoice(designChat(page))).toHaveCount(0);
});
