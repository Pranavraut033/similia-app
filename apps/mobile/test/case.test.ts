import assert from 'node:assert/strict';
import { it } from 'node:test';
import { UI_STRINGS } from '@similia/core';
import { phone } from './support/node-db.ts';

const { answerTo, carriedLines, heardAround, notNoted } = await import('../src/case/lines.ts');
const { EXTRA, ageText, patientSub } = await import('../src/text.ts');

it('asks again about what is not gone, with its latest answer, even if it was skipped once', () => {
  const first = { lines: [{ id: 'a', text: 'wakes at three' }, { id: 'b', text: 'head heavy', filed_under: 'mind' as const }, { id: 'm', text: '', marked: true }] };
  const second = { lines: [{ id: 'c', text: 'wakes at four', follows_id: 'a', change: 'better' as const }] };
  const third = { lines: [{ id: 'd', text: 'head heavy', follows_id: 'b', change: 'gone' as const }, { id: 'e', text: 'thirsty' }] };
  assert.deepEqual(carriedLines([first, second]).map((l) => [l.root, l.text, l.change]), [['a', 'wakes at four', 'better'], ['b', 'head heavy', undefined]]);
  assert.deepEqual(carriedLines([first, second, third]).map((l) => l.root), ['a', 'e']);
  assert.deepEqual(carriedLines([]), []);
});

it('lists only what nobody wrote about', () => {
  assert.deepEqual(notNoted({ lines: [{ id: 'a', text: 'x', filed_under: 'stool' }], generals: { urine: 'normal' } }, ['appetite', 'stool', 'urine']), ['appetite']);
});

it('finds what was heard around a mark, and nothing in a broken transcript', () => {
  const heard = JSON.stringify([{ start_ms: 0, end_ms: 5000, text: 'early' }, { start_ms: 55_000, end_ms: 62_000, text: 'near' }, { start_ms: 90_000, end_ms: 95_000, text: 'late' }]);
  assert.equal(heardAround(heard, 60_000), 'near');
  assert.equal(heardAround('', 60_000), '');
});

it('shows an age, counts one from a birthday, and leaves other words alone', () => {
  const s = UI_STRINGS.en;
  const now = new Date(2027, 0, 10);
  assert.equal(ageText('41', s, now), '41 years');
  assert.equal(ageText('1990-01-10', s, now), '37 years');
  assert.equal(ageText('1990-01-11', s, now), '36 years');
  assert.equal(ageText('8 months', s, now), '8 months');
  assert.equal(patientSub({ clinic_uid: 'SIM-A-1', dob_or_age: '41', sex: 'male' }, s), 'SIM-A-1 · Male · 41 years');
});

it('keeps every {placeholder} in Hindi', () => {
  const names = (t: string) => (t.match(/\{\w+\}/g) ?? []).sort().join();
  const same = (a: object, b: object) => {
    for (const [k, v] of Object.entries(a)) {
      const w = (b as Record<string, unknown>)[k];
      if (typeof v === 'string') assert.equal(names(w as string), names(v), k);
      else same(v as object, w as object);
    }
  };
  same(EXTRA.en, EXTRA.hi);
});

it('keeps the details of an answer when the answer changes', () => {
  const asked = { id: 'a', root: 'a', text: 'head heavy', filed_under: 'mind' as const };
  const first = answerTo(asked, undefined, 'better', 'n');
  assert.deepEqual(first, { id: 'n', text: 'head heavy', follows_id: 'a', filed_under: 'mind', change: 'better' });
  assert.deepEqual(answerTo(asked, { ...first, since: 'Monday' }, 'same', 'other'), { ...first, since: 'Monday', change: 'same' });
});

it('never swaps the records under a running recording', async () => {
  const { restoreBackup } = await import('../src/backup/archive.ts');
  let read = false;
  Object.assign(phone.native, { activeRecordingId: () => 'r', readBackup: async () => void (read = true) });
  await assert.rejects(restoreBackup('file', 'long enough words'), (e: { code: string }) => e.code === 'already_recording');
  assert.equal(read, false);
});
