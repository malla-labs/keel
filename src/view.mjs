import { fail, gitChanged, matchesAny } from './util.mjs';
import { loadFeatures, STATUSES } from './features.mjs';
import { loadQuestions } from './questions.mjs';
import { indexDecisions, loadDecisions } from './decisions.mjs';
import { loadScope } from './scope.mjs';
import { openFindings } from './reviews.mjs';
import { coverage, fingerprint, readHistory } from './proof.mjs';
import { blockers, loadTickets, queue } from './tickets.mjs';
import { isHolder } from './team.mjs';

// Where the project stands, in two measures that are never blended into one percent:
// work (tickets done and open, and what blocks them) and proof (checks with a test, verifications still current).

function featureView(project, id, f, ctx) {
  const checks = Object.keys(f.checks ?? {});
  const covered = checks.filter((n) => ctx.cov.has(`${id}#${n}`));
  let verified = 'no';
  if (f.verified) verified = fingerprint(project, f) === f.verified.fingerprint ? 'yes' : 'stale';
  const mine = (list) => list.filter((t) => t.feature === id);
  const open = mine(ctx.store.open);
  const blocked = open.filter((t) => t.status !== 'draft').map((t) => ({ id: `T-${t.id}`, by: blockers(project, t, ctx.store, ctx.questions) })).filter((b) => b.by.length);
  return {
    id,
    title: f.title,
    status: f.status,
    work: {
      done: mine(ctx.store.closed).filter((t) => t.status === 'done').length,
      open: open.filter((t) => t.status !== 'draft').length,
      drafts: open.filter((t) => t.status === 'draft').length,
      doing: open.filter((t) => t.status === 'doing').map((t) => `T-${t.id}`),
      blocked,
    },
    proof: {
      checks: checks.length,
      covered: covered.length,
      uncovered: checks.filter((n) => !covered.includes(n)).map((n) => `#${n} ${f.checks[n]}`),
      verified,
      verifiedAt: f.verified?.at ?? null,
    },
    questions: ctx.questions.open.filter((q) => q.feature === id).map((q) => `Q-${q.id}`),
    proposed: (f.decisions ?? []).filter((d) => ctx.byId.get(d)?.status === 'proposed'),
    findings: openFindings(project, id).map((x) => `R-${x.id}`),
  };
}

const brief = (t) => ({ id: `T-${t.id}`, title: t.title, feature: t.feature ?? null, ...(t.rank ? { rank: t.rank } : {}), ...(t.holder ? { holder: t.holder.by } : {}) });

export function projectView(project) {
  const features = loadFeatures(project);
  const store = loadTickets(project);
  const ctx = { cov: coverage(project), store, questions: loadQuestions(project), byId: indexDecisions(loadDecisions(project)) };
  const list = Object.entries(features).filter(([, f]) => f.status !== 'dropped').map(([id, f]) => featureView(project, id, f, ctx));
  const history = readHistory(project);
  const ready = queue(store);
  const blocked = new Set(ready.filter((t) => blockers(project, t, store, ctx.questions).length).map((t) => t.id));
  return {
    counts: Object.fromEntries(STATUSES.map((s) => [s, Object.values(features).filter((f) => f.status === s).length])),
    work: {
      done: store.closed.filter((t) => t.status === 'done').length,
      open: store.open.filter((t) => t.status !== 'draft').length,
      drafts: store.open.filter((t) => t.status === 'draft').length,
    },
    proof: { checks: list.reduce((a, f) => a + f.proof.checks, 0), covered: list.reduce((a, f) => a + f.proof.covered, 0) },
    features: list,
    doing: store.open.filter((t) => t.status === 'doing').map((t) => ({ ...brief(t), mine: isHolder(project, t.holder) })),
    next: ready.filter((t) => !blocked.has(t.id)).slice(0, 3).map(brief),
    blocked: store.open.filter((t) => t.status !== 'draft').map((t) => ({ ...brief(t), by: blockers(project, t, store, ctx.questions) })).filter((t) => t.by.length),
    drafts: store.open.filter((t) => t.status === 'draft').map(brief),
    scope: scopeView(project, history),
    weekly: weekly(history),
    recent: history.slice(-8).reverse(),
  };
}

function scopeView(project, history) {
  const scope = loadScope(project);
  if (!scope?.feature) return null;
  const changed = gitChanged(project.root);
  const start = [...history].reverse().find((e) => e.type === 'scope.start' && e.feature === scope.feature);
  return {
    feature: scope.feature,
    started: start?.at ?? scope.started,
    files: scope.files,
    widened: scope.widened.length,
    changedInScope: changed ? changed.filter((f) => matchesAny(f, scope.files)) : null,
  };
}

/** Per ISO week, from the history log: tickets done, features built, checks added, decisions written. */
function weekly(history) {
  const weeks = new Map();
  // What existed before adoption is not this project's pace: count only after the last adopt.done.
  let start = 0;
  history.forEach((e, i) => { if (e.type === 'adopt.done') start = i + 1; });
  for (const e of history.slice(start)) {
    const w = isoWeek(e.at);
    const row = weeks.get(w) ?? { week: w, done: 0, built: 0, checks: 0, decisions: 0 };
    if (e.type === 'ticket.done') row.done++;
    if (e.type === 'feature.status' && e.to === 'built') row.built++;
    if (e.type === 'feature.check') row.checks++;
    if (e.type === 'decision.new') row.decisions++;
    weeks.set(w, row);
  }
  return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)).slice(-6);
}

function isoWeek(at) {
  const d = new Date(String(at).slice(0, 10) + 'T00:00:00Z');
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const first = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - first) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** "work 2/5 done · 1 blocked" for a feature, or the whole project. */
export function workText(w) {
  const total = w.done + w.open;
  if (!total && !w.drafts) return 'no tickets';
  return [`${w.done}/${total} done`, w.blocked?.length ? `${w.blocked.length} blocked` : null, w.drafts ? `${w.drafts} draft${w.drafts > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ');
}

/** "4/5 tested · verified" for a feature. */
export function proofText(p) {
  const v = { yes: 'verified', stale: 'verified, now stale', no: 'not verified' }[p.verified];
  return `${p.covered}/${p.checks} tested${p.verified ? ` · ${v}` : ''}`;
}

export function formatView(v, onlyId) {
  const out = [];
  const list = onlyId ? v.features.filter((f) => f.id === onlyId) : v.features;
  if (onlyId && !list.length) fail(`No feature "${onlyId}".`);
  if (!onlyId) {
    out.push(`Work  ${workText(v.work)}  ·  Proof  checks with a test ${v.proof.covered}/${v.proof.checks}`);
    out.push(`Features: ${STATUSES.filter((s) => v.counts[s]).map((s) => `${v.counts[s]} ${s}`).join(', ') || 'none'}`);
    out.push('');
  }
  for (const f of list) {
    const flags = [
      f.questions.length ? `waits on ${f.questions.join(', ')}` : null,
      f.proposed.length ? `proposed ${f.proposed.join(', ')}` : null,
      f.findings.length ? `open findings ${f.findings.join(', ')}` : null,
    ].filter(Boolean).join(' · ');
    out.push(`${f.id.padEnd(26)} ${f.status.padEnd(8)} work ${workText(f.work).padEnd(22)} proof ${proofText(f.proof)}${flags ? '  · ' + flags : ''}`);
    if (onlyId) {
      for (const u of f.proof.uncovered) out.push(`  no test: ${u}`);
      for (const b of f.work.blocked) out.push(`  ${b.id} waits on ${b.by.join(', ')}`);
    }
  }
  const mine = (t) => !onlyId || t.feature === onlyId;
  const doing = v.doing.filter(mine);
  if (doing.length) out.push('', ...doing.map((t) => `Doing: ${t.id} ${t.title} (${t.feature}${t.mine ? ', yours' : `, ${String(t.holder).replace(/ <.*>$/, '')}`})`));
  const next = v.next.filter(mine);
  if (next.length) out.push('', 'Next up:', ...next.map((t) => `  ${t.id} ${t.title} (${t.feature}${t.rank ? `, rank ${t.rank}` : ''})`));
  const blocked = v.blocked.filter(mine);
  if (blocked.length && !onlyId) out.push('', 'Blocked:', ...blocked.map((t) => `  ${t.id} ${t.title}: waits on ${t.by.join(', ')}`));
  const drafts = v.drafts.filter(mine);
  if (drafts.length) out.push('', `Drafts: ${drafts.length} (${drafts.slice(0, 5).map((t) => t.id).join(', ')}${drafts.length > 5 ? ', …' : ''}). Promote one with \`keel ticket promote\`.`);
  if (v.scope && (!onlyId || v.scope.feature === onlyId)) {
    const ch = v.scope.changedInScope;
    out.push('', `Scope: ${v.scope.feature} since ${String(v.scope.started).slice(0, 10)} · ${ch ? `${ch.length} files changed in scope` : 'no git'} · widened ${v.scope.widened}×`);
  }
  if (!onlyId && v.weekly.length) {
    out.push('', 'Week      done  built  checks  decisions');
    for (const w of v.weekly) out.push(`${w.week}  ${String(w.done).padStart(4)}  ${String(w.built).padStart(5)}  ${String(w.checks).padStart(6)}  ${String(w.decisions).padStart(9)}`);
  }
  return out.join('\n');
}
