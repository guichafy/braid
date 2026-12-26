# Visões Designer e Desenvolvedor, etapa 1: plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use `superpowers:subagent-driven-development` ou `superpowers:executing-plans` para implementar este plano tarefa por tarefa. Os passos usam caixas (`- [ ]`) para acompanhamento.

**Objetivo:** cada projeto abre em uma de duas visões, e quem não usa Figma cria um projeto pelo código, vê o app rodando e pede telas ao agente sem passar pelo Canvas.

**Arquitetura:** as áreas atuais são reorganizadas, sem criar uma terceira. Os valores internos `"canvas" | "code"` de `StudioTab` continuam, assim como sessões ACP, permissões, servidor e navegador. A escolha da visão, o início automático e a leitura de rotas são funções puras, testadas fora da interface. O tema usa o motor, a revisão e o diálogo novos, sem cópia.

**Tecnologias:** Tauri v2 e Rust, React 19, TypeScript, Vite, Tailwind CSS v4, tree-sitter, Playwright e `node --test`.

**Desenho:** [Visões Designer e Desenvolvedor](../specs/2026-12-26-visoes-designer-desenvolvedor-design.md), somente a etapa 1.

## Antes de começar

A nova personalização do tema altera os mesmos arquivos deste plano (`App.tsx`, `lib.rs`, `tauri.ts`, tipos e mock), e as tarefas 10 e 11 dependem dela. **Ela precisa estar na `main`**, onde entrou em 26/12/2026.

- [ ] Rodar `git fetch origin` e `git grep -n get_shadcn_theme_context origin/main -- src-tauri/src/lib.rs`. Sem resultado, **pare e avise**. Não copie o trabalho da outra branch.
- [ ] Com autorização, registrar o desenho e este plano (`docs: plan designer and developer views`) e rodar `git rebase origin/main`.
- [ ] Rodar `pnpm install --frozen-lockfile` e `pnpm test:ci`. Tudo deve passar antes da primeira mudança.

Este plano cita funções e componentes, não linhas, porque o rebase as desloca.

## Restrições gerais

- Interface e documentação em português do Brasil. Identificadores, comentários e nomes de testes em inglês.
- **Figma offline**, conversas e permissões de Canvas e Code separadas, e nenhuma escrita do agente do Canvas no repositório.
- Todo caminho relativo do projeto passa por `src-tauri/src/acp/files.rs`. Nenhum arquivo existente é substituído na criação.
- O início automático nunca abre diálogo, nunca instala por conta própria e não se repete se falhar.
- Não renomear identificadores, chaves `figmify.*` existentes nem fixtures. As chaves novas são as deste plano.
- Cada comando IPC novo ou alterado muda junto em `src-tauri/src/lib.rs`, `src/lib/tauri.ts`, `src/types/index.ts` e `tests/studio/tauri.mjs`, seguido de `pnpm check:harness`.
- Ler o `AGENTS.md` do módulo e ativar a skill indicada antes de editar. A documentação do comportamento muda na mesma tarefa.
- Cada tarefa termina em um ponto de commit com a mensagem sugerida. **Só faça commit se a pessoa autorizar.**
- Sem `cargo fmt` no projeto todo.

Comandos citados nas tarefas:

| Nome | Comando |
| --- | --- |
| Node | `pnpm test` |
| Rust `x` | `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib x` |
| Studio `x` | `pnpm build && pnpm exec playwright test --config tests/studio/playwright.config.mjs x` |

Um filtro que executa zero testes conta como falha.

## Pontos de revisão

1. **Clicar, parar, trocar de visão ou de projeto durante o início automático.** O clique da pessoa assume, parar vale até reabrir, e nada do projeto antigo abre no novo (tarefa 7).
2. **Projeto criado pelo código sem Node.js ou Chrome, ou com instalação que falha.** O rascunho continua no chat, o envio é liberado, e o motivo aparece no centro (tarefa 9).
3. **CSS de um projeto real:** `@import "tailwindcss"`, cores `0 0% 100%` sem função e `var()` encadeado. A base recebe o que for entendido e lista o resto (tarefa 10).
4. **Tema aplicado em Desenvolvedor com a biblioteca já alterada, fora da pasta ou sem permissão de escrita.** O tema vale, nada é sobrescrito, e o aviso diz o que revisar (tarefa 11).
5. **`src/routes.ts` reescrito pelo agente em outro formato, ou lido pela metade durante um pedido.** O seletor volta ao campo de endereço, sem erro (tarefa 6).

## Mapa de arquivos

| Arquivo novo | Responsabilidade |
| --- | --- |
| `src/lib/projectMemory.ts` | Guardar um valor por projeto neste computador |
| `src/lib/views.ts` | Qual visão abre primeiro |
| `src/shell/DeveloperNav.tsx` | App, Componentes, Arquivos e Tema na barra superior |
| `src/agent/ScreenPicker.tsx` | Seletor de tela do app |
| `src/lib/codeEditor.ts`, `src/shell/EditorDialog.tsx` | Editor escolhido e origem de um elemento |
| `src-tauri/src/workspace/routes.rs` | Ler `src/routes.ts` |
| `src-tauri/src/workspace/editor_link.rs` | Montar e abrir o endereço do editor |
| `src-tauri/src/design_systems/shadcn_theme/project_css.rs` | Extrair o tema do CSS de um projeto |
| `src-tauri/src/design_systems/shadcn_theme/base_library.rs` | Criar `Biblioteca.ds.fig` com esse tema |

Os arquivos existentes aparecem em cada tarefa. Atualize o mapa do `AGENTS.md` local ao criar um módulo.

---

### Tarefa 1: Navegação dos testes em um só lugar

Os testes do Studio clicam em **Canvas & IR**, **Code**, **Navegador** e **Code Connect** diretamente. Sem esta tarefa, as próximas deixariam a suíte quebrada.

**Arquivos**
- Alterar: `tests/studio/app.mjs`, todos os `tests/studio/*.spec.mjs` que trocam de área, `tests/AGENTS.md`

**Interfaces**
- Produz, em `app.mjs`: `viewButton(page, view)`, `openDesigner(page, place?)` e `openDeveloper(page, place?)`. `view` é `"designer" | "developer"`. Os lugares são `"canvas" | "prototype" | "tokens" | "links"` e `"app" | "components" | "files"`.

- [ ] Criar os helpers apontando para os rótulos atuais. `"links"` abre **Code → Code Connect**.
- [ ] Trocar os cliques de navegação dos testes pelos helpers. Asserções sobre os próprios rótulos continuam explícitas.
- [ ] Rodar `pnpm test:studio`. Esperado: tudo passa, sem mudança em `src/`.
- [ ] Commit: `test(studio): navigate through shared helpers`

### Tarefa 2: Qual visão abre primeiro

**Arquivos**
- Criar: `src/lib/projectMemory.ts`, `src/lib/views.ts`, `tests/views.test.mjs`
- Alterar: `src/shell/useLanding.ts`, `src/App.tsx`, `src/projects/ProjectHome.tsx`, `src/agent/runProject.ts` e `tests/runProject.test.mjs` (sai `landsInCode`)
- Teste: `tests/studio/navigation.spec.mjs`

**Interfaces**
- Produz:

```ts
// projectMemory.ts — até 100 projetos por chave, o mais recente primeiro
export function readProjectValue(key: string, project: string): unknown;
export function saveProjectValue(key: string, project: string, value: string | boolean): void;

// views.ts — chave "figmify.project-views"
export type ProjectView = "designer" | "developer";
export type ProjectOrigin = "open" | "design" | "code";
export function initialView(input: {
  saved: ProjectView | null; origin: ProjectOrigin; screens: number; targets: number;
}): ProjectView;
export function savedView(project: string): ProjectView | null;
export function rememberView(project: string, view: ProjectView): void;

// App.tsx
interface ProjectStart { created: boolean; origin: ProjectOrigin; imported: boolean; draft?: string }
function enterProject(snap: WorkspaceSnapshot, start: ProjectStart): void;
function showView(view: ProjectView, options?: { canvasPage?: CanvasPage; codePage?: CodePage }): void;
```

- `ProjectEntry` ganha `origin: ProjectOrigin`. `screens` conta só documentos com papel `screen`.

- [ ] Escrever `tests/views.test.mjs`:

```js
test("a saved view wins over everything else", () => {
  assert.equal(initialView({ saved: "designer", origin: "code", screens: 0, targets: 1 }), "designer");
});
test("a new project opens where it began", () => {
  assert.equal(initialView({ saved: null, origin: "code", screens: 0, targets: 0 }), "developer");
  assert.equal(initialView({ saved: null, origin: "design", screens: 1, targets: 1 }), "designer");
});
test("without history, an app without screens opens for the developer", () => {
  const open = (screens, targets) => initialView({ saved: null, origin: "open", screens, targets });
  assert.deepEqual([open(0, 1), open(1, 1), open(0, 0)], ["developer", "designer", "designer"]);
});
```

  Acrescentar `project_memory_survives_broken_storage`: JSON inválido em `localStorage` devolve `undefined`, e o 101º projeto remove o mais antigo.
- [ ] Rodar Node. Esperado: falha, módulo inexistente.
- [ ] Implementar os dois módulos.
- [ ] Em `App.tsx`, trocar todas as chamadas de `setActiveTab` por `showView`, exceto em `enterProject`. `showView` grava a visão com `rememberView`; `enterProject` não grava.
- [ ] Com visão salva ou projeto criado, `enterProject` já entra na visão certa. Só um projeto aberto sem histórico espera a detecção do app em `useLanding`, que mantém `occupied()` e `moved`. `moved` compara com o lugar inicial, não com o Canvas.
- [ ] Em `navigation.spec.mjs`, cobrir: reabrir na última visão, um segundo projeto não herdar a visão do primeiro, pasta só com `.ds.fig` e app abrir em Desenvolvedor, e campo em edição não perder o foco.
- [ ] Rodar Node e Studio `navigation.spec.mjs new-project.spec.mjs run-project.spec.mjs`. Esperado: passa.
- [ ] Commit: `feat(shell): open each project on its last view`

### Tarefa 3: Vínculos em Designer, catálogo em Desenvolvedor

**Skill:** `design-system-and-shadcn-toolkit`.

**Arquivos**
- Alterar: `src/types/index.ts`, `src/App.tsx`, `src/agent/CodeWorkspace.tsx`, `src/editor/CanvasToolbar.tsx`, `src/design-system/CodeConnectView.tsx`, `src/design-system/ComponentCatalogView.tsx`, `src/lib/commands.ts`, `tests/studio/app.mjs`
- Docs: `docs/guia-de-uso.md`, `src/design-system/AGENTS.md`, `src/agent/AGENTS.md`
- Teste: `tests/studio/component-catalog.spec.mjs`

**Interfaces**
- `CanvasPage` ganha `"links"`. `CodePage` fica `"browser" | "components" | "files"`.
- `CodeWorkspace` recebe `connectView: CodeConnectViewMode | null`, calculado em `App.tsx`: `"figma"` em Designer → Vínculos, `"react"` em Desenvolvedor → Componentes → No projeto, `null` no resto.
- Existe **uma** instância de `CodeConnectView`, em `CodeWorkspace`. `onView` troca de visão por `showView`.

- [ ] Escrever os testes: Vínculos aparece ao lado de Tokens; "ver vínculos" de um componente React leva a Designer com ele selecionado, e o caminho inverso funciona; um vínculo não salvo sobrevive à ida e volta; "criar componente" em Vínculos prepara o pedido em Desenvolvedor, e o chat do Canvas continua sem ele.
- [ ] Rodar Studio `component-catalog.spec.mjs`. Esperado: os casos novos falham.
- [ ] Implementar. `CodeWorkspace` fica visível em Vínculos só com `CodeConnectView`: sem barra, navegador, arquivos ou saída do servidor. `connectHeld` continua mantendo a tela montada durante um pedido.
- [ ] Tirar as abas internas **Vínculos Figma | Componentes React**. **No projeto** vira a primeira seção de Componentes, e **Templates** passa a se chamar **Composições**.
- [ ] O atalho `7` abre Vínculos. Com permissão pendente em Code, entrar em Componentes leva ao App, como hoje leva a Arquivos.
- [ ] Apontar o helper `openDesigner(page, "links")` para o lugar novo e rodar `pnpm test:studio`. Esperado: passa.
- [ ] Commit: `feat(design-system): split links and components between the views`

### Tarefa 4: Barra superior das duas visões

**Arquivos**
- Criar: `src/shell/DeveloperNav.tsx`
- Alterar: `src/shell/TopBar.tsx`, `src/agent/CodeWorkspace.tsx`, `src/agent/CodeBrowser.tsx`, `src/agent/DevServerControl.tsx`, `src/App.tsx`, `src/lib/commands.ts`, `tests/commands.test.mjs`, `tests/studio/app.mjs`
- Docs: `docs/guia-de-uso.md`, `docs/code-e-agente.md`, `docs/product-decisions.md`, `README.md`, `src/AGENTS.md`

**Interfaces**
- `DeveloperNav` recebe `{ page: CodePage; onPage(page: CodePage): void; onTheme: (() => void) | null }`.
- Nomes acessíveis: navegação `Visões do projeto` com **Designer** e **Desenvolvedor**, navegação `Páginas do app` com **App**, **Componentes** e **Arquivos**, e o botão **Tema**.

- [ ] Em `navigation.spec.mjs`, escrever: a barra de Desenvolvedor não mostra **Abrir .fig**, **+ DS .fig** nem **Colar**, a de Designer mostra; **Rodar projeto**, repositório, Design System, paleta e aparência aparecem nas duas; permissão pendente e agente em execução aparecem no seletor nas duas visões; em 1100×700 nada transborda nem quebra linha.
- [ ] Rodar Studio `navigation.spec.mjs`. Esperado: falha.
- [ ] Implementar. A linha de `CodeToolbar` sai, e `DevServerToolbar` vai para a barra do App. **Tema** só aparece com perfil shadcn, a regra atual do comando `theme`.
- [ ] A página inicial de Desenvolvedor passa a ser App (`"browser"`), inclusive em `prepareCodePrompt` e ao voltar por permissão. Rótulos da paleta: "Navegador" vira "App", e "Code Connect" vira "Vínculos". Os números dos atalhos não mudam.
- [ ] Atualizar os helpers da tarefa 1 e rodar Node e `pnpm test:studio`. Esperado: passa, sem **Canvas & IR** nem a área **Code** na interface.
- [ ] Commit: `feat(shell): switch between designer and developer views`

### Tarefa 5: Conversa ao lado do app

**Arquivos**
- Alterar: `src/agent/CodeSidebar.tsx`, `src/agent/AgentPanel.tsx`, `src/agent/CodeBrowser.tsx`, `src/App.tsx`
- Teste: `tests/studio/code-ux.spec.mjs`
- Docs: `docs/code-e-agente.md`

**Interfaces**
- `CodeSidebar` ganha `collapsed: boolean` e `onCollapsed(collapsed: boolean): void`. Os botões se chamam **Recolher conversa** e **Mostrar conversa**.

- [ ] Escrever os testes: recolher dá a largura ao app e mantém rascunho e resposta em andamento; um pedido de permissão reabre o painel; sem tela anexada, aparecem as duas sugestões abaixo e não existe **Comparar com Figma**; com tela anexada, tudo como hoje; abrir Desenvolvedor não põe o foco no campo de endereço quando há um app para rodar.
- [ ] Rodar Studio `code-ux.spec.mjs`. Esperado: falha.
- [ ] Implementar. Textos, que entram no rascunho e a pessoa completa:
  - **Criar uma tela:** `Crie uma tela nova no app, com página e endereço próprios, usando os componentes do projeto. A tela é `
  - **Mudar esta tela:** `Na tela aberta no app, mude `
- [ ] Rodar Studio `code-ux.spec.mjs chat-history.spec.mjs`. Esperado: passa.
- [ ] Commit: `feat(agent): keep the conversation beside the app`

### Tarefa 6: Seletor de tela

**Skill:** `tauri-ipc-command`.

**Arquivos**
- Criar: `src-tauri/src/workspace/routes.rs`, `src/agent/ScreenPicker.tsx`
- Alterar: `src-tauri/src/workspace/mod.rs`, `src/agent/CodeBrowser.tsx`, `src/agent/browser.ts`, `tests/agent.test.mjs`, contrato IPC
- Teste: `tests/studio/code-ux.spec.mjs`
- Docs: `docs/code-e-agente.md`, `src-tauri/src/workspace/AGENTS.md`

**Interfaces**

```rust
pub(crate) struct AppRoute { pub path: String, pub name: String, pub file: Option<String> }
/// `None` when the file is not a plain list this can read.
pub(crate) fn read_routes(source: &str) -> Option<Vec<AppRoute>>;
#[tauri::command] pub(crate) async fn list_app_routes(state) -> AppResult<Option<Vec<AppRoute>>>;
```

```ts
listAppRoutes(): Promise<AppRoute[] | null>;
export function routeUrl(appUrl: string, path: string): string;      // browser.ts
export function currentRoute(pageUrl: string, routes: AppRoute[]): AppRoute | null;
```

- [ ] Escrever em `routes.rs`:
  - `reads_what_the_template_writes`: a saída de `render_with` com "Sign In" devolve `path "/sign-in"`, `name "Sign In"` e `file "src/pages/SignIn.tsx"`.
  - `reads_an_empty_list`: devolve `Some(vec![])`.
  - `refuses_what_it_cannot_list`: devolve `None` para espalhamento (`...outras`), chamada de função, `path` em template string, arquivo com erro de sintaxe e arquivo sem `routes`.
- [ ] Rodar Rust `workspace::routes`. Esperado: falha.
- [ ] Implementar com `tree-sitter-typescript`, já usado em `storybook/libraries.rs`. Um item que não seja objeto com `path` e `name` literais invalida a lista toda. `file` vem do import de `Page` em `@/pages/`, ou `None`. Ler por `scoped_entry`, até 256 KiB. Arquivo ausente devolve `Ok(None)`.
- [ ] Em `agent.test.mjs`: `routeUrl("http://localhost:5173/", "/sign-in")` é `http://localhost:5173/#/sign-in`, e `currentRoute` devolve `null` em `#/` e em outro servidor.
- [ ] Em `code-ux.spec.mjs`: escolher uma tela navega na aba aberta; uma rota criada pelo agente aparece ao fim do pedido; o arquivo virar ilegível durante o pedido mostra o campo de endereço, sem erro; sem `routes.ts`, a barra é a atual.
- [ ] Implementar o seletor. Ele relê ao abrir, ao trocar de projeto e quando o agente termina. **Página inicial** leva a `#/`, e **Digitar endereço** mostra o campo atual.
- [ ] Rodar Rust `workspace::routes`, Node, Studio `code-ux.spec.mjs` e `pnpm check:harness`. Esperado: passa.
- [ ] Commit: `feat(code): choose the open screen from the app routes`

### Tarefa 7: App já rodando ao abrir

**Skill:** `dev-server-and-run-project`. O backend continua autorizando cada comando. Esta tarefa só decide quando pedir.

**Arquivos**
- Alterar: `src/agent/runProject.ts`, `src/agent/useRunProject.ts`, `src/agent/useDevServer.ts`, `src/agent/CodeBrowser.tsx`, `src/agent/browser.ts`, `src/App.tsx`, `tests/runProject.test.mjs`
- Teste: `tests/studio/run-project.spec.mjs`, `tests/studio/dev-server.spec.mjs`
- Docs: `docs/product-decisions.md`, `docs/code-e-agente.md`, `src/agent/AGENTS.md`

**Interfaces**

```ts
// runProject.ts
export type QuietStep =
  | { action: "wait" | "check" | "start" | "open" }
  | { action: "skip"; reason: string };
export function quietTarget(plan: DevServerPlan, last: string | null): DevServerTarget | null;
export function quietStep(state: {
  snapshot: DevServerState; discovery: "pending" | "ready" | "failed"; target: DevServerTarget | null;
  reconnecting: boolean; preparing: boolean; stopped: boolean;
  environment: EnvironmentReport | null;
}): QuietStep;

// browser.ts — chave "figmify.browser-sharing"
export function sharesQuietly(saved: boolean | null, createdByFigmify: boolean): boolean; // saved ?? createdByFigmify

// useRunProject.ts
interface OpenRequest { /* campos atuais */ quiet: boolean }
interface RunController {
  /* campos atuais */
  quietReason: string;              // uma linha, ou ""
  settling: boolean;                // o início automático ainda não abriu, falhou nem desistiu
  settled(id: number): void;        // CodeBrowser avisa que a abertura terminou, com ou sem erro
}
```

- `useRunProject` recebe `developerVisible: boolean`, igual a `activeTab === "code"`. Não usar a visibilidade de `CodeWorkspace`, que também aparece em Vínculos.
- O último script que a pessoa rodou fica em `figmify.project-scripts`. Se ele deixou de ser aprovado, `quietTarget` ainda o devolve, e o resultado é `skip`. Nunca trocar por outro script aprovado. Sem último script, devolve o único aprovado ou, se nenhum for, o recomendado. Com vários aprovados, devolve `null`.
- `reconnecting` vem de `reconnectId`, em `useDevServer`, e não da preferência guardada. Um Vite lembrado que está desligado não segura o início.
- `useDevServer` hoje deixa `discovered` falso quando a leitura do projeto falha. Trocar por `discovery`, para a falha não virar espera sem fim.
- O início automático é armado uma vez, quando Desenvolvedor aparece pela primeira vez, e continua se a pessoa for a Designer durante a instalação.
- `settling` termina em qualquer `skip`, quando a pessoa assume o pedido, ao sair do projeto e quando `CodeBrowser` responde. `CodeBrowser` chama `settled(id)` em **todos** os caminhos: página aberta, já aberta na mesma origem, sessão em outro lugar, endereço inválido e erro.

`quietStep` decide nesta ordem:

| Situação | Resultado |
| --- | --- |
| A pessoa parou o servidor nesta abertura do projeto | `skip`, sem texto |
| A leitura do projeto falhou | `skip`: "Não foi possível ler os scripts do projeto." |
| Projeto ainda não lido, reconexão ao Vite lembrado, preparo de projeto novo, instalando, iniciando ou parando | `wait` |
| Servidor rodando, ambiente ainda não conferido | `check` |
| Servidor rodando, Chrome disponível | `open` |
| Servidor rodando, sem Chrome | `skip` com a mensagem do Chrome |
| Outro Vite em execução | `skip`: "Há um servidor Vite em execução. Escolha qual usar." |
| Servidor com erro | `skip` com o erro |
| Projeto sem script para rodar | `skip`, sem texto |
| Vários scripts aprovados e nenhum já usado | `skip`: "Escolha o script que roda este projeto." |
| Script não aprovado | `skip`: "Os comandos deste projeto ainda não foram aprovados." |
| `willInstall(target, false)`: dependências ausentes ou desatualizadas | `skip`: "Instale as dependências para rodar o app." |
| Tudo certo, ambiente ainda não conferido | `check` |
| Falta Node.js, gerenciador ou Chrome | `skip` com a mensagem da ferramenta |
| Nenhuma das anteriores | `start` |

Dependências com estado `unknown` não impedem o início, como já ocorre em **Rodar projeto**. No cartão central, `runner.error` vem antes de `quietReason`, para a falta de Node.js não aparecer como falta de dependências. Com outro Vite em execução, o cartão também mostra as instâncias encontradas para escolher, sem diálogo.

- [ ] Escrever em `runProject.test.mjs` um caso por linha da tabela, mais `never_checks_the_computer_for_an_unapproved_project`: sem aprovação, o resultado é `skip`, nunca `check`. Cobrir `quietTarget`: único aprovado, último rodado entre vários, último rodado que não existe mais.
- [ ] Rodar Node. Esperado: falha.
- [ ] Implementar as funções puras e rodar de novo. Esperado: passa.
- [ ] Escrever em `run-project.spec.mjs`:
  - `opens an approved app without a click`: ao mostrar Desenvolvedor, `run_project` é chamado uma vez, sem diálogo.
  - `asks nothing and runs nothing in an unapproved repository`: nenhuma chamada a `project_environment`, `run_project` ou `install_dependencies`; o centro mostra **Rodar projeto** e o motivo.
  - `does not start from the links page`: abrir Designer → Vínculos não chama `run_project`.
  - `a click takes over the quiet start`: o clique vira um pedido normal, e o servidor inicia uma só vez.
  - `a stop lasts until the project opens again`: trocar de visão depois de parar não reinicia.
  - `a failed quiet start is not repeated`: sem popover nem aviso flutuante, com o erro no centro.
  - `another running Vite can be chosen in the center`: escolher conecta e abre, sem iniciar um segundo servidor.
  - `leaving the project drops its quiet start`: a resposta atrasada (`holdAnswer`) não abre nada no projeto novo.
  - `switching to designer lets the app open behind`: a visão não muda sozinha.
- [ ] Rodar Studio `run-project.spec.mjs`. Esperado: falha.
- [ ] Implementar em `useRunProject` como pedido próprio, sem usar `setQuestion`, `setFailures`, `notify`, `setLogsOpen` nem `showCode`. Um clique da pessoa substitui o pedido automático. Recusa do backend encerra com o motivo, sem nova tentativa.
- [ ] Em `CodeBrowser`, um `openRequest` com `quiet` abre isolado se já houver sessão conectada ou se `sharesQuietly` for falso. Guardar a escolha quando a pessoa altera a caixa, abre a página ou usa **Compartilhar com Code**. A barra do App mostra **Compartilhado com o agente** ou **Isolado**. Acrescentar dois testes: repositório existente abre isolado, e a escolha é lembrada por projeto.
- [ ] Adaptar os testes que esperam um servidor parado com comandos aprovados. Mude o cenário deles, com `trusted: false` ou parada prévia, sem criar chave de teste no app.
- [ ] Rodar Node e `pnpm test:studio`. Esperado: passa.
- [ ] Commit: `feat(run): start the approved app when the developer view opens`

### Tarefa 8: Projeto que nasce pelo código

**Skill:** `web-app-template-change`.

**Arquivos**
- Alterar: `src-tauri/src/workspace/project.rs`, `src-tauri/src/workspace/web_app/mod.rs`, `src-tauri/src/workspace/web_app/pages.rs`, `src-tauri/src/workspace/web_app/tests.rs`, `src-tauri/templates/web/screens/src/App.tsx`, `src-tauri/templates/web/shared/shadcn/src/App.tsx`, `src-tauri/templates/web/stacks/tailwind/src/App.tsx`, `scripts/test-web-app.mjs`
- Docs: `docs/product-decisions.md`, `src-tauri/src/workspace/AGENTS.md`

**Interfaces**
- Produz: `Source::Code` (`{ "mode": "code" }`), `ProjectFiles.screen: Option<Vec<u8>>` e `web_app::render_code(name: &str, ds: &DesignSystemProfile) -> AppResult<Vec<WebFile>>`.

- [ ] Escrever em `project.rs`:
  - `code_projects_have_a_library_and_no_screens`: para `shadcn-ui` e `shadcn-base-ui`, existe `Biblioteca.ds.fig`, não existe `Telas.fig`, e o projeto reabre com um documento `design_system` sem pendências.
  - `code_projects_of_other_profiles_have_no_design`: o perfil personalizado abre sem documentos.
  - `code_projects_start_with_an_empty_route_list`: `read_routes` devolve `Some(vec![])`, não existe `src/components/PendingScreen.tsx`, e `AGENTS.md` cita `src/routes.ts`.
- [ ] Rodar Rust `workspace::project`. Esperado: falha.
- [ ] Implementar. `create` grava `Telas.fig` só quando `screen` existe. `render_code` usa a camada `screens` sem `PendingScreen`, com guia próprio: onde ficam as páginas, como registrar uma em `src/routes.ts` no mesmo formato e como ligar páginas.
- [ ] Com a lista vazia, a página inicial diz **"Nenhuma tela ainda. Peça ao agente."** e, com telas, mostra a lista atual. Nos projetos por design, trocar "Volte ao Canvas e clique em Implementar" por "Peça uma tela ao agente ou, no Canvas, clique em **Implementar**".
- [ ] Em `scripts/test-web-app.mjs`, tratar `routes.ts` vazio como terceiro caso: compila, abre a página inicial com o texto acima, sem erro no console e sem texto de `PendingScreen` em `dist/`. Incluir um projeto por código em cada base no teste `generated_apps_install_build_and_run`.
- [ ] Rodar Rust `workspace`, `pnpm test:rust` e `pnpm test:template`. Esperado: passa. O último usa npm e internet.
- [ ] Commit: `feat(projects): create projects that start from code`

### Tarefa 9: Começar pelo código

**Arquivos**
- Alterar: `src/lib/projects.ts`, `src/projects/ProjectHome.tsx`, `src/projects/ProjectFields.tsx`, `src/projects/ProjectArt.tsx`, `src/App.tsx`, `src/agent/AgentPanel.tsx`, `tests/projects.test.mjs`, `tests/studio/tauri.mjs`
- Teste: `tests/studio/new-project.spec.mjs`
- Docs: `docs/guia-de-uso.md`, `src/projects/AGENTS.md`

**Interfaces**
- Consome: `Source::Code` (tarefa 8), `ProjectStart.draft` (tarefa 2), `runner.settling` (tarefa 7).
- Produz: `ProjectSource` com `{ mode: "code" }`. `ProjectHome` chama `onStarted(snapshot, { created: true, origin: "code", imported: false, draft })`.

- [ ] Escrever os testes:
  - `asks where to begin`: **Começar pelo código** e **Começar pelo design**. O segundo leva às três opções atuais, sem mudança.
  - `a project from code opens the app with the draft ready`: abre em Desenvolvedor, o texto está no chat, o envio espera, e a sequência é instalar, iniciar e abrir, sem clique.
  - `a missing tool keeps the draft and releases the message`: sem Node.js, o centro explica, o rascunho continua, e o envio funciona.
  - Os mesmos efeitos para Chrome ausente, instalação que falha, início que falha e servidor parado pela pessoa.
  - `a project that could not be approved still releases the message`: criado com `trusted: false`, o centro oferece **Rodar projeto**, e o envio funciona. `start_project` ignora de propósito a falha de `trust_created_project`.
  - `a project that cannot be read still releases the message`: `dev_server_state` falha.
  - `an empty description still creates the project`.
- [ ] Rodar Studio `new-project.spec.mjs`. Esperado: falha.
- [ ] Implementar. Campos: nome, pasta, biblioteca inicial e **O que você quer criar?**, opcional. O texto entra como rascunho, sem tela anexada.
- [ ] Bloquear só o envio, com "O app está abrindo. Seu pedido já pode ser escrito.", enquanto o projeto tiver sido criado pelo código nesta abertura e `runner.settling` for verdadeiro.
- [ ] Um projeto criado pelo design continua só instalando em segundo plano. O app inicia quando a pessoa entra em Desenvolvedor.
- [ ] Rodar Node e Studio `new-project.spec.mjs run-project.spec.mjs`. Esperado: passa.
- [ ] Commit: `feat(projects): begin from code with a request for the agent`

### Tarefa 10: Base do Design System a partir do projeto

**Skill:** `design-system-and-shadcn-toolkit`.

`parse_tweakcn_css` recusa o texto inteiro ao encontrar `@import`, outro seletor ou uma cor inválida. Isso é correto para CSS colado e inútil para o CSS de um projeto. O extrator abaixo lê o arquivo e entrega ao motor apenas declarações limpas.

**Arquivos**
- Criar: `src-tauri/src/design_systems/shadcn_theme/project_css.rs`, `src-tauri/src/design_systems/shadcn_theme/base_library.rs`
- Alterar: `src-tauri/src/lib.rs` (`attach_shadcn_library`), `src/App.tsx`, `src/editor/CanvasViewport.tsx`, `src/editor/LayerTree.tsx`, contrato IPC
- Teste: `tests/studio/shadcn-canvas.spec.mjs`
- Docs: `docs/guia-de-uso.md`, `docs/product-decisions.md`, `src-tauri/src/design_systems/AGENTS.md`

**Interfaces**

```rust
// project_css.rs
pub(crate) struct ProjectTheme { pub css: String, pub radius: Option<String>, pub skipped: Vec<String> }
pub(crate) fn read_project_theme(root: &Path, config: &DetectedShadcnConfig) -> Option<ProjectTheme>;

// base_library.rs
pub(crate) enum BaseTheme { Project, Default, Existing }
pub(crate) struct BaseLibrary { /* documento e arquivo original */ pub theme: BaseTheme, pub skipped: Vec<String> }
pub(crate) fn create_base_library(
    root: Option<&Path>, config: Option<&DetectedShadcnConfig>, profiles: &DesignSystemStore,
) -> AppResult<BaseLibrary>;
```

- `attach_shadcn_library` passa a devolver `{ workspace, theme: "project" | "default" | "existing" | null, skipped: string[] }`. `null` quando já há uma biblioteca aberta.

Regras de `read_project_theme`:

- Parte de `tailwind_css`, por `scoped_entry`, e segue `@import` relativo de `.css` em um nível. Os arquivos do próprio Figmify têm as cores em `./theme.css`. Limite de 256 KiB por arquivo.
- Vale o que está em `:root`, `.dark`, `:root.dark` e `[data-theme="dark"]`, dentro ou fora de `@layer base`. `@theme`, `@media` e outros seletores são ignorados. A última declaração vence.
- O modo escuro parte de `:root` com `.dark` por cima, como no navegador. Só depois `var(--x)` é resolvido em cada modo, até 8 passos, e os dois saem completos em `css`.
- `0 0% 100%` vira `hsl(0 0% 100%)`, porque `Color::parse` exige a função.
- Só entram os nomes semânticos do shadcn. Um valor que `Color::parse` não aceita fica no padrão e vai para `skipped`, sem repetição.
- `--radius` sai em `radius`, conferido por `parse_radius_px`. Um valor como `calc(...)` também vai para `skipped`.
- Sem nenhuma cor aproveitada, devolve `None`.

- [ ] Escrever em `project_css.rs`:

```rust
#[test]
fn reads_the_css_of_a_real_project() {
    let theme = theme_of(r#"
@import "tailwindcss";
@import "./cores.css";
@layer base { :root { --background: 0 0% 100%; --primary: var(--marca); --radius: 0.5rem; --ring: color-mix(in oklab, red, blue); }
              * { border-color: var(--border); } }
.dark { --background: oklch(0.145 0 0); }"#, ":root { --marca: #123456; }").unwrap();
    let (light, dark) = theme.css.split_once(".dark").unwrap();
    assert!(light.contains("--background: hsl(0 0% 100%)") && dark.contains("oklch(0.145 0 0)"));
    assert!(light.contains("--primary: #123456") && dark.contains("--primary: #123456"));
    assert_eq!(theme.radius.as_deref(), Some("0.5rem"));
    assert_eq!(theme.skipped, ["--ring"]);
}
```

  E ainda: `dark_can_change_only_the_raw_variable`, em que `.dark` redefine só `--marca` e `--primary` muda nesse modo; `reads_the_app_that_figmify_writes`, com um projeto criado em cada base; `gives_up_without_colors`, para arquivo ausente, vazio, com ciclo de `var()` e com `tailwind.css` ausente no `components.json`; `never_leaves_the_project`, para `@import "../../fora.css"` e link simbólico.
- [ ] Escrever em `base_library.rs`:
  - `the_base_starts_with_the_theme_of_the_project`: `--primary`, nos dois modos, e o raio da biblioteca reaberta do disco são os do CSS, o documento abre sem pendências, e os bytes dos arquivos do projeto não mudam.
  - `an_existing_library_is_opened_and_never_replaced`: os bytes continuam iguais, e `theme` é `Existing`.
- [ ] Rodar Rust `shadcn_theme`. Esperado: falha.
- [ ] Implementar. Gerar a biblioteca em um `WorkspaceState` temporário só com ela, aplicar por `apply_theme_to_workspace_as` com `source_revision` e `sync_to_code: false`. `edited_input` descarta o que não está em `edits`: enviar `"css"` e, com raio, também `"radius"` e `radius_source` personalizado. Depois, serializar e gravar uma vez. O workspace aberto só recebe o documento pronto. Sem repositório, manter o comportamento atual.
- [ ] No Studio, cobrir a área vazia de Designer em um repositório sem `.fig`: **Criar base do Design System**, **Abrir .fig** e **Criar tela em branco**. A primeira só aparece nos perfis shadcn/ui incluídos. Nada é gravado antes do clique. Conferir os quatro avisos:
  - tema do projeto: "Base criada com o tema do projeto."
  - parcial: "Base criada com o tema do projeto. Ficaram no padrão: --ring."
  - padrão: "Base criada com o tema padrão do shadcn/ui, que difere do projeto. Não foi possível ler as cores dele."
  - existente: "Esta pasta já tinha uma Biblioteca.ds.fig, e ela foi aberta."
- [ ] Rodar Rust `shadcn_theme`, `pnpm test:figma`, Studio `shadcn-canvas.spec.mjs layers.spec.mjs` e `pnpm check:harness`. Esperado: passa.
- [ ] Commit: `feat(shadcn): create the design system base from the project theme`

### Tarefa 11: Tema em Desenvolvedor

O diálogo, a revisão e o motor são os do trabalho do tema. Esta tarefa acrescenta quatro coisas: abrir sem quadro do Canvas, vir com a sincronização marcada quando for segura, alterar só uma biblioteca e salvar os `.fig`.

**Arquivos**
- Alterar: `src-tauri/src/design_systems/shadcn_theme.rs`, `shadcn_theme/{current,plan,sync,studio}.rs`, `src-tauri/src/workspace/mod.rs`, `src-tauri/src/lib.rs`, `src/lib/shadcnTheme.ts`, `src/design-system/ShadcnThemeDialog.tsx`, `src/design-system/ThemeAdvanced.tsx`, `src/App.tsx`, `tests/shadcnTheme.test.mjs`, contrato IPC
- Teste: `tests/studio/shadcn-canvas.spec.mjs`
- Docs: linhas **Tema shadcn** e **Sincronização do tema** de `docs/product-decisions.md`, `docs/temas-e-formulas.md`, `docs/guia-de-uso.md`

**Interfaces**

```rust
#[derive(Default)] pub enum ThemeScope { #[default] Frame, Library }   // "frame" | "library"
// ShadcnThemeInput: + scope: ThemeScope
// ThemeContext:     + scope: ThemeScope
// ThemeDialogContext: + code_sync_ready: bool
pub fn theme_dialog_context(ws, doc_id, frame_id, scope: ThemeScope) -> AppResult<ThemeDialogContext>;
pub(super) fn code_sync_ready(ws: &WorkspaceState) -> bool;            // sync.rs

// workspace/mod.rs: núcleo extraído de `save_fig_file`, usado pelos dois comandos
pub(crate) fn save_document(ws: &mut WorkspaceState, index: usize, path: &Path, thumbnail: Option<&str>) -> AppResult<SavedDocument>;
```

- `get_shadcn_theme_context` ganha `scope`. `apply_shadcn_theme` ganha o argumento `save_documents: bool` e devolve também `savedDocuments: string[]` e `pendingDocuments: string[]`.
- `code_sync_ready` lê arquivos do projeto e só é calculado ao abrir ou atualizar o diálogo. Não entra em `ThemeContext`, que é refeito a cada prévia e compõe `source_revision`. Em TypeScript, os dois chegam no mesmo objeto.
- `save_documents` é argumento do comando, fora de `ShadcnThemeInput`, para o MCP de Design não ter como gravar.

- [ ] Escrever em Rust:
  - `library_scope_never_touches_a_screens_file`: só com `Telas.fig` aberto, prévia e aplicação não mudam documentos nem histórico. Mudam o perfil e, com sincronização, o código.
  - `sync_is_ready_only_in_a_verified_app`: verdadeiro em um projeto criado; falso sem repositório, com `tailwind.css` em outro caminho, sem o import de `theme.css` e com `theme.css` escrito à mão.
  - `saves_only_clean_files_of_the_project`: a biblioteca limpa é salva e fica sem pendências; a que já tinha alterações e a de fora da pasta ficam em `pending_documents`, com os bytes intactos no disco.
  - `a_failed_save_does_not_undo_the_theme`: com a pasta sem permissão de escrita, o comando devolve sucesso, com o arquivo em `pending_documents`.
  - `design_tool_cannot_save_documents`, em `mcp_server/tests.rs`.
- [ ] Rodar Rust `shadcn_theme`. Esperado: falha.
- [ ] Implementar:
  - `code_sync_ready` reaproveita a conferência de `prepare_code_sync`, extraída para uma função comum. `canSync` continua significando apenas "há um repositório".
  - Com `Library`, o alvo é um documento `DesignSystem` com coleção `Theme` ou `Style`, ou nenhum. Vale em `theme_context`, nas transações, em `stage` e no alvo de contraste, sem cair no documento 0.
  - Em `apply_shadcn_theme`, com a mesma trava: anotar quais documentos estavam limpos, publicar o tema e salvar os que ele alterou. Falha ao salvar vira pendência, nunca `Err`.
- [ ] Em `shadcnTheme.test.mjs`: `draftFromContext` marca `syncToCode` só com `scope: "library"` e `codeSyncReady: true`.
- [ ] No Studio:
  - `opens and closes from the developer view without asking to discard`, e nenhuma escrita acontece. `dirty` e o destaque de **Avançado** passam a comparar com o valor inicial.
  - `applies to the code and the library with one review`: a revisão continua obrigatória, o aviso cita `Biblioteca.ds.fig`, e fechar o app não fala em arquivo não salvo.
  - `an incompatible repository opens with sync off`: **Aplicar** não nasce bloqueado.
  - `the canvas selection does not leak into the developer theme`: `docId` e `frameId` não são enviados.
  - Em Designer, os testes atuais do diálogo passam sem alteração.
- [ ] Implementar no diálogo com `scope` vindo de `App.tsx`. Aviso após aplicar: "Tema aplicado. Biblioteca.ds.fig foi salva." e, com pendências, "Tema aplicado. Revise em Designer: Telas.fig tem alterações não salvas."
- [ ] Rodar Rust `shadcn_theme`, Rust `mcp_server`, `pnpm test:figma`, Node, Studio `shadcn-canvas.spec.mjs unsaved.spec.mjs` e `pnpm check:harness`. Esperado: passa.
- [ ] Commit: `feat(shadcn): change the theme from the developer view`

### Tarefa 12: Abrir no editor

**Skill:** `tauri-ipc-command`.

**Arquivos**
- Criar: `src-tauri/src/workspace/editor_link.rs`, `src/lib/codeEditor.ts`, `src/shell/EditorDialog.tsx`, `tests/codeEditor.test.mjs`
- Alterar: `src/agent/CodeBrowser.tsx`, `src/agent/RepositoryFiles.tsx`, `src/shell/SettingsDialog.tsx`, `src/App.tsx`, contrato IPC
- Teste: `tests/studio/code-ux.spec.mjs`
- Docs: `docs/code-e-agente.md`, `docs/guia-de-uso.md`

**Interfaces**

```rust
pub(crate) enum CodeEditor { Vscode, Cursor, Zed, Webstorm }            // "vscode" | "cursor" | "zed" | "webstorm"
pub(crate) fn editor_url(editor: CodeEditor, path: &Path, line: Option<u32>, column: Option<u32>) -> AppResult<String>;
#[tauri::command] pub(crate) async fn open_in_editor(editor, path: String, line, column, app, state) -> AppResult<()>;
```

```ts
// codeEditor.ts — chave "figmify.editor"
export type CodeEditor = "vscode" | "cursor" | "zed" | "webstorm";
export function parseSourceLocation(text: string): { path: string; line?: number; column?: number } | null;
```

| Editor | Endereço para `/p/a b.tsx`, linha 4, coluna 7 | Base |
| --- | --- | --- |
| VS Code | `vscode://file/p/a%20b.tsx:4:7` | [Documentação da linha de comando](https://code.visualstudio.com/docs/configure/command-line) |
| Cursor | `cursor://file/p/a%20b.tsx:4:7` | [Relatos no fórum](https://forum.cursor.com/t/analog-to-vscode-file-file-line-xdg-open-links-for-cursor/133508), por ser derivado do VS Code |
| Zed | `zed://file/p/a%20b.tsx:4:7` | [Decisão no repositório do Zed](https://github.com/zed-industries/zed/issues/8482) |
| WebStorm | `webstorm://open?file=%2Fp%2Fa%20b.tsx&line=4&column=7` | Projetos de terceiros. A JetBrains só documenta a linha de comando |

Só o VS Code está instalado no computador onde este plano foi escrito. Os outros três entram com o formato testado por unidade e ficam registrados em `docs/code-e-agente.md` como não verificados, até alguém abri-los de verdade.

- [ ] Escrever em `editor_link.rs` a tabela acima, mais: sem linha, sem coluna, `#`, `%`, `?`, `&` e acentos no caminho; e `refuses_paths_outside_the_project`, para `../x`, caminho absoluto e link simbólico. Em `codeEditor.test.mjs`: `src/Buy.tsx:4:7`, `src/Buy.tsx` e texto vazio.
- [ ] Rodar Rust `editor_link` e Node. Esperado: falha.
- [ ] Implementar. O caminho passa por `scoped_entry` e precisa existir. O Rust monta o endereço e chama `app.opener().open_url(url, None::<&str>)` fora da thread principal. O frontend nunca envia endereço, e nenhuma permissão nova entra em `capabilities/`.
- [ ] No Studio: o primeiro uso pergunta o editor e já abre; o segundo não pergunta; **Configurações** permite trocar; o elemento inspecionado envia linha e coluna; a tela atual envia `AppRoute.file`, e o botão some quando não há arquivo conhecido; a falha mostra "Não foi possível abrir o Zed." com **Copiar caminho**.
- [ ] Rodar Rust `editor_link`, Node, Studio `code-ux.spec.mjs`, `pnpm lint:semgrep` e `pnpm check:harness`. Esperado: passa.
- [ ] No app real, abrir um arquivo no VS Code com espaço e acento no caminho e conferir a linha. Escolher um editor não instalado e conferir a mensagem de falha.
- [ ] Commit: `feat(code): open files in the chosen editor`

### Tarefa 13: Validação final

- [ ] Rodar `pnpm test:ci`, `pnpm test:template`, `pnpm test:browser` e `pnpm lint:semgrep`. Esperado: tudo passa.
- [ ] Procurar os nomes antigos com `git grep -n "Canvas & IR\|Vínculos Figma" -- src docs README.md AGENTS.md '*/AGENTS.md'` e revisar também as citações à área **Code**. Só devem sobrar documentos históricos em `docs/superpowers/`.
- [ ] Na janela real, com uma instância isolada, em 1100×700 e 1440×900, claro e escuro, conferir os cinco itens de "Pronto quando":
  1. Criar pelo código leva ao app aberto, sem outro clique.
  2. Reabrir mostra o app rodando. Um repositório não aprovado não executa nada.
  3. Trocar de visão durante um pedido não o interrompe, e a permissão aparece nas duas.
  4. Mudar o tema em Desenvolvedor atualiza app e biblioteca, sem aviso de arquivo não salvo.
  5. Percorrer cada item da paleta de comandos e confirmar que todas as funções antigas têm lugar.
- [ ] Atualizar a situação da etapa 1 no [desenho](../specs/2026-12-26-visoes-designer-desenvolvedor-design.md) e em `docs/README.md`, com o que não foi verificado.
- [ ] Commit: `docs: record the first step of the project views`

## Ordem e dependências

As tarefas 1 a 4 são em sequência. Depois delas, 5, 6, 8, 10, 11 e 12 não dependem umas das outras, com duas exceções: o teste de rotas da 8 e a tela atual da 12 usam a 6. A 7 vem antes da 9, que também usa a 8. Todas mexem em `App.tsx` ou no mock, então o mais seguro é executá-las uma por vez, na ordem deste documento.

## Fora deste plano

Nova tela, templates, lista de telas do Canvas e **Pronta para implementar** são da etapa 2, com plano próprio. Ela também precisará reconhecer a página inicial anterior à tarefa 8, para acrescentar páginas a projetos antigos.
