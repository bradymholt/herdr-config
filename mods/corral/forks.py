"""Finds the sessions forked in the background with Claude Code's /fork.
Reads {tab: pid of its Claude, or the conversation it had} as its argument. Prints {tab: [fork, oldest first, each followed by its own forks]}."""
import glob, json, os, sys
from itertools import islice

HOME = os.path.expanduser("~/.claude")


def load(path):
    try:
        with open(path) as f:
            found = json.load(f)
            return found if isinstance(found, dict) else {}
    except (OSError, ValueError):
        return {}


def original(id):
    """The conversation this one was branched from. A branch says so in the first messages it copied."""
    for path in glob.glob(f"{HOME}/projects/*/{id}.jsonl"):
        with open(path, "rb") as f:
            for line in islice(f, 50):
                if b'"forkedFrom"' in line:
                    try:
                        source = json.loads(line).get("forkedFrom")
                    except ValueError:
                        continue
                    if source:
                        return source.get("sessionId")
    return None


def main():
    tabs = json.loads(sys.argv[1])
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

    now = {tab: at if "-" in str(at) else load(f"{HOME}/sessions/{at}.json").get("sessionId") for tab, at in tabs.items()}
    found, taken = {}, set(now.values())
    for tab, id in now.items():
        forks = []
        while id and children:
            forks += under(id, {id})
            id = original(id)
            # Its forks go to the session that has it open, or to the first branch of it.
            if id in taken:
                break
            taken.add(id)
        if forks:
            found[tab] = forks
    print(json.dumps(found))


if __name__ == "__main__":
    main()
