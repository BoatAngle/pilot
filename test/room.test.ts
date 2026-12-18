import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOST_MAPS, mapsIn } from '../gym/room.ts';

test('address spaces in use are read from zprint', () => {
  const table = `                            elem         cur         max        cur         max         cur  alloc  alloc
zone name                   size        size        size      #elts       #elts       inuse   size  count
pmap                         176          0K          0K          0           0       16389     0K      0
maps                         224          0K          0K          0           0       16394     0K      0   `;
  assert.equal(mapsIn(table), 16389);
  assert.ok(mapsIn(table)! > MOST_MAPS); // what the VM said on the night nothing would start any more
  assert.equal(mapsIn('zone name  size\nproc_task 3696 0K 0K 0 0 906 0K 0'), null);
});
