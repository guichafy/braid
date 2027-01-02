import { test, expect, origin, serveApp, openDeveloper, viewSelect } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const prompt = (page) => page.getByRole("textbox", { name: "Pedido ao agente" });
const chat = (page) => page.getByRole("region", { name: "Chat de Tarefas" });
const log = (page) => chat(page).getByRole("log");
const queue = (page) => chat(page).getByRole("region", { name: "Fila de pedidos" });
const requests = (page) => page.evaluate(() => window.prompts.map((it) => it.prompt));
const set = (page, values) => page.evaluate((values) => Object.assign(window, values), values);
const hold = (page) => page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.finishReply = resolve; }); });
const finish = (page) => page.evaluate(() => window.finishReply());

async function ask(page, text) {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
}

async function cancel(page) {
  await button(chat(page), "Cancelar").click();
  await button(page.getByRole("dialog", { name: "Pedido em andamento" }), "Cancelar pedido").click();
}

const attach = (page, detail) => page.evaluate((detail) => {
  window.dispatchEvent(new CustomEvent("braid:attach-context", { detail }));
}, detail);

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page);
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

test.describe("a session that ended", () => {
  test.beforeEach(({ page }) => set(page, { agentResumes: true }));

  async function reopen(page) {
    await ask(page, "Primeiro pedido");
    await expect(log(page)).toContainText("Resposta de code");
    await button(chat(page), "Novo chat").click();
    await log(page).getByRole("button", { name: /^Primeiro pedido/ }).click();
  }

  test("a saved conversation goes on in the session of the agent", async ({ page }) => {
    await reopen(page);
    await expect(log(page).getByRole("status")).toContainText("retoma a sessão");
    await ask(page, "Segundo pedido");
    await expect(log(page).getByText("Resposta de code")).toHaveCount(2);

    const [first, second] = await page.evaluate(() => window.connectRequests.map((it) => it.resume ?? null));
    expect(first).toBeNull();
    expect(second).toEqual({ id: "code-1", key: "key-code" });
    expect(await page.evaluate(() => window.prompts.at(-1).historyContext)).toBeNull();
  });

  test("the summary goes when the agent does not have the session", async ({ page }) => {
    await reopen(page);
    await set(page, { agentSessions: [] });
    await ask(page, "Segundo pedido");
    await expect(log(page).getByText("Resposta de code")).toHaveCount(2);
    await expect(page.getByText("o agente recebeu um resumo", { exact: false })).toBeVisible();
    expect(await page.evaluate(() => window.prompts.at(-1).historyContext)).toContain("Primeiro pedido");

    // The new session has the summary, so it is the one of the conversation now.
    await page.evaluate(() => window.endSession("code"));
    await ask(page, "Terceiro pedido");
    await expect(log(page).getByText("Resposta de code")).toHaveCount(3);
    expect(await page.evaluate(() => window.connectRequests.at(-1).resume.id)).toBe("code-2");
  });

  test("a conversation never opens the session of another one", async ({ page }) => {
    await ask(page, "Primeiro pedido");
    await expect(log(page)).toContainText("Resposta de code");
    await button(chat(page), "Novo chat").click();
    await ask(page, "Outro assunto");
    await expect(log(page)).toContainText("Resposta de code");
    expect(await page.evaluate(() => window.connectRequests.at(-1).resume ?? null)).toBeNull();
  });

  test("a request that nobody read goes again", async ({ page }) => {
    await ask(page, "Primeiro pedido");
    await expect(log(page)).toContainText("Resposta de code");
    await set(page, { lostSessions: 1 });
    await ask(page, "Segundo pedido");
    await expect(log(page).getByText("Resposta de code")).toHaveCount(2);
    expect(await requests(page)).toEqual(["Primeiro pedido", "Segundo pedido", "Segundo pedido"]);
    expect(await page.evaluate(() => window.connectRequests.at(-1).resume.id)).toBe("code-1");
    await expect(log(page).getByRole("alert")).toHaveCount(0);
    await expect(page.getByText(/Conexão perdida|Pedido interrompido/)).toHaveCount(0);

    // The agent says that it has the session, and then that it does not.
    await set(page, { lostSessions: 2 });
    await ask(page, "Terceiro pedido");
    await expect(log(page).getByText("Resposta de code")).toHaveCount(3);
    expect(await page.evaluate(() => window.connectRequests.at(-1).resume ?? null)).toBeNull();
    expect(await page.evaluate(() => window.prompts.at(-1).historyContext)).toContain("Segundo pedido");
  });

  test("a request without any session ends with the reason", async ({ page }) => {
    await set(page, { lostSessions: 9 });
    await ask(page, "Primeiro pedido");
    await expect(log(page).getByRole("alert")).toContainText("A sessão do agente não existe mais");
    expect(await requests(page)).toHaveLength(3);
    // There is nothing to check, so the person can try again.
    await expect(page.getByText("Conexão perdida")).toHaveCount(0);
    await set(page, { lostSessions: 0 });
    await ask(page, "Segundo pedido");
    await expect(log(page)).toContainText("Resposta de code");
  });

  test("an interrupted request does not go again by itself", async ({ page }) => {
    await set(page, { agentError: "O agente encerrou durante o pedido." });
    await hold(page);
    await ask(page, "Primeiro pedido");
    await expect(log(page)).toContainText("Resposta de code");
    await ask(page, "Segundo pedido");
    await page.evaluate(() => window.endSession("code"));
    await expect(page.getByText("Conexão perdida")).toBeVisible();
    await finish(page);
    await expect(log(page).getByRole("alert")).toContainText("encerrou durante o pedido");
    await expect(queue(page).getByRole("status")).toContainText("pausada");
    expect(await requests(page)).toEqual(["Primeiro pedido"]);

    // Not even by the queue, until the person checks what was done.
    await set(page, { agentError: null, replyHold: null });
    const go = queue(page).getByRole("button", { name: "Continuar" });
    await expect(go).toBeDisabled();
    await button(page, "Verificar execução").click();
    await button(page.getByRole("dialog", { name: "Retomar pedido" }), "Voltar").click();
    expect(await requests(page)).toEqual(["Primeiro pedido"]);
    await go.click();
    await expect(log(page).getByText("Segundo pedido")).toBeVisible();
    await expect.poll(() => requests(page)).toEqual(["Primeiro pedido", "Segundo pedido"]);
  });
});

test.describe("writing while the agent works", () => {
  test("the requests wait in the queue, which can change", async ({ page }) => {
    await hold(page);
    await ask(page, "Primeiro pedido");
    await expect(button(chat(page), "Cancelar")).toBeEnabled();
    await ask(page, "Segundo pedido");
    await expect(prompt(page)).toHaveValue("");
    await ask(page, "Terceiro pedido");
    await ask(page, "Quarto pedido");
    await expect(queue(page).getByRole("listitem")).toHaveCount(3);

    await queue(page).getByRole("listitem").filter({ hasText: "Segundo" }).getByRole("button", { name: "Remover" }).click();
    await queue(page).getByRole("listitem").filter({ hasText: "Terceiro" }).getByRole("button", { name: "Editar" }).click();
    await expect(prompt(page)).toHaveValue("Terceiro pedido");
    await expect(prompt(page)).toBeFocused();
    await ask(page, "Terceiro, editado");
    expect(await requests(page)).toEqual(["Primeiro pedido"]);

    await set(page, { replyHold: null });
    await finish(page);
    await expect(log(page).getByText("Resposta de code")).toHaveCount(3);
    expect(await requests(page)).toEqual(["Primeiro pedido", "Quarto pedido", "Terceiro, editado"]);
    await expect(queue(page)).toHaveCount(0);
  });

  test("the queue waits for the person when a request does not end well", async ({ page }) => {
    await hold(page);
    await ask(page, "Primeiro pedido");
    await expect(button(chat(page), "Cancelar")).toBeEnabled();
    await ask(page, "Segundo pedido");
    await cancel(page);
    await expect(queue(page).getByRole("status")).toContainText("pausada");
    expect(await requests(page)).toEqual(["Primeiro pedido"]);

    await set(page, { replyHold: null });
    await queue(page).getByRole("button", { name: "Continuar" }).click();
    await expect(queue(page)).toHaveCount(0);
    await expect.poll(() => requests(page)).toEqual(["Primeiro pedido", "Segundo pedido"]);
  });

  test("the queue goes to the field when another conversation opens", async ({ page }) => {
    await hold(page);
    await ask(page, "Primeiro pedido");
    await expect(button(chat(page), "Cancelar")).toBeEnabled();
    await ask(page, "Segundo pedido");
    await cancel(page);
    await expect(queue(page).getByRole("status")).toBeVisible();
    await button(chat(page), "Novo chat").click();
    await expect(queue(page)).toHaveCount(0);
    await expect(prompt(page)).toHaveValue("Segundo pedido");
  });

  test("an attachment waits in the queue and goes as it is when its turn comes", async ({ page }) => {
    await hold(page);
    await ask(page, "Primeiro pedido");
    await expect(button(chat(page), "Cancelar")).toBeEnabled();
    await attach(page, { kind: "file", path: "src/Card.tsx" });
    await button(chat(page), "Escolher versão de src/Card.tsx").click();
    const version = page.getByRole("dialog", { name: "Qual versão enviar?" });
    await version.getByRole("radio", { name: /Atualizar até o envio/ }).check();
    await button(version, "Aplicar ao pedido").click();
    await ask(page, "Revise o cartão");
    await expect(chat(page).getByRole("group", { name: "Anexos do pedido" })).toHaveCount(0);
    await expect(queue(page).getByRole("listitem")).toContainText("Revise o cartão · 1 anexo");

    // It cannot be read now, so it stays for the person.
    await set(page, { cardSource: null, replyHold: null });
    await finish(page);
    await expect(page.getByText("Contexto indisponível", { exact: false })).toBeVisible();
    await expect(queue(page).getByRole("status")).toContainText("pausada");
    expect(await requests(page)).toEqual(["Primeiro pedido"]);

    await queue(page).getByRole("button", { name: "Editar" }).click();
    await expect(prompt(page)).toBeFocused();
    await expect(button(chat(page), "Escolher versão de src/Card.tsx")).toBeVisible();
    await hold(page);
    await button(chat(page), "Remover src/Card.tsx").click();
    await ask(page, "Revise o cartão");
    await expect(button(chat(page), "Cancelar")).toBeEnabled();
    await set(page, { cardSource: "antes" });
    await attach(page, { kind: "file", path: "src/Card.tsx" });
    await button(chat(page), "Escolher versão de src/Card.tsx").click();
    await version.getByRole("radio", { name: /Atualizar até o envio/ }).check();
    await button(version, "Aplicar ao pedido").click();
    await ask(page, "Revise de novo");
    await set(page, { cardSource: "depois", replyHold: null });
    await finish(page);
    await expect.poll(async () => (await requests(page)).at(-1)).toMatch(/^Revise de novo[^]*depois/);
    expect((await requests(page)).at(-1)).not.toContain("antes");
    await expect(log(page)).toContainText("ao enviar");
    await expect(log(page)).not.toContainText("depois");
  });

  test("a confirmation is asked when the request enters the queue", async ({ page }) => {
    const project = page.getByRole("region", { name: "Arquivos do projeto" });
    await project.getByRole("button").first().click();
    await button(project, "Acessos de Aplicação").click();
    const profile = page.getByRole("dialog", { name: "Acessos de Código" });
    await profile.getByLabel("Confirmar antes de enviar pedidos de edição").check();
    await button(profile, "Salvar acessos").click();
    await set(page, { confirmAnswer: true });
    await hold(page);
    await ask(page, "Primeiro pedido");
    await expect(button(chat(page), "Cancelar")).toBeEnabled();

    await set(page, { confirmAnswer: false });
    await ask(page, "Segundo pedido");
    await expect.poll(() => page.evaluate(() => window.confirmRequests.length)).toBe(2);
    await expect(prompt(page)).toHaveValue("Segundo pedido");
    await expect(queue(page)).toHaveCount(0);

    await set(page, { confirmAnswer: true });
    await prompt(page).press("Enter");
    await expect(queue(page).getByRole("listitem")).toHaveCount(1);
    await set(page, { confirmAnswer: false, replyHold: null });
    await finish(page);
    await expect.poll(() => requests(page)).toEqual(["Primeiro pedido", "Segundo pedido"]);
    expect(await page.evaluate(() => window.confirmRequests.length)).toBe(3);
  });

  test("a message reaches the request in progress", async ({ page }) => {
    await set(page, { agentSteers: true });
    await hold(page);
    await ask(page, "Primeiro pedido");
    await expect(button(chat(page), "Cancelar")).toBeEnabled();
    await ask(page, "Use o botão pequeno");
    await expect(log(page).getByText("Use o botão pequeno")).toBeVisible();
    expect(await page.evaluate(() => window.steers)).toEqual([{ mode: "code", text: "Use o botão pequeno" }]);

    // The person can also leave it for later, and change their mind.
    await prompt(page).fill("Depois, ajuste o título");
    await button(chat(page), "Pôr na fila").click();
    await queue(page).getByRole("button", { name: "Orientar agora" }).click();
    await expect(log(page).getByText("Depois, ajuste o título")).toBeVisible();
    await expect(queue(page)).toHaveCount(0);

    await finish(page);
    await expect(log(page)).toContainText("Resposta de code");
    expect(await requests(page)).toEqual(["Primeiro pedido"]);
  });

  test("a message that arrives late becomes the next request", async ({ page }) => {
    await set(page, { agentSteers: true, steerTaken: false });
    await hold(page);
    await ask(page, "Primeiro pedido");
    await expect(button(chat(page), "Cancelar")).toBeEnabled();
    await ask(page, "Use o botão pequeno");
    await expect(queue(page).getByRole("listitem")).toContainText("Use o botão pequeno");
    await set(page, { replyHold: null });
    await finish(page);
    await expect.poll(() => requests(page)).toEqual(["Primeiro pedido", "Use o botão pequeno"]);
  });
});

test.describe("questions of the agent", () => {
  const field = { title: null, description: null, options: [], required: false, note: false, secret: false };
  const option = (value, description = null) => ({ value, title: value, description });
  const form = {
    message: "Please answer the following questions.",
    fields: [
      { ...field, key: "question_0", title: "Cor", description: "Qual cor usar?", kind: "one", options: [option("Azul", "A da marca"), option("Verde")] },
      { ...field, key: "question_0_custom", title: "Other", kind: "text", note: true },
      { ...field, key: "question_1", title: "Partes", kind: "many", options: [option("Topo"), option("Rodapé")] },
      { ...field, key: "limit", title: "Limite", kind: "integer" },
      { ...field, key: "token", title: "Chave", kind: "text", secret: true },
      { ...field, key: "dark", title: "Tema escuro", kind: "boolean" },
    ],
  };
  const card = (page) => chat(page).getByRole("form", { name: "Pergunta do agente" });

  test("the answer goes back to the agent", async ({ page }) => {
    await set(page, { questionRequests: [form] });
    await ask(page, "Primeiro pedido");
    await expect(card(page)).toContainText("Qual cor usar?");
    await expect(card(page)).not.toContainText("Please answer");
    await expect(log(page).getByRole("status")).toContainText("Aguardando sua resposta");

    await button(card(page), "Responder").click();
    await expect(card(page).getByRole("alert")).toContainText("pule");
    await card(page).getByRole("radio", { name: "Verde" }).check();
    // A wrong click does not stay.
    await card(page).getByRole("radio", { name: "Verde" }).click();
    await expect(card(page).getByRole("radio", { name: "Verde" })).not.toBeChecked();
    await card(page).getByRole("textbox", { name: "Outra resposta (opcional)" }).fill("Lilás");
    await card(page).getByRole("checkbox", { name: "Topo" }).check();
    await card(page).getByRole("checkbox", { name: "Rodapé" }).check();
    await card(page).getByRole("spinbutton", { name: "Limite" }).fill("3");
    await expect(card(page).getByLabel("Chave")).toHaveAttribute("type", "password");
    await button(card(page), "Responder").click();

    await expect(card(page)).toHaveCount(0);
    await expect(log(page)).toContainText("Resposta de code");
    expect(await page.evaluate(() => window.questionAnswers)).toEqual([{
      mode: "code", requestId: "question-1",
      answer: { question_0_custom: "Lilás", question_1: ["Topo", "Rodapé"], limit: 3, dark: false },
    }]);
  });

  test("the person can skip it, and the agent can take it back", async ({ page }) => {
    await set(page, { questionRequests: [form] });
    await ask(page, "Primeiro pedido");
    await button(card(page), "Pular").click();
    await expect(log(page)).toContainText("Resposta de code");
    expect(await page.evaluate(() => window.questionAnswers.at(-1).answer)).toBeNull();

    await set(page, { questionRequests: [form] });
    await ask(page, "Segundo pedido");
    await expect(card(page)).toBeVisible();
    await page.evaluate(() => window.withdrawQuestion());
    await expect(card(page)).toHaveCount(0);
  });

  test("the other area shows that the agent waits", async ({ page }) => {
    await set(page, { questionRequests: [form] });
    await ask(page, "Primeiro pedido");
    await expect(card(page)).toBeVisible();
    await viewSelect(page).selectOption("canvas");
    await expect(page.locator("#view-activity")).toHaveText("Projeto · Pergunta");
  });

  test("a refused answer stays in the form", async ({ page }) => {
    await set(page, { questionRequests: [form], answerError: "Invalid input: Responda a todas as perguntas obrigatórias." });
    await ask(page, "Primeiro pedido");
    await card(page).getByRole("radio", { name: "Azul" }).check();
    await button(card(page), "Responder").click();
    await expect(page.getByText("Responda a todas as perguntas obrigatórias.")).toBeVisible();
    await expect(card(page).getByRole("radio", { name: "Azul" })).toBeChecked();
    await set(page, { answerError: null });
    await button(card(page), "Responder").click();
    await expect(log(page)).toContainText("Resposta de code");
  });
});

test.describe("images in a request", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const file = (name = "tela.png", buffer = png, mimeType = "image/png") => ({ name, mimeType, buffer });
  const pictures = (page) => chat(page).getByRole("list", { name: "Imagens do pedido" }).getByRole("img");

  test("they go with the request and only their number stays in the chat", async ({ page }) => {
    await set(page, { agentTakesImages: true });
    await chat(page).getByLabel("Anexar imagem").setInputFiles([file(), file("outra.png")]);
    await expect(pictures(page)).toHaveCount(2);
    await chat(page).getByRole("button", { name: "Retirar imagem 2" }).click();
    await ask(page, "Como nesta imagem");
    await expect(log(page)).toContainText("1 imagem");
    await expect(log(page)).toContainText("Resposta de code");
    await expect(pictures(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.prompts.at(-1).images)).toEqual([{ mimeType: "image/png", data: png.toString("base64") }]);
    await ask(page, "Sem imagem");
    await expect(log(page).getByText("Resposta de code")).toHaveCount(2);
    expect(await page.evaluate(() => window.prompts.at(-1).images ?? null)).toBeNull();
  });

  test("they come back when the person resumes the request", async ({ page }) => {
    await hold(page);
    await chat(page).getByLabel("Anexar imagem").setInputFiles(file());
    await ask(page, "Como nesta imagem");
    await expect(log(page)).toContainText("Resposta de code");
    await cancel(page);
    await button(page, "Revisar e retomar").click();
    await set(page, { replyHold: null });
    await button(page.getByRole("dialog", { name: "Retomar pedido" }), "Retomar pedido").click();
    await expect.poll(() => page.evaluate(() => window.prompts.length)).toBe(2);
    const [sent, resumed] = await page.evaluate(() => window.prompts.map((it) => it.images));
    expect(resumed).toEqual(sent);
    expect(resumed).toHaveLength(1);
  });

  test("an image of the clipboard goes too", async ({ page }) => {
    await prompt(page).evaluate((field, data) => {
      const clipboardData = new DataTransfer();
      const bytes = Uint8Array.from(atob(data), (it) => it.charCodeAt(0));
      clipboardData.items.add(new File([bytes], "image.png", { type: "image/png" }));
      field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, png.toString("base64"));
    await expect(pictures(page)).toHaveCount(1);
  });

  test("what the agent cannot take is refused before the request", async ({ page }) => {
    const add = chat(page).getByLabel("Anexar imagem");
    await add.setInputFiles(file("nota.svg", Buffer.from("<svg/>"), "image/svg+xml"));
    await expect(page.getByText("Use uma imagem PNG, JPEG, WebP ou GIF.")).toBeVisible();
    await add.setInputFiles(file("grande.png", Buffer.alloc(5 * 1024 * 1024 + 1)));
    await expect(page.getByText("Cada imagem pode ter até 5 MB.")).toBeVisible();
    await add.setInputFiles(Array.from({ length: 6 }, () => file()));
    await expect(page.getByText("Envie até 5 imagens por pedido.")).toBeVisible();
    await expect(pictures(page)).toHaveCount(0);

    // An agent that does not take any.
    await ask(page, "Primeiro pedido");
    await expect(log(page)).toContainText("Resposta de code");
    await expect(add).toBeDisabled();
  });
});

test("the session page shows the limits of the account", async ({ page }) => {
  const meter = { label: "Weekly limit", usedPercent: 42.4, remaining: null, unit: null, resetsAt: "2027-01-09T12:00:00Z", status: null };
  await set(page, { agentQuota: [{ label: "Plan usage", meters: [meter] }, { label: "Opus weekly", meters: [{ ...meter, usedPercent: 7 }] }] });
  await ask(page, "Primeiro pedido");
  await expect(log(page)).toContainText("Resposta de code");
  await button(chat(page), "Sessão ACP").click();
  const limits = chat(page).getByRole("region", { name: "Limites de uso" });
  await expect(limits).toContainText("42% usado");
  await expect(limits).toContainText(/Opus\s*Limite semanal\s*7% usado/);
  await expect(limits).not.toContainText("Plan usage");
  await expect(limits.getByRole("meter", { name: "Limite semanal" }).first()).toHaveAttribute("value", "42.4");
  await expect(limits).toContainText(/Renova em 09\/01/);
});
