import { div, image, svg } from "gpui-kit";

export const WORDS = { blocked: "Needs you", done: "Done", working: "Working" };

export const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

export function programIcon(program, t) {
  if (!program?.icon) return icon("terminal", 14).text_color(t.dim);
  return program.tint ? svg(program.icon).size(14).flex_none().text_color(t.muted) : image(program.icon).size(14).flex_none();
}

export function mark(status, t) {
  if (status === "working") return icon("spinner", 12).text_color(t.working).spin(900);
  return div().size(7).rounded(4).flex_none().bg(t[status]);
}
