import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, exec, machines, notify, readTextFile, run, setShared, shared, spaces } from "herdr";
import { resumeArgv } from "./conversations.js";
import { folderOf } from "./data.js";
import { icon, mark, WORDS } from "./parts.js";

// Sessions started from the Claude app, by the space they are listed in: { [space id]: [{ id, name, cwd, status, url }] }.
const PHONE = "corral.phone";

export const phoneSessionsOf = space => shared(PHONE)?.[space.id] ?? [];

async function script(args, on) {
  const r = await exec("python3", ["-c", await readTextFile(`${appHome()}/mods/corral/phone.py`), ...args], { on, timeout: 20_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop());
  return r.stdout;
}

const holds = (folder, path) => path === folder || path.startsWith(`${folder}/`);

let looking = false;

export async function lookUpPhone() {
  if (looking) return;
  looking = true;
  try {
    const found = {};
    const near = [null, ...machines().filter(m => m.name && m.layout === "ready").map(m => m.name)];
    await Promise.all(near.map(async machine => {
      const its = spaces().filter(s => (s.machine ?? null) === machine && folderOf(s));
      if (!its.length) return;
      for (const session of JSON.parse(await script([], machine ?? undefined))) {
        const space = its.filter(s => holds(folderOf(s), session.cwd)).sort((a, b) => folderOf(b).length - folderOf(a).length)[0];
        if (space) (found[space.id] ??= []).push(session);
      }
    }));
    if (JSON.stringify(found) !== JSON.stringify(shared(PHONE) ?? {})) setShared(PHONE, found);
  } finally { looking = false; }
}

/** Moves a session into a tab. Its copy on the phone ends first, since two can't see each other's work. */
async function takeOver({ id, name, cwd }, space) {
  await script(["take", id], space.machine ?? undefined);
  setShared(PHONE, { ...shared(PHONE), [space.id]: phoneSessionsOf(space).filter(s => s.id !== id) });
  run("tab.new", { space: space.id, folder: cwd, argv: [...resumeArgv("claude", id), ...(name ? [`--name=${name}`] : [])] });
}

export function phoneRow(t, space, session, { hovered, onHover }) {
  const { id, status, url } = session, name = session.name || "New session";
  const busy = status !== "idle";
  return h_flex().id(`phone-${id}`).h(28).pl(8).pr(4).mb(1).gap(7).flex_none().items_center().rounded(7).cursor_pointer()
    .text_color(t.foreground).hover(s => s.bg(t.hover)).on_hover(onHover)
    .tooltip(busy ? "Started from the Claude app. Opens on claude.ai while it is busy" : "Started from the Claude app. Click to continue it here")
    .on_click((_e, cx) => {
      if (busy) return cx.open_url(url);
      takeOver(session, space).catch(e => notify({ title: `Couldn't open ${name}`, body: String(e.message ?? e), level: "error" }));
    })
    .child(div().flex_1().min_w(0).truncate().child(name))
    .when(busy, el => el.child(mark(status, t)).child(div().flex_none().text_size(11.5).text_color(t[status]).child(WORDS[status])))
    .when(hovered && !busy, el => el.child(h_flex().id(`phone-web-${id}`).size(22).flex_none().items_center().justify_center().rounded(5)
      .text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).tooltip("Open on claude.ai")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(url); })
      .child(icon("monitor", 14))))
    .child(h_flex().size(22).flex_none().items_center().justify_center().text_color(t.dim).child(svg("mods/corral/phone.svg").size(14).flex_none()));
}
