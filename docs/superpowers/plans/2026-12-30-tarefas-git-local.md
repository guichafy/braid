# Tarefas com Git local: plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use `superpowers:subagent-driven-development` ou `superpowers:executing-plans` para implementar este plano tarefa por tarefa. Os passos usam caixas (`- [ ]`) para acompanhamento.

**Objetivo:** a pessoa cria uma tarefa, trabalha nela com design e código em uma cópia do repositório e a conclui na branch local, sem internet e sem perder o que já estava na pasta.

**Arquitetura:** `workspace/git/` é o único lugar que executa Git no repositório da pessoa. `workspace/task/` guarda as tarefas nos dados do app e cuida de começar, trocar, fazer commit, atualizar e concluir. A cópia é um worktree real, e abrir uma tarefa reaproveita a troca de repositório que os experimentos já usam. Na interface, `src/agent/tasks/` põe a lista no lugar do chat, e o `AgentPanel` atual vira a conversa da tarefa ou a conversa livre.

**Tecnologias:** Tauri v2 e Rust, React 19, TypeScript, Tailwind CSS v4, Playwright, `node --test` e o programa `git` da pessoa. Nenhuma dependência nova.

**Situação:** feito em 31/12/2026, menos o uso com um agente real (tarefa 18, passo 2). O uso real foi só no Linux; macOS e Windows não foram testados. O merge dos PRs é da pessoa. Onde o código difere dos passos, veja [O que ficou diferente](#o-que-ficou-diferente).

**Desenho:** [Fio completo](../specs/2026-12-30-fio-completo-design.md), etapa 1. Leia os dois documentos antes de começar.

## Restrições gerais

- Interface e documentação em português do Brasil. Identificadores, comentários e nomes de testes em inglês.
- **Nunca:** `push`, `fetch`, `--force` em branch, reescrever commits, `stash`, `git worktree prune`, apagar branch sem o prefixo `braid/` ou gravar configuração global. Nesta etapa, nenhum comando acessa a rede.
- Todo Git passa por `workspace/git/`. Os testes de Git usam repositórios temporários reais.
- Conversas, permissões e sessões de design e de código continuam separadas. O agente de design não escreve no repositório: quem grava o `.fig` é o Braid.
- Caminhos relativos do repositório passam por `src-tauri/src/acp/files.rs`, sem travessia nem links simbólicos.
- Mensagens e logs não mostram conteúdo de arquivo ignorado, valor de variável nem ambiente. De `.env.local` e semelhantes, só o nome.
- Identificadores internos (`code`, `Mode::Code`, `developer`, pastas de dados) não mudam. Só o texto **Desenvolvedor** vira **Tarefas**.
- Cada comando IPC muda junto em `src-tauri/src/lib.rs`, `src/lib/tauri.ts`, `src/types/index.ts` e `tests/studio/tauri.mjs`, seguido de `pnpm check:harness`. Use a skill `tauri-ipc-command`.
- Leia o `AGENTS.md` do módulo antes de editar. `src-tauri/src/acp/AGENTS.md` está em 95% do limite: troque texto, não acrescente.
- Sem `cargo fmt` no projeto todo. Fixtures existentes não são regeneradas.
- **Commits e PRs em rascunho estão autorizados**, em branches próprias. Merge e mudança na `main` são da pessoa.

| Nome nos passos | Comando |
| --- | --- |
| Rust `x` | `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib x` |
| Node | `pnpm test` |
| Studio `x` | `pnpm build && pnpm exec playwright test --config tests/studio/playwright.config.mjs -g "x"` |
| Harness | `pnpm check:harness` |
| Final | `pnpm test:affected` |

## Decisões deste plano

| Assunto | Decisão | Motivo |
| --- | --- | --- |
| Levar alterações | Montar uma árvore com índice temporário e usá-la no primeiro commit da tarefa | Nesta etapa a base é sempre o commit em que a pasta está. A diferença sempre se aplica, e nem a pasta nem o índice dela mudam. O caso “não pôde ser aplicada” da especificação só existe na etapa 2 |
| Concluir | `commit-tree` com a árvore da tarefa e `merge --ff-only --no-overwrite-ignore` na pasta | Um só commit, e o próprio Git recusa sobrescrever o que não foi conferido |
| `core.hooksPath` e `core.fsmonitor` no repositório | Não bloqueiam: o Braid os desliga em cada comando | O Husky grava `core.hooksPath` em muitos projetos |
| `core.sshCommand` e `credential.*` | Não bloqueiam nesta etapa | Só rodam com rede. A etapa 2 decide sobre eles |
| Escolhas por projeto (plugins, chaves, skills, biblioteca) | A cópia usa as do projeto | Hoje a chave é o caminho da pasta. Sem isso, cada tarefa começaria sem plugins e sem chaves |
| Voltar às tarefas | Só mostra a lista. A tarefa continua aberta até a pessoa abrir outra ou a **Conversa livre** | Evita reiniciar o servidor a cada consulta à lista |
| Fechar o Braid ou abrir outro projeto com `.fig` alterado na cópia | Mantém a confirmação atual | A especificação salva sozinho ao fim do pedido, ao concluir e ao trocar de tarefa |
| Repositório com submódulos | A tarefa não começa, e a tela diz por quê | Submódulos estão fora do escopo, e a cópia viria sem eles |

O comportamento do Git em que o plano se apoia foi reproduzido no Git 2.53: índice temporário sem efeito na pasta, avanço com alterações não relacionadas (inclusive no índice), recusa em arquivo levado, `worktree repair` depois de mover a pasta, `worktree add -f` depois de apagar a cópia e `core.hooksPath` anulado pela linha de comando.

## O que ficou diferente

As diferenças que a pessoa percebe estão na [especificação](../specs/2026-12-30-fio-completo-design.md#o-que-mudou-na-etapa-1). As do código:

| Tarefa | No plano | No código |
| --- | --- | --- |
| 1 | O filtro do Git LFS é aceito | Aceito, mas sem rede: um arquivo que não está no computador fica como ponteiro |
| 2 | `git add -A` | `update-index`, porque `add -A` pegava `x/.env` quando um arquivo virava pasta |
| 6 | Sair de uma tarefa salva os `.fig` e faz um commit | Só salva. O commit vem no pedido seguinte ou ao concluir |
| 6 | `switch_code_experiment` vira `open_folder` | São caminhos separados. Com um experimento aberto, nenhuma tarefa começa nem abre |
| 7 | `BLOCKED` com 11 comandos | 16: também `git add`, `rm`, `pull`, `cherry-pick` e `revert` |
| 8 | `merge --abort` | `reset` do índice todo, mais `restore` e exclusão só dos arquivos que o merge mudou, para citar antes o que se perderia |
| 8 | `go_back` restaura o conteúdo de antes do pedido | Junta esse conteúdo com o que a base trouxe depois. O pedido que saiu fica marcado |
| 8 | `taskConflicts` devolve uma lista | `null` sem uma atualização aberta, e lista vazia quando só falta terminá-la |
| 9 | Concluir e descartar em `finish.rs` | Em `conclude.rs`. O commit na base nunca muda um arquivo que fica de fora, seja de quem for o commit |

## Review Focus

1. **Projeto com Husky ou outro `core.hooksPath`:** a tarefa começa normalmente, e nenhum hook roda. Testado na tarefa 1.
2. **Merge, rebase ou cherry-pick pela metade na pasta:** começar e concluir param com uma explicação, e nada muda. Testado nas tarefas 5 e 9.
3. **Pasta do projeto renomeada com uma tarefa em andamento:** a tarefa aparece no projeto aberto pelo novo caminho e volta a funcionar. Testado na tarefa 4.
4. **Cópia apagada por fora:** abrir a tarefa recria a cópia a partir da branch e avisa que o que não tinha commit se perdeu. Testado na tarefa 6.
5. **O agente fez commit ou trocou de branch pelo terminal:** commits na branch da tarefa entram no pedido. Em outra branch, o Braid não faz commit e avisa. Testado na tarefa 7.

## Estrutura de arquivos

| Arquivo | Responsabilidade | PR |
| --- | --- | --- |
| `src-tauri/src/workspace/git/mod.rs` | Executar Git com ambiente restrito e recusar configuração perigosa | 1 |
| `…/git/changes.rs` | Listar alterações, separar arquivos sensíveis, montar árvores e fazer commit | 1 |
| `…/git/setup.rs` | Estado do Git no projeto e **Iniciar Git** | 1 |
| `src-tauri/src/workspace/task/mod.rs` | `Task`, `Store` e `project_of` | 2 |
| `…/task/start.rs` | Oferta e criação da cópia | 2 |
| `…/task/local_files.rs` | Arquivos fora do Git: ida, volta e sobras | 2 |
| `…/task/switch.rs` | Trocar o projeto aberto entre pasta e cópia | 2 |
| `…/task/turn.rs` | Salvar `.fig`, commit do pedido e volta de um pedido | 3 |
| `…/task/finish.rs` | Atualizar, conflitos, concluir e descartar | 3 |
| `…/task/commands.rs` | Comandos Tauri | 2 e 3 |
| `src/lib/tasks.ts` | Regras puras da tela | 4 |
| `src/agent/tasks/useTasks.ts` | Lista, tarefa aberta e chamadas | 4 |
| `src/agent/tasks/TaskList.tsx`, `TaskForm.tsx`, `TaskHeader.tsx` | Lista, rascunho e cabeçalho da conversa | 4 |
| `src/agent/tasks/StartTaskDialog.tsx` | **Iniciar Git** e **Começar** | 4 |
| `src/agent/tasks/ConcludeDialog.tsx` | **Concluir** e **Descartar** | 4 |
| `src/agent/tasks/ConflictPanel.tsx` | Atualizar e resolver conflitos | 4 |
| `src/agent/tasks/RequestCommitCard.tsx` | **Voltar um pedido** | 5 |
| `tests/studio/tasks.spec.mjs`, `tests/tasks.test.mjs` | Interface e regras puras | 4 e 5 |

**Ordem dos PRs:** 1 a 3 trazem o backend, com IPC e testes, sem mudar a interface. O 4 liga a visão, com começar, concluir, descartar e resolver conflitos, porque a `main` não deve oferecer uma tarefa que não possa ser concluída. O 5 acrescenta a volta de um pedido e o que vem da conversa livre, e retira os experimentos.

---

## PR 1: Git no repositório da pessoa

### Tarefa 1: executar Git com segurança

**Arquivos:** criar `src-tauri/src/workspace/git/mod.rs`. Alterar `src-tauri/src/workspace/mod.rs`.

**Interfaces**

- Usa: `crate::dev_server::runner::resolve_binary_outside_repo("git", root)`.
- Entrega:

```rust
pub(crate) struct Git { /* root, binary, path */ } // opened once per operation, and once for each worktree
impl Git {
    /// Refuses a repository whose own configuration would run a program.
    pub(crate) fn open(root: &Path) -> AppResult<Self>;
    pub(crate) fn run(&self, args: &[&str]) -> AppResult<Vec<u8>>;
    pub(crate) fn run_with(&self, args: &[&str], stdin: &[u8], index: Option<&Path>) -> AppResult<Vec<u8>>;
    /// `None` when Git answers with status 1, which is how it says "no".
    pub(crate) fn ask(&self, args: &[&str]) -> AppResult<Option<Vec<u8>>>;
    pub(crate) fn text(&self, args: &[&str]) -> AppResult<String>;
}
fn blocked_option(config: &[u8]) -> Option<String>; // `git config --list -z --show-scope --includes`, only the scopes `local` and `worktree`
```

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn husky_hooks_do_not_block_and_do_not_run()      // core.hooksPath=.husky, hook that creates a file: commit works, file missing
#[test] fn repository_programs_are_refused_by_name()      // for each: error text contains the option name
//   filter.x.clean, filter.x.smudge, filter.x.process, merge.x.driver
#[test] fn standard_lfs_filter_is_accepted()              // "git-lfs clean -- %f", "git-lfs smudge -- %f", "git-lfs filter-process"
#[test] fn other_lfs_command_is_refused()                 // filter.lfs.clean = "sh -c x"
#[test] fn an_included_file_is_checked_too()              // include.path -> file with merge.x.driver
#[test] fn a_command_past_the_limit_is_killed()           // limit injected as 50 ms, alias-free `git cat-file --batch` waiting on stdin
#[test] fn errors_do_not_carry_the_output_of_git()        // the error has no path outside the repository and no config value
```

- [x] **Passo 2:** Rust `workspace::git`. Esperado: não compila, `Git` não existe.
- [x] **Passo 3: implementar.** `env_clear`, e depois só `PATH`, `HOME`, `XDG_CONFIG_HOME` e `SystemRoot`/`USERPROFILE` no Windows, porque a identidade vem da configuração da pessoa. Mais `GIT_TERMINAL_PROMPT=0`, `GIT_EDITOR=true`, `LC_ALL=C`. Em todo comando: `-c core.hooksPath=/dev/null` (`NUL` no Windows), `-c core.fsmonitor=false`, `-c commit.gpgSign=false`, `-c gc.auto=0`, `-c maintenance.auto=false`, `-c protocol.allow=never`, `-c credential.helper=`, `-c submodule.recurse=false`. Em `diff`, sempre `--no-ext-diff --no-textconv`. Limite de 60 s para leitura e de 5 min para o que grava arquivos, com `Child::try_wait` e `kill`. A saída é lida em outra thread para não travar com o pipe cheio.
- [x] **Passo 4:** Rust `workspace::git`. Esperado: passa.
- [x] **Passo 5: commit** `feat(git): run Git in the project with a closed environment`

### Tarefa 2: alterações, arquivos sensíveis e commit

**Arquivos:** criar `src-tauri/src/workspace/git/changes.rs`.

**Interfaces**

- Usa: `Git`. Entrega:

```rust
#[derive(Serialize)] pub(crate) struct Change { pub path: String, pub kind: Kind } // Added | Modified | Deleted, as CodeChange
pub(crate) struct Changes { pub files: Vec<Change>, pub withheld: Vec<String> }
pub(crate) fn pending(git: &Git) -> AppResult<Changes>;
pub(crate) fn between(git: &Git, from: &str, to: &str) -> AppResult<Vec<Change>>;
pub(crate) fn is_withheld(path: &str) -> bool;
/// The tree of the working files, without touching them or their index.
pub(crate) fn working_tree(git: &Git, changes: &Changes) -> AppResult<String>;
/// `None` with nothing to save. Finishes a merge when there is one.
pub(crate) fn commit(git: &Git, message: &str) -> AppResult<Option<String>>;
```

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn withheld_names() {
    for path in [".env", ".env.local", "app/.env.production", ".ENV", "certs/site.pem", "id_rsa", "id_ed25519",
        "x.key", "x.p12", "x.pfx", "x.jks", "x.keystore", "x.crt", "x.cer", "credentials", "credentials.json",
        ".netrc", ".pypirc", ".git-credentials",
        ".braid/baselines/k.json", ".braid/preview-1.png"] { assert!(is_withheld(path), "{path}"); }
    for path in [".env.example", "src/env.ts", "Telas.fig", ".gitignore", ".braid/design-systems.json",
        ".github/workflows/ci.yml", "src/keyboard.key.ts"] { assert!(!is_withheld(path), "{path}"); }
}
#[test] fn commit_takes_hidden_and_fig_files_but_not_withheld_ones() // files in the commit; withheld named in `Changes`
#[test] fn a_withheld_file_that_git_already_tracks_stays_out()       // tracked .env edited: not in the commit, listed
#[test] fn an_npmrc_is_withheld_only_with_a_credential()             // _auth, _authToken or _password; a registry line alone goes
#[test] fn names_are_literal()                                       // "src/[id].tsx", ":(exclude)x", "-n", "ação.ts"
#[test] fn working_tree_leaves_the_folder_and_its_index_alone()      // sha256 of .git/index and `git status` equal before and after
#[test] fn commit_uses_the_identity_of_the_person()
#[test] fn an_empty_change_makes_no_commit()
```

- [x] **Passo 2:** Rust `workspace::git::changes`. Esperado: não compila.
- [x] **Passo 3: implementar.** Ler `git status --porcelain=v2 -z --untracked-files=all`. Gravar com `git --literal-pathspecs add -A --pathspec-from-file=- --pathspec-file-nul`. `working_tree` faz `read-tree HEAD`, `add` e `write-tree` com `GIT_INDEX_FILE` em arquivo temporário. `commit` usa `git commit --no-verify --cleanup=verbatim -F -`, para concluir também um merge em andamento. `is_withheld` decide pelo nome. Só o `.npmrc` depende do conteúdo, e quem o lê é `pending`.
- [x] **Passo 4:** Rust `workspace::git`. Esperado: passa.
- [x] **Passo 5: commit** `feat(git): commit the changes of a copy without sensitive files`

### Tarefa 3: estado do Git e Iniciar Git

**Arquivos:** criar `src-tauri/src/workspace/git/setup.rs`. Alterar `lib.rs`, `src/lib/tauri.ts`, `src/types/index.ts`, `tests/studio/tauri.mjs`, `src-tauri/src/workspace/AGENTS.md`.

**Interfaces**

- Entrega os comandos `project_git() -> ProjectGit` e `init_project_git(name: Option<String>, email: Option<String>, confirmed: bool) -> ProjectGit`:

```ts
export type ProjectGit =
  | { status: "missing"; files: string[]; total: number; withheld: string[]; lacksIgnore: boolean; identity: GitIdentity | null }
  | { status: "inside"; root: string }                        // the folder is part of another repository
  | { status: "blocked"; reason: string }                     // text for the person, with the name of the option
  | { status: "ready"; branch: string | null; identity: GitIdentity | null };
export interface GitIdentity { name: string; email: string }
```

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn a_folder_without_git_lists_what_the_first_commit_takes()  // node_modules and .env out, `total` counts all, `files` ≤ 200
#[test] fn a_subfolder_names_the_root_of_its_repository()
#[test] fn git_that_is_missing_or_a_repository_with_submodules_is_blocked()
#[test] fn init_creates_main_and_one_commit_without_a_global_change() // global config file bytes equal, branch "main"
#[test] fn identity_is_saved_only_in_this_repository()
#[test] fn a_repository_without_commits_gets_its_first_one()          // status "missing" until then, branch name kept
#[test] fn a_ready_repository_only_gets_the_identity()               // no commit, no .gitignore
#[test] fn an_existing_ignore_file_is_not_changed()
#[test] fn a_failure_removes_only_what_was_created()                  // .git and .gitignore
```

- [x] **Passo 2:** Rust `workspace::git::setup`. Esperado: não compila.
- [x] **Passo 3: implementar.** A lista antes de iniciar vem de um repositório vazio em pasta temporária, com `--git-dir=<temporária> --work-tree=<projeto>` e o `.gitignore` proposto em `info/exclude`. Assim valem as regras do Git, e nada é gravado no projeto. O `.gitignore` proposto tem `node_modules/`, `dist/`, `build/`, `coverage/`, `.vite/`, `*.tsbuildinfo`, `.env`, `.env.*`, `!.env.example`, `.braid/baselines/` e `.DS_Store`. Mensagem do primeiro commit: `Start project`. Nome e e-mail: uma linha, sem `<`, `>` ou controle, até 200 caracteres.
- [x] **Passo 4:** Rust `workspace::git` e Harness. Esperado: passam.
- [x] **Passo 5:** no `AGENTS.md` do módulo, descrever `git/` e a lista fechada de comandos. Final.
- [x] **Passo 6: commit** `feat(git): start a repository from the project folder`

---

## PR 2: a tarefa e a cópia

### Tarefa 4: guardar tarefas

**Arquivos:** criar `src-tauri/src/workspace/task/mod.rs`. Alterar `design_systems/plugins/store.rs` (`read_project`, `save_project`, `update_project_from`), `design_systems/plugins/secrets.rs` (`key_id`), `acp/skills.rs` (`Store::scoped`), `acp/devin_repository.rs` (hash de `inspect`), `design_systems/library_store.rs` (`Store::open`).

**Interfaces**

- Entrega:

```rust
#[derive(Clone, Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
pub(crate) struct Task {
    pub id: String,                       // UUID v4
    pub project: PathBuf,                 // canonical root
    pub title: String,                    // 1 to 120 characters, one line
    pub description: String,              // up to 20 000 characters
    pub state: TaskState,                 // draft | active | done | discarded
    pub context: Vec<ContextRef>,         // { file: relative path of the .fig, node_id, name }, up to 20
    pub base: Option<Base>,               // { branch, commit }
    pub branch: Option<String>,
    pub copy: Option<PathBuf>,
    pub carried: Option<String>,          // commit with what came from the folder
    pub local_files: BTreeMap<String, String>, // path -> sha256 at the start
    pub requests: Vec<Request>,           // { id, area: Mode, title, before, after }
    pub result: Option<String>,           // commit in the base
    pub created_at: DateTime<Utc>, pub updated_at: DateTime<Utc>,
}
pub(crate) struct Store { /* base folder, `dev.braid.app/tasks-v1` */ }
impl Store {
    pub(crate) fn local() -> AppResult<Self>;
    pub(crate) fn at(base: PathBuf) -> Self;
    pub(crate) fn list(&self, project: &Path) -> AppResult<Vec<Task>>; // newest first, adopts a moved project
    pub(crate) fn load(&self, id: &str) -> AppResult<Task>;
    pub(crate) fn save(&self, task: &Task) -> AppResult<()>;           // write_atomic, 0600
    pub(crate) fn folder(&self, id: &str) -> AppResult<PathBuf>;       // refuses what is not a UUID
}
/// The project of a copy, or `path` itself.
pub(crate) fn project_of(path: &Path) -> Cow<'_, Path>;
```

- Cada tarefa fica em `tasks-v1/<id>/task.json`, e a cópia em `tasks-v1/<id>/<nome da pasta do projeto>`. O campo `project` separa os projetos, e um arquivo danificado afeta só aquela tarefa.

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn tasks_of_another_project_do_not_appear()
#[test] fn a_damaged_file_hides_only_its_own_task()                 // the others are listed, the file stays on disk
#[test] fn an_id_that_is_not_a_uuid_is_refused()                    // "../x", "", "a/b"
#[test] fn a_renamed_project_gets_its_tasks_back()                  // rename folder with a live worktree: list() finds it, `git status` works in the copy
#[test] fn a_project_that_still_exists_keeps_its_tasks()            // a copied folder with the same .git/worktrees does not take them
#[test] fn a_copy_uses_the_plugins_keys_and_skills_of_its_project() // project_of(copy) in the three stores; another folder is untouched
```

- [x] **Passo 2:** Rust `workspace::task`. Esperado: não compila.
- [x] **Passo 3: implementar.** `list` lê `git worktree list --porcelain`. Se um worktree está em `tasks-v1/<id>` e o `project` gravado não existe mais, troca o `project` de todas as tarefas daquele caminho e roda `git worktree repair`, sem caminhos, para que uma cópia apagada não impeça as outras. A origem dos componentes instalados (`origins.json`) descreve os arquivos da pasta aberta: a cópia tem a sua, em `tasks-v1/<id>/origins.json`, e lê a do projeto enquanto não tem. Os cinco arquivos que usam o caminho como chave passam por `project_of`. O hash do Devin inclui os arquivos, então uma configuração diferente na cópia continua pedindo confirmação.
- [x] **Passo 4:** Rust `workspace::task` e Rust `design_systems::plugins`. Esperado: passam.
- [x] **Passo 5: commit** `feat(tasks): keep the tasks of each project`

### Tarefa 5: começar

**Arquivos:** criar `src-tauri/src/workspace/task/start.rs` e `local_files.rs`. Alterar `dev_server/mod.rs`, `dev_server/install.rs`, `dev_server/trust.rs` e `storybook/preview.rs`.

**Interfaces**

- Usa: `Git`, `changes::{pending, working_tree}`, `Store`.
- Entrega:

```rust
pub(crate) struct Offer {
    pub base: String,               // branch where the folder is
    pub changes: Vec<Change>, pub withheld: Vec<String>,
    pub local_files: Vec<String>,   // ignored by Git, that the person may take
    pub revision: String,           // hash of base commit, changes and their content
}
pub(crate) fn offer(project: &Path) -> AppResult<Offer>;
pub(crate) fn start(store: &Store, task: Task, choice: Choice) -> AppResult<Task>;
pub(crate) struct Choice { pub carry: bool, pub local_files: Vec<String>, pub revision: String }
// local_files.rs
pub(crate) fn offered(git: &Git) -> AppResult<Vec<String>>;
pub(crate) fn take(from: &Path, to: &Path, chosen: &[String]) -> AppResult<BTreeMap<String, String>>;
// dev_server/mod.rs
/// Approvals of `from` that name the same commands and files in `to`.
pub(crate) fn carry_approvals(from: &Path, to: &Path) -> AppResult<()>;
```

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn starting_with_the_changes_leaves_the_folder_equal()       // bytes of every file, status and index equal; copy has the changes in one commit
#[test] fn starting_without_the_changes_takes_only_the_base()
#[test] fn a_change_after_the_offer_is_refused()                     // other revision: nothing is created
#[test] fn detached_head_and_unfinished_operations_are_explained()   // MERGE_HEAD, rebase-merge, rebase-apply, CHERRY_PICK_HEAD, no branch
#[test] fn a_failure_midway_leaves_no_branch_copy_or_state()         // copy path taken by a file: task stays draft, no braid/ branch
#[test] fn branch_names_are_short_and_safe()                         // "Corrigir login / ação!" -> braid/corrigir-login-acao-<8 hex>; "🎉" -> braid/tarefa-<8 hex>
#[test] fn chosen_local_files_go_with_the_copy_and_never_to_git()    // .env.local copied with mode 0600, not in the commit; .env.other not copied
#[test] fn files_of_braid_outside_git_always_go()                    // .braid/baselines, and a .braid/design-systems.json that is ignored or new
#[test] fn dependencies_and_builds_are_not_offered()                 // node_modules, dist, .vite, coverage
#[test] fn equal_commands_keep_the_approval_and_any_difference_asks() // same: trusted and installable; changed script, lock or hook: neither
```

- [x] **Passo 2:** Rust `workspace::task::start`. Esperado: não compila.
- [x] **Passo 3: implementar.** A oferta lista arquivos ignorados com `status --ignored=matching`, sem pastas de dependências e de build, até 100 nomes. `start` cria os objetos com `working_tree` e `commit-tree` (mensagem `Bring local changes`), e depois `git worktree add -b <branch> <cópia> <commit>`. Se algo falha, desfaz na ordem inversa e só o que criou. `carry_approvals` não compara os hashes atuais, porque eles incluem o caminho da pasta. Compara gerenciador, script, comandos do ciclo de vida e o mapa de arquivos de `Revision`, sem a raiz, e grava a aprovação com o hash da cópia. Vale para o servidor, a instalação e a prévia de **Componentes**.
- [x] **Passo 4:** Rust `workspace::task` e Rust `dev_server`. Esperado: passam.
- [x] **Passo 5: commit** `feat(tasks): start a task in its own copy`

### Tarefa 6: abrir e trocar

**Arquivos:** criar `src-tauri/src/workspace/task/switch.rs` e `commands.rs`. Alterar `workspace/mod.rs`, `workspace/sync.rs`, `workspace/project.rs`, `workspace/iteration/experiment.rs`, `lib.rs`, `src/lib/tauri.ts`, `src/types/index.ts`, `src/lib/workspaceSync.ts`, `tests/studio/tauri.mjs`.

**Interfaces**

- Usa: `Repository::{load, apply}`, `state.reserve_turn()`, `Store`, `start::{offer, start}`.
- Entrega:

```rust
// WorkspaceState gains `pub task: Option<OpenTask>`, sent in WorkspaceSnapshot and WorkspaceUpdate
pub(crate) struct OpenTask { pub id: String, pub title: String, pub project_path: PathBuf }
/// Stops what belongs to the open folder and opens `next`. Also used by the experiments.
pub(crate) async fn open_folder(app: &AppHandle, state: &ManagedAppState, next: PathBuf, task: Option<OpenTask>) -> AppResult<()>;
/// Saves in the copy every open document that belongs to it. Also used at the end of each request.
pub(crate) fn save_documents(ws: &mut WorkspaceState) -> AppResult<Vec<String>>; // warnings
```

```ts
listTasks(): Promise<Task[]>
saveTask(task: { id: string | null; title: string; description: string; context: ContextRef[] }): Promise<Task>
taskStartOffer(id: string): Promise<StartOffer>
startTask(id: string, choice: StartChoice): Promise<{ workspace: WorkspaceSnapshot; warning: string | null }>
openTask(id: string | null): Promise<{ workspace: WorkspaceSnapshot; warning: string | null }>  // null: project folder
```

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn open_documents_of_the_project_come_from_the_copy()   // same relative path; one from outside stays, with its unsaved state
#[test] fn a_document_that_the_copy_lacks_is_closed()
#[test] fn leaving_a_task_saves_and_commits_its_documents()     // the .fig in the copy changes, the one in the folder does not
#[test] fn unsaved_documents_of_the_folder_stop_the_start()
#[test] fn a_deleted_copy_is_made_again_from_the_branch()       // warning not empty, other missing worktrees keep their record
#[test] fn a_task_whose_branch_is_gone_is_explained()
#[test] fn another_repository_is_refused_while_a_task_is_open() // set_target_repository
```

- [x] **Passo 2:** Rust `workspace::task::switch`. Esperado: não compila.
- [x] **Passo 3: implementar.** Extrair a sequência de `switch_code_experiment` para `open_folder`, sem mudar os experimentos: `reserve_turn` e a trava `node_modules`, parar servidor e prévias, `reset_sessions`, `reference_cache.clear`, `apply`, `storybook::monitor::replace`. Carregar repositório e documentos antes de parar qualquer coisa: uma falha de leitura mantém tudo como estava. Recriar a cópia apagada com `git worktree add -f <cópia> <branch>`, nunca com `prune`. `project.rs` ganha `load_document(ws, path, role)`, extraído de `open`.
- [x] **Passo 4:** Rust `workspace` e Harness. Esperado: passam, inclusive os testes de experimento sem alteração.
- [x] **Passo 5:** atualizar `src-tauri/src/workspace/AGENTS.md`. Final.
- [x] **Passo 6: commit** `feat(tasks): open a task in place of the project folder`

---

## PR 3: pedidos, atualização e conclusão

### Tarefa 7: commit ao fim do pedido

**Arquivos:** criar `src-tauri/src/workspace/task/turn.rs`. Alterar `lib.rs` (fluxo de `acp_send_prompt`), `acp/client.rs` (`Turn`), `acp/turn.rs`, `acp/isolation.rs` (`session_params`), `src/lib/agentMarkdown.ts`, `src/types/index.ts`, `scripts/check-agent-isolation.mjs`. Skill: `mcp-server-and-acp-change`.

**Interfaces**

- Entrega:

```rust
pub(crate) struct Before { /* task id, commit and branch when the request started */ }
pub(crate) fn begin(state: &ManagedAppState) -> AppResult<Option<Before>>;             // None in the free conversation
pub(crate) fn finish(state: &ManagedAppState, before: Before, area: Mode, answer: &str) -> AppResult<Finished>;
pub(crate) struct Finished { pub request: Option<String>, pub title: String, pub files: Vec<Change>, pub withheld: Vec<String>, pub warning: Option<String> }
pub(crate) fn commit_message(answer: &str) -> Option<String>;  // from the last closed ```braid-commit block
pub(crate) const BLOCKED: [&str; 11]; // git push|commit|checkout|switch|branch|merge|rebase|reset|worktree|stash, gh
```

- `AgentResult` ganha `task?: { request, title, files, withheld } | null`. Avisos vão em `warnings`.

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn a_design_request_saves_the_fig_and_commits_it()
#[test] fn a_document_without_a_file_is_saved_in_the_copy()         // free name in the root of the copy
#[test] fn a_fig_changed_on_disk_is_not_overwritten()               // warning, commit of the other files goes on
#[test] fn a_request_that_failed_or_was_cancelled_still_commits_what_it_wrote()
#[test] fn commits_of_the_agent_in_the_branch_belong_to_the_request() // before != after, requests has one entry
#[test] fn another_branch_in_the_copy_stops_the_commit()            // warning names both branches, nothing is committed
#[test] fn the_free_conversation_makes_no_commit()                  // and still has its checkpoint
#[test] fn commit_message_is_one_clean_text() {
    assert_eq!(commit_message("ok\n```braid-commit\nAdd login form\n```"), Some("Add login form".into()));
    assert_eq!(commit_message("```braid-commit\nAdd"), None);       // not closed
    // control characters out, subject cut at 72, whole text at 2 000, empty -> None
}
#[test] fn claude_refuses_the_blocked_commands_only_in_a_task()     // disallowedTools has "Bash(git push:*)" … "Bash(gh:*)"; Design keeps its own list
```

Em `tests/agentMarkdown.test.mjs`: `hides the commit block, also while it is arriving`.

- [x] **Passo 2:** Rust `workspace::task::turn` e Node. Esperado: falham.
- [x] **Passo 3: implementar.** `Turn` em `client.rs` guarda os últimos 8 KiB de `agent_message_chunk`. `begin` fica no lugar de `Checkpoint::begin` quando há tarefa aberta, e `finish` no de `complete`, também quando o pedido falha. Sem bloco, a mensagem é o título da tarefa. O prompt da tarefa pede o bloco, proíbe os comandos de `BLOCKED` e inclui a descrição e o contexto como dados. O texto do pedido nunca vai para o commit.
- [x] **Passo 4: conferir Codex e Devin.** Acrescentar a `check-agent-isolation.mjs` um item por agente que pede `git push` em um repositório de teste com um remoto local. Para o Codex, uma regra `forbidden` em `rules/braid.rules` do `CODEX_HOME` do Braid. Para o Devin, `permissions.deny` no `config.json` montado. Se o agente aceitar a regra, implementá-la com teste em `isolation.rs`. Se não aceitar, ou se não houver login para testar, manter só a instrução e registrar isso na tabela **Como cada agente é isolado** de [code-e-agente.md](../../code-e-agente.md).
- [x] **Passo 5:** Rust `acp`, Rust `workspace::task` e Node. Esperado: passam.
- [x] **Passo 6: commit** `feat(tasks): commit each request in the branch of its task`

### Tarefa 8: atualizar, resolver conflito e voltar um pedido

**Arquivos:** criar `src-tauri/src/workspace/task/finish.rs`. Alterar `turn.rs`, `commands.rs` e os quatro arquivos de IPC.

**Interfaces**

```rust
pub(crate) struct Conflict { pub path: String, pub kind: ConflictKind } // Text | Fig | Choice (binary, or deleted on one side)
pub(crate) fn update(git: &Git, task: &Task) -> AppResult<Vec<Conflict>>;   // empty: base is in the branch
pub(crate) fn conflicts(git: &Git) -> AppResult<Vec<Conflict>>;
pub(crate) fn choose(git: &Git, path: &str, side: Side) -> AppResult<()>;   // Task | Base
pub(crate) fn settle(git: &Git, task: &Task) -> AppResult<Vec<Conflict>>;   // stages resolved text, commits when none is left
pub(crate) fn cancel_update(git: &Git) -> AppResult<()>;                    // merge --abort
pub(crate) fn go_back(git: &Git, task: &Task, request: &str) -> AppResult<String>; // new commit
```

```ts
updateTask(): Promise<{ conflicts: TaskConflict[]; workspace: WorkspaceSnapshot }>
taskConflicts(): Promise<TaskConflict[]>
resolveTaskConflict(path: string, side: "task" | "base" | "edited", discard: string[]): Promise<{ conflicts: TaskConflict[]; lost: string[]; workspace: WorkspaceSnapshot }>
taskFigVersions(path: string): Promise<{ task: ParsedFigDocument; base: ParsedFigDocument }>
cancelTaskUpdate(discard: string[]): Promise<{ lost: string[]; workspace: WorkspaceSnapshot }>  // `lost` not empty: nothing was done yet
goBackInTask(request: string): Promise<{ workspace: WorkspaceSnapshot; warning: string | null }>
```

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn update_brings_the_base_and_keeps_the_commits_of_the_task()   // old commits still ancestors
#[test] fn text_with_markers_is_not_committed()                         // settle returns it, HEAD does not move
#[test] fn a_request_during_an_update_settles_what_it_resolved()        // turn::finish commits the merge
#[test] fn fig_and_deleted_files_wait_for_a_choice()                    // both sides, bytes equal to the chosen one
#[test] fn cancelling_returns_to_the_commit_before_the_update()
#[test] fn going_back_makes_a_new_commit_with_the_earlier_content()     // .fig and .github/x.yml too; later requests undone; withheld files untouched
#[test] fn going_back_saves_pending_edits_first()                       // reachable from the branch
```

- [x] **Passo 2:** Rust `workspace::task::finish`. Esperado: não compila.
- [x] **Passo 3: implementar.** `update` faz commit do que estiver pendente e roda `merge --no-ff --no-edit`. Ler as versões de `.fig` dos estágios `:2:` e `:3:` com `parse_fig_bytes_with_archive`, sem gravar em disco. `go_back` restaura só os caminhos de `diff --name-only <before> HEAD`, com `git restore --source=<before> --staged --worktree`. Depois de cada operação que muda arquivos, recarregar os `.fig` abertos da cópia. Tudo com `reserve_turn`.
- [x] **Passo 4:** Rust `workspace::task` e Harness. Esperado: passam.
- [x] **Passo 5: commit** `feat(tasks): bring the base into a task and undo a request`

### Tarefa 9: concluir e descartar

**Arquivos:** alterar `finish.rs`, `local_files.rs`, `commands.rs` e os quatro arquivos de IPC.

**Interfaces**

```rust
pub(crate) struct Review {
    pub files: Vec<Change>, pub pending: Vec<Change>, pub withheld: Vec<String>,
    pub diff: String,            // up to 512 KiB, cut at a line; binary files only by name
    pub base_advanced: bool,
    pub blocker: Option<Blocker>, // OtherBranch{current} | OtherWorktree{path} | Unfinished | FolderChanges{files} | BaseGone
    pub leftovers: Vec<Leftover>, // { path, replaces }: not in Git, and the folder has none equal; `replaces` when it has another
    pub revision: String,
}
pub(crate) fn review(project: &Path, task: &Task) -> AppResult<Review>;
pub(crate) fn conclude(store: &Store, task: Task, revision: &str) -> AppResult<Task>;
pub(crate) fn discard(store: &Store, task: Task, revision: &str) -> AppResult<Task>;
/// Takes `keep` to the folder, then removes the copy and the branch. Only for a finished task that is not open.
pub(crate) fn clean_up(store: &Store, task: Task, keep: &[String]) -> AppResult<Task>; // `copy` becomes None
```

```ts
reviewTask(id: string): Promise<TaskReview>
concludeTask(id: string, revision: string, keep: string[]): Promise<{ workspace: WorkspaceSnapshot; warning: string | null }>
discardTask(id: string, revision: string | null): Promise<{ workspace: WorkspaceSnapshot; warning: string | null }>
```

- [x] **Passo 1: escrever os testes que falham**

```rust
#[test] fn concluding_makes_one_commit_with_the_title_in_the_base()     // parent is the old base, tree equals the task
#[test] fn other_changes_of_the_folder_stay_equal()                     // edited, staged and untracked files: bytes and status
#[test] fn a_carried_file_that_did_not_change_is_replaced()             // edited and new files
#[test] fn a_carried_file_edited_again_stops_and_is_named()             // nothing moves: HEAD, files, branch and copy
#[test] fn a_file_already_equal_to_the_result_does_not_stop()
#[test] fn an_ignored_file_in_the_way_is_not_overwritten()
#[test] fn folder_on_another_branch_and_base_in_another_worktree()      // each blocker, by name
#[test] fn an_unfinished_merge_in_the_folder_stops()
#[test] fn an_advanced_base_goes_to_the_copy_first()                    // conflicts: conclude returns an error and the task stays active
#[test] fn a_failure_after_setting_files_aside_puts_them_back()         // injected failure in the fast-forward
#[test] fn concluding_again_after_a_crash_makes_no_second_commit()      // stopped before and after `state: done`; clean_up still works
#[test] fn leftovers_are_named_and_only_the_chosen_ones_go_to_the_folder() // ignored, and a tracked .env that stayed out of the commit
#[test] fn baselines_return_without_a_question()                        // changed in both places: named in `leftovers`, with `replaces`
#[test] fn only_branches_of_braid_are_deleted()                         // task.json edited to "main": refused
#[test] fn discarding_removes_copy_and_branch_and_leaves_the_folder()
#[test] fn discarding_a_draft_touches_no_git()
#[test] fn concluding_takes_the_origins_of_the_components_to_the_project() // the project keeps the ones that only it has; discarding takes nothing
```

- [x] **Passo 2:** Rust `workspace::task::finish`. Esperado: falham.
- [x] **Passo 3: implementar nesta ordem**, porque cada passo só acontece se o anterior deixou tudo recuperável. `conclude` faz de 1 a 6, e o comando faz o 7:

  1. Conferir `revision`, fazer commit do pendente e, se a base avançou, `update`.
  2. Montar a árvore da pasta com `working_tree` e comparar por arquivo. Entre os arquivos que a tarefa mudou, a versão da pasta precisa ser igual à da base, à de `carried` ou à final. Senão, `FolderChanges`.
  3. `commit-tree <árvore da tarefa> -p <base>`. Se a árvore já é a da base, pular para o 6.
  4. Guardar em memória os arquivos da pasta iguais aos levados ou aos finais, e devolvê-los à base com `restore`. Os que a base não tem são removidos.
  5. `git merge --ff-only --no-overwrite-ignore <commit>`. Se falhar, regravar os arquivos guardados e parar.
  6. Gravar `state: done` e `result`. A partir daqui, uma falha é aviso, não erro.
  7. Juntar o `origins.json` da cópia ao do projeto, em que o da cópia vence, antes de a biblioteca ler a pasta do projeto. Abrir a pasta do projeto e chamar `clean_up`: copiar `keep` e os arquivos de `.braid/` fora do Git, `git worktree remove --force <cópia>` e `git update-ref -d refs/heads/<branch> <commit conhecido>`, só com o prefixo `braid/`.

- [x] **Passo 4:** Rust `workspace` e Harness. Esperado: passam. Final.
- [x] **Passo 5: commit** `feat(tasks): conclude a task in the local branch`

---

## PR 4: a visão Tarefas

### Tarefa 10: o nome

**Arquivos:** os textos com **Desenvolvedor** em `src`, `src-tauri/src`, `docs`, `README.pt-BR.md`, `AGENTS.md`, `.agents` e `tests`, e **Developer** em `README.md`. Não mudar `docs/superpowers/`, que registra decisões passadas.

- [x] **Passo 1:** em `tests/studio/navigation.spec.mjs`, `the project areas are Designer and Tarefas`: as opções de `Área do projeto` são exatamente `["Designer", "Tarefas"]`. Trocar o nome nos outros testes.
- [x] **Passo 2:** Studio `project areas`. Esperado: falha com `Desenvolvedor`.
- [x] **Passo 3:** trocar os textos, um a um, porque “em Desenvolvedor” e “do Desenvolvedor” pedem ajustes de artigo. O chat passa a ser **Chat de Tarefas**. Os comandos de `commands.ts` mudam só o grupo.
- [x] **Passo 4:** `grep -rn "Desenvolvedor" src src-tauri/src docs tests .agents AGENTS.md README.pt-BR.md | grep -v docs/superpowers` não devolve linhas. Node e Studio `navigation`. Esperado: passam.
- [x] **Passo 5: commit** `refactor(ui): rename the Desenvolvedor view to Tarefas`

### Tarefa 11: lista, rascunho e conversa

**Arquivos:** criar `src/lib/tasks.ts`, `src/agent/tasks/{useTasks.ts,TaskList.tsx,TaskForm.tsx,TaskHeader.tsx}`, `tests/tasks.test.mjs`, `tests/studio/tasks.spec.mjs`. Alterar `src/App.tsx`, `src/agent/AgentPanel.tsx`, `src/shell/TopBar.tsx`, `src/agent/useDevServer.ts`, `tests/studio/app.mjs`, `scripts/test-affected.mjs`, `tests/affected.test.mjs`. Skills: `studio-e2e-test`.

**Interfaces**

```ts
// src/lib/tasks.ts
export type TaskNotice = "working" | "waiting" | null;          // Agente trabalhando | Aguardando você
export function visibleTasks(tasks: Task[], filter: "active" | "finished"): Task[];
export function taskNotice(open: boolean, busy: boolean, permissions: number): TaskNotice;
export function nextAction(task: Task, conflicts: number): "start" | "conclude" | "resolve" | null;
export function projectPathOf(workspace: WorkspaceSnapshot): string | null;  // task?.projectPath ?? targetRepoPath
// src/agent/tasks/useTasks.ts
export type Panel = { view: "list" } | { view: "form"; id: string | null } | { view: "conversation" };
export function useTasks(options: { workspace: WorkspaceSnapshot | null; onSwitch: (next: WorkspaceSnapshot, warning: string | null) => void; notify: (text: string) => void }): TaskController;
```

- [x] **Passo 1: escrever os testes que falham.** Node: as quatro funções puras. Studio, em `1100×700` e `1440×900`:

```js
test("the list takes the place of the chat and the app stays beside it")
test("a draft keeps title, description and chosen context without Git")
test("opening a task shows its conversation, its state and the way back")
test("back to the tasks keeps the task open")                       // no open_task call, row says Aberta, view selector has the title
test("the free conversation opens the project folder")              // open_task { id: null }
test("Implementar goes to the open task, and to the free conversation without one") // no task: conversation opens, no open_task call
test("finished tasks are only in their filter, with files and commit")
test("Designer shows which task is open")
test("a task never becomes a recent project")                       // braid.recent-projects has only the project
test("switching waits for the agent")                               // buttons off with the reason
```

- [x] **Passo 2:** Node e Studio `tasks`. Esperado: falham.
- [x] **Passo 3: implementar.** `Panel` começa em `list`. O cabeçalho só mostra uma ação quando o diálogo dela existir, nas tarefas 12 a 14. Todo pedido preparado (`prepareCodePrompt`, `requestImplementation`, fila de telas, rascunho de projeto novo) troca para `conversation`, sem mudar de pasta. Isso já leva o pedido para a tarefa aberta ou para a conversa livre, porque o `useAgent` segue a pasta aberta. `projectPath` vem de `projectPathOf`, inclusive ao recarregar a janela. Script lembrado e compartilhamento do navegador usam o caminho do projeto. A preferência por um Vite externo continua pelo caminho aberto, porque aquele servidor mostra a pasta, não a cópia. Trocar de repositório fica desligado em uma tarefa, com o motivo. Sem pasta de código, a visão mostra a conversa como hoje. O rascunho escolhe o contexto pelo `ContextPicker` atual. O contexto da tarefa aparece como etiquetas acima do campo, e clicar em uma a anexa ao próximo pedido. Em `app.mjs`, `openDeveloper` ganha a passagem pela **Conversa livre**, para que as outras specs não mudem.
- [x] **Passo 4:** acrescentar `tasks` a `agentSpecs` e o caso em `affected.test.mjs`. Node e Studio `tasks`. Esperado: passam.
- [x] **Passo 5: commit** `feat(tasks): show the tasks in place of the chat`

### Tarefa 12: começar pela tela

**Arquivos:** criar `src/agent/tasks/StartTaskDialog.tsx`. Alterar `useTasks.ts`, `tasks.spec.mjs`, `tauri.mjs`.

- [x] **Passo 1: escrever os testes que falham**

```js
test("Começar without Git shows the files and asks before creating the repository") // identity asked only when missing
test("a folder inside another repository says which root to open")                  // no Iniciar Git button
test("a blocked repository names the option")
test("Começar shows the base and asks what to do with local changes")               // Levar para a tarefa | Começar sem elas, no default
test("an unsaved .fig is saved or the start stops")
test("local files show only names and start unticked")
test("a failure keeps the draft and what the person chose")
```

- [x] **Passo 2:** Studio `Começar`. Esperado: falha.
- [x] **Passo 3: implementar** um diálogo com as etapas que o projeto precisa, na ordem: Git, `.fig` não salvo, alterações, arquivos locais. Sem nenhuma pendência, mostra só a base e **Começar**. Textos das escolhas: “Levar para a tarefa. A pasta do projeto não muda.” e “Começar sem elas. A tarefa parte só do que está no Git.”
- [x] **Passo 4:** Studio `tasks`. Esperado: passa.
- [x] **Passo 5: commit** `feat(tasks): start a task from the interface`

### Tarefa 13: concluir e descartar pela tela

**Arquivos:** criar `src/agent/tasks/ConcludeDialog.tsx`. Alterar `TaskHeader.tsx`, `useTasks.ts`, `tasks.spec.mjs`, `tauri.mjs`.

- [x] **Passo 1: escrever os testes que falham**

```js
test("Concluir shows files, manual edits and the diff before anything happens")
test("each blocker says what to do")                    // the five of Review, without the confirm button
test("leftovers are named, and each one goes to the folder or is deleted")  // says when it replaces the one there
test("a review that got old is read again")
test("Descartar lists what is lost and asks")
test("after concluding, the list and the project folder are open")
test("a cleanup that failed is a warning, and Terminar a limpeza tries again") // finished task that still has `copy`
```

- [x] **Passo 2:** Studio `Concluir`. Esperado: falha.
- [x] **Passo 3: implementar.** A diferença aparece em texto com rolagem própria, com linhas `+` e `-` também distintas sem cor. Se `baseAdvanced`, o diálogo diz que as mudanças da base entram primeiro. Se `concludeTask` parar por conflito, abrir a conversa da tarefa com os arquivos nomeados. A tarefa 14 completa esse caminho.
- [x] **Passo 4:** Studio `tasks`. Final.
- [x] **Passo 5: commit** `feat(tasks): conclude and discard from the interface`

### Tarefa 14: atualizar e resolver conflitos

**Arquivos:** criar `src/agent/tasks/ConflictPanel.tsx`. Alterar `TaskHeader.tsx`, `useTasks.ts`, `src/lib/tasks.ts`, testes e mock.

**Interfaces:** `firstDifferentScreen(task: ParsedFigDocument, base: ParsedFigDocument): string | null` em `src/lib/tasks.ts`, com o id do primeiro quadro diferente.

- [x] **Passo 1: escrever os testes que falham**

```js
test("Atualizar tarefa brings the base and says when there is nothing new")
test("a text conflict goes to the agent only after the person sends it")   // prefill with the files, no automatic send
test("a text conflict solved in the editor is confirmed by the person")    // Já resolvi: side "edited"; markers left: it says so
test("a .fig conflict shows both versions side by side with their names")  // Versão da tarefa | Versão de main
test("a deleted file asks which side stays")
test("Cancelar atualização returns to the state before it")
test("edits that a choice or the cancel would lose are named, and only a second click discards them")
```

- [x] **Passo 2:** Node e Studio `conflict`. Esperado: falham.
- [x] **Passo 3: implementar.** As prévias usam `renderNodeToDataUrl` de `src/canvas/exporter.ts` com o quadro de `firstDifferentScreen`. Sem quadro diferente ou sem prévia, mostrar nome, tamanho e quantidade de telas. Com conflito aberto, a próxima ação do cabeçalho é **Resolver conflito**.
- [x] **Passo 4:** Node e Studio `tasks`. Esperado: passam.
- [x] **Passo 5: commit** `feat(tasks): resolve conflicts of a task`

### Tarefa 15: documentação da visão

**Arquivos:** criar `docs/tarefas.md`. Alterar `docs/README.md`, `docs/product-decisions.md`, `docs/guia-de-uso.md`, `docs/code-e-agente.md`, `README.md`, `README.pt-BR.md`, `src/agent/AGENTS.md`, `src/AGENTS.md`, `src-tauri/src/workspace/AGENTS.md`.

- [x] **Passo 1:** `docs/tarefas.md` explica o caminho de um rascunho até a conclusão, o que o Braid faz e nunca faz no Git, o que fica fora do commit e onde os dados ficam. `product-decisions.md` recebe o contrato novo: o Braid executa Git no repositório, só pela lista fechada. O comentário no topo de `iteration/mod.rs` passa a valer só para pontos de restauração e experimentos.
- [x] **Passo 2:** Harness e Final. Esperado: passam.
- [x] **Passo 3: commit** `docs: explain tasks with local Git`

---

## PR 5: volta de pedido e fim dos experimentos

### Tarefa 16: voltar um pedido, levar a conversa livre e sugerir contexto

**Arquivos:** criar `src/agent/tasks/RequestCommitCard.tsx`. Alterar `src-tauri/src/acp/turn.rs` (o prompt da tarefa passa a oferecer o bloco `braid-context`), `AgentPanel.tsx`, `src/lib/agentMarkdown.ts`, `src/lib/tasks.ts`, `useTasks.ts`, testes e mock.

**Interfaces:** `contextSuggestions(answer: string, documents: ParsedFigDocument[], chosen: ContextRef[]): ContextRef[]`, que lê o último bloco ` ```braid-context ` com `[{ "file", "nodeId" }]`, aceita só camadas que existem e devolve no máximo 5.

- [x] **Passo 1: escrever os testes que falham**

```js
// Node
test("context suggestions ignore layers that do not exist, repeated ones and broken JSON")
// Studio
test("each request of a task shows its commit, its files and what stayed out")
test("going back says that later requests leave too")
test("the free conversation keeps its restore point")
test("Criar tarefa com estas alterações opens the draft and starts with the changes") // carry chosen, shown only with changes in the folder
test("a suggested layer enters the context only after a click")
```

- [x] **Passo 2:** Node e Studio `tasks`. Esperado: falham.
- [x] **Passo 3: implementar.** `RequestCommitCard` segue `CheckpointCard`. Confirmação: “Voltar ao que havia antes deste pedido? Os pedidos seguintes também saem. Nada é apagado do histórico: o Braid cria um commit novo.” **Criar tarefa com estas alterações** aparece depois de um pedido da conversa livre que deixou `checkpoint.files`.
- [x] **Passo 4:** Node e Studio `tasks`. Esperado: passam.
- [x] **Passo 5: commit** `feat(tasks): undo a request and take the free conversation to a task`

### Tarefa 17: retirar os experimentos

**Arquivos:** alterar `workspace/iteration/experiment.rs`, `src/agent/CodeHistory.tsx`, `tests/studio/code-ux.spec.mjs`, `docs/iteracao-em-code.md` e os `AGENTS.md` citados por ele.

- [x] **Passo 1: escrever os testes que falham.** Rust: `a_new_experiment_is_refused` e `an_existing_one_can_be_resumed_applied_and_discarded`. Studio: `the experiment bar only appears for one that already exists`.
- [x] **Passo 2:** Rust `experiment` e Studio `experiment`. Esperado: falham.
- [x] **Passo 3: implementar.** `Action::Start` só retoma um experimento existente. `create_git` sai do produto e fica nos testes, que precisam montar um experimento. O botão de iniciar sai.
- [x] **Passo 4:** Rust `workspace` e Studio `code-ux`. Esperado: passam.
- [x] **Passo 5: commit** `refactor(iteration): stop creating private experiments`

### Tarefa 18: uso real

- [x] **Passo 1:** no app aberto com `pnpm tauri:dev`, sem internet, em um projeto criado pelo Braid e com Git ainda não iniciado: iniciar Git, alterar dois arquivos à mão, criar uma tarefa que leva os dois, fazer um pedido de design e um de código, editar um terceiro arquivo na pasta e concluir. Conferir: um commit na `main`, o terceiro arquivo como a pessoa o deixou, `git worktree list` só com a pasta e nenhuma branch `braid/`.
- [ ] **Passo 2:** repetir com um agente real por provedor disponível, um conflito em `.fig` e a pasta em outra branch. Registrar o que não pôde ser testado. *Feito com um agente roteirizado. Falta um agente real: não havia login de Claude Code, Codex nem Devin para o teste.*
- [x] **Passo 3:** conferir a visão em `1100×700` e `1440×900`, nos temas claro e escuro, se a pessoa pedir a revisão no navegador (skill `studio-ui-visual-qa`). *Conferido na janela do app, e não no navegador.*
- [x] **Passo 4:** Final. Atualizar a situação da especificação e deste plano, e o que mudou em `docs/tarefas.md`.
- [x] **Passo 5: commit** `docs: record the first stage of tasks as done`

## Cobertura da especificação

| Parte | Tarefas |
| --- | --- |
| A visão Tarefas | 10, 11, 16 |
| A tarefa, etapas e contexto | 4, 7, 11, 16 |
| Começar: Git, base, alterações, arquivos ignorados, cópia, aprovações | 3, 5, 6, 12 |
| Git: lista fechada, configuração, conteúdo, mensagem, autor, voltar | 1, 2, 7, 8, 16 |
| Concluir sem GitHub e descartar | 8, 9, 13, 14 |
| Segurança nesta etapa | 1, 2, 7 |
| O que sai do Braid | 17 |
| Pronta quando | 18 |

Ficam para as etapas 2 e 3: estado **Em revisão**, base remota, GitHub, issues, PRs, a linha **No ar** e a publicação.
