# src-tauri/src/browser — Chrome Isolado, CDP e Revisão Visual

Controla a aba compartilhada do Chrome em Desenvolvedor, a ponte com Chrome DevTools MCP e a medição visual 1× contra o Canvas.

## Mapa do módulo

- [mod.rs](mod.rs) — `Browser`: ciclo de vida do Chrome em perfil temporário, cliente CDP WebSocket, validação de URLs locais, ações tipadas e espera de ativação da página (`PageLoad`).
- [code_browser.rs](code_browser.rs) — comandos Tauri (`open_code_browser`, `share_code_browser`, `compare_code_browser`, `code_browser_action`, `inspect_code_browser_element`, `close_code_browser`), `PreviewSlot`, integração com `chrome-devtools-mcp` e finalização de prévia (`finish_preview`). Modo isolado pode abrir, comparar (fora de turno Design) e fechar durante um turno ativo; compartilhar ou encerrar aba compartilhada exige o lock de turno. Abrir uma aba compartilhada usa `reserve_page_opening`: enquanto o Chrome abre, os outros comandos recebem `AppError::PageOpening`, e não a mensagem de um agente em execução. A interface espera essa abertura antes de trocar de projeto, repositório ou perfil e de aplicar um tema (`afterSharedPage`, em `src/lib/tauri.ts`).
- [inspect.rs](inspect.rs) e [inspect.js](inspect.js) — inspeção somente leitura do elemento e da árvore React (`__reactFiber$`) em `(x, y)` com navegação de ancestrais, sanitização de caminhos de origem relativos ao repositório e bloqueio de leitura de valores de campos de entrada sensíveis. `inspect_element` (ponteiro) dá só o arquivo; `pick_element` (escolha) também acha a linha.
- [source_map.rs](source_map.rs) — da posição no código que a página executa à linha do arquivo, pelo mapa que o Vite embute no módulo, e dessa linha ao arquivo como está no disco agora.
- [freeze.js](freeze.js) e [diagnostics.rs](diagnostics.rs) — pausa reversível de animações durante a seleção e registro limitado de categorias e posições de erros do Chrome.
- [capture.js](capture.js) e [capture.rs](capture.rs) — medição local do DOM e importação de um frame editável em uma transação do Canvas.
- [viewports.rs](viewports.rs) — grade de prévias independentes da aba usada para comparação em 1×.
- [comparison.rs](comparison.rs) e [comparison.js](comparison.js) — preparação da aba na origem `(0, 0)`, ocultação temporária de scrollbars, estabilização de animações CSS/Web Animations e restauração integral da aba.
- [visual_review.rs](visual_review.rs) — `ReferenceCache` (rasterização 1× da referência DOM/SVG em Chrome offline isolado), `Review` e `Gate` (limite de 6 verificações MCP por pedido).
- [visual_diff.rs](visual_diff.rs) — comparação pixel a pixel 1× sobre fundo branco, limiar `> 16` por canal RGB e ranking das até 12 regiões mais divergentes.
- [tests.rs](tests.rs) — testes unitários e testes reais `chrome_*` (`pnpm test:browser`).

## Invariantes críticos

- **Fronteira nativa de segurança:** a porta CDP e o caminho do executável do Chrome ficam exclusivamente no Rust; o frontend só envia um ID opaco de sessão e ações tipadas (`BrowserAction`).
- **Validação de URL local:** aceite apenas `localhost`, `127.0.0.1` e `[::1]` com porta explícita, bloqueie a porta do app (`1420`) e a porta CDP, e imponha o teto de 8.192 bytes na URL completa (incluindo query e fragmento).
- **Leitura separada de ações:** refazer uma captura ou aguardar ativação da página (`Page.getNavigationHistory` após `Target.targetInfoChanged`/`Page.frameStoppedLoading`) **nunca** pode repetir clique, navegação ou recarga. Não adicione reload automático para mascarar falhas de transporte.
- **Isolamento da referência visual:** o HTML DOM/SVG do Canvas só é renderizado em um Chrome temporário offline sem scripts nem rede; nunca envie a referência para a aba compartilhada da implementação.
- **Estabilidade de medição (100 ms):** se duas capturas separadas por ≥ 100 ms diferirem, retorne `AppError::UnstableComparison`, suspenda aquela medição e mantenha a prévia funcionando; restaure sempre rolagem e animações da aba ao terminar (inclusive em erro ou cancelamento).
- **Linha do elemento (`pick_element`):** o React guarda a posição no módulo servido, nunca no arquivo, e o Fast Refresh mantém a do módulo antigo. Por isso o código vem do Chrome (`Debugger.getScriptSource`), não de um novo `fetch`. Desligue sempre o `Debugger` ao terminar, ou um `debugger` do app para a página.
- **Origem do elemento (`inspect.js`):** o React reaproveita o fiber para o próximo elemento do mesmo tipo e mantém a pilha (`_debugStack`) do primeiro. A linha ou o arquivo de outro elemento é pior que nenhum, então responda só o que der para confirmar:
  - **com linha:** o fiber nunca foi atualizado, os `props` atuais são os de um elemento que o pai recebeu (exceto em `React.memo`, abaixo), ou só um dos elementos que o componente recebeu pode ter sido clonado nele (`asChild`, `render`);
  - **só o arquivo:** o componente que retornou o primeiro elemento é o mesmo que retornou o atual, ou o clone não se distingue de outro elemento do mesmo arquivo. A linha também cai quando o código no disco já não é o da página;
  - **sem origem:** os outros casos, como o elemento que uma função recebida retorna (render prop), dois componentes de mesmo nome que não dá para distinguir e um dono incerto;
  - **dono (`_debugOwner`):** o React só o copia ao criar a segunda versão do fiber. Quando muda apenas o conteúdo de um elemento, a página volta a usar a outra versão, que pode ter o dono do elemento anterior. Se as duas versões têm os mesmos `props` e donos diferentes, só responda se os `props` forem os de um elemento recebido;
  - **`React.memo` sem função de comparação (também dentro de `lazy`):** quando os `props` do elemento seguinte são iguais, o React mantém os do anterior. Em um fiber desses já atualizado, os `props` não dizem qual elemento está na página e não dão a linha;
  - **limites conhecidos:** depois que a página é atualizada, ainda pode sair a origem de outro elemento quando:
    - o componente mostra primeiro um elemento próprio e depois um que o React também atribui a ele, mas que nasceu em outro lugar: o que uma função retorna, ou o clone com `ref` de um elemento que chegou por contexto ou dentro de um objeto, ou que ganhou outros `children`. Em um componente do app, sai o arquivo dele, sem a linha. Em um de biblioteca, sai a linha em que o app o usa, a não ser que ele receba em uma prop uma função que possa retornar um elemento (sem origem);
    - o componente cria um elemento próprio com `ref` e sem `children` escrito no JSX (vazio ou com `{...props}`), que começa com os `props` de outro do mesmo tipo que ele recebeu e não exibe, como um `fallback` vazio. Sai a origem do recebido. Sem `ref`, ou com `children` no JSX, o dono ou a ordem dos `props` costuma provar que não é um clone, mas não durante uma transição em espera (abaixo);
    - uma `startTransition` que renderiza o pai de novo espera, por exemplo por dados, depois de uma troca de elemento e de uma atualização abaixo dele. O dono antigo pode ficar até nas duas versões do fiber, e sai a origem do elemento anterior;
    - o componente mostra um elemento que chegou por contexto ou dentro de um objeto, ou um clone dele, e também recebeu outro do mesmo dono e tipo, cujos `props` e `children` o exibido também tem. Se o clone tem `ref`, nem o dono precisa ser o mesmo. Sai a linha do recebido;
  - **alcance:** a busca vai até 80 fibers e continua depois que a lista de seis nomes enche. O conteúdo de um menu do Radix e as barras do Recharts ficam 38 fibers abaixo do app.
- **Critério de prévia salva (`finish_preview`):** salvar `.figmify/preview-<id>.png` exige mudança real no digest dos arquivos do repositório (`workspace::repository_files::implementation_digest`) **e** edição ACP ou mudança real de pixels — nunca salve por rolagem/animação pura ou edição revertida.
- **Filtro de teste preservado:** mantenha `mod tests;` em `browser/mod.rs` para que `pnpm test:browser` (`browser::tests::chrome_`) continue encontrando os testes reais.

## Validação e skill

Use a skill [`browser-visual-review`](../../../.agents/skills/browser-visual-review/SKILL.md) ao mexer neste módulo.

```bash
pnpm test:rust
pnpm test:browser
```
