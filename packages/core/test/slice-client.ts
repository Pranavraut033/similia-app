// A phone without the phone: run by the desktop's test one_phone_sends_and_another_receives.
//   node slice-client.ts push|pull <QR text>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { acceptPairing, buildPairRequest, parsePairingQr, readReply, syncOnce, type HubReply, type PairResponse } from '../src/index.ts';
import { openDb } from './node-db.ts';

const [step, qrText] = process.argv.slice(2) as [string, string];
const qr = parsePairingQr(qrText);
const PIECE = 4 << 20;
const audio = Buffer.alloc(5_000_000, 'sample');
const sha = createHash('sha256').update(audio).digest('hex');
const audioKey = '5a'.repeat(32);

/** What pinnedRequest does on the phone: only this one certificate is accepted. */
function send(method: string, path: string, token: string, body: string | Buffer, pin = qr.certSha256): Promise<HubReply & { raw: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: qr.host, port: qr.port, path, method, rejectUnauthorized: false, agent: false, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('end', () => {
        const raw = Buffer.concat(parts);
        resolve({ status: res.statusCode!, body: raw.toString('utf8'), raw });
      });
    });
    req.on('error', reject);
    req.on('socket', (s) => s.on('secureConnect', () => {
      const cert = (s as TLSSocket).getPeerCertificate().raw;
      if (createHash('sha256').update(cert).digest('hex') !== pin) return req.destroy(new Error('wrong certificate'));
      req.end(body);
    }));
  });
}

const { raw, db, inTransaction, migrate } = openDb();
await migrate();
if (step === 'push') {
  raw.exec(`
    INSERT INTO clinic_config (id, clinic_name, hlc, updated_by) VALUES ('clinic1', 'Sample Clinic', '1760000000001:0000:phone001', 'doc1');
    INSERT INTO staff_members (id, name, role, pin_hash, hlc, updated_by) VALUES ('doc1', 'Dr Sample', 'admin_doctor', 'h', '1760000000002:0000:phone001', 'doc1');
    INSERT INTO patients (id, clinic_uid, full_name, hlc, updated_by) VALUES ('p1', 'SIM-AB12-0001', 'Meera Sample', '1760000000003:0000:phone001', 'doc1');
    INSERT INTO appointments (id, patient_id, staff_id, scheduled_at, hlc, updated_by) VALUES ('a1', 'p1', 'doc1', '2027-01-01T05:00:00.000Z', '1760000000004:0000:phone001', 'doc1');
    INSERT INTO recording_consents (id, patient_id, granted_by_name, consent_method, granted_at, staff_id, hlc, updated_by) VALUES ('c1', 'p1', 'Meera Sample', 'verbal_logged', '2027-01-01T05:00:00.000Z', 'doc1', '1760000000005:0000:phone001', 'doc1');
    INSERT INTO visits (id, patient_id, appointment_id, doctor_id, visit_date, hlc, updated_by) VALUES ('v1', 'p1', 'a1', 'doc1', '2027-01-01', '1760000000006:0000:phone001', 'doc1');
    INSERT INTO voice_recordings (id, visit_id, patient_id, consent_id, audio_sha256, audio_size_bytes, hlc, updated_by) VALUES ('r1', 'v1', 'p1', 'c1', '${sha}', ${audio.length}, '1760000000007:0000:phone001', 'doc1');
  `);
}

await assert.rejects(send('GET', '/health', '', '', '00'.repeat(32)), /wrong certificate/);

const pairing = await buildPairRequest(db, { pairToken: qr.pairToken, deviceId: step, deviceName: step, audioKey });
const hub = readReply<PairResponse>(await send('POST', '/pair', '', JSON.stringify(pairing)));
assert.equal(hub.audioKey, audioKey, 'both phones hold the clinic’s audio key');
await inTransaction(() => acceptPairing(db, hub));

const sync = () => syncOnce(db, inTransaction, (r) => send('POST', '/sync/delta', hub.peerToken, JSON.stringify(r)));
const first = await sync();
assert.deepEqual(first.rejected, []);

if (step === 'push') {
  assert.equal(first.sent, 7);
  assert.deepEqual(first.audioWanted, [sha]);
  for (let at = 0; at < audio.length; at += PIECE) {
    await readReply(await send('PUT', `/sync/audio/${sha}?offset=${at}`, hub.peerToken, audio.subarray(at, at + PIECE)));
  }
} else {
  const seen = raw.prepare('SELECT p.full_name, s.name, a.scheduled_at FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN staff_members s ON s.id = a.staff_id').get()!;
  assert.deepEqual({ ...seen }, { full_name: 'Meera Sample', name: 'Dr Sample', scheduled_at: '2027-01-01T05:00:00.000Z' });
  const parts: Buffer[] = [];
  let got = 0;
  while (got < audio.length) {
    const piece = await send('GET', `/sync/audio/${sha}?offset=${got}`, hub.peerToken, '');
    assert.ok(piece.status === 200 && piece.raw.length > 0);
    parts.push(piece.raw);
    got += piece.raw.length;
  }
  assert.equal(createHash('sha256').update(Buffer.concat(parts)).digest('hex'), sha);
}

const again = await sync();
assert.deepEqual([again.sent, again.received, again.audioWanted], [0, 0, []], 'a second sync has nothing to do');
