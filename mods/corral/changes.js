// Herdr's `changes` mod, showing changes by commit. The diff view and commit box are copied from it,
// Apache 2.0, because shipped mods are read-only.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { checking, exec, focused, panes, props, readTextFile, settings, spaces, theme, watchFolder, window } from "herdr";

// Reads write nothing under .git: the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const PLAIN = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
const BASES = ["main", "master", "develop"];
const MAX_COMMITS = 50;
const MAX_FILES = 1000;
const MAX_COUNTED = 100;
const READS = 10;

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const keyOf = () => JSON.stringify(location());

const countLines = text => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const totals = files => files.reduce((n, f) => ({ add: n.add + f.add, del: n.del + f.del }), { add: 0, del: 0 });

const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;

// Text draws a tab as nothing.
const untab = text => text.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map(line => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

function numstat(entry) {
  const [a, d, ...parts] = entry.split("\t");
  return parts.length ? { path: parts.join("\t"), add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" } : null;
}

/** `git log -z --raw --numstat` with each commit as \x01hash, subject, age. */
function parseLog(out) {
  return out.split("\x01").slice(1).map(record => {
    const [sha, subject, age, ...rest] = record.split("\0");
    const files = new Map();
    for (let i = 0; i < rest.length; i++) {
      const entry = rest[i].replace(/^\n+/, "");
      if (entry.startsWith(":")) {
        const path = rest[++i];
        files.set(path, { path, status: entry.split(" ").pop()[0], add: 0, del: 0 });
        continue;
      }
      const stat = numstat(entry);
      if (stat) Object.assign(files.get(stat.path) ?? {}, stat);
    }
    return { sha, subject, age, files: [...files.values()] };
  });
}

async function workingFiles(git, root, on) {
  const [status, head] = await Promise.all([
    git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]),
    git(["rev-parse", "--verify", "-q", "HEAD"]),
  ]);
  if (status.code !== 0) throw new Error(status.stderr);
  const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, MAX_FILES);
  const tracked = shown.some(entry => !entry.startsWith("??"));
  const hasHead = head.code === 0;
  const stats = new Map();
  const diffs = !tracked ? [] : hasHead ? [["HEAD"]] : [["--cached"], []];
  for (const result of await Promise.all(diffs.map(args => git(["diff", ...args, "--numstat", "-z", "--no-renames"])))) {
    if (result.code !== 0) throw new Error(result.stderr);
    for (const stat of result.stdout.split("\0").map(numstat).filter(Boolean)) {
      const old = stats.get(stat.path);
      stats.set(stat.path, old ? { ...stat, add: old.add + stat.add, del: old.del + stat.del } : stat);
    }
  }
  const files = shown.map(entry => {
    const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
    const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
    const status = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
    return { add: 0, del: 0, ...stats.get(path), path, status, fresh: fresh || (!hasHead && status === "A") };
  });
  const uncounted = files.filter(file => file.fresh).slice(0, MAX_COUNTED);
  for (let i = 0; i < uncounted.length; i += READS) {
    await Promise.all(uncounted.slice(i, i + READS).map(async file => {
      const text = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
      if (text !== null && !text.includes("\0")) file.add = countLines(text);
    }));
  }
  return { files, hasHead, limited: entries.length > MAX_FILES };
}

/**
 * Which commits to list: on a base branch the unpushed ones, elsewhere those since the nearest
 * base branch, local or on origin, so that a branch cut from an unpushed main doesn't list main's commits.
 */
async function commitRange(git) {
  const out = async args => {
    const r = await git(args);
    return r.code === 0 ? r.stdout.trim() : "";
  };
  const [branch, originHead, sha] = await Promise.all([
    out(["symbolic-ref", "-q", "--short", "HEAD"]),
    out(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]),
    out(["rev-parse", "HEAD"]),
  ]);
  const head = originHead.replace("refs/remotes/origin/", "");
  const names = [...new Set([head, ...BASES].filter(Boolean))];
  const unpushed = async () => {
    const upstream = await out(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
      || (branch && await out(["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`]) ? `origin/${branch}` : "");
    return upstream
      ? { range: `${upstream}..HEAD`, title: "Unpushed commits", empty: "Nothing unpushed" }
      : { range: null, title: "Commits", empty: "No remote branch to compare with" };
  };
  if (names.includes(branch)) return unpushed();
  const patterns = names.flatMap(name => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]);
  const refs = (await out(["for-each-ref", "--format=%(refname)", ...patterns])).split("\n").filter(Boolean);
  // A base that merged this branch has HEAD off its first-parent line, and would list no commits.
  const candidates = await Promise.all(patterns.filter(p => refs.includes(p)).map(async ref => {
    const count = Number(await out(["rev-list", "--count", "--no-merges", `${ref}..HEAD`]) || Infinity);
    if (count) return { ref, count };
    const newer = await out(["log", "--first-parent", "--format=%P", `HEAD..${ref}`]);
    return { ref, count, merged: Boolean(newer) && newer.split("\n").pop().split(" ")[0] !== sha };
  }));
  const open = candidates.filter(c => !c.merged);
  let base = null;
  for (const candidate of open.length ? open : candidates) {
    if (!base || candidate.count < base.count) base = candidate;
  }
  if (!base) return unpushed();
  const name = base.ref.replace(/^refs\/(heads|remotes)\//, "");
  return { range: `${base.ref}..HEAD`, title: `Commits since ${name}`, empty: `No commits since ${name}` };
}

async function committed(git, hasHead) {
  if (!hasHead) return { commits: [], title: "Commits", empty: "No commits yet", more: false };
  try {
    const { range, title, empty } = await commitRange(git);
    if (!range) return { commits: [], title, empty, more: false };
    const log = await git(["log", "--no-merges", `-${MAX_COMMITS + 1}`, ...PLAIN, "--raw", "--numstat", "-z", "--format=%x01%h%x00%s%x00%ar", range, "--"]);
    if (log.code !== 0) throw new Error(log.stderr);
    const all = parseLog(log.stdout);
    return { commits: all.slice(0, MAX_COMMITS), title, empty, more: all.length > MAX_COMMITS };
  } catch (e) {
    console.log(`corral: changes: ${e}`);
    return { commits: [], title: "Commits", empty: "Couldn't list the commits", more: false };
  }
}

export class ChangesPanel {
  constructor(cx) {
    this.handle = cx.focus_handle();
    this.message = "";
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const had = Boolean(this.message.trim());
      this.message = this.input.value();
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.reset(null);
    if (checking()) return;
    this.refreshIfDue(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  reset(context) {
    this.context?.watch?.pending?.cancel();
    this.context = context;
    this.root = null; this.files = []; this.commits = []; this.log = null;
    this.open = null; this.shown = undefined; this.picked = false; this.closed = false;
    this.error = null; this.note = null; this.limited = false;
    this.setLines([]);
  }

  refreshIfDue(cx) {
    const key = keyOf();
    if (key !== this.context?.key) {
      this.reset({ key, ...location(), due: 0, dirty: false, stale: false });
      this.message = ""; this.input.set_value("");
      cx.notify();
    }
    const context = this.context;
    if (window()?.active === false && context.loaded) return;
    if (context.loading || this.busy) return;
    if (context.stale || Date.now() >= context.due || (context.dirty && Date.now() >= context.quiet)) this.refresh(cx);
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && keyOf() === context.key;
  }

  watch(root, context, cx) {
    if (context.on || context.watch) return;
    const watch = context.watch = {};
    cx.spawn(async () => {
      try {
        while (this.context === context) {
          watch.pending = watchFolder(root);
          if ((await watch.pending).length) context.dirty = true;
        }
      } catch { /* The timer still refreshes. */ }
    });
  }

  refresh(cx) {
    const context = this.context, { cwd, on } = context, started = Date.now();
    context.dirty = context.stale = false;
    if (!cwd) { context.due = started + 10_000; return; }
    context.loading = true;
    cx.spawn(async cx => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) { this.reset(context); this.error = "Not a git repository"; return; }
        const root = top.stdout.trim(), git = args => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const working = await workingFiles(git, root, on);
        const log = await committed(git, working.hasHead);
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.hasHead = working.hasHead; this.files = working.files; this.limited = working.limited;
        this.log = log; this.commits = log.commits; this.error = null;
        this.pickDefault();
        await this.load(context);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        const took = Date.now() - started;
        context.loading = false; context.loaded = true;
        context.due = Date.now() + Math.max(10_000, 5 * took);
        context.quiet = Date.now() + (took < 500 ? 0 : 5 * took);
        cx.notify();
      }
    });
  }

  // Uncommitted changes are listed as a commit with no sha.
  entries() {
    return [{ sha: null, subject: "Uncommitted", files: this.files }, ...this.commits];
  }

  find({ sha, path }) {
    return this.entries().find(c => c.sha === sha)?.files.find(f => f.path === path);
  }

  // Until you pick, the uncommitted changes show, or the newest commit when there are none.
  pickDefault() {
    const entries = this.entries();
    if (this.shown !== undefined && !entries.some(c => c.sha === this.shown)) this.picked = false;
    if (!this.picked) this.show(this.files.length ? null : this.commits.find(c => c.files.length)?.sha);
    if (this.open && !this.find(this.open)) { this.open = null; this.setLines([]); }
    const first = entries.find(c => c.sha === this.shown)?.files[0];
    if (!this.open && !this.closed && first) this.open = { sha: this.shown, path: first.path };
  }

  show(sha) {
    if (sha === this.shown) return;
    this.shown = sha; this.open = null; this.closed = false;
    this.setLines([]);
  }

  async load(context) {
    const open = this.open, file = open && this.find(open), root = this.root, on = this.on;
    if (!file) return;
    let lines;
    try {
      if (!open.sha && file.fresh) {
        const text = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
        if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
        else if (text.includes("\0")) lines = ["Binary file · no text diff"];
        else lines = [`@@ -0,0 +1,${countLines(text)} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      } else {
        const command = open.sha ? ["show", "--format=", ...PLAIN, open.sha] : ["diff", ...(this.hasHead ? ["HEAD"] : []), ...PLAIN];
        const r = await exec("git", [...READ, ...command, "--", file.path], { cwd: root, on });
        if (r.code !== 0) throw new Error(r.stderr);
        const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex(l => l.startsWith("@@"));
        lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
      }
    } catch { lines = ["Cannot preview this diff (too large or unreadable)"]; }
    if (this.current(context) && this.open === open) this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  pick(sha, path, cx) {
    const same = this.open?.sha === sha && this.open.path === path;
    this.open = same ? null : { sha, path };
    this.closed = !this.open;
    this.picked = true;
    this.setLines([]);
    this.loadAndDraw(cx);
  }

  select(sha, cx) {
    this.show(this.shown === sha ? undefined : sha);
    this.picked = true;
    this.pickDefault();
    this.loadAndDraw(cx);
  }

  loadAndDraw(cx) {
    const context = this.context;
    if (this.open) cx.spawn(async cx => { await this.load(context); cx.notify(); });
    cx.notify();
  }

  commit(cx) {
    const context = this.context;
    if (!this.message.trim() || !this.root || this.busy || context.key !== keyOf()) return;
    const root = this.root, on = this.on, message = this.message.trim();
    this.busy = true; this.note = null;
    cx.spawn(async cx => {
      try {
        for (const args of [["add", "-A"], ["commit", "-m", message]]) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (this.current(context)) this.note = `Commit failed: ${e}`; }
      finally { this.busy = false; context.stale = true; cx.notify(); }
    });
    cx.notify();
  }

  counts(t, { add, del }) {
    return [
      add > 0 && div().flex_none().text_size(11).text_color(t.ansi2).child(`+${add}`),
      del > 0 && div().flex_none().text_size(11).text_color(t.ansi1).child(`−${del}`),
    ].filter(Boolean);
  }

  emptyRow(t, text, indent = 8) {
    return div().h(28).flex_none().pl(indent).pr(8).flex().items_center().text_color(t.dim).truncate().child(text);
  }

  fileRow(t, file, sha) {
    const parts = file.path.split("/"), name = parts.pop();
    const selected = this.open?.sha === sha && this.open.path === file.path;
    return h_flex().id(`change-${sha ?? ""}:${file.path}`).h(28).flex_none().pl(24).pr(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(selected, e => e.bg(t.selected)).hover(s => s.bg(t.hover)).on_click((_e, cx) => this.pick(sha, file.path, cx))
      .child(div().w(14).text_size(11).text_color(file.status === "A" ? t.ansi2 : file.status === "D" || file.status === "U" ? t.ansi1 : t.blocked).child(file.status))
      .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
      .children(this.counts(t, file));
  }

  commitRow(t, { sha, subject, age, files }) {
    const shown = this.shown === sha;
    return h_flex().id(`commit-${sha ?? "uncommitted"}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(shown, e => e.bg(t.raised)).hover(s => s.bg(t.hover)).on_click((_e, cx) => this.select(sha, cx))
      .when(Boolean(sha), e => e.tooltip(`${sha} · ${age}`))
      .child(div().w(14).text_size(11).text_color(t.dim).child(shown ? "▾" : "▸"))
      .child(div().flex_1().min_w(0).truncate().when(!sha, e => e.italic()).child(subject || sha))
      .when(!sha, e => e.child(div().flex_none().text_size(11).text_color(t.dim).child(`${files.length} ${files.length === 1 ? "file" : "files"}`)))
      .children(this.counts(t, totals(files)));
  }

  list(t) {
    if (this.error || !this.log) return [this.emptyRow(t, this.error || (this.context?.cwd ? "Loading changes…" : "No folder"))];
    const { commits, empty, more } = this.log;
    return [
      ...this.entries().flatMap(commit => {
        const rows = [this.commitRow(t, commit)];
        if (this.shown !== commit.sha) return rows;
        rows.push(...commit.files.slice(0, MAX_FILES).map(file => this.fileRow(t, file, commit.sha)));
        if (!commit.files.length) rows.push(this.emptyRow(t, "No file changes", 24));
        if (commit.files.length > MAX_FILES || (!commit.sha && this.limited)) rows.push(this.emptyRow(t, "Showing the first 1,000 changed files", 24));
        return rows;
      }),
      !commits.length && this.emptyRow(t, empty),
      more && this.emptyRow(t, `Showing the newest ${MAX_COMMITS} commits`),
    ].filter(Boolean);
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10).when(kind === "+", e => e.bg(t.ansi2 + "18")).when(kind === "-", e => e.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  render(t = theme()) {
    const size = settings().font_size, rows = this.list(t);
    const enabled = Boolean(this.message.trim() && this.root && !this.busy);
    const bare = props()?.bare === true;
    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .gap(8).child((bare ? div().font_medium() : div().font_semibold()).child("Changes"))
        .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.log?.commits.length ? this.log.title : "")))
      // overflow_y_scrollbar() wraps the list, so its flex sizing never reaches the panel's layout.
      .child(div().flex_1().min_h(44).max_h(rows.length * 28 + 12).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).children(rows))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), i => String(i),
            range => this.rows.slice(range.start, range.end).map(row => this.diffRow(row, t, size))).size_full())))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(!this.open && (this.files.length > 0 || this.commits.length > 0), e => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes"))))
      .when(Boolean(this.note), e => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, e => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Committing…" : "Commit")));
  }
}
