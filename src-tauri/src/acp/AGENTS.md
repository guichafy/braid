# src-tauri/src/acp — Cliente ACP, Provedores e Permissões

Integra agentes externos via ACP v1 (stdio), isola arquivos do repositório e gerencia histórico, diagnóstico e skills locais.

## Mapa do módulo

- [mod.rs](mod.rs) — exports do módulo e constantes (`BRIDGE_TOKEN_ENV`, `DESIGN_PREFIX`).
- [protocol.rs](protocol.rs) — tipos JSON-RPC 2.0 ACP v1 (`AgentProvider`, `AcpHarnessConfig`, `PermissionMode`) e eventos.
- [providers.rs](providers.rs) — **Devin CLI**, **Claude Code**, **Codex** e **Personalizado**, fallback `npx`, `refuses_items`, `takes_only_servers` e `has_model_arg`.
- [isolation.rs](isolation.rs) — ambiente, argumentos e parâmetros de `session/new` que deixam a configuração pessoal fora da sessão, inclusive as regras de permissão. No Claude Code e no Codex, a do projeto também fica fora.
- [devin_repository.rs](devin_repository.rs) — o que o repositório faria o Devin local executar, com o hash e o aceite.
- [sign_in.rs](sign_in.rs) — `acp_sign_in` e `acp_cancel_sign_in`: login do Codex na pasta do app, um por vez.
- [config_store.rs](config_store.rs) — `acp-config-v1.json` e confiança `npx` (`acp-adapter-trust-v1.json`).
- [client.rs](client.rs) — cliente assíncrono ACP, `authenticate`, streaming, `set_config_option`, permissões e `fs/*`.
- [files.rs](files.rs) — guardião do repositório (`scoped_entry`, `write_scoped_file`, `write_scoped_bytes`, `is_git_root`, `agent_entry`).
- [turn.rs](turn.rs) — prompts com alvo Figma, continuação e prévias `.braid/preview-<id>.png`.
- [chat_history.rs](chat_history.rs) — `chats-v1/<repo-hash>/<mode>/` (`list_chat_history`, `load_chat_thread`, `save_chat_thread`, `rename_chat_thread`, `delete_chat_thread`).
- [details.rs](details.rs) e [inventory.rs](inventory.rs) — projeção somente leitura da sessão e inventário de skills/MCPs do Devin local.
- [skills.rs](skills.rs) — verificações aprendidas (`skills-v1`) e `multi_pass`.
- [diagnostics.rs](diagnostics.rs) — `diagnose_agent` com ponte MCP descartável sobre `WorkspaceState::empty()` (`list_frames` → `"[]"`, sem projeto/amostra).
- [mock_agent.rs](mock_agent.rs), [mock_design.rs](mock_design.rs), [mock_preview.rs](mock_preview.rs) — simulador ACP offline.
- [tests.rs](tests.rs) — testes stdio ponta a ponta.

## Invariantes críticos

- **Isolamento e travas:** `Mode::Design` e `Mode::Code` isolam cliente, histórico e permissões (`ManagedAppState::turn`, um turno por vez). `acp_connect` recusa raiz do disco (`cwd.parent().is_none()`); `send_prompt` em `Mode::Code` toma `state.node_modules.try_lock_owned()` contra `dev_server`/`fast_refresh`.
- **Bloqueio de escrita e `taskKind`:** em `Mode::Design`, `fs.writeTextFile=false`, Claude recebe `disallowedTools` (`Bash`, `Edit`, `Write`, `NotebookEdit`) + `default` e Codex usa `INITIAL_AGENT_MODE=read-only`. `client.rs` aplica `config.env` **antes** de `launch.extra_env` para travas vencerem o ambiente da pessoa, e `Isolation::apply` por último. `tokens_suggest` é somente leitura (sem `canvas_write`/MCP ao vivo), `tokens_configure` falha em **Designer**, e `design_diff`/`multi_pass` (`skills::multi_pass`) enriquecem o turno.
- **Arquivos (`files.rs`):** aceita absolutos só dentro do repositório, rejeita **todos** os symlinks (internos/quebrados) e arquivos especiais, bloqueia `:` e nomes protegidos com dobra Unicode (`is_protected`: `.git`, `.ssh`, `.devin`, `.cognition`, `.claude`, `.codex`, `.vscode`, `.mcp.json`; exceção: `agent_entry`, só para o app ler `.claude/skills`, `.claude/settings.json` e `.mcp.json`) e grava via `fs_atomic::replace_file` (sem mutar hard links externos).
- **Privacidade.** `config_store.rs` grava atomicamente (`0600` em Unix) e omite `env` e `approveNpxFallback`. Persiste `Bypass` como `Manual` e guarda só SHA-256 e data em `acp-adapter-trust-v1.json`. Projete apenas os campos de `_meta` previstos em `details.rs`. Proteja variáveis de ambiente, URLs e argumentos de MCP e raciocínio bruto. `chat_history.rs` remove imagens base64 de capturas e comparações, mantendo o caminho da captura.
- Em **Desenvolvedor**, preserve a confirmação de `Manual` para `fs/write_text_file` delegado. [Permissões por provedor](../../../docs/code-e-agente.md)
- **Isolamento da configuração (`isolation.rs`):** toda conexão local de Devin, Claude Code e Codex passa por `prepare`, em qualquer área e permissão e mesmo sem itens. Se falhar, não conecte. Só `Mode::Code` local recebe `Setup`, e `AcpSessionInfo::sent` só tem o que foi enviado.
  - Codex: `codex-home/config.toml` é um só para todas as sessões. A trava vai da gravação até a resposta de `session/new` e guarda as pastas e skills já preparadas pelo processo, porque o Codex relê o arquivo se reiniciar. Procure skills antes da trava. `CODEX_LEFTOVERS` apaga por nome o que uma sessão deixou: nunca troque por “tudo menos X”, pois `auth.json` e `sessions/` ficam ali. O modo é sempre enviado, porque sem isso a pasta não confiável mantém a aprovação mais restrita.
  - Conta do Codex: com chave (`uses_codex_key`), a sessão usa `codex-key-home`, com `ephemeral`, sem a chave no ambiente dos comandos e com uma **pasta** no lugar de `auth.json`, porque um Codex antigo ignora o `config.toml` inteiro e gravaria a chave ali. Nunca envie a chave a `codex-home`: ela substitui o login. `sign_in.rs` solta a trava depois de `initialize` e encerra o grupo de processos em todo desfecho. `AppError::CodexSignIn` só vale sem chave e tem o texto de `CODEX_SIGN_IN` em `src/agent/providers.ts`.
  - Devin: `--sandbox` roda neste computador e é isolado (`is_local_devin`), mas não recebe itens (`refuses_items`, que olha também o programa de um **Personalizado**). Os outros **Personalizados** não são isolados e só recebem os MCPs (`accepted`). Da configuração da pessoa, só a seção `sandbox` vai para o `config.json` do app (`sandbox_limits`), sempre, porque uma organização pode exigir o sandbox sem a opção. Se não puder ser entendida, não conecte com `--sandbox` ou `DEVIN_SANDBOX`. Sem eles, deixe-a de fora. O isolamento é parcial, porque `.devin` e `.agents`, do repositório e pessoais, ainda chegam. A pasta depende do processo do app, da área, da pasta aberta e do conjunto. Só a conexão que substitui a sessão da mesma área e pasta pode reutilizá-la. As instruções entram no primeiro `session/prompt`, depois da verificação de `DESIGN_PREFIX`, e voltam no seguinte se ele falhar antes de qualquer atividade do agente.
  - Aceite do repositório: `connect_for_area` chama `devin_repository::confirm` logo antes do `spawn` de todo Devin deste computador (`runs_devin_repository`, que olha também o programa de um **Personalizado**), e `inventory` repete com `is_still`. Outro comando do Devin precisa da mesma conferência. Contagens, caminhos e hash saem da mesma leitura. O que o hash não cobre passa por `uncovered`, e então o aceite só vale para a conexão que recebe `acceptedDevin`: não o guarde. Nunca mostre nomes, comandos nem o destino de um link. `AppError::DevinRepository` tem o texto de `DEVIN_REPOSITORY` em `src/agent/providers.ts`.
  - Ao mudar uma opção, confira com `node scripts/check-agent-isolation.mjs`. Nos testes, `AdapterTrustStore::with_path` também troca a pasta pessoal: nunca leia a real.
- **O que a sessão recebe (`plugins::plan`):** `acp_connect` e `get_agent_delivery` usam o mesmo plano, e a barra de mudanças compara os ids dos dois com `AcpSessionInfo::sent`. Um item que o agente não recebe sai de `sent` com o motivo. Um MCP que não iniciou vai para `failed`, com o mesmo id. Os textos do pedido olham as ferramentas e `sent` da sessão: sem o MCP do Braid, não cite nenhuma delas. Um pedido geral sem tela usa `detached_prompt`. A tarefa de tokens e `design_diff` também chegam a `prompt` sem alvo, mas têm dados próprios. Só a skill oficial em `sent` (`shadcn::SKILL`) tira do perfil a explicação dos primitivos, e nunca em **Designer**, templates ou tokens. `SENT_BRAID` só entra se o servidor for anexado: sempre em **Designer** e templates, e conforme o projeto em **Desenvolvedor**.
- **Chaves dos provedores:** `server_json` é o único lugar que preenche variáveis de um MCP, para a conexão e para a tela, e trata as de `providers::is_credential` como ausentes, venha o MCP de onde vier. Ao aceitar outra credencial em **Configurações**, inclua o nome em `credentials`. No fim, ele recusa o valor inteiro se restar `${`, porque os agentes trocam `${NAME}`, `${env:NAME}` e `${file:/path}`. Um campo novo entra antes dessa conferência.
- **Arquivos da sessão:** `Connection::keep_files` renova a data das pastas antes de cada pedido e recria o que o sistema apagou com o conteúdo que está na memória, nunca com o aprovado depois. Se não puder, recuse o pedido.
- **Turnos, opções e skills:** `turn.rs` fixa alvo Figma e prévia no backend; `acp_set_config_option` proíbe `mode` e persiste `model` só fora do simulador, de Devin `--cloud` e de `--model` (`providers::has_model_arg`); `skills.rs` salva só contadores/prefs/timestamps (instruções só do código; simulador não aprende); turno vazio → `stopReason: "empty_response"`.

## Validação e skill

Skill: [`mcp-server-and-acp-change`](../../../.agents/skills/mcp-server-and-acp-change/SKILL.md).

```bash
pnpm test:rust
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib -- --ignored
```
