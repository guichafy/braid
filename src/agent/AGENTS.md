# src/agent — Chat, sessões ACP, App e prévias da visão Desenvolvedor

Concentra a colaboração com o agente nas duas áreas (**Designer** e **Desenvolvedor**), incluindo permissões, sessão ACP, barra lateral redimensionável, navegador compartilhado, Fast Refresh e comparação visual.

## Mapa do módulo

- [useAgent.ts](useAgent.ts) — sessões independentes (`design` vs `code`), fila de turno único, histórico persistido por projeto/modo e continuação com resumo ao reabrir conversas.
- [AgentPanel.tsx](AgentPanel.tsx), [ContextPicker.tsx](ContextPicker.tsx), [contextCatalog.ts](contextCatalog.ts), [AgentMarkdown.tsx](AgentMarkdown.tsx), [HighlightedCode.tsx](HighlightedCode.tsx) e [ChatHistoryView.tsx](ChatHistoryView.tsx) — um chat por área (o de `Designer` na sidebar esquerda, o mesmo nas sub-abas `Canvas`, `Protótipo` e, sob demanda, `Tokens`; o de `Desenvolvedor` em `CodeSidebar`), seletor pesquisável de contexto por categorias (`Biblioteca.ds.fig` e arquivos abertos), Markdown GFM seguro sem HTML bruto (`agentFences` oculta propostas de tokens e o último bloco aberto durante streaming; prosa estilizada com `.typeset.typeset-chat` de [../typeset.css](../typeset.css) sem `:last-child`/`:has()` e blocos de código isolados com `.not-typeset`), blocos de código com realce/cópia, histórico separado por área, detalhes de comparação visual, prévias salvas, propostas de tokens e skills aprendidas.
- [useScreenQueue.ts](useScreenQueue.ts) e [ScreenQueueBar.tsx](ScreenQueueBar.tsx) — telas implementadas em sequência na sessão de Desenvolvedor. As regras ficam em [../lib/designStart.ts](../lib/designStart.ts), testadas em `tests/designStart.test.mjs`. `useAgent.send` responde como o pedido terminou (`TurnOutcome`), e só `end_turn` leva à próxima tela.
- [CodeWorkspace.tsx](CodeWorkspace.tsx) e [CodeSidebar.tsx](CodeSidebar.tsx) — coordena as três páginas de Desenvolvedor (`App`, `Componentes`, `Arquivos`), hospeda a única instância do Code Connect, que também aparece sozinha em **Designer → Vínculos** (`connectView`), e a barra lateral esquerda redimensionável por mouse/teclado (fixa em `350 px` na largura mínima) sem deslocar as abas. Recolher a conversa só a esconde; o estado é de `App`, que a reabre com um pedido de permissão ou um texto preparado (já no mesmo render, porque o painel foca o campo antes de um efeito). A primeira página é `App`, e a troca fica na barra superior ([DeveloperNav.tsx](../shell/DeveloperNav.tsx)). O `DevServerToolbar` fica na barra do `App` ([CodeBrowser.tsx](CodeBrowser.tsx)).
- [CodeBrowser.tsx](CodeBrowser.tsx) e [browser.ts](browser.ts) — navegador isolado, mapeamento de ponteiro, fila de ações, seletor **Inspecionar e corrigir** (`buildInspectPrompt`, overlay React sem mutar DOM nem disparar eventos na página, rolagem pausada após escolha; só o elemento escolhido vem com a linha do arquivo, pedida com `chosen`), recuperação de capturas (`0,5 s → 1 s → 2 s` + botão manual) e modo comparação inline.
- [ScreenPicker.tsx](ScreenPicker.tsx) — seletor de tela na barra do `App`, no lugar do campo de endereço quando há lista e servidor. O campo fica enquanto a pessoa o usa (foco, texto não aberto ou **Digitar endereço**), e o foco do menu é sempre posto à mão, porque o WKWebView não foca um botão clicado.
- [BrowserDiagnostics.tsx](BrowserDiagnostics.tsx) — contador de erros da aba e envio explícito de diagnósticos para o chat de Desenvolvedor, sem anexar o Canvas.
- [CodeHistory.tsx](CodeHistory.tsx) e [ViewportGrid.tsx](ViewportGrid.tsx) — confirmações para restaurar e alternar worktrees de Desenvolvedor e grade de prévias responsivas.
- [PreviewModal.tsx](PreviewModal.tsx) e [visualReview.tsx](visualReview.tsx) — lightbox de referência DOM/SVG do Figma, capturas salvas e prévia HTML do simulador, além de `BrowserComparison` / `ComparisonDetails`.
- [providers.ts](providers.ts) — registro puro espelhando `src-tauri/src/acp/providers.rs` (`PROVIDERS`, `resolveProvider`, `binaryMatchesProvider`, `presetConfig`, `agentDisplayName`, `canShareCodeBrowser`, `supportsLocalInventory`).
- [toolkit.ts](toolkit.ts) — preferência de conexão automática por projeto e consolidação de skills e MCPs da sessão de Desenvolvedor.
- [SessionPanel.tsx](SessionPanel.tsx) e [session.ts](session.ts) — inspeção de modelo, contexto, troca inline via `acp_set_config_option` (sem `mode`), skills e inventário local (**Devin CLI**, **Claude Code**, **Codex**).
- [PermissionActions.tsx](PermissionActions.tsx) — cartões de permissão com expansão sob demanda de comandos longos e JS de `evaluate_script`.
- [FastRefresh.tsx](FastRefresh.tsx) — banner e diálogo de aprovação do Fast Refresh (com reinício direto do servidor gerenciado).
- [DevServerControl.tsx](DevServerControl.tsx), [useDevServer.ts](useDevServer.ts), [devServer.ts](devServer.ts), [MissingImports.tsx](MissingImports.tsx), [runProject.ts](runProject.ts), [useRunProject.ts](useRunProject.ts) e [CommandList.tsx](CommandList.tsx) — controlador único em `App` (logs fora do estado React lidos via `useSyncExternalStore`), reconexão ao Vite externo, comandos formatados por `visibleCommand`, instalação em segundo plano e início automático (`ProjectOpening`) e fluxo **Rodar projeto**. Detalhes de corrida/cancelamento em [concurrency-and-trust.md](../../.agents/skills/dev-server-and-run-project/references/concurrency-and-trust.md).
- [RepositoryFiles.tsx](RepositoryFiles.tsx) — árvore somente leitura com `HighlightedCode.tsx` e atalhos "Pedir ao agente" e "Abrir no editor" ([EditorDialog.tsx](../shell/EditorDialog.tsx)), este só para arquivos do repositório.
- [turn.ts](turn.ts) — estado puro de turnos, extração de artefatos e histórico de prévias por seleção.

## Invariantes críticos

- **Compatibilidade Node strip-types:** [browser.ts](browser.ts), [contextCatalog.ts](contextCatalog.ts), [devServer.ts](devServer.ts), [providers.ts](providers.ts), [runProject.ts](runProject.ts), [session.ts](session.ts) e [turn.ts](turn.ts) são importados por [tests/agent.test.mjs](../../tests/agent.test.mjs), [tests/contextCatalog.test.mjs](../../tests/contextCatalog.test.mjs) e [tests/runProject.test.mjs](../../tests/runProject.test.mjs). Mantenha-os puros (sem JSX, sem `enum`/`namespace`, com `import type` e extensão `.ts` nos imports relativos).
- **Designer e Desenvolvedor isolados:** rascunho, histórico, permissões e sessão ACP nunca se misturam entre `design` e `code`. Abrir ou fechar aba compartilhada encerra apenas a sessão de Desenvolvedor, preservando o histórico visível.
- **Continuar um turno vazio (`AgentPanel.tsx`):** **Continuar** reenvia com o mesmo alvo e `taskKind`, para que uma tarefa de tokens receba de novo os dados e o `tokenBaseline`. O tempo decorrido fica fora de `role="status"`, para não ser anunciado a cada segundo.
- **Cancelamento sem corridas (`useDevServer.ts`, `useRunProject.ts`):** confira `hasLeft()` / `dropped(item)` após todo `await`; só avance após `Stopped` quando `installFinished` vier verdadeiro do backend.
- **Início automático (`quietStep`, `useRunProject.ts`):** uma vez por abertura do projeto, a partir da primeira exibição de `Desenvolvedor`. Nunca aprova, instala, pergunta, avisa, abre a saída ou troca de visão, e não confere o ambiente (`project_environment` executa programas) antes de saber que o script é aprovado. Inicia por `start_dev_server` sem `trust`, nunca por `run_project`, que instala o que falta. O que impede o início vem de `quietStep`, em ordem. Toda ação da pessoa sobre o servidor o encerra (`acts`), e `CodeBrowser` chama `settled(id)` em todos os caminhos.
- **Saída do servidor (`show` em `useDevServer.ts`):** só abre sozinha pelo resultado de um pedido da pessoa (`asked`) ou pela falha de um app em execução. Um Vite encontrado e as outras falhas ficam no cartão do `App`.
- **Recuperação de captura sem efeitos colaterais (`CodeBrowser.tsx`):** retentativas pausam quando oculto e **nunca** repetem cliques, navegação ou recarga.
- **Privacidade e HTML seguro:** nunca use `dangerouslySetInnerHTML` nem renderize credenciais, `env` ou argumentos sensíveis; preserve ocultação/truncamento e o limite de 256 KiB em `PermissionActions.tsx`.

## Validação e skills

Consulte [`browser-visual-review`](../../.agents/skills/browser-visual-review/SKILL.md) e [`dev-server-and-run-project`](../../.agents/skills/dev-server-and-run-project/SKILL.md).

```bash
pnpm test:agent
pnpm build
pnpm test:studio
```
