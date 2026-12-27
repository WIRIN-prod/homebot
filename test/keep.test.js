const test = require('node:test');
const assert = require('node:assert/strict');

// enough of a scrolling element: it stops at its end, as a browser's does
function box(height = 0) {
  const on = {};
  const el = {
    scrollTop: 0, scrollLeft: 0, height, style: {},
    scrollTo({ top, left }) { this.scrollTop = Math.min(top, this.height); this.scrollLeft = left; },
    addEventListener: (type, fn) => (on[type] ||= new Set()).add(fn),
    removeEventListener: (type, fn) => on[type]?.delete(fn),
    fire: (type) => on[type]?.forEach((fn) => fn()),
    move(top) { this.scrollTop = top; this.fire('scroll'); },
    grow(height) { this.height = height; el.mutated?.(); },
  };
  return el;
}
global.MutationObserver = class { constructor(fn) { this.fn = fn; } observe(el) { this.el = el; el.mutated = this.fn; } disconnect() { if (this.el) this.el.mutated = null; } };
const store = () => { const data = {}; return { getItem: (k) => data[k] ?? null, setItem(k, v) { this[k] = data[k] = v; }, removeItem(k) { delete data[k]; delete this[k]; } }; };

test('a place comes back once the content is there, and a half-filled list does not overwrite it', async () => {
  const { keepScroll, read, forgetKept } = await import('../lib/keep.js');
  const storage = store();
  const first = box(1000), stop = keepScroll(first, 'a', { storage });
  first.move(300);
  stop();
  first.move(0); // after it is let go, nothing is saved
  assert.deepEqual(read('scroll:a', storage), [300, 0]);

  const next = box(0), end = keepScroll(next, 'a', { storage });
  next.fire('scroll');
  assert.deepEqual(read('scroll:a', storage), [300, 0]);
  next.grow(1000);
  assert.equal(next.scrollTop, 300);
  next.move(20); next.grow(1200);
  assert.equal(next.scrollTop, 20, 'put back once, not again');
  end();

  const other = box(1000);
  other.scrollTop = 500;
  keepScroll(other, 'b', { storage })();
  assert.equal(other.scrollTop, 0, 'a new place starts at the top');

  forgetKept(storage);
  assert.equal(read('scroll:a', storage), null);
});

test('a list that got shorter stops at its end, and your own scrolling ends the wait', async () => {
  const { keepScroll, read, write } = await import('../lib/keep.js');
  const storage = store();
  write('scroll:a', [800, 0], storage);
  const el = box(100), stop = keepScroll(el, 'a', { storage });
  assert.equal(el.scrollTop, 100);
  el.fire('wheel'); el.move(40); el.grow(1000);
  assert.equal(el.scrollTop, 40);
  assert.deepEqual(read('scroll:a', storage), [40, 0]);
  stop();
});
