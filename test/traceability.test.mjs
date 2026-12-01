import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { decision, keel, productQuestion, project, read, write } from './helpers.mjs';

async function verifiedFeature(dir, id, folder) {
  await keel(dir, ['feature', 'add', id, '--title', `Feature ${id}`, '--status', 'building', '--files', `src/${folder}/**`]);
  await keel(dir, ['feature', 'check', id, '--add', 'It does the one thing it promises']);
  write(dir, `src/${folder}/a.test.ts`, `// Covers: ${id}#1\ntest('one', () => {});\n`);
  write(dir, `src/${folder}/a.ts`, 'export const a = 1;\n');
  const r = await keel(dir, ['feature', 'verified', id, '--command', 'npm test']);
  if (r.code !== 0) throw new Error(r.err);
}

test('every id in a "Decision: A, B" list is checked and counts as cited', async () => {
  const dir = await project();
  await decision(dir);
  write(dir, 'src/a.ts', '// Decision: P-001, P-404\nexport const x = 1;\n');
  assert.match((await keel(dir, ['check'])).out, /src\/a\.ts:1: cites P-404, which does not exist/);
  write(dir, 'src/a.ts', 'export const x = 1;\n');

  await keel(dir, ['decision', 'new', '--area', 'P', '--title', 'Bookings are cached in Redis', '--kind', 'engineering', '--by', 'lead', '--status', 'accepted', '--decision', 'Cache in Redis.']);
  await verifiedFeature(dir, 'booking.list', 'bookings');
  await keel(dir, ['feature', 'set', 'booking.list', '--decision', 'P-001,P-002']);
  write(dir, 'src/bookings/a.ts', '// Decision: P-001, P-002\nexport const a = 1;\n');
  await keel(dir, ['feature', 'verified', 'booking.list', '--command', 'npm test']);
  const r = await keel(dir, ['feature', 'set', 'booking.list', '--status', 'built']);
  assert.equal(r.code, 0, r.err);
});

test('code naming a question warns once it is answered, and fails when the question never existed', async () => {
  const dir = await project();
  await keel(dir, productQuestion);
  write(dir, 'src/refund.ts', '// Default until Q-1 is answered.\nexport const refund = 0.5;\n');
  let r = await keel(dir, ['check']);
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /Q-1/);

  await keel(dir, ['decision', 'new', '--area', 'D', '--title', 'Renters get half back late', '--kind', 'product', '--by', 'owner', '--status', 'accepted', '--decision', '50%.', '--quote', '50% refund']);
  await keel(dir, ['question', 'answer', '1', '--answer', 'A', '--by', 'owner', '--decision', 'D-001']);
  r = await keel(dir, ['check']);
  assert.match(r.out, /src\/refund\.ts:1: names Q-1, which is no longer open; cite D-001 instead/);
  assert.equal((await keel(dir, ['check', '--strict'])).code, 1);

  write(dir, 'src/refund.ts', '// See Q-9.\nexport const tier = "Q-7"; const x = 1; // plain code\n');
  r = await keel(dir, ['check']);
  assert.equal(r.code, 0);
  assert.match(r.out, /src\/refund\.ts:1: names Q-9, which was never asked/);
  assert.doesNotMatch(r.out, /Q-7/);
});

test('verified --stale verifies again only the features whose files changed', async () => {
  const dir = await project();
  await verifiedFeature(dir, 'booking.cancel', 'bookings');
  await verifiedFeature(dir, 'payment.refund', 'payments');
  write(dir, 'src/payments/a.ts', 'export const a = 2;\n');
  const r = await keel(dir, ['feature', 'verified', '--stale', '--command', 'npm test']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out).verified, ['payment.refund']);

  await keel(dir, ['feature', 'check', 'booking.cancel', '--add', 'A second promise without a test yet']);
  write(dir, 'src/bookings/a.ts', 'export const a = 3;\n');
  write(dir, 'src/payments/a.ts', 'export const a = 3;\n');
  const partial = await keel(dir, ['feature', 'verified', '--stale', '--command', 'npm test']);
  assert.equal(partial.code, 1);
  const out = JSON.parse(partial.out);
  assert.deepEqual(out.verified, ['payment.refund']);
  assert.equal(out.failed[0].feature, 'booking.cancel');
  assert.match(out.failed[0].problem, /checks without a test: #2/);
});

test('a verification keeps the evidence given with it', async () => {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'web.client', '--title', 'Browser client', '--files', 'public/**']);
  await keel(dir, ['feature', 'check', 'web.client', '--add', 'Two browsers hold a call']);
  write(dir, 'public/app.test.js', "// Covers: web.client#1\ntest('call', () => {});\n");
  const r = await keel(dir, ['feature', 'verified', 'web.client', '--command', 'npm test', '--evidence', 'screenshot: shots/call.png', '--evidence', 'two Chrome contexts held a call']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out).verified.evidence, ['screenshot: shots/call.png', 'two Chrome contexts held a call']);
});

test('an open important review finding blocks "built" until it is resolved; rejected ones do not', async () => {
  const dir = await project();
  await verifiedFeature(dir, 'auth.email', 'auth');
  const add = (extra) => keel(dir, ['review', 'add', '--feature', 'auth.email', '--where', 'src/auth/a.ts:1', ...extra]);
  assert.match((await add(['--severity', 'important', '--verdict', 'rejected', '--summary', 'Codes are not hashed'])).err, /--reason is required/);
  assert.equal((await add(['--severity', 'important', '--verdict', 'rejected', '--summary', 'Codes are not hashed', '--reason', 'They are hashed at line 9'])).code, 0);
  const r = await add(['--severity', 'important', '--verdict', 'confirmed', '--summary', 'A new code resets the wrong-try count']);
  assert.equal(JSON.parse(r.out).id, 'R-2');

  assert.match((await keel(dir, ['progress', 'auth.email'])).out, /open findings R-2/);
  assert.match((await keel(dir, ['feature', 'set', 'auth.email', '--status', 'built'])).err, /open review finding R-2/);
  assert.match((await keel(dir, ['review', 'resolve', 'R-2'])).err, /exactly one of --fixed/);
  assert.equal((await keel(dir, ['review', 'resolve', 'R-2', '--fixed', 'Limit 5 requests per hour'])).code, 0);
  assert.equal((await keel(dir, ['feature', 'set', 'auth.email', '--status', 'built'])).code, 0);
  assert.match((await keel(dir, ['review', 'list'])).out, /R-2 fixed .*→ fixed: Limit 5 requests per hour/);
});

test('review findings are written by the CLI only: the guard blocks hand edits', async () => {
  const dir = await project();
  const path = await import('node:path');
  const input = JSON.stringify({ cwd: dir, tool_name: 'Write', tool_input: { file_path: path.join(dir, '.keel/reviews.json') } });
  const r = await keel(dir, ['hook', 'guard'], input);
  assert.equal(r.code, 2);
  assert.match(r.err, /written by the keel CLI only/);
});

test('a superseded decision linked to a feature does not need a citation; its replacement does', async () => {
  const dir = await project();
  await verifiedFeature(dir, 'booking.list', 'bookings');
  await keel(dir, ['decision', 'new', '--area', 'P', '--title', 'Bookings are cached in memory', '--kind', 'engineering', '--by', 'lead', '--status', 'accepted', '--decision', 'Memory.']);
  await keel(dir, ['decision', 'new', '--area', 'P', '--title', 'Bookings are cached in Redis', '--kind', 'engineering', '--by', 'lead', '--status', 'accepted', '--decision', 'Redis.', '--supersedes', 'P-001']);
  await keel(dir, ['feature', 'set', 'booking.list', '--decision', 'P-001,P-002']);
  write(dir, 'src/bookings/a.ts', '// Decision: P-002\nexport const a = 1;\n');
  await keel(dir, ['feature', 'verified', 'booking.list', '--command', 'npm test']);
  const r = await keel(dir, ['feature', 'set', 'booking.list', '--status', 'built']);
  assert.equal(r.code, 0, r.err);
});

test('removing a check drops its test link; a link left without its check is removed by number', async () => {
  const dir = await project();
  await verifiedFeature(dir, 'orders.list', 'orders');
  assert.equal((await keel(dir, ['feature', 'set', 'orders.list', '--remove-check', '1'])).code, 0);
  assert.equal(JSON.parse(read(dir, '.keel/features.json'))['orders.list'].links?.['1'], undefined);

  // A link a check removed before 0.10.1 left behind.
  const file = path.join(dir, '.keel/features.json');
  const features = JSON.parse(fs.readFileSync(file, 'utf8'));
  features['orders.list'].links = { 7: 'src/orders/a.test.ts' };
  fs.writeFileSync(file, JSON.stringify(features, null, 2));
  assert.equal((await keel(dir, ['feature', 'set', 'orders.list', '--remove-check', '7'])).code, 0);
  assert.deepEqual(JSON.parse(read(dir, '.keel/features.json'))['orders.list'].links, {});
  assert.match((await keel(dir, ['feature', 'set', 'orders.list', '--remove-check', '7'])).err, /has no check #7/);
});

test('a verification stays current when keel rewrites its own docs, and --remove-files narrows a feature', async () => {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'pay.connect', '--title', 'Pay', '--status', 'building', '--files', 'src/pay/**,docs/**']);
  await keel(dir, ['feature', 'check', 'pay.connect', '--add', 'It connects the payment account']);
  write(dir, 'src/pay/a.test.ts', "// Covers: pay.connect#1\ntest('one', () => {});\n");
  assert.equal((await keel(dir, ['feature', 'verified', 'pay.connect', '--command', 'npm test'])).code, 0);
  assert.equal((await keel(dir, productQuestion)).code, 0);
  const set = await keel(dir, ['feature', 'set', 'pay.connect', '--status', 'built']);
  assert.equal(set.code, 0, set.err);
  assert.doesNotMatch((await keel(dir, ['progress', 'pay.connect'])).out, /stale/);

  assert.equal((await keel(dir, ['feature', 'set', 'pay.connect', '--remove-files', 'docs/**'])).code, 0);
  assert.deepEqual(JSON.parse(read(dir, '.keel/features.json'))['pay.connect'].files, ['src/pay/**']);
  assert.match((await keel(dir, ['feature', 'set', 'pay.connect', '--remove-files', 'apps/**'])).err, /does not own apps\/\*\*/);
});

test('a brace glob is one glob: its commas do not split it', async () => {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'crm.contacts', '--title', 'Contacts', '--files', 'src/crm/**']);
  await keel(dir, ['scope', 'start', 'crm.contacts']);
  const r = await keel(dir, ['scope', 'widen', 'packages/{db/**,api/**},lib/x.ts', '--reason', 'schema and api']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(read(dir, '.keel/scope.json')).files, ['src/crm/**', 'packages/{db/**,api/**}', 'lib/x.ts']);
});
