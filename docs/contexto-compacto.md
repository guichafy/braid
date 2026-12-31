# IR compacta e Design-JSX

Em Designer e Tarefas, use `get_implementation_context` com `docId`, `nodeId` e `compact: true`. Percorra `nextOffset` até `null`. Cada página contém até 64 camadas visíveis e seus próprios dicionários. O formato antigo continua disponível omitindo a opção. Em `get_frame_ir`, disponível em Designer e na CLI externa, o padrão continua sendo Markdown.

A primeira página também traz `tokenDrift`, com os desvios de cor da seleção inteira, inclusive das camadas que vêm nas páginas seguintes. Cada item informa a camada, a cor usada e o token mais próximo. A lista tem até 64 itens, e `tokenDriftTotal` informa quantos existem. Para ver os demais, peça o contexto de uma camada menor.

Para reconstruir uma camada, combine o corpo de `elements[template]` com os campos da ocorrência e substitua cada referência `{"style":"s0"}` pelo valor em `styles.s0`. Junte `textStyle` ao conteúdo e aos trechos de `text`. As coordenadas fracionárias, IDs e relações de parentesco permanecem em cada ocorrência. A contagem acontece depois de extrair corpos repetidos, de modo que um estilo exclusivo do corpo fica nele. Estilos nomeados e pinturas vinculadas continuam identificáveis mesmo com um uso. A resolução das props acontece antes do processamento.

As duas ferramentas aceitam `format: "jsx"` para receber um fragmento declarativo em `jsx` com os mesmos dicionários. Os atributos são dados JSON. O fragmento usa `parentId` para permitir uma página iniciada no meio da árvore. Nunca execute esse conteúdo. A composição continua pelo contrato validado de `compose_frame`, com até 128 camadas.

O pedido do agente reserva até 16 KiB para a descrição da seleção com MCP e 64.000 bytes sem MCP. Se o Markdown ultrapassar esse limite, o Braid tenta enviar a IR compacta inteira, com medidas, formas, fontes e vínculos. Se ela também exceder o limite, envia um resumo por seções, agrupando repetições. O resumo calcula a assinatura de cada camada uma vez, dos filhos para os pais, e reutiliza os grupos ao tentar níveis menores de detalhe. O pedido indica quando precisou omitir camadas. Com MCP, o agente pode consultar a árvore inteira por páginas.

Em Tarefas, os [fluxos e as ligações do protótipo](code-e-agente.md#escolher-quanto-do-protótipo-o-agente-recebe) entram antes da descrição, em uma linha de JSON, e contam no mesmo limite. Eles podem ocupar um quarto do limite, ou o que a descrição em Markdown deixar livre, se for mais. Quando não cabem, o pedido informa quantas ligações ficaram fora. Sem protótipo no arquivo, o pedido e a IR não mudam. Em `get_implementation_context`, o campo `prototype` acompanha as camadas de cada página, também com `compact` e `format: "jsx"`.

## Medição reproduzível

Rode `BRAID_MEASURE_CONTEXT=1 cargo test --locked --manifest-path src-tauri/Cargo.toml --lib compact_context -- --nocapture --test-threads=1`. Os pares FULL/COMPACT e SHOWCASE/DENSE no stderr contêm apenas dados das amostras geradas. Conte cada JSON sem o prefixo nem a quebra final com `tiktoken.get_encoding("o200k_base").encode` e some por grupo. Os números de tokens variam com o identificador gerado do documento.

| Amostra | Bytes originais | Bytes compactos | Tokens originais | Tokens compactos |
| --- | ---: | ---: | ---: | ---: |
| Frame com 63 instâncias de Button e posições fracionárias | 35.278 | 11.619 | 11.152 | 4.178 |
| Quatro páginas do showcase gerado, 112 camadas visíveis | 98.739 | 83.508 | 32.662 | 27.724 |

No caso repetitivo, a redução medida foi de 67,1% em bytes e 62,5% em tokens. O teste exige redução de pelo menos 50% em bytes, expande e compara cada linha, confere os vínculos e verifica a última camada na seleção longa enviada ao ACP. A economia depende da repetição. Telas heterogêneas como o showcase usam menos referências.

## Comparação do Dashboard

Na [auditoria de importação](testes-e-qualidade.md#medir-a-importação-de-um-template-da-community), usamos a mesma IR de 600 camadas do frame `Pages / Dashboard` do [Material Dashboard Shadcn da Creative Tim](https://www.figma.com/community/file/1557392507435409813) (CC BY 4.0). Isolamos o efeito do limite de 16 KiB aplicando o corte anterior e o resumo à mesma leitura do arquivo.

Cada agente Codex recebeu apenas uma versão da IR e o mesmo pedido de reproduzir a página em HTML, CSS e SVG locais, sem imagens de referência, MCP, rede ou JavaScript. Abrimos cada resultado no Chromium a 1.440 × 2.262 px e contamos quantos dos 132 textos distintos da IR coincidiam com o texto de um elemento ou nó de texto visível. A comparação ignora maiúsculas e normaliza espaços.

| Descrição entregue ao agente | Bytes | Textos correspondentes |
| --- | ---: | ---: |
| Markdown cortado no último caractere UTF-8 que cabe | 16.384 | 24 de 132 |
| Resumo com repetições agrupadas | 15.692 | 131 de 132 |
| Resumo que recupera textos longos quando há espaço | 15.769 | 131 de 132 |

O corte interrompeu o terceiro gráfico. O primeiro resumo incluiu a tabela, os gráficos abaixo dela e o rodapé, mas abreviou a descrição do banner. Na última versão, o banner veio inteiro. A única divergência automática foi o crédito do rodapé, que apareceu completo, dividido entre nós de texto e negrito. O teste `summaries_keep_long_copy_when_there_is_space_after_dropping_styles` cobre essa recuperação de texto.

Foi uma geração por versão. A contagem mede cobertura textual e pode perder frases divididas entre elementos. Cores, fotos e traçados aproximados exigem revisão visual separada. O resultado também pode mudar com outros modelos ou consultas ao MCP.
