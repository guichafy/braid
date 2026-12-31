# Pontos de restauração, experimentos antigos e prévias em Tarefas

## Voltar ao estado anterior a um pedido

Em uma pasta com `.git` na raiz, o Braid cria um ponto de restauração antes de enviar cada pedido de Tarefas ao agente. O estado inicial inclui alterações locais ainda sem commit e arquivos novos. Ao fim do pedido, o chat indica quais arquivos foram criados, alterados ou excluídos. Abra a lista para revisar os caminhos. Um pedido cancelado ou interrompido também pode ter alterado arquivos. Dentro de uma [tarefa](tarefas.md) não há pontos de restauração: cada pedido vira um commit, e [você pode voltar um pedido](tarefas.md#voltar-um-pedido).

Clique em **Restaurar ponto anterior**, confira o resumo e confirme. A restauração repõe o conteúdo anterior, recria arquivos excluídos e remove os criados naquele turno. Outros arquivos ficam intactos. Se um dos arquivos do pedido tiver mudado depois, a operação será bloqueada antes de gravar. Resolva as alterações mais recentes primeiro. Evite editar os mesmos arquivos durante um pedido, pois a diferença inclui todas as gravações feitas no disco nesse intervalo.

Os 30 pontos mais recentes de cada pasta ficam nos dados locais do Braid em `dev.braid.app/checkpoints-v1`. O chat pode mostrar um ponto que já expirou. Os registros contêm caminhos relativos, hashes, permissões em sistemas Unix e o conteúdo anterior dos arquivos alterados ou removidos. O recurso não usa comandos Git, não muda o índice, o HEAD ou o stash e não envia cópias para um serviço externo. O histórico do Canvas é independente.

## Experimentos que você já tem

As [tarefas](tarefas.md) substituíram os experimentos em worktree isolado, e o Braid não cria outros. Um experimento de uma versão anterior continua no computador até você aplicar ou descartar. Se o projeto tem um, a barra dele aparece em **App** e em **Arquivos**, só com a **Conversa livre** aberta ou sem nenhuma tarefa aberta.

1. Abra a pasta original. Se houver uma tarefa aberta, abra a **Conversa livre**. Em **App** ou em **Arquivos**, clique em **Retomar experimento**. Aguarde o indicador **Worktree isolado**. A troca encerra as sessões ACP, o Chrome integrado e o servidor gerenciado da pasta anterior. O agente e os comandos de projeto passam a usar a cópia, com o perfil de Design System salvo nela. Use **Rodar projeto** para preparar as dependências e iniciar o servidor ali, com as aprovações habituais. Na cópia, a lista de tarefas não aparece.
2. Escolha **Aplicar no projeto original** ou **Descartar worktree**. Revise os caminhos e confirme. Se a diferença mudar durante a revisão, refaça a conferência. Ao aplicar, uma edição concorrente no mesmo arquivo da pasta original bloqueia a gravação. O Braid aplica a diferença nos arquivos locais, sem criar commit ou fazer stage. Ao descartar, a pasta original fica intacta. Ambas as ações removem o worktree e os pontos de restauração dele.

**Descartar worktree** também funciona na pasta original, sem retomar o experimento, mesmo quando um perfil inválido impede a retomada. A sessão e o servidor da pasta original continuam ativos.

O experimento fica em `dev.braid.app/experiments-v1`: a cópia, o repositório privado criado com ela e o registro do estado inicial. O histórico e os remotos da pasta original não estão ali. O Braid não executa comandos Git para retomar, aplicar ou descartar. O isolamento separa as árvores de arquivos. Agentes, scripts e servidores iniciados com sua autorização continuam sendo programas locais.

Se a revisão falhar, o Braid bloqueia **Aplicar no projeto original**. Corrija o problema indicado e tente de novo. Para abandonar a cópia mesmo assim, escolha **Descartar worktree** e confirme **Descartar sem revisão**. Essa ação exclui definitivamente as alterações da cópia. O Braid verifica a identidade do worktree antes de removê-lo.

### Quais arquivos entram

Os pontos de restauração e os experimentos consideram arquivos regulares com caminhos UTF-8 válidos, inclusive os ainda sem rastreamento. O Braid não interpreta regras de `.gitignore`. Pastas ocultas, links simbólicos, dependências em `node_modules`, saídas comuns de compilação e testes, arquivos `.fig`, arquivos de ambiente e nomes comuns de chaves e credenciais ficam de fora. Entre os arquivos ocultos, apenas `.gitignore`, `.gitattributes`, `.editorconfig`, `.prettierrc` e `.eslintrc` entram. Arquivos excluídos desse escopo que forem criados no experimento serão perdidos ao encerrá-lo, inclusive ao aplicar.

O worktree inclui também `.braid/design-systems.json` após validar a configuração e o perfil ativo. Alterações nesse arquivo aparecem na revisão. Se ele também tiver mudado na origem, a aplicação inteira será bloqueada. Descartar mantém os perfis da origem. Os demais arquivos de `.braid/` ficam de fora, e os pontos de restauração por pedido continuam sem incluir essa pasta.

O limite por leitura é de 50 mil entradas e 256 MiB de conteúdo elegível. Se a leitura inicial falhar, o pedido de Tarefas é interrompido. Se a leitura final falhar, o chat avisa que o ponto ficou indisponível. Confira o projeto antes de continuar.

## Conferir três larguras lado a lado

No **App**, abra a rota local e clique em **Prévias lado a lado**. As prévias de celular, tablet e desktop começam com 390, 768 e 1440 px de largura. Ajuste as larguras de 240 a 1920 px e clique em **Aplicar**. A grade acompanha a URL local da aba principal e atualiza as imagens enquanto está visível.

Cada coluna usa um perfil temporário independente do Chrome. Sessão de login, rolagem e estado de interação podem diferir da aba principal. Clique em **Tela única** para interagir, inspecionar, capturar para o Canvas ou comparar com a seleção do Figma em 1×. A grade mantém as dimensões e a rolagem da aba compartilhada.
