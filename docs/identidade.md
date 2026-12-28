# <img src="../src/assets/braid.svg" width="36" height="36" align="center" alt=""> braid

**Design, código e deploy. Entrelaçados.**<br>
*Design, code, ship. Woven together.*

Na assinatura visual, escreva **braid** em minúsculas. Em textos e no nome do aplicativo, use **Braid**. A tela de Projetos reúne o símbolo, o nome e a frase em português. No editor, o símbolo leva de volta a Projetos.

## Símbolo

As faixas brancas se alternam por cima e por baixo nos cruzamentos. O espaço laranja entre elas mantém a trama legível em tamanhos pequenos. Preserve as proporções, o fundo e os recortes do [SVG original](../src/assets/braid.svg). O favicon e a barra superior usam o mesmo arquivo. Depois de editá-lo, rode `pnpm icons` para gerar PNG, ICO e ICNS. O [gerador](../scripts/icons.mjs) já reserva a margem do Dock no macOS.

## Interface do Studio

O Braid adapta o estilo **Mira** do shadcn/ui ao editor desktop. Os controles têm raio de 6 px e os cartões, de 8 px. A ação principal em Projetos tem 32 px de altura. Títulos e texto usam **Inter** variável, incluída no aplicativo. Os ícones de interface vêm do **Lucide**.

| Papel | Claro | Escuro |
| --- | --- | --- |
| Área de trabalho | `#FAFAF9` | `#100F0E` |
| Painel | `#FFFFFF` | `#1C1917` |
| Texto principal | `#1C1917` | `#FAFAF9` |
| Texto auxiliar | `#57534E` | `#B4AEAA` |
| Ação com texto branco | `#C2410C` | `#C2410C` |
| Links e foco | `#A83700` | `#FF9A52` |
| Fundo de seleção | `#FFEDD5` | `#432311` |

**Stone** define as superfícies e a escala dos gráficos. **Orange** identifica a marca e as ações. O símbolo usa `#E34B00`. Botões com texto branco usam um laranja mais escuro para preservar o contraste. Cores de estado, componentes, sintaxe e ferramentas do Canvas mantêm funções próprias.

Use os [tokens semânticos do Studio](../src/index.css) e o [ritmo tipográfico do chat](../src/typeset.css). A aparência do Studio é independente do [tema do projeto](temas-e-formulas.md), das tintas do documento e dos componentes Radix UI e Base UI gerados para a pessoa.

## Identificadores

O pacote e o servidor MCP se chamam `braid`. O executável de linha de comando é [`braid-cli`](cli-e-mcp.md). O identificador do aplicativo é `dev.braid.app`. Preferências locais usam o prefixo `braid.` e os projetos usam `.braid/` e `braid.connect.json`.

A versão de pré-lançamento não transfere pastas, históricos, vínculos ou preferências anteriores automaticamente. O leitor de `.fig` e da área de transferência reconhece a identificação anterior das instâncias. Ao escrever uma entrada de metadados, o Braid usa `pluginID` igual a `braid` e preserva os dados de outros plugins.
