import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { decision, gitRepo, keel, project, write } from './helpers.mjs';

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
