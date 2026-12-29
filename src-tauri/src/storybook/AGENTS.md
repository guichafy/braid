# src-tauri/src/storybook — Catálogo de Componentes e Prévia Vite

Descobre estaticamente componentes React/TypeScript do repositório local, monitora alterações do catálogo e oferece prévia opcional via Vite com inspetor da árvore React.

## Mapa do módulo

- [mod.rs](mod.rs) — `ComponentCatalog`, `ScannedComponent`, varredor TSX limitado e resolução ESM `.tsx` em `package.json` (`package_exports`).
- [discovery.rs](discovery.rs) — evidências estáticas de reutilização por export TSX, aliases, partes e entradas públicas. Preserve o catálogo bruto para Vínculos, providers, agente e Tema.
- [libraries.rs](libraries.rs) — detecção estática de bibliotecas (distinguindo dependências declaradas, imports locais e sugestões de registries).
- [monitor.rs](monitor.rs) — observador do repositório ativo que emite apenas `catalog:updated`, sem recarregar `.fig`.
- [preview.rs](preview.rs) — `WorkbenchPreviewManager`, comandos IPC (`workbench_preview_state`, `start_workbench_preview`, `stop_workbench_preview`), evento `workbench-preview:updated`, aprovação SHA-256 (`dev.braid.app/workbench-preview-trust-v1.json`) e ciclo de vida do Vite temporário.
- [workbench_runner.mjs](workbench_runner.mjs) — servidor Vite em `127.0.0.1`, inspetor em Shadow DOM, montagem isolada (**Analisar todos** e **React do projeto**, provedores via manifesto autenticado e revisão de amostra) e `applyThemePreview`.

## Invariantes críticos

- **Análise estática (`mod.rs`, `preview.rs`):** toda leitura passa por `scoped_entry`, sem executar código antes da aprovação explícita. O varredor limita profundidade a `max_depth(8)`, percorre os `.tsx` em lotes de 250, lê até 250 outros arquivos, sinaliza leituras parciais e resolve só `package_exports` ESM `.tsx` explícitos.
- **Monitor coordenado (`monitor.rs`):** cancele ao trocar de repositório ou sair; use `with_follow_symlinks(false)` + conferência canônica do diretório e aguarde `state.turn.lock()` antes de varrer e emitir `catalog:updated`.
- **Isolamento e autenticação (`preview.rs`, `workbench_runner.mjs`):** runner e manifesto ficam em pasta temporária fora do repositório. O servidor escuta só em `127.0.0.1` com token de sessão (`crypto.timingSafeEqual` + autenticação de origem/token no `postMessage`). Inicie `node` diretamente em grupo próprio com `stdin` aberto (`runner_command`) para encerrar se o Braid cair. Retenha `op_lock` (de `stop_for_repo_change`) até o workspace trocar; comandos leem o projeto só após obtê-la.
- **Aprovação SHA-256 (`preview.rs`):** cobre `package.json` e todos os nomes de `VITE_CONFIG_FILES`. Se algum for ilegível (symlink, pasta), `trust_fingerprint = None` e `approval_lasts = false` (vale só para aquele início; `revision` segue o legível). `start_locked` revalida `revision` antes de iniciar. Limites aceitos: `dev-mocks.ts`/PostCSS não derrubam aprovação e a checagem ocorre só no início. Apenas `dev_server` chama `approve_root_preview` (criação ou configuração Vite original).
- **Montagem isolada (`workbench_runner.mjs`):** funções serializadas por `.toString()` entram em `buildInspectorSource`, `buildIsolatedSource` ou `buildLibrarySource` sem escopo do módulo. O documento de medição desliga `HTMLElement.prototype.focus = () => {}`, resolve provedores só pelo manifesto autenticado (medindo dentro deles), usa só exports do projeto em `composeExample` e limita `applyThemePreview` por lista de regex sem tocar a página do app. HMR recarrega o documento isolado via `braid:source-changed`.
- **No projeto.** Monte cada exemplo em um documento separado usando o contexto de estilos do app. Valide origem, token, identidade e revisão. Permita interação apenas no detalhe. O inspetor da página continua em **Vínculos**. Mantenha o código de registries externos fora do Workbench.
- **Identidade (`workbench_runner.mjs`):** use `braid.vite.exports`; recorra ao nome apenas fora de `braid.vite.loaded` e nunca use `_debugSource`/`_debugStack`.

## Validação

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
