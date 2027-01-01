import { canMoveAppointment, localDateTime, type AppointmentStatus } from '@similia/core';
import { useState } from 'react';
import { useCommand, useSearch, write } from '../api';
import { clock, day, fill, useT, type Strings } from '../strings';
import type { AppointmentRow, ClinicInfo, Me, PatientRow } from '../types';
import { Button, Chip, Dialog, Empty, Field, inputClass, toast, useAct, Waiting, type Tone } from '../ui';

export const TONE: Record<AppointmentStatus, Tone> = { scheduled: 'neutral', checked_in: 'wait', in_consultation: 'go', completed: 'neutral', cancelled: 'stop', no_show: 'stop' };

/** Changes a status and offers the way back when there is one. */
export async function setStatus(a: { id: string; status: AppointmentStatus }, name: string, to: AppointmentStatus, t: Strings): Promise<void> {
  await write('appointment_status', { id: a.id, to });
  toast(fill(t.d.statusSet, { name, status: t.appointmentStatus[to] }), canMoveAppointment(to, a.status) ? { undo: () => write('appointment_status', { id: a.id, to: a.status }) } : {});
}

function nextSlot(): { date: string; time: string } {
  const d = new Date();
  d.setMinutes(Math.ceil((d.getMinutes() + 1) / 15) * 15, 0, 0);
  return localDateTime(d.toISOString());
}

export function Book({ me, patient, date, onClose }: { me: Me; patient?: { id: string; name: string }; date?: string; onClose: () => void }) {
  const t = useT();
  const info = useCommand<ClinicInfo>('clinic');
  const doctors = info.data?.staff.filter((s) => s.active && s.role !== 'receptionist') ?? [];
  const [who, setWho] = useState(patient);
  const [query, setQuery] = useState('');
  const found = useSearch<{ patients: PatientRow[] }>('patients', who ? null : { query });
  const [slot, setSlot] = useState(() => ({ ...nextSlot(), ...(date ? { date } : {}) }));
  const [minutes, setMinutes] = useState(20);
  const [doctor, setDoctor] = useState('');
  const [reason, setReason] = useState('');
  const { busy, act } = useAct();
  const staffId = doctor || doctors.find((d) => d.id === me.id)?.id || doctors[0]?.id;
  const submit = () => act(async () => {
    const at = new Date(`${slot.date}T${slot.time}`).toISOString();
    await write('appointment_book', { patientId: who!.id, staffId, at, minutes, reason, notes: '' });
    toast(fill(t.d.booked, { when: `${day(at, t)}, ${clock(at, t)}` }));
    onClose();
  });
  return (
    <Dialog title={who ? `${t.appointment.title}: ${who.name}` : t.appointment.title} onClose={onClose}>
      {!who ? (
        <>
          <Field label={t.appointment.choosePatient}>{(p) => <input {...p} autoFocus type="search" value={query} placeholder={t.patient.searchHint} onChange={(e) => setQuery(e.target.value)} className={inputClass} />}</Field>
          <ul className="flex max-h-[320px] flex-col gap-1 overflow-y-auto">
            {found.data?.patients.slice(0, 30).map((p) => (
              <li key={p.id}><button type="button" className="press w-full rounded-lg px-3 py-2 text-left hover:bg-forest-soft" onClick={() => setWho({ id: p.id, name: p.full_name })}><span className="font-medium">{p.full_name}</span> <span className="num text-[13px] text-ink-muted">{p.clinic_uid} · {p.phone}</span></button></li>
            ))}
          </ul>
          {found.data?.patients.length === 0 && <Empty>{query ? fill(t.patient.noMatch, { query }) : t.common.empty}</Empty>}
          {!found.data && <Waiting error={found.error} reload={found.reload} />}
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <When slot={slot} onSlot={setSlot} />
          <div className="flex flex-wrap gap-2">{[10, 20, 30, 45, 60].map((n) => <Chip key={n} on={n === minutes} onClick={() => setMinutes(n)}>{fill(t.appointment.minutes, { n })}</Chip>)}</div>
          {doctors.length > 1 && <fieldset className="flex flex-wrap items-center gap-2"><legend className="pb-1 text-xs font-medium text-ink-muted">{t.d.forDoctor}</legend>{doctors.map((d) => <Chip key={d.id} on={d.id === staffId} onClick={() => setDoctor(d.id)}>{d.name}</Chip>)}</fieldset>}
          <Field label={`${t.appointment.reason} (${t.common.optional.toLowerCase()})`}>{(p) => <input {...p} value={reason} onChange={(e) => setReason(e.target.value)} className={inputClass} />}</Field>
          <div className="flex justify-end gap-2"><Button onClick={onClose}>{t.common.cancel}</Button><Button type="submit" kind="primary" busy={busy} disabled={!slot.date || !slot.time || !staffId}>{t.appointment.book}</Button></div>
        </form>
      )}
    </Dialog>
  );
}

function When({ slot, onSlot }: { slot: { date: string; time: string }; onSlot: (s: { date: string; time: string }) => void }) {
  const t = useT();
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t.appointment.date}>{(p) => <input {...p} type="date" required value={slot.date} onChange={(e) => onSlot({ ...slot, date: e.target.value })} className={`num ${inputClass}`} />}</Field>
      <Field label={t.appointment.time}>{(p) => <input {...p} type="time" required step={300} value={slot.time} onChange={(e) => onSlot({ ...slot, time: e.target.value })} className={`num ${inputClass}`} />}</Field>
    </div>
  );
}

export function Move({ a, name, onClose }: { a: Pick<AppointmentRow, 'id' | 'scheduled_at'>; name: string; onClose: () => void }) {
  const t = useT();
  const [slot, setSlot] = useState(localDateTime(a.scheduled_at));
  const { busy, act } = useAct();
  return (
    <Dialog title={`${t.appointment.reschedule}: ${name}`} onClose={onClose}>
      <form className="flex flex-col gap-4" onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          const at = new Date(`${slot.date}T${slot.time}`).toISOString();
          await write('appointment_move', { id: a.id, at });
          toast(fill(t.d.moved, { when: `${day(at, t)}, ${clock(at, t)}` }), { undo: () => write('appointment_move', { id: a.id, at: a.scheduled_at }) });
          onClose();
        });
      }}>
        <When slot={slot} onSlot={setSlot} />
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t.common.cancel}</Button><Button type="submit" kind="primary" busy={busy} disabled={!slot.date || !slot.time}>{t.common.save}</Button></div>
      </form>
    </Dialog>
  );
}
