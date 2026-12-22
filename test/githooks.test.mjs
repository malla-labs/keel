import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { keel, project, read, write } from './helpers.mjs';

const KEEL = path.resolve('bin/keel');
const env = { ...process.env, PATH: `${path.dirname(KEEL)}:${process.env.PATH}`, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (dir, ...args) => spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });

async function repo() {
  const dir = await project();
  execFileSync('git', ['init', '-q'], { cwd: dir });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

test('install keeps an existing hook and runs keel before its exit; uninstall restores it', async () => {
  const dir = await repo();
  write(dir, '.git/hooks/pre-commit', '#!/bin/sh\necho mine\nexit 0\n');
  await keel(dir, ['githooks', 'install']);
  const text = read(dir, '.git/hooks/pre-commit');
  assert.ok(text.indexOf('keel:begin') < text.indexOf('echo mine'));
  await keel(dir, ['githooks', 'install']);
  assert.equal((read(dir, '.git/hooks/pre-commit').match(/keel:begin/g) || []).length, 1);
  assert.deepEqual(JSON.parse((await keel(dir, ['githooks', 'status'])).out), { 'pre-commit': 'installed', 'commit-msg': 'installed', 'pre-push': 'installed', 'post-merge': 'installed', 'merge-driver': 'installed' });
  await keel(dir, ['githooks', 'uninstall']);
  assert.equal(read(dir, '.git/hooks/pre-commit'), '#!/bin/sh\necho mine\nexit 0\n');
  assert.equal(fs.existsSync(path.join(dir, '.git/hooks/commit-msg')), false);
  assert.equal(fs.existsSync(path.join(dir, '.gitattributes')), false);
  assert.equal(JSON.parse((await keel(dir, ['githooks', 'status'])).out)['merge-driver'], 'missing');
});

test('pre-commit blocks a commit whose changed files fail check, and allows a clean one', async () => {
  const dir = await repo();
  await keel(dir, ['githooks', 'install']);
  write(dir, 'a.test.ts', "test('x', () => {});\n");
  git(dir, 'add', '-A');
  const bad = git(dir, 'commit', '-qm', 'bad');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /keel pre-commit: blocked[\s\S]*a\.test\.ts:1: test cites nothing/);
  write(dir, 'a.test.ts', "// Covers: P-001\ntest('x', () => {});\n");
  await keel(dir, ['decision', 'new', '--area', 'P', '--title', 'Bookings are stored in Postgres', '--kind', 'engineering', '--by', 'lead', '--status', 'accepted', '--decision', 'x']);
  git(dir, 'add', '-A');
  assert.equal(git(dir, 'commit', '-qm', 'good').status, 0);
});

test('commit-msg adds the active feature as a trailer, once', async () => {
  const dir = await repo();
  await keel(dir, ['githooks', 'install']);
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel', '--files', 'src/**']);
  await keel(dir, ['scope', 'start', 'booking.cancel']);
  write(dir, 'src/a.ts', 'export const a = 1;\n');
  git(dir, 'add', '-A');
  assert.equal(git(dir, 'commit', '-qm', 'Add cancel\n\nCo-Authored-By: X <x@x>').status, 0);
  assert.equal(git(dir, 'log', '-1', '--format=%B').stdout.trim(), 'Add cancel\n\nCo-Authored-By: X <x@x>\nFeature: booking.cancel');
});

test('commit-msg adds the ticket in progress as a trailer', async () => {
  const dir = await repo();
  await keel(dir, ['githooks', 'install']);
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel', '--files', 'src/**']);
  await keel(dir, ['ticket', 'add', 'Refund late cancels by half', '--feature', 'booking.cancel', '--accept', 'Late cancel refunds half']);
  const before = { name: process.env.GIT_AUTHOR_NAME, email: process.env.GIT_AUTHOR_EMAIL };
  Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t' });
  try { assert.equal((await keel(dir, ['ticket', 'start', 'T-1'])).code, 0); } finally {
    for (const [k, v] of [['GIT_AUTHOR_NAME', before.name], ['GIT_AUTHOR_EMAIL', before.email]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  write(dir, 'src/a.ts', 'export const a = 1;\n');
  git(dir, 'add', '-A');
  assert.equal(git(dir, 'commit', '-qm', 'Half refund').status, 0);
  assert.equal(git(dir, 'log', '-1', '--format=%B').stdout.trim(), 'Half refund\n\nFeature: booking.cancel\nTicket: T-1');
});

test('observe mode prints but lets the commit through', async () => {
  const dir = await repo();
  const f = path.join(dir, '.keel/project.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), gate: 'observe' }));
  await keel(dir, ['githooks', 'install']);
  write(dir, 'a.test.ts', "test('x', () => {});\n");
  git(dir, 'add', '-A');
  const r = git(dir, 'commit', '-qm', 'x');
  assert.equal(r.status, 0);
  assert.match(r.stderr, /would block \(observe\)/);
});

test('post-merge leaves the state file alone on a fast-forward, and rewrites it after a squash or a real merge', async () => {
  const dir = await repo();
  const ok = (...args) => {
    const r = git(dir, ...args);
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  await keel(dir, ['githooks', 'install']);
  ok('add', '-A');
  ok('commit', '-qm', 'hooks');
  const main = ok('branch', '--show-current').trim();
  const old = read(dir, 'docs/STATE.md');

  ok('checkout', '-qb', 'side');
  write(dir, 'note.txt', 'x\n');
  ok('add', '-A');
  ok('commit', '-qm', 'side');

  // A commit whose state file is behind its records, as a pull request can leave it.
  ok('checkout', '-qb', 'behind', main);
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel', '--files', 'src/**']);
  assert.match(read(dir, 'docs/STATE.md'), /booking\.cancel/);
  write(dir, 'docs/STATE.md', old);
  ok('add', '-A');
  ok('commit', '-qm', 'behind', '--no-verify');

  ok('checkout', '-q', main);
  ok('merge', '-q', '--ff-only', 'behind');
  assert.equal(ok('status', '--porcelain'), '');
  assert.equal(read(dir, 'docs/STATE.md'), old);

  // Nor does a session that changed nothing; once there is a change, the state is refreshed with it.
  const stop = () => keel(dir, ['hook', 'stop'], JSON.stringify({ cwd: dir }));
  assert.equal((await stop()).code, 0);
  assert.equal(ok('status', '--porcelain'), '');
  write(dir, 'new.txt', 'x\n');
  await stop();
  assert.match(read(dir, 'docs/STATE.md'), /booking\.cancel/);
  fs.rmSync(path.join(dir, 'new.txt'));
  ok('checkout', '-q', '--', 'docs/STATE.md');

  // The last reflog entry is still the fast-forward's: a squash merge adds none.
  ok('merge', '-q', '--squash', 'side');
  assert.match(read(dir, 'docs/STATE.md'), /booking\.cancel/);

  ok('reset', '-q', '--hard', 'HEAD');
  assert.equal(read(dir, 'docs/STATE.md'), old);
  ok('merge', '-q', '--no-edit', 'side');
  assert.match(read(dir, 'docs/STATE.md'), /booking\.cancel/);
});

test('pre-push runs verify.quick and blocks when it fails', async () => {
  const dir = await repo();
  const f = path.join(dir, '.keel/project.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), verify: { quick: 'exit 3' } }));
  await keel(dir, ['githooks', 'install']);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'cfg');
  const remote = fs.mkdtempSync(path.join(path.dirname(dir), 'remote-'));
  execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
  git(dir, 'remote', 'add', 'origin', remote);
  const r = git(dir, 'push', '-q', 'origin', 'HEAD:main');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /verify\.quick failed \(exit 3\)/);
});
