// npm run i18n:check — every English server message (HttpError, notify, notFound) must have a translation in
// src/locales/messages.json, with the same placeholders. Messages that are only placeholders are skipped.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [];
const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } };
walk(root);

const BS = String.fromCharCode(92);
// read a JS string/template literal starting at i; returns [template with {0}.., end index] or null
function readLit(s, i) {
  const q = s[i];
  if (!['\'', '"', '`'].includes(q)) return null;
  let out = ''; let n = 0; i++;
  while (i < s.length) {
    const c = s[i];
    if (c === BS) { const nx = s[i + 1]; out += nx === 'n' ? '\n' : nx; i += 2; continue; }
    if (c === q) return [out, i + 1];
    if (q === '`' && c === '$' && s[i + 1] === '{') {
      let depth = 1; i += 2;
      while (i < s.length && depth) {
        const d = s[i];
        if (d === '`' || d === '\'' || d === '"') { const r = readLit(s, i); i = r ? r[1] : i + 1; continue; }
        if (d === '{') depth++; else if (d === '}') depth--;
        i++;
      }
      out += `{${n++}}`; continue;
    }
    out += c; i++;
  }
  return null;
}
const found = new Map();
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  const re = /(?:HttpError\(\s*\d+\s*,\s*|notify\(\s*'[\w.]+'\s*,\s*|notFound\(\s*)/g;
  let m;
  while ((m = re.exec(s))) {
    let i = m.index + m[0].length;
    const parts = [];
    while (true) {
      const r = readLit(s, i);
      if (!r) break;
      parts.push(r[0]); i = r[1];
      const rest = s.slice(i).match(/^\s*\+\s*/);
      if (!rest) break;
      i += rest[0].length;
    }
    if (!parts.length) continue;
    let t = parts.join('');
    let k = 0; t = t.replace(/\{\d+\}/g, () => `{${k++}}`);
    if (m[0].startsWith('notFound')) t = `${t} not found`;
    if (!found.has(t)) found.set(t, path.relative(root, f));
  }
}
const { messages } = JSON.parse(fs.readFileSync(path.join(root, 'locales', 'messages.json'), 'utf8'));
const ph = (s) => (s.match(/\{\d+\}/g) || []).sort().join(',');
const problems = [];
for (const [t, f] of found) {
  if (t.replace(/\{\d+\}/g, '').replace(/[^\p{L}]/gu, '').length < 4) continue;
  const keys = new Set(Object.keys(messages).map((k) => k.replace(/\|w\}/g, '}')));
  if (!keys.has(t)) problems.push(`missing: ${JSON.stringify(t)} (${f})`);
}
for (const [k, v] of Object.entries(messages)) {
  const want = ph(k.replace(/\|w/g, ''));
  v.forEach((x, i) => { if (x && ph(x.replace(/\|w/g, '')) !== want) problems.push(`placeholders differ (${['zh', 'fr', 'ja'][i]}): ${JSON.stringify(k)}`); });
}
console.log(problems.length ? problems.join('\n') : `server messages translated (${found.size} found)`);
process.exit(problems.length ? 1 : 0);
