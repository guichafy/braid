import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildInspectPrompt,
  elementOverlayBox,
  formatElementLabel,
  pagePoint,
  queueAction,
  sameOrigin,
  currentRoute,
  routeUrl,
  screenName,
} from "../src/agent/browser.ts";
import {
  connectedVite,
  createServerLogs,
  formatPreparingLabel,
  formatRunningLabel,
  formatServerActionLabel,
  isPreparing,
  keepUnchanged,
  parseVitePreference,
  rememberedViteId,
  resolveSelectedTarget,
  shouldAutoFillAddress,
  vitePreferenceKey,
} from "../src/agent/devServer.ts";
import {
  CODEX_SIGN_IN,
  DEVIN_REPOSITORY,
  PROVIDERS,
  asksForCodexAccount,
  isCodexSignIn,
  isDevinRepository,
  isLocalDevin,
  isSessionGone,
  SESSION_GONE,
  refusesItems,
  runsDevinRepository,
  usesCodexKey,
  agentDisplayName,
  binaryMatchesProvider,
  canShareCodeBrowser,
  presetConfig,
  resolveProvider,
  supportsLocalInventory,
} from "../src/agent/providers.ts";
import {
  announcedMode,
  contextWindow,
  hasModelArg,
  isSkillCommand,
  launchOptions,
  modelName,
  modelWithLevel,
  permissionModesFor,
  permissionSettings,
  sentSkills,
  sessionEvent,
} from "../src/agent/session.ts";
import {
  applyUpdate,
  artifacts,
  buildHistoryContext,
  colorReviewRequest,
  formatElapsed,
  deriveChatTitle,
  localPreviewUrl,
  outputsFor,
  recoveryStatus,
  resumeBlock,
  responseText,
} from "../src/agent/turn.ts";

const target = { docId: "doc", nodeId: "1:2", name: "Card" };
const base = {
  id: "1",
  request: "implemente",
  mode: "code",
  mock: false,
  target,
  tools: [],
  files: [],
  response: "",
  plan: [],
};
const update = (type, props) => ({ eventType: "session_update", update_type: type, ...props });

test("only interrupted or cancelled requests are eligible for manual recovery", () => {
  const stopped = (stopReason) => recoveryStatus({ ...base, result: { stopReason } });
  assert.equal(stopped("end_turn"), null);
  assert.equal(stopped("empty_response"), null);
  assert.equal(stopped("cancelled"), "cancelled");
  assert.equal(stopped("error"), "interrupted");
  assert.equal(recoveryStatus({ ...base, error: "offline" }), "interrupted");
  assert.equal(recoveryStatus(base), "interrupted"); // Reopened while the result was missing.
  assert.equal(recoveryStatus({ ...base, error: "Pedido cancelado antes do envio." }), "cancelled");
});

test("resume requires the original agent and every private attachment", () => {
  const attached = { ...base, request: "Veja\n\nContexto anexado ao pedido\nMensagem anexada · Design" };
  const options = { mode: "code", mock: false, targetAvailable: true, hasReference: false, hasPrivateContext: false, hasImages: false };
  assert.equal(resumeBlock(base, options), "");
  assert.match(resumeBlock(base, { ...options, mock: true }), /agente/);
  assert.match(resumeBlock(base, { ...options, mode: "presentation" }), /agente/);
  assert.match(resumeBlock(base, { ...options, targetAvailable: false }), /camada/);
  assert.match(resumeBlock(attached, options), /anexos/);
  assert.equal(resumeBlock(attached, { ...options, hasPrivateContext: true }), "");
  assert.match(resumeBlock({ ...base, images: 2 }, options), /imagens/);
  assert.equal(resumeBlock({ ...base, images: 2 }, { ...options, hasImages: true }), "");
  assert.match(resumeBlock({ ...base, request: "a".repeat(64 * 1024) + "\n…" }, options), /incompleto/);
  assert.match(resumeBlock({ ...base, taskKind: "design_diff" }, options), /referência/);
});

test("separate messages of the agent are not glued", () => {
  const chunk = (text, messageId) => update("agent_message_chunk", { text, raw: messageId ? { messageId } : {} });
  const tool = update("tool_call", { tool_call_id: "a", tool_title: "read", tool_status: "completed" });
  const done = update("tool_call_update", { tool_call_id: "a", tool_status: "completed" });
  const answer = (...events) => events.reduce(applyUpdate, base).response;
  assert.equal(answer(chunk("Do"), chunk("ne.")), "Done.");
  assert.equal(answer(tool, chunk("A")), "A");
  assert.equal(answer(chunk("A"), tool, chunk("B"), done, chunk("C")), "A\nBC");
  assert.equal(answer(chunk("A\n"), tool, chunk("B")), "A\nB");
  assert.equal(answer(chunk("A", "1"), tool, chunk("B", "1"), chunk("C", "2")), "AB\nC");
  // A token proposal that opens its own message is found.
  const proposal = answer(chunk("Vou propor."), tool, chunk('```braid-token-proposal\n{}\n```'));
  assert.match(proposal, /^```braid-token-proposal$/m);
  assert.equal(responseText(proposal), "Vou propor.");
});

test("updates modify one tool and streamed code is available only after the closing fence", () => {
  let turn = applyUpdate(
    base,
    update("tool_call", { tool_call_id: "a", tool_title: "read", tool_status: "in_progress" }),
  );
  turn = applyUpdate(turn, update("agent_message_chunk", { text: "Feito\n```html\n<b>Olá</b>\n" }));
  assert.equal(artifacts(turn.response).html, undefined);
  assert.equal(responseText(turn.response), "Feito");
  turn = applyUpdate(turn, update("tool_call_update", { tool_call_id: "a", tool_status: "completed" }));
  turn = applyUpdate(
    turn,
    update("agent_message_chunk", { text: "```\n\n```tsx\r\nconst x = 1;\r\n```\nFinal" }),
  );
  assert.deepEqual(turn.tools, [{ id: "a", title: "read", status: "completed" }]);
  assert.equal(artifacts(turn.response).html, "<b>Olá</b>");
  assert.equal(artifacts(turn.response).code.at(-1).code, "const x = 1;");
  assert.equal(responseText(turn.response), "Feito\n\nFinal");
  assert.equal(base.tools.length, 0);
});

test("outputs stay with their document and selection, skipping failed, design and cancelled turns", () => {
  const png = { ...base, result: { screenshot: "image", stopReason: "end_turn" } };
  const turns = [
    { ...png, target: { ...target, docId: "other" } },
    { ...png, target: { ...target, nodeId: "other" } },
    { ...png, result: { ...png.result, stopReason: "cancelled" } },
    { ...png, mode: "design" },
    { ...png, error: "failed" },
    png,
  ];
  assert.equal(outputsFor(turns, target).length, 1);
  assert.equal(outputsFor(turns, target)[0].png, "image");
  assert.deepEqual(outputsFor(turns, null), []);
});

test("unattached requests have a separate code and preview history", () => {
  const response = "```tsx\nexport default function Button() {}\n```\n```html\n<button>Pay</button>\n```";
  const detached = { ...base, target: null, response };
  const turns = [{ ...base, response, id: "attached" }, detached];
  const outputs = outputsFor(turns, null);
  assert.deepEqual(outputs.map(({ turn }) => turn.id), [detached.id]);
  assert.equal(outputs[0].code[0].language, "tsx");
  assert.equal(outputs[0].html, "<button>Pay</button>");
  assert.deepEqual(outputsFor(turns, target).map(({ turn }) => turn.id), ["attached"]);
});

test("local server URLs are limited to loopback ports, excluding the app origin", () => {
  const parse = (input) => localPreviewUrl(input, "http://localhost:1420");
  for (const bad of [
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "http://localhost:0",
    "https://localhost.example:3333",
    "http://localhost:3000@example.com",
    "http://name@localhost:3000",
    "file:///etc",
    "javascript:alert(1)",
    "https://127.0.0.1",
    "data:text/html,hello",
    "bad",
  ]) {
    assert.equal(parse(bad), null);
  }
  assert.equal(parse("http://127.0.0.1:3000/app"), "http://127.0.0.1:3000/app");
  assert.equal(parse("http://[::1]:5173"), "http://[::1]:5173/");
});

test("plan updates replace existing entries and repeated file events do not duplicate paths", () => {
  const first = applyUpdate(base, update("plan", { raw: { entries: [{ content: "mapear" }] } }));
  const second = applyUpdate(
    first,
    update("plan", { raw: { entries: [{ content: "mapear", status: "completed" }] } }),
  );
  assert.deepEqual(second.plan, [{ content: "mapear", status: "completed" }]);
  const event = { eventType: "file_written", path: "Card.tsx" };
  assert.deepEqual(applyUpdate(applyUpdate(second, event), event).files, ["Card.tsx"]);
});

test("session metadata is scoped to the active connection, including between prompts", () => {
  const first = { connected: true, sessionId: "a", details: { options: [] } };
  const other = { ...first, sessionId: "b" };
  const updated = { ...first, details: { options: [{ id: "model", current: "m1", choices: [] }] } };
  assert.equal(sessionEvent(first, { eventType: "session_changed", info: other }), first);
  assert.equal(sessionEvent(first, { eventType: "session_changed", info: updated }), updated);
  assert.equal(sessionEvent(other, { eventType: "connected", info: first }), first);
  const ended = sessionEvent(updated, { eventType: "disconnected" });
  assert.equal(ended.connected, false);
  assert.equal(sessionEvent(ended, { eventType: "session_changed", info: updated }), ended);
  assert.equal(modelName(ended), null);
  assert.equal(modelName(updated), "m1");
});

test("context uses ACP tokens or a declared context setting and never infers a window from a model", () => {
  const session = { details: { options: [
    { id: "m", category: "model", current: "large", choices: [{ value: "large", name: "Example" }] },
  ] } };
  assert.equal(modelName(session), "Example");
  assert.equal(contextWindow(session), null);
  session.details.options.push({ id: "context_size", current: "200k", choices: [] });
  assert.equal(contextWindow(session).label, "200k");
  session.details.usage = { used: 0, size: 10 };
  assert.equal(contextWindow(session).percent, 0);
  session.details.usage = { used: 3, size: 10 };
  assert.equal(contextWindow(session).percent, 30);
  session.details.usage = { used: 11, size: 10 };
  assert.equal(contextWindow(session).percent, 100);
});

test("launch options exclude credentials and do not claim overrides in cloud or simulation", () => {
  const config = { binary: "/bin/devin", args: ["acp", "--process-model=in-process", "--key", "PRIVATE"], model: "opus", env: { WINDSURF_API_KEY: "PRIVATE" } };
  assert.equal(launchOptions(config).model, "opus");
  assert.equal(launchOptions(config).process, "in-process");
  assert(!JSON.stringify(launchOptions(config)).includes("PRIVATE"));
  assert.equal(launchOptions({ ...config, args: ["acp", "--cloud"] }).model, null);
  assert.equal(launchOptions({ ...config, useMockAgent: true }).model, null);
});

test("permission requests are local to Devin ACP and default to Manual", () => {
  const devin = { binary: "/usr/local/bin/devin", args: ["acp"] };
  assert.equal(launchOptions(devin).permission, "manual");
  for (const mode of ["manual", "edit", "smart", "bypass"]) {
    assert.equal(launchOptions({ ...devin, permissionMode: mode }).permission, mode);
  }
  for (const overrides of [
    { useMockAgent: true },
    { binary: "not-devin" },
    { args: ["other"] },
    { args: ["acp", "--cloud"] },
    { args: ["--sandbox", "acp"] },
  ]) {
    const config = { ...devin, permissionMode: "bypass", ...overrides };
    assert.equal(launchOptions(config).permission, null);
    assert.deepEqual(permissionSettings(config).args, config.args);
  }
});

test("old permission arguments migrate once and unrelated argument boundaries survive", () => {
  const custom = ["--config", "/project/dir with space/settings.toml", "acp", "--process-model=in-process"];
  const devin = { binary: "devin", permissionMode: "smart" };
  for (const [legacy, expected] of [
    ["normal", "manual"], ["accept-edits", "edit"], ["smart", "smart"], ["dangerous", "bypass"],
  ]) {
    for (const flag of [["--permission-mode", legacy], ["--permission-mode=" + legacy]]) {
      const args = [...flag, ...custom];
      const parsed = permissionSettings({ ...devin, args });
      assert.equal(parsed.permissionMode, expected);
      assert.deepEqual(parsed.args, custom);
      assert.deepEqual(args, [...flag, ...custom]);
    }
  }
  for (const flag of [["--permission-mode"], ["--permission-mode=unknown"], ["--permission-mode=smart", "--permission-mode=dangerous"]]) {
    const config = { ...devin, args: ["acp", ...flag] };
    assert.equal(permissionSettings(config).invalid, true);
    assert.equal(launchOptions(config).permission, null);
  }
});

test("the ACP session mode is independent of the app's requested permission mode", () => {
  const mode = { id: "mode", current: "accept-edits", choices: [{ value: "accept-edits", name: "Code" }] };
  const session = { connected: true, details: { options: [mode] } };
  assert.equal(announcedMode(session), "Code (accept-edits)");
  assert.equal(announcedMode({ ...session, isMock: true }), null);
  assert.equal(announcedMode({ ...session, connected: false }), null);
  assert.equal(announcedMode({ ...session, details: { options: [] } }), null);
});

test("preview maps pointer events to Chrome pixels at the scaled viewport", () => {
  const rect = { left: 40, top: 36, width: 195, height: 422 };
  const frame = { width: 390, height: 844 };
  assert.deepEqual(pagePoint(rect, frame, 105, 100), { x: 130, y: 128 });
  assert.deepEqual(pagePoint(rect, frame, -1, 499), { x: 0, y: 843 });
});

test("preview coalesces motion while preserving clicks, scroll distance and keyboard input", () => {
  const queue = [];
  const mouse = (event, x, deltaY) => ({ kind: "mouse", event, x, y: 4, deltaX: 0, deltaY });
  const click = mouse("mousePressed", 34);
  const key = { kind: "key", event: "keyDown", key: "a" };
  for (const action of [
    { kind: "frame" }, mouse("mouseMoved", 32), mouse("mouseMoved", 34), click,
    mouse("mouseWheel", 35, 3), mouse("mouseWheel", 36, 7), key,
  ]) queueAction(queue, action);
  assert.deepEqual(queue, [mouse("mouseMoved", 34), click, mouse("mouseWheel", 36, 10), key]);
});

test("Vite preferences are isolated by project and repository and exclude process details", () => {
  const key = vitePreferenceKey("/projects/Store", "/repos/UI");
  assert.match(key, /^braid\.vite\.v1\.[a-f0-9]{16}$/);
  assert.equal(key, vitePreferenceKey("/projects/Store", "/repos/UI"));
  assert.notEqual(key, vitePreferenceKey("/projects/Admin", "/repos/UI"));
  assert.notEqual(key, vitePreferenceKey("/projects/Store", "/repos/Other"));
  const snapshot = {
    external: true, status: "running", port: 6000, url: "http://[::1]:6000/",
    activeTargetId: "web:dev", candidates: [], logs: [], repoPath: "/repos/UI",
  };
  const saved = connectedVite(snapshot);
  assert.deepEqual(saved, { targetId: "web:dev", host: "[::1]", port: 6000, enabled: true });
  assert.deepEqual(parseVitePreference(JSON.stringify(saved)), saved);
  assert.equal(connectedVite({ ...snapshot, external: false }), null);
  assert.equal(parseVitePreference("{"), null);
  for (const patch of [{ host: "example.org" }, { port: 1420 }, { port: 70000 }, { enabled: "yes" }]) {
    assert.equal(parseVitePreference(JSON.stringify({ ...saved, ...patch })), null);
  }
});

test("a saved Vite endpoint selects only a current verified ticket for the approved target", () => {
  const target = { id: "root:dev", trusted: true, framework: "vite" };
  const saved = { targetId: target.id, host: "127.0.0.1", port: 6210, enabled: true };
  const snapshot = {
    status: "available", activeTargetId: target.id, plan: { targets: [target] },
    candidates: [
      { id: "other-port", port: 5173, url: "http://127.0.0.1:5173/" },
      { id: "other-host", port: 6210, url: "http://[::1]:6210/" },
      { id: "unverified", port: 6210, url: null },
    ],
  };
  assert.equal(rememberedViteId(snapshot, saved), null);
  snapshot.candidates.push({ id: "fresh", port: 6210, url: "http://127.0.0.1:6210/" });
  assert.equal(rememberedViteId(snapshot, saved), "fresh");
  assert.equal(rememberedViteId({ ...snapshot, status: "error" }, saved), null);
  assert.equal(rememberedViteId({ ...snapshot, activeTargetId: "other" }, saved), null);
  target.trusted = false;
  assert.equal(rememberedViteId(snapshot, saved), null);
});

test("dev server helpers resolve active, preferred, and recommended targets and preserve user-edited URLs", () => {
  const vite = {
    id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite",
    packageManager: "pnpm", scriptName: "dev", scriptCommand: "vite",
    displayCommand: "pnpm run dev", cwdRelative: "", defaultPort: 5173,
    revision: "r1", trusted: false, dependenciesInstalled: true, portBlocked: false,
  };
  const next = {
    ...vite, id: "apps/web:dev", name: "apps/web · dev", framework: "next",
    frameworkLabel: "Next.js", scriptCommand: "next dev", cwdRelative: "apps/web",
    defaultPort: 3000,
  };
  const generic = {
    ...vite, id: "root:start", name: "start", framework: "node-script",
    frameworkLabel: "Servidor local", scriptName: "start",
  };
  const plan = { repoPath: "/projects/Loja", targets: [vite, next, generic], recommendedId: "root:dev", warnings: [] };

  assert.equal(resolveSelectedTarget(null, null, null), null);
  assert.equal(resolveSelectedTarget(plan, null, null).id, "root:dev");
  assert.equal(resolveSelectedTarget(plan, "apps/web:dev", null).id, "apps/web:dev");
  assert.equal(resolveSelectedTarget(plan, "apps/web:dev", "root:start").id, "root:start");
  assert.equal(resolveSelectedTarget(plan, "missing", null).id, "root:dev");

  assert.equal(formatServerActionLabel(vite), "Iniciar Vite");
  assert.equal(formatServerActionLabel(next), "Iniciar Next.js");
  assert.equal(formatServerActionLabel(generic), "Iniciar start");
  assert.equal(formatRunningLabel({ port: 5173, url: "http://localhost:5173/" }, vite), "Vite · :5173");
  assert.equal(formatRunningLabel({ port: null, url: null }, vite), "Vite");

  assert.equal(shouldAutoFillAddress("", false, null), true);
  assert.equal(shouldAutoFillAddress("http://localhost:5173/", false, "http://localhost:5173/"), true);
  assert.equal(shouldAutoFillAddress("http://localhost:3000/custom", false, "http://localhost:5173/"), false);
  assert.equal(shouldAutoFillAddress("", true, null), false);
});

test("an install counts as preparing and has its own label", () => {
  const vite = { frameworkLabel: "Vite" };
  assert.equal(formatPreparingLabel("installing", vite), "Instalando dependências…");
  assert.equal(formatPreparingLabel("starting", vite), "Iniciando Vite…");
  assert.equal(formatPreparingLabel("starting", null), "Iniciando servidor…");
  const all = ["stopped", "available", "installing", "starting", "running", "stopping", "error"];
  assert.deepEqual(all.filter(isPreparing), ["installing", "starting"]);
});

test("deriveChatTitle and buildHistoryContext normalize, strip fences, and keep most recent turns", () => {
  assert.equal(deriveChatTitle("   Crie   uma\ntela de login  "), "Crie uma tela de login");
  assert.equal(deriveChatTitle("   "), "Nova conversa");
  assert.equal(deriveChatTitle("a".repeat(80), 10), "aaaaaaaaaa…");

  assert.equal(buildHistoryContext([]), "");
  const turns = [
    {
      ...base,
      id: "t1",
      request: "Primeiro pedido antigo " + "x".repeat(300),
      response: "Resposta inicial\n```tsx\nconst huge = 1;\n```\nResumo 1",
      files: ["src/Old.tsx"],
    },
    {
      ...base,
      id: "t2",
      request: "Ajuste o botão primário",
      response: "Ajustei o espaçamento e a cor do botão.\n```braid-token-proposal\n{}\n```",
      files: ["src/Button.tsx"],
    },
  ];
  // What the person wrote while the agent worked is part of the conversation.
  assert.match(buildHistoryContext([{ ...turns[1], steers: ["Use a cor nova"] }]), /botão primário\nUsuário, durante o pedido: Use a cor nova\nAssistente/);
  const full = buildHistoryContext(turns, 4000);
  assert.match(full, /\[Turno 1 · Alvo: Card\]/);
  assert.match(full, /\[Turno 2 · Alvo: Card\]/);
  assert.match(full, /Arquivos: src\/Button\.tsx/);
  assert.doesNotMatch(full, /const huge/);
  assert.doesNotMatch(full, /braid-token-proposal/);

  const tight = buildHistoryContext(turns, 220);
  assert.match(tight, /Turnos anteriores omitidos/);
  assert.match(tight, /Ajuste o botão primário/);
  assert.doesNotMatch(tight, /Primeiro pedido antigo/);
});

test("the refusal of Codex is recognized by the text of the backend", () => {
  const errors = readFileSync(new URL("../src-tauri/src/error.rs", import.meta.url), "utf8");
  assert.equal(errors.match(/#\[error\("([^"]+)"\)\]\s*CodexSignIn,/)?.[1], CODEX_SIGN_IN);
  assert.ok(isCodexSignIn(CODEX_SIGN_IN));
  assert.ok(isCodexSignIn(new Error(CODEX_SIGN_IN)));
  assert.ok(!isCodexSignIn("ACP protocol error: Faça login no Claude Code."));
});

test("the question about the repository of Devin is recognized by the text of the backend", () => {
  const errors = readFileSync(new URL("../src-tauri/src/error.rs", import.meta.url), "utf8");
  assert.equal(errors.match(/#\[error\("([^"]+)"\)\]\s*DevinRepository,/)?.[1], DEVIN_REPOSITORY);
  assert.ok(isDevinRepository(new Error(DEVIN_REPOSITORY)));
  assert.ok(!isDevinRepository(CODEX_SIGN_IN));
  assert.equal(errors.match(/#\[error\("([^"]+)"\)\]\s*SessionGone,/)?.[1], SESSION_GONE);
  assert.ok(isSessionGone(new Error(SESSION_GONE)));
});

test("every Devin of this computer asks about the repository", () => {
  const devin = { provider: "devin", binary: "devin", args: ["acp"], useMockAgent: false };
  assert.ok(isLocalDevin(devin));
  assert.ok(!isLocalDevin({ ...devin, useMockAgent: true }));
  assert.ok(!isLocalDevin({ ...devin, provider: "codex" }));
  // The sandbox is only for its commands.
  assert.ok(isLocalDevin({ ...devin, args: ["acp", "--sandbox"] }));
  assert.ok(!isLocalDevin({ ...devin, args: ["acp", "--cloud"] }));

  // The program decides the question, and not the name that the person gave to the agent.
  for (const provider of ["devin", "custom", null]) {
    const agent = { ...devin, provider, binary: "/opt/bin/devin" };
    assert.ok(runsDevinRepository(agent));
    assert.ok(runsDevinRepository({ ...agent, args: ["--sandbox", "acp"] }));
    assert.ok(!runsDevinRepository({ ...agent, args: ["acp", "--cloud=1"] }));
    assert.ok(!runsDevinRepository({ ...agent, useMockAgent: true }));
  }
  assert.ok(runsDevinRepository({ ...devin, binary: "wrapper" }));
  assert.ok(!runsDevinRepository({ ...devin, provider: "custom", binary: "wrapper" }));
  assert.ok(!isLocalDevin({ ...devin, provider: "custom" }));
});

test("Devin sandbox from settings or the app disables items and mode", () => {
  const devin = { provider: "devin", binary: "devin", args: ["acp"], useMockAgent: false };
  for (const [overrides, enabled] of [
    [{ devinSandboxEnv: true }, true],
    [{ devinSandboxEnv: false }, false],
    [{ env: { DEVIN_SANDBOX: "1" } }, true],
    [{ env: { DEVIN_SANDBOX: "" }, devinSandboxEnv: true }, false],
    [{ args: ["acp", "--sandbox"], env: { DEVIN_SANDBOX: "" } }, true],
  ]) {
    const config = { ...devin, ...overrides };
    assert.equal(refusesItems(config), enabled);
    assert.equal(launchOptions(config).permission, enabled ? null : "manual");
    assert.ok(runsDevinRepository(config));
    assert.equal(refusesItems({ ...config, provider: "custom" }), enabled);
    assert.ok(!refusesItems({ ...config, provider: "custom", binary: "wrapper" }));
  }
});

test("the agents that receive nothing are the ones of the backend", () => {
  const devin = { provider: "devin", binary: "devin", args: ["acp"], useMockAgent: false };
  for (const provider of ["devin", "custom", null]) {
    const agent = { ...devin, provider, binary: "/opt/bin/devin" };
    assert.ok(!refusesItems(agent));
    for (const flag of ["--cloud", "--cloud=1", "--sandbox", "--sandbox=strict"]) {
      assert.ok(refusesItems({ ...agent, args: ["acp", flag] }), `${provider} ${flag}`);
    }
  }
  for (const provider of ["claude_code", "codex", "custom"]) {
    const agent = { provider, binary: "wrapper", args: ["--sandbox"], useMockAgent: false };
    assert.ok(!refusesItems(agent));
    assert.ok(refusesItems({ ...agent, useMockAgent: true }));
  }
});

test("only Codex without a key asks for the account", () => {
  const codex = { provider: "codex", binary: "", args: [], useMockAgent: false, env: {} };
  assert.ok(asksForCodexAccount(codex));
  assert.ok(asksForCodexAccount({ ...codex, provider: null, binary: "/opt/codex-acp" }));
  assert.ok(!asksForCodexAccount({ ...codex, provider: "claude_code" }));
  assert.ok(!asksForCodexAccount({ ...codex, useMockAgent: true }));
  for (const name of ["CODEX_API_KEY", "OPENAI_API_KEY"]) {
    assert.ok(usesCodexKey({ ...codex, env: { [name]: "sk-PRIVATE" } }));
    assert.ok(!asksForCodexAccount({ ...codex, env: { [name]: "sk-PRIVATE" } }));
    assert.ok(asksForCodexAccount({ ...codex, env: { [name]: "  " } }));
    assert.ok(!usesCodexKey({ ...codex, provider: "claude_code", env: { [name]: "sk-PRIVATE" } }));
  }
  // The login of the terminal is another one.
  assert.doesNotMatch(PROVIDERS.codex.loginHint, /codex login/);
});

test("providers resolve explicitly or by binary, match known executables, and expose neutral metadata", () => {
  assert.deepEqual(Object.keys(PROVIDERS), ["devin", "claude_code", "codex", "custom"]);
  assert.equal(PROVIDERS.devin.apiKeyEnv, "WINDSURF_API_KEY");
  assert.equal(PROVIDERS.claude_code.apiKeyEnv, "ANTHROPIC_API_KEY");
  assert.equal(PROVIDERS.codex.apiKeyEnv, "CODEX_API_KEY");
  assert.equal(PROVIDERS.custom.apiKeyEnv, null);

  assert.equal(resolveProvider({ provider: "codex", binary: "devin", args: ["acp"] }), "codex");
  assert.equal(resolveProvider({ binary: "devin", args: ["acp"] }), "devin");
  assert.equal(resolveProvider({ binary: "C:\\bin\\devin.exe", args: ["acp", "--cloud"] }), "devin");
  assert.equal(resolveProvider({ binary: "devin", args: [] }), "custom");
  assert.equal(resolveProvider({ binary: "/opt/bin/claude-agent-acp", args: [] }), "claude_code");
  assert.equal(resolveProvider({ binary: "claude-code-acp.cmd", args: [] }), "claude_code");
  assert.equal(resolveProvider({ binary: "/usr/local/bin/codex-acp", args: [] }), "codex");
  assert.equal(resolveProvider({ binary: "outro-agente", args: ["acp"] }), "custom");

  assert.equal(binaryMatchesProvider("/opt/bin/claude-agent-acp", "claude_code"), true);
  assert.equal(binaryMatchesProvider("claude-code-acp", "claude_code"), true);
  assert.equal(binaryMatchesProvider("outro-agente", "claude_code"), false);
  assert.equal(binaryMatchesProvider("", "claude_code"), false);
  assert.equal(binaryMatchesProvider("/usr/local/bin/codex-acp", "codex"), true);
  assert.equal(binaryMatchesProvider("devin", "codex"), false);
  assert.equal(binaryMatchesProvider("C:\\bin\\devin.exe", "devin"), true);
  assert.equal(binaryMatchesProvider("outro-agente", "custom"), true);

  const devinCfg = {
    provider: "devin",
    binary: "devin",
    args: ["acp"],
    permissionMode: "bypass",
    model: "swe-1.5",
    agentType: "review",
    useMockAgent: false,
    env: { WINDSURF_API_KEY: "SECRET" },
  };
  const claudePreset = presetConfig("claude_code", devinCfg);
  assert.equal(claudePreset.provider, "claude_code");
  assert.equal(claudePreset.binary, "");
  assert.deepEqual(claudePreset.args, []);
  assert.equal(claudePreset.permissionMode, "manual");
  assert.equal(claudePreset.model, null);
  assert.equal(claudePreset.agentType, null);
  assert.deepEqual(claudePreset.env, {});

  const smartDevin = { ...devinCfg, permissionMode: "smart" };
  const codexPreset = presetConfig("codex", smartDevin);
  assert.equal(codexPreset.provider, "codex");
  assert.equal(codexPreset.binary, "");
  assert.deepEqual(codexPreset.args, []);
  assert.equal(codexPreset.permissionMode, "smart");
  assert.equal(codexPreset.model, null);
  assert.equal(codexPreset.agentType, null);
  assert.deepEqual(codexPreset.env, {});

  const devinPreset = presetConfig("devin", claudePreset, {
    provider: "devin",
    adapterPath: "/opt/homebrew/bin/devin",
    cliPath: null,
    install: null,
  });
  assert.equal(devinPreset.provider, "devin");
  assert.equal(devinPreset.binary, "/opt/homebrew/bin/devin");
  assert.deepEqual(devinPreset.args, ["acp"]);
  assert.equal(devinPreset.permissionMode, "manual");

  const devinDefault = presetConfig("devin", claudePreset);
  assert.equal(devinDefault.binary, "devin");
  assert.deepEqual(devinDefault.args, ["acp"]);

  const customPreset = presetConfig("custom", smartDevin);
  assert.equal(customPreset.provider, "custom");
  assert.equal(customPreset.permissionMode, undefined);
  assert.equal(customPreset.agentType, null);
  assert.equal(customPreset.binary, "");
  assert.deepEqual(customPreset.args, []);
  assert.deepEqual(customPreset.env, {});

  const allSecrets = {
    WINDSURF_API_KEY: "SECRET_W",
    ANTHROPIC_API_KEY: "SECRET_A",
    CODEX_API_KEY: "SECRET_C",
    OPENAI_API_KEY: "SECRET_O",
  };
  for (const [from, to] of [
    ["devin", "claude_code"],
    ["claude_code", "codex"],
    ["codex", "custom"],
    ["custom", "devin"],
  ]) {
    const switched = presetConfig(to, { ...devinCfg, provider: from, env: allSecrets });
    assert.deepEqual(switched.env, {});
  }
  const sameDevin = presetConfig("devin", { ...devinCfg, env: { WINDSURF_API_KEY: "KEEP_ME" } });
  assert.deepEqual(sameDevin.env, { WINDSURF_API_KEY: "KEEP_ME" });
  const sameClaude = presetConfig("claude_code", { ...claudePreset, env: { ANTHROPIC_API_KEY: "KEEP_A" } });
  assert.deepEqual(sameClaude.env, { ANTHROPIC_API_KEY: "KEEP_A" });

  assert.equal(agentDisplayName(claudePreset), "Claude Code");
  assert.equal(agentDisplayName({ ...claudePreset, useMockAgent: true }), "Simulador local");
  const named = (agentName) => ({ connected: true, isMock: false, agentName });
  assert.equal(agentDisplayName(claudePreset, named("@agentclientprotocol/claude-agent-acp")), "Claude Code");
  assert.equal(agentDisplayName(codexPreset, named("@agentclientprotocol/codex-acp")), "Codex");
  assert.equal(agentDisplayName(devinCfg, named("Affogato")), "Devin CLI");
  assert.equal(agentDisplayName(customPreset, named(" Meu agente ")), "Meu agente");
  assert.equal(agentDisplayName(customPreset, named(null)), "Personalizado");
  assert.equal(agentDisplayName(customPreset, named(" ")), "Personalizado");
  assert.equal(
    agentDisplayName(customPreset, { connected: false, isMock: false, agentName: "Stale" }),
    "Personalizado",
  );
  assert.equal(
    agentDisplayName(claudePreset, { connected: true, isMock: true, agentName: "Mock" }),
    "Simulador local",
  );
  assert.equal(
    agentDisplayName(claudePreset, { connected: false, isMock: true, agentName: "Stale" }),
    "Claude Code",
  );

  assert.equal(canShareCodeBrowser(devinCfg), true);
  assert.equal(canShareCodeBrowser({ ...devinCfg, args: ["acp", "--cloud"] }), false);
  assert.equal(canShareCodeBrowser({ ...devinCfg, useMockAgent: true }), false);
  assert.equal(canShareCodeBrowser({ ...claudePreset, args: ["--cloud"] }), true);
  assert.equal(canShareCodeBrowser({ ...codexPreset, args: ["--cloud"] }), true);
  assert.equal(canShareCodeBrowser({ ...customPreset, args: ["--cloud"] }), true);

  assert.equal(supportsLocalInventory(devinCfg), true);
  assert.equal(supportsLocalInventory({ ...devinCfg, args: ["acp", "--cloud"] }), false);
  assert.equal(supportsLocalInventory({ ...devinCfg, useMockAgent: true }), false);
  assert.equal(supportsLocalInventory(claudePreset), false);
  assert.equal(supportsLocalInventory(codexPreset), false);
  assert.equal(supportsLocalInventory(customPreset), false);
});

test("multi-provider permissions and launchOptions preserve custom args verbatim and exclude secrets", () => {
  for (const provider of ["claude_code", "codex"]) {
    const baseCfg = {
      provider,
      binary: "",
      args: ["--flag", "value"],
      model: provider === "claude_code" ? "sonnet" : "gpt-5",
      agentType: "ignored",
      useMockAgent: false,
      env: { ANTHROPIC_API_KEY: "PRIVATE", CODEX_API_KEY: "PRIVATE" },
    };
    assert.equal(permissionSettings(baseCfg).permissionMode, "manual");
    assert.equal(launchOptions(baseCfg).permission, "manual");
    for (const mode of ["manual", "edit", "smart", "bypass"]) {
      const opts = launchOptions({ ...baseCfg, permissionMode: mode });
      assert.equal(opts.provider, provider);
      assert.equal(opts.devin, false);
      assert.equal(opts.permission, mode);
      assert.equal(opts.model, baseCfg.model);
      assert.equal(opts.agentType, null);
      assert.equal(opts.process, null);
      assert.equal(opts.fallback, null);
      assert(!JSON.stringify(opts).includes("PRIVATE"));
    }
    assert.deepEqual(permissionSettings({ ...baseCfg, args: ["--permission-mode", "smart"] }).args, ["--permission-mode", "smart"]);
    assert.equal(permissionSettings({ ...baseCfg, args: ["--permission-mode", "smart"] }).invalid, false);
    assert.equal(launchOptions({ ...baseCfg, useMockAgent: true }).permission, null);
  }

  assert.match(permissionModesFor("codex").manual.description, /workspace-write/);
  assert.match(permissionModesFor("codex").manual.description, /Designer/);
  assert.match(permissionModesFor("claude_code").manual.description, /Designer/);
  assert.match(permissionModesFor("custom").manual.description, /Designer/);
  assert.match(permissionModesFor("claude_code").bypass.description, /em Tarefas \(bypassPermissions\)/);

  const customCfg = {
    provider: "custom",
    binary: "outro-agente",
    args: ["--permission-mode", "custom-value", "--model", "ignored"],
    permissionMode: "bypass",
    model: "my-model",
    agentType: "ignored",
    useMockAgent: false,
    env: { TOKEN: "PRIVATE" },
  };
  const customPerms = permissionSettings(customCfg);
  assert.equal(customPerms.permissionMode, undefined);
  assert.equal(customPerms.invalid, false);
  assert.deepEqual(customPerms.args, customCfg.args);
  const customLaunch = launchOptions(customCfg);
  assert.equal(customLaunch.provider, "custom");
  assert.equal(customLaunch.permission, null);
  assert.equal(customLaunch.model, "my-model");
  assert.equal(customLaunch.agentType, null);
  assert(!JSON.stringify(customLaunch).includes("PRIVATE"));
});

test("isSkillCommand recognizes category skills and dollar-prefixed names", () => {
  assert.equal(isSkillCommand({ name: "review", category: "Skills" }), true);
  assert.equal(isSkillCommand({ name: "review", category: "skills" }), true);
  assert.equal(isSkillCommand({ name: "$frontend-design", category: null }), true);
  assert.equal(isSkillCommand({ name: "compact", category: "Session" }), false);
  assert.equal(isSkillCommand({ name: "help", category: null }), false);
});

test("sentSkills lists what Braid sent by name, once each", () => {
  const sent = [
    "braid/mcp:braid@app",
    "plugin:shadcn/mcp:shadcn@0123456789ab",
    "plugin:shadcn/skill:shadcn@0123456789ab",
    "skill:given/skill:given@000000000000",
    "repository/skill:.claude/skills/deploy@abcabcabcabc",
    "plugin:team/skill:deploy@abcabcabcabc",
  ];
  assert.deepEqual(sentSkills({ sent }), ["shadcn", "given", "deploy"]);
  assert.deepEqual(sentSkills({ sent: [] }), []);
});

test("hasModelArg detects explicit --model flags only for Devin", () => {
  assert.equal(hasModelArg({ provider: "devin", binary: "devin", args: ["acp", "--model", "swe-1"] }), true);
  assert.equal(hasModelArg({ provider: "devin", binary: "devin", args: ["acp", "--model=swe-1"] }), true);
  assert.equal(hasModelArg({ binary: "devin", args: ["acp", "--model=swe-1"] }), true);
  assert.equal(hasModelArg({ provider: "devin", binary: "devin", args: ["acp"] }), false);
  assert.equal(hasModelArg({ provider: "claude_code", binary: "", args: ["--model", "sonnet"] }), false);
  assert.equal(hasModelArg({ provider: "codex", binary: "", args: ["--model=gpt-5"] }), false);
  assert.equal(hasModelArg({ provider: "custom", binary: "my-agent", args: ["--model", "m"] }), false);
});

test("buildInspectPrompt builds full-page and element-scoped inspection prompts with context", () => {
  const fullWithMeasure = buildInspectPrompt({ measure: true });
  assert.match(fullWithMeasure, /Chrome DevTools MCP/);
  assert.match(fullWithMeasure, /Fast Refresh/);
  assert.match(fullWithMeasure, /autorização antes de recarregar/);
  assert.match(fullWithMeasure, /compare_preview_to_figma/);

  const fullWithoutMeasure = buildInspectPrompt({ measure: false });
  assert.match(fullWithoutMeasure, /Chrome DevTools MCP/);
  assert.doesNotMatch(fullWithoutMeasure, /compare_preview_to_figma/);

  const element = {
    tag: "button",
    id: "checkout-cta",
    classes: ["btn", "btn-primary"],
    selector: "button#checkout-cta",
    role: "button",
    ariaLabel: "Finalizar pedido",
    testId: "submit-order",
    textPreview: "Finalizar pedido",
    componentName: "PrimaryButton",
    componentStack: ["PrimaryButton", "CheckoutForm", "CheckoutPage"],
    sourceLocation: "src/components/PrimaryButton.tsx:42",
    rect: { x: 92, y: 126, width: 180, height: 48 },
    styles: {
      display: "inline-flex",
      color: "rgb(255, 255, 255)",
      backgroundColor: "rgb(72, 59, 232)",
      fontSize: "14px",
      padding: "10px 16px",
      borderRadius: "8px",
    },
    ancestorDepth: 0,
    hasParent: true,
    pageUrl: "http://localhost:5173/checkout",
  };

  const scoped = buildInspectPrompt({ measure: true, element });
  assert.match(scoped, /elemento selecionado/i);
  assert.match(scoped, /Chrome DevTools MCP/);
  assert.match(scoped, /compare_preview_to_figma/);
  assert.match(scoped, /PrimaryButton/);
  assert.match(scoped, /CheckoutPage > CheckoutForm > PrimaryButton/);
  assert.match(scoped, /src\/components\/PrimaryButton\.tsx:42/);
  assert.match(scoped, /button#checkout-cta/);
  assert.match(scoped, /submit-order/);
  assert.match(scoped, /Finalizar pedido/);
  assert.match(scoped, /180 × 48 px/);
  assert.match(scoped, /http:\/\/localhost:5173\/checkout/);

  assert.equal(formatElementLabel(element), "PrimaryButton · button#checkout-cta");
  assert.equal(
    formatElementLabel({ ...element, componentName: null }),
    "button#checkout-cta",
  );
});

test("elementOverlayBox clamps and maps viewport element rects to percentage coordinates", () => {
  const frame = { width: 1000, height: 500 };
  assert.deepEqual(
    elementOverlayBox({ x: 100, y: 50, width: 200, height: 100 }, frame),
    { leftPct: 10, topPct: 10, widthPct: 20, heightPct: 20 },
  );
  // Elements partially outside the viewport clamp cleanly inside [0, 100].
  assert.deepEqual(
    elementOverlayBox({ x: -50, y: 450, width: 150, height: 100 }, frame),
    { leftPct: 0, topPct: 90, widthPct: 10, heightPct: 10 },
  );
  assert.equal(elementOverlayBox({ x: 1200, y: 0, width: 50, height: 50 }, frame), null);
  assert.equal(elementOverlayBox({ x: 0, y: 0, width: 0, height: 20 }, frame), null);
});

test("keeps the known server state when an update only repeats it", () => {
  const state = (patch = {}) => ({
    repoPath: "/p", status: "running", external: false, activeTargetId: "root:dev", url: "http://localhost:5173/",
    port: 5173, error: null, suggestInstall: false, candidates: [],
    plan: { repoPath: "/p", recommendedId: "root:dev", warnings: [], targets: [{ id: "root:dev", trusted: true }] },
    ...patch,
  });
  const known = state();
  assert.equal(keepUnchanged(known, state()), known);

  const stopped = keepUnchanged(known, state({ status: "stopped", url: null }));
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.url, null);
  assert.equal(stopped.plan, known.plan);

  const plan = { ...known.plan, targets: [{ id: "root:dev", trusted: false }] };
  assert.equal(keepUnchanged(known, state({ plan })).plan, plan);
  assert.equal(keepUnchanged(known, state({ plan: null })).plan, null);
});

test("announces server output only while someone listens", () => {
  const logs = createServerLogs();
  const seen = [];
  const stop = logs.subscribe(() => seen.push(logs.read().length));
  const empty = logs.read();
  logs.write([]);
  assert.equal(logs.read(), empty);
  logs.write([{ id: 1, stream: "stdout", text: "a" }]);
  stop();
  logs.write([]);
  assert.deepEqual(seen, [1]);
  assert.deepEqual(logs.read(), []);
});

test("only a page of the same server counts as the app being open", () => {
  const app = "http://localhost:5173/";
  assert.equal(sameOrigin("http://localhost:5173/produtos?x=1#y", app), true);
  assert.equal(sameOrigin("http://localhost:5174/", app), false);
  assert.equal(sameOrigin("http://127.0.0.1:5173/", app), false);
  assert.equal(sameOrigin("chrome-error://chromewebdata/", app), false);
  assert.equal(sameOrigin("", app), false);
});

test("the model shows the reasoning level in use instead of the one in the name of the family", () => {
  const session = (name, level, levels = ["Low", "Medium", "High"]) => ({ details: { options: [
    { id: "model", category: "model", current: "m", choices: [{ value: "m", name }] },
    ...(level ? [{ id: "effort", category: "thought_level", current: level.toLowerCase(),
      choices: levels.map((name) => ({ value: name.toLowerCase(), name })) }] : []),
  ] } });
  assert.equal(modelWithLevel(session("SWE-2.1 Medium", "High")), "SWE-2.1 · High");
  assert.equal(modelWithLevel(session("SWE-2.1 Medium", "Medium")), "SWE-2.1 · Medium");
  assert.equal(modelWithLevel(session("Claude Opus 5.6", "High")), "Claude Opus 5.6 · High");
  assert.equal(modelWithLevel(session("Fusion (Opus Medium + SWE-2 Medium)", "Low")), "Fusion (Opus Medium + SWE-2 Medium) · Low");
  assert.equal(modelWithLevel(session("SWE-2.1 Medium", null)), "SWE-2.1 Medium");
  assert.equal(modelWithLevel({ details: { options: [] } }), null);
});

test("elapsed time is short and a turn without an answer reaches the recap of the chat", () => {
  assert.equal(formatElapsed(-5), "0 s");
  assert.equal(formatElapsed(59_999), "59 s");
  assert.equal(formatElapsed(620_000), "10 min 20 s");
  const turn = { ...base, response: "", result: { stopReason: "empty_response" } };
  assert.match(buildHistoryContext([turn]), /sem escrever uma resposta/);
});

test("a screen of the app is a hash address of its server", () => {
  const app = "http://localhost:5173/";
  const routes = [
    { path: "/sign-in", name: "Sign In", file: "src/pages/SignIn.tsx" },
    { path: "/configurações", name: "Configurações", file: null },
  ];
  assert.equal(routeUrl(app, "/sign-in"), "http://localhost:5173/#/sign-in");
  assert.equal(routeUrl("http://localhost:5173/loja/", "/sign-in"), "http://localhost:5173/loja/#/sign-in");
  assert.equal(routeUrl("http://localhost:5173/#/old", "/"), "http://localhost:5173/#/");

  assert.equal(currentRoute("http://localhost:5173/#/sign-in", routes, app), routes[0]);
  // Chrome answers with the address encoded.
  assert.equal(currentRoute("http://localhost:5173/#/configura%C3%A7%C3%B5es", routes, app), routes[1]);
  assert.equal(currentRoute("http://localhost:5173/#/", routes, app), null);
  assert.equal(currentRoute("http://localhost:3000/#/sign-in", routes, app), null);
  assert.equal(currentRoute("", routes, app), null);

  assert.equal(screenName("http://localhost:5173/#/sign-in", routes, app), "Sign In");
  assert.equal(screenName("http://localhost:5173/", routes, app), "Página inicial");
  assert.equal(screenName("http://localhost:5173/#/", routes, app), "Página inicial");
  // An anchor stays in the page that is open.
  assert.equal(screenName("http://localhost:5173/#precos", routes, app), "Página inicial");
  assert.equal(screenName("http://localhost:5173/#/pedidos/7", routes, app), "/pedidos/7");
  assert.equal(screenName("http://localhost:5173/admin", routes, app), "/admin");
  assert.equal(screenName("http://localhost:3000/", routes, app), null);
});

test("the screen at `/` is the home page of the app", () => {
  const app = "http://localhost:5173/loja/";
  const home = { path: "/", name: "Catálogo", file: "src/pages/Catalogo.tsx" };
  const routes = [{ path: "/agenda", name: "Agenda", file: null }, home, { path: "/", name: "Outra", file: null }];
  for (const end of ["", "#", "#/"]) {
    assert.equal(currentRoute(app + end, routes, app), home, end);
    assert.equal(screenName(app + end, routes, app), "Catálogo", end);
  }
  assert.equal(currentRoute(`${app}#/agenda`, routes, app), routes[0]);
  for (const [page, name] of [
    // The app stays in the screen that has the anchor, and the address does not tell which one it is.
    [`${app}#precos`, "Página inicial"],
    [`${app}#/pedidos/7`, "/pedidos/7"], ["http://localhost:5173/admin", "/admin"], ["http://localhost:3000/", null],
  ]) {
    assert.equal(currentRoute(page, routes, app), null, page);
    assert.equal(screenName(page, routes, app), name, page);
  }
});

test("the review of colors names the tool and its field only when the session has them", () => {
  const names = /get_implementation_context|tokenDrift|\w+_\w+/;
  assert.match(colorReviewRequest(true), /desvios de cor do frame em tokenDrift, de get_implementation_context\./);
  assert.doesNotMatch(colorReviewRequest(false), names);
  assert.match(colorReviewRequest(false), /cores sem token no frame anexado/);
  for (const braid of [true, false]) {
    assert.match(colorReviewRequest(braid), /Aplique os tokens corretos à implementação, preserve os valores visuais e sinalize cores sem correspondência\.$/);
  }
});
