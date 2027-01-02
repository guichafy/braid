import type {
  AcpHarnessConfig,
  AcpSessionInfo,
  AgentPermissionMode,
  AgentProvider,
  DetectedAgent,
} from "../types/index.ts";

export interface ProviderMeta {
  id: AgentProvider;
  label: string;
  description: string;
  apiKeyEnv: string | null;
  loginHint: string;
}

export const PROVIDERS = {
  devin: {
    id: "devin",
    label: "Devin CLI",
    description: "Executa o Devin via ACP local ou --cloud.",
    apiKeyEnv: "WINDSURF_API_KEY",
    loginHint: "devin auth login",
  },
  claude_code: {
    id: "claude_code",
    label: "Claude Code",
    description: "Agente da Anthropic. O Braid instala o que faltar.",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    loginHint: "claude login",
  },
  codex: {
    id: "codex",
    label: "Codex",
    description: "Agente da OpenAI. O Braid instala o que faltar.",
    apiKeyEnv: "CODEX_API_KEY",
    loginHint: "Entrar no Codex, no chat do Braid",
  },
  custom: {
    id: "custom",
    label: "Personalizado",
    description: "Executa qualquer binário compatível com ACP v1.",
    apiKeyEnv: null,
    loginHint: "Verifique a CLI configurada",
  },
} satisfies Record<AgentProvider, ProviderMeta>;

function binaryStemLower(binary: string): string | null {
  const trimmed = binary.trim();
  if (!trimmed) return null;
  // Split on both separators so Windows-style paths classify identically on every OS.
  const fileName = trimmed.split(/[/\\]/).at(-1);
  if (!fileName) return null;
  return fileName.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}

export function resolveProvider(
  config: Pick<AcpHarnessConfig, "provider" | "binary" | "args">,
): AgentProvider {
  if (config.provider != null) return config.provider;
  const stem = binaryStemLower(config.binary);
  if (!stem) return "custom";
  if (stem === "devin" && config.args.includes("acp")) return "devin";
  if (stem === "claude-agent-acp" || stem === "claude-code-acp") return "claude_code";
  if (stem === "codex-acp") return "codex";
  return "custom";
}

export function binaryMatchesProvider(binary: string, provider: AgentProvider): boolean {
  if (provider === "custom") return true;
  const stem = binaryStemLower(binary);
  if (!stem) return false;
  if (provider === "devin") return stem === "devin";
  if (provider === "claude_code") return stem === "claude-agent-acp" || stem === "claude-code-acp";
  return stem === "codex-acp";
}

const hasCloudArg = (args: string[]) => args.some((arg) => arg === "--cloud" || arg.startsWith("--cloud="));

export function isDevinCloud(
  config: Pick<AcpHarnessConfig, "provider" | "binary" | "args" | "useMockAgent">,
): boolean {
  return !config.useMockAgent && resolveProvider(config) === "devin" && hasCloudArg(config.args);
}

export function isDevinSandbox(
  config: AcpHarnessConfig,
): boolean {
  return (
    !config.useMockAgent &&
    resolveProvider(config) === "devin" &&
    (config.args.some((arg) => arg === "--sandbox" || arg.startsWith("--sandbox="))
      || Boolean(config.env?.DEVIN_SANDBOX ?? config.devinSandboxEnv))
  );
}

/** Runs in this computer and reads its files. With `--sandbox` too, which is only for the commands of the agent. */
export function isLocalDevin(config: Parameters<typeof isDevinCloud>[0]): boolean {
  return !config.useMockAgent && resolveProvider(config) === "devin" && !hasCloudArg(config.args);
}

/** Whether what starts is a Devin that runs what the repository configures, also as another provider. The same rule
 *  as `runs_devin_repository` in `src-tauri/src/acp/providers.rs`. */
export function runsDevinRepository(config: Parameters<typeof isDevinCloud>[0]): boolean {
  return isLocalDevin(config) || isLocalDevin({ ...config, provider: undefined });
}

/** Nothing that the person turned on is sent to it. The same rule as `refuses_items` in
 *  `src-tauri/src/acp/providers.rs`: another provider can have the same program. */
export function refusesItems(config: AcpHarnessConfig): boolean {
  return config.useMockAgent
    || [config, { ...config, provider: undefined }].some((agent) => isDevinCloud(agent) || isDevinSandbox(agent));
}

/** The same text as `AppError::CodexSignIn` in `src-tauri/src/error.rs`. */
export const CODEX_SIGN_IN = "Entre na sua conta do Codex pelo Braid para continuar.";

export const isCodexSignIn = (error: unknown) => String(error).includes(CODEX_SIGN_IN);

/** The same text as `AppError::DevinRepository` in `src-tauri/src/error.rs`. */
export const DEVIN_REPOSITORY = "Este repositório configura o Devin. Confirme antes de conectar.";

export const isDevinRepository = (error: unknown) => String(error).includes(DEVIN_REPOSITORY);

/** The same text as `AppError::SessionGone` in `src-tauri/src/error.rs`. Nobody read the request. */
export const SESSION_GONE = "A sessão do agente não existe mais. Envie o pedido de novo.";

export const isSessionGone = (error: unknown) => String(error).includes(SESSION_GONE);

/** The inventory starts Devin again, and is refused like a connection. */
export const DEVIN_NOT_ASKED = "O Braid não consultou o Devin porque este repositório precisa do seu aceite.";

/** Codex uses the key of the settings, and not the account of the person. */
export function usesCodexKey(
  config: Pick<AcpHarnessConfig, "provider" | "binary" | "args" | "useMockAgent" | "env">,
): boolean {
  return (
    !config.useMockAgent &&
    resolveProvider(config) === "codex" &&
    ["CODEX_API_KEY", "OPENAI_API_KEY"].some((name) => !!config.env?.[name]?.trim())
  );
}

export function asksForCodexAccount(config: Parameters<typeof usesCodexKey>[0]): boolean {
  return !config.useMockAgent && resolveProvider(config) === "codex" && !usesCodexKey(config);
}

export function presetConfig(
  provider: AgentProvider,
  previous: AcpHarnessConfig,
  detected?: DetectedAgent,
): AcpHarnessConfig {
  const previousProvider = resolveProvider(previous);
  const nextPermission: AgentPermissionMode =
    previousProvider !== "custom" && previous.permissionMode && previous.permissionMode !== "bypass"
      ? previous.permissionMode
      : "manual";
  const base = {
    provider,
    model: previousProvider === provider ? previous.model : null,
    agentType: null as string | null,
    useMockAgent: previous.useMockAgent,
    env: previousProvider === provider ? { ...previous.env } : {},
  };

  if (provider === "devin") {
    const devinBinary =
      detected && detected.provider === "devin" ? detected.adapterPath ?? "devin" : "devin";
    return {
      ...base,
      binary: devinBinary,
      args: ["acp"],
      permissionMode: nextPermission,
      agentType: previousProvider === "devin" ? previous.agentType : null,
    };
  }

  if (provider === "claude_code" || provider === "codex") {
    return {
      ...base,
      binary: "",
      args: [],
      permissionMode: nextPermission,
    };
  }

  return {
    ...base,
    binary: previousProvider === "custom" ? previous.binary : "",
    args: previousProvider === "custom" ? [...previous.args] : [],
  };
}

/** The name of the product. An adapter announces the one of its package, so only a custom agent names itself. */
export function agentDisplayName(
  config: AcpHarnessConfig,
  session?: Pick<AcpSessionInfo, "connected" | "isMock" | "agentName">,
): string {
  if (session?.connected ? session.isMock : config.useMockAgent) return "Simulador local";
  const provider = resolveProvider(config);
  const announced = provider === "custom" && session?.connected && session.agentName?.trim();
  return announced || PROVIDERS[provider].label;
}

export function canShareCodeBrowser(config: AcpHarnessConfig): boolean {
  return !config.useMockAgent && !isDevinCloud(config);
}

/** The others only have what the session received. */
export function supportsLocalInventory(config: AcpHarnessConfig): boolean {
  return isLocalDevin(config);
}
