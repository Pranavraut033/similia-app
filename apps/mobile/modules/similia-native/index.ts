import { requireNativeModule, type NativeModule } from 'expo-modules-core';

export interface RecorderEvent {
  id: string;
  state: 'recording' | 'stopped';
  ms: number;
  /** Loudness, 0 to 1. */
  level: number;
  /** Why it stopped: user, notification, interrupted or storage. Empty while running. */
  reason: string;
}

export interface PlayerEvent {
  id: string;
  state: 'playing' | 'paused' | 'ended' | 'failed';
  ms: number;
}

type Headers = Record<string, string>;
type Events = { onRecorder: (e: RecorderEvent) => void; onPlayer: (e: PlayerEvent) => void };

declare class SimiliaNativeSpec extends NativeModule<Events> {
  deviceName: string;
  /**
   * Encrypts straight into `path` (SIMA 2) from a foreground service, so it goes on with the screen off.
   * Resolves once sound is arriving; rejects with mic_unavailable, storage, interrupted or already_recording.
   */
  startRecording(id: string, path: string, keyHex: string, notificationTitle: string, stopLabel: string): Promise<void>;
  /** Resolves when the file is closed. Fine to call when nothing is running. */
  stopRecording(): Promise<void>;
  recorderStatus(): RecorderEvent | null;
  activeRecordingId(): string | null;
  /** Repairs a cut-off file if needed and measures it. Safe to repeat. Null when nothing was recorded. */
  finishRecording(path: string, keyHex: string): Promise<{ sha256: string; sizeBytes: number; durationMs: number } | null>;
  play(id: string, path: string, keyHex: string, fromMs: number): Promise<void>;
  stopPlaying(): void;
  /** Raw 16-bit samples at 16 kHz. Empty at the end. */
  readPcm(path: string, keyHex: string, fromMs: number, lengthMs: number): Promise<Uint8Array>;
  sha256File(path: string): Promise<string>;
  copyAndHash(sourceUri: string, destPath: string): Promise<string>;
  /** Asks where to save and copies the file there. False if the person cancelled. */
  saveFileAs(path: string, name: string): Promise<boolean>;
  /** Returns the size of the written file in bytes. */
  createBackup(outPath: string, passphrase: string, keysJson: string, dbPath: string, audioDir: string): Promise<number>;
  /** Decrypts and unpacks into stagingDir; rejects, leaving nothing, on a wrong passphrase or damaged file. */
  readBackup(sourceUri: string, passphrase: string, stagingDir: string): Promise<void>;
  /** PBKDF2-HMAC-SHA256, 32 bytes, as hex. */
  pbkdf2Sha256(secret: string, saltHex: string, iterations: number): Promise<string>;
  pinnedRequest(url: string, method: string, certSha256: string, headers: Headers, body?: string): Promise<{ status: number; body: string }>;
  putPiece(url: string, certSha256: string, headers: Headers, path: string, offset: number, length: number): Promise<{ status: number; body: string }>;
  getPiece(url: string, certSha256: string, headers: Headers, path: string, offset: number): Promise<{ status: number; body: string; received: number; total: number }>;
  findHub(instance: string, timeoutMs: number): Promise<{ host: string; port: number } | null>;
}

export default requireNativeModule<SimiliaNativeSpec>('SimiliaNative');
