# Visões Designer e Desenvolvedor

- **Data:** 26/12/2026
- **Situação:** aprovada em 26/12/2026. A etapa 1 foi implementada em 27/12/2026, conforme o [plano](../plans/2026-12-26-visoes-designer-desenvolvedor-etapa-1.md), com [itens ainda não verificados](#o-que-falta-verificar-na-etapa-1). A etapa 2 não começou.
- **Parte de:** a [nova personalização do tema shadcn](2026-12-26-tema-shadcn-design.md), já na `main`. Os trechos sobre tema abaixo consideram o que ela mudou.
- **Posição:** primeira de quatro entregas. As próximas são [ajustar na tela, montar na tela e Figma como storybook](#próximas-entregas).

**Já combinado:** um projeto com duas visões, Figma como base do Design System e telas nele opcionais, o agente ao lado do app, todas as telas do Canvas visíveis com as prontas em destaque, templates próprios feitos a partir dos do shadcn, a ordem das quatro entregas e as duas etapas desta.

O restante é detalhamento meu. **(proposta)** marca as escolhas que mais mudam o uso e merecem a sua conferência.

## Intenção

Quem prototipa direto com HTML e Design System, sem usar o Figma, deve abrir o Figmify e chegar a uma tela funcionando sem passar pelo Canvas. Hoje todo projeto criado nasce com um desenho, abre no Canvas e tem uma página inicial que manda voltar para ele.

Cada projeto passa a ter duas visões:

- **Designer:** opera o Canvas e prepara tokens, componentes, telas e vínculos.
- **Desenvolvedor:** abre com o app rodando e o agente ao lado, sem as ferramentas do Canvas.

O Figma é a base do Design System do projeto. Uma tela desenhada é contexto opcional para o agente, nunca condição para implementar.

### Objetivos

1. Alternar entre as duas visões sem perder conversa, seleção, servidor ou página aberta.
2. Abrir a visão Desenvolvedor já com o app rodando, quando isso já foi autorizado.
3. Criar um projeto pelo código, com o agente ou com um template de tela.
4. Criar telas novas por template dentro de um projeto existente.
5. Mostrar ao Desenvolvedor as telas do Canvas, com as prontas em destaque.

### O que tornaria o resultado ruim

- Tratar uma tela que só existe no código como pendência.
- Executar um comando que a pessoa não aprovou, ou abrir um diálogo que ninguém pediu.
- Mostrar “alterações não salvas” de um arquivo que a pessoa não vê.
- Um template substituir um arquivo do projeto ou mostrar o conteúdo de outro template.
- Duas áreas parecidas para manter, a nova e a antiga.

## O que foi verificado

| Observação | Consequência |
| --- | --- |
| **Code** já tem o chat à esquerda e o app no centro | A tela escolhida parte dela |
| Em um app Vite, a CLI do shadcn (`4.24.1`) instala os componentes de `login-01` e `dashboard-01`, mas não o `page.tsx` | Um bloco instalado não vira uma tela |
| `dashboard-01` e os `sidebar-*` importam `SidebarMenu`, `SidebarTrigger` e `useSidebar`. O `sidebar.tsx` do app só exporta `Sidebar` e `SidebarNavItem` | Manter o arquivo quebra o bloco. Trocar quebra o par com a biblioteca do Figma |
| Os `login-*` usam o mesmo `login-form.tsx`, os `signup-*`, o mesmo `signup-form.tsx`, e vários `sidebar-*`, o mesmo `app-sidebar.tsx` | O segundo bloco mostraria o conteúdo do primeiro |
| Os blocos vêm em inglês. O shadcn/ui usa a licença MIT | Podem ser adaptados, com o aviso de licença |
| `src/routes.ts` e `src/pages/` só existem quando o app nasce das telas de um design importado | O projeto que começa pelo código precisa nascer com eles |
| Aplicar o tema altera a biblioteca e os demais `.fig` abertos, sem salvar. O código só muda se a pessoa marcar a opção | Na visão Desenvolvedor, é preciso salvar os arquivos também |
| O novo tema só sincroniza quando confirma que o app importa um `src/styles/theme.css` gerado pelo Figmify. Nos demais, a opção marcada impede de aplicar | A opção só pode vir marcada depois dessa conferência |
| A importação de CSS do novo tema recusa arquivos com `@import`, comuns em qualquer projeto com Tailwind | A base criada a partir do projeto precisa de uma leitura própria do CSS |
| **Adicionar biblioteca shadcn/ui** gera sempre a biblioteca com o tema padrão | Em um repositório personalizado, a base precisa receber também o CSS do projeto |
| A regra que reconhece telas descarta quadros por tamanho, nome e página | Ela não pode decidir o que a pessoa consegue marcar como pronto |

## Caminhos considerados

**As visões**

1. **Reorganizar as áreas atuais (escolhido).** Designer assume o que é de Canvas, e Desenvolvedor, o que é de Code. Sessões, permissões, servidor e navegador continuam os mesmos.
2. **Uma área nova para o Desenvolvedor.** Daria liberdade total de layout, mas criaria duas telas parecidas para manter e testar.

**A tela do Desenvolvedor**

1. **Agente ao lado (escolhida).** App e conversa visíveis juntos, com lugar para componentes e propriedades nas próximas entregas.
2. **App em tela cheia.** Mais espaço, mas a conversa e os pedidos de permissão ficam escondidos.
3. **Conversa no centro.** Melhor para acompanhar arquivos, mas o app fica estreito.

**Os templates de tela**

1. **Réplicas do Figmify, feitas a partir dos blocos do shadcn (escolhido).** Funcionam sem instalar pacotes, em português e nas duas bases. O Figmify mantém o conjunto.
2. **Blocos do shadcn instalados na hora.** Mais opções, com todos os problemas da tabela acima.
3. **Só um pedido pronto ao agente.** Mais barato, mas exige um agente configurado.

## Etapa 1: visões e criação pelo código

### Alternar entre as visões

- Um seletor **Designer | Desenvolvedor** substitui as abas **Canvas & IR** e **Code** na barra superior. Mantém os avisos atuais: agente em execução, conectado e permissão pendente.
- Cada visão usa a sua conversa: a do Canvas para o Designer e a de Code para o Desenvolvedor. Trocar de visão não encerra sessão, servidor nem aba.
- **Implementar**, no Designer, leva à visão Desenvolvedor com a tela anexada, como hoje.

| Visão | Conteúdo | Barra superior |
| --- | --- | --- |
| **Designer** | Canvas, Protótipo, Tokens, IR & Audit e **Vínculos** | Abrir `.fig`, biblioteca `.ds.fig`, colar do Figma |
| **Desenvolvedor** | App, Componentes, Arquivos e o chat | Tema, Componentes, Arquivos |

Projetos, Design System, repositório, **Rodar projeto**, paleta de comandos, aparência e configurações ficam nas duas.

**Qual visão abre primeiro:**

1. A última usada naquele projeto, guardada neste computador.
2. Em um projeto recém-criado, a da origem: código abre em Desenvolvedor, design abre em Designer.
3. Sem histórico, Desenvolvedor quando há um app e nenhum `.fig` de telas. Nos demais casos, Designer. Uma biblioteca `.ds.fig` sozinha não conta como tela.

A regra atual de não tirar a pessoa de um campo, de um diálogo ou de um lugar que ela já escolheu continua valendo.

### A tela do Desenvolvedor

```text
┌──────────────────────────────────────────────────────────────────────┐
│ clinica-web  [Designer | Desenvolvedor]  ● Rodando  Tema  Componentes│
├──────────────────────────────────────────────────────────────────────┤
│ /agenda ▾            ▯ ▭ ▭                        Abrir no editor    │
├───────────────────┬──────────────────────────────────────────────────┤
│ conversa          │                                                  │
│                   │                app rodando                       │
│ [+ Tela do Canvas]│                                                  │
│ [Enviar]          │                                                  │
└───────────────────┴──────────────────────────────────────────────────┘
```

- **Seletor de tela:** lista os endereços de `src/routes.ts` e navega na aba aberta. Quando o arquivo não existe ou tem outro formato, mostra o campo de endereço atual.
- **Conversa recolhível:** um botão recolhe o painel para dar espaço ao app. Um pedido de permissão o abre de novo.
- **Sugestões sem Figma:** com o chat vazio e nenhuma tela anexada, as sugestões partem do app, como “Criar uma tela” e “Mudar esta tela”. As atuais continuam quando há uma tela anexada.
- **Componentes (proposta)** reúne **No projeto** (o catálogo React de Code Connect), **Registries**, **Composições** e **Skills e MCPs**. **Composições** é o novo nome da sub-aba **Templates**, para não confundir com os templates de tela. Abre na área central, e o botão **App** volta. **Arquivos** funciona do mesmo modo.
- **Usar | Ajustar** só aparece na próxima entrega. **Inspecionar e corrigir** continua disponível.
- Comparar com o Figma aparece apenas quando há uma tela anexada **(proposta)**.

### O app já rodando

Ao mostrar a visão Desenvolvedor pela primeira vez em cada abertura do projeto, o Figmify inicia o app e o abre no centro se **todas** as condições valerem:

- os comandos do projeto já foram aprovados e não mudaram;
- as dependências estão instaladas;
- Node.js, gerenciador e Chrome estão disponíveis;
- existe um único script aprovado, ou um que a pessoa já escolheu;
- o servidor está parado, e a pessoa não o parou desde que abriu o projeto.

Fora disso, a área central mostra **Rodar projeto** e o motivo em uma linha. O início automático nunca abre diálogo, nunca instala por conta própria e não se repete se falhar.

- **Projeto recém-criado pelo código:** o Figmify já instala as dependências em segundo plano. Quando terminar, inicia e abre o app. O envio ao agente é liberado depois que o app abrir ou falhar, para a conversa já começar com a página conectada.
- **Vite já em execução:** conecta à instância lembrada, como hoje. Se encontrar outra, mostra a escolha na área central, sem diálogo, e não inicia uma segunda.
- **Compartilhamento com o agente (proposta):** hoje dá para desmarcar antes de abrir a página. Como o app passa a abrir sozinho, o Figmify lembra a última escolha de cada projeto e mostra o estado na barra do app. Sem escolha anterior, um projeto criado pelo Figmify abre compartilhado com agentes locais, e um repositório existente abre isolado. Com uma sessão já conectada, abre sempre isolada, para não encerrar a conversa.

### Criar projeto

**Projetos** passa a perguntar por onde começar:

- **Começar pelo código:** nome, pasta, biblioteca inicial e um ponto de partida. Na etapa 1, só **Descrever ao agente**: o texto vira um rascunho no chat, pronto para enviar quando o app abrir. Os templates de tela entram na etapa 2.
- **Começar pelo design:** as três opções atuais (em branco, desenho pronto e importar do Figma), sem mudança.

O projeto que começa pelo código:

- grava `Biblioteca.ds.fig`, a base do Design System, e **não** grava `Telas.fig`. Um perfil que hoje não recebe biblioteca continua sem ela;
- nasce com `src/routes.ts` sem telas. A página inicial diz “Nenhuma tela ainda. Peça ao agente.” e lista as telas quando existirem;
- ganha as instruções de páginas no `AGENTS.md`, para o agente registrar cada tela nova.

O texto da página inicial dos projetos que começam pelo design deixa de citar só o Canvas.

### Repositório sem Figma

Abre normalmente em Desenvolvedor. Em Designer, a área vazia oferece **Criar base do Design System**, abrir um `.fig` ou desenhar uma tela. A base é gravada como `Biblioteca.ds.fig` somente após o clique, sem substituir arquivo. Só é oferecida nos perfis shadcn/ui incluídos.

A base nasce com o tema do projeto **(proposta)**: o Figmify lê as variáveis `:root` e `.dark` do CSS indicado em `components.json` e as aplica à biblioteca, sem alterar o código. Se não encontrar ou não entender esse CSS, usa o tema padrão e avisa que ele difere do projeto. Se entender só uma parte, aplica essa parte e lista o que ficou no padrão. Quando a pasta já tem uma `Biblioteca.ds.fig`, abre a existente.

### Tema sem abrir o Canvas

O diálogo **Tema shadcn** é o mesmo nas duas visões, com temas prontos, ajustes avançados, temas salvos e revisão antes de aplicar. Quando aberto pela visão Desenvolvedor:

- a sincronização com o código vem marcada se o Figmify confirmar que o projeto é compatível, e a pessoa pode desmarcar **(proposta)**. Nos demais, vem desmarcada. A revisão dos arquivos antes de gravar continua obrigatória;
- abrir e fechar sem mexer não pede para descartar nada;
- o Figmify salva junto cada `.fig` do projeto que o tema alterou e que não tinha alterações pendentes **(proposta)**. Não salva os que já tinham, nem arquivos de fora da pasta do projeto, e avisa quais ficaram para revisar em Designer;
- o tema só altera uma biblioteca de Design System. Sem nenhuma aberta, mudam só o perfil e o código, e o arquivo de telas não ganha coleções.

### Vínculos e catálogo

- **Vínculos Figma** vai para Designer, na sub-aba **Vínculos**. **Componentes React** vai para Desenvolvedor, em **Componentes → No projeto**.
- Os atalhos entre um componente e os seus vínculos continuam e trocam de visão. As duas visões leem os mesmos vínculos, inclusive um rascunho ainda não salvo.
- Em **Vínculos**, um pedido que muda o código, como criar um componente ou ajustar uma cor, vai para a conversa de Desenvolvedor e troca de visão, como **Tokens → Configurar no código** já faz. O chat do Canvas continua sem escrever no repositório.
- A prévia React dos vínculos, com **Na página**, funciona dentro de Designer com o servidor próprio que já tem. Não usa nem altera a aba do app em Desenvolvedor.
- O componente de tela atual (`CodeConnectView`) é reaproveitado com a visão fixa, sem ser dividido nesta entrega. Ele permanece montado durante um pedido ao chat, como hoje.

### Abrir no editor

- Disponível para a tela atual, para o arquivo aberto em **Arquivos** e para o elemento inspecionado, neste caso na linha.
- No primeiro uso, a pessoa escolhe entre VS Code, Cursor, Zed e WebStorm **(proposta)**. A escolha fica neste computador e pode mudar em **Configurações**.
- O caminho relativo é validado em `acp/files.rs`, e o endereço do editor é montado no Rust. Nada é executado pela linha de comando. Se o editor não abrir, a mensagem oferece copiar o caminho.

### Pronto quando

1. Criar um projeto pelo código leva ao app aberto em Desenvolvedor, sem passar pelo Canvas e sem outro clique, se as ferramentas estiverem instaladas.
2. Reabrir esse projeto mostra o app rodando. Reabrir um repositório ainda não aprovado não executa nada nem abre diálogo.
3. Trocar de visão no meio de um pedido não o interrompe, e uma permissão pendente aparece nas duas.
4. Em um projeto criado pelo Figmify, mudar o tema em Desenvolvedor atualiza o app e a biblioteca, sem deixar aviso de arquivo não salvo.
5. Todas as funções atuais de Canvas & IR e Code continuam acessíveis em uma das visões.

### O que falta verificar na etapa 1

Os cinco itens acima foram conferidos no aplicativo real no macOS, pelo comportamento. Com o código final, foram repetidos a criação pelo código, a reabertura, um repositório não aprovado e a troca de tema. A permissão pendente nas duas visões e o acesso às funções antigas foram conferidos antes dos últimos ajustes, que têm testes automáticos.

O Mac estava com a tela bloqueada, então ficaram de fora:

- a aparência da janela real em 1100×700 e 1440×900, clara e escura. O Studio cobre esses tamanhos no Chromium;
- **Esc** e a composição de acentos com o teclado no WebKit;
- o VS Code aberto pelo próprio Figmify. O endereço que ele gera abriu o arquivo na linha certa em um VS Code com perfil isolado;
- Cursor, Zed e WebStorm instalados.

Também não foram repetidos no aplicativo real, embora tenham testes automáticos, os últimos ajustes da barra, das rotas, da origem dos elementos, de desfazer o tema e das edições de Grid e Auto Layout.

## Etapa 2: telas

### Nova tela

**+ Nova tela**, ao lado do seletor, oferece duas entradas:

- **Descrever ao agente:** leva o nome e a descrição para o chat, como rascunho.
- **Escolher um template:** galeria com imagem clara e escura, nome e uma linha de descrição. A pessoa dá um nome, a tela é criada, e o app navega até ela.

A mesma galeria aparece em **Criar projeto → Começar pelo código**.

### Os templates (proposta)

Doze telas. Onze são adaptadas dos blocos do shadcn, e **Checkout** parte do desenho que o Figmify já tem.

| Grupo | Template | Origem |
| --- | --- | --- |
| Acesso | Login simples | `login-01` |
| Acesso | Login com imagem | `login-02` |
| Acesso | Login só com e-mail | `login-05` |
| Acesso | Cadastro simples | `signup-01` |
| Acesso | Cadastro com imagem | `signup-02` |
| Acesso | Cadastro com contas sociais | `signup-05` |
| Aplicação | Painel com gráfico e tabela | `dashboard-01` |
| Aplicação | Barra lateral por seções | `sidebar-01` |
| Aplicação | Barra lateral com submenus | `sidebar-03` |
| Aplicação | Barra lateral que recolhe em ícones | `sidebar-07` |
| Aplicação | Barra lateral com cabeçalho fixo | `sidebar-16` |
| Compra | Checkout | desenho do Figmify |

Os outros 16 blocos ficam de fora desta entrega:

- **Variações próximas das escolhidas:** `login-03`, `login-04`, `signup-03`, `signup-04`, `sidebar-02`, `sidebar-04`, `sidebar-05`, `sidebar-06` e `sidebar-08`.
- **Layouts diferentes, bons candidatos para depois:** barras aninhadas (`sidebar-09`), em popover (`sidebar-10`), com árvore de arquivos (`sidebar-11`), com calendário (`sidebar-12`), em diálogo (`sidebar-13`), à direita (`sidebar-14`) e dos dois lados (`sidebar-15`).

Para usar um deles, **Componentes → Registries** ganha **Pedir ao agente**, que prepara um pedido para adaptar o bloco à página, aos imports e aos componentes do projeto.

Regras de cada template:

- Usa somente os 20 componentes que o app já traz e os pacotes já instalados. O que falta, como trilha de navegação, submenu e barra que recolhe, fica nas partes da própria tela. O gráfico do Painel é SVG, e a tabela ordena e filtra sem biblioteca nova.
- Usa apenas o que as duas bases têm em comum. Uma diferença entre Radix e Base UI fica em uma variante do arquivo.
- Está em português, usa os tokens do tema e funciona em claro, escuro, celular e desktop.
- Não busca nada na rede. Imagens são desenhos embutidos.
- Os dados de exemplo ficam em um arquivo próprio da tela, sem alterar `src/mocks/` nem `api/openapi.yaml` **(proposta)**.
- Leva o aviso da licença MIT do shadcn no repositório do Figmify e no projeto que o usar.

As imagens da galeria são geradas a partir dos próprios templates e versionadas com eles.

### Gravar uma tela

- A tela vai para `src/pages/<Nome>.tsx`, e as partes, para `src/components/<nome-da-tela>/`. Duas telas do mesmo template não dividem arquivos.
- Nome, endereço e arquivo seguem as regras de `web_app/pages.rs`, considerando também as telas que já existem.
- `src/routes.ts` é lido como árvore sintática e recebe um import e uma entrada. O resto do arquivo fica igual.
- A gravação confere se os arquivos mudaram, cria todos ou nenhum e nunca substitui um existente. Espera o agente e a instalação terminarem.
- **Projeto criado antes desta entrega, sem `src/routes.ts`:** se `src/App.tsx` ainda for o original, a criação da tela acrescenta a estrutura de páginas, como já ocorre com telas importadas.
- **Outros casos,** como `routes.ts` em outro formato, outro roteador ou `src/App.tsx` alterado: a galeria continua disponível, mas a escolha vira um pedido ao agente com o código do template.
- **App sem os componentes do shadcn:** oferece só **Descrever ao agente**.

### Telas do Canvas para implementar

O painel esquerdo ganha as abas **Agente** e **Telas** **(proposta)**. **Telas** tem dois grupos:

- **No app:** os endereços do projeto.
- **No Canvas:** as telas dos arquivos `.fig` abertos, com miniatura, arquivo e página. As marcadas como prontas vêm primeiro, com o selo **Pronta**. **Implementar** anexa a tela e prepara o pedido. Sem telas no Canvas, o grupo não aparece.

Uma tela marcada como pronta sempre aparece. Entre as não marcadas, aparecem os quadros que a regra atual de **Tokens → Em uso** reconhece como tela. **+ Tela do Canvas**, no chat, passa a mostrar as prontas primeiro e continua oferecendo tudo o que oferece hoje.

### Marcar como pronta

- Em Designer, o inspetor e o menu da camada têm **Pronta para implementar** em qualquer quadro do primeiro nível da página, seja qual for o tamanho ou o nome.
- A marca é um metadado `figmify` da camada no `.fig`, gravado por uma nova `EditorOp`. Tem desfazer e refazer e vai junto ao salvar, como os demais metadados.
- Editar a tela não remove a marca. Uma cópia nasce sem ela **(proposta)**.
- O agente não marca telas.

### Pronto quando

1. Cada template, nas duas bases, compila e abre sem erro no console, em claro e escuro.
2. Criar duas telas com o mesmo template e editar uma não muda a outra.
3. Uma falha no meio da criação não deixa arquivo nem rota pela metade.
4. A marca de pronta sobrevive a salvar e reabrir, e desfazer a remove.
5. Um projeto sem telas no Canvas não mostra aviso, contador ou lista vazia sobre isso.

## Contratos que mudam

Estas regras estão em [product-decisions.md](../../product-decisions.md) e nos guias. Devem ser atualizadas junto com o código.

| Hoje | Passa a ser |
| --- | --- |
| Abrir um projeto não executa nada | Em Desenvolvedor, inicia o que já foi aprovado e instalado. O resto continua exigindo um clique |
| O app só abre no Chrome a pedido da pessoa | Mostrar a visão Desenvolvedor também abre, nas mesmas condições |
| Compartilhar a página com o agente é decidido a cada abertura | A última escolha do projeto vale para a abertura automática |
| A instalação de um projeto novo não inicia o app | Inicia, quando o projeto começou pelo código |
| Áreas **Canvas & IR** e **Code** | Visões **Designer** e **Desenvolvedor** |
| Code Connect fica dentro de **Code** | Vínculos em Designer, catálogo React em Desenvolvedor |
| Todo projeto criado grava `Telas.fig` | Só o que começa pelo design |
| Sincronizar o tema com o código exige marcar a opção, e os `.fig` ficam por salvar | Em Desenvolvedor, vem marcado nos projetos compatíveis, e os `.fig` do projeto sem pendências são salvos. A revisão continua obrigatória. Em Designer, não muda |

Continuam valendo: conversas e permissões separadas, Canvas sem escrita no repositório pelo agente, Figma offline, aprovação por conteúdo dos comandos e nenhum arquivo existente substituído na criação.

## Fora desta entrega

- Editar texto, propriedades ou posição direto na tela.
- Detectar componentes ou tokens que estão só no código.
- Editor de código dentro do Figmify.
- Desfazer a criação de uma tela por um botão.
- Converter projetos existentes ao abri-los. A estrutura de páginas só é acrescentada quando a pessoa cria uma tela.
- Novos Design Systems além do shadcn/ui.

## Validação

- **Lógica pura:** escolha da visão inicial, condições do início automático e ordem das telas.
- **Rust:** base criada com o CSS do projeto, arquivos salvos ao mudar o tema, gravação da tela e reversão, `routes.ts` em formatos aceitos e recusados, projeto sem `Telas.fig`, marca de pronta no `.fig` de ida e volta e validação do caminho do editor.
- **Studio:** os testes atuais navegam por **Canvas & IR** e **Code** e precisam ser adaptados. Novos casos para as duas visões, criação pelo código, início automático e galeria.
- **Template:** `pnpm test:template` passa a montar, compilar e abrir as doze telas nas duas bases.
- **Janela real:** criar pelo código, reabrir, alternar visões e mudar o tema, em 1100×700 e 1440×900, claro e escuro.

## Fica para quem implementar

Nomes de comandos IPC e de arquivos, divisão de `App.tsx`, forma de gerar as imagens da galeria, textos menores e o formato do endereço de cada editor, a conferir na documentação deles. As duas etapas são PRs separados.

## Próximas entregas

Cada uma terá a sua conversa e o seu desenho. O que já foi combinado:

1. **Ajustar na tela:** texto, variante, tamanho, cor e espaçamento. Grava direto no arquivo, com desfazer. Usa tokens e opções reais do componente. Avisa quando a mudança vale para todos os itens de uma lista. O que não for seguro vira um pedido ao agente. Espera enquanto o agente trabalha.
2. **Montar na tela:** arrastar componentes, reordenar, duplicar e excluir, com as mesmas regras. A referência é o [shadcn-builder](https://shadcn-builder.com/).
3. **Figma como storybook:** páginas de uso dos componentes e aviso do que ainda não está na base do Design System. Telas nunca entram nesse aviso.
