# Implementação de Tarefas e contexto no Braid

**Objetivo** — reunir a navegação do projeto e o chat, com contexto explícito e recuperação de pedidos sem duplicar trabalho.

**Arquitetura** — manter a cópia Git e os serviços nativos como autoridade. A interface reúne os controles e o histórico sem entregar conversas de um agente ao outro. O projeto usa React 19, TypeScript e Tauri 2.

**Referência** — [tarefas](../../tarefas.md) e os três cenários validados no protótipo. A simulação, seus dados e os nomes de exemplo não entram no produto.

## Restrições e revisão

Manter a validação dos caminhos por acp/files.rs, as permissões independentes, o Canvas local e o Git sem acesso remoto. Testar em especial a troca de pasta com pedido em curso, uma camada removida, a leitura de arquivo protegido, o fim de uma conexão sem resposta e a mudança da base durante a revisão.

## Etapas

- [x] Cobrir a revisão da origem e a seleção de versão inteira em tests/studio/tasks.spec.mjs. Reaproveitar ConcludeDialog e ConflictPanel em src/agent/tasks, sem substituir a verificação de revisão do servidor.
- [x] Testar anexos fixos e atualizados em tests/requestContext.test.mjs. Resolver as referências escolhidas no envio em src/agent, manter a versão entregue para retomada e recusar fontes indisponíveis.
- [x] Testar cancelamento, interrupção e retomada em tests/studio, ligando AgentPanel e useAgent à sessão original. Não reenviar antes de encerrar a execução anterior.
- [x] Isolar pedidos por worktree e exercitar a recusa de um segundo pedido na mesma cópia, incluindo troca de pasta e término de tarefa.
- [x] Integrar navegação, chat, arquivos e Canvas em src/App.tsx, src/shell e src/agent. Validar com as duas larguras do Studio, cobrindo rascunhos, seleção de agente e troca de arquivo.
- [x] Atualizar os guias e rodar pnpm test:affected. Validar separadamente os fluxos nativos que o mock não comprova.
