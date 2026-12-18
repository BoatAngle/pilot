// The practice VM loses an address space now and then (about 3 per attempt; cause not found yet). Its kernel has 16,384; when they
// are gone nothing new can start there, and only a restart brings them back. On 2026-12-17 that stopped a night's run.
import { execFileSync } from 'node:child_process';

export const MOST_MAPS = 16_384;

/** Address spaces in use, from `zprint`'s table ("pmap  176  0K 0K 0 0  16389 ..."); null if it isn't there. */
export function mapsIn(zprint: string): number | null {
  const m = /^pmap\s+\d+\s+\S+\s+\S+\s+\d+\s+\d+\s+(\d+)\b/m.exec(zprint);
  return m ? Number(m[1]) : null;
}

export function mapsUsed(): number | null {
  try { return mapsIn(execFileSync('/usr/bin/zprint', [], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })); } catch { return null; }
}
