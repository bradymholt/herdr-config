import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, closeOverlay, exec, hc, notify, openOverlay, panes, props, setShared, shared, spaces } from "herdr";
import { conversationOf } from "./conversations.js";
import { isPage, leadOf, sessionName } from "./data.js";
import { describe } from "./page.js";
import { listWorktrees, worktreeOf } from "./worktrees.js";

// Pull requests by session: { [tab id]: { at, linked, prs } }. `at`: when they were asked for. `linked`: it has its own worktree.
const PRS = "corral.prs";
const HEAD = 40, ROW = 46, MOST = 414;

// What a pull request can be, the one that needs the person most first: [color, words, mark].
const STATES = {
  failing: ["ansi1", "Checks failing", "✗"],
  changes: ["ansi3", "Changes requested", "!"],
  running: ["working", "Checks running", "…"],
  open: ["ansi2", "Open", ""],
  draft: ["muted", "Draft", ""],
  merged: ["ansi5", "Merged", ""],
  closed: ["dim", "Closed", ""],
};
const ORDER = Object.keys(STATES);

const isLive = pr => pr.state === "OPEN";
const isRunning = pr => ["PENDING", "EXPECTED"].includes(pr.checks);

function stateOf(pr) {
  if (!isLive(pr)) return pr.state.toLowerCase();
  if (["FAILURE", "ERROR"].includes(pr.checks)) return "failing";
  if (pr.review === "CHANGES_REQUESTED") return "changes";
  return isRunning(pr) ? "running" : pr.draft ? "draft" : "open";
}

function words(pr) {
  const state = stateOf(pr), said = STATES[state][1];
  if (state === "draft" || state === "open") return [said, pr.review === "APPROVED" && "approved", pr.checks === "SUCCESS" && "checks passed"].filter(Boolean).join(", ");
  return pr.draft && isLive(pr) ? `Draft, ${said.toLowerCase()}` : said;
}

export const prsOf = tab => shared(PRS)?.[tab.id]?.prs ?? [];

/** Whether all the pull requests a session made are done with, one of them merged. */
const finished = prs => {
  const own = prs.filter(pr => pr.own);
  return own.some(pr => pr.state === "MERGED") && !own.some(isLive);
};
export const isFinished = tab => finished(prsOf(tab));
export const hasOwnTree = tab => Boolean(shared(PRS)?.[tab.id]?.linked);

let looking = false;

/** Asks GitHub about the pull requests of this computer's sessions, and offers to settle those whose last one was merged. */
export async function lookUpPrs() {
  if (looking) return;
  looking = true;
  try {
    const at = Date.now(), all = panes(), lists = new Map();
    const treesAt = folder => {
      if (!lists.has(folder)) lists.set(folder, listWorktrees(folder, null).catch(() => null));
      return lists.get(folder);
    };
    const open = spaces().filter(s => !s.machine).flatMap(s => s.tabs)
      .filter(tab => !tab.settled && !isPage(tab) && leadOf(tab, all)?.program?.agent);
    const described = await describe(open.map(tab => ({ tab })));
    const sessions = await Promise.all(described.map(async session => {
      const { terminal, program } = leadOf(open.find(tab => tab.id === session.tab), all);
      const trees = session.cwd ? await treesAt(session.cwd) : null;
      const own = trees && worktreeOf(session, trees), tree = own ?? trees?.[0];
      let conversation = "";
      if (program.key === "claude") try {
        conversation = await conversationOf("claude", JSON.parse((await hc(["get", terminal, "--json"])).stdout).foreground, null);
      } catch { /* It ended meanwhile. */ }
      return { id: session.tab, conversation, folder: tree?.path, branch: tree?.branch, linked: Boolean(own) };
    }));
    const r = await exec("python3", [`${appHome()}/mods/corral/prs.py`, JSON.stringify(sessions)], { timeout: 60_000 });
    if (r.code !== 0) return console.log(`corral: pull requests: ${r.stderr.trim().split("\n").pop()}`);
    const found = JSON.parse(r.stdout), before = shared(PRS) ?? {};
    setShared(PRS, Object.fromEntries(sessions.map(({ id, linked }) => [id, { at, linked, prs: found[id] ?? [] }])));
    for (const { id, linked } of sessions) {
      const had = before[id]?.prs ?? [], prs = found[id] ?? [];
      const tab = spaces().flatMap(s => s.tabs).find(tab => tab.id === id);
      if (!tab || tab.settled || !finished(prs) || !had.some(pr => pr.own && isLive(pr))) continue;
      const own = prs.filter(pr => pr.own);
      notify({ title: `${sessionName(tab, leadOf(tab, panes()))}: ${own.length === 1 ? `#${own[0].number} was merged` : "all pull requests are done"}`,
        body: linked ? "Click to settle it and remove its worktree" : "Click to settle it", level: "success", timeout: 60_000, action: { name: `corral.finish-${id}` } });
    }
  } finally { looking = false; }
}

/** What a session's snooze can wait for: [label, wait]. */
export function prWaits(tab) {
  const live = prsOf(tab).filter(isLive);
  return [...(live.some(isRunning) ? [["Until checks finish", { for: "checks" }]] : []),
    ...(live.length ? [["Until a review arrives", { for: "review", reviewed: lastReview(live) }]] : [])];
}

const lastReview = prs => prs.map(pr => pr.reviewed ?? "").sort().pop() ?? "";

/** Why a snooze that waits for a pull request is over, or null while it isn't. */
export function waitOver(wait, id) {
  const { at, prs } = shared(PRS)?.[id] ?? {};
  // What was known when the snooze began can't end it.
  if (!at || at <= wait.since) return null;
  const live = prs.filter(isLive);
  if (!live.length) return "It has no open pull requests left.";
  if (wait.for === "review") return lastReview(live) > wait.reviewed ? "A review arrived." : null;
  if (live.some(isRunning)) return null;
  return live.some(pr => stateOf(pr) === "failing") ? "Its checks failed." : "Its checks finished.";
}

const paint = (t, pr) => t[STATES[stateOf(pr)][0]];

function openPrs(id) {
  const count = prsOf({ id }).length;
  openOverlay({ mod: "corral", kind: "popup", width: 380, height: HEAD + Math.min(count * ROW, MOST) + 8, props: { part: "prs", tab: id } });
}

/** A session's pull requests in short: those still open, or all of them when none is. */
export function prBadge(t, tab, row) {
  const prs = prsOf(tab);
  if (!prs.length) return null;
  const live = prs.filter(isLive), counted = live.length ? live : prs;
  const worst = [...counted].sort((a, b) => ORDER.indexOf(stateOf(a)) - ORDER.indexOf(stateOf(b)))[0];
  const mark = STATES[stateOf(worst)][2];
  return h_flex().id(`pr-${row}`).h(18).px(4).gap(4).flex_none().items_center().rounded(4).text_size(11.5).text_color(paint(t, worst))
    .hover(s => s.bg(t.selected)).cursor_pointer().tooltip(counted.length === 1 ? `${worst.title}\n${words(worst)}` : words(worst))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); if (prs.length === 1) cx.open_url(prs[0].url); else openPrs(tab.id); })
    .child(svg("mods/corral/pr.svg").size(11).flex_none())
    .child([counted.length === 1 ? `#${worst.number}` : `${counted.length} PRs`, mark].filter(Boolean).join(" "));
}

/** Every pull request of a session. */
export class PrsCard {
  constructor(cx) {
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  render(t) {
    const prs = prsOf({ id: props().tab });
    return v_flex().track_focus(this.focus).w_full().max_h(HEAD + MOST + 8).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(h_flex().h(HEAD).px(14).flex_none().items_center().text_size(12.5).font_semibold().child("Pull requests"))
      .child(v_flex().id("prs-list").min_h(0).px(6).pb(8).overflow_y_scrollbar().mode("hover").children(prs.map(pr =>
        v_flex().id(`pr-${pr.url}`).h(ROW).px(8).gap(2).flex_none().justify_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { cx.open_url(pr.url); closeOverlay(props().overlay); })
          .child(div().w_full().truncate().child(pr.title))
          .child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim)
            .child(svg("mods/corral/pr.svg").size(11).flex_none().text_color(paint(t, pr)))
            .child(div().flex_none().text_color(paint(t, pr)).child(words(pr)))
            .child(div().min_w(0).truncate().child(`${pr.url.split("/")[4]} #${pr.number}`))))));
  }
}
