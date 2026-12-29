# src-tauri/src/browser — Chrome Isolado, CDP e Revisão Visual

Controla o Chrome isolado em **Desenvolvedor**, `chrome-devtools-mcp`, seletor React, capturas para o **Canvas** e revisão visual 1×.

## Mapa do módulo

- [mod.rs](mod.rs) — `Browser`: Chrome em perfil temporário, CDP WebSocket, `BrowserAction`, guarda de rede e `PageLoad`.
- [code_browser.rs](code_browser.rs) — 8 comandos (`open_code_browser`, `share_code_browser`, `compare_code_browser`, `code_browser_action`, `inspect_code_browser_element`, `close_code_browser`, `code_browser_viewports`, `capture_browser_to_canvas`), `PreviewSlot`, `chrome-devtools-mcp` e `finish_preview`.
- [inspect.rs](inspect.rs), [inspect.js](inspect.js) e [source_map.rs](source_map.rs) — inspeção somente leitura DOM/React (`__reactFiber$`), bloqueio de campos sensíveis e source maps Vite.
- [freeze.js](freeze.js) e [diagnostics.rs](diagnostics.rs) — pausa de animações no seletor e buffer de diagnósticos tipados.
- [capture.js](capture.js), [capture.rs](capture.rs) e [viewports.rs](viewports.rs) — captura DOM → frame no **Canvas** e grade de prévias.
- [comparison.rs](comparison.rs) e [comparison.js](comparison.js) — preparo em `(0, 0)`, ocultação de scrollbars, estabilização e restauração da aba.
- [visual_review.rs](visual_review.rs) e [visual_diff.rs](visual_diff.rs) — `ReferenceCache` offline 1×, `Review`, `Gate` e diff RGB (`> 16`, até 12 regiões).
- [registry_example.rs](registry_example.rs) e [registry_example.js](registry_example.js) — captura do exemplo estático em Chrome offline. Mantenha a etapa estática em `about:blank`, com CSP sem scripts e reconstrução apenas dos elementos permitidos. Na captura autorizada com [registry_clip.js](registry_clip.js), use outro perfil por item e sirva apenas a documentação congelada ou o componente empacotado em memória na origem sintética, sob CSP com sandbox. Nunca navegue até a documentação. [registry_pixels.js](registry_pixels.js) verifica o conteúdo visual da captura ou do canvas e normaliza as imagens oficiais no contexto isolado.
- [tests.rs](tests.rs) — testes unitários e `chrome_*`.

## Invariantes críticos

- **Fronteira nativa e `local_url` (`mod.rs`):** porta CDP e executável ficam no Rust; a UI envia só ID opaco e `BrowserAction`. `local_url` aceita só `http`/`https` em `localhost`/`127.0.0.1`/`[::1]` com porta explícita != 0, bloqueia `1420` e porta CDP, rejeita credenciais e impõe ≤ 8.192 B, inclusive em redirecionamentos/sub-requisições (`Fetch.requestPaused`).
- **Travas.** `open_code_browser` usa `reserve_page_opening()` ao abrir com compartilhamento solicitado, aba compartilhada existente ou DevTools conectado. A aba isolada pode abrir em turno ativo. Compartilhar ou fechar uma aba compartilhada, capturar para o Canvas e comparar em aba compartilhada ou durante `canvas_write` exigem `reserve_turn()`. No frontend, preserve `afterSharedPage` antes de iniciar projeto, trocar repositório ou perfil e aplicar tema. [code_browser.rs](code_browser.rs) e [tauri.ts](../../../src/lib/tauri.ts)
- **Captura e comparação 1×.** Refazer uma captura ou aguardar ativação nunca repete clique, navegação ou recarga. `validate_reference` limita o HTML a 16 MiB e só aceita os tipos de elementos HTML/SVG produzidos pelo renderizador. `render_reference` aplica CSP sem scripts em um Chrome offline isolado. Divergência em ≥ 100 ms gera `AppError::UnstableComparison`. Restaure rolagem e animações mesmo em erro ou cancelamento. `Gate` permite até 6 consultas MCP.
- **Inspeção React (`inspect.rs`, `inspect.js`):** `pick_element` usa `Debugger.setSkipAllPauses` + `Debugger.getScriptSource` e **sempre** roda `Debugger.disable` + `Runtime.releaseObjectGroup("braid-picker")`. Em `inspect.js`, nunca devolva arquivo/linha de outro elemento quando o React reaproveita fibers — na dúvida omita; busca até 80 fibers além dos 6 nomes ([inspect-origin.md](../../../.agents/skills/browser-visual-review/references/inspect-origin.md)).
- **Diagnósticos, captura e viewports:** `diagnostics.rs` guarda até 40 entradas tipadas (categorias permitidas + linha/coluna 1-based locais, sem texto/URLs). `capture.rs` importa em `Captura local.fig` separado não salvo; `viewports.rs` abre 2–3 páginas entre `240×320` e `1920×1200` px.
- **Prévia salva e testes:** `finish_preview` grava `.braid/preview-<id>.png` só com mudança em `implementation_digest` **e** edição ACP ou diff real. Mantenha `mod tests;` em `browser/mod.rs`: `pnpm test:browser` filtra `browser::tests::chrome_` em `browser/tests.rs` (não roda `code_browser::tests::chrome_*`).

## Validação e skill

Skill: [`browser-visual-review`](../../../.agents/skills/browser-visual-review/SKILL.md).

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`. Rode também `pnpm test:browser`.
