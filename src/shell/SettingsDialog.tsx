import { AgentDiagnostic } from "./AgentDiagnostic";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { McpActivity } from "./McpActivity";
import { QuestionDialog } from "./QuestionDialog";
import { ShieldAlert, X } from "lucide-react";
import {
  binaryMatchesProvider,
  presetConfig,
  PROVIDERS,
  resolveProvider,
} from "../agent/providers";
import {
  announcedMode,
  contextWindow,
  launchOptions,
  modelName,
  modelOption,
  permissionModesFor,
  permissionSettings,
} from "../agent/session";
import { CODE_EDITORS, type CodeEditor } from "../lib/codeEditor";
import type {
  AcpHarnessConfig,
  AcpSessionInfo,
  AgentPermissionMode,
  AgentProvider,
  DetectedAgent,
} from "../types";

const sections = ["Agente", "Design Systems"] as const;
export type SettingsSection = (typeof sections)[number];

interface SettingsDialogProps {
  open: boolean;
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  /** The section of the Design Systems, which saves by itself. It exists from the first visit until the dialog closes. */
  defaults: ReactNode;
  config: AcpHarnessConfig;
  session: AcpSessionInfo;
  detectedAgents: DetectedAgent[];
  onInspect: (docId: string, id: string) => void;
  onClose: () => void;
  onSave: (config: AcpHarnessConfig) => Promise<void>;
  /** The code editor of this computer, which is not part of what the form saves. */
  editor: CodeEditor | null;
  onEditor: (editor: CodeEditor) => void;
}

const PROVIDER_ORDER: AgentProvider[] = ["devin", "claude_code", "codex", "custom"];

function installHint(provider: AgentProvider): string {
  switch (provider) {
    case "devin":
      return "Instale o Devin CLI ou informe o caminho do executável abaixo.";
    case "claude_code":
      return "Instale claude-agent-acp (ou Node.js/npx) ou informe o caminho do executável abaixo.";
    case "codex":
      return "Instale codex-acp (ou Node.js/npx) ou informe o caminho do executável abaixo.";
    case "custom":
      return "Informe o caminho de qualquer binário compatível com ACP v1.";
  }
}

export function SettingsDialog({
  open,
  section,
  onSection,
  defaults,
  config,
  session,
  detectedAgents,
  onClose,
  onInspect,
  onSave,
  editor,
  onEditor,
}: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [visited, setVisited] = useState(false);
  const inDefaults = section === "Design Systems";
  const formId = useId();
  const initial = permissionSettings(config);
  const savedProvider = initial.provider;
  const savedApiKeyEnv = PROVIDERS[savedProvider].apiKeyEnv;

  const [provider, setProvider] = useState<AgentProvider>(savedProvider);
  const [binary, setBinary] = useState(config.binary);
  const [argsText, setArgsText] = useState(initial.args.join(" "));
  const [permissionMode, setPermissionMode] = useState<AgentPermissionMode>(initial.permissionMode ?? "manual");
  const [bypassConfirmed, setBypassConfirmed] = useState(false);
  const [npxConfirmed, setNpxConfirmed] = useState(false);
  const [model, setModel] = useState(config.model ?? "");
  const [agentType, setAgentType] = useState(config.agentType ?? "");
  const [useMock, setUseMock] = useState(config.useMockAgent);
  const [apiKey, setApiKey] = useState(savedApiKeyEnv ? config.env[savedApiKeyEnv] ?? "" : "");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialArgsText = initial.args.join(" ");
  // The confirmations are not here: they only allow saving.
  const unsaved =
    provider !== savedProvider ||
    binary !== config.binary ||
    argsText !== initialArgsText ||
    permissionMode !== (initial.permissionMode ?? "manual") ||
    model !== (config.model ?? "") ||
    agentType !== (config.agentType ?? "") ||
    useMock !== config.useMockAgent ||
    apiKey !== (savedApiKeyEnv ? config.env[savedApiKeyEnv] ?? "" : "");
  const hasDraft = useRef(unsaved);
  hasDraft.current = unsaved;
  /** Until the answer nobody knows whether the draft was saved, so nothing changes it and nothing closes the dialog. */
  const isSaving = useRef(saving);
  isSaving.current = saving;
  /** What waits for the person to give up the draft. */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  /** Every way out but **Cancelar**, which already says it, and saving. */
  const leave = useCallback((go: () => void) => {
    if (isSaving.current) return;
    if (hasDraft.current) setLeaving(() => go);
    else go();
  }, []);
  const close = useCallback(() => dialogRef.current?.close(), []);
  const args =
    provider === savedProvider && argsText === initialArgsText
      ? initial.args
      : argsText.trim().split(/\s+/).filter(Boolean);
  const draftBinary = provider === "devin" ? binary.trim() || "devin" : binary.trim();
  const draft: AcpHarnessConfig = {
    ...config,
    provider,
    binary: draftBinary,
    args,
    useMockAgent: useMock,
    permissionMode,
  };
  const launch = launchOptions(draft);
  const permissions = permissionSettings(draft);
  const permissionArg = permissions.args.length !== args.length;
  const providerMeta = PROVIDERS[provider];
  const modeMeta = permissionModesFor(provider);
  const detected = provider === "custom"
    ? undefined
    : detectedAgents.find((agent) => agent.provider === provider);
  const binaryOverride = binary.trim().length > 0;
  const requiresNpxApproval =
    !useMock && Boolean(detected?.usesNpxFallback) && !detected?.npxTrusted && !binaryOverride;
  const mustConfirmNpx = requiresNpxApproval && !npxConfirmed;
  const mustConfirm = permissions.permissionMode === "bypass" && !bypassConfirmed;
  const missingCustomBinary = !useMock && provider === "custom" && !binary.trim();
  const currentMode = announcedMode(session);
  const modelArg = launch.devin && args.some((arg) => arg === "--model" || arg.startsWith("--model="));
  const typeArg = launch.devin && args.some((arg) => arg === "--agent-type" || arg.startsWith("--agent-type="));
  const models =
    open &&
    session.connected &&
    !session.isMock &&
    !launch.cloud &&
    provider === resolveProvider(config) &&
    binary === config.binary
      ? modelOption(session)?.choices
      : undefined;

  // Every update of the workspace brings another object, also while an agent works, and the draft must not go with it.
  const content = JSON.stringify([
    savedProvider, config.binary, initial.args, initial.permissionMode, config.model, config.agentType,
    config.useMockAgent, savedApiKeyEnv && config.env[savedApiKeyEnv],
  ]);
  useEffect(() => {
    setProvider(savedProvider);
    setBinary(config.binary);
    setArgsText(initial.args.join(" "));
    setPermissionMode(initial.permissionMode ?? "manual");
    setBypassConfirmed(false);
    setNpxConfirmed(false);
    setModel(config.model ?? "");
    setAgentType(config.agentType ?? "");
    setUseMock(config.useMockAgent);
    setApiKey(savedApiKeyEnv ? config.env[savedApiKeyEnv] ?? "" : "");
  }, [content, open]);

  useEffect(() => {
    setBypassConfirmed(false);
  }, [provider, argsText, binary, permissionMode, useMock]);

  useEffect(() => {
    setNpxConfirmed(false);
  }, [provider, binary, useMock]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      setError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => setVisited((before) => open && (before || inDefaults)), [open, inDefaults]);

  // Fallback for light-dismiss in engines (e.g. WebKit/Safari) without native closedby support
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      setLeaving(null);
      onClose();
    };
    // Escape and, where `closedby` exists, a click outside.
    const handleCancel = (event: Event) => {
      if (event.target !== dialog || !(hasDraft.current || isSaving.current)) return;
      event.preventDefault();
      leave(close);
    };
    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("cancel", handleCancel);

    let cleanupFallback: (() => void) | undefined;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        // A click in a dialog over this one arrives here too.
        if (e.target !== dialog) return false;
        const r = dialog.getBoundingClientRect();
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        );
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) leave(close);
      };
      dialog.addEventListener("pointerdown", onDown);
      dialog.addEventListener("pointerup", onUp);
      cleanupFallback = () => {
        dialog.removeEventListener("pointerdown", onDown);
        dialog.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("cancel", handleCancel);
      cleanupFallback?.();
    };
  }, [onClose, leave, close]);

  const handleProviderChange = (nextProvider: AgentProvider) => {
    if (nextProvider === provider) return;
    const nextDetected =
      nextProvider === "custom"
        ? undefined
        : detectedAgents.find((agent) => agent.provider === nextProvider);
    const currentDraft: AcpHarnessConfig = {
      ...config,
      provider,
      binary: draftBinary,
      args,
      permissionMode,
      model: model.trim() || null,
      agentType: provider === "devin" ? agentType.trim() || null : null,
      useMockAgent: useMock,
      env: {},
    };
    const next = presetConfig(nextProvider, currentDraft, nextDetected);
    setProvider(nextProvider);
    setBinary(next.binary);
    setArgsText(next.args.join(" "));
    setPermissionMode(next.permissionMode ?? "manual");
    setModel(next.model ?? "");
    setAgentType(next.agentType ?? "");
    // Never carry credentials across providers; only restore the saved key when returning to the saved provider.
    setApiKey(nextProvider === savedProvider && savedApiKeyEnv ? config.env[savedApiKeyEnv] ?? "" : "");
    setBypassConfirmed(false);
    setNpxConfirmed(false);
  };

  const handleBinaryChange = (nextBinary: string) => {
    setBinary(nextBinary);
    if (nextBinary.trim() && !binaryMatchesProvider(nextBinary, provider)) {
      setProvider("custom");
      setApiKey("");
      setAgentType("");
      setBypassConfirmed(false);
      setNpxConfirmed(false);
    }
  };

  function buildConfig(): AcpHarnessConfig {
    const switchedProvider = provider !== savedProvider;
    const env: Record<string, string> = switchedProvider ? {} : { ...config.env };
    const apiKeyEnv = providerMeta.apiKeyEnv;
    if (apiKeyEnv) {
      if (apiKey.trim()) {
        env[apiKeyEnv] = apiKey.trim();
      } else {
        delete env[apiKeyEnv];
      }
    }
    return {
        provider,
        binary: draft.binary,
        args: permissions.args,
        ...(permissions.permissionMode && { permissionMode: permissions.permissionMode }),
        model: modelArg || launch.cloud ? null : model.trim() || null,
        agentType: provider !== "devin" || typeArg || launch.cloud ? null : agentType.trim() || null,
        useMockAgent: useMock,
        env,
        ...(requiresNpxApproval && npxConfirmed && { approveNpxFallback: true }),
    };
  }

  /** What had the focus, which the browser takes away from a disabled field. */
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    if (saving) return;
    if (dialogRef.current?.open && focused.current instanceof HTMLElement) focused.current.focus();
    focused.current = null;
  }, [saving]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || mustConfirm || mustConfirmNpx || permissions.invalid || missingCustomBinary) {
      return;
    }
    focused.current = document.activeElement;
    setSaving(true);
    setError(null);
    try {
      await onSave(buildConfig());
      dialogRef.current?.close();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="braid-dialog"
      // The same height in every section, also in the one without a footer.
      style={{ maxWidth: "min(860px, calc(100vw - 32px))", height: 840 }}
      // Chromium closes at the third Escape in a row even if the page refuses, so `cancel` alone is not enough while saving.
      {...({ closedby: saving ? "none" : "any" } as Record<string, string>)}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-line px-5 py-4">
        <h1 id={titleId} className="text-sm font-semibold text-ink">
          Configurações
        </h1>
        <button
          type="button"
          aria-label="Fechar configurações"
          disabled={saving}
          onClick={() => leave(close)}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-ink disabled:opacity-45"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex min-h-0 flex-auto">
      <div role="group" aria-label="Seções de Configurações" className="flex w-40 shrink-0 flex-col gap-1 border-r border-line bg-workspace p-3 text-xs">
        {sections.map((name) => (
          <button key={name} type="button" aria-pressed={section === name} disabled={saving} onClick={() => onSection(name)}
            className="disabled:opacity-45 rounded-md px-3 py-2 text-left font-medium text-muted hover:bg-hover hover:text-ink aria-pressed:bg-selected aria-pressed:text-accent">
            {name}
          </button>
        ))}
      </div>
      {/* Only hidden, so that what was typed stays. */}
      <div hidden={inDefaults} className="braid-scroll min-w-0 flex-auto space-y-4 overflow-y-auto p-5 text-xs">
      {/* Apart from the form, which may be waiting for something about the agent. */}
      <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-workspace p-3">
        <div>
          <label htmlFor="cfg-editor" className="font-semibold text-ink">Editor de código</label>
          <p id="cfg-editor-help" className="mt-0.5 text-[11px] text-muted">
            Usado por <strong className="font-medium">Abrir no editor</strong>. A escolha vale neste computador, sem salvar a configuração do agente.
          </p>
        </div>
        <select
          id="cfg-editor"
          aria-describedby="cfg-editor-help"
          value={editor ?? ""}
          onChange={(event) => onEditor(event.target.value as CodeEditor)}
          className="min-w-32 rounded-lg border border-edge bg-panel px-2.5 py-1.5 font-medium text-ink"
        >
          {!editor && <option value="" disabled>Não escolhido</option>}
          {CODE_EDITORS.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <form id={formId} onSubmit={handleSubmit}>
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        {session.connected && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-selected px-3 py-2 text-accent">
            <strong>Sessão atual · {modelName(session) ?? "Modelo não informado"}</strong>
            <span>{session.isMock ? "Sem inferência" : contextWindow(session)?.label ?? "Contexto não informado"}</span>
            {currentMode && <span>Modo anunciado · {currentMode}</span>}
          </div>
        )}

        <fieldset className="space-y-2">
          <legend className="font-semibold text-ink">Agente de código</legend>
          <div
            role="radiogroup"
            aria-label="Agente de código"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
            {PROVIDER_ORDER.map((id) => {
              const meta = PROVIDERS[id];
              const selected = provider === id;
              const info = id === "custom" ? undefined : detectedAgents.find((a) => a.provider === id);
              return (
                <label
                  key={id}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
                    selected
                      ? "border-accent/70 bg-selected/60 text-ink"
                      : "border-line bg-workspace text-body hover:border-edge"
                  }`}
                >
                  <input
                    type="radio"
                    name="acp-provider"
                    value={id}
                    checked={selected}
                    onChange={() => handleProviderChange(id)}
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <span className="truncate">{meta.label}</span>
                      {info && (
                        <span
                          aria-hidden="true"
                          className={`size-1.5 shrink-0 rounded-full ${
                            info.adapterPath
                              ? "bg-success"
                              : info.usesNpxFallback
                                ? "bg-accent"
                                : "bg-warning"
                          }`}
                        />
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-snug text-muted">{meta.description}</p>
                  </div>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="space-y-2 rounded-xl border border-line bg-workspace p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-body">Status · {providerMeta.label}</span>
            {provider === "custom" ? (
              <span
                className={`max-w-[65%] truncate rounded-full px-2 py-0.5 font-mono text-[10px] ${
                  binary.trim()
                    ? "bg-selected text-accent"
                    : "bg-warning/8 text-warning"
                }`}
              >
                {binary.trim() ? "Executável manual" : "Informe o executável"}
              </span>
            ) : detected?.adapterPath ? (
              <span
                title={detected.adapterPath}
                className="max-w-[65%] truncate rounded-full bg-success/8 px-2 py-0.5 font-mono text-[10px] text-success"
              >
                Detectado: {detected.adapterPath}
              </span>
            ) : binaryOverride && provider !== "devin" ? (
              <span
                title={binary.trim()}
                className="max-w-[65%] truncate rounded-full bg-selected px-2 py-0.5 font-mono text-[10px] text-accent"
              >
                Executável manual
              </span>
            ) : detected?.usesNpxFallback ? (
              <span
                title={detected.npxPackage ?? undefined}
                className="max-w-[65%] truncate rounded-full bg-selected px-2 py-0.5 font-mono text-[10px] text-accent"
              >
                Via npx ({detected.npxPackage})
              </span>
            ) : (
              <span className="max-w-[65%] truncate rounded-full bg-warning/8 px-2 py-0.5 font-mono text-[10px] text-warning">
                Não encontrado no PATH
              </span>
            )}
          </div>

          {detected?.usesNpxFallback && !detected.adapterPath && (
            <p className="text-[11px] text-body">
              {detected.cliPath ? "CLI local detectada" : "Sem CLI local — use chave de API ou faça login"}
            </p>
          )}

          <p className="text-[11px] text-muted">
            {provider === "devin"
              ? <>O Braid usa <code>devin acp</code> por padrão. Trocar de agente ou alterar os argumentos fecha o navegador local.</>
              : provider === "custom"
                ? "Os argumentos são enviados literalmente ao binário informado. Trocar de agente ou alterar os argumentos fecha o navegador local."
                : detected?.adapterPath
                  ? "Adaptador ACP local pronto. Trocar de agente ou alterar os argumentos fecha o navegador local."
                  : detected?.usesNpxFallback
                    ? binaryOverride
                      ? "Executável ACP manual informado — substitui o fallback via npx. Trocar de agente ou alterar os argumentos fecha o navegador local."
                      : detected.npxTrusted
                        ? <>Pacote <code>{detected.npxPackage}</code> já aprovado para execução via npx. Trocar de agente ou alterar os argumentos fecha o navegador local.</>
                        : "O adaptador local não foi encontrado. Confirme o fallback via npx abaixo ou informe o caminho de um executável."
                    : `${installHint(provider)} Login: ${providerMeta.loginHint}.`}
          </p>

          {requiresNpxApproval && detected?.npxPackage && (
            <div className="space-y-2 rounded-lg border border-warning/35 bg-warning/10 p-2.5 text-warning">
              <p className="text-[11px]">
                O Braid executará o comando:
              </p>
              <pre className="overflow-x-auto rounded bg-panel px-2 py-1.5 font-mono text-[11px] text-ink">
                <code>npx -y {detected.npxPackage}</code>
              </pre>
              <label className="flex cursor-pointer items-start gap-2 font-medium">
                <input
                  type="checkbox"
                  required
                  checked={npxConfirmed}
                  onChange={(e) => setNpxConfirmed(e.target.checked)}
                  className="mt-0.5 size-4 shrink-0"
                />
                <span>Confirmo executar {detected.npxPackage} via npx</span>
              </label>
            </div>
          )}
        </div>

        {open && <AgentDiagnostic config={buildConfig()} disabled={saving || missingCustomBinary || permissions.invalid || mustConfirm} />}

        <label className="flex items-start gap-2.5 rounded-xl border border-line bg-workspace p-3">
          <input
            type="checkbox"
            autoFocus
            checked={useMock}
            onChange={(e) => setUseMock(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded"
          />
          <div>
            <div className="font-semibold text-ink">
              Usar simulador local
            </div>
            <p className="mt-0.5 text-[11px] text-muted">
              Teste o fluxo sem credenciais do agente. O simulador pode solicitar permissões e gravar arquivos.
            </p>
          </div>
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="cfg-binary" className="block font-medium text-body">
              Executável ACP
            </label>
            <input
              id="cfg-binary"
              value={binary}
              onChange={(e) => handleBinaryChange(e.target.value)}
              disabled={useMock}
              placeholder={
                provider === "devin"
                  ? "devin"
                  : provider === "claude_code"
                    ? "Auto (claude-agent-acp / npx)"
                    : provider === "codex"
                      ? "Auto (codex-acp / npx)"
                      : "/caminho/para/agente-acp"
              }
              className="mt-1 w-full rounded-lg border border-line bg-workspace px-2.5 py-2 font-mono text-xs text-ink disabled:opacity-45"
            />
            {missingCustomBinary && (
              <p className="mt-1 text-[11px] text-warning">
                Informe o caminho do executável ACP personalizado.
              </p>
            )}
          </div>

          <div>
            <label htmlFor="cfg-args" className="block font-medium text-body">
              Argumentos
            </label>
            <input
              id="cfg-args"
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              disabled={useMock}
              placeholder={provider === "devin" ? "acp" : "Opcional"}
              className="mt-1 w-full rounded-lg border border-line bg-workspace px-2.5 py-2 font-mono text-xs text-ink disabled:opacity-45"
            />
          </div>

          <div className={provider === "devin" ? "" : "sm:col-span-2"}>
            <label htmlFor="cfg-model" className="block font-medium text-body">
              Modelo solicitado {provider === "devin" && <code>--model</code>}
            </label>
            <input
              id="cfg-model"
              list="cfg-models"
              value={modelArg || launch.cloud ? "" : model}
              onChange={(e) => setModel(e.target.value)}
              disabled={useMock || modelArg || launch.cloud}
              placeholder={modelArg ? "Definido nos argumentos" : "Padrão do agente"}
              className="mt-1 w-full rounded-lg border border-line bg-workspace px-2.5 py-2 font-mono text-xs text-ink disabled:opacity-45"
            />
            <datalist id="cfg-models">
              {models?.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.name}</option>
              ))}
            </datalist>
          </div>

          {provider === "devin" && (
            <div>
              <label htmlFor="cfg-agent-type" className="block font-medium text-body">
                Tipo de agente <code>--agent-type</code>
              </label>
              <input
                id="cfg-agent-type"
                list="cfg-agent-types"
                value={typeArg || launch.cloud ? "" : agentType}
                onChange={(e) => setAgentType(e.target.value)}
                disabled={useMock || typeArg || launch.cloud}
                placeholder={typeArg ? "Definido nos argumentos" : "Padrão do agente"}
                className="mt-1 w-full rounded-lg border border-line bg-workspace px-2.5 py-2 font-mono text-xs text-ink disabled:opacity-45"
              />
              <datalist id="cfg-agent-types">
                {launch.devin && ["review", "summarizer", "codemap", "lister"].map((type) => <option key={type} value={type} />)}
              </datalist>
            </div>
          )}
        </div>

        {launch.cloud && (
          <p className="text-warning">O Devin Cloud ignora as opções locais de modelo e tipo de agente. Consulte os valores da sessão após conectar.</p>
        )}

        <section className="space-y-2 rounded-xl border border-line bg-workspace p-3">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="cfg-permission" className="font-semibold text-ink">Modo de permissão</label>
            <select
              id="cfg-permission"
              aria-describedby="cfg-permission-help"
              value={permissions.permissionMode ?? ""}
              disabled={!permissions.permissionMode || permissionArg}
              onChange={(event) => setPermissionMode(event.target.value as AgentPermissionMode)}
              className="min-w-32 rounded-lg border border-edge bg-panel px-2.5 py-1.5 font-medium text-ink disabled:opacity-60"
            >
              {!permissions.permissionMode && <option value="">Indisponível</option>}
              {Object.entries(modeMeta).map(([value, mode]) => (
                <option key={value} value={value}>{mode.label}</option>
              ))}
            </select>
          </div>
          <div id="cfg-permission-help" className="space-y-1 text-[11px] leading-relaxed text-muted">
            {permissions.invalid ? (
              <p role="alert" className="text-danger">Remova o argumento <code>--permission-mode</code> duplicado ou inválido para escolher o modo aqui.</p>
            ) : permissions.permissionMode ? (
              <>
                {permissionArg && (
                  <p>Modo definido em Argumentos. Ao salvar, o Braid transfere <code>--permission-mode</code> para este seletor.</p>
                )}
                <p className={permissions.permissionMode === "bypass" ? "text-warning" : "text-body"}>
                  {modeMeta[permissions.permissionMode].description}
                </p>
                <p>
                  {provider === "devin"
                    ? "Vale em Designer e Desenvolvedor até fechar o Braid. A configuração global do Devin permanece igual."
                    : "Vale até fechar o Braid. No Designer, a escrita no repositório permanece bloqueada para isolar o design."}
                </p>
                {permissions.permissionMode === "bypass" && (
                  <p className="font-medium text-warning">Ao trocar de repositório, a permissão volta a Manual.</p>
                )}
                {permissions.permissionMode !== initial.permissionMode && (
                  <p>Alterar só o modo mantém a página e o histórico visíveis. O próximo pedido de cada chat inicia uma nova sessão sem o contexto anterior.</p>
                )}
              </>
            ) : provider === "custom" ? (
              <p>Indisponível para agentes personalizados. Configure as permissões diretamente na CLI.</p>
            ) : (
              <p>Disponível com agente local, sem simulador, <code>--cloud</code> ou <code>--sandbox</code>.</p>
            )}
          </div>
          {permissions.permissionMode === "bypass" && (
            <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-warning/10 p-2.5 font-medium text-warning">
              <input
                type="checkbox"
                required
                checked={bypassConfirmed}
                onChange={(e) => setBypassConfirmed(e.target.checked)}
                className="mt-0.5 size-4 shrink-0"
              />
              <span>
                {provider === "devin"
                  ? "Confirmo o uso de Bypass em Designer e Desenvolvedor, inclusive para comandos e alterações de arquivos sem aprovação prévia."
                  : "Confirmo o uso de Bypass em Desenvolvedor, inclusive para comandos e alterações de arquivos sem aprovação prévia."}
              </span>
              <ShieldAlert size={16} className="shrink-0" aria-hidden="true" />
            </label>
          )}
        </section>

        {open && <McpActivity onInspect={(docId, id) => leave(() => onInspect(docId, id))} />}

        {providerMeta.apiKeyEnv && (
          <div>
            <label htmlFor="cfg-apikey" className="block font-medium text-body">
              <code>{providerMeta.apiKeyEnv}</code> {provider === "codex"
                ? "(opcional — sem ela, a conta é pedida ao conectar)"
                : <>(opcional — usa <code>{providerMeta.loginHint}</code> se vazio)</>}
            </label>
            <input
              id="cfg-apikey"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              disabled={useMock}
              placeholder={provider === "codex"
                ? "Deixe vazio para entrar na conta pelo Braid"
                : `Deixe vazio para usar sessão autenticada (${providerMeta.loginHint})`}
              className="mt-1 w-full rounded-lg border border-line bg-workspace px-2.5 py-2 font-mono text-xs text-ink disabled:opacity-45"
            />
          </div>
        )}
      </fieldset>
      </form>
      </div>
      {open && (visited || inDefaults) && (
        <div hidden={!inDefaults} className="braid-scroll min-w-0 flex-auto overflow-y-auto">{defaults}</div>
      )}
      </div>
      <footer hidden={inDefaults} className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3">
        {error && <p role="alert" className="mr-auto min-w-0 break-words text-xs text-danger">{error}</p>}
        <button
          type="button"
          disabled={saving}
          onClick={close}
          className="min-h-8 shrink-0 rounded-lg border border-line px-3.5 py-1.5 text-xs text-body hover:bg-surface disabled:opacity-45"
        >
          Cancelar
        </button>
        <button
          type="submit"
          form={formId}
          disabled={saving || mustConfirm || mustConfirmNpx || permissions.invalid || missingCustomBinary}
          className="min-h-8 shrink-0 rounded-lg bg-action px-4 py-1.5 text-xs font-semibold text-white hover:bg-action-hover disabled:opacity-45"
        >
          {saving ? "Salvando…" : "Salvar configuração"}
        </button>
      </footer>
      {leaving && (
        <QuestionDialog
          title="Descartar as alterações do agente?"
          actions={[{ label: "Descartar", choose: () => { setLeaving(null); leaving(); } }]}
          onCancel={() => setLeaving(null)}
        >
          O que você mudou em <strong>Agente</strong> ainda não foi salvo.
        </QuestionDialog>
      )}
    </dialog>
  );
}
