# tests — Suítes Node, Playwright Studio e Semgrep

Unitários Node, E2E da UI (Playwright + IPC simulado) e casos Semgrep. Integração Rust e fixtures `.fig` ficam em `src-tauri/tests/`.

## Mapa da camada

- **`tests/*.test.mjs`** — suíte Node (`pnpm test`, `node --experimental-strip-types --test`): importa `.ts` puros de `src/lib/`, `src/agent/`, `src/canvas/tiles.ts`, `src-tauri/templates/web/`, `scripts/*.mjs` e checagens AST/harness (`scrollResult.test.mjs`, `harness.test.mjs`).
- [variant-cases.json](variant-cases.json) — troca de variante em casos lidos por `interactive.test.mjs` e por `figma/roundtrip/variants/tests.rs`. Se um lado divergir, corrija o lado errado; `playback` só para diferença proposital, com `why`.
- **`tests/studio/`** — infraestrutura Playwright (`pnpm test:studio`; catálogo de specs em [testes-e-qualidade.md](../docs/testes-e-qualidade.md)):
  - [playwright.config.mjs](studio/playwright.config.mjs) — viewports `1100 × 700` e `1440 × 900`.
  - [app.mjs](studio/app.mjs) — serve `dist/` com CSP de `tauri.conf.json`, fixtures `auto: true` contra violações e contra diálogos que o WebKit do macOS recolhe, e helpers.
  - [tauri.mjs](studio/tauri.mjs) — mock estrito de IPC (`window.unexpectedCommands`) e trava de turno único.
  - [live-react.mjs](studio/live-react.mjs) — Vite real via `workbench_runner.mjs` (`src-tauri/src/storybook/`).
  - [component-catalog.spec.mjs](studio/component-catalog.spec.mjs) e [registry-preview.spec.mjs](studio/registry-preview.spec.mjs) — galeria, consentimento, cancelamento, integridade do projeto e montagem local após instalar. A [jornada nativa e a integração real](../docs/testes-e-qualidade.md#jornada-da-biblioteca) complementam o IPC simulado.
  - [shadcn-metrics.json](studio/shadcn-metrics.json) — métricas/cores em paridade com `style_metrics_follow_native_kit`.
  - [csp.spec.mjs](studio/csp.spec.mjs) — valida bloqueios reais da CSP.
  - *Fronteira:* Studio simula IPC; apps gerados reais rodam por [test-web-app.mjs](../scripts/test-web-app.mjs) (`pnpm test:template`).
- **`tests/semgrep/`** — [project.ts](semgrep/project.ts) e [project.rs](semgrep/project.rs) (`// ruleid:` e `// ok:`) para [.semgrep/project.yml](../.semgrep/project.yml).

## Contratos transversais

- **CSP obrigatória.** Importe `test` e `expect` de `./app.mjs` para instalar a fixture automática que detecta violações de CSP. Use `serveApp(page)` para abrir o app com a política de `tauri.conf.json`.
- **Mock IPC estrito:** `tauri.mjs` grava em `window.unexpectedCommands` e falha em comandos não simulados; nunca crie ramo `default` genérico.
- **Build antes de Playwright isolado:** `tests/studio/` serve `dist/`; rode `pnpm build` antes de `playwright test -g` (`pnpm test:studio` já compila).
- **Helpers (`app.mjs`):** navegue via `openDesigner(page, place?)` (`canvas|prototype|tokens|links`), `openDeveloper(page, place?)` (`app|components|files`), `viewSelect(page)` e `chooseDesign(page, option)`. Scripts aprovados sobem sozinhos em **Tarefas**: use `openDeveloperStopped(page, place?)` ou `trusted: false` para servidor parado. Prefira `holdAnswer`, `delay`, `twoFrames` e `readPixels` a `waitForTimeout`.
- **Paridade Rust/JS:** alinhe `shadcn-metrics.json` a `style_metrics_follow_native_kit` (`src-tauri/src/design_systems/shadcn_theme/studio.rs`).
- **Semgrep e strip-types:** cada regra em `.semgrep/project.yml` exige `// ruleid:` e `// ok:` em `tests/semgrep/project.{ts,rs}`. Regras strip-types: [src/AGENTS.md](../src/AGENTS.md).

## Validação e skills

Ative [studio-e2e-test](../.agents/skills/studio-e2e-test/SKILL.md) e [studio-ui-visual-qa](../.agents/skills/studio-ui-visual-qa/SKILL.md) (QA visual no navegador).

Siga a [validação local](../AGENTS.md#validação) com `pnpm test:affected`. Ao mover um spec ou criar uma área, confira o [mapa de impacto](../scripts/test-affected.mjs) e cubra a seleção em [affected.test.mjs](affected.test.mjs).
