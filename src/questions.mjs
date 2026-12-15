import { randomUUID } from 'node:crypto';
import { requireOwner } from './team.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fail, readJSON, today, writeJSON, writeText } from './util.mjs';
import { indexDecisions, loadDecisions } from './decisions.mjs';
import { loadFeatures } from './features.mjs';

const EMPTY = { lastId: 0, open: [] };
const KEYS = ['A', 'B', 'C', 'D'];

export function loadQuestions(project) {
  return readJSON(project.paths.questions, EMPTY);
}

/** Returns every problem with one question; an empty list means it follows the pattern. */
export function questionProblems(q, project, { wording = true } = {}) {
  const p = [];
  if (!['product', 'engineering'].includes(q.kind)) p.push('kind must be "product" or "engineering"');
  const text = String(q.question ?? '').trim();
  if (!text) p.push('question is empty');
  else {
    if (wording && !text.endsWith('?')) p.push('question must end with "?"');
    if (wording && (text.match(/\?/g) || []).length > 1) p.push('question must ask one thing (one "?")');
    if (wording && /(?:,|;)?\s+(?:and|or|also|plus)\s+(?:does|do|is|are|should|what|who|when|where|how|which|can|could|will|would|must)\b/i.test(text)) p.push('question must ask one thing: it joins a second question with "and/or …"; split it into two questions');
    if (wording && text.length > 300) p.push('question must be 300 characters or fewer; put detail in "blocks"');
  }
  if (!String(q.blocks ?? '').trim()) p.push('blocks is empty: say what this answer unblocks; a question that blocks nothing is not asked');
  const opts = Array.isArray(q.options) ? q.options : [];
  if (opts.length < 2 || opts.length > 4) p.push('options must be 2 to 4');
  const rec = opts.filter((o) => o.recommended);
  // The owner's call (product) may come with no recommendation: none is better than an invented one.
  if (q.kind === 'product' ? rec.length > 1 : rec.length !== 1) p.push(q.kind === 'product' ? 'at most one option may be recommended' : 'exactly one option must be recommended');
  if (q.source && !rec.length) p.push('source is given but no option is recommended: the source backs a recommendation');
  opts.forEach((o, i) => {
    if (o.key !== KEYS[i]) p.push(`option ${i + 1} must have key ${KEYS[i]}`);
    if (!String(o.text ?? '').trim()) p.push(`option ${KEYS[i]} has no text`);
  });
  if (!String(q.default ?? '').trim()) p.push('default is empty: say what gets built if nobody answers, and how it is reversed');
  if (q.feature && project) {
    const features = loadFeatures(project);
    if (!features[q.feature]) p.push(`feature "${q.feature}" is not in .keel/features.json`);
  }
  if (q.decision && project) {
    if (!indexDecisions(loadDecisions(project)).has(q.decision)) p.push(`decision ${q.decision} does not exist`);
  }
  return p;
}

/**
 * Adds a question. Options come as plain strings; the one marked with a leading "*" is recommended.
 * Numbers are never reused.
 */
export function addQuestion(project, input) {
  const options = (input.options ?? []).map((o, i) => {
    const raw = typeof o === 'string' ? o : o.text;
    const recommended = typeof o === 'string' ? raw.trim().startsWith('*') : Boolean(o.recommended);
    const clean = String(raw ?? '').trim().replace(/^\*\s*/, '').replace(/^\(?[A-Da-d1-4][).:\]]\s+/, '');
    return { key: KEYS[i], text: clean, ...(recommended ? { recommended: true } : {}) };
  });
  const q = {
    kind: input.kind,
    question: String(input.question ?? '').trim(),
    blocks: String(input.blocks ?? '').trim(),
    options,
    default: String(input.default ?? '').trim(),
    ...(input.feature ? { feature: input.feature } : {}),
    ...(input.decision ? { decision: input.decision } : {}),
    ...(String(input.source ?? '').trim() ? { source: String(input.source).trim() } : {}),
    ...(String(input.section ?? '').trim() ? { section: String(input.section).trim() } : {}),
  };
  const problems = questionProblems(q, project);
  if (problems.length) fail(`The question does not follow the pattern:\n- ${problems.join('\n- ')}`);
  const store = loadQuestions(project);
  const dup = store.open.find((o) => o.question.toLowerCase() === q.question.toLowerCase());
  if (dup) fail(`The same question is already open as Q-${dup.id}.`);
  const id = store.lastId + 1;
  store.lastId = id;
  store.open.push({ id, uid: randomUUID().slice(0, 8), ...q, asked: today() });
  writeJSON(project.paths.questions, store);
  renderOpenQuestions(project);
  return { id, kind: q.kind };
}

/**
 * Answers a question: it leaves the open list and the answer is filed in the day's resolutions.
 * With --work, the result names the feature the work goes to; the CLI makes it a ticket.
 */
export function answerQuestion(project, idArg, opts) {
  const { cfg } = project;
  const id = Number(String(idArg).replace(/^Q-?/i, ''));
  const store = loadQuestions(project);
  const i = store.open.findIndex((q) => q.id === id);
  if (i === -1) fail(`Q-${id} is not open.`, 'List open questions with `keel question list`.');
  const q = store.open[i];
  const by = String(opts.by ?? '').trim();
  if (!by) fail('--by is required: who answered.');
  if (q.kind === 'product') requireOwner(project, by, `answers product question Q-${id}`);
  let answer = String(opts.answer ?? '').trim();
  if (!answer) fail('--answer is required.');
  const opt = q.options.find((o) => o.key === answer.toUpperCase());
  if (opt) answer = `${opt.key}) ${opt.text}`;
  if (opts.decision && !indexDecisions(loadDecisions(project)).has(opts.decision)) fail(`Decision ${opts.decision} does not exist. Write it first with \`keel decision new\`.`);
  const work = opts.work && opts.work !== true ? String(opts.work).trim() : '';
  const fid = opts.feature && opts.feature !== true ? String(opts.feature).trim() : q.feature;
  if (work) {
    if (!fid) fail(`Q-${id} names no feature, so --work has nowhere to go. Pass --feature <id> or record the work in the decision.`);
    if (!loadFeatures(project)[fid]) fail(`No feature "${fid}".`);
  }
  const date = today();
  const where = opts.decision ?? (work ? 'Ticket' : 'This file');
  const quote = opts.quote ? ` ("${String(opts.quote).trim()}")` : '';
  appendResolution(project, date, `| Q-${id} | ${cell(q.question)} | ${cell(answer + quote)} | ${by} | ${cell(where)} |`);
  store.open.splice(i, 1);
  store.closed = [...(store.closed ?? []), { id, ...(q.uid ? { uid: q.uid } : {}), answered: date, by, ...(opts.decision ? { decision: opts.decision } : {}) }];
  writeJSON(project.paths.questions, store);
  renderOpenQuestions(project);
  return { id, answer, filed: path.relative(project.root, resolutionFile(project, date)), ...(work ? { work: { text: work, feature: fid } } : {}) };
}

/** Withdraws a question nobody needs answered, or one to be replaced by better-worded ones. */
export function withdrawQuestion(project, idArg, opts) {
  const id = Number(String(idArg).replace(/^Q-?/i, ''));
  const store = loadQuestions(project);
  const i = store.open.findIndex((q) => q.id === id);
  if (i === -1) fail(`Q-${id} is not open.`);
  const reason = String(opts.reason ?? '').trim();
  if (!reason) fail('--reason is required: why the question is withdrawn, and what replaces it (Q-numbers).');
  const by = String(opts.by ?? '').trim();
  if (!by) fail('--by is required.');
  const q = store.open[i];
  appendResolution(project, today(), `| Q-${id} | ${cell(q.question)} | Withdrawn: ${cell(reason)} | ${by} | — |`);
  store.open.splice(i, 1);
  store.closed = [...(store.closed ?? []), { id, ...(q.uid ? { uid: q.uid } : {}), withdrawn: today(), by }];
  writeJSON(project.paths.questions, store);
  renderOpenQuestions(project);
  return { id, withdrawn: true };
}

function cell(s) {
  return String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

/**
 * Imports questions kept by hand before keel, keeping their numbers, uids and asked dates.
 * `items` is a list of question objects (options as strings, a leading "*" marks the recommended one),
 * each with `id` and optionally `uid`, `asked`, `section` and `splitFrom` (the number of a hand-written
 * question it was split from, for questions that asked several things). Wording rules are not applied:
 * the text is kept as it was asked.
 */
export function importQuestions(project, items) {
  if (!Array.isArray(items) || !items.length) fail('Nothing to import: give a JSON list of questions (or { "questions": [...] }).');
  const store = loadQuestions(project);
  const taken = new Set([...store.open.map((q) => q.id), ...(store.closed ?? []).map((c) => c.id)]);
  const problems = [];
  const added = [];
  for (const [i, input] of items.entries()) {
    const id = Number(String(input.id ?? '').replace(/^Q-?/i, ''));
    const where = `item ${i + 1}${id ? ` (Q-${id})` : ''}`;
    if (!Number.isInteger(id) || id < 1) { problems.push(`${where}: id must be the question's number`); continue; }
    if (taken.has(id)) { problems.push(`${where}: Q-${id} already exists`); continue; }
    const options = (input.options ?? []).map((o, k) => {
      const raw = typeof o === 'string' ? o : o.text;
      const recommended = typeof o === 'string' ? raw.trim().startsWith('*') : Boolean(o.recommended);
      return { key: KEYS[k], text: String(raw ?? '').trim().replace(/^\*\s*/, ''), ...(recommended ? { recommended: true } : {}) };
    });
    const q = {
      id,
      uid: String(input.uid ?? '').trim() || randomUUID().slice(0, 8),
      kind: input.kind,
      question: String(input.question ?? '').trim(),
      blocks: String(input.blocks ?? '').trim(),
      options,
      default: String(input.default ?? '').trim(),
      ...(input.feature ? { feature: input.feature } : {}),
      ...(input.decision ? { decision: input.decision } : {}),
      ...(String(input.source ?? '').trim() ? { source: String(input.source).trim() } : {}),
      ...(String(input.section ?? '').trim() ? { section: String(input.section).trim() } : {}),
      ...(input.splitFrom != null ? { splitFrom: Number(String(input.splitFrom).replace(/^Q-?/i, '')) } : {}),
      asked: /^\d{4}-\d{2}-\d{2}$/.test(String(input.asked ?? '')) ? input.asked : today(),
    };
    for (const p of questionProblems(q, project, { wording: false })) problems.push(`${where}: ${p}`);
    taken.add(id);
    added.push(q);
  }
  if (problems.length) fail(`Nothing imported; fix these first:\n- ${problems.join('\n- ')}`);
  store.open.push(...added);
  store.open.sort((a, b) => a.id - b.id);
  store.lastId = Math.max(store.lastId, ...added.map((q) => q.id));
  writeJSON(project.paths.questions, store);
  renderOpenQuestions(project);
  return { imported: added.map((q) => q.id), lastId: store.lastId };
}

function resolutionFile(project, date) {
  return path.join(project.paths.decisions, `RESOLUTIONS_${date}.md`);
}

function appendResolution(project, date, row) {
  const file = resolutionFile(project, date);
  if (!fs.existsSync(file)) {
    writeText(file, `# Resolutions, ${date}\n\n| Question | Asked | Answer | By | Recorded in |\n|---|---|---|---|---|\n`);
  }
  fs.appendFileSync(file, row + '\n');
}

export const GENERATED_NOTE = '<!-- Generated by keel from .keel/questions.json. Do not edit: use `keel question add` and `keel question answer`. -->';

const Q_BEGIN = '<!-- keel:questions -->';
const Q_END = '<!-- /keel:questions -->';

/** The open questions, by kind, then by section where questions carry one. */
function questionsBody(project) {
  const store = loadQuestions(project);
  let out = '';
  for (const [kind, heading] of [['product', 'For the owner'], ['engineering', 'Engineering']]) {
    const qs = store.open.filter((q) => q.kind === kind);
    out += `\n## ${heading}\n\n`;
    if (!qs.length) { out += 'None.\n'; continue; }
    const sections = [...new Set(qs.map((q) => q.section ?? null))];
    if (sections.length === 1 && sections[0] === null) { for (const q of qs) out += formatQuestion(q) + '\n'; continue; }
    for (const sec of sections) {
      if (sec) out += `### ${sec}\n\n`;
      for (const q of qs.filter((x) => (x.section ?? null) === sec)) out += formatQuestion(q, sec ? 4 : 3) + '\n';
    }
  }
  return out;
}

/**
 * The open-questions file. A file holding keel's markers keeps everything outside them (a header,
 * pointers to other documents); keel rewrites only the block. Without markers keel writes the whole file.
 */
export function renderOpenQuestionsText(project, current = null) {
  const body = questionsBody(project);
  if (current != null) {
    const a = current.indexOf(Q_BEGIN);
    const b = current.indexOf(Q_END);
    if (a !== -1 && b > a) return current.slice(0, a) + `${Q_BEGIN}\n<!-- Generated by keel from .keel/questions.json: use \`keel question add|answer\`. Text outside this block is yours. -->\n${body}\n${Q_END}` + current.slice(b + Q_END.length);
  }
  return `# Open questions\n\n${GENERATED_NOTE}\n\nOnly questions nobody has answered. A question leaves this file the moment it is answered; its answer is in a \`RESOLUTIONS_<date>.md\` file or a decision record. Numbers are never reused.\n${body}`;
}

export function formatQuestion(q, level = 3) {
  const tags = [q.kind, q.feature, q.decision, q.splitFrom ? `split from Q-${q.splitFrom}` : null].filter(Boolean).join(' · ');
  let s = `${'#'.repeat(level)} Q-${q.id} · ${tags}\n\n**Question:** ${q.question}\n\n**Why it blocks:** ${q.blocks}\n\n**Options:**\n\n`;
  for (const o of q.options) s += `- ${o.key}) ${o.text}${o.recommended ? ' **(recommended)**' : ''}\n`;
  if (!q.options.some((o) => o.recommended)) s += '\n_No recommendation: the owner decides._\n';
  else if (q.source) s += `\n**Recommendation source:** ${q.source}\n`;
  s += `\n**Default if no answer:** ${q.default}\n\n_Asked ${q.asked}._\n`;
  return s;
}

/** Wraps a hand-kept open-questions file's list in keel's markers, so its header and footer are kept. */
export function markOpenQuestions(project) {
  const file = project.paths.openQuestions;
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  // A file keel wrote whole before markers existed: its body is keel's, not the team's. Keep only what
  // comes before keel's note (the title). A file already marked on top of such a body loses that copy.
  const note = text.indexOf(GENERATED_NOTE);
  const begin = text.indexOf(Q_BEGIN);
  let cleaned = false;
  if (note !== -1 && (begin === -1 || note < begin)) {
    const head = text.slice(0, note).replace(/\s*$/, '\n');
    text = begin === -1 ? head : `${head}\n${text.slice(begin)}`;
    cleaned = true;
  }
  const added = !text.includes(Q_BEGIN);
  if (added) text = `${text.replace(/\n*$/, '\n')}\n${Q_BEGIN}\n${Q_END}\n`;
  if (!added && !cleaned) return { added: false };
  writeText(file, text);
  renderOpenQuestions(project);
  return { added, ...(cleaned ? { removedOldGeneratedBody: true } : {}) };
}

/** The open-questions text with keel's block taken out, or null when the file has no block. */
export function outsideQuestionsBlock(text) {
  const a = text.indexOf(Q_BEGIN);
  const b = text.indexOf(Q_END);
  if (a === -1 || b < a) return null;
  return { before: text.slice(0, a), block: text.slice(a, b + Q_END.length), after: text.slice(b + Q_END.length) };
}

export function renderOpenQuestions(project) {
  const file = project.paths.openQuestions;
  writeText(file, renderOpenQuestionsText(project, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null));
}
