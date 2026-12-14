/**
 * NeMo Curator import: turns an NVIDIA NeMo Curator source zip (a release's "Source code (zip)") into a new version
 * of the curator_text operator package (curator_text_filter, _modify, _add_id, _split, _join, _exact_dedup).
 * The Python helper (idfp/curator/importer.py) reads and rewrites Curator's text filters and modifiers and fills in
 * IDCP's operator templates; this file finds the previous import to compare with, and publishes the result.
 */
import { audit, Operator, OperatorVersion } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { curatorImport } from './python.js';
import { packageBytes, readZip, uploadPackage } from './registry.js';

export const CURATOR_REF = 'curator_text_filter'; // the operator that stands for the package
const CATALOG = 'curator_text/_curator/catalog.json';

/** What the latest version holds: its catalog (imports), or only its version (the hand-ported 1.0.x). */
async function previousImport() {
  const op = await Operator.findOne({ name: CURATOR_REF, deleted: { $ne: true } }).lean();
  if (!op?.latest_version) return null;
  const v = await OperatorVersion.findOne({ name: CURATOR_REF, version: op.latest_version }).lean();
  if (!v?.sha256) return { package_version: op.latest_version };
  try {
    const { contents } = await readZip(await packageBytes(v.sha256));
    const c = contents.get(CATALOG);
    return c ? JSON.parse(c.toString('utf8')) : { package_version: op.latest_version };
  } catch {
    return { package_version: op.latest_version };
  }
}

/** dryRun: only the report (what would be imported). Otherwise publish it as the next official version. */
export async function importCurator(data, actor, { dryRun = false, allowOlder = false } = {}) {
  if (!data?.length) throw new HttpError(400, 'attach the NeMo Curator source zip as "file"');
  const previous = await previousImport();
  const taken = await OperatorVersion.distinct('version', { name: CURATOR_REF });
  const res = await curatorImport({ zip: data.toString('base64'), previous, taken, allow_older: allowOlder });
  if (res.error) throw new HttpError(400, res.error);
  const report = { ...res.report, previous_version: previous?.package_version || null, previous_curator: previous?.curator_version || null };
  if (dryRun) return { report };
  const created = await uploadPackage(Buffer.from(res.package, 'base64'), actor, { official: true });
  await audit(actor.email, 'operator.curator_import', `curator_text@${report.version}`, { curator: report.curator_version, previous: report.previous_version });
  return { report, created };
}
