/**
 * The search outbox (plans/metadata-and-search.md, "The index"): every change to something the metadata index holds
 * (a dataset, found table, flow, operator, check rule or docs page) is noted here, in MongoDB, right after the change. The API's
 * indexer (services/searchIndex.js) applies the notes to Elasticsearch within seconds and removes them; while the
 * search node is down they wait, so nothing is lost. One note per object: a second change before the indexer ran
 * only bumps its `seq`.
 *
 *   queueSearch('dataset', urn | [urns])     queueSearch('all')   (many things changed: compare everything soon)
 */
import { col } from '../config/db.js';
import { searchOn } from './searchNode.js';

export const OUTBOX = 'search_outbox';

/** Note that these objects changed. Never throws (the periodic comparison catches what a failed note misses). */
export async function queueSearch(type, ids) {
  if (!searchOn()) return 0; // no search node (or off): nothing reads the notes; turning it on compares everything
  const list = type === 'all' ? ['all'] : [...new Set([ids].flat().filter((x) => x !== undefined && x !== null && x !== '').map(String))];
  if (!list.length) return 0;
  const at = new Date();
  try {
    await col(OUTBOX).bulkWrite(list.map((id) => ({
      updateOne: { filter: { _id: type === 'all' ? 'all' : `${type}:${id}` }, update: { $set: { type, id, at }, $inc: { seq: 1 } }, upsert: true },
    })), { ordered: false });
    return list.length;
  } catch (e) {
    console.warn(`[search] could not note the change of ${type} ${list.slice(0, 5).join(', ')}: ${e.message}`);
    return 0;
  }
}

/**
 * Datasets were added or removed: the found tables that are these datasets (by id, or another name of the same
 * table) leave or rejoin the "not registered yet" results. Never throws.
 */
export async function queueFoundTables(urns) {
  const list = [...new Set([urns].flat().filter(Boolean).map(String))];
  if (!list.length || !searchOn()) return 0;
  try {
    const found = await col('found_tables').find({ $or: [{ _id: { $in: list } }, { alias_urns: { $in: list } }] }, { projection: { _id: 1 } }).toArray();
    return queueSearch('table', found.map((f) => f._id));
  } catch (e) {
    console.warn(`[search] could not note the found tables of ${list.slice(0, 5).join(', ')}: ${e.message}`);
    return 0;
  }
}
