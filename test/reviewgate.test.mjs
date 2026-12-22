import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mergeStore } from '../src/team.mjs';
import { gitRepo, keel, project, read, write } from './helpers.mjs';

const code = (n, word = 'a') => Array.from({ length: n }, (_, i) => `export const ${word}${i} = ${i};\n`).join('');
const pr = (dir, command = 'gh pr create --fill') => keel(dir, ['hook', 'guard'], JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command } }));

/** A feature branch with one ticket in progress on a feature of the given risk. */
async function branch(risk) {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'admin.sign-in', '--title', 'Sign in', '--files', 'src/admin/**', '--risk', risk]);
  write(dir, 'src/admin/old.ts', code(5, 'old'));
  const git = gitRepo(dir);
  git('checkout', '-qb', 'work');
  await keel(dir, ['ticket', 'add', 'Drop the second step', '--feature', 'admin.sign-in', '--accept', 'One step signs in']);
  await keel(dir, ['ticket', 'start', 'T-1']);
  return { dir, git };
}

async function prove(dir) {
  write(dir, 'test/signin.test.ts', "// Covers: admin.sign-in#1\ntest('one step', () => {});\n");
  const r = await keel(dir, ['feature', 'verified', 'admin.sign-in', '--command', 'npm test']);
  assert.equal(r.code, 0, r.err);
}

test('high risk: a pull request and closing the ticket are refused until the diff is reviewed', async () => {
  const { dir, git } = await branch('high');
  write(dir, 'src/admin/old.ts', code(4, 'old')); // one line removed is enough
  await prove(dir);
  const refused = await pr(dir);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /No pull request yet: 1 changed line in 1 code file with no review \(src\/admin\/old\.ts\), and admin\.sign-in is high risk: run \/keel:review/);
  assert.match((await keel(dir, ['ticket', 'done', 'T-1'])).err, /cannot be done yet:\n- 1 changed line in[\s\S]*with no review/);

  const done = await keel(dir, ['review', 'done']);
  assert.deepEqual(JSON.parse(done.out), { files: 1, lines: 1 });
  git('add', '-A');
  git('commit', '-qm', 'reviewed');
  assert.equal((await pr(dir)).code, 0);
  assert.equal((await pr(dir)).out, '');
  const closed = await keel(dir, ['ticket', 'done', 'T-1']);
  assert.equal(closed.code, 0, closed.err);
  assert.equal(JSON.parse(closed.out).warning, undefined);

  // The scope is cleared and the ticket closed: the branch still worked on a high-risk feature.
  await keel(dir, ['scope', 'clear']);
  write(dir, 'src/admin/new.ts', code(10));
  assert.equal((await pr(dir)).code, 0, 'a small fix after the review stays cheap');
  write(dir, 'src/admin/new.ts', code(30));
  assert.match((await pr(dir)).err, /after the last review \(src\/admin\/new\.ts\)/);
});

test('normal risk: a warning, never a refusal, and only from 40 changed lines', async () => {
  const { dir } = await branch('normal');
  write(dir, 'src/admin/a.ts', code(20));
  assert.deepEqual(await pr(dir), { code: 0, out: '', err: '' });
  assert.doesNotMatch((await keel(dir, ['check'])).out, /WARN {2}review/);

  write(dir, 'src/admin/a.ts', code(60));
  await prove(dir);
  const warned = await pr(dir);
  assert.equal(warned.code, 0);
  const ctx = JSON.parse(warned.out).hookSpecificOutput;
  assert.equal(ctx.hookEventName, 'PreToolUse');
  assert.match(ctx.additionalContext, /with no review \(src\/admin\/a\.ts\): run \/keel:review/);
  const check = await keel(dir, ['check']);
  assert.equal(check.code, 0);
  assert.match(check.out, /WARN {2}review: 60 changed lines/);
  assert.equal((await keel(dir, ['check', '--strict'])).code, 1);
  assert.doesNotMatch((await keel(dir, ['check', '--changed'])).out, /review/);
  assert.match(JSON.parse((await keel(dir, ['ticket', 'done', 'T-1'])).out).warning, /with no review/);
});

test('only what changed after the review counts, not the whole file again', async () => {
  const { dir } = await branch('normal');
  write(dir, 'src/admin/a.ts', code(300));
  await keel(dir, ['review', 'done']);
  write(dir, 'src/admin/a.ts', code(310));
  assert.equal((await pr(dir)).out, '');
  write(dir, 'src/admin/a.ts', code(300) + code(45, 'b'));
  assert.match((await pr(dir)).out, /45 changed lines in 1 code file after the last review/);
  // Without the reviewed content (another clone), the file's whole change counts.
  const f = path.join(dir, '.keel/reviews.json');
  fs.writeFileSync(f, read(dir, '.keel/reviews.json').replace(/"blob": "\w+"/, `"blob": "${'1'.repeat(40)}"`));
  assert.match((await pr(dir)).out, /345 changed lines/);
});

test('tests, docs, low risk, light mode, observe and another repository ask for less', async () => {
  const { dir } = await branch('low');
  write(dir, 'src/admin/a.test.ts', code(500));
  write(dir, 'docs/a.md', 'x\n'.repeat(500));
  write(dir, 'src/admin/a.ts', code(150));
  assert.equal((await pr(dir)).out, '');

  const high = (await branch('high')).dir;
  write(high, 'src/admin/a.ts', code(5));
  assert.equal((await pr(high, 'cd /tmp && gh pr create')).code, 0);
  assert.equal((await pr(high, 'gh pr view && echo "gh pr create"')).code, 0);
  assert.equal((await pr('/tmp', `cd ${high}\ngh pr create --title x`)).code, 2);
  const mcp = await keel(high, ['hook', 'guard'], JSON.stringify({ cwd: high, tool_name: 'mcp__github__create_pull_request', tool_input: {} }));
  assert.equal(mcp.code, 2);
  const f = path.join(high, '.keel/project.json');
  const cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
  fs.writeFileSync(f, JSON.stringify({ ...cfg, gate: 'observe' }));
  const observed = await pr(high);
  assert.equal(observed.code, 0);
  assert.match(observed.out, /high risk/);
  fs.writeFileSync(f, JSON.stringify({ ...cfg, mode: 'light' }));
  assert.equal((await pr(high)).out, '');
});

test('a high-risk feature that owns the path but was not worked on does not refuse the pull request', async () => {
  const { dir } = await branch('normal');
  await keel(dir, ['feature', 'add', 'admin.all', '--title', 'All of admin', '--files', 'src/**', '--risk', 'high']);
  write(dir, 'src/admin/a.ts', code(10));
  assert.deepEqual(await pr(dir), { code: 0, out: '', err: '' });
});

test('the base is the nearest main branch, and work merged there is not asked about', async () => {
  const { dir, git } = await branch('normal');
  git('checkout', '-qb', 'develop');
  write(dir, 'src/admin/big.ts', code(200));
  git('add', '-A');
  git('commit', '-qm', 'on develop');
  git('checkout', '-qb', 'next');
  write(dir, 'src/admin/small.ts', code(3));
  assert.equal((await pr(dir)).out, '');
});

test('pre-push says it and lets the push go; merging keeps both branches\' reviewed files', async () => {
  const { dir } = await branch('high');
  write(dir, 'src/admin/a.ts', code(5));
  await prove(dir);
  const r = spawnSync(process.execPath, [path.resolve('bin/keel'), 'hook', 'git', 'pre-push'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /keel pre-push: 5 changed lines/);

  const side = (file) => ({ lastId: 0, findings: [], reviewed: { [file]: { blob: file, at: 'x' } } });
  assert.deepEqual(Object.keys(mergeStore('reviews', { lastId: 0, findings: [] }, side('a.ts'), side('b.ts')).merged.reviewed).sort(), ['a.ts', 'b.ts']);
});
