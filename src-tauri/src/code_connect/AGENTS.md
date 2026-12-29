# src-tauri/src/code_connect — Vínculos de Componentes e Ajustes TSX

Mapeia `componentKey` e nomes do Figma para componentes do repositório (imports, props, variantes, slots e ajustes TSX), sem Figma Dev Mode.

## Mapa do módulo

- [mod.rs](mod.rs) — `CodeConnectRegistry`, `CodeConnectEntry`, `component_identity`, `find_component`/`resolve_props` e E/S de `braid.connect.json`.
- [shadcn_match.rs](shadcn_match.rs) — normalização de kits shadcn/ui (Sitsiilia, Pietro, Obra, shadcncraft), autodescoberta e classificação de não mapeados (`obra_custom`, `shadcn_registry_item`).
- [grounding.rs](grounding.rs) — junção somente leitura (`design_grounding`) entre design, catálogo, tokens e ícones locais.
- [styles.rs](styles.rs) — sugestões por AST TSX, aplicação de variáveis CSS e reversão controlada da última operação.
- [metrics.rs](metrics.rs) — classificação de tokens de tipografia, espaçamento e raio e lados afetados em estilos/classes estáticas.

## Invariantes críticos

- **Correspondência.** Em conjuntos, `component_name` é o nome da variante e `set_name` o do conjunto. Busque por chave, pelo nome da variante (exato ou com `*` final) e por `set_name`, nessa ordem. O Rust também aceita prefixos de chave seguidos de `/`; `findCodeConnectEntry` no frontend usa chave exata. Exclua `is_icon` da cobertura e preserve `storybook_id` para compatibilidade.
- **Prioridade de props.** A ordem comum em IR, MCP e frontend é `fixed_value → override → component_prop → variant → eixo state booleano → default_value`. O frontend também consulta `setDefaults` logo antes de `default_value`. [componentSnippet.ts](../../../src/lib/componentSnippet.ts)
- **Ajustes TSX seguros.** Use `repo_scanned_components` como lista permitida (`.tsx` com único elemento host minúsculo, até 1 MiB). O cliente envia ID do componente, revisão e, para cada edição, só índice e token CSS. Valide a revisão e todos os arquivos antes de gravar, reserve o turno, aplique em ordem decrescente de posição com `write_scoped_file` e reverta só se os bytes ainda coincidirem.
- **Privacidade (`grounding.rs`):** `design_grounding` é somente leitura, traz em `savedLinks`, uma vez por vínculo usado, a identidade e as props que `resolve_props` usa (`savedLink` da linha é a chave; `match` pode ser outro componente), e nunca expõe código-fonte, markup SVG ou conteúdo de pacotes; `node_modules/lucide-react` é lido só via `scoped_entry` (sem escape por symlink).
- **`braid.connect.json` (`mod.rs`):** exportação de compatibilidade do perfil ativo (fonte primária multi-perfil: `.braid/design-systems.json`); leitura/gravação sempre via `crate::acp::files::{scoped_entry, write_scoped_file}`.

## Validação e skill

Use [`design-system-and-shadcn-toolkit`](../../../.agents/skills/design-system-and-shadcn-toolkit/SKILL.md) ao alterar vínculos ou ajustes de Design System.

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
