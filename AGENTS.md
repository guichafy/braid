# AGENTS.md

**Braid** — app desktop Tauri v2 (Rust, React 19, TypeScript, Vite e Tailwind CSS v4) para projetos web **shadcn/ui** (**Radix UI** e **Base UI**): visões **Designer** e **Tarefas**, início por código ou design, `.fig` offline, Code Connect, biblioteca de componentes, Tema shadcn e agentes ACP isolados.

Ao mudar comportamento, atualize a documentação da área na mesma mudança: [README](README.md) (EN), [README.pt-BR](README.pt-BR.md) e [índice](docs/README.md).

## Ambiente

Node.js 24, `pnpm` ([versão no CI](.github/workflows/tests.yml)) e Rust estável. Instale as dependências antes do Rust (Tauri empacota `chrome-devtools-mcp`) e o Chromium para os testes de UI:

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium
```

`pnpm tauri:dev` abre o app desktop · `pnpm dev` serve só o frontend na porta `1420`.

## Mapa de módulos (`AGENTS.md` locais)

Leia o `AGENTS.md` do módulo antes de editar.

### Backend (`src-tauri/`)

- [src-tauri](src-tauri/AGENTS.md) — estado, IPC, `fs_atomic`, `image_protocol`, `braid-cli`
- [figma](src-tauri/src/figma/AGENTS.md) — Kiwi, parser, round-trip `.fig`, `shadcn_kit`, IR, CLI
- [editor](src-tauri/src/editor/AGENTS.md) — cena, `EditorOp`, histórico, Auto Layout/Grid, Variable Modes
- [acp](src-tauri/src/acp/AGENTS.md) — ACP v1, isolamento, login Codex, aceite Devin, `files.rs`, turnos
- [mcp_server](src-tauri/src/mcp_server/AGENTS.md) — MCP embutido (Canvas/Code), pontes loopback, HTTP externo
- [browser](src-tauri/src/browser/AGENTS.md) — Chrome isolado, CDP, inspeção React, revisão 1×, capturas
- [dev_server](src-tauri/src/dev_server/AGENTS.md) — detecção, instalação, aprovações, servidor e conflitos
- [fast_refresh](src-tauri/src/fast_refresh/AGENTS.md) — AST e plugin Vite React
- [github](src-tauri/src/github/AGENTS.md) — conta do `gh`, API do GitHub, token e ligação do projeto
- [workspace](src-tauri/src/workspace/AGENTS.md) — projetos, apps, código/`design_start`, iteração, templates
- [design_systems](src-tauri/src/design_systems/AGENTS.md) — perfis, Tema shadcn, registries/CLI, biblioteca, prévia externa, plugins/cofre
- [code_connect](src-tauri/src/code_connect/AGENTS.md) — vínculos (`braid.connect.json`), descoberta, ajustes TSX
- [storybook](src-tauri/src/storybook/AGENTS.md) — catálogo TSX, monitoramento e prévia Vite

### Frontend (`src/`) e testes (`tests/`)

- [src](src/AGENTS.md) — UI transversal, casca, navegação, IPC, utilitários
- [agent](src/agent/AGENTS.md) — Tarefas, chat ACP, permissões, navegador, servidor local
- [canvas](src/canvas/AGENTS.md) — DOM/SVG, Skia/CanvasKit, exportação, índice espacial
- [editor](src/editor/AGENTS.md) — viewport Canvas, inspetor, camadas, propriedades
- [prototype](src/prototype/AGENTS.md) — painel, reprodutor navegável, gestos, controles
- [design-system](src/design-system/AGENTS.md) — Code Connect, biblioteca, registries, plugins, Tema shadcn, tokens
- [projects](src/projects/AGENTS.md) — projetos (código/design) e construtor de templates
- [tests](tests/AGENTS.md) — Node, Playwright Studio, Semgrep

## Skills (`.agents/skills/` ↔ `.claude/skills/`)

Consulte a skill correspondente antes de editar.

- [tauri-ipc-command](.agents/skills/tauri-ipc-command/SKILL.md) — IPC Rust ↔ `tauri.ts`/tipos/mock/permissões
- [figma-roundtrip-change](.agents/skills/figma-roundtrip-change/SKILL.md) — Kiwi, parser, round-trip, clipboard, protótipos `.fig`
- [editor-op-change](.agents/skills/editor-op-change/SKILL.md) — `EditorOp`, histórico, Auto Layout/Grid, Variable Modes
- [browser-visual-review](.agents/skills/browser-visual-review/SKILL.md) — Chrome/CDP, aba compartilhada, diff 1×, Fast Refresh
- [dev-server-and-run-project](.agents/skills/dev-server-and-run-project/SKILL.md) — detecção, instalação, aprovações, **Rodar projeto**
- [mcp-server-and-acp-change](.agents/skills/mcp-server-and-acp-change/SKILL.md) — MCP embutido, ACP, isolamento, permissões, dogfooding
- [design-system-and-shadcn-toolkit](.agents/skills/design-system-and-shadcn-toolkit/SKILL.md) — perfis DS, registries, `Biblioteca.ds.fig`, plugins/cofre, tema, Code Connect
- [web-app-template-change](.agents/skills/web-app-template-change/SKILL.md) — `templates/web/`, `web_app/`, `test-web-app.mjs`
- [shadcn-mcp-templates](.agents/skills/shadcn-mcp-templates/SKILL.md) — MCP `shadcn` em templates/registries (nunca na raiz)
- [studio-e2e-test](.agents/skills/studio-e2e-test/SKILL.md) — specs `tests/studio/` e mock IPC
- [studio-ui-visual-qa](.agents/skills/studio-ui-visual-qa/SKILL.md) — QA visual (`1100×700`/`1440×900`, temas, CSP)

## Validação

**Comando local padrão: `pnpm test:affected`** (também no Superpowers, planos e tarefas delegadas).

1. **TDD:** rode o teste focado (falha antes, passa depois).
2. **Final:** rode `pnpm test:affected` na raiz (`--dry-run` só lista); acrescente o teste específico se faltar cobertura. Ao criar áreas ou mover specs, atualize [test-affected.mjs](scripts/test-affected.mjs) e [affected.test.mjs](tests/affected.test.mjs).
3. **Relato:** informe o que passou, falhou ou ficou pendente; deixe a regressão completa para o PR (`pnpm test:ci` só a pedido ou para reproduzir CI).

| Área | Comando |
| --- | --- |
| Harness (`AGENTS.md`, skills, hooks, IPC/MCP) | `pnpm check:harness` |
| Build/tipos · TS puro · UI Studio | `pnpm build` · `pnpm test` · `pnpm test:studio` |
| Rust · `.fig` · serviços locais | `pnpm test:rust` · `pnpm test:figma` · `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib -- --ignored` |
| Chrome/CDP · Fast Refresh · Adaptadores ACP *(fora do CI e seletor)* | `pnpm test:browser` · `pnpm test:fast-refresh` · `pnpm test:agents` |
| Apps gerados · Semgrep *(cobertos no CI)* | `pnpm test:template` · `pnpm test:semgrep` e `pnpm lint:semgrep` |

Rode a integração real ao alterar Chrome, Fast Refresh, a sessão ACP ou a versão de um adaptador; rode `pnpm test:compat` só sob pedido. Pré-requisitos em [testes-e-qualidade.md](docs/testes-e-qualidade.md) e hooks em [`.agents/hooks.json`](.agents/hooks.json).

```bash
# Isolar testes por nome
node --experimental-strip-types --test --test-name-pattern="nome" tests/agent.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib nome
pnpm build && pnpm exec playwright test --config tests/studio/playwright.config.mjs -g "nome"
```

## Convenções e invariantes

- **Idioma e estilo:** UI e docs internas (`docs/`, `AGENTS.md`, skills) em PT-BR (“a pessoa”); `README.md` em inglês espelhado em `README.pt-BR.md`; identificadores, comentários e testes em inglês; `cargo fmt` só no alterado.
- **Offline e isolamento:** `.fig` 100% offline (sem API/token). Isole sessão ACP, histórico e permissões entre **Designer** e **Tarefas** (MCP só edita **Canvas** em turno de **Designer**). Claude Code e Codex iniciam sem config pessoal/do repositório; plugins, skills, MCPs e hooks exigem revisão e aprovação local (nada no repositório; chaves só no cofre do sistema).
- **Arquivos e segredos:** caminhos do repositório só via [`src-tauri/src/acp/files.rs`](src-tauri/src/acp/files.rs) (sem travessia/symlinks; pastas de agentes protegidas). Nunca exponha credenciais, `env`, URLs privadas ou argumentos de servidores em UI, logs, disco ou testes.
- **Identidade e fixtures:** preserve `dev.braid.app`, `.braid/`, `braid.connect.json`, `braid.*`, metadados `braid` no `.fig`, `src-tauri/tests/fixtures/` (nunca regenere para passar teste) e [`.gitignore`](.gitignore).

## Git

Confira `git status`, preserve alterações existentes e faça commit/push só quando solicitado (Conventional Commits em inglês). Nunca versione `.fig` privados, credenciais ou `.braid/`.

### Fluxo trunk-based

`main` exige histórico linear e PR ([regra](https://github.com/guichafy/braid/settings/rules/30535555)); push direto, force push e exclusão são bloqueados.

1. Use a branch da tarefa ou crie branch curta a partir de `origin/main` limpo; abra PR pequeno (rascunho se incompleto) com mudança, testes e pendências.
2. Se `main` avançar, faça rebase em `origin/main` e revalide (`--force-with-lease` só na própria branch e com autorização).
3. Integre só com autorização, via **Rebase and merge** (ou **auto-merge**), após branch atualizada, conversas resolvidas e `checks`, `rust`, `template` e `semgrep` verdes; confirme `Merged`.
