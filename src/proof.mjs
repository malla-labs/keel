import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail, matchesAny, walk } from './util.mjs';
import { loadFeatures, saveFeatures, getFeature, linkProblem } from './features.mjs';
import { architecturePath } from './architecture.mjs';
import { noteWrite } from './tamper.mjs';

// The proof keel computes from the files: which checks a test cites, whether a feature's files
// changed since its verification, and the append-only history of what the CLI did.

const COVERS_RE = /\bCovers:\s*([^\n*]+)/g;
const CHECK_REF_RE = /[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*#\d+/g;

export function now() {
  return process.env.KEEL_TODAY ? `${process.env.KEEL_TODAY}T00:00:00Z` : new Date().toISOString();
}

/** Appends one event to .keel/history.jsonl. The log is append-only and written by the CLI. */
export function logEvent(project, type, data = {}) {
  fs.mkdirSync(project.paths.keel, { recursive: true });
  fs.appendFileSync(historyFile(project), JSON.stringify({ at: now(), type, ...data }) + '\n');
  noteWrite(historyFile(project));
}

export function historyFile(project) {
  return path.join(project.paths.keel, 'history.jsonl');
}

export function readHistory(project) {
  const f = historyFile(project);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => {
    try { return [JSON.parse(l)]; } catch { return []; }
  });
}

/** Maps every `feature#n` cited by a test to the test files citing it. */
export function coverage(project) {
  const { cfg, root } = project;
  const cov = new Map();
  for (const f of walk(root, cfg.ignore).filter((x) => matchesAny(x, cfg.tests.files))) {
    let text;
    try { text = fs.readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(COVERS_RE)) {
      for (const ref of m[1].match(CHECK_REF_RE) ?? []) cov.set(ref, [...new Set([...(cov.get(ref) ?? []), f])]);
    }
  }
  for (const [fid, f] of Object.entries(loadFeatures(project))) {
    for (const [n, link] of Object.entries(f.links ?? {})) {
      if (!linkProblem(project, link)) cov.set(`${fid}#${n}`, [...new Set([...(cov.get(`${fid}#${n}`) ?? []), link.split('::')[0]])]);
    }
  }
  return cov;
}

/** A hash of the contents of every file the feature owns: it changes when any of them changes. */
export function fingerprint(project, f) {
  const globs = f.files ?? [];
  if (!globs.length) return null;
  const h = createHash('sha1');
  const generated = keelWritten(project);
  for (const rel of walk(project.root, project.cfg.ignore).filter((x) => matchesAny(x, globs) && !generated(x))) {
    h.update(rel + '\0');
    try { h.update(fs.readFileSync(path.join(project.root, rel))); } catch {}
  }
  return h.digest('hex').slice(0, 16);
}

/**
 * The files keel itself rewrites (the state, open questions, architecture and resolutions).
 * They change when a feature is verified or set, so counting them would make a verification stale at once.
 */
function keelWritten(project) {
  const rel = (abs) => path.relative(project.root, abs).split(path.sep).join('/');
  const fixed = new Set([project.paths.state, project.paths.openQuestions, architecturePath(project)].map(rel));
  const decisions = rel(project.paths.decisions);
  return (x) => fixed.has(x) || (path.posix.dirname(x) === decisions && /^RESOLUTIONS_.*\.md$/.test(path.posix.basename(x)));
}

/**
 * Records that the feature was verified: allowed only when every check has a test and
 * `keel check` passes. Stores the command run and a fingerprint of the feature's files.
 * `pending` holds the checks of tickets not started yet: work not begun has no test to run,
 * so it does not stop verifying what is built. "Built" still needs every check tested.
 */
export function markVerified(project, id, command, checkResult, evidence = [], pending = new Set()) {
  const features = loadFeatures(project);
  const f = getFeature(features, id);
  const cmd = String(command ?? '').trim();
  if (!cmd) fail('--command is required: the verify command that passed.');
  if (checkResult.errors.length) fail(`keel check has ${checkResult.errors.length} errors; fix them before recording a verification.`);
  const n = Object.keys(f.checks ?? {});
  if (!n.length) fail(`${id} has no checks; nothing to verify.`);
  const cov = coverage(project);
  const missing = n.filter((k) => !cov.has(`${id}#${k}`) && !pending.has(`${id}#${k}`));
  if (missing.length) fail(`${id} checks without a test: ${missing.map((k) => `#${k}`).join(', ')}. Every check needs its test before the feature is verified (only the checks of tickets not started yet may wait).`);
  // Evidence is what the command alone does not show: a screenshot path, a manual run in a browser, a log.
  f.verified = { at: now(), command: cmd, fingerprint: fingerprint(project, f), ...(evidence.length ? { evidence } : {}) };
  saveFeatures(project, features);
  return { id, verified: f.verified };
}
