import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keel, project, read, write } from './helpers.mjs';

async function feature() {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel a booking', '--status', 'building', '--files', 'src/bookings/**']);
  await keel(dir, ['feature', 'check', 'booking.cancel', '--add', 'Early cancel refunds everything']);
  await keel(dir, ['feature', 'check', 'booking.cancel', '--add', 'Late cancel refunds half']);
  return dir;
}

test('state shows work and proof apart: no blended percent', async () => {
  const dir = await feature();
  write(dir, 'src/bookings/cancel.test.ts', "// Covers: booking.cancel#1\ntest('early', () => {});\n");
  await keel(dir, ['ticket', 'add', 'Refund late cancels by half', '--feature', 'booking.cancel', '--check', '#2']);
  const v = JSON.parse((await keel(dir, ['state', '--json'])).out);
  assert.deepEqual(v.proof, { checks: 2, covered: 1 });
  assert.deepEqual(v.work, { done: 0, open: 1, drafts: 0 });
  assert.equal('percent' in v.features[0], false);
  assert.deepEqual(v.features[0].proof.uncovered, ['#2 Late cancel refunds half']);
  assert.deepEqual(v.next.map((t) => t.id), ['T-1']);
  const text = (await keel(dir, ['state', 'booking.cancel'])).out;
  assert.match(text, /booking\.cancel +building +work 0\/1 done +proof 1\/2 tested · not verified/);
  assert.match(text, /no test: #2 Late cancel refunds half/);
  assert.match(text, /Next up:\n {2}T-1 Refund late cancels by half \(booking\.cancel\)/);
});

test('keel progress still answers for one release, as keel state with a note', async () => {
  const dir = await feature();
  const r = await keel(dir, ['progress', '--json']);
  assert.equal(r.code, 0);
  assert.match(r.err, /`keel progress` is now `keel state`/);
  assert.deepEqual(JSON.parse(r.out).proof, { checks: 2, covered: 0 });
  assert.equal((await keel(dir, ['state', 'mark'])).code, 0);
});

test('a feature is verified only with a test per check and a clean check, and goes stale on change', async () => {
  const dir = await feature();
  write(dir, 'src/bookings/cancel.test.ts', "// Covers: booking.cancel#1\ntest('early', () => {});\n");
  assert.match((await keel(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test'])).err, /checks without a test: #2/);
  write(dir, 'src/bookings/cancel.test.ts', "// Covers: booking.cancel#1\ntest('early', () => {});\n// Covers: booking.cancel#2\ntest('late', () => {});\n");
  assert.match((await keel(dir, ['feature', 'verified', 'booking.cancel'])).err, /--command is required/);
  assert.equal((await keel(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test'])).code, 0);
  await keel(dir, ['feature', 'set', 'booking.cancel', '--status', 'built']);
  let f = JSON.parse((await keel(dir, ['state', '--json'])).out).features[0];
  assert.equal(f.proof.verified, 'yes');
  write(dir, 'src/bookings/cancel.ts', 'export const changed = 1;\n');
  f = JSON.parse((await keel(dir, ['state', '--json'])).out).features[0];
  assert.equal(f.proof.verified, 'stale');
  assert.match((await keel(dir, ['state'])).out, /proof 2\/2 tested · verified, now stale/);
});

test('every change is logged and counted per week; the log is CLI-only', async () => {
  const dir = await feature();
  await keel(dir, ['scope', 'start', 'booking.cancel']);
  await keel(dir, ['feature', 'set', 'booking.cancel', '--status', 'mocked']);
  const types = read(dir, '.keel/history.jsonl').trim().split('\n').map((l) => JSON.parse(l).type);
  assert.deepEqual(types, ['feature.add', 'feature.check', 'feature.check', 'scope.start', 'feature.status']);
  const p = JSON.parse((await keel(dir, ['state', '--json'])).out);
  assert.deepEqual(p.weekly, [{ week: '2026-W48', done: 0, built: 0, checks: 2, decisions: 0 }]);
  assert.equal(p.scope.feature, 'booking.cancel');
  const path = await import('node:path');
  const ev = JSON.stringify({ cwd: dir, tool_name: 'Write', tool_input: { file_path: path.join(dir, '.keel/history.jsonl') } });
  assert.equal((await keel(dir, ['hook', 'guard'], ev)).code, 2);
});

test('check keeps the work and proof in the state file current', async () => {
  const dir = await feature();
  write(dir, 'src/bookings/cancel.test.ts', "// Covers: booking.cancel#1\ntest('early', () => {});\n");
  await keel(dir, ['ticket', 'add', 'Refund late cancels by half', '--feature', 'booking.cancel', '--check', '#2']);
  await keel(dir, ['ticket', 'add', 'Maybe a countdown before pickup']);
  assert.equal((await keel(dir, ['check'])).code, 0);
  const state = read(dir, 'docs/STATE.md');
  assert.match(state, /\| `booking.cancel` Cancel a booking \| building \| 0\/1 done \| 1\/2 \| — \| — \|/);
  assert.match(state, /### Next up\n\n- T-1 Refund late cancels by half \(`booking.cancel`\)/);
  assert.match(state, /### Drafts\n\n- T-2 Maybe a countdown before pickup\n/);
  assert.doesNotMatch(state, /%/);
});

test('the brief names your ticket in progress, what is next and what is blocked', async () => {
  const dir = await feature();
  await keel(dir, ['ticket', 'add', 'Refund late cancels by half', '--feature', 'booking.cancel', '--check', '#2']);
  await keel(dir, ['ticket', 'add', 'Refund early cancels in full', '--feature', 'booking.cancel', '--check', '#1', '--after', 'T-1']);
  await keel(dir, ['ticket', 'start', 'T-1']);
  const b = (await keel(dir, ['brief'])).out;
  assert.match(b, /In progress \(yours\): T-1 Refund late cancels by half \(booking\.cancel\)/);
  assert.match(b, /Blocked: T-2 \(waits on T-1\)/);
  assert.doesNotMatch(b, /Progress:/);
});

test('the weekly pace counts only what happened after adoption', async () => {
  const dir = await feature();
  await keel(dir, ['adopted']);
  await keel(dir, ['feature', 'check', 'booking.cancel', '--add', 'A host cancel refunds everything']);
  const p = JSON.parse((await keel(dir, ['state', '--json'])).out);
  assert.deepEqual(p.weekly, [{ week: '2026-W48', done: 0, built: 0, checks: 1, decisions: 0 }]);
});

test('built is refused until every check is tested, verified and the code cites its decisions', async () => {
  const dir = await feature();
  await keel(dir, ['decision', 'new', '--area', 'P', '--title', 'Refunds are computed in cents', '--kind', 'engineering', '--by', 'lead', '--status', 'accepted', '--decision', 'x']);
  await keel(dir, ['feature', 'set', 'booking.cancel', '--decision', 'P-001']);
  let r = await keel(dir, ['feature', 'set', 'booking.cancel', '--status', 'built']);
  assert.equal(r.code, 1);
  assert.match(r.err, /checks without a test: #1, #2[\s\S]*no verification recorded/);
  write(dir, 'src/bookings/cancel.test.ts', "// Covers: booking.cancel#1\ntest('early', () => {});\n// Covers: booking.cancel#2\ntest('late', () => {});\n");
  write(dir, 'src/bookings/cancel.ts', 'export const x = 1;\n');
  await keel(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test']);
  r = await keel(dir, ['feature', 'set', 'booking.cancel', '--status', 'built']);
  assert.match(r.err, /decisions not cited in the feature's code: P-001/);
  write(dir, 'src/bookings/cancel.ts', '// Decision: P-001\nexport const x = 1;\n');
  assert.match((await keel(dir, ['feature', 'set', 'booking.cancel', '--status', 'built'])).err, /verification is stale/);
  await keel(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test']);
  assert.equal((await keel(dir, ['feature', 'set', 'booking.cancel', '--status', 'built'])).code, 0);
});

test('adding files to a feature needs a reason and is logged', async () => {
  const dir = await feature();
  assert.match((await keel(dir, ['feature', 'set', 'booking.cancel', '--files', 'src/payments/**'])).err, /needs --reason/);
  assert.equal((await keel(dir, ['feature', 'set', 'booking.cancel', '--files', 'src/payments/**', '--reason', 'cancel owns the refund call'])).code, 0);
  const last = read(dir, '.keel/history.jsonl').trim().split('\n').map((l) => JSON.parse(l)).pop();
  assert.deepEqual([last.type, last.added, last.reason], ['feature.files', ['src/payments/**'], 'cancel owns the refund call']);
});
