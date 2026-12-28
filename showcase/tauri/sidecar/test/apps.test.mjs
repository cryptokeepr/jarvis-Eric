// Apps that share a name: "open Antigravity IDE" never opens Antigravity instead. The real `open` never runs. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { longerNames } from '../apps.mjs';

const apps = ['Zorbat', 'Zorbat IDE', 'Zorbat IDE Beta', 'Notes', 'Zorbatic'];
assert.deepEqual(longerNames('Zorbat', apps, 'افتح لي Zorbit IDE.').map((x) => [x.app, x.said]), [['Zorbat IDE Beta', false], ['Zorbat IDE', true]], 'a misheard name still has its last word');
assert.ok(longerNames('zorbat.app', apps, 'open Zorbat').every((x) => !x.said));
assert.deepEqual(longerNames('Notes', apps, 'open notes ide'), []);
assert.deepEqual(longerNames('Zorb', apps, 'open zorb ide'), [], 'not an app: open says so itself');
assert.deepEqual(longerNames('', apps), []);

if (process.platform === 'darwin') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-apps-test-')), bin = path.join(dir, 'bin'), opened = path.join(dir, 'opened.txt');
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  for (const a of ['Zorbat', 'Zorbat IDE']) fs.mkdirSync(path.join(dir, 'Applications', `${a}.app`), { recursive: true });
  fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\necho "$@" >> "${opened}"\n`, { mode: 0o755 });
  Object.assign(process.env, { HOME: dir, PATH: `${bin}:${process.env.PATH}` });
  delete process.env.JARVIS_HANDS;
  const { createTools } = await import('../tools.mjs');
  const noop = async () => {};
  const { tools } = createTools({ allowActions: () => true, ui: () => {}, ask: async () => false, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test' });
  const open = (target, said) => tools.find((t) => t.name === 'open').execute({ target }, { said });
  const opens = () => (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8').trim().split('\n') : []);
  await assert.rejects(open('Zorbat', 'افتح لي Zorbit IDE'), /Nothing was opened yet.*"Zorbat IDE"/);
  assert.deepEqual(opens(), [], 'asked before anything opens');
  assert.match(await open('Zorbat IDE', 'افتح لي Zorbit IDE'), /^Opened Zorbat IDE\.$/);
  await open('Zorbat', 'افتح لي Zorbit IDE'); // it was told, and still means the plain one ("not the IDE")
  assert.match(await open('Zorbat', 'open Zorbat'), /^Opened Zorbat\. "Zorbat IDE" is installed too/);
  assert.deepEqual(opens(), ['-a Zorbat IDE', '-a Zorbat', '-a Zorbat']);
}
console.log('apps: ok');
process.exit(0);
