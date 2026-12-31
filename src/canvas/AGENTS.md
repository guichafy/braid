# src/canvas — Motores de Renderização 2D e Exportação

Renderizadores 2D de documentos `.fig` (DOM/SVG e Skia/CanvasKit), exportação de ativos, cache de tiles e índice espacial.

## Mapa do módulo

- [DomSvgRenderer.tsx](DomSvgRenderer.tsx) — DOM/SVG para **Canvas**, miniaturas, `PrototypePlayer`, `PreviewModal` e referência 1× de `visual_review`.
- [SkiaCanvasRenderer.tsx](SkiaCanvasRenderer.tsx) — `canvaskit-wasm` (WebGL) com recuo para Canvas 2D.
- [exporter.ts](exporter.ts) — SVG, PNG, JPEG, `thumbnail.png` do `.fig` e `layerBounds` (importa `drawShape2D`, `drawText2D`, `paintChildren2D` e `traceRoundedPath2D` de `SkiaCanvasRenderer.tsx`; SSR em `tests/figmaClipboard.test.mjs`).
  `exportNodeToSvg` também desenha as telas de [../prototype/htmlExport.ts](../prototype/htmlExport.ts), com `inPage`, que separa os IDs de cada tela e tira os nomes das camadas e o que tem opacidade 0. `onPaint` informa cada gradiente e imagem que uma forma usa: não registre um que ninguém vê. Ele não desenha `effects` nem `cornerRadii`, desenha `GRADIENT_ANGULAR` como linear e `TILE` sem repetir. Ao mudar isso, ajuste `fileWarnings`. Escape todo dado do documento, porque o SVG vai para dentro de um HTML.
- [renderer.ts](renderer.ts) — só tipos TS (`OptimisticRect`, `CanvasRendererBackend`, `CanvasRenderStats`, `CanvasRendererProps`), sem lógica de seleção ou recuo.
- [spatialIndex.ts](spatialIndex.ts) — `SpatialRTree` para hit-test e consultas por caixa.
- [smartGuides.ts](smartGuides.ts) — guias de alinhamento e espaçamento apenas ao mover (`computeMoveSmartGuides`).
- [tiles.ts](tiles.ts) — cache de tiles do Skia (puro compatível com Node `strip-types`, `tests/tiles.test.mjs`; ver [../AGENTS.md](../AGENTS.md)).

## Invariantes críticos

- **Paridade 3 pipelines e acoplamento 2D:** mantenha gradientes, máscaras, blend modes, imagens (`FILL`/`FIT` e `TILE` em DOM/Skia/2D vs `meet`/`slice` em SVG), traços e rotações consistentes entre `DomSvgRenderer`, `SkiaCanvasRenderer` e `exporter.ts` via [../lib/figmaGeometry.ts](../lib/figmaGeometry.ts) (`layerPaths`↔`arc_path` em `src-tauri/src/figma/vectors.rs`, `mirrorTransform`/`localPosition`, `visiblePaints`, `flattenSolids`↔`flat_color`, `splitAtMask`).
- **Texto.** Os renderizadores e a exportação reaproveitam `nativeLayout` (`layout_canvas_text`). Sem resultado nativo, DOM usa quebra por CSS (`pre`/`pre-wrap`), e Skia e exportação usam a quebra em JS de `layoutText`. Limite `maxWidth` de `fillText` a rótulos de prévia de `INSTANCE` folha. [textLayout.ts](../lib/textLayout.ts)
- **Tiles, R-tree e WASM/GPU (`SkiaCanvasRenderer.tsx`):** `TileCache` só ativa com `orderedNodes.length >= 256 && !optimisticRect && !editingTextNodeId` (recua em `tileAllocationFailed`), `SpatialRTree` indexa `paintBounds` expandidos (rotações/traços/sombras/desfoques) e todo recurso WASM/GPU (`Surface`, `SkiaImage`, `Paint`, `Shader`, `Path`, `MaskFilter`, `PathEffect`, tiles) exige `.delete()`/`.dispose()`.
- **Máscaras e referência 1×.** No Skia, `destination-out` remove o texto coberto por formas. Máscaras afetam apenas as camadas acima no mesmo contêiner (`splitAtMask`, que já entrega a de contorno, `maskType: "OUTLINE"`, opaca). Em `LUMINANCE`, cada renderizador converte o brilho: `mask-mode` no DOM, `mask-type` no SVG, `MakeLuma` no Skia e `brightnessToAlpha` no Canvas 2D. O exportador Rust não aplica máscaras. Máscaras SVG no DOM usam `embedImages` (`data:`) e `pointerEvents: "none"`. `DomSvgRenderer` usa as caixas do backend (`taffy`/`.fig`) independentemente de `src/index.css`.

## Validação e skills

Consulte [`browser-visual-review`](../../.agents/skills/browser-visual-review/SKILL.md) e [`editor-op-change`](../../.agents/skills/editor-op-change/SKILL.md) (specs `rendering`, `masks`, `tiles`, `grid-renderers`, `html-export`).

Siga a [validação local](../../AGENTS.md#validação) com `pnpm test:affected`.
