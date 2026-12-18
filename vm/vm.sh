#!/bin/zsh
# Practice VM helper: a macOS VM in Parallels where Pilot practises without touching your desktop.
#
#   vm/vm.sh create            create "Pilot Practice" from the macOS installer and start it
#   vm/vm.sh ip                the VM's address on Parallels' shared network
#   vm/vm.sh ssh [cmd]         shell in the VM (with Qwen4 tunnelled: VM's 127.0.0.1:11435 -> this Mac's Pilot Ollama)
#   vm/vm.sh push              copy Pilot, Node, cua-driver and Chrome into the VM
#   vm/vm.sh term "cmd"        run cmd in the VM's Terminal app (so it has Terminal's Accessibility/Screen Recording)
#   vm/vm.sh remote            let Pilot on this Mac work in the VM (used by `pilot --mac vm`)
#   vm/vm.sh put|get <what> <folder>   copy into / out of the VM
#   (to practise, use vm/practice.sh)
#   vm/vm.sh room              how many more programs' worth of address spaces the VM has left (see gym/room.ts); fails if it doesn't answer
#   vm/vm.sh close             close the SSH connection and the Qwen4 tunnel
set -euo pipefail
VM="Pilot Practice"
VM_USER="${PILOT_VM_USER:-test}"
KEY=~/.ssh/pilot_vm_ed25519
HERE="${0:A:h}"
PILOT="${HERE:h}"
IPSW=~/Parallels/installers/UniversalMac_27.3_26C62_Restore.ipsw
STAGE=~/Parallels/installers/pilot-vm
CTL=/private/tmp/pilot-vm-ssh-%C

vm_ip() {
  # The last address that worked, if it still answers (the Mac's address table forgets the VM now and then).
  local last=$(cat "$HERE/.ip" 2>/dev/null)
  [[ -n "$last" ]] && nc -z -G 2 "$last" 22 >/dev/null 2>&1 && { echo "$last"; return 0; }
  local mac
  mac=$(prlctl list -i "$VM" | sed -n 's/.*net0 .*mac=\([0-9A-F]*\).*/\1/p' | head -1)
  [[ -n "$mac" ]] || { echo "no VM network card" >&2; return 1; }
  # arp prints MACs without leading zeros, lower case, colon separated.
  local want=$(echo "$mac" | tr 'A-F' 'a-f' | sed 's/../&:/g; s/:$//' | sed -E 's/(^|:)0([0-9a-f])/\1\2/g')
  for i in {1..30}; do
    local ip=$(arp -an -i bridge100 2>/dev/null | awk -v m="$want" '$4==m {gsub(/[()]/,"",$2); print $2}' | head -1)
    [[ -n "$ip" ]] && { echo "$ip" > "$HERE/.ip"; echo "$ip"; return 0; }
    # Ping the broadcast address of this Mac's bridge100 so the VM answers and shows up in the ARP table
    # above; 10.211.55.255 is Parallels' default Shared-network broadcast, used only if bridge100 has none.
    local bcast=$(ifconfig bridge100 2>/dev/null | awk '/inet /{for (i = 1; i <= NF; i++) if ($i == "broadcast") print $(i + 1)}' | head -1)
    ping -c1 -t1 "${bcast:-10.211.55.255}" >/dev/null 2>&1 || true
    sleep 1
  done
  echo "VM address not found (is it running and on the Shared network?)" >&2; return 1
}

ssh_vm() {
  local ip=$(vm_ip)
  ssh -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ControlMaster=auto -o ControlPath="$CTL" -o ControlPersist=yes \
      -o ExitOnForwardFailure=no -R 11435:127.0.0.1:11435 "$VM_USER@$ip" "$@"
}

case "${1:-}" in
  create)
    [[ -f "$IPSW" ]] || { echo "missing $IPSW"; exit 1; }
    prlctl list -a | grep -q "$VM" && { echo "\"$VM\" already exists"; exit 1; }
    prlctl create "$VM" -o macos --restore-image "$IPSW"
    prlctl set "$VM" --cpus 6 --memsize 16384
    prlctl start "$VM"
    ;;
  ip) vm_ip ;;
  ssh) shift; ssh_vm "$@" ;;
  push)
    ip=$(vm_ip)
    rs() { rsync -a --delete -e "ssh -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new" "$@"; }
    ssh_vm 'mkdir -p ~/pilot ~/pilot-tools'
    rs --exclude runs --exclude node_modules --exclude 'gym/runs' --exclude 'gym/sandbox' --exclude 'train/data' --exclude 'train/adapters' \
       --exclude 'sensor/.build' --exclude '*.jsonl' --exclude '*.log' --exclude 'gym/*-runs' --exclude 'gym/vm-*' "$PILOT/" "$VM_USER@$ip:pilot/"
    ssh_vm 'mkdir -p ~/pilot/sensor/.build/release'
    rs "$PILOT/sensor/.build/release/pilot-sensor" "$PILOT/sensor/.build/release/pilot-voice" "$VM_USER@$ip:pilot/sensor/.build/release/"
    rs "$STAGE"/node-v24*-darwin-arm64.tar.gz "$VM_USER@$ip:pilot-tools/"
    rs /Applications/CuaDriver.app "$VM_USER@$ip:/Applications/"
    rs "/Applications/Google Chrome.app" "$VM_USER@$ip:/Applications/"
    ssh_vm 'cd ~/pilot-tools && tar xzf node-v24*-darwin-arm64.tar.gz && ln -sfn ~/pilot-tools/node-v24*-darwin-arm64 ~/pilot-tools/node \
      && mkdir -p ~/.local/bin && ln -sf /Applications/CuaDriver.app/Contents/MacOS/cua-driver ~/.local/bin/cua-driver \
      && grep -q pilot-tools ~/.zprofile 2>/dev/null || echo "export PATH=\$HOME/pilot-tools/node/bin:\$HOME/.local/bin:\$PATH" >> ~/.zprofile; \
      source ~/.zprofile; node --version; cua-driver --version 2>/dev/null | head -1'
    ;;
  term)
    shift
    # Terminal is the app you granted Accessibility and Screen Recording to, so work runs inside it.
    ssh_vm "osascript -e 'tell application \"Terminal\" to do script \"source ~/.zprofile; $*\"' >/dev/null"
    ;;
  awake)
    # The VM's display sometimes goes black for good (a 3D app did it once): suspending and resuming brings it back, all apps still open.
    t=$(mktemp -d); prlctl capture "$VM" --file $t/a.png >/dev/null && sips -z 1 1 -s format bmp $t/a.png --out $t/a.bmp >/dev/null
    if [[ "$(xxd -s 54 -l 3 -p $t/a.bmp)" == "000000" ]]; then echo "the VM's screen is black: suspending and resuming it"; prlctl suspend "$VM" >/dev/null; prlctl resume "$VM" >/dev/null; sleep 10; fi
    rm -rf $t
    ;;
  room)
    n=$(ssh_vm 'exec /usr/bin/zprint' 2>/dev/null | awk '$1=="pmap" {print $7}')
    [[ "$n" == <-> ]] || { echo "the VM doesn't answer"; exit 1; }
    echo $((n < 16384 ? 16384 - n : 0))
    ;;
  remote)
    # Lend Pilot on this Mac the VM's sensor and driver (src/remote.ts). Prints a one-time secret; nothing is open to the network.
    tok=$(openssl rand -hex 24)
    ssh_vm "pkill -f 'src/[r]emote.ts'; umask 077; echo $tok > ~/.pilot-token"
    "$0" term "cd ~/pilot; node --disable-warning=ExperimentalWarning src/remote.ts; exit"
    ip=$(vm_ip)
    ssh -o ControlPath="$CTL" -O cancel -L 8790:127.0.0.1:8790 "$VM_USER@$ip" >/dev/null 2>&1 || true
    ssh -o ControlPath="$CTL" -O forward -L 127.0.0.1:8790:127.0.0.1:8790 "$VM_USER@$ip" >/dev/null
    for i in {1..40}; do ssh_vm "nc -z 127.0.0.1 8790" >/dev/null 2>&1 && { echo "secret $tok"; exit 0; }; sleep 0.25; done
    echo "the link did not start in the VM" >&2; exit 1
    ;;
  put)
    # put <file, folder or app here> <folder there>: what was there under that name goes to the VM's Trash.
    src="${2%/}"; name="${src:t}"; q() { print -r -- "${(qq)1}"; }
    tar -C "${src:h}" -cf - "$name" | ssh_vm "cd $(q "$3") && t=\$(mktemp -d .pilot-XXXXXX) && tar -C \"\$t\" -xf - && n=$(q "$name") && { [ ! -e \"\$n\" ] || mv \"\$n\" ~/.Trash/\"\$(date +%H%M%S) \$n\"; } && mv \"\$t/\$n\" . && rmdir \"\$t\""
    echo "at ${3%/}/$name"
    ;;
  get)
    # get <path there> <folder here>: never replaces anything, a second copy gets a number.
    src="${2%/}"; name="${src:t}"; q() { print -r -- "${(qq)1}"; }
    t=$(mktemp -d "$3/.pilot-XXXXXX"); ssh_vm "tar -C $(q "${src:h}") -cf - $(q "$name")" | tar -C "$t" -xf -
    to="$3/$name"; i=2; while [[ -e "$to" ]]; do [[ "$name" == *.* ]] && to="$3/${name:r} $i.${name:e}" || to="$3/$name $i"; i=$((i + 1)); done
    mv "$t/$name" "$to"; rmdir "$t"; echo "at $to"
    ;;
  close) ssh -o ControlPath="$CTL" -O exit "$VM_USER@$(vm_ip)" 2>/dev/null || true ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
