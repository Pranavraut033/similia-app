import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WHISPER_MODELS, canAccess, parsePairingQr } from '@similia/core';

describe('mobile security contracts', () => {
  it('ships both offline Whisper model tiers with valid GGML filenames', () => {
    assert.equal(WHISPER_MODELS.length, 2);
    assert.ok(WHISPER_MODELS.every((m) => m.filename.endsWith('.bin')));
  });

  it('enforces receptionist restrictions on mobile screens', () => {
    assert.equal(canAccess('receptionist', 'voice_recordings'), false);
    assert.equal(canAccess('receptionist', 'prescriptions'), false);
    assert.equal(canAccess('receptionist', 'books'), false);
    assert.equal(canAccess('receptionist', 'appointments'), true);
    assert.equal(canAccess('receptionist', 'fees'), true);
  });

  it('rejects malformed or expired QR pairing payloads before TLS call', () => {
    assert.throws(() => parsePairingQr('not-json'));
    assert.throws(() =>
      parsePairingQr(
        JSON.stringify({
          v: 2,
          host: '192.168.1.10',
          port: 47821,
          certSha256: 'f'.repeat(64),
          pairToken: 'x'.repeat(32),
          clinicId: 'c1',
          clinicName: 'Test',
          expiresAt: 1,
        }),
        99999,
      ),
    );
  });
});
