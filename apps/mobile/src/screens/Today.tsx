import React, { useEffect, useState } from 'react';
import { AppState, Linking, View } from 'react-native';
import { CalendarPlus, ChevronLeft, ChevronRight, EllipsisVertical, Phone } from 'lucide-react-native';
import { canAccess, canMoveAppointment, fill, formatInr, localDayRange, type AppointmentStatus } from '@similia/core';
import { useApp, useData } from '../shell/context';
import { closeReminder, getPatient, listAppointments, listDueFollowups, listPendingFees, openVisit, updateAppointmentStatus, type AppointmentRow } from '../db/repository';
import { Button, Card, Chips, Empty, Header, IconButton, Notice, Page, Pill, Press, Rise, Row, Section, Sheet, T, Waiting, k, type Tone } from '../ui/kit';
import { clock, day, inDays, weekday } from '../ui/when';
import { BookSheet } from './Book';

const TONE: Record<AppointmentStatus, Tone> = { scheduled: 'neutral', checked_in: 'wait', in_consultation: 'go', completed: 'neutral', cancelled: 'stop', no_show: 'stop' };
const OPEN: readonly AppointmentStatus[] = ['checked_in', 'in_consultation'];
const ENDED: readonly AppointmentStatus[] = ['completed', 'cancelled', 'no_show'];

export function Today() {
  const { db, actor, deviceId, s, x, locale, nav, attempt, toast } = useApp();
  const [offset, setOffset] = useState(0);
  const [today, setToday] = useState(() => new Date().toDateString());
  const [filter, setFilter] = useState<'all' | 'waiting' | 'done'>('all');
  const [booking, setBooking] = useState(false);
  const [moving, setMoving] = useState<AppointmentRow | null>(null);
  const [menu, setMenu] = useState<AppointmentRow | null>(null);
  const [owing, setOwing] = useState(false);
  // A phone left on overnight must not go on showing yesterday.
  useEffect(() => {
    const check = () => setToday(new Date().toDateString());
    const sub = AppState.addEventListener('change', check);
    const timer = setInterval(check, 60_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, []);

  const date = inDays(offset, new Date(today));
  const range = localDayRange(date);
  const list = useData(() => listAppointments(db, actor, range.from, range.to), [db, actor.id, range.from]);
  const due = useData(() => listDueFollowups(db, actor, localDayRange(new Date(today)).to), [db, actor.id, today]);
  const fees = useData(() => listPendingFees(db, actor), [db, actor.id]);
  const treats = canAccess(actor.role, 'visits_clinical');

  const move = (a: AppointmentRow, to: AppointmentStatus) =>
    attempt(async () => {
      await updateAppointmentStatus(db, actor, deviceId, a.id, to);
      setMenu(null);
      // Offered only where the way back is one of the allowed moves.
      if (canMoveAppointment(to, a.status)) toast({ text: `${a.patient_name}: ${s.appointmentStatus[to]}`, undo: () => updateAppointmentStatus(db, actor, deviceId, a.id, a.status) });
    });
  const start = (a: AppointmentRow) =>
    attempt(async () => {
      if (a.status !== 'in_consultation') await updateAppointmentStatus(db, actor, deviceId, a.id, 'in_consultation');
      nav.openPatient(a.patient_id, [{ kind: 'visit', visitId: await openVisit(db, actor, deviceId, a.patient_id, a.id) }]);
    });
  const call = (patientId: string) =>
    attempt(async () => {
      const p = await getPatient(db, actor, patientId);
      if (p?.phone) await Linking.openURL(`tel:${p.phone.replace(/[^\d+]/g, '')}`);
      else nav.openPatient(patientId);
    });

  const rows = (list.data ?? []).filter((a) => (filter === 'all' ? true : filter === 'waiting' ? OPEN.includes(a.status) : ENDED.includes(a.status)));
  const count = (which: readonly AppointmentStatus[]) => (list.data ?? []).filter((a) => which.includes(a.status)).length;
  const startOfToday = localDayRange(new Date(today)).from;
  const overdue = (due.data ?? []).filter((r) => r.due_at < startOfToday);
  const dueToday = (due.data ?? []).filter((r) => r.due_at >= startOfToday);

  const action = (a: AppointmentRow) =>
    a.status === 'scheduled' ? <Button title={s.today.markArrived} kind="secondary" onPress={() => move(a, 'checked_in')} />
    : a.status === 'checked_in' && treats ? <Button title={s.today.start} onPress={() => start(a)} />
    : a.status === 'in_consultation' ? (treats ? <Button title={s.patient.openExisting} onPress={() => start(a)} /> : <Button title={s.today.finish} kind="secondary" onPress={() => move(a, 'completed')} />)
    : null;

  const followUps = (title: string, items: typeof overdue, late: boolean) =>
    items.length ? (
      <>
        <Section>{`${title} (${items.length})`}</Section>
        {items.map((r) => (
          <Rise key={r.id}>
            <Card>
              <Press onPress={() => nav.openPatient(r.patient_id)} label={r.patient_name} style={{ minHeight: 44, borderRadius: 8 }}>
                <T size={16} weight="medium">{r.patient_name}</T>
                <T size={13} color={late ? 'amber' : 'inkMuted'}>{late ? fill(s.today.wasDue, { date: day(r.due_at, locale) }) : s.followUp.dueToday}</T>
              </Press>
              <View style={k.wrap}>
                <Button title={s.today.call} icon={Phone} kind="secondary" label={`${s.today.call}, ${r.patient_name}`} onPress={() => call(r.patient_id)} />
                <Button title={s.followUp.markDone} kind="plain" label={`${s.followUp.markDone}, ${r.patient_name}`} onPress={() => attempt(() => closeReminder(db, actor, deviceId, r.id))} />
              </View>
            </Card>
          </Rise>
        ))}
      </>
    ) : null;

  return (
    <Page
      header={
        <>
          <Header title={offset === 0 ? s.tabs.today : weekday(date, locale)} sub={`${offset === 0 ? `${weekday(date, locale)} · ` : ''}${fill(s.today.booked, { n: list.data?.length ?? 0 })}`}
            right={<Button title={s.appointment.book} icon={CalendarPlus} kind="secondary" onPress={() => setBooking(true)} />} />
          <View style={[k.row, { paddingHorizontal: 12, paddingBottom: 6 }]}>
            <IconButton icon={ChevronLeft} label={x.previousDay} onPress={() => setOffset(offset - 1)} />
            {offset ? <Button title={s.common.today} kind="plain" onPress={() => setOffset(0)} /> : null}
            <IconButton icon={ChevronRight} label={x.nextDay} onPress={() => setOffset(offset + 1)} />
          </View>
        </>
      }
    >
      {list.error ? <Notice tone="stop" text={list.error} action={s.common.tryAgain} onAction={list.reload} /> : null}
      {list.data?.length ? (
        <Chips value={filter} onChange={(f) => f && setFilter(f)}
          options={[['all', `${s.today.all} ${list.data.length}`], ['waiting', `${s.today.waiting} ${count(OPEN)}`], ['done', `${s.today.done} ${count(ENDED)}`]]} />
      ) : null}
      {!list.data && !list.error ? <Waiting /> : null}
      {rows.map((a) => (
        <Rise key={a.id}>
          <Card>
            <View style={[k.row, { gap: 12 }]}>
              <T weight="medium" color="inkMuted" digits>{clock(a.scheduled_at)}</T>
              <Press onPress={() => nav.openPatient(a.patient_id)} label={a.patient_name} style={{ flex: 1, minHeight: 48, borderRadius: 8 }}>
                <T size={16} weight="medium">{a.patient_name}</T>
                {a.reason ? <T size={13} color="inkMuted">{a.reason}</T> : null}
              </Press>
              <IconButton icon={EllipsisVertical} label={fill(x.moreFor, { name: a.patient_name })} color="inkMuted" onPress={() => setMenu(a)} />
            </View>
            <View style={[k.wrap, { alignItems: 'center', justifyContent: 'space-between' }]}>
              <Pill text={s.appointmentStatus[a.status]} tone={TONE[a.status]} />
              {action(a)}
            </View>
          </Card>
        </Rise>
      ))}
      {list.data && !list.data.length ? <Empty title={offset ? s.common.empty : s.today.none} body={s.today.walkIns} action={s.appointment.title} onAction={() => setBooking(true)} /> : null}
      {offset === 0 ? followUps(s.today.overdue, overdue, true) : null}
      {offset === 0 ? followUps(s.followUp.dueToday, dueToday, false) : null}
      {offset === 0 && fees.data?.length ? (
        <>
          <Section>{s.fee.whoOwes}</Section>
          <Row title={formatInr(fees.data.reduce((sum, f) => sum + f.pending_paise, 0))} sub={fees.data.slice(0, 3).map((f) => f.patient_name).join(', ')} onPress={() => setOwing(true)} />
        </>
      ) : null}

      {booking ? <BookSheet on={date} onClose={() => setBooking(false)} /> : null}
      {moving ? <BookSheet moving={moving} onClose={() => setMoving(null)} /> : null}
      {menu ? (
        <Sheet title={menu.patient_name} sub={`${clock(menu.scheduled_at)} · ${s.appointmentStatus[menu.status]}`} onClose={() => setMenu(null)} closeLabel={s.common.close}>
          {menu.status === 'scheduled' ? <Button title={s.appointment.reschedule} kind="secondary" onPress={() => { setMoving(menu); setMenu(null); }} /> : null}
          {canMoveAppointment(menu.status, 'no_show') ? <Button title={s.today.noShow} kind="secondary" onPress={() => move(menu, 'no_show')} /> : null}
          {menu.status === 'cancelled' || menu.status === 'no_show' || menu.status === 'checked_in' ? <Button title={s.today.putBack} kind="secondary" onPress={() => move(menu, 'scheduled')} /> : null}
          {menu.status === 'in_consultation' ? <Button title={s.today.putBack} kind="secondary" onPress={() => move(menu, 'checked_in')} /> : null}
          {canMoveAppointment(menu.status, 'cancelled') ? <Button title={s.appointment.cancel} kind="danger" onPress={() => move(menu, 'cancelled')} /> : null}
          <Button title={s.patient.openExisting} kind="plain" onPress={() => { setMenu(null); nav.openPatient(menu.patient_id); }} />
        </Sheet>
      ) : null}
      {owing ? (
        <Sheet title={s.fee.whoOwes} onClose={() => setOwing(false)} closeLabel={s.common.close}>
          {fees.data?.map((f) => <Row key={f.patient_id} title={f.patient_name} pill={fill(s.fee.due, { amount: formatInr(f.pending_paise) })} tone="wait" onPress={() => { setOwing(false); nav.openPatient(f.patient_id, [{ kind: 'fees' }]); }} />)}
        </Sheet>
      ) : null}
    </Page>
  );
}
