// Lists the English texts the UI shows (JSX text, and the texts of label/title/placeholder/tip/... attributes and
// of dialog/message options), so they can be translated: node scripts/i18n-extract.mjs > texts.json
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';

const traverse = traverseModule.default || traverseModule;
const ROOT = path.resolve(process.argv[2] || 'src');
const ATTRS = new Set(['label', 'title', 'placeholder', 'tip', 'aria-label', 'empty', 'searchPlaceholder', 'confirmLabel', 'message', 'help']);
const KEYS = new Set(['label', 'title', 'message', 'confirmLabel', 'tip', 'placeholder', 'empty', 'description']);
const texts = new Map(); // text -> files

const keep = (s) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  if (t.length < 2 || !/[A-Za-z]{2}/.test(t)) return null; // no letters: numbers, symbols
  if (/^[a-z_][a-z0-9_.\-/]*$/.test(t) && !/\s/.test(t) && !/^(yes|no|none|all|draft|custom|official|up|down)$/.test(t)) return null; // identifiers
  if (/^(https?:|\/|\$\{|[.#]?[a-z]+-[a-z-]+$)/.test(t)) return null; // urls, paths, css-like
  return t;
};
const add = (s, file) => {
  const t = keep(s);
  if (!t) return;
  if (!texts.has(t)) texts.set(t, new Set());
  texts.get(t).add(file);
};

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return e.name === 'locales' ? [] : walk(p);
  return /\.(jsx|js)$/.test(e.name) ? [p] : [];
});

for (const file of walk(ROOT)) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const ast = parse(fs.readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
  traverse(ast, {
    JSXText(p) { add(p.node.value, rel); },
    JSXAttribute(p) {
      const name = p.node.name.name;
      const v = p.node.value;
      if (!ATTRS.has(name) || !v) return;
      if (v.type === 'StringLiteral') add(v.value, rel);
      if (v.type === 'JSXExpressionContainer') {
        const e = v.expression;
        if (e.type === 'StringLiteral') add(e.value, rel);
        if (e.type === 'TemplateLiteral') for (const q of e.quasis) add(q.value.cooked, rel);
        if (e.type === 'ConditionalExpression') for (const b of [e.consequent, e.alternate]) if (b.type === 'StringLiteral') add(b.value, rel);
      }
    },
    ObjectProperty(p) {
      const k = p.node.key.name || p.node.key.value;
      if (KEYS.has(k) && p.node.value.type === 'StringLiteral') add(p.node.value.value, rel);
      if (KEYS.has(k) && p.node.value.type === 'TemplateLiteral') for (const q of p.node.value.quasis) add(q.value.cooked, rel);
    },
    // texts in arrays of [value, 'Label'] pairs (tabs, menus, choices)
    ArrayExpression(p) {
      const els = p.node.elements;
      if (els.length >= 2 && els.length <= 4 && els[0]?.type === 'StringLiteral' && els[1]?.type === 'StringLiteral') add(els[1].value, rel);
    },
  });
}
const out = Object.fromEntries([...texts.keys()].sort().map((t) => [t, '']));
process.stdout.write(JSON.stringify(out, null, 1));
process.stderr.write(`${texts.size} texts\n`);
