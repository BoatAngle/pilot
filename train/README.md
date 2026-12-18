# Teaching Qwen4 to use Pilot

One command runs one round, with no AI in charge:

```bash
python train/loop.py                                   # one round, 2-3 hours
train/run.sh 4                                         # up to 4 rounds in a row, unattended
cat train/loop/REPORT.md                               # newest round first, short (written by the first round)
```

The aim is a model that copes on its own, with nothing but this Mac. So nothing in a round comes from a bigger model: the tasks
are made at random, the checks are scripts, and what quick answers can't solve, Qwen4 solves by thinking.

1. **Practise** in the VM (`vm/practice.sh` -> `gym/run.ts`): new random tasks of every trained kind, up to 3 attempts each at
   temperature 0.7. The first attempt is quick. If it fails, plain Qwen4 tries with time to think at every step (`--self-teach`),
   and the quick model learns from that. `chain.*` joins two or three random tasks in different apps into one long request.
   (Rounds 1-3 used hints written by an assistant in 40% of attempts; `--hints 0.4` still does that.)
2. **Check** the real result: the file, the setting, the page's state. Only "said done and really did it" counts.
   Asking needlessly, or sending without asking, fails the task.
3. **Replay tighter** (`gym/replay.ts`): the best attempt's actions are done again for real in as few replies as possible,
   and checked again. Qwen4 writes the one-line thoughts.
4. **Build data** (`train/build.ts`): the tightest passing run per task, in the exact reply format, hints removed, "! " exactly
   where the user was asked. Replies that failed or changed nothing are context, not lessons. Data from all rounds is
   used, newest first, at most 36 per kind.
5. **Train** (`train/pilot_lora.py`) from plain Qwen4, **export** to Ollama as `qwen4-pilot:r<n>`, at the strength that did best in
   `--try` (`state.json`, "strength"; 1 = all of what was learned, less = closer to the original).
6. **Test** on fixed tasks never practised on (seed 3000, 3 per kind; seeds 1000 and 2000 are used up: their failures were read to fix the tools), including kinds never trained at all
   (`heldOut`) and the hard ones (`hard.*`): long jobs across apps, and apps it never practised in (Disk Utility, Preview, Script
   Editor, Shortcuts, Stickies, Logic Pro). No hints and no notes in the test.
7. **Keep it only if better.** Score = % of tasks done minus average seconds per task (an unfinished task counts 15 s);
   it has to gain at least 1.5 points, since less is luck on about 100 tasks.

It stops, and says why in `train/loop/state.json` ("stopped"), when the VM or Ollama is gone, the disk is nearly full, a step
fails, or two rounds in a row bring nothing. An interrupted round continues with `--from-step train` or `--from-step eval`.
During training it unloads the models from both Ollamas (the main one's loads again when next used; if anything
else uses Qwen4 during training, both get about 10x slower).

## What a person (or an assistant) still does

Read the report. "Never solved" kinds usually mean Pilot can't do or show something a person could: fix that in the tools, for every
app, and don't write down the solution; `python3 gym/show.py gym/r<n>-collect-runs
gym/r<n>-collect.jsonl <kind>` shows what happened. New abilities need new tasks: add a family in `gym/tasks/` with a check, run `npx tsc -p .` and `vm/vm.sh push`.

## What rounds 1 and 2 taught (2026-12-16)

Both trained models were faster (2.0 and 2.4 s per task vs 3.4 s) but no better, and worse on kinds they had never practised. Causes:
- Every form in practice that ended in a marked ("! ") button sent something, so finishing a form came to mean asking.
  Now there are forms that end in Find, Add and Create (`web3.*`), and Pilot ignores the mark on such labels.
- Tool bugs that looked like model mistakes: text typed twice into slow fields, text lost after clicking a field, an option
  named in a click ignored, everything after a second "think:" dropped, no way to select several things.
- Leftovers of failed tests (contacts, Safari windows) spoiled later ones. Setups now clean up first.
- The data builder filled in "the result shows it worked" as the last thought of 125 of 296 conversations, which taught claiming
  instead of checking. It now names what the result shows ('it now says "Saved"'), and per kind up to 8 runs that hit a setback and
  got past it are added (`SETBACK` in `train/build.ts`).
- The sensor forgot element references after 5 reads, and typing with a forgotten reference went wherever the cursor was.

Re-tested with most of the tool fixes (114 tasks both ran): plain Qwen4 103, the round 2 model 107, median 1.8 vs 1.5 s on the 98 both finished.
The difference in tasks done could be luck; the speed and fewer replies (2.7 vs 3.5) are clear. Round 2 is the model to beat.

Failures of held-out kinds were read to find these, so they are untrained but no longer unseen; grades, playlist and announce are new.

## Facts this rests on (measured 2026-12-15, M5 Max 128 GB)

- **Ollama 0.40 dropped LoRA adapters** ("LoRA adapters are no longer supported"). But it stores each tensor
  as its own content-addressed file, so a tuned model is a new manifest that reuses the 1,466 unchanged
  tensor files and adds one per retrained tensor: **1.5 GB extra**, and `ollama rm` removes it cleanly.
- **What gets retrained:** attention projections in all 40 layers (130 tensors, 14.3 M LoRA parameters at
  rank 16). They are bf16 (full-attention q/k/v: merged exactly) or mxfp8 (merged by dequantize, add,
  requantize; a zero adapter round-trips value-exact). The 4-bit experts, embeddings, vision and the
  multi-token-prediction head are untouched.
- **Exact prompt format:** Ollama's qwen4 renderer (checked with `_debug_render_only`) adds a
  `Reasoning effort is set to off.` system turn and writes `<think></think>` before every reply.
  `render.py` reproduces it; training targets are the assistant replies only.
- **Training in MLX:** two inference kernels have no gradients (gated delta, sparse attention). Training layers
  use the plain-op and dense equivalents; their probabilities match Ollama's about as well as MLX's own
  inference does (median |Δ log-prob| 0.0025 vs 0.0036 on Pilot replies). Each decoder layer is recomputed
  during backward: a 3,000-token conversation needs 47 GB instead of 133 GB. Conversations are padded to
  multiples of 512 tokens so compiled kernels aren't rebuilt for every length.
- **Speed:** about 320 tokens/s of training. **Never train while an Ollama copy of Qwen4 is loaded**: the
  two together exceed memory and everything slows ~10×.
- **End-to-end check:** a test adapter trained on 160 old Pilot steps (8 min) lowered held-out loss
  0.92 → 0.46. Merged into Ollama it loaded and ran at full speed (112 tok/s decode vs 99 for plain qwen4;
  speculative decoding still works) and matched recorded actions 5/26 vs 2/26.

## Earlier versions

v1 gained nothing (its practice data was recorded with broken typing); v2 passed 62/65 of the old tasks vs 56/65 for plain
Qwen4, at 9.8 s per task. Both were for an older Pilot with JSON replies and are not part of this repository.

## Environment

A Python 3 with `mlx` 0.32.5 and `mlx-vlm` 0.8.4 installed (`python3 -m venv .venv && .venv/bin/pip install mlx mlx-vlm`),
plus Ollama holding `qwen4:latest` and the trained adapters. `train/loop.py` calls the interpreter through the `PY`
variable at the top of the file, which is the path in `PILOT_TRAIN_PYTHON` when you set that, otherwise the author's
`../mlx/env/bin/python` when it is there, otherwise the Python running `loop.py` itself. So point
`PILOT_TRAIN_PYTHON` at your own Python (for example `.venv/bin/python` inside this repository) before the first round.

## What round 5 taught (2026-12-16)

It was dropped: 157 against 163 of 183 tasks, as good on what it had practised and worse on kinds it never saw (44 against 51 of 58). Causes found:
- **Text typed twice.** Pilot looked for what it typed only in the element it typed into. A new line makes a new paragraph, a title jumps on to
  the text below: it saw "nothing arrived" and typed again (Writer, Obsidian, Keynote). Now it looks in the whole window first (`spread`).
- **Every look at a picture cost 15 seconds in the VM**, waiting for a hardware decoder that a virtual Mac lacks. Pictures are now read, cut and
  shrunk in plain code (`src/png.ts`): a Blender task went from over 8 minutes to 2.
- **Clicks by sight missed** in a second window attached to the main one: the picture held both, squeezed (`partOf`).
- **Blender ignored keys**: it gives them to what the pointer is over, and watches the modifier keys themselves. The pointer now stays in such windows.
- **Each test ran in a messier Mac** than the one before: unsaved documents, mounted images, stray files. `gym/tidy.ts` clears them before every try.
- **The new apps got one try per task**: their folder was deleted after the first. Now every try makes it again.
- Files in save dialogs looked like text fields; a pane of notes looked like one button; an empty last line wasn't shown. All fixed in `src/view.ts`.
**Training had also gone too far.** On the same 190 new tasks (seed 3000), r2 did 167 (51 of 63 never-trained), round 5 at full strength 160 of 189 (47),
and round 5 at half strength 174 (57): best so far, score 83.4 against 80.6. It won 14 tasks and lost 7, so it is likely better, not certain. It is also slower:
9.7 s and 6.1 replies per finished task against 8.3 s and 5.5. Later rounds are exported at half strength (`strength` in `state.json`).

Found in the failures of that test, fixed before round 6:
- **⌘S in a document that has a name opens no dialog**, and the name typed next went into the text. It is not typed now, and the model is told why.
- **A click on a text reported success and left the cursor elsewhere** (LibreOffice's style box), where the next words landed. Pilot checks, and uses the mouse.
- **LibreOffice is behind about where the focus is.** If one single text says it has the cursor, that counts, not what the app says.
- **Which file is being saved was read before the new name was typed**: Pilot asked before replacing its own file, and would have taken the user's for its own.
- A menu item listed by "menu File > Export To" can be clicked by its name next. ⌘⇧⌫ in a text no longer counts as emptying the Trash.

## The VM runs out of room (found 2026-12-17)

The practice VM loses an address space now and then, about 3 per attempt, and its kernel has 16,384. After 40 hours and some 5,800 attempts none
were left: nothing new could start there ("fork failed"), so round 6 was trained but not tested, and round 7 did not start. Closing the apps
gives nothing back; only a restart does, and that needs someone to log in. A fresh VM lasts about seven rounds.
- `vm/vm.sh room` says how much is left. The loop checks it before every practice and stops at once with a clear reason.
- Every attempt's record now has `maps` (in use when it began), so the difference to the next one shows which tasks lose them. The cause is not
  found: starting and closing programs, the sensor, cua-driver, screen captures and Quick Look on their own lose none.
- `train/resume.sh <eval|train|none> [rounds]` waits for the restarted VM and carries on with the interrupted round.

Test seed 4000 with the fixes: r5half 170/190, score 81.7. `hard.shortcut` fell from 3/3 to 0/3, not because of the fixes: the model clicked
"Close" on the Text action, which removes it, saw it disappear, and still said done.
