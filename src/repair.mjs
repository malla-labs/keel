import path from 'node:path';
import { readJSON, writeJSON } from './util.mjs';
import { loadReviews } from './reviews.mjs';

const STORES = ['tickets', 'questions', 'reviews', 'proposals'];

/**
 * Raises `lastId` to the highest number present in each numbered store, and changes nothing else. The
 * merge driver before 0.13 left it too low when it renumbered closed items, so the next new item would
 * have taken a used number. Returns what it raised: [{ store, from, to }], empty when all are right.
 */
export function repairLastIds(project) {
  const raised = [];
  for (const store of STORES) {
    const file = path.join(project.paths.keel, `${store}.json`);
    const data = readJSON(file, null);
    if (!data) continue;
    const from = data.lastId ?? 0;
    const to = Math.max(from, ...[data.open, data.closed, data.findings].flatMap((l) => l ?? []).map((x) => x.id));
    if (to === from) continue;
    writeJSON(file, { ...data, lastId: to });
    raised.push({ store, from, to });
  }
  return raised;
}

/**
 * Tickets whose `from R-n` names another branch's finding: each store merges on its own, so a finding
 * renumbered in one merge left its ticket behind. `keel review add` gives a ticket its finding's feature
 * and summary, so the one finding with both is the right one: { wrong: [{ ticket, from, to }] }. A link to
 * a finding of another feature that nothing settles is only named: { unclear: [{ ticket, from }] }.
 */
export function findingLinks(project) {
  const { findings } = loadReviews(project);
  const store = readJSON(path.join(project.paths.keel, 'tickets.json'), {});
  const wrong = [];
  const unclear = [];
  for (const t of [...(store.open ?? []), ...(store.closed ?? [])]) {
    const n = /^R-([1-9]\d*)$/.exec(t.from ?? '')?.[1];
    if (!n) continue;
    const mine = (f) => f.feature === t.feature && f.summary === t.title;
    const named = findings.find((f) => f.id === Number(n));
    if (named && mine(named)) continue;
    const right = findings.filter(mine);
    if (right.length === 1) wrong.push({ ticket: `T-${t.id}`, from: t.from, to: `R-${right[0].id}` });
    else if (!named || named.feature !== t.feature) unclear.push({ ticket: `T-${t.id}`, from: t.from });
  }
  return { wrong, unclear };
}

/** Corrects the links `findingLinks` is certain of, and returns both lists. */
export function repairFindingLinks(project) {
  const links = findingLinks(project);
  if (links.wrong.length) {
    const file = path.join(project.paths.keel, 'tickets.json');
    const store = readJSON(file, {});
    for (const t of [...(store.open ?? []), ...(store.closed ?? [])]) {
      const hit = links.wrong.find((w) => w.ticket === `T-${t.id}`);
      if (hit) t.from = hit.to;
    }
    writeJSON(file, store);
  }
  return links;
}
