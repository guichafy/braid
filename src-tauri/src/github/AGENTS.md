# src-tauri/src/github — Conta, API e ligação com o GitHub

Conversa com o `github.com` em nome da pessoa. Um projeto sem ligação com o GitHub não faz nenhum pedido de rede. As únicas exceções são `github_account`, `github_repository` e `connect_github`, que só rodam quando a pessoa pede. A oferta (`github_connect_offer`) e a leitura da ligação (`github_connection`) não fazem pedidos.

## Mapa do módulo

- [mod.rs](mod.rs) — `Repo` (dono e nome conferidos) e `Token`.
- [account.rs](account.rs) — `token`, com o login do GitHub CLI (`gh`), e `github_account`, a conta que a tela mostra.
- [api.rs](api.rs) — `Api` (REST e GraphQL), `Refusal` e a mensagem de cada recusa.
- [connection.rs](connection.rs) — a oferta, criar ou ligar o repositório, o primeiro envio, `connection_of` e `open`, que as operações de um projeto ligado chamam.

## Invariantes críticos

- **Endereço:** o texto de um repositório pode vir do `.git/config` de um projeto baixado. Ele só vira `Repo` por `Repo::parse`, também ao ser lido do disco, e o endereço usado é sempre o de `address()`. O GitHub não diferencia maiúsculas de minúsculas em dono e nome, mas a comparação de `Repo` diferencia.
- **Token:** `Token` não tem `Debug`, `Serialize` nem `Clone`. Nunca o coloque em argumento de processo, arquivo, log, erro ou resposta de IPC. Só quem faz o pedido lê `as_str`. Ele é pedido ao `gh` a cada operação e não é guardado: chame `token(projeto)` na hora.
- **GitHub CLI:** um `gh` de dentro do projeto nunca roda. O processo começa em uma pasta temporária vazia, com o ambiente da pessoa (o `gh` precisa dele para abrir o cofre) e o `PATH` sem as pastas do projeto. O Braid espera 10 segundos, mas não interrompe o `gh`, que pode estar renovando a credencial: parar no meio pode perder o login da pessoa. O processo segue sozinho por até 5 minutos. A saída de erro é descartada. Sem token é `SignedOut`, mas um `gh` que demora ou não inicia é erro.
- **Texto do GitHub é dado:** o motivo de uma recusa passa por `Token::hidden_in`, que deixa uma linha de até 300 caracteres, sem caractere de controle ou invisível e sem o token, com `…` quando corta. Não mostre outro texto de erro da API sem o mesmo cuidado.
- **Limites:** o GitHub avisa pelo status 429, por um cabeçalho ou só no texto, e o GraphQL pode avisar com 200. Tudo isso vira `Refusal::Limit`. Sem um horário, a espera é de um minuto.
- **Oferta:** só vai ao GitHub o commit da branch que a oferta mostrou, com a `revision` dela conferida antes de qualquer pedido. Se a branch principal de lá tem outro nome, ela é comparada e nunca enviada. A oferta lê o histórico sem o commit-graph, como o `push`, porque esse arquivo do repositório pode esconder commits, e recusa um clone raso, que não mostra tudo.
- **Quem vai ver:** `github_repository` mostra a visibilidade de um repositório existente, e a tela devolve essa resposta em `connect_github`. Se ela mudou, a ligação é recusada antes de qualquer `fetch` ou `push`.
- **Conta:** quem conecta diz a conta que viu, e `open` confere a da ligação. Com outra no `gh`, nada é criado nem enviado.
- **Falha no meio:** a ordem é repositório, envio, remoto no `.git/config` e, por último, `github-v1.json`. Uma falha antes de gravar o remoto mantém a oferta válida. Se só o `github-v1.json` falhar, o remoto já mudou a `revision`, e a pessoa confere a oferta de novo. Nos dois casos, tentar com o mesmo nome encontra o repositório que já foi criado. Ele só é aceito com a mesma visibilidade e vazio, se foi criado há menos de uma hora, ou com o commit da oferta na branch principal. Nada é apagado no GitHub.
- **Envio recusado:** se a branch principal já existe no GitHub e as regras dela recusam o `push`, o projeto fica ligado, com `sent_at` vazio e a referência remota no commit de lá. Em um repositório vazio, a recusa é erro e nada é guardado.
- **Ligação:** fica em `github-v1.json`, nos dados do app, pelo caminho canônico do projeto. No `.git/config`, um projeto baixado escolheria para onde enviar. O arquivo danificado é erro, nunca uma lista vazia. Toda mudança passa por `change`. `sent_at` vazio diz que uma das branches principais tem commits que a outra não tem.
- **Pedidos:** versão fixa da API, sem seguir redirecionamento, até 30 segundos e 8 MiB por resposta. Nunca segure a trava do workspace nem a do turno durante um pedido.
- **Testes:** os de pedidos usam `Api::at` com um servidor em `127.0.0.1` e ficam em `--ignored`. Os da conta usam um `gh` simulado em uma pasta temporária. Os da ligação usam um GitHub simulado (`Hub`) e repositórios locais: só `connect_in` recebe o endereço do Git. Nenhum acessa o GitHub real, o `gh` instalado ou uma credencial.

## Validação e skill

Use a skill [`tauri-ipc-command`](../../../.agents/skills/tauri-ipc-command/SKILL.md) ao criar comandos deste módulo.

Siga a [validação local](../../../AGENTS.md#validação) com `pnpm test:affected`.
