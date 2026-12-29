---
name: design-system-and-shadcn-toolkit
description: >-
  Protocolo para alterar perfis multi-Design System em 3 camadas, foco
  shadcn/ui (Radix e Base UI), biblioteca nativa Biblioteca.ds.fig, CLI do
  shadcn, catálogo de registries, Code Connect ou skills/MCPs em
  src-tauri/src/design_systems/, src-tauri/src/figma/shadcn_kit/,
  src-tauri/src/code_connect/ e src/design-system/.
---

# Alterar Design Systems, Registries shadcn e Toolkit

Garante integridade de segurança, isolamento de rede e paridade entre Radix UI e Base UI no ecossistema shadcn/ui do Braid.

## Antes de editar

Leia [src-tauri/src/design_systems/AGENTS.md](../../../src-tauri/src/design_systems/AGENTS.md), [src-tauri/src/code_connect/AGENTS.md](../../../src-tauri/src/code_connect/AGENTS.md) e [src/design-system/AGENTS.md](../../../src/design-system/AGENTS.md).

## Checklist de invariantes

1. **Modelo em 3 camadas e perfis aposentados (`design_systems/mod.rs`):**
   - Preserve a separação: **Marca/Visual** vs **Arquitetura/Spec** (`proprietary-ds`, `shadcn-registry`, `npm-package`, `local-custom`) vs **Primitivos** (`proprietary`, `radix-ui`, `base-ui`, `react-aria`, `native`), sempre ortogonal aos Variable Modes (`editor/modes.rs`).
   - Os perfis incluídos são apenas `shadcn-ui` (Radix) e `shadcn-base-ui` (Base UI). Nunca reintroduza `Banco Laranja`, `Acme`, `Material Design 3` ou `Cupertino UI` como presets (`is_retired_preset`); Cupertino é o registry `@cupertinoui`.

2. **CLI do shadcn e catálogo de registries (`shadcn.rs`, `shadcn_cli.rs`, `npx.rs`):**
   - Toda execução da CLI vive em `shadcn_cli.rs` via `npx.rs` (pasta neutra, `PATH` sem pastas do repositório, timeout e resposta `"n"` contínua — lembre que `shadcn add --yes` retorna código 0 mesmo abortando sem resposta).
   - Ao alterar `shadcn_cli::PACKAGE`, atualize também [templates/web/stacks/shadcn/package.json](../../../src-tauri/templates/web/stacks/shadcn/package.json) **e** [templates/web/stacks/shadcn-base/package.json](../../../src-tauri/templates/web/stacks/shadcn-base/package.json), conferindo o formato de `--dry-run`.
   - `add` com pacotes e `init` exigem `InstallStore::allow` (consentimento por ação, não persistido) + `reserve_turn` + trava `node_modules`.
   - **Endereços ficam no backend:** a UI envia/recebe só nomes de registries. Sanitize mensagens de erro da CLI que trazem a URL da origem antes de retornar à interface.
   - **Código de registry é texto:** no frontend ([RegistryCatalog.tsx](../../../src/design-system/RegistryCatalog.tsx), [ShadcnRegistries.tsx](../../../src/design-system/ShadcnRegistries.tsx)), exiba código e `docs` como texto puro (sem `dangerouslySetInnerHTML` nem execução) e só consulte a rede mediante clique explícito.

3. **Plugins, skills e MCPs do agente (`plugins/`, `marketplace.rs`, `offers.rs`):**
   - `.braid/design-systems.json` guarda apenas nomes. Versões, commits e hashes do que o app oferece ficam em `offers.rs`, e os do que a pessoa aprova, nos dados do app.
   - Ao atualizar um commit de skill em `offers.rs`, releia todos os arquivos baixados e atualize `hash` com `digest()` real. A aprovação guarda os arquivos no `PluginStore`, nos dados do app, e nunca grava no repositório.
   - O repositório não é confiável: um nome que ele cita só vale depois da revisão neste computador, e a conexão é do par perfil e padrão. Toda aprovação leva o digest do que a tela mostrou e é recusada se ele mudou.
   - Mude escolhas e aprovações só por `Place` (`plugins/project.rs`) e pelos `update_*` do `PluginStore`. Desligar um item retira a aprovação.
   - Antes de mudar escolhas, aprovações, o padrão ou as chaves dos MCPs (`plugins/secrets.rs`), leia as [regras dos plugins do agente](references/agent-plugins.md). Um valor do cofre nunca vai para tela, log ou erro, e nenhum teste usa o cofre real.
   - Um item ruim ou um estado danificado fica fora com o motivo e nunca impede a conexão. Teste os dois casos.
   - Ao mudar um estado ou uma ação da aba, atualize o [guia de uso](../../../docs/guia-de-uso.md#plugins-de-cada-design-system), inclusive a lista do que ainda não está disponível.

4. **Temas shadcn e Code Connect (`shadcn_theme.rs`, `code_connect/`):**
   - Sincronização em disco (`allow_disk_sync = true`) só ocorre via ação explícita na UI, nunca pelo MCP de Design (`allow_disk_sync = false`).
   - Preserve a precedência de props documentada no [contrato do Code Connect](../../../src-tauri/src/code_connect/AGENTS.md#invariantes-críticos).

## Validação

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`. A pipeline cobre a instalação dos templates com `pnpm test:template`.
