import test from 'node:test';
import assert from 'node:assert/strict';
import { headingsOf, marksOf, partsOf, sourceSha, translationState } from '../src/services/docsTranslate.js';

const page = [
  '## Start', '', 'Some text with `code` and a [link](/docs/x#y).', '', '```yaml', '# not a heading', 'a: 1', '```', '',
  '### Next', '', '<!-- section: more -->', 'More text.',
].join('\n');

test('a page cut into parts gives the page back, code blocks alone', () => {
  const parts = partsOf(page);
  assert.equal(parts.map((p) => p.text).join('\n'), page);
  const code = parts.filter((p) => p.code);
  assert.equal(code.length, 1);
  assert.match(code[0].text, /^```yaml\n# not a heading\na: 1\n```$/);
  const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${'x'.repeat(200)}\n`).join('\n');
  const many = partsOf(long);
  assert.ok(many.length > 1);
  assert.equal(many.map((p) => p.text).join('\n'), long);
});

test('headings outside code blocks, and what a translation must keep', () => {
  assert.deepEqual(headingsOf(page), ['## Start', '### Next']);
  const same = page.replace('Some text with', 'Un texte avec').replace('More text.', 'Plus de texte.').replace('## Start', '## Début');
  assert.equal(marksOf(same), marksOf(page));
  assert.notEqual(marksOf(page.replace('`code`', '`kode`')), marksOf(page));
  assert.notEqual(marksOf(page.replace('(/docs/x#y)', '(/docs/x#z)')), marksOf(page));
  assert.notEqual(marksOf(page.replace('### Next', '#### Next')), marksOf(page));
  assert.notEqual(marksOf(page.replace('<!-- section: more -->', '')), marksOf(page));
});

test('a translation of other English text is outdated', () => {
  const p = { title: 'T', body: 'b' };
  const tr = { source_sha: sourceSha(p), machine: true };
  assert.equal(translationState(p, tr).outdated, false);
  assert.equal(translationState({ ...p, body: 'c' }, tr).outdated, true);
  assert.equal(translationState(p, null), null);
});
