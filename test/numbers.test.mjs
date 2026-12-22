import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { decision, gitRepo, keel, productQuestion, project, read, write } from './helpers.mjs';

const KEEL = path.resolve('bin/keel');
const newArgs = (title) => ['decision', 'new', '--area', 'P', '--title', title, '--kind', 'engineering', '--by', 'lead', '--decision', 'A rule.'];

function run(dir, args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [KEEL, ...args], { cwd: dir });
    let out = '';
    let err = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

/** A repository with one commit and `n` more worktrees of it. */
async function worktrees(n) {
  const dir = await project();
  const git = gitRepo(dir);
  const trees = Array.from({ length: n }, (_, i) => {
    const wt = `${dir}-wt${i}`;
    git('worktree', 'add', '-q', '-b', `b${i}`, wt);
    return wt;
  });
  return { dir, git, trees };
}

test('worktrees of one repository taking numbers at the same moment never get the same one', async () => {
  const { trees } = await worktrees(2);
  const asks = trees.flatMap((wt, w) => [0, 1, 2, 3].map((i) => run(wt, newArgs(`Rule ${i} of worktree ${w}`))));
  const results = await Promise.all(asks);
  for (const r of results) assert.equal(r.code, 0, r.err);
  const ids = results.map((r) => JSON.parse(r.out).id);
  assert.equal(new Set(ids).size, 8, ids.join(' '));
});

test('a number stays taken when its record is not committed, was deleted, or its worktree is gone', async () => {
  const { dir, git, trees: [a, b] } = await worktrees(2);
  const first = await decision(a);
  assert.equal(first.id, 'P-001');
  assert.equal((await keel(b, ['decision', 'next', 'P'])).out, 'P-002');
  assert.equal((await keel(b, ['decision', 'next', 'P'])).out, 'P-002'); // looking takes nothing
  fs.rmSync(path.join(a, first.file));
  assert.equal((await decision(b)).id, 'P-002');
  git('worktree', 'remove', '--force', b);
  assert.equal((await decision(dir)).id, 'P-003');
});

test('numbers written before reservations, in another worktree or on a branch checked out nowhere, are seen', async () => {
  const { dir, git, trees: [a, b] } = await worktrees(2);
  write(a, 'docs/decisions/platform/P-007-kept-by-hand.md', '# P-007: Kept by hand\n');
  assert.equal((await keel(b, ['decision', 'next', 'P'])).out, 'P-008');
  write(b, 'docs/decisions/platform/P-011-on-a-branch.md', '# P-011: On a branch\n');
  execFileSync('git', ['add', '-A'], { cwd: b });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'x'], { cwd: b });
  git('worktree', 'remove', '--force', b);
  assert.equal((await decision(dir)).id, 'P-012');
});

test('renumbering takes a number no other worktree has', async () => {
  const { trees: [a, b] } = await worktrees(2);
  await decision(a);
  const mine = await decision(b);
  assert.equal(mine.id, 'P-002');
  await decision(a); // P-003
  const r = await keel(b, ['decision', 'renumber', mine.file]);
  assert.equal(JSON.parse(r.out).to, 'P-004', r.err);
});

test('a refused record spends no number', async () => {
  const { trees: [a, b] } = await worktrees(2);
  assert.equal((await keel(a, ['decision', 'new', '--area', 'P', '--title', 'A rule with no text', '--kind', 'engineering', '--by', 'lead'])).code, 1);
  assert.equal((await decision(b)).id, 'P-001');
});

const renumber = (dir, file, ...args) => keel(dir, ['decision', 'renumber', file, ...args]);
const cited = (dir, id) => JSON.parse(read(dir, '.keel/features.json'))[id].decisions;

test('renumbering moves the record\'s links in every keel store when nothing else has the number', async () => {
  const dir = await project();
  const old = await decision(dir);
  const rec = await decision(dir, ['--title', 'Bookings are stored in Neon', '--supersedes', old.id]);
  await keel(dir, ['feature', 'add', 'pay.charge', '--title', 'Charge', '--files', 'src/pay/**']);
  await keel(dir, ['feature', 'set', 'pay.charge', '--decision', rec.id]);
  await keel(dir, ['module', 'add', 'pay', '--about', 'Payments', '--files', 'src/pay/**', '--decision', rec.id]);
  await keel(dir, ['ticket', 'add', 'Bring the code to it', '--from', rec.id]);
  await keel(dir, [...productQuestion, '--decision', rec.id]);
  await keel(dir, ['scope', 'deps', rec.id]);
  const r = await renumber(dir, rec.file);
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  assert.equal(out.to, 'P-003');
  assert.deepEqual(out.links, ['feature pay.charge', 'T-1', 'Q-1', 'module pay', 'the open scope']);
  assert.equal(out.unclear, undefined);
  assert.match(read(dir, old.file), /Status: superseded by P-003 /);
  for (const f of ['features', 'tickets', 'questions', 'architecture', 'scope']) assert.doesNotMatch(read(dir, `.keel/${f}.json`), /P-002/, f);
  const check = await keel(dir, ['check']);
  assert.equal(check.code, 0, check.out);
});

test('after a merge the record that keeps the number keeps its links; one git cannot place is named, not guessed', async () => {
  const dir = await project();
  for (const id of ['a.mine', 'b.theirs', 'c.both', 'd.later']) await keel(dir, ['feature', 'add', id, '--title', id]);
  const git = gitRepo(dir);
  await keel(dir, ['githooks', 'install']);
  git('add', '-A');
  git('commit', '-qm', 'merge driver', '--no-verify');
  const side = async (branch, title, features) => {
    git('checkout', '-qb', branch, 'main');
    const slug = title.toLowerCase().replaceAll(' ', '-');
    write(dir, `docs/decisions/platform/P-001-${slug}.md`, `# P-001: ${title}\n\nStatus: accepted (lead, 2026-11-25)\nKind: engineering\n\n## Decision\n\nYes.\n`);
    for (const f of features) await keel(dir, ['feature', 'set', f, '--decision', 'P-001']);
    git('add', '-A');
    git('commit', '-qm', branch, '--no-verify');
    return `docs/decisions/platform/P-001-${slug}.md`;
  };
  await side('theirs', 'Kept rule', ['b.theirs', 'c.both']);
  const file = await side('mine', 'Moved rule', ['a.mine', 'c.both']);
  git('merge', '-q', '--no-edit', 'theirs');
  await keel(dir, ['feature', 'set', 'd.later', '--decision', 'P-001']);
  const r = await renumber(dir, file);
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  assert.deepEqual(out.links, ['feature a.mine']);
  assert.deepEqual(out.unclear, ['feature c.both', 'feature d.later']);
  assert.match(out.notice, /keel feature set <id> --decision P-002 --remove-decision P-001/);
  assert.deepEqual(['a.mine', 'b.theirs', 'c.both', 'd.later'].map((f) => cited(dir, f)[0]), ['P-002', 'P-001', 'P-001', 'P-001']);
});

test('two records with one number and no merge to tell them apart: no link moves', async () => {
  const dir = await project();
  await decision(dir);
  write(dir, 'docs/decisions/platform/P-001-by-hand.md', '# P-001: By hand\n\nStatus: accepted (lead, 2026-11-25)\nKind: engineering\n');
  await keel(dir, ['feature', 'add', 'a.b', '--title', 'A feature']);
  await keel(dir, ['feature', 'set', 'a.b', '--decision', 'P-001']);
  const out = JSON.parse((await renumber(dir, 'docs/decisions/platform/P-001-by-hand.md')).out);
  assert.deepEqual([out.links, out.unclear, cited(dir, 'a.b')], [[], ['feature a.b'], ['P-001']]);
});

test('renumber --to takes a chosen number only when it is free everywhere', async () => {
  const { trees: [a, b] } = await worktrees(2);
  const mine = await decision(a);
  const other = await decision(b); // P-002, not committed
  assert.match((await renumber(a, mine.file, '--to', other.id)).err, /P-002 is taken[\s\S]*next free one is P-003/);
  assert.match((await renumber(a, mine.file, '--to', 'D-009')).err, /another area/);
  assert.equal(fs.existsSync(path.join(a, mine.file)), true);
  const r = await renumber(a, mine.file, '--to', 'P-762');
  assert.equal(JSON.parse(r.out).to, 'P-762', r.err);
  assert.match((await renumber(b, other.file, '--to', 'P-762')).err, /is taken/);
  assert.equal((await keel(b, ['decision', 'next', 'P'])).out, 'P-763');
});

test('feature set --remove-decision unlinks a decision, also one that no longer exists', async () => {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'a.b', '--title', 'A feature']);
  await keel(dir, ['feature', 'set', 'a.b', '--decision', 'P-755,P-756']);
  assert.equal((await keel(dir, ['check'])).code, 1);
  assert.match((await keel(dir, ['feature', 'set', 'a.b', '--remove-decision', 'P-009'])).err, /does not cite P-009/);
  assert.equal((await keel(dir, ['feature', 'set', 'a.b', '--remove-decision', 'P-755,P-756'])).code, 0);
  assert.deepEqual(cited(dir, 'a.b'), []);
  assert.equal((await keel(dir, ['check'])).code, 0);
});
