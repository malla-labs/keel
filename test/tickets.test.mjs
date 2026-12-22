import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { keel, productQuestion, project, read, write } from './helpers.mjs';

/** Runs `fn` as the git user `email`, then restores the environment. */
async function as(email, fn) {
  const before = { name: process.env.GIT_AUTHOR_NAME, email: process.env.GIT_AUTHOR_EMAIL };
  process.env.GIT_AUTHOR_NAME = email.split('@')[0];
  process.env.GIT_AUTHOR_EMAIL = email;
  try { return await fn(); } finally {
    for (const [k, v] of [['GIT_AUTHOR_NAME', before.name], ['GIT_AUTHOR_EMAIL', before.email]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

const out = async (dir, args) => {
  const r = await keel(dir, args);
  if (r.code !== 0) throw new Error(`keel ${args.join(' ')}: ${r.err}`);
  return JSON.parse(r.out);
};

async function feature() {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel a booking', '--status', 'building', '--files', 'src/bookings/**']);
  return dir;
}

const HALF = 'Cancel 24 to 48 hours before pickup refunds 50%';
const tested = (dir, ...refs) => write(dir, 'src/bookings/cancel.test.ts', refs.map((r, i) => `// Covers: ${r}\ntest('t${i}', () => {});\n`).join(''));

test('a ticket with a feature and acceptance lines is ready, and its lines become the feature\'s checks', async () => {
  const dir = await feature();
  const t = await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  assert.deepEqual(t, { id: 'T-1', status: 'ready', checks: ['booking.cancel#1'], added: ['booking.cancel#1'] });
  assert.equal(JSON.parse(read(dir, '.keel/features.json'))['booking.cancel'].checks['1'], HALF);
  // The same line again reuses the check instead of adding a twin.
  const again = await out(dir, ['ticket', 'add', 'Show the refund before confirming', '--feature', 'booking.cancel', '--accept', HALF]);
  assert.deepEqual([again.checks, again.added], [['booking.cancel#1'], undefined]);
  assert.equal(read(dir, '.keel/history.jsonl').match(/"type":"feature.check"/g).length, 1);
});

test('without a feature or what proves it, a ticket is a draft; a draft cannot start until promoted', async () => {
  const dir = await feature();
  const t = await out(dir, ['ticket', 'add', 'Maybe show a countdown before pickup']);
  assert.equal(t.status, 'draft');
  assert.match(t.missing.join('\n'), /names no feature/);
  assert.match((await keel(dir, ['ticket', 'start', 'T-1'])).err, /T-1 is a draft[\s\S]*keel ticket promote T-1/);
  assert.match((await keel(dir, ['ticket', 'promote', 'T-1', '--feature', 'booking.cancel'])).err, /cannot be ready yet:\n- it has no acceptance line/);
  assert.deepEqual(await out(dir, ['ticket', 'promote', 'T-1', '--feature', 'booking.cancel', '--accept', 'The booking page shows hours left before pickup']), { id: 'T-1', status: 'ready', checks: ['booking.cancel#1'], added: ['booking.cancel#1'] });
});

test('a bug needs a new acceptance line; a debt names existing checks and adds none', async () => {
  const dir = await feature();
  await keel(dir, ['feature', 'check', 'booking.cancel', '--add', 'Early cancel refunds everything']);
  assert.equal((await out(dir, ['ticket', 'add', 'Late cancel refunds nothing by mistake', '--kind', 'bug', '--feature', 'booking.cancel', '--check', 'booking.cancel#1'])).status, 'draft');
  assert.match((await keel(dir, ['ticket', 'promote', 'T-1'])).err, /a bug ticket adds at least one acceptance line/);
  assert.equal((await out(dir, ['ticket', 'promote', 'T-1', '--accept', HALF])).status, 'ready');
  assert.match((await keel(dir, ['ticket', 'add', 'Split the refund module', '--kind', 'debt', '--feature', 'booking.cancel', '--accept', 'Something new happens'])).out, /a debt ticket changes no behaviour/);
  assert.equal((await out(dir, ['ticket', 'add', 'Split the refund module in two', '--kind', 'debt', '--feature', 'booking.cancel', '--check', '#1'])).status, 'ready');
  assert.match((await keel(dir, ['ticket', 'add', 'Check of another feature', '--feature', 'booking.cancel', '--check', 'payments.refund#1'])).err, /belongs to payments\.refund/);
});

test('starting a ticket opens its feature\'s scope; one ticket at a time; another person\'s needs --take', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  await out(dir, ['ticket', 'add', 'Refund all more than 48 hours before', '--feature', 'booking.cancel', '--accept', 'Cancel more than 48 hours before pickup refunds 100%']);
  await as('bob@x.io', async () => {
    const r = await out(dir, ['ticket', 'start', 'T-1']);
    assert.equal(r.scopeStarted, true);
    assert.equal(JSON.parse(read(dir, '.keel/scope.json')).feature, 'booking.cancel');
    assert.match((await keel(dir, ['ticket', 'start', 'T-2'])).err, /You already have T-1 in progress/);
  });
  await as('ana@x.io', async () => {
    assert.match((await keel(dir, ['ticket', 'start', 'T-1'])).err, /T-1 is held by bob <bob@x\.io>/);
    assert.match((await keel(dir, ['ticket', 'stop', 'T-1'])).err, /only they put it back/);
    assert.equal((await keel(dir, ['ticket', 'start', 'T-1', '--take'])).code, 0);
    assert.equal((await out(dir, ['ticket', 'stop', 'T-1'])).status, 'ready');
  });
  const types = read(dir, '.keel/history.jsonl').trim().split('\n').map((l) => JSON.parse(l).type);
  assert.deepEqual(types.filter((t) => t.startsWith('ticket.')), ['ticket.add', 'ticket.add', 'ticket.start', 'ticket.start', 'ticket.stop']);
});

test('done is refused until every check of the ticket has a test and the verification is current', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  assert.match((await keel(dir, ['ticket', 'done', 'T-1'])).err, /T-1 is ready; only a ticket in progress is done/);
  await out(dir, ['ticket', 'start', 'T-1']);
  let r = await keel(dir, ['ticket', 'done', 'T-1']);
  assert.match(r.err, /booking\.cancel#1 has no test[\s\S]*booking\.cancel has no verification/);
  tested(dir, 'booking.cancel#1');
  await out(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test']);
  write(dir, 'src/bookings/cancel.ts', 'export const changed = 1;\n');
  assert.match((await keel(dir, ['ticket', 'done', 'T-1'])).err, /verification is stale/);
  await out(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test']);
  assert.deepEqual(await out(dir, ['ticket', 'done', 'T-1']), { id: 'T-1', status: 'done', checks: ['booking.cancel#1'] });
  const store = JSON.parse(read(dir, '.keel/tickets.json'));
  assert.deepEqual([store.open.length, store.closed[0].status], [0, 'done']);
});

test('checks of tickets not started yet do not stop a verification; built still needs them', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  await out(dir, ['ticket', 'add', 'Refund nothing under 24 hours', '--feature', 'booking.cancel', '--accept', 'Cancel under 24 hours before pickup refunds nothing']);
  await out(dir, ['ticket', 'start', 'T-1']);
  tested(dir, 'booking.cancel#1');
  await out(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test']);
  assert.equal((await out(dir, ['ticket', 'done', 'T-1'])).status, 'done');
  assert.match((await keel(dir, ['feature', 'set', 'booking.cancel', '--status', 'built'])).err, /checks without a test: #2/);
  // Once started, its check is no longer pending: verifying needs its test.
  await out(dir, ['ticket', 'start', 'T-2']);
  assert.match((await keel(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test'])).err, /checks without a test: #2/);
});

test('a done ticket whose check loses its test fails check', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  await out(dir, ['ticket', 'start', 'T-1']);
  tested(dir, 'booking.cancel#1');
  await out(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test']);
  await out(dir, ['ticket', 'done', 'T-1']);
  assert.equal((await keel(dir, ['check'])).code, 0);
  fs.rmSync(path.join(dir, 'src/bookings/cancel.test.ts'));
  const r = await keel(dir, ['check']);
  assert.equal(r.code, 1);
  assert.match(r.out, /T-1: was done with booking\.cancel#1 proven, and no test covers it now/);
});

test('blocked is computed: a ticket waits on unfinished tickets and open questions', async () => {
  const dir = await feature();
  await keel(dir, [...productQuestion, '--feature', 'booking.cancel']);
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  await out(dir, ['ticket', 'add', 'Show the refund before confirming', '--feature', 'booking.cancel', '--accept', 'The cancel page shows the refund amount', '--after', 'T-1', '--after', 'Q-1']);
  assert.deepEqual(JSON.parse((await keel(dir, ['ticket', 'show', 'T-2'])).out).blockedBy, ['T-1', 'Q-1']);
  assert.match((await keel(dir, ['ticket', 'list'])).out, /T-2 ready .* waits on T-1, Q-1/);
  assert.match((await keel(dir, ['ticket', 'start', 'T-2'])).err, /waits on T-1, which is not done/);
  await keel(dir, ['question', 'answer', '1', '--answer', 'A', '--by', 'owner']);
  assert.deepEqual(JSON.parse((await keel(dir, ['ticket', 'show', 'T-2'])).out).blockedBy, ['T-1']);
  assert.match((await keel(dir, ['ticket', 'add', 'Waits on nothing real', '--after', 'T-9'])).err, /T-9 does not exist/);
});

test('ranking is the owner\'s: the guard refuses it for Claude, and the queue follows the rank', async () => {
  const dir = await feature();
  for (const n of [1, 2, 3]) await out(dir, ['ticket', 'add', `Ticket number ${n} of three`, '--feature', 'booking.cancel', '--accept', `Behaviour number ${n} holds`]);
  const guard = await keel(dir, ['hook', 'guard'], JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command: 'keel ticket rank T-3 1' } }));
  assert.equal(guard.code, 2);
  assert.match(guard.err, /ranking tickets are the owner's acts/);
  assert.equal((await keel(dir, ['propose', '--reason', 'the owner asked for it first', '--', 'ticket', 'rank', 'T-3', '1'])).code, 0);
  await out(dir, ['ticket', 'rank', 'T-3', '1']);
  assert.match((await keel(dir, ['ticket', 'rank', 'T-2', 'soon'])).err, /whole number from 1/);
  const { loadTickets, queue } = await import('../src/tickets.mjs');
  const { loadProject } = await import('../src/config.mjs');
  assert.deepEqual(queue(loadTickets(loadProject(dir))).map((t) => t.id), [3, 1, 2]);
});

test('a ticket from the owner\'s answer is the owner\'s to drop; others need only a reason', async () => {
  const dir = await project(['--owner', 'Ana <ana@x.io>']);
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel a booking']);
  await keel(dir, [...productQuestion, '--feature', 'booking.cancel']);
  await as('ana@x.io', () => keel(dir, ['question', 'answer', '1', '--answer', 'A', '--by', 'Ana', '--work', 'Add the 50% band to the refund calculator']));
  await out(dir, ['ticket', 'add', 'Maybe show a countdown before pickup']);
  await as('bob@x.io', async () => {
    assert.match((await keel(dir, ['ticket', 'drop', 'T-1', '--reason', 'not needed'])).err, /only the owner drops it/);
    assert.match((await keel(dir, ['ticket', 'drop', 'T-1', '--reason', 'not needed', '--by', 'Ana'])).err, /git identity is bob@x\.io/);
    assert.match((await keel(dir, ['ticket', 'drop', 'T-2'])).err, /--reason is required/);
    assert.equal((await out(dir, ['ticket', 'drop', 'T-2', '--reason', 'out of scope this year'])).status, 'dropped');
  });
  await as('ana@x.io', async () => assert.equal((await out(dir, ['ticket', 'drop', 'T-1', '--reason', 'we changed our mind', '--by', 'Ana'])).status, 'dropped'));
});

test('an answer with work makes a ticket from it: ready with acceptance lines, else a draft', async () => {
  const dir = await feature();
  await keel(dir, [...productQuestion, '--feature', 'booking.cancel']);
  const a = await out(dir, ['question', 'answer', '1', '--answer', 'A', '--by', 'owner', '--work', 'Add the 50% band to the refund calculator', '--accept', HALF]);
  assert.equal(a.ticket, 'T-1');
  const t = JSON.parse((await keel(dir, ['ticket', 'show', 'T-1'])).out);
  assert.deepEqual([t.status, t.from, t.checks], ['ready', 'Q-1', ['booking.cancel#1']]);
  await keel(dir, ['question', 'add', '--kind', 'engineering', '--question', 'Which queue carries refund jobs?', '--blocks', 'Refunds run in the background.', '--option', '*Postgres table', '--option', 'Redis', '--default', 'A table.']);
  await out(dir, ['question', 'answer', '2', '--answer', 'A', '--by', 'lead', '--work', 'Create the refund jobs table', '--feature', 'booking.cancel']);
  assert.equal(JSON.parse((await keel(dir, ['ticket', 'show', 'T-2'])).out).status, 'draft');
  assert.match(read(dir, 'docs/decisions/RESOLUTIONS_2026-11-25.md'), /\| Q-1 \|.*\| owner \| Ticket \|/);
});

test('a confirmed important finding opens a bug draft; answering the finding drops it', async () => {
  const dir = await feature();
  const add = (summary) => out(dir, ['review', 'add', '--feature', 'booking.cancel', '--severity', 'important', '--verdict', 'confirmed', '--summary', summary]);
  assert.equal((await add('Refund ignores the pickup time zone')).ticket, 'T-1');
  const t = JSON.parse((await keel(dir, ['ticket', 'show', 'T-1'])).out);
  assert.deepEqual([t.kind, t.status, t.from], ['bug', 'draft', 'R-1']);
  assert.equal((await out(dir, ['review', 'add', '--feature', 'booking.cancel', '--severity', 'nit', '--verdict', 'confirmed', '--summary', 'Rename the refund variable'])).ticket, undefined);
  await add('Refund rounds to whole dollars');
  assert.deepEqual((await out(dir, ['review', 'resolve', 'R-3', '--answered', 'rounding is the owner\'s rule'])).dropped, ['T-2']);
  // A fixed finding leaves its ticket for `ticket done`, which needs the finding resolved first.
  await out(dir, ['ticket', 'promote', 'T-1', '--accept', 'The refund uses the pickup location\'s time zone']);
  await out(dir, ['ticket', 'start', 'T-1']);
  tested(dir, 'booking.cancel#1');
  await out(dir, ['feature', 'verified', 'booking.cancel', '--command', 'npm test']);
  assert.match((await keel(dir, ['ticket', 'done', 'T-1'])).err, /R-1 is still open/);
  await out(dir, ['review', 'resolve', 'R-1', '--fixed', 'uses the pickup zone']);
  assert.equal((await out(dir, ['ticket', 'done', 'T-1'])).status, 'done');
});

test('superseding a rule opens a draft on each feature that cites the old one', async () => {
  const dir = await feature();
  await keel(dir, ['decision', 'new', '--area', 'P', '--title', 'Refunds are computed in cents', '--kind', 'engineering', '--by', 'lead', '--status', 'accepted', '--decision', 'Cents.']);
  await keel(dir, ['feature', 'set', 'booking.cancel', '--decision', 'P-001']);
  const r = await out(dir, ['decision', 'new', '--area', 'P', '--title', 'Refunds are computed in minor units', '--kind', 'engineering', '--by', 'lead', '--status', 'accepted', '--decision', 'Minor units.', '--supersedes', 'P-001']);
  assert.deepEqual(r.tickets, ['T-1']);
  const t = JSON.parse((await keel(dir, ['ticket', 'show', 'T-1'])).out);
  assert.deepEqual([t.title, t.status, t.from], ['Bring booking.cancel to P-002, which replaces P-001', 'draft', 'P-002']);
});

test('the work lists of keel before 0.12 become draft tickets once', async () => {
  const dir = await feature();
  const f = JSON.parse(read(dir, '.keel/features.json'));
  f['booking.cancel'].work = [{ text: 'Add the 50% band', from: 'Q-1', added: '2026-11-20' }];
  write(dir, '.keel/features.json', JSON.stringify(f));
  const r = await keel(dir, ['ticket', 'list']);
  assert.match(r.err, /work lists became draft tickets T-1/);
  assert.match(r.out, /T-1 draft {3}task Add the 50% band {2}\(booking\.cancel · from Q-1\)/);
  assert.equal('work' in JSON.parse(read(dir, '.keel/features.json'))['booking.cancel'], false);
  assert.doesNotMatch((await keel(dir, ['ticket', 'list'])).err, /became draft tickets/);
  assert.match(read(dir, '.keel/history.jsonl'), /"type":"ticket.migrate","tickets":\["T-1"\]/);
});

test('tickets added on two branches merge without conflict; theirs are renumbered', async () => {
  const { mergeStore } = await import('../src/team.mjs');
  const t = (id, uid, status = 'draft') => ({ id, uid, kind: 'task', title: uid, status, checks: [], after: [] });
  const base = { lastId: 1, open: [t(1, 'a')], closed: [] };
  const ours = { lastId: 2, open: [t(1, 'a'), t(2, 'b')], closed: [] };
  const theirs = { lastId: 2, open: [t(2, 'c')], closed: [t(1, 'a', 'done')] };
  const { merged, renumbered } = mergeStore('tickets', base, ours, theirs);
  assert.deepEqual(merged.open.map((x) => [x.id, x.uid]), [[2, 'b'], [3, 'c']]);
  assert.deepEqual(merged.closed.map((x) => [x.id, x.uid, x.status]), [[1, 'a', 'done']]);
  assert.deepEqual(renumbered, [{ from: 2, to: 3 }]);
  const { storeKind } = await import('../src/team.mjs');
  assert.equal(storeKind('.keel/tickets.json'), 'tickets');
});

test('tickets.json is written by the CLI only', async () => {
  const dir = await feature();
  const ev = (tool) => JSON.stringify({ cwd: dir, ...tool });
  assert.equal((await keel(dir, ['hook', 'guard'], ev({ tool_name: 'Write', tool_input: { file_path: path.join(dir, '.keel/tickets.json'), content: '{}' } }))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], ev({ tool_name: 'Bash', tool_input: { command: 'echo {} > .keel/tickets.json' } }))).code, 2);
});

test('check reports a ticket that points at nothing', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  const store = JSON.parse(read(dir, '.keel/tickets.json'));
  store.open[0].after = ['T-7'];
  store.open[0].checks.push('booking.cancel#9');
  write(dir, '.keel/tickets.json', JSON.stringify(store));
  const r = await keel(dir, ['check']);
  assert.match(r.out, /T-1: waits on T-7, which does not exist/);
  assert.match(r.out, /T-1: names check booking\.cancel#9, which does not exist/);
});

test('starting your own ticket again reopens its scope after a clear', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  await out(dir, ['ticket', 'start', 'T-1']);
  await out(dir, ['scope', 'clear']);
  assert.match((await keel(dir, ['check'])).out, /T-1: is in progress \(yours\) but the scope of booking\.cancel is not open/);
  const r = await out(dir, ['ticket', 'start', 'T-1']);
  assert.deepEqual([r.already, r.scopeStarted], [true, true]);
  assert.equal(JSON.parse(read(dir, '.keel/scope.json')).feature, 'booking.cancel');
  assert.doesNotMatch((await keel(dir, ['check'])).out, /is not open/);
  // Open already: nothing changes, and no second ticket.start is logged.
  assert.equal((await out(dir, ['ticket', 'start', 'T-1'])).scopeStarted, undefined);
  const types = read(dir, '.keel/history.jsonl').trim().split('\n').map((l) => JSON.parse(l).type);
  assert.deepEqual(types.filter((t) => t === 'ticket.start' || t === 'scope.start'), ['scope.start', 'ticket.start', 'scope.start']);
});

test('ticket set changes an open ticket: new lines become checks, a removed check leaves it, the last stays', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  await out(dir, ['ticket', 'start', 'T-1']);
  const r = await out(dir, ['ticket', 'set', 'T-1', '--accept', 'The half refund is rounded down to the cent', '--title', 'Refund half, rounded down, between 24 and 48 hours']);
  assert.deepEqual([r.checks, r.added, r.changed], [['booking.cancel#1', 'booking.cancel#2'], ['booking.cancel#2'], ['title', 'checks']]);
  // A check dropped from the feature mid-ticket is dropped from the ticket too.
  await out(dir, ['feature', 'set', 'booking.cancel', '--remove-check', '2']);
  assert.match((await keel(dir, ['check'])).out, /T-1: names check booking\.cancel#2, which does not exist/);
  assert.deepEqual((await out(dir, ['ticket', 'set', 'T-1', '--remove-check', '#2'])).removed, ['booking.cancel#2']);
  assert.match((await keel(dir, ['ticket', 'set', 'T-1', '--remove-check', 'booking.cancel#1'])).err, /would name no check/);
  assert.match((await keel(dir, ['ticket', 'set', 'T-1'])).err, /Nothing to change/);
  await as('bob@x.io', async () => assert.match((await keel(dir, ['ticket', 'set', 'T-1', '--title', 'Someone else renames it'])).err, /only they change it/));
  assert.match(read(dir, '.keel/history.jsonl'), /"type":"ticket.set","id":"T-1","changed":\["checks"\],"removed":\["booking.cancel#2"\]/);
});

test('ticket set: a draft keeps new lines until promoted; waits can be added and removed; closed tickets stay', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Maybe show a countdown before pickup']);
  await out(dir, ['ticket', 'set', 'T-1', '--accept', 'The booking page shows the hours left before pickup']);
  assert.deepEqual(JSON.parse((await keel(dir, ['ticket', 'show', 'T-1'])).out).accept, ['The booking page shows the hours left before pickup']);
  assert.deepEqual((await out(dir, ['ticket', 'promote', 'T-1', '--feature', 'booking.cancel'])).checks, ['booking.cancel#1']);
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  assert.match((await keel(dir, ['ticket', 'set', 'T-1', '--after', 'T-1'])).err, /cannot wait on itself/);
  await out(dir, ['ticket', 'set', 'T-1', '--after', 'T-2']);
  assert.deepEqual(JSON.parse((await keel(dir, ['ticket', 'show', 'T-1'])).out).blockedBy, ['T-2']);
  await out(dir, ['ticket', 'set', 'T-1', '--remove-after', 'T-2']);
  assert.deepEqual(JSON.parse((await keel(dir, ['ticket', 'show', 'T-1'])).out).blockedBy, []);
  await out(dir, ['ticket', 'drop', 'T-2', '--reason', 'folded into T-1']);
  assert.match((await keel(dir, ['ticket', 'set', 'T-2', '--title', 'Back from the dead please'])).err, /only open tickets change/);
});

test('a feature that takes new files while its scope is open widens that scope too', async () => {
  const dir = await feature();
  await out(dir, ['ticket', 'add', 'Refund half between 24 and 48 hours', '--feature', 'booking.cancel', '--accept', HALF]);
  await out(dir, ['ticket', 'start', 'T-1']);
  const r = await out(dir, ['feature', 'set', 'booking.cancel', '--files', 'src/refunds/**', '--reason', 'cancel owns the refund rules']);
  assert.deepEqual(r.scopeAdded, ['src/refunds/**']);
  assert.deepEqual(JSON.parse(read(dir, '.keel/scope.json')).files, ['src/bookings/**', 'src/refunds/**']);
  const ev = JSON.stringify({ cwd: dir, tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src/refunds/rules.ts'), content: 'export const x = 1;\n' } });
  assert.equal((await keel(dir, ['hook', 'guard'], ev)).code, 0);
  await keel(dir, ['feature', 'add', 'payments.refund', '--title', 'Refund a payment', '--files', 'src/payments/**']);
  assert.equal((await out(dir, ['feature', 'set', 'payments.refund', '--files', 'src/payouts/**', '--reason', 'payouts too'])).scopeAdded, undefined);
});

test('a draft without a feature can be dropped, and check accepts it', async () => {
  const dir = await project();
  await keel(dir, ['ticket', 'add', 'Refund the card once']);
  assert.equal((await keel(dir, ['ticket', 'drop', 'T-1', '--reason', 'not needed'])).code, 0);
  const r = await keel(dir, ['check']);
  assert.doesNotMatch(r.out, /names no feature/);
  assert.equal(r.code, 0, r.out);
});
