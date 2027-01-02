---
name: mcp-server-and-acp-change
description: >-
  Protocolo ponta a ponta para adicionar ou alterar ferramentas no servidor MCP
  embutido (src-tauri/src/mcp_server/), provedores/sessões ACP
  (src-tauri/src/acp/), isolamento de permissões ou prompts de turno. Inclui
  receita de dogfooding do servidor MCP local.
---

# Alterar servidor MCP embutido e integração ACP

Garante separação rígida de privilégios entre **Designer** e **Tarefas**, compatibilidade multi-provedor (**Devin CLI**, **Claude Code**, **Codex** e **Personalizado**) e higiene de schemas MCP.

## Antes de editar

Leia [src-tauri/src/mcp_server/AGENTS.md](../../../src-tauri/src/mcp_server/AGENTS.md) e [src-tauri/src/acp/AGENTS.md](../../../src-tauri/src/acp/AGENTS.md).

## Passo a passo

1. **Defina o nível de acesso da ferramenta MCP (`src-tauri/src/mcp_server/mod.rs`):**
   - **Leitura (`Access::ReadOnly`):** disponível em Designer, com ou sem a ponte ao vivo. A CLI externa só recebe as de `ALLOWED`. Nunca faz chamadas de rede nem altera disco/Canvas.
   - **Tarefas (`Access::Code`):** só as ferramentas de `CODE_TOOLS`, a lista fixa que vale em `tools/list`, na chamada por stdio e na ponte. As cinco primeiras também respondem pelo snapshot. Uma ferramenta de leitura nova não entra nela sozinha. Para decidir:
     1. O dado vem do Figma, liga o Figma ao código ou compara os dois? Se não, ela fica fora. O shadcn e o Chrome DevTools [respondem pelo resto](../../../docs/code-e-agente.md#quem-responde-pelo-quê).
     2. Uma das oito pode trazer o dado em um campo? Prefira o campo, como `tokenDrift` e `savedLinks`.
     3. Se ela entrar, inclua o nome em `CODE_TOOLS`. As cinco primeiras posições são as do snapshot, então o que precisa da ponte ao vivo vem depois.
     4. Revise os textos: a descrição da ferramenta, que diz o que ela traz sem mandar consultar antes de escrever, as `instructions` de `initialize_result`, se o assunto for novo, e [turn.rs](../../../src-tauri/src/acp/turn.rs), que só cita ferramentas presentes na sessão.
     5. Atualize `EIGHT` nos testes do módulo, a contagem em `acp_diagnostic.rs` e a tabela de [Quem responde pelo quê](../../../docs/code-e-agente.md#quem-responde-pelo-quê).
   - **Escrita no Canvas (`Access::Canvas`):** disponível apenas durante um turno de Design (`CanvasAccess` guard ativo). Toda mutação passa por `crate::editor` (`EditorOp` + `HistoryStack` + `library.rs`), usa rótulos `"Agente: ..."` e respeita o teto de 128 camadas por transação. `save_fig_document` fica restrita a `Access::Standalone`, e `apply_shadcn_theme` no MCP força `allow_disk_sync = false`.
   - **Comparação visual em Tarefas:** apenas `compare_preview_to_figma` com `{}` sob `browser::visual_review::Gate` (máx. 6 chamadas por pedido).

2. **Preserve compatibilidade de schema e protocolo:**
   - Negocie `SUPPORTED_MCP_PROTOCOL_VERSIONS` (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`) e mantenha `initialize.instructions` conciso e fiel às ferramentas disponíveis.
   - Evite `oneOf`/`anyOf` em itens de array como `compose_frame.elements` (compatibilidade com Codex/OpenAI e Claude) e declare `additionalProperties` explícito em mapas livres (ex.: `variantProps`).

3. **Alinhe o cliente ACP, prompts e segurança (`src-tauri/src/acp/`):**
   - Em `Mode::Design`, mantenha escrita em disco bloqueada (`fs.writeTextFile = false`, `disallowedTools` no Claude Code, `read-only` no Codex).
   - Todo acesso a arquivos relativos ao repositório passa por [files.rs](../../../src-tauri/src/acp/files.rs) (comparação Unicode-safe `is_protected` contra `.git`, `.ssh`, `.devin`, `.cognition`, `.claude`, `.codex`, `.vscode`, `.mcp.json`).
   - Nunca encaminhe `env`, tokens (`BRAID_MCP_BRIDGE_TOKEN`), URLs/argumentos de MCP ou `_meta` arbitrário para a UI, logs ou [details.rs](../../../src-tauri/src/acp/details.rs)/[inventory.rs](../../../src-tauri/src/acp/inventory.rs).
   - **Isolamento:** toda conexão local de Devin, Claude Code e Codex passa por `isolation::prepare`, e todo comando que inicia o Devin confere o repositório antes (`devin_repository::confirm` ou, com a sessão aberta, `is_still`). Ao mudar argumentos, ambiente ou versão de um adaptador, confira com `node scripts/check-agent-isolation.mjs`, que abre os agentes instalados.
   - **Ciclo da sessão:** siga [session-lifecycle.md](references/session-lifecycle.md) ao mudar conexão, retomada, cancelamento, encerramento, falhas, fila ou perguntas, e rode `pnpm test:agents`. Rode-o também ao mudar a versão de um adaptador.
   - **Itens da sessão:** só `plugins::plan` decide o que vai ao agente, para a conexão e para **O que o agente recebe**. `AcpSessionInfo::sent` só tem o que foi enviado, e os prompts citam apenas isso.
   - Ao mudar o que chega ou deixa de chegar a um agente, atualize [O que a sessão não lê](../../../docs/code-e-agente.md#o-que-a-sessão-não-lê).
   - Se a nova ferramenta mudar o fluxo de Designer ou Tarefas, atualize [turn.rs](../../../src-tauri/src/acp/turn.rs) e, se alterar a contagem de ferramentas anunciadas, atualize [src-tauri/src/mcp_server/AGENTS.md](../../../src-tauri/src/mcp_server/AGENTS.md), [README.md](../../../README.md), [README.pt-BR.md](../../../README.pt-BR.md) e [docs/code-e-agente.md](../../../docs/code-e-agente.md) (verificado por `pnpm check:harness`).

4. **Dogfooding local do servidor MCP (diagnóstico sob demanda):**
   - Para testar manualmente handshake `initialize`, `tools/list` ou inspecionar um snapshot de workspace sem subir a UI:

```bash
cargo build --manifest-path src-tauri/Cargo.toml --locked --bin braid
# Modo somente leitura contra um snapshot JSON de teste:
printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}\n{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n' \
  | ./src-tauri/target/debug/braid --mcp-server /caminho/snapshot.json --read-only
```

## Validação

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
