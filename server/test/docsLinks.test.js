import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDocsLink } from '../src/services/docsLinks.js';

test('a docs link is a docs page or a web address', () => {
  assert.equal(checkDocsLink(''), '');
  assert.equal(checkDocsLink(null), '');
  assert.equal(checkDocsLink('  /docs/standard-operators#text_embed '), '/docs/standard-operators#text_embed');
  assert.equal(checkDocsLink('https://example.org/guide'), 'https://example.org/guide');
  for (const bad of ['javascript:alert(1)', '//evil.example', 'docs/page', '/docs/a b', 'ftp://x', `/${'a'.repeat(600)}`]) {
    assert.throws(() => checkDocsLink(bad), /docs link/, bad);
  }
});
