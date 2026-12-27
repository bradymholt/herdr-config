"""Finds the sessions forked in the background with Claude Code's /fork.
Reads {tab: pid of its Claude} as its argument. Prints {tab: [fork, oldest first, each followed by its own forks]}."""
import glob, json, os, sys

HOME = os.path.expanduser("~/.claude")


def load(path):
    try:
        with open(path) as f:
            found = json.load(f)
            return found if isinstance(found, dict) else {}
    except (OSError, ValueError):
        return {}


def main():
    pids = json.loads(sys.argv[1])
    running = {job["jobId"]: job for job in map(load, glob.glob(f"{HOME}/sessions/*.json")) if job.get("jobId")}
    children = {}
    for path in glob.glob(f"{HOME}/jobs/*/state.json"):
        job, short = load(path), os.path.basename(os.path.dirname(path))
        if not job.get("forkParentSessionId") or not job.get("sessionId"):
            continue
        state = job.get("state")
        if running.get(short, {}).get("status") == "busy":
            state = "working"
        elif state == "working" and short not in running:
            state = "stopped"
        name = job.get("name") or job.get("intent") or "Fork"
        children.setdefault(job["forkParentSessionId"], []).append(
            {"short": short, "id": job["sessionId"], "name": name.split("⑂")[-1].strip() or name, "status": state, "cwd": job.get("cwd"), "at": job.get("createdAt") or ""})

    def under(id, seen):
        for fork in sorted(children.get(id, []), key=lambda f: f["at"]):
            if fork["id"] not in seen:
                yield fork
                yield from under(fork["id"], seen | {fork["id"]})

    found = {}
    for tab, pid in pids.items():
        id = load(f"{HOME}/sessions/{pid}.json").get("sessionId")
        forks = list(under(id, {id})) if id else []
        if forks:
            found[tab] = forks
    print(json.dumps(found))


if __name__ == "__main__":
    main()
