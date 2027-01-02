// Runs inside the page. Only mock the desktop boundary so navigation, IPC
// arguments, listeners and both chat controllers exercise the production build.
export function installTauri() {
  if (window.top !== window) return;
  const path = "/projects/Loja";
  let repoPath = path;
  let projectOpen = false;
  const savedCatalogs = new Map();
  const libraries = new Map();
  const codeConnect = { version: "1.0", framework: "react", styling: "tailwind", entries: window.codeConnectEntries ?? [] };
  const defaultTokenConfig = {
    format: "shadcn-css-vars",
    targetFiles: [],
    cssPrefix: null,
    modeStrategy: "class-dark",
    mappings: [],
    notes: null,
  };
  const defaultDetectedAgents = [
    {
      provider: "devin",
      adapterPath: "/usr/local/bin/devin",
      cliPath: null,
      install: null,
    },
    {
      provider: "claude_code",
      adapterPath: null,
      cliPath: "/usr/local/bin/claude",
      install: "pending",
    },
    {
      provider: "codex",
      adapterPath: null,
      cliPath: "/usr/local/bin/codex",
      install: "pending",
    },
  ];
  const inferProvider = (cfg) => {
    if (cfg.provider) return cfg.provider;
    const stem = (cfg.binary || "")
      .trim()
      .split(/[/\\]/)
      .at(-1)
      ?.toLowerCase()
      .replace(/\.(exe|cmd|bat)$/, "") ?? "";
    if (stem === "devin" && (cfg.args ?? []).includes("acp")) return "devin";
    if (stem === "claude-agent-acp" || stem === "claude-code-acp") return "claude_code";
    if (stem === "codex-acp") return "codex";
    return "custom";
  };
  const agentNames = {
    devin: "Devin",
    claude_code: "@agentclientprotocol/claude-agent-acp",
    codex: "@agentclientprotocol/codex-acp",
  };
  const agentNameFor = (cfg) => {
    if (cfg.useMockAgent) return "Simulador local";
    return agentNames[inferProvider(cfg)] ?? "Agente personalizado";
  };
  const modeOptions = {
    claude_code: {
      id: "mode", name: "Modo", category: "mode", current: "default", optionType: "select",
      choices: [{ value: "default", name: "Default", group: null, description: null, supportsImages: null }],
    },
    codex: {
      id: "mode", name: "Modo", category: "mode", current: "workspace-write", optionType: "select",
      choices: [{ value: "workspace-write", name: "Workspace Write", group: null, description: null, supportsImages: null }],
    },
  };
  const defaultModeOption = {
    id: "mode", name: "Modo", category: "mode", current: "accept-edits", optionType: "select",
    choices: [{ value: "accept-edits", name: "Code", group: null, description: null, supportsImages: null }],
  };
  const modeOptionFor = (cfg) => structuredClone(modeOptions[inferProvider(cfg)] ?? defaultModeOption);
  const workspace = {
    documents: [], history: {}, activeDesignSystemId: "shadcn", codeConnect, task: null,
    designSystems: [{
      id: "shadcn", name: "shadcn/ui", brandColor: "#18181b", spec: "shadcn-registry",
      primitives: "radix-ui", framework: "react", styling: "tailwind", isBuiltin: true,
      referenceTokens: [], tokenConfig: structuredClone(defaultTokenConfig), catalogComponents: [], packageScope: "@/components/ui", codeConnect,
    }],
    componentCatalog: { localComponents: [], libraries: { declared: [], byFile: {} } },
    acpConfig: {
      provider: "devin", binary: "devin", args: ["acp"], permissionMode: "manual",
      model: null, agentType: null, useMockAgent: false, env: {},
    },
    detectedAgents: structuredClone(defaultDetectedAgents),
  };
  let detectedSeeded = false;
  const currentDetectedAgents = () => {
    if (!detectedSeeded && window.detectedAgents) {
      workspace.detectedAgents = structuredClone(window.detectedAgents);
      detectedSeeded = true;
    }
    return structuredClone(workspace.detectedAgents);
  };
  // Tasks in memory. A spec may list its own in `window.tasks` before the page loads.
  const projectOfTasks = () => workspace.task?.projectPath ?? repoPath;
  const taskOf = (id) => {
    const task = (window.tasks ??= []).find((item) => item.id === id && item.project === projectOfTasks());
    if (!task) throw "Não foi possível ler esta tarefa.";
    return task;
  };
  const offerNow = () => window.startOffer ?? { base: "main", changes: [], withheld: [], localFiles: [], revision: "offered" };
  // Each folder has conversations of its own.
  const chatsOfFolders = new Map();
  // A spec deletes copies with `window.deletedCopies`, by id. Only the ones of the open task stop something.
  const checkCopy = () => {
    if (workspace.task && window.deletedCopies?.includes(workspace.task.id)) {
      throw "Invalid input: A cópia desta tarefa foi apagada. Abra a tarefa de novo para recriá-la antes de salvar ou sair.";
    }
  };
  // The update of each task, by id. What the next one stops at is in `window.updateConflicts`, and `window.baseNews` is
  // for a base that brings something and stops at nothing. `window.solvedFiles` are the text files without markers now,
  // and `window.editedFiles` what was written since the update and is in none of its sides.
  const updates = () => (window.taskUpdates ??= {});
  const bringBase = (id) => {
    const found = (window.updateConflicts ?? []).map((item) => ({ inTask: true, inBase: true, ...item }));
    if (!found.length && !window.baseNews) return false;
    updates()[id] = { found, left: found };
    window.updateConflicts = [];
    window.baseNews = false;
    return true;
  };
  // As `settle` of `task/finish.rs`: text without markers is staged, and with nothing left the update is over.
  const settleUpdate = (id) => {
    const update = updates()[id];
    update.left = update.left.filter(({ path, kind }) => kind !== "text" || !window.solvedFiles?.includes(path));
    if (!update.left.length) delete updates()[id];
    return structuredClone(update.left);
  };
  // The `.fig` files of the folder are read again from `next`, as other documents.
  const readFigs = (next) => {
    workspace.documents = workspace.documents.map((doc) => {
      if (!doc.filePath?.startsWith(`${repoPath}/`)) return doc;
      const id = crypto.randomUUID();
      return { ...JSON.parse(JSON.stringify(doc).replaceAll(`"docId":"${doc.id}"`, `"docId":"${id}"`)),
        id, filePath: next + doc.filePath.slice(repoPath.length) };
    });
  };
  // `null` opens the folder of the project.
  const enterTask = (task, again = false) => {
    const next = task ? task.copy : projectOfTasks();
    if (next !== repoPath || again) {
      chatsOfFolders.set(repoPath, chatThreads);
      chatThreads = chatsOfFolders.get(next) ?? { design: new Map(), presentation: new Map(), code: new Map() };
      readFigs(next);
      reviews = [];
      for (const active of sessions.keys()) {
        listeners.get("acp:" + active)({ payload: { eventType: "disconnected", reason: "ACP session closed" } });
      }
      sessions.clear();
      browser = undefined;
      openRepository(next);
      repoPath = next;
    }
    workspace.task = task && { id: task.id, title: task.title, projectPath: task.project };
  };
  const listeners = new Map();
  const sessions = new Map();
  window.dropAgentConnection = (mode) => {
    sessions.delete(mode);
    listeners.get("acp:" + mode)({ payload: { eventType: "disconnected", reason: "ACP session closed" } });
  };
  const permissions = new Map();
  let chatThreads = { design: new Map(), presentation: new Map(), code: new Map() };
  const summarizeChat = (thread) => {
    const last = thread.turns.at(-1);
    const previewSrc = last?.request?.trim() || last?.response || "";
    const targetName = [...thread.turns].reverse().find((t) => t.target?.name)?.target?.name ?? null;
    return {
      id: thread.id,
      mode: thread.mode,
      title: thread.title || "Nova conversa",
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      turnCount: thread.turns.length,
      lastPreview: previewSrc.replace(/\s+/g, " ").trim().slice(0, 120),
      targetName,
      taskKind: thread.mode === "code" ? (thread.taskKind ?? null) : null,
    };
  };
  window.seedChatHistory = (threads) => {
    for (const thread of threads) {
      const bucket = chatThreads[thread.mode];
      if (bucket) bucket.set(thread.id, structuredClone(thread));
    }
  };
  let browser;
  let devServer = {
    repoPath: path, status: "stopped", external: false, activeTargetId: null, url: null, port: null, error: null, candidates: [], plan: null, logs: [],
  };
  let workbenchPreview = {
    repoPath: path, status: "stopped", baseUrl: null, port: null, token: null, error: null, unsupportedReason: null, plan: null, logs: [],
  };
  const offerVite = (target) => {
    if (!target?.trusted || target.framework !== "vite" || !window.viteInstances?.length) return false;
    devServer = {
      repoPath: devServer.repoPath, status: "available", external: false, activeTargetId: target.id,
      url: null, port: null, error: null, candidates: structuredClone(window.viteInstances), logs: [],
    };
    return true;
  };
  // What the backend writes and approves when it creates a project.
  const blankDocument = (folder) => {
    const node = (id, nodeType, name, children) => ({
      docId: "telas", id, nodeType, name, width: 1440, height: 900, x: 0, y: 0, rotation: 0, opacity: 1, visible: true,
      fills: [], strokes: [], effects: [], children, boundVariables: {}, variantProperties: {},
    });
    return {
      id: "telas", name: "Telas.fig", filePath: `${folder}/Telas.fig`, role: "screen", images: {}, components: [],
      variableCollections: [], variables: [], nodeCount: 2,
      pages: [node("1:0", "CANVAS", "Telas", [node("1:1", "FRAME", "Tela", [])])],
    };
  };
  // A project that starts from code has the library of the shadcn profiles and no screens.
  const codeDocuments = (folder, profileId) => ["shadcn-ui", "shadcn-base-ui"].includes(profileId)
    ? [{ ...blankDocument(folder), id: "biblioteca", name: "Biblioteca.ds.fig",
      filePath: `${folder}/Biblioteca.ds.fig`, role: "design_system", pages: [], nodeCount: 0 }]
    : [];
  const createdPlan = (folder) => ({
    repoPath: folder, recommendedId: "root:dev", warnings: [],
    targets: [{
      id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite", packageManager: "npm",
      scriptName: "dev", scriptCommand: "vite", lifecycleCommands: [], displayCommand: "npm run dev",
      cwdRelative: "", defaultPort: 5173, revision: "script-1", trusted: true, dependenciesInstalled: false,
      portBlocked: false,
      install: {
        state: "missing", packages: [], displayCommand: "npm ci --no-workspaces --no-audit --no-fund --ignore-scripts",
        trusted: true, created: true, revision: "install-1",
      },
    }],
  });
  // Specs that are not about the install may leave it out of their plan.
  const devServerSnapshot = () => {
    for (const target of window.devServerPlan?.targets ?? []) {
      target.lifecycleCommands ??= [];
      target.install ??= {
        state: "ready", packages: [], displayCommand: `${target.packageManager} install`,
        trusted: true, created: false, revision: "install-1",
      };
    }
    return structuredClone({ suggestInstall: false, installFinished: false, ...devServer, plan: planBeforeInstall ?? window.devServerPlan ?? null });
  };
  // One step for each install: "success" (also when there is none), "wait" (until
  // `finishInstall`), { error } or { incomplete: true }, which ends well with libraries still
  // missing.
  window.installSteps = [];
  window.runRefusals = [];
  let pendingInstall = null;
  // As in the backend, the plan read before an install is the one shown until something reads the
  // files again: the end of the install, a new start or `dev_server_state`. Stopping does not.
  let planBeforeInstall = null;
  let codeTurn = false;
  let cancelTurn = () => {};
  const finishInstall = (step = "success") => {
    const install = pendingInstall;
    if (!install || step === "wait") return;
    pendingInstall = null;
    planBeforeInstall = null;
    const log = (stream, text) => ({ id: devServer.logs.length + 1, stream, text });
    if (step.error) {
      devServer = { ...devServer, status: "error", error: step.error, logs: [...devServer.logs, log("system", step.error)] };
      emitDevServer();
      return;
    }
    const target = window.devServerPlan.targets.find(t => t.id === install.targetId);
    if (!step.incomplete) target.install = { ...target.install, state: "ready", packages: [] };
    devServer = { ...devServer, logs: [...devServer.logs, log("stdout", "added 1 package")] };
    if (install.thenStart) return startInstalled(target);
    devServer = {
      ...devServer, status: "stopped", activeTargetId: null, installFinished: true,
      logs: [...devServer.logs, log("system", "Dependências instaladas.")],
    };
    emitDevServer();
  };
  window.finishInstall = finishInstall;
  // As with npm, pnpm and Yarn 1, the files already read as ready while a script of the project
  // still runs. A cancellation from here on leaves them so.
  window.finishPackages = () => {
    const target = window.devServerPlan.targets.find(t => t.id === pendingInstall.targetId);
    target.install = { ...target.install, state: "ready", packages: [] };
  };
  const startInstalled = (target, keepLogs = true) => {
    planBeforeInstall = null;
    const starting = !!window.devServerStayStarting;
    const port = target.defaultPort ?? 5173;
    const url = window.devServerUrl ?? `http://localhost:${port}/`;
    const logs = keepLogs ? devServer.logs : [];
    devServer = {
      repoPath: devServer.repoPath, external: false, activeTargetId: target.id, error: null, candidates: [],
      status: starting ? "starting" : "running", url: starting ? null : url, port: starting ? null : port,
      logs: [...logs, {
        id: logs.length + 1, stream: "system",
        text: `Iniciando ${target.frameworkLabel} com \`${target.displayCommand}\`…`,
      }],
    };
    return emitDevServer();
  };
  const authorizeRun = (target, absent, args) => {
    if (args.revision !== target.revision || args.installRevision !== target.install.revision) {
      throw new Error("Invalid input: A configuração do projeto mudou. Revise os comandos novamente antes de rodar.");
    }
    if (args.approve) {
      target.trusted = true;
      target.install.trusted = true;
    } else if (!target.trusted || ((absent || args.forceInstall) && !target.install.trusted)) {
      throw new Error("Invalid input: Confirme a execução do projeto antes de continuar.");
    }
  };
  const startInstall = (target, thenStart) => {
    planBeforeInstall = structuredClone(window.devServerPlan);
    // As in the backend, an install that began and did not finish leaves nothing usable.
    target.install = { ...target.install, state: "missing", packages: [] };
    devServer = {
      repoPath: devServer.repoPath, status: "installing", external: false, activeTargetId: target.id,
      url: null, port: null, error: null, candidates: [],
      logs: [{ id: 1, stream: "system", text: `Instalando dependências com \`${target.install.displayCommand}\`…` }],
    };
    const install = { targetId: target.id, thenStart };
    pendingInstall = install;
    const step = window.installSteps.shift();
    // The command answers before the install ends. Stopping it in between drops the step.
    setTimeout(() => { if (pendingInstall === install) finishInstall(step); });
    return emitDevServer();
  };
  const emitDevServer = () => {
    const snap = devServerSnapshot();
    listeners.get("dev-server:updated")?.({ payload: snap });
    return snap;
  };
  const stopServer = () => {
    pendingInstall = null;
    devServer = {
      ...devServer,
      status: "stopped",
      external: false,
      activeTargetId: null,
      url: null,
      port: null,
      error: null,
      suggestInstall: false,
      installFinished: false,
      candidates: [],
      logs: [...devServer.logs, { id: devServer.logs.length + 1, stream: "system", text: devServer.external ? "Desconectado." : "Servidor local encerrado." }],
    };
    return emitDevServer();
  };
  // Another repository ends the server, which is announced for the previous one, and is itself
  // announced before its plan is read. Specs that switch projects list one plan for each path in
  // `devServerPlans`.
  const openRepository = (repoPath) => {
    if (!repoPath || repoPath === devServer.repoPath) return;
    stopServer();
    planBeforeInstall = null;
    devServer = {
      repoPath, status: "stopped", external: false, activeTargetId: null, url: null, port: null, error: null, candidates: [], logs: [],
    };
    window.devServerPlan = window.devServerPlans?.[repoPath] ?? null;
    listeners.get("dev-server:updated")?.({ payload: structuredClone({ suggestInstall: false, installFinished: false, ...devServer, plan: null }) });
  };
  const emitWorkbenchPreview = () => {
    const snap = structuredClone({
      ...workbenchPreview,
      plan: window.workbenchPreviewPlan ?? null,
      unsupportedReason: window.workbenchPreviewUnsupported ?? null,
    });
    listeners.get("workbench-preview:updated")?.({ payload: snap });
    return snap;
  };
  window.emitDevServerUpdate = (patch) => {
    if (patch.status) planBeforeInstall = null;
    devServer = { ...devServer, ...(patch.status && { installFinished: false }), ...patch };
    return emitDevServer();
  };
  window.emitWorkbenchPreviewUpdate = (patch) => {
    workbenchPreview = { ...workbenchPreview, ...patch };
    return emitWorkbenchPreview();
  };
  const history = [];
  let index = 0;
  // A link followed inside the app, which the interface only learns from the next frame.
  window.followLink = (url) => history.splice(++index, history.length, url);
  function frame() {
    return {
      diagnostics: window.previewDiagnostics ?? [],
      url: history[index], width: browser.width, height: browser.height,
      canBack: index > 0, canForward: index < history.length - 1,
      image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    };
  }
  // `window.slowInstall = true` keeps an install waiting for `window.finishInstall(error?)` or the cancellation.
  window.installs = [];
  let installing = null;
  const installAdapter = async (config, emit) => {
    const provider = inferProvider(config);
    currentDetectedAgents();
    const agent = workspace.detectedAgents.find((it) => it.provider === provider);
    if (config.useMockAgent || config.binary || !agent || agent.adapterPath || !["pending", "needs_node"].includes(agent.install)) return;
    emit("installing_adapter");
    window.installs.push(provider);
    if (window.slowInstall) {
      await new Promise((resolve, reject) => {
        installing = { reject };
        window.finishInstall = (error) => error ? reject(error) : resolve();
      }).finally(() => { installing = null; });
    }
    agent.install = "done";
    emit("adapter_installed");
  };
  // `window.codexAccount = false` leaves Codex without an account until `acp_sign_in` ends well.
  let signingIn = null;
  const requireCodexAccount = () => {
    const { useMockAgent, env } = workspace.acpConfig;
    const key = ["CODEX_API_KEY", "OPENAI_API_KEY"].some((name) => env?.[name]?.trim());
    if (window.codexAccount === false && !useMockAgent && !key && inferProvider(workspace.acpConfig) === "codex") {
      throw "Entre na sua conta do Codex pelo Braid para continuar.";
    }
  };
  // `window.devinRepository` is what the open project makes Devin run, in the format of `get_devin_repository`.
  const requireAcceptedDevin = (once) => {
    const config = workspace.acpConfig;
    const cloud = config.args.some((arg) => arg.startsWith("--cloud"));
    const isDevin = [config, { ...config, provider: null }].some((it) => inferProvider(it) === "devin");
    const found = window.devinRepository;
    if (!found || config.useMockAgent || cloud || !isDevin) return;
    if (once === found.hash || (found.remembered && projectToolkit().devin === found.hash)) return;
    throw "Este repositório configura o Devin. Confirme antes de conectar.";
  };
  function session(mode, connected = false) {
    const isMock = !!workspace.acpConfig.useMockAgent;
    const defaultModel = "modelo-" + mode;
    const currentModel = workspace.acpConfig.model || defaultModel;
    const modelChoices = [
      { value: defaultModel, name: defaultModel, group: null, description: null, supportsImages: null },
      { value: "modelo-pro", name: "Modelo Pro", group: null, description: null, supportsImages: null },
    ];
    if (!modelChoices.some((choice) => choice.value === currentModel)) {
      modelChoices.push({ value: currentModel, name: currentModel, group: null, description: null, supportsImages: null });
    }
    return {
      connected, sessionId: connected ? mode : null, steering: connected && !!window.agentSteers,
      agentName: agentNameFor(workspace.acpConfig), agentVersion: "1.0.0", protocolVersion: 1,
      isMock, cwd: path, sent: [], failed: [],
      mcpLive: connected && !window.mcpDown, mcpAttached: connected,
      devtoolsAttached: connected && mode === "code" && !isMock && !!browser?.share,
      details: {
        options: connected ? [
          {
            id: "model", name: "Modelo", category: "model", current: currentModel,
            optionType: "select", choices: modelChoices,
          },
          modeOptionFor(workspace.acpConfig),
          {
            id: "effort", name: "Esforço", category: "thought_level", current: "medium",
            optionType: "select",
            choices: [
              { value: "low", name: "Baixo", group: null, description: null, supportsImages: null },
              { value: "medium", name: "Médio", group: null, description: null, supportsImages: null },
              { value: "high", name: "Alto", group: null, description: null, supportsImages: null },
            ],
          },
          {
            id: "fast", name: "Modo rápido", category: "fast", current: "false",
            optionType: "boolean", choices: [],
          },
        ] : [],
        commands: (connected && window.agentCommands) || null, plugins: null, usage: null, mcpTools: [],
        capabilities: connected && window.agentTakesImages ? ["promptCapabilities.image"] : [],
        quota: (connected && window.agentQuota) || null,
      },
    };
  }

  window.prompts = [];
  // With `window.agentResumes`, the agent keeps its sessions, until they are taken out of here.
  window.agentSessions = [];
  window.connectRequests = [];
  // How many of the next requests find out that the agent does not have the session anymore.
  window.lostSessions = 0;
  window.steers = [];
  // The forms that the agent sends in the next request, as in the `question` event without its ids.
  window.questionRequests = [];
  window.questionAnswers = [];
  window.endSession = (mode) => {
    sessions.delete(mode);
    listeners.get("acp:" + mode)({ payload: { eventType: "disconnected", reason: "ended" } });
  };
  window.shadcnRequests = [];
  window.signInRequests = [];
  window.connections = 0;
  window.shadcnProject = {
    package: "shadcn@4.24.1", initCommand: "npx shadcn@4.24.1 init --yes", buildCommand: "npx shadcn@4.24.1 build",
    initBlocked: null, registry: null,
  };
  // The sources of this computer and what they offer. `damaged` is for a file that cannot be read.
  window.marketplace = {
    damaged: false,
    sources: [["shadcn-ui/ui", "shadcn/ui"], ["vercel-labs/agent-skills", "Vercel"],
      ["anthropics/skills", "Anthropic"], ["modelcontextprotocol/servers", "Model Context Protocol"]]
      .map(([id, name]) => ({ id, name, enabled: true, custom: false })),
    items: [],
    // Shown apart, as in `MarketPlugin`. A listing with `blocked`, also null, is one of them.
    plugins: [],
  };
  // What each plugin of a source has now, by `<source>/<name in the list>`: as a package of `toolkitDefaults`, without
  // `on`, and with `commit`, and `repository` when it is another one. `files` has the content of each path, and `uses` in an item
  // has the paths that are of it. `depends` and `leftOut` are as in `PackageReview`.
  window.marketplacePlugins = {};
  // What a person can add by hand: the versions of each package of npm, and the folders of each repository.
  window.npmPackages = {};
  window.publicRepositories = {};
  // Why a source does not answer a review, by its id. For **Atualizar online** it is `unavailableSources`, as in
  // `UnavailableSource`, and for a new source `previewProblem`.
  window.unansweredSources = {};
  // The reviews that wait for an approval.
  let reviews = [];
  // What comes with the app, besides its plugin.
  const appOffers = [
    ...["outra-skill", "web-design-guidelines"].map((id) => ({
      id, source: "vercel-labs/agent-skills", version: "0123456789", summary: `Skill ${id}`, package: null, server: false,
      docs: "https://example.org/docs", audit: "https://example.org/audit", warning: null,
    })),
    {
      id: "outro-mcp", source: "modelcontextprotocol/servers", version: "1.0.0", summary: "MCP outro-mcp", package: "outro-mcp@1.0.0",
      server: true, docs: "https://example.org/docs", audit: null, warning: "As consultas saem deste computador.",
    },
  ];
  // What the app data has for the open project, the defaults and the repository, as in `ProjectState`,
  // `DefaultSet` and `repository::scan`. A package also has `on`, and its `digest` is 12 digits. An item may have `needs`, the name
  // of a variable, and `remote`. The states that the interface gets are always worked out from them.
  // What a pull does to the profiles, which are in the repository.
  window.pullProfiles = (change) => change(workspace);
  // The next answers of the backend come without a repository.
  window.leaveRepository = () => { repoPath = null; };
  window.openedRepository = () => repoPath;
  window.openedWorkspace = () => workspace;
  window.toolkitDefaults = {
    shadcn: { braid: true, packages: { "plugin:shadcn": {
      key: "plugin:shadcn", kind: "plugin", name: "shadcn", summary: "Skill e MCP oficiais do shadcn/ui.",
      source: "braid", version: "4.24.1", docs: "https://ui.shadcn.com/docs/skills", builtin: true, known: true,
      items: [
        { id: "skill:shadcn", kind: "skill", name: "shadcn", summary: "Skill shadcn", detail: null, warnings: [] },
        { id: "mcp:shadcn", kind: "mcp", name: "shadcn", summary: "", detail: "npx --yes shadcn@4.24.1 mcp", warnings: [] },
      ],
      unsupported: [], on: ["skill:shadcn", "mcp:shadcn"], digest: "0123456789ab",
    } } },
  };
  // `choices` is what the repository has: profile id → package key → ids turned off. The rest is in the app data,
  // with the profiles that were `customized` here. Each one in `connected` is a profile id and its default key.
  // `damaged` is for a file that cannot be read, here and in a default.
  const emptyToolkit = (choices = {}) => ({
    connected: [], dismissed: [], braid: null, repository: {}, packages: {}, customized: [], seenDefaults: {}, devin: null, choices,
  });
  window.projectToolkit = emptyToolkit();
  const projectToolkit = () => window.projectToolkit.damaged ? emptyToolkit(window.projectToolkit.choices) : window.projectToolkit;
  // Without its choice, a project that was customized uses what is approved in it, and the rest needs a review.
  const choiceOf = (project, profile) => project.choices[profile] ?? (project.customized.includes(profile)
    ? Object.fromEntries(Object.keys(project.packages[profile] ?? {}).map((key) => [key, []])) : undefined);
  window.repositoryItems = [];
  // Ids, without the digits, of the servers that do not start in the next session.
  window.failedServers = [];
  // This computer does not have Node.js.
  window.withoutNpx = false;
  window.toolkitRequests = [];
  // What was typed for `set_server_key`, which is nowhere else: a package only has the names, in `keys`.
  window.typedKeys = [];
  const refuse = (text) => { throw "Invalid input: " + text; };
  const systems = () => {
    const active = workspace.designSystems.find((ds) => ds.id === workspace.activeDesignSystemId);
    const keyOf = (ds) => ds.spec === "shadcn-registry" ? "shadcn" : ds.id;
    const key = keyOf(active);
    const name = (of) => of === "shadcn" ? "shadcn/ui" : workspace.designSystems.find((ds) => keyOf(ds) === of)?.name;
    return { profile: active.id, key, name };
  };
  // What this version of the app brings. A test changes it to open the project in another version.
  window.appDefaults = structuredClone(window.toolkitDefaults);
  // Without a saved one, what comes with the app. A damaged one starts again with that, and with every item off.
  const defaultSet = (key) => {
    const saved = window.toolkitDefaults[key];
    if (saved && !saved.damaged) return saved;
    const set = structuredClone(window.appDefaults[key] ?? { braid: true, packages: {} });
    if (saved) for (const pkg of Object.values(set.packages)) pkg.on = [];
    return set;
  };
  // The same as `DefaultSet::digest`, which leaves `braid` out.
  const defaultDigest = (key) => JSON.stringify(Object.values(defaultSet(key).packages)
    .map((pkg) => [pkg.key, pkg.source, pkg.version, pkg.digest, [...pkg.on].sort()]).sort());
  const isConnected = (project) => {
    const { profile, key } = systems();
    return !!repoPath && project.connected.some(([id, of]) => id === profile && of === key);
  };
  // The project uses the default, and it cannot be read.
  const lostDefault = () => {
    const { profile, key } = systems();
    return !!window.toolkitDefaults[key]?.damaged && !choiceOf(projectToolkit(), profile);
  };
  // The keys of the providers count as missing, as in `is_credential` of `acp/providers.rs`.
  const providerKeys = [
    "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_OAUTH_TOKEN",
    "CODEX_API_KEY", "OPENAI_API_KEY", "WINDSURF_API_KEY", "DEVIN_API_KEY",
  ];
  // A key of the server itself can have any name.
  const asked = ({ needs }) => [needs ?? []].flat();
  const lacking = (item, saved = []) => asked(item).filter((name) => !saved.includes(name)
    && (providerKeys.includes(name) || !workspace.acpConfig.env?.[name]));
  const lacks = (item, saved) => !!lacking(item, saved).length;
  const lackReason = (name) => providerKeys.includes(name)
    ? `Falta a variável ${name}. A chave do agente, em Configurações, não vai para um MCP.` : `Falta a variável ${name}.`;
  // The packages of a scope, in the order of their keys, with the state of each item.
  function setupPackages(scope) {
    const { profile, key } = systems();
    const project = projectToolkit();
    const isDefault = scope.kind === "default";
    const choice = isDefault ? undefined : choiceOf(project, profile);
    const own = isDefault || !repoPath ? {} : project.packages[profile] ?? {};
    const approved = choice ? own : { ...defaultSet(isDefault ? scope.key : key).packages, ...own };
    if (!isDefault && lostDefault()) {
      // The session gets nothing until the default starts again.
      for (const [id, pkg] of Object.entries(approved)) approved[id] = { ...pkg, on: [] };
    }
    const connected = isDefault || isConnected(project);
    const servers = new Set();
    return [...new Set([...Object.keys(approved), ...Object.keys(choice ?? {})])].sort().map((id) => {
      const [kind, name] = id.split(/:(.*)/);
      const loose = kind === "plugin" ? [] : [id];
      const pkg = approved[id] ?? {
        key: id, kind, name, summary: "", source: "", version: "", docs: null, builtin: false, known: false,
        items: [...new Set([...(choice[id] ?? []), ...loose])].map((item) => ({
          id: item, kind: item.split(":")[0], name: item.split(/:(.*)/)[1], summary: "", detail: null, warnings: [],
        })),
        unsupported: [], on: [], digest: "",
      };
      const items = pkg.items.map((item) => {
        // Approved here, but left out of the choice by someone else.
        const off = choice && (!choice[id] || choice[id].includes(item.id));
        let state = !connected ? "unsent" : !pkg.known ? "review" : off ? "off"
          : pkg.on.includes(item.id) ? "on" : choice ? "review" : "off";
        if (state === "on" && item.kind === "mcp") {
          if (servers.has(item.name)) state = "off";
          servers.add(item.name);
        }
        if (state === "on" && lacks(item, pkg.keys?.[item.id])) state = "needsKey";
        return { remote: false, ...item, state };
      });
      return { entry: null, byHand: false, ...pkg, inDefault: !!approved[id] && !own[id], items };
    });
  }
  // Only what the backend answers.
  const shownPackage = ({ on: _on, repository: _repository, commit: _commit, depends: _depends, leftOut: _leftOut, files: _files, origin: _origin, keys, ...pkg }) =>
    ({ ...pkg, items: pkg.items.map(({ needs, uses: _uses, typed: _typed, variables = asked({ needs }), ...item }) =>
      ({ ...item, variables, savedKeys: [...keys?.[item.id] ?? []].sort(), keyRefusal: keyRefusal(item) })) });
  // The same as `pin::key_refusal`, for the commands that the tests have.
  function keyRefusal({ kind, detail }) {
    const [, program] = kind === "mcp" && /^(bunx|pnpx|bun|deno|npm|pnpm|yarn|yarnpkg|uv run)\s/.exec(detail ?? "") || [];
    return program ? `O ${program} pode seguir arquivos do projeto aberto e trocar o código deste MCP. Por isso, o Braid não guarda uma chave para ele.` : null;
  }
  function agentSetup(scope) {
    const { profile, key, name } = systems();
    const isDefault = scope.kind === "default";
    const project = projectToolkit();
    const of = isDefault ? scope.key : key;
    if (isDefault && !name(of)) refuse("Escolha um Design System disponível.");
    const packages = setupPackages(scope);
    const state = (id) => packages.find((pkg) => pkg.key === id)?.items.find((item) => item.id === id)?.state;
    const market = readMarket();
    const enabled = (it) => market.sources.some((source) => source.id === it.source && source.enabled);
    const offers = [...market.items, ...appOffers].filter(enabled);
    // What was approved stays in the list, even when its source does not offer it anymore.
    const kept = packages.filter((pkg) => pkg.kind !== "plugin" && pkg.known && !pkg.byHand).map((pkg) => ({
      id: pkg.name, server: pkg.kind === "mcp", source: pkg.source, version: pkg.version, summary: pkg.summary,
      package: pkg.items[0].detail?.replace("npx --yes ", "") ?? null,
    })).filter((it) => !offers.some((offer) => offer.id === it.id && !!offer.server === it.server)
      && (enabled(it) || ["on", "needsKey"].includes(state(`${it.server ? "mcp" : "skill"}:${it.id}`))));
    const items = [...offers, ...kept];
    const canUpdate = !isDefault && !window.toolkitDefaults[of]?.damaged && hasUpdate(project);
    const builtin = isDefault || repoPath ? Object.values(window.appDefaults[of]?.packages ?? {})
      .find((pkg) => defaultSet(of).packages[pkg.key]?.digest !== pkg.digest) : null;
    const { on: turnedOn, next } = isDefault || !repoPath ? { on: [], next: [] } : connecting(packages);
    // What nobody approved here is shown as the default has it, because connecting approves that.
    const shown = packages.map((pkg) => {
      const offered = !pkg.digest && turnedOn.some(({ id }) => id.startsWith(`${pkg.key}/`)) && next.find((it) => it.key === pkg.key);
      return !offered ? pkg : { ...offered, known: false, items: offered.items.map((item) => ({
        ...item, state: !isConnected(project) ? "unsent" : item.state === "off" ? "off" : "review",
      })) };
    });
    return structuredClone({
      profile, designSystem: name(of), defaultKey: of,
      connected: isDefault || isConnected(project),
      customized: !isDefault && !!repoPath && !!choiceOf(project, profile),
      dismissed: !isDefault && project.dismissed.includes(key),
      braid: (isDefault || !repoPath ? null : project.braid) ?? defaultSet(of).braid,
      notice: [
        !isDefault && repoPath && window.projectToolkit.damaged
          && "O arquivo com as escolhas deste projeto está danificado, e nada aparece como aprovado. Ao mudar algo, o Braid guarda esse arquivo com outro nome e recomeça.",
        (isDefault ? window.toolkitDefaults[of]?.damaged : lostDefault())
          && `O arquivo com o padrão do ${name(of)} está danificado, e nada aparece como aprovado. Ao ${repoPath ? "mudar algo ou conectar um projeto" : "mudar o padrão"}, o Braid guarda esse arquivo com outro nome e recomeça com tudo desligado.`,
      ].filter(Boolean).join(" ") || null,
      connects: turnedOn,
      packages: shown.map(shownPackage),
      repository: isDefault || !repoPath ? [] : window.repositoryItems.map(({ copy, ...found }) => {
        const item = { remote: false, within: [], ...found };
        const accepted = project.repository[item.id] ?? project.repository[copy];
        const state = accepted === undefined ? "excluded" : accepted === item.hash ? "included" : "review";
        const savedKeys = project.repositoryKeys?.[profile]?.[item.id] ?? [];
        const server = state === "included" && item.kind === "mcp" && asked(item).length ? {
          ...item, savedKeys, variables: asked(item), state: lacks(item, savedKeys) ? "needsKey" : "on",
        } : null;
        return { ...item, state, server };
      }),
      market: { sourceLimit: 8, damaged: market.damaged, sources: market.sources, items: items.map((item) => {
        const id = `${item.server ? "mcp" : "skill"}:${item.id}`;
        return {
          package: null, docs: `https://github.com/${item.source}`, audit: null, warning: null, server: false, ...item,
          pinned: packages.some((pkg) => pkg.key === id && pkg.known), active: ["on", "needsKey"].includes(state(id)),
        };
      }), plugins: market.plugins.filter(enabled) },
      defaultUpdate: canUpdate ? { digest: defaultDigest(of) } : null,
      builtinUpdate: builtin ? { key: builtin.key, version: builtin.version } : null,
    });
  }
  // Of each default that the profile had, the digest when the person last customized or refused it.
  const seenDefault = (project) => project.seenDefaults[systems().profile]?.[systems().key];
  const seeDefault = (project, key = systems().key) => {
    (project.seenDefaults[systems().profile] ??= {})[key] = defaultDigest(key);
  };
  // The same as `Place::see_connected`.
  const seeConnected = (project) => {
    const { profile } = systems();
    if (!project.customized.includes(profile)) return;
    for (const [id, key] of project.connected) {
      if (id === profile && !project.seenDefaults[profile]?.[key] && !window.toolkitDefaults[key]?.damaged) seeDefault(project, key);
    }
  };
  // The same as `ProjectState::has_update`.
  const hasUpdate = (project) => {
    const { profile, key } = systems();
    const seen = seenDefault(project);
    return isConnected(project) && project.customized.includes(profile) && !!seen && seen !== defaultDigest(key);
  };
  // A damaged file only has what comes with the app.
  const readMarket = () => window.marketplace.damaged
    ? { damaged: true, sources: window.marketplace.sources.filter((it) => !it.custom).map((it) => ({ ...it, enabled: true })), items: [], plugins: [] }
    : window.marketplace;
  const isPlugin = (listing) => listing.blocked !== undefined;
  // The next change starts it again.
  const changeMarket = (change) => {
    const market = { ...structuredClone(readMarket()), damaged: false };
    change(market);
    window.marketplace = market;
  };
  // The same as `ProjectState::accept`.
  function acceptDefault(project) {
    const { profile, key } = systems();
    if (!isConnected(project)) project.connected.push([profile, key]);
    if (project.customized.includes(profile) && !seenDefault(project)) seeDefault(project);
    project.braid ??= defaultSet(key).braid;
    if (!project.choices[profile] || project.customized.includes(profile)) return;
    project.customized.push(profile);
    seeDefault(project);
    // Only what this computer already approved for every project.
    const own = project.packages[profile] ??= {};
    for (const [id, pkg] of Object.entries(defaultSet(key).packages)) {
      const off = project.choices[profile][id];
      if (off) own[id] ??= { ...structuredClone(pkg), on: pkg.on.filter((item) => !off.includes(item)) };
    }
  }
  function followDefault(project) {
    const { profile } = systems();
    for (const of of [project.choices, project.packages, project.seenDefaults]) delete of[profile];
    project.customized = project.customized.filter((id) => id !== profile);
    acceptDefault(project);
  }
  const isOn = (item) => ["on", "needsKey"].includes(item?.state);
  // What is on in `next` and not in `now`. The same item of other files counts.
  const turnedOn = (now, next) => next.flatMap((pkg) => {
    const old = now.find((it) => it.key === pkg.key && it.digest === pkg.digest);
    return pkg.items.filter((item) => isOn(item) && !isOn(old?.items.find((it) => it.id === item.id)))
      .map((item) => ({ id: `${pkg.key}/${item.id}`, kind: item.kind, name: item.name, from: pkg.name, digest: pkg.digest }));
  });
  // The default can change after the screen was read.
  const checkSeen = (now, seen) => {
    const wasSeen = ({ id, digest }) => seen.some((it) => it.id === id && it.digest === digest);
    if (!turnedOn(now, setupPackages({ kind: "project" })).every(wasSeen)) refuse("O padrão mudou. Confira os itens de novo.");
  };
  // How connecting would leave the packages, and what it would turn on over what the screen has now.
  function connecting(packages) {
    const before = [window.projectToolkit, window.toolkitDefaults];
    const { key } = systems();
    try {
      window.projectToolkit = structuredClone(projectToolkit());
      window.toolkitDefaults = { ...window.toolkitDefaults, [key]: structuredClone(defaultSet(key)) };
      acceptDefault(window.projectToolkit);
      const next = setupPackages({ kind: "project" });
      return { next, on: turnedOn(packages, next) };
    } finally {
      [window.projectToolkit, window.toolkitDefaults] = before;
    }
  }
  // A change that is refused leaves everything as it was. The first one that is not starts a damaged file again,
  // and the default only if it `needs` it.
  function changeToolkit(scope, change, needs = scope.kind === "default") {
    const before = [window.projectToolkit, window.toolkitDefaults];
    const key = scope.kind === "default" ? scope.key : systems().key;
    if (scope.kind !== "default") window.projectToolkit = structuredClone(projectToolkit());
    if (needs) window.toolkitDefaults = { ...window.toolkitDefaults, [key]: defaultSet(key) };
    try {
      return change(window.projectToolkit);
    } catch (error) {
      [window.projectToolkit, window.toolkitDefaults] = before;
      throw error;
    }
  }
  // What `Place` does before it changes an item. Answers the packages and the choice to change.
  function customize() {
    const { profile, key } = systems();
    const project = window.projectToolkit;
    if (!repoPath) refuse("Selecione um repositório.");
    if (!isConnected(project)) refuse(`Use o padrão do ${systems().name(key)} para instalar.`);
    if (!project.choices[profile]) {
      const packages = setupPackages({ kind: "project" });
      const own = structuredClone({ ...(project.customized.includes(profile) ? {} : defaultSet(key).packages), ...project.packages[profile] });
      const choice = Object.fromEntries(packages.map((pkg) =>
        [pkg.key, pkg.items.filter((item) => item.state === "off").map((item) => item.id)]));
      for (const pkg of Object.values(own)) pkg.on = pkg.on.filter((id) => !choice[pkg.key]?.includes(id));
      project.choices[profile] = choice;
      project.packages[profile] = own;
    }
    if (!project.customized.includes(profile)) project.customized.push(profile);
    seeConnected(project);
    return { packages: project.packages[profile] ??= {}, choice: project.choices[profile] };
  }
  // Only `ids` change: another item that waits for a review still does.
  function setItems(scope, id, digest, ids, turnOn) {
    const isDefault = scope.kind === "default";
    const target = isDefault ? { packages: defaultSet(scope.key).packages } : null;
    const before = setupPackages(scope);
    const pkg = before.find((it) => it.key === id);
    if (!isDefault && !isConnected(window.projectToolkit)) customize();
    if (!pkg) refuse("Este pacote não está mais na lista.");
    if (!pkg.known) refuse("Revise o pacote de novo antes de mudar os itens dele.");
    if (pkg.digest !== digest || !ids.every((item) => pkg.items.some((it) => it.id === item))) {
      refuse("Este pacote mudou. Confira o conteúdo de novo.");
    }
    const { packages, choice } = target ?? customize();
    const on = pkg.items.filter((it) => ids.includes(it.id) ? turnOn : isOn(it)).map((it) => it.id);
    const waiting = pkg.items.filter((it) => !ids.includes(it.id) && it.state === "review").map((it) => it.id);
    const servers = pkg.items.filter((it) => it.kind === "mcp" && on.includes(it.id) && !isOn(it));
    for (const other of before.filter((it) => it.key !== id)) {
      for (const item of other.items.filter((it) => it.kind === "mcp" && servers.some((mine) => mine.name === it.name))) {
        // The repository can change the choice, so the approval is taken back too.
        if (packages[other.key]) packages[other.key].on = packages[other.key].on.filter((it) => it !== item.id);
        if (choice?.[other.key] && !choice[other.key].includes(item.id)) choice[other.key].push(item.id);
      }
    }
    packages[id].on = on;
    if (choice) choice[id] = pkg.items.map((item) => item.id).filter((item) => !on.includes(item) && !waiting.includes(item));
  }
  const checkSource = (known, source) => {
    if (known.some((pkg) => pkg && pkg.source !== source)) refuse("Já existe um recurso com este nome aprovado por outra fonte.");
  };
  function approveInSetup(scope, item) {
    const id = `${item.server ? "mcp" : "skill"}:${item.id}`;
    const target = scope.kind === "default" ? null : customize();
    const packages = target?.packages ?? defaultSet(scope.key).packages;
    const known = [packages, ...target ? [defaultSet(systems().key).packages] : []].map((all) => all[id]);
    checkSource(known, item.source);
    packages[id] = {
      key: id, kind: item.server ? "mcp" : "skill", name: item.id, summary: item.summary, source: item.source,
      version: item.version, docs: `https://github.com/${item.source}`, builtin: false, known: true, unsupported: [],
      items: [{ id, kind: item.server ? "mcp" : "skill", name: item.id, summary: item.summary, warnings: [],
        detail: item.server ? `npx --yes ${item.package}` : null }],
      on: [], digest: `digest-of-${item.version}`.slice(-12),
    };
    delete target?.choice[id];
    setItems(scope, id, packages[id].digest, [id], true);
  }
  const receives = { "Claude Code": ["skill", "mcp", "command", "agent", "hook"], Codex: ["skill", "mcp"], "Devin CLI": ["skill", "mcp"], Personalizado: ["mcp"] };
  const expiredReview = "Esta revisão não vale mais. Revise de novo.";
  // The same as `check_origin`. The skills call a plugin by its name.
  const originOf = ({ origin, source, entry }) => origin ?? JSON.stringify([source, entry]);
  function checkOrigin(scope, plugin) {
    const { key, kind } = plugin;
    const inDefault = ["no padrão do Design System", defaultSet(scope.key ?? systems().key).packages];
    const places = scope.kind === "default" ? [inDefault] : [...Object.entries(projectToolkit().packages).map(([profile, packages]) =>
      [profile === systems().profile ? "neste projeto" : "em outro Design System deste projeto", packages]), inDefault];
    for (const [place, packages] of places) {
      const same = Object.values(packages).find((pkg) => pkg.key.toLowerCase() === key.toLowerCase());
      if (same && (same.key !== key || originOf(same) !== originOf(plugin))) {
        refuse(kind === "skill" ? `Já existe uma skill “${same.name}” de outra origem ${place}. Remova-a antes de instalar esta.`
          : `Já existe um ${kind === "mcp" ? "MCP" : "plugin"} “${same.name}” de outra origem ${place}. Remova-o antes de instalar este.`);
      }
    }
  }
  function checkScope(scope) {
    if (scope.kind === "default" ? !systems().name(scope.key) : !repoPath) {
      refuse(scope.kind === "default" ? "Escolha um Design System disponível." : "Selecione um repositório.");
    }
  }
  const listing = (source, name) => {
    const { sources, plugins } = readMarket();
    return sources.some((it) => it.id === source && it.enabled) && plugins.find((it) => it.source === source && it.name === name);
  };
  const comparedDetail = (item) => {
    if (item.kind !== "mcp" || item.remote || !item.detail || item.detail.startsWith("Programa:")) return item.detail;
    const [name, ...args] = item.detail.split(" ");
    return `Programa: ${name}.${args.length ? " Argumentos ocultos." : ""}`;
  };
  // The same as `changed` of `plugins/changes.rs`. `gone` are the items that only the approved version has.
  function changesOf(plugin, approved, gone) {
    const wasOn = ({ id }) => approved.on.includes(id);
    if (!approved?.known) return { changes: null, removed: gone.filter(wasOn) };
    const left = [...gone].sort((a, b) => approved.on.includes(a.id) - approved.on.includes(b.id));
    const content = (item, { files = {} }) => JSON.stringify([item.detail, item.remote, item.needs, (item.uses ?? []).map((path) => files[path])]);
    const [items, explained] = [[], []];
    for (const item of plugin.items) {
      let old = approved.items.find(({ id }) => id === item.id);
      // One that is gone and one that is new in the same event are an edited hook.
      const at = old || item.kind !== "hook" ? -1 : left.findIndex((it) => it.kind === "hook" && it.name === item.name);
      if (at >= 0) [old] = left.splice(at, 1);
      if (old && content(old, approved) === content(item, plugin)) continue;
      const edit = { id: item.id, change: old ? "edited" : "new" };
      if (old && (item.kind === "hook" || item.kind === "mcp")) edit.previous = comparedDetail(old);
      items.push(edit);
      explained.push(...item.uses ?? [], ...old?.uses ?? []);
    }
    const [now, then] = [plugin.files ?? {}, approved.files ?? {}];
    const files = [...new Set([...Object.keys(now), ...Object.keys(then)])].sort()
      .filter((path) => now[path] !== then[path] && !explained.includes(path))
      .map((path) => ({ path, change: !(path in then) ? "new" : path in now ? "edited" : "removed" }));
    return { changes: { items, files: files.slice(0, 100), total: files.length }, removed: left.filter(wasOn) };
  }
  // The same as `kept_keys`: only a server that is the same, with the files that it uses. One that starts from a folder
  // of the plugin can load any file of it.
  function keptKeys(plugin, approved) {
    if (!approved?.keys || approved.digest === plugin.digest) return approved?.keys ?? {};
    const changed = changesOf(plugin, approved, []).changes?.items.map(({ id }) => id);
    const [now, then] = [plugin.files ?? {}, approved.files ?? {}];
    const isText = (path) => path.endsWith(".md")
      || [".braid-entry.json", ".mcp.json", "hooks/hooks.json", "plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"].includes(path);
    const hasOtherCode = Object.keys({ ...now, ...then }).some((path) => now[path] !== then[path] && !isText(path));
    const isKept = ([id]) => changed && !changed.includes(id) && plugin.items.some((item) =>
      item.id === id && !(hasOtherCode && /CLAUDE_PLUGIN_(ROOT|DATA)/.test(item.detail ?? "")));
    return Object.fromEntries(Object.entries(approved.keys).filter(isKept));
  }
  // The same as `Place::set_key`. A test sets `toolkitFailure` for a vault that is locked.
  function setServerKey(scope, { package: key, digest, server, variable, value }) {
    const isDefault = scope.kind === "default";
    const { profile, key: system, name } = systems();
    if (key === "repository") {
      const item = agentSetup(scope).repository.find((it) => it.id === server && it.hash === digest)?.server;
      if (!item?.variables.includes(variable) || item.keyRefusal) refuse("Confira o MCP do repositório.");
      const saved = projectToolkit().repositoryKeys ??= {};
      const keys = saved[profile] ??= {};
      const names = new Set(keys[server]);
      if (value) names.add(variable);
      else names.delete(variable);
      keys[server] = [...names];
      return;
    }
    if (!isDefault && !isConnected(projectToolkit())) refuse(`Use o padrão do ${name(system)} para instalar.`);
    const found = setupPackages(scope).find((pkg) => pkg.key === key);
    if (!found?.digest) refuse("Este pacote não está mais na lista.");
    if (!isDefault && found.inDefault) {
      refuse(`Este pacote vem do padrão do ${name(system)}. Informe a chave em Configurações: ela vale para os projetos que usam esse padrão.`);
    }
    if (found.digest !== digest) refuse("Este pacote mudou. Confira o conteúdo de novo.");
    const pkg = (isDefault ? defaultSet(scope.key).packages : window.projectToolkit.packages[profile])[key];
    const names = new Set(pkg.keys?.[server]);
    if (value) {
      if (!value.trim()) refuse("Informe um valor que não seja só de espaços.");
      if (/[\p{Cc}\u2028\u2029]/u.test(value)) refuse("O valor não pode ter quebras de linha nem caracteres de controle.");
      if (value.includes("${")) refuse("O valor não pode formar “${”, porque o agente trocaria essa parte por uma variável dele.");
      if (value.length > 1280) refuse("O valor passa do limite de 1280 caracteres do cofre do sistema.");
      const item = found.items.find((it) => it.id === server && it.kind === "mcp");
      if (!item) refuse("Este item não é um MCP do pacote.");
      if (![...asked(item), ...item.variables ?? []].includes(variable)) refuse("Este MCP não pede essa variável.");
      if (keyRefusal(item)) refuse(keyRefusal(item));
      names.add(variable);
    } else names.delete(variable);
    pkg.keys = { ...pkg.keys, [server]: [...names] };
    if (!names.size) delete pkg.keys[server];
    window.typedKeys.push({ server, variable, value });
  }
  function checkConnected(scope) {
    checkScope(scope);
    if (scope.kind === "project" && !isConnected(projectToolkit())) refuse(`Use o padrão do ${systems().name(systems().key)} para instalar.`);
  }
  // The same as `review` of `plugins/review.rs`. It changes nothing.
  function reviewPackage(scope, source, name) {
    checkConnected(scope);
    const listed = listing(source, name);
    if (listed?.blocked) refuse(`Este plugin não é compatível: ${listed.blocked}.`);
    const failure = window.unansweredSources[source];
    if (typeof failure === "string") refuse(failure);
    if (failure) throw failure;
    const offered = listed && window.marketplacePlugins[`${source}/${name}`];
    if (!offered) refuse("Não foi possível validar o recurso. Em Explorar, use Atualizar online e tente novamente.");
    const { repository = source, commit } = offered;
    if (["braid", "shadcn"].includes(offered.name.toLowerCase())) refuse(`O plugin “${offered.name}” usa um nome reservado pelo Braid.`);
    const plugin = structuredClone({
      summary: "", unsupported: [], version: commit, docs: `https://github.com/${repository}/tree/${commit}`, ...offered,
      key: `plugin:${offered.name}`, kind: "plugin", source, entry: name, builtin: false, known: true, on: [],
      items: offered.items.map((item) => ({ summary: "", detail: null, warnings: [], remote: false, ...item })),
    });
    return keepReview(scope, plugin, { repository, commit, listedAs: name === offered.name ? null : name, depends: offered.depends, leftOut: offered.leftOut });
  }
  // The same as `by_hand::check` and `by_hand::find`, for the forms that the tests use.
  function customPackage(input) {
    const wrong = (field, message) => { throw { field, message }; };
    const names = (list) => list.length ? `\nPede ${list.length > 1 ? "as variáveis" : "a variável"} ${list.join(", ")}.` : "";
    const server = (name, more, item) => ({
      key: `mcp:${name}`, kind: "mcp", name, summary: "", unsupported: [], entry: null, builtin: false, byHand: true, known: true, on: [],
      ...more, items: [{ id: `mcp:${name}`, kind: "mcp", name, summary: "", warnings: [], remote: false, ...item }],
    });
    if (input.kind === "npm") {
      const [, name, version = ""] = /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)(?:@(.+))?$/.exec(input.package.trim()) ?? [];
      if (!name) wrong("package", "Informe o nome de um pacote do npm, como @equipe/mcp ou mcp-docs@1.2.3. Endereços, pastas e opções não são aceitos.");
      if (version && !/^\d+\.\d+\.\d+$/.test(version)) wrong("package", "Informe a versão exata, como 1.2.3, ou só o nome para usar a última.");
      if (/(^|,)(--(token|api-key)\b(?!-)|ghp_)/.test(input.args.join())) {
        wrong("args", "Guarde credenciais em Variáveis. Argumentos ficam visíveis na revisão.");
      }
      if (!input.variables.every((it) => /^[A-Za-z_]\w*$/.test(it))) {
        wrong("variables", "Informe só os nomes, como API_KEY, com letras sem acento, números e sublinhado. O valor é pedido depois da instalação.");
      }
      const versions = window.npmPackages[name] ?? [];
      const exact = version ? versions.find((it) => it === version) : versions.at(-1);
      if (!exact) wrong("package", "O npm não tem este pacote, ou não tem esta versão dele. Confira o nome.");
      const command = ["npx", "--yes", `${name}@${exact}`, ...input.args].join(" ");
      return [server(name.split("/").at(-1), {
        source: "npm", origin: `npm:${name}`, version: exact, docs: `https://www.npmjs.com/package/${name}/v/${exact}`, digest: `of ${command} ${input.variables}`,
      }, { detail: command + names(input.variables), needs: input.variables }), {}];
    }
    if (input.kind === "remote") {
      const url = URL.canParse(input.url.trim()) ? new URL(input.url.trim()) : null;
      if (!/^\w[\w.-]*$/.test(input.name.trim())) wrong("name", "Use até 64 letras sem acento, números, ponto, hífen ou sublinhado, sem espaços. O nome começa com letra, número ou sublinhado.");
      if (url?.protocol !== "https:") wrong("url", "Informe um endereço que comece com https://.");
      if (url.username || url.password) wrong("url", "O endereço não pode ter usuário nem senha. Use um cabeçalho para a chave.");
      if (/[?#]/.test(input.url)) wrong("url", "O endereço não pode ter “?” nem “#”. Use um cabeçalho para a chave.");
      const variables = input.headers.map((it) => `HEADER_${it.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`);
      const headers = input.headers.length ? `\nEnvia ${input.headers.length > 1 ? "os cabeçalhos" : "o cabeçalho"} ${input.headers.join(", ")}.` : "";
      return [server(input.name.trim(), { source: "", origin: url.href, version: "", docs: null, digest: `of ${url.href} ${input.headers}` }, {
        remote: true, needs: variables, detail: `Servidor remoto. O endereço não aparece aqui porque pode ser privado.${headers}${names(variables)}`,
        // Only for the review.
        typed: `${url.href}${headers}${names(variables)}`,
      }), {}];
    }
    const source = input.repository.trim().replace(/^https:\/\/github\.com\//, "").toLowerCase();
    const path = input.path.trim().replace(/^\.\/|\/$/g, "");
    if (!/^[\w.-]+\/[\w.-]+$/.test(source)) wrong("repository", "Informe um repositório público no formato autor/repositório ou um link do GitHub.");
    const found = window.publicRepositories[source];
    if (!found) wrong("repository", "Este repositório não foi encontrado no GitHub. Confira o nome e se ele é público.");
    const offered = found.folders[path];
    if (offered?.kind !== input.kind) wrong("path", "O Braid não conseguiu ler esta pasta do repositório. Confira se ela existe e tente de novo.");
    return [{
      summary: "", unsupported: [], version: found.commit, ...structuredClone(offered), key: `${input.kind}:${offered.name}`, source, origin: `${source}/${path}`,
      docs: `https://github.com/${source}/tree/${found.commit}/${path}`, entry: null, builtin: false, byHand: true, known: true, on: [], digest: `of ${found.commit} ${path}`,
      items: offered.items.map((item) => ({ summary: "", detail: null, warnings: [], remote: false, ...item })),
    }, { repository: source, commit: found.commit }];
  }
  function reviewCustom(scope, input) {
    try {
      const [pkg, from] = customPackage(input);
      checkConnected(scope);
      return keepReview(scope, pkg, from);
    } catch (error) {
      throw typeof error === "string" ? { field: null, message: error.replace("Invalid input: ", "") } : error;
    }
  }
  function keepReview(scope, plugin, { repository = null, commit = null, listedAs = null, depends = [], leftOut = [] }) {
    const { profile } = systems();
    const project = projectToolkit();
    const { key, kind, items } = plugin;
    checkOrigin(scope, plugin);
    const packages = setupPackages(scope);
    const old = packages.find((pkg) => pkg.key === key);
    const others = packages.filter((pkg) => pkg !== old);
    const renamed = kind === "plugin" && others.find((pkg) => originOf(pkg) === originOf(plugin));
    if (renamed) {
      refuse(`Este plugin agora se chama “${plugin.name}”, e está instalado como “${renamed.name}”. Remova-o antes de instalar de novo.`);
    }
    // Without a digest, only the choice of the repository names it.
    const approved = old?.digest ? old : null;
    const before = (id) => approved?.known ? approved.items.find((item) => item.id === id) : undefined;
    const gone = approved ? approved.items.filter((item) => !items.some(({ id }) => id === item.id)) : [];
    const isOff = ({ id, kind, name: event }) => !approved ? !!old && !!choiceOf(project, profile)?.[key]?.includes(id)
      : !approved.known ? !approved.on.includes(id)
      : before(id) ? before(id).state === "off"
      // An edited hook looks like another one.
      : kind === "hook" && gone.some((item) => item.kind === "hook" && item.name === event && item.state === "off");
    const taken = items.filter((item) => item.kind === "mcp").flatMap((item) => {
      const owner = others.find((pkg) => pkg.items.some((it) => it.kind === "mcp" && it.name === item.name && isOn(it)));
      return owner ? [{ id: item.id, with: owner.name }] : [];
    });
    const keys = keptKeys(plugin, approved);
    const needsKey = (item) => lacks(item, keys[item.id]);
    const on = items.filter((item) => !isOff(item) && !(needsKey(item) && keyRefusal(item)) && !taken.some(({ id }) => id === item.id)).map(({ id }) => id);
    const { changes, removed } = changesOf(plugin, approved, gone);
    const previous = approved && (approved.repository ?? approved.source);
    const review = {
      token: `review-${window.reviewsDone = (window.reviewsDone ?? 0) + 1}`,
      package: shownPackage({ ...plugin, keys, inDefault: scope.kind === "default", items: items.map((item) => {
        const compared = changes?.items.some((it) => it.id === item.id && it.previous);
        const detail = compared ? comparedDetail(item) : item.typed ?? item.detail;
        return { ...item, detail, state: needsKey(item) ? "needsKey" : on.includes(item.id) ? "on" : "off" };
      }) }),
      listedAs, repository, commit, update: !!approved, on,
      changes, previousRepository: previous && previous !== repository ? previous : null,
      removed: removed.map((item) => ({ kind: item.kind, name: item.name })),
      agents: Object.entries(receives).map(([agent, kinds]) =>
        ({ name: agent, receives: items.filter((item) => kinds.includes(item.kind)).map(({ id }) => id) })),
      depends, taken, leftOut,
    };
    const isSame = (it) => it.at === JSON.stringify([scope.kind, scope.key]) && originOf(it.plugin) === originOf(plugin);
    const pending = { token: review.token, at: JSON.stringify([scope.kind, scope.key]), plugin, before: approved?.digest };
    reviews = [...reviews.filter((it) => !isSame(it)), pending].slice(-4);
    return structuredClone(review);
  }
  function approvePackage(scope, token, on) {
    const review = reviews.find((it) => it.token === token && it.at === JSON.stringify([scope.kind, scope.key]));
    if (!review) refuse(expiredReview);
    const { plugin, before } = review;
    const { key, digest, items } = plugin;
    if (!items.length) refuse(plugin.kind === "skill" ? "Esta skill não tem nada que o Braid possa usar." : "Este plugin não tem nada que o Braid possa usar.");
    if (!on.every((id) => items.some((item) => item.id === id))) {
      refuse("Um dos itens escolhidos não está nesta revisão. Confira os itens e tente de novo.");
    }
    const isDefault = scope.kind === "default";
    const known = setupPackages(scope).find((pkg) => pkg.key === key);
    const target = isDefault ? null : customize();
    checkOrigin(scope, plugin);
    if ((known?.digest || undefined) !== before) refuse("O que estava aprovado mudou depois desta revisão. Revise de novo.");
    const packages = target?.packages ?? defaultSet(scope.key).packages;
    // From what is approved now: a key can be given while the person reads.
    packages[key] = structuredClone({ ...plugin, keys: keptKeys(plugin, known) });
    delete target?.choice[key];
    setItems(scope, key, digest, on, true);
    // After an error it is still there.
    reviews = reviews.filter((it) => it !== review);
  }
  function packageUpdates(scope) {
    checkScope(scope);
    const [updates, unchecked] = [[], []];
    const numbers = (version) => /^\d+\.\d+\.\d+$/.test(version ?? "");
    for (const { key, source, entry, digest, version } of setupPackages(scope).filter((pkg) => pkg.entry && pkg.digest)) {
      const isEnabled = readMarket().sources.some((it) => it.id === source && it.enabled);
      const listed = listing(source, entry);
      const now = window.marketplacePlugins[`${source}/${entry}`];
      const reason = !isEnabled ? "A fonte deste plugin está desligada ou foi removida."
        : window.unansweredSources[source] ?? (!listed || (!listed.blocked && !now) ? "A fonte não oferece mais este plugin."
          : listed.blocked ? `A versão atual não é compatível: ${listed.blocked}.` : null);
      if (reason) unchecked.push({ key, reason });
      else if (now.digest !== digest) {
        const isNewer = numbers(now.version) && numbers(version) && now.version.localeCompare(version, "en", { numeric: true }) > 0;
        updates.push({ key, version: isNewer ? now.version : now.commit });
      }
    }
    return { updates, unchecked };
  }
  function agentDelivery() {
    if (!repoPath) refuse("Selecione um repositório.");
    const config = workspace.acpConfig;
    const provider = inferProvider(config);
    // Another provider can have the same program.
    const isDevin = [provider, inferProvider({ ...config, provider: null })].includes("devin");
    const flag = (name) => isDevin && config.args.some((arg) => arg === name || arg.startsWith(name + "="));
    const refused = config.useMockAgent ? "O simulador não recebe estes itens"
      : flag("--cloud") ? "O Devin na nuvem não recebe estes itens"
      : flag("--sandbox") || (isDevin && config.devinSandboxEnv) ? "O Devin em sandbox não recebe estes itens" : null;
    const agent = { devin: "Devin", codex: "Codex" }[provider];
    const formats = { command: "comandos de plugin", agent: "subagentes de plugin", hook: "hooks" };
    const notTaken = (kind) => provider === "custom" ? kind === "mcp" ? null : "O agente Personalizado só recebe MCPs"
      : agent && formats[kind] ? `O ${agent} não recebe ${formats[kind]}` : null;
    const reasons = { off: "Desligado", review: "Precisa de revisão", unsent: "Não conectado a este projeto" };
    const setup = agentSetup({ kind: "project" });
    // A package comes before what the repository has with the same name.
    const on = setupPackages({ kind: "project" }).flatMap((pkg) => pkg.items).filter((it) => ["on", "needsKey"].includes(it.state));
    const taken = (item) => !["skill", "mcp"].includes(item.kind) || !on.some((it) => it.kind === item.kind && it.name.toLowerCase() === item.name.toLowerCase())
      ? null : item.kind === "skill" ? `Já existe uma skill ${item.name} ligada` : `Já existe um MCP ${item.name} ligado`;
    const failed = sessions.has("code") ? window.failedServers : [];
    const damaged = window.projectToolkit.damaged ? "as escolhas do projeto" : lostDefault() && "o padrão do Design System";
    // What stays out can still arrive whole, inside another file that goes.
    const inside = (item) => {
      const other = setup.repository.find((it) => it.state === "included" && item.within.includes(it.id));
      return other ? `O conteúdo já vai com ${other.name}` : null;
    };
    const entries = [
      { id: "braid/mcp:braid@app", kind: "mcp", name: "Braid", from: "Braid", reason: setup.braid ? null : "Desligado" },
      ...(damaged ? [{
        id: "state", kind: "state", name: "Plugins, skills e MCPs", from: "Dados do app",
        reason: `Não foi possível ler ${damaged} nos dados do app. O arquivo está danificado.`,
      }] : []),
      ...(damaged ? [] : setupPackages({ kind: "project" })).flatMap((pkg) => pkg.items.map((item) => ({
        id: `${pkg.key}/${item.id}@${pkg.digest}`, kind: item.kind, name: item.name, from: pkg.name,
        reason: reasons[item.state] ?? refused ?? notTaken(item.kind)
          ?? (item.state === "needsKey" ? lackReason(lacking(item, pkg.keys?.[item.id])[0]) : null)
          ?? (window.withoutNpx && item.detail?.startsWith("npx ") ? "Instale o Node.js em nodejs.org e reconecte o agente." : null)
          ?? (item.remote && provider === "custom" && !sessions.has("code")
            ? "Depende do agente. O Braid só envia um MCP remoto se ele aceitar." : null),
      }))),
      ...setup.repository.map((item) => ({
        id: `repository/${item.id}@${item.hash.slice(0, 12)}`, kind: item.kind, name: item.name, from: "Encontrados no repositório",
        reason: item.blocked ?? (item.state !== "included" && !refused && !notTaken(item.kind) ? inside(item) : null)
          ?? { excluded: "Desligado", review: "Precisa de revisão" }[item.state] ?? taken(item) ?? refused ?? notTaken(item.kind)
          ?? (lacks(item, item.server?.savedKeys) ? lackReason(item.needs) : null),
      })),
      ...(config.useMockAgent || flag("--cloud") || provider === "custom" ? [] : [{
        id: "personal", kind: "personal", name: "Skills, MCPs e instruções deste computador",
        from: agentNameFor(config), reason: "Configuração pessoal",
      }]),
    ].map((entry) => !entry.reason && failed.includes(entry.id.split("@")[0]) ? { ...entry, reason: "Não iniciou nesta sessão" } : entry);
    return {
      agent: config.useMockAgent ? "Simulador" : agentNameFor(config), partial: !config.useMockAgent && provider === "devin",
      sent: entries.filter((entry) => !entry.reason).sort((a, b) => a.id < b.id ? -1 : 1),
      left: entries.filter((entry) => entry.reason),
    };
  }

  window.permissionRequests = [];
  window.permissionResponses = [];
  window.savedConfigs = [];
  window.configOptionRequests = [];
  window.designSystemRequests = [];
  // Imports of each profile that the open project lacks.
  window.missingImports = {};
  window.importChecks = [];
  window.browserRequests = [];
  window.environmentRequests = [];
  window.openedPages = [];
  window.disconnections = [];
  window.browserActions = [];
  window.reportedVisualIssues = [];
  window.fastRefreshRequests = [];
  window.devServerRequests = [];
  window.workbenchPreviewRequests = [];
  window.undoRedoRequests = [];
  const prototypeHistory = { undo: [], redo: [] };
  const tokenHistoryByDoc = new Map();
  const formatMockTokenValue = (valueType, value) => {
    if (valueType === "FLOAT") return `${value}px`;
    if (valueType === "BOOLEAN") return String(Boolean(value));
    return String(value);
  };
  const resolveMockColor = (tokens, docId, mode, formula) => {
    const channels = (id) => {
      const source = tokens.find((item) => item.sourceDocId === docId && item.id === id);
      const hex = source.modeValues[mode] ?? source.value;
      const [r, g, b, a = 255] = hex.slice(1).match(/../g).map((part) => parseInt(part, 16));
      return [r, g, b, a];
    };
    const color = channels(formula.base);
    if (formula.kind === "alpha") color[3] = 255 * formula.percent / 100;
    if (formula.kind === "mix") {
      const other = channels(formula.other);
      color.forEach((channel, i) => { color[i] += (other[i] - channel) * formula.percent / 100; });
    }
    if (color[3] === 255) color.pop();
    return "#" + color.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("").toUpperCase();
  };
  const rebuildMockBundleExports = (bundle) => {
    const cssLines = (bundle.tokens ?? []).map((t) => `  ${t.cssVar}: ${t.value};`);
    bundle.cssVariables = `:root {\n${cssLines.join("\n")}\n}`;
    bundle.tailwindTheme = `@theme {\n${cssLines.join("\n")}\n}`;
    bundle.shadcnCss = `:root {\n${cssLines.join("\n")}\n}\n\n@theme inline {\n${cssLines.join("\n")}\n}`;
  };
  const syncDocHistoryStatus = (docId) => {
    const stack = tokenHistoryByDoc.get(docId) ?? { undo: [], redo: [] };
    workspace.history = {
      ...workspace.history,
      [docId]: {
        canUndo: stack.undo.length > 0,
        canRedo: stack.redo.length > 0,
        undoLabel: stack.undo.at(-1)?.label ?? null,
        redoLabel: stack.redo.at(-1)?.label ?? null,
        undoCount: stack.undo.length,
        redoCount: stack.redo.length,
        dirty: stack.undo.length > 0,
        lastAiNodeIds: [],
      },
    };
    return workspace.history[docId];
  };
  window.chatHistoryRequests = [];
  window.tokenConfigRequests = [];
  window.writtenGeneratedFiles = [];
  const templatePreview = (name) => ({
    frame: { ...blankDocument("/projects").pages[0].children[0], name }, images: {}, pageCount: 1,
  });
  const savedPreviews = new Map();
  let templateSequence = 0;
  window.templateStudio = {
    draft: null, generation: null, prepared: [], discarded: [], responses: [], cancelled: 0,
  };
  const studio = window.templateStudio;
  window.frameFailures = 0;
  window.unexpectedCommands = [];
  window.editorRequests = [];
  window.confirmRequests = [];
  window.confirmAnswer = false;
  window.removedDocuments = [];
  window.openedFiles = [];
  window.windowDestroyed = false;
  /** What the native side does when the person closes the window. */
  window.requestClose = () => listeners.has("tauri://close-requested")
    ? listeners.get("tauri://close-requested")({ event: "tauri://close-requested", id: 0, payload: null })
    : (window.windowDestroyed = true);
  window.emitWorkspaceUpdate = (changes) => {
    const payload = structuredClone({ ...workspace, targetRepoPath: repoPath, ...changes });
    listeners.get("workspace:updated")?.({ payload });
  };
  window.emitCatalogUpdate = (changes) => {
    const { activeDesignSystemId, componentCatalog, detectedShadcn } = workspace;
    const payload = { targetRepoPath: repoPath, activeDesignSystemId, componentCatalog, detectedShadcn, ...changes };
    if (payload.targetRepoPath === repoPath && payload.activeDesignSystemId === activeDesignSystemId) {
      workspace.componentCatalog = payload.componentCatalog;
      workspace.detectedShadcn = payload.detectedShadcn;
    }
    listeners.get("catalog:updated")?.({ payload: structuredClone(payload) });
  };
  window.exportedAssets = [];
  window.inspectedPoints = [];
  window.openedInEditor = [];
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (name) => listeners.delete(name),
  };
  // Keep resolved colors and per-style measures with the open documents, separate from saved copies.
  const appliedThemes = new WeakMap();
  function themeMetrics(input) {
    const name = input.style?.toLowerCase() ?? "vega";
    const metrics = { ...(window.shadcnSample?.styles[name] ?? {
      radiusControl: 8, radiusCard: 12, radiusBadge: 999, spacingControlX: 16,
      spacingControlY: 8, spacingCard: 24, spacingGap: 12, sizeControlSm: 32,
      sizeControlMd: 36, sizeControlLg: 40, fontSans: "Inter",
    }) };
    const current = appliedThemes.get(workspace.documents)?.styles[name];
    if (current) {
      for (const [key, value] of Object.entries(current.metrics)) {
        if (key.startsWith("radius") && input.radiusSource !== "current") continue;
        if (key === "fontSans" && input.edits?.includes("font")) continue;
        metrics[key] = value;
      }
    }
    if (input.saved?.style.toLowerCase() === name) {
      const saved = input.saved.metrics;
      for (const key in saved) {
        if (key.startsWith("radius") && input.radiusSource === "style") continue;
        if (key !== "fontSans") metrics[key] = saved[key];
      }
    }
    if (input.font) metrics.fontSans = input.font;
    if (input.metricOverrides) {
      Object.assign(metrics, input.metricOverrides);
      const { sizeControlSm: sm, sizeControlMd: md, sizeControlLg: lg } = metrics;
      if (!(0 < sm && sm < md && md < lg)) throw new Error("Informe alturas positivas em ordem crescente.");
    }
    if (input.radiusSource === "custom" && name !== "lyra") {
      const px = parseFloat(input.radius) * (input.radius.endsWith("rem") ? 16 : 1);
      metrics.radiusControl = px;
      metrics.radiusCard = px ? px + 2 : 0;
      metrics.radiusBadge = px ? Math.max(2, px - 2) : 0;
    }
    return metrics;
  }
  function themeColors(input, mode) {
    const light = mode === "light";
    const defaults = light
      ? { "--background": "#FFFFFF", "--foreground": "#09090B", "--primary": "#18181B", "--primary-foreground": "#FAFAFA", "--card": "#FFFFFF", "--border": "#E4E4E7" }
      : { "--background": "#09090B", "--foreground": "#FAFAFA", "--primary": "#FAFAFA", "--primary-foreground": "#18181B", "--card": "#18181B", "--border": "#27272A" };
    const colors = {
      "--chart-1": "#2563EB", "--chart-2": "#047857", "--chart-3": "#B45309", "--chart-4": "#9333EA", "--chart-5": "#E11D48",
      "--secondary": light ? "#F4F4F5" : "#27272A", "--secondary-foreground": light ? "#18181B" : "#FAFAFA",
      "--card-foreground": defaults["--foreground"], "--popover": defaults["--card"], "--popover-foreground": defaults["--foreground"],
      "--muted": light ? "#F4F4F5" : "#27272A", "--muted-foreground": light ? "#3F3F46" : "#A1A1AA",
      "--accent": light ? "#F4F4F5" : "#27272A", "--accent-foreground": light ? "#18181B" : "#FAFAFA", "--input": "#71717A",
      "--sidebar": defaults["--background"], "--sidebar-foreground": defaults["--foreground"],
      "--destructive": "#B91C1C", "--destructive-foreground": "#FAFAFA", "--ring": light ? "#52525B" : "#D4D4D8",
      ...(input.baseColor === "gray" ? window.shadcnSample?.[mode + "Tokens"] ?? defaults : defaults),
    };
    if (!input.baseColor || input.baseColor === "custom") {
      Object.assign(colors, appliedThemes.get(workspace.documents)?.[mode + "Tokens"]);
    }
    Object.assign(colors, input.saved?.[mode + "Tokens"]);
    if (input.baseColor === "neutral") Object.assign(colors, light
      ? { "--primary": "#171717", "--card": "#FFFFFF", "--border": "#E5E5E5" }
      : { "--primary-foreground": "#171717", "--background": "#0A0A0A", "--card": "#171717", "--border": "#262626" });
    const pair = {
      green: ["#16A34A", "#FFFFFF", "#22C55E", "#09090B"],
      blue: ["#2563EB", "#FFFFFF", "#3B82F6", "#09090B"],
      violet: ["#7C3AED", "#FFFFFF", "#8B5CF6", "#FAFAFA"],
      rose: ["#E11D48", "#FFFFFF", "#F43F5E", "#FAFAFA"],
      emerald: ["#059669", "#FFFFFF", "#10B981", "#09090B"],
      orange: ["#EA580C", "#FFFFFF", "#F97316", "#09090B"],
      amber: ["#D97706", "#FFFFFF", "#F59E0B", "#09090B"],
      red: ["#DC2626", "#FFFFFF", "#EF4444", "#FAFAFA"],
      yellow: ["#CA8A04", "#09090B", "#EAB308", "#09090B"],
      default: input.baseColor === "gray" ? ["#111827", "#F9FAFB", "#F9FAFB", "#111827"] : null,
    }[input.accentTheme];
    if (pair) {
      colors["--primary"] = colors["--ring"] = pair[light ? 0 : 2];
      colors["--primary-foreground"] = pair[light ? 1 : 3];
    }
    const css = input.css?.match(light ? /:root\s*\{([^}]*)/ : /\.dark\s*\{([^}]*)/)?.[1] ?? "";
    for (const [, key, value] of css.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6,8});/gi)) colors[key] = value;
    return colors;
  }
  function defaultPreset() {
    const values = {
      style: "nova", font: "Inter", radiusSource: "style", baseColor: "neutral", accentTheme: "default",
      radius: null, base: null, iconLibrary: "lucide", sourceVersion: "shadcn@4.24.1",
      lightCss: {}, darkCss: {}, incompatible: [], ignored: ["menuColor (default)", "menuAccent (subtle)", "chartColor (neutral)"],
    };
    return {
      id: "shadcn-default", name: "Padrão do shadcn", source: "shadcn/preset.DEFAULT_PRESET_CONFIG", code: "b0", values,
      metrics: themeMetrics(values), styleTokens: { "--font-sans": "Inter" },
      lightTokens: themeColors(values, "light"), darkTokens: themeColors(values, "dark"),
    };
  }
  function themeGallery() {
    const text = { "--primary-foreground": "#09090B", "--sidebar-primary-foreground": "#09090B" };
    return [["Vega", "green"], ["Nova", "blue"], ["Maia", "violet"], ["Lyra", "default"]].map(([style, accentTheme]) => {
      const input = { style, baseColor: "gray", accentTheme };
      const lightOverrides = style === "Vega" ? text : {};
      const darkOverrides = style === "Maia" ? text : {};
      return {
        ...input, metrics: themeMetrics(input), styleTokens: {}, lightOverrides, darkOverrides,
        lightTokens: { ...themeColors(input, "light"), ...lightOverrides },
        darkTokens: { ...themeColors(input, "dark"), ...darkOverrides },
      };
    });
  }
  // Mock the resolved hex tokens only. The Rust suite covers CSS parsing and formula evaluation.
  function themeContrast(colors, mode) {
    const over = (hex, base) => {
      const channels = hex.slice(1).match(/../g).map((value) => parseInt(value, 16) / 255);
      const alpha = channels[3] ?? 1;
      return base.map((v, i) => v * (1 - alpha) + channels[i] * alpha);
    };
    const luminance = (rgb) => {
      const [r, g, b] = rgb.map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
      return .2126 * r + .7152 * g + .0722 * b + .05;
    };
    const page = over(colors["--background"], [1, 1, 1]);
    const card = over(colors["--card"], page);
    return ["background", "card", "popover", "muted", "primary", "secondary", "accent", "destructive", "sidebar", "input", "ring"]
      .map((key) => {
        const indicator = key === "ring" || key === "input";
        const foreground = key === "background" ? "--foreground" : "--" + key + (indicator ? "" : "-foreground");
        const background = key === "ring" ? "--card" : key === "input" ? "--background" : "--" + key;
        const inside = ["primary", "secondary", "destructive", "sidebar", "input"].includes(key);
        const surface = key === "background" ? page : over(colors[background], inside ? card : page);
        const bg = luminance(surface);
        const contrast = (hex) => {
          const value = luminance(over(hex, surface));
          return Math.max(bg / value, value / bg);
        };
        const minimum = indicator ? 3 : 4.5;
        const ratio = contrast(colors[foreground]);
        const grade = ratio < minimum ? "fail" : indicator ? "pass" : ratio >= 7 ? "AAA" : "AA";
        const color = grade === "fail" && !indicator && ["#09090B", "#FFFFFF"].find((hex) => contrast(hex) >= minimum);
        return { mode, foreground, background, minimum, ratio, grade, suggestion: color ? { color, ratio: contrast(color) } : null };
      });
  }
  function themePreview(input) {
    const metrics = themeMetrics(input);
    if (!input.edits?.includes("font") && window.appliedThemeFont) metrics.fontSans = window.appliedThemeFont;
    const lightTokens = themeColors(input, "light");
    const darkTokens = themeColors(input, "dark");
    const contrastPairs = [...themeContrast(lightTokens, "light"), ...themeContrast(darkTokens, "dark")];
    const library = workspace.documents.find((doc) => doc.role === "design_system");
    // Tarefas names no frame. Its theme reaches the open screens only through a library.
    const developer = input.scope === "library";
    const screen = developer ? workspace.documents.find((doc) => doc.role === "screen") : null;
    const target = developer ? { docId: screen?.id, frameId: screen?.pages[0].children[0].id } : input;
    const edits = (input.edits ?? []).filter((key) => !["iconLibrary", "siteMode", "metricOverrides"].includes(key));
    const resolved = { ...input, font: metrics.fontSans, radius: metrics.radiusControl + "px", replace: "Substituir tema", saved: input.saved?.style };
    const reachable = developer && !library ? [] : edits.filter((token) => !developer || screen || !["style", "activeColorMode"].includes(token));
    const changes = reachable.map((token) => {
      const isMode = token === "style" || token === "activeColorMode";
      const docId = isMode ? target.docId : library?.id ?? input.docId;
      return {
        docId, docName: workspace.documents.find((d) => d.id === docId)?.name,
        collectionId: "10:2", modeId: "10:21", variableId: isMode ? null : token,
        frameId: isMode ? target.frameId : null, frameName: isMode ? "Login" : null,
        mode: "Style", token, before: null, after: String(resolved[token]), conversion: null, derived: false,
      };
    });
    // Without a library the profile keeps every choice. The style goes to the code when it can.
    const kept = { docId: "", docName: "", collectionId: "", modeId: "", variableId: null };
    const profileChanges = !developer || library ? [] : edits.filter((token) => token !== "style" || !input.syncToCode)
      .map((token) => ({
        ...kept, frameId: null, frameName: null, mode: "Atual", token: token === "style" ? "Estilo" : token,
        before: null, after: String(resolved[token]), conversion: null, derived: false,
      }));
    const initial = themeMetrics({ style: input.style });
    for (const [key, value] of Object.entries(input.metricOverrides ?? {})) {
      if (value === initial[key]) continue;
      const token = "--" + key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
      (developer && !library ? profileChanges : changes).push({
        ...(developer && !library ? kept : {
          docId: library?.id ?? input.docId, docName: library?.name, collectionId: "10:2", modeId: "10:21", variableId: token,
        }),
        frameId: null, frameName: null, mode: input.style, token,
        before: initial[key] + "px", after: value + "px", conversion: null, derived: false,
      });
    }
    const files = [];
    const file = (path, change) => files.push({ path, kind: "update", changes: [change] });
    if (edits.some((edit) => !["style", "activeColorMode"].includes(edit))) {
      file(".braid/design-systems.json", "Salvar os perfis e as referências do tema");
      file("src/styles/theme.css", "Substituir a folha de variáveis dos modos Claro e Escuro.");
    }
    if (input.edits?.some((edit) => ["style", "iconLibrary"].includes(edit))) {
      file("components.json", "Atualizar a configuração para novas adições");
    }
    if (input.siteMode === "light") file("index.html", "Modo inicial do site → Claro");
    const codeReview = !input.syncToCode ? null : window.ambiguousThemeTarget
      ? { compatible: false, warnings: ["Não foi possível confirmar a importação de src/styles/theme.css pelo app."], files: [] }
      : { compatible: true, warnings: [], files };
    const shadow = input.shadow ?? appliedThemes.get(workspace.documents)?.styles[input.style]?.shadow ?? null;
    const styleTokens = { "--font-sans": metrics.fontSans };
    if (shadow != null) {
      for (const [size, factor] of [["sm", 1], ["md", 2], ["lg", 4]]) {
        const y = shadow * factor;
        styleTokens["--shadow-" + size] = y ? `0 ${y}px ${3 * y}px rgb(0 0 0 / 18%)` : "none";
      }
    }
    const preview = {
      codeReview,
      style: input.style ? input.style[0].toUpperCase() + input.style.slice(1) : "Vega",
      iconLibrary: input?.iconLibrary ?? "lucide",
      base: input?.base ?? "radix",
      shadow,
      metrics, radius: metrics.radiusControl / 16 + "rem",
      lightTokens, darkTokens, contrastPairs,
      styleTokens,
      changes, reviewId: "review-" + JSON.stringify([input, codeReview]), warnings: [],
      profileChanges,
      requiresReview: input.syncToCode || edits.includes("replace") || changes.some((c) => c.docId !== input.docId),
      affectedFrames: changes.filter((c) => c.frameId),
      contrastWarnings: contrastPairs.filter((pair) => pair.grade === "fail")
        .map((pair) => `${pair.mode} · ${pair.foreground} sobre ${pair.background}`),
      baseMismatchWarning: input?.base === "base" && workspace.detectedShadcn?.base === "radix"
        ? "O projeto usa Radix UI (`radix-ui`), mas o preset selecionado usa Base UI (`base`)."
        : null,
      ignoredTokens: [],
    };
    const block = (selector, values) => `${selector} {\n${Object.entries(values).map(([key, value]) => `  ${key}: ${value};`).join("\n")}\n}\n`;
    return {
      ...preview,
      lightCss: preview.lightTokens, darkCss: preview.darkTokens,
      cssDeclarations: block(":root", { "--radius": preview.radius, ...preview.styleTokens, ...preview.lightTokens })
        + "\n" + block(".dark", preview.darkTokens),
    };
  }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback: (callback) => callback,
    async invoke(command, args) {
      const { mode, relativePath } = args;
      switch (command) {
        case "plugin:event|listen":
          listeners.set(args.event, args.handler);
          return listeners.size;
        case "plugin:app|set_app_theme":
        case "plugin:event|unlisten": return;
        case "plugin:opener|open_url":
          window.openedPages.push(args.url);
          return;
        case "plugin:dialog|open": return window.dialogPath ?? path;
        case "plugin:dialog|save": return window.savePath === undefined ? `${path}/saida` : window.savePath;
        case "save_fig_file": {
          const documents = window.prototypeDocument ? [window.prototypeDocument] : workspace.documents;
          const doc = documents.find((item) => item.id === args.docId);
          if (!doc || !args.path) throw new Error("Missing document or destination");
          const snapshot = () => structuredClone({ ...workspace, documents, targetRepoPath: repoPath });
          const { changed = [], locked = [] } = window.diskFiles ?? {};
          // As in the app, only the file of the document is compared, and nothing is written.
          if (doc.filePath === args.path && changed.includes(args.path) && !args.replaceChanged) {
            return { result: null, workspace: snapshot(), warning: null };
          }
          if (locked.includes(args.path)) throw new Error("I/O error: Permission denied (os error 13)");
          (window.savedFiles ??= []).push({ docId: args.docId, path: args.path });
          if (window.diskFiles) window.diskFiles.changed = changed.filter((file) => file !== args.path);
          doc.filePath = args.path;
          workspace.history[doc.id] = { ...workspace.history[doc.id], dirty: false };
          return {
            result: { path: args.path, bytesWritten: 1024, roundtripPreserved: false },
            workspace: snapshot(),
            warning: window.saveBaselineWarning ?? null,
          };
        }
        case "list_swap_options": return [];
        case "export_asset_file":
          window.exportedAssets.push(args);
          return { path: args.path, format: args.format, bytesWritten: args.payload.length };
        // `window.restoredTask`: the page was read again with this task open.
        case "get_workspace_state":
          if (!projectOpen && window.restoredTask) {
            projectOpen = true;
            enterTask(taskOf(window.restoredTask));
          }
          return { ...workspace, detectedAgents: currentDetectedAgents(), targetRepoPath: projectOpen ? repoPath : null };
        case "start_project": {
          const { kind, path: folder, parent, name, profileId } = args.request;
          const creating = kind === "create";
          (window.projectRequests ??= []).push(structuredClone(args.request));
          if (creating) {
            args.onStep.onmessage(window.creationStep ?? "reading");
            await window.creationGate;
          }
          repoPath = creating ? `${parent}/${name}` : folder;
          projectOpen = true;
          reviews = [];
          workspace.task = null;
          Object.assign(workspace, { documents: [], history: {} }, creating
            ? { documents: args.request.source.mode === "code" ? codeDocuments(repoPath, profileId) : [blankDocument(repoPath)],
              activeDesignSystemId: profileId } : window.projectDocuments);
          if (creating) (window.devServerPlans ??= {})[repoPath] ??= createdPlan(repoPath);
          openRepository(repoPath);
          if (creating) {
            const { profile, key } = systems();
            // Nothing of the project that was open goes to it.
            window.toolkitDefaults[key] = defaultSet(key);
            window.projectToolkit = { ...emptyToolkit(), connected: [[profile, key]], braid: defaultSet(key).braid };
          }
          return structuredClone({ ...workspace, detectedAgents: currentDetectedAgents(), targetRepoPath: repoPath });
        }
        case "project_git":
          return window.projectGit ?? { status: "ready", branch: "main", identity: { name: "Ada", email: "ada@example.com" } };
        // As in the app: the name and the e-mail are only asked for what Git does not have.
        case "init_project_git": {
          if (!args.confirmed) break;
          const git = window.projectGit;
          if (git?.status === "missing" && git.files?.every((file) => git.lacksIgnore && file === ".gitignore")) {
            throw "Invalid input: Não há arquivos para o primeiro commit. A pasta está vazia ou só tem arquivos que ficam fora do Git.";
          }
          const identity = window.projectGit?.identity ?? { name: args.name?.trim(), email: args.email?.trim() };
          if (!identity.name || !identity.email?.includes("@")) {
            throw "Invalid input: Informe o nome e o e-mail dos commits: uma linha cada, sem “<” ou “>”, com até 200 caracteres, e o e-mail com “@”.";
          }
          window.gitInit = identity;
          window.projectGit = { status: "ready", branch: "main", identity };
          return window.projectGit;
        }
        case "code_experiment_status": {
          const reviewFailure = args.review && window.experimentReviewError
            ? { reason: window.experimentReviewError, discardToken: "discard-only" } : null;
          if (workspace.task) return { active: false, resume: false, files: [], revision: null, reviewFailure: null };
          return { active: !!window.experiment, resume: !!window.resumeExperiment,
            files: args.review && !reviewFailure ? window.experimentFiles ?? [] : [],
            revision: args.review && !reviewFailure ? "reviewed" : null, reviewFailure };
        }
        case "switch_code_experiment": {
          if (workspace.task) throw "Há uma tarefa aberta. Volte para a Conversa livre antes de fazer isso.";
          const recovery = args.action === "discardWithoutReview";
          if (!args.confirmed || (args.action !== "start" && (recovery !== !!window.experimentReviewError
            || args.revision !== (recovery ? "discard-only" : "reviewed")))) break;
          if (args.action === "start") {
            if (!window.resumeExperiment) throw "Invalid input: Este projeto não tem um experimento. Para testar uma mudança à parte, crie uma tarefa.";
            if (window.experimentReviewError) throw window.experimentReviewError;
          }
          if (args.fromOrigin) {
            if (!window.resumeExperiment || !["discard", "discardWithoutReview"].includes(args.action)) break;
            (window.experimentActions ??= []).push(args.action);
            window.resumeExperiment = false;
            return { workspace: structuredClone({ ...workspace, targetRepoPath: repoPath }), warning: null };
          }
          if (args.action !== "start" && !window.experiment) break;
          (window.experimentActions ??= []).push(args.action);
          window.resumeExperiment = false;
          window.experiment = args.action === "start";
          repoPath = window.experiment ? "/experiments/checkout" : path;
          reviews = [];
          sessions.clear();
          browser = undefined;
          openRepository(repoPath);
          return { workspace: structuredClone({ ...workspace, targetRepoPath: repoPath }), warning: null };
        }
        case "restore_code_checkpoint":
          if (!args.confirmed || args.id !== window.checkpoint?.id) break;
          window.restoredCheckpoint = args.id;
          return;
        case "preview_fig_file":
          if (window.figPreviewError) throw window.figPreviewError;
          return window.figPreview ?? { bytes: 1_500_000, images: 0, thumbnail: null };
        case "plan_design_start":
          (window.designStartRequests ??= []).push({ command, ...structuredClone(args) });
          if (window.designPlanError) throw window.designPlanError;
          return window.designPlan ?? null;
        case "apply_design_start": {
          (window.designStartRequests ??= []).push({ command, ...structuredClone(args) });
          if (window.designStartError) throw window.designStartError;
          const wanted = new Set(args.screens.map(({ nodeId }) => nodeId));
          return {
            workspace: structuredClone({ ...workspace, detectedAgents: currentDetectedAgents(), targetRepoPath: repoPath }),
            screens: window.designPlan.screens.filter(({ nodeId }) => wanted.has(nodeId)),
          };
        }
        case "github_account":
          return { kind: "missing" };
        case "github_connection":
        case "disconnect_github":
          return null;
        case "github_connect_offer":
          return { remotes: [], name: "projeto", branch: "main", commits: 1, withheldInHistory: [], revision: "1" };
        case "github_repository":
        case "connect_github":
          throw "Não encontrei o GitHub CLI. Instale-o por https://cli.github.com e tente de novo.";
        // The copy of an experiment has no tasks.
        case "list_tasks":
          return window.experiment ? [] : structuredClone((window.tasks ??= []).filter((task) => task.project === projectOfTasks()));
        case "save_task": {
          if (window.experiment) throw "Invalid input: Há um experimento aberto. Aplique ou descarte o experimento antes de usar as tarefas.";
          const { id, title, description, context } = args;
          // As `validate` of `task/mod.rs`.
          if (!title.trim() || [...title].length > 120 || /\p{Cc}/u.test(title)) {
            throw "Invalid input: O título precisa de 1 a 120 caracteres, em uma só linha.";
          }
          if ([...description].length > 20_000) throw "Invalid input: A descrição passa de 20.000 caracteres.";
          if (context.length > 20) throw "Invalid input: A tarefa aceita até 20 itens de contexto.";
          const now = new Date().toISOString();
          let task = id && taskOf(id);
          if (!task) {
            task = { id: crypto.randomUUID(), project: projectOfTasks(), state: "draft", base: null, branch: null,
              copy: null, carried: null, localFiles: {}, requests: [], result: null, tip: null, files: [], createdAt: now };
            (window.tasks ??= []).unshift(task);
          }
          Object.assign(task, { title, description, context: structuredClone(context), updatedAt: now });
          if (workspace.task?.id === task.id) workspace.task.title = title;
          return structuredClone(task);
        }
        case "open_task_window": {
          const task = taskOf(args.id);
          if (task.state !== "active" || workspace.task?.id === args.id || task.inOtherWindow) {
            throw "Invalid input: Esta cópia está em uso em outra janela do Braid.";
          }
          (window.taskWindowRequests ??= []).push(args.id);
          task.inOtherWindow = true;
          return;
        }
        case "task_start_offer": {
          taskOf(args.id);
          const git = window.projectGit;
          if (git && (git.status !== "ready" || !git.identity)) throw "Invalid input: O projeto ainda não tem um commit.";
          window.offerRequests = (window.offerRequests ?? 0) + 1;
          return structuredClone(offerNow());
        }
        // `window.openTaskError` stops the opening after the backend saw that the files on disk changed.
        // `window.startTaskError` stops a start before the copy, and `window.startOpenError` after it.
        case "start_task":
        case "open_task": {
          if (command === "open_task") (window.openTaskRequests ??= []).push(args.id);
          if (command === "open_task" && window.openTaskError) {
            workspace.history = Object.fromEntries(workspace.documents.map((doc) => [doc.id, { dirty: true }]));
            throw window.openTaskError;
          }
          const task = args.id === null ? null : taskOf(args.id);
          if (task?.id !== workspace.task?.id) checkCopy();
          if (command === "start_task") {
            const dirty = !workspace.task && workspace.documents.find((doc) =>
              doc.filePath?.startsWith(`${repoPath}/`) && workspace.history[doc.id]?.dirty);
            if (dirty) throw `Invalid input: Salve “${dirty.name}” antes: as alterações que não estão no arquivo ficariam de fora.`;
            if (window.startTaskError) throw window.startTaskError;
            if (task.state !== "draft") throw "Invalid input: Esta tarefa já começou.";
            const offer = offerNow();
            const { carry, localFiles, revision } = args.choice;
            if (revision !== offer.revision) {
              throw "Invalid input: A pasta do projeto mudou depois que você conferiu. Revise e comece de novo.";
            }
            const unknown = localFiles.find((name) => !offer.localFiles.includes(name));
            if (unknown) throw `Invalid input: “${unknown}” não está entre os arquivos oferecidos.`;
            (window.startChoices ??= []).push({ carry, localFiles, revision });
            const branch = `braid/tarefa-${task.id.slice(0, 8)}`;
            Object.assign(task, { state: "active", branch, copy: `/tasks/${task.id}/${task.project.split("/").pop()}`,
              base: { branch: offer.base, commit: "0".repeat(40) } });
            if (window.startOpenError) throw window.startOpenError;
          } else if (task && task.state !== "active") {
            throw "Só uma tarefa em andamento pode ser aberta.";
          }
          const restored = command === "open_task" && !!window.deletedCopies?.includes(args.id);
          if (restored) {
            // `window.branchGone`: there is nothing to make the copy from.
            if (window.branchGone) {
              throw `Invalid input: A branch “${task.branch}” desta tarefa não existe mais no repositório. Sem ela, não há como recriar a cópia.`;
            }
            window.deletedCopies = window.deletedCopies.filter((id) => id !== args.id);
          }
          enterTask(task, restored);
          return {
            workspace: structuredClone({ ...workspace, detectedAgents: currentDetectedAgents(), targetRepoPath: repoPath }),
            warning: restored ? "A cópia desta tarefa tinha sido apagada e foi recriada a partir da branch. O que não estava em um commit se perdeu."
              : (command === "open_task" ? window.openTaskWarning : window.startTaskWarning) || null,
          };
        }
        // `window.updateTaskError` stops an update before anything changes, and `window.taskConflictsError` the reading.
        // `window.figsChanged` is for a change that reaches the `.fig` files that are open, and `window.figOnDisk` for
        // what was written since the update in the one that is compared. `window.otherMerge`: the merge in progress was
        // not started by an update.
        case "update_task":
        case "task_conflicts":
        case "resolve_task_conflict":
        case "task_fig_versions":
        case "cancel_task_update":
        case "go_back_in_task": {
          if (!workspace.task) throw "Invalid input: Abra uma tarefa antes.";
          const { id } = workspace.task;
          const snapshot = () => structuredClone({ ...workspace, detectedAgents: currentDetectedAgents(), targetRepoPath: repoPath });
          const update = updates()[id];
          const checkMerge = () => {
            if (window.otherMerge) throw "Invalid input: O merge em andamento na cópia não é da atualização desta tarefa, porque não vem da branch “main”. Termine ou cancele esse merge no terminal.";
          };
          if (command === "task_conflicts") {
            await window.conflictsGate;
            checkCopy();
            checkMerge();
            if (window.taskConflictsError) throw window.taskConflictsError;
            return updates()[id] ? structuredClone(updates()[id].left) : null;
          }
          const conflict = update?.left.find((item) => item.path === args.path);
          if (command === "task_fig_versions") {
            (window.figRequests ??= []).push(args.path);
            checkMerge();
            if (window.figVersionsError) throw window.figVersionsError;
            if (conflict?.kind !== "fig") throw "Invalid input: Este arquivo .fig não está em conflito.";
            // As `fig_versions` of `task/finish.rs`: the version of the task is the one on disk, and not the one of its commit.
            return structuredClone({ taskSize: 120_000, baseSize: 98_000, ...window.figVersions, ...window.figOnDisk });
          }
          if (devServer.status === "installing") throw "Aguarde a instalação das dependências para enviar o pedido.";
          checkCopy();
          for (const doc of workspace.documents) {
            if (doc.filePath?.startsWith(`${repoPath}/`) && workspace.history[doc.id]) workspace.history[doc.id].dirty = false;
          }
          checkMerge();
          if (window.figsChanged) readFigs(repoPath);
          const edited = (path) => !!window.editedFiles?.includes(path);
          if (command === "update_task") {
            if (window.updateTaskError) throw window.updateTaskError;
            if (!update && !bringBase(id)) return { conflicts: [], brought: false, workspace: snapshot(), warning: null };
            const conflicts = settleUpdate(id);
            return { conflicts, brought: !conflicts.length, workspace: snapshot(), warning: window.updateWarning ?? null };
          }
          if (command === "cancel_task_update") {
            if (!update) throw "Invalid input: Não há uma atualização em andamento.";
            const lost = [...new Set([...window.editedFiles ?? [], ...window.solvedFiles ?? []])];
            (window.cancels ??= []).push(args.discard);
            if (lost.some((path) => !args.discard.includes(path))) return { lost, workspace: snapshot(), warning: null };
            delete updates()[id];
            // The base still has it.
            window.updateConflicts = update.found;
            if (window.cancelError) throw window.cancelError;
            return { lost: [], workspace: snapshot(), warning: null };
          }
          if (command === "go_back_in_task") {
            if (update) throw "Invalid input: Há uma atualização em andamento. Termine ou cancele a atualização antes de voltar um pedido.";
            const { requests } = taskOf(id);
            const from = requests.findIndex((request) => request.id === args.request);
            if (from < 0) throw "Invalid input: Este pedido não é desta tarefa.";
            if (requests[from].undone) throw "Invalid input: Este pedido já saiu da tarefa.";
            if (window.goBackError) throw window.goBackError;
            for (const request of requests.slice(from)) request.undone = true;
            (window.goneBack ??= []).push(args.request);
            // The files went back, and the documents could not be read again.
            if (window.goBackReadError) throw window.goBackReadError;
            return { workspace: snapshot(), warning: window.goBackWarning ?? null };
          }
          const { path, side, discard } = args;
          if (!conflict && !(update && side === "edited")) throw "Invalid input: Este arquivo não está em conflito.";
          if (side === "edited") {
            if (conflict?.kind === "text" && !window.solvedFiles?.includes(path)) {
              throw `Invalid input: “${path}” ainda tem marcas de conflito. Apague as marcas antes de continuar.`;
            }
          } else {
            const has = side === "task" ? conflict.inTask : conflict.inBase;
            const isText = conflict.kind === "text";
            // For what is not text, the version of the task is the one on disk, with what was edited in it.
            const loses = isText && !has || edited(path) && !(side === "task" && !isText && has);
            if (loses && !discard.includes(path)) return { conflicts: structuredClone(update.left), lost: [path], workspace: snapshot(), warning: null };
          }
          update.left = update.left.filter((item) => item !== conflict);
          (window.resolvedConflicts ??= []).push({ path, side, discard });
          return { conflicts: settleUpdate(id), lost: [], workspace: snapshot(), warning: window.updateWarning ?? null };
        }
        // A spec gives parts of the review in `window.taskReview`, and makes the removal of the copy
        // stop with `window.endTaskWarning`. `window.updateConflicts` also stops a conclusion, after
        // the base came in.
        case "review_task":
        case "conclude_task":
        case "discard_task": {
          const task = taskOf(args.id);
          const open = workspace.task?.id === task.id;
          const conclude = command === "conclude_task";
          const saveCopy = () => {
            if (open) checkCopy();
            for (const doc of open ? workspace.documents : []) {
              if (doc.filePath?.startsWith(`${repoPath}/`) && workspace.history[doc.id]) workspace.history[doc.id].dirty = false;
            }
          };
          const { leftovers = [], generated = [], revision = "reviewed", ...compared } = window.taskReview ?? {};
          const review = { files: [], pending: [], withheld: [], diff: "", diffCut: false, baseAdvanced: false, blocker: null, ofBraid: [],
            // The rest of a finished task is in the project already.
            ...(task.state === "done" ? {} : compared), leftovers, generated, revision };
          if (command === "review_task") {
            if (!task.copy) throw "Invalid input: Esta tarefa não tem uma cópia.";
            saveCopy();
            return structuredClone(review);
          }
          if (devServer.status === "installing") throw "Aguarde a instalação das dependências para enviar o pedido.";
          const old = "Invalid input: Nada foi feito: a tarefa ou a pasta do projeto mudou depois que você conferiu. Confira de novo.";
          if (task.copy && args.keep?.some((path) => !leftovers.some((left) => left.path === path))) throw old;
          const unsaved = conclude && workspace.documents.find((doc) =>
            doc.filePath?.startsWith(`${task.project}/`) && workspace.history[doc.id]?.dirty);
          if (unsaved) throw `Invalid input: Salve “${unsaved.name}” antes: as alterações que não estão no arquivo ficariam de fora.`;
          if (!conclude && args.revision === null && task.state !== "draft") {
            throw "Invalid input: Confira o que será perdido antes de descartar a tarefa.";
          }
          saveCopy();
          const over = conclude ? "done" : "discarded";
          if (task.state !== "active" && task.state !== over && (conclude || task.state !== "draft")) {
            throw `Invalid input: Só uma tarefa em andamento pode ser ${conclude ? "concluída" : "descartada"}.`;
          }
          if (task.copy && args.revision !== revision) throw old;
          if (conclude && task.state === "active") {
            if (updates()[task.id]) {
              throw "Invalid input: Há uma atualização em andamento. Resolva os conflitos ou cancele a atualização antes de concluir.";
            }
            if (review.blocker) throw "Invalid input: A pasta do projeto não pode receber a tarefa agora.";
            if (review.baseAdvanced && bringBase(task.id)) {
              const left = settleUpdate(task.id);
              if (left.length) throw `Invalid input: “${task.base.branch}” mudou, e estes arquivos ficaram em conflito com a tarefa: ${
                left.map(({ path }) => path).join(", ")}. Resolva os conflitos e conclua de novo.`;
            }
            Object.assign(task, { result: "1".repeat(40), files: review.files });
          }
          (window.endedTasks ??= []).push({ command, ...structuredClone(args) });
          delete updates()[task.id];
          task.state = over;
          // `window.stuckInTask`: the task ended, and the folder of the project did not open.
          if (open && !window.stuckInTask) enterTask(null);
          if (!window.endTaskWarning) task.copy = null;
          return {
            workspace: structuredClone({ ...workspace, detectedAgents: currentDetectedAgents(), targetRepoPath: repoPath }),
            warning: window.endTaskWarning ?? null,
          };
        }
        case "set_target_repository":
          if (workspace.task) throw "Há uma tarefa aberta. Volte para a Conversa livre antes de fazer isso.";
          repoPath = args.repoPath;
          reviews = [];
          openRepository(repoPath);
          return { ...workspace, detectedAgents: currentDetectedAgents(), targetRepoPath: repoPath };
        case "plugin:dialog|message": {
          window.confirmRequests.push({ title: args.title, message: args.message });
          return args.buttons.OkCancelCustom[window.confirmAnswer ? 0 : 1];
        }
        case "plugin:window|is_fullscreen": return window.windowFullscreen ?? false;
        case "plugin:window|set_fullscreen":
          window.windowFullscreen = args.value;
          return;
        case "plugin:window|destroy":
          window.windowDestroyed = true;
          return;
        case "upsert_code_connect": {
          const { entries } = workspace.codeConnect;
          const saved = { ...structuredClone(args.entry), id: args.entry.id || `entry-${entries.length + 1}` };
          const index = entries.findIndex((entry) => entry.id === saved.id);
          entries.splice(index < 0 ? entries.length : index, index < 0 ? 0 : 1, saved);
          return [{ ...structuredClone(workspace), targetRepoPath: repoPath }, saved];
        }
        case "remove_fig_document":
          window.removedDocuments.push(args.docId);
          workspace.documents = workspace.documents.filter((doc) => doc.id !== args.docId);
          return { ...workspace, targetRepoPath: repoPath };
        case "instantiate_component": {
          (window.instantiateComponentRequests ??= []).push(args);
          const targetDoc = workspace.documents.find((d) => d.id === args.targetDocId);
          const find = (nodes, id) =>
            nodes.reduce((hit, n) => hit ?? (n.id === id ? n : find(n.children ?? [], id)), null);
          const parent = targetDoc ? find(targetDoc.pages ?? [], args.parentId) : null;
          const setInfo = (workspace.componentSets ?? []).find(
            (cs) =>
              cs.docId === args.symbolDocId &&
              (cs.setId === args.symbolNodeId ||
                cs.variants.some((v) => v.symbolId === args.symbolNodeId))
          );
          const variant =
            setInfo?.variants.find((v) => v.symbolId === args.symbolNodeId) ??
            setInfo?.variants[0];
          if (parent && setInfo && variant) {
            const newId = `inst:${(parent.children ?? []).length + 1}`;
            const defaults = Object.fromEntries(
              (setInfo.propDefs ?? [])
                .filter((d) => d.propType !== "VARIANT")
                .map((d) => [d.name, d.defaultValue])
            );
            parent.children.push({
              id: newId,
              docId: targetDoc.id,
              name: setInfo.setName,
              nodeType: "INSTANCE",
              visible: true,
              opacity: 1,
              x: args.x ?? 48,
              y: args.y ?? 48,
              width: 120,
              height: 36,
              cornerRadius: 8,
              cornerRadii: null,
              fills: [{ paintType: "SOLID", visible: true, opacity: 1, color: { r: 0.98, g: 0.98, b: 0.98, a: 1 }, imageHash: null, boundVariable: "color/primary" }],
              strokes: [],
              strokeWeight: 0,
              effects: [],
              autoLayout: null,
              text: null,
              componentKey: variant.componentKey,
              isComponentSet: false,
              instanceRef: {
                symbolId: variant.symbolId,
                componentKey: variant.componentKey,
                componentName: setInfo.setName,
                resolution: "cross_file_ds",
                sourceDocId: setInfo.docId,
                overrides: {},
                componentPropValues: defaults,
              },
              boundVariables: { fill: "color/primary" },
              variantProperties: { ...variant.properties },
              children: [],
            });
          }
          return structuredClone({ ...workspace, targetRepoPath: repoPath });
        }
        case "switch_variant": {
          (window.switchVariantRequests ??= []).push(args);
          const doc = workspace.documents.find((d) => d.id === args.docId);
          const visit = (node) => {
            if (node.id === args.nodeId) {
              node.variantProperties = { ...(node.variantProperties ?? {}), ...args.variantProps };
              return true;
            }
            return (node.children ?? []).some(visit);
          };
          for (const page of doc?.pages ?? []) visit(page);
          return structuredClone({ ...workspace, targetRepoPath: repoPath });
        }
        case "apply_collection_mode": {
          (window.collectionModeRequests ??= []).push(args);
          const visit = (node) => {
            if (node.id === args.nodeId) {
              node.activeModes = { ...(node.activeModes ?? {}), [args.collectionId]: args.modeId };
              node.activeModeId = args.modeId;
              return true;
            }
            return (node.children ?? []).some(visit);
          };
          const doc = workspace.documents.find((d) => d.id === args.docId);
          for (const page of doc?.pages ?? []) visit(page);
          return structuredClone({ ...workspace, targetRepoPath: repoPath });
        }
        case "set_instance_property": {
          (window.instancePropertyRequests ??= []).push(args);
          const visit = (node) => {
            if (node.id === args.nodeId) {
              if (node.instanceRef) {
                node.instanceRef.componentPropValues = {
                  ...(node.instanceRef.componentPropValues ?? {}),
                  [args.propName]: args.value,
                };
              }
              return true;
            }
            return (node.children ?? []).some(visit);
          };
          const doc = workspace.documents.find((d) => d.id === args.docId);
          for (const page of doc?.pages ?? []) visit(page);
          return structuredClone({ ...workspace, targetRepoPath: repoPath });
        }
        case "attach_shadcn_library": {
          (window.attachShadcnLibraryCalls ??= []).push(repoPath);
          if (window.attachShadcnLibraryError) throw new Error(window.attachShadcnLibraryError);
          if (window.attachedShadcnLibrary) Object.assign(workspace, window.attachedShadcnLibrary);
          return structuredClone({
            theme: "project", skipped: [], ...window.attachedShadcnTheme, workspace: { ...workspace, targetRepoPath: repoPath },
          });
        }
        case "prepare_registry_preview": {
          (window.previewCalls ??= []).push({ command, ...args });
          if (window.previewError) throw new Error(window.previewError);
          const library = libraries.get(JSON.stringify([repoPath, workspace.activeDesignSystemId]));
          const item = library?.sources.flatMap(source => source.items).find(entry => entry.id === args.item);
          if (item) item.parts = ["Badge", "BadgeIcon"];
          const root = { id: "badge", name: "Badge", importPath: "@/components/ui/badge",
            filePath: "src/components/ui/badge.tsx", exportType: "named", description: null, props: [], sourcePreview: "" };
          const key = JSON.stringify([root.filePath, root.name, root.exportType]);
          return { id: args.id, revision: "fixture", dependencies: ["react"], base: workspace.detectedShadcn.base,
            choices: [{ key, root, parts: [], visible: true, reason: "" }], themeMode: "registry", ...window.previewOffer };
        }
        case "start_registry_preview":
          window.previewCalls.push({ command, ...args });
          if (window.previewStartError) throw new Error(window.previewStartError);
          return { sessionId: crypto.randomUUID(), revision: args.revision };
        case "update_registry_preview":
        case "stop_registry_preview":
          (window.previewCalls ??= []).push({ command, ...args });
          return;
        case "library_example":
          return window.exampleCache?.[args.item] ?? null;
        case "decide_library_examples": {
          const pending = window.captureDecision;
          if (!pending || pending.id !== args.id || pending.revision !== args.revision) throw new Error("Lote expirado.");
          (window.scriptDecisions ??= []).push([pending.source, args.allow]);
          window.captureDecision = null;
          pending.resolve(args.allow);
          return;
        }
        case "capture_library_examples": {
          const { source, items, onReady } = args;
          (window.exampleRequests ??= []).push({ source, items });
          for (const item of items) {
            if (!window.exampleFixtures?.[item]) continue;
            (window.exampleCache ??= {})[item] = window.exampleFixtures[item];
            onReady.onmessage(item);
          }
          const missing = items.filter(item => window.scriptExamples?.[item] && !window.exampleCache?.[item]);
          if (missing.length) {
            const revision = crypto.randomUUID();
            const approved = await new Promise(resolve => {
              window.captureDecision = { source, id: args.id, revision, resolve };
              args.onOffer.onmessage({ revision, items: missing, components: missing.filter(id => window.componentExamples?.includes(id)) });
            });
            if (approved) for (const item of missing) {
              (window.exampleCache ??= {})[item] = window.scriptExamples[item];
              onReady.onmessage(item);
            }
          }
          return;
        }
        case "stop_library_examples":
          if (window.captureDecision?.id === args.id) {
            window.captureDecision.resolve(false);
            window.captureDecision = null;
          }
          window.stoppedExamples = true;
          return;
        case "library_state":
        case "save_library_source":
        case "set_library_choice": {
          const context = JSON.stringify([repoPath, workspace.activeDesignSystemId]);
          if (!libraries.has(context)) libraries.set(context, { scope: crypto.randomUUID(), choices: {}, installs: {}, sources: [] });
          const library = libraries.get(context);
          const config = workspace.detectedShadcn;
          const active = config ? ["@shadcn", ...config.registries] : [];
          library.configRevision = config ? JSON.stringify(config) : "";
          library.sources = library.sources.filter(s => active.includes(s.source));
          if (command === "save_library_source") {
            const { scope, configRevision, source, items } = args;
            if (scope !== library.scope || configRevision !== library.configRevision || !active.includes(source))
              throw new Error("O projeto ou a configuração mudou.");
            const old = library.sources.find(s => s.source === source);
            library.sources = library.sources.filter(s => s.source !== source);
            library.sources.push({ source, items: items ?? old?.items ?? [], stale: items === null,
              updatedAt: items === null ? old?.updatedAt ?? 0 : Date.now() });
          }
          if (command === "set_library_choice") {
            const { scope, key, choice } = args;
            const current = workspace.componentCatalog.localComponents.some(c => c.id.startsWith("repo-")
              && JSON.stringify([c.filePath, c.name, c.exportType]) === key);
            if (library.scope !== scope || !current) throw new Error("O componente ou o projeto mudou.");
            if (choice === null) delete library.choices[key];
            else library.choices[key] = choice;
          }
          return structuredClone(library);
        }
        case "list_saved_shadcn_themes":
        case "update_saved_shadcn_themes": {
          if (!savedCatalogs.has(repoPath)) savedCatalogs.set(repoPath, {
            version: 1, temporary: !repoPath, revision: crypto.randomUUID(), themes: [], favorites: [],
          });
          const catalog = savedCatalogs.get(repoPath);
          if (args?.operation) {
            if (args.revision !== catalog.revision) throw new Error("Os temas mudaram. Recarregue a lista.");
            const { type, id, origin, value, name, values } = args.operation;
            if (type === "saveCopy") catalog.themes.push({ id: crypto.randomUUID(), name: name.trim(), values });
            if (type === "rename") catalog.themes.find((item) => item.id === id).name = name.trim();
            if (type === "delete") catalog.themes = catalog.themes.filter((item) => item.id !== id);
            if (type === "favorite" || type === "delete") {
              catalog.favorites = catalog.favorites.filter((item) => item.id !== id || item.origin !== (origin ?? "saved"));
              if (value) catalog.favorites.push({ origin, id });
            }
            catalog.revision = crypto.randomUUID();
          }
          return structuredClone(catalog);
        }
        case "get_shadcn_theme_context": {
          (window.shadcnThemeContextRequests ??= []).push(args);
          const collections = workspace.variableCollections ?? [];
          const theme = collections.find((c) => c.name === "Theme");
          const styles = collections.find((c) => c.name === "Style");
          const library = workspace.documents.find((d) => d.role === "design_system");
          const frames = workspace.documents.filter((d) => d.role === "screen")
            .flatMap((doc) => doc.pages.flatMap((page) => page.children.filter((node) => node.nodeType === "FRAME")));
          const frame = frames.find((node) => node.docId === args.docId && node.id === args.frameId);
          const mode = (col, node) => col?.modes.find((m) => m.modeId === (node?.activeModes?.[col.id] ?? col.defaultModeId));
          const color = (node) => mode(theme, node)?.name.toLowerCase() ?? node?.activeModeId ?? "dark";
          const style = mode(styles, frame)?.name ?? "Vega";
          const metrics = themeMetrics({ style, radiusSource: "current", font: window.appliedThemeFont });
          const current = appliedThemes.get(workspace.documents)?.styles[style.toLowerCase()];
          const profile = workspace.designSystems.find((p) => p.id === workspace.activeDesignSystemId);
          return {
            scope: args.scope, codeSyncReady: Boolean(repoPath) && !window.ambiguousThemeTarget,
            docId: args.docId ?? null, frameId: args.frameId ?? null,
            targetDocId: library?.id ?? args.docId ?? null, targetName: library?.name ?? null,
            themeCollectionId: theme?.id ?? null, styleCollectionId: styles?.id ?? null,
            themeModeId: mode(theme, frame)?.modeId ?? color(frame), styleModeId: mode(styles, frame)?.modeId ?? null,
            mixedModes: frames.some((node) => color(node) !== color(frames[0]) || mode(styles, node) !== mode(styles, frames[0])),
            colorMode: color(frame),
            style, radius: metrics.radiusControl / 16 + "rem",
            font: metrics.fontSans, shadow: current?.shadow ?? null,
            lightTokens: themeColors({}, "light"), darkTokens: themeColors({}, "dark"),
            metrics, styleTokens: current?.styleTokens ?? {}, gallery: themeGallery(),
            officialPresets: window.hideOfficialThemes ? [] : [defaultPreset()],
            styleMetrics: Object.fromEntries(Object.keys(window.shadcnSample?.styles ?? {}).map((style) =>
              [style, themeMetrics({ style, radiusSource: "current" })])),
            detectedShadcn: workspace.detectedShadcn ?? null,
            base: workspace.detectedShadcn?.base ?? (profile?.primitives === "base-ui" ? "base" : "radix"),
            canSync: Boolean(repoPath), sourceRevision: "theme-" + (window.applyShadcnThemeRequests?.length ?? 0),
          };
        }
        case "parse_shadcn_theme_import": {
          const result = {
            style: null, baseColor: null, accentTheme: null, radius: null, iconLibrary: null, base: null,
            sourceVersion: null, font: null, radiusSource: null,
            lightCss: {}, darkCss: {}, ignored: [], incompatible: [],
          };
          if (args.kind === "preset") {
            if (args.text === "c0") throw new Error("Código de preset inválido ou de versão incompatível. Importe CSS ou parâmetros explícitos do Create.");
            if (args.text === "b0") return defaultPreset().values;
            if (args.text === "--preset buHOyOm --base base") return {
              ...defaultPreset().values, base: "base", style: "lyra", font: "JetBrains Mono", radius: "0rem", radiusSource: null, accentTheme: "blue",
            };
            if (args.text === "--style lyra --theme blue") return { ...result, style: "lyra", accentTheme: "blue" };
            if (args.text === "?style=nova&theme=blue&radius=0.75rem&iconLibrary=tabler&baseColor=slate") {
              return { ...result, style: "nova", accentTheme: "blue", radius: "0.75rem", iconLibrary: "tabler", baseColor: "slate" };
            }
          } else if (args.kind === "css") {
            if (args.text.includes("invalid")) throw new Error("Cor inválida para --primary.");
            if (args.text.includes("--primary: #777777")) {
              return { ...result,
                lightCss: { "--foreground": "#777777", "--ring": "#FFFFFF", "--input": "#FFFFFF" },
                darkCss: { "--primary": "#777777", "--primary-foreground": "#FFFFFF", "--card-foreground": "#18181B" },
              };
            }
            if (args.text.includes("--foreground: #777777")) {
              return { ...result, lightCss: { "--background": "#FFFFFF", "--foreground": "#777777" } };
            }
            if (args.text.includes("--primary: #123456")) return { ...result, lightCss: { "--primary": "#123456" } };
          }
          throw new Error("Nenhum valor compatível encontrado.");
        }
        case "preview_shadcn_theme": {
          (window.previewShadcnThemeRequests ??= []).push(args.input);
          if (typeof window.mockThemePreview === "function") {
            return window.mockThemePreview(args.input);
          }
          return themePreview(args.input);
        }
        case "apply_shadcn_theme": {
          const preview = themePreview(args.input);
          if (window.staleTheme || args.reviewId !== preview.reviewId) {
            window.staleTheme = false;
            throw new Error("O tema mudou. Atualize a revisão antes de aplicar.");
          }
          (window.applyShadcnThemeRequests ??= []).push(args.input);
          const savedDocuments = [];
          const pendingDocuments = [];
          if (args.saveDocuments) {
            for (const id of new Set(preview.changes.map((change) => change.docId))) {
              const doc = workspace.documents.find((item) => item.id === id);
              const { changed = [], missing = [], locked = [] } = window.diskFiles ?? {};
              const reason = !doc.filePath?.startsWith(`${repoPath}/`) || missing.includes(doc.filePath) ? "noFile"
                : changed.includes(doc.filePath) ? "changedOnDisk"
                : workspace.history[id]?.dirty ? "unsaved"
                : locked.includes(doc.filePath) ? "notWritten" : null;
              if (!reason) savedDocuments.push(doc.name);
              else {
                pendingDocuments.push({ name: doc.name, reason });
                workspace.history[id] = { ...workspace.history[id], dirty: true, canUndo: true };
              }
            }
          }
          const { lightTokens, darkTokens, metrics, shadow, styleTokens } = preview;
          appliedThemes.set(workspace.documents, {
            lightTokens, darkTokens,
            styles: { ...appliedThemes.get(workspace.documents)?.styles, [args.input.style]: { metrics, shadow, styleTokens } },
          });
          if (args.input.edits?.includes("style")) {
            const styles = workspace.variableCollections?.find((c) => c.name === "Style");
            const mode = styles?.modes.find((m) => m.name.toLowerCase() === args.input.style);
            for (const doc of workspace.documents.filter((doc) => doc.role === "screen")) {
              for (const frame of doc.pages.flatMap((page) => page.children)) {
                if (mode) frame.activeModes = { ...frame.activeModes, [styles.id]: mode.modeId };
              }
            }
          }
          return {
            workspace: structuredClone({ ...workspace, targetRepoPath: repoPath }),
            preview,
            syncedFiles: preview.codeReview?.files.map(({ path }) => path) ?? [],
            savedDocuments, pendingDocuments,
          };
        }
        case "open_fig_file":
          window.openedFiles.push(args.path);
          if (args.repository) {
            if (args.repository !== repoPath) throw new Error("Wrong project");
            const doc = structuredClone(workspace.documents[0]);
            workspace.documents.push({ ...doc, id: args.path, name: args.path, filePath: repoPath + "/" + args.path });
          }
          return { ...workspace, targetRepoPath: repoPath };
        case "set_active_design_system":
          workspace.activeDesignSystemId = args.profileId;
          reviews = [];
          return { ...workspace, targetRepoPath: repoPath };
        case "unresolved_profile_imports":
          window.importChecks.push(args.profileId);
          if (window.importCheckError) throw new Error(window.importCheckError);
          if (!workspace.designSystems.some((ds) => ds.id === args.profileId)) {
            throw new Error("Invalid input: Escolha um Design System disponível.");
          }
          // As in the backend, only projects that Braid created are checked.
          return window.devServerPlan?.targets.some(({ install }) => install?.created)
            ? structuredClone(window.missingImports[args.profileId] ?? []) : [];
        case "create_design_system": {
          window.designSystemRequests.push({ command, input: args.input });
          const { cloneFromId, packageScope } = args.input;
          const source = workspace.designSystems.find((ds) => ds.id === cloneFromId);
          if (cloneFromId && !source) throw new Error(`Not found: Design System '${cloneFromId}' not found`);
          // As in the backend, a copy keeps the components and the links, under its own scope.
          const oldScope = source?.packageScope.replace(/\/+$/, "");
          const newScope = packageScope.trim().replace(/\/+$/, "");
          const rebased = (item) => {
            const inside = oldScope && newScope && (item.importPath + "/").startsWith(oldScope + "/");
            return { ...item, importPath: inside ? newScope + item.importPath.slice(oldScope.length) : item.importPath };
          };
          const profile = {
            ...args.input, id: "custom-ui", framework: "react", isBuiltin: false,
            referenceTokens: structuredClone(source?.referenceTokens ?? []),
            tokenConfig: structuredClone(source?.tokenConfig ?? defaultTokenConfig),
            catalogComponents: (source?.catalogComponents ?? [])
              .map((item, index) => ({ ...rebased(item), id: `custom-ui-component-${index}` })),
            codeConnect: {
              ...(source?.codeConnect ?? codeConnect), styling: args.input.styling,
              entries: (source?.codeConnect.entries ?? []).map(rebased),
            },
          };
          workspace.designSystems = [...workspace.designSystems, profile];
          workspace.activeDesignSystemId = profile.id;
          reviews = [];
          workspace.codeConnect = profile.codeConnect;
          return { ...workspace, targetRepoPath: repoPath };
        }
        case "delete_design_system": {
          window.designSystemRequests.push({ command, id: args.profileId });
          workspace.designSystems = workspace.designSystems.filter((ds) => ds.id !== args.profileId);
          if (workspace.activeDesignSystemId === args.profileId) {
            workspace.activeDesignSystemId = workspace.designSystems[0].id;
            reviews = [];
          }
          return { ...workspace, targetRepoPath: repoPath };
        }
        case "add_ds_component": {
          const id = workspace.activeDesignSystemId;
          window.designSystemRequests.push({ command, id, component: args.component });
          const active = workspace.designSystems.find((ds) => ds.id === id);
          const catalogComponents = [...active.catalogComponents, args.component];
          workspace.designSystems = workspace.designSystems.map((ds) =>
            ds.id === id ? { ...ds, catalogComponents } : ds
          );
          workspace.componentCatalog = { ...workspace.componentCatalog, localComponents: catalogComponents };
          return { ...workspace, targetRepoPath: repoPath };
        }
        case "dispatch_editor_ops": {
          window.editorRequests.push(args.req);
          if (args.req.ops.every((op) => op.op === "update_document_variables")) {
            const docId = args.req.docId;
            const bundle = window.mockTokensBundle;
            if (bundle) {
              const stack = tokenHistoryByDoc.get(docId) ?? { undo: [], redo: [] };
              const before = structuredClone(bundle);
              const doc = workspace.documents.find((item) => item.id === docId);
              const beforeVariables = structuredClone(doc?.variables);
              for (const op of args.req.ops) {
                for (const upd of op.updates ?? []) {
                  const tok = (bundle.tokens ?? []).find(
                    (t) =>
                      t.name.toLowerCase() === upd.variableName.toLowerCase() &&
                      (!t.sourceDocId || t.sourceDocId === docId)
                  );
                  if (!tok) continue;
                  tok.modeValues = { ...(tok.modeValues ?? {}) };
                  for (const [modeKey, rawVal] of Object.entries(upd.modeValues ?? {})) {
                    const formatted = rawVal?.formula ? resolveMockColor(bundle.tokens, docId, modeKey, rawVal.formula)
                      : formatMockTokenValue(upd.valueType, rawVal);
                    const variable = doc?.variables?.find((item) => item.id === tok.id);
                    if (variable) {
                      const group = doc.variableCollections.find((item) => item.id === variable.collectionId);
                      const modeId = group?.modes.find((item) => item.name === modeKey)?.modeId ?? modeKey;
                      variable.colorFormulas ??= {};
                      if (rawVal?.formula) variable.colorFormulas[modeId] = structuredClone(rawVal.formula);
                      else delete variable.colorFormulas[modeId];
                      variable.modeValues[modeId] = formatted;
                    }
                    if (modeKey === "default") {
                      tok.value = formatted;
                      const firstMode = Object.keys(tok.modeValues)[0];
                      if (firstMode) tok.modeValues[firstMode] = formatted;
                    } else {
                      tok.modeValues[modeKey] = formatted;
                      const firstMode = Object.keys(tok.modeValues)[0];
                      if (!firstMode || firstMode === modeKey) tok.value = formatted;
                    }
                  }
                  tok.aliasOf = null;
                }
              }
              rebuildMockBundleExports(bundle);
              stack.undo.push({ label: args.req.label, before, after: structuredClone(bundle), beforeVariables, afterVariables: structuredClone(doc?.variables) });
              stack.redo = [];
              tokenHistoryByDoc.set(docId, stack);
            }
            const historyStatus = syncDocHistoryStatus(docId);
            return {
              workspace: structuredClone({ ...workspace, targetRepoPath: repoPath }),
              transaction: {
                outcome: { createdNodeIds: [], mutatedNodeIds: [], deletedNodeIds: [], primarySelectedId: null },
                history: historyStatus,
              },
            };
          }
          const doc = window.prototypeDocument;
          if (!doc) break;
          // A test keeps the answers here. The document changes at once, and the window only learns
          // about it when the test lets the answer go. It can mark the document of that answer.
          const held = window.heldEdits && new Promise((resolve) => window.heldEdits.push(resolve));
          if (window.refuseEdit?.(args.req)) {
            await held;
            throw new Error("Edição recusada");
          }
          const find = (nodes, id) => nodes.reduce((hit, node) => hit ?? (node.id === id ? node : find(node.children, id)), null);
          const createdNodeIds = [];
          prototypeHistory.undo.push(structuredClone(doc));
          prototypeHistory.redo = [];
          for (const op of args.req.ops) {
            if (op.op === "update_node") {
              const { clearFlowStart, ...patch } = op.patch;
              const node = find(doc.pages, op.nodeId);
              Object.assign(node, patch, clearFlowStart ? { flowStart: null } : {});
              node.interactions = node.interactions?.map((link, index) => ({ ...link, id: link.id || `${node.id}-${index}` }));
            } else if (op.op === "duplicate_nodes" || op.op === "create_node") {
              const source = op.op === "create_node"
                ? { ...doc.pages[0].children[0], ...op.spec, flowStart: null, interactions: [], children: [] }
                : { ...find(doc.pages, op.nodeIds[0]), flowStart: null };
              const copy = { ...structuredClone(source), id: `new:${doc.pages[0].children.length}`, x: source.x + (op.offsetX ?? 0) };
              if (op.op === "duplicate_nodes") copy.name += " Copy";
              doc.pages[0].children.push(copy);
              createdNodeIds.push(copy.id);
            } else throw new Error("Operação não simulada: " + op.op);
          }
          const answer = {
            workspace: { ...workspace, targetRepoPath: path, documents: [structuredClone(doc)] },
            transaction: { outcome: { createdNodeIds, mutatedNodeIds: [], deletedNodeIds: [], primarySelectedId: createdNodeIds[0] ?? args.req.ops[0].nodeId } },
          };
          (await held)?.(answer.workspace.documents[0]);
          return answer;
        }
        case "undo_document_edit": {
          window.undoRedoRequests.push({ command, docId: args.docId });
          if (prototypeHistory.undo.length) {
            prototypeHistory.redo.push(window.prototypeDocument);
            window.prototypeDocument = prototypeHistory.undo.pop();
            return { ...workspace, targetRepoPath: path, documents: [structuredClone(window.prototypeDocument)] };
          }
          const stack = tokenHistoryByDoc.get(args.docId);
          if (stack?.undo.length) {
            const entry = stack.undo.pop();
            stack.redo.push(entry);
            window.mockTokensBundle = structuredClone(entry.before);
            const doc = workspace.documents.find((item) => item.id === args.docId);
            if (doc && entry.beforeVariables) doc.variables = structuredClone(entry.beforeVariables);
          }
          syncDocHistoryStatus(args.docId);
          return structuredClone({ ...workspace, targetRepoPath: repoPath });
        }
        case "redo_document_edit": {
          window.undoRedoRequests.push({ command, docId: args.docId });
          if (prototypeHistory.redo.length) {
            prototypeHistory.undo.push(window.prototypeDocument);
            window.prototypeDocument = prototypeHistory.redo.pop();
            return { ...workspace, targetRepoPath: path, documents: [structuredClone(window.prototypeDocument)] };
          }
          const stack = tokenHistoryByDoc.get(args.docId);
          if (stack?.redo.length) {
            const entry = stack.redo.pop();
            stack.undo.push(entry);
            window.mockTokensBundle = structuredClone(entry.after);
            const doc = workspace.documents.find((item) => item.id === args.docId);
            if (doc && entry.afterVariables) doc.variables = structuredClone(entry.afterVariables);
          }
          syncDocHistoryStatus(args.docId);
          return structuredClone({ ...workspace, targetRepoPath: repoPath });
        }
        case "create_new_document": {
          if (window.prototypeDocument) {
            return { ...workspace, targetRepoPath: path, documents: [structuredClone(window.prototypeDocument)] };
          }
          const frame = {
            docId: "design", id: "1:1", nodeType: "FRAME", name: "Checkout",
            width: 1040, height: 720, x: 0, y: 0, rotation: 0, opacity: 1, visible: true,
            fills: [], strokes: [], effects: [], children: [], boundVariables: {}, variantProperties: {},
          };
          if (args.preset === "slides") {
            Object.assign(frame, { docId: crypto.randomUUID(), id: "1:10", name: "Slide 1", width: 1600, height: 900 });
            workspace.documents.push({
              id: frame.docId, name: args.name, filePath: null, role: args.role, images: {}, components: [],
              pages: [{ ...frame, id: "0:1", nodeType: "CANVAS", name: "Page 1", children: [frame] }],
              variableCollections: [], variables: [], nodeCount: 3,
            });
            return structuredClone({ ...workspace, targetRepoPath: repoPath });
          }
          if (window.nestedStrokes) {
            const solid = (r, g, b) => [{
              paintType: "SOLID", color: { r, g, b, a: 1 }, opacity: 1, visible: true,
            }];
            const child = {
              ...frame, id: "1:3", nodeType: "RECTANGLE", name: "Action",
              x: 20, y: 86, width: 180, height: 48, fills: solid(1, 0, 1),
            };
            const card = {
              ...frame, id: "1:2", name: "Card", x: 72, y: 40, width: 600, height: 320,
              fills: solid(0, 0, 1), strokes: solid(0, 0, 0), strokeWeight: 6, children: [child],
            };
            Object.assign(frame, {
              fills: solid(0, 1, 1), strokes: solid(0, 0, 0), strokeWeight: 4, children: [card],
            });
          }
          const section = { ...frame, id: "1:0", nodeType: "CANVAS", name: "Telas", children: [frame] };
          const doc = {
            id: frame.docId, name: args.name, role: args.role, pages: [section],
            images: {}, components: [], variableCollections: [], variables: [], nodeCount: window.nestedStrokes ? 4 : 2,
          };
          window.setFrameImage = (image) => {
            const updated = structuredClone(doc);
            updated.pages[0].children[0].fills = [
              { paintType: "IMAGE", imageHash: "avatar", opacity: 1, visible: true },
            ];
            updated.images.avatar = image;
            listeners.get("workspace:updated")({ payload: { ...workspace, targetRepoPath: path, documents: [updated] } });
          };
          return { ...workspace, targetRepoPath: path, documents: [doc] };
        }
        case "mcp_activity": return { enabled: !!window.externalMcp, calls: window.mcpCalls ?? [] };
        case "set_external_mcp": window.externalMcp = args.enabled; return args.enabled;
        case "design_guide": return window.designGuide ?? null;
        case "lint_frame": return window.lintReports?.[args.preset] ?? { total: 0, findings: [] };
        case "get_frame_ir": return window.frameIr ?? {
          frameId: args.nodeId, frameName: "Checkout", usedImports: [], llmMarkdown: "# Checkout",
          root: { id: args.nodeId, children: [] },
          audit: { frameId: args.nodeId, frameName: "Checkout", totalNodes: 1, mappedInstances: 0, totalInstances: 0,
            coveragePercent: null, unmappedComponents: [], driftFindings: [],
            boundTokensCount: 0, hardcodedValuesCount: 0, unmappedInstances: 0 },
          sections: window.irSections?.[args.nodeId],
        };
        case "layout_presentation":
          if (window.mockPresentationLayout) return window.mockPresentationLayout(args.layers);
          return args.layers.map(({ x, y, width, height }) => [x, y, width, height]);
        case "layout_canvas_text": {
          if (window.mockTextLayout) return window.mockTextLayout(args.boxes);
          const names = new Set(args.boxes.map(({ text }) => text.fontFamily));
          const families = [...names].map((family) => {
            const missing = ["Fonte Que Não Existe", "Outra Fonte Ausente"].includes(family);
            return { family, missing, resolved: missing ? "Inter" : family, bundled: missing };
          });
          return { families, layouts: [] };
        }
        case "set_missing_fonts":
          window.missingFonts = args.families;
          return null;
        case "preview_template": {
          const id = args.template.custom;
          if (!id) return templatePreview("Tela");
          const item = window.personalTemplates?.find(t => t.id === id && t.profileId === args.profileId);
          if (!item) break;
          return structuredClone(savedPreviews.get(id) ?? templatePreview(item.name));
        }
        case "list_templates": return structuredClone(window.personalTemplates ?? []);
        case "prepare_template": {
          const { choice, input, onEvent } = args;
          if (input.origin === "agent") {
            await installAdapter(workspace.acpConfig, (eventType) => onEvent.onmessage({ eventType }));
            requireCodexAccount();
          }
          if (studio.generation || !["agent", "figma"].includes(input.origin)) break;
          const id = `draft-${++templateSequence}`;
          studio.prepared.push({ id, choice, input });
          let name = "Tela importada";
          if (input.origin === "agent") {
            // Cancellation and delivery are independent: the backend may already have a result.
            name = await new Promise(resolve => {
              studio.generation = { emit: event => onEvent.onmessage(event), finish: resolve };
            });
            studio.generation = null;
          }
          const preview = templatePreview(name);
          studio.draft = { id, choice, origin: input.origin, preview };
          return structuredClone({ id, preview });
        }
        case "respond_template_permission":
          if (!studio.generation) break;
          studio.responses.push(structuredClone(args));
          return;
        case "cancel_template_generation":
          if (installing) {
            installing.reject("A instalação do Codex foi cancelada.");
            return;
          }
          if (!studio.generation) break;
          studio.cancelled++;
          return;
        case "discard_template":
          studio.discarded.push(args.draftId);
          if (studio.draft?.id === args.draftId) studio.draft = null;
          return;
        case "save_template": {
          const { draft } = studio;
          const { choice, name, draftId } = args;
          if (!draft || draft.id !== draftId || (draft.origin === "agent" && draft.choice.id !== choice.id)) break;
          const profile = workspace.designSystems.find(p => p.id === choice.id);
          const saved = window.personalTemplates?.find(t => t.id === choice.templateId && t.profileId === choice.id);
          if (!profile && !saved) break;
          const item = {
            id: `personal-${templateSequence}`, name, origin: draft.origin, profileId: choice.id,
            profileName: saved?.profileName ?? profile.name, brandColor: (saved ?? profile).brandColor,
          };
          (window.personalTemplates ??= []).push(item);
          savedPreviews.set(item.id, draft.preview);
          studio.draft = null;
          return structuredClone(item);
        }
        case "remove_template": {
          const index = window.personalTemplates?.findIndex(t => t.id === args.id) ?? -1;
          if (index < 0) break;
          window.personalTemplates.splice(index, 1);
          savedPreviews.delete(args.id);
          return;
        }
        case "list_skills": return structuredClone(window.projectRules ?? []);
        case "set_skill_enabled":
          window.projectRules.find((rule) => rule.id === args.id).enabled = args.enabled;
          return structuredClone(window.projectRules);
        case "report_visual_issue":
          window.reportedVisualIssues.push(args.issue);
          return [];
        case "get_design_tokens": {
          const active = workspace.designSystems.find((ds) => ds.id === workspace.activeDesignSystemId);
          const mappings = active?.tokenConfig?.mappings ?? [];
          const base = window.mockTokensBundle ?? {
            tokens: [], observedTokens: [], dtcgJson: "{}", cssVariables: "", tailwindTheme: "", shadcnCss: ":root {\n  --background: #FFFFFF;\n}\n\n.dark {\n  --background: #09090B;\n}\n\n@theme inline {\n  --color-background: var(--background);\n}\n",
          };
          const enrichedTokens = (base.tokens ?? []).map((tok) => {
            const match = mappings.find(
              (m) => m.figmaTokenName.toLowerCase() === tok.name.toLowerCase()
            );
            return match
              ? { ...tok, mappedCodeToken: match.codeToken, usageHint: match.usageHint }
              : { ...tok, mappedCodeToken: null, usageHint: null };
          });
          return { shadcnCss: "", ...base, tokens: enrichedTokens, ...(args.everything ? window.mockEveryToken : null) };
        }
        case "plan_linked_styles":
          return Object.fromEntries(args.componentIds.flatMap((id) =>
            window.mockLinkedPlans?.[id] ? [[id, window.mockLinkedPlans[id]]] : []));
        case "apply_linked_styles":
          if (!window.testLinkedChanges || !args.inputs.length) throw new Error("Nenhum lote configurado.");
          return window.testLinkedChanges(args.inputs);
        case "plan_component_styles":
          return window.mockComponentStylePlan ?? { revision: "empty", filePath: "", tokens: [], metricTokens: {}, edits: [] };
        case "apply_component_style":
          if (!Array.isArray(args.input.edits) || !args.input.edits.length) throw new Error("Selecione uma correção.");
          if (!window.testStyleChange) throw new Error("Nenhum ajuste configurado.");
          return window.testStyleChange(args.input);
        case "undo_component_style":
          if (!window.testStyleUndo) throw new Error("Nenhum ajuste para desfazer.");
          return window.testStyleUndo(args.id);
        case "auto_discover_code_connect":
          return window.mockLinkSuggestions ?? [];
        case "save_design_baseline":
          window.testBaseline = { docId: args.docId, nodeId: args.nodeId };
          window.testDelta = { added: [], removed: [], changed: [] };
          return;
        case "compare_design_baseline":
          return window.testBaseline?.docId === args.docId && window.testBaseline?.nodeId === args.nodeId ? window.testDelta : null;
        case "design_grounding":
          return window.mockGrounding ?? { components: [], tokens: [], icons: [] };
        case "scan_repo_tokens":
          return window.mockRepoTokensScan ?? {
            repoPath: path,
            detectedFormat: "shadcn-css-vars",
            detectedModeStrategy: "class-dark",
            targetFiles: ["src/index.css"],
            cssPrefix: "--",
            repoTokens: [
              { name: "--primary", value: "#4F46E5", tokenType: "color", filePath: "src/index.css", mode: "Light" },
            ],
            suggestedMappings: [
              {
                id: "auto-brand-primary",
                figmaTokenName: "Brand/Primary",
                figmaCollection: "Semantic",
                tokenType: "color",
                codeToken: "--primary",
                usageHint: "bg-primary",
                modeValues: { Light: "#4F46E5" },
                source: "auto_discovered",
                notes: "Encontrado em src/index.css",
              },
            ],
            warnings: [],
          };
        case "update_ds_token_config": {
          window.tokenConfigRequests.push({ command, input: args.input });
          const id = workspace.activeDesignSystemId;
          workspace.designSystems = workspace.designSystems.map((ds) =>
            ds.id === id
              ? {
                  ...ds,
                  tokenConfig: structuredClone(args.input.tokenConfig),
                  ...(args.input.referenceTokens ? { referenceTokens: args.input.referenceTokens } : {}),
                }
              : ds
          );
          return structuredClone({ ...workspace, targetRepoPath: repoPath });
        }
        case "sync_figma_tokens_to_ds": {
          window.tokenConfigRequests.push({ command });
          const id = workspace.activeDesignSystemId;
          const figmaTokens = (window.mockTokensBundle?.tokens ?? []).filter(
            (t) => t.sourceKind === "figma_variable" || t.sourceKind === "figma_style"
          );
          workspace.designSystems = workspace.designSystems.map((ds) =>
            ds.id === id
              ? { ...ds, referenceTokens: figmaTokens.map((t) => ({ ...t, sourceKind: "profile" })) }
              : ds
          );
          return structuredClone({ ...workspace, targetRepoPath: repoPath });
        }
        case "write_generated_file":
          window.writtenGeneratedFiles.push({ relativePath: args.relativePath, content: args.content });
          return `${path}/${args.relativePath}`;
        case "acp_status": return sessions.get(mode) ?? session(mode);
        case "acp_turn_idle": return turnHolder === null;
        case "acp_inventory":
          if (window.inventoryFailure) throw window.inventoryFailure;
          return { provider: inferProvider(workspace.acpConfig), servers: [], skills: [], ...window.localResources };
        case "diagnose_agent": {
          const provider = inferProvider(args.config);
          (window.diagnosedProviders ??= []).push(provider);
          const needsInstall = !args.config.useMockAgent && !args.config.binary && workspace.detectedAgents.some((a) => a.provider === provider && ["pending", "needs_node"].includes(a.install));
          return { directories: ["/usr/local/bin"], executable: !needsInstall, needsInstall,
            login: args.config.useMockAgent ? null : window.diagnosedLogin !== undefined ? window.diagnosedLogin : true, acp: !needsInstall, version: needsInstall ? null : "1.2.3", mcpTools: 8 };
        }
        case "update_acp_config": {
          const stored = args.config;
          if (workspace.acpConfig.devinSandboxEnv) stored.devinSandboxEnv = true;
          await installAdapter(stored, () => {});
          const nextProvider = inferProvider(stored);
          const prevProvider = inferProvider(workspace.acpConfig);
          const resetPreview =
            prevProvider !== nextProvider ||
            workspace.acpConfig.binary !== stored.binary ||
            JSON.stringify(workspace.acpConfig.args ?? []) !== JSON.stringify(stored.args ?? []) ||
            (workspace.acpConfig.model ?? null) !== (stored.model ?? null) ||
            !!workspace.acpConfig.useMockAgent !== !!stored.useMockAgent;
          for (const active of sessions.keys()) {
            listeners.get("acp:" + active)({ payload: { eventType: "disconnected", reason: "config" } });
          }
          sessions.clear();
          if (resetPreview || JSON.stringify(workspace.acpConfig.env ?? {}) !== JSON.stringify(stored.env ?? {})) reviews = [];
          window.savedConfigs.push(stored);
          workspace.acpConfig = stored;
          return {
            config: structuredClone(stored),
            detectedAgents: structuredClone(workspace.detectedAgents),
            resetPreview,
            reconnect: true,
          };
        }
        case "acp_set_config_option": {
          window.configOptionRequests.push(args);
          const current = sessions.get(mode);
          if (!current) throw new Error("Sessão desconectada");
          const option = current.details.options.find((o) => o.id === args.configId);
          if (args.configId === "mode" || option?.category === "mode") {
            throw new Error("O modo de permissão só pode ser alterado em Configurações.");
          }
          if (!option) throw new Error("Opção de sessão não encontrada: " + args.configId);
          option.current = String(args.value);
          const isModel = option.category === "model" || option.id === "model";
          const isDevinCloud =
            !current.isMock &&
            inferProvider(workspace.acpConfig) === "devin" &&
            (workspace.acpConfig.args ?? []).some((arg) => arg === "--cloud" || arg.startsWith("--cloud="));
          let updatedConfig = null;
          if (isModel && !current.isMock && !isDevinCloud) {
            workspace.acpConfig = { ...workspace.acpConfig, model: String(args.value) };
            updatedConfig = structuredClone(workspace.acpConfig);
          }
          return { session: structuredClone(current), config: updatedConfig };
        }
        case "import_shadcn_registry": {
          window.shadcnRequests.push(command);
          const { components, detectedBases } = window.registryImport;
          const profile = workspace.designSystems.find(ds => ds.id === workspace.activeDesignSystemId);
          profile.catalogComponents.push(...components);
          return structuredClone({
            workspace: { ...workspace, targetRepoPath: repoPath },
            importedCount: components.length,
            detectedBases,
          });
        }
        case "list_shadcn_registries":
          window.shadcnRequests.push(command);
          if (window.directoryOffline) throw new Error("Diretório indisponível");
          return [
            { name: "@community", description: "Community forms", homepage: "https://example.org/", items: 12, unavailable: false, featured: true },
            { name: "@offline", description: "", homepage: null, items: null, unavailable: true, featured: false },
          ];
        case "add_shadcn_registry": {
          window.shadcnRequests.push(command);
          const detected = workspace.detectedShadcn;
          if (detected.registries.includes(args.name)) throw new Error("Origem já cadastrada.");
          detected.registries.push(args.name);
          return structuredClone(detected);
        }
        case "use_shadcn_registry":
        case "remove_shadcn_registry": {
          window.shadcnRequests.push({ command, ...args });
          if (window.shadcnConfigError) throw new Error(window.shadcnConfigError);
          const detected = workspace.detectedShadcn;
          detected.registries = command.startsWith("use")
            ? [...detected.registries, args.name].sort() : detected.registries.filter((name) => name !== args.name);
          return structuredClone(detected);
        }
        case "inspect_shadcn_project":
          return structuredClone({ ...window.shadcnProject, pendingInstall: window.pendingInstall ?? null });
        case "search_shadcn_items":
          window.shadcnRequests.push({ command, ...args });
          await window.shadcnSearchDelay?.(args);
          return { items: [], total: 0, next: null, failed: [], ...structuredClone(window.shadcnPages?.(args) ?? {}) };
        case "view_shadcn_item":
          window.shadcnRequests.push({ command, ...args });
          if (window.shadcnViewError) throw new Error(window.shadcnViewError);
          return structuredClone({
            id: args.id, title: "", description: "", docs: "", files: [], dependencies: [], registryDependencies: [], bases: [],
            ...window.shadcnDetail,
          });
        case "plan_shadcn_add":
          window.shadcnRequests.push({ command, ...args });
          if (window.shadcnPlanError) throw new Error(window.shadcnPlanError);
          return {
            command: `npx shadcn@4.24.1 add ${args.items.join(" ")} --yes`, dependencies: ["cn"], other: ["2 CSS variables added"],
            files: [
              { path: "src/components/login-form.tsx", action: "create" },
              { path: "src/components/ui/button.tsx", action: "overwrite" },
              ...(window.shadcnPlanFiles ?? []),
            ],
            unimportedStyles: window.shadcnUnimported ?? [],
            pendingInstall: window.pendingInstall ?? null,
            revision: "r1",
          };
        case "add_shadcn_items":
          window.shadcnRequests.push({ command, ...args });
          if (window.shadcnAddError) throw new Error(window.shadcnAddError);
          return {
            workspace: structuredClone({ ...workspace, targetRepoPath: path }),
            partial: false, warning: null,
            created: ["src/components/login-form.tsx"],
            replaced: args.overwrite ? ["src/components/ui/button.tsx"] : [],
            kept: args.overwrite ? [] : ["src/components/ui/button.tsx"],
          };
        case "init_shadcn_project":
          window.shadcnRequests.push({ command, ...args });
          workspace.detectedShadcn = { uiAlias: "@/components/ui", registries: [], base: "radix", style: "radix-nova" };
          return structuredClone({ ...workspace, targetRepoPath: path });
        case "build_shadcn_registry":
          window.shadcnRequests.push(command);
          return { ...structuredClone(window.shadcnProject.registry), built: true };
        case "preview_marketplace_source": {
          const source = args.input.replace(/^https:\/\/github\.com\//, "").toLowerCase();
          if (readMarket().sources.some((s) => s.id === source)) refuse("Esta fonte já está cadastrada neste computador.");
          const items = (window.marketplaceListings ?? []).filter((i) => i.source === source);
          if (!items.length) refuse("Não foi possível localizar recursos compatíveis. Confira o repositório público e a conexão.");
          window.sourcePreview = source;
          changeMarket(() => {});
          const loose = items.filter((i) => !isPlugin(i));
          return { source, skills: loose.filter((i) => !i.server).map((i) => i.id), servers: loose.filter((i) => i.server).map((i) => i.package),
            plugins: items.filter((i) => isPlugin(i) && !i.blocked).map((i) => i.name), problem: window.previewProblem ?? null };
        }
        case "change_marketplace_source": {
          window.toolkitRequests.push({ command, ...args });
          const id = args.source;
          if (args.add && window.sourcePreview !== id) throw new Error("Unavailable");
          changeMarket((market) => {
            market.sources = market.sources.filter((s) => s.id !== id);
            market.items = market.items.filter((i) => i.source !== id);
            market.plugins = market.plugins.filter((i) => i.source !== id);
            if (!args.add) return;
            market.sources.push({ id, name: id.split("/")[1], enabled: true, custom: true });
            const found = window.marketplaceListings.filter((i) => i.source === id);
            market.items.push(...found.filter((i) => !isPlugin(i)));
            market.plugins.push(...found.filter(isPlugin));
            window.sourcePreview = undefined;
          });
          return null;
        }
        case "set_marketplace_sources":
          window.toolkitRequests.push({ command, ...args });
          changeMarket((market) => {
            for (const source of market.sources) source.enabled = args.enabled.includes(source.id);
          });
          return null;
        case "approve_marketplace_item": {
          window.toolkitRequests.push({ command, ...args });
          if (window.toolkitFailure) throw window.toolkitFailure;
          const offered = agentSetup(args.scope).market.items.find((i) => i.source === args.source && i.id === args.id);
          if (!offered) refuse("Não foi possível validar o recurso. Em Explorar, use Atualizar online e tente novamente.");
          if (offered.version !== args.version || offered.package !== args.package) {
            refuse("Este recurso mudou em Explorar. Confira o conteúdo de novo.");
          }
          return changeToolkit(args.scope, () => {
            approveInSetup(args.scope, offered);
            return agentSetup(args.scope);
          }, args.scope.kind === "default" || lostDefault());
        }
        case "review_package":
          try {
            return reviewPackage(args.scope, args.source, args.name);
          } catch (error) {
            if (typeof error !== "string") throw error;
            throw { field: null, message: error.replace(/^Invalid input: /, ""), retry: false };
          }
        case "review_custom_package":
          window.toolkitRequests.push({ command, ...args });
          return reviewCustom(args.scope, args.input);
        case "approve_package":
          window.toolkitRequests.push({ command, ...args });
          if (window.toolkitFailure) throw window.toolkitFailure;
          return changeToolkit(args.scope, () => {
            approvePackage(args.scope, args.token, args.on);
            return agentSetup(args.scope);
          }, args.scope.kind === "default" || lostDefault());
        case "check_package_updates":
          window.updateChecks = (window.updateChecks ?? 0) + 1;
          if (window.updateChecksError) throw window.updateChecksError;
          return packageUpdates(args.scope);
        case "refresh_marketplace": {
          // Each one is a list of the sources that were asked for.
          (window.marketplaceRefreshes ??= []).push(args.sources);
          if (window.marketplaceOffline) throw new Error("Offline");
          const wasAsked = ({ source }) => readMarket().sources.some((s) => s.id === source && s.enabled) && args.sources.includes(source);
          changeMarket((market) => {
            const found = (window.marketplaceListings ?? []).filter(wasAsked);
            market.items = [...market.items.filter((i) => !wasAsked(i)), ...found.filter((i) => !isPlugin(i))];
            market.plugins = [...market.plugins.filter((i) => !wasAsked(i)), ...found.filter(isPlugin)];
          });
          return (window.unavailableSources ?? []).filter(wasAsked);
        }
        case "get_braid_switch": return projectToolkit().braid ?? defaultSet(systems().key).braid;
        case "get_agent_setup": return agentSetup(args.scope);
        case "list_toolkit_defaults": {
          const { name } = systems();
          const keys = workspace.designSystems.filter((ds) => ds.spec !== "shadcn-registry").map((ds) => ds.id);
          return [...new Set(["shadcn", ...keys])].map((key) => ({ key, name: name(key) }));
        }
        case "get_agent_delivery":
          if (window.deliveryFailure) throw window.deliveryFailure;
          return structuredClone(agentDelivery());
        case "set_package_items":
        case "remove_package":
        case "set_braid_mcp":
        case "set_repository_item":
        case "dismiss_toolkit":
        case "connect_toolkit":
        case "follow_toolkit_default":
        case "answer_default_update":
        case "accept_builtin_package":
        case "set_server_key": {
          const { value: _value, ...request } = args;
          window.toolkitRequests.push({ command, ...request });
          if (window.toolkitFailure) throw window.toolkitFailure;
          const scope = args.scope ?? { kind: "project" };
          const needs = scope.kind === "default"
            || ["connect_toolkit", "follow_toolkit_default", "answer_default_update", "accept_builtin_package"].includes(command)
            || (["set_package_items", "remove_package"].includes(command) && lostDefault());
          // It leaves the file of the project as it is, also a damaged one.
          const changed = command === "accept_builtin_package" ? { kind: "default", key: scope.key ?? systems().key } : scope;
          return changeToolkit(changed, (project) => {
            if (scope.kind === "project" && !repoPath) refuse("Selecione um repositório.");
            const { profile, key } = systems();
            if ((["follow_toolkit_default", "answer_default_update"].includes(command) || (command === "set_server_key" && scope.kind === "project"))
              && (args.shown?.project !== repoPath || args.shown.profile !== profile)) {
              refuse("O projeto ou o Design System mudou. Confira os itens e tente novamente.");
            }
            if (command === "set_package_items") setItems(scope, args.key, args.digest, args.ids, args.on);
            else if (command === "set_server_key") setServerKey(scope, args);
            else if (command === "dismiss_toolkit") project.dismissed = [...new Set([...project.dismissed, key])];
            else if (command === "set_braid_mcp") (scope.kind === "default" ? defaultSet(scope.key) : project).braid = args.enabled;
            else if (command === "remove_package") {
              const found = scope.kind === "default" ? defaultSet(scope.key).packages : null;
              if (found?.[args.key]?.builtin) refuse("Este plugin acompanha o Braid. Para não usá-lo, desligue os itens dele.");
              const { packages, choice } = found ? { packages: found } : customize();
              if (!packages[args.key] && !choice?.[args.key]) refuse("Este pacote não está mais na lista.");
              delete packages[args.key];
              delete choice?.[args.key];
            } else if (command === "set_repository_item") {
              const item = window.repositoryItems.find((it) => it.id === args.id);
              const forget = (it) => { delete project.repository[it.id]; delete project.repository[it.copy]; };
              if (args.included) {
                if (item?.blocked) refuse(`Este item não pode ser incluído. ${item.blocked}`);
                if (item?.hash !== args.hash) refuse("Este item mudou no repositório. Confira o conteúdo de novo.");
                for (const it of window.repositoryItems) {
                  if (item.kind === "skill" && it.kind === "skill" && it.name.toLowerCase() === item.name.toLowerCase()) delete project.repository[it.id];
                }
              }
              if (!args.included || project.repository[args.id] !== args.hash) {
                for (const keys of Object.values(project.repositoryKeys ?? {})) delete keys[args.id];
              }
              forget(item ?? { id: args.id });
              if (args.included) project.repository[item.id] = item.hash;
            } else if (command === "answer_default_update") {
              if (args.digest !== defaultDigest(key)) refuse("O padrão mudou. Confira os itens de novo.");
              if (!hasUpdate(project)) return agentSetup(scope);
              if (args.accept) followDefault(project);
              else seeDefault(project);
            } else if (command === "accept_builtin_package") {
              const { packages } = defaultSet(changed.key);
              const brought = window.appDefaults[changed.key]?.packages[args.key];
              if (!brought) refuse("Este pacote não está mais na lista.");
              checkSource([packages[args.key]], brought.source);
              // Only what was on stays on.
              packages[args.key] = { ...structuredClone(brought), keys: keptKeys(brought, packages[args.key]), on: brought.on.filter((id) => packages[args.key]?.on.includes(id)) };
            } else {
              const now = setupPackages(scope);
              (command === "follow_toolkit_default" ? followDefault : acceptDefault)(project);
              seeConnected(project);
              checkSeen(now, args.seen);
            }
            return agentSetup(scope);
          }, needs);
        }
        case "acp_sign_in":
          if (signingIn) throw "ACP protocol error: O login do Codex já está em andamento. Conclua no navegador.";
          window.signInRequests.push("start");
          await new Promise((resolve, reject) => {
            signingIn = { resolve, reject };
            window.finishSignIn = (error) => error ? reject("ACP protocol error: " + error) : resolve();
          }).finally(() => { signingIn = null; });
          window.codexAccount = window.accountAfterSignIn ?? true;
          return;
        case "acp_cancel_sign_in":
          // With none running it does nothing.
          if (signingIn) window.signInRequests.push("cancel");
          signingIn?.reject("ACP protocol error: O login do Codex foi cancelado.");
          return;
        case "cancel_adapter_install":
          installing?.reject("A instalação do Codex foi cancelada.");
          return;
        case "get_devin_repository":
          if (window.devinRepositoryFailure) throw window.devinRepositoryFailure;
          return structuredClone(window.devinRepository ?? null);
        case "approve_devin_repository": {
          const found = window.devinRepository;
          if (found && found.hash !== args.hash) {
            throw "Invalid input: A configuração do Devin mudou neste repositório. Confira a lista de novo.";
          }
          if (found?.remembered) changeToolkit({ kind: "project" }, (project) => { project.devin = found.hash; });
          return;
        }
        case "acp_connect":
          window.agentAccess ??= {};
          window.agentAccess[mode] = { readOnly: args.readOnly, disableMcp: args.disableMcp };
          window.connections++;
          window.connectRequests.push(args);
          await installAdapter(workspace.acpConfig, (eventType) => listeners.get("acp:" + mode)({ payload: { eventType } }));
          requireCodexAccount();
          requireAcceptedDevin(args.acceptedDevin);
          if (window.connectFailure) throw window.connectFailure;
          const connected = session(mode, true);
          connected.sent = ["braid/mcp:braid@app"];
          if (window.agentResumes) {
            connected.resumed = window.agentSessions.includes(args.resume?.id);
            connected.sessionId = connected.resumed ? args.resume.id : `${mode}-${window.connections}`;
            connected.resumeKey = "key-" + mode;
            if (!connected.resumed) window.agentSessions.push(connected.sessionId);
          }
          if (mode === "code") {
            if (!window.projectToolkit.damaged && !window.toolkitDefaults[systems().key]?.damaged) {
              window.projectToolkit.braid ??= defaultSet(systems().key).braid;
            }
            sessions.set(mode, connected);
            const { sent, left } = agentDelivery();
            connected.sent = sent.map((entry) => entry.id);
            connected.missingNode = left.filter((entry) => entry.reason.startsWith("Instale o Node.js")).map((entry) => entry.name);
            connected.failed = left.filter((entry) => entry.reason === "Não iniciou nesta sessão").map((entry) => entry.id);
            connected.mcpAttached = connected.sent.includes("braid/mcp:braid@app");
            connected.mcpLive &&= connected.mcpAttached;
          }
          if (args.disableMcp) connected.mcpAttached = connected.mcpLive = false;
          sessions.set(mode, connected);
          return sessions.get(mode);
        case "acp_disconnect":
          sessions.delete(mode);
          return;
        case "list_chat_history": {
          const bucket = chatThreads[mode];
          if (!bucket) break;
          return [...bucket.values()]
            .map(summarizeChat)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        }
        case "load_chat_thread": {
          const bucket = chatThreads[mode];
          const found = bucket?.get(args.chatId);
          if (!found) throw new Error("Conversa não encontrada no histórico.");
          window.chatHistoryRequests.push({ command, mode, chatId: args.chatId });
          return structuredClone(found);
        }
        case "save_chat_thread": {
          const thread = structuredClone(args.thread);
          const bucket = chatThreads[thread.mode];
          if (!bucket) break;
          const sanitized = {
            ...thread,
            turns: thread.turns.map((turn) => ({
              ...turn,
              mode: thread.mode,
              result: turn.result
                ? {
                    ...turn.result,
                    screenshot: null,
                    comparison: turn.result.comparison
                      ? { ...turn.result.comparison, reference: "", comparisonImage: undefined }
                      : turn.result.comparison,
                  }
                : undefined,
            })),
          };
          bucket.set(sanitized.id, sanitized);
          window.chatHistoryRequests.push({ command, mode: sanitized.mode, id: sanitized.id });
          return summarizeChat(sanitized);
        }
        case "rename_chat_thread": {
          const bucket = chatThreads[mode];
          const found = bucket?.get(args.chatId);
          if (!found) throw new Error("Conversa não encontrada no histórico.");
          const cleaned = args.title.replace(/\s+/g, " ").trim();
          if (!cleaned) throw new Error("Informe um título para a conversa.");
          found.title = cleaned;
          window.chatHistoryRequests.push({ command, mode, chatId: args.chatId, title: cleaned });
          return summarizeChat(found);
        }
        case "delete_chat_thread": {
          const bucket = chatThreads[mode];
          if (!bucket) break;
          bucket.delete(args.chatId);
          window.chatHistoryRequests.push({ command, mode, chatId: args.chatId });
          return;
        }
        case "acp_respond_permission":
          if (!permissions.has(args.requestId)) break;
          window.permissionResponses.push(args);
          permissions.get(args.requestId)();
          permissions.delete(args.requestId);
          return;
        case "acp_answer_question":
          if (window.answerError) throw window.answerError;
          if (!permissions.has(args.requestId)) break;
          window.questionAnswers.push(args);
          permissions.get(args.requestId)();
          permissions.delete(args.requestId);
          return;
        case "acp_steer":
          window.steers.push(args);
          return window.steerTaken ?? true;
        case "acp_cancel_turn":
          cancelTurn();
          return;
        case "acp_send_prompt": {
          window.prompts.push(args);
          requireCodexAccount();
          const current = sessions.get(mode);
          if (!current) throw new Error("Sessão desconectada");
          if (window.lostSessions > 0) {
            window.lostSessions--;
            // As in the backend, which ends the connection before the answer.
            window.endSession(mode);
            throw "A sessão do agente não existe mais. Envie o pedido de novo.";
          }
          if (mode === "code") {
            // As in the backend, an install holds node_modules until it ends.
            if (devServer.status === "installing") {
              throw new Error("Aguarde a instalação das dependências para enviar o pedido.");
            }
            codeTurn = true;
          }
          // A tool can ask long after the request was sent.
          if (window.permissionWait) await window.permissionWait;
          await Promise.all(window.permissionRequests.map((request, index) =>
            new Promise((resolve) => {
              const id = `permit-${index + 1}`;
              permissions.set(id, resolve);
              listeners.get("acp:" + mode)({ payload: {
                eventType: "permission_request", request_id: id, session_id: current.sessionId,
                options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }], ...request,
              } });
            })
          ));
          await Promise.all(window.questionRequests.splice(0).map((request, index) =>
            new Promise((resolve) => {
              const id = `question-${index + 1}`;
              const tell = (payload) => listeners.get("acp:" + mode)({ payload: { request_id: id, ...payload } });
              permissions.set(id, resolve);
              window.withdrawQuestion = () => {
                tell({ eventType: "request_withdrawn" });
                resolve();
              };
              tell({ eventType: "question", session_id: current.sessionId, ...request });
            })
          ));
          if (mode === "code") codeTurn = false;
          const tokenReply =
            (args.taskKind === "tokens_suggest" || args.taskKind === "tokens_configure") &&
            window.mockTokenProposal
              ? `Analisei os tokens do projeto.\n\n\`\`\`braid-token-proposal\n${JSON.stringify(window.mockTokenProposal, null, 2)}\n\`\`\``
              : "Resposta de " + mode;
          const replyChunks = Array.isArray(window.mockAgentReply)
            ? window.mockAgentReply
            : [typeof window.mockAgentReply === "string" ? window.mockAgentReply : tokenReply];
          // As in the backend, only the start of the reasoning is reported, without its text.
          if (window.agentThinking) {
            listeners.get("acp:" + mode)({ payload: {
              eventType: "session_update", session_id: current.sessionId, update_type: "agent_thought_chunk", text: null, raw: {},
            } });
            await window.agentThinking;
          }
          const empty = window.emptyResponses > 0;
          if (empty) window.emptyResponses--;
          for (const chunk of empty ? [] : replyChunks) {
            const text = typeof chunk === "string" ? chunk : await chunk;
            listeners.get("acp:" + mode)({ payload: {
              eventType: "session_update", session_id: current.sessionId,
              update_type: "agent_message_chunk", text,
            } });
          }
          const cancelled = new Promise((resolve) => { cancelTurn = () => resolve(true); });
          const stopped = await Promise.race([window.replyHold, cancelled]) === true;
          // However the request ended, the text that it solved is settled.
          if (updates()[workspace.task?.id]) settleUpdate(workspace.task.id);
          if (window.agentError) throw window.agentError;
          // `window.commits`: what each request of a task leaves, in order. Without one, it changed nothing.
          let committed = null;
          let warnings = [];
          if (workspace.task) {
            const task = taskOf(workspace.task.id);
            const { title = task.title, files = [], withheld = [], ...left } = window.commits?.shift() ?? {};
            warnings = left.warnings ?? [];
            committed = { request: files.length ? crypto.randomUUID() : null, title, files, withheld };
            if (committed.request) {
              task.requests.push({ id: committed.request, area: mode, title, before: "0".repeat(40), after: "1".repeat(40), undone: false });
            }
          }
          return {
            // A task has its commits in place of the restore point.
            checkpoint: mode === "code" && !committed ? window.checkpoint : null, task: committed,
            model: "modelo-" + mode, appliedSkills: [], stopReason: stopped ? "cancelled" : empty ? "empty_response" : "end_turn", warnings,
            tokenBaseline: String(args.taskKind).startsWith("tokens_") ? window.mockTokenBaseline ?? null : null,
            activity: { completedTools: 0, failedTools: 0, filesWritten: [] }, screenshot: null,
            ...(current.devtoolsAttached && window.saveCapture ? {
              activity: { completedTools: 1, failedTools: 0, filesWritten: ["index.html"] },
              screenshot: frame().image, screenshotPath: ".braid/preview-studio.png",
              comparison: args.visualReference ? window.visualComparison : null,
            } : {}),
          };
        }
        case "inspect_fast_refresh":
          if (window.inspectionError) throw window.inspectionError;
          return window.fastRefreshPlan ?? null;
        case "configure_fast_refresh":
          window.fastRefreshRequests.push(args);
          if (window.configureDelay) await window.configureDelay;
          if (window.configureError) throw window.configureError;
          window.configuredFile = window.fastRefreshPlan.configFile;
          window.fastRefreshPlan = null;
          return;
        case "dev_server_state": {
          planBeforeInstall = null;
          const plan = window.devServerPlan;
          if (devServer.status === "stopped" || devServer.status === "available") {
            const id = args.targetId ?? devServer.activeTargetId ?? plan?.recommendedId;
            if (!offerVite(plan?.targets.find(t => t.id === id)) && devServer.status === "available") {
              devServer = { ...devServer, activeTargetId: null, status: "stopped", candidates: [],
                logs: [{ id: 1, stream: "system", text: "Nenhuma instância do Vite disponível para este projeto." }] };
            }
          }
          return devServerSnapshot();
        }
        case "project_environment": {
          window.environmentRequests.push(args.targetId);
          const tool = (name, version, helpUrl) => ({ name, ok: true, version, required: null, helpUrl });
          return structuredClone(window.projectEnvironment ?? {
            node: tool("Node.js", "24.1.0", "https://nodejs.org/pt-br/download"),
            manager: tool("npm", "11.3.0", "https://nodejs.org/pt-br/download"),
            chrome: tool("Google Chrome", null, "https://www.google.com/chrome/"),
          });
        }
        case "start_dev_server": {
          window.devServerRequests.push({ command, ...args });
          const plan = window.devServerPlan;
          const target = plan?.targets?.find((t) => t.id === args.targetId);
          if (!target) throw new Error("O script selecionado mudou.");
          if (!target.trusted && !args.trust) throw new Error("Confirme o comando antes de iniciar.");
          if (args.trust) target.trusted = true;
          if (window.devServerStartError) throw new Error(window.devServerStartError);
          planBeforeInstall = null;
          if (offerVite(target)) return emitDevServer();
          const url = window.devServerUrl ?? `http://localhost:${target.defaultPort ?? 5173}/`;
          const port = target.defaultPort ?? 5173;
          devServer = {
            repoPath: devServer.repoPath,
            external: false,
            status: window.devServerStayStarting ? "starting" : "running",
            activeTargetId: target.id,
            url: window.devServerStayStarting ? null : url,
            port: window.devServerStayStarting ? null : port,
            error: null,
            candidates: [],
            plan,
            logs: [
              { id: 1, stream: "system", text: `Iniciando ${target.frameworkLabel} com \`${target.displayCommand}\`…` },
              ...(window.devServerStayStarting ? [] : [{ id: 2, stream: "stdout", text: `Local: ${url}` }]),
            ],
          };
          return emitDevServer();
        }
        case "run_project":
        case "install_dependencies": {
          window.devServerRequests.push({ command, ...args });
          const target = devServerSnapshot().plan?.targets.find(t => t.id === args.targetId)
            && window.devServerPlan.targets.find(t => t.id === args.targetId);
          if (!target) throw new Error("Invalid input: O script selecionado mudou.");
          if (["installing", "starting"].includes(devServer.status) && devServer.activeTargetId === target.id) {
            return devServerSnapshot();
          }
          const absent = ["missing", "outdated"].includes(target.install.state);
          if (command === "install_dependencies") {
            if (!target.install.trusted) {
              throw new Error("Invalid input: Confirme a instalação das dependências antes de continuar.");
            }
            if (!absent) return devServerSnapshot();
          } else {
            authorizeRun(target, absent, args);
          }
          // Refusals that depend on the machine, one for each request.
          const refusal = window.runRefusals.shift();
          if (refusal) throw new Error(refusal);
          const installs = absent || !!args.forceInstall;
          if (installs && (codeTurn || window.nodeModulesLocked)) {
            throw new Error("Invalid input: O agente está alterando o projeto. A instalação começa quando ele terminar.");
          }
          if (installs) return startInstall(target, command === "run_project");
          return offerVite(target) ? emitDevServer() : startInstalled(target, false);
        }
        case "stop_dev_server":
          window.devServerRequests.push({ command });
          if (window.devServerStopError) throw new Error(window.devServerStopError);
          return stopServer();
        case "resolve_dev_server_conflict":
        case "restart_dev_server": {
          window.devServerRequests.push({ command, ...args });
          if (command === "resolve_dev_server_conflict") {
            const ticket = devServer.candidates.find(item => item.id === args.conflictId);
            if (!ticket) throw new Error("O processo mudou.");
            devServer.candidates = [];
            if (window.devServerConflictError) {
              devServer.status = args.action === "connect" ? "stopped" : "error";
              if (args.action === "connect") devServer.activeTargetId = null;
              devServer.error = window.devServerConflictError;
              emitDevServer();
              throw new Error(devServer.error);
            }
            if (args.action === "connect" && ticket.url) {
              devServer = {
                ...devServer, status: "running", external: true, url: ticket.url, port: ticket.port,
                logs: [{ id: 1, stream: "system", text: `Conectado a ${ticket.url}` }], error: null,
              };
              return emitDevServer();
            }
            if (args.action !== "restart") throw new Error("Ação inválida.");
            window.viteInstances = window.viteInstances?.filter(item => item.id !== ticket.id);
          }
          const plan = window.devServerPlan;
          const targetId = devServer.activeTargetId ?? plan?.recommendedId;
          const target = plan?.targets?.find((t) => t.id === targetId);
          if (!target) throw new Error("Nenhum servidor identificado para reiniciar.");
          const url = window.devServerUrl ?? `http://localhost:${target.defaultPort ?? 5173}/`;
          const port = target.defaultPort ?? 5173;
          devServer = {
            repoPath: devServer.repoPath,
            status: "running",
            external: false,
            activeTargetId: target.id,
            url,
            port,
            error: null,
            candidates: [],
            plan,
            logs: [
              { id: 1, stream: "system", text: `Iniciando ${target.frameworkLabel} com \`${target.displayCommand}\`…` },
              { id: 2, stream: "stdout", text: `Local: ${url}` },
            ],
          };
          return emitDevServer();
        }
        case "clear_dev_server_logs":
          window.devServerRequests.push({ command });
          if (window.devServerClearError) throw new Error(window.devServerClearError);
          devServer = { ...devServer, logs: [] };
          return emitDevServer();
        case "workbench_preview_state":
          return structuredClone({
            ...workbenchPreview,
            plan: window.workbenchPreviewPlan ?? null,
            unsupportedReason: window.workbenchPreviewUnsupported ?? null,
          });
        case "start_workbench_preview": {
          window.workbenchPreviewRequests.push({ command, ...args });
          const plan = window.workbenchPreviewPlan;
          if (!plan) throw new Error("Nenhum projeto React com Vite foi detectado.");
          if (plan.revision !== args.revision) throw new Error("A configuração do projeto mudou.");
          if (!plan.trusted && !args.trust) throw new Error("Confirme a execução local antes de iniciar.");
          if (args.trust) plan.trusted = true;
          if (window.workbenchPreviewStartError) throw new Error(window.workbenchPreviewStartError);
          const port = window.workbenchPreviewPort ?? 54321;
          const baseUrl = window.workbenchPreviewBaseUrl ?? `http://127.0.0.1:${port}`;
          workbenchPreview = {
            repoPath: path,
            status: "running",
            baseUrl,
            port,
            token: window.workbenchPreviewToken ?? "mock-workbench-token",
            error: null,
            unsupportedReason: null,
            plan,
            logs: [
              { id: 1, stream: "system", text: "Iniciando prévia real…" },
              { id: 2, stream: "system", text: `Prévia real pronta em 127.0.0.1:${port}` },
            ],
          };
          return emitWorkbenchPreview();
        }
        case "stop_workbench_preview":
          window.workbenchPreviewRequests.push({ command });
          workbenchPreview = {
            ...workbenchPreview,
            status: "stopped",
            baseUrl: null,
            port: null,
            token: null,
            error: null,
            logs: [...workbenchPreview.logs, { id: workbenchPreview.logs.length + 1, stream: "system", text: "Prévia real encerrada." }],
          };
          return emitWorkbenchPreview();
        // `null` is a project without a list this can read.
        case "list_app_routes":
          return structuredClone(window.appRoutes ?? null);
        case "open_in_editor":
          window.openedInEditor.push(args);
          // The backend rejects with plain text.
          if (window.editorFailure) throw window.editorFailure;
          return null;
        case "list_repository_directory":
          if (relativePath === "") {
            const entries = [{ name: "src", directory: true }];
            if (window.configuredFile) entries.push({ name: window.configuredFile, directory: false });
            return { entries, truncated: false };
          }
          if (relativePath === "src") {
            return {
              entries: [
                { name: "components", directory: true },
                { name: "Card.tsx", directory: false },
              ],
              truncated: false,
            };
          }
          if (relativePath === "src/components") {
            return { entries: [{ name: "landing", directory: true }, { name: "ui", directory: true }], truncated: false };
          }
          if (relativePath === "src/components/landing") {
            return { entries: [{ name: "ChristmasScene.tsx", directory: false }], truncated: false };
          }
          if (relativePath === "src/components/ui") {
            return { entries: [{ name: "Button.tsx", directory: false }], truncated: false };
          }
          break;
        case "read_repository_file":
          if (relativePath === "src/Card.tsx" && window.cardSource === null) throw "Arquivo não encontrado.";
          if (relativePath === "src/Card.tsx") return window.cardSource ?? "export function Card() {\n  return <h1>Produtos</h1>;\n}\n";
          if (relativePath === "src/components/landing/ChristmasScene.tsx") {
            return "export function ChristmasScene() {\n  return <div />;\n}\n";
          }
          if (relativePath === "src/components/ui/Button.tsx") {
            return "export function Button() {\n  return <button />;\n}\n";
          }
          break;
        case "resolve_component_source": {
          if (window.resolvedComponentSources?.[args.componentName]) {
            return window.resolvedComponentSources[args.componentName];
          }
          if (args.importPath && !args.importPath.startsWith("@/") && !args.importPath.startsWith(".")) {
            return {
              displayPath: `node_modules/${args.importPath}/${args.componentName}.d.ts`,
              sourceKind: "dependency",
              content: `export declare function ${args.componentName}(): JSX.Element;\n`,
            };
          }
          if (args.filePath && args.filePath.startsWith("src/components/landing/")) {
            return { displayPath: args.filePath, sourceKind: "repository", content: null };
          }
          if (args.filePath === "src/components/ui/Button.tsx") {
            return { displayPath: args.filePath, sourceKind: "repository", content: null };
          }
          return { displayPath: args.filePath || args.importPath, sourceKind: "profile", content: null };
        }
        case "open_code_browser":
          window.browserRequests.push(args);
          // The Chrome of an attached session is replaced, so that session ends even without sharing.
          if ((args.share || sessions.get("code")?.devtoolsAttached) && sessions.delete("code")) {
            window.disconnections.push("sharing");
            listeners.get("acp:code")({ payload: { eventType: "disconnected", reason: "sharing" } });
          }
          browser = args;
          index = 0;
          history.splice(0, history.length, args.url);
          return { id: "browser-1", devtools: args.share, frame: frame() };
        case "share_code_browser":
          if (!browser || args.id !== "browser-1") break;
          window.browserRequests.push({ command: "share_code_browser", id: args.id });
          if (sessions.delete("code")) {
            listeners.get("acp:code")({ payload: { eventType: "disconnected", reason: "sharing" } });
          }
          browser = { ...browser, share: true };
          return { id: "browser-1", devtools: true, frame: frame() };
        case "compare_code_browser":
          if (args.reference.width !== browser.width || args.reference.height !== browser.height) break;
          if (window.comparisonError) throw new Error(window.comparisonError);
          window.manualReference = args.reference;
          return {image: frame().image, comparison:{reference: frame().image, checks:0,
            final:{width:browser.width,height:browser.height,pctAbove16:0,above16:0,total:748800,maeRgb:0,regions:[]}}};
        case "code_browser_action":
          if (!browser || args.id !== "browser-1") break;
          window.browserActions.push(args.action.kind);
          if (args.action.kind === "freezePicker") window.pickerFrozen = args.action.enabled;
          if (args.action.kind === "diagnostics" && args.action.clear) window.previewDiagnostics = [];
          if (args.action.kind === "frame" && window.frameFailures > 0) {
            window.frameFailures--;
            if (window.frameDelay) await window.frameDelay;
            throw new Error("O Chrome demorou a responder.");
          }
          if (args.action.kind === "frame" && window.liveImage) return { ...frame(), image: window.liveImage };
          if (args.action.kind === "resize") {
            browser.width = args.action.width;
            browser.height = args.action.height;
          } else if (args.action.kind === "navigate") {
            history.splice(++index, history.length, args.action.url);
          } else if (args.action.kind === "back") index--;
          else if (args.action.kind === "forward") index++;
          return frame();
        case "code_browser_viewports": {
          if (!browser || args.id !== "browser-1") break;
          (window.gridRequests ??= []).push(args.sizes);
          return args.sizes.map((size) => ({ ...frame(), ...size }));
        }
        case "capture_browser_to_canvas": {
          if (!browser || args.id !== "browser-1") break;
          const docId = "capture", frameId = "1:10";
          const root = {
            docId, id: frameId, nodeType: "FRAME", name: "Captura local",
            width: browser.width, height: browser.height, x: 0, y: 0, rotation: 0, opacity: 1, visible: true,
            fills: [], strokes: [], effects: [], children: [], boundVariables: {}, variantProperties: {},
          };
          const doc = {
            id: docId, name: "Captura local.fig", role: "screen", pages: [{ ...root, id: "0:1", nodeType: "CANVAS", name: "Telas", children: [root] }],
            images: {}, components: [], variableCollections: [], variables: [], nodeCount: 2,
          };
          workspace.documents.push(doc);
          workspace.history[docId] = { dirty: true, canUndo: true };
          return { workspace: structuredClone({ ...workspace, targetRepoPath: path }), docId, frameId, truncated: false };
        }
        case "inspect_code_browser_element": {
          if (!browser || args.id !== "browser-1") break;
          window.inspectedPoints.push(args);
          if (window.inspectFailure) throw new Error("Falha ao inspecionar o elemento.");
          const depth = args.ancestorDepth ?? 0;
          if (Array.isArray(window.mockInspectedElements)) {
            return window.mockInspectedElements[depth] ?? null;
          }
          const pageUrl = history[index] ?? browser.url;
          if (depth === 0) {
            return {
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
              // Looked up only for the chosen element.
              sourceLocation: `src/components/PrimaryButton.tsx${args.chosen ? ":42:7" : ""}`,
              rect: { x: 92, y: 126, width: 180, height: 48 },
              styles: {
                display: "inline-flex",
                color: "rgb(255, 255, 255)",
                backgroundColor: "rgb(72, 59, 232)",
                fontFamily: "Inter",
                fontSize: "14px",
                fontWeight: "600",
                padding: "10px 16px",
                borderRadius: "8px",
              },
              ancestorDepth: 0,
              hasParent: true,
              pageUrl,
            };
          }
          return {
            tag: "section",
            id: null,
            classes: ["checkout-card"],
            selector: "section.checkout-card",
            role: null,
            ariaLabel: null,
            testId: "checkout-card",
            textPreview: "Resumo do pedido Finalizar pedido",
            componentName: "CheckoutForm",
            componentStack: ["CheckoutForm", "CheckoutPage"],
            sourceLocation: `src/components/CheckoutForm.tsx${args.chosen ? ":18:5" : ""}`,
            rect: { x: 40, y: 80, width: 320, height: 200 },
            styles: {
              display: "flex",
              backgroundColor: "rgb(255, 255, 255)",
              padding: "24px",
              gap: "16px",
              borderRadius: "12px",
            },
            ancestorDepth: depth,
            hasParent: false,
            pageUrl,
          };
        }
        case "close_code_browser":
          if (args.id !== "browser-1") break;
          if (browser.share && sessions.delete("code")) {
            listeners.get("acp:code")({ payload: { eventType: "disconnected", reason: "closed" } });
          }
          browser = undefined;
          return;
      }
      window.unexpectedCommands.push({ command, args });
      throw new Error("Comando inesperado: " + command);
    },
  };

  // As in the backend, one thing at a time holds the turn: a request to an agent, an operation of a
  // task, or Chrome while it opens a page that the agent sees. Everything that would change the
  // project under it is refused.
  let turnHolder = null;
  const { invoke } = window.__TAURI_INTERNALS__;
  const refusals = {
    start_project: "Invalid input: Aguarde o agente antes de trocar de projeto.",
    set_target_repository: "ACP protocol error: Aguarde a execução atual.",
    set_active_design_system: "ACP protocol error: Aguarde a execução atual.",
    apply_shadcn_theme: "ACP protocol error: Aguarde a execução atual.",
    acp_send_prompt: "ACP protocol error: Já existe uma execução em andamento.",
    acp_connect: "ACP protocol error: Aguarde a execução atual.",
  };
  // Each one holds the turn too.
  const ofTasks = new Set(["init_project_git", "start_task", "open_task", "review_task", "conclude_task", "discard_task", "update_task",
    "resolve_task_conflict", "cancel_task_update", "go_back_in_task"]);
  for (const command of ofTasks) refusals[command] = "ACP protocol error: Aguarde a execução atual.";
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    const free = command === "apply_shadcn_theme" && !args.input.syncToCode && !args.saveDocuments;
    if (turnHolder && refusals[command] && !free) {
      throw turnHolder === "page" ? "O app está abrindo no navegador. Aguarde e tente de novo." : refusals[command];
    }
    const holds = command === "acp_send_prompt" ? "agent" : ofTasks.has(command) ? "task"
      : command === "open_code_browser" && (args.share || browser?.share || sessions.get("code")?.devtoolsAttached) ? "page" : null;
    if (!holds) return invoke(command, args);
    turnHolder = holds;
    try {
      if (holds === "page") await window.openingGate;
      return await invoke(command, args);
    } finally {
      turnHolder = null;
    }
  };
}
