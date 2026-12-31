# src-tauri/src/workspace — Projetos, Templates e Arquivos do Repositório

Gerencia o workspace (`.fig`, `Biblioteca.ds.fig`, repositório, Design Systems, catálogo, ACP), geração do app web, templates, restauração e leitura segura.

## Mapa do módulo

- [mod.rs](mod.rs) — `WorkspaceState`, `WorkspaceSnapshot`, `Repository::apply`, snapshot MCP, histórico/modos e gravação `.fig`.
- [sync.rs](sync.rs), [project.rs](project.rs) e [origin.rs](origin.rs) — diferenças por revisão, abertura/criação (`Step`) e créditos em `README.md`.
- [baseline.rs](baseline.rs), [design_start.rs](design_start.rs) e [fig_preview.rs](fig_preview.rs) — marcos por quadro, início por design importado e prévia rápida de `.fig`.
- [web_app/mod.rs](web_app/mod.rs), [theme.rs](web_app/theme.rs), [scheme.rs](web_app/scheme.rs), [color.rs](web_app/color.rs) — base (`stack_for`/`primitives`), [templates/web/](../../templates/web) e cores/contraste.
- [web_app/pages.rs](web_app/pages.rs), [design_colors.rs](web_app/design_colors.rs), [imports.rs](web_app/imports.rs), [export.rs](web_app/export.rs) — rotas (`screens`, `Source::Code`), cores do design, checagem de imports (**Design System ativo**) e CSS de **Tokens**.
- [library.rs](library.rs) e [template_studio.rs](template_studio.rs) — templates pessoais isolados e construtor em sessão ACP/workspace próprios.
- [iteration/mod.rs](iteration/mod.rs), [snapshot.rs](iteration/snapshot.rs), [experiment.rs](iteration/experiment.rs) — restauração de **Desenvolvedor** e worktrees privados.
- [git/](git/mod.rs) — único Git no repositório da pessoa (`Git`: ambiente fechado, sem hooks nem protocolos, limite de tempo). Lista fechada: ler; criar repositório e primeiro commit ([setup.rs](git/setup.rs): `project_git`, `init_project_git`); worktrees e branches `braid/`; commitar e atualizar a tarefa; avançar a base local. Nunca `push`, `fetch`, `--force`, reescrita, `stash`, `worktree prune`, apagar outra branch ou configuração global. `Git::open` uma vez por operação e por worktree; recusa subpasta e configuração do repositório que execute programa. `add`/`commit` recusam submódulos; objetos LFS ausentes ficam como ponteiros; [changes.rs](git/changes.rs) deixa fora do commit `.env*`, chaves, certificados, credenciais, `.braid/baselines/` e repositórios aninhados.
- [repository_files.rs](repository_files.rs), [routes.rs](routes.rs), [editor_link.rs](editor_link.rs), [template_audit.rs](template_audit.rs) — arquivos/pacotes/digest, rotas (**App**), **Abrir no editor** e `pnpm audit:template`.

## Invariantes críticos

- **Preparação isolada e criação (`project.rs`):** monte o novo `WorkspaceState` isoladamente antes da troca. Novos arquivos passam por `Created` (sem sobrescrita/`write_atomic`; em erro, remove só o criado).
- **Troca de repositório e baselines.** `Repository::apply` mantém `.fig` abertos e reinicia o MCP e os temas de sessão ao mudar a raiz. Limpa `pending_theme_references` também ao recarregar perfis salvos. Redefine `Bypass` ao sair de um repositório já selecionado. A seleção automática de `shadcn-base-ui` serve apenas como padrão sem perfis salvos. `.fig` ainda sem caminho migram `pending_baseline_roots` no primeiro salvamento, com aviso pós-escrita em caso de falha.
- **Conflito de disco.** `on_disk` compara com o último hash gravado em `written_files` ou, na ausência dele, com `RawFigArchive::hash`. `mark_document_saved` registra o novo hash em `written_files`. `save_requested` pede confirmação antes de sobrescrever o arquivo do próprio documento se ele mudou no disco.
- **Camadas do app.** `compose` aplica `common` e `shared/tailwind`. Para shadcn/ui, carrega `shared/shadcn` e a base `stacks/shadcn` (Radix UI) ou `stacks/shadcn-base` (Base UI). Para Tailwind, carrega `stacks/tailwind`. A camada `screens` entra apenas com páginas de design ou ao iniciar por código. Preserve o prefixo `_` em `_gitignore`, `_AGENTS.md` e `_CLAUDE.md`, a biblioteca `Biblioteca.ds.fig` (`has_library`) e a paridade de `stack_for`/`primitives` com `appDetails`. [src/lib/projects.ts](../../../src/lib/projects.ts)
- **Sincronização, exportação e início (`sync.rs`, `web_app/export.rs`, `design_start.rs`):** comandos devolvem `to_update()` (só `get_workspace_state` envia `to_full_update`, em par com [src/lib/workspaceSync.ts](../../../src/lib/workspaceSync.ts)); imagens via `braid-image`; biblioteca envia só conjuntos em uso. `complete_export` só acrescenta ao CSS exportado (`design_tokens_with(true)` leva todos). `design_start.rs` recusa arquivo alterado e reverte tudo em erro.
- **Templates e iteração (`library.rs`, `template_studio.rs`, `iteration/`):** snapshots independentes forçam `Bypass` → `Manual` em pasta temporária. Iterações usam Git privado fora do repositório, `acp/files.rs`, checagem de revisão, `reserve_turn` e trava `node_modules`.
- **Leitores estáticos (`fig_preview.rs`, `routes.rs`, `web_app/imports.rs`, `editor_link.rs`):** `fig_preview.rs` nunca abre `canvas.fig`; `routes.rs` (tree-sitter ≤256 KiB, `scoped_entry`) sincroniza com `web_app/pages.rs` (nomes em JSON); `imports.rs` trata ilegível como ausente; `editor_link.rs` não adquire trava de turno nem expõe erro/caminho do SO.
- **Tarefas (`task/`):** um `task.json` por tarefa em `tasks-v1/<id>/`, ao lado da cópia. O que é guardado pelo caminho da pasta aberta (plugins, chaves, skills, Devin, biblioteca) passa por `project_of`, para a cópia usar o do projeto; aprovações continuam presas ao conteúdo e o `origins.json` da biblioteca é próprio de cada cópia. Começar (`start.rs`) cria `braid/<título>-<id>` e a cópia sem mexer na pasta; alterações levadas viram o primeiro commit, arquivos locais escolhidos (`local_files.rs`, 0600, sem links) e os de `.braid/` fora do Git são copiados, e uma falha desfaz só o que criou. Toda operação Git em uma cópia usa `Task::open_copy`, que deixa os arquivos locais fora dos commits mesmo sem regra de ignore.
- **Fronteiras de `repository_files.rs`:** `list_repository_directory`/`read_repository_file` usam `scoped_entry` (UTF-8 ≤1 MiB, ≤20.000 linhas, ≤1.000 entradas; ocultos/symlinks/`node_modules` omitidos). `resolve_component_source` lê `node_modules/` via `canonical_within_node_modules` (permite symlinks internos do pnpm, bloqueando fuga externa). `implementation_digest` ignora ocultos, symlinks, `node_modules`, `target`, `dist`, `build`, `coverage`, `storybook-static`, `test-results`, `playwright-report`, `__tests__`, `__snapshots__`, `package-lock.json`, `*.test.*`/`*.spec.*` (extensões web permitidas, teto 50.000 entradas / 256 MiB).

## Validação e skill

Use [`web-app-template-change`](../../../.agents/skills/web-app-template-change/SKILL.md) ao alterar `web_app/` ou `templates/web/`.

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.

A pipeline valida os apps gerados com `pnpm test:template`.
