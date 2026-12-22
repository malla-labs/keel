import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { keel, productQuestion, project, read } from './helpers.mjs';

const KEEL = path.resolve('bin/keel');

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

test('on a team, only the owner\'s own git identity accepts product rules and answers product questions', async () => {
  const dir = await project(['--owner', 'Ana <ana@x.io>', '--session-owner']);
  const r = JSON.parse((await keel(dir, ['decision', 'new', '--area', 'D', '--title', 'Renters get half back late', '--kind', 'product', '--by', 'bob', '--decision', '50%.'])).out);
  await keel(dir, productQuestion);

  await as('bob@x.io', async () => {
    assert.match((await keel(dir, ['brief'])).out, /Owner: Ana\. The person in this session is not an owner \(their git identity matches no owner\)/);
    assert.match((await keel(dir, ['decision', 'accept', r.id, '--by', 'Ana', '--quote', 'yes'])).err, /Only Ana accepts a product rule, and this session's git identity is bob@x\.io, not ana@x\.io/);
    assert.match((await keel(dir, ['question', 'answer', '1', '--answer', 'A', '--by', 'Ana'])).err, /git identity is bob@x\.io/);
  });
  await as('ana@x.io', async () => {
    assert.match((await keel(dir, ['brief'])).out, /is the owner \(Ana, by git identity\)/);
    assert.equal((await keel(dir, ['decision', 'accept', r.id, '--by', 'Ana', '--quote', 'yes'])).code, 0);
    assert.equal((await keel(dir, ['question', 'answer', '1', '--answer', 'A', '--by', 'Ana'])).code, 0);
  });
});

test('two branches that both add a question and a check merge with no conflict; theirs are renumbered', async () => {
  const dir = await project();
  const env = { ...process.env, PATH: `${path.dirname(KEEL)}:${process.env.PATH}`, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r;
  };
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel a booking']);
  await keel(dir, ['githooks', 'install']);
  git('add', '-A');
  git('commit', '-qm', 'init');

  git('checkout', '-qb', 'other');
  await keel(dir, ['question', 'add', '--kind', 'engineering', '--question', 'Which queue carries refund jobs?', '--blocks', 'Refunds run in the background.', '--option', '*Postgres table', '--option', 'Redis', '--default', 'A table.']);
  await keel(dir, ['feature', 'check', 'booking.cancel', '--add', 'Late cancel refunds half']);
  git('add', '-A');
  git('commit', '-qm', 'other');

  git('checkout', '-q', 'main');
  await keel(dir, productQuestion);
  await keel(dir, ['feature', 'check', 'booking.cancel', '--add', 'Early cancel refunds everything']);
  git('add', '-A');
  git('commit', '-qm', 'main');

  const merge = git('merge', '-q', '--no-edit', 'other');
  assert.match(merge.stderr, /questions\.json: their #1 became #2/);
  const q = JSON.parse(read(dir, '.keel/questions.json'));
  assert.equal(q.lastId, 2);
  assert.deepEqual(q.open.map((x) => [x.id, x.kind]), [[1, 'product'], [2, 'engineering']]);
  const f = JSON.parse(read(dir, '.keel/features.json'))['booking.cancel'];
  assert.deepEqual(f.checks, { 1: 'Early cancel refunds everything', 2: 'Late cancel refunds half' });
  assert.match(read(dir, 'docs/decisions/OPEN_QUESTIONS.md'), /Q-2 · engineering/);
  assert.equal((await keel(dir, ['check'])).code, 0);
});

test('starting a scope records who holds the feature; others are refused unless they take it over', async () => {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel a booking', '--files', 'src/bookings/**']);
  await as('bob@x.io', async () => assert.equal((await keel(dir, ['scope', 'start', 'booking.cancel'])).code, 0));
  assert.match(JSON.stringify(JSON.parse((await keel(dir, ['feature', 'show', 'booking.cancel'])).out).holder), /bob <bob@x\.io>/);
  await as('ana@x.io', async () => {
    assert.match((await keel(dir, ['brief'])).out, /Held by others: booking\.cancel \(bob, since 2026-11-25\)/);
    assert.match((await keel(dir, ['scope', 'start', 'booking.cancel'])).err, /held by bob <bob@x\.io> since 2026-11-25/);
    assert.equal((await keel(dir, ['scope', 'start', 'booking.cancel', '--take'])).code, 0);
    await keel(dir, ['scope', 'clear']);
  });
  assert.equal(JSON.parse((await keel(dir, ['feature', 'show', 'booking.cancel'])).out).holder, undefined);
});

test('decision renumber gives a colliding record the next number and fixes the references named', async () => {
  const dir = await project();
  const { write } = await import('./helpers.mjs');
  await keel(dir, ['decision', 'new', '--area', 'P', '--title', 'Bookings are stored in Postgres', '--kind', 'engineering', '--by', 'lead', '--status', 'accepted', '--decision', 'Postgres.']);
  write(dir, 'docs/decisions/platform/P-001-refunds-run-in-a-queue.md', '# P-001: Refunds run in a queue\n\nStatus: accepted (lead, 2026-11-25)\nKind: engineering\n\n## Decision\n\nA queue.\n');
  write(dir, 'src/refunds/queue.ts', '// Decision: P-001\nexport const q = 1;\n');
  write(dir, 'src/bookings/store.ts', '// Decision: P-001\nexport const s = 1;\n');
  assert.match((await keel(dir, ['check'])).out, /id P-001 is also used by/);
  const r = JSON.parse((await keel(dir, ['decision', 'renumber', 'docs/decisions/platform/P-001-refunds-run-in-a-queue.md', '--refs', 'src/refunds/**'])).out);
  assert.deepEqual([r.from, r.to, r.references], ['P-001', 'P-002', ['src/refunds/queue.ts']]);
  assert.match(read(dir, 'docs/decisions/platform/P-002-refunds-run-in-a-queue.md'), /^# P-002: Refunds run in a queue/);
  assert.match(read(dir, 'src/bookings/store.ts'), /Decision: P-001/);
  assert.equal((await keel(dir, ['check'])).code, 0);
});

test('ci github writes a pull-request workflow pinned to this keel version', async () => {
  const dir = await project();
  const r = JSON.parse((await keel(dir, ['ci', 'github'])).out);
  assert.equal(r.file, '.github/workflows/keel.yml');
  const wf = read(dir, '.github/workflows/keel.yml');
  assert.match(wf, /run: npx --yes github:malla-labs\/keel#v\d+\.\d+\.\d+ check --strict/);
  assert.doesNotMatch(wf, /verify/);
});

test('with any owner known by email, a name-only owner cannot be claimed by --by alone', async () => {
  const dir = await project(['--owner', 'Ana <ana@x.io>', '--owner', 'Carl']);
  const r = JSON.parse((await keel(dir, ['decision', 'new', '--area', 'D', '--title', 'Renters get half back late', '--kind', 'product', '--by', 'bob', '--decision', '50%.'])).out);
  await as('bob@x.io', async () => {
    assert.match((await keel(dir, ['decision', 'accept', r.id, '--by', 'Carl', '--quote', 'ok'])).err, /Carl has no email in \.keel\/project\.json owners/);
  });
});

test('a product rule is superseded only by an accepted record from the owner', async () => {
  const dir = await project(['--owner', 'Ana <ana@x.io>']);
  await as('ana@x.io', () => keel(dir, ['decision', 'new', '--area', 'D', '--title', 'Renters get half back late', '--kind', 'product', '--by', 'Ana', '--status', 'accepted', '--quote', 'half', '--decision', '50%.']));
  const sup = ['decision', 'new', '--area', 'D', '--title', 'Renters get nothing back late', '--kind', 'product', '--decision', '0%.', '--supersedes', 'D-001'];
  await as('bob@x.io', async () => {
    assert.match((await keel(dir, [...sup, '--by', 'bob'])).err, /superseded only by an accepted record/);
    assert.match((await keel(dir, [...sup, '--by', 'Ana', '--status', 'accepted', '--quote', 'none'])).err, /git identity is bob@x\.io/);
  });
});

test('merge: an item renumbered in an earlier merge is still the same item later; unreadable JSON stops the merge', async () => {
  const { mergeStore, runMergeDriver } = await import('../src/team.mjs');
  const q = (id, uid, text) => ({ id, uid, question: text });
  // Earlier merge: their engineering question (uid e) became #2 on main. Now "other" answers it as its #1.
  const base = { lastId: 1, open: [q(1, 'e', 'engineering')] };
  const ours = { lastId: 2, open: [q(1, 'p', 'product'), q(2, 'e', 'engineering')] };
  const theirs = { lastId: 1, open: [], closed: [{ id: 1, uid: 'e', answered: '2026-11-25' }] };
  const { merged } = mergeStore('questions', base, ours, theirs);
  assert.deepEqual(merged.open.map((x) => [x.id, x.uid]), [[1, 'p']]);

  const fs = await import('node:fs');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-merge-'));
  for (const [n, text] of [['o', '{"lastId":1,"open":[]}'], ['a', '{"lastId":1,"open":[]}'], ['b', '{"lastId": 2, <<<<<<< broken']]) fs.writeFileSync(path.join(dir, n), text);
  assert.throws(() => runMergeDriver('.keel/questions.json', path.join(dir, 'o'), path.join(dir, 'a'), path.join(dir, 'b')), /not valid JSON/);
});

test('merge: a feature both sides changed keeps each side\'s field changes and their test links', async () => {
  const { mergeStore } = await import('../src/team.mjs');
  const base = { 'a.b': { title: 'T', status: 'building', decisions: [], checks: { 1: 'one' }, lastCheck: 1, files: [] } };
  const ours = { 'a.b': { ...base['a.b'], holder: { by: 'ana', since: 'x' } } };
  const theirs = { 'a.b': { ...base['a.b'], status: 'built', risk: 'high', checks: { 1: 'one', 2: 'two' }, lastCheck: 2, links: { 2: 't.test.js::two' } } };
  const f = mergeStore('features', base, ours, theirs).merged['a.b'];
  assert.equal(f.status, 'built');
  assert.equal(f.risk, 'high');
  assert.deepEqual(f.holder, { by: 'ana', since: 'x' });
  assert.deepEqual(f.links, { 2: 't.test.js::two' });
  assert.deepEqual(f.checks, { 1: 'one', 2: 'two' });
});

test('a merge keeps both branches\' hand-written parts of the state file; keel\'s block is rewritten', async () => {
  const dir = await project();
  const env = { ...process.env, PATH: `${path.dirname(KEEL)}:${process.env.PATH}`, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r;
  };
  const edit = (from, to) => fs.writeFileSync(path.join(dir, 'docs/STATE.md'), read(dir, 'docs/STATE.md').replace(from, to));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'docs/STATE.md'), read(dir, 'docs/STATE.md').replace('## The project', '## Deploys\n\nNothing deployed.\n\n## Mocked\n\nPayments are mocked.\n\n## The project'));
  await keel(dir, ['githooks', 'install']);
  assert.doesNotMatch(read(dir, '.gitattributes'), /keel-generated/);
  git('add', '-A');
  git('commit', '-qm', 'init');

  git('checkout', '-qb', 'other');
  edit('Nothing deployed.', 'Staging is deployed.');
  await keel(dir, ['feature', 'add', 'pay.refund', '--title', 'Refunds']);
  git('add', '-A');
  git('commit', '-qm', 'other');

  git('checkout', '-q', 'main');
  edit('Payments are mocked.', 'Payments are real on Wompi.');
  await keel(dir, ['feature', 'add', 'pay.charge', '--title', 'Charges']);
  git('add', '-A');
  git('commit', '-qm', 'main');

  git('merge', '-q', '--no-edit', 'other');
  const state = read(dir, 'docs/STATE.md');
  assert.match(state, /Staging is deployed\./);
  assert.match(state, /Payments are real on Wompi\./);
  assert.match(state, /pay\.charge/);
  assert.match(state, /pay\.refund/);
  assert.doesNotMatch(state, /<<<<<<<|>>>>>>>/);
  assert.equal((await keel(dir, ['check'])).code, 0);
});

test('the stop gate catches keel files written by a script and changes outside the scope', async () => {
  const dir = await project();
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args) => spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  fs.mkdirSync(path.join(dir, 'src/other'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/other/dirty.ts'), 'export const d = 1;\n');
  await keel(dir, ['feature', 'add', 'pay.charge', '--title', 'Charges', '--files', 'src/pay/**']);
  git('add', '-A');
  git('commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'src/other/dirty.ts'), 'export const d = 2;\n');
  await keel(dir, ['scope', 'start', 'pay.charge']);
  const stop = () => keel(dir, ['hook', 'stop'], JSON.stringify({ cwd: dir, session_id: `s${Math.random()}` }));
  assert.equal((await stop()).code, 0, 'a change made before the scope started is not blamed on it');

  fs.mkdirSync(path.join(dir, 'src/pay'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/pay/a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(dir, 'src/other/b.ts'), 'export const b = 1;\n');
  const out = await stop();
  assert.equal(out.code, 2);
  assert.match(out.err, /src\/other\/b\.ts: changed outside the scope of pay\.charge/);
  assert.doesNotMatch(out.err, /dirty\.ts|src\/pay\/a\.ts/);
  fs.rmSync(path.join(dir, 'src/other/b.ts'));

  const f = path.join(dir, '.keel/features.json');
  fs.writeFileSync(f, read(dir, '.keel/features.json').replace('"Charges"', '"Charges!"'));
  const tampered = await stop();
  assert.equal(tampered.code, 2);
  assert.match(tampered.err, /\.keel\/features\.json: was changed outside the keel CLI/);
  await keel(dir, ['feature', 'set', 'pay.charge', '--title', 'Charges again']);
  assert.equal((await stop()).code, 0, 'a CLI write after it is the known content again');
});

test('merge: lastId covers closed items it renumbered, for tickets and for questions', async () => {
  const { mergeStore } = await import('../src/team.mjs');
  const x = (id, uid) => ({ id, uid });
  for (const kind of ['tickets', 'questions']) {
    const base = { lastId: 1, open: [], closed: [x(1, 'a')] };
    const ours = { lastId: 3, open: [], closed: [x(1, 'a'), x(2, 'b'), x(3, 'c')] };
    const theirs = { lastId: 3, open: [], closed: [x(1, 'a'), x(2, 'd'), x(3, 'e')] };
    const { merged, renumbered } = mergeStore(kind, base, ours, theirs);
    assert.deepEqual(merged.closed.map((c) => [c.id, c.uid]), [[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd'], [5, 'e']], kind);
    assert.equal(merged.lastId, 5, kind);
    assert.deepEqual(renumbered, [{ from: 2, to: 4 }, { from: 3, to: 5 }], kind);
  }
});

test('merge: a side whose lastId is already too low never makes two items share a number', async () => {
  const { mergeStore } = await import('../src/team.mjs');
  const x = (id, uid) => ({ id, uid });
  const base = { lastId: 1, open: [x(1, 'a')], closed: [] };
  const ours = { lastId: 2, open: [x(1, 'a'), x(2, 'b')], closed: [] };
  const theirs = { lastId: 2, open: [x(1, 'a'), x(3, 'd')], closed: [x(2, 'c')] };
  const { merged } = mergeStore('tickets', base, ours, theirs);
  const ids = [...merged.open, ...merged.closed].map((i) => i.id).sort();
  assert.deepEqual(ids, [1, 2, 3, 4]);
  assert.equal(merged.lastId, 4);
});

test('repair raises lastId to the highest number present and changes nothing else', async () => {
  const dir = await project();
  const { write } = await import('./helpers.mjs');
  await keel(dir, ['ticket', 'add', 'Refund the card once']);
  await keel(dir, ['ticket', 'add', 'Charge the card once']);
  await keel(dir, ['ticket', 'drop', 'T-2', '--reason', 'not needed']);
  const right = read(dir, '.keel/tickets.json');
  const history = read(dir, '.keel/history.jsonl');
  assert.deepEqual(JSON.parse((await keel(dir, ['repair'])).out), { raised: [], relinked: [] });
  assert.equal(read(dir, '.keel/tickets.json'), right);
  assert.equal(read(dir, '.keel/history.jsonl'), history);

  write(dir, '.keel/tickets.json', right.replace('"lastId": 2', '"lastId": 1'));
  assert.match((await keel(dir, ['check'])).out, /T-2: number is above lastId 1: run `keel repair`/);
  const guard = await keel(dir, ['hook', 'guard'], JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command: '/some/where/bin/keel repair' } }));
  assert.equal(guard.code, 0, guard.err);
  assert.deepEqual(JSON.parse((await keel(dir, ['repair'])).out), { raised: [{ store: 'tickets', from: 1, to: 2 }], relinked: [] });
  assert.equal(read(dir, '.keel/tickets.json'), right);
  const event = JSON.parse(read(dir, '.keel/history.jsonl').trim().split('\n').at(-1));
  assert.deepEqual([event.type, event.raised], ['store.repair', [{ store: 'tickets', from: 1, to: 2 }]]);
  assert.doesNotMatch((await keel(dir, ['check'])).out, /above lastId/);
  assert.equal(JSON.parse((await keel(dir, ['ticket', 'add', 'Refund half of it'])).out).id, 'T-3');
});

/** A project whose T-1 and T-2 came from R-1 and R-2, with the findings then renumbered as a merge does. */
async function movedFindings() {
  const dir = await project();
  const { write } = await import('./helpers.mjs');
  for (const f of ['a.mine', 'b.theirs']) await keel(dir, ['feature', 'add', f, '--title', f]);
  const add = (feature, summary) => keel(dir, ['review', 'add', '--feature', feature, '--severity', 'important', '--verdict', 'confirmed', '--summary', summary]);
  await add('b.theirs', 'The refund is sent twice');
  await add('b.theirs', 'The fee is read in cents');
  const store = JSON.parse(read(dir, '.keel/reviews.json'));
  const own = [{ ...store.findings[0], uid: 'own1', feature: 'a.mine', summary: 'The login loops' }, { ...store.findings[1], uid: 'own2', feature: 'a.mine', summary: 'The logo is cut' }];
  const save = (findings) => write(dir, '.keel/reviews.json', JSON.stringify({ lastId: 4, findings }, null, 2) + '\n');
  const theirs = store.findings.map((f) => ({ ...f, id: f.id + 2 }));
  save([...own, ...theirs]);
  return { dir, save, own, theirs, from: () => JSON.parse(read(dir, '.keel/tickets.json')).open.map((t) => t.from) };
}

test('repair points a ticket back to its renumbered finding, and check says so before', async () => {
  const { dir, from } = await movedFindings();
  assert.deepEqual(from(), ['R-1', 'R-2']);
  assert.match((await keel(dir, ['check'])).out, /WARN {2}T-1: comes from R-3, not R-1 \(renumbered in a merge\): run `keel repair`/);
  const r = JSON.parse((await keel(dir, ['repair'])).out);
  assert.deepEqual(r, { raised: [], relinked: [{ ticket: 'T-1', from: 'R-1', to: 'R-3' }, { ticket: 'T-2', from: 'R-2', to: 'R-4' }] });
  assert.deepEqual(from(), ['R-3', 'R-4']);
  assert.deepEqual(JSON.parse((await keel(dir, ['repair'])).out), { raised: [], relinked: [] });
  assert.doesNotMatch((await keel(dir, ['check'])).out, /renumbered in a merge/);
});

test('repair lists a finding link it cannot settle and does not change it', async () => {
  const { dir, save, own, theirs, from } = await movedFindings();
  // T-1: two findings fit. T-2: the summary was reworded, so none does.
  save([...own, theirs[0], { ...theirs[0], id: 5, uid: 'copy' }, { ...theirs[1], summary: 'The fee is wrong' }]);
  const before = read(dir, '.keel/tickets.json');
  const r = JSON.parse((await keel(dir, ['repair'])).out);
  assert.deepEqual(r.relinked, []);
  assert.deepEqual(r.unclear, [{ ticket: 'T-1', from: 'R-1' }, { ticket: 'T-2', from: 'R-2' }]);
  assert.match(r.notice, /Not changed/);
  assert.equal(read(dir, '.keel/tickets.json'), before);
  assert.deepEqual(from(), ['R-1', 'R-2']);
});

test('a real merge of two branches keeps each ticket on its own finding', async () => {
  const { gitRepo } = await import('./helpers.mjs');
  const dir = await project();
  for (const f of ['a.mine', 'b.theirs']) await keel(dir, ['feature', 'add', f, '--title', f]);
  const git = gitRepo(dir);
  await keel(dir, ['githooks', 'install']);
  git('add', '-A');
  git('commit', '-qm', 'hooks', '--no-verify');
  const side = async (branch, feature, summary) => {
    git('checkout', '-qb', branch, 'main');
    await keel(dir, ['review', 'add', '--feature', feature, '--severity', 'important', '--verdict', 'confirmed', '--summary', summary]);
    git('add', '-A');
    git('commit', '-qm', branch, '--no-verify');
  };
  await side('theirs', 'b.theirs', 'The refund is sent twice');
  await side('mine', 'a.mine', 'The login loops');
  // The installed hook runs the keel on PATH when there is one: merge without it, then run this one.
  git('-c', 'core.hooksPath=/dev/null', 'merge', '-q', '--no-edit', 'theirs');
  const hook = spawnSync(process.execPath, [KEEL, 'hook', 'git', 'post-merge'], { cwd: dir, encoding: 'utf8' });
  assert.match(hook.stderr, /T-2 now comes from R-2 \(was R-1\)/);
  const tickets = JSON.parse(read(dir, '.keel/tickets.json')).open;
  const findings = JSON.parse(read(dir, '.keel/reviews.json')).findings;
  assert.equal(tickets.length, 2);
  for (const t of tickets) assert.equal(findings.find((f) => `R-${f.id}` === t.from).summary, t.title);
});

test('merge: their tickets keep naming each other after a renumber; ours are left alone', async () => {
  const { mergeStore } = await import('../src/team.mjs');
  const t = (id, uid, more = {}) => ({ id, uid, after: [], ...more });
  const base = { lastId: 1, open: [t(1, 'a')], closed: [] };
  const ours = { lastId: 3, open: [t(1, 'a'), t(2, 'b'), t(3, 'c', { after: ['T-2'] })], closed: [] };
  const theirs = { lastId: 3, open: [t(1, 'a'), t(3, 'e', { after: ['T-2', 'T-1', 'Q-2'], from: 'T-2' })], closed: [t(2, 'd')] };
  const { merged } = mergeStore('tickets', base, ours, theirs);
  const by = Object.fromEntries([...merged.open, ...merged.closed].map((x) => [x.uid, x]));
  assert.deepEqual(by.c.after, ['T-2']);
  assert.deepEqual(by.e.after, [`T-${by.d.id}`, 'T-1', 'Q-2']);
  assert.equal(by.e.from, `T-${by.d.id}`);
});

// Develop's T-2 became T-3 on this branch in an earlier merge; the base is develop as it was then.
const renumberedBefore = () => {
  const t = (id, uid, more = {}) => ({ id, uid, title: uid, status: 'ready', after: [], ...more });
  return {
    t,
    base: { lastId: 2, open: [t(1, 'a'), t(2, 'theirs')], closed: [] },
    ours: { lastId: 3, open: [t(1, 'a'), t(2, 'mine'), t(3, 'theirs')], closed: [] },
  };
};
const byUid = (s) => Object.fromEntries([...s.open, ...s.closed].map((x) => [x.uid, x]));

test('merge: an item they closed keeps the number this branch gave it in an earlier merge', async () => {
  const { mergeStore } = await import('../src/team.mjs');
  for (const kind of ['tickets', 'questions']) {
    const { t, base, ours } = renumberedBefore();
    const theirs = { lastId: 3, open: [t(1, 'a'), t(3, 'new', { after: ['T-2'], from: 'T-2' })], closed: [t(2, 'theirs', { status: 'done' })] };
    const { merged, renumbered } = mergeStore(kind, base, ours, theirs);
    const by = byUid(merged);
    assert.deepEqual([by.a.id, by.mine.id, by.theirs.id, by.new.id], [1, 2, 3, 4], kind);
    assert.equal(by.theirs.status, 'done', kind);
    assert.deepEqual(merged.closed.map((x) => x.uid), ['theirs'], kind);
    assert.equal(merged.lastId, 4, kind);
    assert.deepEqual(renumbered, [{ from: 3, to: 4 }], kind);
    if (kind === 'tickets') assert.deepEqual([by.new.after, by.new.from], [['T-3'], 'T-3']);
  }
});

test('merge: their change to an item this branch only renumbered is kept', async () => {
  const { mergeStore } = await import('../src/team.mjs');
  const { t, base, ours } = renumberedBefore();
  const theirs = { lastId: 2, open: [t(1, 'a', { after: ['T-2'] }), t(2, 'theirs', { status: 'doing' })], closed: [] };
  const by = byUid(mergeStore('tickets', base, ours, theirs).merged);
  assert.deepEqual([by.theirs.id, by.theirs.status], [3, 'doing']);
  assert.deepEqual(by.a.after, ['T-3']);
});

test('merge: a closed item without a uid never takes a number this branch uses', async () => {
  const { mergeStore } = await import('../src/team.mjs');
  const base = { lastId: 1, open: [], closed: [] };
  const ours = { lastId: 2, open: [{ id: 2, uid: 'mine' }], closed: [] };
  const theirs = { lastId: 2, open: [], closed: [{ id: 2 }] };
  const { merged } = mergeStore('questions', base, ours, theirs);
  assert.deepEqual([merged.open[0].id, merged.closed[0].id, merged.lastId], [2, 3, 3]);
  // The same item, closed without its uid: the number is free, so it stays.
  const held = { lastId: 2, open: [{ id: 2, uid: 'mine' }], closed: [] };
  assert.deepEqual(mergeStore('questions', held, held, theirs).merged, { lastId: 2, open: [], closed: [{ id: 2 }] });
});
