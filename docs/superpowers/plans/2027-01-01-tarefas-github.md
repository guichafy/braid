# Tarefas com GitHub: plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use `superpowers:subagent-driven-development` ou `superpowers:executing-plans` para implementar este plano tarefa por tarefa. Os passos usam caixas (`- [ ]`) para acompanhamento.

**Objetivo:** um projeto local chega ao GitHub sem perder tarefas, e uma issue vira PR em rascunho, passa pela CI e é integrada pelo Braid.

**Arquitetura:** `src-tauri/src/github/` cuida da conta, da API e da ligação do projeto. `workspace/git/network.rs` é o único lugar que busca e envia. `workspace/task/` ganha o envio, a leitura e a integração, e reaproveita a atualização, a revisão e a limpeza da etapa 1. A branch que vai ao GitHub é uma versão limpa, montada pelo Braid, e não a branch da tarefa.

**Tecnologias:** Tauri v2 e Rust, React 19, TypeScript, Tailwind CSS v4, `reqwest` e `axum` (já no projeto), Playwright, `node --test` e o programa `git` da pessoa. Nenhuma dependência nova.

**Situação:** aprovado em 01/01/2027, só com o login pelo GitHub CLI. O [login próprio do Braid](#login-próprio-adiado) ficou para depois.

**Desenho:** [Fio completo](../specs/2026-12-30-fio-completo-design.md), etapa 2. Leia também [tarefas.md](../../tarefas.md), que vale onde a etapa 1 ficou diferente do desenho.

## Restrições gerais

- Interface e documentação em português do Brasil. Identificadores, comentários e nomes de testes em inglês.
- **Sem GitHub, nada muda.** Um projeto sem ligação não faz nenhum pedido de rede, e os testes da etapa 1 continuam passando sem alteração.
- **Nunca:** `push --force`, `--force-with-lease`, reescrever commits, apagar branch no GitHub, enviar a outro endereço que não o ligado, contornar regra do repositório ou mudar a configuração global.
- **O token** do GitHub CLI é lido na hora e não é guardado. Ele não aparece em argumento de processo, arquivo, log, erro, resposta de IPC nem no ambiente do agente.
- **Consentimento:** criar repositório, primeiro envio, publicar issue e integrar mostram antes o que vai acontecer. Depois de **Publicar issue**, o envio da branch e o PR em rascunho não pedem outro clique, e o diálogo da issue diz isso.
- Todo texto que vem do GitHub (issue, log, nome de verificação, erro) é dado. Vai ao agente em bloco identificado e à tela como texto puro. Imagens e links não são baixados.
- Um pedido de rede nunca segura a trava do workspace nem a do turno. Só a troca de pasta e a mudança de arquivos seguram.
- Nenhum teste automático acessa o GitHub real nem o `gh` instalado.
- Cada comando IPC muda junto em `src-tauri/src/lib.rs`, `src/lib/tauri.ts`, `src/types/index.ts` e `tests/studio/tauri.mjs`, seguido de `pnpm check:harness`. Use a skill `tauri-ipc-command`.
- Leia o `AGENTS.md` do módulo antes de editar. Os de `acp/` e `workspace/` estão no limite de 12.000 bytes: troque texto, não acrescente.
- **Commits, push e PRs em rascunho estão autorizados**, em branches próprias. Merge e mudança na `main` são da pessoa.

| Nome nos passos | Comando |
| --- | --- |
| Rust `x` | `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib x` |
| Node | `pnpm test` |
| Studio `x` | `pnpm build && pnpm exec playwright test --config tests/studio/playwright.config.mjs -g "x"` |
| Harness | `pnpm check:harness` |
| Final | `pnpm test:affected` |

## O que foi verificado

| Observação | Consequência |
| --- | --- |
| No Git 2.53, um cabeçalho em `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`, limitado ao endereço, autentica `fetch` e `push` (reproduzido com um servidor local) | O token não passa por argumento nem por programa auxiliar |
| Uma regra `url.<endereço>.insteadOf` com o endereço inteiro vence as mais curtas, como a que troca HTTPS por SSH na configuração global (reproduzido) | O endereço enviado é sempre o que o Braid montou. Uma regra com o mesmo endereço inteiro vence a do Braid e precisa ser recusada |
| `-c credential.helper=` também desliga um `credential.<url>.helper` do repositório (reproduzido) | Nenhum programa do repositório roda |
| `git push --porcelain` diz na saída padrão por que foi recusado (reproduzido) | O motivo chega à tela sem ler a saída de erro |
| Os hooks ficam desligados, e é o `pre-push` do Git LFS que envia os arquivos grandes | O GitHub recusa o envio de um arquivo novo do LFS. A tela explica, e o LFS não é enviado nesta etapa |
| [PR em rascunho vale em qualquer repositório](https://github.blog/changelog/2025-05-01-draft-pull-requests-are-now-available-in-all-repositories) desde maio de 2025 | O repositório privado gratuito, que o Braid cria por padrão, aceita rascunho. A recusa continua tratada |

## Decisões deste plano

| Assunto | Decisão | Motivo |
| --- | --- | --- |
| Login | Só pelo GitHub CLI, com `gh auth token --hostname github.com` a cada operação | Escolha da pessoa em 01/01/2027. Sem o `gh` instalado e conectado, a tela diz como instalar e entrar |
| Espera pelo `gh` | 10 segundos para a resposta, 5 minutos para o processo | O `gh` renova a credencial ao responder, e interromper a troca pode desconectar a pessoa |
| Branch no GitHub | O mesmo nome da branch da tarefa, com **um commit por envio**, montado com `keep_base` | A branch local pode ter, no histórico, um arquivo que o Braid nunca envia. O commit novo sempre parte do anterior, então não há `--force` |
| Commits de outra pessoa na branch do PR | O envio para e explica. Trazê-los fica para depois | Juntar duas versões da mesma branch é outro fluxo de conflito. Nada é sobrescrito |
| Estado **Em revisão** | Calculado: tarefa em andamento com PR aberto. `TaskState` não muda | Evita um estado que contradiga o GitHub e mantém o formato salvo |
| Texto do PR | Título da tarefa, mensagem do primeiro commit enviado e `Closes #n`. Só é escrito ao abrir | Não apaga o que alguém editou no GitHub |
| Quem envia | `send_task`, chamado ao fim de cada pedido e ao abrir a visão | Um só caminho, que também recupera um envio interrompido |
| Integrar | O Braid lê `mergeStateStatus` e só segue com `CLEAN`, `UNSTABLE` ou `HAS_HOOKS` | Para quem administra o repositório, as regras podem não valer. O Braid não usa essa exceção |
| Leitura | Uma consulta GraphQL por projeto, ao abrir a visão, em **Atualizar** e a cada 60 segundos com a visão visível e um PR aberto | Uma consulta serve todas as tarefas |
| Onde fica a ligação | `dev.braid.app/github-v1.json`, por caminho do projeto | No `.git/config`, um projeto baixado poderia escolher para onde enviar |
| Servidores | Só `github.com` | GitHub Enterprise Server não foi pedido |

### Login próprio, adiado

O desenho prevê também um login do próprio Braid, por código. Fica para quando a pessoa pedir. O que já se sabe:

- Recomendação: **GitHub App**, que alcança só os repositórios escolhidos. Escrita em Contents, Issues, Pull requests e [Repository creation](https://github.blog/changelog/2026-10-13-github-app-improvements-for-least-privilege-and-management/), e leitura em Checks, Commit statuses, Actions e Metadata. Um OAuth App pediria acesso a todos.
- Aplicativos registrados a partir de 5/1/2027 [só recebem tokens que expiram](https://github.blog/changelog/2026-12-04-require-expiring-user-tokens-for-new-github-apps-and-oauth-apps-ga-ga/): [8 horas, com renovação por 6 meses](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens).
- A função `token()` da tarefa 2 é o único ponto que mudaria.

## Review Focus

1. **Quem administra um repositório protegido clica em Integrar com uma verificação obrigatória pendente:** o Braid não integra e diz o que falta, mesmo que o GitHub aceitasse. Testado na tarefa 9.
2. **Configuração global que troca `https://github.com/` por SSH:** ligar e enviar funcionam. Testado na tarefa 3.
3. **Alguém fez um commit na branch do PR pelo GitHub:** o envio para, nada é sobrescrito, e a tela explica. Testado na tarefa 7.
4. **A rede cai ou o app fecha entre enviar a branch e abrir o PR:** o próximo envio continua, sem commit nem PR repetido. Testado na tarefa 7.
5. **O PR foi integrado no GitHub, e a tarefa tem trabalho que não foi enviado:** nada é apagado, e a tarefa continua em andamento com esse trabalho. Testado na tarefa 9.

## Estrutura de arquivos

| Arquivo | Responsabilidade | PR |
| --- | --- | --- |
| `src-tauri/src/github/mod.rs`, `AGENTS.md` | `Repo`, `Token`, mapa do módulo | 1 |
| `…/github/api.rs` | REST e GraphQL, limites e recusas | 1 |
| `…/github/account.rs` | Conta e token do GitHub CLI | 1 |
| `src-tauri/src/workspace/git/network.rs` | `fetch` e `push` com endereço fixo | 2 |
| `src-tauri/src/github/connection.rs` | Oferta, criação, ligação e primeiro envio | 2 |
| `src-tauri/src/workspace/task/send.rs` | Issue, versão limpa da branch e PR | 3 |
| `…/task/remote.rs` | Leitura, integração, depois do merge e log de falha | 3 |
| `src/lib/github.ts` | Regras puras: rótulo, próxima ação e pedido de correção | 4 |
| `src/agent/tasks/useGithub.ts` | Leitura periódica e chamadas | 4 |
| `src/agent/tasks/ConnectDialog.tsx` | Entrar, escolher o repositório e primeiro envio | 4 |
| `src/agent/tasks/PullPanel.tsx`, `IssueDialog.tsx` | PR, verificações, integrar, publicar e importar | 4 |
| `tests/github.test.mjs`, `tests/studio/github.spec.mjs` | Regras puras e interface | 4 |

**Ordem dos PRs:** 1 a 3 trazem o backend com IPC e testes, sem mudar a interface. O 4 liga tudo. O 5 traz a documentação e o uso real.

---

## PR 1: conta do GitHub

### Tarefa 1: falar com a API

**Arquivos:** criar `src-tauri/src/github/mod.rs`, `api.rs` e `AGENTS.md`. Alterar `src-tauri/src/lib.rs`, o mapa do `AGENTS.md` da raiz e `scripts/test-affected.mjs` com o seu teste.

**Interfaces**

```rust
/// Checked names, so that an address made from them is always of github.com.
pub(crate) struct Repo { owner: String, name: String } // only `parse` makes one
impl Repo {
    pub(crate) fn parse(text: &str) -> Option<Self>; // "owner/name", https or ssh address of github.com
    pub(crate) fn address(&self) -> String;          // https://github.com/{owner}/{name}.git
}
/// Neither `Debug` nor `Serialize`.
pub(crate) struct Token(String);

pub(crate) struct Api { /* client, root, token */ }
pub(crate) enum Refusal { Offline, SignIn, Forbidden(String), NotFound, Limit(DateTime<Utc>), Rejected(String) }
impl Api {
    pub(crate) fn new(token: Token) -> AppResult<Self>;
    #[cfg(test)] pub(crate) fn at(root: &str, token: Token) -> Self;
    pub(crate) async fn rest(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, Refusal>;
    pub(crate) async fn graphql(&self, query: &str, variables: Value) -> Result<Value, Refusal>;
}
impl From<Refusal> for AppError; // PT-BR, and what to do next
```

- [ ] **Passo 1: testes que falham**

```rust
#[test] fn a_repository_is_read_from_the_addresses_git_keeps()   // https with and without .git, git@github.com:a/b.git, ssh://git@github.com/a/b
#[test] fn another_server_or_a_strange_name_is_not_a_repository() // gitlab.com, github.com.evil.dev, "a/../b", "-x/y", "a/b/c"
#[tokio::test] #[ignore] async fn each_refusal_says_what_to_do()  // 401 SignIn, 403, 404, 422 with errors[].message, 403 + x-ratelimit-remaining: 0, closed port
#[tokio::test] #[ignore] async fn an_error_never_has_the_token()  // the server answers with the token in the message: the text has [oculto]
#[tokio::test] #[ignore] async fn a_graphql_error_is_a_refusal()  // 200 with errors[]
#[tokio::test] #[ignore] async fn an_answer_past_the_limit_stops() // 8 MiB
```

Os testes com servidor usam `axum` em `127.0.0.1` e ficam em `--ignored`, como os outros que abrem porta.

- [ ] **Passo 2:** Rust `github::` deve falhar por falta do módulo.
- [ ] **Passo 3:** implementar. `User-Agent: Braid`, `X-GitHub-Api-Version` fixa, sem seguir redirecionamento, 30 segundos por pedido. O texto de `Rejected` vem do GitHub: uma linha, até 300 caracteres, sem caractere de controle e sem o token.
- [ ] **Passo 4:** Rust `github::` com e sem `--ignored` passa.
- [ ] **Passo 5:** commit `feat(github): talk to the API with a token that is never shown`.

### Tarefa 2: conta pelo GitHub CLI

**Arquivos:** criar `src-tauri/src/github/account.rs`. Alterar `src-tauri/src/lib.rs` e os arquivos de IPC.

**Interfaces**

- Usa: `find_outside_repo`, `Api`.
- Entrega:

```rust
/// Read from the GitHub CLI each time.
/// `project`: a `gh` inside it is never run.
pub(crate) async fn token(project: &Path) -> AppResult<Token>;
#[derive(Serialize)] pub(crate) enum Account { Missing, SignedOut, Ready { user: String } } // Missing: there is no `gh`
#[tauri::command] github_account() -> Account
```

- [ ] **Passo 1: testes que falham**, com um `gh` simulado em uma pasta temporária

```rust
#[test] fn the_token_of_the_cli_is_read_and_not_kept()   // no file of the app data has it after the call
#[test] fn a_cli_without_a_login_is_signed_out()         // status 1
#[test] fn a_computer_without_the_cli_says_so()
#[test] fn a_gh_inside_the_project_is_never_run()
#[test] fn a_slow_gh_is_left_to_finish()                 // the wait ends, the process does not
#[test] fn a_gh_that_hangs_is_stopped()                  // after its own longer limit
#[test] fn the_error_of_the_cli_is_not_shown()           // stderr with a token
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar, com o processo em uma pasta neutra. O Braid espera 10 segundos, mas não interrompe o `gh`, que pode estar renovando a credencial: a ajuda dele avisa que parar no meio pode perder o login. O processo segue sozinho por até 5 minutos. O `gh` precisa do ambiente da pessoa para abrir o cofre dele, então o ambiente não é limpo. **Passo 4:** ver passar, com Harness.
- [ ] **Passo 5:** commit `feat(github): use the account of the GitHub CLI`.

## PR 2: ligar o projeto

### Tarefa 3: buscar e enviar

**Arquivos:** criar `src-tauri/src/workspace/git/network.rs`. Alterar `git/mod.rs` (`command` recebe o ambiente extra).

**Interfaces**

```rust
pub(crate) struct Remote<'a> { pub address: String, pub token: &'a Token }
pub(crate) enum Pushed {
    Done,
    /// The branch there has commits that this one does not.
    Behind,
    Refused(String),
}
impl Git {
    /// Brings `branch` to the reference `into`. `None`: it does not exist there.
    pub(crate) fn fetch(&self, remote: &Remote, branch: &str, into: &str) -> AppResult<Option<String>>;
    /// Never forces. By address, so that no option of a named remote counts.
    pub(crate) fn push(&self, remote: &Remote, commit: &str, branch: &str) -> AppResult<Pushed>;
}
/// A local option that would send the token elsewhere, or trust another server.
fn blocked_for_network(config: &[u8], address: &str) -> Option<String>;
```

- [ ] **Passo 1: testes que falham**

```rust
#[test] fn push_and_fetch_work_with_a_global_rule_that_prefers_ssh()
#[test] fn a_branch_that_moved_there_is_behind_and_stays()        // the server keeps its commit
#[test] fn a_refusal_of_the_server_gives_its_reason()             // pre-receive that fails on the server
#[test] fn a_missing_branch_is_none()
#[test] fn local_options_that_change_the_server_are_refused()     // http.proxy, http.sslVerify, http.<url>.sslCAInfo, url.X.insteadOf = the whole address
#[test] fn the_person_global_proxy_does_not_block()
#[test] fn no_other_command_can_reach_the_network()               // after a push, `git fetch` through `run` still fails
#[test] fn a_new_lfs_file_explains_why_it_was_refused()           // server text with GH008
#[test] #[ignore] fn the_token_is_in_no_argument_and_only_goes_to_the_address() // axum with `git http-backend`; a second server is never asked with it
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar:
  - O ambiente leva `GIT_CONFIG_COUNT` com `http.<endereço>.extraHeader` (`Basic`, usuário `x-access-token`) e as duas regras `url.<endereço>.insteadOf` e `pushInsteadOf` para o próprio endereço.
  - Só nesses dois comandos, `GIT_ALLOW_PROTOCOL=https`, `protocol.https.allow=always` e `GIT_NO_LAZY_FETCH=1`. Nos testes, `file`.
  - `fetch --no-tags --no-write-fetch-head --no-recurse-submodules`. `push --porcelain --no-follow-tags --recurse-submodules=no`. Limite de 10 minutos.
- [ ] **Passo 4:** Rust `workspace::git` passa. **Passo 5:** commit `feat(git): fetch and push to one fixed address`.

### Tarefa 4: criar ou ligar o repositório

**Arquivos:** criar `src-tauri/src/github/connection.rs`. Alterar os arquivos de IPC.

**Interfaces**

```rust
pub(crate) struct Connection {
    pub project: PathBuf, pub repo: Repo, pub user: String,
    /// Name of the remote in the repository, `origin` when Braid adds it.
    pub remote: String,
    /// The main branch, there and here.
    pub branch: String,
    pub public: bool, pub sent_at: Option<DateTime<Utc>>,
}
#[derive(Serialize)] pub(crate) struct ConnectOffer {
    remotes: Vec<(String, Repo)>, name: String, branch: String, commits: usize,
    /// Files of the history that Braid never commits. They go with it.
    withheld_in_history: Vec<String>,
    revision: String,
}
#[derive(Deserialize)] pub(crate) enum Target { Create { name: String, public: bool }, Existing { repo: String, public: bool } } // `public`: what the person saw
#[tauri::command] github_connect_offer() -> ConnectOffer
#[tauri::command] github_repository(user: String, name: String) -> { repo, public } // who will see it, before sending
#[tauri::command] connect_github(user: String, target: Target, revision: String) -> Connection
#[tauri::command] github_connection() -> Option<Connection>   // only reads the file
#[tauri::command] disconnect_github()   // forgets the connection; the repository and the remote stay
pub(crate) fn connection_of(project: &Path) -> AppResult<Option<Connection>>;
```

- [ ] **Passo 1: testes que falham**

```rust
fn the_offer_counts_what_goes_and_names_the_withheld_files()   // .env committed and later deleted
fn a_new_repository_is_private_unless_asked()                  // body of the request
fn the_first_send_makes_the_branch_there_and_notes_the_date()
fn a_repository_without_a_common_commit_is_refused()           // nothing was sent or saved
fn a_repository_that_is_ahead_connects_and_says_so()
fn a_failure_after_creating_connects_to_it_the_second_time()   // does not create another
fn another_account_of_the_cli_is_told_before_sending()         // `user` is not the one that connected
fn a_moved_project_has_no_connection()
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar. A branch principal é a do repositório remoto; em um repositório novo, `main`, se existir, ou a branch da pasta. Um remoto só é gravado (`git remote add origin`) se não houver nenhum do GitHub. **Passo 4:** ver passar, com Harness.
- [ ] **Passo 5:** commit `feat(github): connect a project and send its main branch`.

## PR 3: tarefas pelo GitHub

### Tarefa 5: base no GitHub

**Arquivos:** alterar `task/mod.rs`, `start.rs`, `finish.rs` (`base_tip`) e `conclude.rs` (`taken`).

**Interfaces**

```rust
pub(crate) struct Base { pub branch: String, pub commit: String,
    /// `refs/remotes/<remote>/<branch>` of a connected project. `None`: the local branch.
    #[serde(default)] pub remote: Option<String> }
impl Base { pub(super) fn reference(&self) -> String; }
pub(crate) struct Offer { /* … */
    /// Commits of the local main branch that GitHub does not have. Not empty: the task does not start.
    pub unsent: Vec<String>,
    /// The base is the last known one, of this time.
    pub offline_since: Option<DateTime<Utc>> }
#[tauri::command] send_main_branch(revision: String) -> Connection
```

- [ ] **Passo 1: testes que falham**

```rust
fn a_task_of_a_connected_project_starts_from_the_remote_branch()   // the folder is behind, on another branch, and does not change
fn the_changes_of_the_folder_go_as_a_difference()                  // commits of the other branch do not come along
fn changes_that_do_not_apply_are_listed_and_nothing_is_created()
fn local_commits_stop_the_start_until_they_are_sent()
fn two_histories_ask_to_join_them_outside()                        // no push, no merge
fn a_protected_main_branch_shows_why_it_was_refused()
fn without_network_the_last_known_base_is_used()
fn updating_brings_the_remote_branch()
fn a_task_saved_by_the_first_stage_still_opens()                   // task.json without `remote`
fn connecting_makes_the_active_tasks_of_the_main_branch_follow_the_remote_one() // and the ones from another branch do not
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar. `connect_github` grava `remote` nas tarefas em andamento que partiram da branch principal. Buscar antes da oferta. Para levar a diferença sem exigir o Git 2.40, montar três commits temporários com `commit-tree`: a árvore do `HEAD`, e sobre ela a da base remota e a da pasta. `merge_tree` das duas últimas dá o resultado. **Passo 4:** Rust `workspace::task` inteiro passa.
- [ ] **Passo 5:** commit `feat(tasks): start and update from the branch on GitHub`.

### Tarefa 6: publicar e importar issue

**Arquivos:** criar `task/send.rs`. Alterar `task/mod.rs`, `turn.rs` (`instructions`) e os arquivos de IPC.

**Interfaces**

```rust
/// `Task.github`, with `#[serde(default)]`, as every field of it.
pub(crate) struct Link { pub issue: Option<Issue> }
pub(crate) struct Issue { pub number: u64, pub author: String, /* only of an imported one */ pub body: Option<String> }
#[tauri::command] publish_issue(id, title, body) -> Task
#[tauri::command] open_issues() -> Vec<IssueLine>          // 50 most recent, without pull requests
#[tauri::command] import_issues(numbers: Vec<u64>) -> Vec<Task>
```

- [ ] **Passo 1: testes que falham**

```rust
fn a_text_with_a_credential_is_not_published()            // `contains_secret`, and nothing was asked to the server
fn a_second_click_does_not_make_another_issue()           // the answer was lost: finds it by the mark of the task
fn an_imported_issue_makes_one_draft_even_twice()
fn the_text_of_an_issue_goes_to_the_agent_as_data_with_its_author()
fn an_issue_cannot_close_the_block_that_holds_it()        // body with ``` and with the closing line
fn a_long_issue_is_cut_and_says_so()                      // 20,000 characters
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar. A marca é um comentário HTML com o identificador da tarefa no fim do corpo. Uma issue importada preenche só o título; o texto dela aparece separado e vai ao agente dentro do JSON de dados da tarefa. **Passo 4:** ver passar, com Harness.
- [ ] **Passo 5:** commit `feat(tasks): publish and import issues`.

### Tarefa 7: enviar a branch e abrir o PR

**Arquivos:** alterar `task/send.rs`, `conclude.rs` (`keep_base` passa a `pub(super)`) e os arquivos de IPC.

**Interfaces**

```rust
// Link also has: sent: Option<Sent>, pull: Option<Pull>
pub(crate) struct Sent { /* of refs/braid/sent/<id> */ pub commit: String, /* of the task */ pub of: String }
pub(crate) struct Pull { pub number: u64, pub draft: bool, pub state: PullState, pub head: String, /* more in tarefa 8 */ }
/// The next clean commit, already in `refs/braid/sent/<id>`. `None`: there is nothing new.
fn prepare(git: &Git, task: &Task) -> AppResult<Option<String>>;
#[tauri::command] send_task(id) -> Sending   // { task, problem: Option<String> }; does nothing without a published issue
```

Como `prepare` monta o commit:

1. `fork` é o `merge-base` da branch da tarefa com a base.
2. A árvore é `keep_base(git, &fork, head)`: a da tarefa, com os arquivos retidos como estavam na base.
3. O primeiro pai é o último commit enviado ou, no primeiro envio, `fork`. Se a tarefa trouxe a base depois do último envio, `fork` é o segundo pai.
4. A mensagem é a dos commits novos da tarefa: a do pedido, ou as linhas de resumo, se houver mais de um.

- [ ] **Passo 1: testes que falham**

```rust
fn a_withheld_file_in_an_earlier_commit_never_leaves()     // `git log --all -p` of the server has no content of it
fn each_send_is_one_commit_after_the_previous_one()        // the server refuses non-fast-forward, and accepts all
fn a_send_after_an_update_has_the_base_as_second_parent()
fn undoing_a_request_sends_a_new_commit()
fn nothing_new_sends_nothing()
fn the_pull_request_is_a_draft_and_closes_the_issue()
fn a_repository_without_drafts_only_gets_the_branch()      // 422: `problem` tells, and **Abrir PR** makes an ordinary one
fn a_lost_answer_finds_the_pull_request_that_exists()      // GET pulls?head=… before POST
fn a_network_failure_keeps_the_commit_for_the_next_send()
fn a_commit_of_someone_else_stops_the_send()               // their commit stays there
fn a_workflow_without_permission_says_which_one_is_missing() // `gh auth refresh -s workflow`
fn a_send_does_not_hold_the_turn()
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar. A referência é gravada antes do envio, para que uma interrupção não perca o commit. **Passo 4:** ver passar, com Harness.
- [ ] **Passo 5:** commit `feat(tasks): send a clean branch and open a draft pull request`.

### Tarefa 8: ler o GitHub

**Arquivos:** criar `task/remote.rs`. Alterar os arquivos de IPC.

**Interfaces**

```rust
pub(crate) struct Check { pub name: String, pub state: CheckState /* Waiting, Passed, Failed, Skipped */, pub required: bool, pub job: Option<u64>, pub address: Option<String> }
// Link also has: read_at: Option<DateTime<Utc>>
// Pull also has: merge: MergeState, review: Option<String>, checks: Vec<Check>, merged_as: Option<String>
#[derive(Serialize)] pub(crate) struct GithubState { connection: Option<Connection>, tasks: Vec<Task>, problem: Option<String> }
#[tauri::command] read_github() -> GithubState
```

- [ ] **Passo 1: testes que falham**

```rust
fn one_request_reads_every_task()
fn checks_and_statuses_are_one_list()                 // CheckRun and StatusContext, the required ones first
fn without_network_the_last_answer_stays_with_its_time()
fn a_closed_pull_request_gives_the_task_back()        // `pull` goes away, the copy stays
fn a_renamed_or_deleted_repository_is_told()
fn reading_changes_no_file_and_no_branch()
fn an_address_that_is_not_of_github_is_dropped()
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar com uma consulta GraphQL que usa um apelido por PR. **Passo 4:** ver passar. **Passo 5:** commit `feat(tasks): read pull requests and checks`.

### Tarefa 9: integrar e terminar

**Arquivos:** alterar `task/remote.rs`, `conclude.rs` (`Plan::apply` recebe o commit de partida, em vez de supor `commit^`) e os arquivos de IPC.

**Interfaces**

```rust
#[tauri::command] integrate_task(id, head: String) -> Integration  // { merged: bool, missing: Vec<String> }
/// Called by the view when `merged_as` appears and no agent works. Holds the turn.
#[tauri::command] finish_merged_task(id) -> Opened
/// Takes the folder from its main branch to `to`. Answers why it did not.
pub(super) fn advance(folder: &Git, task: &Task, to: &str) -> AppResult<Option<String>>;
```

- [ ] **Passo 1: testes que falham**

```rust
fn a_required_check_that_waits_stops_the_merge()       // BLOCKED: no merge request reached the server
fn a_head_that_is_not_the_one_on_screen_stops_the_merge()
fn work_that_was_not_sent_stops_the_merge()            // pending edits and commits
fn one_commit_is_preferred_among_the_allowed_ways()    // squash, rebase, merge
fn a_refusal_of_github_is_shown_as_it_is()
fn a_merge_ends_the_task_and_advances_the_folder()     // several commits at once
fn a_merge_made_on_github_ends_the_task_too()
fn a_folder_that_cannot_advance_stays_and_says_why()   // other branch, local commits, change in the same file; the task ends anyway
fn files_outside_git_keep_the_copy_until_the_person_answers()
fn work_that_was_not_sent_keeps_the_task_going()       // `pull` and `sent` go away; the next send starts from the new base
fn a_merge_during_a_request_waits_for_its_end()
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar. A ordem em `integrate_task`: conferir o que não foi enviado, reler o PR, retirar o rascunho, esperar até 20 segundos enquanto o estado for `UNKNOWN` e pedir o merge com `sha`. **Passo 4:** Rust `workspace::task` inteiro passa.
- [ ] **Passo 5:** commit `feat(tasks): merge the pull request and end the task`.

### Tarefa 10: trecho do log de uma falha

**Arquivos:** alterar `github/api.rs`, `task/remote.rs` e os arquivos de IPC.

**Interfaces:** `#[tauri::command] failed_check(id, job: u64) -> FailedCheck` com `{ name, step: Option<String>, log: String, cut: bool }`.

- [ ] **Passo 1: testes que falham**

```rust
fn the_excerpt_ends_at_the_first_error()               // lines before `##[error]`, without time stamps and colors
fn the_excerpt_has_a_limit()                           // 16 KiB, cut at a line
fn a_credential_in_the_log_is_hidden()
fn the_redirect_is_followed_once_without_the_token()   // https only
fn a_log_that_is_gone_says_so()                        // 404 and 410
```

- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar. **Passo 4:** ver passar, com Harness. **Passo 5:** commit `feat(tasks): read why a check failed`.

## PR 4: interface

### Tarefa 11: conectar ao GitHub

**Arquivos:** criar `src/agent/tasks/ConnectDialog.tsx`, `useGithub.ts`, `src/lib/github.ts`, `tests/github.test.mjs` e `tests/studio/github.spec.mjs`. Alterar `TaskList.tsx`, `StartTaskDialog.tsx`, `SettingsDialog.tsx`, `App.tsx` e `scripts/test-affected.mjs`.

- No rodapé da lista: **Só neste computador · Conectar ao GitHub**, ou `dono/nome · enviado há 3 min` com **Atualizar**. Em **Configurações**, a seção **GitHub** mostra a conta, a ligação e **Desconectar**.
- Passos do diálogo: conferir a conta, escolher o repositório e conferir o envio. Sem o `gh`, mostra como instalar. Sem login, mostra `gh auth login`, com **Copiar comando** e **Conferir de novo**.
- Antes do primeiro envio: conta, nome, **privado** ou **público**, quantidade de commits e o aviso de que o histórico inteiro vai. Se houver arquivos retidos no histórico, os nomes aparecem, e o botão vira **Enviar mesmo assim**.
- **Começar a tarefa** mostra os commits que faltam enviar, com **Enviar commits**, e avisa quando usa a última base conhecida.

- [ ] **Passo 1: testes que falham.** Studio: com a conta do `gh`; sem o `gh`; `gh` sem login e **Conferir de novo**; criar privado; arquivo retido no histórico; começar com commits por enviar; sem internet; nenhum pedido de rede em projeto sem ligação.
- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar com `TaskDialog`, `Names` e `useAction`, que já existem. **Passo 4:** Studio `github` e `tasks` passam em `1100×700` e `1440×900`, nos temas claro e escuro.
- [ ] **Passo 5:** commit `feat(tasks): connect a project to GitHub`.

### Tarefa 12: issue, PR e CI na tarefa

**Arquivos:** criar `src/agent/tasks/PullPanel.tsx` e `IssueDialog.tsx`. Alterar `TaskHeader.tsx`, `TaskList.tsx`, `TaskForm.tsx`, `src/lib/tasks.ts` (`nextAction`), `useTasks.ts` e `useGithub.ts`.

**Interfaces**

```ts
type NextAction = "conclude" | "resolve" | "issue" | "pull" | "integrate" | null;
/** `remote`: the base of the task is on GitHub. The others end as in the first stage. */
export function nextAction(task: Task, updating: boolean, remote: boolean): NextAction;
export function stateLabel(task: Task): string; // "PR em rascunho", "Em revisão", "Verificação falhou", "Pronto para integrar"
/** What to do before the merge, in order, for the person. Empty: it can be merged. */
export function missing(pull: Pull): string[];
export function fixRequest(check: FailedCheck): string; // the log goes as data, in a block that it cannot close
```

- **Publicar issue** mostra título, texto, repositório e se é público, e diz que, depois disso, o Braid envia a branch e abre o PR em rascunho ao fim de cada pedido.
- Abaixo do cabeçalho: `#40`, `PR #41` e um resumo das verificações, que abre a lista com as obrigatórias primeiro. Em uma falha, **Pedir correção ao agente** preenche o campo de mensagem, e a pessoa envia.
- **Integrar** abre a revisão da etapa 1 com os arquivos e o que falta. Com alterações não enviadas, o botão é **Enviar alterações**.
- **Importar issues** fica ao lado de **Nova tarefa**, só em projeto ligado.
- Depois do merge, a tarefa vai para as concluídas com o número do PR. Se a pasta não avançou, a tela diz por quê.

- [ ] **Passo 1: testes que falham.** Node: `nextAction`, `stateLabel`, `missing` e `fixRequest`, inclusive com um log que tenta fechar o bloco. Studio: publicar e ver o PR aparecer; rascunho recusado; falha na CI até o campo preenchido; **Integrar** bloqueado por verificação obrigatória; integrado no GitHub com sobras na cópia; integrado com trabalho não enviado; importar duas issues; tarefa de outra branch que ainda se conclui localmente; leitura a cada 60 segundos só com a visão visível.
- [ ] **Passo 2:** ver falhar. **Passo 3:** implementar. **Passo 4:** Studio `github` e `tasks` e Node passam.
- [ ] **Passo 5:** commit `feat(tasks): follow the pull request in the task`.

## PR 5: documentação e uso real

### Tarefa 13: documentação

- [ ] **Passo 1:** atualizar [tarefas.md](../../tarefas.md) (ligar, o que vai e o que nunca vai, issues, PR, integrar, sem internet, limites), [product-decisions.md](../../product-decisions.md), [README](../../../README.md) e [README.pt-BR](../../../README.pt-BR.md), o [índice](../../README.md), os `AGENTS.md` de `workspace/`, `acp/` e `github/` e a seção “O que mudou na etapa 2” do desenho.
- [ ] **Passo 2:** Harness e Final. Commit `docs: explain tasks with GitHub`.

### Tarefa 14: uso real

Precisa da autorização da pessoa para criar e usar um repositório de teste na conta dela. O token nunca é lido nem mostrado por quem testa.

- [ ] **Passo 1:** projeto local com uma tarefa em andamento. Conectar pelo `gh`, criar um repositório privado e conferir no GitHub que só foi o que a tela mostrou.
- [ ] **Passo 2:** importar uma issue, fazer um pedido com Claude Code, ver o PR em rascunho, quebrar a CI, pedir a correção e integrar. Conferir a pasta, a issue fechada e a cópia removida.
- [ ] **Passo 3:** integrar outra tarefa pelo site do GitHub, com o Braid fechado, e abrir o Braid.
- [ ] **Passo 4:** procurar o token nos dados do app, nos logs e em `/proc/<pid>/cmdline` durante um envio. Registrar o que não foi testado, como macOS e Windows.

## Fora desta etapa

Login próprio do Braid, publicar no Pages, trazer commits de outra pessoa na branch do PR, enviar arquivos do Git LFS, GitHub Enterprise Server, vários remotos, forks, revisão de código no Braid, auto-merge, fila de merge e apagar a branch no GitHub depois do merge.
