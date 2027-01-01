import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import { migrate, type StaffMember } from '@similia/core';
import { openMemoryDb, phone, runner } from './support/node-db.ts';

const repo = await import('../src/db/repository.ts');
const { audioFile, emptyAudioTrash, fileRecordings, findAudio, startRecording } = await import('../src/voice/recordings.ts');
const admin = { id: 'adm', role: 'admin_doctor' } as StaffMember;
const texts = { title: 't', stop: 's' };
let running: string | null = null;

// A recorder that writes the sound's hash as the file's content.
Object.assign(phone.native, {
  startRecording: async (id: string, path: string) => {
    phone.files.set(path, `sha-${id}`);
    running = id;
  },
  activeRecordingId: () => running,
  finishRecording: async (path: string) => (phone.files.get(path) === 'silence' ? null : { sha256: phone.files.get(path)!, sizeBytes: 10, durationMs: 2000 }),
});

beforeEach(() => {
  phone.files.clear();
  running = null;
});

async function visit() {
  const db = openMemoryDb();
  await migrate(runner(db));
  db.raw.exec("INSERT INTO staff_members (id, name, role, pin_hash, hlc, updated_by) VALUES ('adm', 'Admin', 'admin_doctor', 'h', '1', 'adm')");
  const d = db as never;
  const patientId = await repo.createPatient(d, admin, 'ab12cd34', { fullName: 'Meera Sample', phone: '', dobOrAge: '52', sex: 'female' });
  const consentId = await repo.grantRecordingConsent(d, admin, 'ab12cd34', patientId, 'Meera Sample');
  const visitId = await repo.openVisit(d, admin, 'ab12cd34', patientId);
  return { db, d, patientId, start: () => startRecording(d, admin, { patientId, visitId, consentId, language: 'mixed' }, texts), visitId };
}

it('files a finished recording under the visit it was started for, once', async () => {
  const { d, patientId, start, visitId } = await visit();
  const id = await start();
  assert.deepEqual(await fileRecordings(d, 'ab12cd34'), { saved: [], failed: 0 }, 'a running one is left alone');
  running = null;
  assert.deepEqual((await Promise.all([fileRecordings(d, 'ab12cd34'), fileRecordings(d, 'ab12cd34')])).flatMap((f) => f.saved), [id]);
  const [rec] = await repo.listRecordings(d, admin, patientId);
  assert.deepEqual([rec!.id, rec!.visit_id, rec!.duration_ms, rec!.language_hint], [id, visitId, 2000, 'mixed']);
  assert.deepEqual([...phone.files.keys()], [audioFile(`sha-${id}`)]);
  assert.equal(await findAudio(rec!), audioFile(`sha-${id}`));
});

it('picks up wherever a crash stopped the filing', async () => {
  const { d, patientId, start } = await visit();
  // Measured and moved, but the row was never written.
  const id = await start();
  running = null;
  const [j] = await repo.listJournals(d);
  await repo.updateJournal(d, { ...j!, done: { sha256: `sha-${id}`, sizeBytes: 10, durationMs: 2000 } });
  phone.files.set(audioFile(`sha-${id}`), 'x');
  phone.files.delete(`docs/recording/${id}.sima`);
  assert.deepEqual((await fileRecordings(d, 'ab12cd34')).saved, [id]);
  assert.equal((await repo.listRecordings(d, admin, patientId)).length, 1);
  assert.equal((await repo.listJournals(d)).length, 0);
});

it('leaves nothing behind when nothing was recorded, and keeps what it cannot open', async () => {
  const { d, patientId, start } = await visit();
  const empty = await start();
  phone.files.set(`docs/recording/${empty}.sima`, 'silence');
  running = null;
  assert.deepEqual(await fileRecordings(d, 'ab12cd34'), { saved: [], failed: 0 });
  assert.equal(phone.files.size, 0);
  await start();
  running = null;
  const working = phone.native.finishRecording;
  phone.native.finishRecording = async () => {
    throw new Error('damaged');
  };
  assert.deepEqual(await fileRecordings(d, 'ab12cd34'), { saved: [], failed: 1 });
  assert.equal(phone.files.size, 1);
  phone.native.finishRecording = working;
  assert.equal((await fileRecordings(d, 'ab12cd34')).saved.length, 1);
  assert.equal((await repo.listRecordings(d, admin, patientId)).length, 1);
});

it('refuses to start without consent, and withdrawing it deletes the sound but not the words', async () => {
  const { db, d, patientId, start } = await visit();
  const id = await start();
  running = null;
  await fileRecordings(d, 'ab12cd34');
  await repo.updateVoiceTranscript(d, admin, 'ab12cd34', id, { rawTranscript: 'words', editedTranscript: 'words' });
  const late = await start(); // still unfiled when consent goes
  running = null;
  await repo.revokeConsentAndPurgeRecordings(d, admin, 'ab12cd34', patientId);
  await emptyAudioTrash(d);
  await fileRecordings(d, 'ab12cd34');
  assert.deepEqual([...phone.files.keys()], [], 'no sound is left, not even of the one filed afterwards');
  const all = await repo.listRecordings(d, admin, patientId);
  assert.deepEqual(all.map((r) => r.status), ['purged', 'purged']);
  assert.ok(all.some((r) => r.id === late) && all.some((r) => r.edited_transcript === 'words'));
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS c FROM audio_trash').get()!.c, 0);
  await assert.rejects(start(), /has not agreed/);
});
