# src — Frontend React, Shell e Utilitários

Regras transversais da UI (React 19, TypeScript, Tailwind CSS v4). Leia o `AGENTS.md` do domínio antes de editar.

## Mapa da camada

- **Raiz:** [App.tsx](App.tsx) (estado global e áreas **Designer**/**Tarefas**), [main.tsx](main.tsx) e [index.css](index.css) (tokens do estúdio, `:root[data-theme="dark"]`, `@source not "../src-tauri/templates"`).
- **Domínios:** [agent/](agent/AGENTS.md), [canvas/](canvas/AGENTS.md), [editor/](editor/AGENTS.md), [prototype/](prototype/AGENTS.md), [design-system/](design-system/AGENTS.md), [projects/](projects/AGENTS.md).
- **`src/shell/`:** navegação (`TopBar.tsx`, `DeveloperNav.tsx`, `RunProject.tsx`, `ThemeSwitch.tsx`, `CommandPalette.tsx`, `useLanding.ts`); configurações e diagnósticos (`SettingsDialog.tsx`, com a seção `ToolkitDefaults.tsx`, `AgentDiagnostic.tsx`, `McpActivity.tsx`, `ClipboardDialog.tsx`, `EditorDialog.tsx`); confirmações (`QuestionDialog.tsx`, `<dialog>` reutilizável de `ReplaceFile.tsx` e `SwitchProfile.tsx`).
- **`src/lib/`:** ponte IPC ([tauri.ts](lib/tauri.ts)) e utilitários puros testados em Node — projetos/navegação (`commands.ts`, `views.ts`, `projects.ts`, `tasks.ts`, `workspaceSync.ts`, `codeEditor.ts`), geometria/protótipo (`figmaGeometry.ts`, `layerTree.ts`, `prototypeState.ts`), Design System/Code Connect (`designSystems.ts`, `codeConnectVariants.ts`, `componentSnippet.ts` e helpers de tema, tokens, texto e prévia).
- **Tipos:** [types/index.ts](types/index.ts) espelha contratos Rust (tipos locais ficam no domínio).

## Contratos transversais

- **IPC centralizado (verificado por Semgrep):** chame `invoke`, `listen` e `@tauri-apps/api/window` só em `lib/tauri.ts`, em paridade com `src-tauri/src/lib.rs` e [tests/studio/tauri.mjs](../tests/studio/tauri.mjs). Exceções não-IPC: `@tauri-apps/api/app` (`ThemeSwitch.tsx`) e `@tauri-apps/plugin-dialog` (`ProjectHome.tsx`).
- **Node `--experimental-strip-types`.** `src/lib/*.ts`, módulos puros de `src/agent/` e `src/canvas/tiles.ts` rodam direto no Node (`pnpm test`). Use `import type` e extensão `.ts` em imports relativos de valores. Evite `enum`, `namespace` e JSX nesses módulos.
- **Tema vs `.fig`:** cores da casca vêm de `index.css` (`:root[data-theme="dark"]`); tintas/tokens `.fig` são independentes. Preserve `@source not "../src-tauri/templates"` para o Tailwind do estúdio não escanear templates.
- **Tipografia de prosa.** Mantenha as regras compartilhadas em `@layer components` e o espaçamento vertical unidirecional via `margin-block-start`. Preserve os escapes `.not-typeset` e `[data-not-typeset]`. [typeset.css](typeset.css)
- **Documentos não salvos e disco.** Consulte `unsavedDocuments` (`lib/projects.ts`) e confirme antes de descartar mudanças. Trate conflitos ao salvar `.fig` via `ReplaceFile.tsx`.
- Preserve as chaves `braid.*` de `localStorage` sem pedido explícito de alteração.
- **Áreas e aterrissagem:** só `showView` e `enterProject` (`App.tsx`) mudam área; só `showView` persiste (`views.ts`). Sem histórico, `useLanding.ts` leva app web sem telas a **Tarefas → App** uma vez por abertura — só sem escolha prévia da pessoa, sem campo focado e sem `<dialog>` aberto.
- **Pasta aberta e projeto:** com uma [tarefa](../docs/tarefas.md) aberta, `targetRepoPath` é a cópia, que some no fim. O que este computador lembra (recentes, última tela, script, compartilhamento do navegador, prévias) usa `projectPathOf` ou `fileInProject` (`lib/tasks.ts`). Só a preferência por um Vite externo segue a pasta aberta. O que ainda carrega ao trocar de pasta compara `projectScope` antes de aplicar a resposta.
- **Design System ativo:** toda troca passa por `handleSelectDesignSystem` + `useProfileSwitch` (`SwitchProfile.tsx`), retorna `{ switched, warning }` e aborta em recusa; criar perfil ou excluir o ativo pula o diálogo e reporta via `lacks`.
- **Atalhos globais:** `CommandPalette.tsx` escuta `keydown` em captura e ignora `dialog[open]`, `[aria-modal="true"]` ou `header button[aria-expanded="true"]`; `⌘1–7` seguem ativos em campos.
- **Diálogos de altura automática:** o corpo que rola usa `min-h-0 flex-auto`, nunca `flex-1`, que o WebKit do macOS 26 recolhe.
- **Configurações:** as seções ficam montadas com `hidden`, para manter o que foi digitado em **Agente**, e o diálogo tem altura fixa, para o grupo não sair do lugar. **Design Systems** salva na hora, sem o rodapé. Nenhum evento conta que um padrão mudou: `defaultsChanged` (`App.tsx`) aumenta a revisão que **Plugins** e o chat recebem, e a recusa que a pessoa não viu vira aviso quando o diálogo fecha. O rascunho de **Agente** só recomeça se o conteúdo salvo mudar, e não a cada `workspace:updated`.
- **Editor externo:** `EditorDialog.tsx` e `codeEditor.ts` nunca expõem caminhos de disco nem erros brutos do SO.

## Validação e skills

Ative [tauri-ipc-command](../.agents/skills/tauri-ipc-command/SKILL.md) (IPC) e [studio-ui-visual-qa](../.agents/skills/studio-ui-visual-qa/SKILL.md) (QA visual no navegador quando pedido).

Siga a [validação local](../AGENTS.md#validação) com `pnpm test:affected`.
