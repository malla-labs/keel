import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { optionsOf } from '../src/usage.mjs';
import { decision, keel, project, write } from './helpers.mjs';

/** Every file of the project with its content, to see that a command wrote nothing. */
function snapshot(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true }).map(String).sort()
    .filter((f) => fs.statSync(path.join(dir, f)).isFile()).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
}

/** A project where each command below would write if it ran. */
async function ready() {
  const dir = await project();
  const rec = await decision(dir);
  await keel(dir, ['feature', 'add', 'pay.charge', '--title', 'Charge', '--files', 'src/pay/**']);
  await keel(dir, ['ticket', 'add', 'Charge the card once', '--feature', 'pay.charge', '--accept', 'One charge']);
  await keel(dir, ['scope', 'start', 'pay.charge']);
  write(dir, 'summary.md', 'A shop.\n');
  const writes = [
    ['decision', 'renumber', rec.file],
    ['decision', 'new', '--area', 'P', '--title', 'Bookings are stored in Neon', '--kind', 'engineering', '--by', 'lead', '--decision', 'Neon.'],
    ['feature', 'add', 'a.b', '--title', 'A feature'],
    ['feature', 'set', 'pay.charge', '--risk', 'high'],
    ['feature', 'check', 'pay.charge', '--add', 'Refunds once'],
    ['ticket', 'add', 'Refund the card once'],
    ['ticket', 'start', 'T-1'],
    ['ticket', 'drop', 'T-1', '--reason', 'not needed'],
    ['module', 'add', 'pay', '--about', 'Payments', '--files', 'src/pay/**', '--decision', rec.id],
    ['scope', 'widen', 'src/x/**', '--reason', 'needed'],
    ['scope', 'clear'],
    ['summary', 'set', '--file', path.join(dir, 'summary.md')],
    ['config', 'set', 'gate', 'observe'],
    ['ci', 'github'],
    ['adopted'],
    ['propose', '--reason', 'why', '--', 'scope', 'widen', 'src/x/**', '--reason', 'needed'],
  ];
  return { dir, writes };
}

test('--help or -h anywhere prints the command\'s usage and writes nothing', async () => {
  const { dir, writes } = await ready();
  const before = snapshot(dir);
  for (const args of writes) {
    for (const asked of [[...args, '--help'], [...args, '-h'], [args[0], '--help', ...args.slice(1)]]) {
      const r = await keel(dir, asked);
      assert.equal(r.code, 0, `${asked.join(' ')}: ${r.err}`);
      assert.match(r.out, new RegExp(`^  keel (${args[0]}|scope)\\b`), asked.join(' '));
      assert.deepEqual(snapshot(dir), before, asked.join(' '));
    }
  }
});

test('an unknown option is refused before anything is written', async () => {
  const { dir, writes } = await ready();
  const before = snapshot(dir);
  for (const args of writes) {
    for (const extra of [['--nope'], ['--dry-run', 'yes'], ['--nope=1'], ...(args[0] === 'propose' ? [] : [['-n']])]) {
      const r = await keel(dir, [...args, ...extra]);
      assert.equal(r.code, 1, args.join(' '));
      assert.match(r.err, /^keel: Unknown option -/);
      assert.match(r.err, /Nothing was done\.\n {2}keel /);
      assert.deepEqual(snapshot(dir), before, args.join(' '));
    }
  }
  // Without the extra option the same commands do write, so the checks above mean something.
  for (const args of writes.slice(0, 3)) {
    assert.equal((await keel(dir, args)).code, 0, args.join(' '));
    assert.notDeepEqual(snapshot(dir), before);
  }
});

test('usage is the command\'s own, with its continuation lines; no project is needed', async () => {
  const none = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'keel-none-'));
  const renumber = (await keel(none, ['decision', 'renumber', '--help'])).out;
  assert.match(renumber, /^ {2}keel decision renumber <RECORD FILE>/);
  assert.equal(renumber.trim().split('\n').length, 1);
  assert.match((await keel(none, ['decision', 'new', '-h'])).out, /--supersedes ID/);
  assert.match((await keel(none, ['ticket', 'done', '-h'])).out, /^ {2}keel ticket start .*done <T-n>/);
  assert.match((await keel(none, ['reject', '--help'])).out, /^ {2}keel apply .*reject/);
  assert.match((await keel(none, ['help', 'decision', 'renumber'])).out, /^ {2}keel decision renumber/);
  assert.match((await keel(none, ['init', '--help'])).out, /^ {2}keel init/);
  assert.deepEqual(fs.readdirSync(none), []);
  assert.match((await keel(none, ['--help'])).out, /keel hook guard/);
});

test('every option the help names is accepted by its command', async () => {
  const help = (await keel('/tmp', ['help'])).out;
  let block = '';
  const blocks = [];
  for (const l of help.split('\n')) {
    if (l.startsWith('  keel ')) { block = l; blocks.push(block); } else if (/^ {4,}\S/.test(l)) blocks[blocks.length - 1] += ` ${l.trim()}`;
  }
  let seen = 0;
  for (const b of blocks) {
    const [, cmd, sub] = /^ {2}keel ([\w-]+)(?: ([\w-]+))?/.exec(b);
    if (cmd === 'version' || cmd === 'hook') continue;
    const words = [sub, ...[...b.matchAll(/\| ([a-z]+)\b/g)].map((m) => m[1])];
    const known = new Set(words.flatMap((w) => optionsOf(cmd, w) ?? []).concat(/\| reject/.test(b) ? optionsOf('reject') : []));
    for (const [, o] of b.replace(/ {3}\(.*$/, '').matchAll(/--([a-z][a-z-]*)/g)) { seen++; assert.ok(known.has(o), `--${o} in: ${b}`); }
  }
  assert.ok(seen > 80, String(seen));
});
