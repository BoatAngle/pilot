// Vision fallback: for things the accessibility tree can't describe (canvas, images, apps
// without accessibility). Screenshots come from cua-driver (window only, no overlay), are
// downscaled for speed, and the same local VLM (qwen4) locates things on a 0–1000 grid.
import { readFile } from 'node:fs/promises';
import type { Pixels } from './png.ts';
import type { Rect } from './sensor.ts';

/** A picture of one window, small enough for the model. */
export type Shot = { path: string; width: number; height: number };

export type Box = [number, number, number, number]; // x1, y1, x2, y2 on a 0–1000 grid

export const imageB64 = async (shot: Shot): Promise<string> => (await readFile(shot.path)).toString('base64');

/** Windows attached to each other (Blender's file window and its main window) come in one picture, squeezed into the size
 *  of the one asked for, with an empty strip where the shapes differ. Where in the picture is that window? null: it is
 *  alone in it, as usual. */
export function partOf(pic: Pixels, mine: Rect, others: Rect[]): Rect | null {
  if (!others.length) return null;
  const empty = (px: number, py: number) => pic.px[(Math.min(pic.h - 1, Math.round(py)) * pic.w + Math.min(pic.w - 1, Math.round(px))) * 4 + 3] === 0;
  const all = [mine, ...others], x = Math.min(...all.map((r) => r.x)), y = Math.min(...all.map((r) => r.y));
  const w = Math.max(...all.map((r) => r.x + r.w)) - x, h = Math.max(...all.map((r) => r.y + r.h)) - y;
  const s = Math.min(pic.w / w, pic.h / h), right = w * s, below = h * s;
  const strip = [0.2, 0.4, 0.5, 0.6, 0.8];
  if (pic.h - below > 8 ? !strip.every((k) => empty(pic.w * k, (below + pic.h) / 2)) : pic.w - right > 8 ? !strip.every((k) => empty((right + pic.w) / 2, pic.h * k)) : true) return null;
  return { x: Math.round((mine.x - x) * s), y: Math.round((mine.y - y) * s), w: Math.round(mine.w * s), h: Math.round(mine.h * s) };
}

/** Normalized box -> where that is on the screen (the picture spans the whole window). */
export function boxToFrame(box: Box, window: Rect): Rect {
  const [x1, y1, x2, y2] = box.map((v) => Math.min(1000, Math.max(0, v)));
  const sx = window.w / 1000, sy = window.h / 1000;
  return { x: window.x + x1 * sx, y: window.y + y1 * sy, w: Math.max(4, (x2 - x1) * sx), h: Math.max(4, (y2 - y1) * sy) };
}

/** Read a box from whatever shape the model produced: [x1,y1,x2,y2], {x:[..],y:[..]}, {x1,y1,x2,y2}. */
export function parseBox(v: any): Box | null {
  if (Array.isArray(v) && v.length >= 4 && v.slice(0, 4).every((n) => typeof n === 'number')) return [v[0], v[1], v[2], v[3]];
  if (v && Array.isArray(v.x) && Array.isArray(v.y)) return [v.x[0], v.y[0], v.x[1], v.y[1]];
  if (v && ['x1', 'y1', 'x2', 'y2'].every((k) => typeof v[k] === 'number')) return [v.x1, v.y1, v.x2, v.y2];
  return null;
}

const LOCATE_SCHEMA = {
  type: 'object',
  properties: { found: { type: 'boolean' }, box: { type: 'array', items: { type: 'integer' } } },
  required: ['found', 'box'],
};

/**
 * Find one thing in the screenshot. A separate request (not part of the conversation):
 * a short, schema-pinned question is more precise than asking the planner for coordinates.
 */
export async function locate(llm: { host: string; model: string; numCtx: number }, shot: Shot, description: string): Promise<{ box: Box | null; ms: number }> {
  const t0 = performance.now();
  const image = await imageB64(shot);
  const res = await fetch(`${llm.host}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: llm.model,
      stream: false,
      think: false,
      format: LOCATE_SCHEMA,
      keep_alive: '30m',
      options: { temperature: 0, num_ctx: llm.numCtx, num_predict: 40 }, // same num_ctx: no model reload
      messages: [
        { role: 'system', content: 'You locate things in a screenshot of one Mac app window.' },
        { role: 'user', images: [image], content: `Find: ${description}\nReply {"found": true|false, "box": [x1, y1, x2, y2]} with coordinates normalized to 0-1000 on each axis. If it is not visible, found is false.` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`vision: Ollama ${res.status}`);
  const j = await res.json();
  let parsed: any = null;
  try {
    parsed = JSON.parse(j.message?.content ?? '');
  } catch {
    /* unreadable reply: treat as not found */
  }
  const box = parsed?.found ? parseBox(parsed.box) : null;
  const valid = box && box[2] > box[0] && box[3] > box[1] ? box : null;
  return { box: valid, ms: performance.now() - t0 };
}
