# src-tauri/src/acp — Cliente ACP, Provedores e Permissões

Integra agentes externos via ACP v1 (stdio), isola arquivos do repositório e gerencia histórico, diagnóstico e skills locais.

## Mapa do módulo

- [mod.rs](mod.rs) — exports do módulo e constantes (`BRIDGE_TOKEN_ENV`, `DESIGN_PREFIX`).
- [protocol.rs](protocol.rs) — tipos JSON-RPC 2.0 ACP v1 (`AgentProvider`, `AcpHarnessConfig`, `PermissionMode`) e eventos.
- [providers.rs](providers.rs) — **Devin CLI**, **Claude Code**, **Codex** e **Personalizado**, fallback `npx`, `design_servers` e `has_model_arg`.
- [config_store.rs](config_store.rs) — `acp-config-v1.json` e confiança `npx` (`acp-adapter-trust-v1.json`).
- [client.rs](client.rs) — cliente assíncrono ACP, `authenticate`, streaming, `set_config_option`, permissões e `fs/*`.
- [files.rs](files.rs) — guardião do repositório (`scoped_entry`, `write_scoped_file`, `write_scoped_bytes`, `is_git_root`, `skill_entry`, `skill_file_entry`).
- [turn.rs](turn.rs) — prompts com alvo Figma, continuação e prévias `.figmify/preview-<id>.png`.
- [chat_history.rs](chat_history.rs) — `chats-v1/<repo-hash>/<mode>/` (`list_chat_history`, `load_chat_thread`, `save_chat_thread`, `rename_chat_thread`, `delete_chat_thread`).
- [details.rs](details.rs) e [inventory.rs](inventory.rs) — projeção somente leitura da sessão e inventário de skills/MCPs.
- [skills.rs](skills.rs) — verificações aprendidas (`skills-v1`) e `multi_pass`.
- [diagnostics.rs](diagnostics.rs) — `diagnose_agent` com ponte MCP descartável sobre `WorkspaceState::empty()` (`list_frames` → `"[]"`, sem projeto/amostra).
- [mock_agent.rs](mock_agent.rs), [mock_design.rs](mock_design.rs), [mock_preview.rs](mock_preview.rs) — simulador ACP offline.
- [tests.rs](tests.rs) — testes stdio ponta a ponta.

## Invariantes críticos

- **Isolamento e travas:** `Mode::Design` e `Mode::Code` isolam cliente, histórico e permissões (`ManagedAppState::turn`, um turno por vez). `acp_connect` recusa raiz do disco (`cwd.parent().is_none()`); `send_prompt` em `Mode::Code` toma `state.node_modules.try_lock_owned()` contra `dev_server`/`fast_refresh`.
- **Bloqueio de escrita e `taskKind`:** em `Mode::Design`, `fs.writeTextFile=false`, Claude recebe `disallowedTools` (`Bash`, `Edit`, `Write`, `NotebookEdit`) + `default` e Codex usa `INITIAL_AGENT_MODE=read-only`. `client.rs` aplica `config.env` **antes** de `launch.extra_env` para travas vencerem o ambiente da pessoa. `tokens_suggest` é somente leitura (sem `canvas_write`/MCP ao vivo), `tokens_configure` falha em **Designer**, e `design_diff`/`multi_pass` (`skills::multi_pass`) enriquecem o turno.
- **Arquivos (`files.rs`):** aceita absolutos só dentro do repositório, rejeita **todos** os symlinks (internos/quebrados) e arquivos especiais, bloqueia `:` e nomes protegidos com dobra Unicode (`is_protected`: `.git`, `.ssh`, `.devin`, `.claude`, `.codex`, `.vscode`, `.mcp.json`; exceção única: `skill_entry`/`skill_file_entry` para `.claude/skills/<id>/<relative>`) e grava via `fs_atomic::replace_file` (sem mutar hard links externos).
- **Privacidade.** `config_store.rs` grava atomicamente (`0600` em Unix) e omite `env` e `approveNpxFallback`. Persiste `Bypass` como `Manual` e guarda só SHA-256 e data em `acp-adapter-trust-v1.json`. Projete apenas os campos de `_meta` previstos em `details.rs`. Proteja variáveis de ambiente, URLs e argumentos de MCP e raciocínio bruto. `chat_history.rs` remove imagens base64 de capturas e comparações, mantendo o caminho da captura.
- Em **Desenvolvedor**, preserve a confirmação de `Manual` para `fs/write_text_file` delegado. [Permissões por provedor](../../../docs/code-e-agente.md)
- **MCPs do Design System (`providers::design_servers`):** aceita só pacotes pinados de `toolkit::active` ou `toolkit::market_servers` com correspondência exata por sessão, só em `Mode::Code` local, sem gravar configs do provedor.
- **Turnos, opções e skills:** `turn.rs` fixa alvo Figma e prévia no backend; `acp_set_config_option` proíbe `mode` e persiste `model` só fora do simulador, de Devin `--cloud` e de `--model` (`providers::has_model_arg`); `skills.rs` salva só contadores/prefs/timestamps (instruções só do código; simulador não aprende); turno vazio → `stopReason: "empty_response"`.

## Validação e skill

Skill: [`mcp-server-and-acp-change`](../../../.agents/skills/mcp-server-and-acp-change/SKILL.md).

```bash
pnpm test:rust
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib -- --ignored
```
