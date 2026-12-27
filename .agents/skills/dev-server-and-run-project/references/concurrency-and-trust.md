# Referência: Concorrência, Aprovações e Fluxo `Rodar projeto`

Detalhamento técnico extraído de `dev_server/` e `src/agent/` para consulta sob demanda ao mexer em locks, aprovações por hash, instalação em sequência ou reconexão externa.

## 1. Aprovações por hash (`trust.rs`, `install.rs`, `revision.rs`)

- **Separação de aprovações:** aprovação da instalação (`install-trust-v1.json`) é independente da aprovação do script (`dev-server-trust-v1.json`) e vale apenas para a revisão exata. Todo ledger (incluindo o de prévia de **Componentes**) é alterado sob `lock_ledgers` e gravado via `write_ledger`.
- **Revisão incompleta nunca é confiável:** link simbólico, dependência local `file:`, padrão de workspace desconhecido ou pasta dentro de outro workspace deixam a revisão incompleta. Registro corrompido não aprova nada; `begin`/`finish` nunca criam aprovação; `begin` exige plano confiável ou confirmação feita agora.
- **Unicode / APFS:** procure arquivos conhecidos pelo caminho exato, nunca comparando nomes listados (`package.json` pode abrir por equivalência Unicode no APFS).
- **Limites aceitos:** a revisão não acompanha código de `postinstall`, `yarn-path`, `.yarnrc` acima do repositório, `mise.<env>.toml` nem `.nvmrc`; aprovação do script não cobre `.npmrc`/`.yarnrc`.
- **Instalação feita por outro programa (`InstallStore::pending`, `allow`, `renew`):** a CLI do shadcn segue a mesma regra. Sem aprovação, exige a revisão vista agora e não grava nada. Com aprovação, `renew` estende para os pacotes novos somente se `Revision::settings` (tudo exceto `package.json` da raiz e lockfiles) não mudou.
- **Projetos criados pelo Figmify:** `trust_created_project` só pode ser chamada por `start_project` logo após a criação. Vale para a pasta canônica neste computador (cópias/pastas movidas não herdam). `created_project_lacks` retorna erro se o ledger estiver ilegível (nunca lista vazia). A prévia de **Componentes** só é renovada enquanto `vite.config.ts` e `dev-mocks.ts` forem os originais.

## 2. Sequência de instalação no backend (`run.rs`)

- A instalação ocupa `InnerState::process`, então parar, trocar de projeto e sair do app a encerram igual ao servidor. O comando responde logo após iniciar o processo e `op_lock` fica livre durante a instalação.
- A tarefa que aguarda o processo apenas o recolhe. Quem continua é outra tarefa fora de `RunningProcess` (`stop_locked` espera as tarefas de `RunningProcess` segurando `op_lock`): ela adquire `op_lock`, desiste se `run_seq` mudou ou houver parada pendente, e só solta após iniciar o servidor. `supervise` encerra com erro e libera `node_modules` em caso de pânico.
- Releia o plano logo antes de `begin` e de iniciar o processo, recusando se a revisão divergir da confirmada. `approve` registra apenas as revisões exatas recebidas. `finish` só roda após instalação bem-sucedida; `undo_begin` só quando o processo nem chegou a iniciar.
- O servidor só inicia se o script continuar aprovado, mesmo que a instalação tenha alterado `package.json`.
- `install_finished` só é `true` no `Stopped` de uma instalação sem início que terminou bem (npm, pnpm e Yarn 1 gravam marcadores antes de scripts de ciclo de vida, logo uma instalação cancelada também pode parecer `Ready`).

## 3. Vite externo e encerramento de processos (`conflict.rs`, `runner.rs`)

- Para o script aprovado, descubra portas apenas pelos processos Node.js do usuário na pasta exata do script (sem varredura de portas). Confirme identidade do processo e resposta do Vite em loopback antes de conectar ou enviar `SIGTERM` individual.
- Conexão externa nunca cria `RunningProcess`; desconectar, trocar de projeto/repositório ou fechar o app preserva o processo externo.
- No Unix, servidores gerenciados iniciam em grupo próprio (`process_group(0)`) e são encerrados via sinal no grupo (`SIGTERM` → `SIGKILL`) ao trocar projeto/repositório ou sair do app (`RunEvent::Exit`). Trocar Design System ou configuração ACP preserva o servidor.
- Logs enviados à UI removem ANSI, redigem segredos e ficam restritos às últimas 300 linhas; ledgers em disco nunca armazenam caminhos ou scripts em texto puro.

## 4. Controladores no frontend (`useDevServer.ts`, `useRunProject.ts`, `CodeBrowser.tsx`)

- Um único controlador de servidor vive em `App` e atende Designer e Desenvolvedor. Busca o servidor ao abrir o projeto em qualquer área; polling periódico, reconexão e abertura automática de saída só rodam com **Desenvolvedor** visível.
- A saída abre sozinha em dois casos, decididos em `show` a cada estado que chega: o resultado (falha ou Vite encontrado) do que a pessoa pediu (`asked`, ligado por `run_project`, iniciar, reiniciar, conectar e `follow`) e a falha de um app que estava rodando. O resto é só estado, mostrado no cartão do **App**. A escolha de um Vite encontrado abre por **Rodar projeto** na barra superior, inclusive em **Componentes** e **Arquivos**.
- Linhas de log vivem em `controller.logs` fora do estado React de `App`: leia via `useSyncExternalStore` apenas onde a saída é exibida para não re-renderizar o Canvas.
- Em `useRunProject.ts`, só existe um pedido ativo (em ref com `visit` e `script`). Cancelar, trocar projeto ou desmontar limpa a ref. Só `run`, `view`, `connect` e o início automático geram `OpenRequest` (consumido uma vez por `CodeBrowser`): `run` recarrega aba já aberta; `view` e `connect` não recarregam. Com sessão de Desenvolvedor conectada/ocupada, abre em aba isolada; se a sessão já usa outra aba, nada abre sem clique.
- Uma `ProjectOpening` com `created` instala dependências uma vez em segundo plano sem perguntar nem abrir aba, cedendo a vez ao primeiro clique e aguardando o agente de Desenvolvedor ficar livre.
- O início automático é outra máquina, fora do pedido ativo: uma por `ProjectOpening`, armada quando `Desenvolvedor` aparece (nunca por **Vínculos**). Cada efeito dá um passo de `quietStep` (`runProject.ts`) com o estado renderizado e espera a resposta. Inicia por `startQuietly` (`start_dev_server` com `trust: false`), que recusa um script sem aprovação e não instala; `run_project` instalaria sem perguntar o que já foi aprovado. Relê o projeto logo antes, para que bibliotecas ausentes virem um motivo claro, e não uma falha do script. `keepOutputClosed` mantém a saída fechada até ele terminar, mesmo se o app cair. Termina com qualquer ação da pessoa (`acts`, `begin`), recusa, troca de pasta ou `settled(id)`; `settling` diz se ainda pode iniciar ou abrir.
- Um `OpenRequest` com `quiet` não substitui a página que a pessoa abriu, o texto digitado nem o foco, e abre isolado sem escolha anterior (`sharesQuietly`), exceto em projeto criado nesta abertura. Enquanto `CodeBrowser` não o consome, qualquer ação da pessoa sobre o servidor (`acts`) ou troca de projeto o descarta. Criar um projeto apaga o script e o compartilhamento que um projeto anterior deixou para a mesma pasta (`enterProject`).
- A reconexão automática não acontece com a janela oculta nem com um diálogo aberto. Mesmo assim ela marca o estado em `attempted`, para que a próxima leitura (`onFocus`, a cada 5 s) tente de novo. Sem isso, a leitura repetida devolve o mesmo objeto, o efeito não roda e o início automático espera para sempre.
- No cartão do servidor sem página aberta (`CodeBrowser.tsx`), cada fase tem `key` própria e mantém o foco no cartão para que um segundo `Enter` não reverta a ação.
