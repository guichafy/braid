# src/projects — Tela Inicial de Projetos e Templates Pessoais

Abertura e criação de projetos (pelo código, em branco, por template ou importando `.fig`), fluxo pós-importação e templates pessoais.

## Mapa do módulo

- [ProjectHome.tsx](ProjectHome.tsx) e [ProjectHome.css](ProjectHome.css) — modal **Projetos**, recentes locais, **Começar pelo código** / **pelo design** e confirmação de documentos não salvos.
- [ProjectArt.tsx](ProjectArt.tsx) e [ProjectFields.tsx](ProjectFields.tsx) — miniaturas, seletores de Design System, `AppDetails`, `FigFileCard` e `TemplateCanvas` (que renderiza `DomSvgRenderer`).
- [CommunitySource.tsx](CommunitySource.tsx) — fluxo **Link da Community** offline (abre apenas no navegador da pessoa via `openExternalUrl`, sem consultar o Figma).
- [DesignStart.tsx](DesignStart.tsx) — etapa opcional pós-importação de `.fig` (páginas, cores e fila); pular não grava nada.
- [TemplateBuilder.tsx](TemplateBuilder.tsx) — criação de templates pessoais via agente ACP isolado ou `.fig` local.

## Invariantes críticos

- **Paridade pura ([../lib/projects.ts](../lib/projects.ts)):** deduplicação MRU de `recentProjects` (teto de 6 entradas), filtragem de templates, `unsavedDocuments` e `appDetails` (espelho de `stack_for`) são testados em `tests/projects.test.mjs`. Regras da Community em [../lib/community.ts](../lib/community.ts) devem acompanhar [src-tauri/src/workspace/origin.rs](../../src-tauri/src/workspace/origin.rs).
- **Modal e perfil inicial.** `ProjectHome` abre via `<dialog>.showModal()`, mantém o editor montado e inerte e intercepta `Escape` no `keydown`. Em `initialProfile`, preserve a escolha explícita e os perfis personalizados. Com um perfil shadcn aberto, a seleção inicial é **Radix UI** quando disponível.
- **Criar, código e `DesignStart`:** criar termina ao gravar em disco (instalação roda depois em `useRunProject` sem virar erro do formulário). Em **Começar pelo código**, o texto segue como `draft` fora do IPC e `App` segura o envio durante `runner.settling || runner.tookOver` (além de `installing`/`openingShared`). `DesignStart` abre uma vez quando `plan_design_start` devolve trabalho.
- **Templates e exclusão segura:** `TemplateBuilder` usa sessão ACP própria (`workspace::template_studio`) e chama `discardTemplate` ao cancelar/desmontar. Remover recentes ou templates pessoais nunca apaga pastas no disco; trocas confirmam `unsavedDocuments` ([../AGENTS.md](../AGENTS.md)) via `@tauri-apps/plugin-dialog`.

## Validação e skill

Consulte [`web-app-template-change`](../../.agents/skills/web-app-template-change/SKILL.md) ao alterar stacks ou templates embutidos.

Siga a [validação local](../../AGENTS.md#validação) com `pnpm test:affected`.
