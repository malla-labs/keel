import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { keel, productQuestion, project, read, write } from './helpers.mjs';

test('a question that breaks the pattern is refused with every problem listed', async () => {
  const dir = await project();
  const r = await keel(dir, ['question', 'add', '--kind', 'engineering', '--question', 'Refund? And fees?', '--option', 'Yes', '--option', 'No']);
  assert.equal(r.code, 1);
  for (const p of ['one "?"', 'blocks is empty', 'exactly one option must be recommended', 'default is empty']) assert.ok(r.err.includes(p), p);
});

test('a valid question is numbered and rendered in the pattern', async () => {
  const dir = await project();
  const r = await keel(dir, productQuestion);
  assert.deepEqual(JSON.parse(r.out), { id: 1, kind: 'product' });
  const md = read(dir, 'docs/decisions/OPEN_QUESTIONS.md');
  assert.match(md, /### Q-1 · product\n\n\*\*Question:\*\* What refund/);
  assert.match(md, /- A\) 50% refund \*\*\(recommended\)\*\*\n- B\) No refund\n/);
  assert.match(read(dir, 'docs/STATE.md'), /- Q-1: What refund/);
});

test('the same question cannot be open twice', async () => {
  const dir = await project();
  await keel(dir, productQuestion);
  assert.match((await keel(dir, productQuestion)).err, /already open as Q-1/);
});

test('only an owner answers a product question; numbers are never reused', async () => {
  const dir = await project();
  await keel(dir, productQuestion);
  assert.match((await keel(dir, ['question', 'answer', 'Q-1', '--answer', 'A', '--by', 'lead'])).err, /Only an owner \(owner\) answers product question Q-1/);
  const ok = await keel(dir, ['question', 'answer', 'Q-1', '--answer', 'A', '--by', 'owner', '--quote', 'half']);
  assert.equal(ok.code, 0);
  assert.match(read(dir, 'docs/decisions/RESOLUTIONS_2026-11-25.md'), /\| Q-1 \| What refund.*\| A\) 50% refund \("half"\) \| owner \|/);
  assert.match(read(dir, 'docs/decisions/OPEN_QUESTIONS.md'), /## For the owner\n\nNone\./);
  const next = await keel(dir, [...productQuestion.slice(0, 5), 'Is a no-show refunded at all?', ...productQuestion.slice(6)]);
  assert.equal(JSON.parse(next.out).id, 2);
});

test('an answer with work becomes a ticket shown in the state', async () => {
  const dir = await project();
  await keel(dir, ['feature', 'add', 'booking.cancel', '--title', 'Cancel a booking']);
  await keel(dir, [...productQuestion, '--feature', 'booking.cancel']);
  await keel(dir, ['question', 'answer', '1', '--answer', 'A', '--by', 'owner', '--work', 'Add the 50% band to the refund calculator']);
  assert.match(read(dir, 'docs/STATE.md'), /### Drafts\n\n- T-1 Add the 50% band to the refund calculator \(`booking.cancel`\)/);
});

test('a hand edit of the generated file is caught by check', async () => {
  const dir = await project();
  await keel(dir, productQuestion);
  const fs = await import('node:fs');
  fs.appendFileSync(`${dir}/docs/decisions/OPEN_QUESTIONS.md`, '\nextra\n');
  const r = await keel(dir, ['check']);
  assert.equal(r.code, 1);
  assert.match(r.out, /out of date/);
});

test('two questions joined by "and does" are refused; typed option labels are stripped', async () => {
  const dir = await project();
  const joined = [...productQuestion.slice(0, 5), 'What refund applies under 24 hours, and does exactly 24 hours count as the 50% band?', ...productQuestion.slice(6)];
  assert.match((await keel(dir, joined)).err, /ask one thing: it joins a second question/);
  const labelled = productQuestion.map((a) => (a === '*50% refund' ? '*A) 50% refund' : a === 'No refund' ? 'B. No refund' : a));
  await keel(dir, labelled);
  assert.match(read(dir, 'docs/decisions/OPEN_QUESTIONS.md'), /- A\) 50% refund \*\*\(recommended\)\*\*\n- B\) No refund\n/);
});

test('a withdrawn question leaves the list and is filed with its reason', async () => {
  const dir = await project();
  await keel(dir, productQuestion);
  assert.match((await keel(dir, ['question', 'withdraw', '1', '--by', 'lead'])).err, /--reason is required/);
  assert.equal((await keel(dir, ['question', 'withdraw', 'Q-1', '--by', 'lead', '--reason', 'split into Q-2 and Q-3'])).code, 0);
  assert.match(read(dir, 'docs/decisions/RESOLUTIONS_2026-11-25.md'), /\| Q-1 \| .* \| Withdrawn: split into Q-2 and Q-3 \| lead \|/);
  assert.equal((await keel(dir, ['check'])).code, 0);
});

test('a product question may recommend nothing; a recommendation may name its source', async () => {
  const dir = await project();
  const base = ['question', 'add', '--kind', 'product', '--question', 'Which fee does a host pay per booking?', '--blocks', 'Payouts need the number.', '--default', 'No fee until the owner answers.'];
  const none = await keel(dir, [...base, '--option', '10%', '--option', '15%']);
  assert.equal(none.code, 0, none.err);
  assert.match(read(dir, 'docs/decisions/OPEN_QUESTIONS.md'), /_No recommendation: the owner decides\._/);
  const sourced = await keel(dir, ['question', 'add', '--kind', 'product', '--question', 'Which tax applies to the fee?', '--blocks', 'Invoices need it.', '--default', 'None until answered.', '--option', '*VAT 13%', '--option', 'None', '--source', 'the accountant, email of 2026-11-20']);
  assert.equal(sourced.code, 0, sourced.err);
  assert.match(read(dir, 'docs/decisions/OPEN_QUESTIONS.md'), /\*\*Recommendation source:\*\* the accountant/);
  const two = await keel(dir, ['question', 'add', '--kind', 'product', '--question', 'Which currency is shown?', '--blocks', 'Prices need it.', '--default', 'USD.', '--option', '*USD', '--option', '*EUR']);
  assert.match(two.err, /at most one option may be recommended/);
  const eng = await keel(dir, ['question', 'add', '--kind', 'engineering', '--question', 'Which queue carries refunds?', '--blocks', 'Refunds run later.', '--default', 'A table.', '--option', 'Postgres', '--option', 'Redis']);
  assert.match(eng.err, /exactly one option must be recommended/);
});

test('hand-kept questions are imported with their numbers, uids, dates and sections; the file keeps its own header', async () => {
  const dir = await project();
  write(dir, 'docs/decisions/OPEN_QUESTIONS.md', '# Open questions\n\nTeam and accountant first. Contradictions: see CONTRADICTIONS.md.\n');
  assert.equal((await keel(dir, ['question', 'mark'])).code, 0);
  write(dir, 'import.json', JSON.stringify({ questions: [
    { id: 12, uid: 'abc12345', asked: '2026-10-02', kind: 'product', section: 'Team and accountant', question: 'Which invoice series is used?', blocks: 'Invoices.', options: ['A1', 'B1'], default: 'A1.' },
    { id: 40, splitFrom: 12, asked: '2026-10-03', kind: 'engineering', question: 'Where are invoices stored?', blocks: 'Storage.', options: ['*Postgres', 'Files'], default: 'Postgres.' },
  ] }));
  const r = await keel(dir, ['question', 'import', '--file', 'import.json']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { imported: [12, 40], lastId: 40 });
  const store = JSON.parse(read(dir, '.keel/questions.json'));
  assert.equal(store.open[0].uid, 'abc12345');
  assert.equal(store.open[0].asked, '2026-10-02');
  const md = read(dir, 'docs/decisions/OPEN_QUESTIONS.md');
  assert.match(md, /^# Open questions\n\nTeam and accountant first\. Contradictions: see CONTRADICTIONS\.md\./);
  assert.match(md, /### Team and accountant\n\n#### Q-12 · product/);
  assert.match(md, /### Q-40 · engineering · split from Q-12/);
  assert.equal(JSON.parse((await keel(dir, ['question', 'add', '--json', JSON.stringify({ kind: 'engineering', question: 'Which log level?', blocks: 'Logs.', options: ['*info', 'debug'], default: 'info.' })])).out).id, 41);
  assert.match((await keel(dir, ['question', 'import', '--file', 'import.json'])).err, /Q-12 already exists/);
  assert.equal((await keel(dir, ['check'])).code, 0);
  assert.match((await keel(dir, ['question'])).err, /keel question add/);
});

test('question mark on a file keel wrote whole drops the old generated body, and the text outside the block is editable', async () => {
  const dir = await project();
  await keel(dir, productQuestion);
  // A file marked by 0.11.0 on top of the old generated body: every question twice.
  const old = read(dir, 'docs/decisions/OPEN_QUESTIONS.md');
  write(dir, 'docs/decisions/OPEN_QUESTIONS.md', `${old}\n<!-- keel:questions -->\n<!-- /keel:questions -->\n`);
  await keel(dir, ['render']);
  assert.equal(read(dir, 'docs/decisions/OPEN_QUESTIONS.md').match(/### Q-1 /g).length, 2);
  const r = await keel(dir, ['question', 'mark']);
  assert.deepEqual(JSON.parse(r.out), { added: false, removedOldGeneratedBody: true });
  const md = read(dir, 'docs/decisions/OPEN_QUESTIONS.md');
  assert.equal(md.match(/### Q-1 /g).length, 1);
  assert.match(md, /^# Open questions\n\n<!-- keel:questions -->/);
  assert.doesNotMatch(md, /Do not edit: use/);
  assert.equal((await keel(dir, ['check'])).code, 0);

  const file = path.join(dir, 'docs/decisions/OPEN_QUESTIONS.md');
  const guard = (content) => keel(dir, ['hook', 'guard'], JSON.stringify({ cwd: dir, tool_name: 'Write', tool_input: { file_path: file, content } }));
  assert.equal((await guard(md.replace('# Open questions\n', '# Open questions\n\nTeam and accountant first.\n'))).code, 0);
  const inside = await guard(md.replace('50% refund', '60% refund'));
  assert.equal(inside.code, 2);
  assert.match(inside.err, /block between <!-- keel:questions -->/);
  const bash = await keel(dir, ['hook', 'guard'], JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command: `sed -i '' -e '1a\\
Pointer.' ${file}` } }));
  assert.equal(bash.code, 0, bash.err);

  // A fresh, never-marked generated file: mark keeps only the title.
  const fresh = await project();
  await keel(fresh, productQuestion);
  assert.deepEqual(JSON.parse((await keel(fresh, ['question', 'mark'])).out), { added: true, removedOldGeneratedBody: true });
  assert.equal(read(fresh, 'docs/decisions/OPEN_QUESTIONS.md').match(/### Q-1 /g).length, 1);
});
