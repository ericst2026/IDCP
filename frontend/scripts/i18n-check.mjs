// Checks the keyed translations: every key of locales/en/<area>.json must exist in zh and fr (and the reverse),
// with the same {{placeholders}}. Exit code 1 when something is wrong. Usage: npm run i18n:check
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('src/locales');
const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, String(v)]]));
const vars = (s) => [...s.matchAll(/\{\{\s*(\w+)/g)].map((m) => m[1]).sort().join(',');
const base = (k) => k.replace(/_(zero|one|two|few|many|other)$/, '');
let bad = 0;
for (const file of fs.readdirSync(path.join(dir, 'en'))) {
  const en = new Map(flat(JSON.parse(fs.readFileSync(path.join(dir, 'en', file), 'utf8'))));
  const enBases = new Set([...en.keys()].map(base));
  for (const lng of ['zh', 'fr']) {
    const p = path.join(dir, lng, file);
    const other = fs.existsSync(p) ? new Map(flat(JSON.parse(fs.readFileSync(p, 'utf8')))) : new Map();
    const otherBases = new Set([...other.keys()].map(base));
    for (const b of enBases) if (!otherBases.has(b)) { console.log(`${lng}/${file}: missing ${b}`); bad++; }
    for (const b of otherBases) if (!enBases.has(b)) { console.log(`${lng}/${file}: unused ${b}`); bad++; }
    for (const [k, v] of en) {
      const ov = other.get(k) ?? other.get(`${base(k)}_other`);
      if (ov !== undefined && vars(ov) !== vars(v)) { console.log(`${lng}/${file}: ${k} placeholders differ`); bad++; }
    }
  }
}
console.log(bad ? `${bad} problem(s)` : 'translations complete');
process.exit(bad ? 1 : 0);
