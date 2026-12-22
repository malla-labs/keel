import path from 'node:path';
import { readJSON, writeJSON } from './util.mjs';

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
