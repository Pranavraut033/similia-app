import React, { useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { File } from 'expo-file-system';
import { Archive, BookUser, FileClock, GitCompare, Hospital, Laptop, Lock as LockIcon, Mic, Palette, RotateCcw } from 'lucide-react-native';
import { WHISPER_MODELS, canAccess, canScanPairingCode, fill, type ClinicConfig, type SpeechLanguageHint, type StaffRole } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { useApp, useColors, useData, useDraft, useLayout } from '../shell/context';
import { explain } from '../shell/errors';
import { MIN_PASSPHRASE, createBackup } from '../backup/archive';
import { mergeSymptoms, readSymptoms, symptomTexts } from '../case/lines';
import { getClinic, getLocal, listActivity, listConflicts, listStaff, resolveConflict, saveClinicDetails, saveStaff, setLocal, staffNames, type ConflictRow, type StaffRow } from '../db/repository';
import { biometricOwner, canUseBiometric, hashPin, setBiometricOwner } from '../security/auth';
import { withSystemUi } from '../security/system-ui';
import { countUnsent, getPairedHub, lastSync, onSyncProgress, pairWithDesktopQr, runSync, syncProgress, tryAddress } from '../sync/client';
import { Bar, Button, Card, Chip, Chips, Empty, Field, Header, Notice, Page, Row, Section, Sheet, T, Waiting, k } from '../ui/kit';
import { ago, clock, day } from '../ui/when';
import { ModelDamaged, downloadModel, getInstalledModelId, loadModelFile } from '../voice/transcriber';
import { Restore } from './Restore';
import { Scan } from './Scan';
import { PinFields } from './Setup';

/** The menu, and beside it on a wide screen whatever was opened. */
export function Clinic() {
  const { nav } = useApp();
  const c = useColors();
  const { wide } = useLayout();
  const page = nav.place.clinic;
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <View style={[wide && page ? { width: 380, borderRightWidth: 1, borderColor: c.rule } : { flex: 1 }, !wide && page ? { display: 'none' } : null]}><Menu /></View>
      {page ? <View style={{ flex: 1 }}><Opened key={page} /></View> : null}
    </View>
  );
}

function useTop(title: string, sub?: string) {
  const { nav, s } = useApp();
  return <Header title={title} sub={sub} onBack={nav.back} backLabel={s.common.back} />;
}

function Opened() {
  switch (useApp().nav.place.clinic) {
    case 'details': return <Details />;
    case 'staff': return <Staff />;
    case 'sync': return <Sync />;
    case 'conflicts': return <Conflicts />;
    case 'model': return <Model />;
    case 'backup': return <Backup />;
    case 'restore': return <RestorePage />;
    case 'look': return <Look />;
    case 'activity': return <Activity />;
    default: return null;
  }
}

function Menu() {
  const { db, actor, s, nav, locale, theme, lock } = useApp();
  const may = (r: Parameters<typeof canAccess>[1]) => canAccess(actor.role, r);
  const at = nav.place.clinic;
  const backup = useData(() => getLocal(db, 'last_backup'), [db]);
  const sync = useData(async () => ({ hub: await getPairedHub(), last: await lastSync(db), unsent: await countUnsent(db) }), [db]);
  const conflicts = useData(async () => (may('visits_clinical') ? (await listConflicts(db, actor)).length : 0), [db, actor.id]);
  const staff = useData(async () => (may('staff_management') ? (await listStaff(db, actor)).length : 0), [db, actor.id]);
  const finger = useData(canUseBiometric, []);
  const model = useData(getInstalledModelId, [at]);
  const old = !backup.data || Date.now() - Date.parse(backup.data) > 7 * 86_400_000;
  return (
    <Page header={<Header title={s.tabs.clinic} sub={`${actor.name} · ${s.roles[actor.role]}`} />}>
      <Notice text={s.clinic.testBuild} />
      {may('backup_export') && backup.data !== undefined ? (
        <Card tone={old ? 'wait' : 'go'}>
          <T size={16} weight="bold" color={old ? 'amber' : 'forest'}>{backup.data ? fill(s.backup.last, { when: ago(backup.data, s) }) : s.backup.never}</T>
          <T size={14}>{s.backup.why}</T>
          <View style={k.wrap}><Button title={s.backup.now} icon={Archive} kind={old ? 'primary' : 'secondary'} onPress={() => nav.clinic('backup')} /></View>
        </Card>
      ) : null}
      {conflicts.data ? <Row icon={GitCompare} title={s.conflict.title} pill={fill(s.conflict.count, { n: conflicts.data })} tone="wait" selected={at === 'conflicts'} onPress={() => nav.clinic('conflicts')} /> : null}
      {may('staff_management') ? <Row icon={Hospital} title={s.clinic.details} sub={s.clinic.detailsHint} selected={at === 'details'} onPress={() => nav.clinic('details')} /> : null}
      {may('staff_management') || finger.data ? <Row icon={BookUser} title={s.clinic.staff} sub={staff.data ? String(staff.data) : actor.name} selected={at === 'staff'} onPress={() => nav.clinic('staff')} /> : null}
      <Row icon={Laptop} title={s.sync.title} selected={at === 'sync'} onPress={() => nav.clinic('sync')} tone={sync.data?.hub && !sync.data.unsent ? 'go' : 'neutral'}
        sub={sync.data?.hub ? [sync.data.last ? fill(s.sync.lastSync, { when: ago(sync.data.last.at, s) }) : s.sync.never, sync.data.unsent ? fill(s.sync.waiting, { n: sync.data.unsent }) : ''].filter(Boolean).join(' · ') : s.sync.notPaired} />
      {may('voice_recordings') ? <Row icon={Mic} title={s.model.title} sub={model.data ? s.model.installed : s.model.none} selected={at === 'model'} onPress={() => nav.clinic('model')} /> : null}
      <Row icon={Palette} title={`${s.clinic.language}, ${s.clinic.theme}`} sub={`${locale === 'hi' ? 'हिन्दी' : 'English'} · ${{ system: s.clinic.themeSystem, light: s.clinic.themeLight, dark: s.clinic.themeDark }[theme]}`} selected={at === 'look'} onPress={() => nav.clinic('look')} />
      {may('audit_log') ? <Row icon={FileClock} title={s.clinic.activity} selected={at === 'activity'} onPress={() => nav.clinic('activity')} /> : null}
      {may('backup_export') ? <Row icon={RotateCcw} title={s.backup.restore} sub={s.backup.restoreBody} selected={at === 'restore'} onPress={() => nav.clinic('restore')} /> : null}
      <Button title={s.common.lock} icon={LockIcon} kind="secondary" onPress={lock} />
    </Page>
  );
}

const DETAIL = ['clinic_name', 'address', 'phone', 'doctor_reg_no'] as const;
function Details() {
  const { db, actor, deviceId, s, attempt, toast } = useApp();
  const top = useTop(s.clinic.details, s.clinic.detailsHint);
  const clinic = useData(() => getClinic(db), [db]);
  const draft = useDraft<Partial<Pick<ClinicConfig, (typeof DETAIL)[number] | 'auto_lock_minutes'>>>('clinic', '', {});
  if (!clinic.data || !draft.ready) return <Waiting />;
  const v = { ...clinic.data, ...draft.value };
  const names = { clinic_name: s.setup.clinicName, address: s.patient.address, phone: s.patient.phone, doctor_reg_no: s.setup.regNo };
  const save = () =>
    attempt(async () => {
      await saveClinicDetails(db, actor, deviceId, v);
      draft.clear();
      toast({ text: s.common.saved });
    });
  return (
    <Page header={top} footer={<Button title={s.common.save} disabled={!v.clinic_name.trim() || !Object.keys(draft.value).length} onPress={save} />}>
      {DETAIL.map((f) => <Field key={f} name={names[f]} value={v[f]} multiline={f === 'address'} keyboardType={f === 'phone' ? 'phone-pad' : 'default'} onChangeText={(t) => draft.set({ ...draft.value, [f]: t })} error={f === 'clinic_name' && !v[f].trim() ? s.common.required : ''} />)}
      <View style={k.wrap}>{[2, 5, 10, 15].map((n) => <Chip key={n} role="radio" title={fill(s.clinic.lockAfter, { n })} on={v.auto_lock_minutes === n} onPress={() => draft.set({ ...draft.value, auto_lock_minutes: n })} />)}</View>
    </Page>
  );
}

function Staff() {
  const { db, actor, s, x, attempt } = useApp();
  const top = useTop(s.clinic.staff);
  const admin = canAccess(actor.role, 'staff_management');
  const staff = useData(async () => (admin ? await listStaff(db, actor) : []), [db, actor.id]);
  const finger = useData(async () => ((await canUseBiometric()) ? { owner: await biometricOwner() } : null), []);
  const [editing, setEditing] = useState<StaffRow | 'new' | null>(null);
  const mine = finger.data?.owner === actor.id;
  return (
    <Page header={top} footer={admin ? <Button title={s.clinic.addStaff} onPress={() => setEditing('new')} /> : undefined}>
      {staff.data?.map((p) => <Row key={p.id} title={p.id === actor.id ? `${p.name} (${x.you})` : p.name} sub={s.roles[p.role]} pill={p.active ? s.clinic.active : s.clinic.inactive} tone={p.active ? 'go' : 'neutral'} onPress={() => setEditing(p)} />)}
      {finger.data ? (
        <Card>
          <T weight="medium">{fill(x.fingerFor, { name: actor.name })}</T>
          <T size={14} color="inkMuted">{fill(x.fingerWarn, { name: actor.name })}</T>
          <View style={k.wrap}><Chip title={mine ? s.common.yes : s.common.no} on={mine} onPress={() => void attempt(async () => { await setBiometricOwner(mine ? null : actor.id, fill(x.fingerFor, { name: actor.name })); finger.reload(); })} /></View>
        </Card>
      ) : null}
      {editing ? <StaffSheet person={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
    </Page>
  );
}

function StaffSheet({ person, onClose }: { person: StaffRow | null; onClose: () => void }) {
  const { db, actor, deviceId, s, x, toast } = useApp();
  const [name, setName] = useState(person?.name ?? '');
  const [role, setRole] = useState<StaffRole>(person?.role ?? 'receptionist');
  const [regNo, setRegNo] = useState(person?.reg_no ?? '');
  const [active, setActive] = useState(person ? !!person.active : true);
  const [newPin, setNewPin] = useState(!person);
  const [pin, setPin] = useState<string | null>(null);
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await saveStaff(db, actor, deviceId, { name: name.trim(), role, regNo: regNo.trim(), active, pinHash: newPin && pin ? await hashPin(pin) : undefined }, person?.id);
      toast({ text: x.staffSaved });
      onClose();
    } catch (e) {
      setError(explain(e, s));
    }
  };
  return (
    <Sheet title={person?.name ?? s.clinic.addStaff} onClose={onClose} closeLabel={s.common.close}>
      <Field name={s.patient.name} value={name} onChangeText={setName} autoCapitalize="words" />
      <T size={13} weight="medium" color="inkMuted">{s.clinic.role}</T>
      <Chips label={s.clinic.role} value={role} onChange={(r) => r && setRole(r)} options={(['receptionist', 'doctor', 'admin_doctor'] as const).map((r) => [r, s.roles[r]] as const)} />
      {role === 'receptionist' ? null : <Field name={s.setup.regNo} value={regNo} onChangeText={setRegNo} />}
      {newPin ? <PinFields s={s} onPin={setPin} /> : <View style={k.wrap}><Button title={s.clinic.newPin} kind="secondary" onPress={() => setNewPin(true)} /></View>}
      {person ? <Chips value={active ? 'on' : 'off'} onChange={(v) => v && setActive(v === 'on')} options={[['on', s.clinic.active], ['off', s.clinic.inactive]]} /> : null}
      {error ? <Notice tone="stop" text={error} /> : null}
      <Button title={s.common.save} disabled={!name.trim() || (role !== 'receptionist' && !regNo.trim()) || (newPin && !pin)} onPress={save} />
    </Sheet>
  );
}

function Sync() {
  const { db, actor, deviceId, s, x } = useApp();
  const top = useTop(s.sync.title);
  const progress = useSyncExternalStore(onSyncProgress, syncProgress);
  const state = useData(async () => ({ hub: await getPairedHub(), last: await lastSync(db), unsent: await countUnsent(db) }), [db, progress.state]);
  const [error, setError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState('');
  const running = progress.state === 'running';
  const sync = async () => {
    setError('');
    try {
      await runSync(db);
    } catch (e) {
      setError(explain(e, s));
    }
  };
  const pair = async (raw: string) => {
    try {
      await pairWithDesktopQr(db, raw, deviceId, SimiliaNative.deviceName);
    } catch (e) {
      throw new Error(explain(e, s));
    }
    setScanning(false);
    state.reload();
    await sync();
  };
  const tryIt = async () => {
    setAddressError('');
    if (await tryAddress(address)) {
      setAddress('');
      state.reload();
      await sync();
    } else setAddressError(x.tryAddressFailed);
  };
  if (!state.data) return <Waiting />;
  const { hub, last, unsent } = state.data;
  const may = canScanPairingCode(actor.role, hub?.role ?? null);
  const refused = last?.rejected.filter((r) => r.reason !== 'send_whole_row').length ?? 0;
  const off = last ? Math.round(Math.abs(last.clockOffsetMs) / 60_000) : 0;
  return (
    <Page header={top}>
      {hub ? (
        <>
          <Card tone={last && !unsent && !error ? 'go' : 'wait'}>
            <T size={16} weight="bold">{`${s.sync.computer}: ${hub.clinicName}`}</T>
            <T live>{running ? (progress.state === 'running' && progress.audioLeft ? fill(s.sync.audioLeft, { n: progress.audioLeft }) : s.sync.syncing) : last ? fill(s.sync.lastSync, { when: ago(last.at, s) }) : `${s.sync.paired} · ${s.sync.never}`}</T>
            {running ? null : <T size={14} color="inkMuted">{unsent ? fill(s.sync.waiting, { n: unsent }) : last ? s.sync.upToDate : ''}</T>}
            {!running && last && last.audioLeft ? <T size={14}>{last.audioLeft > 0 ? fill(s.sync.audioLeft, { n: last.audioLeft }) : s.recording.audioElsewhere}</T> : null}
            {hub.role === 'receptionist' ? <T size={14}>{s.sync.frontDeskOnly}</T> : null}
          </Card>
          {error ? <Notice tone="stop" text={error} /> : null}
          {refused ? <Notice tone="stop" text={fill(s.sync.rejected, { n: refused })} /> : null}
          {off > 5 ? <Notice text={fill(s.sync.clockWrong, { minutes: off })} /> : null}
          <Button title={s.common.syncNow} disabled={running} onPress={sync} />
          {error ? (
            <>
              <Field name={s.sync.address} value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder={hub.host} error={addressError} />
              <T size={13} color="inkMuted">{s.sync.addressHint}</T>
              <Button title={x.manual} kind="secondary" disabled={!address.trim()} onPress={tryIt} />
            </>
          ) : null}
          {may ? <Button title={error ? s.sync.scan : x.forgetPair} kind="plain" onPress={() => setScanning(true)} /> : null}
        </>
      ) : (
        <Empty title={s.sync.notPaired} body={s.sync.codeWorks} action={may ? s.sync.scan : undefined} onAction={() => setScanning(true)} />
      )}
      {scanning ? <Scan s={s} x={x} onCode={pair} onClose={() => setScanning(false)} /> : null}
    </Page>
  );
}

function Conflicts() {
  const { db, actor, s } = useApp();
  const top = useTop(s.conflict.title, s.conflict.body);
  const rows = useData(() => listConflicts(db, actor), [db, actor.id]);
  const names = useData(() => staffNames(db), [db]);
  return (
    <Page header={top}>
      {rows.error ? <Notice tone="stop" text={rows.error} /> : null}
      {!rows.data ? <Waiting /> : rows.data.length ? rows.data.map((r) => <Conflict key={r.id} row={r} names={names.data ?? {}} />) : <Empty title={s.conflict.none} />}
    </Page>
  );
}

function Conflict({ row, names }: { row: ConflictRow; names: Record<string, string> }) {
  const { db, actor, deviceId, s, x, nav, attempt, toast } = useApp();
  const isCase = row.field_name === 'symptoms_json';
  const draft = useDraft<string | null>(`conflict:${row.id}`, row.patient_id, null);
  const [combined, setCombined] = [draft.value, draft.set];
  const show = (v: string) => (isCase ? symptomTexts(readSymptoms(v)).join('\n') : v) || '—';
  const settle = (value: string) =>
    attempt(async () => {
      await resolveConflict(db, actor, deviceId, row.id, value);
      draft.clear();
      toast({ text: s.common.saved });
    });
  const version = (title: string, who: string, value: string) => (
    <View style={{ gap: 6 }}>
      <T size={12} color="inkMuted">{[title, names[who]].filter(Boolean).join(' · ')}</T>
      <T selectable>{show(value)}</T>
      <View style={k.wrap}><Button title={s.conflict.useThis} kind="secondary" label={`${s.conflict.useThis}: ${title}`} onPress={() => settle(value)} /></View>
    </View>
  );
  return (
    <Card>
      <T size={16} weight="bold">{[row.patient_name, x.field[row.field_name] ?? row.field_name].filter(Boolean).join(' · ')}</T>
      {version(s.conflict.shown, row.shown_by, row.current_value)}
      {version(s.conflict.otherEdit, row.losing_staff_id, row.losing_value)}
      {combined !== null ? (
        <>
          <Field name={s.conflict.combine} multiline value={combined} onChangeText={setCombined} />
          <Button title={s.common.save} disabled={!combined.trim()} onPress={() => settle(combined)} />
        </>
      ) : (
        <View style={k.wrap}>
          <Button title={s.conflict.combine} onPress={() => (isCase ? settle(JSON.stringify(mergeSymptoms(readSymptoms(row.current_value), readSymptoms(row.losing_value)))) : setCombined([row.current_value, row.losing_value].filter(Boolean).join('\n')))} />
          {row.patient_id ? <Button title={s.patient.openExisting} kind="plain" onPress={() => nav.openPatient(row.patient_id, row.table_name === 'visits' ? [{ kind: 'visit', visitId: row.row_id }] : [])} /> : null}
        </View>
      )}
    </Card>
  );
}

function Model() {
  const { db, s, x } = useApp();
  const top = useTop(s.model.title);
  const model = useData(getInstalledModelId, []);
  const hint = useData(async () => ((await getLocal(db, 'speech_language')) ?? 'auto') as SpeechLanguageHint, [db]);
  const [part, setPart] = useState<number | null>(null);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<unknown>) => {
    setError('');
    setPart(0);
    try {
      await work();
      model.reload();
    } catch (e) {
      setError(e instanceof ModelDamaged ? s.model.damaged : explain(e, s));
    } finally {
      setPart(null);
    }
  };
  const fromFile = async () => {
    const picked = await withSystemUi(() => File.pickFileAsync());
    if (!picked.canceled) await run(() => loadModelFile(picked.result.uri));
  };
  return (
    <Page header={top}>
      <T size={16} weight="medium">{model.data ? `${s.model.installed}: ${WHISPER_MODELS.find((m) => m.id === model.data)!.label}` : s.model.none}</T>
      {part === null ? (
        <>
          <T color="inkMuted">{x.chooseModel}</T>
          {WHISPER_MODELS.filter((m) => m.id !== model.data).map((m) => <Button key={m.id} title={`${m.label.split(' (')[0]}: ${fill(s.model.download, { mb: m.approxSizeMb })}`} kind="secondary" onPress={() => run(() => downloadModel(m.id, setPart))} />)}
          <T size={13} color="inkMuted">{x.internetOnce}</T>
          <Button title={s.model.fromFile} kind="secondary" onPress={fromFile} />
        </>
      ) : <><T live>{part > 0 && part < 1 ? x.installing : s.model.checking}</T><Bar part={part} /></>}
      {error ? <Notice tone="stop" text={error} /> : null}
      <Section>{x.language}</Section>
      <Chips label={x.language} value={hint.data ?? 'auto'} onChange={(v) => v && void setLocal(db, 'speech_language', v)}
        options={[['auto', s.voice.autoDetect], ['hi', 'हिन्दी'], ['en', 'English'], ['mr', 'मराठी'], ['gu', 'ગુજરાતી'], ['mixed', s.recording.langMixed]]} />
    </Page>
  );
}

function Backup() {
  const { db, deviceId, s, x } = useApp();
  const top = useTop(s.backup.title, s.backup.encrypted);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [state, setState] = useState<{ text: string; tone: 'go' | 'stop' | 'wait' } | null>(null);
  const [busy, setBusy] = useState(false);
  const last = useData(() => getLocal(db, 'last_backup'), [db]);
  const make = async () => {
    setState(null);
    setBusy(true);
    try {
      const made = await withSystemUi(() => createBackup(db, deviceId, a));
      if (made) {
        setA('');
        setB('');
      }
      setState(made ? { tone: 'go', text: `${fill(s.backup.made, { mb: Math.max(0.1, made.sizeBytes / 1e6).toFixed(1) })} ${s.backup.checkDrive}` } : { tone: 'wait', text: x.cancelled });
    } catch {
      setState({ tone: 'stop', text: s.backup.failed });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page header={top} footer={<Button title={s.backup.now} disabled={a.length < MIN_PASSPHRASE || a !== b} onPress={make} />}>
      <T color="inkMuted">{last.data ? fill(s.backup.last, { when: ago(last.data, s) }) : s.backup.never}</T>
      <Field name={s.backup.passphrase} value={a} onChangeText={setA} secureTextEntry autoCapitalize="none" autoCorrect={false} />
      <Field name={s.backup.again} value={b} onChangeText={setB} secureTextEntry autoCapitalize="none" autoCorrect={false} error={b.length >= a.length && b && a !== b ? s.backup.differ : ''} />
      <Notice text={s.backup.forget} />
      {busy ? <T live>{s.backup.making}</T> : null}
      {state ? <Notice tone={state.tone} text={state.text} /> : null}
    </Page>
  );
}

function RestorePage() {
  const { s, x, reopen } = useApp();
  const top = useTop(s.backup.restore);
  return <Page header={top}><Restore s={s} x={x} replaces onDone={reopen} /></Page>;
}

function Look() {
  const { s, locale, theme, setLocale, setTheme } = useApp();
  const top = useTop(`${s.clinic.language}, ${s.clinic.theme}`);
  return (
    <Page header={top}>
      <Section>{s.clinic.language}</Section>
      <Chips label={s.clinic.language} value={locale} onChange={(l) => l && setLocale(l)} options={[['en', 'English'], ['hi', 'हिन्दी']]} />
      <Section>{s.clinic.theme}</Section>
      <Chips label={s.clinic.theme} value={theme} onChange={(t) => t && setTheme(t)} options={[['system', s.clinic.themeSystem], ['light', s.clinic.themeLight], ['dark', s.clinic.themeDark]]} />
    </Page>
  );
}

function Activity() {
  const { db, actor, s, locale } = useApp();
  const top = useTop(s.clinic.activity);
  const rows = useData(() => listActivity(db, actor), [db, actor.id]);
  return (
    <Page header={top}>
      {!rows.data ? <Waiting /> : rows.data.length ? rows.data.map((r) => <View key={r.id} style={{ gap: 2 }}><T>{r.action.replaceAll('_', ' ')}</T><T size={12} color="inkMuted" digits>{[r.staff_name, `${day(r.at, locale)} ${clock(r.at)}`].filter(Boolean).join(' · ')}</T></View>) : <Empty title={s.common.empty} />}
    </Page>
  );
}
