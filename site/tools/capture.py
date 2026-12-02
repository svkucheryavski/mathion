"""Take the website's pictures from a made-up Mathion site.

Rebuilds the `mathion_site` database from scratch, seeds it, starts the backend
and Vite on 127.0.0.1, signs in once per person and saves every picture listed in
site/shots.json to site/img/. Needs agent-browser, Node, the backend .venv and
a native PostgreSQL on 127.0.0.1.

    python3 -I site/tools/capture.py --apps <folder with asta-b101.js, …> [--only <file> …]
"""

import argparse
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "site"
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
PY = BACKEND / ".venv" / "bin" / "python"
DB_NAME = "mathion_site"
DB_URL = f"postgresql+psycopg://mathion:mathion@127.0.0.1:5432/{DB_NAME}"
APP = "http://localhost:5173"
PORTS = (8000, 5173)
SESSION = "mathion-site-capture"
# Words YouTube shows when it covers the player.
OVERLAY_WORDS = ("Before you continue", "Sign in to confirm", "not a bot")
PLAYER_WORD = "YouTube Video Player"  # in the frame's snapshot once the player loads

# Prints the ids the shot addresses need; the panel token stays in this pipe.
IDS_SCRIPT = """
import json
from sqlalchemy import select
from mathion.database import SessionLocal
from mathion.models import Block, Course, CourseVersion, Item, Run, Sequence
from mathion.superuser import service
db = SessionLocal()
course = db.scalar(select(Course).where(Course.slug == "applied-statistics"))
ids = {}
for v in course.versions:
    ids["version" if v.state == "published" else "old_version"] = v.id
pub = ids["version"]
ids["run"] = db.scalar(select(Run.id).where(Run.version_id == pub))
for b in db.scalars(select(Block).where(Block.version_id == pub)):
    ids["block:" + b.slug] = b.id
    for s in b.sequences:
        ids["seq:" + b.slug + "/" + s.slug] = s.id
        for i in s.items:
            ids["item:" + b.slug + "/" + s.slug + "/" + i.slug] = i.id
ids["panel"] = service.mint(db)
print(json.dumps(ids))
"""

# Reopens Set up at the Site step, as on a new install; capture takes these shots last.
WIZARD_SCRIPT = """
from mathion.database import SessionLocal
from mathion.models_auth import SiteSettings, SiteSetup
db = SessionLocal()
row = db.get(SiteSettings, 1)
row.site_name_kept = False
row.sign_in_kept = False
db.merge(SiteSetup(id=1, wizard_on=True, step=2, passed_mask=0))
db.commit()
"""


HIDDEN: list[str] = []  # never printed: the panel token, a PIN


def fail(msg: str) -> None:
    for secret in HIDDEN:
        msg = msg.replace(secret, "<hidden>")
    sys.exit(f"capture: {msg}")


def port_busy(port: int) -> bool:
    for host in ("127.0.0.1", "::1"):
        try:
            with socket.create_connection((host, port), timeout=0.5):
                return True
        except OSError:
            pass
    return False


def run(cmd: list[str], env: dict | None = None, cwd: Path | None = None, quiet: bool = False) -> str:
    out = subprocess.run(cmd, env=env, cwd=cwd, capture_output=True, text=True)
    if out.returncode != 0:
        detail = "" if quiet else (out.stderr or out.stdout).strip()[-800:]
        fail(f"{cmd[0]} failed ({out.returncode}). {detail}")
    return out.stdout


def browser(*args: str, check: bool = True) -> str:
    out = subprocess.run(["agent-browser", "--session", SESSION, *args], capture_output=True, text=True)
    if check and out.returncode != 0:
        fail(f"agent-browser {args[0]} failed: {(out.stderr or out.stdout).strip()[-400:]}")
    return out.stdout


def site_env(work: Path) -> dict:
    env = dict(os.environ)
    # Debug logs PINs and sends no mail.
    env.update(MATHION_DATABASE_URL=DB_URL, MATHION_ASSET_PATH=str(work / "assets"), MATHION_DEBUG="true",
               MATHION_EMAIL_MODE="smtp", MATHION_BASE_URL="https://learn.example.org",
               PYTHONPATH=str(BACKEND))
    for key in ("MATHION_SECRET_KEY", "MATHION_EMAIL_OUTBOX"):  # one key for seed and app; no outbox
        env.pop(key, None)
    return env


def rebuild(work: Path, apps: Path, env: dict) -> dict:
    """A fresh database each run, so ids and version numbers start at 1."""
    assets = work / "assets"
    if assets.exists():
        if not (assets / ".mathion-site").is_file():
            fail(f"{assets} is not a site asset folder (no .mathion-site); refusing to clear it.")
        shutil.rmtree(assets)
    run(["dropdb", "-h", "127.0.0.1", "-p", "5432", "--if-exists", DB_NAME])
    run(["createdb", "-h", "127.0.0.1", "-p", "5432", "-O", "mathion", DB_NAME])
    run([str(BACKEND / ".venv" / "bin" / "alembic"), "upgrade", "head"], env=env, cwd=BACKEND)
    run([str(PY), "scripts/seed_site_demo.py", "--apps", str(apps)], env=env, cwd=BACKEND)
    return json.loads(run([str(PY), "-c", IDS_SCRIPT], env=env, cwd=BACKEND, quiet=True))


def wait_for(url: str, seconds: int = 60) -> None:
    import urllib.request
    end = time.time() + seconds
    while time.time() < end:
        try:
            urllib.request.urlopen(url, timeout=2)
            return
        except Exception as e:
            if getattr(e, "code", None):  # any HTTP answer means it is up
                return
            time.sleep(0.5)
    fail(f"{url} did not start; see the logs in the work folder.")


def start_servers(work: Path, env: dict, procs: list[subprocess.Popen]) -> None:
    """Adds each server to procs as it starts, so the caller can stop a partial start."""
    with open(work / "backend.log", "w") as log:
        procs.append(subprocess.Popen(
            [str(BACKEND / ".venv" / "bin" / "uvicorn"), "mathion.main:app", "--host", "127.0.0.1", "--port", "8000"],
            cwd=BACKEND, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True))
    with open(work / "frontend.log", "w") as log:
        procs.append(subprocess.Popen(
            ["npm", "run", "dev", "--", "--host", "127.0.0.1", "--port", "5173", "--strictPort"],
            cwd=FRONTEND, env=dict(os.environ), stdout=log, stderr=subprocess.STDOUT, start_new_session=True))
    wait_for("http://127.0.0.1:8000/api/auth/me")
    wait_for("http://127.0.0.1:5173/")


def stop_servers(procs: list[subprocess.Popen]) -> None:
    for p in procs:
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    for p in procs:
        try:
            p.wait(timeout=10)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


def fill_path(path: str, ids: dict) -> str:
    def one(m: re.Match) -> str:
        key = m.group(1)
        if key not in ids:
            fail(f"unknown address part {{{key}}}")
        return str(ids[key])
    return re.sub(r"\{([^}]+)\}", one, path)


def sign_in(email: str, work: Path) -> None:
    browser("cookies", "clear")
    browser("open", APP + "/login")
    browser("wait", "--load", "networkidle")
    browser("find", "role", "textbox", "fill", email)
    pattern = rf"PIN for {re.escape(email)}: (\d+)"
    before = len(re.findall(pattern, (work / "backend.log").read_text()))
    browser("find", "role", "button", "click", "--name", "Send PIN")
    pin = None
    for _ in range(40):  # only a PIN sent after this click counts
        found = re.findall(pattern, (work / "backend.log").read_text())
        if len(found) > before:
            pin = found[-1]
            break
        time.sleep(0.25)
    if pin is None:
        fail(f"no PIN for {email} in the backend log")
    HIDDEN.append(pin)
    try:
        browser("find", "role", "textbox", "fill", pin)
        browser("find", "role", "button", "click", "--name", "Sign in")
    finally:
        HIDDEN.remove(pin)
    for _ in range(40):  # the app redirects after signing in; wait it out
        if "/login" not in browser("get", "url"):
            break
        time.sleep(0.25)
    else:
        fail(f"signing in as {email} did not leave the sign-in page")
    browser("wait", "--load", "networkidle")
    time.sleep(1)


def settle() -> None:
    browser("wait", "--load", "networkidle")
    browser("eval", "document.fonts.ready.then(() => true)")
    browser("eval", "document.activeElement && document.activeElement.blur && document.activeElement.blur(), true")
    time.sleep(1.2)


def do_clicks(clicks: list[str]) -> None:
    for c in clicks:
        role, _, name = c.partition(":")
        browser("find", "role", role, "click", "--name", name)
        settle()


def covered() -> bool:
    """True unless the player shows; a plain snapshot skips its cross-origin frame."""
    ref = re.search(r"- Iframe [^\n]*\[ref=(e\d+)\]", browser("snapshot"))
    if ref is None:
        fail("no video player on the page")
    browser("frame", "@" + ref.group(1))
    try:
        text = browser("snapshot", check=False)
    finally:
        browser("frame", "main")
    return PLAYER_WORD not in text or any(w in text for w in OVERLAY_WORDS)


def shoot(shot: dict, ids: dict, out: Path, work: Path) -> None:
    browser("set", "viewport", str(shot["width"]), str(shot["height"]), "2")
    browser("open", APP + fill_path(shot["path"], ids))
    settle()
    do_clicks(shot.get("click", []))
    if shot["online"]:
        browser("reload")  # the player's first load after a scale change gets a blurry preview
        settle()
        browser("wait", "iframe")
        time.sleep(6)
        if covered():
            browser("reload")
            settle()
            time.sleep(6)
            if covered():
                fail(f"{shot['file']}: the player is covered or did not load; the old picture is kept")
    target = out / shot["file"]
    element = shot["element"]
    if element:
        if browser("get", "count", element, check=False).strip() in ("", "0"):
            browser("screenshot", "--full", str(work / f"failed-{shot['file']}"))
            fail(f"{shot['file']}: no {element} on {browser('get', 'url').strip()}; see failed-{shot['file']}")
        browser("screenshot", element, str(target))
    else:
        browser("screenshot", str(target))


def main() -> None:
    parser = argparse.ArgumentParser(description="Take the website's pictures.")
    parser.add_argument("--apps", type=Path, required=True, help="folder holding the built Graasta apps")
    parser.add_argument("--only", nargs="+", metavar="FILE", help="retake only these pictures")
    parser.add_argument("--work", type=Path, default=SITE / ".work", help="scratch folder (git-ignored)")
    args = parser.parse_args()

    missing = [t for t in ("agent-browser", "npm", "dropdb", "createdb") if shutil.which(t) is None]
    missing += [str(t) for t in (PY, BACKEND / ".venv" / "bin" / "alembic", BACKEND / ".venv" / "bin" / "uvicorn")
                if not t.is_file()]
    if missing:
        fail(f"not found: {', '.join(missing)}")
    busy = [p for p in PORTS if port_busy(p)]
    if busy:
        fail(f"in use: port {', '.join(map(str, busy))}. Stop the dev servers first "
             "(Vite's proxy always talks to port 8000, so a running dev backend would be photographed).")
    shots = json.loads((SITE / "shots.json").read_text())["shots"]
    if args.only:
        unknown = set(args.only) - {s["file"] for s in shots}
        if unknown:
            fail(f"not in shots.json: {', '.join(sorted(unknown))}")
        shots = [s for s in shots if s["file"] in args.only]
    # The owner's own pictures are never retaken.
    for s in shots:
        if s.get("own"):
            print(f"kept {s['file']} (the owner's own picture)")
    shots = [s for s in shots if not s.get("own")]
    # Signed-out shots first, then one sign-in per person (few PINs an hour), Set up last.
    people = list(dict.fromkeys(s["as"] for s in shots))
    shots.sort(key=lambda s: (bool(s.get("wizard")), s["path"] != "/login", people.index(s["as"])))

    work = args.work.resolve()
    work.mkdir(parents=True, exist_ok=True)
    env = site_env(work)
    ids = rebuild(work, args.apps.resolve(), env)
    HIDDEN.append(str(ids["panel"]))
    out = SITE / "img"
    out.mkdir(exist_ok=True)
    procs: list[subprocess.Popen] = []
    failed = []
    try:
        start_servers(work, env, procs)
        current = None
        wizard_on = False
        refused = set()  # people whose sign-in failed; their shots are skipped
        for shot in shots:
            try:
                if shot["as"] in refused and shot["path"] != "/login":
                    fail(f"{shot['file']}: skipped, signing in as {shot['as']} failed")
                if shot.get("wizard") and not wizard_on:
                    run([str(PY), "-c", WIZARD_SCRIPT], env=env, cwd=BACKEND)
                    wizard_on = True
                if shot["path"] == "/login":
                    browser("cookies", "clear")
                    current = None
                elif shot["as"] != current:
                    current = None
                    try:
                        sign_in(shot["as"], work)
                    except SystemExit:
                        refused.add(shot["as"])
                        raise
                    current = shot["as"]
                shoot(shot, ids, out, work)
                print(f"saved {shot['file']}")
            except SystemExit as e:  # keep going; list every failure at the end
                failed.append(str(e))
                print(e)
    finally:
        try:
            stop_servers(procs)
        finally:
            subprocess.run(["agent-browser", "--session", SESSION, "close"], capture_output=True)
    if failed:
        sys.exit(f"capture: {len(failed)} of {len(shots)} pictures failed:\n" + "\n".join(failed))


if __name__ == "__main__":
    main()
