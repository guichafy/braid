# src/prototype — Painel e Reprodutor de Protótipos

Configuração de ligações entre telas/variantes e reprodução interativa local sem alterar o `.fig`.

## Mapa do módulo

- [PrototypePlayer.tsx](PrototypePlayer.tsx) — apresentação modal ou prévia fixa sobre [../canvas/DomSvgRenderer.tsx](../canvas/DomSvgRenderer.tsx): foco, `afterSwap`, variáveis em memória e `prefers-reduced-motion`.
- [usePresentationFullscreen.ts](usePresentationFullscreen.ts) — alterna a janela pelo Tauri ou pela API do navegador e restaura o estado ao sair.
- [presentation.ts](../lib/presentation.ts) — escala, sequência de telas visíveis em páginas sem `flowStart` nem ligações entre telas e área comum às duas telas de uma transição.
- [PlaybackOverlay.tsx](PlaybackOverlay.tsx) e [overlay.ts](overlay.ts) — pilha, posição e transições de overlays: o painel se move e o fundo só dissolve.
- [PrototypeScroll.tsx](PrototypeScroll.tsx), [pinned.ts](pinned.ts) e [usePlaybackScroll.ts](usePlaybackScroll.ts) — rolagem por eixo, fixos e adesivos em qualquer profundidade até o próximo frame rolável, e histórico por visita.
- [motion.ts](motion.ts) e [smartAnimate.ts](smartAnimate.ts) — curvas, transições de tela e interpolação de camadas com a Web Animations API. Na reprodução, `DomSvgRenderer` desenha uma borda vazia (`data-fig-stroke`) quando não há traço, para a animação ter de onde partir. Em camadas fixas e adesivas, o movimento é somado (`composite: "add"`) ao `translate` de `pinned.ts`.
- [PlayerDrawer.tsx](PlayerDrawer.tsx) — painel **Fluxos e telas**, só no modal. Toda escolha passa por `restart`. Ele continua montado (`hidden`) quando os controles somem, para só receber o foco ao abrir pelo botão.
- [DeviceBar.tsx](DeviceBar.tsx) — orientação do dispositivo e tamanho personalizado, com os mesmos limites do dispositivo salvo na página.
- [usePresentationLayout.ts](usePresentationLayout.ts) e [presentationLayout.ts](presentationLayout.ts) — simulação de dispositivo, inclusive o salvo na página (`fileDevice`), e recálculo do Auto Layout em cópia local. `CCW_90` só define a orientação inicial, porque o arquivo não diz se o tamanho já foi salvo girado. Só a tela que rola o próprio conteúdo assume a altura do dispositivo. As outras rolam dentro dele.
- [PrototypePanel.tsx](PrototypePanel.tsx) — página **Protótipo** (inspetor **Interações**): ligações, gatilhos, transições, `flowStart` (`clearFlowStart: true`), `liveControl`, **Nova tela** / **Duplicar tela**.
- [ExportPrototype.tsx](ExportPrototype.tsx) e [htmlExport.ts](htmlExport.ts) — **Exportar em HTML**: escolha do fluxo ou da página, avisos, limites e o arquivo com o SVG de [../canvas/exporter.ts](../canvas/exporter.ts), as áreas clicáveis e um roteiro fixo.
- [usePrototypeInput.ts](usePrototypeInput.ts) — ponteiro (arraste 8 px com retorno antes da metade, salvo gesto rápido, hover, press), `AFTER_TIMEOUT`, ativação (`Enter`/`Space`) e `ON_KEY_DOWN` (`pressKey`).
- [LinkBanner.tsx](LinkBanner.tsx) — endereço de uma ação `URL`, validado por `addressOf` ([prototype.ts](../lib/prototype.ts)), com **Abrir** e **Copiar**.
- [LiveControls.tsx](LiveControls.tsx) — controles HTML nativos (setas/`Home`/`End` em `tabs`) com estado temporário.

## Invariantes críticos

- **Somente leitura:** `App` mescla em memória as variáveis de `design_system` para `PrototypePanel` e `PrototypePlayer`, sem mutar o workspace nem marcar `.fig` como `dirty`. A reprodução respeita `prefers-reduced-motion`.
- **Lista permitida (`LiveControls.tsx`):** só 7 controles `shadcn:*` (`switch`, `checkbox`, `slider`, `tabs`, `input`, `textarea`, `select`) em HTML nativo — **nunca** monte ou execute código do projeto da pessoa no Estúdio.
- **Estado e orçamento.** `SET_VARIABLE`, `SET_VARIABLE_MODE`, `CONDITIONAL` e `MULTIPLE` interpretam localmente os dados de `link.source` e aplicam mudanças de estado de forma atômica. Preserve o conteúdo das ações não editáveis e mantenha código fora da execução. `URL` só mostra o endereço, e apenas um clique da pessoa o abre. Só o topo da pilha recebe interações. `transitionResetInteractiveComponents` redefine as variantes da tela que a ligação abre, e o botão **Voltar** não a repete. A rolagem e os ajustes do dispositivo pertencem à reprodução. O avaliador TS limita a 512 passos, listas de 128 ações, 16 níveis de condicionais e 24 níveis de expressões. A visita a destinos de troca em Rust compartilha os limites de lista e condicionais. [Avaliador TS](../lib/prototypeState.ts) e [parser Rust](../../src-tauri/src/figma/prototype/mod.rs)
- **Teclado:** `Esc` é sempre do reprodutor e fecha o painel **Fluxos e telas** antes de sair da tela cheia. Depois vêm `ON_KEY_DOWN` da tela ou do overlay ativo, com modificadores exatos, e os atalhos de apresentação (só no modal). Nada dispara com foco em `input`, `textarea`, `select` ou `[data-live-control]`, nem durante composição IME.
- **Variáveis por ID:** `find` em `prototypeState.ts` separa ID de nome, e um nome repetido não escolhe nenhuma. `applyLocalState` usa `variableBindings` (ID por campo) enquanto a variável ainda tiver o nome de `boundVariables`, que o editor altera sozinho. `environment` é a única resolução de variáveis: `stateWarnings` e `executeActions` precisam concordar.
- **Variantes vinculadas:** a última escrita vale. `withLocal` grava em `variants` só quando o valor pedido pela variável muda, abaixo dos gestos em `held`. `chose` registra, no início do gesto, se ele mudou a propriedade vinculada: a variante dele então fica até o fim, e as dos outros gestos acompanham a variável. Sem entrada em `variants`, a tela abre com a variante que a variável pede, por isso apagar `variants` basta para reiniciar uma tela.
- **Gestos e herança:** `usePrototypeInput` sintetiza `ON_CLICK` em `pointerdown` + `window` `pointerup`/`pointercancel` (`ON_PRESS` pode desmontar o alvo), ignora `pointermove` estacionário e delega `[data-live-control]`. Em `PrototypePanel`, editar ligação herdada limpa `inherited: false` (override no Rust); herdadas não são excluíveis.
- **Arquivo HTML exportado:** `SCRIPT` é uma constante, sem dados do documento, liberada na CSP por `SCRIPT_HASH`. Ao mudar o roteiro, atualize o hash (`htmlExport.test.mjs` mostra o esperado). Dados do documento só entram em atributos e textos escapados ou no JSON de imagens, com `<` escapado. Nenhum endereço de `URL` entra no arquivo. `clickableAreas` repete as caixas e o alvo do ponteiro de `DomSvgRenderer` e `index.css`, e o roteiro repete `follow` e `back` de [prototype.ts](../lib/prototype.ts) e a rolagem de `usePlaybackScroll.ts`: mude os dois lados juntos. O arquivo sai do projeto: só leva nomes do fluxo ou da página, das telas exportadas e das camadas com clique, e só as imagens que `drawnPaints` encontra. O que o reprodutor faz e o arquivo não faz precisa aparecer em `fileWarnings`.

## Validação e skills

Consulte [`figma-roundtrip-change`](../../.agents/skills/figma-roundtrip-change/SKILL.md) e [`editor-op-change`](../../.agents/skills/editor-op-change/SKILL.md) (specs `prototype`, `interactive`, `grid-prototype`, `html-export`).

Siga a [validação local](../../AGENTS.md#validação) com `pnpm test:affected`.
