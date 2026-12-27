import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { closeOverlay, exec, props } from "herdr";
import { openSpace } from "./data.js";
import { icon } from "./parts.js";

const ROW = 32, LIST = 320;

// Prints the folder's full path, then its subfolders, those with a checkout marked "+".
const SCRIPT = `case $1 in "~"|"~/"*) dir="$HOME\${1#?}";; *) dir=$1;; esac
cd "$dir" 2>/dev/null || exit 3
pwd
for f in */ .*/; do
  case $f in ./|../) continue;; esac
  [ -d "$f" ] || continue
  if [ -e "$f/.git" ]; then echo "+\${f%/}"; else echo "-\${f%/}"; fi
done`;

/** Picks a folder on another machine, which the system's folder picker can't show, and adds a space for it. */
export class AddSpaceDialog {
  constructor(cx) {
    this.machine = props().machine;
    this.at = 0;
    this.scroll = 0;
    this.input = InputState.new({ value: "~/", placeholder: "Folder" });
    this.input.on("change", (_e, cx) => this.look(cx, 150));
    this.input.on("submit", (_e, cx) => this.pick(this.rows()[this.at], cx));
    this.input.focus();
    this.look(cx, 0);
  }

  /** The folder being listed and the start of a name typed after it. */
  typed() {
    const text = this.input.value().trim();
    const cut = text.lastIndexOf("/") + 1;
    return cut ? { dir: text.slice(0, cut), start: text.slice(cut) } : { dir: "~/", start: text === "~" ? "" : text };
  }

  look(cx, wait) {
    this.at = this.scroll = 0;
    cx.notify();
    const { dir } = this.typed();
    if (this.listed?.dir === dir) return;
    const turn = this.turn = (this.turn ?? 0) + 1;
    cx.spawn(async cx => {
      await cx.sleep(wait);
      if (turn !== this.turn) return;
      const r = await exec("sh", ["-c", SCRIPT, "sh", dir], { on: this.machine }).catch(e => ({ code: 1, stdout: "", stderr: String(e.message ?? e) }));
      if (turn !== this.turn) return;
      const [path, ...names] = r.stdout.trimEnd().split("\n");
      this.listed = r.code === 0
        ? { dir, path, folders: names.map(line => ({ name: line.slice(1), repo: line[0] === "+" })).sort((a, b) => a.name.localeCompare(b.name)) }
        : { dir, folders: [], error: r.code === 3 ? "No such folder" : r.stderr.trim() || `Couldn't reach ${this.machine}` };
      cx.notify();
    });
  }

  rows() {
    const { dir, start } = this.typed();
    if (this.listed?.dir !== dir || this.listed.error) return [];
    const { path, folders } = this.listed;
    const under = name => `${path === "/" ? "" : path}/${name}`;
    const exact = start && folders.find(f => f.name === start);
    const add = !start ? path : exact ? under(start) : null;
    return [...(add ? [{ add }] : []), ...folders
      .filter(f => f !== exact && (start ? f.name.toLowerCase().startsWith(start.toLowerCase()) : !f.name.startsWith(".")))
      .map(f => ({ ...f, into: `${dir}${f.name}/` }))];
  }

  pick(row, cx) {
    if (!row) return;
    if (row.into) {
      this.input.set_value(row.into);
      this.input.focus();
      return this.look(cx, 0);
    }
    closeOverlay(props().overlay);
    openSpace(row.add, this.machine);
  }

  render(t) {
    const rows = this.rows();
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    const listing = this.listed?.dir !== this.typed().dir;
    const note = listing ? "Looking…" : this.listed.error ?? (rows.length ? null : "No matching folders");
    return v_flex().id("add-space").w_full().h(LIST + 88).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if ((e.key === "down" || e.key === "up") && rows.length) {
          this.at = (this.at + (e.key === "down" ? 1 : -1) + rows.length) % rows.length;
          this.scroll = Math.max(this.at * ROW + ROW - LIST, Math.min(this.scroll, this.at * ROW));
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(32).pt(8).px(16).flex_none().items_center().text_size(12).text_color(t.dim).child(`Add a space on ${this.machine}`))
      .child(h_flex().h(42).px(16).gap(10).flex_none().items_center().border_b(1).border_color(t.border)
        .child(icon("folder", 15).text_color(t.dim)).child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(t.foreground)))
      .child(div().relative().h(LIST).my(7).overflow_hidden()
        .on_scroll_wheel((e, cx) => {
          this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, rows.length * ROW - LIST));
          cx.notify();
        })
        .when(Boolean(note), el => el.child(div().px(16).py(8).text_color(t.dim).child(note)))
        .children(rows.map((row, i) => ({ row, i, top: i * ROW - this.scroll })).filter(({ top }) => top > -ROW && top < LIST)
          .map(({ row, i, top }) => h_flex().id(`folder-${row.into ?? "add"}`).absolute().left(8).right(8).top(top).h(ROW).px(10).gap(9).items_center().rounded(7).cursor_pointer()
            .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click((_e, cx) => this.pick(row, cx))
            .child(icon(row.add ? "plus" : row.repo ? "branch" : "folder", 14).text_color(t.dim))
            .child(div().flex_1().min_w(0).truncate().child(row.add ? `Add ${row.add}` : row.name))
            .when(!row.add, el => el.child(icon("chevron-right", 12).text_color(t.dim))))));
  }
}
