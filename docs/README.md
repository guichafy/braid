# Documentação do Braid

Índice da documentação técnica, decisões de produto e histórico do repositório.

## Referências ativas

- [README.md](../README.md) ([PT-BR](../README.pt-BR.md)) — visão geral compacta do produto, fluxo principal e comandos essenciais.
- [Identidade do Braid](identidade.md) — símbolo, paleta, tipografia e identificadores do aplicativo.
- [guia-de-uso.md](guia-de-uso.md) — comportamento detalhado de projetos, templates, Designer, protótipos com avisos de compatibilidade, overlays, rolagem aninhada, simulação de dispositivos, prévia fixa, apresentação em tela cheia e [exportação em HTML](guia-de-uso.md#exportar-em-html), estilos de fundo legados, copiar/colar com o Figma, Design Systems, Code Connect e Componentes.
- [Revisão de plugins](guia-de-uso.md#revisar-um-plugin) — [limpeza de versões sem uso](code-e-agente.md#dados-do-conjunto), limite de fontes, conflitos de nome na aprovação de MCPs, novas tentativas após falhas de conexão, [comparação de comandos em atualizações](guia-de-uso.md#atualizar-um-plugin), campos ignorados, endereços de MCP que dependem de variáveis e [falhas de leitura por fonte](guia-de-uso.md#explorar-e-instalar).
- [tarefas.md](tarefas.md) — conversa por tarefa, agentes de Design, Apresentação e Código, apresentações em `.slides.fig`, acessos por agente, arquivos e camadas como contexto, versões de anexos, retomada de pedidos, worktrees paralelas, conflitos e revisão do commit local.
- [code-e-agente.md](code-e-agente.md) — fluxo em Tarefas, navegador Chrome compartilhado, Fast Refresh, comparação visual 1×, skills, sessão ACP, agentes multi-provedor (**Devin CLI**, **Claude Code**, **Codex**), [oferta do padrão em monorepos e projetos de equipe](code-e-agente.md#conexão-por-perfil), [avisos de falha de MCP e instalação do Node.js](code-e-agente.md#quando-um-item-fica-fora), [retomada da conversa](code-e-agente.md#continuar-uma-conversa), fila, perguntas do agente e imagens, permissões, sandbox do Devin e limites.
- [Contexto compacto](contexto-compacto.md), [correspondências no projeto](correspondencias-do-projeto.md) e [comparação de alterações](comparar-alteracoes.md) — implementação de telas e atualizações por baseline da camada original.
- [Temas e fórmulas](temas-e-formulas.md) — importação de CSS, contraste e variáveis calculadas.
- [Comandos e diagnóstico](comandos-e-diagnostico.md) — atalhos, provedores e pedidos em etapas.
- [Grid e protótipos](grid-e-prototipos.md) — trilhas, controles interativos, ações condicionais, arraste e Smart Animate com transições direcionais.
- [cli-e-mcp.md](cli-e-mcp.md) — inspeção, auditoria e exportação de arquivos locais sem janela, acesso externo e histórico MCP.
- [Da prévia local ao Canvas](codigo-para-canvas.md) — captura editável e sincronização por MCP no chat de Design.
- [Inspeção e diagnósticos do Chrome](inspecao-e-diagnosticos.md) — seletor de elementos, congelamento e resumo de erros.
- [Pontos de restauração, experimentos antigos e prévias](iteracao-em-code.md) — reversão por pedido, como aplicar ou descartar um experimento de uma versão anterior e grade responsiva.
- [testes-e-qualidade.md](testes-e-qualidade.md) — [seleção de testes por impacto](testes-e-qualidade.md#validação-local-por-impacto), suítes automatizadas, [cofre nos três sistemas](testes-e-qualidade.md#cofre-nos-três-sistemas), manutenção de fixtures/snapshots, Semgrep e testes de compatibilidade local.
- [Fontes locais e quebras de linha](fontes-locais.md) — substituições, métricas e formatação do texto editado ao salvar em `.fig`.
- [Desempenho do Canvas](desempenho-canvas.md) — histórico compartilhado, atualizações incrementais e medições com 10 mil camadas.
- [AGENTS.md](../AGENTS.md) — índice do harness de engenharia, regras globais, mapa de `AGENTS.md` por módulo e catálogo de skills em `.agents/skills/`.
- [product-decisions.md](product-decisions.md) — decisões permanentes de produto e invariantes comportamentais que devem ser preservadas em evoluções futuras.
- [storybook-workbench-preview.md](storybook-workbench-preview.md) — histórico do Workbench e orientações para o inspetor de **Vínculos**. Para usar a galeria, consulte a [biblioteca de componentes](guia-de-uso.md#componentes-react-do-projeto).
- [analise-tecnica-2026-12-21.md](analise-tecnica-2026-12-21.md) — análise técnica de dívidas, riscos e lacunas de teste priorizadas.

## Especificações e planos

- [Objetivo do Braid: do design à operação](superpowers/specs/2026-12-30-objetivo-do-braid-design.md) — rumo do produto, aprovado: tarefas com Git local e GitHub opcional, apresentações, publicação e operação, com a ordem dos quatro projetos e os pontos em aberto.
- [Fio completo](superpowers/specs/2026-12-30-fio-completo-design.md) — especificação, aprovada, das tarefas com Git local, do GitHub opcional e da publicação no GitHub Pages, em três etapas.
- [Tarefas com Git local](superpowers/plans/2026-12-30-tarefas-git-local.md) — plano da etapa 1 do fio completo, aprovado, em cinco PRs: Git no projeto, cópia da tarefa, commits por pedido, conclusão na branch local e a visão **Tarefas**.
- [Tarefas com GitHub](superpowers/plans/2027-01-01-tarefas-github.md) — plano da etapa 2 do fio completo, aprovado, em cinco PRs: conta do GitHub CLI, ligação do projeto, issue, PR e merge da tarefa, a interface e o uso real.
- [Tema shadcn/ui com escolha guiada e personalização avançada](superpowers/specs/2026-12-26-tema-shadcn-design.md) e [plano de implementação](superpowers/plans/2026-12-26-tema-shadcn.md) — decisões e validação da prévia, escolha e personalização de temas, favoritos e componentes reais.
- [RFC de colaboração P2P](colaboracao-p2p.md) — proposta de sincronização de operações entre editores.

- [Plugins e MCP do agente](superpowers/specs/2026-12-27-plugins-do-agente-design.md) e [plano de implementação](superpowers/plans/2026-12-27-plugins-do-agente.md) — especificação e plano em seis PRs, já implementados: o formato dos pacotes, o isolamento da sessão e a aba **Plugins**, o aviso no chat e o MCP do Braid com menos tools, a edição do padrão de cada Design System, os plugins de terceiros e a inclusão à mão, com as chaves no cofre do sistema. Consulte as [regras de chaves para MCPs do repositório](code-e-agente.md#chaves-de-mcps-do-repositório) e [como o Braid escolhe o código que recebe a chave e limpa os downloads do npm](code-e-agente.md#chaves-dos-mcps). Veja [como usar variáveis nos argumentos de um MCP](guia-de-uso.md#variáveis-nos-argumentos-de-um-mcp) e [como a revisão distingue a escolha do ambiente de execução de um comando](guia-de-uso.md#informar-a-chave-de-um-mcp).
- [Visões Designer e Tarefas](superpowers/specs/2026-12-26-visoes-designer-desenvolvedor-design.md) — especificação, com a etapa 1 implementada e a etapa 2 pendente, para usar o mesmo projeto pelo Canvas ou direto pelo app em execução, com criação pelo código e templates de tela.
- [Visões Designer e Tarefas, etapa 1](superpowers/plans/2026-12-26-visoes-designer-desenvolvedor-etapa-1.md) — plano, já implementado, das visões, do app já rodando, da criação pelo código e do tema sem abrir o Canvas.
- [Seleção de contexto no chat do agente](superpowers/specs/2026-12-25-selecao-contexto-agente-design.md) — busca e navegação por categorias na `Biblioteca.ds.fig` e nos demais arquivos abertos.
- [superpowers/specs/2026-12-25-catalogo-registries-design.md](superpowers/specs/2026-12-25-catalogo-registries-design.md) — especificação, já implementada, do foco em shadcn/ui, navegação de registries e apps em Base UI.
- [superpowers/plans/2026-12-25-catalogo-registries.md](superpowers/plans/2026-12-25-catalogo-registries.md) — plano de implementação do catálogo de registries e app em Base UI.
- [superpowers/specs/2026-12-25-shadcn-figma-design-system-design.md](superpowers/specs/2026-12-25-shadcn-figma-design-system-design.md) — especificação, já implementada, da biblioteca nativa shadcn/ui em `.fig`, modos multi-coleção, propriedades de componente e temas.
- [superpowers/plans/2026-12-25-shadcn-figma-design-system.md](superpowers/plans/2026-12-25-shadcn-figma-design-system.md) — plano de implementação da biblioteca nativa shadcn/ui e ferramentas MCP.
- [superpowers/specs/2026-12-25-shadcn-cli-skills-mcp-design.md](superpowers/specs/2026-12-25-shadcn-cli-skills-mcp-design.md) — especificação, já implementada, da CLI do shadcn, das skills e dos MCPs por Design System.
- [superpowers/specs/2026-12-24-criar-e-rodar-projeto-design.md](superpowers/specs/2026-12-24-criar-e-rodar-projeto-design.md) — especificação, já implementada, para criar projetos web executáveis e rodá-los com um clique, com o que ficou pendente.
- [superpowers/specs/2026-12-21-prototipo-fase-2-design.md](superpowers/specs/2026-12-21-prototipo-fase-2-design.md) — especificação da fase 2 de protótipos interativos.
- [superpowers/specs/2026-12-21-prototipo-fase-3-design.md](superpowers/specs/2026-12-21-prototipo-fase-3-design.md) — especificação da fase 3 de protótipos interativos.
- [superpowers/plans/2026-12-24-criar-e-rodar-projeto.md](superpowers/plans/2026-12-24-criar-e-rodar-projeto.md) — plano de implementação para criar e rodar projetos web.
- [superpowers/plans/2026-12-21-prototipo-componentes-interativos.md](superpowers/plans/2026-12-21-prototipo-componentes-interativos.md) — plano de implementação de componentes interativos no protótipo.
- [superpowers/specs/2026-12-24-multi-agent-acp-design.md](superpowers/specs/2026-12-24-multi-agent-acp-design.md) — especificação da integração ACP multi-agente (Devin CLI, Claude Code e Codex).
- [superpowers/plans/2026-12-24-multi-agent-acp.md](superpowers/plans/2026-12-24-multi-agent-acp.md) — plano de implementação da integração ACP multi-agente.

## Arquivo histórico

- [archive/handoff-2026-12-21.md](archive/handoff-2026-12-21.md) — snapshot histórico de handoff (21/12/2026), mantido apenas para contexto de investigações anteriores (ex.: diagnóstico do histórico CDP no Chrome).
