/**
 * Storage access for the control plane (previews, browsing, health checks, seeding). Locations are
 * idfp://<backend>/<path>; a backend is S3-compatible object storage or a shared POSIX folder.
 * The Python runtime resolves the same URIs on the workers.
 */
import { pipeline } from 'node:stream/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { openStorage } from './secrets.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { StorageBackend } from '../models/index.js';
import { HttpError } from '../utils/util.js';

export const makeUri = (backend, p) => `idfp://${backend}/${String(p).replace(/^\/+/, '')}`;

export function splitUri(uri) {
  if (!uri?.startsWith('idfp://')) throw new HttpError(400, `not an idfp:// URI: ${uri}`);
  const rest = uri.slice(7);
  const i = rest.indexOf('/');
  return i < 0 ? [rest, ''] : [rest.slice(0, i), rest.slice(i + 1)];
}

/** {name: backend} including secrets (never send to browsers). */
export async function storageMap() {
  const list = await StorageBackend.find({}).lean();
  return Object.fromEntries(list.map(({ _id, ...b }) => [b.name, openStorage(b)])); // secret keys decrypted: internal only
}

const clients = new Map();
function s3(b) {
  const k = JSON.stringify(b.s3);
  if (!clients.has(k)) {
    clients.set(k, new S3Client({
      endpoint: b.s3.endpoint, region: b.s3.region || 'us-east-1', forcePathStyle: true, maxAttempts: 2,
      credentials: { accessKeyId: b.s3.access_key, secretAccessKey: b.s3.secret_key },
    }));
  }
  return clients.get(k);
}

/**
 * Folders and files the API makes in a shared folder get the access of the folder they are made in. The API may run as
 * root while Ray workers run as another user, and the workers must write there too (runs into a new work storage,
 * databases uploaded through Storage): a root-only 0755 folder would refuse them.
 */
async function share(p, model, isDir) {
  try {
    await fs.chmod(p, isDir ? model.mode & 0o7777 : model.mode & 0o666);
    if (process.getuid?.() === 0 && (model.uid !== 0 || model.gid !== 0)) await fs.chown(p, model.uid, model.gid);
  } catch { /* a mount without Unix permissions: nothing to give */ }
}

/** mkdir -p, the new folders given the access of the folder they are made in. */
export async function mkdirShared(dir) {
  const first = await fs.mkdir(dir, { recursive: true });
  if (!first) return;
  const top = path.resolve(first);
  const model = await fs.stat(path.dirname(top));
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    await share(d, model, true);
    if (d === top || d === path.dirname(d)) break;
  }
}

/** A file just written: the access of its folder (without execute bits). */
const shareFile = async (file) => share(file, await fs.stat(path.dirname(file)), false);

export class Storage {
  constructor(backends) {
    this.backends = backends;
  }

  static async load() {
    return new Storage(await storageMap());
  }

  resolve(uri) {
    const [name, p] = splitUri(uri);
    const b = this.backends[name];
    if (!b) throw new HttpError(400, `unknown storage backend "${name}"`);
    if (b.kind === 's3') return { b, key: p };
    // a shared folder: never outside its mount path (browse, preview, download take paths from the browser)
    if (p.split(/[\\/]/).includes('..')) throw new HttpError(400, `a path cannot contain "..": ${p}`);
    return { b, file: path.join(b.posix.path, ...p.split('/').filter(Boolean)) };
  }

  /** First `max` bytes (and whether there is more). */
  async readHead(uri, max = 65536) {
    const r = this.resolve(uri);
    try {
      if (r.b.kind === 's3') {
        const res = await s3(r.b).send(new GetObjectCommand({ Bucket: r.b.s3.bucket, Key: r.key, Range: `bytes=0-${max}` }));
        const buf = Buffer.from(await res.Body.transformToByteArray());
        return { data: buf.subarray(0, max), truncated: buf.length > max };
      }
      const fh = await fs.open(r.file, 'r');
      try {
        const buf = Buffer.alloc(max + 1);
        const { bytesRead } = await fh.read(buf, 0, max + 1, 0);
        return { data: buf.subarray(0, Math.min(bytesRead, max)), truncated: bytesRead > max };
      } finally {
        await fh.close();
      }
    } catch (e) {
      if (e.name === 'NoSuchKey' || e.code === 'ENOENT') throw new HttpError(404, 'output not found (it may have been cleaned up)');
      throw e;
    }
  }

  async read(uri) {
    const r = this.resolve(uri);
    if (r.b.kind === 's3') {
      const res = await s3(r.b).send(new GetObjectCommand({ Bucket: r.b.s3.bucket, Key: r.key }));
      return Buffer.from(await res.Body.transformToByteArray());
    }
    return fs.readFile(r.file);
  }

  /** A readable stream and its size, for downloads of any size. */
  async stream(uri) {
    const r = this.resolve(uri);
    try {
      if (r.b.kind === 's3') {
        const res = await s3(r.b).send(new GetObjectCommand({ Bucket: r.b.s3.bucket, Key: r.key }));
        return { body: res.Body, size: res.ContentLength };
      }
      const st = await fs.stat(r.file);
      if (!st.isFile()) throw new HttpError(404, 'not a file');
      return { body: createReadStream(r.file), size: st.size };
    } catch (e) {
      if (e.name === 'NoSuchKey' || e.code === 'ENOENT') throw new HttpError(404, 'file not found');
      throw e;
    }
  }

  async write(uri, data) {
    const r = this.resolve(uri);
    if (r.b.kind === 's3') {
      await s3(r.b).send(new PutObjectCommand({ Bucket: r.b.s3.bucket, Key: r.key, Body: data }));
      return;
    }
    await mkdirShared(path.dirname(r.file));
    const tmp = `${r.file}.tmp-${process.pid}`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, r.file);
    await shareFile(r.file);
  }

  /**
   * Write a file from a stream of known size (uploads): never held in memory. S3: one PUT (up to 5 GB);
   * a posix folder: written to a temporary name, renamed when complete.
   */
  async writeStream(uri, stream, size) {
    const r = this.resolve(uri);
    if (r.b.kind === 's3') {
      await s3(r.b).send(new PutObjectCommand({ Bucket: r.b.s3.bucket, Key: r.key, Body: stream, ContentLength: size }));
      return;
    }
    await mkdirShared(path.dirname(r.file));
    const tmp = `${r.file}.tmp-${process.pid}-${Date.now()}`;
    try {
      await pipeline(stream, createWriteStream(tmp));
      await fs.rename(tmp, r.file);
      await shareFile(r.file);
    } catch (e) {
      await fs.rm(tmp, { force: true });
      throw e;
    }
  }

  /** Delete one file. */
  async remove(uri) {
    const r = this.resolve(uri);
    if (r.b.kind === 's3') {
      await s3(r.b).send(new DeleteObjectsCommand({ Bucket: r.b.s3.bucket, Delete: { Objects: [{ Key: r.key }], Quiet: true } }));
      return;
    }
    await fs.rm(r.file, { force: true });
  }

  /** Create a folder (posix; S3 has no empty folders: one appears with its first file). */
  async mkdir(uri) {
    const r = this.resolve(uri);
    if (r.b.kind !== 's3') await mkdirShared(r.file);
  }

  async exists(uri) {
    const r = this.resolve(uri);
    try {
      if (r.b.kind === 's3') await s3(r.b).send(new HeadObjectCommand({ Bucket: r.b.s3.bucket, Key: r.key }));
      else await fs.access(r.file);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * One folder level: {dirs: [uri], files: [{uri, rel, size, modified}], truncated}. Lists up to `limit` entries
   * (S3: following continuation tokens); `truncated` says there are more.
   */
  async browse(prefixUri, limit = 5000) {
    const [name, p] = splitUri(prefixUri);
    const r = this.resolve(prefixUri);
    const base = p.replace(/\/+$/, '');
    if (r.b.kind === 's3') {
      const dirs = [];
      const files = [];
      let token;
      do {
        const res = await s3(r.b).send(new ListObjectsV2Command({ Bucket: r.b.s3.bucket, Prefix: base ? `${base}/` : '', Delimiter: '/',
          MaxKeys: Math.min(1000, limit - dirs.length - files.length), ContinuationToken: token }));
        for (const c of res.CommonPrefixes || []) dirs.push(makeUri(name, c.Prefix.replace(/\/$/, '')));
        for (const o of res.Contents || []) files.push({ uri: makeUri(name, o.Key), rel: o.Key.split('/').pop(), size: o.Size, modified: o.LastModified });
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (token && dirs.length + files.length < limit);
      return { dirs, files, truncated: Boolean(token) };
    }
    let entries = [];
    try {
      entries = await fs.readdir(r.file, { withFileTypes: true });
    } catch {
      return { dirs: [], files: [], truncated: false };
    }
    const dirs = [];
    const files = [];
    for (const e of entries.slice(0, limit)) {
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) dirs.push(makeUri(name, rel));
      else {
        const st = await fs.stat(path.join(r.file, e.name));
        files.push({ uri: makeUri(name, rel), rel: e.name, size: st.size, modified: st.mtime });
      }
    }
    return { dirs, files, truncated: entries.length > limit };
  }

  /** Every file under a folder, at any depth: calls visit({key or file, rel, size}) for each (rel: path below it). */
  async walk(prefixUri, visit) {
    const [, p] = splitUri(prefixUri);
    const r = this.resolve(prefixUri);
    const base = p.replace(/\/+$/, '');
    if (r.b.kind === 's3') {
      let token;
      do {
        const res = await s3(r.b).send(new ListObjectsV2Command({ Bucket: r.b.s3.bucket, Prefix: base ? `${base}/` : '', ContinuationToken: token }));
        for (const o of res.Contents || []) await visit({ key: o.Key, rel: o.Key.slice(base ? base.length + 1 : 0), size: o.Size || 0 });
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (token);
      return;
    }
    const down = async (dir, rel) => {
      let entries = [];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        const r2 = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await down(full, r2);
        else await visit({ file: full, rel: r2, size: (await fs.stat(full)).size });
      }
    };
    await down(r.file, '');
  }

  /** Space used under a folder: {bytes, files, parts: {<first folder below it>: bytes}} (e.g. per step of a run). */
  async usage(prefixUri) {
    const out = { bytes: 0, files: 0, parts: {} };
    await this.walk(prefixUri, ({ rel, size }) => {
      out.bytes += size;
      out.files += 1;
      const top = rel.includes('/') ? rel.split('/')[0] : '.';
      out.parts[top] = (out.parts[top] || 0) + size;
    });
    return out;
  }

  /** Delete a folder and everything in it. Returns {bytes, files} removed. */
  async removeTree(prefixUri) {
    const r = this.resolve(prefixUri);
    const done = { bytes: 0, files: 0 };
    if (r.b.kind === 's3') {
      let batch = [];
      const flush = async () => {
        if (!batch.length) return;
        await s3(r.b).send(new DeleteObjectsCommand({ Bucket: r.b.s3.bucket, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }));
        batch = [];
      };
      await this.walk(prefixUri, async ({ key, size }) => {
        batch.push(key);
        done.bytes += size;
        done.files += 1;
        if (batch.length >= 1000) await flush();
      });
      await flush();
      return done;
    }
    await this.walk(prefixUri, ({ size }) => { done.bytes += size; done.files += 1; });
    await fs.rm(r.file, { recursive: true, force: true });
    return done;
  }

  async check(name) {
    const started = Date.now();
    const b = this.backends[name];
    if (!b) return { state: 'down', error: 'unknown backend' };
    try {
      if (b.kind === 's3') await s3(b).send(new ListObjectsV2Command({ Bucket: b.s3.bucket, MaxKeys: 1 }));
      else {
        await mkdirShared(b.posix.path);
        await fs.readdir(b.posix.path);
      }
      return { state: 'up', latency_ms: Date.now() - started };
    } catch (e) {
      return { state: 'down', error: `${e.name}: ${e.message}`.slice(0, 500) };
    }
  }
}

/** Hide secrets before sending a storage backend to the browser (data sources: connectors.js redactDatasource). */
export function redact(doc) {
  const { _id, ...out } = doc;
  if (out.s3) out.s3 = { ...out.s3, secret_key: out.s3.secret_key ? '••••' : '' };
  return out;
}
