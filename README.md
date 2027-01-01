# Similia

Patient tracking for multi-staff homoeopathy clinics: an Android app and a Windows/macOS desktop companion, built to work offline with encrypted data.

> **Test version. Do not use it with real patient data yet.** It has run on Android emulators, a Mac and a GitHub Windows machine with invented patients, never on a real phone, tablet or Windows PC.

## Status

Checked on 1 January 2027 with the phone app on two emulators (phone and tablet size) and the desktop app on a Mac.

| Area | Today |
|---|---|
| Patients, appointments, cases, prescriptions, follow-ups, fees | work on phone, tablet and computer; nothing printed on paper yet |
| Staff accounts | admin, doctor and front desk, each with a PIN; the front desk sees no clinical data |
| Voice recording | works, encrypted, and survives the screen turning off or the app being killed; only silence was recorded |
| Transcription | built for Hindi, English, Gujarati and Marathi; **never run on real speech** |
| Phone–computer sync | works both ways over local Wi-Fi, recordings included |
| Backup and restore | encrypted with your passphrase, includes recordings; phone and computer open each other's files |
| Books | materia medica and Organon can be read; **Kent's repertory is too damaged to search by symptom** |
| Windows | installer built and checked on a GitHub Windows machine; never on a real PC ([what was checked](apps/desktop/windows/README.md#what-has-been-checked)) |

To try it, follow the [trial guide](docs/trial-guide.md). Every known gap: [docs/v2-spec.md §9](docs/v2-spec.md).

## Backup

In **Clinic → Backup**, type a passphrase (10 characters or more) twice and choose where to save the file, such as Google Drive. On a new phone, use **Restore from a backup** on the first screen. A forgotten passphrase cannot be recovered.

## Layout

| Path | Contents |
|---|---|
| `packages/core` | database schema, roles, fee math, the phone's half of sync, prescription PDF, English/Hindi strings |
| `packages/books-pipeline` | builds the read-only, searchable `books.db` |
| `apps/mobile` | React Native (Expo dev client) app; Kotlin module for recording, encryption and pinned TLS |
| `apps/desktop` | Tauri 2 app (Rust, React) with the local Wi-Fi sync server, which does the merging |
| `apps/web` | Astro promotional site in English and Hindi, with no trackers or external requests |

## Requirements

- Node 24
- Rust 1.92 or newer, for the desktop app (tested with 1.95.0)
- Android SDK and a device or emulator, for the mobile app

## Setup

```bash
npm install
```

`.npmrc` turns off package install scripts and refuses releases younger than 7 days.

Build the book database, then copy it into both apps (the build does not do this):

```bash
npm run build:books
```

```bash
mkdir -p apps/mobile/assets apps/desktop/src-tauri/resources
```

```bash
cp packages/books-pipeline/dist/books.db apps/mobile/assets/books.db
```

```bash
cp packages/books-pipeline/dist/books.db apps/desktop/src-tauri/resources/books.db
```

The mobile app downloads its speech model once, from Hugging Face, in **Clinic → Speech model**: about 190 MB (default) or 574 MB. That step needs internet.

## Run

Mobile app on a connected Android device:

```bash
npm run android --workspace=apps/mobile
```

Desktop app in development:

```bash
npm run tauri --workspace=apps/desktop -- dev
```

Website:

```bash
npm run dev --workspace=apps/web
```

## Test and build

```bash
npm run test:core
```

The same form works for `test:books`, `test:web` and `test:mobile`.

```bash
npm run typecheck:mobile
```

```bash
npm run build:web
```

```bash
npm run build:desktop
```

`build:desktop` type-checks and builds only the desktop web front end. Rust tests:

```bash
cd apps/desktop/src-tauri && cargo +1.95.0 test
```

Android debug APK:

```bash
cd apps/mobile/android && ./gradlew assembleDebug --no-daemon
```

`npm run typecheck:core` type-checks the shared package.

Android release APK, for 64-bit ARM devices, written to `apps/mobile/android/app/build/outputs/apk/release/`:

```bash
cd apps/mobile/android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon
```

It is signed with the shared debug key, so it is for testing only. It blocks screenshots; build with `EXPO_PUBLIC_ALLOW_SCREENSHOTS=1` to allow them.

On an emulator: start it without `-allow-host-audio`, or recordings pick up the computer's microphone. After changing the display size or density, restart the app before judging a layout; until then some labels sit in the wrong place.

Mac app, written to `apps/desktop/src-tauri/target/release/bundle/macos/`:

```bash
RUSTUP_TOOLCHAIN=1.95.0 npm run tauri --workspace=apps/desktop -- build
```

The Windows installer has to be built on Windows, or on GitHub by hand-started workflow: [apps/desktop/windows/README.md](apps/desktop/windows/README.md).

`npm install` from a clean clone was not re-run while writing this page.

## Books

| Book | Year |
|---|---|
| William Boericke, *Pocket Manual of Homoeopathic Materia Medica* | 1906 |
| James Tyler Kent, *Repertory of the Homoeopathic Materia Medica* | 1897 |
| E. B. Nash, *Leaders in Homoeopathic Therapeutics* | 1899 |
| Samuel Hahnemann, *Organon of Medicine*, 6th ed. (Boericke translation) | 1922 |

The text comes from [a third-party compilation](https://github.com/drsamonline/homoeopathic-materia-medica-repertory-json) that states CC0; this has not been independently verified, and the text has not been checked against scans. The repertory has serious OCR errors. Its GPL folder is excluded. Sources and checksums: `packages/books-pipeline/sources.manifest.json`.

## Still missing before release

- Download links and checksums for Android, Windows and macOS: `[NEEDS: …]` markers on the website.
- Support email, legal operator name and the DPDP Act 2023 contact details on the privacy pages.
- A permanent Android signing key. Changing to it means removing the test app, which erases its records.
- A trial on a real phone, tablet and Windows PC, with real speech.

## Documents

- [docs/v2-spec.md](docs/v2-spec.md): requirements, forms, gaps and open assumptions
- [docs/trial-guide.md](docs/trial-guide.md): how to install and try it
- [docs/sync-contract.md](docs/sync-contract.md): how phone and computer exchange records, and the file formats
- [CLAUDE.md](CLAUDE.md): architecture notes for working on the code

## Licence

[PolyForm Shield 1.0.0](LICENSE.md): you may read, use, change and share the code for anything except a product that competes with Similia. This is source-available, not open source. Keep the line in [NOTICE](NOTICE) with every copy.

The book texts are not covered by it. They come from a compilation that states CC0 1.0, which has not been verified; its files are listed in [sources.manifest.json](packages/books-pipeline/sources.manifest.json).
