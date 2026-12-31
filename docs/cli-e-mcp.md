# CLI e acesso local por MCP

## Usar arquivos sem abrir a janela

Depois de instalar as dependências com `pnpm install --frozen-lockfile`, compile o binário com `cargo build --manifest-path src-tauri/Cargo.toml --locked --bin braid-cli`. No diretório do projeto que contém o arquivo, use o binário de `src-tauri/target/debug` pelo caminho completo ou adicione a pasta ao PATH.

```sh
braid-cli info Telas.fig --root . --json
braid-cli tree Telas.fig --root .
braid-cli find Telas.fig 'Checkout' --root .
braid-cli query Telas.fig '//FRAME[@width < 400]//TEXT' --root . --limit 20 --json
braid-cli diff Telas.fig Revisao.fig --root . --node 1:10 --json
braid-cli lint Telas.fig --root . --preset accessibility --json
braid-cli tokens Telas.fig --root . --json
braid-cli export Telas.fig --root . --node 1:10 --out saida/tela.svg
braid-cli export Telas.fig --root . --out saida/tokens.json
```

Cada caminho deve ficar em `--root`. A CLI rejeita travessia, links simbólicos e pastas protegidas. Um destino existente exige `--force`. A saída padrão é JSON identado. Com `--json`, cada resposta ocupa uma linha. Em caso de erro, a CLI usa a saída de erro e retorna código diferente de zero.

- `tree` mostra a hierarquia com IDs e medidas. `find` procura o nome exato.
- `query` aceita passos de filho `/`, descendente `//`, tipo ou `*` e um predicado por passo. Use `=` ou `!=` com texto entre aspas para `name`, `id`, `type` e `text`. Para `x`, `y`, `width`, `height`, `opacity` e `radius`, use números sem aspas, inclusive com `<`, `<=`, `>` e `>=`. A raiz contém as páginas. Para continuar, passe `nextOffset` como `--offset` até receber `null`. O limite por página vai de 1 a 500.
- `diff` compara a mesma camada em dois arquivos pelo ID, usando o motor de comparação de versões do Canvas. Mostra as adições, remoções e alterações sem gravar um baseline.
- `lint` aceita `--node` e os [conjuntos de verificações](code-e-agente.md#verificar-o-design-e-usar-o-guia-do-projeto). Os achados são dados para revisão e não encerram o processo com erro.
- `export` usa a extensão do destino. SVG, PNG e PDF usam a representação SVG do backend para a camada indicada ou a primeira camada visível no topo de uma página. O exportador preserva a ordem dos preenchimentos, os gradientes e as imagens PNG, JPEG, GIF e WebP incorporadas ao arquivo. Não carrega imagens externas. Aceita até 64 MiB de imagens em base64, com até 16 megapixels por imagem e 64 megapixels no total. A prévia pode diferir do Canvas em efeitos, recortes e fontes. Máscaras de qualquer tipo aparecem como camadas comuns e não recortam as que estão acima. As linhas usam as [mesmas métricas do Canvas](fontes-locais.md). PNG e PDF usam fontes instaladas e a Inter incluída no aplicativo e aceitam até 16 megapixels e 16.384 px por eixo. O PDF contém uma imagem sobre fundo branco. CSS e JSON DTCG incluem por padrão os tokens das telas e os nomes semânticos usados pelos componentes. Quando o arquivo só contém uma biblioteca, todos os tokens entram.
- O comando `tokens` lista todos os tokens e marca os usados nas telas com `inUse`. Para incluir também os demais na saída CSS ou DTCG, acrescente `--all-tokens` a `tokens` ou `export`.

## Conectar uma ferramenta externa

1. Abra o projeto e entre em **Configurar agente → Atividade MCP**.
2. Clique em **Ativar MCP externo somente leitura**. A escolha tem efeito imediato. Aplicativos locais executados pela sua conta poderão consultar os documentos abertos, inclusive conteúdo ainda não salvo.
3. No cliente MCP, selecione o transporte stdio, informe o caminho do executável `braid-cli` e use `mcp` como único argumento. Inicie a conexão após ativar a sessão.
4. Clique em **Atualizar atividade** para consultar as últimas 100 chamadas do projeto. Expanda um item para ver parâmetros filtrados e abrir uma camada. Textos enviados, conteúdo de arquivos, argumentos arbitrários e resultados brutos ficam fora do histórico.
5. Use **Desligar MCP externo** para revogar a sessão. A troca de projeto também revoga o acesso. Depois de reativar, reconecte o cliente.

O processo da CLI usa uma [ponte HTTP local](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) em porta dinâmica no IPv4 de loopback. O aplicativo cria um descritor temporário da sessão na pasta de dados da conta, com acesso privado no Unix. O serviço confere o destino, a origem quando presente e a credencial a cada pedido. O cliente ignora proxies e redirecionamentos. O endpoint externo permite apenas ferramentas de consulta ao design. Não há edição, gravação, terminal nem controle do Chrome por essa conexão.

## Ferramentas do agente

Na CLI externa e em Designer, use `list_documents` e `list_frames` para escolher o documento. Em Tarefas, `list_frames` já traz os documentos, as páginas e as telas. Envie o `docId` em cada chamada para evitar que clientes simultâneos mudem a seleção dos demais. `query_nodes`, que não faz parte de Tarefas, recebe `docId`, `query`, `offset` e `limit`. Apenas os dois primeiros campos são obrigatórios.

Só o agente de Tarefas, durante um pedido com uma tela anexada, recebe o campo `prototype`, com os fluxos e as ligações do protótipo. `get_implementation_context` o traz para as camadas da página pedida que estão no alcance que a pessoa escolheu em [**Protótipo**](code-e-agente.md#escolher-quanto-do-protótipo-o-agente-recebe). `list_frames` o traz para o arquivo da seleção apenas com **Arquivo inteiro**, em até 64.000 bytes, e informa em `omittedFlows`, `omittedLinks` e `omittedScrolling` quantos itens ficaram fora. Nenhum argumento muda o alcance. A CLI externa, Designer e o snapshot usado sem a ponte ao vivo não recebem esse campo.

No aplicativo, somente o agente de Designer em turno de design pode usar `batch`. Envie `docId` e uma lista `updates` de 1 a 128 itens com `nodeId` e os campos de `update_node`. Uma falha cancela o lote inteiro. Uma edição bem-sucedida gera uma única entrada em Desfazer.
