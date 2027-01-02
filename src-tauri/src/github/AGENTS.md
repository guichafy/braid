# src-tauri/src/github — Conta e API do GitHub

Conversa com o `github.com` em nome da pessoa. Um projeto sem ligação com o GitHub não faz nenhum pedido de rede.

## Mapa do módulo

- [mod.rs](mod.rs) — `Repo` (dono e nome conferidos) e `Token`.
- [api.rs](api.rs) — `Api` (REST e GraphQL), `Refusal` e a mensagem de cada recusa.

## Invariantes críticos

- **Endereço:** o texto de um repositório pode vir do `.git/config` de um projeto baixado. Ele só vira `Repo` por `Repo::parse`, também ao ser lido do disco, e o endereço usado é sempre o de `address()`. O GitHub não diferencia maiúsculas de minúsculas em dono e nome, mas a comparação de `Repo` diferencia.
- **Token:** `Token` não tem `Debug`, `Serialize` nem `Clone`. Nunca o coloque em argumento de processo, arquivo, log, erro ou resposta de IPC. Só quem faz o pedido lê `as_str`.
- **Texto do GitHub é dado:** o motivo de uma recusa passa por `reason`, que deixa uma linha de até 300 caracteres, sem caractere de controle e sem o token. Não mostre outro texto de erro da API sem o mesmo cuidado.
- **Pedidos:** versão fixa da API, sem seguir redirecionamento, até 30 segundos e 8 MiB por resposta. Nunca segure a trava do workspace nem a do turno durante um pedido.
- **Testes:** usam `Api::at` com um servidor em `127.0.0.1` e ficam em `--ignored`. Nenhum acessa o GitHub real, o `gh` instalado ou uma credencial.

## Validação e skill

Use a skill [`tauri-ipc-command`](../../../.agents/skills/tauri-ipc-command/SKILL.md) ao criar comandos deste módulo.

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
