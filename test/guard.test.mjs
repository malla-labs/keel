import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { decision, keel, project, read, write } from './helpers.mjs';

const edit = (dir, rel) => JSON.stringify({ cwd: dir, tool_name: 'Edit', tool_input: { file_path: path.join(dir, rel) } });
const bash = (dir, command) => JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command } });

async function scoped() {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel a booking', '--files', 'src/bookings/**']);
  await keel(dir, ['scope', 'start', 'booking.cancel']);
  return dir;
}

test('with a scope, edits outside it are blocked and inside it allowed', async () => {
  const dir = await scoped();
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'src/bookings/cancel.ts'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'docs/notes.md'))).code, 0);
  const out = await keel(dir, ['hook', 'guard'], edit(dir, 'src/payments/pay.ts'));
  assert.equal(out.code, 2);
  assert.match(out.err, /outside the scope of booking\.cancel/);
});

test('widening needs a reason and then allows the path', async () => {
  const dir = await scoped();
  assert.match((await keel(dir, ['scope', 'widen', 'src/payments/**'])).err, /--reason is required/);
  await keel(dir, ['scope', 'widen', 'src/payments/**', '--reason', 'refund calls the payment port']);
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'src/payments/pay.ts'))).code, 0);
});

test('dependency changes need a decision, by file or by install command', async () => {
  const dir = await project();
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'package.json'))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'pnpm add zod'))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'pnpm install'))).code, 0);
  assert.match((await keel(dir, ['scope', 'deps', 'P-001'])).err, /does not exist/);
  await decision(dir);
  await keel(dir, ['scope', 'deps', 'P-001']);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'pnpm add zod'))).code, 0);
});

test('generated and CLI-owned files cannot be edited by hand or by shell', async () => {
  const dir = await project();
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'docs/decisions/OPEN_QUESTIONS.md'))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, '.keel/questions.json'))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, "echo '{}' > .keel/features.json"))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'cat .keel/features.json'))).code, 0);
});

test('light mode keeps only the generated-file guard', async () => {
  const dir = await project(['--mode', 'light']);
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'package.json'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'docs/decisions/OPEN_QUESTIONS.md'))).code, 2);
});

test('hooks allow everything outside a keel project and on bad input', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nokeel-'));
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'package.json'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], 'not json')).code, 0);
});

test('the stop hook blocks once on failing changed files, then lets go', async () => {
  const dir = await project();
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
  const fs = await import('node:fs');
  fs.writeFileSync(path.join(dir, 'a.test.ts'), "test('x', () => {});\n");
  const first = await keel(dir, ['hook', 'stop'], JSON.stringify({ cwd: dir }));
  assert.equal(first.code, 2);
  assert.match(first.err, /a\.test\.ts:1: test cites nothing/);
  assert.equal((await keel(dir, ['hook', 'stop'], JSON.stringify({ cwd: dir, stop_hook_active: true }))).code, 0);
});

test('the rules file cannot be edited by the work it checks', async () => {
  const dir = await project();
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, '.keel/project.json'))).code, 2);
});

test('the stop gate lets through after its block limit, saying what still fails', async () => {
  const dir = await project();
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
  const fs = await import('node:fs');
  fs.writeFileSync(path.join(dir, 'a.test.ts'), "test('x', () => {});\n");
  const ev = JSON.stringify({ cwd: dir, session_id: 's1' });
  assert.equal((await keel(dir, ['hook', 'stop'], ev)).code, 2);
  assert.equal((await keel(dir, ['hook', 'stop'], ev)).code, 2);
  const third = await keel(dir, ['hook', 'stop'], ev);
  assert.equal(third.code, 0);
  assert.match(third.out, /let through after 2 blocks/);
  assert.equal((await keel(dir, ['hook', 'stop'], JSON.stringify({ cwd: dir, session_id: 's2' }))).code, 2);
});

test('observe mode logs what it would block and lets go', async () => {
  const dir = await project();
  const fs = await import('node:fs');
  const f = path.join(dir, '.keel/project.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), gate: 'observe' }));
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.test.ts'), "test('x', () => {});\n");
  assert.equal((await keel(dir, ['hook', 'stop'], JSON.stringify({ cwd: dir }))).code, 0);
  assert.match(fs.readFileSync(path.join(dir, '.keel/gate.log'), 'utf8'), /would have blocked/);
});

test('Claude may not skip git hooks', async () => {
  const dir = await project();
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'git commit --no-verify -m x'))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'git commit -nm x'))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'git push --no-verify'))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'git commit -m "no verify needed"'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'git log -n 5'))).code, 0);
});

test('in full mode, code cannot change while no feature is in progress; docs can', async () => {
  const dir = await project();
  const r = await keel(dir, ['hook', 'guard'], edit(dir, 'src/a.ts'));
  assert.equal(r.code, 2);
  assert.match(r.err, /No feature is in progress/);
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'docs/notes.md'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'catalogue/poses.json'))).code, 0);
});

test('a Bash write is judged like an edit, after a leading cd', async () => {
  const dir = await scoped();
  const blocked = await keel(dir, ['hook', 'guard'], bash(dir, "cat > src/payments/pay.ts <<'EOF'\nx\nEOF"));
  assert.equal(blocked.code, 2);
  assert.match(blocked.err, /outside the scope[\s\S]*This Bash command writes src\/payments\/pay\.ts/);
  assert.equal((await keel(dir, ['hook', 'guard'], bash('/', `cd ${dir} && echo x >> src/payments/pay.ts`))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'echo x > src/bookings/a.ts 2>&1'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'node x.mjs > /dev/null 2>&1'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'cat > package.json <<EOF\n{}\nEOF'))).code, 2);
});

test('package.json: scripts may change freely, dependencies need a decision', async () => {
  const dir = await project();
  const fs = await import('node:fs');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'x' }, dependencies: { a: '1' } }));
  const write = (content) => JSON.stringify({ cwd: dir, tool_name: 'Write', tool_input: { file_path: path.join(dir, 'package.json'), content } });
  assert.equal((await keel(dir, ['hook', 'guard'], write(JSON.stringify({ scripts: { test: 'y' }, dependencies: { a: '1' } })))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], write(JSON.stringify({ scripts: { test: 'x' }, dependencies: { a: '1', zod: '3' } })))).code, 2);
  const ed = (o, n) => JSON.stringify({ cwd: dir, tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'package.json'), old_string: o, new_string: n } });
  assert.equal((await keel(dir, ['hook', 'guard'], ed('"test":"x"', '"test":"z"'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], ed('"a":"1"', '"a":"2"'))).code, 2);
});

test('text inside quotes and heredocs is never read as a redirect', async () => {
  const dir = await scoped();
  const msg = "git commit -F - <<'EOF'\nAdd cancel\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nEOF";
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, msg))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, 'git commit -m "a > b: <x@y.z>"'))).code, 0);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, "echo 'x' > src/payments/p.ts"))).code, 2);
  assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, "cat > src/payments/p.ts <<'EOF'\nconst a = b > c;\nEOF"))).code, 2);
});

test('a git worktree without its own .keel/ is not the project of the checkout around it', async () => {
  const dir = await project();
  const wt = path.join(dir, '.claude/worktrees/feature-x');
  write(wt, '.git', 'gitdir: ../../../.git/worktrees/feature-x\n');
  write(wt, 'src/a.ts', 'export const a = 1;\n');
  const r = await keel(wt, ['progress']);
  assert.equal(r.code, 1);
  assert.match(r.err, /no \.keel\/ of its own/);
  const brief = await keel(wt, ['hook', 'brief'], JSON.stringify({ cwd: wt }));
  assert.match(brief.out, /Commit \.keel\/ and keel's docs/);
  // A plain subfolder of the project still finds it.
  write(dir, 'src/sub/b.ts', '');
  assert.equal((await keel(path.join(dir, 'src/sub'), ['state'])).code, 0);
});

test('proposals: Claude proposes, the owner applies from their own terminal; the guard refuses apply and config set', async () => {
  const dir = await project();
  const bash = (command) => keel(dir, ['hook', 'guard'], JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command } }));
  for (const c of ['keel apply p1', 'cd x && keel reject p1 --reason no', 'node "/u/.claude/plugins/cache/keel/keel/0.11.0/bin/keel" apply p1', 'keel config set verify.quick "npm test"']) {
    const r = await bash(c);
    assert.equal(r.code, 2, c);
    assert.match(r.err, /owner's acts/);
  }
  assert.equal((await bash('git commit -m "explain keel apply"')).code, 0);
  assert.equal((await bash('python3 -c "import json; json.dump({}, open(\'.keel/features.json\', \'w\'))"')).code, 2);
  assert.equal((await bash('python3 -c "import json; print(json.load(open(\'.keel/features.json\')))"')).code, 0);

  const p = await keel(dir, ['propose', '--reason', 'the tests run with npm', '--', 'config', 'set', 'verify.quick', 'npm test']);
  assert.equal(p.code, 0, p.err);
  assert.deepEqual(JSON.parse(p.out), { id: 'p1', preview: '.keel/project.json verify.quick: null → "npm test"', apply: 'keel apply p1' });
  assert.match((await keel(dir, ['proposals'])).out, /p1 · .*\n  \.keel\/project\.json verify\.quick: null → "npm test"\n  why: the tests run with npm/);
  const a = await keel(dir, ['apply', 'p1']);
  assert.equal(a.code, 0, a.err);
  assert.equal(JSON.parse(read(dir, '.keel/project.json')).verify.quick, 'npm test');
  assert.equal((await keel(dir, ['proposals'])).out, 'No open proposals.');
  assert.match(read(dir, '.keel/history.jsonl'), /"type":"proposal.apply"/);

  assert.match((await keel(dir, ['config', 'set', 'gate', '"sometimes"'])).err, /gate must be/);
  assert.equal(JSON.parse(read(dir, '.keel/project.json')).gate, 'enforce');
  assert.match((await keel(dir, ['propose', '--reason', 'x', '--', 'apply', 'p1'])).err, /cannot be proposed/);
});

test('sed -i: options and their arguments are never read as files; a file outside the repository is not judged', async () => {
  const dir = await project(['--mode', 'full']);
  await keel(dir, ['feature', 'add', 'pay.charge', '--title', 'Charges', '--files', 'src/pay/**']);
  await keel(dir, ['scope', 'start', 'pay.charge']);
  const bash = (command) => keel(dir, ['hook', 'guard'], JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command } }));
  assert.equal((await bash("sed -i '' -e '3,4d' -e '6,434d' /tmp/elsewhere/OPEN_QUESTIONS.md")).code, 0);
  assert.equal((await bash("sed -i.bak -e 's/a/b/' src/pay/a.ts")).code, 0);
  const out = await bash("sed -i '' -e 's/a/b/' src/other/a.ts");
  assert.equal(out.code, 2);
  assert.match(out.err, /src\/other\/a\.ts is outside the scope/);
  assert.doesNotMatch(out.err, /-e is outside/);
  assert.equal((await bash("sed -i 's/a/b/' src/pay/a.ts src/other/b.ts")).code, 2);
});

// The refused commands of 2026-12-21 on a project with seven parallel sessions, and what must stay refused.
test('work in a scratch folder is never refused, however the command gets there', async () => {
  const dir = await scoped();
  const fs = await import('node:fs');
  const os = await import('node:os');
  const s = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-'));
  const free = [
    `cd ${s}\ncat > seed2.py <<'E'\nimport sys; sys.argv=['x','none']\nprint("a > b")\nE\npython3 seed2.py`,
    `S=${s}; W=${dir}; cd $S\nsed -i '' "s|^const a={}|x \\$1|" seed.mjs\ncat > lib.mjs <<EOF\nconst r = '$W/package.json'\nEOF`,
    `cd ${dir}; cat a.ts | head -7; cd ${s}; node seed.mjs 2>&1 | tail -4; (node base.mjs > base.out 2>&1 & p=$!; for i in $(seq 100); do kill -0 $p 2>/dev/null || break; done); cut -c1-9 base.out`,
    `(cd ${s} && echo x > in-subshell.ts)`,
    `cd "$SOMEWHERE" && echo x > note.ts`,
    `D=$(mktemp -d); echo x > "$D/a.ts"; cp src/a.ts $D/`,
    `echo x > ${s}/a.ts`,
  ];
  for (const c of free) {
    const r = await keel(dir, ['hook', 'guard'], bash(dir, c));
    assert.equal(r.code, 0, `${c}\n${r.err}`);
  }
  // Leaving the subshell or the scratch folder is back in the project.
  for (const c of [`(cd ${s} && ls)\necho x > src/payments/a.ts`, `cd ${s}\ncd ${dir}\necho x > src/payments/a.ts`, `W=${dir}\ncd ${s}\necho x > $W/src/payments/a.ts`]) {
    assert.equal((await keel(dir, ['hook', 'guard'], bash(dir, c))).code, 2, c);
  }
});

test('variables the command sets are read; one it cannot know is not called a violation', async () => {
  const dir = await scoped();
  const run = (c) => keel(dir, ['hook', 'guard'], bash(dir, c));
  assert.equal((await run("cd docs/decisions/platform\nB=a-rule.md\nmv P-757-$B P-755-$B && sed -i '' '1s/^# P-757:/# P-755:/' P-755-$B; cd ../../..")).code, 0);
  assert.equal((await run('for f in a b; do echo x > src/payments/$f.ts; done')).code, 0);
  const out = await run('P=src/payments\necho x > "$P/pay.ts"');
  assert.equal(out.code, 2);
  assert.match(out.err, /src\/payments\/pay\.ts is outside/);
});

test('a redirect after sed -i is not a file it edits; copies into a folder are judged by the file they make', async () => {
  const dir = await scoped();
  const run = (c) => keel(dir, ['hook', 'guard'], bash(dir, c));
  write(dir, 'src/bookings/a.ts', '');
  assert.equal((await run("sed -i '' 's/a/b/' src/bookings/a.ts docs/N1CO.md 2>/dev/null; git add -A")).code, 0);
  assert.equal((await run('cp /tmp/a.ts src/bookings')).code, 0);
  assert.match((await run('cp /tmp/a.ts /tmp/b.ts src/payments/')).err, /src\/payments\/a\.ts is outside/);
  assert.equal((await run('[[ 2 > 1 ]] && echo $((3 > 2)) # it\'s > fine')).code, 0);
  assert.equal((await run('git commit -m "$(cat <<\'EOF\'\nit\'s (a > b)\nEOF\n)"')).code, 0);
});

test('reading keel\'s files is free; writing them is refused from any folder and in any shape', async () => {
  const dir = await scoped();
  const run = (c) => keel(dir, ['hook', 'guard'], bash(dir, c));
  for (const c of [
    'S=/tmp/x; cp .keel/features.json $S/before.json; git show HEAD:.keel/features.json > $S/head.json',
    "mv docs/a.md docs/b.md\nkeel decision renumber docs/b.md --refs '.keel/features.json'",
    "cd /tmp && python3 - <<'E'\nopen('x','w').write('.keel/features.json')\nE",
  ]) {
    const r = await run(c);
    assert.equal(r.code, 0, `${c}\n${r.err}`);
  }
  for (const c of [
    'rm .keel/tickets.json', 'mv .keel/tickets.json /tmp/t.json', 'cp /tmp/tickets.json .keel/', 'cp /tmp/t.json ".keel/tickets.json" 2>/dev/null',
    'cd .keel\necho x >> history.jsonl', 'echo x | tee -a .keel/history.jsonl', "sed -i '' 's/a/b/' .keel/features.json", 'truncate -s 0 .keel/reviews.json',
    'echo x > $ROOT/.keel/scope.json', "bash -c 'echo x > .keel/scope.json'", 'ls | xargs rm .keel/scope.json', 'sudo rm -f .keel/scope.json', `cd /tmp && rm ${dir}/.keel/scope.json`,
    "node -e 'require(\"fs\").writeFileSync(\".keel/tickets.json\", \"{}\")'",
  ]) {
    const r = await run(c);
    assert.equal(r.code, 2, c);
    assert.match(r.err, /written by the keel CLI only/, c);
  }
});

test('one widen takes several globs with one reason, as one event; what is in scope already is not added', async () => {
  const dir = await scoped();
  const r = JSON.parse((await keel(dir, ['scope', 'widen', 'src/payments/**', 'src/{a,b}/**', 'docs/notes.md', 'src/bookings/x/**', '--reason', 'the refund'])).out);
  assert.deepEqual(r.added, ['src/payments/**', 'src/{a,b}/**']);
  assert.deepEqual(r.already, ['docs/notes.md', 'src/bookings/x/**']);
  const events = () => read(dir, '.keel/history.jsonl').split('\n').filter((l) => l.includes('scope.widen')).map((l) => JSON.parse(l));
  assert.deepEqual(events().map((e) => [e.glob, e.reason]), [['src/payments/**,src/{a,b}/**', 'the refund']]);
  assert.equal((await keel(dir, ['hook', 'guard'], edit(dir, 'src/b/x.ts'))).code, 0);
  await keel(dir, ['scope', 'widen', 'src/payments/pay.ts', '--reason', 'again']);
  assert.equal(events().length, 1);
  assert.match((await keel(dir, ['scope', 'widen', '--reason', 'x'])).err, /Name the globs/);
});

test('a scope that does not fit the ticket is said at the start, and when it keeps growing for another ticket', async () => {
  const dir = await project();
  write(dir, 'src/admin/verify.ts', '');
  await keel(dir, ['feature', 'add', 'host.requests', '--title', 'Requests', '--files', 'src/host/**']);
  await keel(dir, ['feature', 'add', 'admin.verify', '--title', 'Verification', '--files', 'src/admin/**']);
  await keel(dir, ['ticket', 'add', 'Reject for good in src/admin/verify.ts', '--feature', 'host.requests', '--accept', 'A final rejection stays']);
  await keel(dir, ['ticket', 'add', 'Allow one more attempt', '--feature', 'admin.verify', '--accept', 'One more attempt is allowed']);
  const start = JSON.parse((await keel(dir, ['ticket', 'start', 'T-1'])).out);
  assert.deepEqual(start.scope, ['src/host/**']);
  assert.match(start.notice, /T-1 names src\/admin\/verify\.ts, outside the scope of host\.requests/);
  await keel(dir, ['ticket', 'stop', 'T-1']);
  const w = JSON.parse((await keel(dir, ['scope', 'widen', 'src/admin/**', 'db/**', 'api/**', '--reason', 'T-2'])).out);
  assert.match(w.notice, /grown by 3 paths[\s\S]*T-2 admin\.verify/);
  await keel(dir, ['scope', 'clear']);
  assert.equal(JSON.parse((await keel(dir, ['ticket', 'start', 'T-2'])).out).notice, undefined);
});
