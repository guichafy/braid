# src-tauri — Backend Rust e Shell Tauri

Guia transversal do crate `figmify_lib` ([Cargo.toml](Cargo.toml)) e da camada Tauri em [lib.rs](src/lib.rs).

## Mapa da camada

A raiz de `src-tauri/src/` mantém só infraestrutura; novos domínios vivem em `src/<dominio>/mod.rs`:

- [main.rs](src/main.rs) — entrada do app (`--acp-mock-agent` e MCP stdio).
- [bin/figmify-cli.rs](src/bin/figmify-cli.rs) — CLI em linha de comando `.fig` e `figmify-cli mcp` (stdio).
- [lib.rs](src/lib.rs) (+ [prompt_tests.rs](src/prompt_tests.rs)) — `ManagedAppState`, pontes MCP duplas (`mcp_bridge`/`code_bridge`), travas (`turn`, `page_opening`, `node_modules`), `generate_handler!` e limpeza em `RunEvent::Exit`.
- [error.rs](src/error.rs) — `AppError` e `AppResult<T>` serializados como texto.
- [fs_atomic.rs](src/fs_atomic.rs) — gravação temporária + `sync_all` + `persist`: `write_atomic` segue symlinks e preserva permissões (arquivos da pessoa/exportações); `replace_file` substitui sem seguir symlinks (repositório); `create_file` usa `persist_noclobber` (falha se alvo/symlink existir).
- [image_protocol.rs](src/image_protocol.rs) — protocolo `figmify-image://` somente leitura para imagens de `.fig` abertos.
- [build.rs](build.rs) — acompanha pastas `include_dir!` ([templates/web/](templates/web) → [workspace](src/workspace/AGENTS.md); [marketplace/](marketplace) → [design_systems](src/design_systems/AGENTS.md)); `fonts/Inter.ttf` entra via `include_bytes!`.

## Contratos transversais

- Comandos falíveis retornam `AppResult<T>` com mensagens em PT-BR. Faça comandos Tauri com trabalho bloqueante serem `async` e execute I/O síncrona, análise ou cálculo pesado em `tokio::task::spawn_blocking`.
- **Paridade IPC:** registre todo `#[tauri::command]` em `tauri::generate_handler!` (`src/lib.rs`) em paridade com [tauri.ts](../src/lib/tauri.ts) (`pnpm check:harness`).
- Grave `.fig` e exportações com `fs_atomic::write_atomic`. Para arquivos do repositório, use `acp::files::{scoped_entry, write_scoped_file, write_scoped_bytes}` para impedir travessia de diretórios e links simbólicos.
- **Protocolo `figmify-image://`:** serve só imagens de `.fig` abertos com `X-Content-Type-Options: nosniff` e CORS restrito às origens do app, liberando `workspace.lock()` antes de responder (protocolo assíncrono + `spawn_blocking` evita bloqueio no WebKit). Mantenha `figmify-image:` na CSP de [tauri.conf.json](tauri.conf.json).
- **CSP, permissões e macOS:** nunca use `"csp": null` (`tests/studio/csp.spec.mjs`), mantenha [capabilities/default.json](capabilities/default.json) mínimo e preserve `install_quit_through_window` para `⌘Q` confirmar alterações não salvas.

## Validação e skill

Ative [tauri-ipc-command](../.agents/skills/tauri-ipc-command/SKILL.md) ao criar ou alterar comandos Tauri.

```bash
pnpm test:rust
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib -- --ignored
pnpm check:harness
```
