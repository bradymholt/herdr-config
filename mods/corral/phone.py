"""The sessions started on this machine from the Claude app, through `claude remote-control`. They have no terminal.
Without arguments, prints [{id, name, cwd, status, url}]. `take <id>` ends one so it can be resumed in a terminal, unless it is busy.
Runs on other machines too, so it can't import anything of ours."""
import glob, json, os, signal, sys, time

HOME = os.path.expanduser("~/.claude")
STATUS = {"busy": "working", "waiting": "blocked"}
TAIL = 128 * 1024


def load(path):
    try:
        with open(path) as f:
            found = json.load(f)
            return found if isinstance(found, dict) else {}
    except (OSError, ValueError):
        return {}


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def name_of(id):
    """Its title, or else the first thing it was asked."""
    found = {}
    for path in glob.glob(f"{HOME}/projects/*/{id}.jsonl"):
        with open(path, "rb") as f:
            asked = next((line for line in f if b'"last-prompt"' in line), None)
            if asked:
                found["lastPrompt"] = json.loads(asked).get("lastPrompt")
            f.seek(max(0, os.path.getsize(path) - TAIL))
            for line in f:
                if b'-title"' in line:
                    try:
                        entry = json.loads(line)
                    except ValueError:
                        continue
                    for key in ("customTitle", "aiTitle"):
                        if entry.get(key):
                            found[key] = entry[key]
    name = found.get("customTitle") or found.get("aiTitle") or found.get("lastPrompt") or ""
    return " ".join(name.split())[:120]


def sessions():
    running = [s for s in map(load, glob.glob(f"{HOME}/sessions/*.json")) if s.get("sessionId") and alive(s["pid"])]
    in_terminal = {s["sessionId"] for s in running if s.get("entrypoint") == "cli"}
    # The server also keeps an empty session ready, which has no promptedAt.
    return [s for s in running if s.get("entrypoint") == "sdk-cli" and s.get("bridgeSessionId") and s.get("promptedAt")
            and s["sessionId"] not in in_terminal]


def take(id):
    for s in sessions():
        if s["sessionId"] != id:
            continue
        if s.get("status") != "idle":
            sys.exit("It is busy. Try again when it has finished")
        os.kill(s["pid"], signal.SIGTERM)
        for _ in range(100):
            if not alive(s["pid"]):
                return
            time.sleep(0.1)
        sys.exit("It didn't stop")


if sys.argv[1:2] == ["take"]:
    take(sys.argv[2])
else:
    print(json.dumps([{"id": s["sessionId"], "name": name_of(s["sessionId"]), "cwd": s["cwd"], "status": STATUS.get(s.get("status"), "idle"),
                       "url": f"https://claude.ai/code/{s['bridgeSessionId']}"} for s in sorted(sessions(), key=lambda s: -s["promptedAt"])]))
