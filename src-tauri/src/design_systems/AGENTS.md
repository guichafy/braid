# src-tauri/src/design_systems — Perfis Multi-Design System em 3 Camadas

Gerencia perfis de Design System (embutidos e locais), persistência em `.figmify/design-systems.json`, detecção/importação de registries shadcn, execução da CLI do shadcn e skills/MCPs de cada perfil.

## Mapa do módulo

- [token_join.rs](token_join.rs) — correspondência de escalas, classes nativas e ambiguidades.
- [guide.rs](guide.rs) — leitura limitada de DESIGN.md como referência visual para a interface e os turnos ACP.
- [mod.rs](mod.rs) — modelagem em 3 camadas, `DesignSystemTokenConfig` / `TokenMappingEntry`, perfis incluídos (`shadcn-ui`, em Radix, e `shadcn-base-ui`, derivado dele), persistência, migração e contexto ACP.
- [registry.rs](registry.rs) — detecção de `components.json` (incluindo `tailwind.css` e `cssVariables`) e importação de `registry.json` (incluindo registries privados).
- [shadcn.rs](shadcn.rs) — diretório sob demanda, escolha, cadastro e remoção de registries em `components.json`, atualização do catálogo e contexto ACP/MCP sem endereços das origens.
- [shadcn_theme.rs](shadcn_theme.rs) — motor de temas shadcn/ui. Usa o mesmo resultado para a prévia, o CSS e a aplicação. As alterações passam pelo histórico por documento. A sincronização com o código preserva a base instalada e exige revisão pela interface. `ThemeScope::Library` (Desenvolvedor) ignora quadro e documento recebidos e só edita um Design System. `apply_and_save_theme` salva só os `.fig` do projeto que estavam limpos e iguais ao disco. Antes de cada gravação, confere de novo o caminho e o hash (`unchanged_file`) e mantém a miniatura. Cada arquivo que fica sem salvar volta com um `PendingReason`, e o aviso diz o motivo. O MCP usa sempre `Frame` e não salva.
- [shadcn_cli.rs](shadcn_cli.rs) — único lugar que executa a CLI do shadcn (`PACKAGE` fixa a versão): busca paginada, detalhe de um item (`view`), revisão (`--dry-run`), instalação, `init` e `build`. Testes em [shadcn_cli/tests.rs](shadcn_cli/tests.rs), com `npx` falso.
- [npx.rs](npx.rs) — execução de um pacote npm em pasta neutra, com `PATH` fora do repositório, limite de tempo e resposta "não" contínua às perguntas.
- [own_registry.rs](own_registry.rs) — leitura do `registry.json` que o projeto publica, incluindo `include` e problemas.
- [marketplace.rs](marketplace.rs) — cadastro de fontes públicas por projeto, prévia antes da aprovação, descoberta no GitHub e no npm, cache local e aprovação de versões exatas. Veja [os formatos compatíveis](../../marketplace/README.md).
- [toolkit.rs](toolkit.rs) — versões fixas de skills e servidores MCP, recursos aprovados localmente, conjunto de cada perfil (`agentToolkit`), instalação de skills e orientação ao agente.
- [tokens_scanner.rs](tokens_scanner.rs) — detecção estática segura de tokens no repositório (CSS `:root`/`@theme`/`.dark`, `components.json` e JSON DTCG) e pareamento determinístico inicial.
- [token_agent.rs](token_agent.rs) — preparação de prompts especializados (`tokens_suggest` somente leitura e `tokens_configure`) para o agente ACP e simulação determinística offline de `figmify-token-proposal`. O agente responde só com as diferenças: `TokenBaseline` guarda o que ele viu, e `src/lib/tokenConfig.ts` completa a proposta. Ao mudar o prompt, não deixe perguntas sem resposta nem dados contraditórios: cada dúvida vira minutos de raciocínio. Vínculos salvos por uma pessoa ficam com `codeToken` nulo no baseline.
- [shadcn_theme/base_library.rs](shadcn_theme/base_library.rs) — cria `Biblioteca.ds.fig` com o tema do projeto em um `WorkspaceState` temporário, com as cores e o raio do CSS e as escolhas que só o perfil guarda (`kept_choices`), grava sem substituir e adiciona o documento só ao projeto que o pediu.
- [shadcn_theme/project_css.rs](shadcn_theme/project_css.rs) — lê as cores e o raio de `:root` e `.dark` no CSS do `components.json` e em um nível de `@import`. Fora de `@layer` vence `@layer base`, e os seletores que `web_app/export.rs` escreve para a página valem só no modo dela. Só devolve valores aceitos por `Color::parse`; os demais vão para `skipped`.
- [shadcn_theme/current.rs](shadcn_theme/current.rs) — origem, modos herdados, valores efetivos, revisão do tema e amostras locais da galeria na abertura do diálogo. Sem biblioteca, `profile_style` lê do perfil o raio, a fonte, as sombras e a densidade de cada estilo, que `plan::profile_changes` grava.
- [shadcn_theme/import.rs](shadcn_theme/import.rs) — leitura offline de parâmetros do Create e de CSS, com validação dos literais e diagnóstico de campos incompatíveis.
- [shadcn_theme/presets.rs](shadcn_theme/presets.rs) e [presets.json](shadcn_theme/presets.json) — decodificação offline do Create e catálogo de origem verificada. Ao atualizar a versão da CLI, confira as tabelas e os exemplos de `shadcn/preset`.
- [shadcn_theme/plan.rs](shadcn_theme/plan.rs) — transações por documento, diferenças de modos e variáveis, fórmulas, perfil e validação de `reviewId` antes de publicar o estado.
- [shadcn_theme/saved.rs](shadcn_theme/saved.rs) — valida temas e favoritos por projeto, confere a revisão e grava o catálogo ou mantém a coleção na sessão.
- [shadcn_theme/sync.rs](shadcn_theme/sync.rs) — valida o destino do projeto, informa se a sincronização pode vir marcada (`code_sync_ready`), monta a revisão dos arquivos e recupera gravações próprias se a sincronização explícita falhar. `ThemeStep` fica na entrada do histórico (`editor/history.rs`) e guarda o que o tema mudou no perfil. Todo desfazer ou refazer precisa chamar `reconcile_theme_history`, que devolve exatamente o que o perfil tinha e solta esses valores das variáveis. Quem grava o perfil inteiro chama `profiles_saved`: ela descarta as edições pendentes e mantém o estilo que o código ainda não recebeu. Só abrir um projeto limpa `pending_theme_references` por completo.
- [shadcn_theme/studio.rs](shadcn_theme/studio.rs) — ajustes de densidade, fonte, raio e sombra e análise dos onze pares de contraste por modo, com sugestões para texto.

## Invariantes críticos

- **Separação em 3 camadas:** preserve a distinção explícita entre:
  1. **Design System (Marca/Visual):** nome, `brand_color`, `reference_tokens`, catálogo e regras.
  2. **Arquitetura/Spec (`spec`):** `proprietary-ds`, `shadcn-registry`, `npm-package`, `local-custom`.
  3. **Primitivos Headless (`primitives`):** `proprietary`, `radix-ui`, `base-ui`, `react-aria`, `native`.
- **Prioridade e migração de configuração:** `.figmify/design-systems.json` tem prioridade sobre o legado `figmify.connect.json`. Os perfis Banco Laranja, Acme, Material Design 3 e Cupertino UI foram removidos (`is_retired_preset`): projetos antigos migram para shadcn/ui, com backup `.figmify/design-systems-backup-<id>.json` no primeiro salvamento. Não os reintroduza. Cupertino UI é um registry do shadcn (`@cupertinoui`), não um Design System à parte.
- **Escrita segura no repositório:** leitura e escrita em `.figmify/design-systems.json` devem passar pelas funções com escopo de `crate::acp::files` (sem travessia nem symlinks), e falhas de gravação não podem deixar o `WorkspaceState` em memória divergente do disco (`commit_design_systems`).
- **Ids das referências:** uma referência que entra em um perfil com outras recebe um `id` livre com `free_reference_id`. Há três exceções: [design_colors.rs](../workspace/web_app/design_colors.rs) usa o nome da variável CSS como `id`, [ConnectColor.tsx](../../../src/design-system/ConnectColor.tsx) usa `observed-<slug>` para a cor de uma camada sem token, onde o `slug` é o hexadecimal dela, e um perfil criado sem modelo começa com uma única referência, a da cor da marca. Perfis já gravados podem repetir um `id`: procure por `cssVar` e `id` juntos e nunca renomeie o que está no arquivo.
- **Sem efeitos colaterais de instalação:** cadastrar um componente ou perfil de pacote npm nunca instala nem executa pacotes no repositório. Só os comandos de `shadcn_cli.rs` e `install_design_skill` fazem isso, a pedido da pessoa, com `reserve_turn` e a trava de `node_modules`.
- **Código 0 não é sucesso:** `shadcn add --yes` ainda pergunta antes de sobrescrever e, sem resposta, para no meio com código 0. Mantenha a resposta contínua e a conferência de arquivos e pacotes. Ao mudar `PACKAGE`, atualize o script em `templates/web/stacks/shadcn/package.json` e em `stacks/shadcn-base/package.json` e confira o formato de `--dry-run`.
- **Endereços ficam no backend:** a interface envia e recebe só nomes de registries. As mensagens de erro da CLI trazem o endereço da origem: devolva apenas o nome.
- **Instalar pacotes exige aprovação:** `add` com pacotes e `init` passam por `InstallStore::allow`. Sem aprovação válida, a interface precisa devolver a revisão de `pending_install`, e esse consentimento não é gravado.
- **O repositório só cita nomes:** `.figmify/design-systems.json` nunca define comandos, argumentos, versões ou endereços de skills e MCPs. Ao mudar um commit em `toolkit.rs`, releia a skill e atualize `hash` com o `digest` dos arquivos lidos, nunca com o hash declarado pelo instalador.
- **Ortogonalidade com Variable Modes:** `active_design_system_id` não substitui os Variable Modes de aparência do Canvas (`editor/modes.rs`).

## Validação e skill

Use a skill [`design-system-and-shadcn-toolkit`](../../../.agents/skills/design-system-and-shadcn-toolkit/SKILL.md) ao alterar perfis, CLI/registries shadcn ou `toolkit.rs`.

```bash
pnpm test:rust
pnpm check:harness
```
