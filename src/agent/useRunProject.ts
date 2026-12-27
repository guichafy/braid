import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../lib/tauri";
import type { DevServerStatus, DevServerTarget, EnvironmentReport } from "./devServer";
import {
  missingTools, needsApproval, plainError, quietStep, quietTarget, runPhase, willInstall, type RunPhase,
} from "./runProject";
import type { DevServerController } from "./useDevServer";

const CANCELLED = "O início foi cancelado.";
// `BUSY` in src-tauri/src/dev_server/run.rs: something else holds `node_modules`.
const BUSY = "O agente está alterando o projeto. A instalação começa quando ele terminar.";
const BUSY_NOW = "O projeto está sendo alterado. Tente novamente em instantes.";
const CHANGED = "A configuração do projeto mudou. Revise os comandos novamente antes de rodar.";

export interface OpenRequest {
  id: number;
  url: string;
  // Keeps the Code session: the tab opens without the agent.
  isolated: boolean;
  // The server was not running when this was asked for, so a tab already open has to load again.
  started: boolean;
  // Nobody asked for it, so it only takes the place of an empty App page.
  quiet: boolean;
}

export type RunQuestion =
  | { kind: "environment"; report: EnvironmentReport; again: boolean }
  // The person approves this exact target, not what the project has become meanwhile.
  | { kind: "approval"; target: DevServerTarget; force: boolean; notice: string }
  | { kind: "chrome"; report: EnvironmentReport; url: string; again: boolean };

export interface RunController {
  phase: RunPhase;
  error: string;
  environment: EnvironmentReport | null;
  openRequest: OpenRequest | null;
  opened: (id: number) => void;
  // Tells that the opening ended, with or without a page.
  settled: (id: number) => void;
  // Why the app did not start on its own, in one line, or "".
  quietReason: string;
  // The app may still start or open on its own.
  settling: boolean;
  // A request of the person took over before that ended, and has not opened the page or given up.
  tookOver: boolean;
  run: (options?: { forceInstall?: boolean }) => void;
  view: () => void;
  // Uses a Vite that is already running and opens its app.
  connect: (candidateId: string) => void;
  restart: () => void;
  stop: () => void;
  cancel: () => void;
  // Closes a question. Unlike `cancel`, it never stops what is already running.
  dismiss: () => void;
  showDetails: () => void;
  // Whether a request of the person is being served, and whether it is still preparing its answer.
  active: boolean;
  checking: boolean;
  // Another action on the server has no answer yet, so a click would do nothing.
  blocked: boolean;
  // Counts the requests that failed, so that the same failure twice is still news.
  failures: number;
  suggestInstall: boolean;
  // Whether what failed is the install of a new project, which nobody asked to run.
  onlyInstalled: boolean;
  // Whether anything was asked for in this project.
  used: boolean;
  question: RunQuestion | null;
  approve: () => void;
  recheck: () => void;
}

type Stage = "idle" | "checking" | "asking" | "waiting-agent" | "sending" | "following";

// What one click asked for. It belongs to one visit of one project, and only the request in
// `current` counts: a cancelled one keeps running until its next answer and then gives up.
interface Request {
  kind: "run" | "view" | "restart";
  hasLeft: () => boolean;
  targetId: string;
  force: boolean;
  stage: Stage;
  report: EnvironmentReport | null;
  approved: string | null;
  // Whether the backend accepted it. Without that, it only follows what others started.
  sent: boolean;
  resent: boolean;
  // Stops of the visit when it began. Another one since then is the last word of the person.
  stops: number;
}

// One object for each time that a project is entered. A new one has its libraries installed once, on
// their own.
export interface ProjectOpening {
  path: string;
  created: boolean;
}

// The start that nobody asked for, once for each opening: it waits for Desenvolvedor to appear and
// goes on from there, in any view, until it opens the app or gives up.
interface QuietStart {
  opening: ProjectOpening | null;
  hasLeft: () => boolean;
  stage: "waiting" | "settling" | "over";
  // The person decided something, so nothing else is said about this start.
  taken: boolean;
  // Acts of the visit when it began.
  acts: number;
  // What a command answered, valid while the server stays as it was. The reasons that can be read
  // from the state are not kept.
  refusal: { status: DevServerStatus; message: string } | null;
}

// What is being done for that start. Like a `Request`, only the one in `automatic` counts.
interface QuietWork {
  opening: ProjectOpening | null;
  hasLeft: () => boolean;
  stops: number;
  // A question to the computer or to the backend has no answer yet.
  busy: boolean;
  // The project was read again after everything else was decided.
  fresh: boolean;
  sent: boolean;
  openId: number | null;
}

interface CodeAgent {
  busy: boolean;
  session: { connected: boolean };
}

const AGENT_WORKING = "O agente está alterando o projeto. Reinicie quando ele terminar.";

// `installDependencies` without a reason to show: the person cancelled it, or has yet to approve it.
const SILENT = [CANCELLED, "Confirme a instalação das dependências antes de continuar."];

const revisions = (target: DevServerTarget) => JSON.stringify([target.revision, target.install.revision]);

/**
 * "Rodar projeto": check the computer, ask, install, start and open the app, as one request at a
 * time. Lives in `App` next to `useDevServer`, which owns the server itself.
 */
export function useRunProject(
  devServer: DevServerController,
  code: CodeAgent,
  notify: (message: string) => void,
  showCode: (page?: "browser") => void,
  opening: ProjectOpening | null,
  developerVisible: boolean,
): RunController {
  const { hasLeft, snapshot, selectedTarget, acts, discovery, reconnecting, lastScript } = devServer;
  const created = opening?.created ? opening : null;
  const [visit, setVisit] = useState({ hasLeft });
  const [stage, setStage] = useState<Stage>("idle");
  const [question, setQuestion] = useState<RunQuestion | null>(null);
  const [checked, setChecked] = useState<{ targetId: string; report: EnvironmentReport } | null>(null);
  const [refusal, setRefusal] = useState<{ targetId: string; message: string } | null>(null);
  const [openRequest, setOpenRequest] = useState<OpenRequest | null>(null);
  const [failures, setFailures] = useState(0);
  const [used, setUsed] = useState(false);
  const [onlyInstalled, setOnlyInstalled] = useState(false);
  const request = useRef<Request | null>(null);
  const openIds = useRef(0);
  // Set while `tookOver`, with the stops of the visit at that moment.
  const [takeover, setTakeover] = useState<{ stops: number } | null>(null);
  // The page that a request asked for and that is not on screen yet.
  const [pageOnWay, setPageOnWay] = useState<number | null>(null);
  const prepared = useRef<ProjectOpening | null>(null);
  // The new project whose libraries need nothing else on their own.
  const [settledCreation, setSettledCreation] = useState<ProjectOpening | null>(null);
  const [quiet, setQuiet] = useState<QuietStart>(() => ({
    opening: null, hasLeft, stage: "waiting", taken: false, acts: 0, refusal: null,
  }));
  const automatic = useRef<QuietWork | null>(null);
  // An answer may leave everything as it was, and the next step still has to be decided.
  const [, decideAgain] = useState(0);
  // `used` as of now.
  const asked = useRef(false);

  // As in `useDevServer`: no frame of the new project shows, or opens, anything of the old one.
  if (visit.hasLeft !== hasLeft) {
    setVisit({ hasLeft });
    setStage("idle");
    setQuestion(null);
    setChecked(null);
    setRefusal(null);
    setOpenRequest(null);
    setTakeover(null);
    setPageOnWay(null);
    setFailures(0);
    setUsed(false);
    setOnlyInstalled(false);
  }
  // A page that was on its way belongs to that opening, and to what the person had decided until then.
  const dropQuietPage = () => setOpenRequest((open) => (open?.quiet ? null : open));
  if (quiet.opening !== opening) {
    setQuiet({ opening, hasLeft, stage: "waiting", taken: false, acts, refusal: null });
    // The computer may have changed since the same project was open before.
    setChecked(null);
    setTakeover(null);
    setPageOnWay(null);
    dropQuietPage();
  } else if (quiet.hasLeft !== hasLeft) {
    // Another folder in the same opening. A start already under way was not meant for it.
    setQuiet({ ...quiet, hasLeft, acts, ...(quiet.stage !== "waiting" && { stage: "over", taken: true }) });
  } else if (quiet.acts !== acts) {
    setQuiet({ ...quiet, acts, stage: "over", taken: true });
    dropQuietPage();
  } else if (quiet.stage === "waiting" && opening && developerVisible) {
    setQuiet({ ...quiet, stage: "settling" });
  }
  const settling = quiet.stage === "settling";
  // A request ends when it has no stage and no page to wait for, or when the server was stopped.
  if (takeover && ((stage === "idle" && pageOnWay === null) || devServer.stops() !== takeover.stops)) {
    setTakeover(null);
  }
  useLayoutEffect(() => () => {
    request.current = null;
    asked.current = false;
  }, [hasLeft]);

  // Requests outlive the render they started in.
  const environment = checked && checked.targetId === selectedTarget?.id ? checked.report : null;
  const live = useRef({ devServer, code, notify, showCode });
  useLayoutEffect(() => { live.current = { devServer, code, notify, showCode }; });

  // Also ends a request when the person stopped the server from somewhere else.
  function dropped(item: Request) {
    if (request.current !== item || item.hasLeft()) return true;
    if (item.stops === live.current.devServer.stops()) return false;
    end();
    return true;
  }

  function move(item: Request, next: Stage) {
    item.stage = next;
    setStage(next);
  }

  function end() {
    request.current = null;
    setStage("idle");
    setQuestion(null);
  }

  function fail(item: Request, message: string) {
    end();
    // A running app stays as it is, and its button keeps leading to it.
    if (item.kind !== "run" && live.current.devServer.current().status === "running") {
      live.current.notify(message);
      return;
    }
    setRefusal({ targetId: item.targetId, message });
    setFailures((count) => count + 1);
  }

  function begin(kind: Request["kind"], target: DevServerTarget, force = false) {
    const item: Request = {
      kind, hasLeft, targetId: target.id, force, stage: "idle", report: null,
      approved: null, sent: false, resent: false, stops: devServer.stops(),
    };
    request.current = item;
    asked.current = true;
    if (quiet.stage !== "over") setTakeover({ stops: item.stops });
    // From here on it is the person who runs the project, also when this is refused.
    automatic.current = null;
    setQuiet((start) => ({ ...start, stage: "over", taken: true }));
    dropQuietPage();
    setUsed(true);
    setOnlyInstalled(false);
    setRefusal(null);
    return item;
  }

  function showDetails() {
    live.current.devServer.setLogsOpen(true);
    live.current.showCode();
  }

  function finish(item: Request) {
    const { url } = live.current.devServer.current();
    const again = question?.kind === "chrome";
    end();
    if (item.kind === "restart") return;
    // The server runs on a port that cannot be opened here, and its output says why.
    if (!url) return showDetails();
    if (item.report && !item.report.chrome.ok) {
      setQuestion({ kind: "chrome", report: item.report, url, again });
      return;
    }
    // Decided now: the agent may have connected during the install.
    const { session, busy } = live.current.code;
    const id = ++openIds.current;
    setOpenRequest({ id, url, isolated: session.connected || busy, started: item.kind === "run", quiet: false });
    setPageOnWay(id);
    live.current.showCode("browser");
  }

  async function check(item: Request) {
    const again = question?.kind === "environment";
    move(item, "checking");
    let message = "";
    const [report] = await Promise.all([
      api.projectEnvironment(item.targetId).catch((err) => {
        message = plainError(err);
        return null;
      }),
      // The files may have changed since the project was read.
      item.kind === "view" ? null : live.current.devServer.refresh(),
    ]);
    if (dropped(item)) return;
    item.report = report;
    if (report) setChecked({ targetId: item.targetId, report });
    if (item.kind === "view") {
      if (live.current.devServer.current().status === "running") finish(item);
      else end();
      return;
    }
    if (!report) return fail(item, message);
    if (missingTools(report).length) {
      move(item, "asking");
      setQuestion({ kind: "environment", report, again });
      return;
    }
    setQuestion(null);
    await advance(item);
  }

  // Decides the next step from what is known now, as often as needed until something runs.
  async function advance(item: Request, notice = ""): Promise<void> {
    const { devServer: server, code: agent } = live.current;
    // However something that nobody asked for is answered, the request decides again after it.
    const unasked = server.pendingUnasked();
    if (unasked) {
      move(item, "sending");
      await unasked;
      if (!dropped(item)) await advance(item, notice);
      return;
    }
    const state = server.current();
    const target = state.plan?.targets.find(({ id }) => id === item.targetId);
    if (state.status === "running" && item.kind === "run") return finish(item);
    if (state.status === "available") {
      end();
      return showDetails();
    }
    if (!target) return fail(item, "O comando que roda este projeto não existe mais. Confira o package.json.");

    // Following sends nothing, so there is nothing to approve yet.
    const preparing = state.status === "installing" || state.status === "starting";
    if (preparing && state.activeTargetId === target.id) {
      if (!item.sent) {
        server.follow();
        live.current.notify("O app abre assim que estiver pronto.");
      }
      return move(item, "following");
    }
    const approve = needsApproval(target, item.force);
    if (approve && item.approved !== revisions(target)) {
      move(item, "asking");
      setQuestion({ kind: "approval", target, force: item.force, notice: notice || (item.approved ? CHANGED : "") });
      return;
    }
    if (willInstall(target, item.force) && agent.busy) {
      if (item.kind === "run") return move(item, "waiting-agent");
      return fail(item, AGENT_WORKING);
    }

    move(item, "sending");
    const { busy, refusal: message } = await server.runProject(target, approve, item.force);
    if (dropped(item)) return;
    if (message === undefined) {
      if (!busy) item.sent = true;
      return move(item, "following");
    }
    if (message === CANCELLED) return end();
    // The refusal came with a fresh plan. If that explains it, look at the project again, but
    // without a person in between only once.
    const fresh = live.current.devServer.current().plan?.targets.find(({ id }) => id === item.targetId);
    const changed = fresh && (revisions(fresh) !== revisions(target) || (!approve && needsApproval(fresh, item.force)));
    if (changed && (needsApproval(fresh, item.force) || !item.resent)) {
      item.resent = true;
      return advance(item, message);
    }
    if (message !== BUSY) return fail(item, message);
    if (!live.current.code.busy) return fail(item, BUSY_NOW);
    if (item.kind === "run") return move(item, "waiting-agent");
    fail(item, AGENT_WORKING);
  }

  async function resume(item: Request) {
    move(item, "checking");
    await live.current.devServer.refresh();
    if (!dropped(item)) await advance(item);
  }

  // Not a request of the person: it asks nothing, opens nothing and gives way to the first one.
  async function prepareCreated(target: DevServerTarget) {
    const { devServer: server } = live.current;
    const givesWay = () => hasLeft() || asked.current || server.stops() > 0;
    // The agent of Code also changes node_modules. This begins again as soon as it is idle.
    const waitForAgent = () => { prepared.current = null; };
    const refuse = (message: string) => {
      setOnlyInstalled(true);
      setRefusal({ targetId: target.id, message });
    };
    let message = "";
    const [report] = await Promise.all([
      api.projectEnvironment(target.id).catch((err) => {
        message = plainError(err);
        return null;
      }),
      server.refresh(),
    ]);
    const state = server.current();
    const fresh = state.plan?.targets.find(({ id }) => id === target.id);
    if (givesWay() || state.status !== "stopped" || !fresh) return;
    if (report) setChecked({ targetId: target.id, report });
    if (!willInstall(fresh, false) || !fresh.install.trusted) return;
    if (!report) return refuse(message);
    const [missing] = missingTools(report);
    if (missing) return refuse(missing.message);
    if (live.current.code.busy) return waitForAgent();

    const { busy, refusal: reason } = await server.installDependencies(fresh);
    // A request that met it explains itself.
    if (busy || givesWay()) return;
    // The install may still fail later, as state.
    if (reason === undefined) setOnlyInstalled(true);
    else if (reason === BUSY && live.current.code.busy) waitForAgent();
    else if (!SILENT.includes(reason)) refuse(reason === BUSY ? BUSY_NOW : reason);
  }

  useEffect(() => {
    const { repoPath } = snapshot;
    if (!created || prepared.current === created || !repoPath) return;
    // Another folder was chosen before this one was read, or a request took over while this waited
    // for the agent. Coming back later installs nothing.
    if (repoPath !== created.path || asked.current) {
      prepared.current = created;
      setSettledCreation(created);
    } else if (selectedTarget && !code.busy) {
      prepared.current = created;
      void prepareCreated(selectedTarget).finally(() => {
        // Otherwise it waits for the agent, and begins again after it.
        if (prepared.current === created) setSettledCreation(created);
      });
    }
  }, [created, snapshot.repoPath, selectedTarget, code.busy]);

  // What each step reads from the state. The rest is known only by the start itself.
  const running = snapshot.status === "running";
  const quietScript = running ? selectedTarget : snapshot.plan && quietTarget(snapshot.plan, lastScript);
  const nextQuietStep = (stopped: boolean) => quietStep({
    snapshot, discovery, target: quietScript, reconnecting, stopped,
    preparing: Boolean(created && settledCreation !== created && selectedTarget),
    environment: checked && checked.targetId === quietScript?.id ? checked.report : null,
  });

  function giveUp(work: QuietWork, message = "") {
    if (automatic.current !== work) return;
    automatic.current = null;
    const refusal = message ? { status: live.current.devServer.current().status, message } : null;
    setQuiet((start) => (start.stage === "settling" ? { ...start, stage: "over", refusal } : start));
  }

  // One step at a time: each answer changes the state, and the next step is decided from it.
  function takeQuietStep(work: QuietWork) {
    const { devServer: server } = live.current;
    const lost = () => automatic.current !== work || work.hasLeft();
    const wait = (answer: Promise<unknown>) => {
      work.busy = true;
      void answer.finally(() => {
        work.busy = false;
        if (!lost()) decideAgain((count) => count + 1);
      });
    };
    // What is on screen may be older than the project: another answer is about to replace it.
    const reading = server.reading();
    if (reading) return wait(reading);
    if (server.pending || work.openId !== null || server.current() !== snapshot) return;

    const step = nextQuietStep(server.stops() !== work.stops);
    if (step.action !== "start") work.fresh = false;
    if (step.action === "wait") return;
    if (step.action === "skip" || !quietScript) return giveUp(work);
    if (step.action === "check") {
      const { id } = quietScript;
      return wait(api.projectEnvironment(id).then(
        (report) => { if (!lost()) setChecked({ targetId: id, report }); },
        (err) => giveUp(work, plainError(err)),
      ));
    }
    if (step.action === "open") {
      const { url } = snapshot;
      if (!url) return giveUp(work);
      work.openId = ++openIds.current;
      const { session, busy } = live.current.code;
      setOpenRequest({ id: work.openId, url, isolated: session.connected || busy, started: work.sent, quiet: true });
      return;
    }
    // It started once and stopped on its own.
    if (work.sent) return giveUp(work, snapshot.error ?? "");
    // The libraries may be gone since the project was read. The script would only fail without them,
    // for a reason harder to understand.
    if (!work.fresh) {
      work.fresh = true;
      return wait(server.refresh());
    }
    work.sent = true;
    wait(server.startQuietly(quietScript).then(({ busy, refusal: message }) => {
      // Something else came first, so nothing was sent.
      if (busy) work.sent = false;
      else if (message !== undefined) giveUp(work, message === CANCELLED ? "" : message);
    }));
  }

  useEffect(() => {
    devServer.keepOutputClosed(settling);
    if (!settling) {
      automatic.current = null;
      return;
    }
    let work = automatic.current;
    if (work?.opening !== opening || work.hasLeft !== hasLeft) {
      work = { opening, hasLeft, stops: devServer.stops(), busy: false, fresh: false, sent: false, openId: null };
      automatic.current = work;
    }
    if (!work.busy) takeQuietStep(work);
  });

  const settled = useCallback((id: number) => {
    setPageOnWay((page) => (page === id ? null : page));
    if (automatic.current?.openId !== id) return;
    automatic.current = null;
    setQuiet((start) => (start.stage === "settling" ? { ...start, stage: "over" } : start));
  }, []);

  // Everything after the answer of `run_project`, and the end of the agent, arrives as state.
  useEffect(() => {
    const item = request.current;
    if (!item || item.hasLeft()) return;
    if (item.stage === "waiting-agent") {
      const idle = ["stopped", "stopping", "error"].includes(snapshot.status);
      // Another script was chosen meanwhile.
      if (selectedTarget?.id !== item.targetId) {
        end();
        notify("O script mudou enquanto o agente trabalhava. Rode o projeto de novo.");
      } else if (!code.busy || !idle) void resume(item);
      return;
    }
    if (item.stage !== "following" || devServer.pending) return;
    switch (snapshot.status) {
      case "running":
        finish(item);
        break;
      case "available":
        end();
        showDetails();
        break;
      case "error":
        end();
        setFailures((count) => count + 1);
        break;
      case "stopped": {
        // Someone stopped it. The plan does not tell: a cancelled install can also read as ready.
        if (!snapshot.installFinished) return end();
        // Only an install, which starts nothing after it. Even an accepted request can end up
        // here, when `install_dependencies` was served just before it.
        const target = snapshot.plan?.targets.find(({ id }) => id === item.targetId);
        if (target && willInstall(target, false)) {
          end();
          notify("Ainda faltam dependências, então o app não foi aberto.");
          return;
        }
        // That install also counts for a request that wanted to install again.
        item.force = false;
        void advance(item);
      }
    }
  }, [stage, snapshot, code.busy, devServer.pending, selectedTarget?.id]);

  useEffect(() => {
    if (snapshot.status !== "stopped" && snapshot.status !== "stopping") setRefusal(null);
    if (snapshot.status === "starting" || snapshot.status === "running") setOnlyInstalled(false);
    // That question says that the app is running.
    if (snapshot.status !== "running") setQuestion((open) => (open?.kind === "chrome" ? null : open));
  }, [snapshot.status]);

  function run(options?: { forceInstall?: boolean }) {
    if (request.current || hasLeft() || !selectedTarget) return;
    if (devServer.pending && !devServer.pendingUnasked()) return;
    if (snapshot.status === "running") return view();
    if (snapshot.status === "available") return showDetails();
    void check(begin("run", selectedTarget, options?.forceInstall));
  }

  function view() {
    if (request.current || hasLeft() || snapshot.status !== "running") return;
    if (!snapshot.url || !selectedTarget) return showDetails();
    const item = begin("view", selectedTarget);
    // Only a Chrome that was missing is worth looking for again.
    if (!environment?.chrome.ok) return void check(item);
    item.report = environment;
    finish(item);
  }

  async function connect(candidateId: string) {
    if (request.current || hasLeft() || devServer.pending || !selectedTarget) return;
    const item = begin("view", selectedTarget);
    move(item, "sending");
    await devServer.resolveConflict(candidateId, "connect");
    if (dropped(item)) return;
    // Whatever went wrong was already said.
    if (live.current.devServer.current().status !== "running") return end();
    if (!environment?.chrome.ok) return check(item);
    item.report = environment;
    finish(item);
  }

  function restart() {
    if (request.current || hasLeft() || devServer.pending || !selectedTarget) return;
    void check(begin("restart", selectedTarget));
  }

  function cancel() {
    const item = request.current;
    const { status } = devServer.current();
    end();
    if (hasLeft()) return;
    // Before anything was sent there is nothing to stop.
    if (item?.stage === "sending" || devServer.pendingUnasked() || status === "installing" || status === "starting") void devServer.stop();
  }

  function approve() {
    const item = request.current;
    if (!item || question?.kind !== "approval") return;
    item.approved = revisions(question.target);
    setQuestion(null);
    void advance(item);
  }

  function recheck() {
    if (stage === "checking") return;
    if (question?.kind === "chrome") {
      if (!selectedTarget || snapshot.status !== "running") return end();
      void check(begin("view", selectedTarget));
    } else if (request.current) void check(request.current);
  }

  const opened = useCallback((id: number) => {
    setOpenRequest((open) => (open?.id === id ? null : open));
  }, []);

  const current = runPhase(snapshot, selectedTarget, stage === "waiting-agent");
  const refused = refusal && refusal.targetId === selectedTarget?.id
    && ["ready", "update", "failed"].includes(current) ? refusal.message : "";
  const phase = refused ? "failed" : current;
  // Read again each time, so that what the person solved elsewhere is not asked for any more.
  const step = quiet.stage === "over" && !quiet.taken ? nextQuietStep(false) : null;
  const quietReason = step?.action === "skip" ? step.reason
    : step && quiet.refusal?.status === snapshot.status ? quiet.refusal.message : "";

  return {
    phase,
    error: refused || (phase === "failed" ? snapshot.error ?? "" : ""),
    environment,
    openRequest,
    opened,
    settled,
    quietReason,
    settling,
    tookOver: takeover !== null,
    run,
    view,
    connect: (candidateId) => void connect(candidateId),
    restart,
    stop: () => { end(); void devServer.stop(); },
    cancel,
    dismiss: end,
    showDetails,
    active: stage !== "idle",
    checking: stage === "checking" || stage === "sending",
    // A request can wait for what nobody asked for: the install of a new project or a quiet start.
    blocked: stage === "idle" && ((devServer.pending && !devServer.pendingUnasked()) || snapshot.status === "stopping"),
    failures,
    suggestInstall: phase === "failed" && snapshot.suggestInstall,
    onlyInstalled,
    used,
    question,
    approve,
    recheck,
  };
}
