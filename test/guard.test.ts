import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isVirtualMac, onlyInVm } from '../gym/guard.ts';

test('practice refuses to run on a real Mac, and importing it starts nothing', () => {
  assert.equal(isVirtualMac('VirtualMac2,1\n'), true);
  for (const m of ['Mac17,6', 'MacBookPro18,3', '']) { assert.equal(isVirtualMac(m), false); assert.throws(() => onlyInVm(m)); }
  const src = readFileSync(new URL('../gym/run.ts', import.meta.url), 'utf8');
  assert.match(src, /async function main\(\) \{\n\s+onlyInVm\(\);/);
  assert.match(src, /^if \(import\.meta\.main\) main\(\)/m);
});
