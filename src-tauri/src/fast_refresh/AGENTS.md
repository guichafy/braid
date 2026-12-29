# src-tauri/src/fast_refresh — Configuração Segura de Fast Refresh

Analisa repositórios React + Vite localmente e configura `@vitejs/plugin-react` com aprovação explícita da pessoa.

## Mapa do módulo

- [mod.rs](mod.rs) — inspeção somente leitura (`inspect_fast_refresh`), `revision` e aplicação (`configure_fast_refresh`).
- [config.rs](config.rs) — análise AST (`tree-sitter`) de `vite.config.*` e inserção preservando os bytes originais.
- [install.rs](install.rs) — escolha nativa de `npm`/`pnpm`, flags sem scripts e versão pinada compatível de `@vitejs/plugin-react`.
- [tests.rs](tests.rs) — testes unitários e teste integrado `setup_and_edit_a_live_react_component` (`pnpm test:fast-refresh`).

## Invariantes críticos

- **Análise puramente sintática (`config.rs`):** nunca execute código do repositório; `Command::new` (`std` ou `tokio`) é proibido em `config.rs` (`no-command-in-fast-refresh-config`, verificado por Semgrep).
- **Preservação de fonte e limites.** Edite apenas nas fronteiras da AST. Respeite as recusas para `.cjs`/`.cts`, scripts com `-c`/`--config`, configurações dinâmicas ou HMR desativado. Reconheça `@vitejs/plugin-react-swc` já presente. A instalação automática aceita apenas `@vitejs/plugin-react` com versão fixa e é bloqueada em workspaces.
- **Plano fechado e zero shell (`mod.rs`, `install.rs`):** a UI envia só `revision` (nunca caminhos, comandos ou JS). `install.rs` usa `dev_server::runner::resolve_manager_in` e `manager_command` sem shell (`no-shell-in-fast-refresh`, verificado por Semgrep), com `--ignore-scripts`, `--save-exact`, `--workspaces=false` (npm) ou `--ignore-workspace --ignore-pnpmfile` (pnpm) e timeout de 120 s.
- **Concorrência em duas etapas (`mod.rs`):** `configure_fast_refresh` adquire `state.reserve_turn()` e `state.node_modules.try_lock()`, valida `revision` antes da instalação e reexecuta `inspect(root)` após instalar antes de gravar `vite.config.*` via `acp::files::write_scoped_file`.

## Validação e skill

Use a skill [`browser-visual-review`](../../../.agents/skills/browser-visual-review/SKILL.md) ao alterar este módulo.

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`. Rode também `pnpm test:fast-refresh`.
