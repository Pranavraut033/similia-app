# Sync contract

What the phone (`apps/mobile`) and the computer (`apps/desktop`) agree on: messages, merging, and the files both read. Protocol 2, schema 3.

The code wins over this page: [`sync.ts`](../packages/core/src/sync.ts) is the phone's half, [`merge.rs`](../apps/desktop/src-tauri/src/merge.rs) and [`sync_server.rs`](../apps/desktop/src-tauri/src/sync_server.rs) the computer's. Examples in [`packages/core/fixtures`](../packages/core/fixtures) are read by the tests:

| Fixture | Holds |
|---|---|
| `pairing.json` | the QR code; a new phone joining; a new computer taking over a phone's clinic |
| `sync.json` | two syncs of one phone, the second with a conflict |
| `errors.json` | HTTP status of each error code |
| `pins.json` | PIN hashes that must and must not verify |
| `recording-v2.sima` | 100 bytes of sound in three chunks, key `42` × 32 |
| `backup-phone.simb`, `backup-desktop.simb` | a backup by each app, passphrase `invented passphrase` |
| `rows-v1.sql`, `rows-v2.sql` | filled old databases for upgrade tests |

The phone's Kotlin code read `backup-desktop.simb` in a run by hand on a JVM; no committed test does that. `apps/mobile/test/native.test.ts` runs the phone's Kotlin recorder code against `recording-v2.sima`. `cargo test` needs `node` in the PATH.

## Roles of the two sides

- The computer is the hub. **Only it merges.** Phones and tablets meet only through it.
- It stamps every write with its own increasing receive number (`sync_rows.seq`, kept by triggers). Devices download by that number, so a slow clock hides nothing.
- `packages/core/src/synced-tables.json` lists the 14 synced tables in order, parents first, with their columns and who may read and write them. Both sides read this one file. A new synced column goes there and in a migration that also recreates that table's `sync_<table>_update` trigger.

## Connection

HTTPS on port 47821 with a self-signed certificate. The phone accepts only the certificate whose SHA-256 was in the QR code. Every request but `/pair` and `/health` carries `Authorization: Bearer <peerToken>`.

mDNS: service `_similia._tcp.local.`, instance `Similia-<first 16 hex digits of the certificate hash>`, TXT `cert=<the same 16>`. If the stored address does not answer, look the instance up, try its address, and store it once the full certificate matches. Offer typing an address as a fallback.

Any answer but 200 is `{"code", "message"}`. `code` picks the sentence in `UI_STRINGS[locale].syncErrors`; `message` is for logs. The phone adds `unreachable` and `wipe_first` itself.

## Pairing

`POST /pair`. A QR code works once, for two minutes, and only while it is the newest. A refused try does not use it up.

| Computer | Device | Result |
|---|---|---|
| has a clinic | new | device joins: gets clinic, role, audio key |
| new | has a clinic | computer takes over the device's clinic id, name and audio key; rows follow in the first sync. Only the admin's device (see below) |
| has a clinic | same clinic, and the same audio key or no recordings | pairs again |
| has a clinic | another clinic or audio key | `different_clinic`. Nothing is joined; restore one from the other's backup |
| new | new | `not_set_up` |
| waits for its first sync | new | `not_set_up` |

**A new computer takes a clinic only from the admin's device.** A doctor's device holds no admin PIN, so nobody could manage the computer. Pairing succeeds, then its first sync gets `not_set_up`; the computer stores nothing and forgets the pairing, so that device's next sync gets `revoked`. The computer's screen says to scan with the admin's device.

**Who may scan:** on the admin's device, or one that is not paired yet, only the admin. On any other device whoever is signed in, because the admin cannot sign in there; the code itself can only be shown by the admin.

**The computer decides the role** when it shows the code: the highest role of the people who will use that device. A receptionist device gets no audio key, and a device that holds visits refuses to become one (`wipe_first`).

On the device, in this order: `acceptPairing` in a transaction, store the audio key, store address and token. Staff arrive with the first sync, so a joining device syncs before it shows the login.

A device without recordings sends `audioKey: null` and takes the clinic's key.

## Sync

`POST /sync/delta`, one message each way (64 MiB at most). Use `syncOnce`; do not build messages by hand.

1. In one transaction, `buildPush` collects every row written since it was last sent. A row carries only its changed columns (`set`) and what they were (`was`), or the whole row with `was: null` if the hub never confirmed it.
2. The hub stores what it can in one transaction, then returns every row newer than `cursor`, **the sender's own included**, so all devices end with the same version.
3. In one transaction, `applyPull` marks sent rows as sent, stores what came, and moves the cursor.

Repeating a sync after any failure is safe. An edit made while a sync runs stays unsent and is not overwritten.

`rejected` rows did not land; the others did. They stay unsent and are tried again, with one exception: a `forbidden` change to a row the hub has is undone, and the hub's row comes back. `send_whole_row` repairs itself. Show `forbidden` and `invalid` to the user.

`epoch` changes when the computer is restored. The answer to a phone with the old one is `new_epoch`, and `syncOnce` then offers everything again, once.

### Merge rules

- Column by column. If only one side changed a column since they last agreed, that side wins, whatever the clocks say.
- If both changed it to different values, the later clock shows. For columns in `keepBoth` the other value goes to `edit_conflicts`. Its id is a hash of the edit, so sending twice records it once.
- Empty text, null and a missing column are the same.
- `appendOnly` rows never change after the first write.
- A withdrawn consent and a purged recording never come back, whatever the clocks say.
- A clock ahead of the hub's is cut to the hub's.
- A staff change that would leave no admin who can sign in is refused as `forbidden`: removing, deactivating or demoting the last one.
- An empty `pin_hash` from a device is ignored: devices hold other people's as empty (see below).

To resolve a conflict: write the chosen value to the row if it differs, and set `resolved_at`. Both are ordinary edits and sync.

### What each device gets

| | Admin | Doctor | Front desk |
|---|---|---|---|
| Clinic, staff, patients, appointments, fees, reminders | yes | yes | yes, without clinical columns and visit links |
| Consents, visits, recordings, prescriptions, conflicts, audio | yes | yes | no |
| Audit log | yes | sends only | sends only |
| May change clinic and staff, add waivers | yes | no | no |

A device gets the PIN hashes of people up to its own role; for others `pin_hash` is empty and they cannot sign in there. **Never let an empty hash count as "no PIN".** The hub checks the device, not the person: each app must still check who is signed in on every read and write.

## Audio

On the hub every recording is `audio/<sha256 of the encrypted file>.sima`; the phone must name them the same way. `audio_path` is local and never synced.

- `audioWanted` in the sync answer lists what the hub lacks.
- `PUT /sync/audio/<sha>?offset=<n>` with up to 4 MiB. Answer: `{"received", "complete"}`. A piece that does not start at `received` is ignored, so an empty one asks where to go on. The hub checks the hash at the end; 422 means start again.
- `GET /sync/audio/<sha>?offset=<n>` returns up to 4 MiB; header `x-audio-size` has the full size. The device checks the hash before it keeps the file.

A row must exist, and not be purged, before its audio moves. Purging a row puts its file in `audio_trash`; each app deletes the file, then that line. Do this after each sync and at start.

## Rules for devices

| Case | Rule |
|---|---|
| Wrong clock | `clockOffsetMs` over five minutes: warn, still sync |
| Lost or sold device | revoke it on the computer. It gets `revoked` from then on; what it holds stays on it, behind its lock |
| Restored phone | delete the stored device id and hub address, so it gets a new id and pairs again |
| Restored computer | delete `hub_epoch` from `schema_meta` and empty `sync_peers`; every device pairs again |
| Two devices of one doctor | each pairs by itself. Show when each last synced |
| Consent withdrawn | recordings under it are purged on every device at its next sync. **Older backups still hold them; the screen says so** |

## Files

**PIN:** `pbkdf2-sha256$200000$<salt hex>$<hash hex>`, 16-byte salt, 32-byte hash. Use `hashPin`/`verifyPin` (core) or `hash_pin`/`verify_pin` (`crypto.rs`). Both still read the first builds' `sha256$…`; Argon2 hashes from the first desktop builds verify only there. When `pinNeedsRehash` is true, store a new hash after the next correct PIN, **but only on the computer or an admin's device**: others may not change staff.

**Chunks**, used by both files below: `[length u32 | AES-256-GCM ciphertext and tag]`, big-endian. Nonce = 8-byte prefix from the header + chunk number (u32). Additional data = header + one byte, 1 for the last chunk and 0 for others. Every chunk but the last has the same size.

**Recording, SIMA version 2:** header `SIMA`, `02`, prefix (13 bytes), then chunks of raw 16-bit little-endian mono sound at 16 kHz. 64 KiB per chunk is about two seconds. After a crash: cut a half-written last chunk, append an empty one marked last. Version 1 (`SIMA`, `01`, nonce 12, one sealed WAV) stays readable.

**Backup, SIMB version 2:** header `SIMB`, `02`, PBKDF2 rounds u32, salt 16, prefix 8 (33 bytes), then 1 MiB chunks of a zip with `keys.json` (`{"dbKey","audioKey"}`), `similia.db` and `audio/…`. Key: PBKDF2-HMAC-SHA256 of the passphrase, 600,000 rounds, at least 10 characters. Entries must be deflated, since the phone reads the zip as a stream. The desktop's reader renames audio to its hash. The first desktop builds wrote version 1 (Argon2id); `decrypt_simb_backup` still opens it, and the database inside uses the passphrase as its key.

## Known limits

- If an answer is lost and the same field is edited again before the next sync, the hub may record a conflict that is none. Nothing is lost.
- One sync is one message, estimated at 20,000 visits. Beyond that it needs parts.
- If two patients have the same number, for example after restoring an older backup of the computer, the one that arrives later becomes `<number>-2`. A paper with the old number then points at the other patient, so search by name too.
- A phone and a computer with different schema versions do not sync (`update_needed`).

## In each app

Writes need nothing special for sync: set `hlc` and `updated_by` and the triggers do the rest. A new PIN hash, when `pinNeedsRehash` is true, is stored only on the computer or an admin's device.

After a restore each app puts the backup's database key and audio key in their places (the computer: key store and `schema_meta.audio_key`), then follows the restored-phone or restored-computer rule above. Otherwise recordings will not open and pairing says `different_clinic`.

Strings missing in core are in one file per app: `apps/mobile/src/text.ts` and `apps/desktop/src/strings.ts`.

## Dependencies installed for the alpha

| Package | For |
|---|---|
| `@react-native-community/datetimepicker` | dates and times of appointments and follow-ups |
| `expo-haptics` | the short buzz when a moment is marked |
| `react-native-gesture-handler`, `react-native-reanimated`, `react-native-worklets` | motion and gestures |
| `lucide-react-native`, `react-native-svg` / `lucide-react` | the same icons on both |
| `@expo-google-fonts/instrument-sans` / `@fontsource-variable/instrument-sans` | the typeface, bundled |
| `@tauri-apps/plugin-dialog` | save and open dialogs |
| `ring`, `zip` (Rust) | PIN and backup keys; the backup's zip |
| OpenSSL inside `rusqlite` (Rust, Windows only) | SQLCipher's encryption, which Apple supplies on a Mac. Building on Windows needs Perl and the Visual Studio C++ tools |
| `tower` (Rust, tests) | calling the router without a network |
| `typescript`, `@types/node` (core) | type-checking core and its tests |

Already there, so not added: file picker (`File.pickFileAsync` in `expo-file-system`), microphone permission (`PermissionsAndroid`), notifications, camera. The recording service and playback belong in the local Kotlin module. React Native is 0.88.2 and React 19.3.0 because Expo 58 and Reanimated support those, not React Native 0.89.
