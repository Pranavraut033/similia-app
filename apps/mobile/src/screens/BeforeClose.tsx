import React, { useRef, useState } from 'react';
import { PermissionsAndroid, View } from 'react-native';
import { fill, formatInr } from '@similia/core';
import { useApp, useBack, useData } from '../shell/context';
import { notNoted, readSymptoms } from '../case/lines';
import { addFeeEntry, closeVisit, getPatient, listFeeEntries, listPrescriptions, listVisits, reopenVisit, reverseFeeEntry, setFollowup, usualCharges } from '../db/repository';
import { withSystemUi } from '../security/system-ui';
import { getPairedHub, runSync } from '../sync/client';
import { Button, Card, Chip, Field, Header, Page, Row, Section, T, Waiting, k } from '../ui/kit';
import { day, inDays, pick } from '../ui/when';
import { paise } from './Fees';
import { filedName } from './Line';

/** What is easy to forget, on one page. Nothing here is required. */
export function BeforeClose({ patientId, visitId }: { patientId: string; visitId: string }) {
  const { db, actor, deviceId, s, x, locale, nav, attempt, toast } = useApp();
  const patient = useData(() => getPatient(db, actor, patientId), [db, actor.id, patientId]);
  const visit = useData(async () => (await listVisits(db, actor, patientId)).find((v) => v.id === visitId) ?? null, [db, actor.id, visitId]);
  const rx = useData(async () => (await listPrescriptions(db, actor, patientId)).find((r) => r.visit_id === visitId && !r.replaced) ?? null, [db, actor.id, visitId]);
  const charges = useData(async () => (await listFeeEntries(db, actor, patientId)).filter((e) => e.visit_id === visitId && e.entry_type === 'charge' && !e.reversed && !e.reverses_id), [db, actor.id, visitId]);
  const usual = useData(() => usualCharges(db, actor), [db, actor.id]);
  const [other, setOther] = useState<string | null>(null);
  const [free, setFree] = useState(false);
  const charging = useRef(false);
  useBack(() => (other === null ? false : (setOther(null), true)));

  if (!visit.data || !patient.data) return <Waiting />;
  const v = visit.data;
  const symptoms = readSymptoms(v.symptoms_json);
  const missing: string[] = notNoted(symptoms, ['appetite', 'stool', 'urine', 'thermal']).map((f) => filedName(f, s));
  if (!patient.data.past_treatment) missing.push(s.patient.pastTreatment);

  const again = (at: Date | null) =>
    attempt(async () => {
      await setFollowup(db, actor, deviceId, visitId, at?.toISOString() ?? null);
      // Asked here, where it is clear what the notice is for. A no changes nothing else.
      if (at) await withSystemUi(() => PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS')).catch(() => {});
    });
  const next = v.next_followup_at;
  const isDay = (d: Date) => !!next && new Date(next).toDateString() === d.toDateString();
  const now = new Date();
  const options = [[s.visit.week1, inDays(7)], [s.visit.weeks2, inDays(14)], [s.visit.month1, new Date(now.getFullYear(), now.getMonth() + 1, now.getDate(), 12)]] as const;
  // Two quick taps are one charge.
  const charge = async (amountPaise: number) => {
    if (charging.current) return;
    charging.current = true;
    await attempt(async () => {
      const id = await addFeeEntry(db, actor, deviceId, { patientId, visitId, entryType: 'charge', amountPaise, paymentMode: 'none' });
      setOther(null);
      setFree(false);
      toast({ text: fill(x.charged, { amount: formatInr(amountPaise) }), undo: () => reverseFeeEntry(db, actor, deviceId, id) });
    });
    charging.current = false;
  };
  const close = () =>
    attempt(async () => {
      await closeVisit(db, actor, deviceId, visitId);
      nav.openPatient(patientId);
      toast({ text: x.visitClosed, undo: () => reopenVisit(db, actor, deviceId, visitId) });
      if (await getPairedHub()) runSync(db).catch(() => {});
    });
  const amount = other ? paise(other) : null;

  return (
    <Page header={<Header title={s.visit.beforeClose} sub={patient.data.full_name} onBack={nav.back} backLabel={s.common.back} />}
      footer={rx.data ? <Button title={s.visit.close} onPress={close} /> : <><Button title={x.prescribe} onPress={() => nav.push({ kind: 'rx', visitId })} /><Button title={s.visit.closeWithoutRx} kind="secondary" onPress={close} /></>}>
      {missing.length ? <Card><T size={14} weight="bold">{s.visit.notNoted}</T><T color="inkMuted">{missing.join(' · ')}</T></Card> : null}
      {rx.data ? <Row title={rx.data.items.map((i) => `${i.remedy_name} ${i.potency}`).join(', ')} sub={s.rx.title} onPress={() => nav.push({ kind: 'rx', visitId })} /> : null}

      <Section>{s.visit.seeAgain}</Section>
      <View style={k.wrap}>
        {options.map(([title, d]) => <Chip key={title} title={title} on={isDay(d)} onPress={() => void again(isDay(d) ? null : d)} />)}
        <Chip title={next && !options.some(([, d]) => isDay(d)) ? day(next, locale) : s.visit.pickDate} on={!!next && !options.some(([, d]) => isDay(d))}
          onPress={() => void pick('date', next ? new Date(next) : inDays(7), new Date()).then((d) => d && again(inDays(0, d)))} />
      </View>
      {next ? <T size={14} color="forest" live>{day(next, locale)}</T> : null}

      <Section>{x.feeNow}</Section>
      {charges.data?.map((e) => <T key={e.id} weight="medium" digits>{fill(x.charged, { amount: formatInr(e.amount_paise) })}</T>)}
      {charges.data?.length ? null : (
        <View style={k.wrap}>
          {usual.data?.map((p) => <Chip key={p} title={formatInr(p)} onPress={() => void charge(p)} />)}
          <Chip title={usual.data?.length ? x.amountOther : s.fee.charge} on={other !== null} onPress={() => setOther(other === null ? '' : null)} />
          <Chip title={s.fee.noCharge} on={free} onPress={() => setFree(!free)} />
        </View>
      )}
      {other !== null ? <><Field name={s.fee.amount} autoFocus keyboardType="decimal-pad" value={other} onChangeText={setOther} /><Button title={s.fee.charge} disabled={!amount} onPress={() => charge(amount!)} /></> : null}
      <Button title={s.clinical.fees} kind="plain" onPress={() => nav.push({ kind: 'fees', visitId })} />
    </Page>
  );
}
