import test from 'node:test';
import assert from 'node:assert/strict';
import { DRAFT_MAX, dropDraft, keepDraft, readDraft } from '../lib/drafts.js';

const fakeStorage = (limit = Infinity) => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), removeItem: (k) => m.delete(k), size: () => m.size,
    setItem: (k, v) => { if (v.length > limit) throw new Error('QuotaExceededError'); m.set(k, String(v)); } };
};

test('a draft is kept per session and removed when emptied or dropped', () => {
  globalThis.localStorage = fakeStorage();
  keepDraft('a', 'hello'); keepDraft('b', 'other');
  assert.equal(readDraft('a'), 'hello');
  assert.equal(readDraft('b'), 'other');
  keepDraft('a', '');
  assert.equal(readDraft('a'), '');
  dropDraft('b');
  assert.equal(localStorage.size(), 0);
});

test('a draft is capped and full storage never throws', () => {
  globalThis.localStorage = fakeStorage();
  keepDraft('a', 'x'.repeat(DRAFT_MAX + 10));
  assert.equal(readDraft('a').length, DRAFT_MAX);
  globalThis.localStorage = fakeStorage(3);
  assert.doesNotThrow(() => keepDraft('a', 'too long'));
  assert.equal(readDraft('a'), '');
  delete globalThis.localStorage;
  assert.doesNotThrow(() => keepDraft('a', 'no storage'));
  assert.equal(readDraft('a'), '');
});
