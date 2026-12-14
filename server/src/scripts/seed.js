/** npm run seed — idempotent development seed. Waits for MongoDB and the object stores first. */
import mongoose from 'mongoose';
import { config } from '../config/env.js';
import { connectDB } from '../config/db.js';
import { syncAllIndexes } from '../models/index.js';
import { closeConnectors } from '../services/connectors.js';
import { installSeedOperators } from '../services/registry.js';
import { Storage } from '../services/storage.js';
import { BACKENDS, seed } from './seedLib.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntilReady(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (mongoose.connection.readyState !== 1) await connectDB(config.mongoUri);
      const st = new Storage(Object.fromEntries(BACKENDS.map((b) => [b.name, b])));
      const states = await Promise.all(BACKENDS.filter((b) => b.kind === 's3').map((b) => st.check(b.name)));
      if (states.every((s) => s.state === 'up')) return;
      throw new Error(`object stores not ready: ${states.map((s) => s.error || s.state).join('; ')}`);
    } catch (e) {
      if (Date.now() > deadline) throw e;
      console.log(`[seed] waiting for services: ${e.message}`);
      await sleep(3000);
    }
  }
}

await waitUntilReady();
await syncAllIndexes();
await installSeedOperators();
await seed();
await closeConnectors();
await mongoose.disconnect();
console.log('seed complete');
