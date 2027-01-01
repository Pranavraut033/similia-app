import React, { useState } from 'react';
import { View } from 'react-native';
import { CalendarPlus, Mic, Pencil, Stethoscope } from 'lucide-react-native';
import { canAccess, fill, formatInr } from '@similia/core';
import { useApp, useData, useLayout } from '../shell/context';
import { symptomTexts, readSymptoms } from '../case/lines';
import { getPatient, getPatientFeeBalance, listFeeEntries, listPatientAppointments, listPrescriptions, listRecordings, listVisits, openVisit, setPatientArchived, setVisitArchived } from '../db/repository';
import { patientSub } from '../text';
import { Button, Card, Confirm, Empty, Header, IconButton, Notice, Page, Pill, Press, Row, Section, T, Waiting, k } from '../ui/kit';
import { clock, day } from '../ui/when';
import { BookSheet } from './Book';

export function Chart({ patientId }: { patientId: string }) {
  const { db, actor, deviceId, s, x, locale, nav, attempt, toast } = useApp();
  const { wide } = useLayout();
  const treats = canAccess(actor.role, 'visits_clinical');
  const [booking, setBooking] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const patient = useData(() => getPatient(db, actor, patientId), [db, actor.id, patientId]);
  const fee = useData(async () => ({ balance: await getPatientFeeBalance(db, actor, patientId), last: (await listFeeEntries(db, actor, patientId)).find((e) => e.entry_type === 'payment' && !e.reversed && !e.reverses_id) }), [db, actor.id, patientId]);
  const coming = useData(() => listPatientAppointments(db, actor, patientId, new Date(new Date().setHours(0, 0, 0, 0)).toISOString()), [db, actor.id, patientId]);
  // For the front desk these are never asked for, not just hidden.
  const clinical = useData(
    async () => (treats ? { visits: await listVisits(db, actor, patientId), rx: await listPrescriptions(db, actor, patientId), recs: await listRecordings(db, actor, patientId) } : null),
    [db, actor.id, treats, patientId],
  );

  const p = patient.data;
  if (patient.data === undefined) return patient.error ? <Notice tone="stop" text={patient.error} /> : <Waiting />;
  if (!p) return <Empty title={s.common.empty} action={s.common.back} onAction={() => nav.openPatient(null)} />;

  const visit = (record = false) =>
    attempt(async () => {
      const visitId = await openVisit(db, actor, deviceId, patientId);
      nav.push({ kind: 'visit', visitId, ...(record ? { record: true } : {}) });
    });
  const pending = fee.data?.balance.pendingPaise ?? 0;
  const archive = (archived: boolean) =>
    attempt(async () => {
      await setPatientArchived(db, actor, deviceId, patientId, archived);
      if (archived) {
        nav.openPatient(null);
        toast({ text: s.patient.archived, undo: () => setPatientArchived(db, actor, deviceId, patientId, false) });
      }
    });

  return (
    <Page header={<Header title={p.full_name} sub={[patientSub(p, s), p.blood_group].filter(Boolean).join(' · ')} onBack={wide ? undefined : nav.back} backLabel={s.common.back} right={<IconButton icon={Pencil} label={s.common.edit} onPress={() => nav.push({ kind: 'edit' })} />} />}>
      {p.deleted_at ? <Notice text={s.patient.archived} action={s.patient.bringBack} onAction={() => archive(false)} /> : null}
      <View style={k.wrap}>
        {treats ? <Button title={s.visit.new} icon={Stethoscope} onPress={() => visit()} /> : null}
        {treats ? <Button title={x.record} icon={Mic} kind="secondary" onPress={() => visit(true)} /> : null}
        <Button title={treats ? s.appointment.book : s.appointment.title} icon={CalendarPlus} kind={treats ? 'secondary' : 'primary'} onPress={() => setBooking(true)} />
      </View>
      {treats && p.allergies ? <Card tone="stop"><T weight="medium" color="danger">{`${s.patient.allergies}: ${p.allergies}`}</T></Card> : null}
      {p.phone ? <Row title={s.patient.phone} right={<T digits selectable>{p.phone}</T>} /> : null}
      <Row title={s.fee.balance} sub={fee.data?.last ? `${s.fee.payment} ${formatInr(fee.data.last.amount_paise)} · ${day(fee.data.last.recorded_at, locale)}` : undefined}
        pill={pending > 0 ? fill(s.fee.due, { amount: formatInr(pending) }) : pending < 0 ? fill(s.fee.credit, { amount: formatInr(-pending) }) : s.fee.settled} tone={pending > 0 ? 'wait' : 'go'}
        onPress={() => nav.push({ kind: 'fees' })} />
      {coming.data?.map((a) => (
        <Row key={a.id} title={fill(x.bookedFor, { when: `${day(a.scheduled_at, locale)}, ${clock(a.scheduled_at)}` })} pill={s.appointmentStatus[a.status]}
          sub={[a.reason, a.moved_from && fill(s.appointment.movedFrom, { when: `${day(a.moved_from, locale)}, ${clock(a.moved_from)}` })].filter(Boolean).join(' · ')} />
      ))}
      {treats ? (
        <>
          <Row title={s.patient.history} sub={[p.medical_history, p.family_history, p.past_treatment].filter(Boolean).join(' · ') || s.visit.notNoted} onPress={() => nav.push({ kind: 'history' })} />
          {clinical.data?.recs.length ? <Row title={x.recordings} sub={String(clinical.data.recs.length)} onPress={() => nav.push({ kind: 'recordings' })} /> : null}
          <Section>{s.patient.visits}</Section>
          {clinical.error ? <Notice tone="stop" text={clinical.error} /> : null}
          {clinical.data && !clinical.data.visits.length ? <T color="inkMuted">{x.noVisits}</T> : null}
          {clinical.data?.visits.map((v) => {
            const lines = symptomTexts(readSymptoms(v.symptoms_json));
            const rx = clinical.data!.rx.find((r) => r.visit_id === v.id && !r.replaced);
            const recs = clinical.data!.recs.filter((r) => r.visit_id === v.id).length;
            const empty = !lines.length && !rx && !recs && !v.chief_complaints && !v.diagnosis && !v.progress_notes;
            return (
              <Card key={v.id}>
                <Press onPress={() => nav.push({ kind: 'visit', visitId: v.id })} label={`${day(v.visit_date, locale)}, ${lines[0] ?? ''}`} style={{ borderRadius: 8, minHeight: 48 }}>
                  <View style={{ gap: 6 }}>
                    <View style={[k.row, { gap: 8 }]}>
                      <T size={13} color="inkMuted" digits style={{ flex: 1 }}>{`${day(v.visit_date, locale)} · ${v.visit_type === 'initial_case' ? s.visit.first : s.visit.followUp}`}</T>
                      {v.closed_at ? null : <Pill text={s.appointmentStatus.in_consultation} tone="go" />}
                    </View>
                    {v.chief_complaints ? <T>{v.chief_complaints}</T> : null}
                    {lines.length ? <T lines={3}>{lines.slice(0, 3).join('\n')}</T> : null}
                    {rx ? <T size={14} weight="medium" color="amber">{rx.items.map((i) => `${i.remedy_name} ${i.potency}`).join(', ')}</T> : null}
                    {recs || v.next_followup_at ? <T size={13} color="forest">{[recs ? `${x.recordings}: ${recs}` : '', v.next_followup_at ? `${s.visit.seeAgain} ${day(v.next_followup_at, locale)}` : ''].filter(Boolean).join(' · ')}</T> : null}
                  </View>
                </Press>
                {empty ? <View style={k.wrap}><Button title={x.removeVisit} kind="plain" onPress={() => attempt(async () => { await setVisitArchived(db, actor, deviceId, v.id, true); toast({ text: x.visitArchived, undo: () => setVisitArchived(db, actor, deviceId, v.id, false) }); })} /></View> : null}
              </Card>
            );
          })}
        </>
      ) : null}
      {p.deleted_at ? null : <Button title={s.patient.archive} kind="plain" onPress={() => setArchiving(true)} />}
      {booking ? <BookSheet patient={{ id: p.id, name: p.full_name }} onClose={() => setBooking(false)} /> : null}
      {archiving ? <Confirm title={s.patient.archive} body={fill(s.patient.archiveBody, { name: p.full_name })} yes={s.patient.archive} no={s.common.cancel} onYes={() => archive(true)} onClose={() => setArchiving(false)} /> : null}
    </Page>
  );
}
