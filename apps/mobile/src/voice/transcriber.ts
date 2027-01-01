import * as FileSystem from 'expo-file-system/legacy';
import { initWhisper, type WhisperContext } from 'whisper.rn/index'; // its package.json exports no main entry
import { CLINICAL_INITIAL_PROMPT, WHISPER_MODELS, whisperLanguage, type SpeechLanguageHint, type TranscriptSegment } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { getAudioMasterKeyHex } from '../db/client';

const MODELS_DIR = `${FileSystem.documentDirectory}models`;
// shortcut: a word on a window's edge can be cut, use overlapping windows once accuracy is measured.
const WINDOW_MS = 5 * 60_000;

let loaded: { id: ModelId; context: WhisperContext } | null = null;

export type ModelId = (typeof WHISPER_MODELS)[number]['id'];

/** The file was not one of the models Similia knows, or was damaged on the way. */
export class ModelDamaged extends Error {}

const modelPath = (id: ModelId) => `${MODELS_DIR}/${WHISPER_MODELS.find((m) => m.id === id)!.filename}`;

/** Only checked files ever get the model's name, so its size is enough to know it is whole. */
export async function getInstalledModelId(): Promise<ModelId | null> {
  for (const m of [...WHISPER_MODELS].reverse()) {
    const info = await FileSystem.getInfoAsync(modelPath(m.id));
    if (info.exists && info.size === m.sizeBytes) return m.id;
  }
  return null;
}

async function accept(part: string, sha256: string, only?: ModelId): Promise<ModelId> {
  const model = WHISPER_MODELS.find((m) => m.sha256 === sha256 && (!only || m.id === only));
  if (!model) throw new ModelDamaged();
  await FileSystem.moveAsync({ from: part, to: modelPath(model.id) });
  return model.id;
}

/** The only time the app uses the internet, and only when tapped. */
export async function downloadModel(id: ModelId, onProgress: (fraction: number) => void): Promise<ModelId> {
  const model = WHISPER_MODELS.find((m) => m.id === id)!;
  await FileSystem.makeDirectoryAsync(MODELS_DIR, { intermediates: true });
  const part = `${MODELS_DIR}/download.part`;
  try {
    const result = await FileSystem.createDownloadResumable(model.url, part, {}, (p) => onProgress(p.totalBytesWritten / model.sizeBytes)).downloadAsync();
    if (result?.status !== 200) throw new Error(`HTTP ${result?.status ?? 0}`);
    return await accept(part, await SimiliaNative.sha256File(part), id);
  } finally {
    await FileSystem.deleteAsync(part, { idempotent: true });
  }
}

/** For a phone that never goes online. Which model it is follows from its checksum. */
export async function loadModelFile(uri: string): Promise<ModelId> {
  await FileSystem.makeDirectoryAsync(MODELS_DIR, { intermediates: true });
  const part = `${MODELS_DIR}/picked.part`;
  try {
    return await accept(part, await SimiliaNative.copyAndHash(uri, part));
  } finally {
    await FileSystem.deleteAsync(part, { idempotent: true });
  }
}

/** Reads the encrypted file a window at a time: no readable sound is written to disk. */
export async function transcribe(
  path: string,
  hint: SpeechLanguageHint,
  modelId: ModelId,
  durationMs: number,
  onProgress: (fraction: number) => void,
): Promise<{ text: string; language: string; segments: TranscriptSegment[] }> {
  if (loaded?.id !== modelId) {
    await loaded?.context.release();
    loaded = null;
    loaded = { id: modelId, context: await initWhisper({ filePath: modelPath(modelId).replace('file://', '') }) };
  }
  const key = await getAudioMasterKeyHex();
  const segments: TranscriptSegment[] = [];
  let language = '';
  for (let from = 0; ; from += WINDOW_MS) {
    const pcm = await SimiliaNative.readPcm(path, key, from, WINDOW_MS);
    // Whisper refuses less than a tenth of a second.
    if (pcm.byteLength < 3200) break;
    const samples = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer;
    const result = await loaded.context.transcribeData(samples, {
      language: whisperLanguage(hint),
      translate: false, // the words as spoken, never in English
      prompt: CLINICAL_INITIAL_PROMPT,
      onProgress: (p) => onProgress(Math.min(1, (from + (WINDOW_MS * p) / 100) / Math.max(durationMs, 1))),
    }).promise;
    language ||= result.language ?? '';
    for (const s of result.segments) segments.push({ start_ms: from + s.t0 * 10, end_ms: from + s.t1 * 10, text: s.text.trim() });
  }
  return { text: segments.map((s) => s.text).filter(Boolean).join(' '), language, segments };
}
