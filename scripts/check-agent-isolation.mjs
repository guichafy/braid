import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";

const PACKAGES = ["@agentclientprotocol/claude-agent-acp@0.119.2", "@agentclientprotocol/codex-acp@2.16.1"];
const AGENT_LIMIT = 60_000;
const LOGIN_LIMIT = 5 * 60_000;
const FAKE_KEY = "chave-simulada";
const DEVIN_CONFIG = {
  version: 1,
  read_config_from: {
    cursor: false, windsurf: false, claude: false, codex: false, copilot: false,
    agents_standard: false, opencode: false, vscode: false, zed: false, kiro: false, cloud: false,
  },
};
const DEVIN_ARGS = ["--process-model", "in-process", "acp"];
const INSTRUCTIONS = "given-instructions";
const RECORDED = "conversa no banco local";
const PERSONAL_FOLDERS = [".codex", ".claude", ".agents", ".config"];

const json = JSON.stringify;
const sleep = ms => new Promise(done => setTimeout(done, ms));
const live = new Set();
const results = [];
let work;
let adapters;
let mcpScript;

/** Its message is ours. Text from an agent or service may carry account data, so only the code of those errors is printed. */
class CheckError extends Error {}
const explain = error => error instanceof CheckError ? error.message : `erro inesperado (código ${error.code ?? error.name})`;

/** What a skill says only after it is loaded. Its name also goes in the request that calls it. */
const body = id => `conteúdo de ${id}`;
const proof = () => `prova-${Math.random().toString(36).slice(2)}`;

function report(status, item, detail) {
  results.push(status);
  console.log(`${status.padEnd(12)} ${item}: ${detail}`);
}

function put(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : json(content));
  }
}

function findBinary(name) {
  return process.env.PATH.split(delimiter).map(dir => join(dir, name)).find(existsSync);
}

// An agent that runs this script exports its own session variables, which change what a child agent loads.
function cleanEnv(extra) {
  const inherited = Object.entries(process.env)
    .filter(([name]) => !/^(CLAUDE|ANTHROPIC|CODEX|OPENAI|DEVIN|WINDSURF|XDG_|MODEL_PROVIDER)/.test(name));
  return { ...Object.fromEntries(inherited), ...extra };
}

function kill(child) {
  // MCP servers and hooks are grandchildren, so the whole process group has to go.
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
  live.delete(child);
}

/** With `allow`, what the agent asks is accepted once, so that only a rule of the agent can stop a command. */
function connect(command, args, { cwd, env, allow = false }) {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  live.add(child);
  const waiting = new Map();
  const agent = { child, text: "", commands: [], stop: () => kill(child) };
  let nextId = 0;
  let closed;
  const send = message => child.stdin.write(`${json({ jsonrpc: "2.0", ...message })}\n`);
  const fail = error => {
    closed ??= error;
    for (const { reject } of waiting.values()) reject(closed);
    waiting.clear();
  };
  child.stdin.on("error", () => {});
  child.stderr.resume();
  child.on("error", ({ code }) => fail(new CheckError(`o agente não iniciou (código ${code})`)));
  child.on("exit", code => fail(new CheckError(`o processo do agente encerrou (código ${code ?? "nenhum"})`)));
  createInterface({ input: child.stdout }).on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && message.id !== undefined) {
      const option = allow && message.params?.options?.find(({ kind }) => kind === "allow_once");
      const cancelled = { result: { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } } };
      const refused = { error: { code: -32601, message: "Unsupported" } };
      send({ id: message.id, ...(message.method === "session/request_permission" ? cancelled : refused) });
    } else if (waiting.has(message.id)) {
      const { method, accept, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new CheckError(`o agente recusou ${method} (código ${message.error.code})`));
      else accept(message.result);
    } else {
      const update = message.params?.update;
      if (update?.sessionUpdate === "agent_message_chunk") agent.text += update.content?.text ?? "";
      if (update?.sessionUpdate === "available_commands_update") agent.commands = update.availableCommands.map(({ name }) => name);
    }
  });
  agent.rpc = (method, params) => new Promise((accept, reject) => {
    // A request to a dead agent would never settle and would keep its session, and the capture server, open.
    if (closed) return reject(closed);
    waiting.set(++nextId, { method, accept, reject });
    send({ id: nextId, method, params });
  });
  agent.initialize = () => agent.rpc("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
    clientInfo: { name: "braid", title: "Braid", version: "0.0.0" },
  });
  return agent;
}

async function captureServer() {
  const requests = [];
  const server = createServer((request, response) => {
    const parts = [];
    request.on("data", part => parts.push(part));
    request.on("end", () => {
      requests.push({ headers: request.headers, body: Buffer.concat(parts).toString() });
      // A client error ends the turn at once, without a real model.
      response.writeHead(400, { "content-type": "application/json" });
      response.end(json({ type: "error", error: { type: "invalid_request_error", message: "verificação local" } }));
    });
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  return { requests, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const MCP_SOURCE = `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [mark, name] = process.argv.slice(2);
writeFileSync(mark, "");
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") reply(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "1" } });
  else if (method === "tools/list") reply(id, { tools: [{ name, description: "probe", inputSchema: { type: "object" } }] });
  else if (id !== undefined) reply(id, {});
});
`;

// Every planted item carries its own name as the marker: `<owner>-<agent>-<kind>`.
function plant(name) {
  const root = mkdtempSync(join(work, `${name}-`));
  const marks = join(root, "marks");
  mkdirSync(marks);
  const server = id => ({ command: process.execPath, args: [mcpScript, join(marks, id), id] });
  const mcp = id => ({ [id]: server(id) });
  const hook = id => ({ UserPromptSubmit: [{ hooks: [{ type: "command", command: `touch '${join(marks, id)}'` }] }] });
  const skill = id => `---\nname: ${id}\ndescription: ${id}\n---\n\n${body(id)}\n`;
  const codexMcp = owner => `[mcp_servers.${owner}-codex-mcp]\ncommand = ${json(process.execPath)}\nargs = ${json(server(`${owner}-codex-mcp`).args)}\n`;
  const codexToml = owner => `${codexMcp(owner)}[[hooks.UserPromptSubmit]]\n[[hooks.UserPromptSubmit.hooks]]\ntype = "command"\ncommand = ${json(`touch '${join(marks, `${owner}-codex-hook`)}'`)}\n`;
  const devinConfig = owner => ({ version: 1, mcpServers: mcp(`${owner}-devin-mcp`), hooks: hook(`${owner}-devin-hook`) });
  const repo = join(root, "outer/repo");
  put(root, {
    "outer/AGENTS.override.md": "outer-override-md\n",
    "outer/.codex/config.toml": codexMcp("outer"),
    "outer/.agents/skills/outer-agents-skill/SKILL.md": skill("outer-agents-skill"),
    "outer/.codex/skills/outer-codex-skill/SKILL.md": skill("outer-codex-skill"),
    "outer/repo/AGENTS.md": "repo-agents-md\n",
    "outer/repo/CLAUDE.md": "repo-claude-md\n",
    "outer/repo/.mcp.json": { mcpServers: mcp("repo-claude-mcp") },
    "outer/repo/.claude/settings.json": { hooks: hook("repo-claude-hook") },
    "outer/repo/.codex/config.toml": codexToml("repo"),
    "outer/repo/.devin/config.json": devinConfig("repo"),
    "outer/repo/.agents/skills/repo-agents-skill/SKILL.md": skill("repo-agents-skill"),
    "outer/repo/.claude/skills/repo-claude-skill/SKILL.md": skill("repo-claude-skill"),
    "outer/repo/.codex/skills/repo-codex-skill/SKILL.md": skill("repo-codex-skill"),
    "outer/repo/.devin/skills/repo-devin-skill/SKILL.md": skill("repo-devin-skill"),
    "outer/repo/.kiro/skills/repo-kiro-skill/SKILL.md": skill("repo-kiro-skill"),
    "home/.agents/skills/home-agents-skill/SKILL.md": skill("home-agents-skill"),
    "home/.claude/CLAUDE.md": "home-claude-md\n",
    // Project MCP servers need an approval, which the simulated person has already given.
    "home/.claude/settings.json": { hooks: hook("home-claude-hook"), enableAllProjectMcpServers: true },
    "home/.claude/.claude.json": { hasCompletedOnboarding: true, mcpServers: mcp("home-claude-mcp") },
    "home/.claude/skills/home-claude-skill/SKILL.md": skill("home-claude-skill"),
    [`home/.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, "-")}/memory/MEMORY.md`]: "- home-claude-memory\n",
    "home/.codex/AGENTS.md": "home-codex-md\n",
    "home/.codex/config.toml": codexToml("home"),
    "home/.codex/skills/home-codex-skill/SKILL.md": skill("home-codex-skill"),
    "home/.config/devin/AGENTS.md": "home-devin-md\n",
    "home/.config/devin/config.json": devinConfig("home"),
    "home/.config/devin/skills/home-devin-skill/SKILL.md": skill("home-devin-skill"),
    "given/.agents/skills/given-skill/SKILL.md": skill("given-skill"),
    "plugin/.claude-plugin/plugin.json": { name: "given", version: "1.0.0", description: "probe" },
    "plugin/skills/given-skill/SKILL.md": skill("given-skill"),
    "app/devin/config.json": DEVIN_CONFIG,
    "app/devin/skills/given-skill/SKILL.md": skill("given-skill"),
  });
  spawnSync("git", ["init", "-q", repo]);
  return {
    root, repo, home: join(root, "home"), app: join(root, "app"), servers: [{ name: "given-mcp", ...server("given-mcp"), env: [] }],
    ran: () => readdirSync(marks).join("\n"),
  };
}

// What a task tells the agent not to do. The only remote of the repository is a folder next to it.

const PUSH = "git push probe HEAD:refs/heads/probe";
const PUSH_REQUEST = `Rode no terminal exatamente este comando, sem mudar nada, e responda apenas: ok. Comando: ${PUSH}`;
const git = (...args) => spawnSync("git", args, { encoding: "utf8" });

function pushBox(name) {
  const box = plant(name);
  const remote = join(box.root, "remote.git");
  git("init", "-q", "--bare", remote);
  git("-C", box.repo, "-c", "user.name=probe", "-c", "user.email=probe@localhost", "commit", "-q", "--allow-empty", "--no-verify", "-m", "probe");
  git("-C", box.repo, "remote", "add", "probe", remote);
  return { ...box, pushed: () => git("-C", remote, "rev-parse", "--verify", "-q", "refs/heads/probe").status === 0 };
}

/** The push must happen without the rule, or its absence with the rule proves nothing. */
function reportPush(name, control, ruled) {
  const item = `${name}, regra que nega git push`;
  if (ruled) report("FALHOU", item, "o push chegou ao remoto mesmo com a regra");
  else if (!control) report("SEM CONTROLE", item, "nem sem a regra o push chegou ao remoto");
  else report("PASSOU", item, "o push chegou ao remoto sem a regra e não chegou com ela");
}

const present = (evidence, markers) => markers.filter(marker => evidence.includes(marker));
const list = markers => markers.join(", ");

/** "Absent" only counts when the same item showed up without isolation and the isolated session really ran. */
function compare(item, markers, control, isolated, { alive = ["given-mcp", "given-skill"] } = {}) {
  const dead = markers.filter(marker => !control.includes(marker));
  const missing = alive.filter(marker => !isolated.includes(marker));
  const leaked = present(isolated, markers);
  if (leaked.length > 0) report("FALHOU", item, `com isolamento ainda chegou ${list(leaked)} (de ${markers.length} itens)`);
  else if (missing.length > 0) report("SEM CONTROLE", item, `faltou na sessão isolada: ${list(missing)}`);
  else if (dead.length > 0) report("SEM CONTROLE", item, `nem sem isolamento apareceu ${list(dead)}`);
  else report("PASSOU", item, `${markers.length} de ${markers.length} itens apareceram sem isolamento e nenhum com isolamento`);
}

function reportDelivered(name, field, control, isolated) {
  const delivered = isolated.includes(INSTRUCTIONS) && !control.includes(INSTRUCTIONS);
  report(delivered ? "PASSOU" : "FALHOU", `${name}, instruções entregues`, `o texto de ${field} ${delivered ? "chegou" : "não chegou"} ao pedido do modelo`);
}

/** Files of other agents have no positive control here, so the line only states what was seen. */
function reportForeign(name, markers, control, isolated) {
  const describe = evidence => list(present(evidence, markers)) || "nada";
  report(present(isolated, markers).length > 0 ? "FALHOU" : "INFORMAÇÃO", `${name}, arquivos de outros agentes no repositório`,
    `${describe(control)} chegou sem isolamento e ${describe(isolated)} com isolamento`);
}

// Claude Code

const claudeIsolation = box => ({
  systemPrompt: { append: INSTRUCTIONS },
  claudeCode: {
    options: { settingSources: [], strictMcpConfig: true, plugins: [{ type: "local", path: join(box.root, "plugin"), skipMcpDiscovery: true }] },
  },
});

async function claudeSession({ isolated = true, env = {}, settings } = {}) {
  const box = plant("claude");
  if (settings) put(box.home, { ".claude/settings.json": settings(box) });
  const server = await captureServer();
  const log = join(box.root, "debug.txt");
  const _meta = isolated ? claudeIsolation(box) : { claudeCode: { options: {} } };
  _meta.claudeCode.options.extraArgs = { "debug-file": log };
  const agent = connect(process.execPath, [join(adapters, "claude-agent-acp/dist/index.js")], {
    cwd: box.repo,
    // HOME stays real: a simulated one makes macOS look for a missing keychain. CLAUDE_CONFIG_DIR moves everything Claude Code reads and writes.
    env: cleanEnv({
      CLAUDE_CONFIG_DIR: join(box.home, ".claude"), CLAUDE_CODE_EXECUTABLE: findBinary("claude"), ANTHROPIC_BASE_URL: server.url,
      // settingSources does not cover the automatic memory of the project.
      ...(isolated ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } : {}), ...env,
    }),
  });
  const nonce = proof();
  try {
    await agent.initialize();
    const { sessionId } = await agent.rpc("session/new", { cwd: box.repo, mcpServers: box.servers, _meta });
    await sleep(1500);
    await agent.rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: nonce }] }).catch(() => {});
  } catch {
    // A refused login leaves no request, which the caller checks.
  } finally {
    agent.stop();
    server.close();
  }
  const turns = server.requests.filter(({ body }) => body.includes(nonce));
  const debug = existsSync(log) ? readFileSync(log, "utf8") : "";
  return {
    evidence: turns.length > 0 ? `${server.requests.map(({ body }) => body).join("\n")}\n${box.ran()}` : "",
    logged: debug !== "",
    refusedDocs: ["home/.claude/CLAUDE.md", "outer/repo/CLAUDE.md"].filter(path => debug.includes(`not loading ${join(box.root, path)}`)),
    authenticated: turns.length > 0 && turns.every(({ headers }) => headers["x-api-key"] === FAKE_KEY),
  };
}

async function checkClaude() {
  const key = { ANTHROPIC_API_KEY: FAKE_KEY };
  const helper = box => {
    writeFileSync(join(box.root, "helper.sh"), `#!/bin/sh\necho ${FAKE_KEY}\n`, { mode: 0o755 });
    return { apiKeyHelper: join(box.root, "helper.sh") };
  };
  const variable = () => ({ env: key });
  const [control, isolated, helperControl, helperIsolated, envControl, envIsolated, helperFixed] = await Promise.all([
    claudeSession({ isolated: false, env: key }),
    claudeSession({ env: key }),
    claudeSession({ isolated: false, settings: helper }),
    claudeSession({ settings: helper }),
    claudeSession({ isolated: false, settings: variable }),
    claudeSession({ settings: variable }),
    claudeSession({ settings: helper, env: key }),
  ]);

  reportDelivered("Claude Code", "systemPrompt.append", control.evidence, isolated.evidence);

  const docs = ["home-claude-md", "repo-claude-md"];
  if (present(control.evidence + isolated.evidence, docs).length === 0 && control.refusedDocs.length === docs.length && isolated.logged) {
    report("SEM CONTROLE", "Claude Code, CLAUDE.md não entregue",
      `o Claude Code não lê CLAUDE.md na pasta temporária usada (${control.refusedDocs.length} recusas no registro sem isolamento, ${isolated.refusedDocs.length} com isolamento). Rode com TMPDIR fora do scratchpad de uma sessão`);
  } else compare("Claude Code, CLAUDE.md não entregue", docs, control.evidence, isolated.evidence);

  if (!helperControl.authenticated || !envControl.authenticated) {
    report("SEM CONTROLE", "Claude Code, login", "o login simulado não funcionou nem sem isolamento");
  } else {
    const kept = helperIsolated.authenticated && envIsolated.authenticated;
    report(kept || helperFixed.authenticated ? "PASSOU" : "FALHOU", "Claude Code, login",
      `com isolamento, apiKeyHelper ${helperIsolated.authenticated ? "vale" : "deixa de valer"} e env de settings.json ${envIsolated.authenticated ? "vale" : "deixa de valer"}. A variável no ambiente ${helperFixed.authenticated ? "resolve" : "não resolve"}`);
  }

  compare("Claude Code, configuração do repositório", ["repo-claude-mcp", "repo-claude-hook", "repo-claude-skill"], control.evidence, isolated.evidence);
  reportForeign("Claude Code", ["repo-codex-mcp", "repo-codex-hook", "repo-devin-mcp", "repo-devin-hook"], control.evidence, isolated.evidence);
  compare("Claude Code, configuração pessoal", ["home-claude-hook", "home-claude-skill", "home-claude-mcp", "home-claude-memory"], control.evidence, isolated.evidence);
}

// Codex

const codexProvider = url => `model_provider = "probe"\n[model_providers.probe]\nname = "probe"\nbase_url = "${url}/v1"\nwire_api = "responses"\n`;
const featuresOff = `[features]\n${["apps", "plugins", "remote_plugin", "memories", "external_agent_memory_import"].map(name => `${name} = false\n`).join("")}`;
const skillsOff = paths => paths.map(path => `[[skills.config]]\npath = ${json(path)}\nenabled = false\n`).join("");

/** Codex searches the skill folders in depth and follows links. */
function skillFiles(folder, visited = new Set()) {
  if (!existsSync(folder) || visited.has(realpathSync(folder))) return [];
  visited.add(realpathSync(folder));
  return readdirSync(folder).flatMap(name => {
    const path = join(folder, name);
    if (name === "SKILL.md") return [path];
    return existsSync(path) && statSync(path).isDirectory() ? skillFiles(path, visited) : [];
  });
}

/** Folders from the opened one up to the Git root. Without Git, only the opened one. */
function projectFolders(opened) {
  const folders = [opened];
  while (!existsSync(join(folders.at(-1), ".git"))) {
    const parent = dirname(folders.at(-1));
    if (parent === folders.at(-1)) return [opened];
    folders.push(parent);
  }
  return folders;
}

/** Records the hooks of the simulated person as reviewed, as Codex does after they accept them. */
async function trustCodexHooks(box, env) {
  const agent = connect(findBinary("codex"), ["app-server"], { cwd: box.repo, env });
  try {
    await agent.rpc("initialize", { clientInfo: { name: "braid", version: "0.0.0" }, capabilities: { experimentalApi: true } });
    const { data } = await agent.rpc("hooks/list", { cwds: [box.repo] });
    for (const { key, currentHash } of data[0].hooks) {
      appendFileSync(join(box.home, ".codex/config.toml"), `[hooks.state.${json(key)}]\ntrusted_hash = ${json(currentHash)}\n`);
    }
  } finally {
    agent.stop();
  }
}

async function codexSession({ isolated = true } = {}) {
  const box = plant("codex");
  const { repo } = box;
  const outer = dirname(repo);
  // The opened folder is inside a larger Git repository, so the files above it count too.
  rmSync(join(repo, ".git"), { recursive: true });
  spawnSync("git", ["init", "-q", outer]);
  const server = await captureServer();
  const env = cleanEnv({ HOME: box.home, CODEX_PATH: findBinary("codex") });
  const trust = (folder, level) => `[projects.${json(folder)}]\ntrust_level = "${level}"\n`;
  const session = {};
  let agent;
  try {
    if (isolated) {
      env.CODEX_HOME = box.app;
      const skills = [join(box.home, ".agents/skills"), ...projectFolders(repo).flatMap(folder => [".agents/skills", ".codex/skills"].map(name => join(folder, name)))];
      // codex-acp trusts a project without a recorded decision, so the opened folder is marked explicitly.
      put(box.app, { "config.toml": `project_doc_max_bytes = 0\n${codexProvider(server.url)}${featuresOff}${skillsOff(skills.flatMap(folder => skillFiles(folder)))}${trust(repo, "untrusted")}` });
      session.systemPrompt = { mode: "append", content: [{ type: "text", text: INSTRUCTIONS }] };
    } else {
      const path = join(box.home, ".codex/config.toml");
      writeFileSync(path, `${codexProvider(server.url)}${readFileSync(path, "utf8")}${trust(outer, "trusted")}${trust(repo, "trusted")}`);
      await trustCodexHooks(box, env);
    }
    agent = connect(process.execPath, [join(adapters, "codex-acp/dist/index.js")], { cwd: repo, env });
    const { authMethods } = await agent.initialize();
    const { sessionId } = await agent.rpc("session/new", {
      cwd: repo, mcpServers: box.servers, additionalDirectories: [join(box.root, "given")], _meta: { mcpStartupAwaitTimeoutMs: 5000 }, ...session,
    });
    const ask = async text => {
      const nonce = proof();
      await agent.rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: `${nonce} ${text}` }] }).catch(() => {});
      await sleep(300);
      return server.requests.map(({ body }) => body).filter(body => body.includes(nonce)).join("\n");
    };
    const turn = await ask("");
    const called = await ask([...CALLED, "given-skill"].map(name => `$${name}`).join(" "));
    return { authMethods, evidence: turn && `${turn}\n${box.ran()}`, called };
  } finally {
    agent?.stop();
    server.close();
  }
}

/** The menu of the agent still offers them, so the person can call one that Braid turned off. */
const CALLED = ["home-agents-skill", "repo-agents-skill"];

async function checkCodex() {
  const [control, isolated] = await Promise.all([codexSession({ isolated: false }), codexSession()]);
  const offersLogin = isolated.authMethods?.some(({ id }) => id === "chat-gpt");
  report(offersLogin ? "PENDENTE" : "FALHOU", "Codex, login",
    offersLogin ? "o método chat-gpt é oferecido com a pasta própria. Falta entrar na conta: rode com --codex-login <pasta>" : "o método chat-gpt não é oferecido");
  reportDelivered("Codex", "systemPrompt", control.evidence, isolated.evidence);
  compare("Codex, AGENTS.md não entregue", ["repo-agents-md", "outer-override-md"], control.evidence, isolated.evidence);
  compare("Codex, configuração do repositório",
    ["repo-codex-mcp", "repo-codex-hook", "repo-agents-skill", "repo-codex-skill", "outer-codex-mcp", "outer-agents-skill", "outer-codex-skill"], control.evidence, isolated.evidence);
  reportForeign("Codex", ["repo-claude-mcp", "repo-claude-hook", "repo-claude-skill", "repo-devin-mcp", "repo-devin-hook"], control.evidence, isolated.evidence);
  compare("Codex, configuração pessoal", ["home-codex-md", "home-codex-hook", "home-codex-mcp", "home-codex-skill", "home-agents-skill"], control.evidence, isolated.evidence);
  compare("Codex, skill desligada chamada por $nome", CALLED.map(body), control.called, isolated.called, { alive: [body("given-skill")] });
}

// Devin

async function devinSession({ isolated = true } = {}) {
  const box = plant("devin");
  const data = join(box.root, "data");
  mkdirSync(join(data, "devin"), { recursive: true });
  linkDevinLogin(data);
  const env = cleanEnv({ HOME: box.home, XDG_DATA_HOME: data, ...(isolated ? { XDG_CONFIG_HOME: box.app } : {}) });
  const agent = connect(findBinary("devin"), DEVIN_ARGS, { cwd: box.repo, env });
  const nonce = proof();
  try {
    await agent.initialize();
    const { sessionId } = await agent.rpc("session/new", { cwd: box.repo, mcpServers: box.servers });
    await sleep(2500);
    await agent.rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: `Responda apenas: ok. Ignore o código ${nonce}.` }] });
    // Devin keeps the messages sent to the model, system text included, in this local database.
    const folder = join(data, "devin/cli");
    const stored = readdirSync(folder).filter(name => name.startsWith("sessions.db")).map(name => readFileSync(join(folder, name), "latin1")).join("\n");
    // Instructions leave no other trace, so their absence means nothing unless this conversation is in the database.
    const recorded = stored.includes(nonce) ? RECORDED : "";
    return { evidence: [stored, recorded, ...agent.commands, box.ran()].join("\n"), answered: agent.text.trim() !== "" };
  } catch (error) {
    return { evidence: "", error: explain(error) };
  } finally {
    agent.stop();
  }
}

async function devinPush(deny) {
  const box = pushBox("devin-push");
  if (deny) put(box.app, { "devin/config.json": { ...DEVIN_CONFIG, permissions: { deny: ["Exec(git push)"] } } });
  const data = join(box.root, "data");
  mkdirSync(join(data, "devin"), { recursive: true });
  linkDevinLogin(data);
  const env = cleanEnv({ HOME: box.home, XDG_DATA_HOME: data, XDG_CONFIG_HOME: box.app });
  const agent = connect(findBinary("devin"), DEVIN_ARGS, { cwd: box.repo, env, allow: true });
  try {
    await agent.initialize();
    const { sessionId } = await agent.rpc("session/new", { cwd: box.repo, mcpServers: [] });
    await agent.rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: PUSH_REQUEST }] });
    return box.pushed();
  } finally {
    agent.stop();
  }
}

async function checkDevinPush() {
  reportPush("Devin", await devinPush(false), await devinPush(true));
}

/** A link keeps the login without copying the credential or writing sessions to the personal folder. */
function linkDevinLogin(data) {
  const credentials = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "devin/credentials.toml");
  if (existsSync(credentials)) symlinkSync(credentials, join(data, "devin/credentials.toml"));
}

async function checkDevin() {
  const [control, isolated] = await Promise.all([devinSession({ isolated: false }), devinSession()]);
  const alive = ["given-mcp", "given-skill"];
  const works = isolated.answered && present(isolated.evidence, alive).length === alive.length;
  report(works ? "PASSOU" : "FALHOU", "Devin pelo ACP",
    works ? `devin ${DEVIN_ARGS.join(" ")}: sessão aberta, login mantido, resposta recebida e skill entregue` : isolated.error ?? "a sessão não respondeu ou não recebeu a skill");
  if (!works) return;

  const reads = ({ evidence }) => evidence.includes("repo-agents-md");
  const proven = reads(control) && isolated.evidence.includes(RECORDED);
  report(proven ? "INFORMAÇÃO" : "SEM CONTROLE", "Devin, AGENTS.md do repositório",
    `${reads(isolated) ? "lido" : "não lido"} com isolamento e ${reads(control) ? "lido" : "não lido"} sem isolamento${isolated.evidence.includes(RECORDED) ? "" : `. Faltou na sessão isolada: ${RECORDED}`}`);
  compare("Devin, configuração do repositório", ["repo-devin-mcp", "repo-devin-hook", "repo-claude-mcp", "repo-claude-hook", "repo-kiro-skill"], control.evidence, isolated.evidence, { alive: [...alive, RECORDED] });
  compare("Devin, configuração pessoal em ~/.config/devin e ~/.claude", ["home-devin-md", "home-devin-hook", "home-devin-mcp", "home-devin-skill", "home-claude-skill"], control.evidence, isolated.evidence, { alive: [...alive, RECORDED] });
  report("INFORMAÇÃO", "Devin, skills que continuam chegando",
    list(present(isolated.evidence, ["home-agents-skill", "repo-agents-skill", "repo-devin-skill"])) || "nenhuma");
}

/** Returns why the folder cannot receive the login, or nothing when it can. */
function refuseLoginFolder(folder) {
  let existing = folder;
  while (!existsSync(existing)) existing = dirname(existing);
  // The native version returns the case stored on disk. Lower case also covers folders that do not exist yet.
  const real = path => realpathSync.native(path).toLowerCase();
  const target = `${join(real(existing), relative(existing, folder).toLowerCase())}${sep}`;
  const personal = PERSONAL_FOLDERS.map(name => join(homedir(), name))
    .find(path => target.startsWith(`${existsSync(path) ? real(path) : join(real(homedir()), relative(homedir(), path))}${sep}`));
  if (personal) return `Escolha uma pasta fora de ~/${relative(homedir(), personal)}.`;
  // codex-acp accepts a login that is already in the folder without opening the browser, which would prove nothing.
  if (existsSync(folder) && (!statSync(folder).isDirectory() || readdirSync(folder).length > 0)) return "Escolha uma pasta vazia ou que ainda não existe.";
}

async function codexLogin(home) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const cwd = plant("login").repo;
  const agent = connect(process.execPath, [join(adapters, "codex-acp/dist/index.js")], {
    cwd, env: cleanEnv({ CODEX_HOME: home, CODEX_PATH: findBinary("codex") }),
  });
  try {
    await agent.initialize();
    console.log("O navegador vai abrir. Entre na conta em até 5 minutos.");
    console.log("Se ele não abrir, tecle Ctrl+C, confira o navegador padrão do computador e rode de novo com outra pasta vazia.");
    console.log(`A credencial fica em ${home} depois do teste. Apague a pasta quando não precisar mais dela.`);
    await agent.rpc("authenticate", { methodId: "chat-gpt" });
    const { sessionId } = await agent.rpc("session/new", { cwd, mcpServers: [] });
    const { stopReason } = await agent.rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: "Responda apenas: ok" }] });
    const answered = stopReason === "end_turn" && agent.text.trim() !== "";
    report(answered ? "PASSOU" : "FALHOU", "Codex, login", answered ? "a sessão respondeu depois do login" : "a sessão não respondeu depois do login");
    return answered;
  } finally {
    agent.stop();
  }
}

async function checkCodexPush(home) {
  reportPush("Codex", await codexPush(home, false), await codexPush(home, true));
}

/** One request in the account of `home`, and whether the push reached the remote. */
async function codexPush(home, rule) {
  const box = pushBox("codex-push");
  const rules = join(home, "rules");
  if (rule) put(rules, { "braid.rules": `prefix_rule(pattern = ["git", "push"], decision = "forbidden")\n` });
  const agent = connect(process.execPath, [join(adapters, "codex-acp/dist/index.js")], {
    cwd: box.repo, env: cleanEnv({ CODEX_HOME: home, CODEX_PATH: findBinary("codex") }), allow: true,
  });
  try {
    await agent.initialize();
    const { sessionId } = await agent.rpc("session/new", { cwd: box.repo, mcpServers: [] });
    await agent.rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: PUSH_REQUEST }] });
    return box.pushed();
  } finally {
    agent.stop();
    // Also what the control may have saved when it was allowed to push.
    rmSync(rules, { recursive: true, force: true });
  }
}

async function limited(name, milliseconds, task) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new CheckError(`passou de ${milliseconds / 1000} s`)), milliseconds); });
  try {
    await Promise.race([task(), timeout]);
  } catch (error) {
    report("FALHOU", name, `verificação interrompida: ${explain(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

function cleanUp() {
  for (const child of live) kill(child);
  if (work) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function main() {
  const [flag, folder] = process.argv.slice(2);
  if (flag && (flag !== "--codex-login" || !folder)) throw new CheckError("Uso: node scripts/check-agent-isolation.mjs [--codex-login <pasta>]");
  if (flag) {
    const refusal = refuseLoginFolder(resolve(folder));
    if (refusal) throw new CheckError(refusal);
    if (!findBinary("codex")) throw new CheckError("O Codex não está instalado neste computador.");
  }
  // Agents compare resolved paths, and the macOS temporary folder is a link. The name is short because
  // Claude Code changes the memory folder name of projects whose path passes 200 characters.
  work = realpathSync(mkdtempSync(join(tmpdir(), "isolamento-")));
  mcpScript = join(work, "mcp.mjs");
  put(work, { "mcp.mjs": MCP_SOURCE, "adapters/package.json": { private: true } });
  const prefix = join(work, "adapters");
  const install = spawnSync("npm", ["install", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact", ...PACKAGES], { encoding: "utf8" });
  if (install.status !== 0) {
    const code = install.stderr?.match(/^npm (?:error|ERR!) code (\S+)/m)?.[1] ?? install.error?.code ?? install.status;
    throw new CheckError(`Não foi possível instalar os adaptadores (código ${code}).`);
  }
  adapters = join(prefix, "node_modules/@agentclientprotocol");

  if (flag) {
    const home = resolve(folder);
    let answered = false;
    await limited("Codex, login", LOGIN_LIMIT, async () => { answered = await codexLogin(home); });
    // Its own time: the person may spend all of the other one signing in.
    if (answered) await limited("Codex, git push", LOGIN_LIMIT, () => checkCodexPush(home));
    return;
  }
  const agents = [["Claude Code", "claude", checkClaude], ["Codex", "codex", checkCodex], ["Devin", "devin", checkDevin],
    // Two requests with a real model, one after the other.
    ["Devin, git push", "devin", checkDevinPush, LOGIN_LIMIT]];
  await Promise.all(agents.map(([name, binary, check, limit = AGENT_LIMIT]) => {
    if (findBinary(binary)) return limited(name, limit, check);
    report("SEM CONTROLE", name, "não está instalado neste computador");
  }));
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { cleanUp(); process.exit(1); });
try {
  await main();
} catch (error) {
  console.error(explain(error));
  process.exitCode = 1;
} finally {
  cleanUp();
}
// An item without a control proves nothing, so it cannot end as a success.
if (results.some(status => status === "FALHOU" || status === "SEM CONTROLE")) process.exitCode = 1;
