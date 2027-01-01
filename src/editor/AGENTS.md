# src/editor — Viewport do Canvas, Camadas e Inspetor

Manipulação direta na área **Designer**: **Canvas** infinito, árvore de camadas, inspetor de propriedades, auditorias e imagens.

## Mapa do módulo

- **Viewport e barras:** [CanvasViewport.tsx](CanvasViewport.tsx) (ferramentas de seleção, navegação, redlines, zoom, formas/texto, réguas, cobertura DS e despacho de `EditorOp`; em **Protótipo**, monta [CanvasLinks.tsx](../prototype/CanvasLinks.tsx)), [CanvasToolbar.tsx](CanvasToolbar.tsx) (4 páginas — **Canvas**, **Protótipo**, **Tokens** e **Vínculos**/`links`, atalho `7` — mais **Design System ativo**, `MissingFontsButton`, **IR & Audit** e alternância **Design**/**Interações**) e [CollectionModesMenu.tsx](CollectionModesMenu.tsx) (**Variable Modes** multi-coleção).
- **Inspetor e propriedades:** [InspectorPanel.tsx](InspectorPanel.tsx) (alterna `DesignEditorPanel` e `PrototypePanel` por `canvasPage === "prototype"` em `App.tsx`, hospeda `useLayoutEdits()` e exibe **Marcar baseline** e **Implementar no código**), [useLayoutEdits.ts](useLayoutEdits.ts), [DesignEditorPanel.tsx](DesignEditorPanel.tsx) (geometria, preenchimentos, Auto Layout e `GRID` com `GridEditor`/`GridCell` via `useLayoutEdits`, modos e **Tema shadcn**), [GridEditor.tsx](GridEditor.tsx), [InstancePropsEditor.tsx](InstancePropsEditor.tsx) (`VARIANT`, `BOOLEAN`, `TEXT`, `INSTANCE_SWAP` via `listSwapOptions`, **Converter em Component Set** e **Desvincular instância**), [CodeConnectCard.tsx](CodeConnectCard.tsx), [DesignChanges.tsx](DesignChanges.tsx), [ImagePicker.tsx](ImagePicker.tsx) e [FigmaMiniPreview.tsx](FigmaMiniPreview.tsx) (só prévia reduzida; busca fica em `findFigmaNodeForPreview` de [../lib/figmaGeometry.ts](../lib/figmaGeometry.ts); usada só por [../design-system/CodeConnectView.tsx](../design-system/CodeConnectView.tsx)).
- **Barra lateral e auditorias:** [LayerTree.tsx](LayerTree.tsx) (**Chat** | **Layers** | **Assets** e `Biblioteca.ds.fig`), [LayersPanel.tsx](LayersPanel.tsx) ([../lib/layerTree.ts](../lib/layerTree.ts)), [SidebarDivider.tsx](SidebarDivider.tsx), [FrameAuditDialog.tsx](FrameAuditDialog.tsx), [FrameChecks.tsx](FrameChecks.tsx), [MissingFontsDialog.tsx](MissingFontsDialog.tsx) (exporta `MissingFontsButton`; `App.tsx` chama `api.layoutCanvasText` → [../lib/textLayout.ts](../lib/textLayout.ts)/[../lib/fonts.ts](../lib/fonts.ts) e `api.setMissingFonts`) e [MissingImagesNotice.tsx](MissingImagesNotice.tsx).

## Invariantes críticos

- **Edições via `EditorOp`:** nunca mute `ParsedFigDocument` localmente; despache `EditorOp` em [../lib/tauri.ts](../lib/tauri.ts) e aplique o `WorkspaceSnapshot` do Rust.
- **Estado persistente:** mantenha `useLayoutEdits()` em `InspectorPanel.tsx` (patches sobrevivem à troca de camada; envie só campos mudados via `send` e leia via `shown`) e `useLayerExpansion()` em `LayerTree.tsx`, montando `{chat}` **após** `LayersPanel`/Assets (`<select>` ocultos nunca precedem linhas visíveis; `chatOnly` oculta abas em **Tokens**).
- **Instâncias (`CanvasViewport.tsx`):** `hitTestContainerAt` recusa contêineres dentro de `INSTANCE` (espelha `check_instance_structure`); excluir oculta a camada e mudanças estruturais exigem **Desvincular instância**.
- **Imagens (`ImagePicker.tsx`):** valide com `Image.decode()` e envie os bytes originais em base64 sem recodificar em `<canvas>` (preserva hashes do Figma).
- **Sobreposição DS e `1100×700`:** cobertura **Code Connect** inicia oculta (`Shift+O` ou olho; indicador abre **IR & Audit** sem alterá-la). `CollectionModesMenu` agrupa coleções para manter **Exportar** e **Salvar .fig** visíveis em `1100×700`. Extraia cálculos de `CanvasViewport.tsx` para `src/lib/` + `tests/`.

## Validação e skill

Consulte [`editor-op-change`](../../.agents/skills/editor-op-change/SKILL.md).

Siga a [validação local](../../AGENTS.md#validação) com `pnpm test:affected`.
