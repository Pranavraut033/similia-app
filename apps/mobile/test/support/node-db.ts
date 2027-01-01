// Runs the real repository SQL on node:sqlite: the Expo modules it imports are swapped for Node ones.
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

/** Files and native calls of the current test, by path without file://. */
export const phone = {
  files: new Map<string, string>(),
  native: {} as Record<string, unknown>,
};
(globalThis as Record<string, unknown>).phone = phone;

const lock = 'let q = Promise.resolve(); export const withWriteLock = (w) => { const r = q.then(w, w); q = r.catch(() => {}); return r; };';
const stubs: Record<string, string> = {
  'expo-crypto': 'export const randomUUID = () => globalThis.crypto.randomUUID();',
  'expo-secure-store': 'const m = new Map(); export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 1; export const getItemAsync = async (k) => m.get(k) ?? null; export const setItemAsync = async (k, v) => void m.set(k, v); export const deleteItemAsync = async (k) => void m.delete(k);',
  'expo-file-system/legacy': `const f = globalThis.phone.files;
    export const documentDirectory = 'docs/'; export const cacheDirectory = 'cache/';
    export const getInfoAsync = async (p) => ({ exists: f.has(p), size: f.get(p)?.length ?? 0 });
    export const deleteAsync = async (p) => void f.delete(p);
    export const makeDirectoryAsync = async () => {};
    export const moveAsync = async ({ from, to }) => { if (!f.has(from)) throw new Error('no file ' + from); f.set(to, f.get(from)); f.delete(from); };`,
  '../../modules/similia-native': 'export default globalThis.phone.native;',
  './client': lock,
  '../db/client': `export { withWriteLock } from './client'; export const AUDIO_DIR = 'docs/audio'; export const RECORDING_DIR = 'docs/recording';
    export const getAudioMasterKeyHex = async () => '42'.repeat(32); export const writeAudioKey = async () => {};
    export const DB_PATH = 'docs/db';
    ${['beginRestore', 'finishRestore', 'undoRestore', 'closeClinicDb', 'openClinicDb', 'forgetDeviceId', 'readClinicKeys', 'writeClinicKeys'].map((n) => `export const ${n} = async () => { throw new Error('${n} not in tests'); };`).join(' ')}`,
};

registerHooks({
  resolve(specifier, context, next) {
    if (specifier in stubs && !context.parentURL?.includes('node_modules')) {
      // One lock for all of them, as in the app.
      return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier]!)}`, shortCircuit: true };
    }
    // The app's own files import each other without an ending, as Metro allows.
    if (specifier.startsWith('.') && context.parentURL?.includes('/apps/mobile/src/')) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});

export function openMemoryDb() {
  const raw = new DatabaseSync(':memory:');
  const db = {
    raw,
    execAsync: async (sql: string) => void raw.exec(sql),
    runAsync: async (sql: string, params: unknown[] = []) => raw.prepare(sql).run(...(params as never[])),
    getAllAsync: async (sql: string, params: unknown[] = []) => raw.prepare(sql).all(...(params as never[])),
    getFirstAsync: async (sql: string, params: unknown[] = []) => raw.prepare(sql).get(...(params as never[])) ?? null,
    async withTransactionAsync(work: () => Promise<void>) {
      raw.exec('BEGIN');
      try {
        await work();
        raw.exec('COMMIT');
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  };
  return db;
}

export const runner = (db: ReturnType<typeof openMemoryDb>) => ({
  exec: (sql: string) => db.execAsync(sql),
  version: async () => {
    const row = (await db.getFirstAsync('PRAGMA user_version')) as { user_version: number };
    return row.user_version;
  },
});
