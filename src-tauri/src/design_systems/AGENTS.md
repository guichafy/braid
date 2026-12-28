# src-tauri/src/design_systems — Perfis Multi-Design System e Toolkit shadcn/ui

Gerencia perfis em 3 camadas, `.figmify/design-systems.json`, registries/CLI **shadcn/ui**, temas, tokens e skills/MCPs.

## Mapa do módulo

- [mod.rs](mod.rs) — 3 camadas, `DesignSystemTokenConfig`, `shadcn-ui` (**Radix UI**) / `shadcn-base-ui` (**Base UI**), persistência, migração e contexto ACP.
- [token_join.rs](token_join.rs), [tokens_scanner.rs](tokens_scanner.rs), [token_agent.rs](token_agent.rs), [guide.rs](guide.rs) — escalas, leitura estática de tokens, prompts (`tokens_suggest`/`tokens_configure`), simulador offline e `DESIGN.md`.
- [registry.rs](registry.rs), [shadcn.rs](shadcn.rs), [own_registry.rs](own_registry.rs) — `components.json`, importação, diretório/edição de registries e `registry.json` próprio.
- [shadcn_cli.rs](shadcn_cli.rs) ([tests.rs](shadcn_cli/tests.rs)), [npx.rs](npx.rs) — único executor da CLI (`PACKAGE`, `view`, `--dry-run`, `add`, `init`, `build`) em pasta neutra.
- [library_store.rs](library_store.rs) — índice por origem e visibilidade por repositório e perfil. Preserve o último índice completo e só armazene metadados validados. Confirme a autoria por arquivo, nome e tipo de export após a instalação, inclusive nas falhas parciais.
- [registry_preview/](registry_preview/) — autorização por sessão e revisão, preparação (`registry_preview/prepare.rs`) e pacote temporário (`registry_preview/bundle.mjs`). Execute o item apenas na WKWebView independente em macOS 26 arm64 (`registry_preview/surface.rs`, `registry_preview/surface.m`, `registry_preview/host.rs` e `registry_preview/channel.js`). Restrinja `registry_preview/loopback.rs` a testes. Preserve a [prova de isolamento e os pacotes verificados](../../../docs/testes-e-qualidade.md#isolamento-da-prévia-externa-de-componentes). Revogue a sessão ao mudar de contexto ou revisar a instalação.
- [marketplace.rs](marketplace.rs), [toolkit.rs](toolkit.rs) — fontes públicas/aprovação ([formatos](../../marketplace/README.md)); catálogo fixo (`SKILLS`, MCPs), `agentToolkit`, `digest` e instalação.
- [plugins/](plugins/mod.rs) — plugins, skills e MCPs avulsos como um só tipo, `Package`. Ainda sem uso no app.
  - [format.rs](plugins/format.rs) lê e revisa um pacote. O que não é entregue ganha nome em `unsupported`. `read_package` guarda a entrada aceita do marketplace entre os arquivos (`ENTRY`), para o digest cobri-la: salve os arquivos só depois dele.
  - [store.rs](plugins/store.rs) guarda em `plugins-v1/`, nos dados do app, os arquivos por digest, os padrões, o estado de cada projeto e `data/<plugin>/`.
  - [active.rs](plugins/active.rs) decide o que está ligado, sem tocar no disco.
  - [assemble.rs](plugins/assemble.rs) monta `plugin-sessions/<digest>/` só com os itens ligados e limpa as pastas sem uso. Ela fica no cache do app, porque o caminho dos dados tem um espaço no macOS e quebraria hooks sem aspas.
- [shadcn_theme.rs](shadcn_theme.rs) — motor unificado (prévia, CSS, aplicação), com `shadcn_theme/`: [base_library.rs](shadcn_theme/base_library.rs), [project_css.rs](shadcn_theme/project_css.rs), [current.rs](shadcn_theme/current.rs), [import.rs](shadcn_theme/import.rs), [presets.rs](shadcn_theme/presets.rs) + [presets.json](shadcn_theme/presets.json), [plan.rs](shadcn_theme/plan.rs), [saved.rs](shadcn_theme/saved.rs), [sync.rs](shadcn_theme/sync.rs) e [studio.rs](shadcn_theme/studio.rs).

## Invariantes críticos

- **3 camadas e ortogonalidade (`mod.rs`):** preserve **Marca/Visual**, **Spec** (`proprietary-ds`, `shadcn-registry`, `npm-package`, `local-custom`) e **Primitivos** (`proprietary`, `radix-ui`, `base-ui`, `react-aria`, `native`), ortogonais aos **Variable Modes** (`editor/modes.rs`).
- **Prioridade e migração (`mod.rs`):** `.figmify/design-systems.json` vence `figmify.connect.json` (via `crate::acp::files`); falhas em `commit_design_systems` nunca divergem memória e disco. `is_retired_preset` migra legados para **shadcn/ui** com backup `.figmify/design-systems-backup-<id>.json` no 1º salvamento (`@cupertinoui` é registry).
- **IDs de referências (`mod.rs`):** novas referências usam `free_reference_id`, salvo [design_colors.rs](../workspace/web_app/design_colors.rs) (variável CSS), [ConnectColor.tsx](../../../src/design-system/ConnectColor.tsx) (`observed-<slug>`) e perfil em branco. Busque por `cssVar` + `id`; nunca renomeie IDs salvos.
- **Instalação explícita.** Cadastro e prévia não instalam pacotes no projeto. Use `shadcn_cli::exclusive(&state)` (`reserve_turn` e `node_modules`) em `add`, `init`, `build`, `install_design_skill` e `approve_marketplace_item`. Skill remota usa commit fixo e `toolkit::digest` antes de `toolkit::install_files`. `add` com pacotes e `init` exigem `InstallStore::allow` para a solicitação pendente, sem persistir a aprovação. `skill.offline` instala sem npm. Ao mudar `SKILLS[0]`, atualize a árvore e o `hash` via `digest()`.
- **Código 0 e `PACKAGE` (`shadcn_cli.rs`, `npx.rs`):** `shadcn add --yes` pode sair com 0 em sobrescrita; mantenha `"n"` contínuo e checagem de arquivos/pacotes. Ao alterar `PACKAGE`, sincronize `templates/web/stacks/shadcn/package.json`, `stacks/shadcn-base/package.json`, `--dry-run` e `presets.json`.
- **Registries e dados privados.** Exponha só os nomes de registries lidos de `components.json`, e omita URLs de erros da CLI. O cadastro ou a importação pode receber URL pública informada pela pessoa. `load_shadcn_registry_source` rejeita URLs HTTP autenticadas ou parametrizadas. Para fontes privadas, use namespace configurado, arquivo local ou JSON bruto. `.figmify/design-systems.json` cita nomes. Versões, commits, hashes e skill embutida ficam no Rust ou nos dados do app.
- **A sessão só recebe o que a pessoa ligou:** `assemble` relê cada plugin montado, confere os `SKILL.md` de toda a sessão e recusa se sobrar ou faltar um item. Mantenha essa conferência. Um lugar que o agente passe a ler sozinho entra em `PLACES` e, se não for entregue, em `UNSUPPORTED`, os dois em `format.rs`. No manifesto novo, `commands` e `agents` substituem a pasta padrão: declare todos os itens ligados ou nenhum. Ao mudar o que é gravado, aumente `LAYOUT`. Um script que grava na pasta do próprio plugin perde esses arquivos na próxima montagem: para isso existe `${CLAUDE_PLUGIN_DATA}`. As pastas de sessão ficam no cache do sistema, que pode ser esvaziado com uma sessão aberta: a próxima montagem as recria.
- **Temas e histórico.** `ThemeScope::Library` em **Desenvolvedor** ignora quadro e documento. MCP usa `Frame` com `allow_disk_sync = false`. Para sincronizar com código, exija uma revisão vigente e preserve a base de primitivas instalada. `apply_and_save_theme` só grava `.fig` sem edições pendentes e iguais ao disco, preserva a miniatura e devolve `PendingReason` para os demais. Desfazer/refazer chama `reconcile_theme_history` (`ThemeStep`). Salvar perfis passa por `profiles_saved(ws)` para preservar `pending.style`; a limpeza de `pending_theme_references` cabe a `Repository::apply` na troca de repositório ou recarga de perfis. `saved.rs` mantém `deny_unknown_fields`, limite de 1 MiB e `SessionThemes`.
- **Tokens e guia.** `TokenBaseline` registra o que o agente recebeu, com `codeToken` ausente para vínculos manuais. O agente devolve as diferenças e o frontend completa a resposta a partir da baseline. `guide.rs` lê até 512 KiB de `DESIGN.md` e encapsula até 6.000 caracteres no JSON `styleReference`. [tokenConfig.ts](../../../src/lib/tokenConfig.ts)

## Validação e skill

Use [`design-system-and-shadcn-toolkit`](../../../.agents/skills/design-system-and-shadcn-toolkit/SKILL.md) ao alterar perfis, CLI/registries ou `toolkit.rs`.

```bash
pnpm test:rust
pnpm check:harness
```
