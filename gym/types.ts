// Practice tasks ("gym") for collecting verified training runs.
// A task family makes one randomized variant at a time: an instruction, an optional setup that puts the
// app in a known state, and a check that reads the real result (files, settings, page state, the app's window).
import type { Sensor } from '../src/sensor.ts';
import type { CuaDriver } from '../src/cua.ts';
import type { View } from '../src/view.ts';
import type { LaunchOpts } from '../src/app.ts';
import type { RunResult } from '../src/agent.ts';

export type Check = { ok: boolean; detail: string };

export type Ctx = {
  cua: CuaDriver;
  sensor: Sensor;
  sandbox: string; // a folder only the gym uses
  /** Running in the practice VM (PILOT_GYM_VM=1): apps there hold no user data, so they may be quit freely. */
  inVm: boolean;
  rand: () => number; // seeded
  pick: <T>(xs: readonly T[]) => T;
  int: (lo: number, hi: number) => number;
  some: <T>(xs: readonly T[], n: number) => T[]; // n different ones, in random order
  sh: (cmd: string, args?: string[]) => string;
  sleep: (ms: number) => Promise<void>;
  /** The app's current window, read the same way Pilot reads it. */
  ui: (app: string) => Promise<View>;
  /** VM only: quit an app so the next run starts clean. */
  quit: (app: string) => Promise<void>;
};

export type Variant = {
  prompt: string;
  app?: string; // defaults to the family's app
  launch?: LaunchOpts;
  maxSteps?: number;
  setup?: (ctx: Ctx) => Promise<void>;
  /** Reads the real result. `r` carries the model's final answer (r.summary) for questions. */
  check: (ctx: Ctx, r: RunResult) => Promise<Check>;
  cleanup?: (ctx: Ctx) => Promise<void>;
  tags?: string[];
  /** What Pilot has to ask the user about in this task (sending, paying …); the practice user says yes to exactly
   *  this. Not asking fails the task, and so does asking about anything else. */
  asks?: RegExp;
  /** How an expert would do it. Shown in some practice attempts only, and removed from the training data. */
  hint?: string;
};

export type Family = {
  id: string; // e.g. "calculator.arith"
  app: string;
  /** Never used for training: shows how well the skill carries over to something new. */
  heldOut?: boolean;
  /** Takes minutes per attempt: gets a third of the usual number of tasks. */
  slow?: boolean;
  make: (ctx: Ctx) => Variant | Promise<Variant>;
};

export function norm(s: string | undefined): string {
  return (s ?? '').replace(/[−‒–]/g, '-').replace(/[,  ‎‏‪-‮⁦-⁩]/g, '').trim();
}

export const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const HINT = '\nHow an expert does it: ';
