# Similia (v2) specification

The second version of an earlier product, which is a starting point only; where they differ, this document wins. **IDs marked R are asked for. Anything listed in §10 was assumed while writing and is not confirmed.**

## 1. Product

An app for a homoeopathy clinic with several staff, working on the clinic's own devices with no server and no internet for daily work. **Android first**, iOS later, in React Native. A desktop companion for **Windows and Mac** syncs both ways over local Wi-Fi.

Out of scope here: the promotional website (`apps/web`).

**First user:** one doctor in their own practice, with all data kept on their own devices, apart from the encrypted Google Drive backup (R-BR-2). Legal and compliance work (DPDP Act, record retention) **has not been done**, and is needed before the app is used more widely. Recording consent (R-PR-3), app lock and encryption stay in.

## 2. Roles

| May | Admin doctor | Doctor | Receptionist |
|---|---|---|---|
| Patient details, appointments, fee entries | yes | yes | yes |
| Case, visits, recordings, prescriptions, books | yes | yes | no |
| Staff accounts, pairing, backup, restore, audit log, fee waivers | yes | no | no |

- R-PL-1 Android first, in React Native; iOS later.
  - Accept: ships on Android; nothing outside the native module blocks an iOS build.
- R-PL-2 One app for phone and tablet (asked for; Android tablet assumed).
  - Accept: the layout follows the window's width, not the device type. Wide: patient list beside the open case, books beside the case, a side rail for tabs. Narrow: one column with bottom tabs. Rotation, split screen and a keyboard work; turning the device mid-case loses no text and stops no recording.
- R-USR-1 A clinic has several staff, each with their own account.
  - Accept: the admin can add, edit, deactivate and reset the PIN of staff; every record shows who last changed it; permissions are enforced where data is read and written, on phone and desktop, not only by hiding buttons.
- R-USR-2 One clinic, one identity. The first device sets the clinic up; every other one joins it by pairing and takes its clinic details and staff.
  - Accept: the desktop has the same PIN login and roles as the phone; two devices that already hold different clinics are refused with an explanation, never joined silently.
- R-USR-3 A forgotten admin PIN is recovered by restoring a backup with its passphrase. Accept: setup says so before the PIN is chosen.

## 3. Requirements

### Voice
| ID | Requirement | Accept when |
|---|---|---|
| R-VO-1 | Record in Hindi, English, Gujarati, Marathi | microphone permission is asked at the first recording, and a refusal explains what to do; recording goes on with the screen off or another app open, with a visible notification; the app still locks, and the lock screen shows that it is recording and can stop it |
| R-VO-2 | Audio is saved | encrypted on disk, linked to patient and visit, listed, replayable and deletable later |
| R-VO-3 | Transcribed in the language spoken, not translated | each language passes a measured test set (target to be set, see §10); output is in that language's script |
| R-VO-4 | Doctor edits transcripts | raw text is kept; edits are saved and can be reopened any time |
| R-VO-5 | Mixed speech, e.g. Hindi with English medical terms | tested with its own recordings; English terms are not translated or dropped |
| R-VO-6 | Recording and transcription fully offline | works on a phone that has never been online (see model delivery, §10); the model's checksum is verified, and it can be loaded from a file |
| R-VO-7 | Nothing recorded is lost or left readable | sound is encrypted while recording; after a crash the recording is recovered at the next start; no readable audio stays on disk |
| R-VO-8 | Long recordings | one hour records, plays and moves to the computer without being held in memory whole |
| R-VO-9 | Interruptions | a phone call, full storage or a lost microphone saves what exists and says so; the screen shows the real state of the recorder |
| R-VO-10 | A recording joins the open visit | several recordings of one consultation are in one visit |
| R-VO-11 | The app is fully usable without a transcript | the recording is saved whether or not transcription works; no accuracy claim before R-VO-3 is measured |

A recording must never appear under, or be changed from, another patient.

### Case taking
- R-CS-1 Symptoms, R-CS-2 medical history, R-CS-3 family history, per patient.
  - Accept: each can be entered, edited and read back; history is per patient, symptoms are per visit and stay dated; switching patient clears every unsaved field.

- R-CS-4 Nothing typed is lost. Accept: a draft per patient is saved while typing and is there after a lock, a crash or a change of patient.
- R-CS-5 The case is one running page, not a form: lines in the patient's words, details added when wanted, and a mark on a moment of the recording. The layout source is `design/figma-plugin/code.js`; **the owner has not approved the redraw yet**.
- R-CS-6 The right patient. Accept: saving a new patient with the same name, and no different phone number, asks whether it is the same person; a wrong patient or visit is archived and can be brought back, not deleted. Merging duplicates is later.

### Appointments
- R-AP-1 Book, R-AP-2 reschedule, R-AP-3 cancel, R-AP-4 track status.
  - Accept: pick any date and time; statuses `scheduled → arrived → in consultation → completed`, plus `cancelled` and `no show`; a reschedule keeps the old time in history; "Today" shows only today, in local time.

### Prescriptions
- R-RX-1 Remedy, potency and dose for each visit.
  - Accept: any number of remedies; **no default remedy**: nothing is saved without an explicit choice; past prescriptions can be opened and reprinted; a change creates an amendment, not an overwrite.
- R-RX-2 Printable and shareable PDF.
  - Accept: A5 PDF with clinic name, address, phone, doctor and registration number, patient, date, every item; print and share both work offline.

### Follow-ups
- R-FU-1 Progress notes, R-FU-2 visit timeline, R-FU-3 reminders.
  - Accept: notes can be written per visit; the timeline shows every visit with complaints, notes and prescription; the doctor picks the follow-up date; a notification fires on that day, and overdue follow-ups are listed even if notifications are off.

### Fees
- R-FE-1 Payments received, R-FE-2 payments pending.
  - Accept: charges, payments, waivers and refunds can all be entered (without charges "pending" means nothing); per patient balance and clinic-wide pending list; entries are never edited, only reversed; money is stored in whole paise.

### Books and search
- R-BK-1 Find the books commonly used in Maharashtra homoeopathy colleges and include their real text. No remedy information written by us.
  - Accept: each title has a recorded syllabus source, edition and licence (§5); text is checked against a scan; readable as chapters, not only as search snippets.
- R-BK-2 Find remedies by symptom.
  - Accept: repertory rubrics show their remedies with grades; several symptoms can be combined and remedies ranked; every result names its book.
- R-BK-4 Search by meaning (idea seen in another product; assumed, after the safety and book-text fixes).
  - The doctor types everyday words in English, Hindi, Marathi or Gujarati ("scared of the dark") and gets the repertory's own rubrics ("Mind; fear, dark"). All on the device.
  - A switch between meaning and exact-word search; exact search stays the way to browse and check.
  - Each result shows its book, chapter path and remedies with grades. The doctor chooses which rubrics enter the case; nothing is chosen or prescribed automatically.
  - Accept: a fixed set of test phrases per language, written with the doctor, finds the expected rubric in the first ten results (target to be set). No accuracy claim without that test.
- R-BK-5 Repertorisation grid (seen in another product; assumed).
  - Picked rubrics form a list; a table shows each remedy's grade per rubric and how many of the picked rubrics it covers. The doctor ticks rubrics in or out and sees the coverage change.
  - Each rubric row in results shows its book and remedy count, opens to remedies with grades marked, and has one button to add it to the open patient's case.
  - Search history, so a rubric found once can be found again.
- R-BK-3 Add a remedy from results directly to a prescription.
  - Accept: the doctor sees which patient it will go to, then confirms potency and dose.

### Privacy
- R-PR-1 App lock. Accept: per-staff PIN or biometric that can only open that person's account; locks after idle time and on leaving; wrong-PIN delay. Desktop too. The delay survives a restart.
- R-PR-2 Encrypted data. Accept: database, audio and backups encrypted; keys in the OS keystore and survive restarts.
- R-PR-3 Consent before recording. Accept: who agreed (patient or guardian), how, when and which staff took it; recording is impossible without it; withdrawing it deletes the recordings on every device at its next sync, and the screen says that older backups still hold them.

### Backup and restore
- R-BR-1 Losing a phone does not lose patient records.
  - Accept: a backup made on phone A restores on a **new** phone with only the file and a passphrase, including audio; restore is tested end to end; the app says when the last backup was and warns when it is old.

- R-BR-2 Encrypted backup to Google Drive.
  - Accept: the backup (database, its key and audio) is encrypted on the device with the passphrase before it leaves; neither the passphrase nor any readable patient data reaches Google; a new phone restores from the Drive file; a failed or interrupted upload is shown and never replaces the last good backup; daily work still needs no internet. A forgotten passphrase means the backup cannot be opened, and the app says so when it is set.

- R-BR-3 One backup format. Accept: phone and desktop each restore a backup made by the other, with audio.
- R-BR-4 Updates keep the records. Accept: every schema change is tested on a filled older database; the app offers a backup before it upgrades one.

### Desktop companion
- R-DT-1 Windows and Mac app. R-DT-2 Two-way sync over local Wi-Fi. R-DT-3 Paired by scanning a QR code.
  - Accept: a change on either side reaches the other, including staff and clinic settings; works without internet; two devices creating patients offline never collide; conflicting edits keep both values and show them; a revoked device gets nothing; the hub decides a device's role, not the device.
- R-DT-4 What the desktop is for. Accept: login, today, patients, one case page (read and edit), prescriptions with print, fees, follow-ups, books, devices, conflicts, backup and restore, staff and clinic. It replays recordings and does not record.
- R-DT-5 How sync behaves. The rules and messages are in [sync-contract.md](sync-contract.md).
  - Accept: all synced tables travel both ways, parents first; downloads go by the hub's own receive number, so a slow clock hides nothing; repeating a sync is always safe; edits of different fields both land; two edits of one field keep both values, with a screen to choose.
- R-DT-6 A front-desk device never receives clinical data. A shared device holds what its highest role needs, and reads are checked per person.
- R-DT-7 Recordings travel too: resumable, checked, playable on every doctor's device.
- R-DT-8 Finding the computer again. Accept: after a router change the phone finds it by itself, checked by its certificate, or by an address typed in; a firewall or guest Wi-Fi is explained in plain words.
- R-DT-9 Things going wrong. Accept: a wrong clock warns and does not block; a revoked device gets nothing; a restored phone gets a new device ID and pairs again; restoring the computer loses no newer edits held on phones.
- R-DT-10 Phone and tablet are two devices for one doctor. Accept: each pairs separately; the app shows when each last synced and warns before editing a case that may be out of date; revoking one leaves the other working.

### Installing
- R-IN-1 Android. Accept: a release build signed with a permanent key that the owner makes and keeps outside git. Until then builds are marked test-only, since changing the key means uninstalling, which erases the records.
- R-IN-2 Windows (the first user has Windows). Accept: an installer that works offline, keeps the database key in Windows Credential Manager across restarts, and pairs with a phone on a real Windows 10 or 11 PC; the guide covers the SmartScreen and firewall prompts.
- R-IN-3 Mac. Accept: a bundled, ad-hoc signed `.app` with an icon that opens by the documented steps.

## 4. Forms

**This section lists data, not screens.** How a case is entered is R-CS-5.

"Req" = required. Fields beyond those named in §3 are assumed.

| Form | Fields (Req marked *) | Who |
|---|---|---|
| First-run setup | clinic and admin doctor details as below, PIN entered twice | admin |
| Clinic | name*, address, phone, registration number*, currency (INR), language, lock-after minutes | admin |
| Staff | name*, role*, registration number (doctors*), PIN* | admin |
| Patient | full name*, phone, date of birth or age*, sex* (female, male, other), address (street, area, 6-digit PIN code), blood group, occupation, emergency contact (name, phone, relation) | all |
| History | allergies, medical history, family history, past treatment | doctors |
| Case / visit | visit type (initial case, follow-up), chief complaints*, female complaint (female patients), during acute illness, mind, symptom notes (particulars, modalities, desires and aversions), physical generals (below), examination (below), diagnosis, progress notes, other treatment, next follow-up date, custom fields | doctors |
| Consent | patient, given by* (self or guardian name and relation), method* (verbal, signature), date and time (automatic) | doctors |
| Recording | language (hi, en, gu, mr, mixed), transcript (raw, edited) | doctors |
| Appointment | patient*, date*, time*, duration, reason, notes, status* | all |
| Prescription item | remedy* (from books or typed), potency*, dose*, frequency*, days, instructions | doctors |
| Fee entry | patient*, type* (charge, payment, waiver, refund), amount*, mode (cash, UPI, card, other), note | all; waivers admin |

**Physical generals**, one field each: hunger, appetite, craving, aversion, thirst, stool, urine, habit, sleep, dream, thermal.

**Examination**, one field each: BP, pulse, height, weight, pallor, sclera, eyes, nose, mouth, tongue, skin, lymph nodes, joints, chest, CVS, CNS, per abdomen.

**Custom fields:** the doctor can add a titled field to complaints, generals or examination. Titles are unique within a visit, so none overwrites another. All these fields are optional.

`VisitSymptoms` in `packages/core` covers the case fields, plus the lines and rubrics of the running case page.

Every form has empty, saving and error states, and never loses typed text.

## 5. Books

Four books are already bundled in `books.db`, built by `packages/books-pipeline`. Counts are from the build; sources and checksums are in `sources.manifest.json`.

| Book | Contents in the app |
|---|---|
| Boericke, *Pocket Manual of Materia Medica* (1906) | 3,385 sections, 378 remedies |
| Kent, *Repertory* (1897) | 59,114 rubrics |
| Nash, *Leaders in Homoeopathic Therapeutics* (1899) | 205 sections |
| Hahnemann, *Organon of Medicine*, 6th ed. (Boericke translation, 1922) | 291 aphorisms |

### Checked against the BHMS syllabus

R-BK-1 is **not met yet**: the syllabus source is below, but the editions and licences are not settled.

The National Commission for Homoeopathy sets the BHMS curriculum (batches from 2022-23), with reference lists per subject and year: [first](https://nch.org.in/first-bhms), [second](https://nch.org.in/second-bhms), [third](https://nch.org.in/Third-bhms), [fourth](https://nch.org.in/fourth-bhms) year pages. That Maharashtra's university (MUHS) adds nothing of its own is not confirmed.

| Bundled | On the lists? |
|---|---|
| Organon, 6th ed. | yes (Boericke and Dudgeon translations) |
| Kent, Repertory | yes, but the **sixth American edition**; the app has 1897 |
| Boericke | yes, but the **New Manual with Repertory** (based on the 9th ed.); the app has the 1906 Pocket Manual |
| Nash, *Leaders* | yes |

Listed and not in the app:

| Subject | Titles |
|---|---|
| Materia medica | H.C. Allen *Keynotes*; Kent *Lectures on Materia Medica*; Farrington *Clinical* and *Comparative Materia Medica*; Boericke and Dewey *Twelve Tissue Remedies*; Burt *Physiological*; Clarke *Dictionary*; Tyler *Drug Pictures*; Lilienthal *Therapeutics*; Dewey *Practical Therapeutics*; Choudhuri; Phatak; Patil; Julian; Leeser; Boericke *Compend* |
| Organon and philosophy | Kent *Lectures on Philosophy*; Roberts; Close; J.H. Allen *Chronic Miasms*; Hughes; Hahnemann *Chronic Diseases*; Sarkar; A.K. Das; Schmidt; Goel; Banerjee; Dhawale |
| Repertory | Bidwell; T.F. Allen on Boenninghausen; Boger *Boenninghausen's Characteristics* and *Synoptic Key*; Knerr; Gentry; Bell; W.A. Allen; Minton; Tiwari; Kishore; Patel; Munir Ahmed |

Good first candidates, as older works likely in the public domain: Allen's *Keynotes*, Kent's two *Lectures*, Farrington, Close, Boger and Bidwell. **Authors' death dates, the edition's own copyright and a usable licensed text are not yet verified for any of them.** Modern authors (for example Dhawale, Phatak, Tiwari) should be assumed in copyright.

Open points:
- The text comes from a third-party compilation that states CC0; it has not been checked against scans.
- The Kent text has serious OCR errors (junk symbols, sub-rubrics without their parent, some wrong remedy mappings). Fix before clinical use.
- The Kent data has **no grades**: none of its 353,000 rubric-remedy entries carries one (checked in `books.db`). R-BK-2 and R-BK-5 cannot show grades until a source that keeps them is used.

## 6. What to take from the earlier product

| Keep | Change | Drop |
|---|---|---|
| Follow-up starts from the last one, with old values visible | Old values shown as read-only hints; only what the doctor types is saved, and copied text is marked | Server, web login, accounts by email |
| Side-by-side compare with a past visit | Fixed groups for generals and examination, plus custom fields with unique names | Contacts address book (patient types mixed with vendors) |
| Potency and dosage quick picks (OA, BD, TDS, QDS, PID, SOS), remedy autocomplete | Autosave drafts per patient instead of per-tab Save | Delete without confirmation or undo |
| Retype-name before deleting a patient | Full date picker and age, never a silent 1 January | |

**Proposed, not asked for** (build only if confirmed): lab investigation templates, medicine reorder list, clinic contacts, Excel export.

## 7. Data rules

- Shared schema lives in `packages/core/src/schema.sql`; phone and desktop must build from it, with numbered migrations.
- Every row: stable ID, hybrid logical clock, author, soft delete. Fee and audit rows are append-only.
- Schema 3 holds the audio path, structured complaints, appointment history, guardian on consent, patient numbers with a device tag, open and closed visits, fee reversals, drafts and the sync bookkeeping.
- Drafts, wrong-PIN counts and audio paths stay on the device. Everything else syncs.

## 8. App quality

Not asked for in so many words; assumed (§10).

- Q-1 Shared components and colour, type and spacing tokens; light, dark and system themes.
- Q-2 Touch targets at least 48×48 dp; large system text and screen readers work.
- Q-3 Every visible string in English and Hindi, from one place.
- Q-4 Lists refresh when a screen is shown; patient pickers are searchable; destructive actions confirm or offer undo.

## 9. Where the code stands (1 January 2027)

The alpha walkthrough was run with the real Android app (release build, two emulators standing for phone and tablet) and the real desktop app on a Mac (its screens driven in a browser through the test bridge, not in the app's own window), with invented patients. On Windows, the installer and the release app were checked on a GitHub machine. **Never tried: a real phone or tablet, a real Windows PC, real speech, a real printer. Not ready for real patient data.**

| Area | State | Main gap |
|---|---|---|
| Voice | works on an emulator | only silence was recorded; no transcription with a model has been run; a phone call during a recording was not tried |
| Case taking | works on both | the redrawn screens are not approved yet |
| Prescriptions | work on both, with print, amend and reprint; the page comes out as A5 when made into a PDF on a Mac | not printed on paper; the PDF the phone makes was not measured, and the computer's print window was not seen |
| Appointments | work on both | |
| Follow-ups, fees | work on both | the daily reminder was not seen arriving |
| Staff | PIN and roles on both | repository errors on the phone are in English only |
| Sync | works between the two apps, recordings included | finding the computer by name after its address changed was not tried; nor was an upload cut off half-way; one sync is one message (about 20,000 visits) |
| Backup | each app restores its own and the other's file | saving to Google Drive itself was not tried; no backup is offered before an upgrade (R-BR-4); a backup made before a patient withdrew consent still holds the recordings |
| Books | materia medica and Organon readable | **Kent's repertory is not usable for searching by symptom:** the source mixes the two printed columns and holds no heading levels, so a rubric such as "night" has lost what it belongs to. It needs another source, not a fix here. Boericke's own repertory is left out for the same reason |
| Privacy | encrypted at rest, screenshots blocked, roles checked | the log covers consent, waivers, reversals, archiving, staff, clinic, devices and backups, not reading |
| Windows | built and checked on a GitHub Windows machine: install, restart of the app, key, firewall rules, restore, uninstall | no real PC: restarting Windows, SmartScreen, installing offline, a real phone, printing. List: [windows/README.md](../apps/desktop/windows/README.md#what-has-been-checked) |
| Signing | shared debug key | the permanent key does not exist; changing to it erases the app's records |
| App UI | light and dark, English and Hindi, phone and tablet | the Hindi is machine-written and unread |

**For trying it:** [trial-guide.md](trial-guide.md).

## 10. Assumed, not confirmed

1. The role table in §2, including what a receptionist may see.
2. All form fields in §4 that §3 does not name, and which are required.
3. Speech model: shipped with the install or side-loaded from the desktop, because downloading it on the phone needs internet once. Today it downloads.
4. Transcription accuracy target: none set. Needs real consultation recordings per language to set one.
5. Withdrawing consent deletes that patient's audio; transcripts stay as part of the medical record.
6. Appointment statuses, A5 prescription size, INR only.
7. App screens in English and Hindi only, though speech covers four languages.
8. Stack choices beyond React Native: Expo, SQLCipher, whisper, Tauri.
9. The quality list in §8.
10. Legal duties (DPDP Act 2023, record retention) are deferred, not checked (§1).
11. The four bundled books are the starting library; which listed books to add is open.
12. Google Drive backup is done first by saving the file to Drive through the phone's own file picker (no Google sign-in inside the app). Automatic scheduled upload would need the Drive API and a Google Cloud sign-in setup.
13. Search by meaning (R-BK-4) is wanted as written there. A small on-device embedding model with rubric vectors built in advance is the likely route; its size, speed on her phone and quality in Marathi and Gujarati are untested. It depends on first repairing the Kent text, and a first step without any model is an editable list of everyday words mapped to repertory terms.
14. Everything in §3 added on 31 December 2026 from the alpha plan: the layout in R-PL-2, R-USR-2 and 3, R-VO-7 to 11, R-CS-4 to 6, R-BR-3 and 4, R-DT-4 to 10, R-IN-1 to 3. The owner asked for a tablet, for Windows and for fewer forms; the details are ours.
15. The computer is the only place that merges, and phones meet only through it.
16. Two edits of one field: the later one shows and the other is kept to choose from. For status fields only the later one is kept.
17. The clinic's audio key goes to doctors' devices inside the pinned connection when they pair.
18. A front-desk device gets no clinical columns, visit links or audio. A doctor's device does not get the admin's PIN hash, so the admin signs in only on an admin device.
19. Two devices that hold different clinics cannot be joined; one is restored from the other's backup.
20. PINs: PBKDF2-SHA256 with 200,000 rounds; a delay from the fifth wrong try, 30 seconds doubling to 15 minutes. Someone who has the opened database can still guess a 4-digit PIN.
21. Backups: at least 10 characters, PBKDF2-SHA256 with 600,000 rounds.
22. A fee is reversed by a second entry of the same type that points at the first.
23. The Hindi strings were written by a machine. A native speaker has to read them before the trial.
24. The app will need Android 10 or newer, for TLS 1.3.
25. The idle lock waits while a recording runs. Turning the screen off still locks.
26. Finger or face opens the app for one person per device, without falling back to the phone's own PIN.
27. PINs are 4 to 8 digits with an Unlock button, so nothing gives away their length.
28. Fee buttons offer the amounts this clinic charges most.
29. Follow-up notice on the phone: one a day at 8:00, a number and no names.
30. Printing is refused until the clinic has an address and a registration number.
31. The app shows two panes from 840 wide and 480 high, and a side rail from 600 wide.
32. A case warns when the last sync was before today.
33. Restoring from the computer's lock screen takes only this clinic's own backup, then asks for a new admin PIN. An empty computer or a signed-in admin may restore any clinic.
34. The first line written creates the visit, and older open visits end. There is no "New visit" button on the computer.
35. Closing a visit first asks to save or discard the prescription draft, and marks the patient's overdue reminders done.
36. The front desk on the computer sees only Today, Patients, Follow-ups and Fees.
37. No rubric coverage grid, and no animation on page changes on the computer.
38. The Windows installer needs administrator rights, opens the firewall for Private and Domain networks only, and carries WebView2, which makes it about 310 MB.
39. A new computer takes a clinic only from the admin's device.
40. A frequency the prescription line understands only in part, such as "3x daily", stays blank and is asked for.
41. A replaced prescription prints with "Replaced by a newer prescription" above the patient's name.
42. The tablet is Android.
43. The redrawn mocks (`design/figma-plugin/code.js`) are what the screens follow. The owner has not approved them.
44. The definition of the alpha in the alpha plan.
45. On a doctor's or the front desk's device, anyone signed in may scan a pairing code at any time: the admin cannot sign in there, and only the admin can show a code on the computer.
46. A doctor, and the first admin, must enter a registration number.
