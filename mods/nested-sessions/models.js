import { exec } from "herdr";

const named = ids => ids.map(id => ({ id, name: id[0].toUpperCase() + id.slice(1).replace("-", " ") }));

// Each takes its choice as `--model`. Claude's and Gemini's names stand for the newest of their kind.
const MODELS = {
  claude: async () => named(["fable", "opus", "sonnet", "haiku"]),
  gemini: async () => named(["auto", "pro", "flash", "flash-lite"]),
  codex: async on => {
    const r = await exec("sh", ["-c", 'cat "${CODEX_HOME:-$HOME/.codex}/models_cache.json"'], { on });
    return JSON.parse(r.stdout).models.filter(m => m.visibility === "list").map(m => ({ id: m.slug, name: m.display_name }));
  },
  agy: async on => {
    const r = await exec("agy", ["models"], { on, timeout: 15_000 });
    return r.stdout.split("\n").map(line => line.split("\t")).filter(parts => parts.length === 2).map(([id, name]) => ({ id, name: name.trim() }));
  },
};

const program = agent => agent.run[0].split("/").pop();
export const hasModels = agent => program(agent) in MODELS;
export const modelsOf = (agent, on) => MODELS[program(agent)](on).catch(() => []);
