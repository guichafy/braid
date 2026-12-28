import { useEffect, useState } from "react";
import { ExternalLink, Plug, Store } from "lucide-react";
import { asksForCodexAccount, DEVIN_NOT_ASKED, isDevinRepository, receivesItems, runsDevinRepository, supportsLocalInventory } from "../agent/providers";
import { sentServers } from "../agent/session";
import { autoMcps, sessionResources, setAutoMcps } from "../agent/toolkit";
import type { AgentController } from "../agent/useAgent";
import { api } from "../lib/tauri";
import type { AcpHarnessConfig, AgentInventory, DesignToolkit, ProjectSkill, ToolkitSkill } from "../types";
import { ToolkitMarketplace } from "./ToolkitMarketplace";
import { button, primary, useAction } from "./registryUi";

const installed = { yes: "Instalada no projeto", partial: "Instalada para parte dos agentes", no: "Não instalada" };

interface Props {
  profile: string;
  repo: string | null;
  config: AcpHarnessConfig;
  agent: AgentController;
  busy: boolean;
}

/** Skills and MCP servers of the active Design System. The parent remounts it for another profile. */
export function AgentToolkit({ profile, repo, config, agent, busy }: Props) {
  const hasRepo = !!repo;
  const [marketplace, setMarketplace] = useState(false);
  const [automatic, setAutomatic] = useState(() => autoMcps(repo));
  const [rules, setRules] = useState<ProjectSkill[]>([]);
  const [rulesError, setRulesError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState("");
  const [toolkit, setToolkit] = useState<DesignToolkit>();
  const [confirming, setConfirming] = useState<string>();
  const [skipped, setSkipped] = useState<string[]>([]);
  const [draft, setDraft] = useState<{ skills: string[]; servers: string[] }>();
  const [inventory, setInventory] = useState<{ id: string; data: AgentInventory; refused?: boolean }>();
  const { pending, run, message } = useAction();
  const { session } = agent;
  const disabled = busy || !!pending || !hasRepo;
  const local = receivesItems(config);
  const resources = inventory && inventory.id === session.sessionId ? inventory.data : null;
  const inspect = session.connected && session.sessionId && supportsLocalInventory(config) ? session.sessionId : null;
  const sent = sentServers(session);
  const attached = [
    ...sent,
    ...(session.mcpAttached ? ["braid"] : []),
    ...(session.devtoolsAttached ? ["chrome-devtools"] : []),
  ];
  const omitted = attached.filter((name) => agent.excluded.includes("MCP " + name));
  const entries = sessionResources(session, resources, toolkit).filter(({ name, kind, sources }) =>
    [name, kind, ...sources].join(" ").toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    if (!inspect) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void api.acpInventory(inspect).then(
        (data) => { if (active) setInventory({ id: inspect, data }); },
        (err) => {
          if (!active) return;
          const data = { provider: config.provider ?? "custom", skills: null, servers: null };
          setInventory({ id: inspect, data, refused: isDevinRepository(err) });
        },
      );
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [inspect, revision, config.provider]);

  useEffect(() => {
    if (!repo) return;
    let active = true;
    void api.listSkills().then(
      (items) => { if (active) { setRules(items); setRulesError(false); } },
      () => { if (active) setRulesError(true); },
    );
    return () => { active = false; };
  }, [repo, agent.turns.at(-1)?.result, revision]);

  const skills = toolkit?.skills.filter((skill) => skill.active) ?? [];
  const servers = toolkit?.servers.filter((server) => server.active) ?? [];
  // The session keeps a server after the profile stops using it.
  const listed = toolkit?.servers.filter((server) => server.active || sent.includes(server.id)) ?? [];
  const wanted = servers.filter((server) => !skipped.includes(server.id));

  useEffect(() => {
    void run("load", async () => setToolkit(await api.getDesignToolkit()));
  }, []);

  const link = (label: string, url: string) => (
    <button type="button" className="inline-flex items-center gap-1 text-accent hover:underline"
      onClick={() => void run("open", () => api.openExternalPage(url))}>
      {label}<ExternalLink className="size-3" aria-hidden="true" />
    </button>
  );

  const save = (choice: { skills: string[]; servers: string[] } | null) => run("save", async () => {
    setToolkit(await api.setDesignToolkit(choice));
    setDraft(undefined);
    setConfirming(undefined);
    setSkipped([]);
    return "Perfil atualizado. Reconecte para aplicar as mudanças de MCPs.";
  });

  const toggle = (kind: "skills" | "servers", id: string, on: boolean) => setDraft((current) => current && ({
    ...current, [kind]: on ? [...current[kind], id] : current[kind].filter((item) => item !== id),
  }));

  const selection = (kind: "skills" | "servers", id: string, active: boolean) => {
    const choice = { skills: skills.map((item) => item.id), servers: servers.map((item) => item.id) };
    choice[kind] = choice[kind].filter((name) => name !== id);
    if (active) choice[kind].push(id);
    return choice;
  };

  const confirmation = (skill: ToolkitSkill) => (
    <div role="group" aria-label={`Confirmar ${skill.id}`} className="space-y-2 rounded-lg border border-line bg-workspace p-3">
      <p>{skill.marketItem ? "O Braid baixa a skill diretamente de" : skill.offline ? "A cópia oficial incluída no Braid vem de" : <>O npx baixa <code>{toolkit?.installer}</code> e a skill de</>} <code>{skill.source}</code>, no commit <code>{skill.commit.slice(0, 7)}</code>.
        {" "}O Braid confere o conteúdo e copia para <code>.agents/skills</code> e <code>.claude/skills</code> do projeto. Pastas existentes não são alteradas.</p>
      <p>Uma skill orienta o agente e pode pedir que ele execute comandos.</p>
      <div className="flex flex-wrap items-center gap-2">
        <button className={primary} disabled={disabled} onClick={() => void run(skill.id, async () => {
          const updated = skill.marketItem ? await api.approveMarketplaceItem(skill.marketItem) : await api.installDesignSkill(skill.id);
          setToolkit(updated);
          if (!skill.active) setToolkit(await api.setDesignToolkit(selection("skills", skill.id, true)));
          setRevision((value) => value + 1);
          setConfirming(undefined);
          if (!updated.skills.find((item) => item.id === skill.id)?.verified)
            return "As pastas existentes foram preservadas. Há uma cópia diferente da versão oficial.";
          return `Skill ${skill.id} instalada e verificada. Reconecte o agente para usá-la.`;
        })}>{pending === skill.id ? "Instalando…" : "Instalar skill"}</button>
        <button className={button} disabled={!!pending} onClick={() => setConfirming(undefined)}>Cancelar</button>
        {skill.audit && link("Ver auditoria", skill.audit)}
      </div>
    </div>
  );

  return (
    <div className="braid-scroll min-h-0 flex-1 overflow-y-auto text-xs text-body">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 p-5 leading-relaxed">
        {message}
        <div>
          <h2 className="text-base font-semibold text-ink">Skills e MCPs · {profile}</h2>
          <p>Gerencie os recursos do projeto e da sessão de Desenvolvedor.</p>
        </div>

        <nav aria-label="Gerenciar recursos" className="flex gap-5 border-b border-line">
          {["Projeto e sessão", "Marketplace"].map((label, index) => (
            <button key={label} type="button" aria-pressed={marketplace === (index === 1)}
              className="inline-flex items-center gap-1.5 border-b-2 border-transparent pb-2 font-medium text-muted hover:text-ink aria-pressed:border-accent aria-pressed:text-ink"
              onClick={() => { setMarketplace(index === 1); setConfirming(undefined); setDraft(undefined); }}>
              {index === 1 && <Store className="size-3.5" />}{label}
            </button>
          ))}
        </nav>
        {marketplace ? toolkit && (
          <ToolkitMarketplace toolkit={toolkit} disabled={disabled} confirming={confirming}
            confirm={setConfirming} installation={confirmation} docs={link}
            update={setToolkit}
            change={(kind, id, active, item) => {
              const next = selection(kind, id, active);
              if (!item) return void save(next);
              void run("approve", async () => {
                setToolkit(await api.approveMarketplaceItem(item));
                setToolkit(await api.setDesignToolkit(next));
                setSkipped([]);
                return "MCP aprovado. Reconecte o agente para usá-lo.";
              });
            }} />
        ) : <>
        <section aria-label="Sessão de Desenvolvedor" className="space-y-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink">{session.agentName || "Agente"} · {session.connected ? "Conectado" : "Desconectado"}</h2>
            <div className="flex flex-wrap gap-2">
              {inspect && <button className={button} disabled={disabled} onClick={() => {
                setInventory(undefined);
                setRevision((value) => value + 1);
              }}>Verificar no agente</button>}
              <button className={button} disabled={disabled} onClick={agent.toggleConnection}>
                {session.connected ? "Desconectar agente" : "Conectar agente"}
              </button>
            </div>
          </div>
          {agent.needsSignIn && asksForCodexAccount(config) && <p>Use Entrar no Codex, no chat de Desenvolvedor, para conectar o agente.</p>}
          {agent.devinRefusals > 0 && runsDevinRepository(config) && <p>Este repositório configura o Devin. Confirme no chat de Desenvolvedor para conectar o agente.</p>}
          {!session.connected ? <p>Conecte o agente para consultar as skills e os MCPs disponíveis, sem enviar um pedido.</p> : (
            <>
              <p>Desmarque os recursos que o agente deve evitar nesta sessão. A escolha orienta os próximos pedidos e mantém as permissões do provedor.</p>
              {inspect && !resources && <p role="status">Consultando recursos locais…</p>}
              {!inspect && <p>Este agente não oferece inventário local.</p>}
              {resources && inventory?.refused ? <p>{DEVIN_NOT_ASKED}</p> : <>
                {resources?.skills === null && <p>Lista de skills locais indisponível.</p>}
                {resources?.servers === null && <p>Lista de MCPs locais indisponível.</p>}
              </>}
              <input type="search" aria-label="Buscar recursos" placeholder="Buscar skill, MCP ou origem" value={query}
                onChange={(e) => setQuery(e.target.value)} className="w-full rounded-lg border border-line bg-workspace px-3 py-2" />
              <div className="braid-scroll max-h-72 divide-y divide-line overflow-y-auto">
                {entries.map(({ kind, name, sources }) => {
                  const id = kind + " " + name;
                  return (
                    <label key={id} className="flex items-center gap-2 py-2">
                      <input type="checkbox" aria-label={id} disabled={disabled} checked={!agent.excluded.includes(id)}
                        onChange={(event) => {
                          const on = event.target.checked;
                          agent.setExcluded((items) => on ? items.filter((item) => item !== id) : [...items, id]);
                        }} />
                      <span className="w-10 shrink-0 text-muted">{kind}</span>
                      <code className="min-w-0 flex-1 break-all text-ink">{name}</code>
                      <span className="max-w-[45%] break-words text-right text-muted">{[...sources].join(" · ")}</span>
                    </label>
                  );
                })}
                {!entries.length && <p>{query ? "Nenhum resultado." : "Nenhum recurso informado."}</p>}
              </div>
              {!!omitted.length && toolkit && (
                <div className="space-y-2">
                  <p>Para retirar da conexão os MCPs enviados pelo Braid, reconecte. O chat será mantido e as preferências desta sessão serão limpas.</p>
                  <button className={button} disabled={disabled} onClick={() => void agent.connectWith(
                    servers.filter(({ id }) => sent.includes(id) && !omitted.includes(id)).map(({ package: pkg }) => pkg),
                    omitted,
                  )}>Reconectar sem {omitted.join(", ")}</button>
                </div>
              )}
              {!!agent.excluded.length && (
                <button className={button} disabled={disabled} onClick={() => agent.setExcluded([])}>
                  Limpar restrições ({agent.excluded.length})
                </button>
              )}
              {!!session.details.mcpTools.length && <details>
                <summary>Ferramentas MCP oferecidas ({session.details.mcpTools.length})</summary>
                <p className="break-words font-mono">{session.details.mcpTools.join(" · ")}</p>
              </details>}
            </>
          )}
        </section>

        {(rules.length > 0 || rulesError) && <section aria-label="Skills do projeto" className="space-y-3 border-t border-line pt-4">
          <h2 className="text-sm font-semibold text-ink">Skills do projeto</h2>
          {rulesError && <p role="alert">Não foi possível consultar as verificações do projeto.</p>}
          {rules.map((rule) => (
            <label key={rule.id} className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" disabled={disabled} checked={rule.enabled}
                onChange={() => void run("rule", async () => { setRules(await api.setSkillEnabled(rule.id, !rule.enabled)); })} />
              <span><strong className="block text-ink">{rule.title}</strong>{rule.instruction}</span>
            </label>
          ))}
        </section>}

        <section aria-label="Skills" className="space-y-3 border-t border-line pt-4">
          <h2 className="text-sm font-semibold text-ink">Skills</h2>
          {toolkit && !skills.length && <p>Nenhuma skill neste perfil.</p>}
          {!hasRepo && <p>Selecione o repositório do projeto para instalar skills.</p>}
          {skills.map((skill) => (
            <article key={skill.id} aria-label={skill.id} className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-mono font-semibold text-ink">{skill.id}</h3>
                <span className="flex items-center gap-3">
                  <span className={skill.installed === "yes" ? "text-success" : "text-muted"}>{installed[skill.installed]}</span>
                  {skill.installed !== "yes" && confirming !== skill.id && (
                    <button className={button} disabled={disabled} onClick={() => setConfirming(skill.id)}>Instalar</button>
                  )}
                </span>
              </div>
              {resources?.skills && (
                <p className="text-muted">{resources.skills.some((item) => item.name.toLowerCase() === skill.id)
                  ? "Encontrada no inventário local." : "Ausente do inventário local."}</p>
              )}
              <p>{skill.summary} {link("Documentação", skill.docs)}</p>
              {skill.installed === "yes" && (
                <p className="text-muted">{skill.verified ? (skill.marketItem ? "Cópia conferida com a fonte" : "Versão oficial verificada") : "Cópia local diferente da versão do catálogo"} · {skill.source} · {skill.commit.slice(0, 7)}</p>
              )}
              {skill.warning && <p className="text-danger">{skill.warning}</p>}
              {confirming === skill.id && confirmation(skill)}
            </article>
          ))}
        </section>

        <section aria-label="MCPs" className="space-y-3 border-t border-line pt-4">
          <h2 className="text-sm font-semibold text-ink">MCPs</h2>
          {repo && <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={automatic} disabled={disabled} onChange={(event) => {
              setAutoMcps(repo, event.target.checked);
              setAutomatic(autoMcps(repo));
            }} />
            <span>Conectar automaticamente os MCPs do perfil
              <span className="block text-muted">Nas próximas conexões locais deste projeto, o npx poderá baixar e executar os pacotes ativos do perfil.</span>
            </span>
          </label>}
          {toolkit && !servers.length && <p>Nenhum MCP neste perfil.</p>}
          {listed.map((server) => {
            const delivered = sent.includes(server.id);
            return (
              <article key={server.id} aria-label={server.id} className="space-y-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" disabled={disabled || !server.active} checked={server.active && !skipped.includes(server.id)}
                    onChange={(e) => setSkipped(e.target.checked ? skipped.filter((id) => id !== server.id) : [...skipped, server.id])} />
                  <span className="font-mono font-semibold text-ink">{server.id}</span>
                  <code>{server.package}</code>
                  {delivered && <span role="status" className="text-success">Enviado à sessão</span>}
                </label>
                <p>{server.summary} {link("Documentação", server.docs)}</p>
                {server.warning && <p className="text-danger">{server.warning}</p>}
                {!server.active && <p>Fora do conjunto do perfil. Desconecte o agente para retirá-lo da sessão.</p>}
              </article>
            );
          })}
          {listed.length > 0 && (!hasRepo ? <p>Selecione o repositório do projeto.</p> : !local ? (
            <p>Disponível com um agente local, fora do simulador e dos modos cloud e sandbox do Devin.</p>
          ) : (
            <>
              <p>Ao conectar, você autoriza o npx a baixar e executar os pacotes marcados nesta sessão de Desenvolvedor. Esta seleção vale para uma conexão.
                {session.connected && " Reconectar inicia uma nova sessão e mantém o chat visível."}</p>
              <button className={button} disabled={disabled || (!session.connected && !wanted.length)}
                onClick={() => void agent.connectWith(wanted.map((server) => server.package))}>
                <Plug className="size-3.5" />{session.connected ? wanted.length ? "Reconectar com MCPs" : "Reconectar sem MCPs do perfil" : "Conectar com MCPs"}
              </button>
            </>
          ))}
        </section>

        {toolkit && (
          <section aria-label="Conjunto do perfil" className="space-y-3 border-t border-line pt-4">
            <h2 className="text-sm font-semibold text-ink">Conjunto do perfil</h2>
            <p>{toolkit.customized ? "Personalizado neste projeto." : "Padrão da arquitetura do Design System."}</p>
            {draft ? (
              <>
                {(["skills", "servers"] as const).map((kind) => (
                  <fieldset key={kind} className="space-y-1.5">
                    <legend className="font-medium text-ink">{kind === "skills" ? "Skills" : "MCPs"}</legend>
                    {toolkit[kind].map(({ id, summary }) => (
                      <label key={id} className="flex items-start gap-2">
                        <input type="checkbox" className="mt-0.5" checked={draft[kind].includes(id)}
                          onChange={(e) => toggle(kind, id, e.target.checked)} />
                        <span><span className="font-mono text-ink">{id}</span> · {summary}</span>
                      </label>
                    ))}
                  </fieldset>
                ))}
                <div className="flex flex-wrap gap-2">
                  <button className={primary} disabled={busy || !!pending} onClick={() => void save(draft)}>Salvar conjunto</button>
                  <button className={button} disabled={!!pending} onClick={() => setDraft(undefined)}>Cancelar</button>
                </div>
              </>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button className={button} disabled={busy || !!pending} onClick={() => setDraft({
                  skills: skills.map(({ id }) => id), servers: servers.map(({ id }) => id),
                })}>Personalizar conjunto</button>
                {toolkit.customized && (
                  <button className={button} disabled={busy || !!pending} onClick={() => void save(null)}>Voltar ao padrão</button>
                )}
              </div>
            )}
          </section>
        )}
        </>}
      </div>
    </div>
  );
}
