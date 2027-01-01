# src-tauri/src/figma — Parser, Codec Kiwi, Round-Trip e Exportação .fig

Domínio 100% offline para decodificar, inspecionar, renderizar, exportar e gravar `.fig` e clipboard do Figma.

## Mapa do módulo

- [mod.rs](mod.rs) — entrada e exportação dos submódulos `.fig`.
- [kiwi.rs](kiwi.rs) — codec binário dinâmico Kiwi (varint, ZigZag, float32 rotacionado, `fig-kiwi`).
- [parser.rs](parser.rs) — leitura de `.fig`/clipboard, descompressão Zstd/DEFLATE/Zlib (`decompress_chunk`), `RawFigArchive` e resolução cruzada.
- [shared.rs](shared.rs) — ponteiros `Shared` (cópia na escrita) para páginas, camadas e IDs.
- [roundtrip/mod.rs](roundtrip/mod.rs) e [roundtrip/variants/mod.rs](roundtrip/variants/mod.rs) — gravação lossless `.fig` (`figma_schema_v101.bin`), clipboard, instâncias aninhadas e `overrideKey`.
- [compat.rs](compat.rs) — SHA-1, PNG puro, `meta.json` e normalização de `NodeChange`.
- [prototype/mod.rs](prototype/mod.rs) — `prototypeInteractions`, ligação única dos campos antigos (`LEGACY_*`), `flowStartingPoints`, apresentação da página (`read_presentation`: dispositivo, fundo e tela inicial) e `screens` navegáveis (`FRAME`/`SYMBOL`/`INSTANCE`, inclusive em `SECTION`).
- [prototype/context.rs](prototype/context.rs) — descrição única do protótipo para o pedido e o MCP de **Tarefas**: `describe` no alcance da pessoa (`Reach`), `Prototype::fit` e a permissão do turno (`Grant`, `Gate`). `starts` segue `startsOf` de `src/lib/prototype.ts`: mude os dois juntos. Sem `source`, campos crus do Kiwi ou endereços.
- [vectors.rs](vectors.rs) e [grid.rs](grid.rs) — `commandsBlob`/`vectorNetworkBlob` e trilhas/células de Grid.
- [fonts.rs](fonts.rs) e [text_layout.rs](text_layout.rs) — `Fonts` (`fontdb` + `Inter.ttf`), `layout_canvas_text` e `derivedTextData`.
- [image_recovery.rs](image_recovery.rs) — recuperação de imagens ausentes de `.fig` locais.
- [ir.rs](ir.rs) e [ir_outline.rs](ir_outline.rs) — IR semântica, cobertura DS/`component_props` e resumo abaixo de `PROMPT_LIMIT`.
- [css.rs](css.rs) e [tokens.rs](tokens.rs) — validação CSS (`is_name`, `css_value`, `is_length`, `is_value`), tokens em 3 níveis e exportação DTCG/CSS/Tailwind v4/`shadcn_css`.
- [screens.rs](screens.rs) — filtro de telas do produto (sem capas/docs) para `tokens_in_use`, distinto de `prototype/mod.rs::screens`.
- [exporter.rs](exporter.rs) e [exporter/paints.rs](exporter/paints.rs) — SVG puro em Rust (`render_node_to_svg_rust`/`render_with_images`, MCP `render_frame_svg` e `cli.rs`), preenchimentos e gravação de PNG/SVG/PDF/HTML.
- [query.rs](query.rs), [compact.rs](compact.rs), [lint.rs](lint.rs) e [cli.rs](cli.rs) — consultas paginadas, dicionários/`design_jsx`, lint e CLI sem janela (`resvg`).
- [sample.rs](sample.rs) e [showcase.rs](showcase.rs) — geradores sintéticos (`figma_schema_v101.bin`).
- [shadcn_kit/mod.rs](shadcn_kit/mod.rs) — `Biblioteca.ds.fig` offline ([shadcn_kit/variables.rs](shadcn_kit/variables.rs), [shadcn_kit/icons.rs](shadcn_kit/icons.rs), [shadcn_kit/components.rs](shadcn_kit/components.rs), [shadcn_kit/templates.rs](shadcn_kit/templates.rs)).

## Invariantes críticos

- Mantenha parsing, edição e exportação `.fig` totalmente offline, sem HTTP ou dependência da API do Figma.
- **Limites de carga.** Preserve os tetos descompactados de 1 GiB no total das entradas ZIP, 16 MiB para o schema e 512 MiB para o bloco da mensagem. A estimativa em memória da mensagem decodificada tem teto de 2 GiB. Recuse dados que não descompactam e valores Kiwi que consomem zero bytes.
- **Round-trip e escrita atômica.** Preserve `KiwiSchema`, o topo do `Message`, `NodeChange` intocados e `images/*`. Reuse `thumbnail.png` original quando nenhuma nova miniatura for fornecida. Grave via `crate::fs_atomic::write_atomic`.
- **Instâncias determinísticas (`roundtrip/variants/mod.rs`, `parser.rs`):** `INSTANCE` sem filhos no Kiwi; `expand_instances` expande páginas antes da biblioteca interna sob tetos separados e soma omitidas em `closed_instances`; iterar em `ordered`, nunca em `HashMap`.
- **Protótipos.** Preserve a interação Kiwi em `source` e use-a como base da gravação. Atualize apenas os campos editáveis das ações de `EDITABLE`. `key_codes` é só leitura e vem de `event.keyTrigger` em `source`. Nunca promova ligações herdadas a override automático. Os campos antigos (`transitionNodeID` etc.) só valem sem `prototypeInteractions`. A ligação lida deles não tem ID e continua neles até ser editada. Ao gravar a lista nova, remova-os (`write_legacy`) da camada e dos overrides, e leve as ligações das instâncias aos overrides que completam uma ligação que o componente editado trocou ou perdeu (`update_links`), sem mudar mais nada nas que ninguém editou. Sem `prototypeInteractions` no schema, grave só o que `fits` aprovar nos campos antigos e deixe o resto como estava, com o aviso de `leaves_links_out` ao salvar. `update` relê cada ligação nova ou alterada a partir da interação que será gravada, por isso `source` sempre corresponde aos outros campos, e o painel pode editar opções nela. A pessoa edita `scrollDirection`, `scrollBehavior` e `overlay*` (`check_settings` valida). Listas de ações, variáveis e condições (`STATEFUL`) são editadas em `source` pelo painel: `check_actions` confere tipos, destinos e limites só das ações novas ou alteradas, em qualquer ramo, e deixa passar o que já estava no arquivo, mesmo só uma condição ou um campo. Em um override, `left_to_component` decide o que ainda vem do componente: um campo nunca mistura os dois, e uma ação de outro tipo ou destino não herda nada. `turn_off_the_rest` grava o valor padrão do que só o componente tem. `savable` mantém as ligações salvas quando o schema não tem lugar para as novas. No clipboard, `keep_copied_destinations` retira a interação inteira se um ramo sai da seleção, e `keep_used_variables` deixa só as variáveis e coleções que as ligações copiadas citam (`references`), nunca pelo ID de outra coisa. `write_settings` grava só o que difere do componente ou do arquivo e cabe no schema. O restante gera o aviso de `leaves_options_out`.
- **O que o Figma exige na gravação (#189):** `RECTANGLE` e `ELLIPSE` criados ou redimensionados levam `fillGeometry` (`vectors.rs`), sem o qual a apresentação não conta a camada na rolagem. Um conjunto leva `componentPropDefs`, `stateGroupPropertyValueOrders` e `variantPropSpecs`, com o ID de cada propriedade calculado do SHA-1 do nome. Um vínculo só vale em `parameterConsumptionMap`, com `resolvedDataType`. `place_blobs` roda depois de `update_saved_instances`: as camadas de instância saem do arquivo, e os desenhos delas não podem ficar.
- **IDs de variáveis para o reprodutor (`parser.rs`):** o Figma guarda o vínculo de uma variante só em `parameterConsumptionMap`, por isso a leitura junta os dois mapas. `boundVariables` e `aliasTarget` trazem nomes, que se repetem entre coleções. `variableBindings` (por campo, com `VARIANT_PROPERTIES`/`OVERRIDDEN_SYMBOL_ID` brutos, sem as propriedades de valor fixo) e `aliasIds` (por modo) trazem os IDs. Os dois são só de leitura e nunca vão para o `.fig`.
- **Modo padrão:** o `.fig` não tem campo para ele. Vale o primeiro modo da coleção, e `patch_variable_set_node_change` grava o padrão em primeiro.
- **Estilos compartilhados, espelhamento e aliases (`parser.rs`, `roundtrip/mod.rs`):** `styleIdForText` → `shared_style` e `styleIdForFill`/`styleIdForStrokeFill` (e legados `inherit*StyleID*`) → `fill_style`/`stroke_style` (resolvidos na leitura, desvinculados só ao editar a propriedade correspondente e com sentinela `u32::MAX` em instâncias); usar `Placement::read`/`Placement::matrix` para `mirror`; `preserve_mode_alias` preserva aliases de medidas no documento e de cores entre coleções locais multi-modo.
- **Texto editável (`text_layout.rs`, `fonts.rs`):** preservar `derivedTextData` se texto/métricas não mudarem e recalcular via `fonts::Fonts` (igual a `layout_canvas_text`); nunca tratar nomes de fonte como caminhos.
- **CSS, Tailwind e Design-JSX (`css.rs`, `tokens.rs`, `compact.rs`):** emitir sem aspas só o que `css::is_value` aprovar; em `url()`, liberar só externo/`data:`/`#fragmento`; `tokens.rs` põe `--breakpoint-*`/`--container-*` em `@theme` só se `css::is_length` (demais em `:root`); `design_jsx` emite só literais JSON.
- **Telas (`screens.rs`):** manter faixas sincronizadas com `src/lib/startScreen.ts`.
- **CLI, SVG e imagens (`cli.rs`, `exporter/paints.rs`, `image_recovery.rs`):** `cli.rs` escopa `--root` via `acp::files::{scoped_entry, write_scoped_bytes}`, desabilita `image_href_resolver` (`None`) no `resvg` e limita saída a 16.384 px/eixo e 16 MP; `exporter/paints.rs` limita imagens (64 MiB totais, 16 MP/imagem, 64 MP totais), segue a ordem de `src/canvas/exporter.ts` e só incorpora na CLI (MCP busca por hash); `image_recovery.rs` exige ≤ 32 MiB/imagem, SHA-1 e MIME raster permitidos, sem cache em disco nem reuso entre colagens.

## Validação e skill

Use [`figma-roundtrip-change`](../../../.agents/skills/figma-roundtrip-change/SKILL.md) ao alterar este módulo (nunca regenere `src-tauri/tests/fixtures/figma/*`).

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
