/**
 * Mongoose models. All metadata lives in MongoDB; data stays in storage and source systems.
 * Fields are snake_case because the UI and the Python runtime exchange these documents as JSON.
 * Schemas are flexible (strict: false) where documents carry free-form specs, run locks or item metadata.
 */
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const { Schema } = mongoose;
const Mixed = Schema.Types.Mixed;
const opts = (collection, extra = {}) => ({ collection, versionKey: false, minimize: false, strict: false, ...extra });

// ---------------------------------------------------------------- users
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    username: { type: String, unique: true, sparse: true, lowercase: true, trim: true }, // the User ID: sign in with it or the email
    name: { type: String, default: '' },
    role: { type: String, enum: ['viewer', 'engineer', 'admin'], default: 'viewer' },
    password: { type: String, required: true }, // bcrypt hash
    disabled: { type: Boolean, default: false }, // cannot sign in; kept so ownership and audit entries stay meaningful
    pending: Boolean, // asked for an account on the sign-in page; an admin approves (choosing the role) or rejects it
    must_change_password: Boolean, // an admin reset the password: the owner is asked to choose a new one
    language: String, // the UI language this person chose (en, zh, fr)
    source: String, // '<type>:<name>' of the account source that made it (Settings → Accounts): only that source signs it in
    approved_by: String,
    approved_at: Date,
    created_at: { type: Date, default: Date.now },
    updated_at: Date,
    updated_by: String,
  },
  opts('users', { strict: true }),
);
userSchema.statics.hashPassword = (pw) => bcrypt.hash(pw, 10);
userSchema.methods.checkPassword = function check(pw) {
  return bcrypt.compare(pw, this.password);
};
export const User = mongoose.model('User', userSchema);

// ---------------------------------------------------------------- storage & data sources
export const StorageBackend = mongoose.model(
  'StorageBackend',
  new Schema({ name: { type: String, unique: true }, tier: String, kind: String, s3: Mixed, posix: Mixed, health: Mixed, usage: Mixed }, opts('storage_backends')),
);
export const DataSource = mongoose.model(
  'DataSource',
  new Schema({ name: { type: String, unique: true }, connector: String, settings: Mixed, limits: Mixed }, opts('datasources')),
);

// ---------------------------------------------------------------- operators & packages
export const Operator = mongoose.model(
  'Operator',
  new Schema({ name: { type: String, unique: true }, source: String, status: String, latest_version: String }, opts('operators')),
);
const opVersionSchema = new Schema({ name: String, version: String, sha256: String, status: String }, opts('operator_versions'));
opVersionSchema.index({ name: 1, version: 1 }, { unique: true });
export const OperatorVersion = mongoose.model('OperatorVersion', opVersionSchema);
export const PackageBlob = mongoose.model('PackageBlob', new Schema({ _id: String, data: Buffer, size: Number }, opts('package_blobs')));

// ---------------------------------------------------------------- flows, versions, data assets
export const Flow = mongoose.model(
  'Flow',
  new Schema({ _id: String, name: { type: String, unique: true }, latest_version: { type: Number, default: 0 } }, opts('flows')),
);
const flowVersionSchema = new Schema({ _id: String, flow_id: String, version: Number, spec: Mixed, layout: Mixed }, opts('flow_versions'));
flowVersionSchema.index({ flow_id: 1, version: -1 }, { unique: true });
export const FlowVersion = mongoose.model('FlowVersion', flowVersionSchema);

export const Asset = mongoose.model('Asset', new Schema({ name: { type: String, unique: true } }, opts('assets')));
const assetVersionSchema = new Schema({ asset: String, version: Number }, opts('asset_versions'));
assetVersionSchema.index({ asset: 1, version: -1 }, { unique: true });
export const AssetVersion = mongoose.model('AssetVersion', assetVersionSchema);

// ---------------------------------------------------------------- runs & the ledger
const runSchema = new Schema({ _id: String, flow_id: String, status: String, created_at: Date, lock: Mixed }, opts('runs'));
runSchema.index({ created_at: -1 });
runSchema.index({ flow_id: 1, created_at: -1 });
runSchema.index({ status: 1 });
runSchema.index({ flow_name: 1, created_at: -1 });
export const Run = mongoose.model('Run', runSchema);

/** One document per (run, step, key): the per-item ledger. */
const workItemSchema = new Schema({ run_id: String, step_id: String, key: String, status: String, parent: String, lease_until: Date }, opts('work_items'));
workItemSchema.index({ run_id: 1, step_id: 1, key: 1 }, { unique: true });
workItemSchema.index({ run_id: 1, step_id: 1, status: 1 });
workItemSchema.index({ run_id: 1, step_id: 1, parent: 1 });
workItemSchema.index({ run_id: 1, status: 1, lease_until: 1 });
export const WorkItem = mongoose.model('WorkItem', workItemSchema);

const mergeSchema = new Schema({ run_id: String, step_id: String, group_key: String }, opts('merge_groups'));
mergeSchema.index({ run_id: 1, step_id: 1, group_key: 1 }, { unique: true });
export const MergeGroup = mongoose.model('MergeGroup', mergeSchema);

const joinSchema = new Schema({ run_id: String, step_id: String, key: String }, opts('join_groups'));
joinSchema.index({ run_id: 1, step_id: 1, key: 1 }, { unique: true });
export const JoinGroup = mongoose.model('JoinGroup', joinSchema);

// the children a split step produced, kept only when an aggregate step reads that split step
const splitChildSchema = new Schema({ run_id: String, step_id: String, key: String }, opts('split_children'));
splitChildSchema.index({ run_id: 1, step_id: 1, key: 1 }, { unique: true });
export const SplitChild = mongoose.model('SplitChild', splitChildSchema);
const aggPartSchema = new Schema({ run_id: String, step_id: String, group_key: String }, opts('agg_parts'));
aggPartSchema.index({ run_id: 1, step_id: 1, group_key: 1 }, { unique: true });
export const AggPart = mongoose.model('AggPart', aggPartSchema);

const cacheSchema = new Schema({ signature: String, cache_key: String }, opts('item_cache'));
cacheSchema.index({ signature: 1, cache_key: 1 }, { unique: true });
export const ItemCache = mongoose.model('ItemCache', cacheSchema);

const logSchema = new Schema({ run_id: String, ts: Date }, opts('run_logs'));
logSchema.index({ run_id: 1, ts: 1 });
export const RunLog = mongoose.model('RunLog', logSchema);

const auditSchema = new Schema({ ts: Date }, opts('audit'));
auditSchema.index({ ts: -1 });
export const Audit = mongoose.model('Audit', auditSchema);

export async function syncAllIndexes() {
  for (const m of [User, StorageBackend, DataSource, Operator, OperatorVersion, Flow, FlowVersion, Asset, AssetVersion, Run, WorkItem, MergeGroup, JoinGroup, SplitChild, AggPart, ItemCache, RunLog, Audit]) {
    await m.createIndexes();
  }
  // the data catalog (services/catalog.js)
  await mongoose.connection.collection('dataset_uses').createIndex({ urn: 1, last_at: -1 });
  await mongoose.connection.collection('dataset_uses').createIndex({ flow_id: 1 });
  await mongoose.connection.collection('dataset_uses').createIndex({ last_run_id: 1 });
  await mongoose.connection.collection('dataset_schemas').createIndex({ urn: 1, first_seen: -1 });
  await mongoose.connection.collection('dataset_schema_changes').createIndex({ urn: 1, at: -1 });
  await mongoose.connection.collection('ui_translations').createIndex({ lang: 1, ns: 1 }); // routes/i18n.js
  await mongoose.connection.collection('dataset_checks').createIndex({ urn: 1, at: -1 });
}

export async function audit(user, action, target, detail) {
  await Audit.collection.insertOne({ ts: new Date(), user: user ?? null, action, target, detail: detail ?? null });
}
