import React, { useState } from 'react';
import { fill, type Appointment } from '@similia/core';
import { useApp, useData } from '../shell/context';
import { createAppointment, listPatientRows, rescheduleAppointment } from '../db/repository';
import { patientSub } from '../text';
import { Button, Chip, Field, Row, Sheet, T, k } from '../ui/kit';
import { clock, day, pick, weekday } from '../ui/when';
import { View } from 'react-native';

/** The next full quarter of an hour. */
function soon(on?: Date): Date {
  const now = new Date();
  const d = on && on.toDateString() !== now.toDateString() ? new Date(on.getFullYear(), on.getMonth(), on.getDate(), 10) : new Date(Math.ceil((now.getTime() + 60_000) / 900_000) * 900_000);
  return d;
}

export function DateTime({ value, onChange }: { value: Date; onChange: (d: Date) => void }) {
  const { s, locale } = useApp();
  const date = async () => {
    const d = await pick('date', value);
    if (d) onChange(new Date(d.getFullYear(), d.getMonth(), d.getDate(), value.getHours(), value.getMinutes()));
  };
  const time = async () => {
    const d = await pick('time', value);
    if (d) onChange(new Date(value.getFullYear(), value.getMonth(), value.getDate(), d.getHours(), d.getMinutes()));
  };
  return (
    <View style={k.wrap}>
      <Button title={weekday(value, locale)} label={`${s.appointment.date}, ${weekday(value, locale)}`} kind="secondary" onPress={() => void date()} />
      <Button title={clock(value.toISOString())} label={`${s.appointment.time}, ${clock(value.toISOString())}`} kind="secondary" onPress={() => void time()} />
    </View>
  );
}

/** Finds a patient by typing. */
export function PatientPicker({ onPick, onLeave }: { onPick: (id: string, name: string) => void; onLeave: () => void }) {
  const { db, actor, s, nav } = useApp();
  const [query, setQuery] = useState('');
  const { data = [] } = useData(() => listPatientRows(db, actor, query), [db, actor.id, query]);
  return (
    <>
      <Field name={s.appointment.choosePatient} value={query} onChangeText={setQuery} placeholder={s.patient.searchHint} />
      {data.slice(0, 8).map((p) => <Row key={p.id} title={p.full_name} sub={patientSub(p, s)} onPress={() => onPick(p.id, p.full_name)} />)}
      {query && !data.length ? <><T color="inkMuted">{fill(s.patient.noMatch, { query })}</T><Button title={s.patient.new} kind="secondary" onPress={() => { onLeave(); nav.openPatient(null); }} /></> : null}
    </>
  );
}

/** Books a patient, or moves a booking that exists. */
export function BookSheet({ patient, moving, on, onClose }: { patient?: { id: string; name: string }; moving?: Appointment & { patient_name?: string }; on?: Date; onClose: () => void }) {
  const { db, actor, deviceId, s, x, locale, attempt, toast } = useApp();
  const [who, setWho] = useState(patient);
  const [at, setAt] = useState(moving ? new Date(moving.scheduled_at) : soon(on));
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState(15);
  const save = () =>
    attempt(async () => {
      const iso = at.toISOString();
      if (moving) {
        const before = moving.scheduled_at;
        await rescheduleAppointment(db, actor, deviceId, moving.id, iso);
        toast({ text: fill(x.bookedFor, { when: `${day(iso, locale)}, ${clock(iso)}` }), undo: () => rescheduleAppointment(db, actor, deviceId, moving.id, before) });
      } else {
        await createAppointment(db, actor, deviceId, { patientId: who!.id, scheduledAt: iso, reason: reason.trim(), durationMin: minutes });
        toast({ text: fill(x.bookedFor, { when: `${day(iso, locale)}, ${clock(iso)}` }) });
      }
      onClose();
    });
  return (
    <Sheet title={moving ? s.appointment.reschedule : s.appointment.title} sub={who?.name ?? moving?.patient_name} onClose={onClose} closeLabel={s.common.close}>
      {!who && !moving ? (
        <PatientPicker onLeave={onClose} onPick={(id, name) => setWho({ id, name })} />
      ) : (
        <>
          <DateTime value={at} onChange={setAt} />
          {moving ? null : (
            <>
              <View style={k.wrap}>{[15, 30, 45, 60].map((n) => <Chip key={n} role="radio" title={fill(s.appointment.minutes, { n })} on={minutes === n} onPress={() => setMinutes(n)} />)}</View>
              <Field name={`${s.appointment.reason} (${s.common.optional})`} value={reason} onChangeText={setReason} />
            </>
          )}
          <Button title={moving ? s.common.save : s.appointment.book} onPress={save} />
        </>
      )}
    </Sheet>
  );
}
