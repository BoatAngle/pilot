#!/bin/zsh
# After the practice VM had to be restarted: wait until you have logged in to it, then carry on with the round that was
# interrupted and do more rounds.   train/resume.sh <step to pick up: eval | train | none> [more rounds]
cd "${0:A:h}/.."
STEP="${1:-eval}"; N="${2:-1}"
KEY=~/.ssh/pilot_vm_ed25519
echo $$ > train/loop/night.pid; rm -f train/loop/FINISHED train/loop/STOP
trap 'date > train/loop/FINISHED' EXIT
say() { echo "$(date +%H:%M)  $*" | tee -a train/loop/run.log; }
say "waiting for the VM to be restarted and logged in to"
while true; do
  [[ -f train/loop/STOP ]] && { say "stopped on request"; exit 0; }
  # A connection of its own each time: the shared one belongs to the VM's previous start.
  if ip=$(vm/vm.sh ip 2>/dev/null); then
    got=$(ssh -i $KEY -o IdentitiesOnly=yes -o ControlPath=none -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -o BatchMode=yes test@$ip \
      'echo "$(stat -f %Su /dev/console) $(pgrep -x Dock >/dev/null && echo desktop) $(zprint | awk "\$1==\"pmap\" {print \$7}")"' 2>/dev/null)
    set -- ${=got}
    [[ "${1:-}" == test && "${2:-}" == desktop && "${3:-}" == <-> ]] && (( $3 < 8000 )) && break
  fi
  sleep 30
done
say "the VM is back (${3} of 16384 address spaces in use)"
sleep 60  # what opens at login settles first
vm/vm.sh close; rm -f /private/tmp/pilot-vm-ssh-*(N)
vm/vm.sh push > train/loop/push.log 2>&1 || { say "STOPPED: could not copy Pilot into the VM, see train/loop/push.log"; exit 1; }
if [[ "$STEP" != none ]]; then ../mlx/env/bin/python train/loop.py --from-step "$STEP" >> train/loop/run.log 2>&1 || exit 1; fi
(( N > 0 )) && train/run.sh "$N" --n 5 >> train/loop/run.log 2>&1
