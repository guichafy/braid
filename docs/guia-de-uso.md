# Guia de uso e design

Referência detalhada dos fluxos de projetos, templates, Designer, protótipos navegáveis, integração offline com o Figma, Design Systems, Code Connect e Componentes.

## Abrir ou criar um projeto

O aplicativo desktop começa em **Projetos**. Use **Abrir projeto** e escolha uma pasta existente ou clique em um projeto recente. O Braid carrega os arquivos `.fig` da raiz e das pastas `design/`, `apresentacoes/` e `apresentações/`, identifica bibliotecas pelo sufixo `.ds.fig` e lê os perfis, vínculos e componentes do repositório. Se a pasta não tiver nenhum `.fig`, crie um documento no Canvas, use **Abrir .fig** ou [crie a base do Design System](#criar-a-base-do-design-system).

Um projeto reabre na área em que você o deixou neste computador. Use **Tarefas** para acessar as conversas e **Arquivos** para abrir o código. Em uma tarefa aberta, escolha o `.fig` abaixo do chat para ver o Canvas. Na primeira vez, um repositório com um app web e sem telas em `.fig` (mesmo que tenha a biblioteca `.ds.fig`) abre na prévia do app. Os demais abrem no Canvas. Um projeto que você acabou de criar pelo código abre na prévia do app. Os projetos criados pelo design abrem no Canvas. Reabrir um projeto não instala nada. Ao entrar em **Tarefas**, o app [inicia e abre sozinho](code-e-agente.md#o-app-já-rodando) se você já aprovou os comandos dele e as dependências estão instaladas. Nos outros casos, clique em [Rodar projeto](code-e-agente.md#rodar-projeto), na barra superior. Se a pasta não tiver um app que o Braid consiga iniciar, o botão não aparece e o **App** avisa.

Para **Criar projeto**, escolha por onde começar. Nos dois caminhos, dê um nome ao projeto e indique onde criar a nova pasta.

**Começar pelo código** dispensa o Canvas. Além do nome e da pasta, escolha o Design System e, se quiser, responda **O que você quer criar?**. O texto não é enviado sozinho: ele fica no chat de **Tarefas**, sem tela anexada, para você revisar e enviar. O projeto abre em **Tarefas → App**, o Braid instala as dependências e, com Node.js e Google Chrome disponíveis, inicia e abre o app. O botão de enviar espera o app abrir ou falhar, para a conversa já começar com a página conectada; escrever e mudar as configurações continua liberado. A pasta não recebe `Telas.fig`: nos perfis shadcn/ui ela traz a biblioteca `Biblioteca.ds.fig`, e o app começa sem telas, com o aviso “Nenhuma tela ainda. Peça ao agente.”

**Começar pelo design** leva a três opções:

- **Em branco** cria uma tela vazia para desktop, tablet ou celular.
- **Usar template** permite selecionar um Design System e conferir a prévia de Login, Painel ou Checkout. Os templates usam a cor da marca e os componentes disponíveis no perfil. Use **Gerenciar** para configurar um perfil. Para criar um template com um perfil específico de outro projeto, abra esse projeto antes de voltar a **Projetos**.
- **Importar do Figma** usa uma cópia local `.fig`. O arquivo original permanece intacto. Ao escolher o arquivo, a tela mostra a miniatura salva pelo Figma, o tamanho e o número de imagens, sem abrir as camadas. O nome sugerido não traz “(Community)” e pode ser editado. Durante a criação, a etapa em andamento aparece ao lado do botão.
  - **Se você só tem o link:** a página de um template na Figma Community não baixa o arquivo. Cole o endereço em **Link da Community** e clique em **Abrir**. Ele abre no seu navegador, e a tela mostra as quatro etapas até o `.fig`: **Open in Figma**, `⌘/`, **Save local copy** e a seleção do arquivo aqui. O Braid só confere o formato do endereço; não acessa o Figma nem baixa o arquivo.
  - **Crédito:** com o link, informe também o autor e a licença que aparecem na página. O `README.md` do projeto recebe a seção **Origem do design**, com o texto de atribuição pronto. A CC BY 4.0, comum em templates gratuitos, exige que o crédito apareça no que você publicar.
  - **Primeiros passos:** com o projeto aberto, você pode levar [as páginas e as cores do arquivo](#começar-pelas-telas-do-design) para o app.

Com **shadcn/ui**, basta criar o projeto. Os componentes iniciais usam **Radix UI** por padrão. Para começar com **Base UI**, abra **Opções avançadas → Biblioteca inicial**. Essa opção também aparece ao criar um template pessoal. Cada biblioteca mostra os templates salvos com ela.

Pelo design, clique em **Criar projeto** para abrir o Canvas. A nova pasta contém o design em `Telas.fig`, os arquivos de um [app React](#o-app-do-projeto), o perfil escolhido em `.braid/design-systems.json` e, nos projetos em branco ou com modelos incluídos do shadcn/ui, a biblioteca `Biblioteca.ds.fig`. Use **Salvar .fig** para gravar as alterações do documento. Se já existir uma pasta com esse nome, o Braid pede outro e não altera nada nela.

A lista de recentes guarda somente os caminhos neste computador. Remover um item da lista mantém a pasta no disco.

Na barra superior, **Tarefas** abre a lista do projeto. **Arquivos**, a prévia do app, **Componentes** e **Tema** nos perfis shadcn ficam acessíveis durante a edição. O seletor **Área do projeto** alterna entre **Canvas** e **Projeto**. O ponto amarelo indica uma permissão pendente. Use o ícone de amostras para trocar o Design System. **Abrir .fig**, **+ DS .fig** e **Colar** ficam no Canvas. Veja como escolher um agente, anexar arquivos e trabalhar em [tarefas paralelas](tarefas.md#trabalhar).

Na barra superior, **Projetos** permite trocar de projeto ou voltar ao editor. O botão com o ícone de repositório troca apenas a pasta de código e os perfis associados. **Abrir .fig** adiciona um arquivo ao espaço de trabalho atual e edita esse arquivo no próprio local. **Configurações** tem duas seções. **Agente** reúne o agente do projeto e o **Editor de código** deste computador, usado por [Abrir no editor](code-e-agente.md#abrir-no-editor). **Design Systems** edita [o padrão de cada um](#mudar-o-padrão-de-um-design-system).

O Braid pede confirmação antes de descartar alterações não salvas: ao trocar de projeto, remover um documento, reabrir um arquivo ou fechar o aplicativo com a janela ou ⌘Q. Encerrar pelo Dock ou desligar o macOS fecha o app sem perguntar. Salvar um `.fig`, exportar uma imagem ou um PDF e exportar o `braid.connect.json` substituem o arquivo somente depois que o conteúdo novo está inteiro no disco.

Para que um arquivo ou uma colagem pequena não esgote a memória, o Braid recusa `.fig` cujo conteúdo passe de 1 GiB descompactado no ZIP, de 512 MiB no bloco de dados (16 MiB no de schema) ou de cerca de 2 GiB em memória depois de decodificado. Um `braid.connect.json` que seja um link simbólico também é recusado.

### Quando um `.fig` muda no disco

Um `git pull` ou outro programa pode trocar o `.fig` que está aberto. O Braid não recarrega o arquivo sozinho. Ao clicar em **Salvar .fig**, ele compara o arquivo com o que abriu ou salvou por último. Se mudou, nada é gravado até você escolher:

- **Salvar como…** grava o documento em outro arquivo, que passa a ser o dele, e mantém a versão mais nova onde está;
- **Substituir** grava por cima da versão mais nova;
- **Cancelar** deixa tudo como está. Para trabalhar na versão mais nova, abra o mesmo arquivo em **Abrir .fig**. As alterações do documento aberto são descartadas, com confirmação.

Se o arquivo foi excluído, **Salvar .fig** o cria de novo, sem perguntar.

### Criar a base do Design System

Em um repositório sem nenhum `.fig`, o Canvas oferece **Criar base do Design System** nos perfis incluídos shadcn/ui, em Radix UI ou Base UI. Antes do clique, nada é gravado. Ao clicar, o Braid salva `Biblioteca.ds.fig` na raiz do projeto, com as cores e o raio do seu CSS e com a fonte, as sombras e a densidade que você escolheu em **Tarefas**. Depois, abre a biblioteca no Canvas. O código não muda.

As cores e `--radius` vêm de `:root` e `.dark` no CSS indicado em `components.json` e nos arquivos `.css` do projeto que ele importa diretamente. Como na página, uma regra fora de `@layer` vence uma de `@layer base`. A base ainda pode diferir da página, sem que o aviso diga, quando a cor vem de `@media`, `@theme`, outra camada, outros seletores (como `html` ou `.tema-azul`) ou de um arquivo importado por outro import, e quando `:root` vem depois de `.dark`.

A fonte, as sombras e a densidade vêm do perfil ativo, com um valor por estilo. Se você nunca as escolheu, a base usa as do estilo. O raio do CSS vale no estilo do código e em Vega, o primeiro do Canvas. Um raio guardado no perfil para outro estilo vale nesse estilo. Se o CSS não tiver um raio que o Braid entenda, vale o do perfil. Cores escolhidas sem sincronizar não estão no CSS, por isso não entram na base.

O aviso no final diz de onde veio o tema:

- **Tema do projeto:** as variáveis com valores que o Braid não entende, como `color-mix()` e `calc()`, ficam no padrão e aparecem no aviso.
- **Tema padrão do shadcn/ui:** o Braid não conseguiu ler as cores, e a base difere do projeto. Ajuste em **Tema shadcn**.
- **Arquivo que já existia:** se a pasta já tinha uma `Biblioteca.ds.fig`, ela é aberta e nunca substituída.

### O app do projeto

Todo projeto criado já é um app que roda. Ele começa com uma página inicial simples, feita para ser substituída. As telas do `.fig` não viram código sozinhas: use **Implementar** para pedir isso ao agente. Em um design importado, o app também pode [começar com uma página por tela](#começar-pelas-telas-do-design).

- **Instalação:** depois de criar, o Braid baixa as bibliotecas do app em segundo plano, uma única vez. Isso usa a internet, e você pode editar o Canvas enquanto espera. No fim, se você já entrou em **Tarefas**, o app abre sozinho. Se faltar o Node.js ou a internet, o projeto continua criado, e a barra superior mostra **Tentar novamente**. Reabrir o projeto não instala nada: se faltar algo, a instalação acontece em **Rodar projeto**.
- **Biblioteca nova com o app rodando:** ela só aparece depois de **Reiniciar**, no menu ao lado de **Ver app**, que pergunta antes de atualizar o projeto.
- **Programas necessários:** Node.js 22.12 ou mais recente e, para ver o app dentro do Braid, o Google Chrome. O Braid avisa o que falta, mas não instala esses programas.
- **Componentes:** todos os apps usam Tailwind CSS. Com **shadcn/ui**, em qualquer uma das duas bases, o app já traz os mesmos 20 componentes do Canvas e o `components.json`. Um perfil seu de arquitetura `shadcn-registry` segue a mesma regra: Base UI quando é a base dele, Radix nos demais casos. Com React Aria, o app começa sem componentes, e **Inicializar** os configura. Com outro perfil personalizado, o app recebe as cores e medidas, mas os componentes que o perfil cita precisam ser criados ou instalados.
- **Fontes no app shadcn/ui.** Defina `--font-sans`, `--font-heading` e `--font-mono` em `src/styles/theme.css` para personalizar as famílias usadas pelas classes `font-sans`, `font-heading` e `font-mono`. A fonte do corpo segue `--font-sans`.
- **Claro ou escuro:** nos apps com shadcn/ui, a página acompanha a cor de fundo do perfil e fica escura quando ele não tem uma. Nos demais, a página é clara. A tela em branco do Canvas começa escura em todos os perfis e não muda o app.
- **Dados de exemplo:** enquanto você desenvolve, o app recebe respostas fictícias no lugar da API. Uma chamada sem resposta definida falha e aparece no console do navegador. O `README.md` do projeto mostra onde ficam as respostas e como usar uma API de verdade. A versão de produção não inclui os exemplos. WebSocket, EventSource e chamadas síncronas não recebem respostas de exemplo e vão à rede.
- **Página em branco no Chrome 159 ou mais recente:** alguns projetos já criados têm em `src/App.tsx` a linha `useEffect(() => window.scrollTo(0, 0), [current]);`, que impede o app de abrir. Troque-a por `useEffect(() => { window.scrollTo(0, 0); }, [current]);`. O Braid não altera o código de um projeto existente.
- **Sem o Braid:** em outro computador, bastam `npm install` e `npm run dev`. O `AGENTS.md` do projeto mostra a agentes e devs onde fica cada coisa, e o `CLAUDE.md` leva essas instruções ao Claude Code. Dentro do Braid, o Claude Code e o Codex só recebem esses arquivos se você os [incluir em **Plugins**](#plugins-de-cada-design-system).

#### Começar pelas telas do design

Depois de importar um `.fig`, o Braid mostra as telas e as cores que encontrou. Você escolhe o que levar para o app:

- **Páginas:** cada tela marcada vira um arquivo em `src/pages/` e um endereço, como `#/sign-in`, em `src/routes.ts`. O app abre com a lista de páginas, e cada uma mostra o nome da tela e o aviso de que falta implementar. O nome da tela pode coincidir com um tipo do React, como `Component Type`. A geração das rotas dispensa o agente. Telas são os quadros com tamanho de dispositivo, com a mesma regra de [**Tokens → Em uso**](#exportar-tokens-em-css-e-tailwind).
- **Cores:** nos apps com shadcn/ui, a prévia mostra o resultado antes de gravar. O fundo vem da cor mais comum entre as telas e decide se o app é claro ou escuro. As demais cores vêm dos vínculos sugeridos pelos nomes, os mesmos de **Tokens**. O que o design não define recebe a cor padrão do app para aquele fundo, e um texto sem contraste é ajustado. As cores também passam para o Design System do projeto, e as próximas exportações as mantêm.
- **Implementação:** o agente recebe um pedido por página, com o design da tela, e começa a próxima quando a anterior termina. O chat de **Tarefas** mostra o progresso, como em `Implementando 2 de 7 · Tables`. **Parar** interrompe o pedido atual. Se o agente ainda estiver conectando, a tela fica sem envio. **Continuar** retoma a mesma tela. Se houver uma reconexão em espera ou em andamento, a fila mostra **Aguardando a reconexão** e só envia a tela depois que a tentativa termina. Se o agente informar que a instalação ainda está em andamento, a fila aguarda três segundos antes de tentar de novo. Outras falhas interrompem a sequência. Fechar o projeto encerra a sequência. Se ela estiver parada, abrir uma tarefa ou trocar de repositório também a encerra, e o Braid pergunta antes.

**Pular** deixa o projeto como foi criado. O Braid pergunta uma única vez, e só altera arquivos que ainda estão como ele os criou.

**Ver detalhes**, abaixo de **Criar projeto**, lista as tecnologias e as pastas principais antes da criação.

### Componentes entre arquivos abertos

Editar um componente atualiza suas instâncias no mesmo arquivo e nos outros arquivos abertos, como as telas que usam uma biblioteca `.ds.fig`. Os valores que a instância já tinha alterado são mantidos. O arquivo cuja instância mudou fica marcado como não salvo: salve-o para gravar a mudança. **Desfazer** no arquivo do componente reverte também as instâncias; **Desfazer** em uma tela não reverte o que veio da biblioteca. Uma instância cujos valores já eram diferentes dos do componente, por exemplo porque a biblioteca mudou em outra sessão, é tratada como ajustada e não é sobrescrita.

## Criar e usar seus templates

Em **Projetos → Meus templates**, clique em **Criar template**. Você também pode começar em **Começar pelo design → Usar template → Criar template**. Dê um nome e escolha um Design System configurado. Cada perfil tem sua própria lista de templates. Perfis salvos com um template continuam disponíveis no criador mesmo depois de trocar de projeto.

- **Agente de código** · Descreva a tela e clique em **Gerar prévia**. O agente configurado recebe o pedido e o contexto do Design System em uma sessão separada, com um Canvas temporário. Revise as permissões solicitadas. Para experimentar sem credenciais, ative **Usar simulador local** em **Configurar agente**. Se o Codex ainda não tiver uma conta no Braid, [entre no Codex](code-e-agente.md#entrar-no-codex) no próprio painel da prévia.
- **Arquivo Figma** · Selecione uma cópia local `.fig`. A prévia mostra a primeira camada visível. O template inclui todas as páginas do arquivo e mantém o visual original. Vincular o perfil não converte automaticamente cores ou componentes.

Revise a prévia e clique em **Salvar template**. O template fica selecionado para criar um projeto imediatamente. Você também pode voltar a **Projetos** e escolher o item em **Meus templates** mais tarde. Em **Usar template**, a lista mostra apenas as opções do Design System escolhido.

O Braid salva uma cópia do arquivo e a configuração do Design System neste computador. Alterações posteriores no perfil ou no arquivo original não afetam essa cópia. Cada projeto recebe uma cópia independente. A lixeira em **Meus templates** exclui somente o item da biblioteca local.

## Aparência

O Braid abre em modo claro no primeiro uso. Use o sol ou a lua na barra superior para trocar de tema. A preferência fica salva neste computador. Os arquivos `.fig` mantêm suas próprias cores. Para alterar o tema de um frame, use **Mode** no Canvas.

## Canvas, inspetor e tokens

- **Parser offline `.fig` & clipboard Kiwi (`src-tauri/src/figma/`):** decodificador dinâmico em Rust puro para o schema binário **Kiwi** (varint, ZigZag, float32 rotacionado de Evan Wallace, structs, messages, enums) com descompressão automática **Zstd / raw DEFLATE / Zlib**. Suporta múltiplos `.fig` simultâneos no mesmo workspace (ex.: `DesignSystem.fig` + `Screens.fig`) com resolução cruzada local de instâncias por `componentKey` e nome canônico.
- **Canvas infinito 2D (`src/editor/CanvasViewport.tsx`, `InspectorPanel.tsx`, `LayerTree.tsx`):** cursores dedicados (`V` Select, `H`/Espaço Hand Pan, `M`/Alt Redlines de distância em `#FF3366`, `Z` Zoom no cursor), réguas de pixels (`Shift+R`), alças de seleção nítidas, breadcrumb clicável e sincronia bidirecional de hover com a árvore de camadas.
- **Sobreposição de mapeamentos:** o Canvas abre com os mapeamentos ocultos. Para exibir os vínculos do Code Connect sobre o design, use o ícone de olho ou pressione `Shift+O`.
- **Painéis do Canvas** · Em **Designer**, a barra superior alterna entre **Canvas**, **Protótipo** e **Tokens**. Canvas e Protótipo compartilham a seleção e o painel esquerdo com **Chat**, **Layers** e **Assets**. Ajuste a largura pela borda direita, inclusive pelo teclado. No canto superior direito, clique em **Design** ou **Interações** para recolher ou reabrir o inspetor. Cada aba lembra sua escolha enquanto o projeto estiver aberto.
- **IR & Audit** · Clique no percentual de cobertura do DS na barra superior de Canvas ou Protótipo. A auditoria mostra quantas instâncias do frame têm vínculo no Code Connect e quais cores estão sem token, com sugestões quando disponíveis. Clique em um item para abrir a camada em **Design**. Em **Markdown** e **JSON**, use **Copiar IR** para copiar a representação do frame no formato exibido. Feche a janela com `Esc`.
- **Design** edita a camada, exibe propriedades nativas de componentes (`VARIANT`, `BOOLEAN`, `TEXT` e `INSTANCE_SWAP` com seletor de ícones SVG), seletores simultâneos por coleção de variáveis (ex.: `Theme` e `Style`), também reunidos no menu **Modos** da barra do Canvas e, em instâncias e componentes, o cartão **Code Connect**: o componente React vinculado, com prévia, ou **+ Mapear no Code Connect**.
- **Tela inicial:** um projeto reabre na última tela vista. Na primeira vez, o Canvas procura uma tela com tamanho de dispositivo e componentes, e deixa de lado capa, licença e introdução do arquivo.
- **Páginas e camadas (aba Layers):** **Páginas** lista as páginas de cada arquivo com a quantidade de itens de nível superior e destaca a do item que está no Canvas. Páginas vazias, que muitos arquivos usam como separadores, ficam recolhidas em **Mostrar N páginas vazias**. Clicar em uma página mostra as camadas dela em **Camadas de …** e abre o primeiro item no Canvas. As camadas começam recolhidas (uma página com um único item já abre o primeiro nível), e uma seleção feita no Canvas, pelo agente ou por desfazer/refazer expande o caminho até ela. O botão de recolher fecha todas as camadas da página. O filtro busca em todos os arquivos e agrupa os resultados por página.
- **Componentes de mesmo nome (aba Assets):** quando dois componentes têm o mesmo nome, a lista mostra a página ou a biblioteca de cada um. A busca também aceita a página, como em `button components`. Os mais usados nas telas vêm primeiro, e o ícone de alvo mostra o componente no Canvas quando ele está em uma página do arquivo.
- O Braid gera a **biblioteca nativa shadcn/ui** offline ao criar um projeto em branco ou com um modelo incluído em Radix UI ou Base UI. O arquivo `Biblioteca.ds.fig` reúne duas coleções de variáveis (`Theme` Light/Dark com 32 tokens semânticos e `Style` com os 8 estilos `Vega`, `Nova`, `Maia`, `Lyra`, `Mira`, `Luma`, `Sera` e `Rhea`), 32 ícones vetoriais Lucide e 20 `ComponentSet`s reais ligados aos 20 componentes React de `src/components/ui/`. Na aba **Assets**, arraste qualquer componente real ou clique em `+` para instanciar. Em um projeto sem biblioteca, **Adicionar biblioteca shadcn/ui** cria a mesma [base com o tema do projeto](#criar-a-base-do-design-system).
- Abra **Tema shadcn** no Canvas, no Inspetor ou em Tokens, ou escolha **Tema** em **Tarefas**. Em **Temas prontos**, escolha uma combinação e compare **Atual** e **Proposta** em **Claro** e **Escuro**. Em **Avançado**, ajuste o tema ou importe um preset do shadcn/ui Create ou CSS do tweakcn. Em **Meus temas**, guarde uma cópia da proposta. Confira o resumo no rodapé e escolha **Revisar alterações** quando a opção aparecer. Em **Designer**, **Aplicar tema** altera o desenho em memória, e você salva os arquivos modificados no Canvas. A [sincronização com o código](temas-e-formulas.md#sincronizar-com-o-código-do-projeto) é opcional e começa desmarcada. Em **Tarefas**, o tema altera a biblioteca e o código, e o Braid [salva os arquivos `.fig` que só mudaram por causa dele](temas-e-formulas.md#mudar-o-tema-em-tarefas).
- **Contraste do tema:** na prévia da proposta, clique em **Ver pares** ou **Conferir** para abrir **Avançado → Acessibilidade**. Confira o elemento e o modo com contraste baixo. Você pode experimentar o texto sugerido e **Desfazer** antes de aplicar, ou editar as cores se não houver sugestão. As cores importadas só mudam por escolha sua. [Veja quais pares são avaliados](temas-e-formulas.md#conferir-o-contraste).
- **Design Tokens (W3C DTCG), edição ao vivo no `.fig` e agente ACP (`src-tauri/src/figma/tokens.rs`, `src-tauri/src/design_systems/tokens_scanner.rs`):** extrai tokens em 3 níveis — **Variables** (com resolução de `VARIABLE_ALIAS` e múltiplos modos `Light`/`Dark`), **Styles locais** (`FILL` e `TEXT`) e **fallback de valores observados nas camadas** (inclusive em colagens `⌘V`). Em **Designer → Tokens**, é possível editar valores de variáveis do `.fig` por modo (`COLOR`, `FLOAT`, `STRING` e `BOOLEAN`) com **Desfazer / Refazer** direto, propagação automática entre `.ds.fig` e telas abertas, aviso ao converter aliases e indicador explícito para exportar ou atualizar o repositório. A detecção local lê os arquivos reais de estilo/tema do repositório (`components.json`, `:root`/`@theme`/`.dark`, JSON DTCG) e o painel lateral sob demanda abre o chat de **Designer** para **Sugerir** (somente leitura no repositório, com proposta revisável para salvar em `.braid/design-systems.json`). **Configurar no código** leva o pedido ao chat de **Tarefas**, que atualiza os arquivos reais do projeto sob as permissões ACP. Os vínculos alimentam o MCP, a IR, a exportação (**shadcn / tweakcn `@theme inline`**, **Tailwind v4 `@theme`**, **CSS Custom Properties** e **W3C DTCG JSON**) e o detector de drift.

<details>
<summary>Ver o mesmo frame em Canvas, Protótipo e IR & Audit</summary>

| Design aberto | Design recolhido |
| --- | --- |
| ![Canvas com as propriedades da camada à direita](assets/canvas-ir.png) | ![Canvas ampliado ao recolher o inspetor](assets/canvas-ampliado.png) |

| Protótipo | IR & Audit |
| --- | --- |
| ![Fluxo e ligações no painel de Interações](assets/canvas-prototipo.png) | ![Cobertura do frame, instâncias sem vínculo e cores sem token](assets/canvas-auditoria.png) |

</details>

### Exportar tokens em CSS e Tailwind

**Tokens** começa em **Em uso**, com o que as telas do arquivo mostram; **Todos** tem a lista completa. Telas são os quadros com tamanho de celular, tablet ou desktop fora das páginas de capa, licença e documentação, como `Colors` ou `Components`. Se houver uma página chamada `Pages`, `Screens`, `Telas` ou parecida, só ela conta.

A exportação leva os tokens em uso, os vinculados e os do Design System. Marque **Incluir os tokens que nenhuma tela usa** para levar todos, como a paleta inteira de um template. Em um arquivo sem telas, todos são exportados.

Quando os nomes do design correspondem aos do shadcn/ui, como `Surface/surface-default` e `--background`, **Vínculos sugeridos** permite revisar e aceitar todos de uma vez. O valor vinculado substitui o do perfil na exportação. Se o arquivo tiver um só modo, os valores vão para a página clara ou escura, conforme a cor ligada a `--background`.

A exportação inclui todos os modos do arquivo. Com **Modo único**, os valores dos outros modos ficam em `[data-theme="…"]`, com um aviso, e só valem onde esse atributo existir. A detecção só troca a estratégia de modos salva quando encontra outra no código: um bloco `.dark`, `[data-theme]` ou `prefers-color-scheme` que define tokens. Os arquivos exportados pelo Braid não contam.

Nem tudo o que está no Figma pode entrar em um arquivo CSS:

- **Textos e nomes:** um texto que não é um valor de CSS, como `Compre agora!`, é gravado entre aspas. Um token cujo nome não é válido em CSS fica fora do arquivo.
- **Imagens:** em `url()`, só continuam como endereço os que começam com `http://`, `https://`, `//`, `data:` ou `#`. Um caminho local, como `/logo.png`, vira texto, e a imagem precisa ser indicada no código. O motivo é a segurança: ao gerar a versão de produção, o Vite inclui nela os arquivos locais que encontra, e um `.fig` de outra pessoa poderia apontar para um arquivo do seu computador.
- **Larguras no Tailwind:** um `--breakpoint-*` ou `--container-*` só entra no tema quando é uma medida simples, como `640px`. Os outros valores ficam em `:root`, e a classe correspondente, como `max-w-page`, não é criada.
- **Nomes do próprio Tailwind:** no formato Tailwind, um token com o nome de uma variável do Tailwind muda as classes do app. Com `--spacing` de 16 px, por exemplo, `px-6` passa de 24 para 96 px. Um **Prefixo CSS** em **Tokens**, como `--marca-`, evita a coincidência.

Em um projeto criado pelo Braid, o destino padrão é `src/styles/theme.css`, e a exportação substitui o arquivo inteiro. Por isso, ela acrescenta no fim o que o app precisa:

- **Cores:** a página continua clara ou escura como já era. As cores que ficariam ilegíveis são ajustadas e aparecem listadas em um comentário.
- **Marca:** para trocar a cor da marca, vincule um token de cor a `--brand` ou edite `--brand` nesse arquivo. A exportação mantém o valor. Se ele puder quebrar o arquivo ou usar uma variável que deixou de existir, a marca do projeto volta e o valor aparece no comentário.
- **App alterado para alternar entre claro e escuro:** só a marca é acrescentada, e uma marca vinculada usa o valor claro em todos os modos. As variáveis que não estão na exportação ficam com os valores dos estilos do app. Confira o contraste em cada modo.

## Protótipos navegáveis

A aba **Designer → Protótipo** liga as telas de uma mesma página do arquivo `.fig`, como no Figma, e simula a navegação sem gerar código.

1. Crie as telas com **Nova tela** ou **Duplicar tela**, ou abra um arquivo que já tenha várias.
2. Selecione uma camada, como um botão, e clique em **Adicionar ligação**. Escolha o gatilho, a ação (navegar, voltar, trocar variante, abrir, trocar ou fechar overlay ou rolar até uma camada), o destino e a transição. As opções incluem instantânea, dissolver, Smart Animate, entrar, empurrar ou deslizar, com duração e ritmo. Use **Adicionar ação** para montar uma sequência no mesmo gatilho, com [variáveis, modos e condições](grid-e-prototipos.md#montar-sequências-de-ações).
3. Selecione a tela inicial e clique em **Iniciar fluxo aqui**. Um arquivo pode ter vários fluxos, cada um com seu nome.
4. Clique em **Reproduzir**. A reprodução começa no fluxo da tela selecionada, no primeiro fluxo do arquivo ou, sem fluxos, na tela inicial que os arquivos antigos do Figma guardam na página. Sem nenhum desses inícios, começa na tela selecionada. Clicar fora de uma ligação destaca as áreas clicáveis. **Tab** e **Enter** também funcionam, e **Esc** fecha.

Para implementar a navegação, anexe a tela no chat de **Tarefas** e [escolha quanto do protótipo o agente recebe](code-e-agente.md#escolher-quanto-do-protótipo-o-agente-recebe).

### Ver e criar ligações no Canvas

Em **Protótipo**, o Canvas mostra a tela aberta e, como contornos com o nome, as outras telas da página, cada uma no lugar que ocupa no arquivo. Afaste o zoom para ver mais telas. Clique no nome de uma tela para abri-la.

- **Fluxos:** cada tela com início de fluxo tem uma etiqueta acima dela. Clique para reproduzir aquele fluxo. Quando a etiqueta cobriria a tela aberta, ela passa para dentro do contorno ou some até você aproximar o zoom.
- **Ligações:** uma linha vai da camada até o destino, inclusive nas ações dentro de **Então** e **Senão**. As da camada ou da tela selecionada ficam em destaque, e as de uma camada também quando o ponteiro passa por ela. Pare o ponteiro em uma linha para ler a ação e o destino.
- **Criar:** selecione uma camada ou uma tela e arraste a alça **+** ao lado dela até a tela de destino. A ligação começa com as mesmas opções de **Adicionar ligação**.
- **Mudar o destino:** arraste a ponta de uma ligação da seleção. As ligações que o inspetor só preserva não têm ponta para arrastar. Em uma sequência, só a ação daquela linha muda. Se a ligação for herdada do componente, a instância passa a ter ligações próprias.
- **Cancelar:** pressione **Esc** ou solte fora de uma tela. Durante o arraste, a roda do mouse move a página. **Desfazer** reverte a mudança inteira de uma vez.

| Na linha | Significado |
| --- | --- |
| Seta cheia | Vai para uma tela |
| Quadrado | Abre ou troca um overlay |
| Seta dupla | Rola até uma camada da mesma tela |
| Losango | Troca a variante, entre as variantes do componente |
| Linha curta com × | O destino não foi encontrado |
| Linha tracejada | Ligação herdada do componente |

O Canvas desenha até 200 ligações visíveis, primeiro as da seleção, e avisa quando há mais. Camadas ocultas não mostram linhas. Tudo o que o arraste faz também está no inspetor **Interações**, inclusive pelo teclado. Nada disso aparece em **Canvas**, nas exportações ou na comparação visual.

### Apresentar telas

Na paleta de comandos, **Reproduzir a partir da seleção** começa na tela da camada selecionada, inclusive quando outra tela inicia o fluxo. **Reiniciar** volta à origem escolhida. Em páginas sem início de fluxo e sem ligações entre telas, use **Tela anterior**, **Próxima tela** ou as setas ← e → para percorrer as telas visíveis na ordem da página, sem contar conjuntos de variantes. O contador mostra a posição atual. Trocas de variante, rolagem e variáveis não mudam isso. Se uma tela visível inicia um fluxo, ou se uma ligação leva a outra tela ou a um overlay, mesmo dentro de uma condição, siga as ligações e use **Voltar** para rever a tela anterior.

- Abra **Fluxos e telas**, no início da barra, para ver os fluxos do arquivo, com a descrição que vem do Figma, e as telas visíveis da página, sem contar conjuntos de variantes. Escolher um fluxo ou uma tela recomeça a reprodução ali, com o histórico vazio, e **Reiniciar** passa a voltar para esse ponto. O painel começa fechado e reduz o palco em vez de cobri-lo.
- Em **Escala**, escolha **Automática**, **100%**, **Ajustar à largura** ou **Caber na janela**. A opção automática mantém páginas longas roláveis.
- Em **Dicas de clique**, escolha se as áreas clicáveis ficam destacadas sempre, ao clicar fora delas ou nunca. A navegação por teclado continua disponível.
- Abra **Estado** para ver e mudar as variáveis e os modos durante a reprodução, com o motivo das ações canceladas. O documento não muda. Veja [como acompanhar o estado](grid-e-prototipos.md#acompanhar-o-estado-da-reprodução).
- Use **Tela cheia** para ocupar o monitor e **Ocultar controles** para retirar a barra. **Esc** primeiro recupera os controles ocultos, depois fecha **Fluxos e telas** e **Estado**, sai da tela cheia e, por fim, fecha a reprodução. Ao fechar, a janela recupera o modo anterior.
- Abra os **avisos de compatibilidade** para localizar camadas com destinos inválidos, ações sem suporte e transições aproximadas. O inspetor e a prévia verificam se as variáveis, coleções e modos existem no documento ou nas bibliotecas abertas. Depois de uma condição, o diagnóstico verifica os destinos em cada tela possível, sem executar expressões. O inspetor verifica cada tela como se a reprodução começasse nela. A prévia parte da tela, dos overlays e do histórico que já estão abertos, por isso o aviso de um overlay pode mudar conforme a tela que está embaixo dele. Se a sequência executada tiver uma referência inválida, a reprodução cancela toda a sequência.

| Tecla | O que faz |
| --- | --- |
| **Backspace** | Volta |
| **R** | Reinicia |
| **F** | Entra na tela cheia ou sai dela |
| **Z** | Passa para a próxima opção de **Escala** |
| **H** | Passa para a próxima opção de **Dicas de clique** |
| **⌘\\** ou **Ctrl+\\** | Oculta ou mostra os controles |
| **Esc** | Mostra os controles, fecha **Fluxos e telas**, fecha **Estado**, sai da tela cheia ou fecha a reprodução, nessa ordem |

Os atalhos não funcionam na prévia fixa, nem enquanto o foco está em um campo, em uma lista ou em um controle interativo. Se uma ligação da tela ou do overlay aberto usa a mesma tecla, a ligação tem prioridade. **Esc** é sempre da reprodução.

A reprodução não altera o documento. A opção de movimento reduzido do sistema desativa as transições.

### Editar com a prévia aberta

Clique em **Fixar prévia** para manter a tela atual ao lado do inspetor. Você pode mudar uma ligação e testá-la sem reiniciar o fluxo. A prévia ajusta a escala ao espaço disponível. Enquanto o foco estiver nela, os atalhos de edição não alteram o Canvas. Com o foco no editor, uma transição automática deixa a pessoa continuar digitando. Alterar uma ligação temporizada reinicia a contagem. Editar outra camada mantém o prazo e a ação usa o documento atualizado.

Quando o arquivo tem mais de um fluxo, a prévia mostra um seletor para trocar entre eles. Se a tela tem avisos de compatibilidade, um botão com um triângulo aparece ao lado do nome dela. Clique nele para abrir ou fechar a lista.

Se você excluir o overlay aberto, a prévia volta ao overlay anterior ou à tela de fundo. Se excluir a tela inicial, **Reiniciar** procura outra tela pelo mesmo critério de **Reproduzir**. Quando não restarem telas, feche a prévia para continuar.

Use **Expandir prévia** ou **Reproduzir** para retomar a apresentação na mesma tela, com a escala e o histórico da sessão. Para começar de novo em outra camada, escolha **Reproduzir a partir da seleção** na paleta. **Esc** com foco na prévia, **Fechar** e a troca de arquivo ou projeto encerram a sessão.

As ligações são lidas e gravadas no `.fig` nos campos de protótipo do Figma. Em arquivos antigos, que guardam uma única ligação na própria camada, ela aparece como as outras. Fica como estava até você editá-la e então passa para o formato atual, sem sobrar uma segunda versão. Se o arquivo for anterior ao formato atual, continua no formato antigo, que só tem lugar para uma ligação por camada. O que não cabe nele, como a segunda ligação de uma camada ou uma opção de rolagem mais nova que o arquivo, não entra no arquivo: a ligação que já estava salva permanece nele, e o Braid avisa ao salvar. Instâncias herdam as ligações do componente até receberem uma própria. Ao remover todas as ligações próprias, voltam a seguir o componente. Se uma tela de destino for excluída, a aba mostra um aviso para escolher outra.

Ao duplicar uma tela, a cópia mantém as ligações, mas não o início de fluxo. **Copiar p/ Figma** mantém as ligações entre as telas copiadas juntas e remove as que apontam para telas fora da seleção, mesmo que seja só em um ramo de uma condição. As variáveis usadas por essas ligações vão junto. Use **Copiar** ao lado do nome da página para levar o fluxo inteiro.

**Trocar variante** muda, durante a reprodução, a instância que contém a camada, sem alterar o documento. A ação só aceita variantes do mesmo conjunto. As variantes continuam como estavam ao voltar a uma tela, e **Reiniciar** desfaz todas. Uma instância também divide a variante com a que tem o mesmo nome e os mesmos grupos na tela seguinte, se as duas são do mesmo componente. Assim, um menu aberto em uma tela continua aberto na outra. O mesmo vale se houver outra tela entre as duas e ao abrir um overlay. Ao fechá-lo, a tela de baixo recebe o que mudou nele. A variante que uma variável escolheu não passa adiante, porque cada instância segue a própria variável. Se a ligação do Figma pede para redefinir os componentes, as instâncias da tela que ela abre retornam à variante do arquivo. O botão **Voltar** do reprodutor não repete essa redefinição. Uma ligação de **Voltar** feita no Figma segue as opções dela: pode redefinir os componentes e começar no topo.

Ao trocar a variante, na reprodução ou no painel **Design**, o que você mudou na instância segue a [regra do Figma](https://help.figma.com/hc/en-us/articles/360039150733-Apply-changes-to-instances). O Braid associa as camadas pelo nome e pelo lugar no componente:

- **Cores, imagens, tamanhos, fontes, espaçamentos e outras propriedades:** a sua mudança continua só se as duas variantes têm o mesmo valor original. Se os originais são diferentes, vale o da nova variante. Por exemplo, um botão pintado por você mantém a cor ao ir para uma variante com o mesmo fundo e a perde ao ir para uma variante com outro fundo.
- **Componente de uma instância interna:** segue a mesma regra. O que você escolheu continua se as duas variantes têm o mesmo componente ali.
- **Textos digitados:** continuam quando a camada de texto tem o mesmo nome nas duas variantes, mesmo que esteja em outro grupo. Em outro grupo, o nome não pode se repetir.
- **Ligações, modos de variáveis, constraints, lugar no grid, máscaras e opções de rolagem e overlay:** continuam sempre. O Figma não documenta esses casos, e esta é uma escolha do Braid.

Antes, a reprodução mantinha a sua mudança mesmo com originais diferentes, e o painel **Design** mantinha só os textos, o arredondamento e, em alguns casos, o tamanho. Por isso, uma foto ou cor própria que continuava na reprodução pode agora dar lugar à da nova variante.

Há um limite quando a biblioteca muda com o arquivo da tela fechado. Se a propriedade tem o mesmo valor nas duas variantes, o Braid não sabe que o valor antigo vinha do componente e o mantém como se fosse seu. Para usar o da biblioteca, mude a propriedade na instância depois da troca.

| Gatilho | Comportamento na reprodução |
| --- | --- |
| Ao clicar | Também responde a **Tab** e **Enter** |
| Ao arrastar | Após 8 px, a transição de tela, variante ou overlay acompanha o ponteiro. Solte a partir da metade do percurso, ou com um movimento rápido na direção do destino, para concluir. Antes disso, a transição volta e recupera a tela, o foco e a rolagem. Cancelar o gesto recupera o estado e a rolagem anteriores. Com mais de um destino, vale a primeira ligação que aceita o gesto, como no Figma: uma transição com direção só aceita o arraste para o lado dela, e o **Smart Animate** recusa o arraste contrário ao movimento da camada |
| Ao passar o mouse e Ao pressionar | Só trocam variantes, e a variante anterior volta quando o gesto termina |
| Após um intervalo | A contagem começa ao terminar a animação de entrada da tela, variante ou overlay. O intervalo é cancelado ao trocar de variante, sair da tela, reiniciar ou fechar |
| Ao pressionar uma tecla | Criado no Figma. Responde à tecla com as mesmas teclas modificadoras, como **Shift** ou **⌘**, em qualquer camada visível da tela ou do overlay aberto. Se duas camadas têm a mesma tecla, vale a da frente. Não responde a **Esc**, a controles de jogo nem enquanto o foco está em um campo. Com o foco em um botão da reprodução, **Enter** e **Espaço** acionam o botão |

Quando há camadas sobrepostas, o clique, o arraste e o pressionar vão para a mais alta que tem uma ligação para eles, como no Figma. O passar do mouse vale para todas as camadas sob o ponteiro, mas só a mais alta abre uma tela ou um overlay. O que está por cima sem essa ligação não atrapalha: dá para clicar em um botão que passa sob um cabeçalho fixo. Um overlay aberto e um controle interativo continuam cobrindo o que está atrás deles.

Os gatilhos de entrar e sair com o mouse, apertar e soltar o botão, criados no Figma, também são reproduzidos. As trocas de variante e ações de estado podem alterar o tamanho de uma instância, que cresce a partir do canto superior esquerdo. O reprodutor usa uma cópia para recalcular o Auto Layout sem gerar operações no histórico de edição.

### Testar modais, rolagem e dispositivos

- Para simular uma confirmação, crie a tela do modal e ligue o botão da tela principal a **Abrir overlay**. Dentro do modal, use **Trocar overlay** para substituir a confirmação ou **Fechar overlay** para descartá-la. Como no Figma, o overlay que entra na troca mantém a posição, o fundo e o clique fora do primeiro. O botão **Voltar** do reprodutor fecha primeiro o overlay superior. Uma ligação de **Voltar** dentro de um overlay leva à tela anterior, também como no Figma. Para só fechá-lo, use **Fechar overlay**. A tela por baixo mantém os dados preenchidos.
- Para mudar como um overlay abre, selecione a tela dele. A seção **Overlay** aparece quando alguma ligação abre essa tela, e tem **Posição**, **Fundo** com cor e opacidade, e **Fechar ao clicar fora**. Como no Figma, essas opções são da tela, então a mudança vale para todas as ligações que a abrem. A seção diz quantas são e lista as camadas de onde partem. Em **Perto da camada que abre**, cada ligação tem o próprio **Deslocamento X** e **Y**, contado a partir da camada que abre o overlay. Nas transições direcionais, só o painel se move, e o fundo escurece ou clareia no lugar.
- Na seção **Rolagem**, escolha em **Direção** como um frame rola o próprio conteúdo e, em **Ao rolar**, se uma camada rola com o conteúdo, fica fixa ou adere à borda. Ao escolher **Fica fixa**, o Braid leva a camada para a frente das outras, como o Figma. Em um Auto Layout, ela só vai para a frente se a posição for absoluta, porque a ordem define o lugar de cada camada. Nesse caso, deixe-a depois das que rolam. Dentro de uma instância, a ordem também não muda: marque a camada no componente. Uma instância acompanha o componente até você mudar a opção nela. Em uma ligação de **Ir para uma tela**, **Rolagem da tela que abre** decide se a próxima tela continua de onde parou ou começa no topo. Telas com o mesmo nome, ou com o mesmo começo de nome antes de `/`, como `Compra / 1` e `Compra / 2`, dividem a rolagem. Frames roláveis dentro delas dividem quando têm o mesmo nome e os mesmos grupos.
- Uma ligação feita no Figma antes de maio de 2023, ou no Braid antes desta mudança, segue a regra antiga do Figma: a próxima tela abre no topo ou na posição da tela atual, na ida e na volta, e as instâncias não dividem a variante. Uma ligação de **Voltar** segue a própria regra: a atual não recupera a posição de uma tela deixada por uma ligação antiga. O painel mostra um aviso nessas ligações, também nas que voltam, abrem ou fecham um overlay. Clique em **Usar a regra atual** para mudar só aquela ligação.
- Use **Rolar até** para levar a pessoa a uma camada da mesma tela. Para chegar a algo dentro de uma instância, escolha a própria instância. **Deslocamento X** e **Y** somam uma distância ao ponto de chegada. Em frames roláveis aninhados, a ação aplica o deslocamento uma vez e rola os frames externos só o necessário para revelar a camada. Dentro de um overlay, a tela de fundo fica parada. Em arquivos importados, as regiões roláveis seguem os eixos do frame e respeitam camadas fixas ou adesivas, mesmo dentro de grupos e frames aninhados. Uma camada adesiva acompanha os eixos que rolam e para no fim do frame que a contém. **Voltar** recupera a posição em que a tela foi deixada, menos em ligações com a regra antiga. **Reiniciar** esquece todas as posições.
- A cor de fundo da apresentação salva na página do `.fig` aparece em volta da tela. Sem ela, o fundo segue o tema do Braid.
- Em **Dispositivo**, escolha **Celular** (390 × 844), **Tablet** (768 × 1024) ou **Desktop** (1440 × 900). A seleção simula a área de conteúdo. Quando a página do `.fig` tem um dispositivo salvo, ele aparece antes dos outros, como **Do arquivo · Apple iPhone 11 Pro (375×812)**. O Braid não o escolhe sozinho. Se ele foi salvo com rotação, começa em **Paisagem**. Com um dispositivo escolhido, use **Orientação** para trocar entre **Retrato** e **Paisagem**, o que inverte a largura e a altura. **Personalizado** aceita lados de 1 a 16.384 pixels. Se o dispositivo for mais baixo que a tela, o conteúdo rola. Uma tela que já rola o próprio conteúdo assume a altura do dispositivo, e as camadas presas à base continuam visíveis. **Escala** controla seu tamanho na janela. **Sem dispositivo** recupera as dimensões originais. Nesse modo, transições entre telas de tamanhos diferentes mostram a tela anterior inteira até o fim da animação, dentro da área visível.

O reprodutor executa [variáveis e condições](grid-e-prototipos.md#executar-ações-importadas), criadas no painel ou no Figma. Uma ação **Abrir link** mostra o endereço em um aviso abaixo da tela, com **Abrir** e **Copiar**. Nada abre sem o seu clique. O aviso só aceita endereços `http` e `https`, sem usuário e senha, e some ao trocar de tela. A aba mostra a tecla e diz se a ligação funciona na reprodução. O teclado e o endereço vêm do Figma, não são editados na aba e ficam preservados ao salvar. [Smart Animate](grid-e-prototipos.md#animar-camadas-entre-telas-ou-variantes) interpola camadas correspondentes na navegação e na troca de variantes. Transições incompatíveis usam dissolução. As próximas etapas estão nas especificações da [fase 2](superpowers/specs/2026-12-21-prototipo-fase-2-design.md) e da [fase 3](superpowers/specs/2026-12-21-prototipo-fase-3-design.md).

### Exportar em HTML

Na aba **Protótipo**, clique em **Exportar em HTML** para salvar o protótipo em um único arquivo `.html`. Quem o recebe abre o arquivo no navegador, sem o Braid, sem servidor e sem internet. O `.fig` não muda.

1. Em **Conteúdo**, escolha um fluxo ou a página atual. O fluxo leva a tela inicial e as telas que os cliques alcançam a partir dela. A página leva todas as telas visíveis na ordem da apresentação, sem contar conjuntos de variantes, com os botões **Tela anterior** e **Próxima tela**.
2. Confira a lista **O que não funciona no arquivo**. Ela aparece antes de salvar e indica a tela, a camada e a ligação.
3. Clique em **Exportar** e escolha onde salvar.

| No arquivo | Comportamento |
| --- | --- |
| Funciona | Cliques que vão para uma tela, voltam e abrem, trocam ou fecham um overlay, com a posição e o fundo dele. A rolagem ao mudar de tela segue o que a ligação pede. **Tab** e **Enter** acionam as áreas clicáveis, e **Esc** fecha o overlay |
| Não funciona | Condições, variáveis, troca de variantes, arraste, intervalos, teclas, **Rolar até**, **Abrir link**, transições, controles interativos, rolagem dentro de um frame e camadas fixas ou adesivas. O que passa de um frame com rolagem fica cortado |
| Não aparece ou muda | Sombras e desfoques não aparecem. Raios diferentes em cada canto viram um raio só, gradientes angulares viram lineares, e uma imagem que se repete no fundo aparece uma vez só |

Uma ligação que não funciona no arquivo continua ocupando a sua área, sem ação. Uma tela que só abre por intervalo, condição ou outro recurso que não funciona no arquivo fica de fora do fluxo, e a lista mostra o nome dela.

- **Fontes:** o arquivo não leva as fontes. Os textos usam as do computador que abrir o arquivo. Se faltar uma, o navegador usa outra, e a largura do texto pode mudar.
- **Tamanho das telas:** uma tela mais larga que a janela diminui até caber, e uma mais alta rola. Se a página do `.fig` tem um dispositivo salvo, o arquivo mostra as telas na área dele, em paisagem quando ele foi salvo com rotação, sem recalcular o Auto Layout. O diálogo informa qual é o dispositivo.
- **Fundo:** a cor de fundo da apresentação salva na página aparece em volta das telas. Sem ela, o fundo é claro.
- **Limites:** 16.384 px por lado e 16 megapixels por tela, 16 megapixels por imagem, 64 megapixels e 64 MiB na soma das imagens e 64 MiB no arquivo. Acima disso, o Braid avisa e não salva. Ele também não salva quando uma imagem não pode ser lida, e indica a camada.

Antes de enviar o arquivo para alguém de fora do projeto, considere o que ele contém:

- **Nomes:** o do fluxo ou da página, que é o título, os das telas exportadas, os das camadas com clique, mesmo quando a ligação não funciona no arquivo, e os das fontes. O nome do documento, os das outras camadas e os das telas que ficam de fora não entram.
- **Textos:** todos os das camadas visíveis, inclusive os que estão cobertos por outra camada ou cortados pelo frame. As camadas ocultas e as que têm opacidade 0 não entram.
- **Imagens:** os arquivos originais das que as telas desenham, sem alteração. As partes cortadas e os metadados, como o local de uma foto, vão junto. Também vão as imagens que a tela corta por inteiro, as que outra camada cobre e a de uma máscara sem nada acima dela. As que nenhuma camada mostra, como a de um preenchimento com opacidade 0, não entram.
- **Endereços:** os das ações **Abrir link** não entram.

## Copiar e colar entre o Figma e o Braid no macOS

No Figma, selecione um frame ou uma camada e pressione **⌘C**. No Braid, clique no Canvas e pressione **⌘V** (usando o formato `<!--(figma)...(/figma)-->`), ou use **Colar do Figma** para escolher o nome da seleção. O Braid cria um documento separado. Se estiver editando um texto, pressione **Esc** antes de copiar a camada.

Para enviar de volta, selecione a camada no Canvas do Braid e use **⌘C** ou **Copiar p/ Figma**. Cole com **⌘V** no canvas do Figma. Para conferir o resultado, expanda o frame em **Layers** e selecione um texto para editar.

Para levar vários frames juntos, limpe o filtro de camadas e abra a página em **Layers** e clique em **Copiar** ao lado de **Camadas de …**. O número indica quantos itens de nível superior serão copiados. Cole uma vez no Figma para manter a distância e o alinhamento entre os frames.

### Colar usando apenas o arquivo de origem

1. Salve uma cópia local do projeto no Figma. No Braid, abra **Colar do Figma**, clique em **Usar somente um .fig** e escolha a cópia.
2. Cole na janela de importação ou feche a janela e use **⌘V** no Canvas. A faixa superior mostra qual arquivo está ativo. Esse modo usa o conteúdo da seleção e procura as imagens ausentes exclusivamente no arquivo indicado, sem recorrer ao cache, a arquivos avulsos ou a outros documentos abertos.
3. Se faltarem imagens no arquivo escolhido, a importação é interrompida antes de criar o documento. Troque a origem e repita a colagem. Salve o documento importado para incorporar as imagens ao novo `.fig`.

A escolha vale para as próximas colagens nesta sessão até clicar em **Voltar ao automático**, trocar de projeto ou reiniciar o Braid. A abertura normal de arquivos continua com a busca automática.

### Busca automática

A integração com o Figma usa os dados da seleção e os arquivos `.fig` locais. O Braid não consulta a API do Figma, não requer token e não lê nem grava cache de imagens. Quando a origem exclusiva está desativada, a busca automática lê diretamente os arquivos `.fig` abertos e confere cada imagem pelo conteúdo. Uma seleção anterior, uma alteração em memória ou um PNG avulso na mesma pasta não servem de fonte.

Ao abrir um `.fig`, o aviso aparece só na página que usa uma imagem que o arquivo não tem. **Mostrar camadas** leva a cada uma, para você escolher outra imagem em **Design**, e o **x** dispensa o aviso naquele arquivo.

Se o aviso de imagens ausentes continuar em uma colagem, salve uma cópia local no Figma e clique em **Usar .fig de origem** no Braid. Escolha o `.fig` que contém as imagens. O Braid pode ler as imagens de variantes sem abrir outro documento nem alterar o original. Salve o documento recuperado para incorporar as imagens ao `.fig`. Uma referência sozinha não contém os pixels da imagem.

### Imagens, máscaras, instâncias e fontes

Para substituir um preenchimento, selecione a camada no painel **Design** e use **Usar imagem** ou **Trocar imagem**. Escolha **Preencher** para cobrir a área ou **Ajustar** para mostrar a imagem inteira. As alterações aceitam desfazer e refazer.

Máscaras do Figma recortam as camadas acima delas no Canvas, na reprodução de protótipos e na exportação. O recorte segue o tipo da máscara definido no Figma. **Alpha** usa a transparência. **Vector**, o contorno, mostra tudo o que está dentro dos preenchimentos e traços visíveis, mesmo que sejam translúcidos. A opacidade da camada continua valendo. **Luminance** usa o brilho: o branco mostra e o preto esconde. O tipo é mantido ao salvar e ao duplicar a camada. A exportação pela [CLI](cli-e-mcp.md) ainda não aplica máscaras.

Se o arquivo usa fontes que o computador não tem, a barra do **Canvas** mostra quantas são. Clique no aviso para ver cada fonte, quantos textos ela afeta e um dos textos no Canvas. O aviso mostra a família que o Canvas usa no lugar, sem mudar o arquivo. Veja [Fontes locais e quebras de linha](fontes-locais.md). O agente recebe a mesma lista na IR e pode sugerir pacotes de fontes abertas para o app, mas só instala com a sua autorização.

Ao copiar uma instância com seu componente disponível no Braid, ele acompanha a seleção no canvas interno do Figma, com o conjunto de variantes, se houver. O mesmo vale para as instâncias que estão dentro dela e para os componentes que elas usam, com imagens, vetores, máscaras e restrições. Os componentes podem estar em outro arquivo aberto. Use os seletores de variante no painel **Design**. O conjunto também volta com a instância para o Braid. Isso mantém as opções locais sem publicar uma biblioteca na conta do Figma. O Figma pode oferecer **Restore Component** para colocar o mestre no canvas. Quando o componente está ausente ou a estrutura dos filhos diverge do mestre, o Braid conserva as camadas como frames editáveis com a referência de origem. Se você usar **Create component** no Figma, o novo componente mestre tem prioridade sobre a referência anterior.

As camadas de uma instância lida do `.fig` seguem o componente. Aparência, textos e visibilidade podem mudar em cada instância e são gravados como alterações dela. Excluir uma dessas camadas a oculta. Para adicionar, agrupar, duplicar ou mover camadas para dentro ou para fora dela, use **Desvincular instância** no painel **Design**. A posição e a rotação de uma camada interna são preservadas no Braid, mas o Figma pode recalculá-las a partir do componente.

Camadas duplicadas ou desvinculadas podem perder detalhes que o Braid ainda não representa, como traço pontilhado e alinhamento do traço. As camadas originais mantêm esses detalhes ao salvar. Um preenchimento de uma camada espelhada intacta também conserva o modo de mesclagem ao editar outra camada. Preenchimentos e bordas vinculados a um estilo de cor compartilhado mostram a cor do estilo no Canvas e se desvinculam dele de forma independente quando editados. Mover ou redimensionar um frame preserva a referência ao estilo de fundo legado, mesmo se o arquivo não contiver a definição do estilo.

O Braid mantém os textos editáveis e reaproveita os glifos originais quando o texto e suas métricas são preservados. Quando precisa recalculá-los, procura a família instalada, depois uma equivalente local e por fim a Inter incluída no aplicativo sob a [licença SIL Open Font License](../src-tauri/fonts/Inter-LICENSE.txt). Uma fonte substituída pode mudar a largura das palavras. O recálculo ainda pode deixar de reproduzir o alinhamento vertical, a transformação em maiúsculas ou minúsculas e a decoração do texto original.

## Design Systems, Code Connect e Componentes

### Multi-Design System em 3 camadas

O gerenciador (`src-tauri/src/design_systems/`) separa:

1. **Design System (Marca/Visual)**
2. **Arquitetura/Spec:** `proprietary-ds`, `shadcn-registry`, `npm-package`, `local-custom`
3. **Primitivos Headless:** `proprietary`, `radix-ui`, `base-ui`, `react-aria`, `native`

**shadcn/ui** aparece uma única vez. Abra **Criar / Gerenciar Design Systems → shadcn/ui → Bibliotecas detectadas** para ver Radix UI, Base UI e React Aria quando presentes. A lista mostra quantos arquivos importam ou reexportam cada biblioteca, quais pacotes estão declarados no `package.json` da raiz e qual base está configurada no `components.json`. Uma dependência declarada pode ainda não ter sido usada no código.

O Braid detecta as bibliotecas ao abrir o repositório e acompanha alterações externas enquanto ele estiver conectado, mesmo com a prévia fechada. Ao salvar, renomear ou excluir arquivos de código, `package.json` ou `components.json`, o catálogo local e a configuração dos registries se atualizam automaticamente. A consulta aos itens remotos depende de **Atualizar registries**. Salvamentos em sequência são agrupados. A atualização preserva o perfil ativo, os rascunhos e o Canvas. Se o sistema não permitir o monitoramento, o Braid verifica os arquivos a cada 15 segundos.

O Braid analisa imports e reexportações estáticas em até 250 arquivos TSX e mais 250 arquivos TS, JS ou JSX, com até 1 MiB por arquivo e até oito níveis de diretórios. Um componente que usa outra biblioteca por meio de um intermediário pode não ter uma importação direta.

Ao abrir um projeto sem perfil salvo, o Braid prioriza a base do `components.json`. Sem essa indicação, usa os imports e, na ausência deles, as dependências declaradas. Se houver várias bibliotecas, elas aparecem juntas. **Opções avançadas → Padrão de geração** permite alterar o perfil de geração. Cada perfil mantém seus próprios vínculos, tokens e componentes cadastrados. A troca preserva os arquivos React, os pacotes instalados e os registries do projeto.

Em **Registries do projeto**, confira as origens disponíveis. Um projeto pode combinar componentes de várias bibliotecas. Para adicionar ou remover origens, abra **Tarefas → Componentes → Registries**. Ao importar um `registry.json` no gerenciador, o Braid lista as bibliotecas reconhecidas nas dependências dos componentes e mantém a base escolhida.

As duas bases começam com os mesmos componentes e tokens. Para compor componentes, use `asChild` no Radix e `render` no Base UI. Ao sincronizar um tema, o Braid preserva a base dos componentes locais e avisa se ela divergir do preset. O gerenciador permite criar ou clonar perfis, importar `registry.json` e detectar `components.json`. Ao importar kits comunitários `.fig` de shadcn/ui (como Sitsiilia, Pietro Schirano, Obra e shadcncraft), a auto-descoberta do Code Connect normaliza prefixos organizacionais, preserva vínculos manuais e sinaliza instâncias locais customizadas (`OC /` — Obra Custom) ou itens disponíveis no registry `@shadcn/<item>`.

Em um projeto criado pelo Braid, trocar para um perfil com componentes que o app não tem pede confirmação e informa quantos faltam. A troca não converte código nem instala pacotes. **Cancelar** mantém o perfil atual. Criar um perfil ou excluir o ativo também muda o perfil do projeto; nesses casos o gerenciador informa quantos componentes faltam, sem perguntar.

### Componentes do shadcn/ui

Ative um perfil **shadcn/ui** ou outro de arquitetura `shadcn-registry` e abra **Tarefas → Componentes → Registries**. À esquerda ficam os registries do projeto: o oficial `@shadcn` e os que estão no `components.json` da raiz. Abrir a tela não consulta a rede. Em monorepos, selecione a pasta da aplicação.

Se faltar o `components.json`, **Inicializar** executa `shadcn init` com a base do perfil. O comando instala pacotes e reescreve a folha de estilo principal, por isso salve seu trabalho no Git antes. **Pedir análise ao agente** prepara um pedido de plano, sem mudar nada.

#### Escolher os registries

1. Clique em **Adicionar registry**. A lista vem do [diretório do shadcn](https://ui.shadcn.com/docs/directory), com uma seleção inicial do Braid no topo e os demais em ordem alfabética. Filtre por nome ou descrição. **Ver itens** mostra o conteúdo antes de escolher.
2. **Usar no projeto** grava a origem em `components.json`, sem instalar nada. O agente e a CLI passam a usar a mesma lista. Ao voltar a **No projeto**, a biblioteca consulta automaticamente o novo registry e começa a gerar as prévias disponíveis. Isso também vale para um endereço cadastrado manualmente.
3. Para uma origem fora do diretório, abra **Cadastrar outro endereço** e informe por exemplo `@equipe` e `https://exemplo.com/r/{name}.json` (ou `http://localhost:3000/r/{name}.json`, para testar um registry local; `{style}` é opcional). O Braid preserva os campos existentes, regrava o JSON com recuo de dois espaços e não substitui nomes existentes. O cadastro não testa o endereço. Para autenticação ou parâmetros, siga a [configuração avançada de namespaces](https://ui.shadcn.com/docs/registry/namespace) no próprio projeto e mantenha credenciais fora do arquivo versionado.
4. **Remover** tira o registry do projeto e mantém os componentes já instalados. Origens com autenticação, parâmetros ou variáveis de ambiente só podem ser removidas no próprio arquivo.

#### Ver e instalar componentes

1. Selecione um registry ou **Todos**, escreva por exemplo `login` e clique em **Buscar**. Deixe o campo vazio para listar tudo e use o tipo para filtrar. A lista mostra 50 itens por vez; **Carregar mais** traz os seguintes. Em **Todos**, um registry que falha é citado sem impedir os demais. Temas, estilos, fontes e exemplos não aparecem.
2. Clique em um item para ver o código, os pacotes, os outros itens que ele usa, a base e os arquivos que ele criaria ou encontraria no projeto. O código aparece como texto. Para experimentar itens compatíveis, abra [No projeto](#consultar-e-experimentar-itens-disponíveis). A tela avisa quando a base do item é diferente da do projeto. Quando o registry traz instruções, elas também aparecem.
3. Clique em **Revisar instalação**, ou marque vários itens e use **Revisar seleção**. O Braid simula o comando e mostra os arquivos, os pacotes e as mudanças de CSS. Os arquivos que já existem são mantidos, a menos que você marque **Substituir os arquivos que já existem**. Registries diferentes usam os mesmos nomes, como `ui/button.tsx`: substituir muda o componente em todo o app, e manter pode deixar o item com um visual diferente do esperado. Se o projeto ou o registry mudar depois da revisão, é preciso revisar de novo.
4. Clique em **Instalar no projeto**. Se a instalação de dependências do projeto ainda não foi aprovada, a tela avisa que os pacotes executam código e o botão muda para **Confiar e instalar** (ou **Confiar e inicializar**). Essa confirmação vale só para a ação: **Rodar projeto** continua pedindo a dele. Ao terminar, o Braid confere se todos os arquivos e pacotes previstos existem e atualiza o catálogo. O código vem de terceiros: confira a origem antes de instalar.
5. Alguns registries, como o Cupertino UI, trazem uma folha de estilo própria, que a CLI cria mas não importa. A tela mostra o `@import` a acrescentar e em qual arquivo. Sem ele, os componentes ficam sem os estilos do registry; com ele, as cores e as fontes de todo o app podem mudar. O aviso volta nas revisões e instalações seguintes até a folha principal importar o arquivo.
6. Vincule os componentes instalados em **Designer → Vínculos**. **Pedir ao agente** cria um rascunho no chat, sem anexar a seleção do Canvas.

Essas ações usam `shadcn@4.24.1`, baixado pelo npx, e exigem Node.js e rede. Você pode navegar pelo catálogo enquanto o agente trabalha, mas não alterar os registries, instalar nem inicializar. A versão da CLI é fixa, mas o conteúdo dos registries pode mudar com o tempo. Nos projetos shadcn/ui criados pelo Braid, `npm run shadcn -- <comando>` usa a mesma versão no terminal e no agente.

**Registry deste projeto** serve para publicar os seus componentes, como explica o [guia do shadcn](https://ui.shadcn.com/docs/registry/getting-started). Com um `registry.json` na raiz, a tela mostra os itens, incluindo os de `include`, e os problemas encontrados. **Gerar arquivos** executa `shadcn build` e grava em `public/r`. A publicação do app fica por sua conta. Sem o arquivo, **Preparar registry com o agente** cria um rascunho no chat.

### Plugins de cada Design System

**Tarefas → Componentes** reúne **No projeto** (os [componentes React](#componentes-react-do-projeto)), **Registries** (só nos perfis shadcn), **Composições** e **Plugins**, nessa ordem. Com um pedido de permissão pendente em Tarefas, entrar em **Componentes** leva ao **App**, onde o chat está. Em **Plugins**, você decide o que o agente de Tarefas recebe. Cada Design System tem um padrão:

| Design System | Plugin | Itens |
| --- | --- | --- |
| shadcn/ui e perfis `shadcn-registry` | `shadcn` | Skill e MCP `shadcn` |
| Demais perfis | nenhum | nenhum |

Os projetos criados pelo Braid já seguem o padrão. Nos demais, a pessoa [conecta o projeto](#conectar-o-projeto-ao-padrão) uma vez.

#### O que o agente recebe e quem decide

- **Só o que você aprovou neste computador.** O repositório apenas cita nomes. Uma escolha da equipe que chega pelo Git espera a sua revisão.
- **Nada da sua configuração pessoal vai para o Claude Code e o Codex.** Skills, MCPs, hooks, instruções e memória ficam fora. O que o repositório traz também, até você incluir.
- **Suas regras de permissão não valem no Claude Code, no Codex nem no Devin local.** Uma regra pessoal que nega acesso a um arquivo não o protege aqui. As do repositório só contam no Devin. Vale o [modo de permissão](code-e-agente.md#permissões-e-isolamento-dos-agentes-locais) escolhido no Braid.
- **No Devin local, o isolamento é parcial.** Algumas skills, regras e plugins seus e do repositório [ainda chegam](code-e-agente.md#o-que-ainda-chega-ao-devin).
- **Um agente Personalizado não é isolado.** Ele recebe daqui só os MCPs e continua usando a própria configuração.
- **O simulador e o Devin na nuvem ou em sandbox (ativado por argumento ou pelo ambiente)** não recebem os itens desta aba, exceto o **Braid**, quando está ligado.

Duas perguntas podem aparecer no chat ao conectar. O Codex pede para [entrar na conta](code-e-agente.md#entrar-no-codex), porque o Braid não usa o login do terminal. E, quando o repositório configura o Devin, o Braid [pergunta antes de abri-lo](code-e-agente.md#repositório-que-configura-o-devin), porque ele executaria MCPs e hooks sem pedir. Essa pergunta tem limites: leia-os antes de aceitar.

#### As três visões

- **Instalados** mostra os plugins, as skills e os MCPs avulsos e os itens **Encontrados no repositório**, que começam de fora. Ligue ou desligue um pacote inteiro ou cada item. O item **Braid** liga as ferramentas do próprio app. Só um MCP fica ligado por nome.
- **Explorar** oferece [plugins, skills e MCPs para instalar](#explorar-e-instalar).
- **O que o agente recebe** lista o que vai na próxima conexão e o que fica de fora, com o motivo.

**Adicionar**, em **Instalados**, inclui [o que não está em nenhuma fonte](#adicionar-à-mão). As verificações aprendidas continuam no chat, em **Skills**.

#### Conectar o projeto ao padrão

Em um projeto que você só abriu, a aba mostra **Ainda não conectado** e os itens que seriam ligados. Clique em **Usar o padrão do shadcn/ui**, ou do seu Design System, para começar. Isso é feito uma vez por perfil: ao trocar para outro, a aba pergunta de novo, e voltar a um já conectado não pede nada. A primeira conexão do agente pode baixar os pacotes dos MCPs.

Nos perfis shadcn, o chat de Tarefas mostra **Este projeto usa shadcn/ui** quando reconhece o `components.json` da pasta aberta ou, em um monorepo, do app escolhido em **Servidor local**. Se a equipe personalizou a seleção e o app não tem essa configuração, o aviso **Plugins escolhidos pela equipe** oferece a mesma conexão. **Conectar** liga os itens citados e já reconecta o agente. **Agora não** esconde o aviso neste projeto, e a opção continua na aba. Se o chat disser “AGENTS.md não incluído” ou contar itens do repositório não incluídos, clique na linha para revisá-los. O que já vem dentro de outro arquivo incluído não entra nessa conta.

- **Segue o padrão:** o projeto usa os itens do padrão do Design System.
- **Personalizado neste projeto:** começa quando você muda um item do conjunto. Dali em diante, uma mudança no padrão só chega se você aceitar.
- **Ver padrão** abre o padrão do Design System ativo em **Configurações**.
- **Voltar ao padrão** lista o que será perdido antes de desfazer as escolhas, inclusive as [chaves](#informar-a-chave-de-um-mcp) informadas neste projeto, que saem do cofre do sistema. O que você incluiu do repositório continua.
- **Escolhas da equipe:** a aba oferece aprovar de uma vez o que o seu padrão já tem. O resto espera a sua revisão.

Ligar o item **Braid** ou incluir algo do repositório não personaliza o projeto.

#### Mudar o padrão de um Design System

Abra **Configurações → Design Systems**, com ou sem projeto aberto, e escolha o Design System. Com um projeto, a tela começa no que ele usa. Todos os perfis shadcn usam o padrão **shadcn/ui**. Com um projeto aberto, a lista inclui os outros perfis dele. Se dois tiverem o mesmo nome, o identificador do perfil aparece ao lado.

A tela tem as visões **Instalados** e **Explorar** e o botão **Adicionar**, iguais aos da aba **Plugins**. Cada mudança é salva na hora, vale para os projetos deste computador que seguem o padrão e chega ao agente na próxima conexão. Se você fechar **Configurações** antes de ver uma recusa, o aviso aparece na tela principal. O botão do **Braid** é a exceção: ele só define como um projeto começa. Enquanto um agente trabalha, a tela só permite consultar.

Dois avisos podem aparecer:

- **O padrão mudou**, em **Plugins**, quando o projeto é personalizado. **Atualizar** desfaz as escolhas do projeto, e o aviso diz o que acontece com cada item: o que sai do projeto e o que fica ligado, desligado ou em outra versão. Isso inclui o que o padrão ganhou, como um hook. **Manter as minhas mudanças** deixa tudo como está, e o Braid só pergunta de novo se o padrão mudar outra vez.
- **O plugin mudou neste Braid**, em **Plugins** e em **Configurações**, quando o Braid instalado traz outro conteúdo para um plugin que o acompanha. Nada muda até você clicar em **Atualizar o padrão**. O que estava ligado continua ligado, e os itens novos entram desligados. Se você personalizou o projeto neste computador, ele só recebe o plugin novo ao voltar ao padrão. Uma escolha da equipe que você ainda não aceitou recebe o plugin do padrão atual quando você conecta o projeto.

#### Estados dos itens

| Estado | O que significa | Como sair |
| --- | --- | --- |
| **Não enviado** | O perfil ainda não foi conectado neste computador | Use **Usar o padrão do…** |
| **Precisa de revisão** | Ninguém aprovou o item neste computador, ou o conteúdo mudou desde a sua escolha. O agente não o recebe | Ligue o item, confira o conteúdo e confirme. Para recusar, use **Manter desligado** ou desligue o item do repositório |
| **Precisa de chave** | Um MCP depende de uma variável que falta. O agente não recebe esse MCP. A chave do agente informada em **Configurações** não conta: o Braid nunca a entrega a um MCP | [Informe a chave](#informar-a-chave-de-um-mcp) na linha do MCP, em **Instalados**. Se ele não puder ter chave, a linha diz o motivo. Não a escreva no repositório |
| **Não pode ser incluído** | O Braid não consegue entregar esse item do repositório | Leia o motivo no próprio item e corrija o arquivo |

Hooks e itens em revisão sempre mostram o conteúdo antes de ligar. Se ele mudar enquanto a tela está aberta, o Braid recusa a aprovação e mostra o conteúdo atual. Um item que espera revisão continua assim quando você muda outro.

Se os arquivos aprovados de um pacote mudaram ou sumiram, o próprio pacote oferece as saídas possíveis, como **Revisar de novo**, **Revisar em Explorar**, **Remover** ou **Voltar ao padrão**.

#### Levar as mudanças ao agente

As mudanças valem na próxima conexão. Quando a sessão aberta ainda não tem o que você escolheu, uma barra conta as mudanças e oferece **Reconectar**. Isso inicia uma nova sessão: as mensagens continuam visíveis, e o agente recebe um [resumo delas](code-e-agente.md#continuar-uma-conversa). Com o agente desconectado, a barra oferece **Conectar agente**. Durante um pedido, a aba só permite consultar.

Salvar, trocar ou remover a chave de um MCP ligado também só vale na próxima conexão, e a barra avisa. Isso inclui uma chave mudada em **Configurações**, se o projeto aberto usa aquele padrão.

#### Explorar e instalar

Busque plugins, skills e MCPs por nome, autor ou função e filtre por fonte, **Plugins**, **Skills**, **MCPs** ou **No projeto**. Ao abrir a visão, o Braid consulta o GitHub e o npm e reaproveita essa leitura por uma hora, também em **Configurações**. **Atualizar online** consulta tudo de novo na hora, e ativar uma fonte consulta só ela. Desligar e religar uma fonte inicia uma nova leitura, mesmo que a anterior ainda esteja na fila. Se uma fonte não puder ser lida por inteiro, a tela diz o motivo, mantém o que já era conhecido e oferece **Tentar de novo**. Em **Verificar fonte** e **Atualizar online**, o aviso informa quantas skills da fonte não puderam ser lidas. A lista começa com 40 recursos, e **Mostrar mais** traz os seguintes. Os plugins que não são compatíveis ficam no fim, com o motivo e sem botão.

**Instalar** mostra a origem, a versão exata e os avisos. Em **Plugins**, exige um projeto já conectado ao padrão. Em **Configurações**, o item entra no padrão, sem precisar de projeto.

Em **Gerenciar fontes**, marque os catálogos que quer oferecer. A escolha vale para todos os projetos deste computador. Desativar uma fonte oculta o que ela oferece e preserva o que já está nos projetos. Você pode adicionar até oito fontes por computador, além das que vêm com o Braid. As fontes inativas também contam. Se já tiver oito ou mais, a lista continua disponível. Remova fontes até ficar com menos de oito para incluir outra. Clique em **Adicionar fonte** e cole a URL de um repositório público do GitHub ou digite `autor/repositório`. Use **Verificar fonte**, confira o autor e a lista de recursos e selecione **Confiar e adicionar**. O ícone de lixeira remove uma fonte sua. Consulte os [formatos aceitos para plugins, skills e MCPs](../src-tauri/marketplace/README.md#adicionar-uma-fonte).

#### Revisar um plugin

Se você sair durante o download e abrir outra revisão do mesmo plugin, vale a mais recente. Ao aprovar, o Braid confere de novo quem usa cada nome de MCP. Se outro item passou a usar um nome escolhido, revise de novo para decidir qual manter. Se as escolhas mudaram no disco e ainda não aparecem no Braid, reabra o projeto antes de revisar.

Se a conexão falhar ou o npm não responder como esperado, use **Tentar de novo** quando o serviço voltar. Se o pacote passar de 300 arquivos ou 4 MiB, feche a revisão. Para instalar, a fonte precisa oferecer uma versão dentro dos limites.

Ao clicar em **Instalar** em um plugin, o Braid baixa os arquivos e mostra o que ele traz. Nada é executado, e nada é instalado até você confirmar. Você pode cancelar durante o download. A revisão mostra, nesta ordem:

1. O repositório e o commit. Se o plugin tiver outro nome na fonte, os dois aparecem.
2. O que roda no seu computador: os **hooks**, que rodam sem passar pela aprovação do agente, e os MCPs locais, com o comando de cada um.
3. Os MCPs em outro servidor, as skills, os comandos e os subagentes. Listas longas mostram os primeiros e dizem quantos dos outros têm avisos.
4. O que cada agente recebe com os itens ligados e o que fica de fora.

Em **O que fica de fora**, confira os nomes dos campos que o Braid ignora nos grupos de hooks e nos comandos do manifesto. Os valores ficam ocultos.

Se o endereço de um MCP depender de variáveis, a revisão identifica os nomes usados no endereço e avisa quando o servidor pode mudar. Os valores padrão ficam ocultos. Confira o destino antes de ligar o MCP.

Desligue o que não quiser antes de confirmar. Um MCP que precisa de chave vem ligado, e o Braid leva você ao campo dela depois da instalação. Dois casos começam desligados: um MCP que o Braid não deixa ter chave, com o motivo ao lado, e um com o nome de outro já ligado, porque ligar um desliga o outro.

O Braid não confere o que os programas e scripts baixam ou executam. Veja [o que a revisão não garante](../src-tauri/marketplace/README.md#revisão-de-um-plugin).

#### Adicionar à mão

Use **Adicionar**, em **Instalados**, para o que não está em nenhuma fonte. O botão também está em **Configurações → Design Systems**, onde o item entra no padrão. Em **Plugins**, o projeto precisa já estar conectado ao padrão, exceto para incluir uma fonte.

| Opção | O que informar |
| --- | --- |
| **Plugin** ou **Skill** | Um repositório público do GitHub e, se for o caso, a pasta. O Braid usa o commit atual da branch principal e o deixa fixo |
| **MCP → Pacote do npm** | O pacote, com ou sem a versão exata, os argumentos e os nomes das variáveis. Sem a versão, o Braid usa a mais recente e a deixa fixa. O comando é sempre `npx --yes <pacote>@<versão>` com os seus argumentos |
| **MCP → Servidor remoto** | Um nome, o endereço e os nomes dos cabeçalhos que levam chave. O endereço começa com `https://` e não pode ter usuário, senha, `?` nem `#` |
| **Fonte** | Nada aqui: o Braid abre **Adicionar fonte**, em **Explorar** |

**Revisar** mostra a mesma [revisão de um plugin](#revisar-um-plugin), e nada é salvo antes de você confirmar. Se algo não for aceito, o erro aparece ao lado do campo, e o que você digitou continua ali.

O endereço de um servidor remoto também aparece na revisão e fica nos dados do app, fora do cofre. Se o serviço põe a chave no próprio endereço, prefira um cabeçalho.

O Braid não procura versões novas do que foi adicionado à mão. Para atualizar, adicione de novo o mesmo pacote, repositório ou servidor: a revisão abre como atualização e mostra o que muda.

#### Variáveis nos argumentos de um MCP

Em **MCP → Pacote do npm**, escreva um argumento por linha. Separe a opção e o valor em linhas diferentes. Se o servidor exigir uma chave por argumento, informe apenas o nome em **Variáveis** e use `${NOME}` em **Argumentos**, com as mesmas letras maiúsculas e minúsculas. O Braid recusa referências sem declaração ou com valor padrão. Informe a chave em **Instalados** depois de aprovar o MCP.

**Outros programas do computador podem ver o valor passado por argumento.** Se o servidor aceitar a variável diretamente, prefira essa opção. O Braid só preenche a referência ao preparar a conexão. A revisão e a lista ocultam os argumentos que usam referências. Argumentos comuns continuam visíveis. Nunca digite credenciais nesse campo, pois o Braid pode não reconhecer todas.

#### Informar a chave de um MCP

A chave é informada em um só lugar: a linha do MCP, em **Instalados**. Cada variável mostra **Informada** ou **Falta**. Com o MCP ligado e sem nada faltando, uma que já tem outro valor mostra **Opcional, já tem um valor**. Digite o valor e clique em **Salvar**. Depois, use **Trocar** ou **Remover**. Para o cabeçalho de um servidor remoto adicionado à mão, informe o valor inteiro, como `Bearer …`.

- **Onde fica:** no cofre do sistema deste computador, como o Acesso às Chaves no macOS. Ela não vai para o repositório, e o Braid não a mostra de novo. O sistema pode pedir a sua permissão.
- **Quem recebe:** só aquele MCP, a partir da próxima conexão. O agente a repassa ao iniciar o servidor.
- **MCP que vem do padrão:** a chave é informada em **Configurações → Design Systems** e vale para os projetos que usam aquele padrão. A linha tem um atalho para lá.
- **Quem não pode ter chave:** os MCPs que executam arquivos do projeto, os que não atendem às [regras para o repositório](code-e-agente.md#chaves-de-mcps-do-repositório) e os iniciados com `bunx`, `pnpx`, `bun`, `deno`, `npm`, `pnpm`, `yarn` ou `uv run`, porque um arquivo do projeto poderia trocar o programa que a recebe.
- **Escolha do ambiente de execução.** Se um pacote npm ou Python com versão exata é iniciado diretamente e sua única opção indica o ambiente de execução por um nome simples, essa escolha por si só não bloqueia a aprovação nem o uso de uma chave. O Braid continua conferindo o programa que inicia o MCP e o próprio pacote. Se houver um intermediário, texto de shell ou outros argumentos, a revisão considera o comando inteiro.
- **Quando ela sai do cofre:** ao clicar em **Remover**, ao remover o pacote e ao usar **Voltar ao padrão**, que apaga as chaves próprias do projeto. As do padrão continuam. Em uma atualização, a chave só continua se o MCP não tiver mudado.

Informe chaves só em projetos nos quais você confia. Mesmo com `npx`, um projeto pode ter um `node` próprio que executa o MCP e recebe a chave. Veja [o que a revisão não garante](../src-tauri/marketplace/README.md#revisão-de-um-plugin).

#### Atualizar um plugin

Em **Instalados**, um plugin com versão nova mostra **Revisar atualização**. A revisão começa por **O que muda**: itens novos, editados e removidos, outros arquivos e a troca de repositório. A versão aprovada continua em uso até você clicar em **Atualizar**, e o que estava desligado continua desligado. Se não for possível conferir se há uma versão nova, o plugin diz o motivo e oferece **Conferir de novo**.

Cada hook ou MCP editado mostra **Antes** e **Agora** ao lado da opção de ligar ou desligar o item. Compare o comando do hook ou o programa que inicia o MCP. Os argumentos do MCP, os endereços privados e os valores de variáveis ficam ocultos. Se o texto for igual, confira também os arquivos e avisos do item. Se os arquivos aprovados sumiram ou foram alterados, o Braid avisa que não consegue comparar as versões.

#### Onde ficam os dados

O que você aprova fica nos dados do app, neste computador. Os arquivos aprovados não são copiados para o repositório, que guarda só os nomes escolhidos.

Se um desses arquivos estiver danificado, a aba avisa. O agente conecta sem os itens afetados, e nada passa a valer sem a sua aprovação. Na próxima mudança, o Braid guarda o arquivo antigo com outro nome e recomeça. Se o arquivo danificado for o do padrão e não houver projeto aberto, o aviso explica que editar esse padrão faz o Braid recomeçar com tudo desligado. Veja [o que volta em cada caso](code-e-agente.md#dados-do-conjunto).

Os projetos novos não recebem mais cópias de skills no repositório. Se um projeto antigo ainda tiver a do shadcn em `.claude/skills`, o Claude Code aberto no terminal pode executar comandos da CLI do shadcn sem nova confirmação ao carregá-la.

As regras completas estão em [Plugins do agente](code-e-agente.md#plugins-do-agente).

#### Importar um registry à mão

A importação manual em **Design Systems** usa um índice `registry.json`, um arquivo ou JSON colado. Caminhos relativos partem do repositório. O índice padrão usa o estilo New York v4. **Aplicar configuração** aproveita os aliases e a base identificada, sem trocar o índice por um modelo de URL. A importação acrescenta sugestões ao perfil e contabiliza somente novos exports. Itens `registry:ui` e `registry:component` podem entrar como sugestões. Blocos, temas e exemplos continuam disponíveis para consulta pelo agente. O índice não comprova que um componente esteja instalado nem define suas props.

### Conectar uma biblioteca React ao projeto

1. Abra o repositório da aplicação. Em **Design Systems → Gerenciar → Novo Design System**, escolha **Começar do zero**. Use **Pacote npm** para uma dependência instalada ou **Biblioteca local** para componentes do próprio projeto. Informe o prefixo usado nos imports, a estilização e os primitivos reais. Clique em **Criar e ativar**.
2. O perfil começa sem componentes e sem vínculos. Para uma biblioteca instalada, cadastre o nome do componente, o caminho de importação exato e o tipo de exportação. Para `import { Button } from "@studio/ui"`, use `Button`, `@studio/ui` e **Exportação nomeada**. Para `import Button from "@studio/ui/Button"`, use o subcaminho e **Exportação padrão**. As variantes são opcionais. Cadastrar o componente não instala nem executa a biblioteca.
3. Em **Designer → Vínculos**, escolha a instância do Figma e o export correspondente. Os componentes TSX detectados no repositório ficam disponíveis diretamente. O scanner reconhece entradas públicas de `package.json` que apontam diretamente ao arquivo TSX. Para reexportações ou caminhos definidos no build, confira o módulo manualmente. Configure propriedades, slots e instruções de uso e salve o vínculo.
4. Em **Designer**, selecione o frame e confira a cobertura. A contagem indica quais instâncias têm vínculo. Valide o uso do pacote com o build TypeScript, os componentes renderizados e a inspeção da página no Chrome.

Os perfis ficam em `.braid/design-systems.json`. Esse arquivo tem prioridade sobre a exportação legada `braid.connect.json`, que não identifica o perfil. Se um projeto usava um perfil que não existe mais (Acme, Material Design 3, Cupertino UI ou Banco Laranja), ele abre com shadcn/ui até você escolher outro perfil. Os perfis personalizados e arquivos `.fig` são preservados. No primeiro salvamento da configuração migrada, o app guarda o JSON anterior em `.braid/design-systems-backup-<id>.json`.

Se esse arquivo mudar enquanto o projeto está aberto, por um `git pull` ou por outra cópia do Braid, o app não salva por cima. Ele avisa que os perfis mudaram no disco. Para ler a versão nova, clique em **Trocar repositório de código**, na barra superior, e escolha a mesma pasta. Com uma tarefa aberta, volte para a **Conversa livre** e abra a tarefa de novo. Depois, refaça a mudança.

### Comparar o Figma com o React em Code Connect

1. Em **Designer → Vínculos**, escolha o vínculo e confira o componente TSX do repositório, o import e as props. Clique em **Iniciar prévia real** e, se confiar no projeto, confirme a execução local. A comparação e **Tarefas → Componentes → No projeto** usam o mesmo servidor Vite, separado da aba do app em **Tarefas → App**.
2. O Braid abre o app com seu tema e seus estilos. Navegue até a página ou abra o modal em que o componente aparece. **Auto** procura uma instância visível do mesmo export com as props visuais mapeadas (`variant`, `size`, `tone`, `color`, `disabled` e `severity`). Para conferir uma ocorrência específica, use o seletor de instância. **Na página** mostra o contexto e **Focar** enquadra o componente.
3. Compare lado a lado ou use **Sobreposição**. Em **Cores da instância React**, confira os valores sRGB de **Fundo**, **Texto** e **Borda**. Abra **Tipografia**, **Espaçamentos** e **Raio dos cantos** para ver as medidas do Figma e do React. Os grupos com diferenças abrem automaticamente. O painel acompanha mudanças de tema e de CSS. Se as props visuais divergirem, revise a instância ou o vínculo antes de comparar.
4. Ao lado de cada diferença, confira a sugestão de **Token do DS**. O Braid verifica quais variáveis CSS do projeto têm o valor do Figma no tema atual da instância. Para as medidas, a finalidade também precisa coincidir. Um raio de 12 px, por exemplo, requer um token de raio. Dá preferência ao vínculo do perfil e, se houver uma única opção, já a seleciona. Se várias variáveis forem equivalentes e não houver vínculo, escolha a que representa a intenção do design.
5. Confira o arquivo, a linha e o valor antes e depois da troca. Clique em **Aplicar no código** para uma troca individual ou em **Revisar lote** para escolher várias correções no TSX. Todas as instâncias que usam essa declaração podem mudar. A definição global da variável e os vínculos do perfil permanecem intactos.
6. Aguarde a atualização do Vite. A mensagem **Cor conferida no React** ou **Medida conferida no React** aparece quando a nova medição coincide com o Figma. Confira as diferenças restantes. Aumentar o tamanho da fonte também pode corrigir uma altura de linha proporcional. Se o resultado não for o desejado, clique em **Desfazer**. Para um lote, use **Desfazer tudo**. A ação reverte a última operação feita nesta tela enquanto o arquivo continuar como foi salvo. Se o arquivo ou os tokens mudarem antes da aplicação, use **Reler sugestões** e confira a nova proposta.
7. Em **Fundo no Figma**, escolha um token do código e confira o arquivo e o modo. Mesmo quando o token coincide com o Figma, uma regra CSS ou outra variante pode mudar a cor aplicada. **Vincular cor** salva o mapeamento no perfil. Para uma cor sem variável, use **Criar referência e vincular**. **Ver em Tokens** abre a lista filtrada. Ao voltar para Code Connect, você mantém o rascunho, a rota da prévia e a instância selecionada.
8. Se a origem do estilo for incerta ou faltar um token compatível, use **Pedir ajuste ao agente**. Revise o pedido no chat de **Tarefas** antes de enviar.

#### Analisar todos os vínculos

1. Em **Designer → Vínculos**, abra a prévia real na página que deseja conferir. Clique em **Analisar todos** na barra lateral. O relatório considera todos os vínculos salvos do perfil ativo, inclusive os ocultos pela busca. Salve um rascunho antes de incluí-lo.
2. Use **Divergentes** para comparar cores, tipografia, espaçamentos e raios. Pesquise pelo nome no Figma, componente React ou arquivo. O selo **Na página** indica uma ocorrência visível do export correto com as props visuais mapeadas. Para o vínculo da seleção atual do Canvas, o relatório considera a instância selecionada. Os demais usam uma referência dos documentos abertos.
3. **Isolado via Vite** indica uma montagem temporária por ausência de uma ocorrência visível ou por escolha em **Contexto**. O Braid monta o export real em uma prévia temporária com os estilos do projeto, o tema CSS ativo e as props mapeadas no vínculo. A prioridade é valor fixo, override do Figma, variante e valor padrão do vínculo. São aceitos textos, inclusive `children`, números e booleanos. Fechar o relatório durante a análise cancela as montagens pendentes.
   - O código do componente pode executar efeitos ao montar. A prévia isolada tem DOM próprio. Para reproduzir o tema React, a rota e o estado da aplicação, [configure os providers](#configurar-providers-e-contexto).
   - **Sem diferenças** indica que os valores comparados coincidem. **Incompletos** reúne vínculos sem divergência confirmada que têm medições pendentes. Confira as props obrigatórias, o arquivo e a camada do Figma. Falhas de montagem ficam fora das sugestões de correção.
4. Clique em **Revisar lote completo**. Os filtros afetam a listagem. A revisão apresenta todas as trocas disponíveis, agrupadas por arquivo. Desmarque o que deseja manter e escolha um token nos casos com várias opções. Se dois vínculos compartilham uma declaração, uma troca compatível aparece uma única vez. Alvos conflitantes ficam fora do lote, inclusive quando outra variante já coincide com o Figma.
5. Ao confirmar, o Braid mede novamente, confere as revisões do TSX e valida o lote antes da primeira escrita. Se a proposta mudou, revise o relatório atualizado. Cada arquivo é substituído uma vez, mesmo com vários componentes. Se uma escrita falhar, o app tenta restaurar os anteriores sem sobrescrever alterações externas.
6. Confira a contagem de correções confirmadas no React após a atualização do Vite. **Analisar novamente** atualiza o relatório. **Desfazer tudo** restaura o último lote inteiro apenas se todos os arquivos continuarem como foram gravados. O histórico de reversão é compartilhado com os ajustes individuais.

#### Configurar providers e contexto

Em **Designer → Vínculos → Contexto das prévias** ou no botão **Contexto** do relatório, escolha **Adicionar provider**. Selecione um export TSX do repositório que receba `children`. Adicione quantos forem necessários, do mais externo ao mais interno. Use a seta para alterar a ordem. Por exemplo, se o provider da loja lê o tema, coloque o provider de tema acima dele.

Uma montagem isolada não inclui os providers de `src/main.tsx`. Se um componente depender de um, crie um componente TSX que receba `children` e os envolva com ele, e escolha esse componente em **Contexto**. O app aberto na prévia real sempre usa os providers.

As props opcionais de cada provider recebem um objeto JSON. Use o contrato que o componente do projeto já aceita. Um exemplo para um componente que prepara tema, rota e carrinho é `{"theme":"dark","initialEntries":["/ofertas"],"initialState":{"cart":[]}}`. Esses nomes dependem do projeto. O Braid fornece `children` automaticamente. Funções, instâncias de stores e objetos de bibliotecas devem ser criados pelo TSX.

Se a aplicação só configura os providers no arquivo de entrada, extraia um componente exportado que envolva os filhos. Em um projeto que já usa React Router e Redux, um exemplo de adaptação seria o seguinte. Ajuste os imports e a fábrica da store ao projeto.

```tsx
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { Provider } from "react-redux";
import { ThemeProvider } from "./theme";
import { createAppStore, type InitialState } from "./store";

type PreviewProps = {
  children: ReactNode;
  theme: string;
  initialEntries: string[];
  initialState: InitialState;
};

export function PreviewProviders({ children, theme, initialEntries, initialState }: PreviewProps) {
  const [store] = useState(() => createAppStore(initialState));
  return (
    <ThemeProvider theme={theme}>
      <MemoryRouter initialEntries={initialEntries}>
        <Provider store={store}>{children}</Provider>
      </MemoryRouter>
    </ThemeProvider>
  );
}
```

Use uma rota em memória e uma nova store por montagem. O Braid não importa a sessão aberta na página. O componente e os providers podem executar efeitos e acessar recursos da mesma origem. Use dados de exemplo, sem informações pessoais ou credenciais. A configuração fica no dispositivo por repositório e perfil, fora do `braid.connect.json`.

- **Salvar e analisar** valida as props e refaz as medições. **Cancelar** descarta as mudanças. Para remover a configuração, clique em **Restaurar padrão** e salve.
- **Isolar todos os vínculos** aplica o mesmo contexto até aos componentes visíveis na página. Use essa opção para conferir uma variante em outra rota ou tema.
- Se um export desaparecer, um provider falhar ou o componente não aparecer em cinco segundos, confira a ordem, as props, a renderização de `children` e os dados iniciais. As demais medições continuam disponíveis.

#### Interpretar as medidas do relatório

- **Divergentes** indica diferenças medidas. Quando o relatório identifica uma declaração única e um token compatível, a correção pode entrar na revisão do lote. Sem uma troca segura, o relatório explica se faltou um token ou uma declaração direta, se há mais de uma origem ou se uma mudança afetaria outras medidas.
- **A conferir** separa valores que exigem contexto. Um botão com `padding-top: 0` pode ter o recuo previsto no Figma por causa da altura e da centralização em flex. O relatório compara o recuo visual com tolerância de meio pixel. Também destaca valores tipográficos iguais aos do pai sem declaração direta confirmada. Essas medidas continuam visíveis e ficam fora da soma de diferenças e do lote automático.
- Se houver várias instâncias visíveis, o relatório prioriza as que correspondem às props mapeadas. Quando as candidatas restantes têm estilos diferentes, o vínculo fica incompleto. Revise suas props ou isole todos os vínculos antes de aplicar alterações nesse export.
- **Rever vínculo** abre o mapeamento para ajustar a referência e as props. **Abrir TSX** leva ao arquivo em **Tarefas → Arquivos**. Salve eventuais rascunhos antes de sair. Depois de ajustar, use **Analisar novamente**.

#### Revisar e aplicar um lote em um componente

1. Escolha os tokens nas linhas da comparação. **Revisar lote** aparece quando há pelo menos uma correção disponível para o componente selecionado. A janela inclui as correções dos grupos recolhidos. Diferenças sem uma origem segura no TSX ou sem um token definido ficam fora do lote.
2. Compare o valor medido no React com o alvo do Figma e confira o arquivo, a linha e a substituição prevista. Uma declaração que controla vários lados aparece uma única vez. Desmarque as trocas que quiser deixar para depois. **Cancelar** ou `Esc` fecha a janela sem gravar nada.
3. Se o tamanho da fonte mudar, alguns tokens em `em` e alturas de linha proporcionais podem mudar de valor. Quando surgir o aviso, desmarque essas medidas e confira-as novamente depois de ajustar a fonte. Se a prévia mudar durante a revisão, reabra a janela.
4. Confirme a quantidade no botão **Aplicar**. O Braid valida as trocas e grava o TSX uma única vez. Se o arquivo ou os tokens mudarem, ou se houver conflito, nenhuma troca é salva.
5. Aguarde o Vite e confira quantas correções coincidem com o Figma na mesma instância. **Desfazer tudo** restaura o arquivo anterior ao lote. A próxima aplicação substitui essa opção. Uma edição externa do arquivo impede a reversão para preservar o trabalho novo.

**Como interpretar as medidas**

- **Tipografia** compara a primeira família declarada no CSS, o tamanho, o peso, a altura de linha e o espaço entre letras do texto visível. A família declarada não confirma que o navegador carregou a fonte. Se só o peso variar entre os textos, as demais propriedades ainda podem ser comparadas.
- **Espaçamentos** compara os quatro lados do `padding` com o Auto Layout. Com pelo menos dois itens visíveis no fluxo e sem distribuição automática entre eles, compara também a distância no eixo principal com o `gap` de flex ou grid. O painel não infere margens.
- **Raio dos cantos** compara cada canto e agrupa valores iguais que podem ser ajustados juntos. Se um único `borderRadius` ou `padding` afetar lados que precisam de valores diferentes, a troca fica bloqueada.
- O painel converte medidas compatíveis para pixels. **Sem comparação** indica que falta um valor confiável, como em textos com tamanhos mistos, altura de linha automática ou raio em porcentagem.

O ajuste direto requer uma única declaração identificável na raiz HTML retornada pelo componente TSX. O Braid reconhece valores literais de `style`, inclusive em um ternário simples, e classes Tailwind estáticas compatíveis em `className`, como `px-4`, `text-sm` e `rounded-lg`. Em `padding: "8px 10px"`, por exemplo, é possível trocar apenas os 10 px horizontais por `var(--space-md)` preservando os 8 px verticais. Estilos em arquivos CSS separados, expressões calculadas e classes geradas dinamicamente exigem revisão manual ou assistida.

A medição usa os estilos calculados de uma única raiz visível. A comparação de cores requer cores sólidas opacas. Gradientes, transparência, texto multicolorido e bordas de várias cores exigem revisão visual. Sem um projeto React com Vite, ou com um componente disponível apenas no perfil, ainda é possível revisar o vínculo e os tokens. A medição fica indisponível até o componente real estar montado.

### Componentes React do projeto

Abra **Tarefas → Componentes → No projeto** mesmo sem um arquivo `.fig`. A galeria reúne os componentes do repositório e os itens disponíveis no último índice dos registries. Abrir a biblioteca, buscar e filtrar usam os dados locais. Os filtros combinam estado e origem.

| Estado | O que aparece |
| --- | --- |
| **Instalado** | Export TSX do projeto com origem identificada. A prévia usa o arquivo em disco, inclusive suas personalizações. |
| **Local** | Export TSX do projeto sem origem de registry comprovada. Um nome ou caminho parecido não basta para atribuir autoria. |
| **Disponível** | Item consultado em uma origem que ainda não foi associado a um componente do projeto. Pode haver conflito com um arquivo local. |

#### Encontrar e ajustar a galeria

Busque por nome, parte, importação ou origem. Por exemplo, `AvatarFallback` encontra **Avatar**. Abra o cartão e veja **Partes**. **Voltar à galeria** recupera os filtros, a rolagem e, se o cartão ainda aparecer, o foco. **Limpar filtros** remove todas as restrições da busca.

A leitura estática procura componentes reutilizáveis exportados em `.tsx`. Considera pastas e aliases de componentes, entradas públicas e uso compartilhado. Páginas e providers ficam fora da galeria. O uso de `<section>` é compatível com componentes reutilizáveis. Seções de tela sem evidência de uso compartilhado ficam em **Gerenciar**. Um pacote apenas em `node_modules` ou um cadastro apenas no perfil não cria componente na galeria. **Indexação parcial** indica que o Braid não conseguiu conferir todo o projeto.

Em **Gerenciar**, busque o arquivo ou o export. Use **Incluir** para mostrar um componente que a detecção deixou de fora, **Ocultar** para tirá-lo da galeria e **Automático** para voltar à detecção. As escolhas ficam neste computador por repositório e perfil. A identificação usa arquivo, nome e tipo de exportação. Ocultar preserva o código e os vínculos. Se o export mudar de nome ou arquivo, confira a nova entrada em **Gerenciar**.

#### Experimentar o código do projeto

1. Abra um cartão **Local** ou **Instalado**. Para renderizar o React, use **Iniciar prévia**. Se solicitado, confira o projeto e só use **Confiar e iniciar** se confiar no código e nas dependências.
2. Em **Propriedades**, ajuste os valores simples. Em **Avatar** com **AvatarFallback**, por exemplo, troque **Iniciais** e **Tamanho**. Um **Avatar** independente mostra as propriedades do próprio export. A prévia interativa e **Ver JSX** usam os mesmos valores, inclusive os filhos do exemplo. **Copiar JSX** usa a entrada pública do pacote ou o alias configurado para a pasta do componente, quando disponível. **Restaurar valores** reinicia também o estado interno do exemplo, inclusive na prévia temporária, sem exigir nova autorização. Esses ajustes não editam o TSX.
3. Use **Mais ações → Abrir código** para consultar o arquivo e **Abrir no editor** para editá-lo no seu programa. Salvar uma mudança no TSX atualiza a montagem. **Usar no código** prepara um pedido no chat de Tarefas. Ao escolher uma parte, as ações se referem a ela e o exemplo continua mostrando a raiz.

O Workbench roda o app React + Vite localmente para obter o contexto de estilos. Monta cada export em um documento separado, mesmo que a rota inicial esteja vazia. As miniaturas visíveis são apenas para consulta. Interaja no detalhe. Projetos e componentes podem executar efeitos ao iniciar. Para inspecionar uma instância na página, use **Designer → Vínculos**. As duas telas compartilham o servidor. **Parar prévia**, trocar de repositório ou sair encerra a execução.

Projetos criados pelo Braid já têm aprovação inicial. O Braid confere `package.json` e os arquivos de configuração do Vite ao iniciar. Se algum mudar ou aparecer, será preciso aprovar de novo. Se algum não puder ser conferido, a aprovação vale só para aquele início. A verificação não inclui `dev-mocks.ts` nem a configuração do PostCSS. Com o servidor aberto, o Vite pode recarregar a configuração antes da próxima conferência.

Se a montagem falhar, confira **Saída**, as dependências, o export, as propriedades obrigatórias e os [providers configurados](#configurar-providers-e-contexto). Nem todo tipo complexo ou composição com filhos pode ser inferido. Uma falha em um cartão preserva os demais. Sem uma prévia compatível, ainda é possível consultar os dados locais e o JSX dos exemplos válidos.

#### Vínculos e composições

O ícone de vínculo identifica cartões associados ao Figma. **Mais ações → Vincular ao Figma** leva a **Designer → Vínculos**, preenche a camada em espera ou começa um vínculo novo. O Braid pede confirmação antes de descartar uma edição não salva. Os nomes dos vínculos abrem as respectivas entradas. **Ver componente** volta ao detalhe, inclusive à parte vinculada de um cartão oculto. Pedidos de código nessa tela vão para o chat de Tarefas.

**Mais ações → Adicionar ao template** envia o export selecionado com suas propriedades simples e texto. Se houver filhos, o diálogo permite **Copiar JSX completo** para preservar a estrutura. Se a parte estiver ausente do exemplo, confirme apenas se quiser adicioná-la sem valores. Em **Composições**, ajuste itens e ordem e use **Salvar template** para guardar a composição neste computador por repositório e perfil. Substitua exports ausentes antes de reutilizar o template. Os templates de código são independentes dos modelos de projeto da tela inicial.

#### Consultar e experimentar itens disponíveis

Com um perfil shadcn e `components.json` configurado, clique em **Atualizar registries** para consultar `@shadcn` e as origens do projeto. A galeria inclui itens dos tipos `ui` e `component`. **Cancelar** interrompe a atualização. Uma origem só substitui o índice anterior após a leitura completa. Em caso de falha, confira quais origens podem estar desatualizadas e tente novamente quando a rede voltar. Configure as fontes em [Registries](#escolher-os-registries).

Os cartões **Disponíveis** mostram capturas da documentação ou do próprio componente. Clique para ampliar a mesma imagem. As capturas acompanham a aparência clara ou escura do Braid e podem diferir do tema do projeto. O aplicativo inclui exemplos de [CupertinoUI](https://www.cupertino-ui.com/registry), [shadcn/ui](https://ui.shadcn.com/docs/components), [Aceternity UI](https://ui.aceternity.com/interactions) e [Dice UI](https://diceui.com). Para utilitários do Dice UI sem interface própria, como Visually Hidden, o cartão mostra um trecho de JSX da documentação com o título **Exemplo de uso**. Quando vários itens fazem parte da mesma demonstração, eles podem compartilhar a captura. É o caso de Input e Label no formulário do Aceternity UI.

Ao voltar a **No projeto** depois de cadastrar um registry, a biblioteca consulta a nova origem e gera as capturas em segundo plano. **Atualizar registries** também procura capturas que faltam e renova as geradas há pelo menos sete dias. Você pode navegar pelos cartões durante a geração. **Cancelar** mantém o índice já salvo e as imagens prontas. As capturas ficam disponíveis offline neste computador, separadas por projeto, perfil, origem e item.

Para registries públicos, o Braid procura imagens ou capas de vídeos na galeria da origem. Uma imagem única aparece nos dois temas. O Braid também reconhece variações de nome, como `OrbitCard` e `orbit-card`, quando apontam para um único exemplo. Sem imagem publicada, tenta capturar o HTML e os estilos da demonstração sem executar scripts.

Se ainda faltar uma imagem e for possível gerá-la com JavaScript, aparece uma solicitação por registry. Abra **Componentes deste lote** para conferir quais itens podem executar o **código do componente**.

- **Autorizar e gerar prévias** permite executar a cópia dos scripts da documentação separada para esse lote. Se não houver demonstração utilizável, o Braid tenta montar os componentes indicados com valores de exemplo. Ele aceita arquivos do próprio registry e dependências do shadcn/ui. O npm baixa os pacotes verificados em uma pasta temporária, sem rodar scripts de instalação.
- A execução dos exemplos ocorre em um Chrome ou Chromium isolado e sem rede. O Braid salva as imagens no computador. Uma nova execução exige outra autorização.
- **Agora não** ou **Esc** pula o lote e mantém as imagens prontas. Para tentar novamente, clique em **Atualizar registries**.

A captura exige Chrome ou Chromium local. A montagem direta também precisa de Node.js e npm e pode diferir da demonstração oficial. Se não for possível obter a imagem, o cartão pode mostrar um trecho de JSX publicado em **Usage** como **Exemplo de uso**. Esse trecho é exibido como texto. **Atualizar registries** tenta obter a imagem novamente, mesmo antes de sete dias. O Braid confere se há conteúdo visível antes de salvar a imagem. Se uma versão anterior salvou uma prévia vazia, use **Atualizar registries** para gerar as capturas novamente. Exemplos que dependem de login, dados de uma API, arquivos externos ou uma estrutura de página incompatível podem ficar **Sem miniatura**. A autorização das capturas é independente do teste interativo e da instalação.

Para interagir com um exemplo do CupertinoUI antes de instalar, clique em **Testar no site do CupertinoUI**. O navegador abre a demonstração oficial do item e a galeria mantém a seleção. A demonstração usa o CSS próprio da biblioteca.

Para testar outros componentes compatíveis no ambiente temporário do Braid, siga estes passos.

1. Clique em **Testar componente**. O Braid consulta o item e suas dependências. Confira origem, base, tema, pacotes e revisão. Se houver mais de um componente, confira a escolha.
2. **Autorizar prévia** permite baixar dependências e executar código de terceiros em um ambiente temporário separado. A autorização só vale para essa sessão e revisão. Confira a origem antes de continuar. A prévia fica oculta enquanto houver um diálogo aberto e volta a aparecer quando a área estiver livre. **Encerrar prévia**, voltar ou abrir a revisão de instalação encerra a sessão. Nenhum arquivo da prévia é aplicado ao projeto.
3. Se a revisão mudar, clique em **Testar componente** e autorize novamente. Se a prévia estiver indisponível, ainda é possível consultar o código como texto em **Registries** e revisar a instalação separadamente.

A prévia externa interativa está habilitada apenas no **macOS 26 com Apple Silicon**. Exige Node.js, npm e rede. Usa a base Radix UI ou Base UI, ícones Lucide e um conjunto fixo de pacotes [verificados para cada base](testes-e-qualidade.md#isolamento-da-prévia-externa-de-componentes). Itens com versões incompatíveis, configurações extras, RTL, scripts, CSS próprio ou arquivos fora de TS e TSX podem ficar indisponíveis. A prévia usa os tokens compatíveis do projeto quando reconhecidos ou o tema padrão indicado na tela. Providers do projeto, classes dinâmicas e personalizações locais podem mudar o resultado depois da instalação.

#### Instalar sob revisão

No detalhe de um item **Disponível**, use **Instalar**. Em um componente **Instalado**, use **Revisar instalação** para consultar as mudanças propostas pela origem identificada. Os dois caminhos abrem a revisão, mesmo sem prévia interativa. Confira [os arquivos, os pacotes e o CSS](#ver-e-instalar-componentes). Por padrão, os arquivos existentes são mantidos. Substituí-los afeta todos os usos no app. **Cancelar** preserva o projeto. Só **Instalar no projeto** ou **Confiar e instalar** aplica o item pela CLI. A aprovação da prévia não autoriza a instalação.

O Braid relê o disco após a operação. Quando a origem é confirmada, abre o componente instalado ou oferece uma escolha entre exports. Use **Ver instalados** se os filtros ocultarem o resultado. Manter um arquivo existente pode preservar a origem anterior e o cartão disponível. Se a revisão expirar, confira as mudanças e revise de novo. Se a instalação for parcial ou o registro de origem falhar, confira os arquivos e pacotes já aplicados antes de tentar novamente.

#### Conferir o tema

Para conferir um tema no componente instalado, abra **Tema shadcn** e escolha **React do projeto**. A amostra inicial do **Canvas** funciona offline. Selecione o componente pelo nome e pelo arquivo TSX. Se a prévia ainda estiver parada, clique em **Iniciar prévia real** e confirme a execução se confiar no repositório. O Braid reaproveita o servidor do Code Connect quando ele já está ativo. A prévia executa o app e monta o componente em um documento temporário com os [providers configurados](#configurar-providers-e-contexto). Após a confirmação, o foco volta ao seletor de componentes. Se a montagem falhar, escolha outro componente ou use a amostra do Canvas, que continua disponível.

Use **Atual** e **Proposta** para comparar o tema do Canvas e os ajustes nas mesmas condições, em **Claro** ou **Escuro**. Só as variáveis CSS que o componente usa afetam o resultado. Por exemplo, um botão pode adotar a nova cor e manter a altura definida no TSX. O aviso de contraste avalia as cores do tema. Voltar para **Canvas** ou fechar o diálogo descarta a prévia do tema sem gravar arquivos nem interromper o Code Connect.

Ao trocar de repositório, o Braid encerra eventual prévia real em execução e carrega os perfis e vínculos do novo projeto. Arquivos de design abertos continuam no espaço de trabalho.
