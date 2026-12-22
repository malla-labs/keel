import fs from 'node:fs';
import path from 'node:path';
import { gitOut, matchesAny } from './util.mjs';
import { loadFeatures } from './features.mjs';
import { loadReviews, saveReviewed } from './reviews.mjs';
import { loadScope } from './scope.mjs';
import { historyFile, now } from './proof.mjs';

// Whether anyone reviewed the code a branch changes. `keel review done` records the content of each code
// file the diff changes; what differs from that content later is code no review has read. The amount
// that asks for a review depends on the feature's risk, so a small change stays cheap.

/** Changed lines of product code that ask for a review: with none yet, and since the last one. */
export const REVIEW_LINES = { low: { first: 200, since: 200 }, normal: { first: 40, since: 40 }, high: { first: 1, since: 20 } };

const MAIN = ['main', 'master', 'develop'];

/** Where this branch left the main branch: the nearest merge base among the usual ones. HEAD when there is none, null outside git. */
export function reviewBase(root) {
  if (gitOut(root, ['rev-parse', '--verify', '-q', 'HEAD']) === null) return null;
  const refs = new Set((gitOut(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']) ?? '').split('\n'));
  const current = gitOut(root, ['symbolic-ref', '-q', 'HEAD'])?.trim();
  const head = gitOut(root, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])?.trim();
  const candidates = [...new Set([head, ...MAIN.flatMap((b) => [`refs/remotes/origin/${b}`, `refs/heads/${b}`])])].filter((r) => r && r !== current && refs.has(r));
  let best = null;
  for (const ref of candidates) {
    const base = gitOut(root, ['merge-base', 'HEAD', ref])?.trim();
    if (!base) continue;
    const far = Number(gitOut(root, ['rev-list', '--count', `${base}..HEAD`]));
    if (!best || far < best.far) best = { base, far };
  }
  return best?.base ?? 'HEAD';
}

const lineCount = (added, removed) => (Number(added) || 0) + (Number(removed) || 0);

/** The product code files changed since `base`, committed or not: [{ file, lines }]. Tests, docs and ignored files do not count. */
function changedCode(project, base) {
  const { root, cfg } = project;
  const out = [];
  for (const row of (gitOut(root, ['diff', '--numstat', '--no-renames', '--relative', '-z', base]) ?? '').split('\0').filter(Boolean)) {
    const [added, removed, ...name] = row.split('\t');
    out.push({ file: name.join('\t'), lines: lineCount(added, removed) });
  }
  for (const file of (gitOut(root, ['ls-files', '--others', '--exclude-standard', '-z']) ?? '').split('\0').filter(Boolean)) {
    if (!matchesAny(file, cfg.code)) continue;
    let lines = 0;
    try { lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter((l, i, all) => l || i < all.length - 1).length; } catch {}
    out.push({ file, lines });
  }
  return out.filter(({ file }) => matchesAny(file, cfg.code) && !matchesAny(file, cfg.tests.files) && !matchesAny(file, cfg.ignore));
}

/** The git blob of each file's content now ('' when the file is gone). Kept in git's store, so a later diff can be counted. */
function blobs(root, files) {
  const here = files.filter((f) => fs.existsSync(path.join(root, f)));
  const ids = here.length ? (gitOut(root, ['hash-object', '-w', '--stdin-paths'], here.join('\n') + '\n') ?? '').split('\n') : [];
  return new Map(files.map((f) => [f, here.includes(f) ? ids[here.indexOf(f)] || null : '']));
}

/** Records that a review read the code this branch changes, as it is now. */
export function markReviewed(project) {
  const base = reviewBase(project.root);
  if (!base) return { files: 0, lines: 0 };
  const changed = changedCode(project, base);
  const ids = blobs(project.root, changed.map((c) => c.file));
  // Only the files of this diff are kept: what an earlier branch reviewed is merged and done.
  saveReviewed(project, Object.fromEntries([...ids].filter(([, id]) => id !== null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, id]) => [f, { blob: id, at: now() }])));
  return { files: changed.length, lines: changed.reduce((n, c) => n + c.lines, 0) };
}

/** What no review has read: { files: [{ file, lines }], reviewed } where `reviewed` names the files a review has read once. */
export function unreviewed(project) {
  const base = reviewBase(project.root);
  if (!base) return { files: [], reviewed: [] };
  const { reviewed } = loadReviews(project);
  const changed = changedCode(project, base);
  const known = changed.filter((c) => reviewed[c.file]);
  const ids = blobs(project.root, known.map((c) => c.file));
  const files = [];
  for (const c of changed) {
    const before = reviewed[c.file]?.blob;
    const after = ids.get(c.file);
    if (before !== undefined && before === after) continue;
    let { lines } = c;
    if (before && after) {
      // In another clone the reviewed content may be missing; then the file's whole change counts.
      const [added, removed] = (gitOut(project.root, ['diff', '--numstat', before, after]) ?? '').split('\t');
      if (removed !== undefined) lines = lineCount(added, removed);
    }
    files.push({ file: c.file, lines });
  }
  return { files, reviewed: known.map((c) => c.file) };
}

/** The features this branch worked on: the open scope, and those its own history events name as started. */
function workedOn(project) {
  const base = reviewBase(project.root);
  const ids = new Set([loadScope(project)?.feature].filter(Boolean));
  const rel = path.relative(project.root, historyFile(project)).split(path.sep).join('/');
  for (const line of (gitOut(project.root, ['diff', '--unified=0', '--relative', base ?? 'HEAD', '--', rel]) ?? '').split('\n')) {
    if (!/^\+\{.*"type":"(?:scope|ticket)\.start"/.test(line)) continue;
    try { ids.add(JSON.parse(line.slice(1)).feature); } catch {}
  }
  return ids;
}

function debt(files, reviewed, risk) {
  const lines = files.reduce((n, f) => n + f.lines, 0);
  const limit = REVIEW_LINES[risk] ?? REVIEW_LINES.normal;
  if (!files.length || lines < (reviewed.length ? limit.since : limit.first)) return null;
  const names = files.slice().sort((a, b) => b.lines - a.lines).slice(0, 4).map((f) => f.file).join(', ');
  return `${lines} changed line${lines === 1 ? '' : 's'} in ${files.length} code file${files.length > 1 ? 's' : ''} ${reviewed.length ? 'after the last review' : 'with no review'} (${names}${files.length > 4 ? ', …' : ''})`;
}

const HOW = 'run /keel:review on the diff, which records it with `keel review done`';

/**
 * Whether the work still needs a review: null, or { refuse, message }. With `feature`, only that feature's
 * files count (closing its ticket); without, the whole branch (a pull request). `refuse` is true only when
 * the code belongs to a high-risk feature the branch worked on, and the gate enforces.
 */
export function reviewNeeded(project, { feature } = {}) {
  const { cfg } = project;
  if (cfg.mode === 'light' || cfg.gate === 'off') return null;
  const { files, reviewed } = unreviewed(project);
  if (!files.length) return null;
  const features = loadFeatures(project);
  const risk = (id) => features[id]?.risk ?? 'normal';
  const owned = (id, names) => names.filter((n) => matchesAny(n.file ?? n, features[id]?.files ?? []));
  const worked = feature ? [feature] : [...workedOn(project)].filter((id) => features[id]);
  for (const id of worked.filter((w) => risk(w) === 'high')) {
    const problem = debt(owned(id, files), owned(id, reviewed), 'high');
    if (problem) return { refuse: cfg.gate === 'enforce', message: `${problem}, and ${id} is high risk: ${HOW}` };
  }
  const level = worked.length && worked.every((id) => risk(id) === 'low') ? 'low' : 'normal';
  const problem = feature ? debt(owned(feature, files), owned(feature, reviewed), risk(feature)) : debt(files, reviewed, level);
  return problem ? { refuse: false, message: `${problem}: ${HOW}` } : null;
}
