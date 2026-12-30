# Comandos e configuração do agente

Pressione **⌘K** no macOS ou **Ctrl+K** em outros sistemas. A lupa na barra superior também abre a paleta. Busque por palavra ou área, use as setas e confirme com Enter. Esc cancela. A paleta respeita a área, a seleção atual, os diálogos e o bloqueio de ações durante um turno.

Com ⌘ ou Ctrl, as teclas de 1 a 7 abrem Canvas, Protótipo, Tokens, Arquivos, App, Componentes e Vínculos. A vírgula abre as configurações. No Canvas, S salva o documento, Z desfaz e Shift+Z refaz. Os campos de texto mantêm a edição nativa.

## Diagnóstico

Abra **Configurar agente**, escolha o provedor e clique em **Diagnóstico**. O teste abre a sessão em uma pasta temporária, sem carregar o projeto nem enviar um pedido ao modelo. Revise o executável e os argumentos antes de testar, especialmente no provedor personalizado. O teste não baixa nada: se faltar o que o Claude Code ou o Codex precisa, salve a configuração para o Braid instalar e teste de novo. O simulador dispensa login.

O resultado distingue o login local da CLI, a sessão ACP v1 e a ponte MCP. O login usa o código de saída do comando de status da CLI instalada. Um adaptador com credencial própria pode aceitar a sessão mesmo sem login local. No Codex, **Login no Braid** mostra a [conta usada pelo app](code-e-agente.md#entrar-no-codex), e não a do terminal. Com uma chave de API, esse login é dispensado. As pastas convencionais de instalação aparecem por nome e as demais entram apenas na contagem. Só a parte numérica da versão anunciada pelo agente é exibida. O Braid inicia a ponte temporária sem escrita, negocia o protocolo, lista as ferramentas e consulta os frames de um workspace vazio. Não reutiliza as sessões de Designer ou Desenvolvedor.

## Pedidos em três etapas

Nas sugestões do chat, escolha **Criar em três etapas** ou **Implementar em três etapas** (em **Desenvolvedor**, com o chat vazio, ela aparece quando há uma tela do Canvas anexada). Revise o texto antes de enviar. **Remover etapas** mantém o rascunho. A opção vale para um pedido e usa um turno ACP, com o mesmo controle de permissões, histórico e cancelamento.

No Canvas, o agente planeja o Auto Layout, compõe conteúdo e instâncias e revisa a geometria com o linter ou a auditoria de cobertura disponível. Em Desenvolvedor, mapeia componentes e tokens, implementa por blocos e confere a montagem. A comparação 1× exige seleção anexada e prévia compartilhada. O simulador mostra o plano, trabalha com dados locais e informa a pendência de verificação visual.
