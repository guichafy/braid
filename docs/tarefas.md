# Tarefas

Uma tarefa é uma mudança no projeto, com conversa, branch do Git e cópia do projeto próprias. Você trabalha na cópia enquanto a pasta do projeto fica como está. No fim, **Concluir** leva o resultado para o projeto em um commit, e **Descartar** joga tudo fora.

As tarefas ficam no painel esquerdo de **Tarefas**. **Conversa livre**, no fim da lista, é a conversa na própria pasta do projeto.

## Criar e começar

1. **Nova tarefa** abre um rascunho com título, descrição e contexto (telas, camadas e componentes). **Salvar rascunho** não muda o projeto. Antes de fechar, o Braid cita os rascunhos com algo por salvar.
2. **Começar** pede o que faltar:
   - **Iniciar Git**, se o projeto ainda não tem um commit. A tela lista os arquivos do primeiro commit e o que fica de fora. Sem um `.gitignore`, o Braid cria um. Se faltar o nome ou o e-mail dos commits, a tela pede os dois, também em um repositório que já tem commits, e o Braid grava só o que falta, e só neste repositório.
   - **Salvar e continuar**, se há um `.fig` da pasta por salvar.
   - As alterações sem commit: **Levar para a tarefa** ou **Começar sem elas**. Nos dois casos, a pasta não muda.
   - **Arquivos locais para copiar**: arquivos que o Git ignora ou que o Braid não põe em commit, como um `.env.local`. Só vai o que você marcar. A lista só tem arquivos que não estão na branch: um `.env` que já está no Git vai na versão do último commit.
3. O Braid cria a branch `braid/<título>-<id>` a partir da branch em que a pasta está, faz a cópia e abre a tarefa. Essa branch de origem é a **base** da tarefa, como as telas dizem.

### Levar o que a conversa livre mudou

Depois de um pedido da **Conversa livre** que mudou arquivos, o chat mostra **Criar tarefa com estas alterações**. O botão abre um rascunho em branco, ou o de **Nova tarefa** que ainda tem texto por salvar, e **Começar** já vem com **Levar para a tarefa** marcado. Vai tudo o que está sem commit na pasta, e não só o que aquele pedido mudou. Se você salvar o rascunho para começar depois, a tela volta a perguntar.

### A cópia

A cópia ocupa espaço em disco e não vem com `node_modules`: ela instala as próprias dependências, em **Rodar projeto**. Ela usa os plugins, as chaves e as skills do projeto. Os arquivos de `.braid/` que estão fora do Git vão junto.

## Trabalhar

A prévia do app, **Arquivos** e o **Canvas** mostram a cópia da tarefa. Use **Tarefas** para voltar à lista sem fechar a cópia. A busca filtra pelo título, pela branch e pelo nome do agente. O ícone indica o agente do último pedido registrado ou uma conversa sem tipo.

Abrir uma tarefa ou a **Conversa livre** para o app que está rodando, e concluir ou descartar a tarefa aberta também. O da outra pasta não sobe sozinho, nem com as dependências já instaladas: use **Rodar projeto**.

Abra a tarefa para voltar à conversa. Em **Chat**, escolha **Design**, **Apresentação** ou **Código** ao lado do clipe. Mudar o agente preserva o rascunho de cada um. O chat mostra o pedido em andamento ou o último resultado do agente. **Histórico** reúne as mensagens dos agentes da tarefa em ordem de envio. Cada agente continua sua própria sessão. Para fornecer uma mensagem a outro agente, selecione o destinatário, abra **Histórico** e use a seta ao lado do pedido ou da resposta. Os anexos do pedido anterior ficam de fora. Os agentes recebem o título da tarefa e os caminhos dos documentos abertos na cópia. A descrição e as camadas sugeridas só acompanham o pedido se você enviar o texto ou anexar a seleção.

### Arquivos e contexto

Expanda o nome do projeto abaixo da mensagem. **Design** reúne os documentos do Canvas e **Apresentação** reúne os arquivos de slides, como `Reunião.slides.fig`. O agente de Apresentação recebe instruções para criar um frame 16∶9 por slide. Escolha um documento para ver o Canvas, as camadas e os atributos da seleção. **Aplicação** abre as pastas do repositório e permite conferir o código. O Braid procura os `.fig` na raiz, em `design/`, `apresentacoes/` e `apresentações/`. Para documentos novos criados pelo agente na tarefa, usa a pasta correspondente quando existe e a raiz nos demais casos. Os arquivos existentes permanecem no lugar. Recolha a árvore para dar mais espaço ao chat.

Em **Apresentação**, use **Criar apresentação**. O primeiro frame mede 1600 × 900. Salve o documento com a extensão `.slides.fig`. Em **Apresentar slides**, use as setas para percorrer os frames visíveis de primeiro nível, na ordem das páginas. **Esc** fecha a apresentação.

### Acessos por agente

Use o controle de acessos ao lado de cada grupo. As preferências de edição, MCP do Braid e confirmação de envio ficam neste computador, por projeto e agente. Salvar encerra a conexão desse agente na janela atual. Em outra janela já aberta, reabra a tarefa para carregar as preferências novas.

O MCP de Design edita documentos de design e o de Apresentação edita os slides. Ambos podem consultar o Canvas do projeto. Sem MCP, esses agentes ficam em consulta por texto. Código trabalha nos arquivos da cópia e tem acesso de leitura ao Canvas pelo MCP. Em modo de leitura, o Braid bloqueia gravações pelas suas ferramentas e recusa pedidos de permissão do agente. O terminal próprio do Devin ou de um executável ACP personalizado depende do isolamento do provedor.

### Anexos

Use o clipe junto ao arquivo para anexá-lo. O clipe do campo de mensagem inclui camadas internas, componentes e ícones da biblioteca. Para um `.fig`, o Braid prepara uma descrição de páginas e frames. Para uma camada, inclui identificação, medidas, texto e filhos imediatos. Cada anexo admite até 64 KiB e o conjunto serializado até 128 KiB.

**Fixar ao anexar** guarda a versão escolhida na memória. Para consultar a origem no momento do envio, abra o anexo e escolha **Atualizar até o envio**. Se a origem ficar indisponível, o envio espera a correção. O histórico registra a identificação e a versão entregue. O Braid não grava o conteúdo privado do anexo no histórico. A resposta do agente pode citar o que recebeu.

### Cancelar ou retomar

Use **Gerenciar pedido** para confirmar o cancelamento. O Braid mantém o que já foi alterado. Em caso de perda de conexão, volte ao agente do pedido e use **Verificar execução**. Se ele ainda estiver trabalhando, aguarde. Quando a execução terminar, revise o pedido e escolha **Retomar pedido** para enviar outra solicitação, ou volte ao chat. A retomada preserva o texto que você estava escrevendo. Se os dados originais do anexo ou as imagens já saíram da memória, faça um novo pedido e escolha o contexto de novo.

### Execução e commits

- Cada pedido ao agente que muda algo vira um commit na branch da tarefa, também quando o pedido falha ou é interrompido. O que você mudou à mão antes dele vai para um commit separado. O Braid não roda hooks nem assina esses commits.
- Com um conflito aberto, ou com marcas de conflito em um arquivo, nada é salvo em um commit, e o chat avisa.
- A mensagem vem da resposta do agente ou, sem ela, do título da tarefa.
- Com outra branch aberta na cópia, nada é salvo em um commit, e o chat avisa.
- Cada cópia atende um pedido por vez. Para trabalhar em paralelo, use **Abrir em outra janela** ao lado de outra tarefa já iniciada. O agente da primeira continua trabalhando. A lista indica **Outra janela** até você sair da tarefa naquela janela. Só a janela que a abriu pode concluir ou descartar a tarefa enquanto ela estiver aberta.
- O agente pode sugerir até 5 telas ou camadas dos `.fig` abertos para o contexto da tarefa. Cada uma só entra no contexto com um clique, e só vai em um pedido quando você a marca no campo de mensagem.

O Braid pede ao agente que não rode `git push`, `commit`, `checkout`, `switch`, `branch`, `merge`, `rebase`, `reset`, `worktree`, `stash`, `add`, `rm`, `pull`, `cherry-pick`, `revert` nem o `gh`. O Claude Code também recebe o bloqueio desses comandos. Codex, Devin e o agente Personalizado recebem só a instrução. Nem a instrução nem o bloqueio é um sandbox.

### Voltar um pedido

No fim de cada pedido que gerou um commit, o chat mostra um cartão com a mensagem do commit, os arquivos alterados e os nomes do que [fica fora do commit](#o-que-fica-fora-do-commit). Um pedido que não mudou nada não tem cartão.

**Voltar este pedido** deixa os arquivos da tarefa como estavam antes dele. Antes de confirmar, você vê os pedidos seguintes que ainda estão na tarefa, de **Tarefas** e de **Designer**. Eles saem junto. O que você mudou à mão depois do pedido também sai.

- O pedido seguinte em **Tarefas** e o seguinte em **Designer** dizem ao agente quais pedidos saíram e que os arquivos voltaram.
- Nada é apagado do histórico da branch: o Braid cria um commit novo, e antes dele salva em outro o que você mudou à mão.
- O que **Atualizar tarefa** trouxe da branch de origem continua na tarefa.
- Os arquivos que ficam fora do commit não mudam. Se outro arquivo ficar como está no disco, o Braid mostra o nome.
- Se voltar for apagar um arquivo que só existe no disco, nada muda, e o Braid cita o nome.
- Durante uma atualização, termine ou cancele a atualização antes.
- Se uma atualização feita depois do pedido mudou os mesmos trechos que ele, não dá para voltar, e nada muda.
- Se o Braid não conseguir ler a tarefa no fim do pedido, o cartão diz por quê, e **Tentar de novo** traz o botão.
- As mensagens continuam na conversa. No cartão de cada pedido que saiu, **Este pedido já saiu da tarefa** toma o lugar do botão.
- Não há como refazer um pedido que saiu: o que ele mudou fica só no histórico da branch.

### O que fica fora do commit

Além do que o `.gitignore` já ignora, o Braid nunca põe em commit:

- arquivos de ambiente: `.env`, `.env.*` (menos `.env.example`), `*.env` e `.envrc`;
- chaves e certificados: `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, `id_ecdsa_sk`, `id_ed25519_sk`, `.pem`, `.key`, `.p8`, `.p12`, `.pfx`, `.ppk`, `.jks`, `.keystore`, `.crt`, `.cer` e `.der`;
- credenciais: `credentials`, `credentials.json`, `.netrc`, `.pypirc`, `.git-credentials` e um `.npmrc` com token ou senha;
- `.braid/baselines/` e as capturas `.braid/preview-*.png`;
- pastas que têm o próprio repositório Git. Se o agente puser uma em um commit, ela sai da branch no fim do pedido e continua na cópia;
- os arquivos locais que você copiou.

A regra vale mesmo que o arquivo já esteja no Git: a mudança nele não entra. O chat, **Concluir** e **Descartar** citam esses arquivos, menos um que está igual na pasta do projeto e em nenhum commit da tarefa, porque com ele nada se perde.

Vale também para um commit da tarefa que o Braid não fez, seja do agente ou seu, em um terminal. Ao concluir, cada um desses arquivos fica como está na branch de origem, e **Concluir** mostra os nomes. O commit continua na branch da tarefa até ela ser apagada, e o arquivo na cópia não muda. Quando é do agente, o chat também avisa no fim do pedido, se o Braid conseguir salvar esse pedido.

- Para versionar um desses arquivos, faça o commit na branch de origem.
- Se a tarefa puser um arquivo comum no lugar de um deles, como um arquivo `certs` onde havia a pasta `certs/`, o da tarefa fica. **Concluir** mostra o outro como excluído.

## Atualizar e resolver conflitos

**Atualizar tarefa** traz para a cópia o que entrou na branch de origem. Se os dois lados mudaram as mesmas coisas, **Resolver conflito** mostra os arquivos no lugar da conversa:

- **Texto:** **Pedir ao agente** (o pedido vai para o campo de mensagem, e você envia), resolva no editor e use **Já resolvi**, ou fique com um lado.
- **`.fig`, binário ou arquivo apagado em um dos lados:** só você escolhe a versão que fica. Um `.fig` cita as telas que são diferentes e mostra uma delas nas duas versões, lado a lado. O arquivo inteiro fica como na escolhida.

O que a tarefa mudou em um arquivo que [fica fora do commit](#o-que-fica-fora-do-commit) não entra na atualização. Se isso está em um commit da tarefa, **Atualizar tarefa** faz antes outro commit, que devolve o arquivo à versão que veio da branch de origem. O arquivo na cópia não muda, e o histórico não é reescrito. A exceção é um arquivo que um commit da tarefa apagou e que a branch de origem renomeou: ele aparece como conflito, com o nome novo.

Se a branch de origem também mudou, renomeou ou apagou um arquivo desses que está no disco da cópia, ou pôs uma pasta no lugar dele, nada é feito, e o Braid cita o nome. Guarde o arquivo fora da cópia e tente de novo. Se ele não está no disco, a atualização segue e grava a versão da branch de origem, e **Cancelar atualização** grava a do commit em que a tarefa saiu dessa branch.

Se a branch de origem apagou ou renomeou um arquivo que a tarefa mudou, o Git pode levar a mudança para o arquivo que ele toma pelo novo, sem conflito. O Braid cita o nome quando a atualização termina, também na que **Concluir** faz: confira se a mudança está no arquivo novo.

Um texto salvo sem as marcas conta como resolvido, e a última escolha termina a atualização. **Cancelar atualização** volta a tarefa ao que era antes. Se uma escolha ou o cancelamento for apagar algo que você escreveu, o Braid mostra os nomes e só segue depois que você confirmar.

## Concluir

**Concluir** mostra a branch da tarefa, a branch local de destino, os arquivos, a diferença e o que se perde. Se a branch de origem mudou, o Braid atualiza a tarefa antes. O resultado é um só commit nessa branch, na pasta do projeto, com o título da tarefa. Os commits intermediários não vão junto, nem as mudanças nos [arquivos que ficam fora do commit](#o-que-fica-fora-do-commit). Um tema que ainda não foi [sincronizado com o código](temas-e-formulas.md#sincronizar-com-o-código-do-projeto) da tarefa também fica de fora, assim como os [vínculos sugeridos](codigo-para-canvas.md#sincronização-incremental-pelo-mcp) que você não salvou. Uma tarefa que não muda nenhum outro arquivo não gera commit.

- A pasta precisa estar na branch de origem, sem merge, rebase, cherry-pick ou revert pela metade, e com os `.fig` dela salvos. Essa branch também não pode estar aberta em outro worktree.
- O que você mudou na pasta em outros arquivos continua lá. Se a tarefa for trocar um arquivo que tem outra versão só na pasta, nada muda, e o Braid cita o arquivo.
- Um arquivo da tarefa que ainda tem marcas de conflito, em um commit do agente ou não, impede a conclusão, e o Braid cita o nome. Quando o commit é do agente, o chat também avisa no fim do pedido. Um arquivo que já tinha essas marcas na branch de origem não conta.
- Em **Arquivos que só estão na cópia**, marque os que vão para a pasta. Os outros são apagados. Arquivos de `.braid/` fora do Git que só a tarefa mudou voltam sem pergunta.
- Depois, a cópia e a branch são apagadas, junto com as pastas geradas (`node_modules`, `dist` e outras). A conversa da tarefa não abre mais.

Se a limpeza parar no meio, a tarefa mostra **Terminar a limpeza** em **Concluídas e descartadas**.

## Descartar

**Descartar** mostra o que se perde e apaga a cópia e a branch. A pasta do projeto não muda, e não dá para desfazer. Na lista, o ícone de lixeira faz o mesmo para uma tarefa que não está aberta.

## O que o Braid faz no Git

Nas tarefas, o Braid só executa estes comandos:

| Para quê | Comandos |
| --- | --- |
| Ler e comparar | `--version`, `config` (leitura), `rev-parse`, `symbolic-ref`, `status`, `diff`, `diff-tree`, `ls-files`, `ls-tree`, `cat-file`, `grep`, `hash-object`, `check-ignore`, `merge-base`, `rev-list`, `merge-tree`, `worktree list`; `mktree`, `read-tree`, `update-index` e `write-tree`, sem mover branch; antes de **Iniciar Git**, `init --bare` em uma pasta temporária |
| Iniciar Git | `init`, `config --local` (nome e e-mail), `update-index`, `reset`, `commit` |
| Criar, consertar e apagar a cópia | `commit-tree` (alterações levadas), `worktree add`, `worktree repair`, `worktree remove --force`, `update-ref -d` |
| Na branch da tarefa | `update-index`, `reset`, `commit`, `merge --no-ff`, `checkout-index`, `restore`, `rm` |
| Concluir, na pasta do projeto | `read-tree`, `write-tree`, `commit-tree`, `update-index`, `checkout-index`, `merge --ff-only --no-overwrite-ignore` |

Comparar pode gravar objetos soltos dentro de `.git`, sem mudar branch nem arquivo.

O Braid **nunca** roda `push`, `fetch` ou `pull`, força ou reescreve uma branch, usa `stash` ou `worktree prune`, apaga uma branch sem o prefixo `braid/` ou muda a configuração global do Git. Nenhum comando dele acessa a internet. Isso vale para o Git do Braid: o agente, a instalação de dependências e os scripts do projeto são outros programas.

## Onde os dados ficam

Cada tarefa fica na pasta de dados do app, em `dev.braid.app/tasks-v1/<id>/`: o registro (`task.json`) e, enquanto a tarefa está em andamento ou a limpeza não terminou, a cópia. As conversas ficam em `dev.braid.app/chats-v1`. Se você mover a pasta do projeto, as tarefas acompanham, desde que alguma delas ainda tenha a cópia. Se apagar a cópia por fora, o Braid a recria a partir da branch ao abrir a tarefa, ou pelo botão **Recriar a cópia**, nas janelas de **Concluir** e **Descartar**. O que não estava em um commit se perde, inclusive os arquivos locais que você copiou.

## Limites

- É preciso o Git 2.38 ou mais novo.
- Não há suporte a submódulos, sparse checkout ou repositório bare. A pasta aberta precisa ser a raiz do repositório e estar em uma branch.
- Um repositório é recusado se a configuração dele define um filtro ou um driver de merge próprio, `includeIf`, `core.worktree` ou outra opção parecida. A tela diz qual remover. Hooks e `fsmonitor` são apenas desligados. A sua configuração global do Git vale no que o Braid não desliga.
- **Arquivos locais para copiar** mostra até 100 itens. Se os marcados passarem de 5.000 arquivos e pastas ou de 256 MiB, a tarefa não começa até você marcar menos.
- O Git LFS é aceito, mas um arquivo que não está neste computador fica como ponteiro.
- Um arquivo salvo no exato instante em que o Git grava a pasta pode se perder, como em qualquer `git merge`.
- Um cherry-pick ou um merge que você começou em um terminal precisa ser terminado lá.
- Dentro de uma tarefa não há **Restaurar ponto anterior**.
- As tarefas substituíram os experimentos em worktree isolado. Na cópia de um [experimento que você já tem](iteracao-em-code.md#experimentos-que-você-já-tem), não há tarefas: aplique ou descarte o experimento antes.
- Nada vai para o GitHub: o resultado fica na sua branch local.
