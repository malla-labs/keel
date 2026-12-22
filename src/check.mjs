import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { citedDecisions, citedQuestions, gitChanged, matchesAny, readJSON, walk, writeJSON } from './util.mjs';
import { indexDecisions, loadDecisions, loadSharedDecisions } from './decisions.mjs';
import { loadProject } from './config.mjs';
import { loadQuestions, questionProblems, renderOpenQuestionsText } from './questions.mjs';
import { featureProblems, linkProblem, loadFeatures } from './features.mjs';
import { renderStateText } from './state.mjs';
import { ticketProblems } from './tickets.mjs';
import { coverage } from './proof.mjs';
import { loadScope } from './scope.mjs';
import { reviewNeeded } from './reviewgate.mjs';
import { findingLinks } from './repair.mjs';
import { architecturePath, boundaryProblems, loadArchitecture, moduleOf, renderArchitectureText } from './architecture.mjs';

const COVERS_RE = /\bCovers:\s*([^\n*]+)/g;
const REF_RE = /[A-Z]-\d+|[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*#\d+/g;
const CASE_RES = [
  /^\s*(?:it|test)(?:\.(?:only|skip|todo|each\([^)]*\)))?\s*\(/,
  /^\s*@Test\b/,
  /^\s*func\s+test\w*\s*\(/,
  /^\s*@Test\s*(?:\(|func)/,
  /^\s*def\s+test_\w*\s*\(/,
  /^\s*func\s+Test\w*\s*\(\s*t\s+\*testing\.T/,
];

/**
 * Checks the whole project. With `changed`, code and tests are checked only in files git reports as changed.
 * With `refresh` false the state block is left as it is.
 * Returns { errors: [{where, message}], warnings: [...] }.
 */
export function check(project, { changed = false, strict = false, refresh = true } = {}) {
  const { cfg, paths, root } = project;
  const errors = [];
  const warnings = [];
  const err = (where, message, context = '') => errors.push({ where, message, key: baselineKey(where, message, context) });
  const warn = (where, message) => (strict ? errors : warnings).push({ where, message });
  const rel = (f) => path.relative(root, f).split(path.sep).join('/');

  // Decision records.
  const records = loadDecisions(project);
  const byId = indexDecisions(records);
  const seen = new Map();
  for (const r of records) {
    for (const p of r.problems) err(rel(r.file), p);
    if (!r.id) continue;
    if (seen.has(r.id)) err(rel(r.file), `id ${r.id} is also used by ${seen.get(r.id)}`);
    seen.set(r.id, rel(r.file));
    if (!r.legacy) {
      if (!r.hasStatusLine) err(rel(r.file), 'missing "Status:" line under the title');
      if (!r.hasKindLine) err(rel(r.file), 'missing "Kind:" line under the title');
    }
    if (r.status === 'superseded') {
      const n = byId.get(r.supersededBy);
      if (!n) err(rel(r.file), `superseded by ${r.supersededBy}, which does not exist`);
      else if (!fs.readFileSync(n.file, 'utf8').includes(r.id)) err(rel(n.file), `supersedes ${r.id} but never names it`);
    }
  }

  // Decisions of the product's other repositories, when this one cites them.
  const shared = loadSharedDecisions(project, loadProject);
  for (const name of shared.missing) warn('.keel/project.json shared', `${name}: no keel project at that path, so citations of its decisions are not checked here`);

  // Questions.
  const store = loadQuestions(project);
  for (const q of store.open) {
    for (const p of questionProblems(q, project, { wording: false })) err(`Q-${q.id}`, p);
    if (q.id > store.lastId) err(`Q-${q.id}`, `number is above lastId ${store.lastId}: run \`keel repair\``);
  }
  const ids = [...store.open, ...(store.closed ?? [])].map((q) => q.id);
  if (new Set(ids).size !== ids.length) err('.keel/questions.json', 'two questions share a number');
  if (fs.existsSync(paths.questions) && (!fs.existsSync(paths.openQuestions) || fs.readFileSync(paths.openQuestions, 'utf8') !== renderOpenQuestionsText(project, fs.readFileSync(paths.openQuestions, 'utf8')))) {
    err(rel(paths.openQuestions), 'is out of date with .keel/questions.json: run `keel render`');
  }

  // Features.
  const features = loadFeatures(project);
  for (const p of featureProblems(features)) err('.keel/features.json', p);
  for (const [fid, f] of Object.entries(features)) {
    for (const d of f.decisions ?? []) if (!byId.has(d) && !shared.byId.has(d)) err(`.keel/features.json ${fid}`, `cites decision ${d}, which does not exist`);
    for (const [n, link] of Object.entries(f.links ?? {})) {
      if (!f.checks?.[n]) err(`.keel/features.json ${fid}#${n}`, 'links a test to a check that does not exist');
      const p = linkProblem(project, link);
      if (p) err(`.keel/features.json ${fid}#${n}`, `linked test is gone: ${p}`);
    }
  }

  // Tickets: links that point at nothing, a done ticket whose proof is gone, work in progress outside its scope.
  for (const e of ticketProblems(project, { scope: loadScope(project), cov: coverage(project) })) err(e.where, e.message);

  // State file block: generated, so it is refreshed here rather than reported (its progress follows the tests).
  let refreshed = false;
  if (fs.existsSync(paths.state)) {
    const text = fs.readFileSync(paths.state, 'utf8');
    if (text.includes('<!-- keel:state -->')) {
      const next = refresh ? renderStateText(project, text) : text;
      if (next !== text) { fs.writeFileSync(paths.state, next); refreshed = true; }
    } else warn(rel(paths.state), 'has no keel block, so keel never updates it: run `keel state mark [--after HEADING]` to add one (the rest of the file stays yours)');
  }

  // A question named in code is a placeholder for an answer. Once answered, the code should cite the decision.
  const openIds = new Set(store.open.map((q) => q.id));
  const closedBy = new Map((store.closed ?? []).map((c) => [c.id, c]));

  // Code and tests.
  let files = walk(root, cfg.ignore);
  if (changed) {
    const c = gitChanged(root);
    if (c) files = files.filter((f) => c.includes(f));
  }
  const testFiles = files.filter((f) => matchesAny(f, cfg.tests.files));
  const codeFiles = files.filter((f) => matchesAny(f, cfg.code) && !testFiles.includes(f));
  const covered = new Map();

  // Architecture: with modules defined, every code file belongs to one, and imports respect "may use".
  const arch = loadArchitecture(project);
  const hasModules = Object.keys(arch.modules).length > 0;
  const testDirs = new Set(testFiles.map((t) => path.posix.dirname(t)));
  if (hasModules) {
    const archFile = architecturePath(project);
    const current = fs.existsSync(archFile) ? fs.readFileSync(archFile, 'utf8') : null;
    if (current !== renderArchitectureText(project, current)) err(rel(archFile), 'is out of date with .keel/architecture.json: run `keel render`');
  }

  for (const f of codeFiles) {
    const lines = readLines(root, f);
    if (hasModules) {
      // A helper next to the tests (test/helpers.mjs) is test support, not product code.
      if (!moduleOf(arch, f) && !testDirs.has(path.posix.dirname(f))) warn(f, 'belongs to no module: add its folder to a module (`keel module set <name> --files …`) or move it');
      for (const b of boundaryProblems(project, arch, f, lines)) err(`${f}:${b.line}`, b.message, lines[b.line - 1]?.trim() ?? '');
    }
    lines.forEach((line, i) => {
      for (const id of citedDecisions(line)) citeProblem(id, `${f}:${i + 1}`);
      for (const n of citedQuestions(line)) questionRefProblem(n, `${f}:${i + 1}`);
    });
  }

  function citeProblem(id, where) {
    const r = byId.get(id) ?? shared.byId.get(id)?.record;
    if (!r) return shared.missing.length ? warn(where, `cites ${id}, which is not here; ${shared.missing.join(', ')} could not be read to check it`) : err(where, `cites ${id}, which does not exist`);
    if (r.status === 'proposed' && r.kind === 'product') err(where, `cites ${id}, a product rule the owner has not accepted`);
    if (r.status === 'superseded') warn(where, `cites ${id}, superseded by ${r.supersededBy}`);
  }

  function questionRefProblem(n, where) {
    if (openIds.has(n)) return;
    if (n > store.lastId) return warn(where, `names Q-${n}, which was never asked`);
    const c = closedBy.get(n);
    const settled = c?.decision ? `; cite ${c.decision} instead` : c?.withdrawn ? ' (withdrawn); remove the reference' : '; cite the decision that settled it, or remove the reference';
    warn(where, `names Q-${n}, which is no longer open${settled}`);
  }

  function refProblem(ref, where) {
    if (/^[A-Z]-\d+$/.test(ref)) return citeProblem(ref, where);
    const [fid, n] = ref.split('#');
    const feat = features[fid];
    if (!feat) return err(where, `covers ${ref}: no feature "${fid}"`);
    if (!feat.checks?.[n]) return err(where, `covers ${ref}: ${fid} has no check #${n}`);
    covered.set(ref, [...(covered.get(ref) ?? []), where]);
  }

  for (const f of testFiles) {
    const lines = readLines(root, f);
    for (const [i, line] of lines.entries()) {
      for (const m of line.matchAll(COVERS_RE)) for (const ref of m[1].match(REF_RE) ?? []) refProblem(ref, `${f}:${i + 1}`);
    }
    if (cfg.tests.require === 'off') continue;
    if (cfg.tests.require === 'file') {
      if (!lines.some((l) => /\bCovers:/.test(l))) err(f, 'test file cites nothing: add `Covers: <decision id or feature#check>`');
      continue;
    }
    for (const [i, line] of lines.entries()) {
      if (!CASE_RES.some((re) => re.test(line))) continue;
      const window = lines.slice(Math.max(0, i - 3), i + 2).join('\n');
      if (!/\bCovers:/.test(window)) err(`${f}:${i + 1}`, 'test cites nothing: put `Covers: <decision id or feature#check>` in its name or in a comment just above it', line.trim());
    }
  }

  for (const [fid, f] of Object.entries(features)) {
    for (const [n, link] of Object.entries(f.links ?? {})) if (!linkProblem(project, link)) covered.set(`${fid}#${n}`, [...(covered.get(`${fid}#${n}`) ?? []), link]);
  }

  if (!changed) {
    for (const [fid, f] of Object.entries(features)) {
      if (!['built', 'building'].includes(f.status)) continue;
      for (const n of Object.keys(f.checks ?? {})) {
        const ref = `${fid}#${n}`;
        const hits = covered.get(ref) ?? [];
        if (!hits.length) warn(`.keel/features.json ${ref}`, `no test covers this check ("${f.checks[n]}")`);
        if (hits.length > 1) warn(`.keel/features.json ${ref}`, `${hits.length} tests cover this check; one is enough (${hits.join(', ')})`);
      }
    }
  }

  for (const l of findingLinks(project).wrong) warn(l.ticket, `comes from ${l.to}, not ${l.from} (renumbered in a merge): run \`keel repair\``);

  // Code of this branch that no review has read. A warning: the work may still be going on.
  const review = changed ? null : reviewNeeded(project);
  if (review) warn('review', review.message);

  const budget = baselineBudget(readJSON(paths.baseline, { files: {} }));
  const used = new Map();
  const kept = errors.filter((e) => {
    const n = budget.get(e.key) ?? 0;
    if (n > 0) { budget.set(e.key, n - 1); used.set(e.key, (used.get(e.key) ?? 0) + 1); return false; }
    return true;
  });
  return { errors: kept, warnings, refreshed, baselined: errors.length - kept.length, scanned: { code: codeFiles.length, tests: testFiles.length }, baselineUsed: used };
}

/** A key that survives line moves: the file, plus a short hash of the message and the offending line's text. */
function baselineKey(where, message, context) {
  const file = where.replace(/:\d+$/, '');
  return `${file}|${createHash('sha1').update(`${message}|${context}`).digest('hex').slice(0, 10)}`;
}

function baselineBudget(store) {
  const budget = new Map();
  for (const [file, hashes] of Object.entries(store.files ?? {})) for (const [h, n] of Object.entries(hashes)) budget.set(`${file}|${h}`, n);
  return budget;
}

/** Records today's errors so only new ones fail. For adopting keel in an existing project. */
export function baseline(project) {
  writeJSON(project.paths.baseline, { files: {} });
  const r = check(project);
  const files = {};
  for (const e of r.errors) {
    const i = e.key.lastIndexOf('|');
    const file = e.key.slice(0, i);
    const h = e.key.slice(i + 1);
    files[file] ??= {};
    files[file][h] = (files[file][h] ?? 0) + 1;
  }
  writeJSON(project.paths.baseline, { note: 'Errors that existed when keel was adopted. Fix them over time; never edit by hand: run `keel baseline` to shrink it.', files });
  return { baselined: r.errors.length, files: Object.keys(files).length };
}

/** Baselined errors recorded, still present, and fixed since. */
export function baselineStatus(project) {
  const store = readJSON(project.paths.baseline, { files: {} });
  let recorded = 0;
  for (const hashes of Object.values(store.files ?? {})) for (const n of Object.values(hashes)) recorded += n;
  const r = check(project);
  const byFile = {};
  for (const [k, n] of r.baselineUsed) { const f = k.slice(0, k.lastIndexOf('|')); byFile[f] = (byFile[f] ?? 0) + n; }
  const left = r.baselined;
  const top = Object.entries(byFile).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([file, n]) => ({ file, left: n }));
  return { recorded, left, fixed: recorded - left, percentFixed: recorded ? Math.round(((recorded - left) / recorded) * 100) : 100, mostLeft: top };
}

/** Drops baselined errors that are fixed, so they cannot come back unnoticed. Never adds any. */
export function shrinkBaseline(project) {
  const store = readJSON(project.paths.baseline, { files: {} });
  const r = check(project);
  const files = {};
  let before = 0;
  for (const hashes of Object.values(store.files ?? {})) for (const n of Object.values(hashes)) before += n;
  for (const [k, n] of r.baselineUsed) {
    const i = k.lastIndexOf('|');
    files[k.slice(0, i)] ??= {};
    files[k.slice(0, i)][k.slice(i + 1)] = n;
  }
  writeJSON(project.paths.baseline, { ...store, files });
  return { before, after: r.baselined, dropped: before - r.baselined };
}

/**
 * Test files that cite nothing, each with the features it most likely tests: those whose files match it,
 * else those whose folders share the longest path with it. The owner confirms; then `Covers:` is added.
 */
export function suggestCovers(project) {
  const { cfg, root } = project;
  const features = loadFeatures(project);
  const tests = walk(root, cfg.ignore).filter((f) => matchesAny(f, cfg.tests.files));
  const prefix = (g) => g.split('/').filter((_, i, a) => !a.slice(0, i + 1).some((s) => /[*?{]/.test(s))).join('/');
  const shared = (a, b) => { let n = 0; const x = a.split('/'); const y = b.split('/'); while (n < x.length && n < y.length && x[n] === y[n]) n++; return n; };
  const byFeature = {};
  const unmatched = [];
  for (const t of tests) {
    if (readLines(root, t).some((l) => /\bCovers:/.test(l))) continue;
    let hits = Object.entries(features).filter(([, f]) => matchesAny(t, f.files ?? [])).map(([id]) => id);
    if (!hits.length) {
      const dir = path.posix.dirname(t);
      const scored = Object.entries(features).map(([id, f]) => [id, Math.max(0, ...(f.files ?? []).map((g) => shared(dir, prefix(g))))]);
      const best = Math.max(0, ...scored.map(([, s]) => s));
      if (best >= 2) hits = scored.filter(([, s]) => s === best).map(([id]) => id);
    }
    if (!hits.length) { unmatched.push(t); continue; }
    for (const id of hits) (byFeature[id] ??= []).push(t);
  }
  return { uncited: Object.values(byFeature).flat().length + unmatched.length, byFeature, unmatched };
}

function readLines(root, f) {
  try {
    const buf = fs.readFileSync(path.join(root, f));
    if (buf.length > 2_000_000 || buf.includes(0)) return [];
    return buf.toString('utf8').split('\n');
  } catch {
    return [];
  }
}
