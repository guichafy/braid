# AGENTS.md

O **Braid** é um aplicativo desktop Tauri v2 (Rust, React, TypeScript, Vite e Tailwind CSS) para criar e rodar projetos web com **shadcn/ui** (**Radix UI** e **Base UI**). Lê e grava `.fig` offline, oferece edição em **Designer → Canvas** e integra Code Connect e agentes ACP.

Ao mudar comportamento, consulte e atualize a documentação da área na mesma mudança. Comece pelo [README](README.md) ou pelo [índice da documentação](docs/README.md).

## Ambiente

Use Node.js 24, pnpm e Rust estável. A versão do pnpm está no [workflow de testes](.github/workflows/tests.yml). Instale as dependências antes de compilar o Rust, pois o Tauri empacota `node_modules/chrome-devtools-mcp`. Instale o Chromium para rodar os testes de interface.

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium
```

`pnpm tauri:dev` abre o aplicativo desktop. `pnpm dev` serve apenas o frontend na porta `1420`.

## Mapa de módulos (`AGENTS.md` locais)

Leia o `AGENTS.md` local antes de editar.

### Backend (`src-tauri/`)

- [src-tauri](src-tauri/AGENTS.md) — estado, IPC, `image_protocol.rs`, `braid-cli`
- [figma](src-tauri/src/figma/AGENTS.md) — Kiwi, parser, round-trip `.fig`, `shadcn_kit`, IR
- [editor](src-tauri/src/editor/AGENTS.md) — cena, `EditorOp`, histórico, Auto Layout, Variable Modes
- [acp](src-tauri/src/acp/AGENTS.md) — ACP, arquivos confinados, turnos, skills
- [mcp_server](src-tauri/src/mcp_server/AGENTS.md) — MCP embutido, ponte loopback, acesso externo
- [browser](src-tauri/src/browser/AGENTS.md) — Chrome isolado, CDP, inspeção, revisão 1x
- [dev_server](src-tauri/src/dev_server/AGENTS.md) — detecção, instalação, aprovações, servidor
- [fast_refresh](src-tauri/src/fast_refresh/AGENTS.md) — AST e plugin Vite React
- [workspace](src-tauri/src/workspace/AGENTS.md) — projetos, apps, `design_start`, iteração, templates
- [design_systems](src-tauri/src/design_systems/AGENTS.md) — perfis 3 camadas, `shadcn_theme`, registries, toolkit
- [code_connect](src-tauri/src/code_connect/AGENTS.md) — vínculos (`braid.connect.json`), descoberta, TSX
- [storybook](src-tauri/src/storybook/AGENTS.md) — catálogo e prévia Vite com inspetor React

### Frontend (`src/`) e testes (`tests/`)

- [src](src/AGENTS.md) — regras de UI, casca, IPC, utilitários
- [agent](src/agent/AGENTS.md) — chat, ACP, permissões, navegador, prévias
- [canvas](src/canvas/AGENTS.md) — DOM/SVG, Skia/CanvasKit, exportação, índice espacial
- [editor](src/editor/AGENTS.md) — viewport Canvas, inspetor, camadas, propriedades
- [prototype](src/prototype/AGENTS.md) — painel, reprodutor navegável, gestos
- [design-system](src/design-system/AGENTS.md) — Code Connect, perfis, registries, tokens
- [projects](src/projects/AGENTS.md) — projetos e construtor de templates
- [tests](tests/AGENTS.md) — Node, Playwright Studio, Semgrep

## Skills (`.agents/skills/` ↔ `.claude/skills/`)

Consulte a skill correspondente antes de editar.

- [tauri-ipc-command](.agents/skills/tauri-ipc-command/SKILL.md) — IPC Rust ↔ `tauri.ts`/tipos/mock/permissões
- [figma-roundtrip-change](.agents/skills/figma-roundtrip-change/SKILL.md) — Kiwi, parser, round-trip, clipboard, protótipos `.fig`
- [editor-op-change](.agents/skills/editor-op-change/SKILL.md) — `EditorOp`, histórico, Auto Layout, Variable Modes
- [browser-visual-review](.agents/skills/browser-visual-review/SKILL.md) — Chrome/CDP, aba compartilhada, diff 1x, Fast Refresh
- [dev-server-and-run-project](.agents/skills/dev-server-and-run-project/SKILL.md) — detecção, instalação, aprovações, **Rodar projeto**
- [mcp-server-and-acp-change](.agents/skills/mcp-server-and-acp-change/SKILL.md) — MCP embutido, ACP, permissões, dogfooding
- [design-system-and-shadcn-toolkit](.agents/skills/design-system-and-shadcn-toolkit/SKILL.md) — perfis DS, registries, `Biblioteca.ds.fig`, Code Connect
- [web-app-template-change](.agents/skills/web-app-template-change/SKILL.md) — `templates/web/`, `web_app/`, `test-web-app.mjs`
- [shadcn-mcp-templates](.agents/skills/shadcn-mcp-templates/SKILL.md) — MCP `shadcn` em templates/registries (nunca na raiz)
- [studio-e2e-test](.agents/skills/studio-e2e-test/SKILL.md) — specs `tests/studio/` e mock IPC
- [studio-ui-visual-qa](.agents/skills/studio-ui-visual-qa/SKILL.md) — QA visual (`1100×700`/`1440×900`, temas, CSP)

## Validação

**O comando de testes local do Braid é `pnpm test:affected`.** Use esta regra também no Superpowers, nos planos e nas tarefas delegadas. As listas de comandos dos módulos e das skills servem para diagnóstico e validação complementar.

1. Durante o TDD, rode o teste focado e confirme a falha antes da correção e o sucesso depois.
2. Na verificação final, rode `pnpm test:affected` na raiz após a última edição. Confira se a seleção cobre a mudança e acrescente o teste específico se faltar. `pnpm test:affected --dry-run` só mostra a seleção.
3. Informe o que passou, falhou ou ficou pendente. Deixe a regressão completa para a pipeline do PR. Rode `pnpm test:ci` localmente apenas a pedido ou para reproduzir uma falha do CI.

O [seletor](scripts/test-affected.mjs) usa a base comum com `origin/main` e inclui alterações locais e arquivos novos. Ao incluir uma área ou mover specs, atualize o mapa e seus [testes](tests/affected.test.mjs).

| Área | Comando |
| --- | --- |
| `AGENTS.md`, skills, hooks, IPC/MCP | `pnpm check:harness` |
| Build e tipos | `pnpm build` |
| TS puro (`src/lib/`, `src/agent/`, `src/canvas/tiles.ts`, mocks, `scripts/`, AST) | `pnpm test` |
| UI, navegação, IPC | `pnpm test:studio` |
| Rust / `.fig` | `pnpm test:rust` / `pnpm test:figma` |
| ACP, MCP, Vite/Storybook, `dev_server` (`pnpm`) | `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib -- --ignored` |
| Navegador/CDP, Fast Refresh | `pnpm test:browser` / `pnpm test:fast-refresh` |
| Apps gerados (`templates/web/`, `web_app/`) | `pnpm test:template` (npm, internet, Chromium) |
| Semgrep (`.semgrep/`) | `pnpm test:semgrep` e `pnpm lint:semgrep` (`uv`) |

Chrome real e Fast Refresh ficam fora do CI e do seletor. Rode a suíte correspondente ao alterar essas integrações. A pipeline cobre a instalação dos templates e o Semgrep. Rode `test:compat` apenas quando solicitado. Os pré-requisitos estão no [guia de testes](docs/testes-e-qualidade.md). As verificações do Antigravity estão em [`.agents/hooks.json`](.agents/hooks.json).

Para isolar um teste, filtre pelo nome.

```bash
node --experimental-strip-types --test --test-name-pattern="nome" tests/agent.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib nome
pnpm build && pnpm exec playwright test --config tests/studio/playwright.config.mjs -g "nome"
```

## Convenções e invariantes

- Escreva UI e documentação em português do Brasil, com acentuação e a voz de produto “a pessoa”. Use inglês em identificadores, comentários e nomes de testes. Comente o motivo ou a restrição e siga a formatação do arquivo. Restrinja `cargo fmt` ao código alterado.
- Mantenha a integração com o Figma offline, sem API ou token. Isole sessões ACP, histórico e permissões de **Designer** e **Desenvolvedor**. O MCP só edita **Designer → Canvas** durante um pedido de **Designer**.
- Resolva caminhos relativos do repositório via [`src-tauri/src/acp/files.rs`](src-tauri/src/acp/files.rs), sem travessia de diretórios ou links simbólicos. Proteja credenciais, variáveis de ambiente, URLs privadas e argumentos de servidores na UI, nos logs e nos testes.
- Preserve `dev.braid.app`, `.braid/`, `braid.connect.json`, as chaves `braid.*`, os metadados `braid` no `.fig`, as referências em `src-tauri/tests/fixtures/` e os artefatos gerados ou locais, salvo pedido explícito. Nunca regenere referências só para passar um teste. [Arquivos ignorados pelo Git](.gitignore)

## Git

Confira `git status` e preserve alterações existentes. Faça commit e push apenas quando solicitado. Use Conventional Commits em inglês. Nunca versione arquivos `.fig` privados, credenciais ou `.braid/`.

### Fluxo trunk-based

`main` exige histórico linear e pull request. Push direto, force push e exclusão estão bloqueados. [Regra de proteção](https://github.com/guichafy/braid/settings/rules/30535555)

1. Se a tarefa já tem branch, continue nela. Ao iniciar outra, use uma árvore de trabalho limpa e crie uma branch curta a partir de `origin/main` atualizado. Abra um PR pequeno com mudança, testes e pendências. Use rascunho enquanto o trabalho estiver incompleto.
2. Se `main` avançar, atualize `origin/main`, faça rebase e revalide. Use `--force-with-lease` apenas na sua branch e com autorização para reescrever o histórico.
3. Antes de integrar, confira se a branch está atualizada, as conversas foram resolvidas e `checks`, `rust`, `template` e `semgrep` passaram no commit mais recente.
4. Com autorização para integrar, use **Rebase and merge** ou ative **auto-merge** se ainda houver verificações em andamento. Confirme que o PR chegou a `Merged`.
