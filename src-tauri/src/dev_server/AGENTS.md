# src-tauri/src/dev_server — Servidor Local, Dependências e Conflitos

Detecta servidores Node/JS no repositório (incluindo workspaces) e gerencia instalação, execução, conflitos de porta e logs em **Desenvolvedor**.

## Mapa do módulo

- [mod.rs](mod.rs) — `DevServerManager`, `dev-server:updated` e 9 comandos (`dev_server_state`, `start_dev_server`, `stop_dev_server`, `restart_dev_server`, `resolve_dev_server_conflict`, `clear_dev_server_logs`, `project_environment`, `run_project`, `install_dependencies`).
- [run.rs](run.rs) — sequência cancelável de instalação + início (`DevServerStatus::Installing`).
- [detect.rs](detect.rs) e [dependencies.rs](dependencies.rs) — análise estática de manifestos/lockfiles/workspaces/`vite.config.*` e estado (`Ready`/`Missing`/`Outdated`/`Unknown`).
- [revision.rs](revision.rs) e [install.rs](install.rs) — hash da instalação, `InstallPlan`, `InstallStore` e `install-trust-v1.json`.
- [environment.rs](environment.rs) — diagnóstico de Node.js, gerenciador e Chrome (`EnvironmentReport`).
- [runner.rs](runner.rs) — resolução fora do projeto, execução sem shell, redação de logs e encerramento.
- [conflict.rs](conflict.rs) e [trust.rs](trust.rs) — porta ocupada/Vite externo e `dev-server-trust-v1.json`.
- [tests.rs](tests.rs) e [run_tests.rs](run_tests.rs) — testes unitários e de instalação/concorrência (`#[cfg(all(test, unix))]`).

## Invariantes críticos

- **Análise estática e sondagem (`detect.rs`, `dependencies.rs`, `environment.rs`):** `detect.rs` e `dependencies.rs` nunca executam comandos (`no-command-in-static-analyzers`, verificado por Semgrep) e leem só via `acp::files::scoped_entry` (única exceção: `dependencies.rs` em `node_modules` se o destino canônico ficar no repositório). `environment.rs` roda `--version` em pasta temporária com `PATH` filtrado, `COREPACK_ENABLE_NETWORK=0` e limite de 5 s, checando Chrome via `chrome_executable().is_ok()` sem abri-lo.
- **Plano fechado e execução sem shell.** A UI envia `targetId`, `revision` e `trust` para o início, ou ID de conflito e ação `connect`/`restart`. Resolva o binário fora do projeto e filtre as pastas do repositório do `PATH`. Centralize a execução em `runner::manager_command` (`COREPACK_ENV_FILE=0`, `pnpm_config_verify_deps_before_run=false`). A instalação deve passar pelo fluxo de aprovação, mesmo que o pnpm normalmente instale dependências ao iniciar um script.
- **Ledgers e escopo de confiança (`trust.rs`, `install.rs`, `revision.rs`):** instalação e script usam ledgers separados sob `lock_ledgers`/`write_ledger` (`InstallStore::pending`/`allow`/`renew` para CLI do shadcn; caminho exato contra Unicode no APFS). `revision.rs` cobre manifestos/lockfiles/configs de gerenciador; `trust.rs` cobre script + `pre`/`post` + `folder`, fora arquivos como `vite.config.ts`/`.npmrc`. `carry_approvals` leva a aprovação para a cópia de uma tarefa só quando os comandos e os arquivos são iguais (digests `rootless`, sem a raiz) e a instalação roda o mesmo comando: a cópia de um projeto `created` também é `created` (mantém o `--ignore-scripts`).
- **Travas, processos e privacidade (`mod.rs`, `run.rs`, `runner.rs`, `conflict.rs`):** inícios passam por `DevServerManager::enter` e `refuse_if_stopped` antes de `begin`, `conflict::release` e cada processo. `node_modules` usa `try_lock`; `stop_for_repo_change` retém `op_lock` até concluir a troca; `install_finished` só é `true` no `Stopped` bem-sucedido sem início. Gerenciados usam `process_group(0)` (`SIGTERM` → `SIGKILL`); Vite externo fica fora de `RunningProcess` e segue vivo ao desconectar/sair. Logs removem ANSI/segredos (máx. 300 linhas); ledgers nunca gravam caminhos ou scripts em texto puro.

Detalhes de travas, `run.rs`, `InstallStore` e Vite externo em [concurrency-and-trust.md](../../../.agents/skills/dev-server-and-run-project/references/concurrency-and-trust.md).

## Validação e skill

Skill: [`dev-server-and-run-project`](../../../.agents/skills/dev-server-and-run-project/SKILL.md).

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
