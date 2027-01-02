# <img src="src/assets/braid.svg" width="36" height="36" align="center" alt=""> braid

**Design, code, ship. Woven together.**

English | [Português (Brasil)](README.pt-BR.md)

Desktop app for building and evolving **shadcn/ui** web projects (**Radix UI** and **Base UI**). Start from code, a local `.fig` file, a template or a Node.js repository. Use **Tasks** to work with Design, Presentation and Code agents in one project.

> *The desktop interface and detailed guides in [`docs/`](docs/README.md) are currently written in Brazilian Portuguese.*

<p align="center">
  <img src="docs/assets/demo.gif" alt="Projects, Canvas, Prototype, Code Connect, 1x visual comparison, and tokens in Braid" width="100%">
  <br>
  <sub><em>Demo project with mock data — from Canvas to 1× visual comparison in Tasks.</em></sub>
</p>

Built with **Tauri v2**, **Rust**, **React 19**, **TypeScript**, and **Tailwind CSS v4**. Kiwi binary `.fig` reading and writing are 100% offline (no Figma API or token). Braid uses the app identifier `dev.braid.app`, the `.braid/` directory, and `braid.connect.json` (see [Brand identity](docs/identidade.md)).

## Inside Braid

| Designer | Code Connect |
| :---: | :---: |
| ![Designer view with the Design panel open](docs/assets/canvas-ir.png)<br><sub>Offline `.fig` editing, collapsible inspector, interactive prototypes, and frame audit via the Design System coverage badge.</sub> | ![Side-by-side Code Connect between Figma and React](docs/assets/code-connect.png)<br><sub>Side-by-side comparison between `.fig` layers and real React components, with prop mapping and JSX.</sub> |

| Tasks, ACP Agent & 1× Comparison | Design Tokens & Drift |
| :---: | :---: |
| ![Tasks view with Devin over ACP and pixel-accurate visual comparison](docs/assets/code-compare.png)<br><sub>Comparison mode overlays the Figma selection and the live Chrome capture at the same 1× scale.</sub> | ![W3C DTCG Design Tokens, Tailwind v4, and drift detection](docs/assets/tokens.png)<br><sub>Export to Tailwind v4 `@theme`, CSS `:root`, and W3C DTCG JSON with alerts for unmapped values.</sub> |

## Key features

- **One conversation per task** — Choose the agent in the composer. History shows who handled each request. Share an individual message, layer, component or project file explicitly. Pin the version when attaching it or refresh it at send time. Browse files below the chat, inspect code and edit designs on the Canvas. Create and present editable `.slides.fig` decks. Set editing, MCP and confirmation preferences for each agent in the project. **Run project** installs, starts and opens the app in one click.
- **Offline `.fig` engine, Figma clipboard & CLI:** Pure-Rust Kiwi decoder/writer (Zstd/DEFLATE/Zlib), multi-file workspaces with `.ds.fig` component propagation, local SHA-1 image recovery, bidirectional macOS Figma copy/paste (`⌘C`/`⌘V`), and the headless [`braid-cli`](docs/cli-e-mcp.md) for querying, diffing, linting, exporting SVG/PNG/PDF/tokens, and opt-in read-only local MCP access.
- **Designer Canvas & Prototypes:** Infinite 2D Canvas (DOM/SVG and Skia/CanvasKit) with Auto Layout and CSS Grid, redlines, rulers, collapsible inspector, DS coverage audit, transactional undo/redo, atomic `.fig` saves with disk-conflict detection, and interactive prototype playback with variant swaps, variables, and conditional actions. Present unlinked screens with arrow keys, control scaling and click hints, go fullscreen, and check each interaction for missing variables, modes, and destinations after conditional navigation. Try overlays, nested scrolling and device sizes with Auto Layout on a temporary copy. Animate matching layers across screens and variants with Smart Animate and spring easing. Drag a handle along its path and pin a live preview while editing. Delays on new screens and variants start after the incoming animation finishes. Export a flow or a page as one `.html` file that plays its simple clicks offline, without Braid.
- **Design Systems, shadcn/ui Theme Studio & Tokens:** 3-layer profiles (brand, spec, headless primitives), offline `Biblioteca.ds.fig` (20 `ComponentSet`s, 32 Lucide icons, independent `Theme` and `Style` variable collections) paired with 20 React components (**Radix UI** or **Base UI**), guided [shadcn/ui Theme Studio](docs/temas-e-formulas.md) (presets, saved themes & favorites, OKLCH/radius/typography/shadow/density controls, contrast checks, preset/tweakcn CSS import, live Canvas & optional React preview, review-gated code sync), and token export to **W3C DTCG**, CSS, and Tailwind v4 `@theme` with drift detection.
- **[Component Library](docs/guia-de-uso.md#componentes-react-do-projeto) & [shadcn/ui Registries](docs/guia-de-uso.md#componentes-do-shadcnui):** Combines local TSX exports with click-refreshed registry catalogs. Interactively preview local React components via Vite Workbench, inspect parts and props, copy JSX, browse external registry items (with optional session-authorized interactive preview on macOS 26 Apple Silicon), review and install via a pinned shadcn CLI, or build your own registry.
- **Code Connect & Live Style Fixes:** Link components to Figma, assemble **Compositions** with JSX, compare live Vite-rendered React against Figma (colors, typography, spacing, border radius), and apply CSS tokens directly to TSX. **Analyze all** checks saved links—including off-page components via isolated Vite mounting and configurable React providers—with per-file review and batch **Undo all**.
- **[Tasks with local Git](docs/tarefas.md)** — Each task has its own branch and worktree. Open a second active task in another window to work in parallel, with one request per worktree. Cancelling preserves partial changes. Check that the request stopped before resuming. Review the changes and the destination branch before integrating in one local commit. Braid never pushes or fetches.
- **[Agent Plugins, Skills & MCPs](docs/guia-de-uso.md#plugins-de-cada-design-system):** The Tasks chat offers the shadcn/ui defaults for the selected app in a monorepo or for a team’s custom selection, even without a root `components.json`. Compare the approved and proposed commands side by side when a plugin changes a hook or an MCP server. You can add up to eight plugin sources. Braid cleans up unused versions while keeping files for open sessions. If another MCP server takes the same name before approval, Braid asks you to review the conflict. If Node.js is missing, the Tasks chat names the affected MCPs and offers a retry after installation. Plugin reviews offer a retry for temporary download failures and flag oversized packages. They list ignored fields and flag MCP addresses that depend on variables. The catalog counts unreadable skills by source. Each Design System defines defaults in **Settings**, customizable per project under **Components → Plugins** (`Installed`, `Explore`, `What the agent receives`). Install third-party plugins from GitHub marketplaces or add plugins, skills, and MCPs by hand with review before enabling, OS keychain storage for MCP keys, and a per-project toggle for Braid's own MCP in **Tasks**. A reviewed repository MCP can use a key scoped to its project, profile and approved content if it has a fixed remote host or a directly pinned npm package. For keyed npm servers, Braid installs the reviewed package in a temporary folder and resolves Node.js outside the project. Braid keeps downloads available offline and removes unused versions after seven days. Manually added npm MCPs can reference declared variables in arguments. Other programs on the computer may see the values at runtime. For directly launched MCP packages with an exact version, a runtime name alone no longer blocks approval or key storage. Only what you approve on this machine is delivered: Claude Code and Codex start [isolated from personal and repository config](docs/code-e-agente.md#o-que-a-sessão-não-lê) (Codex uses a dedicated Braid sign-in folder), while Devin uses partial isolation and asks for approval whenever a repository configures Devin hooks, MCPs, or plugins.
- **Multi-provider ACP agents & built-in MCP server:** First-class ACP v1 support for **Devin CLI** (`devin acp`), **Claude Code** and **Codex** (Braid installs a missing adapter at a pinned version), **Custom** ACP v1 executables, and an offline **Local simulator**. Sessions and permissions are isolated per agent. **Design** and **Presentation** have separate Canvas access (39 MCP tools, disk writes blocked). Repository work belongs to **Code** (8 tools for read-only Figma context, grounding, diff, and 1× comparison). A conversation [continues in the same agent session](docs/code-e-agente.md#continuar-uma-conversa) after a reconnection or an app restart. While the agent works, you can steer it, queue the next requests and answer its questions in the chat.
- **Shared Chrome App, Fast Refresh & 1× Comparison:** Controlled Chrome tab shared with `chrome-devtools-mcp`, route picker (`src/routes.ts`), responsive viewport grid, restore checkpoints, assisted React + Vite Fast Refresh setup, automatic preview snapshots, and pixel-accurate 1× visual comparison against Figma.

## Core workflow

1. **Start or open a project:** In **Projects**, start directly from code, create a blank design, pick a template (or **My templates**), import a local `.fig` file, or open an existing Node.js folder. Click **Run project** to launch the app (approved projects auto-start in **Tasks**).
2. **Design & prototype (`Designer`):** Edit on the **Canvas** manually or via **Chat** (MCP bridge), adjust themes, variable modes, and **Code Connect** links, and test flows in **Prototype**. Moving or resizing a frame preserves its legacy background style when you save the `.fig`.
3. **Implement & iterate (`Tasks`):** Work directly next to the running **App**, or click **Implement** in **Designer** to bring the selected frame, Design System, and **Code Connect** links into the isolated code session. [Baseline updates](docs/comparar-alteracoes.md) require the original layer to be selected. Manage **Components**, **Theme**, and agent **Plugins** in the same workspace.
4. **Verify & deliver:** Check the running app in **App**, refine visual fidelity with **Compare with Figma** or **Inspect and fix**, restore checkpoints if needed, and finish with **Save .fig** or **Copy to Figma**.

> **Try without credentials:** Enable **Use local simulator** in **Configure agent**, then create a project with **Start from design → Use template → shadcn/ui → Checkout** (or **Start from code**).

## Getting started

### Prerequisites

- **Rust** stable (`cargo` and `rustc`)
- **Node.js 22.12+** and **`pnpm`** (CI runs Node.js 24 and `pnpm@12.15.0`)
- **Google Chrome** installed (or `CHROME_PATH` set to the executable path) for the integrated browser; `chrome-devtools-mcp` is bundled
- *Optional:* an authenticated ACP coding agent — **Devin CLI** (`devin auth login` or `WINDSURF_API_KEY`), **Claude Code** (`claude login` or `ANTHROPIC_API_KEY`), or **Codex** (**Sign in to Codex** in the app, or `CODEX_API_KEY`) — for live ACP generation

### Essential commands

```bash
# Install dependencies and Playwright Chromium (first run)
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium

# Launch the desktop app in development
pnpm tauri:dev

# Type-check and build the frontend
pnpm build

# Run checks affected by local changes and branch commits
pnpm test:affected

# Build the native desktop bundle
pnpm tauri:build
```

| Command | What it runs |
| --- | --- |
| `pnpm test:affected --dry-run` | Lists [affected checks](docs/testes-e-qualidade.md#validação-local-por-impacto) without running them. Changes to `AgentPanel.tsx` also select baseline, section implementation and Canvas attachment tests |
| `pnpm test` / `pnpm test:agent` | Node.js unit tests for pure TypeScript utilities and agent/preview helpers |
| `pnpm test:studio` | Frontend build + Playwright UI suite with strict mocked Tauri IPC |
| `pnpm test:rust` / `pnpm test:figma` | Full Rust test suite / `.fig` round-trip, image recovery, and clipboard suite |
| `pnpm check:harness` | Integrity check for `AGENTS.md`, skills, IPC parity, and MCP tool counts |
| `pnpm icons` | Regenerates desktop app icons after editing `src/assets/braid.svg` |

CI builds the native vault adapter on macOS, Windows and Linux. The [vault test](docs/testes-e-qualidade.md#cofre-nos-três-sistemas) runs in memory on all three systems.

Optional suites (`pnpm test:template`, `pnpm test:browser`, `pnpm test:fast-refresh`, `pnpm test:agents`, `pnpm test:compat`), fixture/snapshot maintenance, and Semgrep checks (`pnpm lint:semgrep`, `pnpm test:semgrep`) are documented in [docs/testes-e-qualidade.md](docs/testes-e-qualidade.md).

## Documentation

*All detailed reference guides below are currently in Brazilian Portuguese.*

| Document | Contents |
| --- | --- |
| [docs/guia-de-uso.md](docs/guia-de-uso.md) | Projects, templates, appearance, Designer, prototypes, Figma copy/paste, images/instances, Design Systems, Code Connect, and Component Library |
| [docs/code-e-agente.md](docs/code-e-agente.md) | Tasks workflow, shared Chrome browser, capture recovery, Fast Refresh, 1× visual comparison, skills, ACP sessions (**Devin CLI**, **Claude Code**, **Codex**), permissions, isolation and the Devin sandbox |
| [docs/temas-e-formulas.md](docs/temas-e-formulas.md) | shadcn/ui Theme Studio, CSS/preset import, contrast checks, code sync, and variable formulas |
| [docs/cli-e-mcp.md](docs/cli-e-mcp.md) | Headless `braid-cli` inspection/export, opt-in local read-only MCP access, and MCP activity log |
| [docs/testes-e-qualidade.md](docs/testes-e-qualidade.md) | Automated suites, fixture maintenance, Semgrep, and real Figma file compatibility |
| [docs/product-decisions.md](docs/product-decisions.md) | Permanent product decisions and behavioral contracts |
| [docs/README.md](docs/README.md) | Complete documentation index, architecture notes, specifications, and archive |

---

When saving edited text to `.fig`, Braid [rebuilds the glyphs](docs/fontes-locais.md#como-o-texto-é-medido) with vertical alignment, letter case, underline and strikethrough while keeping the original characters editable. The fallback typeface is [Inter 3.19](https://github.com/rsms/inter/releases/tag/v3.19), bundled under the [SIL Open Font License](src-tauri/fonts/Inter-LICENSE.txt).
