# Escolhas, aprovações e chaves dos plugins do agente

Detalhes de `src-tauri/src/design_systems/plugins/`. O mapa e as regras gerais ficam no [AGENTS.md do módulo](../../../../src-tauri/src/design_systems/AGENTS.md).

## Escolhas, conexão e padrão

Valem para [project.rs](../../../../src-tauri/src/design_systems/plugins/project.rs), que faz toda mudança por `Place`.

- A escolha vai para o repositório dentro de `update_project`. Ela não é confiável: ao desligar um item, tire-o também de `Approval::on`.
- Uma aprovação vale só para o que a tela mostrou: recuse outro digest (`set_items`, `set_key`), projeto ou perfil, ou um item fora de `Seen` (`connect`, `follow`).
- Mudar um item nunca grava como desligado outro que espera revisão.
- A conexão (`connected`) é do par perfil e padrão, porque o repositório controla os dois.
- `customized` marca o perfil que não volta ao padrão se a escolha sumir.
- `seen_defaults` guarda o digest que o perfil viu de cada padrão conectado (`see_connected`): outro é uma atualização (`has_update`), que só a pessoa responde (`answer_update`). O valor do Braid, os itens do repositório e as chaves ficam fora disso.
- Essa resposta, `follow` e `set_key` levam o projeto e o perfil da tela (`check_shown`), porque dois podem ter o mesmo padrão.
- `accept_builtin` aprova a versão do app no padrão e só mantém ligado o que já estava.
- Não aninhe `update_*`: a trava não é reentrante.

## O que é adicionado à mão

[by_hand.rs](../../../../src-tauri/src/design_systems/plugins/by_hand.rs) atende `review_custom_package`. Ele produz os arquivos e a aprovação, e `review.rs` faz o resto: token, nomes, conflitos e gravação.

- `Approval::by_hand` diz a origem (`Npm`, `Remote` ou `Repository`), separado de `listed`. Por isso o pacote não entra na busca por versões novas. `is_same` decide se uma nova inclusão é a mesma origem, e a revisão abre como atualização. O nome de um remoto é da pessoa: dois podem ter o mesmo endereço.
- A ordem é: conferências sem rede (`check`), conexão com o padrão e, por último, npm ou GitHub (`find`).
- O erro é `{ field, message }` (`Refused`), para a tela pôr o texto ao lado do campo. Ele nunca repete o que foi digitado, que pode ser uma chave no campo errado, nem o erro de `pin.rs`, que cita o pacote. A exceção é o nome de um item já instalado. `is_credential_text` também confere o pacote, antes do npm, e o nome do remoto, que vai para o repositório.
- `accepts` confere a forma ao carregar o que foi salvo, porque os dados do app não provam a revisão. O detector de credenciais e os nomes reservados pelas ofertas ficam fora dela: mudam com o app e tirariam da pessoa o que ela aprovou.
- [credentials.rs](../../../../src-tauri/src/design_systems/plugins/by_hand/credentials.rs) estima o que parece credencial nos argumentos. Ao mudar uma regra, inclua no teste um caso recusado e um comum que passa. Monte com `concat!` um token no formato de um serviço, porque o GitHub bloqueia o push do texto inteiro. Não reaproveite o `redact_secrets` do `dev_server`: ele corta o texto e trata `--max-tokens=100` como segredo.
- Cada cabeçalho vira uma variável com o prefixo `HEADER_`, para nunca citar uma que o agente já tenha.

## Chaves no cofre do sistema

[secrets.rs](../../../../src-tauri/src/design_systems/plugins/secrets.rs) guarda uma chave por variável de cada MCP. Os dados do app só têm os nomes, em `Approval::keys`.

### De quem é uma chave

- O id é o SHA-256 de uma lista em JSON com o lugar da aprovação (projeto e perfil, ou padrão), o pacote, o digest, o servidor e a variável. Ele não mostra o caminho do projeto. Um campo novo entra na lista, nunca em um texto concatenado.
- O lugar é o da aprovação que vale (`Current::key_scope`), e não o da tela. Um projeto não grava a chave de um pacote do padrão, que chegaria aos outros projetos: a pessoa a informa em **Configurações**.
- Um MCP do `.mcp.json` só pode ter chave depois de incluído e enquanto o hash corresponder. Confira `pin::repository_key_refusal` ao gravar e ao montar a sessão. Só aceite destino remoto fixo ou o próprio pacote npm com versão exata iniciado diretamente por `npx`. Arquivos do projeto ficam de fora. Um cujo comando é um destes programas, que leem arquivos do projeto aberto, também não (`pin::key_refusal`): `bunx`, `pnpx`, `bun`, `deno`, `npm`, `pnpm`, `yarn` e `uv run`. Para scripts citados por um plugin, `cited::uses` avisa sobre possíveis downloads sem bloquear a chave. A análise textual pode perder comandos montados pelo script. `SetupItem::key_refusal` leva o motivo à tela.
- O serviço no cofre tem o nome de `APP_DATA_DIR`. Para que uma cópia do app não veja as chaves da pessoa, troque esse nome: mudar só o `identifier` do Tauri ou o `HOME` não basta.

### Quando o cofre é chamado

- O cofre pode abrir um diálogo do sistema. Chame-o em `spawn_blocking`, sem as travas do workspace e do armazenamento de plugins. Onde nenhum nome está salvo, não o chame.
- Só `read_keys` lê valores para uso, antes de `session/new` e só para os servidores que vão. As telas, a revisão e `get_agent_delivery` usam os nomes.
- `server_json` continua o único lugar que preenche variáveis. A chave do cofre vence `config.env` e pode ter o nome da credencial de um provedor, porque a pessoa a digitou para aquele servidor.
- Uma chave que sumiu do cofre deixa o MCP fora com `Falta a variável X.`, e nunca vira o valor padrão ou o de `config.env`. Um cofre bloqueado tem um motivo próprio (`MissingInput::Vault`). Nos dois casos, o servidor entra em `AcpSessionInfo::failed`.

### Mudanças de aprovação

- `PluginStore::move_keys` compara os nomes de antes e de depois em toda mudança de `update_default` e `update_project`. As cópias são feitas antes de salvar: se uma falhar, nada muda. As chaves antigas saem só depois de salvar, e uma falha ao apagar não desfaz a mudança.
- As cópias do app serializam a gravação dos arquivos, mas soltam a trava antes de acessar o cofre. Para apagar o que sobrou ou desfazer, use `remove_unnamed`: ele relê os nomes salvos e deixa a chave que ainda tem nome ou que ninguém consegue conferir. Resta o instante entre essa leitura e a remoção, porque a trava não pode ficar presa durante o cofre.
- `set_key` sempre chama `note_key` depois de gravar, porque o pacote pode ter saído enquanto o cofre perguntava. Ao remover, ele lê de novo: o macOS não informa quando não apagou.
- O que tem de acontecer junto com a gravação, como a escolha no repositório, vai no último passo de `update_project_from`, depois das cópias.
- Quem troca uma aprovação usa `Place::carried` para dizer quais nomes seguem. Só segue o servidor que `changes.rs` não marca como novo ou editado, com os arquivos que ele usa. Um que cita a pasta do plugin ou a dos dados pode carregar qualquer arquivo do pacote, e perde a chave quando um deles muda, menos `.md` e os arquivos que definem os itens (`has_other_code`). Sem os arquivos aprovados, nenhuma chave segue. A revisão usa a mesma regra (`kept_keys`).
- `DefaultSet::digest` não inclui os nomes: informar uma chave não é uma atualização do padrão.

### O código que recebe a chave

- Sem chave, o `npx` de um plugin toma a pasta da sessão por projeto, mas o cache da pessoa e o `node` do projeto ainda podem mudar o que roda.
- Com chave, `server_json` recusa o envio direto ao `npx`. Em [keyed.rs](../../../../src-tauri/src/acp/keyed.rs), prepare somente os pacotes com versão exata em uma pasta temporária antes de iniciar o agente, sem entregar chaves nem argumentos do servidor ao npm. Reutilize só os downloads no cache privado do Braid por conjunto de versões. Mantenha a trava de `Downloads` durante a instalação e a sessão, para que a limpeza depois de sete dias sem uso preserve conexões de todas as cópias do app. Consulte o cache anterior só em modo offline. A pasta de execução é nova a cada conexão. Resolva o Node.js fora do projeto. O agente inicia o arquivo do pacote na pasta do projeto com ambos os caminhos absolutos. Se falhar, deixe o MCP de fora.
- Em `store::read_up_to`, recuse links ao abrir o último componente. Ainda pode haver troca de uma pasta superior entre a conferência e a abertura.
- O adaptador do agente também recebe as chaves. O que o Braid instalou inicia fora do projeto (`agent_command`, em [acp](../../../../src-tauri/src/acp/AGENTS.md)).
- A pasta do npm para plugins sem chave fica na sessão porque `SessionFolder::place` confere o conteúdo a cada conexão. O npm também a passa ao MCP como `npm_config_prefix`, e um `npm install -g` dele gravaria nela.
- Um MCP do repositório com chave usa a mesma instalação temporária que um plugin. Sem chave, continua como o repositório configurou. `ProjectState::repository_keys` guarda só os nomes por perfil e servidor. O hash de `repository` entra no id do cofre junto com o projeto, o perfil, o servidor e a variável. Ao retirar a inclusão ou aprovar outro hash, retire os nomes de todos os perfis antes de calcular as cópias. Nunca transfira chaves entre definições do repositório. Os outros limites estão no [README do marketplace](../../../../src-tauri/marketplace/README.md#revisão-de-um-plugin).

### Valores e erros

- O valor é salvo como foi digitado. Recuse, ao salvar, quebras de linha, caracteres de controle, `${` (também o que se forma com o texto do autor, em `takes_value`) e mais de 1.280 unidades UTF-16, o limite do Windows.
- Só `NoEntry` é uma chave ausente. Os outros erros são de acesso: o macOS informa uma recusa como `PlatformFailure`. Troque cada erro por um texto do app, porque `BadEncoding` leva os bytes do valor.
- `Key` não tem `Debug`. Os valores lidos também entram em `Connection::secrets`, que os oculta nos erros do agente a partir de 4 caracteres.
- Use `MemoryVault` nos testes de plugins. O teste de `SystemVault` só usa uma entrada simulada do `keyring` em memória. O acesso nativo fica fora da compilação de testes. Nunca use o cofre real.
