import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isProgram, mayCopy } from '../src/machine.ts';
import { assess } from '../src/policy.ts';

test('only apps, documents and media are copied between Macs, never secrets or hidden things', () => {
  const h = '/Users/me';
  for (const p of ['/Applications/Logic Pro.app', '/Library/Audio/Apple Loops', '/Library/Audio/Apple Loops/Apple', `${h}/Music/Logic/Song.logicx`, `${h}/Documents/a b.txt`, '/Library/Application Support/Logic/Plug-In Settings']) assert.equal(mayCopy(p, h), true, p);
  for (const p of [`${h}/.ssh/id_ed25519`, `${h}/Library/Keychains/login.keychain-db`, `${h}/Library/Application Support/Google/Chrome`, `${h}/Documents/../.ssh/id`, `${h}/Documents/.env`, `${h}/Documents/server.pem`, `${h}/Desktop/Passwords.kdbx`, h, '/', '/etc/passwd', '/Applications', `${h}/Documents`, '/Users/other/Documents/x', `${h}/Music/.hidden/x`]) assert.equal(mayCopy(p, h), false, p);
});

test('copying asks when nobody asked for it, when it replaces something, and before a program lands on your own Mac', () => {
  const copy = (task: string, w = {}) => assess({ do: 'copy', text: 'x', to: 'vm', ask: false }, { app: 'Finder', task, ...w });
  assert.equal(copy('Pull Logic Pro from my Mac to the vm').risky, false);
  assert.equal(copy('What time is it?').kind, 'sends');
  assert.equal(copy('Copy Logic Pro to the vm', { overwrites: true }).kind, 'destroys');
  assert.equal(copy('Copy it back', { program: true }).risky, true);
  assert.equal(isProgram('/Applications/Logic Pro.app/'), true);
  assert.equal(isProgram('/Users/me/Music/song.wav'), false);
});
