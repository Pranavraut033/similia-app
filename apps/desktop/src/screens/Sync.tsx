import { parseHlc, type StaffRole } from '@similia/core';
import { Smartphone } from 'lucide-react';
import { useState } from 'react';
import { useCommand, usePulse, write } from '../api';
import { mergeSymptoms, readSymptoms, symptomTexts } from '../case';
import { ago, day, fill, useT, type Strings } from '../strings';
import type { Go, Me } from '../types';
import { Button, Card, Chip, Confirm, Empty, Note, Page, Pill, Section, useAct, Waiting } from '../ui';
import { PairingCode } from './Pairing';

interface Device { device_id: string; device_name: string; role: StaffRole; last_seen_at: string | null; revoked_at: string | null }

export function Sync({ me, go }: { me: Me; go: Go }) {
  const t = useT();
  const { hubError } = usePulse();
  return (
    <Page title={t.sync.title}>
      {hubError && <Note tone="stop">{fill(t.d.hubOff, { why: hubError })}</Note>}
      <Conflicts go={go} />
      {me.role === 'admin_doctor' && <Devices />}
    </Page>
  );
}

function Devices() {
  const t = useT();
  const list = useCommand<Device[]>('devices');
  const [pairing, setPairing] = useState(false);
  const [role, setRole] = useState<StaffRole>('doctor');
  const [removing, setRemoving] = useState<Device | null>(null);
  const roles: [StaffRole, string, string][] = [
    ['admin_doctor', t.d.adminPhone, t.d.adminPhoneHint],
    ['doctor', t.d.doctorPhone, t.d.doctorPhoneHint],
    ['receptionist', t.d.deskPhone, t.sync.frontDeskOnly],
  ];
  return (
    <>
      <Section right={!pairing && <Button small kind="primary" onClick={() => setPairing(true)}><Smartphone aria-hidden className="size-4" />{t.sync.pair}</Button>}>{t.d.devices}</Section>
      {pairing && (
        <Card className="unfold flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="pb-2 font-medium">{t.sync.whoUses}</legend>
            <div className="flex flex-wrap gap-2">{roles.map(([id, name]) => <Chip key={id} on={id === role} onClick={() => setRole(id)}>{name}</Chip>)}</div>
            <p className="text-[13px] text-ink-muted">{roles.find((r) => r[0] === role)![2]}</p>
          </fieldset>
          <p>{t.sync.codeWorks}</p>
          <PairingCode key={role} command="pairing_code" args={{ role }} onPaired={list.reload} />
          <Button className="self-start" onClick={() => setPairing(false)}>{t.common.close}</Button>
        </Card>
      )}
      {!list.data ? <Waiting error={list.error} reload={list.reload} /> : list.data.length === 0 ? (!pairing && <Empty>{t.d.devicesNone}</Empty>) : (
        <ul className="divide-y divide-rule overflow-hidden rounded-[10px] border border-rule bg-surface">
          {list.data.map((d) => (
            <li key={d.device_id} className="flex items-center gap-3 px-4 py-3">
              <Smartphone aria-hidden className="size-5 text-ink-muted" />
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{d.device_name}</span><span className="block text-[13px] text-ink-muted">{t.roles[d.role]} · {fill(t.sync.lastSync, { when: d.last_seen_at ? ago(d.last_seen_at, t) : t.sync.never.toLowerCase() })}</span></span>
              {d.revoked_at ? <Pill>{t.sync.removed}</Pill> : <Button small kind="danger" onClick={() => setRemoving(d)}>{t.sync.remove}</Button>}
            </li>
          ))}
        </ul>
      )}
      {removing && <Confirm title={fill(t.d.removeTitle, { name: `${removing.device_name} (${t.roles[removing.role]})` })} body={fill(t.sync.removeBody, { name: removing.device_name })} yes={t.sync.remove} onYes={async () => { await write('device_remove', { id: removing.device_id }); list.reload(); }} onClose={() => setRemoving(null)} />}
    </>
  );
}

interface Conflict {
  id: string; table_name: string; field_name: string; losing_value: string; losing_hlc: string; losing_name: string | null;
  current_value: string | null; current_hlc: string; current_name: string | null; patient_id?: string; patient_name?: string; visit_date?: string;
}

function columnName(c: Conflict, t: Strings): string {
  const names: Record<string, string> = {
    symptoms_json: t.clinical.symptoms, chief_complaints: t.clinical.chiefComplaints, progress_notes: t.clinical.progressNotes, diagnosis: t.visit.diagnosis, female_complaint: t.visit.femaleComplaint, during_acute: t.visit.duringAcute,
    other_treatment: t.visit.otherTreatment, next_followup_at: t.visit.seeAgain, edited_transcript: t.voice.editedTranscript, scheduled_at: t.appointment.time, reason: t.appointment.reason, notes: t.appointment.notes,
    full_name: t.patient.name, phone: t.patient.phone, dob_or_age: t.patient.age, sex: t.patient.sex, address: t.patient.address, area: t.patient.area, pincode: t.patient.pincode, blood_group: t.patient.bloodGroup, occupation: t.patient.occupation,
    allergies: t.patient.allergies, medical_history: t.clinical.medicalHistory, family_history: t.clinical.familyHistory, past_treatment: t.patient.pastTreatment, emergency_name: t.patient.emergency, emergency_phone: t.patient.emergency, emergency_relation: t.patient.relation,
    clinic_name: t.setup.clinicName, doctor_reg_no: t.setup.regNo, reg_no: t.setup.regNo, name: t.patient.name,
  };
  return names[c.field_name] ?? c.field_name;
}

function Conflicts({ go }: { go: Go }) {
  const t = useT();
  const list = useCommand<Conflict[]>('conflicts');
  if (!list.data) return <Waiting error={list.error} reload={list.reload} />;
  return (
    <>
      <Section>{t.conflict.title}</Section>
      {list.data.length === 0 ? <Empty>{t.conflict.none}</Empty> : <p>{t.conflict.body}</p>}
      {list.data.map((c) => <One key={c.id} c={c} go={go} />)}
    </>
  );
}

function One({ c, go }: { c: Conflict; go: Go }) {
  const t = useT();
  const { busy, act } = useAct();
  const isCase = c.field_name === 'symptoms_json';
  const isTime = c.field_name.endsWith('_at');
  const now = c.current_value ?? '';
  const merged = isCase ? JSON.stringify(mergeSymptoms(readSymptoms(now), readSymptoms(c.losing_value))) : [now, c.losing_value].filter(Boolean).join('\n');
  const [text, setText] = useState(merged);
  const [combining, setCombining] = useState(false);
  const resolve = (value: string) => act(() => write('conflict_resolve', { id: c.id, value }));
  const when = (hlc: string) => ago(new Date(parseHlc(hlc).ms).toISOString(), t);
  // Which lines only one of the two has is what the doctor needs to see.
  const lines = (v: string) => symptomTexts(readSymptoms(v), t);
  const show = (v: string, other: string) => {
    if (!isCase) return <p className="flex-1 whitespace-pre-line select-text">{isTime && v ? ago(v, t) : v || <span className="text-ink-muted">{t.d.empty}</span>}</p>;
    const against = new Set(lines(other));
    return <ul className="flex-1 space-y-0.5 select-text">{lines(v).map((l, i) => <li key={i} className={against.has(l) ? 'text-ink-muted' : 'rounded bg-amber-soft px-1.5 font-medium text-amber'}>{l}</li>)}</ul>;
  };
  const side = (title: string, name: string | null, hlc: string, v: string, other: string) => (
    <Card className="flex flex-col gap-2">
      <p className="text-xs text-ink-muted"><span className="font-semibold">{title}</span> · {name ?? '–'} · {when(hlc)}</p>
      {show(v, other)}
      <Button small busy={busy} className="self-start" onClick={() => resolve(v)}>{t.conflict.useThis}</Button>
    </Card>
  );
  return (
    <section className="flex flex-col gap-2">
      <p className="font-medium">
        {columnName(c, t)}
        {c.patient_name && <> · <button type="button" className="text-forest underline underline-offset-2" onClick={() => go('patients', { id: c.patient_id!, name: c.patient_name! })}>{c.patient_name}</button></>}
        {c.visit_date && <span className="num">, {day(c.visit_date, t)}</span>}
      </p>
      <div className="grid grid-cols-2 gap-3">
        {side(t.conflict.shown, c.current_name, c.current_hlc, now, c.losing_value)}
        {side(t.conflict.otherEdit, c.losing_name, c.losing_hlc, c.losing_value, now)}
      </div>
      {!isTime && c.field_name !== 'sex' && (combining ? (
        <Card className="unfold flex flex-col gap-2">
          {isCase ? <ul className="space-y-0.5">{lines(merged).map((l, i) => <li key={i}>{l}</li>)}</ul> : <textarea autoFocus aria-label={t.conflict.combine} value={text} rows={3} onChange={(e) => setText(e.target.value)} className="w-full rounded-[10px] border border-rule bg-surface p-3" />}
          <div className="flex gap-2"><Button small kind="primary" busy={busy} onClick={() => resolve(isCase ? merged : text.trim())}>{t.common.save}</Button><Button small onClick={() => setCombining(false)}>{t.common.cancel}</Button></div>
        </Card>
      ) : <Button small kind="quiet" className="self-start" onClick={() => setCombining(true)}>{isCase ? t.d.keepBoth : t.conflict.combine}</Button>)}
    </section>
  );
}
