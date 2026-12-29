# src-tauri/src/editor — Motor de Edição Visual, Histórico e Auto Layout

Motor transacional de edição visual: mantém histórico, layout e round-trip `.fig` consistentes entre Canvas, inspetor, atalhos, templates e MCP.

## Mapa do módulo

- [mod.rs](mod.rs) — transações (`TransactionRequest`/`TransactionResponse`), `execute_with_libraries`, `retain_unchanged` e documento em branco.
- [ops.rs](ops.rs) — `EditorOp` e mutações no grafo de cena.
- [history.rs](history.rs) — `EditorHistoryStore`, `DocumentEditState` (`HistoryEntry`, `HistoryStatus`, `ChangedIds`), coalescing e lotes de IA.
- [library.rs](library.rs) — `execute_in_workspace`, `undo`/`redo` e propagação entre abertos (`.ds.fig` → telas).
- [components.rs](components.rs) — `SYMBOL`, Component Sets, props (`VARIANT`, `BOOLEAN`, `TEXT`, `INSTANCE_SWAP`), instanciação entre arquivos e troca de variante.
- [layout.rs](layout.rs) — `taffy` para Auto Layout Flex e CSS Grid (`mode == "GRID"`, `figma::grid::Grid`).
- [modes.rs](modes.rs) — **Variable Modes** ortogonais, `VariableEnv` e resolução `COLOR`/`FLOAT`/`STRING`.
- [color_formulas.rs](color_formulas.rs) — fórmulas `Alpha`, `Mix` e `Alias` por coleção.
- [compose.rs](compose.rs) e [templates.rs](templates.rs) — `compose_frame_staged` e layouts compartilhados.
- [images.rs](images.rs) — importação/troca de imagens e recuperação por SHA-1.

## Invariantes críticos

- **Entrada.** Prefira `EditorOp` via `execute_in_workspace`. Auxiliares que alteram o grafo da cena devem registrar os IDs alterados ou excluídos em `DocumentEditState`, recalcular layout quando houver efeito geométrico e preservar a resolução entre arquivos. Recuperar apenas bytes de imagem por hash não altera a cena.
- **Reversão atômica (`mod.rs`):** `execute_with_libraries` restaura `pages`, `variables` e `variable_collections` em erro; `retain_unchanged` preserva o compartilhamento estrutural de `Shared`.
- **Ops internos (`ops.rs`):** `ImportFrame`, `RecordConversion`, `ExtendVariableCollection` e `SetCollectionMode.library_id` usam `#[serde(skip)]` (nunca aceitos via IPC/agentes).
- **Undo/Redo e tema (`history.rs`):** restaurar `pages`, `variables`, `variable_collections` e `mutated_node_ids`/`deleted_node_ids`, reaplicar `library_changes`/`variable_changes` recentes e coordenar `theme_step` via `shadcn_theme::reconcile_theme_history`.
- **Propagação unilateral (`library.rs`):** edições no mestre/variável propagam preservando overrides; desfazer no mestre reverte instâncias, desfazer na tela não altera o mestre.
- **DS ativo vs modos (`modes.rs`):** **Design System ativo** define marca, stack, componentes e `referenceTokens`; **Variable Modes** alteram só aparência/contexto (`MAX_ALIAS_DEPTH = 64`).
- **Fórmulas e layout (`color_formulas.rs`, `layout.rs`):** avaliar `Alpha`/`Mix`/`Alias` em lote na mesma coleção (profundidade ≤ 64) antes de atualizar camadas; `taffy` (Flex e Grid) é a fonte única de `(x, y, width, height)` para DOM/SVG, Skia, MCP e `.fig`.
- **Composição e imagens (`compose.rs`, `images.rs`):** `compose_frame_staged` emite `EditorOp` (`MAX_DEPTH = 6`, `MAX_ELEMENTS = 128`); `images.rs` retém bytes substituídos em `doc.images` para Undo/Redo e, com `node_id = None`, recupera ausentes só por SHA-1 (`image_recovery::missing`), nunca por nome ou ordem.

## Validação e skill

Use [`editor-op-change`](../../../.agents/skills/editor-op-change/SKILL.md) ao criar ou alterar operações.

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
