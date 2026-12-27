import { exec, hc } from "herdr";

const INSPECT = `set -e
files=$(git --no-optional-locks status --porcelain)
[ -z "$files" ] && echo 0 || printf '%s\\n' "$files" | wc -l
git rev-list --count HEAD --not --branches --remotes --tags
date -r "$(git rev-parse --git-path logs/HEAD)" +%s || echo 0`;

const within = (path, folder) => path === folder || path?.startsWith(`${folder}/`);

/** Every worktree of the repository at `folder`, the main checkout first. Null outside a repository. */
export async function listWorktrees(folder, on) {
  const r = await exec("git", ["worktree", "list", "--porcelain"], { cwd: folder, on });
  if (r.code !== 0) return null;
  return r.stdout.trim().split("\n\n").map(block => {
    const fields = Object.fromEntries(block.split("\n").map(line => {
      const at = line.indexOf(" ");
      return at < 0 ? [line, ""] : [line.slice(0, at), line.slice(at + 1)];
    }));
    return {
      path: fields.worktree,
      name: fields.worktree.split("/").pop(),
      branch: fields.branch?.replace("refs/heads/", "") ?? null,
      lock: fields.locked ?? null,
      gone: "prunable" in fields,
    };
  });
}

/** What a worktree has that isn't committed: lines { added, removed } and `fresh` files, or null when nothing. */
export async function uncommitted(path, on) {
  const r = await exec("sh", ["-c", "git --no-optional-locks diff --shortstat HEAD && git ls-files --others --exclude-standard | wc -l"], { cwd: path, on, timeout: 20_000 });
  if (r.code !== 0) return null;
  const count = pattern => Number(pattern.exec(r.stdout)?.[1] ?? 0);
  const found = { added: count(/(\d+) insertion/), removed: count(/(\d+) deletion/), fresh: count(/(\d+)\s*$/) };
  return found.added || found.removed || found.fresh ? found : null;
}

/** The folder each of the user's programs is working in, or null when that can't be read. */
async function foldersInUse(on) {
  const r = await exec("sh", ["-c", 'lsof -a -d cwd -u "$(id -un)" -Fcn 2>/dev/null'], { on, timeout: 20_000 }).catch(() => null);
  const found = [];
  let command = "";
  for (const line of r?.stdout.split("\n") ?? []) {
    if (line[0] === "c") command = line.slice(1);
    else if (line[0] === "n") found.push({ command, folder: line.slice(1) });
  }
  return found.length ? found : null;
}

/** Claude stays in the folder it was started in, and marks the worktree it moved to with a lock that names its process. */
const lockPid = tree => /^claude session .*\(pid (\d+)/.exec(tree.lock ?? "")?.[1];

async function lockHolderRuns(tree, on) {
  const pid = lockPid(tree);
  return !pid || (await exec("ps", ["-p", pid], { on })).code === 0;
}

export async function foregroundPid(terminal) {
  const r = await hc(["get", terminal, "--json"]).catch(() => null);
  try { return String(JSON.parse(r.stdout).foreground?.pid ?? ""); } catch { return ""; }
}

/** The worktree a session works in, or null for the main checkout. `sessions`: [{ pid, cwd }] */
export const worktreeOf = (session, trees) => trees.slice(1).find(tree =>
  (session.pid && lockPid(tree) === session.pid) || within(session.cwd, tree.path)) ?? null;

/**
 * Why a worktree isn't safe to remove (`blocked`, null when it is) and when it was last used.
 * `force`: it can go anyway, losing what `blocked` names. Never so while something uses it.
 * `sessions`: [{ name, pid, cwd }], to name the one that uses it.
 */
export async function inspect(tree, on, sessions = [], inUse) {
  const session = sessions.find(s => worktreeOf(s, [null, tree]));
  if (session) return { blocked: `In use by ${session.name}` };
  const held = tree.lock !== null && await lockHolderRuns(tree, on);
  if (held && lockPid(tree)) return { blocked: "In use by a Claude session elsewhere" };
  const stale = tree.lock !== null && !held;
  const lock = held ? ["Locked"] : [];
  if (tree.gone) return { blocked: lock[0] ?? null, force: held, stale, note: "Its folder is already gone" };
  const programs = inUse === undefined ? await foldersInUse(on) : inUse;
  if (!programs) return { blocked: "Couldn't check whether it is in use" };
  const user = programs.find(p => within(p.folder, tree.path));
  if (user) return { blocked: `In use by ${user.command}` };
  const r = await exec("sh", ["-c", INSPECT], { cwd: tree.path, on, timeout: 60_000 }).catch(() => null);
  if (r?.code !== 0) return { blocked: [...lock, "Couldn't check it for changes"].join(", "), force: true, stale };
  const [files, commits, used] = r.stdout.trim().split(/\s+/).map(Number);
  const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const reasons = [...lock, ...(files ? [count(files, "uncommitted file")] : []), ...(commits ? [`${count(commits, "commit")} on no branch`] : [])];
  return { blocked: reasons.join(", ") || null, force: reasons.length > 0, stale, used: used * 1000 };
}

/** Looks at several at once, reporting each as it is known. */
export async function inspectAll(trees, on, sessions, report) {
  const inUse = await foldersInUse(on);
  const queue = [...trees];
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let tree; (tree = queue.shift()); ) report(tree, await inspect(tree, on, sessions, inUse).catch(() => ({ blocked: "Couldn't check it" })));
  }));
}

/**
 * Removes a worktree after looking at it again. Its branch stays. Returns what went wrong, or null.
 * `accepted`: the `blocked` text the person agreed to lose. Anything else found now keeps the worktree.
 */
export async function removeWorktree(tree, main, on, sessions, accepted = null) {
  const found = await inspect(tree, on, sessions);
  if (found.blocked && !(found.force && found.blocked === accepted)) return found.force && accepted ? `Changed: ${found.blocked}` : found.blocked;
  if (found.stale) await exec("git", ["worktree", "unlock", tree.path], { cwd: main, on });
  const r = await exec("git", ["worktree", "remove", ...(found.blocked ? ["--force", "--force"] : []), tree.path], { cwd: main, on, timeout: 600_000 });
  return r.code === 0 ? null : r.stderr.trim().split("\n").pop() || "Git couldn't remove it";
}
