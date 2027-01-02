# src-tauri/src/github — Conta e API do GitHub

Conversa com o `github.com` em nome da pessoa. Um projeto sem ligação com o GitHub não faz nenhum pedido de rede.

## Mapa do módulo

- [mod.rs](mod.rs) — `Repo` (dono e nome conferidos) e `Token`.
- [account.rs](account.rs) — `token`, com o login do GitHub CLI (`gh`), e `github_account`, a conta que a tela mostra.
- [api.rs](api.rs) — `Api` (REST e GraphQL), `Refusal` e a mensagem de cada recusa.

## Invariantes críticos

- **Endereço:** o texto de um repositório pode vir do `.git/config` de um projeto baixado. Ele só vira `Repo` por `Repo::parse`, também ao ser lido do disco, e o endereço usado é sempre o de `address()`. O GitHub não diferencia maiúsculas de minúsculas em dono e nome, mas a comparação de `Repo` diferencia.
- **Token:** `Token` não tem `Debug`, `Serialize` nem `Clone`. Nunca o coloque em argumento de processo, arquivo, log, erro ou resposta de IPC. Só quem faz o pedido lê `as_str`. Ele é pedido ao `gh` a cada operação e não é guardado: chame `token(projeto)` na hora.
- **GitHub CLI:** um `gh` de dentro do projeto nunca roda. O processo começa em uma pasta temporária vazia, com o ambiente da pessoa (o `gh` precisa dele para abrir o cofre) e o `PATH` sem as pastas do projeto. O Braid espera 10 segundos, mas não interrompe o `gh`, que pode estar renovando a credencial: parar no meio pode perder o login da pessoa. O processo segue sozinho por até 5 minutos. A saída de erro é descartada. Sem token é `SignedOut`, mas um `gh` que demora ou não inicia é erro.
- **Texto do GitHub é dado:** o motivo de uma recusa passa por `Token::hidden_in`, que deixa uma linha de até 300 caracteres, sem caractere de controle ou invisível e sem o token, com `…` quando corta. Não mostre outro texto de erro da API sem o mesmo cuidado.
- **Limites:** o GitHub avisa pelo status 429, por um cabeçalho ou só no texto, e o GraphQL pode avisar com 200. Tudo isso vira `Refusal::Limit`. Sem um horário, a espera é de um minuto.
- **Pedidos:** versão fixa da API, sem seguir redirecionamento, até 30 segundos e 8 MiB por resposta. Nunca segure a trava do workspace nem a do turno durante um pedido.
- **Testes:** os de pedidos usam `Api::at` com um servidor em `127.0.0.1` e ficam em `--ignored`. Os da conta usam um `gh` simulado em uma pasta temporária. Nenhum acessa o GitHub real, o `gh` instalado ou uma credencial.

## Validação e skill

Use a skill [`tauri-ipc-command`](../../../.agents/skills/tauri-ipc-command/SKILL.md) ao criar comandos deste módulo.

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
