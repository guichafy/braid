# Área Tarefas, navegador e agente (ACP/MCP)

Referência detalhada da integração entre **Designer** e **Tarefas**, navegador Chrome compartilhado, Fast Refresh, comparação visual 1×, skills locais, inspeção de sessão ACP e permissões de agentes (**Devin CLI**, **Claude Code**, **Codex** e **Personalizado**).

## Do pedido à tela

O projeto reabre na última área usada neste computador. Na primeira vez, abre no Canvas, a não ser que tenha sido [criado pelo código](guia-de-uso.md#abrir-ou-criar-um-projeto) ou seja um repositório com um app web e sem telas em `.fig`, que abrem na prévia do app. Em **Canvas** e **Protótipo**, o **Chat** fica à esquerda e o inspetor recolhível fica à direita. Clique na cobertura do DS para abrir **IR & Audit**. Para experimentar sem credenciais, ative **Usar simulador local** nas configurações e crie um projeto com **Começar pelo design → Usar template → shadcn/ui → Checkout**.

1. Em **Chat**, peça “Crie uma tela de login” ou selecione uma camada e descreva o ajuste. O agente edita o Canvas local pela ponte MCP. A criação com `compose_frame` aceita frames aninhados (até profundidade 6 e 128 elementos no total), Auto Layout completo, tokens semânticos (`fillToken`/`strokeToken`/`radiusToken`/`textToken`), modos por coleção (`modes`) e instanciação real de componentes da biblioteca aberta com `variantProps` e `componentProps`, tudo em uma única transação desfazível. No modo **Design**, o servidor MCP também oferece `list_component_sets`, `list_variable_collections`, `instantiate_component`, `set_instance_properties`, `set_collection_mode` e `apply_shadcn_theme` (sempre restrito ao Canvas em memória, nunca grava arquivos no repositório). Confira o resultado e use desfazer ou refazer no Canvas. **Copiar p/ Figma** copia a seleção e **Salvar .fig** grava o documento local. A integração não publica no Figma online.
2. Clique em **Implementar** para preparar um pedido em **Tarefas** com a seleção atual. Revise antes de enviar. Também é possível iniciar pelo inspetor, Vínculos, Composições ou Tokens. Clique na linha de camadas e tokens para inspecionar o contexto. O pedido só leva uma tela que você [escolheu](#painel-do-agente). O MCP do Braid continua disponível se o item **Braid** estiver ligado em [**Plugins**](#plugins-do-agente).
3. Escolha o agente no campo de mensagem. Cada agente tem rascunho, permissões, sessão ACP e histórico próprios. O [histórico da tarefa](tarefas.md#trabalhar) reúne as mensagens para a pessoa. Ao reconectar, cada agente [continua o próprio chat](#continuar-uma-conversa). **Conversa livre** mantém os chats locais separados por agente em `dev.braid.app/chats-v1`. **Enter** envia e **Shift+Enter** quebra a linha. O que você escrever enquanto o agente trabalha [orienta o pedido atual ou espera na fila](#escrever-durante-um-pedido). Cada cópia atende um pedido por vez. Abra outra tarefa em outra janela para trabalhar em paralelo.

Depois de importar um `.fig`, você também pode pedir [todas as telas em sequência](guia-de-uso.md#começar-pelas-telas-do-design). O progresso aparece acima do chat de **Tarefas**.

### Painel do agente

Em **Tarefas**, o chat fica à esquerda do arquivo ou da prévia do app. A barra superior oferece **Arquivos**, a prévia do app no ícone de globo e **Componentes**. Nos perfis shadcn, também oferece **Tema**, que espera o fim do pedido ao agente. Arraste a divisória para ajustar a largura sem deslocar as abas. Com foco na divisória, use as setas horizontais para ajustar, **Home** e **End** para ir aos limites e **Enter** ou clique duplo para restaurar. Na largura mínima da janela, o painel fica fixo em 350 px. A conversa ocupa toda a altura, com o campo de mensagem embaixo.

O painel à esquerda abre na lista de tarefas do projeto. **Conversa livre**, no fim da lista, é a conversa na pasta do projeto. Cada tarefa em andamento tem a própria conversa e a própria cópia do projeto: ao abrir uma, a prévia do app, **Arquivos** e o **Canvas** passam a mostrar essa cópia, e o seletor de área mostra o título dela. **Voltar às tarefas** só mostra a lista, sem fechar a tarefa. Para trocar de tarefa na mesma janela, espere o agente terminar. O texto que você ainda não enviou volta quando a pasta abre de novo, até o Braid fechar. O anexo, não: escolha a tela outra vez. Um pedido de comparação volta como pedido comum. Na cópia de um [experimento antigo](iteracao-em-code.md#experimentos-que-você-já-tem), o painel mostra só a conversa. Para trocar de repositório, abra a **Conversa livre**. Enquanto a tarefa não tiver pedido nem conversa, a descrição aparece no campo de mensagem, sem ser enviada. Os itens do contexto aparecem acima do campo de mensagem da tarefa, e um clique anexa o item ao próximo pedido. Pedidos preparados em **Designer**, como **Implementar**, vão para a conversa da pasta aberta. [Tarefas](tarefas.md) explica como criar, começar, atualizar, concluir e descartar uma tarefa, e o que o Braid faz no Git.

**Recolher conversa**, no começo da barra do chat, dá a largura do painel ao **App** ou aos **Arquivos**; **Mostrar conversa** o traz de volta. Rascunho, anexos, posição da leitura e uma resposta em andamento continuam. O painel reabre sozinho quando chega um pedido de permissão ou uma pergunta do agente, quando você usa **Enviar erros ao agente** ou quando um texto é preparado para este chat, como em **Pedir ao agente** ou **Enviar para o chat**. A escolha vale enquanto o projeto está aberto: ao entrar em um projeto, a conversa começa aberta.

**Anexar** mostra o que de fato vai no próximo pedido. O Braid seleciona uma tela ao abrir um projeto ou um `.fig`, mas não a anexa: ela só vai com o pedido depois que você a escolhe.

- **Nos dois chats:** marque **Anexar**, escolha um item no seletor de contexto ou use uma sugestão sobre a seleção.
- **Em Tarefas:** **Implementar** e as outras ações sobre uma tela, como **Usar só alterações**, também a anexam.
- **Na conversa livre de Design**, clicar em uma camada, no Canvas ou em **Layers**, a anexa. O mesmo vale para a tela que você acabou de criar, colar ou capturar e para a que o agente desenhou. Desmarque **Anexar** para que os próximos cliques não anexem nada até você marcar de novo.

A escolha vale para aquela camada. Com outra selecionada, é preciso escolher de novo. Em [**Usar só alterações**](comparar-alteracoes.md), o pedido fica vinculado à camada original até você sair do modo incremental.

Alguns textos preparados pelo Braid, como os de tokens e de registries, saem sem a tela: isso vale só para aquele pedido, até ele ser enviado ou o rascunho ser apagado ou trocado. Depois volta o que você deixou marcado, e um texto como o de **Pedir ao agente** segue essa marcação. Marcar ou desmarcar **Anexar** passa a ser a sua escolha.

Uma **tela anexada** é uma camada de um arquivo de telas com **Anexar** marcado. A **Biblioteca.ds.fig** não conta: em **Tarefas**, marque **Anexar** nela, escolha-a no seletor de contexto ou use **Implementar** em **Designer** para enviá-la com o pedido; ela continua não valendo como tela: não há comparação nem referência visual, e a varinha não oferece implementá-la. Sem tela anexada, **Inspecionar e corrigir** funciona em qualquer tamanho de janela, sem exigir a medição 1:1.

Com o chat vazio e nenhuma tela do Canvas anexada, as sugestões partem do app: **Criar uma tela** e **Mudar esta tela** começam o pedido no campo de mensagem, e você completa a frase. Se houver uma tela selecionada, **Implementar tela** a anexa. Com uma tela anexada, as sugestões são as da implementação a partir do design, como **Implementar tela** e **Implementar em três etapas**.

Em **Tarefas → App**, o foco não vai para o campo de endereço quando há um app para rodar ou um servidor ativo, nem sai de um campo de texto em uso.

No **Canvas** e em **Protótipo**, o chat fica à esquerda. Em **Tokens**, abra o agente de Design sob demanda. Para repassar uma mensagem entre agentes, selecione o destinatário e compartilhe o trecho pelo histórico da tarefa.

No chat, o espaçamento de um parágrafo e as bordas das linhas de tabela já exibidas se mantêm quando novos blocos ou linhas chegam durante a resposta.

- Clique em **Histórico** ou no título da conversa para buscar por título, trecho ou seleção. A busca permanece no topo e a lista marca a conversa atual. O botão de balão com um sinal de mais inicia um **Novo chat**.
- Os ícones de plugue, processador, terminal e livro controlam a conexão, a **Sessão ACP**, os **Eventos ACP** e as **Skills**. Use **Voltar à conversa** ou **Esc** para retomar o rascunho.
- Clique no nome do agente no campo de escrita para configurar o provedor e as permissões. A varinha abre sugestões de pedido.

### Selecionar o contexto do pedido

No chat de Designer ou de Tarefas, clique no nome ao lado de **Anexar**. A busca já abre pronta para digitar. Procure pelo nome, categoria, página ou arquivo. A busca inclui os grupos recolhidos e ignora acentos e diferenças entre maiúsculas e minúsculas. Por exemplo, `chevron right` encontra `chevron-right`.

- Para explorar a **Biblioteca.ds.fig**, abra uma categoria de Assets, como **Formulários**, ou expanda **Ícones** para ver os desenhos. Cada conjunto aparece uma vez. Escolher **Button** seleciona o conjunto inteiro.
- Na busca por `check`, o ícone de nome exato vem primeiro. Confira o arquivo e a página na segunda linha para distinguir o ícone do componente **Checkbox**. Use **↑** e **↓** para navegar e **Enter** para escolher ou alternar um grupo. **Limpar busca** restaura a posição na lista.
- **Atual** marca a seleção, inclusive uma camada interna escolhida no Canvas. **Esc** ou um clique fora fecha o painel sem mudar a seleção, o rascunho ou **Anexar**. Confirmar um item marca **Anexar** e mantém o pedido em edição. Uma camada da **Biblioteca.ds.fig** só é anexada assim ou marcando **Anexar** (veja [tela anexada](#painel-do-agente)).

### Escolher quanto do protótipo o agente recebe

Quando o arquivo aberto tem fluxos ou ligações, o chat de **Tarefas** mostra **Protótipo** abaixo da seleção. Com a tela anexada, escolha:

- **Só a seleção** é o padrão. O agente recebe as ligações da camada anexada e das que estão dentro dela, e os fluxos que começam ali.
- **Arquivo inteiro** inclui todos os fluxos e ligações do arquivo da seleção.

Em um arquivo antigo do Figma, sem fluxos, a tela inicial de cada página conta como um fluxo.

O agente recebe o gatilho, a ação, o ID e o nome do destino, as opções de overlay, a rolagem e um resumo das ações que mudam variáveis. Camadas ocultas e endereços ficam fora: de uma ação **Abrir link**, ele só sabe que ela abre um link. Um texto do arquivo em que o Braid reconhece um endereço chega como `[link]`. Ele reconhece `esquema://…`, `mailto:`, palavras que começam com `www.` ou `//`, e um domínio com a terminação em minúsculas seguido de barra, como `exemplo.com/…`. Um endereço escrito de outro jeito, como `exemplo.com` sem barra ou `Exemplo.Com/…`, chega como está no arquivo. Um nome parecido com um endereço, como `Node.js/React`, também vira `[link]`.

A escolha vale para os próximos pedidos sobre o mesmo arquivo, enquanto o projeto estiver aberto. Outro arquivo começa em **Só a seleção**, e só um por vez fica em **Arquivo inteiro**: ao escolhê-lo em um segundo arquivo, o primeiro volta para **Só a seleção**. A fila de telas e **Continuar** seguem a mesma escolha. Durante o pedido, o agente pode reler pelo MCP só o que você escolheu, e não consegue ampliar o alcance. O acesso termina com o pedido, inclusive quando você o cancela. Em **Designer**, no MCP externo e sem a ponte ao vivo, o MCP não traz o protótipo.

O protótipo divide o limite do pedido com a descrição da tela e pode usar um quarto dele, ou mais se a tela for pequena. Se faltar espaço, saem primeiro as ligações das outras telas, depois os fluxos, depois o resto da tela da seleção e, por último, a própria seleção. Dentro da mesma tela, a rolagem sai antes das ligações. O pedido conta as ligações, os fluxos e as camadas com rolagem que ficaram fora.

## Implementar e conferir em Tarefas

Para uma segunda implementação, veja [Comparar alterações](comparar-alteracoes.md). Consulte os contratos de [IR compacta e Design-JSX](contexto-compacto.md) e de [correspondência de componentes, tokens e ícones](correspondencias-do-projeto.md).

Para testar uma mudança sem mexer na pasta do projeto, crie uma [tarefa](tarefas.md). Consulte [Pontos de restauração, experimentos antigos e prévias](iteracao-em-code.md) para reverter um pedido ou conferir a mesma rota em três larguras.

- **Arquivos** abre a árvore do repositório selecionado em modo de leitura com realce de sintaxe (*syntax highlighting*) adaptado aos temas claro e escuro (com fallback automático para texto puro em arquivos muito grandes para preservar a fluidez). Escolha um arquivo e use **Pedir ao agente** para preparar uma mensagem com o caminho relativo ou **Abrir no editor** para [editar no seu programa](#abrir-no-editor). Atualize a árvore após alterações externas. O leitor aceita texto UTF-8 até 1 MiB e 20 mil linhas. Exibe até mil entradas por pasta e omite caminhos ocultos, links simbólicos e pastas de dependências e build.
- **Componentes** reúne **No projeto** (a [biblioteca de componentes](guia-de-uso.md#componentes-react-do-projeto) com exports TSX do repositório e itens dos registries consultados), **Registries**, **Composições** (monte e salve conjuntos ou prepare o JSX com imports para o agente) e **Plugins**. Os [vínculos com o Figma](guia-de-uso.md#componentes-react-do-projeto) ficam em **Designer → Vínculos**.
- **Tokens** permite conferir e editar os vínculos de cores do perfil. Em **Code Connect**, **Aplicar no código** aplica um token de cor, tipografia, espaçamento ou raio no TSX local e permite desfazer o último ajuste. **Revisar lote** permite selecionar várias trocas do componente, conferir o antes e o depois e confirmar uma única gravação. **Analisar todos** mede os vínculos salvos na página atual e monta componentes e variantes ausentes em prévias isoladas via Vite com as props do vínculo e o tema CSS da página. Em **Contexto das prévias**, configure os providers de tema, rota e estado. As medidas marcadas como **A conferir** ficam fora da contagem de diferenças e das correções automáticas. **Revisar lote completo** agrupa as trocas disponíveis por TSX. **Desfazer tudo** reverte o último lote se todos os arquivos continuarem intactos. As ações usam tokens conferidos no tema da prévia e dispensam um turno do agente. Escolha **Pedir ajuste ao agente** para preparar um pedido com o componente, o token de fundo selecionado, quando houver, e as diferenças de estilo medidas entre a instância React via Vite e o Figma. Revise antes de enviar.
- **Code Connect** vincula componentes, imports, variantes, props e slots do Design System. Quando a camada é um conjunto de variantes, escolha em **Variante** qual comparar. Se o app não tiver uma instância visível com essa aparência, o Braid mostra o componente do projeto montado sozinho, com o rótulo **Isolado via Vite**. **Na página** volta ao app, por exemplo para abrir uma rota que mostre o componente, e **Focar** retorna à comparação. Um valor sem prop equivalente, como `state=focus`, aparece em **Sem equivalente no React**. No mapeamento de uma prop booleana, o valor do eixo `state` do Figma com o mesmo nome, como `state=disabled`, liga a prop. A tela acompanha a camada escolhida no seletor de contexto, sem substituir uma edição não salva. As notas de uso ficam disponíveis ao agente. A IR e o MCP resolvem a mesma instância, priorizando valor fixo, override, variante e valor padrão, nessa ordem. O agente recebe os vínculos da seleção e instruções para verificar os imports e as APIs no repositório. Salvar e remover vínculos atualiza o perfil do projeto. **Exportar JSON** também grava uma cópia do perfil ativo em `braid.connect.json`.
- **Chat de Tarefas e prévia sob demanda** reúne o histórico da sessão de Tarefas com renderização segura de Markdown (títulos, listas, checklists, citações, tabelas GFM, links externos e blocos de código inline com realce de sintaxe e botão **Copiar**, preservando o ocultamento do bloco interno de proposta de tokens durante e após o streaming — recurso compartilhado também pelo chat de **Designer**), o botão **Ver referência do Figma** ao lado da seleção anexada (abre o frame em modal com zoom), os detalhes expansíveis da medição visual automática (`Diferença visual`) e a miniatura clicável da captura salva do Chrome (`.braid/preview-<id>.png`) ou da prévia HTML isolada do simulador. Em **Designer → Tokens**, o painel abre o chat de Designer, que só lê o repositório para sugerir mapeamentos. **Configurar no código** leva o pedido ao chat de **Tarefas**.
- **App** mostra o site em execução. Quando o repositório declara um servidor Node/JS em `package.json` (Vite, Next.js, Astro, React Router, Remix, Nuxt, SvelteKit, Angular, Create React App, Rsbuild, Parcel, Webpack ou scripts `dev`/`start`/`serve`, inclusive em workspaces), a barra do **App** exibe controles para iniciar, reiniciar e parar o servidor local. Sem uma página aberta, o **App** oferece **Rodar projeto**, que também instala o que falta. Também é possível iniciar externamente e abrir uma URL local com porta, como `http://localhost:5173/checkout`. São aceitos `localhost`, `127.0.0.1` e `[::1]`. As portas do app (1420) e de depuração são reservadas. O limite de 8.192 bytes vale para a URL completa, incluindo os parâmetros e o fragmento após `#`, tanto ao abrir o site quanto ao capturar a imagem. A página pode carregar scripts e outros recursos externos. Use um projeto de confiança.

### Plugins do agente

Em **Componentes → Plugins**, a pessoa decide o que o agente de **Tarefas** recebe. O [guia de uso](guia-de-uso.md#plugins-de-cada-design-system) mostra as visões, os estados e as ações. Aqui estão as regras por trás delas.

#### Quem decide

- **Só vale o que foi aprovado neste computador.** O repositório guarda em `.braid/design-systems.json` apenas os nomes escolhidos, nunca comandos, endereços ou conteúdo. Um nome que chega por `git pull` espera a revisão.
- **A aprovação é do conteúdo.** Cada item tem uma versão fixa, e o app compara os arquivos guardados com os aprovados antes de cada conexão. Se o conteúdo mudar com a tela aberta, a aprovação é recusada.
- **Desligar retira a aprovação.** Se o arquivo do repositório voltar a citar o item, ou for editado ou apagado, o item precisa de uma nova revisão. Ele não volta pelo padrão do Design System.
- **O que o repositório traz começa de fora.** Skills de `.claude/skills` e `.agents/skills`, MCPs de `.mcp.json`, hooks de `.claude/settings.json` e as instruções `CLAUDE.md` e `AGENTS.md` da raiz só vão ao agente depois de incluídos. Se o conteúdo mudar, o Braid pede outra revisão.

#### Conexão por perfil

O projeto recebe os itens depois de conectado ao padrão do Design System. Os projetos criados pelo Braid já nascem conectados. Nos que a pessoa só abriu, a sessão começa sem os itens do padrão.

A conexão vale para o perfil e o Design System vistos na tela. Outro perfil do mesmo projeto, inclusive um que chegue por `git pull`, começa sem itens, mesmo que use o mesmo padrão. Voltar a um perfil já conectado não pede nada.

Para um perfil shadcn ainda sem conexão, o chat de **Tarefas** oferece um atalho para a ação de **Plugins**. O aviso **Este projeto usa shadcn/ui** considera o `components.json` da pasta aberta. Ao escolher um app em uma subpasta pelo seletor de servidor local, a oferta passa a considerar o arquivo desse app. Tema, registries e biblioteca continuam usando a raiz.

Se o arquivo declara um esquema, o Braid reconhece o do shadcn/ui e ignora os de outras bibliotecas, como shadcn-vue e shadcn-svelte. Configurações antigas sem esquema seguem os critérios anteriores. Mesmo sem o arquivo, uma seleção personalizada no repositório aparece como **Plugins escolhidos pela equipe**. A pessoa pode escolher uma destas ações.

- **Conectar** liga os itens citados no aviso e reconecta o agente. O npx só baixa pacotes depois do clique. Se o padrão mudou com o aviso aberto, nada é ligado e a lista é atualizada. As mensagens continuam visíveis, e o agente recebe um resumo delas em uma sessão nova. Se outra operação começar antes, a conexão espera por ela e o aviso diz o motivo. Mudar de perfil não cancela essa espera. Mudar de projeto ou de agente cancela.
- **Ver detalhes** abre **Plugins**.
- **Agora não** guarda a resposta nos dados do app, para este projeto e o padrão do shadcn/ui. A ação continua em **Plugins**.

Se o projeto foi conectado e o agente não, o aviso mostra o motivo e oferece **Tentar de novo**. Ele dá lugar às perguntas sobre a [conta do Codex](#entrar-no-codex) e o [repositório que configura o Devin](#repositório-que-configura-o-devin). O aviso não aparece em **Designer**, na prévia de templates, no simulador nem no Devin na nuvem ou em sandbox.

O que foi incluído de **Encontrados no repositório** e a chave do **Braid** não dependem dessa conexão. Enquanto houver algo do repositório que não foi incluído ou que mudou desde a inclusão, uma linha no chat informa, por exemplo, “AGENTS.md não incluído” e leva a essa lista. Ela aparece também em projetos criados pelo Braid. Um arquivo de instruções não conta quando outro que foi incluído já traz todo o conteúdo dele, como o `CLAUDE.md` que importa o `AGENTS.md`. A lista e **O que o agente recebe** dizem em qual arquivo o conteúdo está. Se esse outro arquivo mudar e esperar uma revisão, os dois voltam a contar. Com um agente **Personalizado**, só os MCPs contam nessa linha, e **Este projeto usa shadcn/ui** separa os itens que ficam ligados só para os outros agentes.

#### Quando o padrão muda

O padrão de um Design System é editado em [**Configurações → Design Systems**](guia-de-uso.md#mudar-o-padrão-de-um-design-system) e vale para os projetos deste computador que o seguem. Eles recebem a mudança na próxima conexão, sem que o Braid altere os arquivos deles.

- **Projeto personalizado:** mantém o que tem até a pessoa aceitar o padrão novo. Aceitar descarta a personalização. Depois de uma recusa, só outra mudança do padrão volta a contar como atualização, mesmo que o perfil use outro padrão por um tempo. Se o padrão, o projeto ou o perfil ativo mudar antes da resposta, ela é recusada. Ao personalizar, o Braid registra como estava cada padrão a que o perfil está conectado, para avisar também sobre os que não estão em uso.
- **Fora da atualização:** o que foi incluído de **Encontrados no repositório** e a chave do **Braid** são escolhas do projeto. O padrão só dá o valor inicial da chave.
- **Versão nova do plugin que acompanha o app:** atualizar o Braid não troca a versão aprovada. Ela continua valendo até a pessoa aceitar a nova, uma vez para cada padrão. O que estava ligado continua ligado, e o que a versão nova acrescenta entra desligado.

#### O que cada agente recebe

| Agente | Skills | MCPs | Instruções | Comandos, subagentes e hooks |
| --- | --- | --- | --- | --- |
| **Claude Code** | Sim | Sim | Sim | Sim |
| **Codex** | Sim | Sim | Sim | Não |
| **Devin CLI** local | Sim | Sim | Sim, no primeiro pedido | Não |
| **Personalizado** | Não | Sim, e os remotos só se o agente aceitar | Não | Não |
| Simulador e Devin na nuvem ou em sandbox | Não | Não | Não | Não |

O agente de **Designer** e a prévia de templates também não recebem esses itens. O MCP do Braid é separado: vai sempre para os dois e, em **Tarefas**, segue a chave do item **Braid**.

O Braid envia os servidores via ACP e não grava nada na configuração pessoal do agente. O pedido cita só as skills que a sessão recebeu e só fala das ferramentas do MCP do Braid quando ele foi enviado. Em um pedido geral sem tela anexada, só informa para que esse MCP serve. Se a sessão recebeu instruções do repositório, como `CLAUDE.md` ou `AGENTS.md`, o pedido avisa que, para as ferramentas do Braid, vale a lista atual.

Um agente **Personalizado** não é isolado: além dos MCPs enviados, ele usa a própria configuração, que o Braid não controla. O Braid não envia arquivos de instruções a esse agente e não sabe quais ele lê por conta própria. Por isso, o pedido não inclui o aviso sobre instruções antigas. Para os demais, consulte [o que a sessão não lê](#o-que-a-sessão-não-lê).

#### Quando um item fica fora

Um item com problema não impede a conexão. **O que o agente recebe** lista o que vai na próxima conexão e o motivo de cada ausência:

- **Falta uma variável:** só o MCP que depende dela fica fora, com o aviso `Falta a variável <NOME>`. [Informe a chave](guia-de-uso.md#informar-a-chave-de-um-mcp) na linha dele, em **Instalados**. Para o `.mcp.json`, veja [Chaves de MCPs do repositório](#chaves-de-mcps-do-repositório). As chaves dos provedores informadas em **Configurações**, como `ANTHROPIC_API_KEY` e `OPENAI_API_KEY`, contam como ausentes, para o autor de um MCP não poder pedir a chave do agente. Nesse caso, o aviso também diz que a chave do agente não vai para um MCP. O item mostra os nomes das variáveis que o MCP pede, com essas chaves primeiro.
- **Sobra uma citação:** o MCP fica fora se algum texto dele, até um nome, ainda tiver `${` depois de o Braid preencher as variáveis. O agente poderia trocar a citação por uma variável dele. Isso vale também para o valor de uma variável informada em **Configurações**.
- **Falta o Node.js.** O cartão do chat de **Tarefas** identifica os MCPs que dependem dele. Instale o [Node.js](https://nodejs.org/) e clique em **Tentar de novo** para reconectar o agente. Os demais MCPs continuam disponíveis.
- **Os arquivos mudaram:** o pacote fica fora se os arquivos guardados não forem os aprovados ou não puderem ser montados.
- **O servidor não iniciou.** Quando o agente identifica a falha, o Braid retira o servidor da lista de ferramentas disponíveis e avisa pelo nome, sem copiar o diagnóstico do agente. Para o MCP oficial do shadcn, o cartão oferece **Tentar de novo** e substitui a notificação.

O **Codex** informa falhas durante a conexão e tem até 30 segundos para iniciar os MCPs do projeto. O **Claude Code** pode informar falhas no primeiro pedido. O Braid reconhece os avisos individuais e agrupados do adaptador ACP v1 que instala. No **Devin CLI** local, a conexão pode terminar sem um aviso que identifique o servidor que falhou. Nesse caso, o Braid não consegue confirmar a falha. A falta do Node.js é detectada pelo próprio Braid antes de enviar o MCP.

**Sessão** mostra os servidores enviados. Isso não garante que o provedor tenha iniciado os processos.

O Devin ainda lê as skills de `.agents/skills` do repositório e, fora do sandbox, recebe a lista das que não se aplicam à sessão. É um pedido em texto, não um bloqueio. Se não for possível montar a lista, o agente conecta e o Braid avisa.

#### Chaves de MCPs do repositório

Em **Plugins → Instalados → Encontrados no repositório**, abra o arquivo e confira o destino e o conteúdo antes de incluir o MCP. Depois da inclusão, a linha do servidor permite informar, trocar ou remover a chave. Isso independe da conexão com o padrão. A mudança vale na próxima conexão do agente.

Um servidor remoto precisa ter destino fixo. Para um servidor local, o Braid aceita somente o próprio pacote do npm iniciado diretamente pelo `npx` com versão exata. Quando há chave, o Braid faz a [instalação temporária](#chaves-dos-mcps) usada também para plugins. A linha explica a recusa se o comando puder executar um arquivo do projeto ou se o Braid não conseguir confirmar o que será executado.

O valor fica no cofre do sistema, vinculado ao projeto, ao perfil, ao servidor, à variável e ao conteúdo aprovado. Se a definição mudar, o MCP fica fora da próxima conexão até nova revisão. Ao aprovar outro conteúdo ou deixar de incluir o MCP, o Braid remove as chaves da aprovação anterior em todos os perfis do projeto. Informe a chave novamente para o conteúdo novo.

#### Mudanças e reconexão

As mudanças valem na próxima conexão. A barra da aba conta as que ainda não chegaram ao agente e oferece **Reconectar**, que vale só para **Tarefas**. Como os itens de uma sessão não mudam depois de aberta, o agente começa outra, com um [resumo da conversa](#continuar-uma-conversa).

As verificações aprendidas em **Skills do projeto** são outra coisa e ficam só no chat, em [**Skills**](#skills-e-revisão).

#### Skill oficial e Explorar

- O Braid traz os 22 arquivos da [versão oficial](https://github.com/shadcn-ui/ui/tree/7d685c2bd1f478c9227ccf762c5724d98d15bbcd/skills/shadcn) da skill shadcn, sem adaptações, e não precisa de rede para usá-los. Eles vêm aprovados no padrão dos perfis shadcn. A [skill](https://ui.shadcn.com/docs/skills) libera comandos da CLI do shadcn sem pedir permissão no Claude Code, e a aba mostra esse aviso.
- **Explorar** oferece plugins e skills de repositórios públicos e pacotes MCP do npm. As [fontes](../src-tauri/marketplace/README.md) valem para todos os projetos deste computador. Desativar uma preserva os projetos e a sessão.
- **Instalar**, em **Plugins**, exige um projeto conectado ao padrão. O Braid baixa a pasta da skill direto do GitHub, no commit exibido, confere o conteúdo e guarda nos dados do app. O repositório não muda.
- **Plugins de terceiros** são baixados em um commit exato e só são instalados ou atualizados depois da [revisão](guia-de-uso.md#revisar-um-plugin), que vale uma vez para aquele conteúdo, no projeto ou no padrão. A aba procura versões novas uma vez por visita, sem trocar nada sozinha. As [regras e os limites da revisão](../src-tauri/marketplace/README.md#revisão-de-um-plugin) estão com as fontes.
- **Adicionar** inclui um plugin, uma skill ou um MCP que não está em uma fonte, com a mesma revisão. As [regras de cada opção](../src-tauri/marketplace/README.md#adicionar-à-mão) estão com as fontes. O que entra assim não é conferido em busca de versões novas.
- O Context7 envia consultas ao serviço externo.

#### Chaves dos MCPs

A pessoa [informa a chave](guia-de-uso.md#informar-a-chave-de-um-mcp) na linha do MCP, e o Braid a guarda no cofre do sistema: Acesso às Chaves no macOS, Gerenciador de Credenciais no Windows e Secret Service no Linux. Nos dados do app ficam só os nomes das variáveis.

- O cofre é lido só ao conectar, e só para os MCPs que vão na sessão. A chave vence uma variável de mesmo nome informada em **Configurações**.
- Se o cofre estiver bloqueado, o agente conecta sem esses MCPs, e o chat diz o motivo. Uma chave que sumiu do cofre conta como ausente e nunca é trocada por outro valor.
- Uma chave pode ter o nome da credencial de um provedor, como `OPENAI_API_KEY`, porque a pessoa a digitou para aquele MCP. A do agente continua fora.
- O agente recebe o valor para iniciar o servidor. O Braid o oculta nos erros de conexão, mas não controla o que o agente ou o MCP fazem com ele.

**Pacotes do npm com chave.** Ao conectar, o Braid resolve o Node.js fora do projeto e instala a versão aprovada em uma pasta temporária com cache próprio. O npm não executa os scripts de instalação nem recebe a chave do MCP. O agente inicia o servidor na pasta do projeto com os caminhos completos do Node.js e do arquivo indicado pelo pacote. Assim, o projeto não escolhe o interpretador e uma cópia anterior do cache do `npx` não substitui o pacote.

**Downloads e uso offline.** O Braid separa os downloads pelo conjunto de pacotes e versões exatas. A cada conexão, cria uma cópia temporária para execução. Quando todos os dados necessários estão no cache privado, o MCP pode iniciar sem rede. O cache pessoal do `npx` permanece intacto.

Ao abrir, o Braid remove os downloads sem uso há mais de sete dias. Uma instalação em andamento ou uma sessão aberta, inclusive em outra cópia do app, protege os respectivos downloads. A preparação e o encerramento da sessão renovam o prazo mesmo quando o npm só lê arquivos. A primeira instalação e a reconexão depois de uma limpeza podem exigir rede.

Ao atualizar, o Braid ainda consulta o cache compartilhado da versão anterior em modo offline. Se encontrar o pacote ali, preserva esse cache em conjunto. Novos downloads ficam separados. Na primeira limpeza em que o cache antigo já parece vencido, o Braid dá mais sete dias para reutilizá-lo, porque as versões anteriores não registravam cada uso.

O Braid prepara até três pacotes por vez e reserva até 30 segundos para o conjunto antes de iniciar o agente. Esse tempo não consome o prazo de conexão do agente. Se a instalação falhar ou o Braid não identificar o programa do pacote, o chat avisa e o MCP fica de fora. A cópia temporária é removida ao encerrar a conexão. Pacotes que dependem de scripts de instalação ou de um executável que o Node.js não interpreta podem não funcionar. A configuração pessoal do npm ainda determina a origem dos pacotes. A versão aprovada não fixa todas as dependências.

**Limites da revisão.** A revisão avisa quando um script citado pelo plugin menciona `npx`, `bunx` ou `uv run`. O aviso não impede guardar a chave. A análise procura texto, pode perder comandos montados em tempo de execução e não isola programas iniciados pelo próprio script. O MCP continua podendo ler arquivos do projeto. Um [adaptador instalado pela pessoa](#conexão-acp-adaptadores-servidor-mcp-e-limites) também pode seguir a versão escolhida pelo projeto.

#### Dados do conjunto

As aprovações, as escolhas e as cópias dos arquivos ficam em `dev.braid.app/plugins-v1`, na pasta de dados do app. As pastas montadas para cada sessão ficam no cache do sistema. Se o sistema as apagar, o Braid as recria com o mesmo conteúdo antes do próximo pedido ou pede para reconectar.

Ao iniciar e ao substituir ou remover uma versão, o Braid confere todas as aprovações dos projetos e padrões deste computador. A limpeza preserva as versões em aprovação ou usadas por sessões abertas, inclusive em outra cópia do app. Depois que a última sessão fecha, a versão sem uso sai na próxima limpeza. Se não conseguir ler um arquivo de aprovações, o Braid adia a limpeza. Os dados próprios de cada plugin ficam intactos.

Duas cópias do app coordenam as gravações. Se a escolha de plugins do projeto mudou no disco, reabra o projeto antes de editar. Ao abrir um projeto ou trocar de perfil, o Braid consulta a opção do próprio MCP separadamente, sem repetir a busca no repositório.

Na leitura de arquivos guardados, o Braid recusa um link colocado no lugar do arquivo depois da conferência. A proteção cobre o último componente do caminho. Ainda existe um intervalo em que outro processo com acesso à pasta pode trocar uma pasta superior.

Um arquivo danificado não impede a conexão nem aprova nada:

| Arquivo danificado | O que acontece | Quando recomeça |
| --- | --- | --- |
| Do projeto | O agente conecta sem os itens, com aviso, e nada do projeto aparece como aprovado. O Devin volta a perguntar sobre o repositório. | Na primeira mudança, sem aprovações |
| Do padrão do Design System | Os projetos que o seguem conectam sem os itens. | Ao conectar ou criar um projeto, voltar ao padrão, mudar o próprio padrão ou um item que depende dele. Volta com o que acompanha o app, tudo desligado, menos o MCP do Braid |
| Das fontes de **Explorar** | Voltam só as fontes que acompanham o app. As que a pessoa adicionou somem, e o que já foi instalado continua. | Ao atualizar ou mudar as fontes |

O arquivo antigo é guardado como `*.damaged.json`, no lugar de uma cópia anterior.

### Quem responde pelo quê

Em **Tarefas**, cada assunto tem um dono. O pedido orienta essa divisão, mas é o agente que escolhe a ferramenta.

| Assunto | Quem responde | Disponível quando |
| --- | --- | --- |
| Configuração do projeto, instalação de itens, componentes instalados, regras de composição e tema em código | Skill e CLI do shadcn | A skill, quando [a sessão a recebe](#o-que-cada-agente-recebe). A CLI, pelo terminal |
| Buscar e ver itens de registries e preparar o comando de instalação | MCP do shadcn | O perfil está [conectado ao padrão](#conexão-por-perfil) e o MCP, ligado |
| Página aberta, console e rede | Chrome DevTools | O navegador é [compartilhado com o agente](#navegador-chrome-compartilhado-e-recuperação-de-capturas) |
| Telas, imagens e tokens do `.fig`, vínculos com o código e comparação com o desenho | MCP do Braid | O item **Braid** está ligado em **Plugins** |

Com uma tela anexada e o item **Braid** ligado, o pedido manda consultar o MCP do Braid. Se o pedido não depende dela, desmarque **Anexar**.

Em um perfil shadcn, quando o pedido precisa de um componente que falta no projeto e existe em `@shadcn`, o agente é orientado a propor a instalação: ele diz qual é, mostra o comando, faz o que não depende dele e espera a sua resposta. Se você já autorizou no pedido, ele instala. Se recusar, ele usa os componentes locais ou HTML. Na [sequência de telas](guia-de-uso.md#começar-pelas-telas-do-design), ele não espera: usa o que existe e diz no fim o que vale instalar.

O MCP do Braid oferece oito ferramentas, todas só de leitura:

| Ferramenta | Para quê |
| --- | --- |
| `list_frames` | Ver os documentos abertos, as páginas e as telas. Com [**Arquivo inteiro**](#escolher-quanto-do-protótipo-o-agente-recebe), traz os fluxos e as ligações do arquivo em `prototype` |
| `get_implementation_context` | Obter medidas, estilos, vínculos e pendências de uma tela, em páginas. Traz também os modos ativos (`activeModes`), as props das instâncias (`componentProps`), os ícones (`resolvedIcons`), a classificação das instâncias sem vínculo (`obra_custom` ou `@shadcn/<item>`) e os [desvios de cor](contexto-compacto.md) (`tokenDrift`). Dentro do [alcance escolhido](#escolher-quanto-do-protótipo-o-agente-recebe), traz os fluxos e as ligações em `prototype` |
| `get_image_asset` | Obter a imagem original de uma camada |
| `render_frame_svg` | Ver os vetores em um SVG aproximado |
| `get_design_tokens` | Obter os tokens e as variáveis do Figma, com os modos de cada coleção em `collections` |
| `get_design_grounding` | Achar no projeto os componentes, tokens e ícones do desenho, com os [vínculos salvos e suas props](correspondencias-do-projeto.md) em `savedLinks` |
| `design_diff` | Ver o que mudou na tela desde o [último marco](comparar-alteracoes.md) |
| `compare_preview_to_figma` | [Comparar a página com o desenho](#comparação-automática-em-tarefas) |

A lista é fixa. A ponte recusa qualquer outra ferramenta, mesmo que o agente a chame pelo nome.

O resto do MCP do Braid fica fora de **Tarefas**:

- **Só em Designer:** a edição do Canvas, a conversão de código em telas, `get_shadcn_context`, `list_components`, `list_component_sets`, `get_active_design_system`, `get_project_skills` e `get_code_connect`.
- **Em Designer e na [CLI externa](cli-e-mcp.md):** `list_documents`, `query_nodes`, `lint_document`, `get_frame_ir`, `audit_ds_coverage` e `list_variable_collections`.

### shadcn/ui no agente de Tarefas

O agente usa `npx shadcn@4.24.1`, a mesma versão das ações de [Componentes → Registries](guia-de-uso.md#componentes-do-shadcnui), mesmo que a skill cite `@latest`. Ele é avisado de que `add --yes` ainda pergunta antes de substituir um arquivo e, sem resposta, para no meio com código 0.

Nos pedidos gerais de Tarefas com perfil shadcn, o agente é orientado a usar a skill e o MCP do shadcn que a sessão recebeu, ou a CLI quando faltarem, e a seguir os aliases, a base, os ícones, os tokens e os exports do projeto. Quando a skill oficial está na sessão, o pedido deixa para ela a explicação de `asChild` e `render`. O fluxo oficial consulta registries, busca itens, examina exemplos, prepara o comando e revisa as mudanças com [`add --dry-run` e `--diff`](https://ui.shadcn.com/docs/cli). Ao publicar uma origem própria, disponibilize o [índice compatível com MCP](https://ui.shadcn.com/docs/registry/mcp). Verifique alterações e permissões, especialmente para código de terceiros. As instruções de revisão no chat não substituem os controles de execução do provedor.

A CLI e o MCP do shadcn podem ler o projeto e acessar os serviços configurados. Os dois usam a credencial de um registry privado que esteja em `.env.local`, na pasta aberta. Sem a variável, param antes da consulta e dizem qual falta. Isso foi medido com a versão 4.24.1. Um monorepo com o arquivo em outra pasta não foi testado.

### Servidor de desenvolvimento local em Tarefas

Ao abrir um projeto, em qualquer área, e ao entrar em **Tarefas**, o Braid lê estaticamente `package.json`, lockfiles (`pnpm`, `npm`, `yarn` ou `bun`) e workspaces do repositório selecionado. Quando identifica um ou mais scripts de servidor web, exibe na barra do **App**, em **Tarefas**, um controle compacto estilo VS Code (com seletor de script quando há múltiplas opções).

- **Confirmação na primeira execução:** iniciar um servidor executa o script configurado no `package.json`. Antes da primeira execução, o app exibe a pasta, o comando exato do gerenciador e o conteúdo do script para confirmação. A aprovação é salva localmente por hash SHA-256 em `dev.braid.app/dev-server-trust-v1.json` (sem gravar caminhos nem scripts em texto puro) e é revogada automaticamente se o script, ou os scripts `pre` e `post` que rodam com ele, mudarem, ou se outra pasta passar a ocupar o mesmo caminho. Projetos criados pelo Braid já nascem aprovados. Aprovações feitas antes de o Braid conferir a pasta pedem uma nova confirmação.
- **Integração com o App e com o agente:** quando o servidor informa a URL local (normalizando `0.0.0.0` e `[::]` para `localhost`), o campo do **App** é preenchido automaticamente com atalho **Abrir no App** (o campo em que você está digitando não muda), preservando a escolha de compartilhamento e a sessão ACP de Tarefas. Parar ou reiniciar o servidor mantém o Chrome aberto e funciona mesmo durante uma execução do agente. Enquanto o servidor estiver ativo, o pedido de Tarefas informa a URL ao agente para evitar servidores duplicados no terminal.
- **Saída e ciclo de vida:** o botão de terminal abre o painel recolhível **Saída do servidor** (limitado às últimas 300 linhas, sem códigos ANSI e com redação de credenciais). Ele também abre quando falha algo que você pediu com um clique ou um app que já estava rodando. Se você estiver no Canvas, ele aparece ao entrar em **Tarefas**. As outras falhas aparecem no centro do **App**, com **Ver saída** quando há um script para rodar. Em projetos criados pelo Braid, o painel também lista as importações do Design System ativo que não existem no projeto. Trocar Design System ou configurações do ACP mantém o servidor rodando; trocar de projeto, trocar de repositório ou fechar o Braid encerra somente o grupo de processos iniciado pelo próprio aplicativo.

#### Rodar projeto

**Rodar projeto**, na barra superior, aparece em **Designer** e em **Tarefas** quando o repositório tem um servidor que pode ser iniciado. Um clique confere o ambiente, instala as dependências se for preciso, inicia o servidor e abre o app em **Tarefas → App**. Sem uma página aberta, o **App** mostra o mesmo botão e o andamento do mesmo pedido.

- **Confirmação:** um projeto criado pelo Braid roda sem perguntas até que o script mude ou que seja preciso instalar algo novo. A aprovação vale para aquela pasta. Ela não acompanha uma cópia, não vale em outro caminho nem passa para outra pasta colocada no lugar, como um repositório clonado de novo. Em outros repositórios, o diálogo mostra os comandos que serão executados, numerados e em ordem, incluindo os scripts `pre` e `post`. Quebras de linha aparecem como `⏎`, e caracteres invisíveis, pelo código, para que um comando não se passe por outros. Se eles mudarem antes do clique, o diálogo mostra a versão nova e pergunta outra vez. Quando só as bibliotecas mudaram, o botão mostra **Atualizar e rodar**. Se o script já foi aprovado e falta aprovar a instalação, o diálogo pergunta só por ela.
- **O que a aprovação cobre:** os comandos do diálogo e os arquivos que definem a instalação, que são os `package.json`, a configuração do gerenciador e o arquivo de travamento. Se eles mudarem, a próxima instalação pede nova confirmação. A aprovação não acompanha o conteúdo de outros arquivos que eles usam, como o código chamado por um `postinstall`, o arquivo indicado em `yarn-path` ou um `.yarnrc` em uma pasta acima do projeto. Uma mudança só em `.npmrc` ou `.yarnrc` também não pede nova confirmação para iniciar o app.
- **Código de outras pessoas:** a aprovação acompanha a pasta, não o conteúdo dos arquivos. Depois de um `git pull` ou da troca de branch, um `vite.config.ts` diferente ainda roda sem pergunta, inclusive no início automático. Antes de trazer mudanças que você ainda não revisou, pare o app e deixe o projeto em **Designer**. O projeto reabre na última área usada, e em **Designer** o app não inicia sozinho. Volte a **Tarefas** só depois da revisão. Se a última área foi **Tarefas**, ou se o Braid ainda não lembra uma área para a pasta, revise as mudanças antes de abrir o projeto.
- **Ambiente:** se faltar o Node.js ou o gerenciador de pacotes, o diálogo leva à página oficial e permite verificar novamente. Sem o Google Chrome, o app roda e você pode copiar o endereço. O Braid não lê `.nvmrc` nem `mise.<ambiente>.toml` e não usa programas guardados dentro do repositório. Se o Node.js ou o gerenciador só existir ali, como pode acontecer com devbox, flox ou direnv, ele aparece como não encontrado.
- **Durante a execução:** o menu ao lado do botão permite cancelar e ver a saída. Depois, **Ver app** volta ao **App** sem reiniciar o servidor nem recarregar a página, e o menu oferece **Reiniciar** e **Parar**.
- **Projeto recém-criado:** a [instalação em segundo plano](guia-de-uso.md#o-app-do-projeto) não inicia o servidor. Se você entrar em **Tarefas**, o app abre sozinho no fim dela. Um clique no botão nesse momento continua a mesma instalação e também abre o app no fim. Se o agente de **Tarefas** estiver conectando ou trabalhando, a instalação espera ele terminar.
- **Pedidos em Tarefas:** enquanto as dependências são instaladas, o envio em **Tarefas** fica bloqueado, e o texto digitado é mantido. O Canvas continua livre.
- **Enquanto o app abre sozinho:** em um projeto recém-criado pelo código, e em qualquer projeto cuja página vai abrir compartilhada com o agente, o envio também espera, com o aviso “O app está abrindo. Seu pedido já pode ser escrito.” Ele é liberado quando o app abre ou quando o [início automático](#o-app-já-rodando) desiste, por qualquer motivo. No projeto criado pelo código, um clique em **Rodar projeto** nesse intervalo mantém a espera até a página abrir, o pedido falhar ou ser cancelado, ou você parar o servidor. **Conectar agente** continua disponível, menos enquanto o Chrome abre a página compartilhada, e uma sessão já conectada envia normalmente, exceto no projeto recém-criado pelo código. Se você trocar de projeto ou aplicar um tema enquanto o Chrome abre a página compartilhada, o Braid espera a abertura e continua sozinho.
- **Com o agente trabalhando:** se for preciso instalar, o pedido espera o agente de Tarefas terminar. A sessão conectada continua: o app abre em uma aba isolada. Se o agente já usa outra aba, o **App** só preenche o endereço, e abrir a página depende de você.
- **Falhas:** o aviso mostra o motivo e a opção de tentar novamente. Se o servidor de um repositório que o Braid não criou encerrar com erro e o projeto declarar uma versão do Node.js, o aviso também mostra essa versão e a que está em uso. Se o motivo puder ser uma instalação incompleta, a opção também instala. Uma instalação que passa de 10 minutos é encerrada.

Se o servidor estava parado e a aba do app continuou aberta, ela é recarregada no mesmo endereço. Trocar de projeto descarta o pedido. Iniciar o servidor pela barra do **App** nunca abre o app.

Criar e rodar projetos só foi testado no macOS. Windows, Linux, o Node.js 22.12 e o Yarn 4 não foram testados.

#### O app já rodando

Na primeira vez que a área **Tarefas** aparece em cada abertura do projeto, o Braid inicia o app e o abre no centro, sem clique, se todas as condições valerem:

- os comandos do projeto já foram aprovados nesta mesma pasta e não mudaram (isso [não inclui o conteúdo dos outros arquivos](#rodar-projeto));
- as dependências estão instaladas;
- Node.js, gerenciador de pacotes e Google Chrome estão disponíveis;
- existe um único script aprovado, ou você já rodou um deles antes.

Fora disso, o centro mostra **Rodar projeto** e o motivo em uma linha. O início automático não aprova comandos, não instala, não abre diálogos nem a saída do servidor e não muda de visão. Se falhar, não tenta de novo.

- **Quando você age:** um clique em **Rodar projeto** assume o pedido, sem iniciar um segundo servidor. **Parar** vale até você abrir o projeto de novo. Trocar de projeto descarta o início. Se você voltar a **Designer** enquanto o app inicia, ele abre em **Tarefas** sem trocar a visão.
- **O que você escreve fica:** a página que abre sozinha não substitui um endereço que você está digitando nem uma página que você abriu.
- **Vite já em execução:** o Braid reconecta à instância lembrada e abre o app. Se encontrar outra, o centro mostra **Conectar e abrir** para cada uma e não inicia um segundo servidor.
- **Compartilhamento:** o Braid lembra neste computador, para cada projeto, se você compartilha a página com o agente. Sem escolha anterior, um projeto recém-criado abre compartilhado com agentes locais, e os demais abrem isolados. A escolha de compartilhar vale enquanto a aprovação valer: se você precisar confirmar os comandos de novo, a página abre isolada até você compartilhá-la outra vez. Com uma sessão conectada ou um pedido em andamento, a página sempre abre isolada, para não encerrar a conversa.

Escolher em **Projetos** o projeto que já está aberto apenas volta a ele e não inicia nada.

#### Quando o Vite já está em execução ou a porta está ocupada

Para scripts já aprovados, o Braid procura instâncias do Vite ao abrir o projeto, ao entrar em **Tarefas**, ao voltar à janela com a área **Tarefas** visível e antes de iniciar o script. Na primeira execução, clique em **Iniciar Vite** e aprove o comando. A busca considera os processos Node.js do usuário na pasta exata do script, inclusive em workspaces, mesmo que estejam em portas diferentes da configurada. Se o Vite indicar outra porta no erro `vite:command-lock`, o Braid também verifica essa instância.

Quando encontra uma instância por conta própria, o Braid mostra a escolha no centro do **App** e não abre nenhum painel. Para ver todas as opções, clique em **Escolher como usar o Vite**, em **Vite disponível** na barra do **App** ou em **Rodar projeto** na barra superior, que também está em **Componentes** e **Arquivos**. Se a instância aparecer depois de um clique para iniciar o script, o painel abre sozinho.

O painel **Instâncias do Vite** mostra a URL e o PID de cada servidor verificado. Selecione a instância desejada e clique em **Conectar ao servidor**. A porta configurada aparece primeiro, seguida das demais em ordem numérica. **Atualizar** preserva a seleção se o mesmo processo continuar ativo. Se a lista ficar vazia, o botão **Iniciar Vite** volta a aparecer. A busca não executa o script.

Depois de uma conexão bem-sucedida, o Braid lembra a instância escolhida para aquele projeto e repositório. Ao voltar a **Tarefas**, ele procura o mesmo script aprovado, endereço local e porta. Se o Vite reiniciar com outro PID, a conexão volta após a verificação do novo processo. Enquanto a área **Tarefas** estiver visível, a busca se repete a cada cinco segundos quando a instância está indisponível. Se houver apenas outras portas, você pode escolher uma delas ou aguardar a anterior. A reconexão nunca inicia ou encerra processos e só abre o Chrome como parte do [início automático](#o-app-já-rodando).

**Desconectar do Vite** pausa a reconexão e preserva a seleção, inclusive ao reabrir o projeto. Para reativar, abra **Saída do servidor local** e marque **Reconectar automaticamente à porta** ou conecte-se manualmente. Escolher outra instância e conectar atualiza a preferência.

- **Conectar ao servidor** usa a instância existente e disponibiliza a URL no **App** e para o agente de Tarefas. A barra mostra **externo**. A saída do processo continua no terminal de origem. **Desconectar do Vite**, trocar de projeto ou fechar o aplicativo preserva o processo. Se o terminal encerrar o servidor, o Braid avisa e deixa de informar a URL ao agente.
- **Encerrar e iniciar…** pede confirmação com a porta, o PID, a pasta e o comando. Essa ação afeta apenas a instância selecionada. O novo processo usa a configuração de porta do projeto. Ao confirmar, o Braid solicita o encerramento do processo, aguarda a liberação da porta e inicia o script uma vez. Outras ferramentas conectadas podem perder a conexão. A nova instância fica sob controle do Braid, com **Parar** e **Reiniciar**.
- **Cancelar** mantém o processo atual e dispensa a escolha.

A reutilização requer um servidor HTTP local que responda à verificação do Vite. Em sistemas Unix com `lsof` e `ps`, o Braid confere o usuário, a pasta do script, a CLI, a porta e a identidade do processo antes de conectar ou encerrar. Se a porta estiver ocupada por um processo identificado do projeto sem uma resposta válida do Vite, o painel pode oferecer apenas **Liberar porta…** após uma falha de inicialização. Sem identificação segura, confira o terminal de origem. Para visitar uma URL local manualmente, use **App**.

### Escolher a tela do app

Com o servidor rodando, o **App** troca o campo de endereço por um seletor com as telas de `src/routes.ts`. O botão mostra a tela aberta, mesmo quando você chega a ela por um link do app: o nome da rota ou, para uma página fora da lista, o caminho. O endereço inicial, com ou sem `#/`, usa o nome e o arquivo da rota `/`, que fica no topo do menu. Sem essa rota, ele se chama **Página inicial**. Esse também é o nome em uma âncora, como `#precos`: o endereço não diz qual tela está aberta, e **Abrir no editor** não aparece. Escolher uma tela navega na aba aberta, sem encerrar a sessão do agente. Sem uma aba aberta, abre o app naquela tela. O menu funciona pelo teclado (setas, **Enter** e **Esc**) e a lista é relida ao abrir o menu, ao voltar para o **App** e ao fim de cada pedido do agente.

**Digitar endereço** mostra o campo com o foco. **Esc** volta ao seletor e descarta o que foi digitado, e abrir um endereço também volta a ele. O campo continua na barra enquanto você escreve, quando a página aberta é de outro servidor e quando não há o que listar.

A lista precisa ser literal: `export const routes` com um array de objetos cujos `path` e `name` são textos entre aspas, como o app criado pelo Braid escreve. Sem o arquivo, com mais de 256 KiB ou em outro formato (espalhamento, função, texto com crase ou erro de sintaxe), a barra mostra o campo de endereço, sem aviso de erro. O Braid apenas analisa o arquivo e nunca o executa.

### Abrir no editor

**Abrir no editor** abre um arquivo do projeto no seu editor de código. O botão aparece em três lugares:

- na barra do **App**, ao lado do seletor de tela, quando o Braid conhece o arquivo da tela aberta. Ele vem do `import` da página em `src/routes.ts`, padrão ou nomeado, de `@/pages/…` ou `./pages/…`, e precisa existir no projeto;
- na barra do arquivo aberto em **Arquivos**, inclusive quando o conteúdo não pode ser exibido ali;
- na barra do elemento escolhido em **Inspecionar e corrigir**, quando a origem dele é um arquivo do projeto. Neste caso, o editor abre na linha do elemento, se ela puder ser confirmada.

No primeiro uso, escolha entre **VS Code**, **Cursor**, **Zed** e **WebStorm**. O arquivo abre em seguida. O Braid não verifica quais editores estão instalados. A escolha vale para todos os projetos neste computador e pode mudar em **Configurações → Editor de código**, sem salvar a configuração do agente. **Cancelar** não abre nem guarda nada. O botão continua disponível durante um pedido ao agente.

A linha é a do arquivo como está no disco agora, mesmo que ele tenha mudado depois que a página criou o elemento. Com o React 19, ela exige um app servido pelo Vite. Em um componente de interface, como o **Button** do shadcn/ui, ela aponta para o arquivo do componente, onde o elemento da página é criado. Quando um componente recebe por `asChild` ou `render` uma tag, como `<a>`, ou um componente de biblioteca, como `<Link>`, a linha é a desse elemento. Para abrir o arquivo da tela, use **Subir ao pai** ou o botão ao lado do seletor.

O editor abre só o arquivo, sem a linha, quando não há certeza sobre ela:

- a própria linha foi editada e a página ainda não mostra a mudança;
- a página não traz o mapa entre o código em execução e o arquivo;
- o React reaproveitou o lugar para outro elemento e não dá para confirmar a origem do atual. Costuma ser o caso do elemento que um componente retorna, depois que esse componente é atualizado na página.

Na barra do elemento, o botão não aparece quando o arquivo de origem não está no projeto ou quando não dá para saber qual é. Depois que a página é atualizada, isso pode ocorrer com o elemento retornado por uma função que o componente recebeu e com o que entra no lugar de outro do mesmo tipo, como o conteúdo que substitui um aviso de carregamento. Com o servidor iniciado ou conectado pelo Braid, o caminho parte da pasta em que ele roda, mesmo que seja uma subpasta do repositório.

Se o editor não abrir, um aviso oferece **Copiar caminho**, com o caminho completo do arquivo e sem a linha. No Windows e no Linux, o sistema nem sempre informa que nenhum programa respondeu, e o aviso pode não aparecer. Um arquivo que foi excluído, está fora do projeto ou é protegido não abre: o aviso diz que ele não foi encontrado neste projeto.

O Braid pede ao sistema para abrir um endereço próprio de cada editor, sem montar uma linha de comando. Os endereços de **Cursor**, **Zed** e **WebStorm** ainda **não foram verificados** com esses programas instalados. O do **VS Code** segue a [documentação do editor](https://code.visualstudio.com/docs/configure/command-line).

### Navegador Chrome compartilhado e recuperação de capturas

A câmera **Capturar tela para o Canvas** cria um arquivo editável a partir do app local. Consulte [Da prévia local ao Canvas](codigo-para-canvas.md) para os limites e a sincronização incremental por MCP.

O navegador controla uma aba do Chrome com perfil temporário. Clique na página para interagir, use **Esc** para voltar ao endereço ou ao seletor de tela e escolha o tamanho da janela no seletor. A opção **Seleção** usa as medidas do Figma quando cabem em 3840 × 2160 px. **Comparar com Figma**, que aparece quando há uma tela do Canvas anexada ao chat, obtém um PNG da aba e ativa o **Modo comparação** na própria aba **App**, mantendo a sobreposição com o Figma, controle de opacidade, zoom, modo **Diferença**, detalhes por camada, atualização da captura e saída para voltar à navegação interativa. Use **Diferença** em 100% para verificar a sobreposição. Áreas pretas representam pixels iguais no tamanho exibido. Confira avisos de redimensionamento, fontes e imagens.

Ao abrir a prévia, o Braid espera o Chrome ativar a página antes de consultar o histórico. Se houver um redirecionamento local, ele usa o endereço de destino. Essa espera não recarrega a página nem consome as tentativas de recuperação da imagem.

Quando o Chrome confirma uma navegação ou mudança de rota durante uma captura, o Braid descarta a imagem anterior e pede uma nova. O mesmo vale para a comparação com o Figma e para o salvamento da prévia. Essa troca não repete cliques ou recargas e não consome as tentativas de recuperação. O Chrome decide a posição de rolagem após uma recarga. Cada comparação restaura a posição que encontrou na página ao iniciar a medição.

Se o canal de captura cair ou deixar de responder, o Braid se reconecta à mesma aba do Chrome e restaura o tamanho da prévia. O controle de rede continua ativo em uma conexão separada. Se o processo do Chrome ou essa conexão de proteção terminar, será preciso reabrir a prévia.

Se o Chrome falhar ao enviar a imagem, o navegador mantém a última prévia visível e tenta atualizá-la mais três vezes, com intervalos de 0,5 s, 1 s e 2 s. Quando a janela ou a aba do navegador está oculta, as tentativas ficam em pausa. Se a falha persistir, cada clique em **Tentar novamente** solicita uma imagem. Assim que uma nova imagem chega, a atualização contínua é retomada. A recuperação preserva a página aberta, a rolagem e a sessão do agente.

**Compartilhar com o agente de Tarefas** vem marcado para agentes locais (**Devin CLI** local, **Claude Code**, **Codex** e **Personalizado**). Desmarque antes de abrir se quiser manter o site fora da sessão. A escolha é lembrada para cada projeto, e a barra do **App** mostra **Compartilhado com o agente** ou **Isolado** enquanto há uma página aberta. Enquanto o agente estiver em execução, o navegador ainda pode ser aberto, navegado, comparado manualmente com o Figma e fechado em **modo isolado** sem interromper o pedido atual; assim que o agente concluir, clique em **Compartilhar com o agente** na barra inferior para conectar o [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) à mesma aba sem recarregar a página. O DevTools MCP pode ler e controlar a página, inclusive console e rede. Evite credenciais e outros dados sensíveis. O simulador e o modo `--cloud` do Devin não recebem esse servidor.

Com o Chrome compartilhado, o Braid verifica localmente os arquivos da implementação no início e no fim de cada pedido em **Tarefas**. Rolagem, animações, redimensionamento e mudanças de conteúdo na aba, por si só, não criam uma prévia. Se os arquivos voltarem ao estado inicial, o app também descarta a captura, mesmo que o ACP tenha registrado uma edição.

Quando há uma mudança nos arquivos, o app salva a captura final em `.braid/preview-<id>.png` e mostra o caminho no chat se o ACP registrou uma edição ou se a imagem mudou. Assim, uma edição pelo terminal pode gerar uma prévia mesmo sem registro no ACP e sem uma seleção no Figma. O PNG salvo preserva a posição e o instante da aba no fim do pedido. A medição com o Figma é independente e pode aparecer no chat mesmo quando nenhuma prévia é salva.

A verificação compara os caminhos e o conteúdo de arquivos de código, estilos, dados e recursos web. Ela ignora links simbólicos, pastas ocultas como `.braid`, dependências em `node_modules` e saídas como `dist`, `build` e `coverage`. Apenas o resumo local é mantido durante o pedido. Se a leitura falhar ou exceder 50 mil entradas ou 256 MiB de arquivos verificados, o chat avisa e o app pula o salvamento automático. Pedidos cancelados e páginas abertas sem compartilhar também ficam de fora. Se o PNG passar de 8 MiB, a prévia fica apenas no histórico da sessão.

O ACP negocia servidores ao iniciar a sessão. Abrir ou fechar uma página compartilhada encerra a sessão de Tarefas. O chat permanece visível e, no próximo pedido, o agente se reconecta e [continua a conversa](#continuar-uma-conversa). A sessão de Designer continua aberta. **Inspecionar e corrigir** ativa o modo de seleção visual na página aberta do **App** (sem injetar elementos no DOM do site nem disparar cliques na página): passe o mouse e clique sobre um componente para destacá-lo, use **Subir ao pai** para ajustar o escopo na árvore ou **Escolher outro**, e clique em **Enviar para o chat** para preencher a caixa de mensagem com as instruções de inspeção e o contexto do elemento selecionado (componente React, origem relativa ao repositório quando disponível, seletor CSS, dimensões e estilos computados — sem ler valores de campos de entrada sensíveis). Também é possível clicar em **Página inteira** (ou acionar **Inspecionar e corrigir** no **Modo comparação**) para preparar uma inspeção completa da página. Revise e envie. A indicação de MCP enviado à sessão confirma a configuração enviada ao agente. Confira na conversa quais ferramentas ele realmente usou.

Veja [Inspeção e diagnósticos do Chrome](inspecao-e-diagnosticos.md) para congelar a página, copiar o contexto e preparar uma correção de erros de execução.

## React com Vite e Fast Refresh

Ao entrar em **Tarefas** e depois de um pedido, o Braid lê o `package.json` e a configuração do Vite na raiz do repositório. A análise é local e não executa o projeto. Projetos criados pelo Braid já vêm configurados. Se faltar o plugin, **Arquivos** e **App** oferecem **Configurar Fast Refresh**. Você pode dispensar o aviso até voltar a Tarefas.

1. Abra **Configurar Fast Refresh** e confira a pasta, os arquivos e o comando. Use a instalação em projetos de confiança. **Cancelar** mantém os arquivos intactos.
2. **Aplicar configuração** reutiliza o plugin React ou SWC declarado. Quando é preciso instalar `@vitejs/plugin-react`, o app identifica npm ou pnpm, usa npm se não houver indicação e desativa os scripts de instalação. O gerenciador pode acessar o registro e atualizar `package.json`, o arquivo de dependências travadas e `node_modules`. Se a instalação falhar, confira as dependências antes de tentar novamente.
3. O app cria `vite.config.mjs` ou acrescenta o plugin a uma configuração ESM estática existente, preservando os outros plugins e opções. Em configurações dinâmicas, HMR desativado ou gerenciadores conflitantes, siga o aviso para revisar o projeto. Se a configuração mudar após a análise, verifique novamente antes de aplicar.

Se o servidor já estiver aberto, o Vite pode recarregar uma vez ou exigir um reinício para reconhecer o plugin. Quando o servidor estiver sendo gerenciado pelo Braid, o banner de sucesso oferece o botão **Reiniciar servidor** diretamente. Em edições compatíveis de componentes React, o Fast Refresh ajuda a manter a rolagem, as animações e o estado. Alterações que remontam componentes ou exigem uma recarga ainda podem reiniciar esse estado.

## Comparação automática em Tarefas

1. Selecione uma tela no **Designer**, clique em **Implementar** e abra **Tarefas → App**. Com uma seleção visível de até 3840 × 2160 px, a página abre por padrão no tamanho da seleção. Para recuperar esse tamanho, use o botão **Usar** com as dimensões do frame.
2. Abra o servidor local com o compartilhamento marcado, mantenha a seleção anexada e ative o MCP do Braid. Confira se a página corresponde à seleção. A medição volta ao início da página automaticamente. Em **Inspecionar e corrigir**, revise e envie o pedido. As permissões do agente continuam valendo. Em **Manual**, confirme cada operação que o agente solicitar.
3. O Braid mede a página antes de enviar o pedido. O agente recebe as áreas divergentes, a geometria, os estilos renderizados pelo Canvas e amostras de cor. Após editar o projeto, ele é orientado a esperar a atualização e conferir a mudança na mesma aba com o Chrome DevTools MCP antes de chamar `compare_preview_to_figma` com `{}`. Se não conseguir confirmar a atualização, deve suspender os ajustes e pedir autorização no chat antes de recarregar. A orientação é tentar até três rodadas, parar sem progresso ou ao atingir até 0,2% sem problemas relevantes. A ferramenta aceita até seis consultas por pedido.
4. Ao final, o Braid repete a medição. Confira a variação e expanda **Diferença visual** diretamente no cartão da resposta no chat de Tarefas (clique na miniatura para ampliar a captura salva do Chrome). O contador de consultas MCP distingue as chamadas ao comparador feitas pelo agente das duas medições automáticas. Sem o MCP ao vivo do Braid, o agente não consegue pedir medidas intermediárias.

**Comparar com Figma** também mede manualmente, inclusive sem compartilhar com o agente, e exige uma tela anexada: sem seleção ou com **Anexar** desmarcado, o botão não aparece e uma comparação aberta é encerrada. A referência é o Canvas DOM/SVG da seleção local na hora do pedido. O app renderiza essa referência em um Chrome temporário separado, sem scripts do documento nem acesso à rede. A página de implementação não recebe o desenho. O relatório compara PNGs na escala 1×, compondo transparência sobre branco. Cada pixel com diferença maior que 16 em algum canal RGB entra uma vez no total. As regiões podem se sobrepor e a lista é limitada às 12 mais divergentes entre as camadas analisadas. A sobreposição usa a mesma imagem de referência do relatório.

**Comparar com Figma** e o chat de Tarefas reutilizam a última imagem de referência do Canvas em memória. Comparar outro documento, outra camada, novas dimensões ou conteúdo visual diferente, inclusive uma imagem substituída, gera uma nova referência. Trocar de projeto ou repositório e fechar o documento de referência também libera essa imagem. Cada comparação captura o site novamente. As medições e o limite de consultas MCP são independentes por pedido.

Todas as medições 1×, inclusive as de `compare_preview_to_figma`, usam a origem da página e dos painéis roláveis. O Braid oculta as barras de rolagem durante a leitura e estabiliza os efeitos CSS e Web Animations. Para ciclos contínuos, usa o estilo base. Para animações finitas que mantêm o último quadro, usa o estado final. Depois, restaura a rolagem e os efeitos da aba. No modo comparação do **App**, a sobreposição usa os pixels medidos. No chat de **Tarefas**, a miniatura ampliável exibe a captura original salva da versão.

Se duas capturas com intervalo de pelo menos 100 ms ainda diferirem, o Braid suspende aquela medição. O agente recebe um aviso para evitar ajustes baseados no movimento. A prévia continua disponível. Tente medir novamente quando a página se estabilizar. Mudanças lentas ou intermitentes, como um relógio que atualiza a cada segundo, podem escapar desse intervalo. Fontes ausentes e dados diferentes ainda podem influenciar o resultado.

Tamanhos diferentes permitem uma sobreposição manual sem pontuação. Verifique separadamente acessibilidade, comportamento e responsividade.

## Acompanhar uma resposta

Durante um pedido, o chat mostra o estado (**Conectando…**, **Pensando…**, **Em execução…**, **Aguardando permissão** ou **Aguardando sua resposta**) e o tempo desde o envio. **Pensando…** indica que o agente está raciocinando, sem texto nem ferramentas em uso. O conteúdo do raciocínio não é exibido.

A conversa acompanha o fim da resposta, também quando uma permissão aparece, muda de altura ou é respondida. Se você rolar para cima, ela fica onde você deixou. Role até o fim para voltar a acompanhar.

Se o agente encerrar o turno sem escrever uma resposta, o chat explica o que houve e oferece duas ações:

- **Continuar** pede a conclusão na mesma sessão, com a mesma seleção e o mesmo tipo de tarefa.
- **Editar pedido** devolve o texto ao campo de mensagem.

O nome do modelo vem acompanhado do nível de raciocínio em uso, quando o agente o informa. Níveis altos demoram mais. Para trocar, abra **Sessão ACP → Opções da sessão**.

### Escrever durante um pedido

O campo de mensagem continua livre enquanto o agente trabalha:

- **Orientar agora** entrega o texto ao agente durante o pedido atual. É o que **Enter** faz quando o agente aceita isso, como Claude Code e Codex. Um texto com imagem, anexo ou outra tela, ou de um tipo próprio, como a comparação de tokens, vai para a fila.
- **Pôr na fila** guarda o texto para depois. Os pedidos da fila saem um por vez, na ordem, com a tela, os anexos e as imagens que tinham. Cada um pode ser editado ou removido antes de sair. Um anexo em **Atualizar até o envio** é lido quando chega a vez do pedido. Com [a confirmação de envio](tarefas.md#acessos-por-agente) ligada, o Braid a pede ao pôr na fila.

Se um pedido falhar, for cancelado ou parar antes do fim, a fila pausa, porque os próximos podem depender dele. Ela também pausa quando um anexo não pode ser lido. Clique em **Continuar** para seguir, ou envie outro pedido. Depois de uma perda de conexão, [verifique a execução](tarefas.md#cancelar-ou-retomar) antes. Ao trocar de conversa ou de pasta, o texto da fila volta ao campo de mensagem. A fila fica só na memória e se perde ao fechar o Braid.

### Responder a uma pergunta do agente

Alguns agentes, como o Claude Code, podem perguntar algo no meio do pedido. A pergunta aparece no chat, com as opções e um campo para outra resposta. **Responder** envia o que você preencheu, e **Pular** faz o agente seguir sem a resposta. O pedido espera por você, e **Cancelar** o encerra.

### Enviar imagens

Use **Anexar imagem**, ao lado do contexto, ou cole uma imagem no campo de mensagem. Cada pedido leva até 5 imagens PNG, JPEG, WebP ou GIF, de até 5 MB cada. O Braid as entrega ao agente e não as guarda: a conversa salva só diz quantas eram. O botão fica desativado quando o agente conectado não recebe imagens.

### Continuar uma conversa

Cada conversa guarda o identificador da sessão do agente. Depois de uma reconexão, ou ao reabrir o Braid, o agente retoma a mesma sessão, com o que já leu e fez. As permissões, os MCPs e o isolamento são enviados de novo, com o que vale agora.

A conversa segue em uma sessão nova, com um resumo das mensagens anteriores, quando:

- o agente, a conta, a pasta, a tarefa, os [acessos](tarefas.md#acessos-por-agente) ou os itens de **Plugins** mudaram.
- o agente não encontra mais a sessão ou não sabe retomar.

Se a sessão existia e não pôde ser retomada, o Braid avisa. Design, Apresentação e Código nunca retomam a sessão um do outro. Uma sessão que podia editar não volta em modo de leitura, nem o contrário.

### Quando o agente para

- **Sem uso por 10 minutos**, o Braid encerra o agente para liberar memória e o abre de novo no próximo pedido. Um pedido em andamento, uma permissão ou uma pergunta pendente e um comando que o agente deixou rodando impedem isso. Um agente que não sabe retomar a sessão continua aberto.
- **Se ele encerrar sozinho**, o chat diz o motivo quando o Braid o reconhece: falta de memória, programa ausente, arquivo de configuração recusado ou limite de uso. O pedido interrompido fica na conversa e não é reenviado, porque parte dele pode ter sido feita. Se ele parou no meio, [verifique a execução](tarefas.md#cancelar-ou-retomar) para retomar ou seguir. O próximo pedido abre o agente.
- **Ao atingir o limite de uso**, a mensagem traz o horário em que ele volta, se o agente informar.
- **Ao cancelar um pedido**, o comando que ele estava rodando também para. O Codex pode deixá-lo aberto. Nesse caso, o Braid encerra o agente, com os outros comandos que ele deixou rodando, e o próximo pedido continua a mesma sessão.
- **Ao desconectar ou fechar o Braid**, o agente, os MCPs e os comandos que ele iniciou também são encerrados. Quem não terminar em 3 segundos é encerrado à força.

A saída de erro e os detalhes técnicos que o agente envia podem ter credenciais. Por isso eles não aparecem no chat nem nos **Eventos ACP** e não são gravados. Quando o Braid não reconhece um erro, o chat mostra só a mensagem curta do agente, com as credenciais configuradas trocadas por **[oculto]**.

### Propostas de tokens

Em **Tokens**, o Braid envia ao agente os tokens do Figma, os do projeto e os vínculos já encontrados. O agente responde só com o que falta ou precisa de correção, e o Braid completa a proposta com os demais vínculos. Os que têm valor diferente no código aparecem como **Atualizar valor**. Vínculos salvos por você nunca são substituídos por esse preenchimento. Revise a proposta antes de salvar.

O Braid compara os valores de Light e Dark mesmo quando estão escritos de formas diferentes, como `oklch` e hexadecimal ou `rem` e `px`. Valores com `calc()` ou `color-mix()` não são comparados.

Coleções com outros modos, como estilos visuais, também não são comparadas, porque o projeto não registra qual estilo segue. Para criar um token dessas coleções, a proposta usa o modo padrão do arquivo. Confira esses valores se o projeto seguir outro estilo.

## Skills e revisão

O Braid mantém verificações locais por repositório e Design System. Ao concluir uma execução real com seleção anexada, atividade de ferramentas ou escrita de arquivos e sem falhas de ferramentas reportadas, registra os sinais da auditoria da seleção. Sinais recorrentes reforçam verificações de mapeamentos, cores, tokens e layout em pedidos futuros. Isso mede recorrência e não certifica a qualidade do código.

No modo comparação do **App**, registrar **Layout**, **Tipografia** ou **Cor** salva uma preferência de revisão imediata e prepara uma correção no chat. A aba **Skills** permite inspecionar a origem, desativar ou excluir cada regra. Regras excluídas podem ser aprendidas novamente. O histórico guarda contagens, preferências e datas na pasta de dados locais do aplicativo em `dev.braid.app/skills-v1`. As instruções vêm de um catálogo controlado. O histórico de skills não armazena código, prompts ou imagens.

## Inspecionar a sessão do agente

No chat de **Designer** ou de **Tarefas**, selecione o repositório e clique no ícone de processador **Sessão ACP** no cabeçalho. Use **Conectar agente** para consultar a sessão sem enviar um pedido. Depois de conectar, o modelo e o nível de esforço informados aparecem sob o nome do agente, como **Codex** e `6.3 Astra · Medium`, e a porcentagem de contexto ocupada, quando disponível, aparece ao lado do processador.

- **Opções da sessão** mostra a configuração atual e as alternativas que o agente anunciou. Expanda **Modelo** para buscar por nome ou ID. Quando o agente anuncia opções `select` ou booleanas (como `model`, `effort`/`reasoning_effort`/`thought_level` ou `fast`), você pode trocá-las diretamente no painel via `acp_set_config_option`, sem desconectar nem perder o histórico. O **modo de permissão** não pode ser alterado por esse controle (continua protegido em **Configurar**). Trocar o modelo atualiza `acp-config-v1.json` automaticamente fora do simulador e do Devin `--cloud`; opções secundárias permanecem efêmeras na sessão atual.
- **Janela de contexto** mostra uso e capacidade em tokens quando o ACP envia `usage_update`. Se houver apenas uma opção de tamanho, o painel mostra esse valor. Sem esses dados, o tamanho fica indisponível. Os tokens de entrada e saída da resposta aparecem separadamente na conversa. A entrada soma todas as chamadas ao modelo naquele pedido, inclusive o que veio do cache. Eles ficam junto do modelo selecionado ao enviar e das skills do Braid que entraram no pedido.
- **Limites de uso** mostra quanto da sua conta já foi usado e quando cada limite se renova. Aparece quando o agente informa esses dados.
- **Recursos da sessão** reúne os comandos (com descrição quando informada), plugins ativos e capacidades anunciadas. **Skills enviadas pelo Braid** traz o que veio de [**Plugins**](#plugins-do-agente). **Skills do agente** traz as outras que ele anunciou (categoria `skills` ou prefixo `$`), como as nativas do Codex. O Codex anuncia também as skills que o Braid desligou, e o Braid as retira da lista. **Devin CLI local** consulta `devin skills list --json` e `devin mcp list --json` na pasta e no ambiente da sessão. Use **Atualizar** após mudar a configuração do projeto. Se o repositório [configura o Devin](#repositório-que-configura-o-devin) e isso mudou depois da conexão, ou não pode ser conferido por inteiro, o Braid não consulta o Devin e o painel diz o motivo. Uma skill listada pode nunca ter sido invocada. Um MCP habilitado pode estar indisponível. Os outros agentes não têm essa consulta, porque só recebem o que o Braid envia. Ela também não existe no simulador nem em **Devin `--cloud`**.
- **Braid** mostra as ferramentas oferecidas pelo MCP integrado e as **Verificações do projeto ligadas**, que não são skills da sessão. Gerencie essas verificações em **Skills**. O painel omite comandos, argumentos de servidores, URLs, cabeçalhos, caminhos absolutos, variáveis de ambiente e credenciais do inventário.
- **Conexão** exibe o provedor ativo, o executável configurado e o pacote e a versão que o adaptador informou, e distingue o modelo solicitado do modelo confirmado pela sessão. Em **Configurar**, o campo **Modelo solicitado** sugere IDs anunciados pela conexão atual. Alterar a configuração do agente encerra as duas sessões e fecha o navegador do projeto, com a exceção abaixo. No Devin Cloud, as opções locais de modelo e tipo de agente são ignoradas.

## Permissões e isolamento dos agentes locais

Em **Configurar agente → Modo de permissão**, escolha como o agente pode agir em Designer e Tarefas. O seletor vale para **Devin CLI** local (fora da nuvem e do sandbox), **Claude Code** e **Codex**, enquanto o Braid estiver aberto. Alterar apenas o modo preserva a página do Chrome e as mensagens visíveis. No próximo pedido de cada chat, o agente se reconecta com o novo modo e [continua a conversa](#continuar-uma-conversa). As configurações globais das CLIs permanecem intactas.

| Modo | Devin CLI (local) | Claude Code — Tarefas | Codex — Tarefas |
| --- | --- | --- | --- |
| **Manual** (padrão) | `accept-edits` + interceptação de `fs/write_text_file` | `default` + interceptação de `fs/write_text_file` | `workspace-write` + interceptação de `fs/write_text_file` |
| **Edit** | `accept-edits` | `acceptEdits` | `workspace-write` |
| **Smart** | `smart` | `auto` (se anunciado pela sessão) | `agent` (revisão automática) |
| **Bypass** | `bypass` (requer confirmação) | `bypassPermissions` (requer confirmação) | `agent-full-access` (requer confirmação) |

Em **Designer**, a escrita no repositório permanece bloqueada: `fs.writeTextFile` é enviado como `false` e callbacks de escrita são rejeitados para todos os provedores. Além disso, **Claude Code** recebe `disallowedTools: ["Bash", "Edit", "Write", "NotebookEdit"]` em modo `default` (mesmo quando **Bypass** está selecionado para Tarefas), e **Codex** inicia em `read-only` (`INITIAL_AGENT_MODE=read-only`).

Em **Bypass**, a confirmação é obrigatória ao salvar; o modo **nunca** é gravado em disco e volta a **Manual** ao reiniciar o app, trocar de repositório ou gerar templates em pasta temporária. O [Devin aplica as regras da organização](https://docs.devin.ai/cli/reference/permissions) em todos os modos. Em **Manual**, o Braid intercepta `fs/write_text_file` antes de gravar — proteção que cobre gravações delegadas via ACP. Comandos de shell e ferramentas externas mantêm suas próprias permissões. O cartão de permissão mostra um resumo dos argumentos quando disponíveis (inclusive comandos enviados como array/`cmd`).

No Claude Code, o cartão de um comando pergunta **Rodar este comando?** e mostra o comando inteiro em uma área com rolagem. Nos outros agentes, se o resumo cortar o comando, abra **Ver comando completo**. **Permitir uma vez** e **Recusar** ficam à vista com qualquer tamanho de pedido. Para revisar o código de `evaluate_script` do Chrome DevTools MCP (em qualquer formato de nomeação de Devin, Claude Code ou Codex), abra **Ver função JavaScript completa**. Expandir ou recolher o texto mantém o pedido pendente. **Permitir uma vez** vale apenas para aquele pedido. O Braid oculta comandos e funções em que detecta credenciais e avisa quando o texto excede 256 KiB. O nome da ação, no cartão, na lista de ações e na conversa salva, termina em **[oculto]** onde a credencial começa.

O Claude Code pode entrar sozinho no modo de plano, em que lê o projeto e propõe o que fazer antes de mudar arquivos:

- Em **Manual** e **Edit**, os comandos do plano pedem permissão. Em **Smart** e **Bypass**, ele mesmo decide.
- Se você responder que ele continue planejando, o próximo pedido segue no plano.
- Uma resposta que aceita o plano e muda o modo vale até o fim daquele pedido. No próximo, volta o modo escolhido no Braid.

### O que a sessão não lê

Toda conexão local com **Claude Code**, **Codex** ou **Devin CLI**, em **Designer**, em **Tarefas** ou na prévia de templates, começa sem o que a pessoa configurou para usar o agente fora do Braid: skills, plugins, MCPs, hooks, instruções, memória e regras de permissão. O login do agente continua valendo no Claude Code e no Devin, e o Codex tem [conta própria no Braid](#entrar-no-codex). O Braid não altera `~/.claude`, `~/.codex`, `~/.agents` nem `~/.config`.

| Agente | Configuração pessoal | Configuração do repositório |
| --- | --- | --- |
| **Claude Code** e **Codex** | Fora | Fora, inclusive `CLAUDE.md`, `AGENTS.md`, regras de permissão e pastas de skills. Só entra o que foi [incluído em **Plugins**](#plugins-do-agente) |
| **Devin CLI** local, com ou sem sandbox | Fora, com as [exceções abaixo](#o-que-ainda-chega-ao-devin) | Parte entra, depois de [uma pergunta](#repositório-que-configura-o-devin) |
| **Personalizado** e Devin em `--cloud` | Não são isolados | Não são isolados |

**Regras de permissão.** Uma regra pessoal de permitir ou negar, como `Read(...)` em `permissions.deny`, não vale na sessão. No Claude Code e no Codex, as do projeto também não. Vale o [modo escolhido no Braid](#permissões-e-isolamento-dos-agentes-locais). Se você depende de uma regra que nega acesso a um arquivo, não conte com ela aqui.

**Login na configuração pessoal.** Um `apiKeyHelper` ou uma variável de `env` no `settings.json` do Claude Code deixa de valer. Em **Configurações**, é possível informar a chave do provedor, `ANTHROPIC_API_KEY`. Não há campo para outras variáveis.

#### O que ainda chega ao Devin

O isolamento do Devin é parcial. Estas leituras continuam:

- **Da pessoa:** as skills e os subagentes de `~/.agents`, as regras de `~/.devin` e os plugins da conta.
- **Do repositório:** as skills de `.agents/skills` e o que está em `.devin/` e `.cognition/`, inclusive MCPs, hooks e `permissions`.
- **Da organização:** as regras de permissão, em todos os modos.

#### Como cada agente é isolado

**Claude Code** recebe `settingSources: []` e `strictMcpConfig: true` em `session/new` e roda com `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.

Nenhuma resposta a uma permissão do Claude Code grava arquivos. Por conta própria, ele salvaria a escolha de não perguntar de novo em `.claude/settings.local.json`, na pasta do projeto, e citaria esse arquivo nas exclusões globais do Git. Por isso, o Braid troca essa opção pela dele, em **Outras opções de permissão**:

- **Não perguntar de novo por este comando até a próxima conexão** vale só para o mesmo comando, com as mesmas opções. Outro comando, mesmo parecido, pergunta de novo.
- **Não perguntar de novo por esta ferramenta até a próxima conexão** vale para a ferramenta de um MCP, com quaisquer argumentos.
- **Não perguntar de novo para editar arquivos desta pasta até a próxima conexão** vale para criar e editar arquivos da pasta aberta ou da cópia da tarefa. Fora dela, ou nas pastas que configuram o Git e os agentes, só há as respostas de uma vez.
- A escolha fica só na memória, na conexão de **Designer** ou na de **Tarefas**. Se o Claude Code exigir uma resposta para aquele pedido, o Braid pergunta mesmo assim.
- Para skills, acesso a sites e outras ferramentas, só há as respostas de uma vez. As opções do próprio Claude Code para ler arquivos e para sair do modo de plano continuam, porque só mudam a sessão dele.

**Codex** usa `dev.braid.app/codex-home` no lugar de `~/.codex`:

- O `config.toml` dessa pasta é refeito a cada conexão, com o projeto como não confiável e com as skills encontradas e as memórias desligadas. Ele também cita os projetos já conectados desde que o app abriu, para o Codex poder reiniciar sem mudar uma sessão aberta.
- No mesmo momento, o app apaga dali o que outra sessão possa ter deixado: `rules`, `AGENTS.md`, `AGENTS.override.md`, `prompts`, `agents`, `hooks.json`, os perfis `*.config.toml` e as skills, menos as do próprio Codex. Por isso, a escolha de não perguntar de novo por um comando vale só até a próxima conexão do Codex, em qualquer projeto ou área.
- O [login feito no Braid](#entrar-no-codex) e o histórico das sessões ficam.
- Se algo não puder ser apagado ou uma pasta de skills não puder ser conferida, o Codex não conecta e o app explica o motivo.

**Devin CLI** usa uma pasta de configuração em `dev.braid.app/devin-home`, separada por projeto, por área e a cada abertura do app:

- O que uma ferramenta criar ali, como a configuração de um primeiro `gh auth login`, não permanece: faça esse login no seu terminal e reconecte o agente.
- As demais entradas de `~/.config` viram atalhos, menos `devin` e `cognition`, para `git` e `gh` continuarem configurados.
- Pastas sem uso há 7 dias são removidas quando o app abre.
- `--config` e `--process-model` são retirados dos argumentos.

**Em uma [tarefa](tarefas.md),** o Braid salva cada pedido em um commit da branch da tarefa, e só ele deve mover a branch. O pedido ao agente proíbe `git push`, `commit`, `checkout`, `switch`, `branch`, `merge`, `rebase`, `reset`, `worktree`, `stash`, `add`, `rm`, `pull`, `cherry-pick`, `revert` e o `gh`. Nenhum dos bloqueios é um sandbox. O que protege a tarefa é a conferência da branch ao fim do pedido: com outra branch na cópia, nada é salvo em um commit. Um commit que o agente faz por conta própria fica na branch da tarefa, mas os arquivos que o Braid [nunca põe em commit](tarefas.md#o-que-fica-fora-do-commit) não vão para o projeto quando a pessoa conclui. Durante uma atualização, um `.fig`, um arquivo binário ou um apagado em um dos lados só é resolvido pela pessoa: se o agente o marcar como resolvido, ele volta para a lista de conflitos ao fim do pedido, e o arquivo fica como o agente o deixou. Se o próprio agente terminar a atualização com um commit, nada é desfeito, e o Braid avisa quais desses arquivos ninguém escolheu.

| Agente | O que impede esses comandos em uma tarefa |
| --- | --- |
| **Claude Code** | A instrução e as regras de `disallowedTools` da sessão |
| **Codex** | Só a instrução. A regra `forbidden` em `rules/braid.rules` não foi testada em uma sessão, por falta de login do Codex no Braid |
| **Devin CLI** | Só a instrução. A regra `permissions.deny` no `config.json` não foi testada, por falta de login usado pelo Braid |
| **Personalizado** | Só a instrução |

**Sandbox do Devin.** O Devin continua local e o sandbox só restringe os comandos do agente. O Braid deixa o modo de permissão indisponível e não envia itens de plugins quando o sandbox é ativado por `--sandbox` ou por uma variável de sandbox não vazia. A configuração do agente tem precedência sobre o ambiente do app, mesmo quando está vazia. A interface recebe apenas a indicação de que o sandbox está ativo. A variável por si só não desativa a confirmação de gravações delegadas em modo Manual.

- Para todo Devin local, o Braid copia da configuração da pessoa só a seção `sandbox`: os domínios permitidos e bloqueados, o modo de rede e os comandos liberados para rodar fora do sandbox. Uma organização pode exigir o sandbox mesmo sem a opção.
- A seção vem do arquivo de `--config` ou, sem essa opção, do `config.json` pessoal, que o app nunca altera.
- Se o arquivo existir e não puder ser lido ou entendido, o Devin com sandbox solicitado não conecta, e o app explica o motivo. Sem essa solicitação, o Devin conecta sem a seção.

### Repositório que configura o Devin

Ao abrir uma sessão, o Devin local executa, sem perguntar, os MCPs, os hooks e os plugins que o repositório configura, e não tem opção que impeça isso. O Braid confere o repositório antes de iniciar o Devin, em **Designer** e em **Tarefas**. Ele procura arquivos em `.devin` e `.cognition`, da pasta aberta até a raiz do Git, e skills que liberam comandos (`allowed-tools` ou `permissions`) em `.agents/skills`. Se encontrar algo, o Devin não é iniciado e o cartão **Este repositório configura o Devin** aparece no chat, com os caminhos e as quantidades. Nomes de servidores, comandos e argumentos não são mostrados: abra os arquivos para conferi-los.

- **Conectar mesmo assim** aceita o que está na lista e conecta. O pedido recusado não é reenviado: use **Editar pedido**. Se algo mudou enquanto o cartão estava aberto, a lista é atualizada e o app pede uma nova confirmação. Se a lista não puder ser lida, use **Tentar de novo**.
- **Agora não** fecha o cartão, e o Devin continua desconectado. Para seguir sem ele, escolha outro agente.

O aceite vale para o projeto neste computador, nas duas áreas, até algum desses arquivos mudar. A pergunta volta a cada conexão quando o Braid não consegue conferir tudo: há um atalho (link simbólico), um arquivo que não pode ser lido, uma pasta com mais de 300 arquivos ou um conteúdo acima de 4 MiB. Nesse caso, o aceite vale para uma só tentativa: se ela falhar por outro motivo, o cartão volta.

O aceite tem limites:

- Uma mudança feita entre a conferência e a leitura do próprio Devin não é vista.
- Os scripts que um hook ou MCP chama fora dessas pastas não são conferidos.
- O conteúdo dos plugins que o Devin baixa não é conferido e pode mudar sem nova pergunta.

A pergunta também vale para o Devin em sandbox, porque os MCPs e os hooks do repositório rodam fora do sandbox, e para um agente **Personalizado** cujo programa seja `devin` com o argumento `acp`. Um script ou atalho com outro nome que inicie o Devin não é reconhecido, e nesse caso o app não pergunta. Os outros agentes, o simulador e o Devin em `--cloud` conectam sem ela. A prévia de templates usa uma pasta temporária vazia. Se ela estiver dentro de um repositório que configura o Devin, a geração é recusada com o motivo.

### Entrar no Codex

O Codex do Braid tem a própria conta, separada da do terminal. Quando ele recusa a conexão por falta de login, o cartão **Entrar no Codex** aparece no chat de **Designer**, no de **Tarefas** ou na prévia do template.

1. Clique em **Entrar** e conclua o login no navegador em até 5 minutos. **Cancelar** encerra a espera. Trocar de agente ou de projeto e fechar o app também.
2. O Braid conecta o agente de novo. Na prévia do template, a geração recomeça. No chat, o pedido recusado não é reenviado: use **Editar pedido**.

O login vale para as próximas conexões, em todos os projetos e áreas. Enquanto uma pessoa entra, outra sessão do Codex pode ser aberta. Para seguir sem essa conta, escolha outro agente ou informe `CODEX_API_KEY` em **Configurações**.

Com `CODEX_API_KEY` ou `OPENAI_API_KEY`, a sessão usa outra pasta, `dev.braid.app/codex-key-home`. O Codex mantém a chave só na memória e não a passa aos comandos que executa. O login da conta não muda e volta a valer quando a chave é retirada. Se o Codex instalado for antigo e não reconhecer essa opção, ele recusa a chave em vez de gravá-la. Se o Codex fechar durante uma sessão com chave, reconecte o agente.

### Instalação do agente

O Claude Code e o Codex precisam de um adaptador ACP. Se ele não estiver neste computador, **Configurações** avisa que será instalado ao salvar. Salvar é o aceite: não há outra confirmação.

- **O que é instalado:** a versão fixada pelo Braid, com o npm deste computador, em `dev.braid.app/adapters`. Ela já traz o programa do agente e ocupa cerca de 400 MB em disco. Os scripts de instalação dos pacotes não são executados. O `.npmrc` do projeto aberto não vale.
- **Durante a instalação:** a tela mostra o tempo decorrido. **Cancelar instalação** para o npm e apaga a pasta incompleta. Fechar o app faz o mesmo. Na prévia de um template, use **Interromper geração**. O limite é de 20 minutos.
- **Se falhar:** nada é salvo, e o agente anterior continua valendo. A mensagem diz o motivo, como falta de rede. Salve de novo para tentar outra vez.
- **Node.js:** é preciso a versão 22 ou mais nova. O Braid também procura nas pastas de gerenciadores de versão, como nvm e Volta. Se não encontrar, a tela diz o que instalar.
- **Atualizações:** quando uma versão do Braid muda a versão fixada, o adaptador do agente já escolhido é atualizado na próxima conexão, sem nova pergunta. O chat mostra o andamento e permite cancelar. A versão anterior é apagada.
- **Sem instalação:** o Braid não baixa nada ao abrir, ao mostrar **Configurações** nem no **Diagnóstico**. Também não instala com o simulador ou com um **Executável ACP** informado.

## Conexão ACP, adaptadores, servidor MCP e limites

Consulte [CLI e acesso local por MCP](cli-e-mcp.md) para consultas estruturais, edições em lote, atividade por sessão e conexão externa somente leitura.

O Braid suporta três provedores de primeira classe via ACP v1 (`stdio`) além de **Personalizado** e do **Simulador local**:

- **Devin CLI (`devin`):** procura `devin` no `PATH` e diretórios usuais (`devin acp`). Chave opcional: `WINDSURF_API_KEY`; login: `devin auth login`. Mantém migração automática da antiga flag `--permission-mode` em argumentos.
- **Claude Code (`claude_code`):** procura `claude-agent-acp` (ou `claude-code-acp`) no `PATH`; se ausente, usa o [instalado pelo Braid](#instalação-do-agente), `@agentclientprotocol/claude-agent-acp@0.119.2`. Quando `claude` está instalado, injeta `CLAUDE_CODE_EXECUTABLE` para reaproveitar o login local (`claude login`). Chave opcional: `ANTHROPIC_API_KEY`.
- **Codex (`codex`):** procura `codex-acp` no `PATH`; se ausente, usa o [instalado pelo Braid](#instalação-do-agente), `@agentclientprotocol/codex-acp@2.16.1`. Quando `codex` está instalado, injeta `CODEX_PATH` para usar a CLI local. O login do terminal não vale na [pasta própria](#o-que-a-sessão-não-lê) da sessão: [entre no Codex pelo Braid](#entrar-no-codex). Chave opcional: `CODEX_API_KEY` (com handshake `authenticate` `methodId: "api-key"` quando `authMethods` anuncia suporte). Aguarda o bootstrap dos MCPs via `_meta.mcpStartupAwaitTimeoutMs` (5.000 ms por padrão) e sinaliza falhas `mcp__*__startup`.
- **Personalizado (`custom`):** executa qualquer binário compatível com ACP v1 preservando os argumentos literalmente, sem seletor de modo de permissão nem inventário local. O chat mostra o nome que ele informar. A configuração dele não é isolada, e do conjunto do projeto ele recebe [só os MCPs](#plugins-do-agente).

**Agente fora do projeto:** ao conectar ou instalar, o Braid não procura adaptador, `npm`, `node`, `claude`, `codex` nem `devin` dentro do projeto aberto. O adaptador que o Braid instalou inicia na pasta dele, e por isso o `.npmrc` e o `node_modules` do projeto não trocam o adaptador, que recebe as chaves dos MCPs. A sessão continua na pasta do projeto. O `PATH` do Claude Code e do Codex também não inclui pastas do projeto: para usar um programa de `node_modules/.bin`, o agente roda `npx`, `pnpm exec` ou um script do `package.json`. Um adaptador que você instalou ou um executável que informou inicia na pasta do projeto, e um gerenciador de versões que leia arquivos do projeto ainda pode trocar o que roda. Com asdf, mise ou nodenv, defina também uma versão global do Node.js: a que só o projeto define não vale na pasta do Braid. Se você informar o `PATH`, ele vale como está.

**Mudanças não salvas:** o **X**, **Esc** e um clique fora de **Configurações** pedem confirmação antes de descartar o que você mudou em **Agente**. **Cancelar** descarta sem perguntar. Enquanto o Braid salva, os campos de **Agente** ficam bloqueados e a janela não fecha. Se o salvamento falhar, o que você mudou continua na tela para tentar de novo.

**Persistência e inicialização:** ao salvar **Configurações**, os dados não sensíveis (`provider`, `binary`, `args`, `model`, `agentType`, `permissionMode`, `useMockAgent`) são gravados atomicamente com permissão privada (`0600` no Unix) em `dev.braid.app/acp-config-v1.json`. Chaves de API (`env`) e `Bypass` (sempre convertido para `Manual`) **nunca** são persistidos. Na primeira abertura sem arquivo salvo, o app escolhe o primeiro adaptador nativo instalado (`Devin` → `Claude Code` → `Codex`) ou inicia no **Simulador local** (nunca baixa um adaptador antes de você escolher o agente). O MCP do Braid é sempre enviado em **Designer** e nos templates. Em **Tarefas**, cada projeto guarda essa escolha nos dados do app, em **Componentes → Plugins**.

O cliente ACP (`src-tauri/src/acp/`) conecta o servidor `braid` (`src-tauri/src/mcp_server/`) via `session/new.mcpServers` e acompanha streaming, permissões, cancelamento e atividade da execução (a aba de eventos mostra metadados de transporte). O servidor MCP negocia `protocolVersion` (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`) e mantém schemas compatíveis com Codex/OpenAI e Claude (sem `oneOf` em `compose_frame`). Em **Designer**, a ponte ao vivo anuncia 39 ferramentas, incluindo `get_implementation_context` paginado, `get_image_asset`, `get_project_skills`, `list_component_sets`, `list_variable_collections`, `compose_frame`, `instantiate_component`, `set_instance_properties`, `set_collection_mode` e `apply_shadcn_theme` (rótulos neutros `Agente: ...` no histórico e nome padrão `AgentScreen.fig`). Em **Tarefas**, a ponte tem credencial própria e anuncia 8 ferramentas de leitura e comparação visual, listadas em [Quem responde pelo quê](#quem-responde-pelo-quê). Sem a ponte ao vivo, o snapshot de contingência oferece as cinco primeiras dessa lista em **Tarefas** e só leitura em **Designer**. O pedido usa o catálogo anunciado pela sessão. A orientação para usar `get_design_grounding` exige a ponte ao vivo de Tarefas e uma tela no pedido.

Em **Designer**, estas consultas ajudam a compor com shadcn/ui, sem requisições externas:

- `get_shadcn_context`, com `{}`, traz o perfil ativo, o alias de UI, a base, os ícones, o CSS, as bibliotecas declaradas e importadas, as opções detectadas e os namespaces. As definições de registries privados não são encaminhadas.
- `list_component_sets` traz os conjuntos de componentes, as variantes e as propriedades nativas da biblioteca aberta. `list_variable_collections` traz as coleções `Theme` e `Style` e as variáveis.
- `list_components` busca no catálogo local e aceita por exemplo `{"query":"button","limit":10,"offset":0}`. A resposta compacta informa `origin` (`repository` ou `profile`), `fileLibraries` e `nextOffset`. O campo `fileLibraries` reúne os imports diretos do arquivo. Um arquivo pode exportar vários componentes, então o agente confere as props de cada um antes de usar `asChild`, `render` ou `onPress`. Use o próximo deslocamento até receber `null`. O limite padrão é 20, com máximo de 50. Uma busca vazia pagina todo o catálogo. O pedido sem argumentos mantém o resultado completo anterior.

**Telas grandes:** o pedido leva até 16 KiB da descrição da tela (IR) quando o MCP está ativo e até 64.000 bytes sem ele. Acima disso, o agente recebe todas as camadas em uma versão resumida: linhas de tabela e itens repetidos são descritos uma vez, seguidos dos valores que mudam em cada um. Se nem o resumo couber, as camadas mais internas são contadas e o pedido informa isso. O texto nunca termina no meio de uma camada. O chat de **Tarefas** avisa quando a tela é grande e oferece **Implementar uma seção**, que seleciona a parte escolhida e prepara o pedido.

O simulador oferece modelos editáveis de exemplo e uma prévia HTML/TSX limitada a 128 camadas, com suporte parcial a imagens e efeitos. Não executa inferência nem alimenta o aprendizado automático.

A ponte ao vivo só permite edição durante uma execução de design. Os callbacks ACP de escrita são bloqueados nesse modo e os caminhos `.git`, `.ssh`, `.devin`, `.claude`, `.codex`, `.vscode` e `.mcp.json` são protegidos contra leitura e escrita via `files.rs`. Em código, os callbacks ficam restritos ao repositório e o MCP do Braid permite apenas leitura. Essas restrições não isolam o processo do agente nem ferramentas externas que ele controla. Revise as permissões da CLI e do repositório. O parser funciona offline, mas um agente conectado pode enviar o contexto ao provedor.

## Verificar o design e usar o guia do projeto

Em **Canvas → IR & Audit → Qualidade**, escolha o conjunto de verificações. Clique em um achado para abrir a camada no inspetor. **Alinhar aos pixels** arredonda a posição de uma camada livre e permite desfazer ou refazer a edição. O painel mostra até 500 achados, priorizando erros. As sugestões visuais ficam a critério da equipe.

- **Acessibilidade** estima [contraste AA](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) em texto uniforme sobre preenchimentos sólidos, sinaliza texto abaixo de 12 px e pede revisão de [alvos de toque pequenos](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) em interações. A análise considera o fundo dos ancestrais. Imagens, camadas sobrepostas e exceções de espaçamento exigem revisão visual.
- **Recomendadas** acrescenta vínculos de cor, posição, frames vazios e Auto Layout.
- **Rigorosas** inclui grupos, nomes, profundidade, camadas ocultas, escala de 4 px, alvos de 44 px e sugestões sobre gradientes dominantes e repetições de cartões.

Em **Designer** e na [CLI externa](cli-e-mcp.md), o MCP aceita `lint_document` com `docId`, `nodeId` opcional e `preset` igual a `recommended`, `strict` ou `accessibility`. O agente de Design recebe a orientação de conferir o frame ao concluir.

Com um `DESIGN.md` na raiz do projeto, **Design Systems** exibe o título e até cinco cores hexadecimais. Até 6.000 caracteres do guia acompanham os pedidos enviados aos agentes de Designer e Tarefas como referência visual. Mantenha apenas conteúdo que possa compartilhar com o provedor configurado. Arquivos vazios, binários, fora de UTF-8, maiores que 512 KiB ou acessíveis por link simbólico são ignorados.
