import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { appHome, closeOverlay, exec, hc, home, notify, panes, props, readTextFile, run, spaces } from "herdr";
import { folderOf, isDefault, tilde } from "./data.js";
import { icon } from "./parts.js";
import { stoppedTabOf } from "./stop.js";

const ROW = 52, LIST = 416;

function ago(time) {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 60) return minutes < 1 ? "now" : `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

/** The tab that has a conversation open, if any. */
async function openTabOf(id) {
  const stopped = stoppedTabOf(id);
  if (stopped) return stopped;
  const found = await Promise.all(panes().filter(p => p.program?.key === "claude" && !p.terminal.includes("/")).map(async pane => {
    try {
      const { pid } = JSON.parse((await hc(["get", pane.terminal, "--json"])).stdout).foreground;
      return JSON.parse(await readTextFile(`${home()}/.claude/sessions/${pid}.json`)).sessionId === id ? pane.tab : null;
    } catch { return null; }
  }));
  return found.find(Boolean) ?? null;
}

async function open({ id, cwd, exists }) {
  const tab = await openTabOf(id);
  if (tab) return run("tab.select", { id: tab });
  const main = cwd.split("/.claude/worktrees/")[0];
  const folder = exists ? cwd : main;
  if ((await exec("test", ["-d", folder])).code !== 0)
    return notify({ title: "Couldn't open that conversation", body: `Its folder is gone: ${tilde(folder)}`, level: "error" });
  const local = spaces().filter(s => !s.machine);
  const space = local.find(s => !isDefault(s) && folderOf(s) === main) ?? local.find(isDefault);
  const argv = ["claude", "--resume", id];
  if (space) run("tab.new", { space: space.id, folder, argv });
  else run("space.new", { folder, machine: "", argv });
}

/** Search over past Claude conversations. */
export class FindDialog {
  constructor(cx, query = "") {
    this.at = 0;
    this.scroll = 0;
    this.results = null;
    this.input = InputState.new({ value: query, placeholder: "Search past conversations…" });
    this.input.on("change", (_e, cx) => this.search(cx, 180));
    this.input.on("submit", () => this.go(this.results?.[this.at]));
    this.input.focus();
    this.search(cx, 0);
  }

  search(cx, wait) {
    const turn = this.turn = (this.turn ?? 0) + 1;
    const query = this.input.value().trim();
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      await cx.sleep(wait);
      if (turn !== this.turn) return;
      const r = await exec("python3", [`${appHome()}/mods/nested-sessions/find.py`, ...(query ? [query] : [])]).catch(e => ({ code: 1, stderr: String(e) }));
      if (turn !== this.turn) return;
      this.busy = false;
      this.error = r.code === 0 ? null : r.stderr.trim().split("\n").pop();
      this.results = r.code === 0 ? JSON.parse(r.stdout) : [];
      this.at = this.scroll = 0;
      cx.notify();
    });
  }

  go(result) {
    if (!result) return;
    closeOverlay(props().overlay);
    open(result).catch(e => notify({ title: "Couldn't open that conversation", body: String(e.message ?? e), level: "error" }));
  }

  move(by) {
    const count = this.results?.length ?? 0;
    if (!count) return;
    this.at = (this.at + by + count) % count;
    this.scroll = Math.max(this.at * ROW + ROW - LIST, Math.min(this.scroll, this.at * ROW));
  }

  render(t) {
    const results = this.results ?? [];
    const note = this.error ?? (results.length ? null : this.busy ? "Searching…" : "Nothing found");
    return v_flex().id("find").w_full().h(LIST + 62).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "down" || e.key === "up") this.move(e.key === "down" ? 1 : -1);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(46).px(16).gap(10).flex_none().items_center().border_b(1).border_color(t.border)
        .child(icon("search", 15).text_color(t.dim)).child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(t.foreground))
        .when(this.busy, el => el.child(icon("spinner", 13).text_color(t.dim).spin(900))))
      .child(div().relative().h(LIST).my(7).overflow_hidden()
        .on_scroll_wheel((e, cx) => {
          this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, results.length * ROW - LIST));
          cx.notify();
        })
        .when(Boolean(note), el => el.child(div().px(16).py(10).text_color(t.dim).child(note)))
        .children(results.map((result, i) => ({ result, i, top: i * ROW - this.scroll })).filter(({ top }) => top > -ROW && top < LIST)
          .map(({ result, i, top }) => v_flex().id(`found-${result.id}`).absolute().left(8).right(8).top(top).h(ROW).px(10).gap(2).justify_center().rounded(7).cursor_pointer()
            .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click(() => this.go(result))
            .child(h_flex().gap(10).items_center().child(div().flex_1().min_w(0).truncate().child(result.title))
              .child(div().flex_none().max_w(220).truncate().text_size(11.5).text_color(t.dim).child(`${tilde(result.cwd).split("/").pop()} · ${ago(result.at)}`)))
            .child(h_flex().min_w(0).overflow_hidden().text_size(12).text_color(t.dim).child(div().flex_none().child(result.snippet[0].replace(/ /g, "\u00a0")))
              .child(div().flex_none().text_color(t.accent).child(result.snippet[1].replace(/ /g, "\u00a0"))).child(div().flex_1().min_w(0).truncate().child(result.snippet[2].replace(/^ /, "\u00a0"))))))) ;
  }
}
