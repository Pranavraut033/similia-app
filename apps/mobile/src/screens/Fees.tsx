import React, { useState } from 'react';
import { View } from 'react-native';
import { fill, formatInr, parseRupeesToPaise, type FeeEntryType, type PaymentMode } from '@similia/core';
import { useApp, useData, useDraft } from '../shell/context';
import { addFeeEntry, getPatient, getPatientFeeBalance, listFeeEntries, reverseFeeEntry } from '../db/repository';
import { Button, Card, Chips, Field, Header, Notice, Page, Rise, Section, T, k } from '../ui/kit';
import { day } from '../ui/when';

export const paise = (text: string): number | null => {
  try {
    return parseRupeesToPaise(text);
  } catch {
    return null;
  }
};

export function Fees({ patientId, visitId }: { patientId: string; visitId?: string }) {
  const { db, actor, deviceId, s, x, locale, nav, attempt, toast } = useApp();
  const patient = useData(() => getPatient(db, actor, patientId), [db, actor.id, patientId]);
  const balance = useData(() => getPatientFeeBalance(db, actor, patientId), [db, actor.id, patientId]);
  const entries = useData(() => listFeeEntries(db, actor, patientId), [db, actor.id, patientId]);
  const draft = useDraft('fee:' + patientId, patientId, { type: 'payment' as FeeEntryType, amount: '', mode: null as PaymentMode | null, note: '' });
  const [reversing, setReversing] = useState<string | null>(null);
  const v = draft.value;
  const amount = paise(v.amount);
  const moves = v.type === 'payment' || v.type === 'refund';
  const pending = balance.data?.pendingPaise ?? 0;
  const admin = actor.role === 'admin_doctor';
  const names = { payment: s.fee.payment, charge: s.fee.charge, refund: s.fee.refund, waiver: s.fee.waiver };
  const modes = { cash: s.fee.cash, upi: s.fee.upi, card: s.fee.card, other: s.fee.other, none: '' };

  const add = () =>
    attempt(async () => {
      const id = await addFeeEntry(db, actor, deviceId, { patientId, visitId, entryType: v.type, amountPaise: amount!, paymentMode: moves ? v.mode! : 'none', referenceNote: v.note.trim() });
      draft.clear();
      toast({ text: `${names[v.type]} ${formatInr(amount!)}`, undo: () => reverseFeeEntry(db, actor, deviceId, id) });
    });

  return (
    <Page header={<Header title={s.clinical.fees} sub={patient.data?.full_name} onBack={nav.back} backLabel={s.common.back} />}>
      <Card tone={pending > 0 ? 'wait' : 'go'}>
        <T size={13} color={pending > 0 ? 'amber' : 'forest'}>{pending > 0 ? s.clinical.pending : pending < 0 ? '' : s.fee.settled}</T>
        <T size={32} weight="bold" color={pending > 0 ? 'amber' : 'forest'} digits live>{pending < 0 ? fill(s.fee.credit, { amount: formatInr(-pending) }) : formatInr(pending)}</T>
      </Card>
      <Chips value={v.type} onChange={(type) => type && draft.set({ ...v, type })}
        options={(['payment', 'charge', 'refund', 'waiver'] as const).map((t) => [t, names[t]] as const)} />
      {v.type === 'waiver' && !admin ? <Notice text={s.fee.adminOnly} /> : (
        <>
          <Field name={s.fee.amount} big keyboardType="decimal-pad" value={v.amount} onChangeText={(a) => draft.set({ ...v, amount: a })} error={v.amount && amount === null ? s.common.error : ''}
            placeholder={v.type === 'payment' && pending > 0 ? `${s.clinical.pending} ${formatInr(pending)}` : ''} />
          {moves ? (
            <>
              <T size={13} weight="medium" color="inkMuted">{s.fee.paidBy}</T>
              <Chips label={s.fee.paidBy} value={v.mode} onChange={(mode) => draft.set({ ...v, mode })} options={(['cash', 'upi', 'card', 'other'] as const).map((m) => [m, modes[m]] as const)} />
            </>
          ) : null}
          <Field name={`${s.fee.note} (${s.common.optional})`} value={v.note} onChangeText={(note) => draft.set({ ...v, note })} />
          <Button title={s.fee.add} disabled={amount === null || (moves && !v.mode)} onPress={add} />
        </>
      )}
      <Section>{s.fee.entries}</Section>
      {entries.data && !entries.data.length ? <T color="inkMuted">{x.noFees}</T> : null}
      {entries.data?.map((e) => (
        <Rise key={e.id}>
          <Card>
            <View style={[k.row, { gap: 8 }]}>
              <View style={{ flex: 1 }}>
                <T weight="medium" digits style={e.reversed || e.reverses_id ? { textDecorationLine: 'line-through' } : undefined}>{`${names[e.entry_type]} ${formatInr(e.amount_paise)}`}</T>
                <T size={13} color="inkMuted">{[day(e.recorded_at, locale), modes[e.payment_mode], e.reference_note, e.reverses_id ? s.fee.reverse : e.reversed ? s.fee.reversed : ''].filter(Boolean).join(' · ')}</T>
              </View>
              {e.reversed || e.reverses_id ? null : reversing === e.id ? (
                <>
                  <Button title={s.fee.reverse} kind="danger" onPress={async () => { await attempt(() => reverseFeeEntry(db, actor, deviceId, e.id)); setReversing(null); }} />
                  <Button title={s.common.cancel} kind="plain" onPress={() => setReversing(null)} />
                </>
              ) : <Button title={s.fee.reverse} kind="plain" onPress={() => setReversing(e.id)} />}
            </View>
          </Card>
        </Rise>
      ))}
    </Page>
  );
}
