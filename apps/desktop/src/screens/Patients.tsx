import { looksLikeSamePatient, parseHlc, parsePatientLine, type Sex } from '@similia/core';
import { CalendarPlus, Plus } from 'lucide-react';
import { useState } from 'react';
import { useCommand, useSearch, write } from '../api';
import { ago, clock, day, fill, useT } from '../strings';
import { isDoctor, type AppointmentRow, type Go, type Me, type PatientRow, type Place } from '../types';
import { AutoText, Button, Chip, Column, boxClass, cx, Dialog, Empty, inputClass, Note, Pill, say, Section, toast, useAct, useDraft, Waiting } from '../ui';
import { Book, Move, setStatus, TONE } from './Booking';
import { CasePage } from './Case';
import { Balance, PatientFees } from './Fees';

const years = (age: string, t: ReturnType<typeof useT>) => (/^\d+$/.test(age) ? fill(t.patient.years, { n: age }) : age);
const shortSex = (s: Sex, t: ReturnType<typeof useT>) => t.patient[s];

export function Patients({ me, place, go }: { me: Me; place: Place; go: Go }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const list = useSearch<{ patients: PatientRow[]; count: number }>('patients', { query, archived });
  return (
    <div className="grid h-full grid-cols-[272px_minmax(0,1fr)] max-[760px]:grid-cols-[220px_minmax(0,1fr)]">
      <Column className="border-r border-rule py-5 pr-3 pl-5" title={t.tabs.patients} sub={list.data && fill(t.patient.count, { n: list.data.count })} action={<Button small kind="primary" onClick={() => setAdding(true)}><Plus aria-hidden className="size-4" />{t.common.add}</Button>}>
        <input type="search" aria-label={t.common.search} placeholder={t.patient.searchHint} value={query} onChange={(e) => setQuery(e.target.value)} className={cx(inputClass, 'shrink-0')} />
        {!list.data ? <Waiting error={list.error} reload={list.reload} /> : list.data.patients.length === 0 ? <Empty>{query ? fill(t.patient.noMatch, { query }) : t.common.empty}</Empty> : (
          <ul className="flex flex-col gap-0.5">
            {list.data.patients.map((p) => {
              const on = p.id === place.patientId;
              return (
                <li key={p.id}>
                  <button type="button" aria-current={on ? 'true' : undefined} onClick={() => go('patients', { id: p.id, name: p.full_name })} className={cx('press w-full rounded-lg px-3 py-2 text-left transition-colors', on ? 'bg-forest-soft' : 'hover:bg-paper-alt')}>
                    <span className="flex items-center justify-between gap-2"><span className={cx('truncate font-medium', on && 'text-forest')}>{p.full_name}</span>{p.pending_paise > 0 && <Balance paise={p.pending_paise} />}</span>
                    <span className="num block truncate text-xs text-ink-muted">{[p.clinic_uid, years(p.dob_or_age, t), p.last_seen && fill(t.patient.lastSeen, { date: day(p.last_seen, t) })].filter(Boolean).join(' · ')}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <Button small kind="quiet" className="self-start" aria-pressed={archived} onClick={() => setArchived(!archived)}>{archived ? t.tabs.patients : t.patient.archived}</Button>
      </Column>
      <PatientPane me={me} place={place} go={go} empty={t.d.noneSelected} />
      {adding && <NewPatient onClose={() => setAdding(false)} onOpen={(p) => { setAdding(false); go('patients', { id: p.id, name: p.full_name }); }} />}
    </div>
  );
}

function NewPatient({ onClose, onOpen }: { onClose: () => void; onOpen: (p: PatientRow) => void }) {
  const t = useT();
  const [d, setD, clear] = useDraft('patient:new', '', { line: '', phone: '', age: '', sex: '' as Sex | '' });
  const p = parsePatientLine(d.line);
  const phone = p.phone ?? d.phone;
  const age = p.age ?? d.age.trim();
  const sex = p.sex ?? d.sex;
  const same = useCommand<{ patients: PatientRow[] }>('patients', p.full_name.length > 2 ? { query: p.full_name } : null).data?.patients.find((x) => looksLikeSamePatient(x, { full_name: p.full_name, phone }));
  const [sure, setSure] = useState('');
  const missing = [!p.full_name && t.patient.name, !age && t.patient.age, !sex && t.patient.sex].filter(Boolean);
  const { busy, act } = useAct();
  const doubt = same && sure !== same.id;
  const add = () => act(async () => {
    const row = await write<PatientRow>('patient_save', { set: { full_name: p.full_name, dob_or_age: age, sex, phone } });
    clear();
    toast(fill(t.d.patientAdded, { name: row.full_name }));
    onOpen(row);
  });
  return (
    <Dialog title={t.patient.new} onClose={onClose}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (!missing.length && !doubt) void add(); }}>
        <div className="flex flex-col gap-1">
          <label htmlFor="new-line" className="text-xs font-medium text-ink-muted">{t.patient.oneLine}</label>
          <input id="new-line" autoFocus autoComplete="off" value={d.line} placeholder="Ravi Example 41 m" onChange={(e) => setD({ ...d, line: e.target.value })} className={cx(boxClass, 'h-12 w-full text-lg')} />
          <p className="text-xs text-ink-muted">{t.patient.oneLineHint}</p>
        </div>
        {p.full_name && (
          <div className="unfold flex flex-col gap-3 rounded-[10px] border border-rule bg-surface p-4">
            <p className="text-xs font-medium text-ink-muted">{t.patient.check}</p>
            <p className="text-xl font-bold">{p.full_name}</p>
            <div className="flex flex-wrap items-center gap-2">
              {p.age ? <span>{years(p.age, t)}</span> : <input aria-label={t.patient.age} placeholder={t.patient.age} value={d.age} onChange={(e) => setD({ ...d, age: e.target.value })} className={cx(boxClass, 'h-9 w-48')} />}
              {p.sex ? <span>· {t.patient[p.sex].toLowerCase()}</span> : (['female', 'male', 'other'] as const).map((s) => <Chip key={s} on={d.sex === s} onClick={() => setD({ ...d, sex: s })}>{t.patient[s]}</Chip>)}
            </div>
            {p.phone ? <p className="num">{phone}</p> : <input aria-label={t.patient.phone} placeholder={`${t.patient.phone} (${t.common.optional.toLowerCase()})`} inputMode="tel" value={d.phone} onChange={(e) => setD({ ...d, phone: e.target.value })} className={cx(boxClass, 'num h-9 w-full')} />}
          </div>
        )}
        {doubt && (
          <Note>
            <p>{fill(t.patient.same, { name: `${same.full_name} (${same.clinic_uid})` })}</p>
            <div className="flex gap-2 pt-2"><Button small onClick={() => onOpen(same)}>{t.patient.openExisting}</Button><Button small onClick={() => setSure(same.id)}>{t.patient.addAnyway}</Button></div>
          </Note>
        )}
        {p.full_name && missing.length > 0 && <p className="text-[13px] font-medium text-amber">{fill(t.patient.stillNeeded, { what: missing.join(', ').toLowerCase() })}</p>}
        <Button type="submit" kind="primary" busy={busy} disabled={missing.length > 0 || !!doubt}>{t.patient.addThis}</Button>
        <p className="text-[13px] text-ink-muted">{t.patient.restLater}</p>
      </form>
    </Dialog>
  );
}

/** The person chosen in the list: a case for a doctor, contact details and bookings for the front desk. */
export function PatientPane({ me, place, go, empty }: { me: Me; place: Place; go: Go; empty: string }) {
  if (!place.patientId) return <div className="grid h-full place-items-center p-8"><p className="max-w-[320px] text-center text-ink-muted">{empty}</p></div>;
  return <Person key={place.patientId} id={place.patientId} me={me} place={place} go={go} />;
}

function Person({ id, me, place, go }: { id: string; me: Me; place: Place; go: Go }) {
  const t = useT();
  const doc = useCommand<{ patient: PatientRow; appointments: AppointmentRow[] }>('patient', { id });
  const [details, setDetails] = useState(false);
  const [booking, setBooking] = useState(false);
  const p = doc.data?.patient;
  const doctor = isDoctor(me);
  if (p && place.patientName !== p.full_name) queueMicrotask(() => go(place.screen, { id, name: p.full_name }));
  if (!doc.data || !p) return <div className="p-6"><Waiting error={doc.error} reload={doc.reload} /></div>;
  const archive = (archived: boolean) => write('patient_archive', { id, archived });
  return (
    <div className="@container flex h-full min-h-0 min-w-0 flex-col gap-4 px-6 pt-5">
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="truncate text-2xl leading-tight font-bold select-text">{p.full_name}</h1>
          <p className="num text-ink-muted select-text">{[p.clinic_uid, years(p.dob_or_age, t), shortSex(p.sex, t), p.blood_group, p.phone].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="flex gap-2">
          {p.deleted_at ? <Button onClick={() => archive(false)}>{t.patient.bringBack}</Button> : <Button onClick={() => setBooking(true)}><CalendarPlus aria-hidden className="size-4" />{t.appointment.book}</Button>}
          {doctor && <Button onClick={() => setDetails(true)}>{t.d.details}</Button>}
        </div>
      </header>
      {p.allergies && <p className="shrink-0 rounded-[10px] border border-danger bg-danger-soft px-3 py-2 font-medium text-danger">{t.patient.allergies}: {p.allergies}</p>}
      {p.deleted_at && <Note className="shrink-0">{t.patient.archived}</Note>}
      {doctor ? <CasePage me={me} patientId={id} appointments={doc.data.appointments} /> : (
        <div className="scrolls -mx-1 min-h-0 flex-1 px-1 pb-6">
          <div className="grid gap-8 @[720px]:grid-cols-[minmax(0,1fr)_340px]">
            <div className="flex flex-col gap-5"><Bookings list={doc.data.appointments} name={p.full_name} /><Details p={p} onArchive={archive} /></div>
            <PatientFees patientId={id} me={me} />
          </div>
        </div>
      )}
      {details && <Dialog wide title={p.full_name} onClose={() => setDetails(false)}><Bookings list={doc.data.appointments} name={p.full_name} /><Details p={p} onArchive={async (a) => { await archive(a); setDetails(false); }} /></Dialog>}
      {booking && <Book me={me} patient={{ id, name: p.full_name }} onClose={() => setBooking(false)} />}
    </div>
  );
}

function Bookings({ list, name }: { list: AppointmentRow[]; name: string }) {
  const t = useT();
  const [moving, setMoving] = useState<AppointmentRow | null>(null);
  const { act } = useAct();
  const next = list.filter((a) => a.status === 'scheduled');
  const past = list.filter((a) => a.status !== 'scheduled').slice(0, 5);
  return (
    <div>
      <Section>{t.d.bookings}</Section>
      {list.length === 0 && <p className="text-ink-muted">{t.common.empty}</p>}
      <ul>
        {[...next, ...past].map((a) => (
          <li key={a.id} className="flex-wrap flex min-h-10 items-center gap-3 border-t border-rule py-1">
            <span className="min-w-[150px] flex-1"><span className="num block truncate">{day(a.scheduled_at, t)}, {clock(a.scheduled_at, t)}</span><span className="block truncate text-xs text-ink-muted">{[a.staff_name, a.reason, a.moved_from && fill(t.appointment.movedFrom, { when: `${day(a.moved_from, t)}, ${clock(a.moved_from, t)}` })].filter(Boolean).join(' · ')}</span></span>
            {a.status === 'scheduled' && <><Button small onClick={() => setMoving(a)}>{t.appointment.reschedule}</Button><Button small kind="quiet" onClick={() => act(() => setStatus(a, name, 'cancelled', t))}>{t.common.cancel}</Button></>}
            <Pill tone={TONE[a.status]}>{t.appointmentStatus[a.status]}</Pill>
          </li>
        ))}
      </ul>
      {moving && <Move a={moving} name={name} onClose={() => setMoving(null)} />}
    </div>
  );
}

/** Each detail is changed where it stands and saves by itself, with what it replaced. */
function Details({ p, onArchive }: { p: PatientRow; onArchive: (archived: boolean) => Promise<unknown> }) {
  const t = useT();
  const { act } = useAct();
  const save = (k: keyof PatientRow) => async (text: string) => {
    try {
      await write('patient_save', { id: p.id, set: { [k]: text }, was: { [k]: p[k] } });
      return true;
    } catch (e) {
      toast(say(e, t), { bad: true });
      return false;
    }
  };
  const short: [keyof PatientRow, string][] = [
    ['full_name', t.patient.name], ['phone', t.patient.phone], ['dob_or_age', t.patient.age], ['blood_group', t.patient.bloodGroup], ['address', t.patient.address], ['area', t.patient.area], ['pincode', t.patient.pincode],
    ['occupation', t.patient.occupation], ['emergency_name', t.patient.emergency], ['emergency_relation', t.patient.relation], ['emergency_phone', `${t.patient.emergency}: ${t.patient.phone.toLowerCase()}`],
  ];
  // The front desk does not get these at all.
  const long = ([['allergies', t.patient.allergies], ['medical_history', t.clinical.medicalHistory], ['family_history', t.clinical.familyHistory], ['past_treatment', t.patient.pastTreatment]] as [keyof PatientRow, string][]).filter(([k]) => p[k] !== undefined);
  return (
    <div>
      <Section>{t.d.details}</Section>
      <dl className="grid grid-cols-[150px_minmax(0,1fr)] items-center gap-x-3">
        {[...long, ...short].map(([k, name]) => (
          <div key={k} className="contents">
            <dt className="text-[13px] text-ink-muted">{name}</dt>
            <dd className="border-t border-rule/60 py-0.5"><AutoText bare multiline={long.some(([x]) => x === k)} value={String(p[k] ?? '')} label={name} placeholder="–" onSave={save(k)} /></dd>
          </div>
        ))}
        <dt className="text-[13px] text-ink-muted">{t.patient.sex}</dt>
        <dd className="flex gap-1.5 border-t border-rule/60 py-1.5">{(['female', 'male', 'other'] as const).map((s) => <Chip key={s} on={p.sex === s} onClick={() => p.sex !== s && void save('sex')(s)}>{t.patient[s]}</Chip>)}</dd>
      </dl>
      <div className="flex items-center justify-between gap-3 pt-3 text-xs text-ink-muted">
        <span>{p.changed_by && fill(t.common.changedBy, { name: p.changed_by, when: ago(new Date(parseHlc(p.hlc).ms).toISOString(), t) })}</span>
        {!p.deleted_at && <Button small kind="remove" onClick={() => act(async () => { await onArchive(true); toast(`${t.patient.archived}. ${fill(t.patient.archiveBody, { name: p.full_name })}`, { undo: () => write('patient_archive', { id: p.id, archived: false }) }); })}>{t.patient.archive}</Button>}
      </div>
    </div>
  );
}
