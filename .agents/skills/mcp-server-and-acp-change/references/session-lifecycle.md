# Ciclo da sessão ACP

Regras para conectar, retomar, encerrar e falar com um agente. O que a pessoa vê está em [code-e-agente.md](../../../../docs/code-e-agente.md#continuar-uma-conversa).

## Backend (`src-tauri/src/acp/`)

- **Instalação do adaptador:** `AdapterInstaller::ensure` só é chamado ao salvar, ao conectar e ao gerar um template, e só instala com o `binary` salvo vazio. O **Diagnóstico** e o primeiro início nunca baixam. A pasta só aparece completa, por renomeação. Na mensagem, use só o código do erro do npm: o texto pode ter o endereço de um registro privado.
- **Processos** ([process.rs](../../../../src-tauri/src/acp/process.rs)): o agente só termina ao soltar `AgentProcess`, que fecha o stdin, espera 3 s e mata o que sobrou da árvore. Não mate só o adaptador nem o grupo: o CLI e os comandos dele têm grupos próprios. Uma conexão nova espera a anterior da mesma área terminar (`Connection::gone`).
- **Retomada** ([resume.rs](../../../../src-tauri/src/acp/resume.rs)): o modo de permissão, os MCPs e o isolamento vão em `session/resume`, como em `session/new`. O que uma sessão não pode mudar entra em `resume::key`, inclusive o agente (`Mode`) e o modo de leitura: uma sessão que podia editar não volta em outra que só lê. Nunca ponha ali o valor de uma credencial, porque a chave fica no histórico do chat.
- **`AppError::SessionGone`** garante que ninguém leu o pedido, e a interface o reenvia. Depois de qualquer resposta do agente, use outro erro. O texto é o de `SESSION_GONE` em [providers.ts](../../../../src/agent/providers.ts).
- **Falhas** ([failure.rs](../../../../src-tauri/src/acp/failure.rs)): o stderr e `data.details` só chegam a este arquivo, em memória. Não os registre, mostre ou grave.
- **Cancelamento** (`end_cancelled`): o Codex responde `cancelled` e deixa o comando como terminal de fundo. Se algo que começou no pedido continuar vivo depois de 1 s, o agente é encerrado e a sessão volta no próximo pedido. Não declare a extensão `_meta.jetbrains.air` para parar só o comando: ela muda o formato das ações e das permissões.
- **Liberação** (`release_when_idle`): um processo que surgiu depois do início da sessão impede o encerramento por falta de uso, porque pode ser um comando em andamento.
- **Perguntas** ([question.rs](../../../../src-tauri/src/acp/question.rs)): só declare `elicitation` quando alguém pode responder (`SessionServers::questions`). O diagnóstico, os templates e o login não declaram.
- **Arquivos da sessão:** `Connection::keep_files` renova a data das pastas antes de cada pedido e recria o que o sistema apagou com o conteúdo que está na memória, nunca com o aprovado depois. Se não puder, recuse o pedido.

## Permissões do Claude Code

- **Permissão duradoura do Claude Code:** nunca envie ao adaptador uma opção `allow_always` fora de `SESSION_ONLY`: ele a grava no projeto e no Git da pessoa ou, nas edições, muda o modo. O Braid oferece `UNTIL_RECONNECTION`, responde `allow_once` e guarda em memória (`State::allowed`). Se a versão do adaptador mudar, rode `pnpm test:agents` e releia `dist/permissions/`.
- **Plano do Claude Code:** `check_mode` aceita `plan`; `restore_mode` desfaz outros. `useAutoModeDuringPlan` só em `Smart` e `Bypass`.

## Interface (`src/agent/`)

- `connect`, em [useAgent.ts](../../../../src/agent/useAgent.ts), envia a sessão salva do chat (`ActiveChatMeta.session`), e `info.resumed` decide se o próximo pedido leva o resumo.
- `deliver` só reenvia com `isSessionGone`: primeiro na mesma sessão, depois em uma nova. Nenhum outro erro reenvia um pedido. Dentro de um envio, leia `sessionRef`, e não `session`.
- A fila (`queue`) fica só na memória. [AgentPanel.tsx](../../../../src/agent/AgentPanel.tsx) chama `sendNext` quando nada mais precisa terminar antes. Ela pausa se o último pedido não terminou com `end_turn` e volta ao campo de mensagem ao trocar de conversa ou de pasta. A confirmação de envio é pedida ao pôr na fila. Os anexos são lidos na vez do pedido, e uma falha pausa a fila com o item nela.
- `steer` só leva texto, então `canSteer` recusa o que tem imagem, anexo, outra tela ou tipo próprio.
- Uma conexão que cai com um pedido enviado exige **Verificar execução** (`needsVerification`), e nem a fila envia antes. `isSessionGone` retira essa exigência, porque ninguém leu o pedido.
- Permissões e perguntas contam juntas em `asks`.

## Validação

`pnpm test:agents` instala os adaptadores nas versões fixadas e os liga a um [modelo simulado](../../../../scripts/fake-model.mjs), sem conta nem cota. Rode ao mudar a versão de um adaptador ou qualquer regra acima. Ele fica fora da CI e do `pnpm test:affected`.
