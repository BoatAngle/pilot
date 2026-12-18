"""Short summary of practice results: summary.py a.jsonl [b.jsonl ...]. Per family: passed, replies, seconds; then failures."""
import collections, json, statistics as S, sys
files = [a for a in sys.argv[1:] if not a.startswith("-")]
R = [[json.loads(l) for l in open(f)] for f in files]
fams = sorted({r["family"] for rs in R for r in rs}, key=lambda f: (any(r.get("held") for rs in R for r in rs if r["family"] == f), f))
cell = lambda xs: "—" if not xs else f"{sum(x['verified'] for x in xs)}/{len(xs)}" + (f" {S.mean(x['replies'] for x in xs if x['verified']):.1f}r {S.mean(x['ms'] for x in xs if x['verified'])/1000:.1f}s" if any(x["verified"] for x in xs) else "")
print(f"{'':20s}" + "".join(f"{f.split('/')[-1][:24]:>26s}" for f in files))
for f in fams:
    print(f"{f:20s}" + "".join(f"{cell([r for r in rs if r['family'] == f]):>26s}" for rs in R))
for name, sel in (("TOTAL", lambda r: True), ("trained kinds", lambda r: not r.get("held")), ("held out", lambda r: r.get("held"))):
    print(f"{name:20s}" + "".join(f"{cell([r for r in rs if sel(r)]):>26s}" for rs in R))
if "-q" not in sys.argv:
    for f, rs in zip(files, R):
        bad = [r for r in rs if not r["verified"]]
        print(f"\nfailures in {f}: {len(bad)}")
        for r in bad[:40]: print(f"  {r['family']} [{','.join(r['tags'][1:3])}] {r['status']} {r['replies']}r: {r['prompt'][:60]} — {r['detail'][:130]}")
