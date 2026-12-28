# Fontes do marketplace

As fontes oferecem skills e MCPs avulsos. Ainda não oferecem plugins.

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

## Adicionar uma fonte

Escolha **Adicionar fonte**, informe uma URL pública do GitHub ou `autor/repositório` e clique em **Verificar fonte**. Confira o autor e a prévia antes de escolher **Confiar e adicionar**. É possível desativar e reativar qualquer fonte. O ícone de lixeira remove as fontes adicionadas por você, preservando os recursos instalados e a sessão aberta.

As fontes incluídas no app estão em [marketplace.rs](../src/design_systems/marketplace.rs). A consulta usa até 80 entradas por repositório. As fontes adicionadas podem combinar os dois formatos abaixo.

- **Skills** em `skills/<pasta>/SKILL.md`, com o campo `name` no cabeçalho.
- **MCPs** com `package.json` na raiz, em `src/<pasta>` ou `packages/<pasta>`. O nome do pacote precisa conter o termo `mcp` separado por hífen ou barra. A versão publicada como `latest` precisa ter versão numérica em três partes, um único executável e indicar o mesmo repositório do GitHub nos metadados do npm. O Braid fixa a versão numérica antes da aprovação. A conexão usa o npx sem argumentos adicionais para o servidor.

O cadastro é local e vale para todos os projetos e perfis. A aprovação de uma fonte não autoriza a execução dos pacotes. Recursos com o mesmo identificador e tipo compartilham uma entrada, com prioridade para a versão já aprovada. Um nome aprovado de uma fonte não pode ser aprovado de outra no mesmo projeto.

A consulta não instala arquivos nem inicia processos. Ao aprovar uma skill descoberta, o Braid baixa a pasta do commit exibido, com limite de 300 arquivos e 4 MiB, recusa links, confere cada arquivo e guarda a cópia nos dados do aplicativo, sem alterar o repositório. Antes de confirmar, revise o conteúdo do autor. Essa conferência não avalia a segurança das instruções. Um MCP aprovado fica vinculado à versão exata do npm. Novas consultas preservam as versões aprovadas e as entradas distribuídas com o aplicativo em [offers.rs](../src/design_systems/offers.rs).

Para testar a descoberta e a instalação em uma pasta temporária, execute na raiz do projeto.

```sh
BRAID_TEST_MARKETPLACE=1 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib live_catalog_matches
```

A [skill oficial do shadcn](https://github.com/shadcn-ui/ui/tree/7d685c2bd1f478c9227ccf762c5724d98d15bbcd/skills/shadcn) é distribuída sem alterações sob [licença MIT](shadcn-LICENSE.md).
