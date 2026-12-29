# Plugins e MCP do agente

- **Data:** 27/12/2026
- **Situação:** aprovado em 27/12/2026 e ajustado no mesmo dia com o resultado das verificações iniciais. Implementado em 29/12/2026, nos seis PRs do plano. O PR 6 é o que traz esta atualização.
- **Plano:** [seis PRs](../plans/2026-12-27-plugins-do-agente.md).
- **Reúne:** o desenho da aba **Plugins** e o do MCP do Braid enxuto, escrito em outra conversa. Este documento vale no lugar dos dois.
- **Substitui:** a sub-aba **Skills e MCPs** e a decisão 3 (skills e MCPs por Design System) de [CLI, skills e MCPs do shadcn](2026-12-25-shadcn-cli-skills-mcp-design.md).

## O que você decidiu

| Assunto | Decisão |
| --- | --- |
| Configuração do agente | O Braid decide tudo o que o agente usa, sem herdar a configuração pessoal |
| Sub-aba | **Skills e MCPs** vira **Plugins**, com skills e MCPs avulsos ainda configuráveis. O rótulo **Catálogo** sai |
| Hooks | Vêm ligados com o plugin |
| Itens do repositório | Só entra o que você incluir |
| MCP do Braid | Um só, com menos tools, voltado ao Figma e à integração com o app |
| Padrão do Design System | Vale neste computador e é editado em uma tela em **Configurações**. O projeto pode mudar o seu conjunto sem afetar os outros |
| Skill do shadcn | Vai só pelo plugin, sem cópia no repositório |
| Projeto aberto com shadcn/ui | O chat mostra um aviso com **Conectar**. Nada é baixado sem o clique |
| Orientações do Braid | Vão no texto da sessão. O `AGENTS.md` continua opcional |
| Desligar o MCP do Braid | Um botão por projeto. No Designer, fica sempre ligado |
| Codex | Usa uma pasta do Braid, com login separado |
| Devin com configuração no repositório | O Braid mostra o que encontrou e só conecta com o seu aceite. Se algo mudar, pergunta de novo |
| Escopo | Uma entrega só, com plugins de terceiros e **Adicionar** à mão |
| Integração | Um plano, com vários PRs pequenos e em ordem |

O restante é detalhamento meu. **(proposta)** marca o que mais muda o uso e merece conferência.

## Intenção

Plugin é o formato em que os agentes de código distribuem recursos: um pacote com skills, MCPs, comandos, subagentes e hooks. Hoje o Braid só conhece skills e MCPs soltos. Ele também promete controlar a sessão, mas o agente continua lendo a configuração pessoal da máquina.

Além disso, o MCP do Braid repete o que o shadcn já oferece. Em um pedido de tabela, a captura mostra cinco tools do Braid e nenhuma do shadcn, em uma lista cortada no início e no fim. O Braid deve preencher as lacunas entre as integrações, não competir com elas.

A pessoa deve abrir **Desenvolvedor → Componentes → Plugins**, instalar um plugin feito para o Claude Code e saber exatamente o que o agente recebe.

### Objetivos

1. Instalar plugins dos marketplaces existentes, sem um formato próprio do Braid.
2. Ligar e desligar cada item de um plugin.
3. Manter skills e MCPs avulsos, com os mesmos controles.
4. Entregar ao agente só o conjunto da tela, sem tocar na configuração pessoal nem no repositório.
5. Mostrar esse conjunto por agente, inclusive o que ele não aceita.
6. Em um pedido sobre componentes, o agente usa a stack do shadcn. Em um pedido sobre uma tela ou os tokens do Figma, usa o Braid.
7. Configurar o padrão uma vez por Design System e aproveitá-lo nos projetos.

### Fora do escopo

- Publicar ou editar plugins pelo Braid.
- Marketplaces privados e fontes fora do GitHub.
- Levar plugins para a sessão de **Designer**. Ela passa a ser isolada, mas não recebe nenhum.
- Atualizar plugins de terceiros sozinho.
- Reduzir as tools do Designer. A lista dele, de 39 tools, não muda.
- Ações do app no MCP, como iniciar o servidor ou abrir uma página na prévia.
- Editar o Canvas pelo Desenvolvedor.

### O que tornaria o resultado ruim

- A tela dizer que algo ficou de fora e o agente receber mesmo assim.
- Um repositório clonado executar um hook ou MCP que ninguém incluiu.
- Um plugin mudar de conteúdo sem nova revisão.
- Perder o login do agente por causa do isolamento.
- Retirar tools do Braid e deixar o projeto sem o shadcn conectado.
- Perder informação do Figma que hoje chega ao agente.

## O que foi verificado

Medido em 27/12/2026, em uma pasta temporária, com os adaptadores que o app fixa (`claude-agent-acp@0.119.2` e `codex-acp@2.16.1`), Codex 0.180.0 e Devin 3000.18.13.

| Observação | Consequência |
| --- | --- |
| O app não envia `settingSources`, e o adaptador do Claude Code assume `user`, `project` e `local` | A configuração pessoal é herdada hoje: a sessão de teste recebeu comandos de seis conjuntos pessoais |
| Com `settingSources: []` e `plugins`, a sessão recebeu a skill, o comando e o subagente do plugin de teste, e o hook rodou. O login continuou valendo | O caminho escolhido funciona no Claude Code |
| Mesmo com `settingSources: []`, os conectores da conta claude.ai, como Gmail, chegaram à sessão. Com `strictMcpConfig: true`, saíram, e o MCP enviado pelo ACP continuou | `strictMcpConfig` é obrigatório |
| `strictMcpConfig` também ignora os MCPs dos plugins. `skipMcpDiscovery` carrega o plugin sem eles | O Braid envia cada MCP pelo ACP, o que permite ligar um a um |
| Sem a origem `project`, o Claude Code não lê `CLAUDE.md`. Confirmado em um terminal comum, com o arquivo pessoal e o do repositório | As instruções do projeto precisam ser entregues pelo Braid |
| No Codex, desligar tudo por `CODEX_CONFIG` ou pela linha de comando não bastou. O pedido capturado na saída do adaptador ainda trazia skills de plugins e o `AGENTS.md` pessoal | Esse caminho foi descartado |
| Com um `CODEX_HOME` próprio e as skills de `~/.agents/skills` desligadas nele, o pedido trouxe só as 4 skills nativas e a enviada pelo teste. O `AGENTS.md` do repositório entrou ou saiu conforme `project_doc_max_bytes` | O Codex precisa de uma pasta do Braid, que tem login próprio |
| Mesmo com `CODEX_HOME` próprio, o adaptador do Codex marca como confiável um projeto sem decisão gravada. O MCP de `.codex/config.toml` iniciou em `session/new` | A pasta aberta é marcada como `untrusted`, pelo caminho real. Com isso, nada do repositório nem das pastas acima chegou |
| Com `project_doc_max_bytes` ligado, um `AGENTS.override.md` substituiu o `AGENTS.md`, e os das pastas acima, até a raiz do Git, entraram juntos | O Codex não lê arquivos de instrução. O Braid envia o texto aprovado em `systemPrompt`, que chegou ao pedido |
| Com a pasta própria vazia, o Codex abriu o navegador, a pessoa entrou na conta e a sessão respondeu | O login separado funciona, uma vez por pasta |
| A memória automática do Claude Code chegou ao modelo com `settingSources: []` | `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` a retira |
| O login do Claude Code por `apiKeyHelper` ou por `env` em `settings.json` deixa de valer com o isolamento | A pessoa usa `claude login` no terminal ou informa `ANTHROPIC_API_KEY` em **Configurações**. Outras variáveis não têm campo lá |
| Ao abrir a sessão, e sem perguntar, o Devin roda MCPs e hooks de `.devin` e `.cognition`, da pasta aberta até a raiz do Git. Ele também baixa e executa os plugins de `requiredPlugins` | Não há opção que impeça. A conexão passa a pedir o seu aceite |
| Medido em 28/12/2026, com `devin --sandbox --process-model in-process acp` e a pasta de configuração própria: a sessão abre, o login e as skills funcionam, e a configuração pessoal fica fora. O MCP e o hook do repositório rodam | O `--sandbox` roda neste computador e só restringe os comandos do agente. Para o isolamento e o aceite, ele é igual ao Devin sem a opção. O conjunto continua sem ser enviado |
| No Devin, `permissions.allow` do repositório e uma skill com `allowed-tools` liberam comandos sem pergunta | Entram no mesmo aceite |
| O Devin aceita `systemPrompt` e o ignora. O texto no início do primeiro pedido funciona | É por ali que ele recebe as instruções incluídas |
| O Codex recebeu uma skill por `additionalDirectories`, em `<pasta>/.agents/skills` | É o meio de entregar skills a ele |
| No Devin, uma pasta de configuração própria removeu os MCPs e as skills de outros agentes e manteve o login. Continuaram as skills de `~/.agents/skills`, os subagentes de `~/.agents/agents`, as regras de `~/.devin` e o plugin da conta | O isolamento do Devin é parcial, e a tela precisa dizer isso |
| O marketplace oficial da Anthropic tem 316 plugins em um único `marketplace.json`. 260 apontam para outro repositório, 55 para uma pasta do próprio e 1 para um comando | A busca lê um arquivo por fonte. O conteúdo de cada plugin só é consultado em **Revisar** |
| Medido em 28/12/2026, com um servidor local que exige a credencial: o MCP e a CLI do shadcn 4.24.1 a leem de `.env.local`, na pasta aberta. O MCP foi iniciado também pelo app, no Claude Code e no Devin | Registries privados funcionam pelo MCP, e a tela não precisa de aviso. Um monorepo com o arquivo em outra pasta não foi testado |

No código atual:

| Observação | Consequência |
| --- | --- |
| A ordem de consultar o Braid está nas instruções do servidor MCP, no texto do pedido, na orientação de shadcn e no `AGENTS.md` dos projetos criados | Os quatro mudam juntos |
| Os MCPs do perfil só conectam sozinhos em projetos criados pelo Braid | É a causa provável de o shadcn não aparecer na captura. Não foi confirmada naquele projeto |
| Dois botões citam `audit_ds_coverage`, e o simulador consulta `get_active_design_system` | Mudam antes de as tools saírem |
| O texto do Designer cita `get_active_design_system` e `get_shadcn_context` | A lista de tools passa a ser por área. Nada é apagado do servidor |
| **Configurações** tem uma opção global para anexar o MCP do Braid, que vale também para o Designer e a prévia de templates | Ela sai, porque duplicaria o botão por projeto |
| O acesso pela CLI tem lista própria, com dez tools de leitura | Não muda, porque é um contrato público |

A documentação do shadcn ([skills](https://ui.shadcn.com/docs/skills), [MCP para registries](https://ui.shadcn.com/docs/registry/mcp) e [MCP](https://ui.shadcn.com/docs/mcp), lidas em 27/12/2026) trata skill e MCP como complementares: a skill traz o contexto do projeto e as regras de composição, e o MCP busca e instala itens de registries.

As medições de isolamento estão em `scripts/check-agent-isolation.mjs`. O script termina com `FALHOU` na configuração do repositório no Devin, que é o caso do aceite.

## Caminhos considerados

### Entrega ao agente

1. **O Braid monta o plugin de cada sessão (escolhido).** Guarda a versão fixada nos dados do app e prepara uma cópia só com os itens ligados. Permite escolher item por item e preserva a máquina e o repositório. Em troca, o app precisa entender o formato.
2. **Gerenciador de cada agente.** `claude plugin install`, `codex plugin add` e `devin plugins install` exigem menos código, mas alteram a configuração pessoal, não separam os itens e diferem entre si.
3. **Gravar no repositório.** É o que acontece hoje com as skills. Suja o projeto e contraria a regra de só entrar o que foi incluído.

A escolha foi minha, dentro da delegação feita ao aprovar o mockup.

### MCP do Braid

1. **Mudar só as instruções.** É rápido, mas as tools repetidas continuam visíveis.
2. **Um único MCP, só com o essencial (escolhido).** Na falta do shadcn, o app oferece a conexão, e o agente usa a CLI.
3. **Dois MCPs, um para o Figma e outro para o app.** Criaria dois processos por sessão sem resolver a repetição.

## A tela

A barra de **Componentes** perde o rótulo **Catálogo** e começa direto nas sub-abas. A região continua se chamando **Componentes** para leitores de tela.

A sub-aba **Plugins** tem três visões, o botão **Adicionar** e uma barra de mudanças pendentes.

### Instalados

- **Plugins:** uma linha por plugin, com botão, resumo do conteúdo, origem e versão. Ao expandir, cada item tem o seu botão. O plugin com itens desligados mostra “3 de 4 itens ativos”.
- **Skills e MCPs avulsos:** a mesma linha, sem itens internos.
- **Encontrados no repositório:** skills de `.claude/skills` e `.agents/skills`, MCPs de `.mcp.json`, hooks de `.claude/settings.json` e as instruções de `CLAUDE.md` e `AGENTS.md`. Nada vem incluído, nem as instruções dos projetos criados pelo Braid.
- O rodapé diz se o projeto segue o padrão do Design System, está personalizado ou ainda não foi conectado. **Ver padrão** abre **Configurações**, e **Voltar ao padrão** desfaz a personalização.

Ligar um plugin liga todos os itens, inclusive os hooks. Se dois itens ativos trouxerem um MCP com o mesmo nome, ligar um desliga o outro.

Dois itens vêm **Incluídos no Braid**:

- **shadcn/ui**, um plugin com a skill e o MCP oficiais. A skill funciona sem internet. O MCP usa `npx --yes shadcn@4.24.1 mcp`, com versão fixa em vez de `@latest`, porque a aprovação vale para um pacote exato.
- **Braid**, o MCP do próprio app, ligado de início. Desligado, ele não entra na sessão do Desenvolvedor, e o texto deixa de citar as tools dele. **O que o agente recebe** também lista o Chrome DevTools quando a prévia é compartilhada, sem botão, como hoje.

### Explorar

Busca única, filtro por **Plugins**, **Skills** e **MCPs** e as fontes em **Gerenciar fontes**, fechadas por padrão. As cinco fontes atuais continuam, e a oficial de plugins da Anthropic entra como sexta.

### Revisar

Nenhuma instalação acontece sem esta tela. Ela mostra:

- origem, versão e commit;
- cada item, com botão;
- o comando exato ou o endereço de cada MCP;
- os hooks em um quadro próprio, ligados, com o evento, o comando e o aviso de que rodam sem passar pela aprovação do agente;
- o que cada agente recebe;
- os alertas de segurança que o catálogo já traz e os comandos que uma skill libera sem perguntar ou executa ao carregar, como faz a do shadcn. O plugin incluído no app mostra o mesmo nos detalhes;
- os tipos que o Braid não usa, como LSP, monitores, temas e executáveis, citados pelo nome e retirados da cópia.

Confirmar aprova aquele conteúdo exato. Uma versão nova volta para a revisão, com os hooks e MCPs que mudaram em destaque.

### Adicionar

Plugin, skill, MCP ou fonte. Um MCP pode ser um pacote npm ou um servidor remoto por HTTPS. Todos passam por **Revisar**, menos a fonte, que mantém a prévia atual. A chave de um MCP é informada depois, na linha dele em **Instalados**, e fica no cofre do sistema.

### O que o agente recebe

Lista o conjunto da próxima conexão no agente escolhido e o que fica de fora: a configuração pessoal, os itens do repositório não incluídos e os tipos que aquele agente não aceita. No Devin, avisa que skills e subagentes de `~/.agents`, regras de `~/.devin` e plugins da conta ainda podem chegar.

Nesta versão, comandos, subagentes e hooks só são entregues ao Claude Code. É uma escolha de escopo: Codex e Devin têm recursos parecidos, com formatos e regras próprios.

### Padrão do Design System

Fica em **Configurações**, que abre com ou sem projeto. Usa os mesmos componentes da aba, inclusive **Explorar**, **Revisar** e **Adicionar**.

```
Configurações
┌───────────────┬──────────────────────────────────┐
│ Agente        │ Padrão do Design System          │
│ > Design      │ [ shadcn/ui ▾ ]                  │
│   Systems     │ Vale para os projetos deste      │
│               │ computador que seguem o padrão.  │
│               │ shadcn/ui                 [ on ] │
│               │ Braid                   [ on ] │
│               │ + Adicionar                      │
└───────────────┴──────────────────────────────────┘
```

As mudanças são gravadas na hora, como já acontece com o editor de código, e não dependem de **Salvar**.

- Um projeto novo nasce com o padrão, já conectado, porque a criação mostra o que será usado.
- Mudar um item no projeto o torna personalizado e não afeta os outros.
- O botão do MCP do Braid e os itens do repositório são escolhas próprias do projeto. Eles não o tornam personalizado, e uma atualização do padrão não os altera. Para o Braid, o padrão define só o valor inicial.
- Se o padrão mudar, o projeto não personalizado acompanha na próxima conexão. A barra de mudanças avisa se houver uma sessão aberta.
- O personalizado recebe um aviso com o que perderá e escolhe **Atualizar** ou **Manter as minhas mudanças**. **(proposta)** A rejeição vale para aquela atualização, e a próxima avisa de novo.
- Um hook, um MCP ou uma versão nova é aprovado uma vez no padrão. **(proposta)** Se uma versão do Braid trouxer um pacote novo, o padrão anterior continua valendo até essa aprovação.

### Aviso no chat do Desenvolvedor

Aparece quando o projeto usa shadcn/ui, o agente é local e o projeto ainda não foi conectado neste computador:

```
Este projeto usa shadcn/ui
Conecte a skill e o MCP oficiais para o agente consultar
componentes e registries. O npx baixa shadcn@4.24.1.

[ Conectar ]   [ Ver detalhes ]   [ Agora não ]
```

- **Conectar** faz o mesmo que a ação da aba: o projeto passa a o padrão do Design System, e o agente é reconectado, mantendo o chat. Se o padrão tiver outros itens, o aviso os cita antes do clique.
- **Ver detalhes** abre **Plugins**.
- **Agora não** guarda a escolha neste projeto. A opção continua em **Plugins**.
- Se o MCP não iniciar, o aviso informa a falha e oferece **Tentar de novo**. O pedido segue com a skill e a CLI.

O MCP do Braid não depende deste aviso, porque não baixa nada. Um repositório clonado que já traga uma personalização também passa pelo aviso. Nesse caso, **Conectar** mantém a personalização, e os itens ainda não aprovados neste computador ficam em **Precisa de revisão**.

**(proposta)** Quando houver instruções ou outros itens do repositório fora da sessão, uma linha discreta informa, por exemplo, “AGENTS.md não incluído” e leva a **Encontrados no repositório**. Isso vale também para os projetos criados pelo Braid, cujo `AGENTS.md` traz regras de API e de dados de exemplo.

### Projeto ainda não conectado

Um projeto aberto, e não criado, pelo Braid neste computador começa assim, com qualquer Design System.

- No topo de **Plugins**, a ação **Usar o padrão do shadcn/ui** (ou do Design System ativo) lista o que será enviado e conecta o projeto. O **Conectar** do chat é um atalho para ela.
- Até lá, os itens do padrão aparecem como **Não enviado**, sem botão de ligar. A visão **O que o agente recebe** também não os lista.
- Conectar não personaliza o projeto. Ele só passa a ser personalizado quando a pessoa muda um item depois.
- O botão do MCP do Braid e os itens de **Encontrados no repositório** funcionam antes disso. Mudá-los não conecta o restante, e a escolha é mantida ao conectar.
- Depois de **Agora não**, essa ação continua disponível.

### Repositório com configuração do Devin

Aparece antes de conectar o Devin, em qualquer área, quando há `.devin` ou `.cognition` entre a pasta aberta e a raiz do Git, ou uma skill de `.agents/skills` que libera comandos:

```
Este repositório configura o Devin
O Devin executa estes itens ao conectar, sem perguntar:

.devin/config.json      1 MCP, 2 hooks
.devin/hooks.v1.json    1 hook
.agents/skills/deploy   libera comandos

[ Conectar mesmo assim ]   [ Agora não ]
```

- O aceite vale para aquele conteúdo, neste computador. Uma mudança pergunta de novo na próxima conexão.
- Se houver `requiredPlugins`, o aviso diz que o Devin baixa e executa plugins, e que o conteúdo deles pode mudar sem nova pergunta.
- **Agora não** mantém o agente desconectado. Os outros agentes não são afetados.
- Vale também com `--sandbox` e para um **Personalizado** cujo programa seja `devin`. Um script com outro nome não é reconhecido.
- A lista veio da versão 3000.18.13. O aviso considera as pastas inteiras, porque uma versão nova do Devin pode ler outros arquivos.

### Barra de mudanças

Compara o conjunto atual com o que foi enviado na última conexão e oferece um único **Reconectar**. Reconectar mantém o chat visível, como hoje.

### Situações

| Situação | Comportamento |
| --- | --- |
| Desconectado | A barra oferece **Conectar agente** |
| Sem repositório | É possível explorar, mas não instalar |
| Devin na nuvem ou em sandbox | O conjunto não é enviado, e a tela explica. Em sandbox, o isolamento e o aceite do repositório valem como no Devin local |
| Codex sem login na pasta do Braid | A tela explica o motivo e oferece entrar na conta. Quem usa chave de API não precisa |
| Agente **Personalizado** | Recebe só os MCPs. A tela avisa que o Braid não controla a configuração dele |
| Fonte indisponível | Vale o último catálogo guardado |

### O que sai

- A escolha de recursos para evitar na sessão, que só orientava o agente. O botão do item passa a valer de verdade.
- **Conectar automaticamente os MCPs do perfil** e a confirmação a cada sessão. A revisão aprova a versão exata, e o botão ligado basta.
- As verificações aprendidas, que ficam só no chat, em **Skills**.
- A opção global de anexar o MCP do Braid, em **Configurações**.
- A seção do Braid no `AGENTS.md` dos projetos novos. Os existentes não são alterados, e o botão **Atualizar instruções**, previsto no outro desenho, deixa de ser necessário.
- A regra **Já configurado no agente**, também do outro desenho. O MCP pessoal é ignorado nos três agentes conhecidos, então o Braid sempre envia o seu. No **Personalizado**, que o Braid não controla, pode haver um repetido.

## O MCP do Braid

### Quem responde pelo quê no Desenvolvedor

| Assunto | Dono |
| --- | --- |
| Configuração do projeto, componentes instalados, regras de composição, tema em código | Skill e CLI do shadcn |
| Buscar, ver e instalar itens de registries | MCP do shadcn |
| Página aberta, console e rede | Chrome DevTools |
| Telas, imagens e tokens do `.fig`, vínculos com o código, comparação com o desenho | Braid |

### As tools

De 21 para 8 no Desenvolvedor. A lista é fixa e não depende do que mais está conectado.

| Fica | Para quê | Absorve |
| --- | --- | --- |
| `list_frames` | Documentos, páginas e telas | `list_documents` |
| `get_implementation_context` | Medidas, estilos, vínculos e pendências de uma tela | `get_frame_ir`, `audit_ds_coverage` |
| `get_image_asset` | Imagem incorporada | |
| `render_frame_svg` | Vetores | |
| `get_design_tokens` | Tokens e variáveis do Figma | `list_variable_collections` |
| `get_design_grounding` | Do Figma ao código: componentes, tokens e ícones | `get_code_connect`, `icon_map` |
| `design_diff` | O que mudou desde o último marco | |
| `compare_preview_to_figma` | Página comparada ao desenho | |

Saem do Desenvolvedor sem substituta: `get_shadcn_context`, `list_components`, `get_active_design_system`, `get_project_skills`, `list_component_sets`, `query_nodes` e `lint_document`. Todas continuam no Designer.

Para não perder informação, `get_implementation_context` passa a incluir os desvios de cor, `get_design_grounding` as props dos vínculos salvos e `get_design_tokens` os modos de cada coleção.

A ponte recusa uma tool fora da lista da área, mesmo que o agente a chame pelo nome. A cópia de contingência, usada sem conexão ao vivo, oferece as cinco primeiras.

### O que o agente é orientado a fazer

Tudo vai no texto da sessão do Desenvolvedor, montado a cada pedido como hoje:

- **Servidor MCP:** as instruções dizem quando usar o Braid, em vez de uma sequência obrigatória. As descrições das tools perdem frases como “consulte antes de escrever código”.
- **`AGENTS.md` antigo:** se a pessoa incluir um que cite tools retiradas, como `get_code_connect`, o texto da sessão informa que a lista atual prevalece.
- **Pedido sem tela:** uma linha informa que o Braid serve para telas, tokens e vínculos do Figma.
- **Pedido com tela:** continua com o alvo e `get_implementation_context`.
- **MCP do Braid fora da sessão:** nenhuma tool dele é citada.
- **shadcn:** o texto manda usar a skill e o MCP, ou a CLI quando faltarem. Mantém os cuidados atuais: versão fixa, revisão com `--dry-run`, autorização antes de instalar ou substituir e conteúdo externo tratado como dado.
- **Perfil do Design System:** com shadcn, mantém marca, tokens e diretrizes e perde a explicação sobre os primitivos, que a skill cobre.

A lista de tools e o texto do Designer não mudam. Como `get_implementation_context` e `get_design_tokens` são compartilhadas, ele também recebe os campos acrescentados a elas.

## Como funciona

### Onde fica cada coisa

| Dado | Lugar |
| --- | --- |
| Padrão de cada Design System | Dados do app, neste computador |
| Personalização do projeto, só com nomes | `.braid/design-systems.json`, como hoje. Sem ela, o projeto segue o padrão |
| Fontes e último catálogo | Dados do app, neste computador |
| Versões aprovadas, hash, origem e aprovação de cada item | Dados do app, no padrão ou no projeto que o personalizou |
| Que perfis do projeto foram conectados e a que padrão, o botão do MCP do Braid, os itens incluídos do repositório, o **Agora não** e a atualização rejeitada | Dados do app, por projeto |
| Arquivos dos plugins e skills | Dados do app, em pastas por digest |
| Chaves pedidas por um MCP | Cofre de senhas do sistema |

O repositório continua citando só nomes. Em um projeto personalizado, um item só é enviado quando o repositório o cita **e** ele foi aprovado neste computador. Em um que segue o padrão, valem os itens aprovados no padrão, e só depois de o projeto ser conectado. A conexão é de um perfil com o padrão dele: se um `git pull` renomear o perfil ativo, ativar outro ou mudar o padrão de um perfil conhecido, o projeto volta a **Ainda não conectado** até a pessoa conectar. Voltar a um perfil já conectado não pede de novo. Se um `git pull` ou o próprio agente ligar um hook que a pessoa desligou, o item aparece como **Precisa de revisão** e fica de fora. O mesmo vale para os itens encontrados no repositório: se o conteúdo mudar depois de incluído, volta para revisão.

As skills deixam de ser copiadas para `.agents/skills` e `.claude/skills`, inclusive na criação de projetos. As cópias que já existem não são apagadas e aparecem como encontradas no repositório. O app ainda está em desenvolvimento, então não há migração.

### Ler um plugin

- **Marketplace:** `.claude-plugin/marketplace.json` ou `.agents/plugins/marketplace.json`. Aceita pasta do próprio repositório, `github`, `url` e `git-subdir`, sempre no GitHub público. A origem `command` é recusada, porque executa código só para ser lida. `npm` e `archive` aparecem como não compatíveis.
- **Plugin:** `.claude-plugin/plugin.json`, com `plugin.json` na raiz e `.codex-plugin/plugin.json` como alternativas, e as pastas padrão `skills`, `commands`, `agents`, `hooks/hooks.json` e `.mcp.json`. O manifesto e a entrada do marketplace também podem declarar itens em outros lugares. A revisão reúne os três.
- **Versão:** toda referência vira um commit antes da revisão. Um MCP em `@latest` vira a versão exata publicada. Um servidor remoto não tem versão, e a tela avisa.
- **Limites:** links simbólicos e caminhos fora da pasta são recusados. Tamanho e quantidade de arquivos têm teto. Os textos do autor são exibidos sem interpretar HTML.
- **Descoberta:** as regras atuais para skills e MCPs avulsos continuam valendo.

### Montar a sessão

Antes de conectar, o Braid confere o hash de cada plugin aprovado e monta uma pasta por plugin no cache do sistema, só com os itens ligados. Ela não fica nos dados do app porque, no macOS, esse caminho tem um espaço e quebraria hooks sem aspas. O manifesto original não é copiado: o Braid escreve um novo, que declara apenas os itens aprovados, e retira os tipos que não usa. O nome original é mantido, porque skills citam umas às outras por `plugin:skill`. Os arquivos de apoio continuam no lugar, porque hooks e skills os usam por `${CLAUDE_PLUGIN_ROOT}`. Os avulsos vão em um plugin chamado `braid`. Se um hash não bater, aquele plugin não é enviado, e a tela pede uma nova revisão.

| | Claude Code | Codex | Devin local |
| --- | --- | --- | --- |
| Isolamento | `settingSources: []`, `strictMcpConfig: true` e memória automática desligada | `CODEX_HOME` nos dados do app, projeto `untrusted` e skills pessoais e do repositório desligadas | Pasta de configuração própria, fora do processo em segundo plano |
| Skills | `plugins`, com `skipMcpDiscovery` | `additionalDirectories` | Pasta de configuração própria |
| MCPs | ACP | ACP | ACP |
| Comandos, subagentes e hooks | `plugins` | Não recebe | Não recebe |
| Instruções do projeto | Acrescentadas às instruções da sessão | Acrescentadas às instruções da sessão | No início do primeiro pedido |

- O isolamento vale para todas as sessões do app: **Desenvolvedor**, **Designer** e a prévia de templates.
- **(proposta)** O Codex pede login uma vez na pasta do Braid. O app não copia a credencial de `~/.codex`.
- O isolamento também ignora as regras de permissão pessoais e do projeto, inclusive as que proíbem comandos. Valem as permissões do Braid, e a documentação precisa dizer isso.
- Como o projeto fica `untrusted` no Codex, o app precisa sempre enviar o modo de permissão escolhido. Sem isso, o modo **Smart** pediria aprovação com muito mais frequência.
- As skills do repositório que não foram incluídas também precisam ser desligadas no Codex. No Devin, isso não é possível, e a tela avisa.
- **(proposta)** No Devin, a pasta própria contém atalhos para o restante de `~/.config`. Sem isso, `git` e `gh` perderiam a configuração nos comandos do agente.
- Um comando de plugin que cite um MCP pelo nome longo do Claude Code (`mcp__plugin_...`) pode não encontrá-lo, porque o servidor chega pelo ACP com o nome curto.
- Se o login falhar depois do isolamento, a mensagem diz como entrar e aponta o único campo de **Configurações**, o da chave do provedor.

### Partes do código

| Parte | Mudança |
| --- | --- |
| `design_systems/toolkit.rs` | Conjunto ativo por item e plugin do shadcn |
| `design_systems/marketplace.rs` | Leitura de `marketplace.json`, revisão e aprovação |
| Módulo novo de plugins | Leitura do formato, armazenamento e montagem da sessão |
| `acp/providers.rs` e `acp/client.rs` | Isolamento e entrega por agente |
| `workspace/project.rs` e `templates/web/common/_AGENTS.md` | Projetos novos sem cópia de skills nem seção do Braid |
| `mcp_server/` | Lista por área, campos acrescentados, instruções e recusa na ponte |
| `acp/turn.rs`, `design_systems/shadcn.rs` | Texto do pedido no Desenvolvedor |
| `App.tsx`, `AgentPanel.tsx` | Dois botões que citam `audit_ds_coverage` e o aviso no chat |
| `SettingsDialog.tsx` | Seção **Design Systems** e saída da opção global do MCP |
| `ComponentCatalogView.tsx` | Barra sem o rótulo **Catálogo** |
| `AgentToolkit.tsx` e `ToolkitMarketplace.tsx` | As três visões, **Revisar** e **Adicionar** |

## Ordem dos PRs

Uma entrega, um plano e seis PRs. Cada um deixa o app funcionando e atualiza os testes e a documentação da sua parte.

0. **Verificações pendentes**, sem PR: o login do Codex na pasta própria, o Devin isolado pelo ACP, a entrega das instruções ao Claude Code e o login dele por `apiKeyHelper` ou por variáveis em `~/.claude/settings.json`. Se alguma falhar, o desenho volta para você antes do código.
1. **Formato e montagem.** Leitura de plugins, armazenamento, hash e montagem da sessão, com o plugin do shadcn. Ainda sem uso na tela.
2. **Isolamento e aba Plugins.** **Instalados**, a ação para conectar um projeto aberto, itens do repositório, o aceite da configuração do Devin, botão do MCP do Braid, **O que o agente recebe**, barra de mudanças e a barra sem **Catálogo**. A busca atual de skills e MCPs continua funcionando em **Explorar**. O isolamento e os itens do repositório entram juntos. Sem isso, quem usa `CLAUDE.md` ou `.mcp.json` os perderia sem ter como incluir de volta.
3. **Aviso no chat e MCP enxuto.** O aviso **Conectar**, as 8 tools, as orientações e o teste de `.env.local` com registries privados. O MCP lê esse arquivo, então a tela não ganhou aviso. Entram juntos para nenhum projeto ficar sem o Braid e sem o shadcn.
4. **Padrão em Configurações.** Edição, atualização automática e aviso ao projeto personalizado. Até aqui, vale o padrão fixo do Braid.
5. **Plugins de terceiros.** Plugins em **Explorar**, **Revisar**, instalação, itens internos, hooks e atualização.
6. **Adicionar à mão.** MCP por pacote npm ou endereço, skill por repositório e chaves no cofre do sistema.

A **biblioteca de componentes** (branch `t3/component-library-catalog-preview`) está em implementação e é compatível. O contato é pequeno: `App.tsx`, `types/index.ts`, `design_systems/mod.rs`, `mcp_server/mod.rs` e o cabeçalho de `ComponentCatalogView.tsx`.

## Depois desta entrega

- **Designer com menos tools.** Leitura de 17 para 9 e edição de 22 para até 17. Cada tool de edição só sai se um teste provar que outra cobre os mesmos casos. Candidatas: `update_node` por `batch`, `switch_instance_variant` por `set_instance_properties`, `create_frame` por `compose_frame`, `insert_ds_component` por `instantiate_component` e `set_variable_mode` por `set_collection_mode`. As duas últimas têm diferenças conhecidas. Ficam na leitura `list_frames`, `get_implementation_context`, `get_image_asset`, `render_frame_svg`, `get_design_tokens`, `query_nodes`, `lint_document`, `list_component_sets` e `list_variable_collections`.
- **Ações do app no MCP.** Iniciar o servidor, abrir uma página na prévia e propor um vínculo, cada uma com o seu botão em **Plugins**.

## Validação

- **Rust:** leitura de plugins reais reduzidos, origem recusada, caminho fora da pasta, hash alterado, montagem com itens desligados, hook declarado só no `plugin.json`, tipo não usado retirado da cópia, item ligado pelo repositório sem aprovação e parâmetros de isolamento por agente.
- **MCP:** a sessão do Desenvolvedor anuncia exatamente as 8 tools, a ponte recusa as demais, e a lista do Designer e a da CLI não mudam. Um pedido sem tela não manda consultar o Braid. Com o MCP dele desligado, o texto não cita as suas tools.
- **Uso real:** com Devin, Claude Code e Codex, “crie uma tela com tabela” em um projeto shadcn usa a skill, a CLI ou o MCP do shadcn. O teste registra as tools chamadas. A escolha é do modelo, então uma chamada isolada ao Braid não reprova.
- **Integração manual, com os agentes instalados:** repetir as medições acima. Um hook, uma skill, um MCP e uma instrução pessoais de teste não podem aparecer. No Codex, a conferência usa o pedido capturado por um servidor local, porque a listagem do agente não basta.
- **Studio:** instalar, desligar um item, MCP repetido, padrão atualizado com e sem personalização, aviso no chat com as três escolhas, nenhum pacote baixado antes de **Conectar**, reconectar, incluir do repositório e as situações da tabela, em `1100×700` e `1440×900`, nos temas claro e escuro.
- **Documentação:** `docs/guia-de-uso.md`, `docs/code-e-agente.md`, `docs/product-decisions.md`, `src-tauri/marketplace/README.md` e os `AGENTS.md` das áreas.

## Decisões deixadas para a implementação

Nomes dos módulos, formato dos campos acrescentados às tools, redação final das orientações, limites exatos de tamanho, formato do cache e o meio de baixar o repositório (arquivo único ou arquivo por arquivo).
