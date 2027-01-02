# <img src="src/assets/braid.svg" width="36" height="36" align="center" alt=""> braid

**Design, code, ship. Woven together.**<br>
[Design, código e deploy. Entrelaçados.](docs/identidade.md)

[English](README.md) | Português (Brasil)

Aplicativo desktop para criar e evoluir projetos web com **shadcn/ui** (**Radix UI** e **Base UI**). Comece pelo código, por um arquivo `.fig` local, um template ou um repositório Node.js. Use **Tarefas** para trabalhar com os agentes de Design, Apresentação e Código no mesmo projeto.

<p align="center">
  <img src="docs/assets/demo.gif" alt="Projetos, Canvas, Protótipo, Code Connect, comparação visual 1x e tokens no Braid" width="100%">
  <br>
  <sub><em>Projeto de demonstração com dados simulados — do Canvas à comparação visual 1× em Tarefas.</em></sub>
</p>

Construído com **Tauri v2**, **Rust**, **React 19**, **TypeScript** e **Tailwind CSS v4**. A leitura e a gravação do formato binário Kiwi são 100% offline (sem API ou token do Figma), e o aplicativo usa o identificador `dev.braid.app`, a pasta `.braid/` e o arquivo `braid.connect.json`.

## Por dentro do Braid

| Designer | Code Connect |
| :---: | :---: |
| ![Designer com o painel de Design aberto](docs/assets/canvas-ir.png)<br><sub>Edição offline de `.fig`, inspetor recolhível, protótipos interativos e auditoria do frame pelo indicador de cobertura do DS.</sub> | ![Code Connect lado a lado entre Figma e React](docs/assets/code-connect.png)<br><sub>Comparação lado a lado entre `.fig` e componentes React reais, com mapeamento de props e JSX.</sub> |

| Tarefas, Agente ACP e Comparação 1× | Design Tokens e Drift |
| :---: | :---: |
| ![Área Tarefas com Devin via ACP e comparação visual pixel a pixel](docs/assets/code-compare.png)<br><sub>O modo de comparação sobrepõe a seleção do Figma e a captura do Chrome na mesma escala 1×.</sub> | ![Design Tokens W3C DTCG, Tailwind v4 e detector de drift](docs/assets/tokens.png)<br><sub>Exportação em Tailwind v4 `@theme`, CSS `:root` e W3C DTCG JSON com alerta de valores sem token.</sub> |

## Principais recursos

- **Uma conversa por tarefa** — Escolha o agente no campo de mensagem. O histórico identifica quem atendeu cada pedido. Compartilhe uma mensagem, camada, componente ou arquivo do projeto. Fixe a versão ao anexar ou atualize no envio. Explore os arquivos abaixo do chat, confira o código e edite telas no Canvas. Crie e apresente slides editáveis em `.slides.fig`. Configure edição, MCP e confirmação de envio por agente no projeto. **Rodar projeto** instala, inicia e abre o app em um clique.
- **`.fig` offline, clipboard do Figma e CLI:** decodificador e gravador Kiwi em Rust puro (Zstd/DEFLATE/Zlib), múltiplos arquivos abertos com propagação de componentes (`.ds.fig`), recuperação local de imagens por SHA-1, copiar/colar bidirecional no macOS (`⌘C`/`⌘V`) e a CLI sem janela [`braid-cli`](docs/cli-e-mcp.md) para consultar, comparar, auditar, exportar SVG/PNG/PDF/tokens e expor acesso MCP local somente leitura opcional.
- **Designer + Protótipos:** canvas infinito 2D (DOM/SVG e Skia/CanvasKit) com Auto Layout e CSS Grid, redlines, réguas, inspetor recolhível, auditoria de cobertura do DS, desfazer/refazer transacional, gravação atômica de `.fig` com detecção de conflito em disco e reprodução de protótipos navegáveis com troca de variantes, variáveis e ações condicionais. Apresente telas sem ligações com as setas, ajuste a escala e as dicas de clique, use tela cheia e confira em cada ligação se faltam variáveis, modos ou destinos após uma navegação condicional. Teste overlays, rolagem em frames aninhados e tamanhos de dispositivos com Auto Layout em uma cópia temporária. Anime camadas correspondentes entre telas e variantes com Smart Animate e curvas de mola. Arraste o controle ao longo do percurso e fixe a prévia durante a edição. Os intervalos de novas telas e variantes começam após a animação de entrada. Exporte um fluxo ou uma página em um único arquivo `.html`, que reproduz os cliques simples sem internet e sem o Braid.
- **Design Systems, Tema shadcn/ui e Tokens:** perfis em 3 camadas (marca, arquitetura/spec e primitivos headless), biblioteca nativa offline `Biblioteca.ds.fig` (20 `ComponentSet`s, 32 ícones Lucide e coleções independentes `Theme` e `Style`) em paridade com 20 componentes React (**Radix UI** ou **Base UI**), [Tema shadcn/ui](docs/temas-e-formulas.md) guiado e avançado (temas prontos, salvos e favoritos, OKLCH, raio, tipografia, sombras, densidade, verificação de contraste, importação de presets/CSS do tweakcn, prévia ao vivo no Canvas ou em React local e sincronização com revisão) e exportação de tokens em **W3C DTCG**, CSS e Tailwind v4 `@theme` com detecção de drift.
- **[Biblioteca de componentes](docs/guia-de-uso.md#componentes-react-do-projeto) e [Registries do shadcn/ui](docs/guia-de-uso.md#componentes-do-shadcnui):** reúne exports TSX do projeto e itens de registries atualizados por clique. Experimente componentes React locais via Vite Workbench, inspecione partes e propriedades, copie o JSX, consulte itens externos (com prévia interativa temporária opcional no macOS 26 com Apple Silicon, mediante autorização por sessão), revise e instale com a CLI oficial do shadcn em versão fixa ou gere o seu próprio registry.
- **Code Connect e ajustes de estilo:** vincule componentes ao Figma, monte **Composições** com JSX, compare o React em execução via Vite com o Figma (cores, tipografia, espaçamentos e raio dos cantos) e aplique tokens CSS diretamente no TSX. **Analisar todos** confere os vínculos salvos — inclusive componentes fora da página via montagem isolada no Vite e providers React configuráveis — com revisão por arquivo e **Desfazer tudo** em lote.
- **[Tarefas com Git local](docs/tarefas.md)** — Cada tarefa tem branch e cópia próprias. Abra outra tarefa em andamento em uma nova janela para trabalhar em paralelo, com um pedido por vez em cada cópia. Cancelar preserva alterações parciais. Confira se a execução terminou antes de retomar. Revise as mudanças e a branch de destino antes de integrar em um commit local. O Braid nunca faz `push` nem `fetch`.
- **[Plugins, skills e MCPs do agente](docs/guia-de-uso.md#plugins-de-cada-design-system):** o chat de Tarefas oferece o padrão do shadcn/ui para o app escolhido em um monorepo ou para a seleção personalizada da equipe, mesmo sem `components.json` na raiz. Compare lado a lado o comando aprovado e o proposto quando um plugin muda um hook ou MCP. Você pode adicionar até oito fontes de plugins. O Braid limpa versões sem uso e preserva os arquivos das sessões abertas. Se outro MCP ocupar o mesmo nome antes da aprovação, o Braid pede que você revise o conflito. Se faltar o Node.js, o chat de Tarefas identifica os MCPs afetados e oferece uma nova tentativa após a instalação. A revisão de plugins oferece nova tentativa em falhas temporárias de download e avisa quando o pacote excede o limite. Ela lista campos ignorados e identifica endereços de MCP que dependem de variáveis. O catálogo informa quantas skills não foram lidas por fonte. Cada Design System tem um padrão configurável em **Configurações**, personalizável por projeto em **Componentes → Plugins** (`Instalados`, `Explorar`, `O que o agente recebe`). Instale plugins de terceiros de marketplaces no GitHub ou adicione plugins, skills e MCPs à mão com revisão antes de ligar, chaves de MCP guardadas no cofre do sistema e botão por projeto para ligar/desligar o MCP do Braid em **Tarefas**. Um MCP revisado do repositório pode usar uma chave vinculada ao projeto, ao perfil e ao conteúdo aprovado se tiver destino remoto fixo ou um pacote npm iniciado diretamente com versão exata. Para MCPs do npm com chave, o Braid instala o pacote revisado em uma pasta temporária e localiza o Node.js fora do projeto. O Braid conserva os downloads para uso offline e limpa versões sem uso há mais de sete dias. MCPs do npm adicionados à mão podem usar variáveis declaradas nos argumentos. Outros programas do computador podem ver os valores durante a execução. Em MCPs iniciados diretamente de um pacote com versão exata, a simples escolha do ambiente de execução não impede a aprovação nem o uso de uma chave. Só entra o que a pessoa aprovou neste computador: Claude Code e Codex começam [sem a configuração pessoal nem a do repositório](docs/code-e-agente.md#o-que-a-sessão-não-lê) (o Codex usa pasta e login próprios no Braid), e o Devin tem isolamento parcial e pede aceite antes de rodar o que um repositório configura.
- **Agente ACP multi-provedor com servidor MCP próprio:** integração de primeira classe com **Devin CLI** (`devin acp`), **Claude Code** e **Codex** (o Braid instala em versão fixa o adaptador que faltar), executáveis ACP v1 **Personalizados** e **Simulador local** offline. Cada agente tem sessão e permissões próprias. **Design** e **Apresentação** têm acesso separado ao Canvas (39 ferramentas MCP, escrita no repositório bloqueada). O repositório fica com **Código** (8 ferramentas de leitura, grounding, diff e comparação visual 1×). A conversa [continua na mesma sessão do agente](docs/code-e-agente.md#continuar-uma-conversa) depois de uma reconexão ou de reabrir o app. Enquanto o agente trabalha, você pode orientá-lo, pôr os próximos pedidos na fila e responder às perguntas dele no chat.
- **App compartilhado, Fast Refresh e comparação 1×:** aba controlada do Chrome compartilhada com `chrome-devtools-mcp`, seletor de rotas (`src/routes.ts`), grade responsiva de viewports, pontos de restauração, setup assistido de Fast Refresh (React + Vite), salvamento automático de prévias e comparação visual 1× pixel a pixel com o Figma.

## Fluxo principal

1. **Projeto ou template:** em **Projetos**, comece direto pelo código, crie uma tela em branco, escolha um template (ou **Meus templates**), importe um `.fig` local ou abra uma pasta Node.js existente. Clique em **Rodar projeto** para ver o app (projetos aprovados iniciam sozinhos em **Tarefas**).
2. **Design e protótipo (`Designer`):** edite no **Canvas** manualmente ou via **Chat** (ponte MCP), ajuste tema, modos de variáveis e **Vínculos** do Code Connect, e teste fluxos em **Protótipo**. Mover ou redimensionar um frame preserva o estilo de fundo legado ao salvar o `.fig`.
3. **Implementação (`Tarefas`):** trabalhe direto ao lado do **App** em execução, ou clique em **Implementar** no **Designer** para levar a seleção, o Design System e os vínculos do Code Connect para a sessão isolada de código. [Atualizações por baseline](docs/comparar-alteracoes.md) exigem a seleção da camada original. Gerencie **Componentes**, **Tema** e **Plugins** do agente no mesmo lugar.
4. **Validação e entrega:** confira o app em **App**, refine o visual com **Comparar com Figma** ou **Inspecionar e corrigir**, use pontos de restauração se precisar e conclua com **Salvar .fig** ou **Copiar p/ Figma**.

> **Testar sem credenciais:** ative **Usar simulador local** em **Configurar agente** e crie um projeto em **Começar pelo design → Usar template → shadcn/ui → Checkout** (ou **Começar pelo código**).

## Como executar

### Pré-requisitos

- **Rust** estável (`cargo` e `rustc`)
- **Node.js 22.12+** e **`pnpm`** (o CI usa Node.js 24 e `pnpm@12.15.0`)
- **Google Chrome** instalado (ou variável `CHROME_PATH` com o caminho absoluto) para o navegador integrado; o pacote `chrome-devtools-mcp` já vem incluído
- *Opcional:* um agente ACP autenticado — **Devin CLI** (`devin auth login` ou `WINDSURF_API_KEY`), **Claude Code** (`claude login` ou `ANTHROPIC_API_KEY`) ou **Codex** (**Entrar no Codex**, no app, ou `CODEX_API_KEY`) — para geração real via ACP

### Comandos essenciais

```bash
# Instalar dependências e o Chromium do Playwright (primeira execução)
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium

# Abrir o aplicativo desktop em desenvolvimento
pnpm tauri:dev

# Validar tipos e build do frontend
pnpm build

# Validar a mudança local e os commits da branch
pnpm test:affected

# Gerar o build desktop nativo
pnpm tauri:build
```

| Comando | O que executa |
| --- | --- |
| `pnpm test:affected --dry-run` | Lista os [testes afetados](docs/testes-e-qualidade.md#validação-local-por-impacto) sem executá-los. Mudanças em `AgentPanel.tsx` também selecionam testes de baseline, implementação por seção e anexos do Canvas |
| `pnpm test` / `pnpm test:agent` | Testes unitários Node.js do frontend e do cliente de conversa/preview |
| `pnpm test:studio` | Build + testes Playwright da interface com IPC Tauri simulado |
| `pnpm test:rust` / `pnpm test:figma` | Suíte Rust completa / apenas round-trip, imagens e clipboard `.fig` |
| `pnpm check:harness` | Integridade de `AGENTS.md`, skills, paridade de comandos IPC e contagem de ferramentas MCP |
| `pnpm icons` | Recria os ícones do app após editar `src/assets/braid.svg` |

A CI compila o adaptador do cofre nativo no macOS, Windows e Linux. O [teste do cofre](docs/testes-e-qualidade.md#cofre-nos-três-sistemas) roda em memória nos três sistemas.

Suítes opcionais (`pnpm test:template`, `pnpm test:browser`, `pnpm test:fast-refresh`, `pnpm test:agents`, `pnpm test:compat`), manutenção de fixtures/snapshots e análise estática com Semgrep (`pnpm lint:semgrep`, `pnpm test:semgrep`) estão documentadas em [docs/testes-e-qualidade.md](docs/testes-e-qualidade.md).

## Documentação

| Documento | Conteúdo |
| --- | --- |
| [docs/guia-de-uso.md](docs/guia-de-uso.md) | Projetos, templates, aparência, Designer, protótipos, copiar/colar com o Figma, imagens/instâncias, Design Systems, Code Connect e Biblioteca de componentes |
| [docs/code-e-agente.md](docs/code-e-agente.md) | Fluxo em Tarefas, navegador Chrome compartilhado, recuperação de capturas, Fast Refresh, comparação visual 1×, skills, sessão ACP (**Devin CLI**, **Claude Code**, **Codex**), permissões, isolamento e sandbox do Devin |
| [docs/temas-e-formulas.md](docs/temas-e-formulas.md) | Tema shadcn/ui, importação de CSS/presets, contraste, sincronização com o código e fórmulas de variáveis |
| [docs/cli-e-mcp.md](docs/cli-e-mcp.md) | Inspeção e exportação via `braid-cli` sem janela, acesso MCP externo somente leitura e atividade MCP |
| [docs/testes-e-qualidade.md](docs/testes-e-qualidade.md) | Suítes automatizadas, manutenção de fixtures, Semgrep e compatibilidade com arquivos reais do Figma |
| [docs/product-decisions.md](docs/product-decisions.md) | Decisões permanentes de produto e contratos comportamentais |
| [docs/README.md](docs/README.md) | Índice geral de documentação, análises técnicas, especificações e arquivo histórico |

---

Ao salvar texto editado em `.fig`, o Braid [recalcula os glifos](docs/fontes-locais.md#como-o-texto-é-medido) com alinhamento vertical, caixa, sublinhado e tachado e mantém os caracteres originais editáveis. A fonte de reserva é a [Inter 3.19](https://github.com/rsms/inter/releases/tag/v3.19), incluída sob a [SIL Open Font License](src-tauri/fonts/Inter-LICENSE.txt).
