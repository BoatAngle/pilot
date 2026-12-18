"""Print practice conversations compactly: show.py <runs root> <results.jsonl> [family prefix or 'fail'] [max chars per message]"""
import json, sys
from pathlib import Path
root, res, want = Path(sys.argv[1]), sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "fail"
cap = int(sys.argv[4]) if len(sys.argv) > 4 else 900
for l in open(res):
    r = json.loads(l)
    if not (r["family"].startswith(want) or (want == "fail" and not r["verified"])): continue
    print(f"\n######## {r['family']} {'PASS' if r['verified'] else 'FAIL'} {r['status']} tags={r['tags']} — {r['detail'][:160]}")
    c = json.loads((root / Path(r["runDir"]).name / "conversation.json").read_text())
    for msgs in c["conversations"]:
        for i, m in enumerate(msgs[1:]):
            t = m["content"]
            print(("> " if m["role"] == "user" else "< ") + (t if len(t) <= cap else t[: cap // 2] + " …… " + t[-cap // 2:]))
