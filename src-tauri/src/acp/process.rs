//! The process of an agent, with everything that it started, until the last one ends.
//!
//! An adapter starts the CLI of the agent in another process group, and the CLI does the same with its commands.
//! Ending only the adapter leaves a CLI that goes on writing to the project, and ending the group leaves the
//! commands or the MCP servers. So the whole tree is known while the adapter lives, and it can end in order: the
//! adapter loses its stdin, which makes it close what it opened, and what is left after `GRACE` is killed.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use tokio::process::Child;
use tokio::sync::watch;

/// How long an agent has to end by itself. Claude Code takes 1.6 s and Codex 2.1 s.
const GRACE: Duration = Duration::from_secs(3);
/// After it, for the system to confirm that a killed process is gone, which a busy disk delays.
const KILLED: Duration = Duration::from_secs(5);

/// A process id comes back in another process, so it only counts together with when it started.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct Process {
    pid: u32,
    started: u64,
}

/// The ones of the computer, each with its parent.
type Table = HashMap<u32, (u32, u64)>;

/// What an agent started and is still alive.
#[derive(Default)]
struct Tree {
    root: u32,
    known: Mutex<HashSet<Process>>,
}

impl Tree {
    fn new(root: u32) -> Self {
        let tree = Self {
            root,
            ..Self::default()
        };
        let started = system::table().get(&root).map(|(_, started)| *started);
        tree.known.lock().extend(started.map(|started| Process { pid: root, started }));
        tree
    }

    /// While the adapter lives, what left its tree was left running on purpose, such as an editor. After it, the
    /// ones that lost their parent are exactly what has to end.
    fn look(&self) -> HashSet<Process> {
        let table = system::table();
        let mut known = self.known.lock();
        known.retain(|it| table.get(&it.pid).is_some_and(|(_, started)| *started == it.started));
        let root = known.iter().find(|it| it.pid == self.root).copied();
        if let Some(root) = root {
            *known = HashSet::from([root]);
        }
        let mut new: Vec<Process> = known.iter().copied().collect();
        while let Some(parent) = new.pop() {
            for (&pid, &(ppid, started)) in &table {
                let child = Process { pid, started };
                if ppid == parent.pid && started >= parent.started && known.insert(child) {
                    new.push(child);
                }
            }
        }
        known.clone()
    }
}

/// Ends with everything that it started, when dropped.
pub(super) struct AgentProcess {
    child: Option<(Child, Box<dyn FnOnce() + Send>)>,
    tree: Arc<Tree>,
    ended: watch::Sender<bool>,
}

impl AgentProcess {
    /// `close` takes the stdin of the agent away.
    pub fn new(child: Child, close: impl FnOnce() + Send + 'static) -> Self {
        Self {
            tree: Arc::new(Tree::new(child.id().unwrap_or_default())),
            child: Some((child, Box::new(close))),
            ended: watch::Sender::new(false),
        }
    }

    /// Becomes true after the last process ends.
    pub fn ended(&self) -> watch::Receiver<bool> {
        self.ended.subscribe()
    }

    /// Reads the processes of the computer, in a thread that can block.
    pub fn look(&self) -> impl FnOnce() -> HashSet<Process> + Send + 'static {
        let tree = self.tree.clone();
        move || tree.look()
    }

    pub fn exit_status(&mut self) -> Option<std::process::ExitStatus> {
        self.child.as_mut()?.0.try_wait().ok()?
    }
}

impl Drop for AgentProcess {
    fn drop(&mut self) {
        let Some((mut child, close)) = self.child.take() else {
            return;
        };
        let (tree, ended) = (self.tree.clone(), self.ended.clone());
        // A thread of its own also works when there is no runtime, as when the app closes.
        std::thread::spawn(move || {
            // While the agent is there to tell what it started.
            tree.look();
            // One that died alone has nobody left to close what it opened.
            let died = matches!(child.try_wait(), Ok(Some(_)));
            close();
            let gone = |child: &mut Child| tree.look().is_empty() && !matches!(child.try_wait(), Ok(None));
            let wait = |child: &mut Child, limit: Duration, each: &dyn Fn()| {
                let start = Instant::now();
                while !gone(child) {
                    if start.elapsed() >= limit {
                        return false;
                    }
                    each();
                    std::thread::sleep(Duration::from_millis(50));
                }
                true
            };
            if !wait(&mut child, if died { Duration::ZERO } else { GRACE }, &|| {}) {
                // Again at each turn, because a process can start another one until it ends.
                wait(&mut child, KILLED, &|| {
                    tree.look().iter().for_each(|it| system::kill(it.pid));
                });
            }
            ended.send_replace(true);
        });
    }
}

#[cfg(test)]
pub(super) fn is_alive(pid: u32) -> bool {
    system::table().contains_key(&pid)
}

#[cfg(test)]
pub(super) fn end(pid: u32) {
    system::kill(pid);
}

#[cfg(target_os = "linux")]
mod system {
    use super::Table;

    pub fn table() -> Table {
        let entries = std::fs::read_dir("/proc").into_iter().flatten().flatten();
        entries
            .filter_map(|entry| {
                let pid = entry.file_name().to_str()?.parse().ok()?;
                let stat = std::fs::read_to_string(entry.path().join("stat")).ok()?;
                // The name of the program comes before, in parentheses, and can have anything.
                let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
                // A zombie already ended, and only waits for its parent to read how.
                let alive = !matches!(*fields.first()?, "Z" | "X");
                let (ppid, started) = (fields.get(1)?.parse().ok()?, fields.get(19)?.parse().ok()?);
                alive.then_some((pid, (ppid, started)))
            })
            .collect()
    }

    pub use super::unix::kill;
}

#[cfg(target_os = "macos")]
mod system {
    use super::Table;

    pub fn table() -> Table {
        // SAFETY: without a buffer, it only answers how many there are.
        let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        let mut pids = vec![0i32; usize::try_from(count).unwrap_or(0) + 64];
        let size = (pids.len() * size_of::<i32>()) as i32;
        // SAFETY: `size` is the one of the buffer.
        let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), size) };
        pids.truncate(usize::try_from(count).unwrap_or(0));
        pids.into_iter()
            .filter_map(|pid| {
                // SAFETY: a structure of numbers, for which zero is valid.
                let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
                let size = size_of::<libc::proc_bsdinfo>() as i32;
                // SAFETY: `size` is the one of the structure that this flavor fills.
                let read = unsafe {
                    libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size)
                };
                let started = info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec;
                let alive = read == size && info.pbi_status != libc::SZOMB;
                alive.then_some((info.pbi_pid, (info.pbi_ppid, started)))
            })
            .collect()
    }

    pub use super::unix::kill;
}

#[cfg(unix)]
mod unix {
    pub fn kill(pid: u32) {
        let Ok(pid) = i32::try_from(pid) else { return };
        // Never a group, nor every process.
        if pid > 1 {
            // SAFETY: a positive number is a single process.
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
    }
}

#[cfg(windows)]
mod system {
    use super::Table;
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };

    /// 0 for one that this person cannot read, which no agent started.
    fn started(pid: u32) -> u64 {
        // SAFETY: the handle is checked, and closed after its only use.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return 0;
            }
            let mut times: [FILETIME; 4] = std::mem::zeroed();
            let [created, exited, kernel, user] = &mut times;
            let read = GetProcessTimes(process, created, exited, kernel, user);
            CloseHandle(process);
            if read == 0 {
                return 0;
            }
            u64::from(times[0].dwHighDateTime) << 32 | u64::from(times[0].dwLowDateTime)
        }
    }

    pub fn table() -> Table {
        let mut table = Table::new();
        // SAFETY: the handle is checked and closed, and the entry tells its own size.
        unsafe {
            let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if list == INVALID_HANDLE_VALUE {
                return table;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(list, &mut entry);
            while more != 0 {
                let pid = entry.th32ProcessID;
                table.insert(pid, (entry.th32ParentProcessID, started(pid)));
                more = Process32NextW(list, &mut entry);
            }
            CloseHandle(list);
        }
        table
    }

    pub fn kill(pid: u32) {
        // SAFETY: the handle is checked, and closed after its only use.
        unsafe {
            let process = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if !process.is_null() {
                TerminateProcess(process, 1);
                CloseHandle(process);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Stdio;
    use tokio::process::Command;

    /// Runs this test binary as an agent that started `depth` more, each in the tree of the last one.
    fn agent(script: &str) -> AgentProcess {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["acp::process::tests::scripted_process", "--exact", "--nocapture"])
            .env("BRAID_TEST_PROCESS", script)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take();
        AgentProcess::new(child, move || drop(stdin))
    }

    #[test]
    fn scripted_process() {
        let Ok(script) = std::env::var("BRAID_TEST_PROCESS") else {
            return;
        };
        // The command that the CLI runs looks at nothing.
        if script == "command" {
            std::thread::sleep(Duration::from_secs(60));
            return;
        }
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["acp::process::tests::scripted_process", "--exact", "--nocapture"])
            .env("BRAID_TEST_PROCESS", "command")
            .stdin(Stdio::null())
            .spawn()
            .unwrap();
        match script.as_str() {
            "dies" => std::thread::sleep(Duration::from_secs(1)),
            _ => drop(std::io::stdin().lines().next()),
        }
        if script == "obeys" {
            child.kill().unwrap();
            child.wait().unwrap();
        }
        if script == "frozen" {
            std::thread::sleep(Duration::from_secs(60));
        }
        // Without running what the test harness does at the end.
        std::process::exit(0);
    }

    /// The tree after the command of the agent is there.
    async fn running(agent: &AgentProcess) -> HashSet<Process> {
        for _ in 0..200 {
            let found = tokio::task::spawn_blocking(agent.look()).await.unwrap();
            if found.len() == 2 {
                return found;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the agent did not start its command");
    }

    fn alive(all: &HashSet<Process>) -> usize {
        let table = system::table();
        all.iter()
            .filter(|it| table.get(&it.pid).is_some_and(|(_, started)| *started == it.started))
            .count()
    }

    async fn close(agent: AgentProcess) -> Duration {
        let (mut ended, start) = (agent.ended(), Instant::now());
        drop(agent);
        ended.wait_for(|ended| *ended).await.unwrap();
        start.elapsed()
    }

    #[tokio::test]
    async fn an_agent_that_closes_what_it_opened_is_not_killed() {
        let agent = agent("obeys");
        let all = running(&agent).await;
        assert!(close(agent).await < GRACE);
        assert_eq!(alive(&all), 0);
    }

    #[tokio::test]
    async fn a_command_that_the_agent_forgot_ends_too() {
        let agent = agent("forgets");
        let all = running(&agent).await;
        close(agent).await;
        assert_eq!(alive(&all), 0);
    }

    #[tokio::test]
    async fn an_agent_that_does_not_answer_ends_with_its_command() {
        let agent = agent("frozen");
        let all = running(&agent).await;
        assert!(close(agent).await >= GRACE);
        assert_eq!(alive(&all), 0);
    }

    #[tokio::test]
    async fn the_command_of_an_agent_that_died_alone_ends_too() {
        let mut agent = agent("dies");
        let all = running(&agent).await;
        while agent.exit_status().is_none() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(alive(&all), 1);
        close(agent).await;
        assert_eq!(alive(&all), 0);
    }

    #[test]
    fn an_agent_also_ends_without_a_runtime() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let (agent, all) = runtime.block_on(async {
            let agent = agent("frozen");
            let all = running(&agent).await;
            (agent, all)
        });
        let mut ended = agent.ended();
        drop(runtime);
        drop(agent);
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime.block_on(ended.wait_for(|ended| *ended)).unwrap();
        assert_eq!(alive(&all), 0);
    }
}
