# <img src="src/assets/braid.svg" width="36" height="36" align="center" alt=""> braid

**Design, code, ship. Woven together.**<br>
[Design, código e deploy. Entrelaçados.](docs/identidade.md)

Aplicativo desktop para criar e modificar projetos web. Comece por um design, em um arquivo `.fig` local ou em um template, rode o app com um clique e transforme as telas em código com os componentes do seu Design System e a ajuda de um agente.

<p align="center">
  <img src="docs/assets/demo.gif" alt="Projetos, Canvas, Protótipo, Code Connect, comparação visual e tokens no Braid" width="100%">
  <br>
  <sub><em>Projeto de demonstração com dados simulados. Do Canvas à comparação visual no Desenvolvedor.</em></sub>
</p>

Construído com **Tauri v2**, **Rust**, **React 19**, **TypeScript** e **Tailwind CSS v4**. A leitura e gravação do formato binário Kiwi são 100% offline (sem API do Figma), e o aplicativo usa o identificador `dev.braid.app`, a pasta `.braid/` e o arquivo `braid.connect.json`.

## Por dentro do Braid

| Designer | Code Connect |
| :---: | :---: |
| ![Designer com o painel de Design aberto](docs/assets/canvas-ir.png)<br><sub>Edição offline de `.fig`, inspetor recolhível, protótipos e auditoria do frame pelo indicador de cobertura do DS.</sub> | ![Code Connect lado a lado entre Figma e React](docs/assets/code-connect.png)<br><sub>Comparação lado a lado entre `.fig` e componentes React reais, com mapeamento de props e JSX.</sub> |

| Desenvolvedor, Agente ACP e Comparação 1× | Design Tokens e Drift |
| :---: | :---: |
| ![Desenvolvedor com Devin via ACP e comparação visual pixel a pixel](docs/assets/code-compare.png)<br><sub>O modo de comparação sobrepõe a seleção do Figma e a captura do Chrome na mesma escala.</sub> | ![Design Tokens W3C DTCG, Tailwind v4 e detector de drift](docs/assets/tokens.png)<br><sub>Exportação em Tailwind v4 `@theme`, CSS `:root` e W3C DTCG JSON com alerta de valores sem token.</sub> |

## Principais recursos

- **Criar e rodar projetos web:** cada projeto novo já nasce com um app React + Vite + TypeScript, os tokens do Design System escolhido e respostas de exemplo para a API. **Rodar projeto** instala, inicia e mostra o app, também em repositórios Node.js existentes.
- **`.fig` offline e clipboard do Figma:** decodificador e gravador Kiwi em Rust puro (Zstd/DEFLATE/Zlib), suporte a múltiplos arquivos abertos com propagação de componentes (`.ds.fig`), recuperação local de imagens e copiar/colar bidirecional no macOS (`⌘C`/`⌘V`).
- **Designer + Protótipos:** canvas infinito 2D com redlines, réguas e inspetor recolhível, auditoria do frame pelo indicador de cobertura do DS, edição visual com desfazer/refazer, gravação atômica e reprodução de protótipos navegáveis com troca de variantes.
- **Multi-Design System e Tokens:** perfis em 3 camadas (marca, arquitetura/spec e primitivos headless), templates reutilizáveis, importação `shadcn` e exportação de tokens em **W3C DTCG**, CSS e Tailwind v4 `@theme` com detecção de drift.
- **[Biblioteca de componentes](docs/guia-de-uso.md#componentes-react-do-projeto)** reúne exports TSX do projeto e itens de registries atualizados por clique. Experimente o React local via Vite, ajuste propriedades e copie o JSX. A prévia temporária de itens externos compatíveis exige macOS 26 com Apple Silicon e autorização por sessão. A instalação tem revisão própria.
- **Code Connect e Componentes** permitem vincular componentes ao Figma, montar **Composições** com JSX, comparar o React em execução via Vite com o Figma e aplicar tokens de cor, tipografia, espaçamento e raio dos cantos diretamente no TSX. Use **Analisar todos** para conferir os vínculos salvos, inclusive componentes fora da página com providers React configuráveis, revisar as correções por arquivo e aplicá-las em vários componentes. **Desfazer tudo** reverte o último lote. Revise os vínculos de tokens em **Designer → Tokens**.
- **[Registries do shadcn/ui](docs/guia-de-uso.md#componentes-do-shadcnui):** escolha os registries do projeto, veja os itens de cada um com código, pacotes e base (Radix ou Base UI), revise e instale com a CLI oficial em versão fixa. Também é possível inicializar um projeto e gerar o seu próprio registry.
- **[Plugins, skills e MCPs do agente](docs/guia-de-uso.md#plugins-de-cada-design-system):** cada Design System tem um padrão, que os novos projetos já seguem. Na aba **Plugins**, escolha o que o agente de Desenvolvedor recebe, instale ou adicione à mão plugins, skills e MCPs, guarde as chaves deles no cofre do sistema e veja o que fica de fora e por quê. Só vale o que você aprovou neste computador. O Claude Code e o Codex começam [sem a configuração pessoal](docs/code-e-agente.md#o-que-a-sessão-não-lê), e o Devin, com parte dela.
- **Agente ACP multi-provedor com servidor MCP próprio:** integração de primeira classe com **Devin CLI** (`devin acp`), **Claude Code** (`claude-agent-acp` ou fallback `npx` confirmado), **Codex** (`codex-acp` ou fallback `npx` confirmado) e executáveis ACP v1 **Personalizados**, mantendo sessões, histórico e permissões isolados entre **Designer** (39 ferramentas MCP, edição local e bloqueio de escrita no repositório) e **Desenvolvedor** (8 ferramentas de leitura e comparação visual).
- **App compartilhado, Fast Refresh e comparação 1×:** aba controlada do Chrome com Chrome DevTools MCP, detecção e setup assistido de Fast Refresh (React + Vite), salvamento automático de prévias e comparação visual pixel a pixel com o Figma.

## Fluxo principal

1. **Projeto ou template:** comece em **Projetos** abrindo uma pasta existente, criando uma tela em branco, usando um template (ou **Meus templates**) ou importando um `.fig` local. Clique em **Rodar projeto** para ver o app.
2. **Design e protótipo (`Designer`):** edite o desenho manualmente ou via **Chat** (ponte MCP), ajuste propriedades/modos e teste fluxos na aba **Protótipo**.
3. **Implementação (`Desenvolvedor`):** clique em **Implementar** para levar a seleção, o Design System e os vínculos do **Code Connect** para a sessão isolada de código.
4. **Validação e entrega:** confira o app no **App**, use **Comparar com Figma** ou **Inspecionar e corrigir** para refinar o visual e use **Salvar .fig** ou **Copiar p/ Figma** quando concluir.

> **Testar sem credenciais:** ative **Usar simulador local** em **Configurar agente** e crie um projeto com **Começar pelo design → Usar template → shadcn/ui → Checkout**.

## Como executar

### Pré-requisitos

- **Rust** estável (`cargo` e `rustc`)
- **Node.js 22.12+** e **`pnpm`** (CI usa Node.js 24)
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
| `pnpm test:affected --dry-run` | Mostra quais comandos a [validação local](docs/testes-e-qualidade.md#validação-local-por-impacto) selecionou, sem executá-los |
| `pnpm test` / `pnpm test:agent` | Testes unitários Node.js do frontend e do cliente de conversa/preview |
| `pnpm test:studio` | Build + testes Playwright da interface com IPC Tauri simulado |
| `pnpm test:rust` / `pnpm test:figma` | Suíte Rust completa / apenas round-trip, imagens e clipboard `.fig` |
| `pnpm check:harness` | Integridade de `AGENTS.md`, skills e paridade de comandos IPC |
| `pnpm icons` | Recria os ícones do app após editar `src/assets/braid.svg` |

Suítes opcionais (`pnpm test:template`, `pnpm test:browser`, `pnpm test:fast-refresh`, `pnpm test:compat`), manutenção de fixtures/snapshots e análise estática com Semgrep (`pnpm lint:semgrep`, `pnpm test:semgrep`) estão documentadas em [docs/testes-e-qualidade.md](docs/testes-e-qualidade.md).

## Documentação

| Documento | Conteúdo |
| --- | --- |
| [docs/guia-de-uso.md](docs/guia-de-uso.md) | Projetos, templates, aparência, Designer, protótipos, copiar/colar com o Figma, imagens/instâncias, Design Systems, Code Connect e Componentes |
| [docs/code-e-agente.md](docs/code-e-agente.md) | Fluxo em Desenvolvedor, navegador Chrome compartilhado, recuperação de capturas, Fast Refresh, comparação visual 1×, skills, sessão ACP, agentes (**Devin CLI**, **Claude Code**, **Codex**), permissões e limites |
| [docs/testes-e-qualidade.md](docs/testes-e-qualidade.md) | Suítes automatizadas, manutenção de fixtures, Semgrep e compatibilidade com arquivos reais do Figma |
| [docs/product-decisions.md](docs/product-decisions.md) | Decisões permanentes de produto e contratos comportamentais |
| [docs/README.md](docs/README.md) | Índice geral de documentação, análises técnicas, especificações e arquivo histórico |

---

O recálculo de métricas de texto usa a fonte [Inter 3.19](https://github.com/rsms/inter/releases/tag/v3.19), incluída sob a [SIL Open Font License](src-tauri/fonts/Inter-LICENSE.txt).
