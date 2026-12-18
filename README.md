# Pilot: local computer use for macOS

Pilot is a free, open-source agent that uses a Mac for you. You give it a job in words, typed or spoken, and it
does the clicking and typing itself, with a language model running on your own machine (`qwen4` on Ollama), so
nothing about your screen leaves the Mac. It reads the front app's window as text through accessibility
(10-25 ms), does several actions per reply, moves between apps, and re-reads only what changed. It stops to ask
before anything gets sent, costs money or can't be undone.

## Getting started

You need:

- macOS, with Node 24 and Swift 6.
- `cua-driver` 0.2+ on your PATH, with Accessibility and Screen Recording access.
- Ollama with `qwen4:latest` and the trained `qwen4-pilot:r5half` (Pilot's default; it hands hard steps to
  `qwen4:latest`).

The trained model is optional. Without it Pilot falls back to `qwen4:latest` and prints one line saying so at
startup, so you can try Pilot before training anything; a model you name with `--model` or `PILOT_MODEL` is
never replaced.

To install it, download the adapter from Hugging Face,
[BoatAngle/qwen4-pilot-r5half](https://huggingface.co/BoatAngle/qwen4-pilot-r5half), and add it to Ollama (this needs
a Python with `mlx`; it leaves `qwen4:latest` as it is):

```bash
hf download BoatAngle/qwen4-pilot-r5half --local-dir ~/qwen4-pilot-r5half
python train/export_ollama.py ~/qwen4-pilot-r5half qwen4-pilot:r5half --strength 0.5
```

Then, from a copy of this repository:

```bash
npm install                  # dev tools only (TypeScript types); runtime has no dependencies
npm run build:sensor         # builds sensor/.build/release/pilot-sensor
npm test
npm run typecheck

scripts/pilot-ollama.sh &    # Pilot's own Ollama lane (port 11435), once
npm run pilot -- "compute 56 times 78 in Calculator and add it to my open note"
```

The sensor runs with the permissions of the app that launches Pilot (Terminal, iTerm...). If that app isn't
allowed to monitor input, Pilot says "kill switch unavailable" and Ctrl-C still works. See [Setup](#setup) for
the details, including why a second Ollama on port 11435.


## Voice mode (Phase 2)

```bash
npm run pilot -- --voice                        # talk; targets the app you're using
npm run pilot -- --voice --app Calculator       # commands that don't name an app go to Calculator
```

```
🎙  listening…
🗣  "Compute seventeen times three"   [transcript 155 ms after you stopped]
🔊 On it.
▶ Calculator — "Compute seventeen times three"   [UI read in 129ms, cache warmed while you spoke]
1. Clear the calculator and compute 17 × 3  → press cmd+a …
🗣  "Actually make it seventeen times four instead"
   🗣  redirect: "Actually make it seventeen times four instead"
…
■ DONE — Calculator shows 17 × 4 = 68   [you stopped talking → first action 1029 ms]
🔊 Calculator shows 17 × 4 = 68
```

What you can do:
- **Say a task**, e.g. "In Calculator, compute 56 times 78" or "use Notes to…". If you don't name an app, Pilot uses
  `--app`, otherwise the app in front.
- **Talk over it.** Pilot stops speaking, and a running task waits before its next step to hear you out.
- **Redirect mid-task**: "Actually, make it 17 times four instead."
- **Stop**: "Stop", "Cancel" or "Never mind" (or Esc Esc) ends the task. "Stop, do X instead" counts as a redirect.
- **Answer review questions**: "This will click Send in Mail. Should I go ahead?" Anything but a clear yes
  is a no. If the answer is unclear, Pilot asks once more.

How it hears and speaks:
- **Ears.** Your local speech server's Realtime socket does voice activity detection (when you start and stop)
  and transcribes with **nemotron**. If nemotron returns nothing (it drops a bare "No."), the same audio is
  re-transcribed with **qwen3-asr**.
- **Warm start.** The moment you start talking, Pilot reads the target app's UI and loads it into the model's
  cache. When you finish, only your words are left to process.
- **Mouth.** macOS speech synthesis, played through the same audio engine as the mic. Apple's voice processing
  then cancels Pilot's own voice from the mic, which is what makes talking over it possible. The speech server's
  CoreML voices (kokoro, pocket-tts) crashed it in testing, so they aren't used. The MLX voice qwen3-tts works but
  takes 1–2 s per sentence.

Measured with recorded speech replayed as the mic (`--audio-in file.aiff@ms --mute`):

| | |
|---|---|
| You stop talking → transcript | 78–250 ms (one long sentence: 1.2 s) |
| You stop talking → first action, warm start | **1.0 s** (cold: 1.7 s) |
| Pilot's speech: first audio (after a one-time 0.35 s warm-up) | 3–80 ms |
| Spoken "No." via fallback recognizer | 244 ms |

Voice options:

```
--voice                     listen on the microphone
--audio-in <file[@ms]>      replay a recording instead (repeatable, @ms = start offset), for tests and demos
--mute                      generate Pilot's speech but don't play it
--asr-model / --fallback-asr   default nemotron / qwen3-asr
--silence-ms <n>            pause that ends your turn (default 500)
--tts-voice <name>          a macOS voice, e.g. "Samantha"
```

The first live run asks for **microphone access** for the app you launch Pilot from (Terminal, iTerm…).

## On screen (Phase 3)

While Pilot works you see:
- **Target highlight.** A rounded outline around the element about to be used, labelled with its name. Blue
  means acting, red means it needs your OK, green means teach mode.
- **Ghost cursor.** It glides to the target before each action. Your real cursor never moves. Speed is set with
  `--cursor off | fast (default, 90 ms) | normal (220 ms) | slow (500 ms)`.
- **Caption bar** (bottom centre). Shows what Pilot is doing, what it heard you say, and the result, with a
  **Stop** button.
- **Review banner.** "This will click Send in Mail." with **Don't / Allow**. The first answer wins,
  whether it comes from the buttons, your voice or the terminal; the others are cancelled.

Colours: `--accent '#FF9F0A'`. Everything off: `--no-overlay`.

The overlay is click-through except its two small panels, and those never take focus from the app being driven.
It lives in the sensor process, and its windows are excluded from Pilot's change detection, so its own drawing
isn't mistaken for the app changing. A click ripple used to add about 0.4 s to every step for that reason, so
it's off by default (`PILOT_RIPPLE=1` turns it on).

### Teach mode

```bash
npm run pilot -- --teach --app Calculator "compute 6 times 7"
npm run pilot -- --teach --voice                 # it also says each step out loud
```

Pilot works out each step as usual, but instead of doing it, it shows you:
- a green highlight and cursor on the target,
- a caption such as 👉 Click "Multiply", Type "bob@example.com" into To, or Press cmd+n.

Then it waits for **you** to do it. It looks for an accessibility change in the app, or a repaint after your
actual keyboard or mouse input; a bare repaint doesn't count. Then it checks the result and moves on. Risky steps
are shown in red with a warning, and are still yours to do.

## Vision fallback (Phase 4)

The accessibility tree stays the main way Pilot sees an app, because it's precise and cheap. When it doesn't
contain what the model needs, two extra actions are available:
- **`look`.** A screenshot of the window (downscaled to 1024 px) is attached to the conversation, together with
  the model's question. Use it for pictures, canvases, charts, colours, and apps that expose few elements.
- **`click_at "<what it looks like>"`.** A separate, schema-pinned request asks the same model to locate it on a
  0–1000 grid. Pilot converts that to screen coordinates, highlights it, passes it through the review gate (the
  description counts, so "the red Delete button" is gated), and clicks. It also works in teach mode.

Screenshots come from cua-driver and contain only the target window: no overlay, nothing else on screen.

| Test | Result |
|---|---|
| Canvas-only START button in a web page (no accessible element) | ✓ 6 steps, 11 s (look → click_at) |
| Calculator: "what colour is Equals?" | ✓ "orange", 3 steps, 5 s |
| Calculator: click 9 by sight only | ✓ 4 steps, 7 s |
| Locating a described target | 0.35–0.9 s (5.7 s at full screenshot size) |

**Chrome and clicks found by sight.** After Pilot navigates through Chrome's address bar, a background Chrome
usually ignores simulated mouse input on the page. In testing that happened in most runs, with cua-driver's clicks
and with raw events alike, and nothing tried from outside released it: Escape, F6, Tab, focusing the page, or
opening a menu. For a browser Pilot launches itself, `--cdp-port` sends those clicks through Chrome's DevTools
protocol instead, which worked every time (about 5–30 ms):

```bash
npm run pilot -- --app "Google Chrome" --new-instance --cdp-port 9333 \
  --launch-arg=--user-data-dir=/tmp/pilot-chrome --launch-arg=--no-first-run "…"
```

`--cdp-port` is refused unless the browser is a separate instance with a throwaway `--user-data-dir`. While the
port is open, any local program can control that browser, so it is never allowed on your real profile. Without it,
clicks found by sight in Chrome are best-effort. Native apps don't have this problem.

## How it sees and acts

1. **Read** (`sensor/Sources/PilotSensor/Snap.swift`): one pass over the working window; each element's attributes come
   in one request, and Pilot keeps a direct handle to every element. 10-25 ms for most windows. No screenshot.
2. **View** (`src/view.ts`): plain names that stay the same between reads (`[Field:Email]`, `[Row:notes.txt]`), one line
   per table row, duplicates and icons dropped, a dialog hides what it blocks. A sign-up page is about 700 characters.
3. **Reply** (`src/protocol.ts`): one short thought, then the actions to do now, one per line. Plain text, not JSON:
   ```
   think: fill in the form and create the account
   type [Field:Email] maya@example.com
   type [Dropdown:Country] Chile
   ! click [Button:Create account]
   ```
   Actions: click (also cmd+click, shift+click), double_click, right_click, type, key, menu (a command by its path), scroll, drag, open (app, file or
   address), wait, look, click_at, done, fail.
4. **Act** (`src/app.ts`): the fastest way that works, checked afterwards (the text is in the field, the checkbox
   changed), with real mouse and keys as the fallback. Pilot works in the app in front by default; `--front auto`
   keeps it in the background where possible, which is less reliable (apps in the background miss key presses).
5. **Settle**: read again until something changed and two reads agree. Then only the changes go to the model.

## Getting unstuck on its own

Pilot is meant to cope with apps and situations nobody prepared it for, using only models on this Mac.
- **Quick hands, thinking head** (`src/stuck.ts`). The trained model answers at once. After two setbacks in a row, when it goes
  round in circles, or before it gives up, plain Qwen4 gets time to think for one reply; then the quick one goes on. The two are
  separate because training on quick replies makes a model forget how to think (measured: 0 characters of thought).
  Both loaded take about 70 GB. `--think-model` picks the thinker, `--no-think` turns it off.
- **A plan first.** For a job with several parts the thinking model writes a short plan, and the quick one follows it.
- **The head stays on.** If trouble comes back right after a thought, the thinking model keeps the wheel for a few replies.
- **Looking it over.** Before a bumpy job, a long one, or a request with several parts counts as done, the thinking model goes
  through the parts once more.
- **Ears.** `listen <sound file>` says how long a file is and where it is loud or silent; sound files it copies are listened to
  automatically. It can't judge whether music is good.
- **Its own notes** (`notes/<app>.md`, written by `src/notes.ts`; the folder is created on first use and is not in this
  copy). After a run that took some finding out and worked, it writes down what it learned about that app, and sees
  that the next time. Nobody else writes these; delete a file to make it forget. Browsers, mail and chat apps get none,
  so that text on a page can't become standing advice.

Measured on 20 hard tasks without hints or notes (2026-12-16, VM, `qwen4-pilot:r2`): quick model alone 10, with the thinking
model 17, none lost; 273 s against 610 s in all. An hour earlier, before the tool bugs were fixed, thinking made no difference
(11 and 10): it can't make up for wrong information. The fixes were found on these same tasks, so new ones may score lower.

## More than one Mac

`pilot --mac vm "pull Logic Pro from my main Mac to the vm and open it there"` works on another Mac named in `machines.json`
(`src/machine.ts`, `src/remote.ts`): the model stays here, and that Mac lends its sensor over SSH, guarded by a one-time secret.
`open <app> on vm` goes there, `copy <app, file or folder> to vm` (or `to mac`) copies. Copying is limited to apps, Desktop,
Documents, Downloads and media folders, never keys, keychains or hidden files. It asks before replacing anything and before a
program is put on your own Mac. Unless you pass `--use-here`, it only copies from and to this Mac and uses no apps on it.

## Measured on an M5 Max

The numbers below come from tasks the model never practised on, run in the practice VM (`vm/README.md`). Running
`train/loop.py` writes a fresh report of each round to `train/loop/REPORT.md`; that folder is not in this copy
until you run a round.

## Safety

**Asks first** (on screen, by voice or in the terminal; the first answer wins, "no" stops the task):
- sending or submitting: Send, Post, Submit, Share, Invite, Create account, Confirm booking; Return in a message field,
- spending: Buy, Pay, Place order,
- destroying for good: Empty Trash, Delete immediately, Erase, Delete account,
- removing or discarding something you did **not** ask to have removed, overwriting an existing file, shutting down,
- saying yes to a question from macOS itself (microphone, files, first opening of an app). Saying no needs no OK. If macOS wants a
  password, Pilot stops: that is for you.

Pilot knows these buttons by their words. Under an unusual name ("Let them know") a button counts as sending when a message
was just written in a box on that web page, or when the model marks the action itself, which it sometimes forgets. So a send
button with an unusual name outside a web page, or with no message box, can slip through. Practice covers such buttons
(`web3.contact`; `web3.announce` is the untrained test). The model's mark is ignored on plain Search, Add, Create and Save buttons.

**Doesn't ask:** everything else, including deleting what the task says to delete, saving, closing, quitting and settings.

**The command line** can do anything, so Pilot leaves Terminal alone unless the task asks for it. Then commands that only look run
freely and everything else asks first. So do scripts that use the shell or other apps, and opening scripts and installers.

**Never does**, without asking or pausing: type into password fields, type card numbers or keys, open `javascript:` addresses.

Esc twice or Ctrl-C stops at once. If you use the app while Pilot works in it, Pilot pauses and asks whether to go on.
With nobody to answer, a question counts as "no". Every run leaves a trace in `runs/<time>/`.

## Setup

Prerequisites, all already on this Mac:
- `cua-driver` 0.2+ on your PATH, with Accessibility and Screen Recording access.
- Ollama with `qwen4:latest` and the trained `qwen4-pilot:r5half` (Pilot's default; it hands hard steps to `qwen4:latest`).
- Node 24.
- Swift 6.

```bash
npm install                  # dev tools only (TypeScript types); runtime has no dependencies
npm run build:sensor         # builds sensor/.build/release/pilot-sensor
npm test
npm run typecheck
```

The sensor runs with the permissions of the app that launches Pilot (Terminal, iTerm…). The kill switch needs
that app to be allowed to monitor input. If it isn't, Pilot says "kill switch unavailable", and Ctrl-C still
works.

### Why a separate Ollama on port 11435

The main Ollama runs one request at a time, and other tools on the Mac use the same model. Each of their requests
would evict Pilot's cached conversation, so the next step would pay seconds instead of about 0.1 s.

The second instance shares the model files on disk but keeps its own loaded copy (~24 GB with a 32K context)
and its own cache. You can still point Pilot at the main instance with `--host http://127.0.0.1:11434`; it
works, just slower whenever something else is busy.

Other models: `--model <ollama name>`. Replies are plain text lines, so any model that follows instructions works. Keep `--num-ctx` fixed
between runs, because changing it reloads the model.

## Options

```
-a, --app <name|bundle id>   app to start in (default: the app in front)
--model <name>               default qwen4-pilot:r5half (PILOT_MODEL)
--host <url>                 default http://127.0.0.1:11435 (PILOT_HOST)
--num-ctx <n>                default 32768
--max-steps <n>              default 25 replies
--dry-run                    show the first action only
--front always|auto|never    work in front (default) or in the background
```

## Known limits

- A browser you use yourself is driven through accessibility and real clicks; only a browser Pilot launched with a
  throwaway profile is driven through DevTools.
- Password prompts, sign-ins and permission dialogs are yours to do.
- Canvas-only apps and pictures need `look` and `click_at`, which are slower.
- `qwen4-pilot:v2` was trained for an older Pilot and is not part of this repository; use models named `qwen4-pilot:r<n>` here.

## Teaching Qwen4

The Mac does this by itself, one round per command: `python train/loop.py` (Python with `mlx` and `mlx-vlm`
installed; see `train/README.md`).

## Layout

```
src/agent.ts      the loop and the model's instructions     src/view.ts      window -> text, diffs
src/app.ts        one app: open, read, act, settle          src/protocol.ts  the reply format
src/policy.ts     when to ask                               src/cdp.ts       pages in a browser Pilot launched
src/voice/        talking to it                             src/vision.ts    look and click_at
sensor/           Swift helper: reading, input, overlay, kill switch
gym/              practice tasks with real checks           vm/              the practice VM
train/            data builder, trainer, the self-running round
```

