# Fio completo: tarefas, Git local, GitHub e publicação

- **Data:** 30/12/2026
- **Situação:** aprovada em 30/12/2026. A [etapa 1](#etapas) está pronta desde 31/12/2026, com [algumas diferenças](#o-que-mudou-na-etapa-1). A etapa 2 tem um [plano aprovado](../plans/2027-01-01-tarefas-github.md), só com o login pelo GitHub CLI. A etapa 3 não começou.
- **Parte de:** [Objetivo do Braid](2026-12-30-objetivo-do-braid-design.md), do qual este é o projeto 1.
- **Entrega:** [três etapas](#etapas), cada uma útil sozinha, com plano e PRs próprios.

**Já combinado:** o Git é local e basta para trabalhar. O GitHub é opcional e entra para backup, para o GitHub Pages ou para um provedor que o exija, pelo GitHub CLI ou por um login do próprio Braid. A lista de tarefas ocupa o lugar do chat. Cada tarefa trabalha em uma cópia do repositório. O agente vai sozinho até o PR em rascunho. A prévia é local. Publicar é um clique separado do merge. Há uma tarefa com agente por vez. Na cópia da tarefa, os `.fig` são salvos sozinhos. **Implementar** sem tarefa aberta vai para a conversa livre. Um projeto conectado ao GitHub sempre usa issues e PRs, inclusive quando o motivo é backup. As tarefas substituem **Experimentar em worktree isolado**.

O restante é detalhamento meu. **(proposta)** marca as escolhas que mais mudam o uso e merecem conferência.

## Intenção

Hoje um pedido ao agente altera a pasta do projeto, e o que vem depois acontece fora do Braid. A pessoa deve conseguir levar uma mudança do pedido até o site no ar em um só lugar, sem que o GitHub seja condição para começar.

### Objetivos

1. Criar uma tarefa, trabalhar nela e concluí-la só com o Git local.
2. Manter a pasta do projeto intacta enquanto a tarefa está em andamento.
3. Reunir design e código da mesma tarefa, cada um com as próprias permissões.
4. Ligar o projeto ao GitHub quando fizer falta, sem refazer o que já existe.
5. Publicar no GitHub Pages, saber o que está no ar e voltar a uma versão.

### O que tornaria o resultado ruim

- Pedir conta, internet ou GitHub para começar.
- Perder ou misturar alterações que a pessoa já tinha na pasta.
- Enviar ao GitHub um arquivo, um texto ou uma credencial que a pessoa não esperava.
- Manter dois recursos parecidos de cópia isolada.
- Mostrar “no ar” algo que a publicação não confirmou.

## O que foi verificado

| Observação | Consequência |
| --- | --- |
| **Experimentar em worktree isolado** já troca agente, servidor e navegador de pasta, mas usa um repositório privado, sem histórico, remotos nem `.fig` ([experiment.rs](../../../src-tauri/src/workspace/iteration/experiment.rs)) | A troca é reaproveitada. A cópia da tarefa passa a ser um worktree do repositório real |
| O [módulo de iteração](../../../src-tauri/src/workspace/iteration/mod.rs) registra que nenhum comando Git roda no repositório da pessoa | O contrato muda para a [lista fechada de comandos](#git) |
| `Repository::apply` mantém os `.fig` abertos ao trocar de pasta | Ao abrir uma tarefa, os `.fig` do projeto precisam vir da cópia |
| O histórico do chat e a aprovação do servidor são guardados pelo caminho da pasta | A cópia tem outro caminho. O histórico passa a pertencer à tarefa, e as aprovações precisam de regra própria |
| `turn` é uma trava única do app | Só uma tarefa tem agente trabalhando. Não é preciso mudar isso agora |
| O pedido de design só muda o documento em memória. O `.fig` é gravado quando a pessoa salva | Sem salvar sozinho, uma mudança de design não chegaria ao commit |
| Remover um worktree apaga sem aviso os arquivos ignorados pelo Git (reproduzido no Git 2.53) | O Braid confere esses arquivos antes de remover a cópia |
| Com alterações locais no mesmo arquivo, o Git recusa avançar a branch, mesmo quando a tarefa partiu delas (reproduzido) | **Concluir** precisa lembrar o que foi levado para a tarefa |
| `.braid/baselines/` guarda material de design que [não deve ser publicado](../../comparar-alteracoes.md), e o `.gitignore` gerado não o ignora | A pasta fica fora de todo commit do Braid |
| Os apps criados não têm Git iniciado nem workflow | O Braid precisa oferecer os dois |
| O `.gitignore` gerado não ignora `.fig` | Os desenhos entram no Git e nos PRs |
| As telas usam endereços `#/rota` | Abrir uma página direto funciona no Pages. Só o endereço base do build muda |
| O app gerado chama `/api` no próprio endereço e não tem uma variável para outra origem | No Pages, essa chamada falha. É preciso informar o endereço da API |
| O Pages [é público mesmo com repositório privado](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site), e o plano gratuito só o inclui em [repositórios públicos](https://docs.github.com/en/get-started/learning-about-github/githubs-plans) | A publicação avisa antes |
| O Pages [não pode hospedar SaaS nem loja](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) | A tela cita o limite. Netlify vem em outro projeto |
| Repetir uma execução do Actions só é possível [até 30 dias](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) | Voltar versão usa uma execução nova, com o commit antigo |

## Caminhos considerados

| Decisão | Escolhido | Alternativa e motivo |
| --- | --- | --- |
| Onde a tarefa trabalha | Cópia da tarefa, um worktree do repositório | Trocar a branch da pasta é mais simples, mas exige pasta limpa e seria refeito para o paralelismo |
| Dependência do GitHub | Opcional | Exigir issue desde o início impediria começar sem conta e sem internet |
| Login | GitHub CLI, se houver, ou login do Braid | Só o CLI obrigaria a instalar um programa. Só o login próprio pediria outro acesso a quem já usa o CLI |
| Publicação | Clique separado | Publicar no merge desfaria uma volta de versão no merge seguinte |
| Tela | Lista no lugar do chat | Um quadro esconderia o app. Uma página extra deixaria a tarefa em segundo plano |

## A visão Tarefas

```
[ Designer | Tarefas ]   App  Componentes  Arquivos  Tema
+----------------------+----------------------------------+
| Tarefas      [+ Nova]|                                  |
| Filtro de datas      |                                  |
|   Agente trabalhando |        App em execução,          |
| Corrigir login  #40  |        na cópia da tarefa        |
|   PR em rascunho     |                                  |
| Nova página          |                                  |
|   Rascunho           |                                  |
| Conversa livre       |                                  |
+----------------------+----------------------------------+
| No ar: versão de 28/12, 2 tarefas        [Publicações]  |
+---------------------------------------------------------+
```

- **Tarefas** substitui o nome **Desenvolvedor** em toda a interface e na documentação. Os identificadores internos (`code`, `Mode::Code`, pastas de dados) não mudam.
- Abrir uma tarefa troca a lista pela conversa dela, com o título, o estado, **Voltar às tarefas** e a próxima ação: **Concluir**, **Abrir PR**, **Integrar** ou **Resolver conflito**.
- **Conversa livre** é o chat atual. Trabalha na pasta do projeto, não cria branch nem commit e funciona sem Git. Quando ela deixa alterações na pasta, **Criar tarefa com estas alterações** leva o trabalho para uma tarefa **(proposta)**, porque é por ali que ele chega a um commit, a um PR e ao site.
- **Implementar**, a atualização por baseline, os ajustes de tokens e de estilo e a fila de telas vão para a tarefa aberta. Sem tarefa aberta, vão para a conversa livre, como hoje.
- A linha **No ar** só aparece quando o projeto já foi publicado.
- A lista mostra as tarefas ativas. As concluídas e descartadas ficam em um filtro.
- O seletor de visões mostra a tarefa aberta também em **Designer**, porque o Canvas passa a exibir os `.fig` dela.

## A tarefa

Uma tarefa tem título, descrição, estado, branch, cópia, conversas, contexto escolhido e, com o GitHub, a issue e o PR. Os dados ficam em `dev.braid.app/tasks-v1/`, fora do repositório e separados por projeto. A equipe compartilha tarefas pelas issues, não por esses arquivos.

| Estado | Significa | Sai dele quando |
| --- | --- | --- |
| **Rascunho** | Só texto. Não há branch nem cópia | A pessoa clica em **Começar** |
| **Em andamento** | Há branch e cópia | É concluída, descartada ou ganha um PR |
| **Em revisão** | O PR existe. A CI e a revisão aparecem na tarefa | O PR é integrado ou fechado |
| **Concluída** | A mudança está na [base](#começar-uma-tarefa) da tarefa | — |
| **Descartada** | A pessoa desistiu | — |

“Agente trabalhando” e “Aguardando você” são avisos sobre o estado, não estados.

**Etapas.** Uma tarefa tem uma conversa de design e uma de código. Cada uma usa a sessão, o histórico e as permissões que a área já tem. O agente de design continua sem escrever no repositório: quem grava o `.fig` é o Braid, só na cópia da tarefa, ao fim de cada pedido de design e antes de concluir ou trocar de tarefa. Fora das tarefas, salvar continua manual. Slides entram no projeto 2.

**Contexto.** A pessoa escolhe telas, camadas e componentes pelo seletor que já existe. A escolha fica guardada na tarefa e aparece antes do envio. O agente pode sugerir outros itens na resposta, e só entram depois de um clique.

## Começar uma tarefa

1. **Sem Git no projeto:** se a pasta estiver dentro de outro repositório, explicar que é preciso abrir a raiz dele. Subpastas não são aceitas nesta versão, mas um monorepo aberto pela raiz funciona com a escolha de app atual. Fora desse caso, oferecer **Iniciar Git**, com a quantidade de arquivos e a lista. Se não houver `.gitignore`, propor um que cubra dependências, builds e arquivos de ambiente. Confirmar cria o repositório, a branch `main` e o primeiro commit. Se faltarem nome e e-mail do Git, pedir ali e gravar só nesse repositório.
2. **Base:** é a branch de onde a tarefa parte e para onde ela volta, e fica registrada na tarefa.
   - **Só com Git local:** a branch em que a pasta do projeto está. O nome aparece antes de começar. Assim, o resultado de **Concluir** sempre aparece na pasta.
   - **Com o GitHub conectado:** a branch principal do repositório remoto, buscada na hora. Sem internet, a última cópia conhecida, com aviso. Se a branch principal local tiver commits que o GitHub não tem, a tarefa não começa. A tela lista os commits e oferece enviá-los, se a branch não for protegida.
3. **Alterações sem commit na pasta:** mostrar a lista e perguntar **(proposta)**:
   - **Levar para a tarefa:** aplica essas alterações sobre a base, como o primeiro commit da tarefa, e registra a versão levada de cada arquivo. A pasta não muda. Leva a diferença, não o arquivo inteiro, para não trazer commits de outra branch. Se a diferença não puder ser aplicada, a tela lista os arquivos e nada é criado.
   - **Começar sem elas:** parte só do que está no Git.

   Um `.fig` aberto com edições não salvas precisa ser salvo antes, pela confirmação que já existe.
4. **Arquivos ignorados pelo Git:** se houver arquivos como `.env.local`, mostrar só os nomes e perguntar quais copiar. Eles ficam no computador e nunca entram em commit. Os marcos de `.braid/baselines/` vão para a cópia e voltam para a pasta ao concluir, sem pergunta.
5. **Cópia:** criar a branch `braid/<título-curto>-<id>` e o worktree nos dados do app. Trocar agente, servidor, navegador, catálogo e `.fig` abertos para a cópia. Um `.fig` de fora da pasta do projeto continua aberto como estava.
6. **Dependências e aprovações:** a cópia instala as próprias dependências. Uma aprovação da pasta do projeto vale para a cópia somente se os comandos e os arquivos que ela cobre forem idênticos aos aprovados. Qualquer diferença pede aprovação de novo.

Trocar de tarefa segue a regra atual: espera o agente e a instalação terminarem. A tarefa anterior mantém a cópia e a conversa. Se a criação falhar no meio, o Braid remove só o que criou e a tarefa continua em **Rascunho**.

## Git

O Braid executa o Git, não o agente. Assim, o que entra em cada commit é previsível e não depende do texto de uma resposta.

| Pode | Quando |
| --- | --- |
| Ler estado, diferenças, histórico e configuração | Sempre que a visão precisar |
| Criar o repositório e o primeiro commit | Em **Iniciar Git**, após confirmação |
| Criar e remover branch e worktree com o prefixo `braid/` | Ao começar, concluir ou descartar |
| Fazer commit na branch da tarefa | Ao fim de cada pedido que alterou arquivos. As edições feitas à mão depois disso entram ao concluir ou integrar, depois de aparecerem na lista |
| Trazer a base para a branch da tarefa | Em **Atualizar tarefa** ou antes de concluir |
| Avançar a base local | Em **Concluir**, ou depois de um merge no GitHub |
| Buscar e enviar | Só com o GitHub conectado |

**Nunca:** `push --force`, reescrever commits já feitos, mexer em stash, apagar branch sem o prefixo `braid/`, mudar a configuração global ou enviar para um remoto diferente do conectado.

- **Código do repositório:** os comandos rodam com hooks e `fsmonitor` desligados, sem abrir editor ou pedir senha, e com tempo limite. Antes do primeiro uso, o Braid lê a configuração local do repositório. Se ela mandar executar outro programa, a tela cita o nome da opção e não prossegue. O filtro padrão do Git LFS é aceito.
- **Conteúdo do commit:** tudo o que mudou na cópia, respeitando o `.gitignore`. Ficam sempre de fora, com aviso, `.env` e variações (exceto `.env.example`), chaves, certificados, arquivos de credenciais e `.braid/baselines/`. É uma lista própria: a dos pontos de restauração descarta também `.fig` e quase todos os arquivos ocultos, que aqui precisam entrar.
- **Mensagem:** o agente a propõe em um bloco oculto no fim da resposta, como já ocorre com as propostas de tokens. Sem o bloco, usa o título da tarefa. O texto do pedido nunca vai para o commit.
- **Autor:** a identidade Git da pessoa. Os commits não são assinados nesta versão.
- **Voltar um pedido:** na tarefa, restaurar cria um commit novo com o conteúdo de antes daquele pedido, inclusive `.fig` e arquivos ocultos. A conversa livre mantém os pontos de restauração atuais, com os limites deles.

## Concluir sem GitHub

**Concluir** mostra os arquivos e a diferença e, após o clique, integra a tarefa à base local em um só commit, com o título da tarefa. Depois remove a cópia e a branch.

- Se a base avançou, o Braid a traz primeiro para a cópia. Conflito em texto pode ser resolvido pelo agente ou pela pessoa. Em `.fig`, a pessoa escolhe a versão da tarefa ou a da base, com as duas prévias lado a lado.
- Se a pasta do projeto tiver alterações nos mesmos arquivos, **Concluir** não prossegue e lista quais são. Não contam como alteração os arquivos iguais à versão levada para a tarefa ou à versão final: a primeira já está guardada no Git, e o Braid a substitui pelo resultado.
- Se a pasta estiver em outra branch, a tela pede para voltar à base. O Braid não troca a branch da pasta. Se a base estiver aberta em outro worktree, a tela diz qual, e nada muda.
- Antes de remover uma cópia, o Braid procura arquivos que não foram para o Git e que a pasta do projeto não tem iguais, sem contar dependências e saídas de build. Se houver, mostra os nomes e pergunta se quer copiá-los para a pasta ou apagá-los. Quando não há clique, como em um merge feito no GitHub, a cópia fica guardada até a pessoa responder.
- **Descartar** mostra o que será perdido e pede confirmação.

## GitHub, quando fizer falta

**Conectar ao GitHub** fica nas configurações do projeto e aparece quando a pessoa pede backup, PR ou publicação.

1. **Entrar.** Se o GitHub CLI estiver instalado e conectado, oferecer essa conta. Se não, ou por escolha, entrar pelo navegador com um código. Nesse caso, o token fica no cofre do sistema, como as chaves de MCP. O Braid nunca mostra, registra ou passa o token em argumentos, e não o entrega ao agente.
2. **Escolher o repositório.** Usar o remoto existente ou criar um, privado por padrão. Antes do primeiro envio, mostrar conta, nome, visibilidade, quantidade de commits e avisar que o histórico inteiro será enviado.
3. **Guardar uma cópia.** A conexão envia a branch principal e mostra a data do último envio. A partir daí, o trabalho chega ao GitHub pelas tarefas. Alterações só na pasta ou na conversa livre não têm backup, e a tela diz isso.

As tarefas em andamento continuam onde estão. Ao conectar, as que partiram da branch principal passam a usar a remota. As que partiram de outra branch são concluídas localmente.

### Issues e PRs

- **Issue:** toda tarefa tem uma. **Publicar issue** mostra título, texto, repositório e se ele é público, e só cria depois do clique. Uma tarefa pode continuar em rascunho ou em andamento sem internet, e a issue é criada depois.
- **Importar:** escolher issues abertas do repositório para criar tarefas. O Braid não importa todas sozinho.
- **PR:** ao fim do primeiro pedido que alterou arquivos, com a issue publicada, o Braid envia a branch e abre o PR em rascunho sem outro clique. Se o GitHub não aceitar rascunhos naquele repositório, o Braid só envia a branch, e **Abrir PR** espera a pessoa. Ele não abre um PR comum sozinho nem sugere tornar o repositório público para contornar o limite. O corpo tem o resumo do agente e a ligação que fecha a issue. Os pedidos seguintes atualizam o mesmo PR.
- **CI e revisão:** a tarefa mostra o resultado das verificações e o que falta para integrar. Com uma falha, **Pedir correção ao agente** prepara o pedido com o trecho do log, e a pessoa envia.
- **Integrar:** retira o rascunho e faz o merge com um método permitido pelo repositório, preferindo um só commit. O Braid não contorna regra alguma. Se o GitHub recusar, mostra o motivo.
- **Depois do merge,** feito no Braid ou no GitHub, a tarefa é concluída, a branch principal local avança e a cópia é removida, com as mesmas regras de **Concluir** para a pasta e para arquivos fora do Git. Se a pasta não puder avançar, ela não muda, e a tela diz por quê.

A leitura do GitHub acontece com a visão aberta e ao clicar em **Atualizar**. Sem internet, a tela mostra os últimos dados com o horário.

## Publicar no GitHub Pages

**Publicar** exige GitHub conectado e um app Vite. Outros projetos veem o motivo de não estar disponível.

1. **Preparar, uma vez.** O Braid mostra o endereço, avisa que o site será público e cita os limites do Pages. Depois do clique, cria uma tarefa própria com o arquivo `.github/workflows/braid-pages.yml`, que segue o caminho normal até a branch principal, e ativa o Pages no repositório. Se o login não tiver permissão para enviar workflows ou ativar o Pages, a tela diz qual permissão falta e como concedê-la.
2. **Endereço da API.** Se o app chamar uma API, pedir o endereço completo. Ele é gravado como variável do repositório, não como segredo, porque fica visível no site. Os apps novos passam a ler `VITE_API_URL`. A tela lembra que a API precisa aceitar pedidos do endereço do site. Um app que ainda usa `/api` sem essa variável recebe um aviso, não um bloqueio.
3. **Publicar.** Mostra as tarefas integradas desde a última publicação. O clique inicia o workflow manual com o commit atual da branch principal. O workflow instala pelo arquivo de travamento, faz o build com o endereço base do Pages e publica.
4. **Confirmar.** A versão só aparece como **No ar** quando o GitHub confirma a publicação. Enquanto isso, mostra o andamento. Se falhar, a versão anterior continua no ar e a tela mostra a etapa que falhou.

**Publicações** lista data, commit, tarefas e quem publicou. **Voltar para esta versão** pede confirmação e publica de novo aquele commit. Leva o tempo de um build, e a tela diz isso. O código da branch principal não muda, e um aviso permanece enquanto o que está no ar for mais antigo que ela.

## Segurança

- O texto de issues, comentários, logs e PRs é dado. Vai ao agente em um bloco identificado, com o autor, e não altera permissões. Imagens e links não são baixados.
- O agente recebe a instrução de não usar `git push`, `gh` nem alterar branches, e o Braid bloqueia esses comandos nos provedores que aceitam essa regra. Isso reduz o risco, mas não é uma barreira completa: um agente com terminal alcança o login que a pessoa tem no computador.
- O workflow tem só as permissões de ler o código e publicar no Pages. As ações usam commits fixos.
- Erros não mostram token, endereço com credencial nem o ambiente do processo.

## O que sai do Braid

**Experimentar em worktree isolado** dá lugar às tarefas. Um experimento aberto ainda pode ser aplicado ou descartado. Quando não houver nenhum, a opção some. Isso evita duas cópias parecidas para manter.

## Etapas

| Etapa | Inclui | Pronta quando |
| --- | --- | --- |
| **1. Tarefas com Git local** | Visão Tarefas, iniciar Git, cópia, commits, atualizar, conflitos, concluir e descartar | Uma mudança de design e código sai de um rascunho e chega à branch principal local, sem internet, e as alterações que já estavam na pasta continuam iguais |
| **2. GitHub** | Os dois logins, criar ou ligar o repositório, issues, PR, CI e merge | Uma issue importada vira PR em rascunho, passa pela CI e é integrada pelo Braid. Um projeto local é enviado ao GitHub sem perder tarefas |
| **3. Publicação** | Preparar o Pages, endereço da API, publicar, listar e voltar versão | O app criado pelo Braid abre no Pages, recebe uma segunda versão e volta à primeira |

### O que mudou na etapa 1

O critério de pronto foi conferido no app real, sem internet, com um agente roteirizado no lugar de um agente real. **Não foi testado** com Claude Code, Codex nem Devin, porque não havia um login que o teste pudesse usar. O uso real foi só no Linux; macOS e Windows não foram testados.

Onde o que foi feito difere deste documento, vale o que está em [tarefas.md](../../tarefas.md):

- **Arquivos que ficam de fora:** a lista é maior e vale também para um arquivo que já está no Git. Se o agente puser um deles em um commit, o arquivo não chega à base, mas continua no histórico da branch da tarefa até ela ser apagada. **A etapa 2 não pode enviar essa branch como está.**
- **Edições feitas à mão:** as de antes de um pedido entram em um commit próprio quando ele começa, e não só ao concluir.
- **Voltar um pedido:** mantém o que **Atualizar tarefa** trouxe da base, não se refaz e é recusado quando a base mudou os mesmos trechos.
- **Conflitos:** um arquivo binário ou apagado em um dos lados também espera a escolha da pessoa, como o `.fig`. Uma escolha ou um cancelamento que apagaria algo cita os nomes e espera outro clique.
- **Sobras da cópia:** uma pasta ignorada com mais de 20 arquivos é uma pergunta só. As pastas geradas são apagadas sem pergunta, com o nome na tela.
- **Aprovações:** a de um servidor MCP ou da configuração do Devin é uma por projeto. Aprovar outra versão na cópia faz a pasta perguntar de novo.
- **Requisitos:** Git 2.38 ou mais novo. Sparse checkout e repositório bare são recusados, como os submódulos.
- **Começar:** a descrição do rascunho vai para o campo de mensagem, e a pessoa envia.

## Como conferir

- **Git:** testes em repositórios temporários reais, com pasta alterada, arquivo levado para a tarefa e editado de novo, pasta em outra branch, base aberta em outro worktree, arquivo ignorado na cópia, conflito em texto e em `.fig`, falha no meio da criação, hook que não pode rodar, configuração que executa programa e arquivo sensível fora do commit.
- **GitHub:** um servidor local de teste e um `gh` simulado, cobrindo sem internet, token vencido, permissão negada, rascunho recusado, branch protegida e PR integrado fora do Braid. Nenhum teste automático acessa o GitHub real.
- **Interface:** especificações do Studio com IPC simulado, em `1100×700` e `1440×900`.
- **Real:** no fim das etapas 2 e 3, repetir o critério de pronto em um repositório de teste, com autorização da pessoa.

## Fora por enquanto

Agentes em paralelo, slides, Netlify e outras nuvens, prévia hospedada, revisão de código dentro do Braid, vários remotos, forks, assinatura de commits, domínio próprio, versões com tag ou release, submódulos e erros de produção que viram tarefas.

## A cargo de quem constrói

Formato dos arquivos em `tasks-v1`, nomes dos comandos IPC, biblioteca ou programa `git`, intervalo de leitura do GitHub, textos dos avisos e a ordem dos PRs em cada etapa. As [decisões de produto](../../product-decisions.md), os `AGENTS.md` e os guias mudam junto com cada etapa.

## Depende da pessoa

- O login do próprio Braid precisa de um aplicativo registrado no GitHub, com o fluxo por código ativado. O registro é feito na conta da pessoa, antes de terminar a etapa 2. O plano dessa etapa recomenda o tipo de aplicativo com as menores permissões que funcionem. O caminho pelo GitHub CLI não depende disso.
