# Objetivo do Braid: do design à operação

- **Data:** 30/12/2026
- **Situação:** aprovado em 30/12/2026, com o GitHub Pages como primeiro destino e a prévia local. Nada foi implementado.
- **Alcance:** define o rumo e divide o trabalho em quatro projetos. Cada um terá a própria especificação antes de qualquer código.
- **Afeta:** as [próximas entregas](2026-12-26-visoes-designer-desenvolvedor-design.md#próximas-entregas) das visões Designer e Desenvolvedor e a etapa 2 delas, que esperam o projeto 1.

## Objetivo

> O Braid leva um software client-side do design à operação em um só projeto. A equipe começa por slides, telas, código ou uma issue. Os agentes resolvem as tarefas, e o que foi decidido em uma etapa serve de contexto para a próxima.

O primeiro público é a equipe que constrói o Braid, em um projeto real.

### O que faz parte

1. **Entrada livre.** Não há fluxo inicial obrigatório. Um projeto começa por uma apresentação, pelo design, pelo código, por um repositório existente ou por uma issue.
2. **Apresentações.** Um projeto tem quantas precisar, integradas ao design. Elas substituem o PowerPoint, com inspiração no Figma Slides. A primeira versão inclui modo apresentador.
3. **Contexto escolhido.** Telas e slides ajudam a codificar. O agente pode sugerir o que é relevante, e a pessoa confirma o que será enviado.
4. **Tarefas.** O modo de código vira **Tarefas**, porque os agentes também resolvem trabalho que não é código. Uma tarefa liga etapas de design, slides e código.
5. **Git local, GitHub quando fizer falta.** Uma tarefa começa e termina só com o Git do computador. O GitHub entra para backup, para o GitHub Pages ou para um provedor que o exija. Com ele, toda tarefa tem uma issue, e PR e CI aparecem no Braid. O chat livre funciona sem Git.
6. **Publicação e operação.** Ver o que está no ar e de qual tarefa veio, voltar à versão anterior e transformar um erro de produção em tarefa.

### Limites que protegem a pessoa

- O agente vai sozinho até o PR em rascunho. Merge, publicação em produção e volta de versão dependem de um clique da pessoa.
- Cada etapa de uma tarefa usa as próprias permissões. O agente de design continua sem escrever no repositório.
- Uma issue pode ser pública. Antes de publicar um rascunho, mostrar o texto exato e em qual repositório ele vai aparecer.
- O texto de uma issue é escrito por outras pessoas. O agente o recebe como dado, nunca como instrução com permissão extra.

### Fora por enquanto

Backend, banco e login próprios, AWS, Azure, merge automático, Netlify, prévia hospedada por PR, monitoramento 24 horas próprio, exportação para PPTX, arquivos `.deck`, app ao vivo dentro do slide e Git fora do GitHub.

### O que tornaria o resultado ruim

- Obrigar quem só quer desenhar ou apresentar a conectar o GitHub.
- Virar um conjunto de painéis que repetem o que o GitHub e a Netlify já mostram, sem ligar as etapas.
- Perder a garantia atual de que o `.fig` funciona offline.
- Mudar o repositório ou a produção sem a pessoa saber.

### Como saber que deu certo

A equipe leva uma mudança real de uma issue até a produção sem sair do Braid, exceto para revisar o PR, e consegue voltar à versão anterior.

## O que foi verificado

### No Braid

| Observação | Consequência |
| --- | --- |
| [`turn`](../../../src-tauri/src/lib.rs) é uma trava única do app, compartilhada por design e código | Tarefas em paralelo exigem mudar essa base |
| Há um worktree isolado por projeto, em repositório privado, sem histórico nem remotos | Ele não serve como branch de um PR. Cada tarefa precisa de uma cópia ligada ao repositório real |
| O [módulo de iteração](../../../src-tauri/src/workspace/iteration/mod.rs) registra que nenhum comando Git roda no repositório da pessoa | Commit e PR mudam esse contrato. A especificação deve definir os novos limites |
| Não foram encontrados commit, PR nem CI na interface | É a lacuna entre o código e a publicação |
| Os apps criados são React + Vite, com respostas de exemplo só em desenvolvimento | O resultado do build é estático e pode ser publicado sem servidor |
| O catálogo de plugins já lê a lista da Anthropic, que inclui AWS, Azure, Netlify, Vercel, Sentry e Datadog | Um agente pode ganhar conhecimento dessas nuvens sem integração própria. A instalação desses plugins no Braid não foi testada |
| Não foram encontrados slides, leitura de `.deck` nem exportação para PPTX. Existe a reprodução de telas em tela cheia | Apresentações são uma área nova, que pode partir do Canvas e do reprodutor |

### Em projetos open source

Consulta em 30/12/2026 a READMEs, roadmaps e dados do GitHub. Nenhum foi instalado. Nenhum dos encontrados declara cobrir o ciclo inteiro.

| Projeto | Cobre | Diferença para este objetivo |
| --- | --- | --- |
| [OpenPencil](https://github.com/open-pencil/open-pencil) | `.fig`, `.deck`, apresentador, MCP, agentes e exportação para React | O mais próximo. O [roadmap](https://openpencil.dev/development/roadmap) não define publicação |
| [Onlook](https://github.com/onlook-dev/onlook) | Canvas sobre o app real e PR até o merge | O README não cita publicação nem operação |
| [OpenDesign](https://github.com/nexu-io/open-design) | Protótipos, slides e design systems com agentes | Foco em criação |
| [bolt.diy](https://github.com/stackblitz-labs/bolt.diy) | Do pedido em texto à publicação na Netlify, na Vercel e no GitHub Pages | O README não cita operação |
| [Mastra Factory](https://mastra.ai/factory) e [Agent Orchestrator](https://github.com/OrchestratorInc/agent-orchestrator) | Da tarefa ao PR | Sem etapa de design |
| [ai-factory](https://github.com/ypolosov/ai-factory) | Da tarefa à operação, em um modelo de repositório | Sem etapa de design, e ainda sem adoção visível |

O diferencial procurado é a ligação entre as etapas. Edição de `.fig`, apresentações e publicação, isoladamente, já existem em outros projetos.

## Caminhos considerados

1. **Fio completo primeiro (escolhido).** Issue → tarefa → branch → prévia local → PR em rascunho → produção → volta de versão, com uma tarefa por vez. Prova o objetivo cedo e preenche a maior lacuna. O PowerPoint só é substituído na segunda etapa.
2. **Apresentações primeiro.** Não depende de GitHub nem de nuvem, e a equipe usaria logo. O Braid continuaria sem entregar software.
3. **Paralelismo primeiro.** Evitaria mexer em Tarefas duas vezes, com mais risco e sem resultado visível no começo.

## Projetos e ordem

| Ordem | Projeto | Entrega | Depende de |
| --- | --- | --- | --- |
| 1 | [**Fio completo**](2026-12-30-fio-completo-design.md) | Tarefas com Git local, prévia local, GitHub opcional com issues, PR em rascunho e CI, produção no GitHub Pages e volta de versão. Uma tarefa por vez | — |
| 2 | **Apresentações** | Várias por projeto, com quadros do Canvas, modo apresentador e slides como contexto de uma tarefa | — |
| 3 | **Tarefas em paralelo** | Algumas ao mesmo tempo, cada uma com branch, cópia do código e prévia | 1 |
| 4 | **Operação** | Erros de um serviço como o Sentry viram tarefas ligadas à tela | 1 |

- No projeto 1, sessões, histórico e cópias já são identificados pela tarefa. Assim, o projeto 3 troca a trava única sem refazer Tarefas.
- O GitHub Pages é o primeiro destino, e a prévia de uma tarefa roda no computador da pessoa. O Pages aceita [um site por repositório](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages), e a prévia por PR aparece como alfa fechado na [ação oficial](https://github.com/actions/deploy-pages). A Netlify, que cria prévias por PR e [volta a uma versão anterior na hora](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/), entra depois.

## Pontos em aberto

Serão tratados na especificação do projeto indicado.

| Ponto | Projeto |
| --- | --- |
| Onde ficam os arquivos de uma apresentação e se eles entram no repositório | 2 |
| O repositório é público e não tem licença. Definir uma antes de receber contribuições | Antes do uso fora da equipe |

As [decisões de produto](../../product-decisions.md) só mudam junto com a implementação de cada projeto.
