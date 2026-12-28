# src/agent — Chat ACP, Navegador de Desenvolvedor e Servidor Local

Colaboração com agentes ACP nas áreas **Designer** e **Desenvolvedor**, navegador compartilhado do app, comparação visual e controle do servidor local.

## Mapa do módulo

- **Chat, ACP e fila:** [useAgent.ts](useAgent.ts) (sessões `design`/`code`, turno único, histórico e retomada), [AgentPanel.tsx](AgentPanel.tsx), [ContextPicker.tsx](ContextPicker.tsx), [contextCatalog.ts](contextCatalog.ts), [AgentMarkdown.tsx](AgentMarkdown.tsx), [HighlightedCode.tsx](HighlightedCode.tsx), [ChatHistoryView.tsx](ChatHistoryView.tsx), [SessionPanel.tsx](SessionPanel.tsx), [session.ts](session.ts), [providers.ts](providers.ts) (espelho de `src-tauri/src/acp/providers.rs`), [CodexSignIn.tsx](CodexSignIn.tsx), [DevinRepositoryNotice.tsx](DevinRepositoryNotice.tsx), [ToolkitNotice.tsx](ToolkitNotice.tsx), [PermissionActions.tsx](PermissionActions.tsx) (renderiza `full_command`/`full_function` já sanitizados/truncados em `src-tauri/src/acp/client.rs`), [turn.ts](turn.ts), [useScreenQueue.ts](useScreenQueue.ts) e [ScreenQueueBar.tsx](ScreenQueueBar.tsx) ([../lib/designStart.ts](../lib/designStart.ts)).
- **Área Desenvolvedor, arquivos e histórico:** [CodeWorkspace.tsx](CodeWorkspace.tsx) (**App**, **Componentes**, **Arquivos** via [../shell/DeveloperNav.tsx](../shell/DeveloperNav.tsx) e instância única de Code Connect), [CodeSidebar.tsx](CodeSidebar.tsx) (barra lateral redimensionável, mínimo `350 px`), [RepositoryFiles.tsx](RepositoryFiles.tsx) (árvore somente leitura + [../shell/EditorDialog.tsx](../shell/EditorDialog.tsx)) e [CodeHistory.tsx](CodeHistory.tsx) (checkpoints de worktree).
- **Navegador, prévias e Fast Refresh:** [CodeBrowser.tsx](CodeBrowser.tsx), [browser.ts](browser.ts), [ScreenPicker.tsx](ScreenPicker.tsx), [BrowserDiagnostics.tsx](BrowserDiagnostics.tsx), [ViewportGrid.tsx](ViewportGrid.tsx), [PreviewModal.tsx](PreviewModal.tsx), [visualReview.tsx](visualReview.tsx) e [FastRefresh.tsx](FastRefresh.tsx).
- **Servidor local e Rodar projeto:** [DevServerControl.tsx](DevServerControl.tsx), [useDevServer.ts](useDevServer.ts) (logs via `useSyncExternalStore`), [devServer.ts](devServer.ts), [MissingImports.tsx](MissingImports.tsx), [runProject.ts](runProject.ts), [useRunProject.ts](useRunProject.ts) e [CommandList.tsx](CommandList.tsx).

## Invariantes críticos

- **Node `strip-types`:** `browser.ts`, `contextCatalog.ts`, `devServer.ts`, `providers.ts`, `runProject.ts`, `session.ts` e `turn.ts` são importados diretamente pelo Node (ver regras em [../AGENTS.md](../AGENTS.md)).
- **Sessões e barra lateral:** `design` e `code` nunca misturam rascunho, histórico, permissões ou sessão ACP; alternar aba compartilhada encerra só a sessão de **Desenvolvedor**, preservando o histórico visível. Recolher `CodeSidebar` preserva rascunho, rolagem e streaming; `App` a reabre no mesmo render com pré-preenchimento ou permissão.
- **Turnos e fila:** em `AgentPanel`, **Continuar** reenvia `target` e `taskKind` originais (mantendo `tokenBaseline`) e o cronômetro fica fora de `role="status"`. `useScreenQueue` só avança com `stopReason === "end_turn"`.
- **Entrar no Codex:** `CodexSignIn` divide uma só espera entre as áreas e a cancela ao desmontar o cartão que a iniciou. Por isso, em `AgentPanel`, ele fica fora das páginas do chat. Depois do login, reconecte sem reenviar o pedido.
- **Aceite do Devin:** `DevinRepositoryNotice` mostra só quantidades e caminhos, e aprova o hash da lista exibida. Quando o app não guarda o aceite, leve o hash apenas à conexão seguinte (`connectAfterDevin`), sem reenviá-lo nem reenviar o pedido: se ela falhar, o cartão volta.
- **Plugins:** a barra de mudanças da aba **Plugins** usa o `reconnect` deste módulo, que abre uma sessão nova. No chat ficam **Entrar no Codex** e o aceite do Devin. `ToolkitNotice` é um atalho para **Usar o padrão do shadcn/ui**: use as regras de `../lib/agentSetup.ts` e de `useAgentSetup`, cite tudo o que será ligado antes do clique e dê lugar aos outros dois cartões. Só aparece em **Desenvolvedor**, e nunca com `refusesItems`. A oferta exige `detectedShadcn`, porque o perfil shadcn também é o de um projeto sem perfil salvo. O que `coveredBy` encontra em outro arquivo incluído não conta como fora da sessão. A reconexão pedida fica em `useAgent` (`requestReconnection`): espera o que estiver em andamento, continua em outro perfil e é esquecida em outro projeto ou agente. Só cite as ferramentas do Braid se `mcpAttached` ou, antes de conectar, a chave de `useBraidSwitch` permitir.
- **Início silencioso e saída:** `useRunProject` (`quietStep`) tenta iniciar uma vez por `ProjectOpening` sem aprovar, instalar, perguntar, avisar, abrir saída ou trocar área; `CodeBrowser` chama `runner.settled(id)` em `.finally()`. Em `useDevServer`, o painel de saída só abre sozinho para ação pedida pela pessoa (`asked`) ou falha de app em execução.
- **Navegador, foco e polling.** Em `CodeBrowser`, reserve a leitura do módulo em execução para a seleção confirmada (`chosen = true`). `ScreenPicker` aplica foco programático ao menu no WKWebView. O polling de `CodeBrowser`, `ViewportGrid` e `useDevServer` pausa quando o documento está oculto ou há um diálogo aberto. [Origem dos elementos React](../../.agents/skills/browser-visual-review/references/inspect-origin.md)
- **Checkpoints:** restaurar em `CodeHistory` dispara `braid:code-restored` para `CodeWorkspace` atualizar `RepositoryFiles` e rotas de `CodeBrowser`.
- **HTML seguro e privacidade:** zero `dangerouslySetInnerHTML` (verificado por Semgrep); `agentFences` oculta propostas de tokens e blocos abertos no streaming. `PreviewModal` (`staticPreview`) limpa scripts, tags ativas e eventos via `<template>` inerte em `<iframe sandbox="" srcDoc>` com CSP `default-src 'none'`. `RepositoryFiles` exibe `EditorButton` só para `sourceKind === "repository"`.
- **Tipografia do chat.** Em `AgentMarkdown`, use `.typeset.typeset-chat` para a prosa e isole os blocos de código com `.not-typeset`. Evite `:last-child` e `:has()` nas regras de tipografia para que a chegada de novos blocos durante o streaming preserve o espaçamento dos anteriores. [typeset.css](../typeset.css)
- **Checklists de protocolo:** delegue retentativa de captura/inspeção, concorrência (`hasLeft()`/`installFinished` em [concurrency-and-trust.md](../../.agents/skills/dev-server-and-run-project/references/concurrency-and-trust.md)) e contratos ACP/MCP às skills abaixo.

## Validação e skills

Consulte [`mcp-server-and-acp-change`](../../.agents/skills/mcp-server-and-acp-change/SKILL.md), [`browser-visual-review`](../../.agents/skills/browser-visual-review/SKILL.md) e [`dev-server-and-run-project`](../../.agents/skills/dev-server-and-run-project/SKILL.md). `pnpm test:agent` é opcional para laço rápido (não cobre `contextCatalog`, `runProject`, `designStart` nem `agentMarkdown`).

```bash
pnpm test
pnpm build
pnpm test:studio
```
