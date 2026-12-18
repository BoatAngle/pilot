# Practice VM ("Pilot Practice")

A macOS 27.3 virtual machine in Parallels where Pilot practises tasks for training, so your own desktop is never
touched. Pilot runs inside the VM; Qwen4 stays on your Mac and is reached through the SSH connection
(the VM's `127.0.0.1:11435` is tunnelled to your Mac's Pilot Ollama, which listens only on this Mac).
The VM holds no personal data: no Apple Account, no iCloud.

## Your part (about 10 minutes, once)

In the "Pilot Practice" window:

1. **Setup Assistant.** Pick your country and language. Migration: *Not Now*. Apple Account: *Set Up Later*
   (skip it). Create the computer account (the current VM uses account **test**; set \`PILOT_VM_USER\` if yours differs)
   with a password of your choice.
   Skip Location Services, Analytics, Screen Time and Siri. If it offers FileVault, choose not to turn it on
   (automatic login needs it off).
2. **System Settings → Users & Groups →** *Automatically log in as* **pilot**.
3. **System Settings → Lock Screen →** *Turn display off when inactive*: **Never**; *Require password after
   screen saver begins or display is turned off*: **Never**.
4. **System Settings → General → Sharing →** turn on **Remote Login**.
5. Open **Terminal** in the VM and paste this one line (it lets this Mac's dedicated key log in; nothing else):

   ```
   mkdir -p ~/.ssh && echo 'ssh-ed25519 AAAA...your-public-key... pilot-practice-vm' >> ~/.ssh/authorized_keys && chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys
   ```

Copy-paste between your Mac and the VM doesn't work (no Parallels Tools), so instead of pasting the long line,
type the short one your assistant gives you (\`curl <the address it shows>:8765/s | sh\`) while it serves the key for a minute.

Then permissions. On macOS 27 the Accessibility list is called **System & App Protection Override**:
- **System & App Protection Override**: turn on **CuaDriver** and **Terminal** (add Terminal with +).
- **Screen & System Audio Recording**: turn on **CuaDriver** and **Terminal**.
Pilot's sensor runs inside Terminal; cua-driver runs as its own app (CuaDriver.app), so both need them.

## VM-only settings that were applied by hand

Auto-capitalization, smart quotes/dashes and auto-correct are off (typed text must arrive exactly), and
TextEdit and Finder don't restore windows at launch (\`defaults write com.apple.finder NSQuitAlwaysKeepsWindows
-bool false\`; for all apps \`defaults write -g NSQuitAlwaysKeepsWindows -bool false\`). Practice in the VM may quit
TextEdit, Calculator and Dictionary and restart Finder freely (\`PILOT_GYM_VM=1\`); on your own Mac it never does, and
Finder practice refuses to run there at all.

The VM has no Python: don't run \`python3\` in it (that opens the developer-tools installer, which Pilot would read
as someone using the VM). Pull runs to the Mac (\`vm/vm.sh pull\` or rsync) and analyse them there.

## Commands (on your Mac)

```
vm/vm.sh push                 copy Pilot, Node 24, cua-driver and Chrome (app only, no profile) into the VM
vm/practice.sh try1 10 --family finder --n 5     practise for at most 10 minutes; results in gym/try1.jsonl and gym/try1-runs/
python3 gym/summary.py gym/try1.jsonl            what passed, how fast, what failed
```

To remove everything: delete the "Pilot Practice" VM in Parallels' Control Center, the installer in
`~/Parallels/installers/`, and the key `~/.ssh/pilot_vm_ed25519*`.

## Real apps in the VM

Copied from the Mac with `vm/vm.sh put "/Applications/<name>.app" /Applications` (reads only; no documents, settings or accounts):
LibreOffice, Obsidian, OpenSCAD, GitHub Desktop, Blender, Numbers, Pages, Keynote, Mactracker, Logic Pro.
Final Cut Pro needs the owner's App Store sign-in ("Restore Purchase"), so it was left out. Motion needs graphics hardware the VM
doesn't have. The VM doesn't log in by itself after a restart, so suspend and resume it instead (`vm/vm.sh awake` does that when
its screen has gone black).
