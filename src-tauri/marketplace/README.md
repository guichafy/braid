# Fontes do marketplace

Em **Skills e MCPs → Marketplace → Fontes confiáveis**, marque as fontes que devem aparecer neste projeto. O Figmify guarda a escolha, a última consulta e as versões aprovadas nos dados locais do aplicativo, por caminho de projeto. A configuração não acompanha um clone do repositório.

| Fonte | Recursos |
| --- | --- |
| shadcn/ui | Skill oficial incluída no aplicativo, MCP shadcn e skills do repositório |
| Vercel | Skills de vercel-labs/agent-skills |
| Anthropic | Skills de anthropics/skills |
| Model Context Protocol | MCPs de referência com pacote npm compatível |
| Upstash | MCP Context7 em versão fixa, consultado no npm |

## Adicionar um marketplace

Escolha **Adicionar marketplace**, informe uma URL pública do GitHub ou `autor/repositório` e clique em **Verificar fonte**. Confira o autor e a prévia antes de escolher **Confiar e adicionar**. É possível desativar e reativar qualquer fonte. O ícone de lixeira remove as fontes adicionadas por você, preservando o perfil, os arquivos instalados e a sessão aberta.

As fontes incluídas no app estão em [marketplace.rs](../src/design_systems/marketplace.rs). A consulta usa até 80 entradas por repositório. As fontes adicionadas podem combinar os dois formatos abaixo.

- **Skills** em `skills/<pasta>/SKILL.md`, com o campo `name` no cabeçalho.
- **MCPs** com `package.json` na raiz, em `src/<pasta>` ou `packages/<pasta>`. O nome do pacote precisa conter o termo `mcp` separado por hífen ou barra. A versão publicada como `latest` precisa ter versão numérica em três partes, um único executável e indicar o mesmo repositório do GitHub nos metadados do npm. O Figmify fixa a versão numérica antes da aprovação. A conexão usa o npx sem argumentos adicionais para o servidor.

O cadastro é local e vale para todos os perfis do projeto. A aprovação de uma fonte não autoriza a execução dos pacotes. Recursos com o mesmo identificador e tipo compartilham uma entrada, com prioridade para a versão já aprovada.

A consulta não instala arquivos nem inicia processos. Ao aprovar uma skill descoberta, o Figmify baixa a pasta do commit exibido, com limite de 300 arquivos e 4 MiB, recusa links e confere as cópias locais. Antes de confirmar, revise o conteúdo do autor. Essa conferência não avalia a segurança das instruções. Um MCP aprovado fica vinculado à versão exata do npm. Novas consultas preservam as versões aprovadas e as entradas distribuídas com o aplicativo em [toolkit.rs](../src/design_systems/toolkit.rs).

Para testar a descoberta e a instalação em uma pasta temporária, execute na raiz do projeto.

```sh
FIGMIFY_TEST_MARKETPLACE=1 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib live_catalog_matches
```

A [skill oficial do shadcn](https://github.com/shadcn-ui/ui/tree/7d685c2bd1f478c9227ccf762c5724d98d15bbcd/skills/shadcn) é distribuída sem alterações sob [licença MIT](shadcn-LICENSE.md).
