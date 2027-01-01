# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Similia: offline, encrypted patient tracking for multi-staff homoeopathy clinics. Requirements and current gaps: [docs/v2-spec.md](docs/v2-spec.md) (§9 lists what does not work yet; read it before trusting a screen). `docs/private/` holds internal notes and is not in the public copy. The public copy is a second repository; `docs/private/publish.sh` updates it.

## Commands

npm workspaces; Node 24 (tests use `node --experimental-strip-types`, `books-pipeline` uses `node:sqlite`).

```bash
npm run test:core          # also test:books, test:web, test:mobile
npm run typecheck:mobile
npm run typecheck:core
```

One test:

```bash
node --experimental-strip-types --test --test-name-pattern="receptionist" packages/core/test/core.test.ts
```

```bash
npm run build:books        # writes packages/books-pipeline/dist/books.db
npm run build:web          # astro check + build
npm run build:desktop      # tsc + vite only, not the Tauri app
cd apps/desktop/src-tauri && cargo +1.95.0 test   # needs rustc >= 1.92
cd apps/mobile/android && ./gradlew assembleDebug --no-daemon
cd apps/mobile/android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon   # test APK
gh workflow run build-windows.yml --repo Pranavraut033/similia-app   # Windows installer and its checks, on the public copy
npm run android --workspace=apps/mobile           # dev client on a device
npm run dev --workspace=apps/web
```

There is no linter. `apps/web` has `npm run format` (Prettier).

`.npmrc` sets `ignore-scripts=true` and `min-release-age=7`: package install scripts do not run, and releases younger than 7 days are refused.

## Architecture

- `packages/core` is the contract: `schema.sql`, RBAC and fee math (`validation.ts`), HLC clock (`hlc.ts`), the phone's half of sync (`sync.ts`), PIN hashing (`pin.ts`), prescription PDF HTML, EN/HI strings. Apps import it as `@similia/core`.
- **Schema:** `schema.sql` is the v1 baseline and `src/migrations/NNN.sql` the upgrades (version in `PRAGMA user_version`). After editing any `.sql`, run `node packages/core/scripts/gen-sql.mjs` (a test fails otherwise). A new migration is also listed in `gen-sql.mjs`, `migrations.ts` (`SCHEMA_VERSION`) and desktop `db.rs` (`MIGRATIONS`). Never edit the baseline for a change an existing database needs.
- **Only the desktop merges**, in `merge.rs`; a phone sends its changes and stores the result. Both read tables, columns and access from `packages/core/src/synced-tables.json`: change them there, then run `gen-sql.mjs`. Protocol: [docs/sync-contract.md](docs/sync-contract.md).
- `apps/mobile`: React Native / Expo dev client (not Expo Go). Data access is in `src/db/repository.ts`; every write goes through `withWriteLock` (`db/client.ts`) and writes must not call other queued writes. Nearly all reads and writes check the person's role there (`requireRole`; a few, such as `getPatientFeeBalance`, do not); the desktop checks it on every command (`app.rs`) and the hub on every synced row (`merge.rs`). Audio capture, AES-GCM and certificate-pinned requests are a local Kotlin module, `modules/similia-native` (Android only).
- `apps/desktop`: Tauri. The Rust side owns the database, its key in the OS keychain and the LAN sync hub (TLS, QR pairing, mDNS); React only calls commands. To run it with invented patients, set `SIMILIA_TEST_DIR` to a folder: records and key then stay there. **Debug builds only; a release build ignores it and uses the real keychain.**
- Sync: phone pairs by scanning the desktop's QR code, pins its certificate, then sends its changed rows and receives every row changed since its last receive number, then moves recordings. Tried between the app on two emulators and the desktop app on a Mac, never with a real phone; on Windows only with a stand-in phone on the same GitHub machine. Finding the computer again by mDNS is untried.
- `books.db` is built by the pipeline and is gitignored. **It is not copied automatically**: put it at `apps/mobile/assets/books.db` and `apps/desktop/src-tauri/resources/books.db`. Sources are fetched from the upstream `main` branch (cached in `cache/`), not a pinned commit, and checksums are recorded rather than verified. The build also rewrites `sources.manifest.json` and `apps/web/src/data/books-excerpt.json`.

## Backup

Phone (`BackupCodec.kt`) and desktop (`backup.rs`) write the same file, SIMB version 2 (chunked AES-GCM, PBKDF2), and each can read the other's; change both together. The version 1 code in `crypto.rs` is from the first builds. `BackupCodec.kt` has no Android imports so it can be compiled and tested on a JVM.

## Rules

- Never write remedy or repertory information by hand: book text comes only from the pipeline's sources. Do not add GPL sources (`repertorium-publicum-2008` is excluded on purpose).
- Money is integer paise; `fee_ledger` is append-only.
- `apps/web` makes no external requests and has no trackers. Unknown facts stay as visible `[NEEDS: ...]` markers.
