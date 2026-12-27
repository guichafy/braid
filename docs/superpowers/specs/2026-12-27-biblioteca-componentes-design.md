# Biblioteca de componentes do projeto

27/12/2026 · Design aprovado · Desenvolvedor → Componentes → No projeto

[Plano de implementação](../plans/2026-12-27-biblioteca-componentes.md)

## O que queremos resolver

Quem vai construir uma tela precisa descobrir quais peças já pode usar e quais pode experimentar antes de instalar. Hoje, ao procurar `Avatar`, a pessoa encontra também `AvatarImage` e `AvatarFallback` como entradas independentes. Ao abrir uma delas, pode ver a página inicial do app com um aviso de que a parte não está montada. Em outros casos, vê uma imitação genérica do perfil.

O critério de sucesso é conseguir encontrar um único **Avatar**, examinar suas partes, experimentar suas propriedades e obter o JSX que usa o código local, mesmo num app sem telas. No mesmo lugar, deve ser possível experimentar um **Calendar** ainda disponível no registry, desistir sem alterar o projeto e conhecer um **UserCard** criado pela equipe.

## Caminhos considerados e escolhas da conversa

| Decisão | Alternativas e consequências | Escolha |
| --- | --- | --- |
| Antes de instalar | A instalação prévia simplifica a execução, mas obriga a alterar o app para avaliar o item. Uma execução temporária permite experimentar antes, com custo de preparação e autorização adicional. | **B · Prévia real temporária** |
| Descoberta local | Só diretórios é previsível e perde pastas personalizadas. Só análise de código pode confundir seções de página com componentes. A combinação admite correções manuais. | **C · Detecção híbrida**, incluindo componentes próprios |
| Navegação | A galeria facilita reconhecer componentes visualmente. A lista lateral acelera a troca entre itens conhecidos. Manter as duas multiplica estados e controles. | **A · Apenas galeria**, com detalhe ao abrir o cartão |

O seletor A/B, os dados de exemplo e a reinicialização do protótipo serviram para comparação. Não entram no produto. As regras operacionais abaixo fazem parte do design aprovado.

## Experiência

Manter o nome e a posição de **No projeto**. Preservar a navegação do Figmify, os temas claro e escuro e as demais subabas. Reservar **Registries** para configurar origens, consultar o acervo completo e realizar operações em lote. A biblioteca filtra esse acervo para a construção de interfaces.

```text
Biblioteca de componentes                         Atualizar registries   Gerenciar
Chafy Service · 12 componentes · 2 registries
Buscar componente ou parte…   Todos   Instalados   Disponíveis   Locais    Origem

┌────────────────────────┐ ┌────────────────────────┐ ┌────────────────────────┐
│  [montagem de Avatar]  │ │       Ver prévia       │ │ [montagem de UserCard] │
│ Avatar       Instalado │ │ Calendar    Disponível │ │ UserCard         Local │
│ @shadcn                │ │ @shadcn                │ │ Projeto                │
└────────────────────────┘ └────────────────────────┘ └────────────────────────┘
```

- Grade responsiva em ordem alfabética, uma entrada por componente principal. Contadores consideram as entradas visíveis no catálogo, sem contar partes ou itens ocultos. Busca por nome, parte, importação ou origem. Aplicar a busca e os filtros em conjunto. Mostrar como limpar filtros quando não houver resultados.
- Cada cartão exibe nome, origem, estado em texto e o próprio componente montado quando autorizado e disponível. A miniatura é somente leitura. O clique ou Enter abre o detalhe na mesma área. Os cartões sem autorização têm uma ação explícita para prévia. Não baixar nem executar um item remoto ao exibir o cartão.
- **Voltar à galeria** restaura filtros, posição de rolagem e foco. Não há lista lateral no detalhe. A navegação vinda de um vínculo abre o componente e a parte correspondente diretamente, mesmo quando o item está oculto na galeria.
- **Gerenciar** permite incluir um candidato local omitido ou ocultar um item da detecção automática. Mostrar arquivo e export para distinguir homônimos. Permitir desfazer a escolha voltando à detecção automática. Guardar escolhas por repositório e perfil nos dados locais do Figmify, sem editar o código. Elas sobrevivem à reabertura. Uma referência ausente não migra para outro componente pelo nome.

### Detalhe

```text
← Voltar à galeria
Avatar   Instalado                         Ver JSX   Usar no código   Mais ações
@/components/ui/avatar
┌ Prévia do projeto · @shadcn ─────────────────────────── Restaurar valores ┐
│                    [componente interativo centralizado]                  │
└──────────────────────────────────────────────────────────────────────────┘
Propriedades       JSX       Partes (2)
Tamanho            Conteúdo            Iniciais
```

Para instalados e locais, renderizar o export do disco com as alterações da equipe. Preservar copiar JSX, abrir o arquivo, usar no chat do Desenvolvedor, vincular ao Figma, abrir vínculos e adicionar à composição. Agrupar ações secundárias em **Mais ações**. A vista da página com inspetor deixa de ser o palco desta subaba. O inspetor usado em **Designer → Vínculos** continua independente.

Manter o formato atual de **Composições**. A ação envia o export selecionado e suas propriedades simples. Para um componente com filhos configurados, informar esse limite antes de adicionar e oferecer **Copiar JSX completo**, que inclui as partes, seus imports e valores. Não alterar templates salvos.

Para disponíveis, mostrar o identificador da origem, descrição e dependências quando consultadas. **Preparar prévia** abre a confirmação da execução temporária. **Revisar instalação** é independente e funciona mesmo se a prévia falhar. Antes de instalar, identificar o código como **Exemplo JSX** e não oferecer ações que pressuponham arquivos locais. Depois da instalação verificada, permanecer no detalhe, passar à versão local e atualizar a galeria. Se o filtro anterior excluir o novo estado, respeitá-lo ao voltar e indicar como localizar o item instalado.

## Como formar a biblioteca

1. **Inventário local.** Partir do scanner do repositório e do perfil ativo. Construir uma projeção própria para a galeria, mantendo o catálogo bruto para vínculos, providers, tema e agente. A indexação atual limita a leitura a 250 TSX e reconhece apenas algumas formas de exportação. Indexar em lotes até cobrir os diretórios elegíveis, incluindo as listas de exports comuns no shadcn. Tratar interrupção ou limite como resultado parcial visível. Usar a análise estática de TSX e a resolução de caminhos com escopo do projeto, sem executar módulos durante a descoberta.
2. **Registries.** Em perfis shadcn, incluir o oficial `@shadcn` e as origens configuradas no `components.json` da aplicação ativa. Abrir com dados locais e último índice válido, se houver. **Atualizar registries** inicia por clique a consulta paginada pela CLI existente, inclusive a busca separada do oficial. Na primeira visita deixar claro como carregar os disponíveis. Consumir todas as páginas, mostrar progresso e permitir cancelar. Informar falhas por nome de origem, manter os demais resultados e marcar dados antigos. Remover do índice origens desconfiguradas sem apagar seus arquivos locais. Restringir o cache a metadados de catálogo por projeto, configuração e perfil. Sem configuração compatível, continuar com a biblioteca local e apontar a configuração em **Registries**.
3. **Recorte.** Para registries, admitir `registry:ui` e `registry:component`. Excluir blocos, páginas, hooks, exemplos, utilitários, temas e arquivos avulsos como entradas independentes. Dependências de um componente continuam válidas para a montagem. Itens meramente declarados pelo perfil, sem implementação local ou registro disponível, não viram cartões fictícios.
4. **Componentes próprios.** Incluir exports React públicos de interface no escopo do perfil, aliases de UI e componentes e pastas compartilhadas convencionais. Fora dessas pastas, considerar cadastro explícito, export público de biblioteca ou uso por módulos distintos como evidências. Não exigir que um componente novo já tenha usos. Excluir raízes do app, páginas, rotas, seções exclusivas de tela, testes, providers sem interface e auxiliares. Em caso de dúvida, oferecer o candidato em **Gerenciar**. Uma inclusão manual exige um export React válido.
5. **Agrupamento.** Relacionar partes pela definição do item e pelas exportações do módulo. Exigir relação conhecida de composição ou evidência estrutural. Compartilhar prefixo ou arquivo não basta. Buscar `AvatarFallback` encontra `Avatar`. **Partes** mostra os exports originais, com acesso aos seus vínculos. Componentes independentes de um mesmo arquivo continuam separados. A busca remota cobre as partes conhecidas pelo índice ou por detalhes já consultados. Digitar na busca nunca dispara consultas individuais a todos os registries.

Limitar a descoberta própria a componentes com fonte TSX no repositório, inclusive pacotes locais com entrada pública TSX. Um pacote compilado presente apenas em `node_modules` não ganha cartão por estar cadastrado no perfil. Continua disponível nos fluxos que já o suportam. Pacotes usados como dependência de componentes da galeria continuam permitidos.

### Origem, instalação e conflitos

| Estado | Evidência | Código da prévia |
| --- | --- | --- |
| Instalado | Implementação local identificada com um item de origem conhecida | Arquivos atuais do projeto, inclusive personalizações |
| Disponível | Item do índice sem instalação local confirmada dessa origem | Versão obtida da origem após autorização |
| Local | Componente próprio ou implementação presente sem origem comprovada | Export do projeto |

Identificar itens remotos por origem e nome do item. Identificar exports locais por caminho relativo, nome exportado e tipo de exportação. Não persistir o índice numérico do scanner. Para os modelos do Figmify, aproveitar a relação conhecida entre base, módulo e export. Para instalações verificadas, guardar a associação local por projeto com os arquivos e exports encontrados. Para projetos importados, reconciliar usando destino resolvido, exports e evidência de proveniência, como conteúdo correspondente. Só o nome ou a existência de `button.tsx` não comprovam a origem.

Se dois registries oferecem `Button`, identificar cada um pelo namespace. Se já houver um destino local sem correspondência inequívoca, manter a implementação local acessível e avisar **Arquivo existente** no item remoto. Não marcar ambos como instalados nem substituir silenciosamente. A revisão informa o que será criado, mantido e substituído. Se o arquivo anterior for mantido com conteúdo diferente, não atribuir sua autoria ao novo registry.

Exibir um cartão por item remoto enquanto estiver disponível. Quando ele trouxer vários componentes independentes, o detalhe permite escolher o export a experimentar. Pré-selecionar o principal se for inequívoco. Caso contrário, pedir a escolha ali, sem adivinhar pelo primeiro arquivo. A revisão cobre o item inteiro. Após instalar, abrir o export escolhido e exibir um cartão por componente independente, sem duplicar o cartão remoto. Se não houver escolha ou o export tiver mudado, mostrar os componentes instalados para seleção.

## Um único contrato de prévia real

O componente exibido, as propriedades e o JSX devem corresponder à mesma versão e à mesma composição. Dados de exemplo podem preencher texto, valores e filhos do componente real. É proibido desenhar um substituto pelo nome, recorrer à página do app, trocar de origem após um erro ou apresentar uma captura como se fosse uma prévia interativa.

- **Projeto.** Reaproveitar a aprovação, o servidor Vite e o manifesto de exports do Workbench. Quando estiver parado, oferecer **Iniciar prévia** com a confirmação existente. Reaproveitar uma sessão aprovada em execução. Montar o componente em documento próprio com os estilos e providers configurados, independentemente da rota ativa. A montagem usada para medir vínculos é inerte. Criar um modo interativo exclusivo do detalhe da biblioteca, incluindo foco, teclado e portais, sem mudar o comportamento do comparador ou do tema.
- **Galeria.** Compartilhar a sessão local entre cartões. Montar apenas itens visíveis, com concorrência limitada, e liberar montagens fora da área visível. Nenhuma execução remota em lote. O cartão remoto pode continuar com **Ver prévia** após fechar o detalhe. Evitar um servidor por cartão.
- **Propriedades e partes.** Usar as definições reais, variantes e exemplos de composição disponíveis. Reaproveitar as receitas do Workbench para `Avatar`, `Select` e outros compostos. Montar com os próprios exports e centralizar o JSX no gerador existente. Permitir editar valores simples, restaurar os padrões e preencher campos obrigatórios. Quando faltarem dados complexos, contexto ou uma composição conhecida, explicitar a limitação em vez de inventar valores executáveis.
- **Falhas.** Distinguir servidor parado, falta de autorização, dependência ausente, export inválido, contexto incompleto e erro de renderização. Mostrar motivo seguro e próxima ação pertinente. A falha de um item não derruba a grade. Descartar resultados atrasados ao trocar item, projeto, tema, revisão ou propriedades. Invalidar montagens afetadas por alterações no código.

### Prévia de código de terceiros

O fluxo atual de **Registries** mostra código como texto. A nova execução é uma capacidade independente, limitada à solicitação de uma prévia em **No projeto**.

1. **Preparar prévia** consulta o detalhe e a resolução do item por nome no backend. Exibir origem, item, dependências e aviso de execução. Cancelar encerra a preparação. A autorização vale para o item e a revisão exibida durante aquela sessão. Mudanças exigem nova confirmação. Confiar no projeto ou no instalador não autoriza uma prévia externa.
2. Mediante consentimento, preparar uma aplicação mínima descartável fora do repositório com base compatível, dependências do item e tema do projeto quando representável por tokens normalizados. Informar quando a aparência usar o tema padrão da origem. Não copiar o repositório, providers privados, configurações executáveis, variáveis de ambiente ou credenciais. Resolução autenticada fica no backend.
3. Manter a execução externa separada do Workbench local. Uma pasta temporária sozinha não isola código. Usar ferramentas controladas pelo Figmify para preparar o pacote sem scripts de instalação de terceiros, compilar sem executar módulos do item no host e restringir a execução do componente ao documento de prévia isolado, sem acesso ao IPC Tauri, ao projeto ou à rede arbitrária. Restringir recursos e mensagens ao necessário para essa montagem. Bloquear com explicação itens que exijam capacidades não suportadas. Não relaxar a política global do aplicativo.
4. Encerrar processos, revogar a sessão e remover arquivos temporários ao sair do detalhe, trocar de projeto ou perfil, cancelar, falhar ou fechar o app. Uma nova prévia não herda a autorização anterior. A execução temporária não deve mudar arquivos, dependências, lockfile, CSS ou configurações do projeto.
5. **Revisar instalação** reaproveita a revisão por versão da CLI, avisos de incompatibilidade e conflitos, confirmação de pacotes e conferência pós-instalação já existentes. Não promover a pasta temporária ao projeto. Atualizar a origem e o catálogo somente a partir do resultado verificado em disco.

## Limites, implementação e validação

A mudança se restringe a **Desenvolvedor → Componentes → No projeto** e aos serviços necessários. Remover a seleção de prévia simulada e o alternador **Design System / No app** dessa subaba. Não remover código ainda usado por **Composições**. Preservar o Canvas, **Tema**, o catálogo integral de **Registries**, o Code Connect, a separação dos agentes e a aprovação de **Rodar projeto**. Não depende de API do Figma nem de um Storybook externo.

A definição dos tipos IPC, organização dos módulos, limites de concorrência, armazenamento interno e mecanismo concreto de empacotamento e isolamento cabem ao planejamento técnico. Validar primeiro o isolamento em Tauri e a fidelidade da montagem em Radix e Base UI. Se as garantias de execução não puderem ser atendidas, registrar o bloqueio antes de tratar a prévia remota como entregue.

### Critérios para aceitar a implementação

- Com o app sem telas, abrir a galeria, encontrar uma única entrada para **Avatar** por nome ou parte e alterar tamanho e conteúdo no detalhe. Verificar visualmente a versão local modificada e o JSX correspondente. Validar teclado, tema e retorno à grade.
- Detectar um componente novo sem referências, excluir uma página e uma seção específica, incluir e ocultar candidatos, reabrir o projeto e conferir o isolamento das escolhas por perfil. Cobrir mais de 250 TSX e exports agrupados.
- Consultar múltiplas páginas e origens, inclusive dois itens homônimos, uma origem privada e uma indisponível. Conferir atualização parcial e funcionamento offline dos dados locais. Nenhuma consulta remota ao abrir.
- Experimentar **Calendar** sem instalá-lo, interagir com ele e sair. Conferir que o projeto permanece idêntico, os recursos temporários foram encerrados e a autorização não foi reaproveitada. Repetir com cancelamento, dependência incompatível e troca de projeto.
- Instalar após revisão, confirmar a mudança para **Instalado** sem duplicação e verificar a preservação de edições locais. Cobrir conflitos, instalação incompleta e resultado desatualizado.
- Testar estados sem autorização, sem Vite, com props obrigatórias e com erro de montagem. Nenhum deles exibe simulação. Validar os atalhos para vínculos, arquivos, composição e agente e as demais áreas que compartilham o Workbench.
- Incluir testes de lógica, Rust e Playwright Studio. Validar a execução real em um app descartável além dos testes com IPC simulado. Atualizar o guia de uso, as decisões de produto e as instruções dos módulos afetados junto da implementação.
