import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeClock } from './fake-clock.js';

test('fake clock preserves supplied ISO text and keeps both readers synchronized across set and advance', () => {
  const clock = createFakeClock({ startIso: '1970-01-01T00:00:01Z' });
  assert.equal(clock.nowMs(), 1000);
  assert.equal(clock.nowIso(), '1970-01-01T00:00:01Z');
  clock.set('1970-01-01T01:00:03+01:00');
  assert.equal(clock.nowMs(), 3000);
  assert.equal(clock.nowIso(), '1970-01-01T01:00:03+01:00');
  clock.advanceMs(250);
  assert.equal(clock.nowMs(), 3250);
  assert.equal(clock.nowIso(), '1970-01-01T00:00:03.250Z');
  clock.advanceMs(-3251);
  assert.equal(clock.nowMs(), -1);
  assert.equal(clock.nowIso(), '1969-12-31T23:59:59.999Z');
});

test('invalid clock construction and set report the timestamp, leaving an existing clock usable', () => {
  const clock = createFakeClock({ startIso: '1970-01-01T00:00:01Z' });
  for (const invalid of ['', 'not-a-time']) {
    const error = { name: 'RangeError', message: `fake-clock: '${invalid}' is not a parseable timestamp` };
    assert.throws(() => createFakeClock({ startIso: invalid }), error);
    assert.throws(() => clock.set(invalid), error);
    assert.equal(clock.nowMs(), 1000);
    assert.equal(clock.nowIso(), '1970-01-01T00:00:01Z');
  }
  clock.set('1970-01-01T00:00:02Z');
  assert.equal(clock.nowMs(), 2000);
  assert.equal(clock.nowIso(), '1970-01-01T00:00:02Z');
});

test('separate fake clocks never share mutations', () => {
  const first = createFakeClock({ startIso: '1970-01-01T00:00:01Z' });
  const second = createFakeClock({ startIso: '1970-01-01T00:00:02Z' });
  first.set('1970-01-01T00:00:04Z');
  second.advanceMs(500);
  assert.deepEqual([first.nowMs(), first.nowIso()], [4000, '1970-01-01T00:00:04Z']);
  assert.deepEqual([second.nowMs(), second.nowIso()], [2500, '1970-01-01T00:00:02.500Z']);
});
