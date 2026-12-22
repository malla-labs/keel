import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fail, readJSON, today, writeJSON } from './util.mjs';
import { getFeature, loadFeatures, saveFeatures } from './features.mjs';
import { indexDecisions, loadDecisions } from './decisions.mjs';
import { loadQuestions } from './questions.mjs';
import { loadReviews } from './reviews.mjs';
import { coverage, fingerprint } from './proof.mjs';
import { holderName, isHolder, requireOwner } from './team.mjs';
import { requireOwnerIdentity } from './proposals.mjs';
import { reviewNeeded } from './reviewgate.mjs';

// Tickets: the work to do, one T-number each. A draft is captured, not yet ready: it may lack a feature
// or acceptance lines. A ready ticket names its feature and the checks that prove it; its acceptance
// lines become the feature's checks. "Done" is refused until those checks are proven, the same rule as
// "built", so a ticket's progress is never only a claim. "Blocked" is computed, never stored.

export const KINDS = ['task', 'bug', 'debt'];
export const TICKET_STATUSES = ['draft', 'ready', 'doing', 'done', 'dropped'];
const OPEN = ['draft', 'ready', 'doing'];
const EMPTY = { lastId: 0, open: [], closed: [] };
const CHECK_RE = /^([a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*)#(\d+)$/;
const FROM_RE = /^(?:[QRT]-\d+|[A-Z]-\d+)$/;

export function ticketsFile(project) {
  return path.join(project.paths.keel, 'tickets.json');
}

export function loadTickets(project) {
  const s = readJSON(ticketsFile(project), EMPTY);
  return { lastId: s.lastId ?? 0, open: s.open ?? [], closed: s.closed ?? [] };
}

function save(project, store) {
  const byId = (a, b) => a.id - b.id;
  writeJSON(ticketsFile(project), { lastId: store.lastId, open: store.open.sort(byId), closed: store.closed.sort(byId) });
}

export function parseTicketId(ref) {
  const n = Number(String(ref ?? '').replace(/^t-?/i, ''));
  if (!Number.isInteger(n) || n < 1) fail(`"${ref}" is not a ticket number, such as T-3.`);
  return n;
}

function find(store, ref) {
  const n = parseTicketId(ref);
  const t = store.open.find((x) => x.id === n) ?? store.closed.find((x) => x.id === n);
  if (!t) fail(`T-${n} does not exist.`, 'List them with `keel ticket list`.');
  return t;
}

export function getTicket(project, ref) {
  return find(loadTickets(project), ref);
}

const lines = (v) => [].concat(v ?? []).filter((x) => x !== true).map((x) => String(x).trim()).filter(Boolean);

function checkRefs(features, feature, refs) {
  return lines(refs).map((ref) => {
    // "#3" and "3" name a check of the ticket's own feature.
    const r = /^#?\d+$/.test(ref) ? `${feature}#${ref.replace(/^#/, '')}` : ref;
    const m = CHECK_RE.exec(r);
    if (!m) fail(`"${ref}" is not a check, such as booking.cancel#3.`);
    if (m[1] !== feature) fail(`${r} belongs to ${m[1]}, not to the ticket's feature ${feature}.`);
    if (!features[m[1]]?.checks?.[m[2]]) fail(`${m[1]} has no check #${m[2]}.`, `Add it with --accept "<the behaviour>", or \`keel feature check ${m[1]} --add\`.`);
    return r;
  });
}

/** Adds each acceptance line to the feature as a check (or reuses the same check). Returns the refs; `added` collects new ones. */
function acceptToChecks(features, feature, accept, added = []) {
  const f = getFeature(features, feature);
  return accept.map((text) => {
    if (text.length < 8) fail(`Acceptance line "${text}" must state one behaviour in a sentence.`);
    const same = Object.entries(f.checks).find(([, c]) => c.toLowerCase() === text.toLowerCase());
    if (same) return `${feature}#${same[0]}`;
    f.lastCheck = (f.lastCheck ?? Object.keys(f.checks).length) + 1;
    f.checks[String(f.lastCheck)] = text;
    added.push(`${feature}#${f.lastCheck}`);
    return `${feature}#${f.lastCheck}`;
  });
}

function validateLinks(project, store, { from, after }, self = null) {
  if (from) {
    if (!FROM_RE.test(from)) fail(`--from "${from}" must name where the ticket came from: Q-n, R-n, T-n or a decision id.`);
    if (/^Q-/.test(from)) {
      const n = Number(from.slice(2));
      const qs = loadQuestions(project);
      if (!qs.open.some((q) => q.id === n) && !(qs.closed ?? []).some((q) => q.id === n)) fail(`${from} does not exist.`);
    } else if (/^R-/.test(from)) {
      if (!loadReviews(project).findings.some((f) => f.id === Number(from.slice(2)))) fail(`${from} does not exist.`);
    } else if (/^T-/.test(from)) find(store, from);
    else if (!indexDecisions(loadDecisions(project)).has(from)) fail(`Decision ${from} does not exist.`);
  }
  for (const a of after) {
    if (/^T-\d+$/i.test(a)) {
      const t = find(store, a);
      if (self && t.id === self) fail('A ticket cannot wait on itself.');
    } else if (/^Q-\d+$/.test(a)) {
      const n = Number(a.slice(2));
      const qs = loadQuestions(project);
      if (!qs.open.some((q) => q.id === n) && !(qs.closed ?? []).some((q) => q.id === n)) fail(`${a} does not exist.`);
    } else fail(`--after "${a}" must be a ticket (T-n) or a question (Q-n).`);
  }
}

/** What a ticket still lacks to be ready. Empty means it can be worked on. */
function readyProblems(features, t, pendingAccept) {
  const p = [];
  if (!t.feature) p.push('it names no feature (--feature <id>)');
  else if (!features[t.feature]) p.push(`feature "${t.feature}" does not exist`);
  if (t.kind === 'debt') {
    if (pendingAccept.length) p.push('a debt ticket changes no behaviour, so it adds no acceptance lines: name the checks it must keep passing with --check');
    if (!t.checks.length) p.push('a debt ticket names the existing checks it must keep passing (--check <feature>#<n>)');
  } else if (t.kind === 'bug') {
    if (!pendingAccept.length) p.push('a bug ticket adds at least one acceptance line (--accept "<the right behaviour>"): it becomes the check its regression test cites');
  } else if (!pendingAccept.length && !t.checks.length) p.push('it has no acceptance line (--accept "<behaviour>") and names no check (--check <feature>#<n>)');
  return p;
}

/**
 * Adds a ticket. With a feature and what proves it (acceptance lines or checks), it is ready at once;
 * otherwise it is a draft, captured so it is not lost, to be promoted later.
 */
export function addTicket(project, opts) {
  const title = String(opts.title ?? '').trim();
  if (title.length < 8) fail('--title must say what is to be done, in a sentence.');
  if (/[\n\r]/.test(title)) fail('--title must be one line.');
  const kind = opts.kind ?? 'task';
  if (!KINDS.includes(kind)) fail(`--kind must be one of ${KINDS.join(', ')}.`);
  const store = loadTickets(project);
  const features = loadFeatures(project);
  const feature = opts.feature ? String(opts.feature).trim() : null;
  if (feature) getFeature(features, feature);
  const from = opts.from ? String(opts.from).trim() : null;
  const after = lines(opts.after).map((a) => a.toUpperCase());
  validateLinks(project, store, { from, after });
  const accept = lines(opts.accept);
  const t = {
    id: store.lastId + 1,
    uid: randomUUID().slice(0, 8),
    kind,
    title,
    status: 'draft',
    ...(feature ? { feature } : {}),
    checks: feature ? checkRefs(features, feature, opts.check) : [],
    ...(from ? { from } : {}),
    after,
    by: holderName(project) ?? String(opts.by ?? 'unknown'),
    added: today(),
  };
  if (!feature && lines(opts.check).length) fail('--check needs --feature: a check belongs to a feature.');
  const problems = opts.draft ? ['added as a draft'] : readyProblems(features, t, accept);
  const added = [];
  if (!problems.length) {
    t.checks = [...new Set([...t.checks, ...acceptToChecks(features, feature, accept, added)])];
    t.status = 'ready';
    saveFeatures(project, features);
  } else if (accept.length) t.accept = accept;
  store.lastId = t.id;
  store.open.push(t);
  save(project, store);
  return { id: `T-${t.id}`, status: t.status, ...(t.checks.length ? { checks: t.checks } : {}), ...(added.length ? { added } : {}), ...(t.status === 'draft' && !opts.draft ? { missing: problems } : {}) };
}

/** Moves a draft to ready: fills what it lacked, turns its acceptance lines into checks. */
export function promoteTicket(project, ref, opts) {
  const store = loadTickets(project);
  const t = find(store, ref);
  if (t.status !== 'draft') fail(`T-${t.id} is ${t.status}, not a draft.`);
  const features = loadFeatures(project);
  if (opts.kind) {
    if (!KINDS.includes(opts.kind)) fail(`--kind must be one of ${KINDS.join(', ')}.`);
    t.kind = opts.kind;
  }
  if (opts.feature) { getFeature(features, opts.feature); t.feature = String(opts.feature).trim(); }
  if (opts.title) t.title = String(opts.title).trim();
  const accept = [...(t.accept ?? []), ...lines(opts.accept)];
  if (t.feature) t.checks = [...new Set([...t.checks, ...checkRefs(features, t.feature, opts.check)])];
  else if (lines(opts.check).length) fail('--check needs --feature: a check belongs to a feature.');
  const problems = readyProblems(features, t, accept);
  if (problems.length) fail(`T-${t.id} cannot be ready yet:\n- ${problems.join('\n- ')}`);
  const added = [];
  t.checks = [...new Set([...t.checks, ...acceptToChecks(features, t.feature, accept, added)])];
  delete t.accept;
  t.status = 'ready';
  saveFeatures(project, features);
  save(project, store);
  return { id: `T-${t.id}`, status: t.status, checks: t.checks, ...(added.length ? { added } : {}) };
}

/**
 * Changes an open ticket: its title, what it waits on, and its checks. New acceptance lines become
 * checks of its feature (a draft keeps them until it is promoted). A ready or in-progress ticket keeps
 * at least one check; a check removed from the feature can be removed from the ticket.
 */
export function setTicket(project, ref, opts) {
  const store = loadTickets(project);
  const t = find(store, ref);
  if (!OPEN.includes(t.status)) fail(`T-${t.id} is ${t.status}; only open tickets change.`, 'Open a new ticket for further work.');
  if (t.status === 'doing' && !isHolder(project, t.holder)) fail(`T-${t.id} is held by ${t.holder?.by ?? 'nobody'}; only they change it while it is in progress.`);
  const features = loadFeatures(project);
  const changed = [];
  if (opts.title) {
    const title = String(opts.title).trim();
    if (title.length < 8 || /[\n\r]/.test(title)) fail('--title must say what is to be done, in one sentence.');
    t.title = title;
    changed.push('title');
  }
  const after = lines(opts.after).map((a) => a.toUpperCase());
  if (after.length) {
    validateLinks(project, store, { after }, t.id);
    t.after = [...new Set([...(t.after ?? []), ...after])];
    changed.push('after');
  }
  const removeAfter = lines(opts.removeAfter).map((a) => a.toUpperCase());
  if (removeAfter.length) {
    const unknown = removeAfter.filter((a) => !(t.after ?? []).includes(a));
    if (unknown.length) fail(`T-${t.id} does not wait on ${unknown.join(', ')}.`);
    t.after = t.after.filter((a) => !removeAfter.includes(a));
    changed.push('after');
  }
  const remove = lines(opts.removeCheck).map((r) => (/^#?\d+$/.test(r) ? `${t.feature}#${r.replace(/^#/, '')}` : r));
  if (remove.length) {
    const unknown = remove.filter((r) => !t.checks.includes(r));
    if (unknown.length) fail(`T-${t.id} does not name ${unknown.join(', ')}.`, `Its checks: ${t.checks.join(', ') || 'none'}.`);
    t.checks = t.checks.filter((r) => !remove.includes(r));
    changed.push('checks');
  }
  const accept = lines(opts.accept);
  const added = [];
  if (accept.length) {
    if (t.kind === 'debt') fail('A debt ticket changes no behaviour, so it adds no acceptance lines: name the checks it must keep passing with --check.');
    if (t.status === 'draft') t.accept = [...(t.accept ?? []), ...accept];
    else t.checks = [...new Set([...t.checks, ...acceptToChecks(features, t.feature, accept, added)])];
    changed.push('checks');
  }
  if (lines(opts.check).length) {
    if (!t.feature) fail('--check needs a feature: promote the draft with --feature first.');
    t.checks = [...new Set([...t.checks, ...checkRefs(features, t.feature, opts.check)])];
    changed.push('checks');
  }
  if (!changed.length) fail('Nothing to change.', 'Give --title, --accept, --check, --remove-check, --after or --remove-after.');
  if (t.status !== 'draft' && !t.checks.length) fail(`T-${t.id} would name no check, so nothing would prove it.`, 'Add one with --accept or --check before removing the last.');
  if (added.length) saveFeatures(project, features);
  save(project, store);
  return { id: `T-${t.id}`, status: t.status, changed: [...new Set(changed)], checks: t.checks, ...(added.length ? { added } : {}), ...(remove.length ? { removed: remove } : {}) };
}

/** Why a ticket cannot move now: unfinished tickets it waits on, open questions it waits on. */
export function blockers(project, t, store = loadTickets(project), questions = loadQuestions(project)) {
  const out = [];
  for (const a of t.after ?? []) {
    if (a.startsWith('T-')) {
      const n = Number(a.slice(2));
      const other = store.open.find((x) => x.id === n);
      if (other) out.push(`T-${n}`);
    } else if (a.startsWith('Q-') && questions.open.some((q) => q.id === Number(a.slice(2)))) out.push(a);
  }
  return out;
}

/**
 * Checks that only tickets not started yet (draft or ready) name: their tests come when the work starts.
 * A check also named by a ticket in progress or done is not pending.
 */
export function pendingChecks(project, store = loadTickets(project)) {
  const active = new Set([...store.open.filter((t) => t.status === 'doing'), ...store.closed.filter((t) => t.status === 'done')].flatMap((t) => t.checks ?? []));
  return new Set(store.open.filter((t) => t.status === 'draft' || t.status === 'ready').flatMap((t) => t.checks ?? []).filter((c) => !active.has(c)));
}

/** The tickets the person in this session holds in progress. */
export function myDoing(project, store = loadTickets(project)) {
  return store.open.filter((t) => t.status === 'doing' && isHolder(project, t.holder));
}

/**
 * Starts a ready ticket: the person in this session holds it, and the feature's scope opens. One ticket
 * in progress per person; a ticket someone else holds needs --take, after agreeing with them.
 */
export function startTicket(project, ref, { take = false, startScope, loadScope }) {
  const store = loadTickets(project);
  const t = find(store, ref);
  if (t.status === 'draft') fail(`T-${t.id} is a draft.`, `Promote it first: \`keel ticket promote T-${t.id} --feature <id> --accept "<behaviour>"\`.`);
  if (!['ready', 'doing'].includes(t.status)) fail(`T-${t.id} is ${t.status}.`);
  if (t.status === 'doing' && isHolder(project, t.holder)) {
    // Already yours: starting it again reopens its scope if it was cleared, and changes nothing else.
    const open = loadScope(project);
    if (open?.feature === t.feature) return { id: `T-${t.id}`, status: 'doing', feature: t.feature, already: true };
    if (open?.feature) fail(`The scope of ${open.feature} is active; T-${t.id} belongs to ${t.feature}.`, 'Finish that work and run `keel scope clear` first.');
    startScope(project, t.feature, undefined, { take });
    return { id: `T-${t.id}`, status: 'doing', feature: t.feature, already: true, scopeStarted: true };
  }
  if (t.holder && !isHolder(project, t.holder) && !take) {
    fail(`T-${t.id} is held by ${t.holder.by} since ${t.holder.since}.`, `Agree with them first; then \`keel ticket start T-${t.id} --take\` records that you took it over.`);
  }
  const waiting = blockers(project, t, store).filter((b) => b.startsWith('T-'));
  if (waiting.length) fail(`T-${t.id} waits on ${waiting.join(', ')}, which ${waiting.length > 1 ? 'are' : 'is'} not done.`);
  const mine = myDoing(project, store).filter((x) => x.id !== t.id);
  if (mine.length) fail(`You already have T-${mine[0].id} in progress (${mine[0].title}).`, `Finish it (\`keel ticket done T-${mine[0].id}\`) or put it back (\`keel ticket stop T-${mine[0].id}\`) first: one ticket at a time.`);
  const scope = loadScope(project);
  if (scope?.feature && scope.feature !== t.feature) fail(`The scope of ${scope.feature} is active; T-${t.id} belongs to ${t.feature}.`, 'Finish that work and run `keel scope clear` first.');
  const scopeStarted = scope?.feature !== t.feature;
  if (scopeStarted) startScope(project, t.feature, undefined, { take });
  t.status = 'doing';
  t.holder = { by: holderName(project) ?? 'someone without a git identity', since: today() };
  t.started = today();
  save(project, store);
  return { id: `T-${t.id}`, status: 'doing', feature: t.feature, checks: t.checks, scopeStarted };
}

/** Puts a ticket in progress back to ready, so someone else (or a later session) can take it. */
export function stopTicket(project, ref) {
  const store = loadTickets(project);
  const t = find(store, ref);
  if (t.status !== 'doing') fail(`T-${t.id} is ${t.status}, not in progress.`);
  if (!isHolder(project, t.holder)) fail(`T-${t.id} is held by ${t.holder?.by ?? 'nobody'}; only they put it back.`);
  t.status = 'ready';
  delete t.holder;
  delete t.started;
  save(project, store);
  return { id: `T-${t.id}`, status: 'ready' };
}

/** What stands between a ticket and "done". Empty when it is proven. */
export function doneProblems(project, t, { cov = coverage(project), features = loadFeatures(project), store = loadTickets(project) } = {}) {
  const p = [];
  if (!t.checks?.length) p.push('it names no check, so nothing proves it');
  const f = features[t.feature];
  if (!f) return [...p, `feature "${t.feature}" does not exist`];
  for (const ref of t.checks ?? []) {
    const n = ref.split('#')[1];
    if (!f.checks?.[n]) p.push(`${ref} is no longer a check of ${t.feature}`);
    else if (!cov.has(ref)) p.push(`${ref} has no test ("${f.checks[n]}"): add one that says \`Covers: ${ref}\``);
  }
  if (!f.verified) p.push(`${t.feature} has no verification: run the verify command, then \`keel feature verified ${t.feature} --run\``);
  else if (fingerprint(project, f) !== f.verified.fingerprint) p.push(`${t.feature}'s verification is stale: files changed after it; verify again`);
  if (/^R-\d+$/.test(t.from ?? '')) {
    const r = loadReviews(project).findings.find((x) => x.id === Number(t.from.slice(2)));
    if (r?.status === 'open') p.push(`${t.from} is still open: resolve it (\`keel review resolve ${t.from} --fixed "<what changed>"\`)`);
  }
  const waiting = blockers(project, t, store).filter((b) => b.startsWith('T-'));
  if (waiting.length) p.push(`it waits on ${waiting.join(', ')}`);
  return p;
}

/**
 * Closes a ticket as done, after the proof gate. Code no review has read refuses it on a high-risk
 * feature; otherwise the result carries a warning.
 */
export function doneTicket(project, ref) {
  const store = loadTickets(project);
  const t = find(store, ref);
  if (t.status !== 'doing') fail(`T-${t.id} is ${t.status}; only a ticket in progress is done.`, t.status === 'ready' ? `Start it: \`keel ticket start T-${t.id}\`.` : undefined);
  if (!isHolder(project, t.holder)) fail(`T-${t.id} is held by ${t.holder?.by ?? 'nobody'}; only they close it.`);
  const problems = doneProblems(project, t, { store });
  const review = reviewNeeded(project, { feature: t.feature });
  if (review?.refuse) problems.push(review.message);
  if (problems.length) fail(`T-${t.id} cannot be done yet:\n- ${problems.join('\n- ')}`, 'Done means proven: every check of the ticket has a test, and the feature\'s verification is current.');
  t.status = 'done';
  t.done = today();
  delete t.holder;
  store.open = store.open.filter((x) => x.id !== t.id);
  store.closed.push(t);
  save(project, store);
  return { id: `T-${t.id}`, status: 'done', checks: t.checks, ...(review ? { warning: review.message } : {}) };
}

/** Drops a ticket that will not be done. One that came from the owner's answer is the owner's to drop. */
export function dropTicket(project, ref, { reason, by }) {
  const store = loadTickets(project);
  const t = find(store, ref);
  if (!OPEN.includes(t.status)) fail(`T-${t.id} is already ${t.status}.`);
  const why = String(reason ?? '').trim();
  if (!why) fail('--reason is required: why this will not be done.');
  if (/^Q-/.test(t.from ?? '')) {
    if (!by) fail(`T-${t.id} came from the owner's answer to ${t.from}: only the owner drops it (--by <owner>).`);
    requireOwner(project, String(by), `drops T-${t.id}, which came from ${t.from}`);
  }
  t.status = 'dropped';
  t.dropped = { reason: why, by: by ? String(by) : holderName(project) ?? 'unknown', at: today() };
  delete t.holder;
  store.open = store.open.filter((x) => x.id !== t.id);
  store.closed.push(t);
  save(project, store);
  return { id: `T-${t.id}`, status: 'dropped' };
}

/** Sets the order of work: the owner's act. 1 comes first; "none" removes the rank. */
export function rankTicket(project, ref, value) {
  const by = requireOwnerIdentity(project, 'ranks tickets');
  const store = loadTickets(project);
  const t = find(store, ref);
  if (!OPEN.includes(t.status)) fail(`T-${t.id} is ${t.status}; only open tickets are ranked.`);
  if (value === 'none') delete t.rank;
  else {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) fail('Give the rank as a whole number from 1 (first), or "none".');
    t.rank = n;
  }
  save(project, store);
  return { id: `T-${t.id}`, rank: t.rank ?? null, by };
}

/** Ready tickets in the order to take them: ranked first (1 before 2), then the oldest. */
export function queue(store) {
  return store.open.filter((t) => t.status === 'ready').sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id - b.id);
}

/** Closes the open tickets that came from a finding the reviewer answered (it stays as it is). */
export function dropForAnswered(project, findingRef, answer) {
  const store = loadTickets(project);
  const hit = store.open.filter((t) => t.from === findingRef);
  for (const t of hit) {
    t.status = 'dropped';
    t.dropped = { reason: `${findingRef} answered: ${answer}`, by: holderName(project) ?? 'unknown', at: today() };
    delete t.holder;
    store.open = store.open.filter((x) => x.id !== t.id);
    store.closed.push(t);
  }
  if (hit.length) save(project, store);
  return hit.map((t) => `T-${t.id}`);
}

/** After a rule is superseded, each feature that cites the old record gets a draft: bring its code to the new rule. */
export function ticketsForSupersede(project, oldId, newId) {
  const features = loadFeatures(project);
  const out = [];
  for (const [fid, f] of Object.entries(features)) {
    if (!(f.decisions ?? []).includes(oldId) || f.status === 'dropped') continue;
    out.push(addTicket(project, { title: `Bring ${fid} to ${newId}, which replaces ${oldId}`, feature: fid, from: newId, draft: true }).id);
  }
  return out;
}

/**
 * keel before 0.12 kept work from answers as a list on each feature. Each item becomes a draft ticket
 * on that feature, from the same answer, and the list is removed. Runs once; returns the new tickets.
 */
export function migrateWork(project) {
  const features = loadFeatures(project);
  const items = Object.entries(features).flatMap(([fid, f]) => (Array.isArray(f.work) ? f.work.map((w) => ({ fid, w })) : []));
  const had = Object.values(features).some((f) => 'work' in f);
  if (!had) return [];
  const store = loadTickets(project);
  const made = [];
  for (const { fid, w } of items) {
    const id = store.lastId + 1;
    store.lastId = id;
    const title = String(w.text ?? '').trim() || 'Work from an answer';
    store.open.push({ id, uid: randomUUID().slice(0, 8), kind: 'task', title, status: 'draft', feature: fid, checks: [], ...(FROM_RE.test(w.from ?? '') ? { from: w.from } : {}), after: [], by: 'keel (from the work list)', added: w.added ?? today() });
    made.push(`T-${id}`);
  }
  for (const f of Object.values(features)) delete f.work;
  save(project, store);
  saveFeatures(project, features);
  return made;
}

/** Every problem with the stored tickets, for `keel check`. */
export function ticketProblems(project, { scope, cov } = {}) {
  const store = loadTickets(project);
  const features = loadFeatures(project);
  const questions = loadQuestions(project);
  const decisions = indexDecisions(loadDecisions(project));
  const findings = new Set(loadReviews(project).findings.map((f) => f.id));
  const known = new Set([...store.open, ...store.closed].map((t) => t.id));
  const qids = new Set([...questions.open, ...(questions.closed ?? [])].map((q) => q.id));
  const errors = [];
  const where = (t) => `.keel/tickets.json T-${t.id}`;
  const seen = new Set();
  for (const t of [...store.open, ...store.closed]) {
    if (seen.has(t.id)) errors.push({ where: where(t), message: 'two tickets share this number' });
    seen.add(t.id);
    if (t.id > store.lastId) errors.push({ where: where(t), message: `number is above lastId ${store.lastId}: run \`keel repair\`` });
    if (!KINDS.includes(t.kind)) errors.push({ where: where(t), message: `kind "${t.kind}" is not one of ${KINDS.join(', ')}` });
    if (!TICKET_STATUSES.includes(t.status)) errors.push({ where: where(t), message: `status "${t.status}" is not one of ${TICKET_STATUSES.join(', ')}` });
    const open = OPEN.includes(t.status);
    if (open !== store.open.includes(t)) errors.push({ where: where(t), message: `is ${t.status} but stored in the ${open ? 'closed' : 'open'} list` });
    if (t.feature && !features[t.feature]) errors.push({ where: where(t), message: `names feature "${t.feature}", which does not exist` });
    // A draft may lack a feature, so one dropped before it was ready does too.
    if (!['draft', 'dropped'].includes(t.status) && !t.feature) errors.push({ where: where(t), message: `is ${t.status} but names no feature` });
    const from = t.from ?? '';
    if (from && open) {
      const gone = (/^Q-/.test(from) && !qids.has(Number(from.slice(2)))) || (/^R-/.test(from) && !findings.has(Number(from.slice(2))))
        || (/^T-/.test(from) && !known.has(Number(from.slice(2)))) || (/^[A-Z]-\d+$/.test(from) && !/^[QRT]-/.test(from) && !decisions.has(from));
      if (gone) errors.push({ where: where(t), message: `comes from ${from}, which does not exist` });
    }
    for (const a of t.after ?? []) {
      if (/^T-/.test(a) && !known.has(Number(a.slice(2)))) errors.push({ where: where(t), message: `waits on ${a}, which does not exist` });
      if (/^Q-/.test(a) && !qids.has(Number(a.slice(2)))) errors.push({ where: where(t), message: `waits on ${a}, which was never asked` });
    }
    if (open) {
      for (const ref of t.checks ?? []) {
        const [fid, n] = ref.split('#');
        if (!features[fid]?.checks?.[n]) errors.push({ where: where(t), message: `names check ${ref}, which does not exist` });
      }
    }
    // A done ticket stays proven: a check it closed that lost its test is a regression, not history.
    if (t.status === 'done' && cov) {
      for (const ref of t.checks ?? []) {
        const [fid, n] = ref.split('#');
        if (features[fid]?.checks?.[n] && !cov.has(ref)) errors.push({ where: where(t), message: `was done with ${ref} proven, and no test covers it now ("${features[fid].checks[n]}"): put the test back, or open a ticket` });
      }
    }
    if (t.status === 'doing' && isHolder(project, t.holder) && scope?.feature !== t.feature) {
      errors.push({ where: where(t), message: `is in progress (yours) but the scope of ${t.feature} is not open: \`keel ticket start T-${t.id}\` again, or \`keel ticket stop T-${t.id}\`` });
    }
  }
  return errors;
}

export function formatTicket(t, extra = '') {
  const bits = [
    t.feature ?? 'no feature',
    t.rank ? `rank ${t.rank}` : null,
    t.holder ? `held by ${t.holder.by.replace(/ <.*>$/, '')}` : null,
    t.from ? `from ${t.from}` : null,
    t.checks?.length ? t.checks.join(', ') : null,
  ].filter(Boolean).join(' · ');
  return `T-${t.id} ${t.status.padEnd(7)} ${t.kind.padEnd(4)} ${t.title}  (${bits})${extra}`;
}
