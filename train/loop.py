"""One round of Pilot teaching itself, with no AI in charge: practise -> keep what really worked -> train -> test ->
keep the new model only if it is better. Run it again for the next round.

  ../mlx/env/bin/python train/loop.py [--n 5] [--samples 3] [--minutes 170]     one round
  ../mlx/env/bin/python train/loop.py --baseline                              test the current best model only
  ../mlx/env/bin/python train/loop.py --status                                where things stand

State: train/loop/state.json. Report: train/loop/REPORT.md (newest round first, short on purpose).
"""
import argparse, json, os, shutil, statistics as S, subprocess, sys, time, urllib.request
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
PILOT = HERE.parent
LOOP = HERE / "loop"; LOOP.mkdir(exist_ok=True)
STATE, REPORT = LOOP / "state.json", LOOP / "REPORT.md"
# The Python to train with: $PILOT_TRAIN_PYTHON if set, else the author's mlx env when it is here, else this one.
_env_py = os.environ.get("PILOT_TRAIN_PYTHON")
_mlx_py = PILOT.parent / "mlx/env/bin/python"
PY = Path(_env_py) if _env_py else (_mlx_py if _mlx_py.exists() else Path(sys.executable))
PILOT_OLLAMA, MAIN_OLLAMA = "http://127.0.0.1:11435", "http://127.0.0.1:11434"
EVAL_SEED = 4000  # never used for practice; 1000 (up to round 2), 2000 (round 5) and 3000 (after it) are used up: their failures were studied to fix the tools

state = json.loads(STATE.read_text()) if STATE.exists() else {"round": 0, "best": "qwen4:latest", "best_score": None, "since_better": 0, "history": []}
save = lambda: STATE.write_text(json.dumps(state, indent=1))


def say(m): print(time.strftime("%H:%M "), m, flush=True)


def stop(why):
    state["stopped"] = why; save(); say(f"STOPPED: {why}"); sys.exit(1)


def get(url, body=None, timeout=10):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body else None, headers={"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=timeout).read() or b"{}")


def sh(cmd, log=None, timeout=None, check=True):
    with open(log, "a") if log else open("/dev/null", "w") as f:
        r = subprocess.run([str(c) for c in cmd], cwd=PILOT, stdout=f if log else subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=timeout)
    if check and r.returncode: stop(f"{' '.join(str(c) for c in cmd[:3])} failed" + (f", see {Path(log).relative_to(PILOT)}" if log else f": {(r.stdout or '')[-300:]}"))
    return r.stdout or ""


def ensure_ollama():
    for i in range(2):
        try: get(PILOT_OLLAMA + "/api/version"); return
        except Exception:
            if i: stop("Pilot's Ollama (port 11435) is not answering")
            subprocess.Popen([str(PILOT / "scripts/pilot-ollama.sh")], stdout=open(LOOP / "ollama.log", "a"), stderr=subprocess.STDOUT, start_new_session=True)
            time.sleep(6)


def forget(model):
    """Remove a model this loop made, out of memory first. Never the one Pilot uses by default (src/index.ts)."""
    import re
    default = re.search(r"PILOT_MODEL \?\? '([^']+)'", (PILOT / "src/index.ts").read_text())
    if default and default.group(1) == model: say(f"kept {model}: it is Pilot's default model"); return
    try: get(PILOT_OLLAMA + "/api/generate", {"model": model, "keep_alive": 0}, 60)
    except Exception: pass
    sh(["ollama", "rm", model], check=False)


def unload():
    """Training needs the memory: both Ollamas let go of their models (they load again when next asked)."""
    for host in (PILOT_OLLAMA, MAIN_OLLAMA):
        try:
            for m in get(host + "/api/ps").get("models", []):
                try: get(host + "/api/generate", {"model": m["name"], "keep_alive": 0}, 60); say(f"unloaded {m['name']} from {host[-5:]}")
                except Exception as e: say(f"could not unload {m['name']}: {e}")
        except Exception as e: say(f"could not check {host[-5:]}: {e}")
    time.sleep(8)
    # A model that was deleted while loaded can't be told to go; its memory is freed when its time is up.
    for _ in range(40):
        try: left = [m["name"] for h in (PILOT_OLLAMA, MAIN_OLLAMA) for m in get(h + "/api/ps").get("models", [])]
        except Exception: left = []
        if not left: return
        say(f"waiting for {left} to leave memory"); time.sleep(60)


def need_room(least=3500):
    """Practice costs the VM something only a restart gives back (gym/room.ts): better to say so now than to wait 90 minutes
    for a test that can't start. A whole round has cost about 2,300."""
    for i in range(3):
        left = sh([PILOT / "vm/vm.sh", "room"], check=False).strip().splitlines()[-1:]
        if left and left[0].isdigit(): break
        time.sleep(20)
    else: stop("the 'Pilot Practice' VM doesn't answer: is it running and logged in?")
    if int(left[0]) < least: stop(f"the 'Pilot Practice' VM needs a restart and a login: {left[0]} of its 16384 address spaces are left")


def practise(name, minutes, *args):
    need_room()
    log = LOOP / f"{name}.log"; log.write_text("")
    ensure_ollama()
    out = PILOT / f"gym/{name}.jsonl"
    if out.exists(): out.replace(out.with_suffix(".old"))
    for _ in range(3):
        sh([PILOT / "vm/practice.sh", name, minutes, *args], log, check=False)
        if out.exists(): break
        say(f"practice '{name}' did not start, trying again in a minute"); time.sleep(60)
    rs = [json.loads(l) for l in out.open()] if out.exists() else []
    if not rs: stop(f"practice '{name}' produced nothing (is the 'Pilot Practice' VM running and logged in?), see {log.relative_to(PILOT)}")
    return rs


def score(rs):
    """Share of tasks done, less a little for time: 1 second faster per task is worth about as much as 1% more tasks."""
    ok = [r for r in rs if r["verified"]]
    secs = S.mean(min(r["ms"], 30000) / 1000 if r["verified"] else 15 for r in rs)
    return round(100 * len(ok) / len(rs) - secs, 1)


def held(rs):
    """Tasks done among the kinds never practised: what users meet most, so a new model must not lose these."""
    return sum(r["verified"] for r in rs if r.get("held"))


def beats(rs, old):
    """Better overall by more than luck on ~190 tasks, and no worse on the never-trained kinds (2 tasks of slack for luck).
    Returns (better, why not)."""
    if score(rs) <= old + 1.5: return False, "score"
    if state.get("best_held") is not None and held(rs) < state["best_held"] - 2:
        return False, f"never-trained kinds {held(rs)} < {state['best_held']}"
    return True, ""


def line(rs):
    ok = [r for r in rs if r["verified"]]; held = [r for r in rs if r.get("held")]
    return (f"{len(ok)}/{len(rs)} done ({sum(r['verified'] for r in held)}/{len(held)} of the never-trained kinds), "
            f"{S.mean(r['ms'] for r in ok)/1000:.1f} s and {S.mean(r['replies'] for r in ok):.1f} replies per finished task, score {score(rs)}")


def weak(rs, n=10):
    f = defaultdict(list)
    for r in rs: f[r["family"]].append(r)
    rows = sorted(((sum(r["verified"] for r in x) / len(x), k, x) for k, x in f.items()), key=lambda t: t[:2])
    return [f"- {k}: {sum(r['verified'] for r in x)}/{len(x)} — {next(r['detail'] for r in x if not r['verified'])[:110]}" for p, k, x in rows if p < 0.7][:n]


ap = argparse.ArgumentParser()
ap.add_argument("--n", default="5"); ap.add_argument("--samples", default="3"); ap.add_argument("--minutes", type=int, default=170)
ap.add_argument("--eval-n", default="3"); ap.add_argument("--lr", default="2e-4"); ap.add_argument("--epochs", default="2")
ap.add_argument("--baseline", action="store_true"); ap.add_argument("--status", action="store_true")
ap.add_argument("--add-baseline", help="results of kinds added since the last baseline: counted together with it, instead of testing everything again")
ap.add_argument("--try", dest="attempt", metavar="ADAPTER", help="test what an earlier round learned, at --strength, as model --as; keep it if better. The strength that does best is used from then on")
ap.add_argument("--strength", type=float); ap.add_argument("--as", dest="name")
ap.add_argument("--from-step", choices=["collect", "train", "eval"], default="collect", help="pick up a round that was interrupted")
a = ap.parse_args()

if a.status:
    print(REPORT.read_text()[:2500] if REPORT.exists() else "nothing yet"); sys.exit()
state.pop("stopped", None); save()
if shutil.disk_usage("/").free < 20e9: stop("less than 20 GB of disk space left")
subprocess.Popen(["caffeinate", "-i", "-w", str(__import__("os").getpid())])  # keep the Mac awake while this runs
evalargs = ["--n", a.eval_n, "--seed", EVAL_SEED, "--temp", "0"]  # no hints, no notes: the model and what it can work out

if a.add_baseline:
    rs = [json.loads(l) for f in ("gym/r0-eval.jsonl", a.add_baseline) for l in (PILOT / f).open()]
    state["best_score"], state["best_held"], state["since_better"] = score(rs), held(rs), 0
    state["history"].append({"round": state["round"], "model": state["best"], "score": score(rs), "line": line(rs)}); save()
    (PILOT / "gym/r0-eval.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rs))
    REPORT.write_text(f"## New kinds added: {state['best']}\n{line(rs)}\n\nWeak spots:\n" + "\n".join(weak(rs)) + "\n\n" + (REPORT.read_text() if REPORT.exists() else ""))
    say("with the new kinds: " + line(rs)); sys.exit()

if a.baseline or state["best_score"] is None:
    say(f"testing {state['best']}")
    rs = practise("r0-eval", 90, "--model", state["best"], *evalargs)
    state["best_score"], state["best_held"], state["since_better"] = score(rs), held(rs), 0
    state["history"].append({"round": state["round"], "model": state["best"], "score": score(rs), "line": line(rs)}); save()
    REPORT.write_text(f"## Start: {state['best']}\n{line(rs)}\n\nWeak spots:\n" + "\n".join(weak(rs)) + "\n\n" + (REPORT.read_text() if REPORT.exists() else ""))
    say(line(rs))
    if a.baseline: sys.exit()

if a.attempt:
    model, k = f"qwen4-pilot:{a.name}", a.strength or 1.0
    say(f"trying {a.attempt} at strength {k} as {model}")
    say(sh([PY, "train/export_ollama.py", a.attempt, model, "--strength", k]).strip().splitlines()[-1])
    rs = practise(f"{a.name}-eval", 90, "--model", model, *evalargs)
    new, old = score(rs), state["best_score"]; better, why = beats(rs, old)
    tries = state.setdefault("strengths", {}); tries[str(k)] = new
    state["strength"] = float(max(tries, key=lambda x: (tries[x], -float(x))))
    state["history"].append({"round": state["round"], "model": model, "score": new, "line": line(rs), "kept": better})
    prev = state["best"]
    if better: state.update(best=model, best_score=new, best_held=held(rs), since_better=0)
    save()
    if not better: forget(model)
    REPORT.write_text(f"## Tried {a.attempt} at strength {k}: {'KEPT, new best' if better else 'not better (' + why + ')'}\n{line(rs)}\nbefore: score {old} ({prev})\n\nWeak spots:\n" + "\n".join(weak(rs)) + "\n\n" + (REPORT.read_text() if REPORT.exists() else ""))
    say(f"{'KEPT' if better else 'not better'} — {line(rs)} (was {old})"); sys.exit()

r = state["round"] + (1 if a.from_step == "collect" else 0)
state["round"] = r; save()
name, t0 = f"r{r}", time.time()
if a.from_step == "collect":
    sh([PILOT / "vm/vm.sh", "push"], LOOP / "push.log", timeout=600)  # the latest tasks and Pilot
    say(f"round {r}: practising with {state['best']}")
    rs = practise(f"{name}-collect", a.minutes + 15, "--split", "train", "--n", a.n, "--samples", a.samples, "--temp", "0.7", "--hints", "0", "--self-teach", "--compact", "--skip", "hard",
                  "--minutes", a.minutes, "--seed", r * 10007, "--model", state["best"])
    say(f"practised: {sum(x['verified'] for x in rs)}/{len(rs)} attempts worked")
collect = [json.loads(l) for l in (PILOT / f"gym/{name}-collect.jsonl").open()]

if a.from_step in ("collect", "train"):
    files = [f"gym/r{k}-collect.jsonl" for k in range(r, 0, -1) if (PILOT / f"gym/r{k}-collect.jsonl").exists()]
    built = sh(["node", "--disable-warning=ExperimentalWarning", "train/build.ts", "--out", f"train/data/{name}", "--per-family", "24", *files]); say(built.strip())
    (LOOP / f"{name}-data.txt").write_text(built)
    unload()
    say("training")
    tlog = LOOP / f"{name}-train.log"; tlog.write_text("")
    sh([PY, "train/pilot_lora.py", "--data", f"train/data/{name}/train.jsonl", "--val", f"train/data/{name}/val.jsonl", "--out", f"train/adapters/{name}", "--lr", a.lr, "--epochs", a.epochs], tlog, timeout=8 * 3600)
    sh([PY, "train/export_ollama.py", f"train/adapters/{name}", f"qwen4-pilot:{name}", "--strength", state.get("strength", 1.0)], tlog)
say("testing the new model")
rs = practise(f"{name}-eval", 90, "--model", f"qwen4-pilot:{name}", *evalargs)
new, old = score(rs), state["best_score"]
better, why = beats(rs, old)
entry = {"round": r, "model": f"qwen4-pilot:{name}", "score": new, "line": line(rs), "kept": better, "hours": round((time.time() - t0) / 3600, 1)}
state["history"].append(entry)
prev = state["best"]
if better: state.update(best=f"qwen4-pilot:{name}", best_score=new, best_held=held(rs), since_better=0)
else: state["since_better"] += 1
save()
if better and prev.startswith("qwen4-pilot:r"): forget(prev)  # only models this loop made
if not better: forget(f"qwen4-pilot:{name}")
for d in (PILOT / "gym").glob(f"{name}-*-runs/*/*.png"): d.unlink()
never = sorted({x["family"] for x in collect} - {x["family"] for x in collect if x["verified"]})
REPORT.write_text(f"""## Round {r}: {'KEPT, new best' if better else 'not better (' + why + '), dropped'} ({entry['hours']} h)
{line(rs)}
before: score {old} ({prev})
practice: {sum(x['verified'] for x in collect)}/{len(collect)} attempts worked; never solved: {', '.join(never) or 'none'}
data: {(LOOP / f'{name}-data.txt').read_text().splitlines()[0] if (LOOP / f'{name}-data.txt').exists() else '?'}

Weak spots:
""" + "\n".join(weak(rs)) + "\n\n" + (REPORT.read_text() if REPORT.exists() else ""))
say(f"round {r}: {'KEPT' if better else 'not better (' + why + ')'} — {line(rs)} (was {old})")
if state["since_better"] >= 2: stop("two rounds in a row brought no improvement: new tasks, hints or tool fixes are needed")
