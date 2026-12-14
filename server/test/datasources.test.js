/**
 * Which data sources a run receives (only those its flow names) and who may use a data source kept to admins.
 * Needs MongoDB (docker compose `mongo`, localhost:27027, a throw-away database; IDFP_TEST_MONGO to change).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027'}/idfp_test_ds_${rand}`;

const { connectDB } = await import('../src/config/db.js');
const { DataSource } = await import('../src/models/index.js');
const { assertMayUseDatasources, datasourceMap, datasourcesOfSteps } = await import('../src/services/connectors.js');
const mongoose = (await import('mongoose')).default;

before(async () => {
  await connectDB(process.env.IDFP_MONGO_URI);
  await DataSource.collection.insertMany([
    { name: 'shop', connector: 'postgresql', settings: { host: 'db', password: 'p1' } },
    { name: 'crm', connector: 'mongodb', settings: { uri: 'mongodb://x', used_by: 'admins' } },
    { name: 'other', connector: 'mysql', settings: { host: 'db2', password: 'p3' } },
  ]);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test('a run receives only the data sources its steps name', async () => {
  const steps = {
    read: { datasource: 'shop', params: { datasource: 'shop' }, uses: [] },
    join: { datasource: null, params: {}, uses: ['crm'] },
    clean: { datasource: null, params: { min: 1 }, uses: [] },
  };
  const names = datasourcesOfSteps(steps);
  assert.deepEqual([...names].sort(), ['crm', 'shop']);
  assert.deepEqual(Object.keys(await datasourceMap(names)).sort(), ['crm', 'shop']);
});

test('a data source kept to admins is refused to runs others start', async () => {
  await assertMayUseDatasources(new Set(['shop', 'other']), 'engineer');
  await assertMayUseDatasources(new Set(['crm']), 'admin');
  await assert.rejects(assertMayUseDatasources(new Set(['shop', 'crm']), 'engineer'), (e) => e.status === 403 && /"crm"/.test(e.message));
  await assert.rejects(assertMayUseDatasources(new Set(['crm']), null), (e) => e.status === 403);
});
