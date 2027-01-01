# Grade e controles de protótipo

## Organizar um frame

No inspetor de **Design**, ative **Auto Layout** e escolha **Grid**. Em **Colunas**, experimente `80px 1fr 2fr`. A primeira coluna mede 80 pixels. As outras dividem o espaço disponível na proporção de um para dois, descontados os intervalos e o preenchimento. Use `hug 60px` em **Linhas** para ajustar a primeira ao conteúdo e dar altura fixa à segunda. Separe as medidas por espaços e confirme com Enter ou saindo do campo.

Ajuste **Entre colunas** e **Entre linhas** independentemente. Selecione uma camada filha em **Fluxo** para escolher a coluna e a linha iniciais e quantas células ocupar. Em **Automática**, o Taffy escolhe a posição livre. **Livre** retira a camada do fluxo. O inspetor aceita até 128 trilhas por eixo e extensões de 1 a 128. Uma trilha proporcional precisa de um valor positivo.

O backend calcula as caixas que DOM/SVG e Skia desenham. O arquivo usa o modo nativo `GRID`, mapas de posição e dimensionamento, intervalos, âncoras e extensões. Redimensionar a trilha mantém a identidade das células vinculadas. Em esquemas antigos sem suporte nativo, o Braid guarda os dados nos metadados do plugin. A edição cobre medidas fixas, proporcionais e ajuste ao conteúdo. O inspetor não edita separadamente limites mínimos e máximos de uma mesma trilha.

## Usar a biblioteca durante a reprodução

1. Insira uma instância da **Biblioteca.ds.fig** de um projeto shadcn Radix UI ou Base UI.
2. Selecione a instância, abra **Protótipo** e marque **Controle interativo**. A marca é uma propriedade da camada e participa do histórico e do salvamento.
3. Clique em **Reproduzir**. Use Tab e Shift+Tab para mover o foco. Espaço alterna Switch e Checkbox. Input e Textarea aceitam edição. Select permite selecionar pelo teclado. Em Tabs, use as setas, Home e End. Uma instância com chave `shadcn:slider` também aceita as setas.
4. **Reiniciar**, trocar o fluxo ou fechar o reprodutor descarta os valores. O arquivo conserva apenas a escolha de ativar o controle.

Ao salvar e reabrir um arquivo, cada instância aninhada mantém suas próprias configurações de grade e de **Controle interativo**. Ao editar o componente de origem, as instâncias acompanham as propriedades herdadas e preservam os ajustes locais. Por exemplo, mudar a quantidade de linhas de uma célula na instância ainda permite que a quantidade de colunas acompanhe o componente.

O reprodutor reconhece as chaves da biblioteca e usa elementos HTML locais com semântica de teclado. Respeita o estado inicial e as variantes desabilitadas. Os componentes de código do repositório não são carregados. Em Select, personalize o texto da instância usando `Cidade | Recife | Curitiba`. Sem opções explícitas, o protótipo oferece três opções de exemplo.

### Vincular um controle a uma variável

Quando a camada do controle tem uma variável de tipo compatível, o controle mostra o valor dela e o altera durante a reprodução. O que a pessoa digita ou escolhe passa a valer para condições e textos das telas seguintes. Sem um vínculo compatível, o valor fica só no controle, como antes.

| Controle | Tipo da variável | Onde fica o vínculo |
| --- | --- | --- |
| Switch e Checkbox | Booleano | Propriedade `checked` da variante, ou `checked` ou `value` na instância |
| Slider | Número | `value` na instância |
| Input e Textarea | Texto | `value` ou o texto da instância, ou a primeira camada de texto dentro dela |
| Select | Texto | O mesmo de Input. Para manter as opções no texto, vincule `value` na instância |
| Tabs | Texto | `value` na instância, com o nome da aba, ou a propriedade `activeTab` da variante, com `first`, `second` ou `third` |

Se o vínculo está na camada de texto, o valor inicial da variável aparece como texto de exemplo quando o campo fica vazio. Em Select, ele também traz as opções, separadas por `|`. Uma expressão, como a negação de outra variável, não conta como vínculo, porque o controle não teria onde gravar.

O vínculo também vale quando a camada segue uma propriedade do componente, e a instância liga essa propriedade a uma variável. Isso inclui as propriedades de texto e as de mostrar ou esconder a camada.

## Animar camadas entre telas ou variantes

Em **Transição**, selecione **Smart Animate**. Dê às camadas o mesmo nome, tipo e caminho de grupos nas duas telas ou variantes. Nomes repetidos entre irmãos seguem a ordem das camadas. Experimente manter o nome de um botão e mudar sua posição, largura, cor, raio, borda ou sombra na tela seguinte.

O reprodutor interpola as camadas correspondentes. Quando há várias cores sólidas no fundo de uma instância, ele combina as tintas antes de animar a cor. Assim, os elementos internos continuam se movendo durante a troca de variante. As demais aparecem ou desaparecem gradualmente. Conteúdos incompatíveis, como textos diferentes, usam dissolução. Mudanças de tamanho de fonte também usam dissolução, assim como as de arco em elipses. O ritmo pode usar curvas de antecipação, ultrapassagem, espera ou mola. A reprodução aproxima as molas por amostragem e aceita curvas cúbicas personalizadas válidas que já estejam no arquivo. A preferência de movimento reduzido desativa a animação.

A cor e a espessura das bordas mudam aos poucos, inclusive em vetores e linhas. O mesmo vale para sombras e desfoques, tanto da camada quanto do fundo. Se só uma das telas tem a borda ou o efeito, ele surge ou some durante a animação. A borda já aparece com a espessura final, e só a cor muda. Uma sombra externa que vira interna troca de uma vez. As camadas fixas e adesivas se movem a partir do lugar em que a rolagem as mantém, e uma instância fixa ou adesiva continua presa ao trocar de variante.

Ao arrastar uma camada que muda de posição entre telas, o controle acompanha o ponteiro pelo percurso até o destino. Por exemplo, se um botão de 55 px se desloca 225 px, arraste 225 px na escala de 100% para completar o movimento. Um ícone decorativo sobre o botão deixa o gesto passar. Ao desenhar setas com contorno fechado já calculado pelo Figma e rede vetorial, o Braid preenche o contorno uma única vez.

Em arquivos do Figma que combinam Smart Animate com uma transição direcional, as camadas sem par seguem a transição principal. As camadas fixas com par ficam no lugar e as fixas sem par usam dissolução. Em **Deslizar**, o fundo se desloca um quarto da tela e perde metade do brilho. Ao voltar, o movimento se inverte.

## Montar sequências de ações

Em **Designer → Protótipo**, uma ligação pode ter várias ações no mesmo gatilho. Use **Adicionar ação** e mude a ordem com as setas de cada ação. Elas executam de cima para baixo.

- **Definir variável:** escolha a variável, a operação e o valor. A operação pode ser **Definir como**, **Somar** ou **Subtrair**. Em textos, **Juntar ao fim** substitui a soma. O valor é fixo ou vem de outra variável do mesmo tipo. Ele vale só no modo em uso na camada que tem a ligação.
- **Trocar modo:** escolha a coleção e o modo.
- **Condição:** em **Se**, compare uma variável com um valor fixo ou com outra variável. **Adicionar comparação** junta mais de uma, todas com **E** ou todas com **Ou**. **Então** e **Senão** têm as próprias listas de ações, que aceitam outras condições. Cores não podem ser comparadas.

O painel oferece as variáveis e coleções que estão neste arquivo, inclusive as cópias de uma biblioteca que o Figma guarda nele. As que só existem em outra biblioteca aberta não aparecem, porque o arquivo não teria como identificá-las.

Uma expressão criada no Figma que não cabe nesses campos aparece como um resumo, por exemplo **count = se(aberto; count; 1,5)**. Ela continua igual no arquivo, mesmo que você edite, mova ou remova as outras ações da ligação. O mesmo vale para ações que o Braid não conhece. Uma ligação de teclado continua só para leitura.

Cada lista aceita até 128 ações, uma condição pode ficar dentro de outra até 16 vezes e cada condição tem até 24 comparações. Ao chegar a um limite, o painel desativa a opção e diz o motivo. A reprodução também conta até 512 passos por ligação, somando ações e partes de cada valor. Se a sequência puder passar disso, um aviso na ligação diz que ela pode não funcionar.

Ao duplicar telas juntas, os destinos dentro das condições passam para as cópias. **Copiar p/ Figma** leva só as variáveis usadas pelas ligações, inclusive as das outras variantes que vão junto com uma instância. Se um dos ramos aponta para uma tela fora da seleção, a cópia fica sem a ligação inteira, porque uma parte dela mudaria o comportamento. Em um arquivo de uma versão antiga do Figma, que não conhece uma dessas ações ou só guarda uma ação por camada, a camada mantém as ligações já salvas e o Braid avisa ao salvar.

## Executar ações importadas

Abra um arquivo com ligações de variáveis e reproduza a tela. **Definir variável** aceita números, texto, booleanos e cores. **Trocar modo** escolhe um modo da coleção. **Condição** avalia os ramos em ordem e executa o primeiro verdadeiro ou o último sem condição. A sequência pode, por exemplo, somar um a um contador e navegar quando ele alcançar três. A troca de variante e a ação **Abrir link** podem aparecer sozinhas, em uma sequência ou no ramo de uma condição. O link só mostra o endereço, para a pessoa abrir ou copiar. Valores, modos e variantes são locais a cada reprodução.

O reprodutor interpreta os dados Kiwi das ligações. Aceita referências e aliases, aritmética, comparação, lógica, conversão de texto, expressão ternária, valor em outro modo (`VAR_MODE_LOOKUP`) e escolha de variante (`RESOLVE_VARIANT`). O painel [edita as formas mais comuns](#montar-sequências-de-ações) e mostra um resumo das outras. Não há campo para escrever uma expressão livre.

Os valores aparecem em uma cópia da tela, nas propriedades vinculadas a variáveis:

- **Camada:** visibilidade, opacidade (de 0 a 100, como no Figma), largura, altura, raio uniforme ou de cada canto, preenchimentos, traços e espessura do traço.
- **Auto Layout:** espaçamento entre itens e os quatro paddings. O layout é recalculado na cópia.
- **Texto:** conteúdo, tamanho, peso, altura da linha e espaçamento entre letras. Ao trocar o conteúdo, o estilo base permanece. Um trecho com estilo próprio continua se ainda couber no novo texto, e o que ia até o fim acompanha o novo fim.
- **Variante:** vale a última mudança. Quando o valor pedido pela variável muda, a instância troca para a variante correspondente, e as propriedades sem vínculo ficam como estavam. Uma troca por clique ou por tempo permanece até esse valor mudar de novo. Passar o ponteiro ou pressionar vale enquanto o gesto dura. Se o gesto muda só outras propriedades, a vinculada continua acompanhando a variável. Ao terminar, a instância volta à variante anterior ou à que a variável pediu nesse meio-tempo. Ações sobre outras variáveis não alteram a instância. Se nenhuma variante tiver a combinação pedida, a instância continua com a que está na tela. Como no Figma, maiúsculas e minúsculas não fazem diferença, e um booleano só escolhe entre `True` e `False`.

Uma referência por ID só encontra a variável com esse ID. Se ele não existir, a sequência é cancelada, mesmo que outra variável tenha esse texto como nome. O nome só vale quando a ligação não traz o ID. O reprodutor procura primeiro no documento e depois nas bibliotecas abertas. Se houver mais de uma variável com o nome no mesmo lugar, nenhuma é escolhida.

O interpretador limita uma interação a 512 etapas, 128 ações por lista, 16 níveis de condicionais e 24 de expressões ou aliases. Um alvo, modo ou variante inexistente, operação desconhecida, divisão por zero ou condição inválida cancela a sequência sem aplicar resultados parciais. Nenhum código do arquivo é executado. A interação Kiwi original permanece em `source` e volta ao arquivo ao salvar.

## Acompanhar o estado da reprodução

Na apresentação, clique em **Estado** para abrir o painel com o que a reprodução guarda na memória. Ele começa fechado e não aparece na prévia fixa.

- **Variáveis:** aparecem por coleção, com o valor que têm na tela atual. As coleções de bibliotecas abertas começam recolhidas. Mude um valor para testar um ramo de uma condição e confirme com Enter ou saindo do campo. Números precisam ser finitos, cores usam `#RRGGBB` ou `#RRGGBBAA` e textos têm até 16.384 caracteres. Um valor inválido não é aplicado, e Esc desfaz o que foi digitado e fecha o painel. Uma variável alterada mostra o valor inicial e o botão **Restaurar**.
- **Modo:** troca o modo da coleção. Como no Figma, um valor alterado vale só no modo em que você o mudou. Ele reaparece quando esse modo volta.
- **Variantes trocadas:** lista as instâncias que não estão na variante do arquivo. Se nenhuma variante tem a combinação pedida pelas variáveis, ou se a variável não existe, a instância continua como estava, e o painel mostra o motivo.
- **Overlays abertos:** lista a pilha, a partir do que está na frente.
- **Ações recentes:** guarda as últimas 20. Quando uma sequência é cancelada, mostra o motivo, como uma divisão por zero ou uma variável que não existe. Repetições seguidas aparecem uma vez.

**Restaurar valores** devolve todas as variáveis e os modos ao início, sem mudar de tela. As instâncias voltam para a variante do arquivo, menos quando um gesto ou uma ação **Trocar variante** escolheu a que está na tela. **Reiniciar** também limpa as ações recentes. Nada disso altera o arquivo nem entra em desfazer.

A [RFC de colaboração local](colaboracao-p2p.md) descreve o estudo de uma sessão entre pares. Nenhum serviço de rede foi habilitado para essa proposta.
