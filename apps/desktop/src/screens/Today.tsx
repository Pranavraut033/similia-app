import { localDateTime, localDayRange, type AppointmentStatus } from '@similia/core';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCommand, usePulse } from '../api';
import { clock, day, fill, longDay, useT } from '../strings';
import { isDoctor, type AppointmentRow, type FollowUpRow, type Go, type Me, type Place } from '../types';
import { Button, Chip, Column, cx, Empty, IconButton, Note, Pill, Section, useAct, Waiting } from '../ui';
import { useSlide } from '../motion';
import { Book, Move, setStatus, TONE } from './Booking';
import { PatientPane } from './Patients';

const WAITING: AppointmentStatus[] = ['checked_in', 'in_consultation'];

export function Today({ me, place, go }: { me: Me; place: Place; go: Go }) {
  const t = useT();
  const [date, setDate] = useState(() => new Date());
  const [filter, setFilter] = useState<'all' | 'waiting' | 'done'>('all');
  const [booking, setBooking] = useState(false);
  const [moving, setMoving] = useState<AppointmentRow | null>(null);
  const range = useMemo(() => localDayRange(date), [date]);
  const today = localDayRange(new Date());
  const isToday = range.from === today.from;
  const list = useCommand<AppointmentRow[]>('appointments', range);
  const due = useCommand<FollowUpRow[]>('followups', { until: today.from });
  const { lastBackupAt } = usePulse();
  const box = useRef<HTMLUListElement>(null);
  const all = list.data ?? [];
  const shown = all.filter((a) => filter === 'all' || (filter === 'waiting' ? WAITING.includes(a.status) : a.status === 'completed'));
  useSlide(box, shown.map((a) => a.id + a.status).join());
  useEffect(() => {
    // Left open overnight, "Today" becomes the new day by itself.
    const timer = setInterval(() => isToday && localDayRange(new Date()).from !== range.from && setDate(new Date()), 30_000);
    return () => clearInterval(timer);
  }, [isToday, range.from]);
  const step = (n: number) => setDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() + n));
  const backupDays = lastBackupAt ? Math.floor((Date.now() - Date.parse(lastBackupAt)) / 86_400_000) : null;
  const count = (s: AppointmentStatus[]) => all.filter((a) => s.includes(a.status)).length;

  return (
    <div className="grid h-full grid-cols-[272px_minmax(0,1fr)] max-[760px]:grid-cols-[220px_minmax(0,1fr)]">
      <Column
        className="border-r border-rule py-5 pr-3 pl-5"
        title={isToday ? t.tabs.today : day(range.from, t)}
        sub={longDay(date, t)}
        action={<Button small kind="primary" onClick={() => setBooking(true)}><Plus aria-hidden className="size-4" />{t.appointment.book}</Button>}
      >
        <div className="flex items-center gap-1">
          <IconButton label={t.d.previousDay} onClick={() => step(-1)}><ChevronLeft className="size-4" /></IconButton>
          <IconButton label={t.d.nextDay} onClick={() => step(1)}><ChevronRight className="size-4" /></IconButton>
          {!isToday && <Button small kind="quiet" onClick={() => setDate(new Date())}>{t.d.allDates}</Button>}
          {isToday && <span className="num pl-1 text-[13px] text-ink-muted">{fill(t.today.booked, { n: all.filter((a) => a.status !== 'cancelled').length })}</span>}
        </div>
        {all.length > 3 && (
          <div className="flex flex-wrap gap-1.5">
            <Chip on={filter === 'all'} onClick={() => setFilter('all')}>{t.today.all} {all.length}</Chip>
            <Chip on={filter === 'waiting'} onClick={() => setFilter('waiting')}>{t.today.waiting} {count(WAITING)}</Chip>
            <Chip on={filter === 'done'} onClick={() => setFilter('done')}>{t.today.done} {count(['completed'])}</Chip>
          </div>
        )}
        {!list.data ? <Waiting error={list.error} reload={list.reload} /> : shown.length === 0 ? <Empty>{t.today.none}<br /><span className="text-[13px]">{t.today.walkIns}</span></Empty> : (
          <ul ref={box} className="flex flex-col gap-2">
            {shown.map((a) => <Row key={a.id} a={a} on={a.patient_id === place.patientId} doctor={isDoctor(me)} onOpen={() => go('today', { id: a.patient_id, name: a.patient_name })} onMove={() => setMoving(a)} />)}
          </ul>
        )}
        {isToday && !!due.data?.length && (
          <>
            <Section right={<Button small kind="quiet" onClick={() => go('followUps')}>{t.today.all}</Button>}>{t.today.overdue} ({due.data.length})</Section>
            <ul className="flex flex-col gap-1">
              {due.data.slice(0, 3).map((r) => (
                <li key={r.id}><button type="button" onClick={() => go('today', { id: r.patient_id, name: r.patient_name })} className="press w-full rounded-lg px-2 py-1.5 text-left hover:bg-paper-alt"><span className="block font-medium">{r.patient_name}</span><span className="num block text-[13px] text-ink-muted">{fill(t.today.wasDue, { date: day(r.due_at, t) })} · {r.patient_phone || '–'}</span></button></li>
              ))}
            </ul>
          </>
        )}
        {me.role === 'admin_doctor' && (backupDays === null || backupDays >= 7) && (
          <Note><button type="button" className="text-left underline underline-offset-2" onClick={() => go('backup')}>{backupDays === null ? `${t.backup.never}. ${t.backup.why}` : fill(t.d.oldBackup, { n: backupDays })}</button></Note>
        )}
      </Column>
      <PatientPane me={me} place={place} go={go} empty={t.d.noneSelected} />
      {booking && <Book me={me} date={isToday ? undefined : localDateTime(range.from).date} onClose={() => setBooking(false)} />}
      {moving && <Move a={moving} name={moving.patient_name} onClose={() => setMoving(null)} />}
    </div>
  );
}

function Row({ a, on, doctor, onOpen, onMove }: { a: AppointmentRow; on: boolean; doctor: boolean; onOpen: () => void; onMove: () => void }) {
  const t = useT();
  const { busy, act } = useAct();
  const to = (s: AppointmentStatus) => act(() => setStatus(a, a.patient_name, s, t));
  // The one thing that usually comes next. Finishing a case is done on its page, by closing the visit.
  const next: [string, AppointmentStatus] | null =
    a.status === 'scheduled' ? [t.today.markArrived, 'checked_in']
    : a.status === 'checked_in' && doctor ? [t.today.start, 'in_consultation']
    : a.status === 'in_consultation' ? [t.today.finish, 'completed']
    : a.status === 'cancelled' || a.status === 'no_show' ? [t.today.putBack, 'scheduled'] : null;
  const more: [string, () => void][] = a.status === 'scheduled'
    ? [[t.appointment.reschedule, onMove], [t.today.noShow, () => to('no_show')], [t.appointment.cancel, () => to('cancelled')]]
    : a.status === 'checked_in' ? [[t.appointment.reschedule, onMove], [t.appointment.cancel, () => to('cancelled')], [t.today.putBack, () => to('scheduled')]] : [];
  return (
    <li data-slide={a.id} className={cx('rounded-[10px] border bg-surface transition-colors', on ? 'border-forest ring-1 ring-forest' : 'border-rule hover:border-ink-muted')}>
      <button type="button" onClick={onOpen} aria-current={on ? 'true' : undefined} className="press block w-full rounded-t-[10px] px-3 pt-2.5 pb-1.5 text-left">
        <span className="flex items-center justify-between gap-2"><span className="num text-[13px] text-ink-muted">{clock(a.scheduled_at, t)}</span><Pill tone={TONE[a.status]}>{t.appointmentStatus[a.status]}</Pill></span>
        <span className="block truncate text-base font-medium">{a.patient_name}</span>
        {a.reason && <span className="block truncate text-[13px] text-ink-muted">{a.reason}</span>}
        {a.moved_from && <span className="num block text-xs text-ink-muted">{fill(t.appointment.movedFrom, { when: `${day(a.moved_from, t)}, ${clock(a.moved_from, t)}` })}</span>}
      </button>
      {(next || more.length > 0) && (
        <div className="flex items-center gap-1 px-2 pb-2">
          {next && <Button small busy={busy} kind={next[1] === 'in_consultation' ? 'primary' : 'secondary'} onClick={() => { void to(next[1]); if (next[1] === 'in_consultation') onOpen(); }}>{next[0]}</Button>}
          {more.length > 0 && (
            <select aria-label={t.visit.more} value="" onChange={(e) => more[Number(e.target.value)]?.[1]()} className="h-8 w-[74px] rounded-lg border border-transparent bg-transparent px-1 text-[13px] text-ink-muted hover:bg-paper-alt">
              <option value="" hidden>{t.visit.more}</option>
              {more.map(([name], i) => <option key={name} value={i}>{name}</option>)}
            </select>
          )}
        </div>
      )}
    </li>
  );
}
