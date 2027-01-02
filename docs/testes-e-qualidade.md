# Testes, análise estática e compatibilidade

Guia completo das suítes automatizadas, manutenção de fixtures e snapshots, Semgrep e testes de compatibilidade com arquivos reais do Figma.

## Validação local por impacto

Depois de instalar as dependências, rode na raiz do projeto com Node.js 24 e pnpm.

```bash
pnpm test:affected --dry-run  # conferir a seleção
pnpm test:affected            # executar e parar na primeira falha
```

O [seletor](../scripts/test-affected.mjs) compara a árvore de trabalho com a base comum entre `HEAD` e a referência local `origin/main`. Inclui os commits da branch, mudanças com e sem `git add`, exclusões, os dois caminhos de uma renomeação e arquivos novos não ignorados. O comando não acessa o remoto. Se a referência estiver ausente, atualize-a com `git fetch origin main` antes de repetir.

| Mudança | Validação local |
| --- | --- |
| Em qualquer execução, inclusive sem alterações | Harness e todos os testes Node. Em geral, isso basta para documentação, testes Node e mudanças só em `scripts` do `package.json`. |
| Interface ou spec do Studio | Um build e a união dos specs alterados e dos fluxos afetados em `desktop`. O Editor e os protótipos compartilham `grid-prototype`, que cobre também edições pendentes de Grid e Auto Layout. |
| Agente, Rodar projeto e Design System | Cada componente seleciona os fluxos relacionados. Além dos testes comuns do agente, `AgentPanel.tsx` inclui baseline (`navigation`), implementação por seção (`template`) e anexos do Canvas (`shadcn-canvas`). Arquivos compartilhados como `App.tsx` e `tests/studio/tauri.mjs` selecionam todo o Studio em `desktop`. |
| Módulos Rust | Testes da biblioteca filtrados pelos módulos, incluindo integrações locais. ACP inclui `prompt_tests` e `acp_config_tests`. Editor e Figma também executam `test:figma`. Templates web selecionam `workspace::web_app`. |
| Contratos IPC, dependências da raiz ou caminho desconhecido na raiz | Studio em `desktop`, Rust e integrações locais. |
| Regras ou casos do Semgrep | Testes das regras e análise do projeto com `uv`. |

No Superpowers, use o teste específico no ciclo de TDD e `pnpm test:affected` na verificação final. A seleção por caminho pode deixar passar dependências indiretas. Se faltar um cenário, execute-o separadamente e ajuste o mapa com um [teste de seleção](../tests/affected.test.mjs). Para mudanças no navegador real ou Fast Refresh, rode também `pnpm test:browser` ou `pnpm test:fast-refresh`, respectivamente. Essas duas integrações ficam fora do CI.

O PR mantém a regressão completa da pipeline, incluindo os dois tamanhos de janela, os apps gerados com instalação real e o Semgrep. A seleção local pode ser mais ampla em mudanças compartilhadas. O tempo de compilação do Rust depende do cache da árvore de trabalho.

### Histórico local

Cada execução de `pnpm test:affected` mostra o tempo total e acrescenta uma linha JSON a `test-results/affected.jsonl`, ignorado pelo Git. Para consultar as cinco últimas, use `tail -n 5 test-results/affected.jsonl`. A opção `--dry-run` apenas mostra a seleção.

O registro contém o início em UTC (`startedAt`), a duração total em milissegundos (`durationMs`) e as etapas selecionadas (`steps`). Cada etapa executada inclui o comando, a duração e o código de saída (`exitCode`). Após uma falha, as etapas seguintes têm apenas o comando. O histórico não inclui o diff, as variáveis de ambiente nem a saída dos testes. Se a gravação falhar, o comando avisa e preserva o resultado da validação.

## Suíte automatizada de CI

Na raiz do repositório, use Node.js 24, `pnpm` e Rust estável. Na primeira execução, instale o Chromium usado pelo Playwright. Para reproduzir os jobs `checks` e `rust` do [GitHub Actions](../.github/workflows/tests.yml), use `pnpm test:ci`. O job `template` roda `pnpm test:template`, que usa a internet. Ele e o [Semgrep](../.github/workflows/semgrep.yml) rodam separadamente.

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium
pnpm test:ci
```

A suíte roda sem Figma Desktop, arquivos privados ou credenciais de agentes. Os testes de integração usam somente conexões locais. O fluxo do GitHub Actions roda em pull requests, em pushes para `main` e por acionamento manual.

| Comando | Cobertura |
| --- | --- |
| `pnpm check:harness` | Integridade dos `AGENTS.md`, `CLAUDE.md`, skills em `.agents/skills/` (`.claude/skills`), `.agents/hooks.json`, scripts `pnpm`, paridade de comandos IPC e contagem de ferramentas MCP de Canvas e Code. Falha se não reconhecer o catálogo Rust ou se a contagem documentada estiver desatualizada. |
| `pnpm test` | Testes Node.js do frontend |
| `pnpm test:agent` | Testes da conversa, da sessão ACP e do preview (Node.js 22.6+) |
| `pnpm test:rust` | Rust e integrações com os arquivos de referência |
| `pnpm test:agents` | Teste opcional com `npm` e `git`, em Linux ou macOS. Instala em `src-tauri/target/agent-contract` (cerca de 850 MB) os adaptadores nas versões que o Braid fixa e os liga a um [modelo simulado](../scripts/fake-model.mjs) deste computador, sem conta nem cota. Confere encerrar, cancelar, retomar, começar de novo sem a sessão, voltar depois de o agente morrer, limite de uso, orientar, imagens, perguntas e liberação do agente sem uso. Rode ao mudar a versão de um adaptador ou a sessão em `src-tauri/src/acp/` |
| `pnpm test:figma` | Apenas o ciclo de salvar e reabrir, a recuperação de imagens e a importação do HTML da seleção |
| `pnpm test:studio` | Build do frontend, navegação e protótipos no Chromium em 1100 × 700 e 1440 × 900, com IPC do Tauri simulado |
| `pnpm test:fast-refresh` | Teste opcional com npm, pnpm, registro de pacotes e Chromium. Configura projetos temporários com Vite 8 e 6, edita um componente React e verifica o DOM, a rolagem, a animação e o estado do componente |
| `pnpm test:template` | Teste opcional com npm, registro de pacotes e Chromium. Gera apps do shadcn/ui com Radix UI e com Base UI, de um perfil personalizado, com cores claras, com tokens exportados e com uma página por tela do design. Instala, compila e abre cada um em pastas com espaços no nome, algumas também com acentos, e com a porta 5173 ocupada. As páginas abrem com métodos de rolagem que devolvem uma `Promise`, como no Chrome atual. Confere os 20 componentes nas duas bases, testa caixas de seleção, interruptores, abas, seletores, diálogos, menus e dicas no Chromium e verifica o contraste, a marca, as respostas de exemplo, a ausência delas no build e o arquivo de travamento |
| `pnpm test:ci` | `check:harness`, `test`, `test:studio`, `test:rust` e testes locais da ponte MCP |
| `pnpm test:browser` | Testes opcionais com Chrome, servidor local temporário e DevTools MCP reais. Verificam navegação, comparação na origem com animações estabilizadas, restauração da página ao cancelar, suspensão de medições instáveis, prévias após edição pelo terminal, limpeza do perfil, recarga lenta, isolamento da referência 1× e a linha do elemento escolhido, antes e depois de um Fast Refresh |

Os [cenários de exportação em HTML](../tests/studio/html-export.spec.mjs) abrem o arquivo gerado a partir do disco, sem rede, e percorrem telas e overlays por clique e teclado. Também conferem a rolagem, máscaras, imagens, limites, nomes com marcação HTML e os nomes que não podem sair do projeto. Os [testes do gerador](../tests/htmlExport.test.mjs) verificam o hash do roteiro, os avisos e as áreas clicáveis.

Os casos de [variant-cases.json](../tests/variant-cases.json) descrevem a troca de variante uma única vez, com textos, cores, tamanhos, ligações e instâncias aninhadas. `cargo test` os aplica à edição e ao arquivo salvo, e `node --test`, ao reprodutor. Quando a reprodução difere de propósito, o caso traz o resultado dela em `playback`, com o motivo em `why`.

Os [testes do catálogo de contexto](../tests/contextCatalog.test.mjs) verificam categorias, busca, nomes repetidos e camadas internas. Os [cenários de chat com a biblioteca](../tests/studio/shadcn-canvas.spec.mjs) cobrem cancelamento no Canvas, escolha pelo teclado em Tarefas, identificação do anexo no pedido e retorno à posição de leitura em uma lista com mais de 300 ícones.

A jornada `select_compare_customize_save_reopen` em [shadcn-canvas.spec.mjs](../tests/studio/shadcn-canvas.spec.mjs) roda com os perfis Radix UI e Base UI. O teste compara Atual e Proposta, corrige o contraste do botão, personaliza a altura, salva uma cópia e revisa o resultado. Ao descartar, confere o estado do projeto e o catálogo de cópias. Ao aplicar, compara a entrada enviada com a prévia e reabre o tema sem novas alterações. Os dois tamanhos de janela usam a CSP de produção, com editor claro e escuro, foco por teclado e verificação de rolagem horizontal.

O [modelo do rascunho](../tests/shadcnTheme.test.mjs) é testado no Node. Os [testes de React](../tests/studio/component-catalog.spec.mjs) usam um app Vite temporário para conferir o componente instalado, os providers, o descarte da prévia e a atualização de exports. O IPC do Studio é simulado. Para validar a resolução de valores, o histórico e a escrita dos arquivos em diretórios temporários, execute `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib shadcn_theme`.

Os [cenários de templates pessoais](../tests/studio/new-project.spec.mjs) simulam o arquivo do Figma, as permissões do agente e a entrega de um rascunho após o cancelamento. Também verificam a lista por perfil e a exclusão de um único template.

Os [testes da árvore de camadas](../tests/layerTree.test.mjs) contam os acessos ao resolver a seleção do inspetor. Selecionar o frame raiz dispensa a leitura dos filhos, mesmo com 10 mil camadas.

Os [testes do servidor local](../tests/studio/dev-server.spec.mjs) cobrem o aviso de porta ocupada em Componentes, a conexão ao Vite externo, a desconexão, o cancelamento, a confirmação da substituição e a rejeição de uma tentativa desatualizada com IPC simulado. No macOS, a etapa de testes Rust com `--ignored` inicia instâncias reais do Vite em duas pastas temporárias e portas aleatórias. Verifica o isolamento por pasta, a ordenação por porta, a seleção por identificador, a resposta do Vite, PID, revisão e o bloqueio do projeto. O Playwright cobre a atualização ao voltar à janela, a seleção de uma porta alternativa, a lista vazia sem executar o script, a reconexão após reabrir o projeto ou trocar de PID, a recuperação de uma tentativa desatualizada e a pausa após desconexão manual. Também cobre a troca de projeto: o estado recomeça, e respostas atrasadas do projeto anterior são descartadas. Os [testes do agente](../tests/agent.test.mjs) verificam o isolamento da preferência por projeto e repositório e a recusa de outros endereços e scripts sem aprovação. Confere que desconectar e trocar de projeto preservam o processo e que o monitor detecta quando ele sai e outro processo ocupa a porta.

Os [testes do chat](../tests/studio/chat-history.spec.mjs) verificam o isolamento do histórico entre Designer e Tarefas, a retomada do rascunho ao sair dos painéis auxiliares, o cabeçalho em uma linha e o redimensionamento por mouse e teclado sem deslocar as abas de Tarefas.

Os [testes da sessão do agente](../tests/studio/agent-session.spec.mjs) usam IPC simulado para cobrir a retomada, a volta ao resumo, a sessão perdida no meio de um pedido, a fila, orientar, perguntas, imagens e limites de uso. Os de Rust em [session_tests.rs](../src-tauri/src/acp/session_tests.rs) usam um adaptador simulado, e os de [process.rs](../src-tauri/src/acp/process.rs) conferem, com processos reais, que nada sobra ao encerrar um agente travado, morto ou com comandos abertos. Os de processos rodam na CI também em Linux e Windows.

Os [testes da lista de tarefas](../tests/studio/tasks.spec.mjs) usam IPC simulado para cobrir a lista, o rascunho, a abertura e o retorno, a conclusão e o descarte, a atualização e os conflitos, a espera pelo agente, o texto não enviado de cada pasta, uma abertura que falha, uma conversa que ainda carrega quando outra tarefa abre, as permissões, o experimento, a fila de telas parada e o foco do teclado. Também conferem que a cópia de uma tarefa não entra nos projetos recentes nem no que o app lembra por projeto. As [regras puras](../tests/tasks.test.mjs) são testadas no Node.

Os [testes do aceite do Devin](../tests/studio/plugins.spec.mjs) usam IPC simulado para cobrir o cartão do repositório que configura o Devin: recusar, tentar de novo, aceitar, a lista que mudou, a pergunta a cada conexão e a troca de agente. Os testes de Rust em `acp::devin_repository` e `acp::tests` conferem o hash e que o processo não começa antes do aceite.

O mesmo arquivo cobre a aba **Plugins**: a conexão por perfil, os estados e as revisões dos itens, a volta ao padrão, os dados danificados e a barra de mudanças. Também cobre o aviso do chat de Tarefas: nada roda antes da escolha, a recusa guardada, o conteúdo que mudou, a falha ao conectar ou ao iniciar o MCP e os itens do repositório não incluídos. As regras puras estão em [agentSetup.test.mjs](../tests/agentSetup.test.mjs), e as do backend, em `design_systems::plugins`. O isolamento com os agentes reais é uma conferência manual, `node scripts/check-agent-isolation.mjs`, que baixa os adaptadores e abre os agentes instalados neste computador.

Todo teste do Studio também falha se abrir um diálogo de altura automática cujo conteúdo o WebKit do macOS 26 recolheria. O Chromium não reproduz o defeito, então a verificação em [app.mjs](../tests/studio/app.mjs) procura a causa: um filho direto com `flex-basis` zero.

Os [testes de Rodar projeto](../tests/studio/run-project.spec.mjs) usam IPC simulado para cobrir o botão da barra superior: confirmação com os comandos exibidos, espera pelo agente, cancelamento em cada fase, troca de projeto durante o pedido, falhas, ambiente incompleto, sessão de Tarefas preservada e largura mínima da janela. Também cobrem o início automático: o que o impede, quem o interrompe, a página que ele abre e o compartilhamento lembrado por projeto. A abertura no Chrome real continua em `pnpm test:browser`.

Os [testes de projeto novo](../tests/studio/new-project.spec.mjs) cobrem, também com IPC simulado, a instalação em segundo plano e os cliques em **Rodar projeto** em cada momento dela, a área em que cada projeto abre, o envio bloqueado em **Tarefas** e a confirmação ao trocar o Design System. Eles não instalam pacotes: isso fica com `pnpm test:template`.

Os [testes dos primeiros passos de um design importado](../tests/studio/design-start.spec.mjs) cobrem a escolha de páginas e cores, pular sem gravar, a recusa quando um arquivo mudou e a sequência de telas no agente: espera pela instalação, parada, falha e continuação. As regras da sequência têm [testes próprios](../tests/designStart.test.mjs). Em Rust, `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib design_start` confere os arquivos gravados nas três bases.

### Memória dos agentes

Medida em 2 de janeiro de 2027, em Linux, com os adaptadores fixados e três agentes abertos (Claude Code em **Tarefas** e em **Designer** e Codex em **Tarefas**), em memória proporcional (PSS):

| Momento | Memória | Processos |
| --- | --- | --- |
| Três agentes abertos, sem pedido em andamento | 740 MB (237, 236 e 266 MB) | 6 |
| Depois da liberação por falta de uso | 0 MB | 0 |

### Inventário da biblioteca de componentes

Os [testes da biblioteca](../tests/componentLibrary.test.mjs) verificam o agrupamento de partes, os critérios de inclusão e a preservação do catálogo bruto para vínculos. As escolhas usam o caminho, o nome e o tipo de exportação. O teste `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib library_store` confere a gravação nos dados locais do aplicativo, o isolamento por perfil e a restauração da detecção automática.

### Isolamento da prévia externa de componentes

Entre os testes de `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib registry_preview`, o servidor de loopback exclusivo de teste serve apenas um [controle sintético](../tests/studio/registry-probe.html), confere a revisão, rejeita requisições com cookies, valida a rota de uso único e encerra o servidor. O [teste do Studio](../tests/studio/registry-preview.spec.mjs) usa o mesmo documento e a política de conteúdo do host com transporte simulado. Em Chromium, nos dois tamanhos de janela, o controle respondeu ao clique, as mensagens inválidas foram descartadas e o observador não recebeu as solicitações de imagem e de dados. Execute esse teste junto de `csp.spec.mjs` após `pnpm build`.

**Limite confirmado no macOS 26.6.2, Apple Silicon.** Em 27/12/2026, com `pnpm tauri:dev`, uma instrumentação temporária carregou o controle no WKWebView do aplicativo. Com `sandbox="allow-scripts"`, o controle respondeu, o navegador bloqueou o DOM pai e o armazenamento local e o observador não recebeu solicitações de imagem ou de dados. Contudo, o controle detectou uma interface de IPC e conseguiu navegar o próprio iframe até outra rota do observador. A prova não chamou comandos nem tentou ler o repositório. Não há garantia de isolamento de arquivos. A instrumentação foi removida.

**Superfície independente, macOS 26 com Apple Silicon.** O WebView do aplicativo continua proibido para a execução externa. A prévia usa outra WKWebView, sem a ponte Tauri, em uma área delimitada da janela. O documento fica em memória em um iframe opaco com CSP, dentro de uma página fixa. As regras de conteúdo e navegação, o armazenamento efêmero e o modo de bloqueio do WebKit são configurados antes da carga. A sessão não fornece endereço ao Studio. Em outras plataformas, inclusive macOS Intel, a prévia fica indisponível.

Para repetir a prova com Xcode e uma sessão gráfica, execute `cargo test --manifest-path src-tauri/Cargo.toml --locked --features integration-inputs --lib registry_preview_native_surface -- --ignored`. Em 27/12/2026, no macOS 26.6.2 arm64, o [teste AppKit](../src-tauri/src/design_systems/registry_preview/proof.m) executou o controle próprio em uma janela com duas WKWebViews. O botão respondeu à atualização pelo canal dedicado. O controle não detectou IPC, WebRTC, WebTransport ou dispositivos de mídia, ficou sem acesso ao DOM pai, ao armazenamento local e ao arquivo sintético temporário. O teste releu o cookie sintético na outra WKWebView, confirmou nome, domínio e valor e verificou que ele estava ausente na prévia. O observador local não recebeu conexões ao solicitar imagem e dados na rota simulada do cliente Vite nem ao tentar navegar o próprio iframe. A prova conferiu também o posicionamento, a ocultação, a remoção automática após um erro tardio sem novo envio e o encerramento normal de uma segunda sessão. A cobertura se limita a esses casos e não usa dados do usuário ou código de terceiros.

Os ambientes [Radix UI](../src-tauri/src/design_systems/registry_preview/runtime/radix/package.json) e [Base UI](../src-tauri/src/design_systems/registry_preview/runtime/base/package.json) fixam React e React DOM 19.3.1, class-variance-authority 0.7.1, clsx 2.1.1, lucide-react 1.96.0, tailwind-merge 3.7.3, react-day-picker 10.0.3 e date-fns 4.4.0. Cada base acrescenta seu pacote, radix-ui 1.9.1 ou @base-ui/react 1.10.0. O empacotador fornece o utilitário `cn`. A confirmação mostra o conjunto disponível, mesmo quando o item usa só uma parte. A prévia aceita até 16 itens, 48 arquivos, 512 KiB por arquivo e 2.000.000 de bytes de código no total. O npm usa arquivos de travamento próprios, sem executar scripts de instalação. A prévia interativa executa o código na superfície nativa após autorização. A captura da biblioteca tem autorização separada e usa Chrome isolado, inclusive para um componente compilado pelo mesmo empacotador.

### Jornada da biblioteca

```bash
pnpm build
pnpm exec playwright test --config tests/studio/playwright.config.mjs -g "library |registry preview"
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib registry_preview_stops_on_context_change
cargo test --manifest-path src-tauri/Cargo.toml --locked --features integration-inputs --lib registry_preview_real_calendar -- --ignored --nocapture
```

- Em [registry-preview.spec.mjs](../tests/studio/registry-preview.spec.mjs), confira o cadastro por endereço e pelo diretório, a geração ao voltar à biblioteca, a ampliação, a troca de tema, o cancelamento e a leitura offline. O Studio usa IPC simulado. Em `pnpm test:browser`, o teste `chrome_registry_examples_capture_only_inert_preview_markup` compara os pixels gerados pelo Chrome local com e sem elementos ativos no HTML. O teste `chrome_registry_scripts_render_only_from_an_approved_offline_copy` cobre um módulo que monta o exemplo com atraso e confere a origem opaca, a ausência de IPC, de acesso ao armazenamento e de conexão WebRTC. Confira também `cargo test --manifest-path src-tauri/Cargo.toml --locked --features integration-inputs --lib authorized_example_uses_only -- --ignored` para validar a cópia em memória. O Studio verifica a autorização de dois itens de uma origem e a recusa da seguinte.
- Para testar a geração direta no aplicativo Tauri, use um projeto descartável com estilo `new-york` e cadastre `@baraile-loader` (Braille Loader, com arquivo auxiliar), `@shadcnloaders` (Loader, com variante obrigatória) e `@shover` (Gradient Button, com dependência de Button). Volte a **No projeto**, confira **Componentes deste lote**, recuse e use **Atualizar registries** para autorizar. Confira os cartões nos dois temas e a ampliação com **Instalar**. Reabra o aplicativo e confira o cache e os arquivos do projeto.
- Para conferir a integração com rede, adicione um registry público com exemplos estáticos, como Magic UI, e abra **No projeto**. Verifique o cartão Shimmer Button nos dois temas, amplie e reabra a biblioteca offline. Para testar a captura com JavaScript, use QR Code do Dice UI, Canvas Fractal Grid do Cult UI e Fireworks do Animate UI. Confira o desenho em cada tema depois de autorizar o lote. O teste `chrome_registry_rejects_unpainted_canvases_and_waits_for_content` cobre a rejeição de um canvas vazio mesmo com título visível e a captura de um desenho tardio.
- No aplicativo desktop, teste com um perfil sem capturas locais e use **Atualizar registries**. Em Aceternity UI, confira Lamp, Input e Label, que usam nomes de página diferentes, e Paper Plane Globe, que traz uma captura incluída. Em Magic UI, confira Client Tweet Card. Em Dice UI, confira Shortcut Recorder e o **Exemplo de uso** de Visually Hidden. Compare o cartão com a ampliação nos dois temas. Os exemplos incluídos devem aparecer sem solicitar a execução de scripts.
- No [Studio](../tests/studio/component-catalog.spec.mjs), `library journey discovers previews and installs without duplicates` simula a ponte IPC e usa o runner Vite real. Compara a árvore do projeto descartável antes e depois das prévias e da revisão, exige encerramento das duas sessões e verifica o TSX após a instalação simulada e uma edição em disco. Ao voltar, exige um só cartão Calendar. A suíte cobre ainda foco e rolagem, vínculo de parte oculta, exemplo com filhos, falha de um cartão, origem offline e conflitos de instalação.
- Em Unix, o teste de cancelamento acompanha os processos de instalação e seus filhos, a remoção do diretório temporário e a integridade do projeto. O último comando é opcional e requer rede, Node.js e npm. Confira que um teste foi executado. Ele consulta `@shadcn/calendar` e `@shadcn/button` nas duas bases, prepara o pacote real e compara todos os arquivos do diretório descartável, inclusive CSS, manifesto e lockfile. Não executa o componente nem instala no projeto.
- No desktop, use `pnpm tauri:dev` com dois apps descartáveis, um por base, sem componentes na rota inicial. Busque **AvatarFallback**, edite as iniciais e o tamanho, compare prévia e JSX e salve uma mudança externa no TSX. Inclua e oculte um export próprio em **Gerenciar** e confira a escolha ao reabrir. Pare o Workbench antes de comparar os arquivos para evitar mudanças do cache do Vite. Atualize os registries e compare os cartões Accordion de CupertinoUI e shadcn/ui em claro e escuro. Confira se cada detalhe amplia a imagem da própria origem, sem pedir autorização. Em Calendar, clique em **Testar componente**, autorize, encerre, autorize novamente e clique em **Instalar**. Confira que o projeto continua intacto. Confirme a instalação, verifique o arquivo gravado, o número de cartões e a montagem pelo Vite. Abra **Revisar instalação** e confira a origem. Registre separadamente a plataforma e os resultados do Studio, do empacotador e da janela real.

### Cofre nos três sistemas

A [CI](../.github/workflows/tests.yml) compila a biblioteca Rust com o adaptador nativo do cofre no macOS 15 (job `rust`), no Windows Server 2025 e no Ubuntu 24.04 (jobs opcionais `vault`). Os mesmos jobs conferem [o encerramento dos processos do agente](../src-tauri/src/acp/process.rs). No macOS, os dois testes fazem parte da suíte Rust completa.

O [teste isolado](../src-tauri/src/design_systems/plugins/secrets/tests.rs) grava, lê e apaga um valor temporário e repete a exclusão. Ele usa o simulador em memória do `keyring` com um serviço exclusivo de teste. A compilação verifica a integração com as bibliotecas nativas. Os diálogos, as permissões e a persistência do cofre do sistema ficam fora desse teste.

Para repetir a verificação na plataforma atual, instale as dependências do projeto e execute na raiz:

```bash
cargo build --manifest-path src-tauri/Cargo.toml --locked --lib
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib isolated_keyring_round_trip
```

### Comandos Rust opcionais

```bash
# Inclui os testes que precisam de acesso ao loopback local
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --include-ignored

# Opcional, com Devin CLI autenticado: abre uma sessão em pasta temporária
# e consulta o inventário local sem enviar um prompt
cargo test --manifest-path src-tauri/Cargo.toml --test devin_acp -- --ignored --nocapture
```

## Espaço em disco, perfis Cargo e worktrees

O crate desktop [src-tauri/Cargo.toml](../src-tauri/Cargo.toml) usa `crate-type = ["rlib"]` (sem `staticlib`/`cdylib`, necessários apenas em builds mobile) e `debug = false` em `[profile.dev]` e `[profile.dev.package."*"]`. Isso reduz drasticamente o tamanho de `src-tauri/target/`, evita o vazamento de arquivos `.rcgu.o` no macOS com `split-debuginfo = "unpacked"` (Rust 1.88–1.100) e acelera compilações e testes.

Quando precisar depurar código Rust em LLDB ou exibir números de linha detalhados em um teste, sobrescreva apenas para a execução atual (as dependências externas continuam sem DWARF):

```bash
CARGO_PROFILE_DEV_DEBUG=2 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib nome_do_teste
```

Para inspecionar e limpar `src-tauri/target/` (ou worktrees já integradas em `origin/main` e sem alterações locais):

```bash
pnpm clean:worktrees                          # simula e mostra o espaço recuperável
pnpm clean:worktrees -- --apply               # limpa target/ de worktrees já integradas
pnpm clean:worktrees -- --all-targets --apply # limpa target/ de todas as worktrees secundárias
pnpm clean:worktrees -- --remove-merged --apply # remove worktrees limpas já integradas na main
```

Ao trabalhar com várias worktrees em paralelo no macOS (APFS), recomenda-se manter o Rust atualizado (`rustup update stable`, `>= 1.101.0`) e usar `kache` como `RUSTC_WRAPPER` em `~/.cargo/config.toml` para deduplicar artefatos compilados via clones copy-on-write sem bloqueio entre worktrees.

## Referências sintéticas e manutenção

Os [arquivos de referência](../src-tauri/tests/fixtures/figma) são sintéticos e ficam no repositório. O arquivo LaranjaPay tem três páginas, 117 camadas e uma imagem. A seleção `.fig` conserva apenas a referência à imagem. O HTML contém os três frames e a imagem incorporada. Os testes gravam cópias em uma pasta temporária e mantêm os originais intactos.

Os cenários de [registries, skills e MCPs](../tests/studio/component-catalog.spec.mjs) verificam a escolha e a remoção de registries, a busca paginada, o detalhe, a revisão e a instalação de itens, a inicialização, o registry próprio, o cadastro de origens, a recuperação após erro de rede e o conjunto de cada Design System. Para rodar apenas esses cenários, use `pnpm build` e `pnpm exec playwright test --config tests/studio/playwright.config.mjs -g "shadcn|design system offers"`. Em Rust, `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib design_systems` troca o `npx` por um script e cobre perguntas sem resposta, instalação incompleta, revisão vencida, caminhos protegidos, tempo esgotado e skill diferente da conferida. Esses testes não usam a rede. `pnpm test:template` executa a CLI de verdade nos apps shadcn, em modo de simulação.

O [teste do catálogo](../tests/studio/component-catalog.spec.mjs) cobre a prévia Vite com IPC simulado, a montagem e a reabertura de templates, o vínculo de cores e a navegação entre Vínculos, Componentes e Tokens. O cenário de comparação inicia o [app React temporário](../tests/studio/live-react.mjs) com o runner Vite de produção e verifica exports homônimos, variantes, alterações de CSS, gradientes, opacidade e desmontagem em ambas as resoluções. Os testes de correção usam IPC simulado para editar o TSX temporário e conferir cor, tamanho de fonte, altura de linha proporcional, padding, distância entre itens, raio e reversão no React via Vite. O teste de lote combina cores e medidas, verifica exclusão de tokens ambíguos, cancelamento, troca de tema, medidas relativas à fonte, seleção parcial e reversão integral. O relatório de vínculos é testado com seis vínculos e dois exports homônimos em arquivos distintos. A suíte cobre análise parcial, filtros, verificação antes de aplicar e reversão dos dois TSX. A análise isolada usa um export padrão fora da rota, uma variante ausente e um export que falha sem provider. Verifica props tipadas, CSS importado, tema ativo, cancelamento, limpeza das prévias, aplicação e reversão. O cenário com providers React exercita a ordem de tema, rota e estado, a persistência, o erro de contexto, a medição dentro de um contêiner, instâncias conflitantes e a revisão de tipografia e recuos. Os [testes de contexto](../tests/previewContext.test.mjs) verificam a identidade dos exports e a validação das props. Os [testes do relatório](../tests/linkedStyles.test.mjs) cobrem declarações compartilhadas e conflitos com variantes já corretas. Os [testes de medidas](../tests/connectMetrics.test.mjs) cobrem estilos mistos, eixos de Auto Layout, arredondamento e conflitos em declarações compartilhadas. Os [testes de Rust](../src-tauri/src/code_connect/styles.rs) exercitam a gravação real de literais e valores abreviados, a compatibilidade dos tokens, a rejeição integral de lotes inválidos, a restauração byte a byte de vários arquivos, falhas durante a escrita, a preservação de variantes e a recusa de alterações obsoletas ou por links simbólicos.

Somente para uma mudança intencional nos exemplos, regenere as referências correspondentes e revise as diferenças antes de versionar. A execução normal nunca atualiza as referências.

```bash
# Recriar arquivos sintéticos com metadados fixos
pnpm fixtures:figma
pnpm test:figma
```

## Análise estática com Semgrep

O workflow [semgrep.yml](../.github/workflows/semgrep.yml) roda em pull requests, na `main` e uma vez por semana. Ele tem duas partes:

- **Regras do projeto**, em [.semgrep/project.yml](../.semgrep/project.yml). `invoke`, `listen` ou `@tauri-apps/api/window` fora de `src/lib/tauri.ts`, `dangerouslySetInnerHTML` em `src/agent/` ou `src/design-system/`, `enum`/`namespace` nos módulos testados via `node --experimental-strip-types`, chamadas `reqwest`/`api.figma.com` em `src-tauri/src/figma/`, execução de processos em analisadores estáticos (`fast_refresh/config.rs`, `dev_server/detect.rs`, `dev_server/dependencies.rs`, `storybook/mod.rs`, `design_systems/tokens_scanner.rs`) e invocação de shell em runners nativos (`fast_refresh/`, `dev_server/runner.rs`, `design_systems/npx.rs`, `storybook/preview.rs`) derrubam o CI. `fs::write` e comandos Tauri sem `async` aparecem apenas como aviso, porque já existem no código.
- **Políticas da organização** no Semgrep AppSec Platform, com `semgrep ci`. Essa parte envia os achados e os dados do repositório para o semgrep.dev e exige o secret `SEMGREP_APP_TOKEN` no GitHub. Sem ele, como em pull requests de forks, o passo é pulado com um aviso.

Para rodar na sua máquina, com [uv](https://docs.astral.sh/uv/) instalado:

```bash
pnpm lint:semgrep   # regras do projeto que bloqueiam o CI
pnpm test:semgrep   # casos de teste das regras, em tests/semgrep/
```

## Compatibilidade com arquivos reais do Figma

Com os arquivos nas pastas indicadas abaixo, basta um comando na raiz do projeto:

```bash
pnpm test:compat
```

O comando executa os três testes do Figma. O Cargo continua após falhas em qualquer grupo e devolve um código de saída diferente de zero se algum teste falhar. Essa execução é opcional e fica fora de `pnpm test:ci` e do GitHub Actions.

| Entrada | Valor padrão |
| --- | --- |
| Projeto original e fonte das imagens | `~/Braid-Compat-Figma/Travel Website Landing Page (Community).fig` |
| Seleção do mesmo projeto com referências a imagens ausentes | `~/Braid-Compat-Figma/selecao.fig` |
| HTML nativo da seleção | `~/Braid-Compat-Figma/selecao.clipboard.html` |

Na tabela, `~` representa a pasta pessoal do usuário. O script reutiliza os arquivos locais sem modificá-los. O Figma pode ficar fechado.

Para repetir os três testes durante o desenvolvimento, use `pnpm test:compat:watch`. O [modo de monitoramento do Node.js 24](https://nodejs.org/download/release/latest-v24.x/docs/api/cli.html#--watch-path) funciona no macOS e no Windows. Ele executa a suíte ao iniciar e a repete após mudanças em `src-tauri/src`, `src-tauri/tests` ou `scripts/compat.mjs`. Encerre com `Ctrl+C`.

As variáveis de ambiente abaixo têm prioridade sobre os padrões, inclusive nos comandos individuais. Ao trocar `BRAID_FIG`, esse arquivo também fornece as imagens, a menos que você defina `BRAID_SOURCE_FIG` separadamente.

### Executar somente a compatibilidade com o Figma

Os [testes de compatibilidade](../src-tauri/tests/figma_compat.rs) usam arquivos fornecidos por você. Mantenha-os fora do repositório. Use caminhos absolutos e escolha os casos que correspondem aos arquivos disponíveis.

| Verificação | Entradas necessárias |
| --- | --- |
| `external_fig_round_trip` | `BRAID_FIG` aponta para uma cópia local exportada pelo Figma. |
| `local_fig_image_recovery` | `BRAID_SELECTION_FIG` aponta para uma seleção salva como `.fig` com imagens ausentes. `BRAID_SOURCE_FIG` aponta para o arquivo original que contém essas imagens. |
| `external_clipboard` | `BRAID_CLIPBOARD` aponta para um arquivo com o HTML da seleção copiada no Figma, incluindo o conteúdo de `data-buffer`. |

```bash
# Conferir apenas a reabertura de um arquivo
export BRAID_FIG="/caminho/para/design.fig"
pnpm test:compat:figma external_fig_round_trip

# Conferir os três casos
export BRAID_SELECTION_FIG="/caminho/para/selecao-sem-imagens.fig"
export BRAID_SOURCE_FIG="/caminho/para/origem-com-imagens.fig"
export BRAID_CLIPBOARD="/caminho/para/selecao.clipboard.html"
pnpm test:compat:figma
```

A execução explícita falha com uma mensagem indicando qualquer entrada obrigatória ausente. Os exemplos sintéticos nunca são usados como substitutos. Cada teste lê os arquivos locais e cria os arquivos de saída em uma pasta temporária.

### Conferir protótipos no Figma

Os testes automáticos comparam o Braid com ele mesmo. Só o Figma confirma as linhas abaixo. O comando grava treze arquivos `.fig` pequenos, com conteúdo inventado, em `~/Braid-Compat-Figma/prototipo`. Para usar outra pasta, defina `BRAID_PROTOTYPE_DIR` com um caminho absoluto fora do repositório.

```bash
pnpm test:compat:prototype
```

O comando nunca substitui um arquivo: apague ou mova os anteriores antes de gerar de novo. Os arquivos saem do [gerador](../src-tauri/tests/support/figma_prototype.rs), e `pnpm test:figma` confere se cada um ainda contém o seu assunto depois de reaberto.

Importe os arquivos no Figma e abra a apresentação no fluxo indicado. Em **Resultado**, escreva a data e “igual”, ou o que foi diferente com o número da issue. Vazio quer dizer que ninguém conferiu. Se a sua mudança afeta uma linha, confira de novo e troque a data.

A conferência de 2027-01-01 usou o Figma no navegador (Chrome para Linux, plano gratuito). Ela também mostrou que, no Figma, um clique atravessa um frame sem ligação e chega ao botão de trás. O passar do mouse vale para todas as camadas sob o ponteiro, mas só a mais alta abre uma tela. O Braid passou a fazer o mesmo ([#192](https://github.com/guichafy/braid/issues/192)).

**Arquivos do Braid abertos no Figma**

| Arquivo | O que fazer | O que esperar | Resultado |
| --- | --- | --- | --- |
| `01-overlays` | Clique em **Abrir no centro** e depois fora do painel | O painel abre no centro, sobre um fundo preto a 50%, e o clique fora fecha | 2027-01-01: igual |
| `01-overlays` | Clique em **Abrir em 40 × 300** | O painel abre 40 px à direita e 300 px abaixo do canto do botão, sem escurecer a tela | 2027-01-01: igual |
| `01-overlays` | Clique em **Abrir embaixo** e depois fora do painel | O painel abre na base, no meio, e o clique fora não fecha | 2027-01-01: igual |
| `01-overlays` | Abra o centro e clique em **Trocar por Embaixo** | O segundo painel, **Embaixo**, substitui o primeiro e mantém as opções do primeiro: no centro, sobre o fundo preto, e o clique fora fecha | 2027-01-01: igual, depois de corrigir o Braid |
| `01-overlays` | Clique em **Abrir o editado no Braid** e depois fora do painel | O painel abre em cima, à direita, sobre um fundo azul a 25%, e o clique fora fecha. O Braid mudou essas três opções depois de salvar o arquivo | 2027-01-01: igual |
| `02-rolagem` | No fluxo **Rolagem**, role a tela | O cabeçalho fica no lugar, e a faixa azul para no topo, atrás dele | 2027-01-01: igual, depois de corrigir o Braid (o Figma não contava as formas sem contorno salvo) |
| `02-rolagem` | Role os cartões laranja para o lado | Só o carrossel se move | 2027-01-01: igual |
| `02-rolagem` | Clique em **Rolar até o Bloco 1** | A tela rola aos poucos e para com o bloco logo abaixo do cabeçalho (`extraScrollOffset` de −56) | 2027-01-01: igual |
| `02-rolagem` | Role um pouco, clique em **Ir mantendo a rolagem**, role mais e volte | A outra tela abre na mesma altura, e a volta fica na altura da outra tela. É a regra antiga do Figma | 2027-01-01: igual, depois de corrigir o Braid ([#190](https://github.com/guichafy/braid/issues/190)) |
| `02-rolagem` | Repita com **Ir voltando ao topo** | A outra tela abre no topo | 2027-01-01: igual |
| `02-rolagem` | No fluxo **Instâncias**, role a lista de cima (**Segue o componente**) | Rola na vertical, como o componente | 2027-01-01: igual |
| `02-rolagem` | Role a lista de baixo (**Rola na horizontal**) | A instância muda a direção do componente: anda 24 px para o lado e não rola na vertical | 2027-01-01: igual |
| `03-arraste-e-tamanho` | Arraste o botão do controle para a esquerda, volte ao centro e arraste para a direita | Vai para a esquerda nos dois gestos. O Figma não guarda a direção, e vale a primeira das duas ligações **Ao arrastar** da camada | 2027-01-01: igual, depois de corrigir o Braid |
| `03-arraste-e-tamanho` | Clique nas três primeiras etiquetas cinza, de cima para baixo (presas em `MIN`, `CENTER` e `MAX`) | As três crescem de 100 para 120 px para a direita. O canto superior esquerdo fica no lugar, seja qual for a restrição | 2027-01-01: igual, depois de corrigir o Braid |
| `03-arraste-e-tamanho` | Clique na quarta etiqueta, a mais larga (**Redimensionada para 160**) | Vai para 120 px, a largura da nova variante, porque as originais são diferentes (100 e 120) | 2027-01-01: igual |
| `03-arraste-e-tamanho` | Clique na última etiqueta, a mais alta (**Com 60 de altura**) | Continua com 60 px de altura, porque as duas variantes têm 40, e vai para 120 px de largura | 2027-01-01: igual |
| `04-variaveis` | Clique em **Somar 1** duas vezes | O texto mostra 0, 1 e 2 | 2027-01-01: igual |
| `04-variaveis` | Clique em **Usar o modo Escuro** | O fundo da tela escurece | 2027-01-01: igual |
| `04-variaveis` | Clique duas vezes em **Se aberto, ir. Senão, abrir** | O primeiro clique só muda a variável, e o segundo abre a tela **Aberto** | 2027-01-01: igual |
| `04-variaveis` | Compare os dois retângulos azuis: **Opacidade 0,5**, à esquerda, e **Opacidade 50**, à direita | O da esquerda quase some (0,5%), e o da direita fica pela metade: a variável vai de 0 a 100 | 2027-01-01: igual, depois de corrigir o Braid |
| `04-variaveis` | Clique em **Escolher a variante Ativo** | A instância cinza fica azul: a variável escolhe a variante | 2027-01-01: igual. Ao mudar de modo depois disso, a instância volta a **Normal** nos dois, desde a [#191](https://github.com/guichafy/braid/issues/191) |
| `04-variaveis` | Com ela azul, passe o ponteiro sobre a instância e saia | Fica laranja enquanto o ponteiro está nela e volta ao azul | 2027-01-01: igual |
| `04-variaveis` | Reinicie e clique duas vezes em **Somar 5, escurecer e abrir**, uma ligação de três ações criada no Braid | Cada clique soma 5. O primeiro escurece a tela e, pelo **Senão**, só muda a variável. O segundo abre a tela **Aberto** | 2027-01-01: igual |
| `05-componentes` | Compare **Sem mudanças** e **Com texto e cor próprios** | Só a segunda tem o fundo azul-claro e o texto “Título da pessoa” | 2027-01-01: igual |
| `05-componentes` | Clique no quadrado branco das duas | O quadrado fica azul, e o texto e o fundo da segunda continuam | 2027-01-01: igual |
| `05-componentes` | No editor, troque **Fora de um conjunto** pelo componente **Aviso** | O Figma reconhece a instância e faz a troca | 2027-01-01: igual |
| `05-componentes` | No fluxo **Ações**, clique em **Segue o componente** | Abre **A** vindo da direita, em 0,5 s e no mesmo ritmo do começo ao fim | 2027-01-01: igual |
| `05-componentes` | Clique em **Só a duração no override** | Abre **A** do mesmo jeito, em 2 s. O Figma completa o override com os campos do componente | 2027-01-01: igual |
| `05-componentes` | Clique em **Outro destino, feito no Braid** | Abre **B** de uma vez. O override só tem o tipo e o destino, e o Figma não completa com a transição do componente | 2027-01-01: igual |
| `05-componentes` | Clique em **Mesmo destino, sem transição** e, no editor, olhe a ligação em **Prototype** | Abre **A** de uma vez, e nenhuma opção aparece ligada. O Braid grava o padrão do que só o componente tem: transição instantânea, 0,3 s, `OUT_CUBIC`, deslocamento 0 e `false` em `transitionOverridesEnabled`, `transitionResetInteractiveComponents` e `enableJitSmartAnimate` | 2027-01-01: igual |
| `06-smart-animate-e-mascaras` | Clique em **Animar** na ida e na volta | O quadrado muda de lugar, tamanho, cor e ângulo em 0,8 s | 2027-01-01: igual |
| `06-smart-animate-e-mascaras` | Repare na borda do quadrado, que só existe na segunda tela | Aparece aos poucos, já com a espessura final | 2027-01-01: igual, depois de corrigir o Braid |
| `06-smart-animate-e-mascaras` | No fluxo **Máscaras**, compare os três primeiros quadros, de cima para baixo | O azul aparece só na elipse e a 50% nos três: por transparência, pelo contorno, que ignora só a opacidade do preenchimento, e por luminosidade | 2027-01-01: igual, depois de corrigir o Braid |
| `06-smart-animate-e-mascaras` | Olhe o último quadro (**Só com maskIsOutline**) | O azul aparece a 50%. O Figma não lê o campo antigo | 2027-01-01: igual |
| `07-temporizador` | Clique em **Abrir o primeiro** e espere | Depois de entrar, conta 1,5 s e troca. O segundo entra, conta 2 s e fecha | 2027-01-01: igual |
| `08-teclado` | Pressione **Enter**, **Ctrl+K** e **Shift+A**, voltando ao início entre uma e outra | Abrem **A**, **B** e **A** | 2027-01-01: igual |
| `08-teclado` | Pressione **Espaço**, que está em duas ligações | Vale a da camada da frente: abre **B** | 2027-01-01: igual, depois de corrigir o Braid |
| `09-pagina-e-fluxos` | Abra a apresentação | Fundo laranja e um iPhone 16 deitado | 2027-01-01: igual |
| `09-pagina-e-fluxos` | Repare para que lado o aparelho está virado | Com `CCW_90`, o topo do aparelho fica à esquerda | 2027-01-01: igual |
| `09-pagina-e-fluxos` | Abra a lista de fluxos | **Entrar** e **Resumo**, cada um com a sua descrição | 2027-01-01: igual |
| `10-ligacoes-antigas` | Clique em **Duração 0,3** e, de volta, em **Duração 300** | A primeira leva 0,3 s. A segunda ainda está no começo depois de alguns segundos: as durações antigas estão em segundos | 2027-01-01: igual |
| `10-ligacoes-antigas` | No Braid, copie as duas telas com **Copiar p/ Figma** e cole no Figma | As ligações continuam e levam à tela colada | 2027-01-01: igual |
| `11-estado-entre-telas` | Ligue as duas opções cinza de **Compra / 1**, role a tela e o carrossel laranja e clique em **Ir** | **Compra / 2** abre na mesma altura, com o carrossel no mesmo lugar e as duas opções azuis | 2027-01-01: igual |
| `11-estado-entre-telas` | Clique em **Ir** de novo | **Conta** abre no topo, porque o nome é outro. O carrossel e as opções continuam iguais | 2027-01-01: igual |
| `11-estado-entre-telas` | Desligue uma opção em **Conta** e clique em **Voltar** | **Compra / 2** volta à altura de antes, com a mesma opção desligada | 2027-01-01: igual |
| `11-estado-entre-telas` | Role a tela, clique em **Ir e começar no topo** e depois em **Voltar** | A outra tela abre no topo, e a volta também fica no topo, porque as duas telas de **Compra** dividem a posição. O carrossel volta ao começo nas duas | 2027-01-01: igual |
| `11-estado-entre-telas` | Com as opções ligadas, clique em **Ir e redefinir componentes** e depois em **Voltar** | As opções da outra tela ficam cinza, e as da primeira também ao voltar | 2027-01-01: igual, depois de corrigir o Braid ([#190](https://github.com/guichafy/braid/issues/190)) |
| `11-estado-entre-telas` | Com as opções ligadas, clique em **Ir**, em **Voltar ao topo e redefinir** e em **Ir** | A volta abre no topo, com as opções cinza. A outra tela ainda tem as opções azuis | 2027-01-01: igual, depois de corrigir o Braid ([#190](https://github.com/guichafy/braid/issues/190)) |
| `11-estado-entre-telas` | Ligue a opção de cima, clique em **Abrir o painel**, desligue a do painel e clique em **Fechar** | O painel abre com a opção azul. A de baixo só fica cinza quando ele fecha | 2027-01-01: igual, depois de corrigir o Braid ([#190](https://github.com/guichafy/braid/issues/190)) |
| `12-modos-por-camada` | Clique em **Somar no Claro** e em **Somar no Escuro** | Cada botão soma só no número do próprio grupo: 0 vira 1, e 10 vira 11. Antes do primeiro clique, o de baixo mostra 0, o texto salvo | 2027-01-01: igual |
| `12-modos-por-camada` | Clique em **Trocar tudo para o Escuro** | Os dois grupos mostram o mesmo número | 2027-01-01: igual |
| `13-sobreposicao` | Passe o ponteiro onde **Alvo de cima** cobre **Alvo de baixo** | Os dois ficam laranja | 2027-01-01: igual, depois de corrigir o Braid ([#192](https://github.com/guichafy/braid/issues/192)) |
| `13-sobreposicao` | Passe o ponteiro no frame azul transparente, sobre **Alvo coberto** | O alvo fica laranja, porque o frame não tem ligação | 2027-01-01: igual |
| `13-sobreposicao` | Passe o ponteiro no alvo dentro de **Caixa com alvo** | A caixa fica azul, e o alvo de dentro, laranja | 2027-01-01: igual |

**Arquivos do Figma abertos no Braid**

No Figma, monte cada caso em um arquivo sem dados reais, salve uma cópia local `.fig` e abra no Braid. Se der diferente, guarde a cópia fora do repositório.

| O que montar no Figma | O que esperar no Braid | Resultado |
| --- | --- | --- |
| Uma instância com a propriedade de variante ligada a uma variável de texto | A reprodução mostra a variante pedida pela variável, sem avisos de compatibilidade | 2027-01-01: igual |
| O mesmo com uma variável booleana e com duas propriedades ligadas | A instância muda quando uma ação muda qualquer uma delas (`VARIANT_PROPERTIES` e `RESOLVE_VARIANT`) | 2027-01-01: igual, depois de corrigir o Braid |
| Uma ação que usa o valor da variável em outro modo | A ação roda sem aviso (`VAR_MODE_LOOKUP`) | 2027-01-01: não conferido. O editor do Figma não oferece esse valor em uma ação |
| Uma ligação com **Ctrl** ou **⌘** e uma letra | **Protótipo** mostra a combinação, e a reprodução responde só a ela | 2027-01-01: igual |
| Uma página com cor de fundo e um dispositivo deitado | **Dispositivo** oferece primeiro o do arquivo, e **Orientação** começa em **Paisagem** ao escolhê-lo. A largura salva não vem trocada com a altura | 2027-01-01: igual |
| Uma camada com opacidade ligada a uma variável de número | A opacidade é a mesma nos dois | 2027-01-01: igual, depois de corrigir o Braid |
| Um **Switch** da biblioteca do Braid com o estado ligado a uma variável booleana | O controle e a variável mudam juntos na reprodução | 2027-01-01: igual. A cor do texto não muda no primeiro clique, depois de corrigir o Braid ([#195](https://github.com/guichafy/braid/issues/195)) |
| Um texto ligado a uma propriedade de texto do componente, que segue uma variável | O texto acompanha a variável | 2027-01-01: igual, depois de corrigir o Braid ([#193](https://github.com/guichafy/braid/issues/193)) |
| Três telas, com uma instância de mesmo nome na primeira e na última. Mude-a na primeira e passe pela do meio, com e sem redefinir os componentes | A última mostra a variante escolhida nos dois casos, porque redefinir só vale para a tela que a ligação abre | 2027-01-01: igual, depois de corrigir o Braid ([#190](https://github.com/guichafy/braid/issues/190)) |
| Um overlay com a mesma instância que troca para outro sem ela e depois fecha | A tela de baixo recebe a variante escolhida no primeiro overlay | 2027-01-01: igual, depois de corrigir o Braid ([#190](https://github.com/guichafy/braid/issues/190)) |
| Uma ligação de **Back** dentro de um overlay | Leva à tela anterior e fecha o overlay. Sem tela anterior, nada muda | 2027-01-01: igual, depois de corrigir o Braid ([#190](https://github.com/guichafy/braid/issues/190)) |
| Duas camadas sobrepostas que abrem um overlay, ou uma tela, com **Mouse enter** | Só a ligação da camada de cima abre | 2027-01-01: igual, depois de corrigir o Braid ([#192](https://github.com/guichafy/braid/issues/192)) |
| Uma instância que muda a rolagem ou as opções de overlay do componente | A escolha de **Position** vale e fica na própria instância. O Figma não deixa a instância mudar **Scroll overflow** | 2027-01-01: igual |
| Uma instância dentro de outra, com texto e cor próprios, copiada com **⌘C** e colada no Braid | Chega como instância, com o texto e a cor | 2027-01-01: igual. Conferido no Linux, com a seleção colada como HTML em **Colar do Figma** |

**Edições do Braid abertas no Figma**

No Braid, faça a edição em um arquivo salvo pelo Figma, salve e abra a cópia no Figma.

| O que fazer no Braid | O que esperar no Figma | Resultado |
| --- | --- | --- |
| Mudar a cor do fundo de uma instância e trocar para uma variante com o **mesmo** fundo original | A sua cor continua, como ao fazer a mesma troca no Figma, e **Reset all changes** volta ao componente | 2027-01-01: igual. **Reset all changes** não foi conferido |
| Mudar a cor do fundo de uma instância e trocar para uma variante com **outro** fundo original | Vale a cor da nova variante, como ao fazer a mesma troca no Figma | 2027-01-01: igual |
| Digitar um texto em uma instância e trocar para uma variante que tem a mesma camada em outro grupo | O texto digitado continua | 2027-01-01: igual |
| Trocar a variante de uma instância com ligação, modo de variáveis ou constraints próprios | A ligação e as constraints continuam, como ao fazer a troca no Figma | 2027-01-01: igual. O modo de variáveis não foi conferido |
| Duplicar uma instância ampliada em 2× com a ferramenta **Scale** | A cópia tem a mesma escala e o mesmo conteúdo | 2027-01-01: igual, depois de corrigir o Braid ([#194](https://github.com/guichafy/braid/issues/194)) |
| Mudar textos, raios e tamanhos de fonte dentro de instâncias ampliadas, também em uma ampliada dentro de outra | As camadas têm os mesmos valores nos dois. O Figma só recalcula a caixa dos textos | 2027-01-01: igual, depois de corrigir o Braid ([#194](https://github.com/guichafy/braid/issues/194)) |
| Dar outro nome a uma instância ou duplicá-la | O nome é o mesmo no Figma, que também o usa para dividir o estado entre telas | 2027-01-01: igual, depois de corrigir o Braid |
| Mudar o nome de um componente ou de um conjunto | As instâncias mudam de nome junto, menos as que receberam um nome próprio | 2027-01-01: igual, depois de corrigir o Braid |
| Duplicar uma instância sem a ligação do componente | A cópia também não tem a ligação | 2027-01-01: igual |
| Em **Overlay**, mudar **Posição**, **Fundo** e **Fechar ao clicar fora** de uma tela que abre assim | As mesmas opções aparecem na tela do overlay e valem na apresentação | 2027-01-01: igual |
| Em **Rolagem**, mudar **Direção** de um frame e **Ao rolar** de uma camada. Em uma ligação, mudar **Rolagem da tela que abre** | As mesmas opções aparecem em **Prototype**. Uma camada que **Fica fixa** vai para a frente das outras, porque o Figma rola a que está atrás | 2027-01-01: igual, depois de corrigir o Braid |
| Com **Adicionar ação**, criar uma ligação que faz **Definir variável** e **Trocar modo** | As ações aparecem na mesma ordem e rodam | 2027-01-01: igual |
| Criar uma **Condição** com **Então** e **Senão** | O Figma mostra os dois ramos e escolhe o mesmo que o Braid | 2027-01-01: igual |
| Mudar uma variável no painel **Estado** da reprodução e salvar | O valor inicial no arquivo continua o de antes | 2027-01-01: igual |
| Usar **Iniciar fluxo aqui** em uma tela e ligar duas telas pelo Canvas | O fluxo e a ligação aparecem, e os fluxos de antes mantêm a descrição | 2027-01-01: igual |
| **Exportar em HTML** um dos arquivos acima e abrir ao lado da apresentação do Figma | As mesmas telas e os mesmos cliques, sem animações e sem o que aparece em **O que não funciona no arquivo** | 2027-01-01: igual |

### Medir a importação de um template da Community

O comando abaixo percorre o caminho de quem importa um `.fig` da Community: cria o projeto, move uma camada e desfaz, gera o contexto do agente, monta a IR de cada tela, salva e reabre. Ele mede em vez de reprovar. O teste só falha se uma etapa der erro ou se salvar sem editar mudar a quantidade de camadas ou de imagens.

```bash
pnpm audit:template "/caminho/para/template.fig"
```

Aceita mais de um arquivo e mede um por vez. Funciona sem rede e não altera o original. A primeira execução compila o backend em modo `release`, porque os tempos do modo de desenvolvimento não servem de referência. O resumo sai em Markdown, e os dados completos ficam em `test-results/template-audit/`, que o Git ignora. Mantenha os arquivos `.fig` fora do repositório.

Ao medir de novo o mesmo arquivo, o resumo lista o que mudou nos números que não dependem da máquina, como instâncias vazias, vínculos e bytes por comando. Para avaliar uma correção, meça antes e depois dela.

| Medida | O que indica |
| --- | --- |
| Instâncias vazias | Ícones, botões e outros componentes que chegam sem camadas ao Canvas e à IR |
| Reabrir a cópia salva sem edições | Se os IDs das camadas e a ordem das variáveis se repetem entre leituras |
| Recursos presentes no arquivo de origem | Camadas do arquivo com espelhamento, arcos, estilos de texto compartilhados e mais de um preenchimento |
| Resposta de cada comando | Tamanho do estado que o backend envia à interface a cada edição |
| Pico de memória do percurso inteiro | Máximo do processo de teste, que mantém cópias extras do documento para comparar. Serve para comparar versões, não como o consumo do app |
| IR no pedido | A descrição pode ir **inteira** em Markdown, **compacta** com dicionários, **resumida** com as repetições agrupadas ou **parcial** com algumas camadas apenas contadas. Veja a [comparação do Dashboard](contexto-compacto.md#comparação-do-dashboard) |

Defina `BRAID_AUDIT_SNAPSHOT` com um caminho para gravar também o estado completo enviado à interface. O percurso fica em [template_audit.rs](../src-tauri/src/workspace/template_audit.rs), e o resumo, em [audit-template.mjs](../scripts/audit-template.mjs).
