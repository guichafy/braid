# Plugins e MCP do agente: plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use `superpowers:subagent-driven-development` ou `superpowers:executing-plans` para implementar este plano tarefa por tarefa. Os passos usam caixas (`- [ ]`) para acompanhamento.

**Objetivo:** o Braid decide, mostra e entrega tudo o que o agente recebe (plugins, skills, MCPs e instruções), sem herdar a configuração pessoal, e o MCP do Braid deixa de repetir o do shadcn.

**Arquitetura:** plugin, skill avulsa e MCP avulso viram um só tipo, `Package`: um conjunto de arquivos com digest e itens que podem ser ligados. Os arquivos aprovados ficam nos dados do app, e cada sessão recebe uma pasta montada só com os itens ligados. O isolamento por agente fica em `acp/isolation.rs` e vale em toda conexão que não seja do simulador, mesmo sem nenhum item.

**Tecnologias:** Tauri v2 e Rust, React 19, TypeScript, Vite, Tailwind CSS v4, Playwright e `node --test`. Dependência nova, só no PR 6: `keyring` 3.6.3.

**Desenho:** [Plugins e MCP do agente](../specs/2026-12-27-plugins-do-agente-design.md). Leia os dois documentos antes de começar.

## Restrições gerais

- Interface e documentação em português do Brasil. Identificadores, comentários e nomes de testes em inglês.
- **Figma offline.** Conversas, permissões e sessões de Designer e Desenvolvedor continuam separadas.
- Todo caminho relativo do repositório passa por `src-tauri/src/acp/files.rs`, sem travessia nem links simbólicos.
- O repositório só cita nomes. Comando, versão, endereço e aprovação ficam nos dados do app.
- A interface, os logs e os testes nunca mostram valores de variáveis, cabeçalhos, chaves ou endereços privados. O comando exato só aparece para pacotes públicos. Para `.mcp.json` do repositório, mostre o programa, o pacote e a quantidade de argumentos, com um atalho para abrir o arquivo.
- O app nunca copia `~/.codex/auth.json` nem escreve em `~/.claude`, `~/.codex`, `~/.agents` ou `~/.config`.
- Versões fixas: `shadcn@4.24.1`, `claude-agent-acp@0.119.2`, `codex-acp@2.16.1`.
- Limites de um pacote: 300 arquivos e 4 MiB, como hoje. Só modos `100644` e `100755`.
- Cada comando IPC muda junto em `src-tauri/src/lib.rs`, `src/lib/tauri.ts`, `src/types/index.ts` e `tests/studio/tauri.mjs`, seguido de `pnpm check:harness`.
- Leia o `AGENTS.md` do módulo e ative a skill indicada na tarefa antes de editar. O `AGENTS.md` raiz está em 95% do limite: não acrescente linha ao mapa. O módulo novo é descrito em `src-tauri/src/design_systems/AGENTS.md`.
- Sem `cargo fmt` no projeto todo. Fixtures existentes não são regeneradas.
- **Commits, push e PRs só depois da autorização da pessoa.** Os passos de commit valem a partir dela.

| Nome nos passos | Comando |
| --- | --- |
| Rust `x` | `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib x` |
| Node | `pnpm test` |
| Studio `x` | `pnpm build && pnpm exec playwright test --config tests/studio/playwright.config.mjs -g "x"` |
| Harness | `pnpm check:harness` |

## Review Focus

1. **`AGENTS.md` incluído que muda depois**, pelo agente ou por `git pull`: não vai na próxima sessão e aparece como **Precisa de revisão**. Testado na tarefa 7.
2. **Plugin com script executável:** o hook continua executável na pasta montada. Testado nas tarefas 1 e 4.
3. **`attachMcpServer: false` já gravado:** o Designer conecta com o MCP mesmo assim, porque a opção deixa de existir. Testado na tarefa 9.
4. **Troca de Design System em um projeto conectado:** o novo padrão começa como não conectado e nada dele é enviado. Testado na tarefa 9.
5. **Login do Codex abandonado no meio:** o processo termina, e a pessoa pode tentar de novo ou usar outro agente. Testado na tarefa 6.

## Estrutura de arquivos

| Arquivo | Responsabilidade | PR |
| --- | --- | --- |
| `src-tauri/src/design_systems/plugins/mod.rs` | Tipos `Package`, `Item`, `Selected`, `Setup` | 1 |
| `…/plugins/format.rs` | Ler um pacote a partir dos arquivos | 1 |
| `…/plugins/store.rs` | Arquivos por digest, padrão e estado de cada projeto | 1 |
| `…/plugins/active.rs` | Decidir o que está ligado, sem tocar em disco | 1 |
| `…/plugins/assemble.rs` | Montar a pasta da sessão | 1 |
| `…/plugins/repository.rs` | Itens encontrados no repositório | 2 |
| `…/plugins/download.rs` | Baixar um pacote do GitHub por commit | 2 |
| `…/plugins/commands.rs` | Comandos Tauri e `SetupView` | 2 |
| `…/plugins/catalog.rs` | Ler `marketplace.json` e resolver origens | 5 |
| `…/plugins/secrets.rs` | Chaves no cofre do sistema | 6 |
| `src-tauri/src/acp/isolation.rs` | Ambiente e parâmetros de sessão por agente | 2 |
| `src-tauri/src/acp/sign_in.rs` | Login do Codex na pasta do Braid | 2 |
| `src-tauri/src/acp/devin_repository.rs` | O que o Devin executaria do repositório, e o aceite | 2 |
| `src/design-system/plugins/PluginsView.tsx` | As três visões e a barra de mudanças | 2 |
| `src/design-system/plugins/PackageList.tsx` | Linhas com itens e botões | 2 |
| `src/design-system/plugins/DeliveryView.tsx` | **O que o agente recebe** | 2 |
| `src/design-system/plugins/ReviewDialog.tsx` | Revisão antes de aprovar | 2, ampliado no 5 |
| `src/design-system/plugins/AddDialog.tsx` | **Adicionar** | 6 |
| `src/lib/agentSetup.ts` | Regras puras da tela, testadas em Node | 2 |
| `src/agent/ToolkitNotice.tsx` | Aviso no chat | 3 |
| `src/shell/ToolkitDefaults.tsx` | Padrão em **Configurações** | 4 |

`AgentToolkit.tsx` é removido no PR 2. `ToolkitMarketplace.tsx` vira a visão **Explorar**.

---

## Tarefa 0: verificações, sem PR

Nenhum código de produto antes do resultado. **Se um item falhar, pare e leve o resultado à pessoa**, com a mudança que ele causa no desenho.

**Arquivos:** criar `scripts/check-agent-isolation.mjs`, que entra no primeiro commit do PR 1. Ele instala os dois adaptadores em uma pasta temporária, cria um repositório de teste com marcadores e imprime uma linha `PASSOU` ou `FALHOU` por item. Não imprime conteúdo pessoal, só contagens e a presença dos marcadores. Cada agente tem limite de 60 s, e os três rodam ao mesmo tempo.

**Situação em 27/12/2026:** medido. A pessoa escolheu pedir confirmação no caso do Devin (tarefa 7b). Todos os itens estão resolvidos.

Parâmetros finais:

```js
// Claude Code, session/new
_meta: { systemPrompt: { append: texto },
  claudeCode: { options: { settingSources: [], strictMcpConfig: true,
    plugins: [{ type: "local", path, skipMcpDiscovery: true }] } } }
// Claude Code, processo: CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
// Codex: CODEX_HOME próprio, sem CODEX_CONFIG. config.toml:
//   project_doc_max_bytes = 0
//   [[skills.config]]
//   path = "<~/.agents/skills/x/SKILL.md>"
//   enabled = false
//   [projects."<caminho real da pasta aberta>"]
//   trust_level = "untrusted"
// session/new, no topo e fora de _meta: additionalDirectories: [pasta com .agents/skills]
//   systemPrompt: { mode: "append", content: [{ type: "text", text }] }
// Devin: instruções no início do primeiro session/prompt. systemPrompt é aceito e ignorado
// Devin: XDG_CONFIG_HOME próprio com devin/config.json, e --process-model in-process
{ "version": 1, "read_config_from": { "cursor": false, "windsurf": false, "claude": false,
  "codex": false, "copilot": false, "agents_standard": false, "opencode": false,
  "vscode": false, "zed": false, "kiro": false, "cloud": false } }
```

- [x] **Claude Code, instruções.** (o texto chega ao pedido, e o `CLAUDE.md` não incluído fica de fora) `CLAUDE.md` com uma regra verificável, entregue por `systemPrompt.append`. Passa se a resposta seguir a regra e o `CLAUDE.md` do repositório não entregue não influenciar.
- [x] **Claude Code, login** por `apiKeyHelper` e por `env` em `~/.claude/settings.json`, simulados com `CLAUDE_CONFIG_DIR` temporário. Se falhar, como é esperado, confirme que `ANTHROPIC_API_KEY` em **Configurações** resolve. Isso conta como aprovação.
- [x] **Codex, login.** Com `CODEX_HOME` vazio, `authenticate` com `methodId: "chat-gpt"` abre o navegador, e a sessão seguinte responde. **Peça à pessoa para entrar na conta neste passo.**
- [x] **Codex, releitura.** Depois de `session/new`, troque `project_doc_max_bytes` no arquivo e envie um pedido. Passa se a sessão aberta mantiver o valor antigo. Se reler, use uma pasta por área e avise que haverá dois logins.
- [x] **Devin pelo ACP** com a pasta própria e `--process-model in-process`: `session/new` responde, o login continua, e a skill de teste aparece. Registre a posição do argumento em `devin acp`. Registre também se o Devin lê `AGENTS.md` sozinho: a tarefa 5 prevê os dois resultados.
- [x] **Configuração do repositório.** (Claude Code e Codex passam. O Devin não, e por isso existe a tarefa 7b) Um repositório com `.codex/config.toml`, `.devin/config.json`, `.claude/settings.json` e `.mcp.json`, cada um com um MCP e um hook que criam um arquivo marcador. Nenhum marcador pode aparecer em nenhum agente.
- [x] **Configuração pessoal.** (no Devin, regras de `~/.devin` e subagentes de `~/.agents` também continuam) Nos três agentes, um hook, uma skill, um MCP e uma instrução pessoais de teste, em uma pasta pessoal simulada. Nenhum pode aparecer. Exceção conhecida: `~/.agents/skills` e os plugins da conta no Devin. No Codex, a conferência usa o pedido capturado por um servidor local, porque a listagem do agente não basta.
- [x] **Codex, instruções não revisadas.** (chegavam. Resolvido com `project_doc_max_bytes = 0` e `systemPrompt`) Com `project_doc_max_bytes = 32768`, crie `AGENTS.override.md` no projeto e um `AGENTS.md` em uma subpasta e na pasta acima. Se algum chegar ao pedido, pare e pergunte: a pessoa aprovou só o `AGENTS.md` da raiz.
- [x] Anote os resultados na tabela **O que foi verificado** do desenho e retire os itens resolvidos de **Falta verificar**.

---

# PR 1 — Formato e montagem

O primeiro commit deste PR leva a tarefa 0: o desenho com os resultados, este plano, a linha em `docs/README.md` e o script de verificação: `docs(plugins): add the agent plugins design, plan and isolation checks`.

Branch `feat/plugin-format`. Skill: `design-system-and-shadcn-toolkit`. Nada muda para quem usa o app. O módulo entra com `#[allow(dead_code)]` em `design_systems/mod.rs`, retirado no PR 2.

### Tarefa 1: ler um pacote

**Arquivos:** criar `plugins/mod.rs` e `plugins/format.rs`. Modificar `design_systems/mod.rs` (`mod plugins;`).

**Produz:**

```rust
pub(crate) struct PackageFile { pub path: PathBuf, pub bytes: Vec<u8>, pub executable: bool }
#[serde(rename_all = "lowercase")] pub(crate) enum PackageKind { Plugin, Skill, Mcp, Repository }  // Repository: items found in the project, never named in a choice
#[serde(rename_all = "lowercase")] pub(crate) enum ItemKind { Skill, Mcp, Command, Agent, Hook }
pub(crate) enum McpSpec {
    Local { command: String, args: Vec<String>, env: BTreeMap<String, String> },
    Remote { url: String, headers: BTreeMap<String, String> },
}
pub(crate) enum Content { Folder(PathBuf), File(PathBuf), Hook { event: String, matcher: Option<String>, hook: Value }, Mcp(McpSpec) }
pub(crate) struct Item { pub id: String, pub kind: ItemKind, pub name: String, pub summary: String, pub warnings: Vec<String>, pub content: Content }
pub(crate) struct Package { pub kind: PackageKind, pub name: String, pub summary: String, pub version: Option<String>, pub items: Vec<Item>, pub unsupported: Vec<String> }
impl Package { pub fn key(&self) -> String }            // "plugin:shadcn", "skill:x", "mcp:x"
pub(crate) fn read_package(kind: PackageKind, files: &mut Vec<PackageFile>, entry: Option<&Value>) -> AppResult<Package>  // adds the entry to `files`
pub(crate) fn digest(files: &[PackageFile]) -> String   // name, bytes and the executable bit
```

Regras fixas:

- Um plugin tem manifesto em `.claude-plugin/plugin.json`, `plugin.json` ou `.codex-plugin/plugin.json`, nesta ordem. `entry` é a entrada do marketplace. Itens vêm da união de manifesto, `entry` e pastas padrão, sem repetir. Uma entrada na raiz do marketplace que lista `skills` oferece só essas.
- Com `entry`, `read_package` acrescenta aos arquivos `.braid-entry.json`, um JSON canônico só com os campos que mudam o resultado. Assim, o digest e a cópia salva incluem a entrada, e a leitura seguinte, sem `entry`, dá o mesmo pacote. Texto de catálogo e o endereço em `source` ficam de fora. Se nada sobrar, o arquivo não é criado.
- Um arquivo do autor com esse nome é recusado quando há `entry`. Sem ela, é lido como a entrada, porque uma releitura tem essa mesma forma e o conteúdo é revisado como o de um manifesto. Ele nunca chega à pasta da sessão.
- Um plugin chamado `braid`, em qualquer caixa, é recusado.
- Uma skill avulsa tem `SKILL.md` na raiz. Um MCP avulso tem só `.mcp.json`, com um servidor.
- Ids: `skill:<pasta>`, `mcp:<nome>`, `command:<nome>`, `agent:<nome>` e `hook:<Evento>:<32 dígitos do sha256 do JSON com matcher e hook>`. Um hook alterado vira outro item.
- `unsupported` recebe os nomes legíveis: `LSP`, `Monitores`, `Temas`, `Executáveis`, `Estilos de resposta`, `Fluxos de trabalho`, `Configurações do plugin` e os campos desconhecidos do manifesto. Formas que os tipos não comportam, como comandos escritos no manifesto e MCPs com `headersHelper`, entram como `Comando <nome>` e `MCP <nome>`. Um campo de MCP que não é entregue vira `Campo <campo> do MCP <nome>`, e um `SKILL.md` fora dos lugares lidos vira `Skill <pasta>`. Em uma entrada na raiz do marketplace, uma só linha avisa que há outras skills.
- MCP chamado `braid` ou `chrome-devtools` e MCP com transporte `sse` ou `ws` vão para `unsupported` como `MCP <nome>`.
- `warnings` de uma skill cita `allowed-tools` que libera `Bash`, `PowerShell` ou `Monitor` e linhas com `` !`comando` ``.
- `digest` é próprio dos pacotes. `toolkit::digest`, que fixa a skill do shadcn, não muda.

- [ ] **Passo 1: testes que falham** em `format.rs`, com arquivos em memória por um auxiliar `file(path, text)`:

```rust
#[test] fn a_plugin_lists_items_from_folders_manifest_and_marketplace_entry()
// ids == ["agent:reviewer","command:audit","hook:PreToolUse:…","mcp:docs","mcp:extra","skill:lint","skill:nested"]
#[test] fn a_hook_declared_only_in_the_manifest_is_listed()
#[test] fn a_changed_hook_gets_another_id()
#[test] fn unsupported_parts_are_named()          // [".lsp.json","monitors/…","themes/…","bin/…"] → names above
#[test] fn reserved_and_unknown_transport_servers_are_refused_by_name()
#[test] fn skill_warnings_name_bash_permissions_and_commands_run_on_load()
#[test] fn paths_outside_the_package_are_refused() // "../x", "/x", "skills/../../x" in manifest and in files
#[test] fn the_digest_covers_the_executable_bit()
```

- [ ] **Passo 2:** Rust `plugins::format`. Esperado: falha de compilação.
- [ ] **Passo 3:** implementar. Caminhos do manifesto começam com `./` e são validados por componente.
- [ ] **Passo 4:** Rust `plugins::format`. Esperado: 8 testes passam.
- [ ] **Passo 5:** commit `feat(plugins): read agent plugins, skills and MCP packages`.

### Tarefa 2: guardar arquivos, padrão e projeto

**Arquivos:** criar `plugins/store.rs`.

**Produz:**

```rust
pub(crate) enum Scope { Project(PathBuf), Default(String) }
pub(crate) struct Approval { pub source: String, pub version: String, pub digest: String, pub on: BTreeSet<String> }
pub(crate) struct DefaultSet { pub braid: bool, pub packages: BTreeMap<String, Approval> }
impl DefaultSet { pub fn digest(&self) -> String }   // packages only: `braid` is just an initial value
pub(crate) struct ProjectState {
    pub connected: BTreeSet<(String, String)>,  // profile id and default key that the person connected here
    pub dismissed: BTreeSet<String>,            // default keys whose offer was refused
    pub braid: Option<bool>,                  // None until the first connection copies the initial value
    pub repository: BTreeMap<String, String>,   // repository item id → hash that was included
    pub packages: BTreeMap<String, BTreeMap<String, Approval>>, // profile id → approvals, only when customized
    pub customized: BTreeSet<String>,         // profile ids that do not follow the default if their choice is erased
    pub seen_defaults: BTreeMap<String, BTreeMap<String, String>>, // profile id → default key → digest last customized or refused
}
pub(crate) struct PluginStore { root: PathBuf }
impl PluginStore {
    pub fn default_store() -> AppResult<Self>                      // data_file_path("plugins-v1")
    pub fn at(root: PathBuf) -> Self
    pub fn save_files(&self, files: &[PackageFile]) -> AppResult<String>
    pub fn load_files(&self, digest: &str) -> AppResult<Vec<PackageFile>>  // refuses a changed copy
    pub fn default_set(&self, key: &str) -> AppResult<DefaultSet>
    pub fn save_default(&self, key: &str, set: &DefaultSet) -> AppResult<()>
    pub fn project(&self, repo: &Path) -> AppResult<ProjectState>
    pub fn save_project(&self, repo: &Path, state: &ProjectState) -> AppResult<()>
}
pub(crate) fn default_key(ds: &DesignSystemProfile) -> String      // "shadcn" for spec shadcn-registry, else ds.id
pub(crate) fn builtin(key: &str) -> AppResult<Vec<(Approval, Vec<PackageFile>)>>
```

Regras fixas:

- `shadcn-ui` e `shadcn-base-ui` dividem a chave `shadcn`.
- `builtin("shadcn")` tem um plugin `shadcn`, com todos os itens ligados: `.claude-plugin/plugin.json`, `skills/shadcn/**` de `toolkit::official_files` e `.mcp.json` com `npx --yes shadcn@4.24.1 mcp`. As outras chaves não trazem nada. `source` é `braid`, e `version` é `4.24.1`.
- Sem arquivo gravado, `default_set` devolve o incluído no app. Gravado, vale o gravado, mesmo que o app traga uma versão nova.
- Pastas: `files/<digest>/`, `defaults/<sha256 da chave>.json` e `projects/<sha256 do caminho>.json`. Gravações por `write_private_atomic`. Arquivos entram por pasta temporária e `rename`.
- Um JSON corrompido é erro, nunca um estado vazio.
- `save_files` relê o que gravou e confere o digest, porque o macOS funde nomes que só diferem na normalização Unicode.

- [ ] **Passo 1: testes que falham:**

```rust
#[test] fn files_come_back_identical_with_their_executable_bit()
#[test] fn a_changed_or_linked_copy_is_refused()
#[test] fn the_two_shadcn_profiles_share_one_default()
#[test] fn the_builtin_default_is_the_shadcn_plugin_with_skill_and_server()
// on == {"mcp:shadcn","skill:shadcn"}; the default of "other" is empty and has braid: true
#[test] fn a_saved_default_survives_a_new_builtin_version()
#[test] fn a_corrupt_state_is_an_error_and_not_an_empty_set()
```

- [ ] **Passo 2:** Rust `plugins::store`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `plugins::store`. Esperado: 6 testes passam.
- [ ] **Passo 5:** commit `feat(plugins): keep approved packages in the app data`.

### Tarefa 3: decidir o que está ligado

**Arquivos:** criar `plugins/active.rs`. Função pura, sem disco.

**Consome:** `Package` e `Approval`. Quem chama lê o padrão e o projeto.

**Produz:**

```rust
/// What the repository saves for a customized profile: package key → ids of the items turned off.
pub struct Choice { pub packages: BTreeMap<String, Vec<String>> }
#[serde(rename_all = "camelCase")]
pub(crate) enum ItemState { On, Off, Review, Unsent, NeedsKey }
pub(crate) struct Known { pub package: Package, pub intact: bool }   // intact: the saved files still match the digest
pub(crate) struct Resolved { pub key: String, pub items: Vec<(String, ItemState)>, pub known: bool }
/// `approvals` come from the default, or from the project when `choice` exists.
pub(crate) fn resolve(connected: bool, choice: Option<&Choice>, approvals: &BTreeMap<String, Approval>,
    known: &BTreeMap<String, Known>) -> Vec<Resolved>
```

Vale a primeira linha que se aplicar:

| Projeto | Item | Estado |
| --- | --- | --- |
| `connected` é falso | qualquer | `Unsent` |
| Personalizado | pacote citado que o computador não conhece | `known: false`, sem itens |
| Qualquer | pacote com `intact: false` | `Review` |
| Segue o padrão (`choice` é `None`) | em `on` do padrão | `On`, senão `Off` |
| Personalizado | em `off` | `Off` |
| Personalizado | fora de `off` e em `on` da aprovação do projeto | `On` |
| Personalizado | fora de `off` e sem aprovação | `Review` |

Se dois MCPs ligados têm o mesmo nome, fica o da primeira chave, e o outro sai como `Off`. `NeedsKey` só é produzido no PR 5.

- [ ] **Passo 1: testes que falham:** um por linha da tabela, mais:

```rust
#[test] fn a_hook_turned_on_by_the_repository_needs_review()
#[test] fn one_server_wins_when_two_packages_share_its_name()
```

- [ ] **Passo 2:** Rust `plugins::active`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `plugins::active`. Esperado: 9 testes passam, 7 da tabela e 2 acima.
- [ ] **Passo 5:** commit `feat(plugins): resolve which items a project uses`.

### Tarefa 4: montar a sessão

**Arquivos:** criar `plugins/assemble.rs`.

**Produz:**

```rust
pub(crate) struct Selected { pub package: Package, pub files: Vec<PackageFile>, pub on: BTreeSet<String> }
pub(crate) struct NamedServer { pub name: String, pub spec: McpSpec, pub plugin_root: PathBuf, pub plugin_data: PathBuf }
#[derive(Default)]
pub(crate) struct Setup {
    pub plugin_dirs: Vec<PathBuf>,        // Claude Code
    pub shared_dir: Option<PathBuf>,      // holds .agents/skills, for Codex and Devin
    pub servers: Vec<NamedServer>,
    pub instructions: Option<String>,     // filled in PR 2
    pub excluded_skills: Vec<PathBuf>,    // SKILL.md files that Codex must not read
    pub sent: Vec<String>,                // "<package key>/<item id>@<first 12 digits of the package digest>"
}
pub(crate) fn assemble(store: &PluginStore, selected: &[Selected]) -> AppResult<Setup>
pub(crate) fn remove_stale(store: &PluginStore, older_than: Duration)
```

Regras fixas:

- As pastas de sessão ficam no cache do sistema (`dirs::cache_dir()/dev.braid.app/plugin-sessions`), porque um hook sem aspas falha em caminhos com espaço. Pacotes, escolhas e `data/<nome>/` continuam nos dados do app. Abaixo, `sessions/` é essa pasta.
- `sessions/<digest do conjunto>/plugins/<nome>/` e `sessions/<digest>/shared/.agents/skills/<plugin>--<skill>/`. A pasta é imutável: montada ao lado e movida com `rename`. Se já existir, o conteúdo é conferido antes de reutilizar.
- O manifesto é novo e só declara o que está ligado. Skills e MCPs avulsos e o pacote `Repository` vão em um plugin `braid`. Os hooks do repositório continuam usando `${CLAUDE_PROJECT_DIR}`. Um plugin de terceiros com esse nome é recusado.
- Ficam os arquivos de apoio, com o bit de execução. Saem os itens desligados, os manifestos originais, `.mcp.json` e os tipos não usados. `hooks/hooks.json` é reescrito com os hooks ligados.
- Em `shared`, `${CLAUDE_PLUGIN_ROOT}` no `SKILL.md` vira o caminho do plugin montado, e `${CLAUDE_SKILL_DIR}`, a pasta da própria skill em `shared`, porque só o Claude Code entende essas variáveis.
- `assemble` não inclui o pacote `Repository` em `sent`, porque não conhece o hash de cada item. `acp_connect` acrescenta o que falta: `repository/<item>@<12 primeiros dígitos do hash aceito>`, inclusive as instruções, e `braid/mcp:braid@app`. O Chrome DevTools não entra, porque depende da prévia.
- A cópia esvazia as pastas e os arquivos padrão do formato, inclusive `settings.json`, e repõe só os itens ligados. Nada que a revisão não listou pode sobrar em um lugar que o agente lê.
- `plugin_data` é `data/<nome>/` na raiz do armazenamento.
- `remove_stale` roda ao abrir o app, com 7 dias. Cada uso renova a data. Outra janela do app pode ter uma sessão aberta, então nada recente é apagado.

- [ ] **Passo 1: testes que falham:**

```rust
#[test] fn only_enabled_items_reach_the_folder()
#[test] fn supporting_scripts_stay_executable()
#[test] fn unsupported_parts_and_original_manifests_are_left_out()
#[test] fn loose_skills_and_servers_share_the_braid_plugin()
#[test] fn a_reused_folder_is_checked_before_use()     // tampering → rebuilt, not trusted
#[test] fn an_empty_set_creates_nothing()              // Setup::default(), no folder
#[test] fn recent_folders_survive_the_cleanup()
```

- [ ] **Passo 2:** Rust `plugins::assemble`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `plugins::` e `pnpm test:rust`. Esperado: tudo passa.
- [ ] **Passo 5:** descrever o módulo no mapa de `src-tauri/src/design_systems/AGENTS.md` e rodar Harness. Commit `feat(plugins): assemble the session folder`.

---

# PR 2 — Isolamento e aba Plugins

Branch `feat/agent-plugins-tab`, depois do merge do PR 1. Skills: `mcp-server-and-acp-change`, `tauri-ipc-command`, `design-system-and-shadcn-toolkit` e `studio-e2e-test`. As tarefas 5 a 11, com a 7b, entram juntas: isolar sem oferecer os itens do repositório tiraria o `CLAUDE.md` de quem já o usa.

### Tarefa 5: isolar cada agente

**Arquivos:** criar `src-tauri/src/acp/isolation.rs`. Modificar `acp/mod.rs`, `acp/client.rs`, `acp/config_store.rs` e `acp/inventory.rs`. Testes em `isolation.rs` e `acp/tests.rs`.

**Produz:**

```rust
pub(crate) struct Isolation { pub env: Vec<(String, String)>, pub unset: Vec<&'static str>, pub args: Vec<String>, _lock: Option<OwnedMutexGuard<()>> }
/// `data` is the app data folder: `AdapterTrustStore::folder()`, which tests already redirect.
pub(crate) async fn prepare(config: &AcpHarnessConfig, area: Mode, home: &Path, data: &Path, setup: &Setup) -> AppResult<Isolation>
pub(crate) fn session_params(provider: AgentProvider, area: Mode, permission: Option<PermissionMode>, setup: &Setup, params: &mut Value)
pub(crate) fn server_json(server: &NamedServer, npx: &Path, http: bool, key: &dyn Fn(&str) -> Option<String>) -> Result<Value, MissingInput>
pub(crate) enum MissingInput { Key(String), HttpUnsupported }
```

`SessionServers.design: Vec<Value>` vira `SessionServers.setup: Setup`. `AcpSessionInfo` ganha `sent: Vec<String>` e perde `design_mcps`.

| | Processo | `session/new` |
| --- | --- | --- |
| Claude Code | `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` | `_meta.claudeCode.options` com `settingSources: []`, `strictMcpConfig: true` e `plugins`. `_meta.systemPrompt.append` com as instruções |
| Codex | `CODEX_HOME=<data>/codex-home`, sem `CODEX_CONFIG` | `additionalDirectories: [shared_dir]` e `systemPrompt` com as instruções, no topo, e `_meta.mcpStartupAwaitTimeoutMs` como hoje |
| Devin local | `XDG_CONFIG_HOME=<data>/devin-home/<digest>` e `--process-model in-process`. Sai qualquer `--config` | só `mcpServers` |
| Devin na nuvem ou sandbox, Personalizado | sem mudança | só `mcpServers`, e nenhum no Devin remoto |

- As opções do Claude Code são montadas para **toda** combinação de área e permissão. Hoje o modo Bypass não recebe `_meta`. `disallowedTools` do Designer e `allowDangerouslySkipPermissions: false` fora do Bypass continuam.
- O ambiente do isolamento vence `config.env`. `unset` usa `Command::env_remove` depois de aplicar `config.env`.
- `codex-home/config.toml` é reescrito a cada conexão: `project_doc_max_bytes = 0`, a pasta aberta como `untrusted` pelo caminho real, `apps`, `plugins`, `remote_plugin`, `memories` e `external_agent_memory_import` como `false` em `[features]`, e cada `SKILL.md` de `~/.agents/skills` e de `excluded_skills` com `enabled = false`. Uma trava estática vai de antes da gravação até `session/new` responder ou a conexão falhar, porque Designer, Desenvolvedor e templates dividem o arquivo.
- O digest de `devin-home` cobre a área e o conjunto enviado, então uma sessão aberta nunca tem a sua pasta trocada. `remove_stale` também a limpa. `devin-home/<digest>/devin/` tem o `config.json` da tarefa 0 e as skills de `shared_dir`. As demais entradas de `~/.config` viram atalhos, para `git` e `gh` continuarem configurados.
- No Codex, `session/set_mode` é enviado mesmo quando o modo atual já é o pedido. Com o projeto `untrusted`, pular esse envio deixa **Smart** com `approval_policy = unless-trusted`. São dois pontos em `client.rs`: a negociação do modo na conexão e a troca posterior.
- No Devin, as instruções vão em um bloco de texto no início do primeiro `session/prompt` de cada sessão, e só dele. A mensagem mostrada no chat não muda.
- Um servidor remoto só é enviado se o agente anunciar `mcpCapabilities.http`.
- Uma variável citada por um MCP, do repositório ou de um pacote, é lida das variáveis do agente em **Configurações**, menos as chaves dos provedores, que nunca vão a um MCP e contam como ausentes. Sem a variável, só aquele MCP fica fora, com o motivo `Falta a variável <NOME>` ou, para uma dessas chaves, que o Braid não a entrega. Um MCP em que ainda reste `${` depois do preenchimento também fica fora, porque o agente poderia trocar a citação.
- Até a tarefa 9, `acp_connect` converte os MCPs ativos de hoje em `NamedServer` e envia as demais partes de `Setup` vazias.
- O inventário do Devin roda com o mesmo ambiente. O do Claude Code e o do Codex saem, junto dos leitores de JSON e TOML pessoais em `inventory.rs`.

- [ ] **Passo 1: testes que falham:**

```rust
#[test] fn claude_is_isolated_in_every_area_and_permission_mode()   // 2 áreas × todos os modos
#[test] fn design_keeps_its_disallowed_tools()
#[tokio::test] async fn codex_home_wins_over_the_person_environment()
#[tokio::test] async fn codex_config_distrusts_the_project_and_turns_off_personal_and_excluded_skills()
#[tokio::test] async fn codex_always_receives_the_chosen_mode()
#[tokio::test] async fn devin_gets_the_instructions_only_in_the_first_prompt()
#[tokio::test] async fn two_codex_connections_do_not_share_a_half_written_config()
#[tokio::test] async fn devin_gets_its_own_folder_and_keeps_git_and_gh()
#[test] fn variables_become_paths_keys_or_a_missing_input()
// "${CLAUDE_PLUGIN_ROOT}/a" → path; "${TOKEN}" → key or MissingInput::Key("TOKEN"); "${X:-d}" → "d"
#[tokio::test] async fn a_connection_without_items_is_still_isolated()   // agente roteirizado, área Design
#[tokio::test] async fn the_mock_agent_is_left_alone()
```

- [ ] **Passo 2:** Rust `isolation`. Esperado: falha.
- [ ] **Passo 3:** implementar e chamar `prepare` em `connect_for_area` antes de criar o processo.
- [ ] **Passo 4:** Rust `acp::`. Esperado: passa. `design_servers_require_an_explicit_pinned_local_code_request` é substituído pelos testes acima junto da função.
- [ ] **Passo 5:** `node scripts/check-agent-isolation.mjs`. Esperado: `PASSOU` em todas as linhas, menos a configuração do repositório no Devin, que continua `FALHOU` e é tratada na tarefa 7b.
- [ ] **Passo 6:** commit `feat(acp): isolate agent sessions from personal configuration`.

### Tarefa 6: entrar no Codex

**Arquivos:** criar `src-tauri/src/acp/sign_in.rs` e `src/agent/CodexSignIn.tsx`. Modificar `error.rs`, `acp/client.rs`, `acp/providers.rs`, `lib.rs`, `AgentPanel.tsx` e o mock.

**Produz:** `acp_sign_in() -> AppResult<()>`, `acp_cancel_sign_in() -> AppResult<()>` e `AppError::CodexSignIn`, com o texto `Entre na sua conta do Codex pelo Braid para continuar.` Em TypeScript, `CODEX_SIGN_IN` guarda o mesmo texto e identifica o erro.

- `acp_sign_in` inicia o adaptador com o isolamento da tarefa 5, envia `initialize` e `authenticate` com `chat-gpt` e encerra o processo. O prazo é de 5 minutos. A trava do Codex é solta logo depois de `initialize`, para o login não bloquear outra conexão.
- `connect_for_area` devolve `CodexSignIn` quando o Codex recusa por autenticação e não há chave de API. `auth_login_hint(Codex)` deixa de citar `codex login`.
- Texto: **Entrar no Codex** · “O Braid usa uma configuração do Codex separada da sua. Entre na conta uma vez. O Codex do terminal não muda.” Botões **Entrar** e, durante a espera, **Cancelar**.

- [ ] **Passo 1: testes que falham:** Rust `sign_in_ends_the_process_when_cancelled`, `sign_in_ends_the_process_when_it_times_out`, `another_codex_connection_works_while_signing_in` e `an_api_key_never_asks_to_sign_in`. Studio `Codex asks to sign in once and can be cancelled`: erro, cartão, **Entrar**, **Cancelar**, nova tentativa e conexão.
- [ ] **Passo 2:** rodar os dois. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** rodar os dois e Harness. Esperado: passa.
- [ ] **Passo 5:** commit `feat(acp): sign in to Codex in the app's own folder`.

### Tarefa 7: itens do repositório

**Arquivos:** criar `plugins/repository.rs`. Modificar `acp/files.rs` (`agent_entry`) e `acp/isolation.rs` (`repository_skills`, a mesma busca do Codex).

**Produz:**

```rust
pub(crate) enum Found { Skill, Mcp, Hook, Instructions }
pub(crate) struct RepositoryItem { pub id: String, pub kind: Found, pub name: String, pub path: String, pub detail: String, pub hash: String, pub blocked: Option<String>, pub copy: Option<String> }   // blocked: why it can never be included; copy: id of the same skill in the other folder
impl RepositoryItem { pub fn is_current(&self, accepted: &BTreeMap<String, String>) -> Option<bool> }   // None: not accepted; false: needs review
pub(crate) fn scan(root: &Path) -> Vec<RepositoryItem>
pub(crate) struct Included { pub selected: Option<Selected>, pub instructions: Option<String>, pub sent: Vec<(String, String)>, pub excluded_skills: AppResult<Vec<PathBuf>>, pub refused: Vec<(String, String)> }   // sent: item id, hash; refused: item id, reason
/// `taken` holds the ids already enabled by packages, such as "mcp:shadcn" and "skill:lint".
pub(crate) fn included(root: &Path, accepted: &BTreeMap<String, String>, taken: &BTreeSet<String>) -> Included
```

- Ids: `skill:.claude/skills/x`, `skill:.agents/skills/x`, `mcp:<nome>`, `hook:<Evento>:<hash>`, `instructions:CLAUDE.md` e `instructions:AGENTS.md`.
- Um arquivo ou pasta que não pôde ser lido aparece com o id `file:<caminho>` e o motivo em `blocked`. `refused` traz os itens bloqueados e os aceitos que ficaram de fora, e `sent`, os enviados.
- Um item só entra se o hash atual for igual ao aceito. A leitura e a comparação acontecem na mesma chamada que devolve o conteúdo.
- Nas instruções, uma linha que é só `@caminho.md` é trocada pelo conteúdo, até 5 níveis e dentro do repositório. O hash cobre o texto expandido. Fora do repositório, a linha fica como está.
- `instructions` junta os arquivos incluídos, cada um com `# <arquivo>` antes. Se um deles importa o outro por inteiro, e os dois foram enviados, o texto vai uma vez só. Os três agentes recebem o mesmo texto.
- `read_package` recusa `Repository`: este arquivo monta o `Package`. Um nome inválido no `.mcp.json` deixa só aquele item fora, com o motivo.
- `excluded_skills` lista todas as skills de `.agents/skills` e `.codex/skills`, em qualquer nível dentro delas, da pasta aberta até a raiz do Git. As incluídas chegam pela pasta montada, então nenhuma aparece em dobro. Se a busca falhar, só o Codex deixa de conectar.
- Nomes repetidos nunca personalizam o projeto. Um MCP do repositório com o nome de outro já ligado em um pacote fica fora, com o motivo `Já existe um MCP <nome> ligado`. `braid` e `chrome-devtools` ficam fora com `Nome reservado pelo Braid`.
- A mesma skill em `.claude/skills` e `.agents/skills`, comum em projetos já criados pelo app, vira um item só quando o conteúdo é igual, com o caminho de `.claude/skills`. O aceite de um caminho vale para a cópia igual no outro. Com conteúdo diferente, são dois itens, e incluir um exclui o outro. Uma skill avulsa aprovada vence a do repositório com o mesmo nome, que fica fora com `Já existe uma skill <nome> ligada`.
- `detail` de um MCP mostra o programa, o pacote, a contagem de argumentos e de variáveis e os nomes das variáveis que ele pede. O pacote só aparece para `npx` e `uvx`, sem caminho. Todo MCP local traz a frase “O Braid confere esta configuração, mas não o programa que ela inicia.” e, com um gerenciador de pacotes, também “O projeto pode mudar a origem do pacote.” O de um hook mostra o comando, com quebras de linha e caracteres invisíveis marcados, e o aviso “O Braid confere este comando, mas não os scripts que ele chama.”

- [ ] **Passo 1: testes que falham:**

```rust
#[test] fn nothing_from_the_repository_is_included_by_default()
#[test] fn an_included_file_that_changes_stops_being_sent()
#[test] fn imports_are_expanded_and_covered_by_the_hash()   // CLAUDE.md with "@AGENTS.md"
#[test] fn an_import_cycle_or_an_outside_path_is_left_as_text()
#[test] fn server_arguments_and_variables_never_reach_the_description()
#[test] fn linked_folders_are_not_followed()
#[test] fn a_repository_server_never_replaces_an_enabled_one()   // "shadcn" and both reserved names
#[test] fn copies_of_one_skill_are_listed_once()
#[test] fn an_approved_loose_skill_wins_over_the_repository()
```

- [ ] **Passo 2:** Rust `plugins::repository`. Esperado: falha.
- [ ] **Passo 3:** implementar sobre `scoped_entry` e `skill_entry`.
- [ ] **Passo 4:** Rust `plugins::repository`. Esperado: 9 testes passam.
- [ ] **Passo 5:** commit `feat(plugins): offer what the repository brings without using it`.

### Tarefa 7b: aceite da configuração do Devin

**Arquivos:** criar `src-tauri/src/acp/devin_repository.rs` e `src/agent/DevinRepositoryNotice.tsx`. Modificar `acp/client.rs`, `error.rs`, `plugins/store.rs`, `lib.rs`, `AgentPanel.tsx` e os arquivos de IPC.

**Produz:**

```rust
pub(crate) enum Note { Link, Large, Unread, Unknown, Other }
pub(crate) struct Finding { pub path: String, pub above: bool, pub servers: usize, pub hooks: usize, pub plugins: usize, pub allows_commands: bool, pub note: Option<Note> }
/// `remembered` is false when the hash does not cover everything, and then the question comes back.
pub(crate) struct DevinRepository { pub findings: Vec<Finding>, pub hash: String, pub remembered: bool }
/// None when there is no file in the folders of Devin and no skill that allows commands.
pub(crate) fn inspect(opened: &Path) -> AppResult<Option<DevinRepository>>
```

`getDevinRepository(): DevinRepository | null` (`get_devin_repository`), `approveDevinRepository(hash): void` (`approve_devin_repository`) e `AppError::DevinRepository`, com o texto `Este repositório configura o Devin. Confirme antes de conectar.` `ProjectState` ganha `devin: Option<String>`, o hash aceito, e `PluginStore::update_project` lê, muda e grava esse estado sob uma trava: a tarefa 9 usa a mesma função. `acp_connect` ganha `acceptedDevin`, o hash aceito só para aquela conexão.

- Procura `.devin` e `.cognition`, sem diferenciar maiúsculas, em cada pasta da aberta até a raiz do Git. Sem Git, só na aberta. Também procura skills de `.agents/skills` com `allowed-tools` ou `permissions` no cabeçalho.
- **O conteúdo inteiro das pastas entra no hash**, mesmo os arquivos desconhecidos, porque uma versão nova do Devin pode ler outros. `mcpServers` de `config.json` e de `mcp_config.json`, e dos pares `.local`, entram juntos em uma só parte: o próprio Devin move essa chave de um arquivo para o outro.
- Um link simbólico não é seguido. Ele aparece como `atalho`, e o aceite não é guardado: a pergunta volta a cada conexão. O mesmo vale para uma pasta acima de 300 arquivos ou 4 MiB.
- `connect_for_area` confere logo antes de iniciar o processo do Devin local, com ou sem `--sandbox` e também como **Personalizado**, em todas as áreas, e devolve `AppError::DevinRepository` sem iniciar nada. Aprovar outro hash é recusado.
- O aviso usa o texto e os dois botões do desenho. Com `plugins > 0`, acrescenta `O Devin baixa e executa plugins deste repositório. O conteúdo deles pode mudar sem nova pergunta.` Nomes de servidores, comandos e argumentos não aparecem, só contagens e caminhos.

- [ ] **Passo 1: testes que falham:**

```rust
#[test] fn a_repository_without_devin_files_is_not_asked_about()
#[test] fn every_folder_up_to_the_git_root_is_inspected()       // and none above it
#[test] fn an_unknown_file_in_the_folder_changes_the_hash()
#[test] fn moving_servers_between_devin_files_keeps_the_hash()
#[test] fn a_linked_folder_is_never_remembered()
#[test] fn a_skill_that_allows_commands_is_listed()
#[tokio::test] async fn devin_never_starts_before_the_approval()  // Code and Design, scripted agent
#[tokio::test] async fn a_changed_file_asks_again()
```

Studio, em `plugins.spec.mjs`: `Devin asks before running what the repository configures`, com **Agora não**, nova tentativa e **Conectar mesmo assim**.

- [ ] **Passo 2:** Rust `devin_repository` e Studio `Devin asks`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `acp::`, Studio `Devin asks` e Harness. Esperado: passa.
- [ ] **Passo 5:** commit `feat(acp): ask before Devin runs what a repository configures`.

### Tarefa 8: marketplace e skills nos dados do app

**Arquivos:** criar `plugins/download.rs`. Modificar `design_systems/marketplace.rs`, `toolkit.rs`, `npx.rs` se ficar sem uso, e `workspace/project.rs`.

**Produz:** `pub(crate) async fn package(client: &reqwest::Client, source: &str, commit: &str, folder: &str) -> AppResult<Vec<PackageFile>>`, extraída de `download_skill`, que preserva o modo de cada arquivo.

- As fontes e o último catálogo passam de um arquivo por projeto para `plugins-v1/market.json`, por computador. Sem isso, **Configurações** não teria catálogo sem um projeto aberto. As aprovações saem de `pins` e vão para o escopo ativo.
- `approve_marketplace_item` ganha `scope`, grava em `PluginStore` e não escreve no repositório.
- `install`, `install_files`, `copy`, `installed`, `verified` e o instalador `skills@1.12.2` saem. As duas skills da Vercel passam a ser baixadas direto no commit atual. O hash de `web-design-guidelines` não muda. O de `vercel-react-best-practices` vira `7524d94ea263d9a9bba97457903f99de323dc553a542c36361a4cc32f0973794`, porque o instalador descartava `metadata.json`, e o download direto traz a pasta inteira. Confira esse valor antes de fixar.
- `SKILLS` e `SERVERS` perdem as entradas `shadcn`, que viram o plugin incluído.
- `write_project` deixa de copiar skills.
- A aba antiga continua funcionando até a tarefa 10: `install_design_skill` permanece como atalho para aprovar nos dados do app, e `scope` ausente significa o projeto aberto.

- [ ] **Passo 1: testes que falham:** `an_approved_skill_never_touches_the_repository`, `sources_are_shared_by_every_project`, `a_project_is_created_without_copied_skills` e `downloads_keep_the_executable_bit`. Ajustar os testes existentes de `marketplace.rs` e `toolkit.rs` ao novo destino, sem afrouxar as recusas.
- [ ] **Passo 2:** Rust `design_systems::`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `design_systems::` e `workspace::`, e `BRAID_TEST_MARKETPLACE=1` com Rust `live_`. Depois, `pnpm build` e `pnpm test:studio`. Esperado: passa.
- [ ] **Passo 5:** commit `refactor(marketplace): keep approved resources in the app data`.

### Tarefa 9: comandos e conexão

**Arquivos:** criar `plugins/commands.rs`. Modificar `design_systems/mod.rs`, `lib.rs`, `acp/protocol.rs`, `acp/config_store.rs`, `acp/diagnostics.rs`, `workspace/template_studio.rs`, `workspace/project.rs`, `src/lib/tauri.ts`, `src/types/index.ts` e `tests/studio/tauri.mjs`.

**Produz:**

```ts
type SetupScope = { kind: "project" } | { kind: "default"; key: string };
type ItemState = "on" | "off" | "review" | "unsent" | "needsKey";
interface SetupItem { id: string; kind: "skill" | "mcp" | "command" | "agent" | "hook"; name: string; summary: string; detail: string | null; warnings: string[]; state: ItemState }
interface SetupPackage { key: string; kind: "plugin" | "skill" | "mcp"; name: string; summary: string; source: string; version: string; docs: string | null; builtin: boolean; known: boolean; items: SetupItem[]; unsupported: string[] }
interface RepositoryItem { id: string; kind: "skill" | "mcp" | "hook" | "instructions"; name: string; path: string; detail: string; hash: string; blocked: string | null; state: "included" | "excluded" | "review" }
interface AgentSetup { designSystem: string; defaultKey: string; connected: boolean; customized: boolean; dismissed: boolean; braid: boolean; notice: string | null; packages: SetupPackage[]; repository: RepositoryItem[]; market: DesignToolkit["market"] }
interface DeliveryEntry { id: string /* same format as AcpSessionInfo.sent */; kind: string; name: string; from: string; reason: string | null }
interface Delivery { agent: string; partial: boolean; sent: DeliveryEntry[]; left: DeliveryEntry[] }

getAgentSetup(scope): AgentSetup                         // get_agent_setup
setPackageItems(scope, key, on: string[]): AgentSetup     // set_package_items
removePackage(scope, key): AgentSetup                     // remove_package
setBraidMcp(scope, enabled): AgentSetup                 // set_braid_mcp
setRepositoryItem(id, hash, included): AgentSetup         // set_repository_item
connectToolkit(): AgentSetup                              // connect_toolkit
followDefault(shown, seen): AgentSetup                    // follow_toolkit_default, "Voltar ao padrão"
getAgentDelivery(): Delivery                              // get_agent_delivery
acpConnect(mode): AcpSessionInfo                          // approveMcps, omitBraid e omitDevtools saem
```

- `connectToolkit` conecta o projeto ao padrão. Em um projeto sem personalização, também grava o padrão atual com `save_default`, para que uma versão nova do app não troque o pacote sozinha. Em um clone com personalização, mantém a escolha e aprova só o que o padrão já aprovou. `followDefault` conecta e apaga a personalização do perfil ativo, no repositório e nos dados do app.
- Instalar ou mudar um item exige o projeto conectado. Antes disso, **Explorar** mostra `Use o padrão do <Design System> para instalar.`
- O texto de `shadcn::guidance` e de `acp/turn.rs` passa a olhar as tools e os itens da sessão, no lugar das exclusões. Sem o MCP do Braid, nenhuma tool dele é citada.
- A primeira mudança em um projeto que segue o padrão o personaliza: copia as aprovações do padrão, grava `Choice` no repositório e registra `seen_defaults`. `setBraidMcp` e `setRepositoryItem` não personalizam.
- `connectToolkit` e o primeiro `acp_connect` gravam o valor inicial de `braid` no projeto. Depois disso, o padrão não o altera.
- `removePackage` no projeto tira o nome da `Choice`. Ligar um MCP desliga o de mesmo nome em outro pacote.
- `setRepositoryItem` recusa um hash diferente do atual: a pessoa aprovou outro conteúdo.
- `agentToolkit` passa a ser `Option<Choice>`. Um valor antigo, sem `packages`, é lido como `None`, e o projeto volta ao padrão.
- `resolve` confia em quem chama: cada `Known` é lido pelo digest da mesma aprovação passada a ele. O ler, mudar e gravar do armazenamento é serializado.
- `attachMcpServer` sai de `AcpHarnessConfig`, do arquivo gravado e do frontend. O MCP do Braid é sempre anexado no Designer e nos templates. No Desenvolvedor, segue `braid`.
- `excludedResources` sai de `acp_send_prompt` e de `toolkit::guidance`. A lista de skills ativas vem de `session.sent`.
- Projetos criados pelo app terminam conectados: `start_project` chama a mesma função de `connectToolkit`.
- `get_agent_delivery` usa o agente configurado e diz por que cada item fica de fora: `Desligado`, `Precisa de revisão`, `Não conectado a este projeto`, os motivos de `Included.refused`, `O Codex não recebe comandos de plugin`, `Configuração pessoal`. `partial` é verdadeiro no Devin.
- **Cada commit precisa compilar**, porque o rebase leva todos para a `main`. Nesta tarefa, os comandos novos entram ao lado dos antigos, e `acp_connect` ignora os argumentos retirados. A remoção de `approveMcps`, `omitBraid`, `omitDevtools`, `excludedResources`, `attachMcpServer`, `get_design_toolkit`, `set_design_toolkit` e `install_design_skill`, no Rust, no TypeScript e no mock, acontece na tarefa 10, junto da tela que os usa.

- [ ] **Passo 1: testes que falham** em `commands.rs`, com `PluginStore::at(tempdir)`:

```rust
#[test] fn an_opened_project_sends_nothing_until_it_follows_the_default()
#[test] fn connecting_keeps_the_default_of_this_version_of_the_app()
#[test] fn an_approval_never_turns_on_items_of_another_version()
#[test] fn the_first_change_customizes_only_this_project()
#[test] fn repository_items_and_the_braid_server_do_not_customize()
#[test] fn another_design_system_starts_unsent_in_a_connected_project()
#[test] fn a_package_whose_files_changed_is_not_sent()
#[test] fn going_back_to_the_default_erases_only_the_active_profile()
#[test] fn a_clone_only_gets_what_this_computer_approved()
#[test] fn an_older_choice_without_packages_follows_the_default()
#[test] fn including_a_file_that_changed_meanwhile_is_refused()
#[test] fn turning_a_server_on_turns_off_its_namesake()
#[test] fn a_config_saved_without_the_braid_server_still_attaches_it()
#[test] fn the_delivery_explains_what_each_agent_leaves_out()
```

- [ ] **Passo 2:** Rust `plugins::commands`. Esperado: falha.
- [ ] **Passo 3:** implementar. Os comandos que gravam usam `state.reserve_turn()`.
- [ ] **Passo 4:** `pnpm test:rust`, `pnpm build` e Harness. Esperado: passa, com a paridade IPC íntegra.
- [ ] **Passo 5:** commit `feat(plugins): let the app decide what each agent receives`.

### Tarefa 10: a aba Plugins

**Arquivos:** criar `src/lib/agentSetup.ts`, `tests/agentSetup.test.mjs` e os quatro componentes de `src/design-system/plugins/`. Modificar `ComponentCatalogView.tsx`, `ToolkitMarketplace.tsx`, `App.tsx`, `useAgent.ts`, `AgentPanel.tsx`, `SessionPanel.tsx`, `SettingsDialog.tsx`, `TemplateBuilder.tsx` e `ProjectFields.tsx`. Remover `AgentToolkit.tsx` e `src/agent/toolkit.ts`. O [mockup aprovado](../specs/2026-12-27-plugins-do-agente-design.md#a-tela) define a disposição.

**Produz**, em `agentSetup.ts`:

```ts
export function pendingChanges(delivery: Delivery, session: AcpSessionInfo): { added: string[]; removed: string[]; changed: string[] };
export function activeLabel(pkg: SetupPackage): string;        // "3 de 4 itens ativos", ou "" com todos ligados
export function setupStatus(setup: AgentSetup): string;
// "Segue o padrão do shadcn/ui" | "Personalizado neste projeto" | "Ainda não conectado"
```

Textos e papéis fixos:

- A barra perde o `<h1>` **Catálogo**. A região continua com `aria-label="Componentes"`. A sub-aba é `Plugins`.
- Grupo `Visões de Plugins` com `Instalados`, `Explorar` e `O que o agente recebe`.
- Regiões `Plugins`, `Skills e MCPs avulsos` e `Encontrados no repositório`. Cada pacote é um `article` com o nome, e cada botão é um `switch` com o nome do item.
- Sem conexão, no topo: `Usar o padrão do shadcn/ui`, com a lista do que será enviado. Os itens mostram **Não enviado**, sem `switch`.
- Barra de mudanças: `role="status"`, com `2 mudanças ainda não chegaram ao agente` e o botão `Reconectar`. Desconectado, `Conectar agente`.
- `ReviewDialog` recebe `{ title, items, onConfirm, onClose }` e é usado para incluir hooks e MCPs do repositório.
- **Voltar ao padrão** pede confirmação e lista o que será perdido.
- Saem a caixa **Conectar automaticamente os MCPs do perfil**, as restrições de sessão e a opção do MCP em **Configurações**. As verificações aprendidas continuam só no chat, em **Skills**.

- [ ] **Passo 1: testes que falham.** Node: um por função acima, com sessão desconectada, igual e diferente, e `the same item with new content is a pending change`, que compara `plugin:a/skill:x@111` com `plugin:a/skill:x@222` e espera um id em `changed`, com `added` e `removed` vazios. Studio, em um arquivo novo `tests/studio/plugins.spec.mjs`:

```js
test("Componentes starts at its sections, without a catalog title")
test("an opened project shows what is not sent and connects once")
test("turning one item off keeps the others and offers to reconnect")
test("repository items start excluded and hooks are reviewed first")
test("the agent view explains what is left out for each agent")
test("a server with the same name replaces the other one")
test("going back to the default lists what is lost")
test("without a repository, resources can be explored but not installed")
```

- [ ] **Passo 2:** Node e Studio `plugins`. Esperado: falha.
- [ ] **Passo 3:** implementar. `useAgent.connect()` chama só `api.acpConnect(mode)`. Retirar os comandos e argumentos antigos listados na tarefa 9.
- [ ] **Passo 4:** atualizar `navigation.spec.mjs` (o título **Catálogo**), `component-catalog.spec.mjs` (ordem das seções, instalação manual, marketplace) e `new-project.spec.mjs` (recursos da sessão). Os testes de restrição por sessão saem com o recurso.
- [ ] **Passo 5:** Node, `pnpm test:rust`, `pnpm test:studio` e Harness. Esperado: passa, sem referência aos nomes retirados.
- [ ] **Passo 6:** ativar `studio-ui-visual-qa` e conferir as três visões em `1100×700` e `1440×900`, nos temas claro e escuro.
- [ ] **Passo 7:** commit `feat(plugins): replace Skills e MCPs with the Plugins tab`.

### Tarefa 11: documentação e janela real

- [ ] Atualizar `docs/guia-de-uso.md`, `docs/code-e-agente.md`, `docs/product-decisions.md`, `README.md`, `src-tauri/marketplace/README.md`, os `AGENTS.md` de `acp/`, `design_systems/`, `src/agent/` e `src/design-system/` e as skills `design-system-and-shadcn-toolkit` e `mcp-server-and-acp-change`. Dizer que as regras de permissão pessoais e do projeto deixam de valer e que o isolamento do Devin é parcial.
- [ ] Rodar `pnpm test:ci` e `node scripts/check-agent-isolation.mjs`. Esperado: tudo passa.
- [ ] Na janela real, com cada agente: conectar, desligar um item, reconectar e confirmar que o agente não o tem mais.
- [ ] Commit `docs(plugins): describe the agent setup`.

---

# PR 3 — Aviso no chat e MCP enxuto

Branch `feat/lean-braid-mcp`. Skills: `mcp-server-and-acp-change` e `studio-e2e-test`. As tarefas 12 a 14 entram juntas, para nenhum projeto ficar sem o Braid e sem o shadcn.

### Tarefa 12: aviso Conectar

**Arquivos:** criar `src/agent/ToolkitNotice.tsx`. Modificar `AgentPanel.tsx`, `plugins/commands.rs` e os arquivos de IPC.

**Produz:** `dismissToolkit(): AgentSetup` (`dismiss_toolkit`) e `<ToolkitNotice setup delivery onConnect onDetails onDismiss />`.

- Aparece no Desenvolvedor com `detectedShadcn` (o `components.json` da pasta aberta), `defaultKey === "shadcn"`, agente local, `!connected` e `!dismissed`. Sem `detectedShadcn`, a ação continua em **Plugins**. Usa o texto e os três botões do desenho. **Conectar** chama `connectToolkit` e reconecta. **Ver detalhes** abre **Plugins**.
- Se o padrão tiver outros pacotes, a frase `Também entram: <nomes>.` aparece antes dos botões.
- Se o MCP do shadcn não iniciar, o aviso mostra `O MCP do shadcn não iniciou. O agente segue com a skill e a CLI.` e **Tentar de novo**.
- Com itens do repositório fora da sessão, uma linha diz `AGENTS.md não incluído` ou `<n> itens do repositório não incluídos` e leva a **Encontrados no repositório**. Vale também para projetos criados pelo app. Instruções que outro arquivo incluído e atual já traz inteiras não contam: `RepositoryItem.within` tem os ids desses arquivos, e **Plugins** diz em qual deles o conteúdo está.

- [ ] **Passo 1: testes que falham** em `plugins.spec.mjs`: `the chat offers the shadcn stack once and nothing runs before the choice` (nenhum `acp_connect` nem `connect_toolkit` antes do clique), `dismissing keeps the option in Plugins`, `a project without shadcn/ui is only offered the default in Plugins`, `a server that fails to start can be tried again`, `the chat says that AGENTS.md is not included` e `the chat and Plugins agree about instructions that another file brings`.
- [ ] **Passo 2:** Studio `chat offers`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Studio `plugins` e Harness. Esperado: passa.
- [ ] **Passo 5:** commit `feat(agent): offer the shadcn stack in opened projects`.

### Tarefa 13: oito tools no Desenvolvedor

**Arquivos:** modificar `mcp_server/mod.rs`, `code_context.rs`, `context.rs`, `tests.rs`, `code_connect/grounding.rs`, `acp/mock_agent.rs`, `design_systems/token_agent.rs`, `workspace/template_audit.rs` e `lib.rs`.

```rust
/// The first five also work from the offline copy.
pub(crate) const CODE_TOOLS: [&str; 8] = ["list_frames", "get_implementation_context", "get_image_asset",
    "render_frame_svg", "get_design_tokens", "get_design_grounding", "design_diff", "compare_preview_to_figma"];
```

- `Access::ReadOnly` não muda, porque o Designer e a CLI externa dependem dele. Entra `Access::Code`, usado com `--read-only`. A lista vale em `tools/list`, na chamada por stdio e na ponte do Desenvolvedor.
- `get_implementation_context` ganha `tokenDrift`, igual a `ir.audit.drift_findings`, só com `offset` 0. A resposta é paginada, e repetir a lista a cada página gastaria contexto.
- `get_design_grounding` ganha `savedLinks`, com cada vínculo salvo em uso uma única vez: `{ "<id>": { "component", "importPath", "exportType", "notes"?, "props": [{ "figmaProp", "codeProp", "fixedValue"? }] } }`. Cada componente com vínculo aponta para ele em `savedLink`, porque `match` pode ser outro componente e as variantes dividem o mesmo vínculo. `icon_map` já está nele, em `icons`.
- `get_design_tokens` ganha `collections`: `[{ "name", "defaultModeId", "modes" }]`. `list_frames` já traz os documentos.
- O simulador do Desenvolvedor lê o perfil ativo direto do estado, e não de `get_active_design_system`. O filtro da tarefa de tokens em `lib.rs` e o texto de `token_agent.rs` deixam de citar tools retiradas.
- Os dois botões passam a dizer `Revise os desvios de cor do frame em tokenDrift, de get_implementation_context.` no lugar de `audit_ds_coverage`.

- [ ] **Passo 1: testes que falham** em `mcp_server/tests.rs`:

```rust
#[test] fn code_sessions_offer_exactly_the_eight_tools()
#[tokio::test] async fn the_code_bridge_refuses_every_other_tool_by_name()
#[test] fn the_offline_copy_offers_the_first_five()
#[test] fn design_and_the_external_cli_keep_their_tools()   // 39 no Canvas, 10 na CLI
#[test] fn token_drift_comes_only_with_the_first_page()
#[test] fn grounding_brings_each_saved_link_once_with_its_identity()
#[test] fn design_tokens_bring_the_modes_of_each_collection()
```

- [ ] **Passo 2:** Rust `mcp_server`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `mcp_server` e `acp::`. Esperado: passa. `grounding_is_only_available_on_code_and_never_writes` deixa de cobrir `icon_map`.
- [ ] **Passo 5:** corrigir as contagens que o Harness lê na documentação (de 21 para 8). Harness. Commit `feat(mcp): keep only the Figma tools in Code`.

### Tarefa 14: orientações

**Arquivos:** modificar `mcp_server/mod.rs` (`initialize_result` e descrições), `acp/turn.rs`, `design_systems/shadcn.rs`, `design_systems/mod.rs` (`build_acp_context_block`) e `templates/web/common/_AGENTS.md`.

- Instruções do servidor no Desenvolvedor: `Figma data of this project: screens, assets, tokens and links to code. Use it when the request involves a Figma screen, token or linked component. For shadcn/ui components and registries, use the shadcn skill and MCP when this session has them.`
- Pedido sem tela, com o MCP: `O MCP do Braid traz telas, tokens e vínculos do Figma. Use-o só se o pedido precisar deles.` Sem o MCP, nada é citado.
- `shadcn::guidance(ws, shadcn: bool)`, com `true` quando o MCP do shadcn está na sessão, perde os dados do projeto e `get_shadcn_context`, e manda usar a skill e o MCP, ou `npx shadcn@4.24.1` quando faltarem. Continuam a versão fixa, `--dry-run`, `--diff`, a autorização antes de instalar ou substituir e o conteúdo externo tratado como dado.
- Com shadcn, o bloco do perfil mantém marca, tokens e diretrizes e perde a explicação dos primitivos. No Designer e em `template_studio.rs`, continua inteiro. O corte vale só para o pedido do Desenvolvedor, e o teste de `iteration/experiment.rs` não muda.
- Se `session.sent` tiver algum `repository/instructions:*`, como `CLAUDE.md` ou `AGENTS.md`, uma única vez: `Se as instruções do repositório citarem tools do Braid que não estão na sessão, vale a lista atual.`
- O modelo `_AGENTS.md` perde a seção **Integração com o Braid (MCP)**. Projetos existentes não são alterados.

- [ ] **Passo 1: testes que falham** em `turn.rs` e `shadcn.rs`: `a_request_without_a_screen_orders_no_braid_tool`, `without_the_braid_server_no_tool_is_named`, `shadcn_guidance_names_the_skill_the_server_and_the_pinned_cli`, `design_guidance_is_unchanged` (compara com o texto atual, copiado para o teste) e `new_projects_have_no_braid_section`.
- [ ] **Passo 2:** Rust `acp::turn` e `shadcn`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `acp::` e `design_systems::`. Esperado: passa.
- [ ] **Passo 5:** commit `feat(agent): point component work to the shadcn stack`.

### Tarefa 15: uso real

- [ ] Em um projeto shadcn, pedir “crie uma tela com tabela” no Devin, no Claude Code e no Codex, e registrar as tools chamadas. Esperado: a skill, a CLI ou o MCP do shadcn aparece. Uma chamada isolada ao Braid não reprova.
- [ ] Testar um registry privado com a credencial em `.env.local`, em um servidor local de teste. Se o MCP não ler o arquivo, acrescentar em **Plugins**, no MCP do shadcn: `Registries privados que usam .env.local não funcionam pelo MCP. Use a CLI no terminal.`
- [ ] Rodar `pnpm test:ci`. Atualizar `docs/code-e-agente.md`, `mcp_server/AGENTS.md` e a skill `mcp-server-and-acp-change`. Commit `docs(mcp): describe who answers what in Code`.

---

# PR 4 — Padrão em Configurações

Branch `feat/design-system-defaults`. Skills: `tauri-ipc-command` e `studio-e2e-test`.

### Tarefa 16: editar o padrão e atualizar os projetos

**Arquivos:** modificar `plugins/commands.rs`, `plugins/store.rs` e os arquivos de IPC.

**Produz:**

```ts
interface AgentSetup { /* … */ profile: string; defaultUpdate: { digest: string } | null; builtinUpdate: { key: string; version: string } | null }
listToolkitDefaults(): { key: string; name: string }[]     // list_toolkit_defaults
answerDefaultUpdate(shown: { project: string; profile: string }, digest: string, accept: boolean): AgentSetup   // answer_default_update
acceptBuiltin(scope: SetupScope, key: string): AgentSetup          // accept_builtin_package
```

- Todos os comandos com `scope` aceitam `default`, sem repositório aberto. Mudar o padrão não reescreve projetos: quem segue lê o conjunto novo na próxima conexão.
- `defaultUpdate` aparece em um projeto personalizado cujo digest em `seen_defaults`, do perfil e do padrão atuais, difere do digest de agora. Aceitar faz o mesmo que `followDefault`. Recusar registra o digest atual, e só outra mudança avisa de novo. A resposta leva o `digest` que a tela mostrou, porque o padrão pode mudar em **Configurações** com o aviso aberto. Com outro digest, ela é recusada.
- `seen_defaults` tem um digest por perfil e padrão, como `connected`: o perfil pode trocar de padrão e voltar, e a recusa de um não pode valer para o outro. O nome é novo porque arquivos com `seenDefault`, de texto, seriam lidos como danificados. O campo antigo é ignorado.
- `answerDefaultUpdate` e `followDefault` levam o projeto e o perfil que a tela mostrou (`shown`), e outros são recusados: dois podem usar o mesmo padrão, com o mesmo digest, e cada um tem a sua personalização. O projeto entrou na tarefa 17, para uma resposta não chegar ao projeto que está abrindo.
- Ao personalizar ou conectar, `seen_defaults` recebe o digest de todo padrão a que o perfil está conectado e que ainda não tem um, também na tarefa 17. Um padrão danificado não recebe, e não impede a mudança.
- O que mudaria em cada item não vem do backend: a tela lê o padrão e usa `returnChanges`, como em **Voltar ao padrão**.
- `builtinUpdate` aparece quando o app traz um digest diferente do aprovado. Até aceitar, vale a versão aprovada, que continua em `files/`. `acceptBuiltin` muda sempre o padrão, o do `scope` ou o do projeto aberto, e responde com o conjunto do `scope`. Só o que estava ligado continua ligado: o que a versão nova acrescenta entra desligado, porque ninguém o revisou.
- `listToolkitDefaults` traz `shadcn/ui` e os perfis do projeto aberto que não usam shadcn.

- [ ] **Passo 1: testes que falham:**

```rust
#[test] fn a_project_that_follows_the_default_gets_the_change()
#[test] fn a_customized_project_is_asked_before_it_takes_the_default()
#[test] fn a_refused_update_only_returns_with_another_change()
#[test] fn a_new_builtin_package_waits_for_one_approval()
#[test] fn defaults_can_be_edited_without_a_project()
#[test] fn repository_items_and_the_braid_value_survive_an_update()   // also in a project that never touched the button
#[test] fn the_braid_value_of_the_default_is_not_an_update()
```

- [ ] **Passo 2:** Rust `plugins::commands`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `plugins::` e Harness. Esperado: passa.
- [ ] **Passo 5:** commit `feat(plugins): edit the default of each Design System`.

### Tarefa 17: a tela e os avisos

**Arquivos:** criar `src/shell/ToolkitDefaults.tsx`, `plugins/SetupParts.tsx` (o que as duas telas dividem), `plugins/ReturnChanges.tsx` e `plugins/UpdateNotices.tsx`. Modificar `SettingsDialog.tsx`, `PluginsView.tsx`, `App.tsx`, o mock e, no Rust, `plugins/commands.rs` e `plugins/project.rs`.

- O diálogo passa a se chamar `Configurações`.
- **Configurações** ganha um grupo `Seções de Configurações` com `Agente` e `Design Systems`. A segunda reutiliza `PackageList`, **Explorar** e `ReviewDialog` com `scope: { kind: "default", key }`, grava na hora e esconde o rodapé **Salvar configuração**.
- Trocar de seção mantém o que foi digitado em **Agente**.
- Texto: `Vale para os projetos deste computador que seguem o padrão.`
- Em **Plugins**, **Ver padrão** abre essa seção no Design System ativo. O aviso de atualização traz `Atualizar` e `Manter as minhas mudanças`, com o que acontece com cada item. O botão de **Configurações** também começa no Design System do projeto aberto.
- `builtinUpdate` tem aviso em **Configurações** e em **Plugins**, com `Atualizar o padrão`. Ele não promete um número de versão, e diz que os itens novos entram desligados. Só diz que o projeto precisa voltar ao padrão quando ele tem a própria aprovação do pacote (`known`): uma escolha da equipe ainda não aceita recebe o que o padrão tem ao conectar.
- Padrões com o mesmo nome levam o identificador do perfil.
- Depois de uma mudança, `App.tsx` aumenta uma revisão, e **Plugins** e o chat leem de novo.

- [ ] **Passo 1: testes que falham** em `plugins.spec.mjs`: `the default is edited in Settings without a project`, `a project that follows the default offers to reconnect after a change`, `a customized project can keep its changes and is asked again later`, `a draft of the agent settings survives a visit to Design Systems`.
- [ ] **Passo 2:** Studio `default`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** os specs do Studio que abrem **Plugins**, **Configurações** ou o aviso do chat. A suíte completa roda uma vez por PR. Esperado: passa. Conferir com `studio-ui-visual-qa`.
- [ ] **Passo 5:** atualizar `docs/guia-de-uso.md` e `src/AGENTS.md`. Commit `feat(settings): manage Design System defaults`.

---

# PR 5 — Plugins de terceiros

Branch `feat/plugin-marketplaces`. Skill: `design-system-and-shadcn-toolkit`.

### Tarefa 18: ler um marketplace

**Arquivos:** criar `plugins/catalog.rs`. Modificar `marketplace.rs`.

**Produz:**

```rust
pub(crate) enum Origin { Folder { source: String, commit: String, path: String }, Repository { source: String, path: String, reference: Option<String> }, Incompatible(String) }
pub(crate) struct Listed { pub name: String, pub summary: String, pub version: Option<String>, pub origin: Origin, pub entry: Value }
pub(crate) fn read_catalog(source: &str, commit: &str, bytes: &[u8]) -> AppResult<Vec<Listed>>
pub(crate) async fn resolve(client: &reqwest::Client, catalog: &[Listed], listed: &Listed) -> AppResult<(String, Vec<PackageFile>)>  // commit, files
```

O plano previa `read_catalog(source, bytes)` e `resolve(client, listed)`. O `commit` faz a entrada e a pasta do plugin virem da mesma revisão da fonte. O `catalog` deixa fora de um plugin na raiz as pastas dos outros. `path` é `.` na raiz do repositório, nunca vazio.

`market.json` guarda, por fonte, o commit, o arquivo lido e só o que a lista mostra. Para revisar, leia de novo o arquivo naquele commit.

- Procura `.claude-plugin/marketplace.json` e depois `.agents/plugins/marketplace.json`. Um arquivo de até 4 MiB por fonte.
- `github`, `url` do GitHub e `git-subdir` viram `Repository`. `command`, `npm`, `archive` e outros hosts viram `Incompatible` com o motivo: `Executa um comando para ser lido`, `Distribuído pelo npm`, `Fora do GitHub público`.
- `anthropics/claude-plugins-official` entra como sexta fonte, com o nome **Plugins da Anthropic**. Antes de fixar, confirme que é o repositório medido no desenho, com 316 plugins.
- Todo `ref` vira commit pela API antes da revisão. Uma árvore truncada ou acima dos limites é recusada com o motivo.
- O catálogo mostra os incompatíveis, sem botão de instalar. Os plugins vão em `market.plugins`, e não em `market.items`, para nenhum passar por skill nem chegar a `approve_marketplace_item`.
- As fontes adicionadas pela pessoa também podem ter uma lista de plugins, e a prévia os cita. As cinco fontes anteriores continuam com o que já ofereciam.
- O nome da entrada e o do `plugin.json` podem ser diferentes: em 28/12/2026, 20 dos 316 plugins oficiais eram assim, e 3 usavam no manifesto o nome de outra entrada. A revisão e a chave do pacote precisam tratar isso.
- `Listed.entry` vai inteira para `read_package`, que guarda a entrada aceita com os arquivos salvos: uma entrada que mudou é um pacote que mudou.

- [ ] **Passo 1: testes que falham**, com um `marketplace.json` reduzido em `src-tauri/tests/fixtures/plugins/`, arquivo novo: `each_origin_is_classified_with_its_reason`, `a_command_origin_is_never_run`, `a_catalog_path_cannot_leave_the_repository`, `the_author_text_is_kept_as_text` e, com `BRAID_TEST_MARKETPLACE=1`, `live_official_plugins_are_listed`.
- [ ] **Passo 2:** Rust `plugins::catalog`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `plugins::catalog` e `live_official`. Esperado: passa.
- [ ] **Passo 5:** commit `feat(plugins): read plugin marketplaces`.

### Tarefa 19: revisar, instalar e atualizar

**Arquivos:** criar `plugins/review.rs` (e `review/tests.rs`), `plugins/pin.rs`, `plugins/cited.rs` e `plugins/changes.rs`. Modificar `acp/isolation.rs`, `plugins/commands.rs`, `plugins/project.rs`, `plugins/store.rs`, `plugins/download.rs`, `plugins/catalog.rs`, `plugins/format.rs`, `marketplace.rs` e os arquivos de IPC.

**Produz:**

```ts
interface PackageReview {
  token: string; package: SetupPackage; listedAs: string | null; repository: string; commit: string; update: boolean;
  on: string[]; changes: PackageChanges | null; previousRepository: string | null;
  removed: { kind: SetupItemKind; name: string }[];
  agents: { name: string; receives: string[] }[];
  depends: { id: string; with: string }[]; taken: { id: string; with: string }[]; leftOut: string[];
}
interface PackageChanges {
  items: { id: string; change: "new" | "edited" }[];
  files: { path: string; change: "new" | "edited" | "removed" }[]; total: number;
}
interface PackageUpdates { updates: { key: string; version: string }[]; unchecked: { key: string; reason: string }[] }
reviewPackage(scope, source: string, name: string): PackageReview     // review_package
approvePackage(scope, token: string, on: string[]): AgentSetup        // approve_package
checkPackageUpdates(scope): PackageUpdates                            // check_package_updates
```

O plano previa `PackageReview` só com `token`, `package`, `commit`, `agents` e `changed`, e uma lista em `checkPackageUpdates`. O que mudou e por quê:

- `listedAs` traz o nome da lista quando ele difere do manifesto, e `repository`, de onde vêm os arquivos, que pode não ser a fonte.
- `on` diz o que vem marcado. `taken` e `depends` explicam o que vem desmarcado por nome repetido e o que para de funcionar sem outro item. `removed` e `leftOut` mostram o que a versão nova perde e as pastas que não vieram.
- `changes` toma o lugar de `changed`, que só listava hooks e MCPs e podia ficar vazia com algo novo rodando. `previousRepository` avisa quando a entrada passou a apontar para outro repositório.
- `unchecked` existe porque uma lista vazia diria que não há atualização quando o GitHub não respondeu.
- `SetupPackage` ganha `entry`, o nome na lista da fonte, para a tela revisar de novo um plugin instalado.

Regras:

- `review_package` baixa e guarda os arquivos **na memória**, com um `token` de uso único ligado a escopo, digest e origem. O plano previa gravar em `files/`: assim, uma revisão abandonada não deixa nada para limpar, e uma limpeza não pode apagar o que está em uso. `approve_package` grava. São no máximo quatro revisões em espera. A interface nunca envia endereço nem conteúdo.
- Outra revisão do mesmo plugin no mesmo escopo, outro projeto, outro perfil ou uma mudança do agente em **Configurações** encerram o token. Depois de um erro, ele continua valendo.
- `approve_package` só aceita o digest revisado, e só se o que estava aprovado não mudou depois da revisão. Todos os itens vêm marcados, inclusive hooks, exceto MCP com o nome de outro ligado e MCP que pede chave.
- A chave é o nome do manifesto. `braid`, `shadcn` e um nome usado por outra origem (fonte e entrada) são recusados. Um plugin instalado que mudou de nome precisa ser removido antes.
- `changes.items` lista os itens de todos os tipos que são novos ou editados. Uma skill conta com todos os arquivos da pasta. Um hook ou MCP conta com os arquivos que ele cita e os que esses parecem citar, sem diferenciar maiúsculas e com nomes curtos. `changes.files` lista os outros arquivos novos, editados ou removidos, até 100, e `total` diz quantos são. **Sem itens e sem arquivos, nada no pacote mudou.** `changes` é `null` na primeira instalação e quando os arquivos aprovados se perderam (`update: true`): aí ninguém sabe o que mudou.
- O arquivo que declara hooks e MCPs aparece em `files` mesmo quando um item editado já aponta para ele, porque outro item pode ter saído dali. Os arquivos de um item de `removed` também ficam em `files`. A entrada do marketplace aparece como `Entrada do plugin no marketplace`.
- Aprovar uma atualização mantém desligado o que estava desligado, também para um hook editado. Um item desligado que muda de nome volta marcado, como `new`.
- São no máximo 100 hooks e MCPs por plugin, porque cada um é comparado com todos os arquivos. O maior plugin oficial tem 42.
- A entrada aceita faz parte dos arquivos salvos: se ela mudar, o digest muda e o pacote volta para a revisão, mesmo no mesmo commit.
- O hash git de cada arquivo baixado precisa ser o da árvore.
- `NeedsKey`: um MCP cujo `env`, `headers` ou `args` cita uma variável sem valor padrão, fora `CLAUDE_PLUGIN_ROOT` e `CLAUDE_PLUGIN_DATA`. Até o PR 6, aparece como **Precisa de chave** e não é enviado.
- Um MCP em `@latest`, em um intervalo ou sem versão é fixado na publicada, conferida no npm. `review_package` reescreve o servidor com a versão exata onde ele foi declarado, em arquivo, manifesto ou entrada do marketplace, **antes** de `read_package`, então o digest cobre o comando que roda. Duas declarações do mesmo servidor precisam continuar iguais.
- Sem versão exata, o servidor vai para `unsupported` com o motivo, e o resto do plugin continua disponível. Vale para git, endereço, opção desconhecida, `uvx` e `pipx` sem versão, imagem sem `@sha256`, `deno`, `uv run --with` e `go run` sem versão exata, e `yarn dlx`, `dnx`, `gem exec`, `nix run` ou `npx-cli.js`. A regra fica na leitura de plugins, para nenhum caminho ligar um servidor assim.
- O comando é conferido como a sessão o monta, com os valores padrão das variáveis já no lugar. No programa, só `CLAUDE_PLUGIN_ROOT` e `CLAUDE_PLUGIN_DATA` são aceitas.
- Com `npx`, `uvx`, `pipx`, `docker` e equivalentes, uma variável fixa que muda pasta pessoal, configuração, prefixo, proxy, TLS, caminho de busca ou runtime recusa o servidor. Vale também para `uv run --with`, `deno run npm:` e `go run` com versão exata. `NODE_ENV`, `NODE_NO_WARNINGS`, `PYTHONUNBUFFERED`, `PYTHONDONTWRITEBYTECODE` e `PYTHONUTF8` são aceitas. Nos outros casos vira aviso. Os nomes das variáveis e dos cabeçalhos fixos aparecem em `detail`, nunca os valores. `cwd` não é usado e aparece em `unsupported`.
- **Programa não reconhecido é aceito com um aviso** de que o Braid não consegue conferir o que ele baixa ou executa. A lista de programas nunca está completa, e o Braid não tenta interpretar um script de shell. Hooks nunca são recusados por causa do comando, só avisados. O aviso também aparece quando o pacote fixado vem de uma opção e o comando é outro, e quando o programa ou o arquivo depende de uma variável, mesmo com valor padrão: ao rodar, ela pode ter outro.
- Um servidor que nunca seria enviado, por citar `${env:X}`, `${user_config.x}` ou a pasta do projeto, vai para `unsupported`.
- Uma atualização parte sempre de arquivos baixados de novo. Os salvos já contêm a entrada, e uma segunda é recusada.
- `check_package_updates` relê a lista de uma fonte no máximo uma vez por hora, com uma consulta por fonte e uma por branch seguida, até dez. As versões do npm fixadas não são conferidas.
- Um comando ou agente em um arquivo chamado `SKILL.md` aparece como não compatível já na leitura, com teste. Uma skill nesses lugares recusa o plugin.

- [ ] **Passo 1: testes que falham:** `only_the_reviewed_content_can_be_approved`, `a_review_token_works_once_and_only_in_its_scope`, `hooks_come_enabled_with_the_plugin`, `an_update_marks_changed_hooks_and_keeps_what_was_off`, `a_server_without_its_key_is_not_sent`, `a_floating_version_is_pinned_before_approval`, que confere os argumentos do servidor em `assemble(...).servers`, e não só na revisão.
- [ ] **Passo 2:** Rust `plugins::`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** Rust `plugins::` e Harness. Esperado: passa.
- [ ] **Passo 5:** commit `feat(plugins): review and install third-party plugins`.

### Tarefa 20: Explorar e Revisar

**Arquivos:** criar `src/lib/explore.ts`, `src/lib/pluginReview.ts` e, em `src/design-system/plugins/`, `PluginReview.tsx`, `ReviewCard.tsx`, `usePackageUpdates.ts` e `useReveal.ts`. Modificar `ToolkitMarketplace.tsx`, `ReviewDialog.tsx`, `SetupDialog.tsx`, `SetupParts.tsx`, `PackageList.tsx`, `ToolkitDefaults.tsx`, `marketplace.rs`, os tipos e o mock.

- **Explorar:** uma busca, filtros `Todos`, `Plugins`, `Skills` e `MCPs`, e **Gerenciar fontes** fechado por padrão.
- **Revisar** mostra tudo o que o desenho lista, com os hooks em um quadro próprio e o texto `Os hooks rodam sem passar pela aprovação do agente.` O botão é `Instalar` ou `Atualizar`.
- Um servidor remoto traz `Este servidor não tem versão. O conteúdo pode mudar sem aviso.`
- Textos do autor são renderizados como texto, sem HTML.
- Pacotes com atualização mostram **Revisar atualização**.
- O mock já tem `review_package`, `approve_package` e `check_package_updates`. O conteúdo de cada plugin vai em `window.marketplacePlugins`, e uma fonte que falha, em `window.unansweredSources`.
- **Revisar** não diz que alguém publicou o commit: o GitHub também entrega commits de forks no endereço do original.
- Numa atualização, mostre `changes.items` como **Novo** ou **Editado**, `changes.files` com o total, `removed` e `previousRepository` com destaque. Só diga que nada mudou com os três vazios. Com `update` e `changes: null`, diga que não dá para saber o que mudou.
- Diga uma vez, fora dos avisos de cada item, que o Braid não confere o que os programas baixam ou executam.
- Mostre o motivo de cada item de `unchecked`, sem dizer que o plugin está atualizado.
- A revisão de um plugin fica em `PluginReview.tsx`, e não em `ReviewDialog.tsx`, que continua com os itens avulsos. Os dois dividem `ReviewCard.tsx`.
- `refresh_marketplace` devolve `{ source, reason }` de cada fonte que falhou, também quando só uma parte foi lida, e `MarketplacePreview` ganha `problem`.
- **Explorar** mostra 40 linhas por vez, com os incompatíveis no fim, e **Gerenciar fontes** fica antes da lista.
- A procura por atualizações acontece uma vez por visita à aba e de novo só quando um plugin muda ou a pessoa pede.

- [ ] **Passo 1: testes que falham** em `plugins.spec.mjs`: `nothing is installed without the review`, `the review shows commands, hooks and what each agent receives`, `an incompatible plugin says why`, `a new version goes back to the review with the changed hooks`, `author text never becomes markup`.
- [ ] **Passo 2:** Studio `review`. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** `pnpm test:studio`. Esperado: passa. Conferir com `studio-ui-visual-qa`.
- [ ] **Passo 5:** na janela real, instalar um plugin oficial com skill, comando e hook e confirmar os três no Claude Code e só a skill no Codex. Atualizar `marketplace/README.md` e `docs/guia-de-uso.md`. `pnpm test:ci`. Commit `feat(plugins): browse and review plugins`.

---

# PR 6 — Adicionar à mão

Branch `feat/add-agent-resources`. Skills: `tauri-ipc-command` e `studio-e2e-test`.

### Tarefa 21: chaves no cofre

**Arquivos:** criar `plugins/secrets.rs`. Modificar `Cargo.toml` e `Cargo.lock`.

```toml
keyring = { version = "=3.6.3", features = ["apple-native", "windows-native", "sync-secret-service", "crypto-rust", "vendored"] }
```

A 4.x mudou a organização dos recursos do pacote. Fixar a 3.6.3 mantém a API conferida: `Entry::new`, `set_password`, `get_password` e `delete_credential`.

**Produz:**

```rust
pub(crate) trait Vault: Send + Sync { fn get(&self, id: &str) -> AppResult<Option<String>>; fn set(&self, id: &str, value: &str) -> AppResult<()>; fn remove(&self, id: &str) -> AppResult<()>; }
pub(crate) struct SystemVault;                                                    // service "dev.braid.app"
pub(crate) fn key_id(scope: &Scope, package: &str, digest: &str, server: &str, variable: &str) -> String
```

`setServerKey(scope, package, server, variable, value): AgentSetup` (`set_server_key`) grava ou, com `value` vazio, remove. Nenhum comando devolve o valor.

- O id inclui o digest do pacote. Uma versão nova não recebe a chave até ser aprovada, e aprovar a atualização copia a chave só se o servidor não mudou.
- O acesso ao cofre roda em `spawn_blocking`. Remover o pacote remove as chaves. Personalizar um projeto copia as chaves do padrão, para nenhum MCP parar de funcionar.
- Os testes usam um `Vault` em memória. Nenhum teste toca no cofre real.

- [ ] **Passo 1: testes que falham:** `a_key_never_appears_in_a_view_a_log_or_an_error`, `a_changed_server_does_not_receive_the_old_key`, `removing_a_package_removes_its_keys`, `customizing_a_project_keeps_its_servers_working`, `a_locked_vault_is_an_error_and_not_a_missing_key`.
- [ ] **Passo 2:** Rust `plugins::secrets`. Esperado: falha.
- [ ] **Passo 3:** implementar e ligar a `server_json`.
- [ ] **Passo 4:** Rust `plugins::` e Harness. Esperado: passa.
- [ ] **Passo 5:** commit `feat(plugins): keep server keys in the system vault`.

### Tarefa 22: Adicionar

**Arquivos:** criar `plugins/by_hand.rs`, `plugins/by_hand/credentials.rs` e, em `src/design-system/plugins/`, `AddDialog.tsx` e `ServerKeys.tsx`. Modificar `plugins/review.rs`, `store.rs`, `pin.rs`, `project.rs`, `commands.rs`, `PluginReview.tsx`, `SetupDialog.tsx`, `SetupParts.tsx`, `PackageList.tsx`, `PluginsView.tsx`, `ChangeBar.tsx`, `ReturnChanges.tsx`, `ToolkitDefaults.tsx`, os tipos e o mock.

**Produz:** `reviewCustom(scope, input): PackageReview` (`review_custom_package`), com:

```ts
type CustomInput =
  | { kind: "npm"; package: string; args: string[]; variables: string[] }
  | { kind: "remote"; name: string; url: string; headers: string[] }
  | { kind: "skill" | "plugin"; repository: string; path: string };
```

- `Adicionar` abre a escolha `Plugin`, `Skill`, `MCP` ou `Fonte`. Todos passam por **Revisar**, menos a fonte, que mantém a prévia atual.
- npm: nome válido e versão exata, resolvida quando faltar. O comando é sempre `npx --yes <pacote>@<versão>` mais `args`.
- Remoto: só `https`, sem usuário, senha, consulta ou fragmento no endereço. Os cabeçalhos são só nomes, e os valores vão para o cofre.
- Repositório: as mesmas regras de `marketplace::repository`, com pasta opcional.
- Um valor que pareça credencial em `args` é recusado com `Guarde credenciais em Variáveis. Argumentos ficam visíveis na revisão.`
- O erro é `{ field, message }`, para aparecer ao lado do campo, e nunca repete o que foi digitado.
- A chave é informada só na linha do MCP, em **Instalados** (`ServerKeys.tsx`), no projeto ou em **Configurações**. Um MCP que pede chave vem ligado na revisão, menos quando não pode ter uma.
- O que é adicionado à mão não entra na busca por versões novas. Adicionar a mesma origem de novo abre a revisão como atualização.

- [ ] **Passo 1: testes que falham.** Rust: `a_custom_server_is_pinned_and_reviewed`, `a_remote_address_refuses_http_credentials_and_queries`, `credentials_are_refused_in_arguments`. Studio: `adds an npm server with a key without showing it again`, `adds a skill from a repository folder`, `every addition goes through the review`.
- [ ] **Passo 2:** rodar os dois. Esperado: falha.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** `pnpm test:ci`. Esperado: passa. Conferir com `studio-ui-visual-qa`.
- [ ] **Passo 5:** na janela real, adicionar um MCP com chave, reconectar e confirmar que ele responde. Atualizar `docs/guia-de-uso.md`, `docs/code-e-agente.md` e os `AGENTS.md`.
- [ ] **Passo 6:** marcar o desenho como implementado, com a data, e atualizar `docs/README.md`. Commit `feat(plugins): add servers, skills and plugins by hand`.
