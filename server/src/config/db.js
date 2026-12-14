import mongoose from 'mongoose';

export async function connectDB(uri) {
  // Schemas are flexible (strict: false): filters on fields a schema doesn't declare (schedule.enabled,
  // deleted, ...) must be kept, not silently dropped.
  mongoose.set('strictQuery', false);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  const { host, port, name } = mongoose.connection;
  console.log(`[db] connected to ${host}:${port}/${name}`);
}

export const isDbConnected = () => mongoose.connection.readyState === 1;

/** Raw collection access (native driver) for the ledger's atomic, idempotent writes. */
export const col = (name) => mongoose.connection.db.collection(name);

export async function nextSeq(name) {
  const doc = await col('counters').findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return doc.seq;
}
