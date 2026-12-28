# src/design-system — Code Connect, Perfis DS, Componentes e Tokens

Configuração de perfis de Design System em 3 camadas, vínculos **Code Connect**, registries **shadcn/ui**, temas e Design Tokens.

## Mapa do módulo

- **Code Connect e estilos:** [CodeConnectView.tsx](CodeConnectView.tsx), [useConnectPreview.tsx](useConnectPreview.tsx), [GroundingReport.tsx](GroundingReport.tsx), [ConnectColor.tsx](ConnectColor.tsx), [MetricComparison.tsx](MetricComparison.tsx), [ComponentStyleFix.tsx](ComponentStyleFix.tsx), [StyleBatchReview.tsx](StyleBatchReview.tsx), [LinkedStylesReport.tsx](LinkedStylesReport.tsx) ([../lib/linkedStyles.ts](../lib/linkedStyles.ts)) e [PreviewContextForm.tsx](PreviewContextForm.tsx) ([../lib/previewContext.ts](../lib/previewContext.ts)).
- **Catálogo, Workbench e perfis:** [ComponentCatalogView.tsx](ComponentCatalogView.tsx) (**Desenvolvedor → Componentes**), [ComponentExplorer.tsx](ComponentExplorer.tsx), [ComponentTemplates.tsx](ComponentTemplates.tsx), [LiveComponentPreview.tsx](LiveComponentPreview.tsx), [useWorkbenchPreview.tsx](useWorkbenchPreview.tsx), [DesignSystemPreview.tsx](DesignSystemPreview.tsx) e [DesignSystemsDialog.tsx](DesignSystemsDialog.tsx). Ver [src-tauri/src/storybook/AGENTS.md](../../src-tauri/src/storybook/AGENTS.md) e [docs/guia-de-uso.md](../../docs/guia-de-uso.md#componentes-react-do-projeto).
- **No projeto.** [LibraryGallery.tsx](LibraryGallery.tsx) filtra as raízes e monta miniaturas visíveis. [LibraryManage.tsx](LibraryManage.tsx) salva escolhas por repositório e perfil. [LibraryDetail.tsx](LibraryDetail.tsx) usa a mesma árvore para o JSX e a montagem em [LibraryPreview.tsx](LibraryPreview.tsx). Preserve filtros, foco e rolagem ao voltar.
- **Disponíveis.** [useLibraryIndex.ts](useLibraryIndex.ts) atualiza o índice por clique ou após o cadastro explícito de uma origem. [RegistryExample.tsx](RegistryExample.tsx) usa as capturas incluídas na [galeria](registry-examples/) ou geradas localmente por identificador completo e tema. A leitura da imagem é offline. Para capturas com JavaScript, identifique os itens que podem executar o próprio código, confirme o lote de cada registry separadamente e descarte a solicitação ao trocar de contexto. [RegistryPreview.tsx](RegistryPreview.tsx) controla a sessão interativa opcional por revisão. Oculte a superfície sob diálogos e encerre a sessão antes de revisar a instalação em [RegistryInstallReview.tsx](RegistryInstallReview.tsx), compartilhado com **Registries**.
- **Registries shadcn e toolkit:** [ShadcnRegistries.tsx](ShadcnRegistries.tsx), [RegistryCatalog.tsx](RegistryCatalog.tsx), [RegistryDirectory.tsx](RegistryDirectory.tsx), [RegistryProject.tsx](RegistryProject.tsx), [registryUi.tsx](registryUi.tsx), [AgentToolkit.tsx](AgentToolkit.tsx) e [ToolkitMarketplace.tsx](ToolkitMarketplace.tsx).
- **Tema shadcn:** [ShadcnThemeDialog.tsx](ShadcnThemeDialog.tsx), [useThemeDraft.ts](useThemeDraft.ts) ([../lib/themeDraft.ts](../lib/themeDraft.ts), [../lib/shadcnTheme.ts](../lib/shadcnTheme.ts)), [ThemeGallery.tsx](ThemeGallery.tsx), [ThemeAdvanced.tsx](ThemeAdvanced.tsx), [ThemeStudio.tsx](ThemeStudio.tsx), [SavedThemes.tsx](SavedThemes.tsx), [ThemeReview.tsx](ThemeReview.tsx), [ThemeImport.tsx](ThemeImport.tsx), [ThemeCanvasPreview.tsx](ThemeCanvasPreview.tsx) e [ThemeReactPreview.tsx](ThemeReactPreview.tsx).
- **Tokens:** [TokensView.tsx](TokensView.tsx) (**Designer → Tokens**, variáveis/modos, exportação **shadcn / tweakcn**, Tailwind v4, CSS e DTCG, drift e fluxos ACP em **Designer** ou **Desenvolvedor**), [TokenSuggestions.tsx](TokenSuggestions.tsx) e [FormulaEditor.tsx](FormulaEditor.tsx).

## Invariantes críticos

- **Instância única de Code Connect.** `connectView` fixa a instância em **Designer → Vínculos** ou **Desenvolvedor → Componentes → No projeto**. Após a primeira visita, mantenha-a montada mesmo quando oculta, por repositório e perfil. Monte `ComponentExplorer` apenas quando visível. `discardEdits()` confirma o descarte iniciado pelo explorador, e `onUnsavedEntry` mantém em `App` tanto o vínculo editado quanto a camada que aguarda a seleção de componente.
- **Catálogo, transparência e área de chat:** `catalogSections` mantém a ordem fixa (**No projeto**, **Registries**, **Composições**, **Skills e MCPs**). Em **No projeto**, monte o export real ou explique a indisponibilidade. Nunca mostre a página do app como substituta. Reserve a simulação de `DesignSystemPreview.tsx` para **Composições**. Mantenha itens exclusivos do perfil em **Vínculos**. Pedidos que mudam código vão ao chat de **Desenvolvedor**, nunca ao chat de **Designer**.
- **Estilos e variantes:** separe medidas e cores observadas na instância React dos tokens do repositório (`observed-<slug>`). Compare uma variante por vez ([../lib/codeConnectVariants.ts](../lib/codeConnectVariants.ts)), priorizando a instância do app antes de **Isolado via Vite**.
- **Workbench estável (`LiveComponentPreview.tsx`):** mantenha `appUrl` ancorado na raiz do app em execução (sem recarregar ao trocar o componente inspecionado) e autentique `postMessage` com o token de sessão.
- **Tema shadcn seguro:** `ShadcnThemeDialog` congela `scope`/`docId`/`frameId` na montagem (`useState`); comparação e modo observado ficam fora das propostas ao Rust. `ThemeReactPreview` valida variáveis CSS permitidas, cores hex, raio, 5 fontes fixas e sombras antes de enviar ao iframe descartável, e fechar preserva o servidor do Workbench.
- **Tokens.** Sem seleção explícita, `TokensView` começa em `used` quando há tokens em uso e em `all` nos demais casos, com fallback para `observed`. Todos os tokens continuam acessíveis. `getDesignTokens(everything)` controla o escopo da exportação.
- **Snippets, registries e rede:** centralize snippets em [../lib/componentSnippet.ts](../lib/componentSnippet.ts) e siga cadastrar ≠ instalar, registries em texto puro e rede só sob clique na skill abaixo.

## Validação e skill

Consulte [`design-system-and-shadcn-toolkit`](../../.agents/skills/design-system-and-shadcn-toolkit/SKILL.md) ao alterar perfis DS, Code Connect, registries, temas ou toolkit.

```bash
pnpm test
pnpm build
pnpm test:studio
```
