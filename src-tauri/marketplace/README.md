# Fontes do marketplace

As fontes oferecem plugins, skills e MCPs avulsos. Em **Explorar**, **Instalar** mostra cada item antes de aprovar. Um plugin passa por uma [revisão completa](#revisão-de-um-plugin). O que não está em uma fonte pode ser [adicionado à mão](#adicionar-à-mão).

Em **Desenvolvedor → Componentes → Plugins → Explorar → Gerenciar fontes**, marque as fontes que devem aparecer. O Braid guarda a escolha e a última consulta nos dados locais do aplicativo, em `plugins-v1/market.json`, e elas valem para todos os projetos deste computador. As versões aprovadas ficam na mesma pasta, por projeto e perfil. Nada disso acompanha um clone do repositório.

As versões anteriores guardavam as fontes e as aprovações por projeto, em `marketplace-v1/`. O Braid não lê nem apaga esses arquivos. Depois de atualizar, cadastre as fontes e aprove os recursos de novo.

Se `market.json` estiver danificado, o Braid volta às fontes incluídas no app, os recursos aprovados continuam valendo, e a aba **Plugins** avisa. A próxima mudança ou consulta feita pela pessoa guarda o arquivo danificado como `market.damaged.json`, no lugar do anterior. Cadastre de novo as fontes que você tinha adicionado.

| Fonte | Recursos |
| --- | --- |
| shadcn/ui | Skill oficial incluída no aplicativo, MCP shadcn e skills do repositório |
| Vercel | Skills de vercel-labs/agent-skills |
| Anthropic | Skills de anthropics/skills |
| Model Context Protocol | MCPs de referência com pacote npm compatível |
| Upstash | MCP Context7 em versão fixa, consultado no npm |
| Plugins da Anthropic | Plugins de anthropics/claude-plugins-official |

## Adicionar uma fonte

Escolha **Adicionar fonte**, informe uma URL pública do GitHub ou `autor/repositório` e clique em **Verificar fonte**. Confira o autor e a prévia antes de escolher **Confiar e adicionar**. É possível desativar e reativar qualquer fonte. O ícone de lixeira remove as fontes adicionadas por você, preservando os recursos instalados e a sessão aberta.

As fontes incluídas no app estão em [marketplace.rs](../src/design_systems/marketplace.rs). A consulta usa até 80 entradas por repositório. As fontes adicionadas podem combinar os formatos abaixo.

- **Skills** em `skills/<pasta>/SKILL.md`, com o campo `name` no cabeçalho.
- **MCPs** com `package.json` na raiz, em `src/<pasta>` ou `packages/<pasta>`. O nome do pacote precisa conter o termo `mcp` separado por hífen ou barra. A versão publicada como `latest` precisa ter versão numérica em três partes, um único executável e indicar o mesmo repositório do GitHub nos metadados do npm. O Braid fixa a versão numérica antes da aprovação. A conexão usa o npx sem argumentos adicionais para o servidor.

- **Plugins** listados em `.claude-plugin/marketplace.json` ou, na falta dele, em `.agents/plugins/marketplace.json`. Veja [Listas de plugins](#listas-de-plugins).

O cadastro é local e vale para todos os projetos e perfis. A aprovação de uma fonte não autoriza a execução dos pacotes. Recursos com o mesmo identificador e tipo compartilham uma entrada, com prioridade para a versão já aprovada. Um nome aprovado de uma fonte não pode ser aprovado de outra no mesmo projeto.

A consulta não instala arquivos nem inicia processos. Ao aprovar uma skill descoberta, o Braid baixa a pasta do commit exibido, com limite de 300 arquivos e 4 MiB, recusa links, confere cada arquivo e guarda a cópia nos dados do aplicativo, sem alterar o repositório. Antes de confirmar, revise o conteúdo do autor. Essa conferência não avalia a segurança das instruções. Um MCP aprovado fica vinculado à versão exata do npm. Novas consultas preservam as versões aprovadas e as entradas distribuídas com o aplicativo em [offers.rs](../src/design_systems/offers.rs).

## Listas de plugins

O Braid lê um arquivo por fonte, com até 4 MiB e 1.000 plugins, no formato do [Claude Code](https://code.claude.com/docs/en/plugins/marketplace-reference) ou do [Codex](https://developers.openai.com/codex/plugins/build). Das fontes incluídas no app, só **Plugins da Anthropic** é lida assim. Ler a lista não baixa nem executa nada dos plugins.

Os nomes, as descrições e os endereços que o Braid guarda de uma fonte somam até 512 KiB. A lista da Anthropic usa cerca de 120 KiB. Se a lista não puder ser lida ou passar de um limite, **Explorar** cita a fonte com o motivo e a última lista continua valendo, mesmo que as skills e os MCPs sejam atualizados. O contrário também vale. Se só uma parte das skills e dos MCPs for lida, ela é atualizada, o resto continua como estava, e a tela avisa. A prévia de uma fonte nova também diz quando a leitura foi parcial. Quando a fonte deixa de ter um deles, ele sai do catálogo.

| Origem do plugin | O que o Braid faz |
| --- | --- |
| Pasta da própria fonte, `github`, `url` do GitHub ou `git-subdir` | Aceita. O commit em `sha` vale mais que `ref`. Um `ref`, ou a falta dele, vira um commit antes do download |
| `command` | Não compatível: “Executa um comando para ser lido” |
| `npm` | Não compatível: “Distribuído pelo npm” |
| `archive`, outros endereços, SSH ou `http` | Não compatível: “Fora do GitHub público” |

Uma entrada com problema aparece com o motivo e não esconde as demais. Isso inclui nome repetido, nome reservado (`braid` e `shadcn`), pasta fora do repositório e versão com caracteres não aceitos. Se o nome se repetir, nenhum dos plugins com ele é aceito.

Os limites de 300 arquivos e 4 MiB, os links e os nomes de arquivo só são conferidos na revisão. Por isso, um plugin sem aviso na lista ainda pode ser recusado. É o caso do `code-modernization`, que passa de 4 MiB.

Um plugin pode ser o repositório inteiro. Quando ele é a raiz da própria fonte, as pastas dos outros plugins da lista ficam fora do pacote e não contam nos limites, exceto as que estão em `skills`, `commands` ou `agents`, que também são itens dele. Se vários plugins usam a raiz, só são aceitos os que listam as próprias `skills`.

## Revisão de um plugin

Todo plugin de uma fonte passa por uma revisão, na instalação e em cada atualização. O Braid baixa os arquivos no commit exato, confere o hash de cada um e mostra os comandos como o autor os escreveu, com a versão do npm já fixada. Ao iniciar um MCP com `npx`, o Braid só acrescenta a opção `--prefix`, explicada no fim desta seção. Nada do plugin é executado, e nada é gravado antes da aprovação: a versão aprovada continua em uso se a revisão falhar ou for abandonada. A aprovação vale só para o conteúdo revisado, uma vez, no projeto ou no padrão em que a revisão foi feita.

A revisão não diz quem publicou um commit. O GitHub também entrega commits de forks no endereço do repositório original.

| MCP do plugin | O que o Braid faz |
| --- | --- |
| `npx`, `bunx` ou `pnpx` com pacote do npm | Troca `@latest`, outra tag, um intervalo ou a falta de versão pela versão exata que o npm informa |
| `uvx`, `uv tool run` ou `pipx run` | Aceita só com a versão exata, como `pacote==1.2.3` |
| `docker run` ou `podman run` | Aceita só a imagem com `@sha256:` |
| `deno`, `uv run --with` ou `go run` com pacote ou endereço | Aceita só com a versão exata |
| Endereço do git, opção desconhecida, `yarn dlx`, `dnx`, `gem exec`, `nix run` ou um desses programas chamado por outro | Não compatível, com o motivo. O resto do plugin continua disponível |
| Variável em `env` que muda pasta pessoal, configuração, proxy, certificado, caminho de busca ou runtime de um programa que baixa pacotes, como `HOME`, `npm_config_registry` ou `GOPROXY`. `NODE_ENV`, `NODE_NO_WARNINGS`, `PYTHONUNBUFFERED`, `PYTHONDONTWRITEBYTECODE` e `PYTHONUTF8` são aceitas | Não compatível. Com outro programa, aceita com um aviso |
| Variável no nome do programa, `${env:X}`, `${user_config.x}` ou a pasta do projeto | Não compatível: a sessão não consegue preencher |
| Outro programa | Aceita com o aviso de que o Braid não consegue conferir o que ele baixa ou executa |
| Remoto | Aceita e mostra o endereço, com o nome do servidor como a conexão o lê: em minúsculas e, se tiver letras fora do ASCII, em punycode. O conteúdo não tem versão e pode mudar |
| Endereço com mais de 2.000 caracteres, com `\`, espaço, caractere invisível ou login antes do servidor, ou com uma referência que possa esconder os limites do nome do servidor | Não compatível, porque a revisão poderia não mostrar o servidor contatado. Vale também para um hook |

Nos endereços de MCP aceitos, a revisão indica quais variáveis entram no endereço, sem mostrar seus valores padrão. Se uma delas definir o servidor ou parte do nome dele, o aviso explica que o destino pode mudar. Variáveis usadas só nos cabeçalhos ficam fora desse aviso.

O que a revisão não garante:

- A versão exata vale para o pacote citado. As dependências dele ainda são resolvidas quando o MCP inicia.
- O MCP inicia na pasta do projeto. O plugin não escolhe essa pasta: o campo `cwd` não é usado.
- Quando o comando do MCP é o `npx`, o `.npmrc` e o `node_modules` do projeto não escolhem o pacote do MCP: o Braid passa `--prefix` com uma pasta da sessão. O `~/.npmrc` da pessoa continua valendo e pode mudar de onde o pacote vem. O `npmrc` global do npm, em `<prefixo>/etc/npmrc`, deixa de valer. Se a empresa usa um registry próprio, configure-o em `~/.npmrc`.
- O npx reaproveita o cache da pessoa. Se o mesmo pacote e versão já tiverem rodado com o registry de um projeto, essa cópia volta a rodar.
- `bunx`, `pnpx`, `bun`, `deno`, `npm`, `pnpm`, `yarn` e `uv run` podem seguir arquivos do projeto e trocar o código do MCP. Eles continuam aceitos, mas o Braid não guarda chaves para eles. Isso vale para o comando do MCP: se um script do plugin iniciar um desses programas, ou o `npx`, o Braid não percebe, e o projeto ainda pode trocar o que roda. Um argumento que só cite um deles, como `--package-manager pnpm` ou uma pasta chamada `bun`, tem o mesmo efeito, porque o Braid não sabe para que o pacote o usa. O `uvx` só lê a configuração da pessoa, e uma imagem do `docker` tem o hash do conteúdo. Não foi conferido o que `pipx`, `go run` e os interpretadores, como `python -m`, leem do projeto.
- Ao rodar um pacote, o npx sempre põe o `node_modules/.bin` do projeto e das pastas acima dele antes do `PATH`, mesmo com `--prefix`. Se houver um `node` ali, é ele que executa o MCP, e recebe a chave. Nos outros MCPs, um programa chamado pelo nome vem do `PATH` do agente. Informe chaves só em projetos de confiança.
- O programa do agente recebe a chave de cada MCP para iniciá-lo. Quando não há adaptador instalado, o Braid inicia o `npx` do Claude Code ou do Codex em uma pasta própria, e o `.npmrc` e o `node_modules` do projeto não trocam o adaptador. Ao conectar, ele também não usa um agente que esteja dentro do projeto. Um adaptador já instalado e um executável informado em **Configurações** iniciam na pasta do projeto. Se um gerenciador de versões os inicia e lê arquivos do projeto, ele ainda pode trocar o que roda. O cache do npx, citado acima, também vale aqui.
- Um MCP incluído do `.mcp.json` pode ter chave para um destino remoto fixo ou um pacote iniciado diretamente pelo `npx` com versão exata. Nesse caso, o npm usa a mesma pasta isolada dos plugins. [Regras de revisão e vínculo com o perfil](../../docs/code-e-agente.md#chaves-de-mcps-do-repositório).
- Um hook ou script que baixa código, por exemplo com `curl` ou `npm install`, é aceito com um aviso. O Braid não interpreta scripts, então a falta de aviso não prova que nada é baixado. Só um comando que apenas roda um arquivo do plugin ou um pacote com versão exata fica sem o aviso geral. Um pacote que é um interpretador ou só inicia outro programa, como `node`, `bun`, `tsx`, `zx` ou `python`, traz o aviso mesmo com versão exata, porque ela não diz o que roda. Se o pacote vier de `-p`, `--from` ou `--spec`, o comando precisa ter o nome dele. Se o próprio pacote for um programa que baixa outros, como o `pnpm`, o que ele baixa segue as mesmas regras. Uma variável no lugar do programa ou do arquivo, fora a pasta do plugin, traz o aviso, mesmo com valor padrão. Em um hook, basta ela aparecer no comando.

- **Nome.** A chave é o nome do manifesto, que pode ser diferente do nome na lista. `braid` e `shadcn` são reservados. Um nome já usado por um plugin de outra origem é recusado, inclusive em outro perfil do projeto ou no padrão. Se um plugin instalado mudar de nome, remova o antigo antes.
- **Itens.** Todos vêm marcados, inclusive os hooks e os MCPs que pedem chave. A exceção é um MCP que não pode ter a chave que pede ou que usa o nome de outro já ligado. Uma atualização mantém desligado o que estava desligado, inclusive um hook editado. Um item que muda de nome conta como novo e volta marcado.
- **O que mudou.** A atualização lista os itens novos e editados de todos os tipos, os que saíram e os outros arquivos do pacote que mudaram. Um hook ou MCP também conta como editado quando muda um arquivo que ele parece usar. Se a lista estiver vazia, nada no pacote mudou. Se os arquivos aprovados se perderem, o Braid diz que não sabe o que mudou. Se o plugin vier de outro repositório, a revisão mostra o anterior.
- **Textos do autor.** Um nome com espaços ou sinais fora do comum aparece entre aspas, para não parecer um texto do Braid. A versão declarada só aparece se tiver até 32 letras sem acento, números, `.`, `+`, `_` ou `-`. Sem ela, a revisão mostra o commit.
- **Atualizações.** Para conferir se há atualização, o Braid relê a lista de cada fonte no máximo uma vez por hora, com uma consulta ao GitHub por fonte e uma por branch seguida. **Explorar** também reaproveita a última leitura de cada fonte por uma hora enquanto o app está aberto, inclusive uma que falhou. **Atualizar online** e **Tentar de novo** leem na hora. Quando não é possível conferir um plugin, ele diz o motivo em vez de dizer que não há atualização. A versão do npm fixada na revisão não é conferida.

## Adicionar à mão

**Adicionar** inclui o que não está em uma fonte, com a mesma revisão e os mesmos limites. Nada é salvo antes da aprovação. Nenhum erro repete o que foi digitado, porque pode ser uma chave no campo errado. A exceção é o nome de um item que já está instalado. O que parece uma chave também é recusado no nome do pacote, antes da consulta ao npm, e no nome do servidor, que vai para o repositório.

| Opção | Regras |
| --- | --- |
| Pacote do npm | O campo aceita só um nome do npm, com ou sem a versão exata: endereços, pastas, tags, intervalos e opções são recusados. O comando é `npx --yes <pacote>@<versão>` com até 50 argumentos, um por linha, e passa pelas regras de um MCP de plugin |
| Servidor remoto | Só `https://`, sem usuário, senha, `?`, `#` ou variável, e com as regras de endereço de um MCP de plugin. Os cabeçalhos são nomes válidos do HTTP, sem repetição |
| Skill ou plugin | Um repositório público do GitHub, com pasta opcional. O branch principal vira um commit exato antes do download |

- **Variáveis.** Só entram os nomes, até 20. Os que mudam o que o `npx` baixa ou executa, como `HOME`, `PATH`, `NODE_OPTIONS` e os que começam com `npm_`, são recusados. Cada cabeçalho vira uma variável com o prefixo `HEADER_`, para não receber por engano um valor que o agente já tenha.
- **Credenciais nos argumentos.** O Braid recusa formatos conhecidos de token, opções como `--token` e `--api-key` com um valor, na mesma linha ou na seguinte, cabeçalhos com `Bearer`, endereços com login e textos longos que parecem aleatórios. É uma estimativa: uma senha curta sem o nome da opção passa, e um id longo pode ser recusado.
- **Chave no endereço.** Alguns serviços põem a chave no caminho, como `https://exemplo.com/<chave>/mcp`. O Braid não percebe: ela aparece na revisão e fica em texto puro nos dados do app, fora do cofre. Prefira um cabeçalho, se o serviço aceitar.
- **Nomes.** O MCP do npm usa o nome do pacote, e o remoto, o que a pessoa informou. Valem os nomes reservados e os conflitos da revisão.
- **Atualizações.** O que foi adicionado à mão não entra na busca por versões novas. Adicionar de novo a mesma origem abre a revisão como atualização.
- **Lista de plugins.** Um repositório que só tem uma lista entra como **Fonte**, não como **Plugin**.

Para testar a descoberta e a instalação em uma pasta temporária, execute na raiz do projeto.

```sh
BRAID_TEST_MARKETPLACE=1 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib live_catalog_matches
```

Para contar os plugins da Anthropic por origem e revisar alguns em uma pasta temporária, troque o filtro por `live_official` e acrescente `-- --nocapture`. `BRAID_TEST_PLUGINS=nome,outro` escolhe quais revisar. A consulta sem conta ao GitHub tem limite por hora.

A [skill oficial do shadcn](https://github.com/shadcn-ui/ui/tree/7d685c2bd1f478c9227ccf762c5724d98d15bbcd/skills/shadcn) é distribuída sem alterações sob [licença MIT](shadcn-LICENSE.md).
