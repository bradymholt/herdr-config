import { exec, hc, panes, setShared, shared, spaces } from "herdr";

// What each settled session was running: { [tab id]: { name, program, cwd, resume: [{ terminal, command }] } }.
const STOPPED = "nested-sessions.stopped";

export const stoppedAs = tab => tab.settled ? shared(STOPPED)?.[tab.id] ?? null : null;

/** The settled session that resumes a conversation. */
export const stoppedTabOf = conversation =>
  Object.entries(shared(STOPPED) ?? {}).find(([, { resume }]) => resume.some(r => r.command.includes(conversation)))?.[0] ?? null;

const find = id => {
  for (const space of spaces()) {
    const tab = space.tabs.find(tab => tab.id === id);
    if (tab) return { tab, space };
  }
  return null;
};

const quote = s => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`;

/** The id of the conversation a Claude process has open, or "" when nothing was said in it yet. */
const CONVERSATION = `id=$(sed -n 's/.*"sessionId": *"\\([^"]*\\)".*/\\1/p' "$HOME/.claude/sessions/$1.json" | head -1)
[ -n "$id" ] && ls "$HOME"/.claude/projects/*/"$id.jsonl" >/dev/null 2>&1 && printf %s "$id"`;

async function resumeCommand(program, { argv, cwd, pid }, on) {
  if (!program.agent) return null;
  let command = argv.map(quote).join(" ");
  if (program.key === "claude") {
    const at = argv.indexOf("--model");
    const id = (await exec("sh", ["-c", CONVERSATION, "sh", String(pid)], { on })).stdout.trim();
    command = ["claude", ...(at > 0 ? argv.slice(at, at + 2) : []), ...(id ? ["--resume", id] : [])].map(quote).join(" ");
  } else if (program.key === "codex") command = "codex resume";
  return `cd ${quote(cwd)} && ${command}`;
}

/** Ends what a settled session runs. Its shell stays, so the session keeps its place and can be resumed. */
export async function stop(id, name) {
  const { space } = find(id) ?? {};
  if (!space) return;
  const mine = panes().filter(p => p.tab === id && p.terminal && !p.program.shell);
  const lead = mine.find(p => p.program.agent) ?? mine[0];
  const running = [];
  for (const { terminal, program } of mine) {
    const info = JSON.parse((await hc(["get", terminal, "--json"])).stdout);
    // Without a shell around it, ending the program would close the session.
    if (!info.foreground || info.foreground.pid === info.pid) continue;
    running.push({ terminal, pid: info.foreground.pid, cwd: info.foreground.cwd, command: await resumeCommand(program, info.foreground, space.machine) });
  }
  if (!running.length || !find(id)?.tab.settled) return;
  setShared(STOPPED, { ...shared(STOPPED), [id]: {
    name, program: lead.program, cwd: (running.find(r => r.terminal === lead.terminal) ?? running[0]).cwd,
    resume: running.filter(r => r.command).map(({ terminal, command }) => ({ terminal, command })),
  } });
  await exec("kill", ["-TERM", ...running.map(r => String(r.pid))], { on: space.machine });
}

const resuming = new Set();

/** Resumes stopped sessions that are open again, however they were opened. */
export async function resumeOpened() {
  for (const [id, { resume }] of Object.entries(shared(STOPPED) ?? {})) {
    const found = find(id);
    if (resuming.has(id) || (found ? found.tab.settled : !spaces().length)) continue;
    const mine = panes().filter(p => resume.some(r => r.terminal === p.terminal));
    // Still on its way out.
    if (found && mine.some(p => !p.program.shell)) continue;
    resuming.add(id);
    try {
      if (found) for (const { terminal, command } of resume) await hc(["send", terminal, command]);
    } finally {
      const { [id]: _done, ...rest } = shared(STOPPED);
      setShared(STOPPED, rest);
      resuming.delete(id);
    }
  }
}
