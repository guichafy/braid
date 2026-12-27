# Origem dos elementos React em `inspect.js` e `pick_element`

Detalhamento técnico extraído de [src-tauri/src/browser/AGENTS.md](../../../../src-tauri/src/browser/AGENTS.md) para consulta ao alterar a resolução de arquivo e linha em [inspect.js](../../../../src-tauri/src/browser/inspect.js), [inspect.rs](../../../../src-tauri/src/browser/inspect.rs) ou [source_map.rs](../../../../src-tauri/src/browser/source_map.rs) (veja também [SKILL.md](../SKILL.md)).

## 1. Por que `pick_element` lê o módulo direto do Chrome

- Na leitura de `_debugStack`, a posição se refere ao módulo servido pelo Vite. O Fast Refresh pode manter o elemento vinculado a uma versão anterior do módulo.
- Nesse ramo, `inspect_element` retorna apenas o caminho relativo ao repositório. Na seleção confirmada, `pick_element` lê o módulo em execução via `Debugger.getScriptSource`, aplica o source map embutido pelo Vite e remapeia a linha para o arquivo em disco. No ramo `_debugSource`, a inspeção pode incluir linha e coluna já no retorno de `inspect_element`.
- Durante a leitura, `pick_element` ativa `Debugger.setSkipAllPauses` e **sempre** executa `Debugger.disable` e `Runtime.releaseObjectGroup("figmify-picker")` ao terminar, evitando que um `debugger` do app trave a página ou vaze referências no runtime.

## 2. Regras de proveniência sobre fibers reaproveitados (`inspect.js`)

O React reaproveita o mesmo fiber para o próximo elemento do mesmo tipo e preserva a pilha de criação (`_debugStack`) do primeiro. Apontar o arquivo ou a linha de outro elemento é pior do que omitir a origem; por isso, responda apenas o que for comprovável:

- **Com linha:** apenas quando o fiber nunca foi atualizado, quando os `props` atuais são os de um elemento que o pai recebeu (exceto em `React.memo`, abaixo) ou quando somente um dos elementos recebidos pelo componente pode ter sido clonado nele (`asChild`, `render`).
- **Só o arquivo:** quando o componente que retornou o primeiro elemento é o mesmo que retornou o atual, ou quando o clone não se distingue de outro elemento do mesmo arquivo. Quando o arquivo mudou, `current_line` mantém a linha se ela continua intacta no prefixo ou no sufixo, ou é única nas duas versões. Se não for possível remapeá-la, retorne só o arquivo.
- **Sem origem:** todos os demais casos, como elemento retornado por função recebida (render prop), dois componentes de mesmo nome indistinguíveis ou dono incerto.

### Dono (`_debugOwner`) e `React.memo` / `lazy`

- **Dono (`_debugOwner`):** o React só copia `_debugOwner` ao criar a segunda versão do fiber. Quando muda apenas o conteúdo de um elemento, a página volta a usar a versão alternada, que pode carregar o dono do elemento anterior. Se as duas versões têm os mesmos `props` e donos diferentes, só responda se os `props` corresponderem aos de um elemento recebido.
- **`React.memo` sem função de comparação (inclusive dentro de `lazy`):** quando os `props` do elemento seguinte são iguais, o React mantém os do anterior. Em um fiber desses já atualizado, os `props` não identificam qual elemento está na página e não autorizam informar a linha.

## 3. Limites conhecidos após atualização da página

Mesmo com essas guardas, depois que a página atualiza ainda pode sair a origem de outro elemento em quatro cenários específicos:

1. **Elemento próprio substituído por outro atribuído ao mesmo componente:** o componente exibe primeiro um elemento próprio e depois outro que o React também atribui a ele, mas nascido fora — o retorno de uma função, ou o clone com `ref` de um elemento vindo por contexto, dentro de um objeto ou que ganhou outros `children`. Em componente do app, sai apenas o arquivo dele (sem linha). Em componente de biblioteca, sai a linha em que o app o usa, exceto se ele receber em uma prop uma função capaz de retornar um elemento (nesse caso, sem origem).
2. **Elemento próprio com `ref` e sem `children` no JSX parecendo clone:** o componente cria um elemento próprio com `ref` e sem `children` escrito no JSX (vazio ou com `{...props}`), começando com os `props` de outro elemento do mesmo tipo que recebeu mas não exibe (por exemplo, um `fallback` vazio). Sai a origem do elemento recebido. Sem `ref`, ou com `children` no JSX, o dono ou a ordem dos `props` costuma provar que não é clone, salvo durante uma transição pendente (item 3).
3. **`startTransition` pendente após troca e atualização interna:** uma `startTransition` que renderiza o pai de novo fica aguardando (por exemplo, por dados) depois de uma troca de elemento e de uma atualização abaixo dele. O dono antigo pode permanecer nas duas versões do fiber, fazendo sair a origem do elemento anterior.
4. **Elemento de contexto/objeto indistinguível de outro recebido:** o componente exibe um elemento vindo por contexto ou dentro de um objeto (ou clone dele) e também recebeu outro do mesmo dono e tipo cujos `props` e `children` estão contidos no exibido. Se o clone tiver `ref`, nem o dono precisa coincidir. Sai a linha do elemento recebido.

## 4. Alcance da busca na árvore de fibers

- A travessia percorre até **80 fibers** e continua mesmo depois que a lista de **6 nomes** de componentes na pilha visível enche.
- Esse alcance é necessário porque elementos reais de bibliotecas — como o conteúdo de um menu do Radix UI e as barras do Recharts — ficam **38 fibers** abaixo do componente do app.
