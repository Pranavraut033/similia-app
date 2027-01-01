// An admin's phone without the phone: hands an invented clinic with a one-minute recording to a new computer.
// It uses the phone app's own sync code from packages/core.
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { acceptPairing, buildPairRequest, parsePairingQr, readReply, syncOnce, type HubReply, type PairResponse } from '../../../packages/core/src/index.ts';
import { openDb } from '../../../packages/core/test/node-db.ts';

export const PIN = '2580';
export const SECONDS = 60;
export const PATIENT = 'मीरा Sample';

/** A tone in the phone's recording format, SIMA version 2 (docs/sync-contract.md). */
function recording(key: Buffer): Buffer {
  const pcm = Buffer.alloc(SECONDS * 32_000);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin(i / 6)), i * 2);
  const header = Buffer.concat([Buffer.from('SIMA\x02', 'latin1'), randomBytes(8)]);
  const out = [header];
  const size = 1 << 16;
  for (let n = 0; n * size < pcm.length; n++) {
    const nonce = Buffer.concat([header.subarray(5), Buffer.alloc(4)]);
    nonce.writeUInt32BE(n, 8);
    const last = (n + 1) * size >= pcm.length;
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.concat([header, Buffer.from([last ? 1 : 0])]));
    const sealed = Buffer.concat([cipher.update(pcm.subarray(n * size, (n + 1) * size)), cipher.final(), cipher.getAuthTag()]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(sealed.length);
    out.push(length, sealed);
  }
  return Buffer.concat(out);
}

/** `qrText` is what the code on the computer's screen says. */
export async function handOver(qrText: string): Promise<void> {
  const qr = parsePairingQr(qrText);
  const send = (method: string, path: string, token: string, body: string | Buffer) =>
    new Promise<HubReply>((resolve, reject) => {
      const req = request({ host: qr.host, port: qr.port, path, method, rejectUnauthorized: false, agent: false, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d: Buffer) => parts.push(d));
        res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(parts).toString('utf8') }));
      });
      req.on('error', reject);
      // As on the phone: only the certificate named in the code is accepted.
      req.on('socket', (s) => s.on('secureConnect', () => {
        const cert = (s as TLSSocket).getPeerCertificate().raw;
        if (createHash('sha256').update(cert).digest('hex') !== qr.certSha256) return req.destroy(new Error('wrong certificate'));
        req.end(body);
      }));
    });

  const audioKey = '5a'.repeat(32);
  const audio = recording(Buffer.from(audioKey, 'hex'));
  const sha = createHash('sha256').update(audio).digest('hex');
  const pins = JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/pins.json', import.meta.url), 'utf8')) as { pin: string; stored: string }[];
  const { raw, db, inTransaction, migrate } = openDb();
  await migrate();
  raw.exec(`
    INSERT INTO clinic_config (id, clinic_name, address, doctor_reg_no, hlc, updated_by) VALUES ('clinic1', 'Sample Clinic', '1 Test Road', 'REG-0', '1760000000001:0000:phone001', 'doc1');
    INSERT INTO staff_members (id, name, role, reg_no, pin_hash, hlc, updated_by) VALUES ('doc1', 'Dr Sample', 'admin_doctor', 'REG-0', '${pins.find((p) => p.pin === PIN)!.stored}', '1760000000002:0000:phone001', 'doc1');
    INSERT INTO patients (id, clinic_uid, full_name, dob_or_age, sex, hlc, updated_by) VALUES ('p1', 'SIM-AB12-0001', '${PATIENT}', '52', 'female', '1760000000003:0000:phone001', 'doc1');
    INSERT INTO recording_consents (id, patient_id, granted_by_name, consent_method, granted_at, staff_id, hlc, updated_by) VALUES ('c1', 'p1', 'Meera Sample', 'verbal_logged', '2027-01-01T05:00:00.000Z', 'doc1', '1760000000005:0000:phone001', 'doc1');
    INSERT INTO visits (id, patient_id, doctor_id, visit_date, hlc, updated_by) VALUES ('v1', 'p1', 'doc1', '2027-01-01T05:00:00.000Z', '1760000000006:0000:phone001', 'doc1');
    INSERT INTO voice_recordings (id, visit_id, patient_id, consent_id, duration_ms, audio_sha256, audio_size_bytes, hlc, updated_by) VALUES ('r1', 'v1', 'p1', 'c1', ${SECONDS * 1000}, '${sha}', ${audio.length}, '1760000000007:0000:phone001', 'doc1');
  `);
  const pairing = await buildPairRequest(db, { pairToken: qr.pairToken, deviceId: 'phone001', deviceName: 'Sample phone', audioKey });
  const hub = readReply<PairResponse>(await send('POST', '/pair', '', JSON.stringify(pairing)));
  await inTransaction(() => acceptPairing(db, hub));
  const first = await syncOnce(db, inTransaction, (r) => send('POST', '/sync/delta', hub.peerToken, JSON.stringify(r)));
  assert.deepEqual(first.rejected, []);
  assert.deepEqual(first.audioWanted, [sha]);
  const done = readReply<{ complete: boolean }>(await send('PUT', `/sync/audio/${sha}?offset=0`, hub.peerToken, audio));
  assert.equal(done.complete, true);
}
