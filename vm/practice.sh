#!/bin/zsh
# Run practice in the VM, wait for it, and bring the results back.
#   vm/practice.sh <name> <max minutes> [gym/run.ts args]      -> gym/<name>.jsonl and gym/<name>-runs/
set -uo pipefail
HERE="${0:A:h}"; PILOT="${HERE:h}"; NAME="$1"; MAXMIN="$2"; shift 2
vm() { "$HERE/vm.sh" ssh "$@"; }
KEY=~/.ssh/pilot_vm_ed25519
"$HERE/vm.sh" awake
vm "pkill -f gym/run.ts; pkill -x pilot-sensor; rm -rf ~/pilot/gym/$NAME.jsonl ~/pilot/gym/$NAME-runs ~/pilot/gym/$NAME.done; true" >/dev/null 2>&1
"$HERE/vm.sh" term "cd ~/pilot; PILOT_GYM_VM=1 node --disable-warning=ExperimentalWarning gym/run.ts --out gym/$NAME.jsonl --runs gym/$NAME-runs $* > gym/$NAME.log 2>&1; touch gym/$NAME.done; exit" || exit 1
for ((i = 0; i < MAXMIN * 6; i++)); do
  sleep 10
  vm "test -f ~/pilot/gym/$NAME.done" 2>/dev/null && break
done
vm "test -f ~/pilot/gym/$NAME.done" 2>/dev/null || { echo "practice '$NAME' did not finish in $MAXMIN min"; vm "pkill -f gym/run.ts; true"; }
IP=$("$HERE/vm.sh" ip)
R=(rsync -a -e "ssh -i $KEY -o IdentitiesOnly=yes")
"${R[@]}" --delete "test@$IP:pilot/gym/$NAME-runs" "$PILOT/gym/" ; "${R[@]}" "test@$IP:pilot/gym/$NAME.jsonl" "test@$IP:pilot/gym/$NAME.log" "$PILOT/gym/"
vm "test -d ~/pilot-notes" 2>/dev/null && "${R[@]}" --delete "test@${IP}:pilot-notes/" "$PILOT/gym/$NAME-notes/"
vm "rm -rf ~/pilot/gym/$NAME-runs"
tail -1 "$PILOT/gym/$NAME.log"
