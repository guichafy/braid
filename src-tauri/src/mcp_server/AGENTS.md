# src-tauri/src/mcp_server — Servidor MCP Embutido e Pontes Loopback

Expõe o estado do Braid ao agente ACP via MCP stdio sobre ponte TCP NDJSON em loopback (`127.0.0.1:0`) e via HTTP local somente leitura opcional.

## Mapa do módulo

- [mod.rs](mod.rs) — servidor JSON-RPC 2.0 MCP, despacho, pontes TCP NDJSON (`start_guarded_mcp_bridge`, `start_code_mcp_bridge`, `call_live_bridge`) e snapshot.
- [scope.rs](scope.rs) — no desktop, as pontes de Design e Apresentação têm permissões de escrita distintas por documento. Mantenha o reconhecimento de apresentações em paridade com `src/agent/slideFrames.ts`.
- [code_context.rs](code_context.rs) — `design_diff` e `get_design_grounding`, exclusivas da ponte ao vivo de **Tarefas**.
- [context.rs](context.rs) — `get_implementation_context` paginado (unidades de origem, só camadas visíveis) e `tokenDrift` da seleção inteira, só com `offset` 0 e até `MAX_DRIFT`.
- [batch.rs](batch.rs) — edições em lote no **Canvas** em transação única.
- [compose.rs](compose.rs) — `compose_frame` (Auto Layout, tokens, modos, instâncias) e `instantiate_component` via `crate::editor::compose`.
- [conversion.rs](conversion.rs) — `conversion_status` e `upsert_*` em **Designer**.
- [external.rs](external.rs) — `set_external_mcp`, HTTP opt-in (`axum` `POST http://127.0.0.1:<port>/mcp`), CLI `stdio()` e testes do HTTP externo (`--ignored`).
- [activity.rs](activity.rs) — `mcp_activity`, registro limitado por projeto.
- [tests.rs](tests.rs) — contrato MCP e ponte loopback.

## Invariantes críticos

- **Matriz `Access` e pontes:**
  - **Designer** (`Access::Canvas`, 39 ferramentas): escrita exige `canvas_write` (`CanvasAccess`); `conversion_status`/`upsert_*` são exclusivos de `Access::Canvas`; `apply_shadcn_theme` remove `scope` e força `sync_to_code = false` / `allow_disk_sync = false`.
  - **Apresentação** usa outra ponte e outro token. A área vem da ponte, nunca dos argumentos. A proteção de escrita abrange o documento e o histórico, inclusive mudanças indiretas de componentes e variáveis. Leituras permanecem disponíveis. Apresentação cria `*.slides.fig`, não altera temas compartilhados nem conversões.
  - **Tarefas** (`Access::Code`, `--read-only`, 8 ferramentas): a lista fixa de `CODE_TOOLS` vale em `tools/list`, na chamada por stdio (`stdio_refusal`) e na ponte (`dispatch`). Mude-a só ali. As descrições dela não mandam consultar antes de escrever: `get_implementation_context` tem uma própria (`context::code_schema`), e as outras quatro que o Designer também oferece são iguais às dele. Sem ponte ao vivo, valem as cinco primeiras. Token/endpoint próprios, somente leitura; `code_context.rs` e `compare_preview_to_figma` (`{}`, teto 6 em `browser::visual_review::Gate`) existem só nessa ponte.
  - **Protótipo em Tarefas:** `prototype` em `get_implementation_context` e `list_frames` depende só do `Grant` do turno, que `send_prompt` abre e fecha e `cancel_turn` fecha antes. A ponte o lê com `Access::Code`. Nunca o tire de argumentos. Snapshot, **Designer** e HTTP externo despacham sem ele, e `share_document` grava a cópia sem fluxos e só com o gatilho das ligações (`conceal`), porque o agente pode abrir o arquivo. `design_diff` usa `baseline::agent_diff`, que troca as mudanças de ligação, fluxo e overlay por um aviso sem conteúdo.
  - **Nova ferramenta em Tarefas:** só entra se trouxer dados do Figma, a relação deles com o código ou a comparação com o desenho, e se nenhuma das oito já puder trazê-los em um campo. Projeto, componentes e registries são da skill, da CLI e do MCP do shadcn. Página, console e rede são do Chrome DevTools ([quem responde pelo quê](../../../docs/code-e-agente.md#quem-responde-pelo-quê)). As cinco primeiras posições de `CODE_TOOLS` são as do snapshot: o que depende da ponte ao vivo vem depois. Os textos que mudam junto estão na skill.
  - **Leitura (`Access::ReadOnly`):** a ponte do Designer fora de um pedido, o snapshot dele e a CLI externa. Não a use para **Tarefas**.
  - **Standalone e snapshot:** `save_fig_document` é exclusivo de `Access::Standalone` (fora de `Access::Canvas`); snapshots de contingência são sempre `mcp_read_only: true`.
- **Pipeline de edição:** escritas passam por `crate::editor` (`EditorOp` ou helpers de componentes/modos + `DocumentEditState`/`EditorHistoryStore` + `library.rs`), rótulo `"Agente: ..."`, teto de 128 itens (`compose_frame`/`batch`/`upsert_variables`), `reconcile_theme_history` em `undo_last_batch` e `"AgentScreen.fig"` em `create_document`.
- **Ponte e snapshot:** nunca reenvie falha ao vivo para snapshot obsoleto; `load_workspace_from_snapshot` aceita `target_repo_path` só se igual ao `current_dir()` canônico; `agent_profile` remove `registry_url`; token só em `BRAID_MCP_BRIDGE_TOKEN`.
- **HTTP externo e atividade.** `set_external_mcp` grava `dev.braid.app/mcp-live-v1.json` com modo `0600` em Unix e expõe somente as consultas de `ALLOWED`. Preserve validação de host, origem, autorização e tipo de conteúdo, os limites de tamanho e concorrência e a conexão direta do cliente `stdio()`. `activity.rs` guarda até 100 chamadas por projeto e só registra nomes conhecidos, IDs validados e contagens.
- **IR ↔ MCP e schemas.** Para a precedência de props, siga o [contrato do Code Connect](../code_connect/AGENTS.md#invariantes-críticos). `initialize` negocia `SUPPORTED_MCP_PROTOCOL_VERSIONS` com `instructions` curtas. Preserve o schema de `compose_frame.elements.items` sem `oneOf` e `additionalProperties: { type: "string" }` em `variantProps`.

## Validação e skill

Skill: [`mcp-server-and-acp-change`](../../../.agents/skills/mcp-server-and-acp-change/SKILL.md).

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
