import { formatInr, parseRupeesToPaise, type FeeEntryType, type PaymentMode } from '@similia/core';
import { useState } from 'react';
import { useCommand, write } from '../api';
import { ago, day, fill, useT } from '../strings';
import type { FeeRow, Go, Me } from '../types';
import { boxClass, Button, Chip, cx, Dialog, Empty, inputClass, Page, Pill, Section, useAct, Waiting } from '../ui';

export function Fees({ go }: { go: Go }) {
  const t = useT();
  const list = useCommand<{ patient_id: string; patient_name: string; clinic_uid: string; phone: string; pending_paise: number; last_paid_at: string | null }[]>('fees_pending');
  const total = (list.data ?? []).reduce((n, r) => n + r.pending_paise, 0);
  return (
    <Page title={t.fee.whoOwes} sub={list.data?.length ? `${t.d.total}: ${formatInr(total)}` : undefined}>
      {!list.data ? <Waiting error={list.error} reload={list.reload} /> : list.data.length === 0 ? <Empty>{t.d.nobodyOwes}</Empty> : (
        <ul className="divide-y divide-rule overflow-hidden rounded-[10px] border border-rule bg-surface">
          {list.data.map((r) => (
            <li key={r.patient_id}>
              <button type="button" onClick={() => go('patients', { id: r.patient_id, name: r.patient_name })} className="press flex w-full items-center gap-4 px-4 py-2.5 text-left hover:bg-paper-alt">
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.patient_name}</span><span className="num block text-[13px] text-ink-muted">{r.clinic_uid}{r.phone && ` · ${r.phone}`}</span></span>
                <span className="text-[13px] text-ink-muted">{r.last_paid_at ? fill(t.d.lastPaid, { when: day(r.last_paid_at, t) }) : t.d.neverPaid}</span>
                <span className="num w-28 text-right font-semibold">{formatInr(r.pending_paise)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

const MODES: PaymentMode[] = ['cash', 'upi', 'card', 'other'];

export const Balance = ({ paise }: { paise: number }) => {
  const t = useT();
  return <Pill tone={paise > 0 ? 'wait' : 'neutral'}>{paise > 0 ? fill(t.fee.due, { amount: formatInr(paise) }) : paise < 0 ? fill(t.fee.credit, { amount: formatInr(-paise) }) : t.fee.settled}</Pill>;
};

/** One line to charge or take money, and what was written before. */
export function PatientFees({ patientId, visitId, me }: { patientId: string; visitId?: string | null; me: Me }) {
  const t = useT();
  const fees = useCommand<{ entries: FeeRow[]; pendingPaise: number }>('fees', { patientId });
  const [type, setType] = useState<FeeEntryType>('charge');
  const [mode, setMode] = useState<PaymentMode>('cash');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [all, setAll] = useState(false);
  const [reversing, setReversing] = useState<FeeRow | null>(null);
  const { busy, act } = useAct();
  let paise = 0;
  try {
    paise = parseRupeesToPaise(amount);
  } catch { /* not a full amount yet */ }
  const money = type === 'payment' || type === 'refund';
  const kinds: FeeEntryType[] = ['charge', 'payment', 'refund', ...(me.role === 'admin_doctor' ? ['waiver' as const] : [])];
  const add = () => act(async () => {
    await write('fee_add', { patientId, visitId: visitId ?? null, type, amountPaise: paise, mode: money ? mode : '', note });
    setAmount('');
    setNote('');
    if (type === 'charge') setType('payment');
  });
  if (!fees.data) return <Waiting error={fees.error} reload={fees.reload} />;
  const { entries, pendingPaise } = fees.data;
  return (
    <div className="flex flex-col gap-2.5">
      <Section right={<Balance paise={pendingPaise} />}>{t.clinical.fees}</Section>
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (paise > 0) void add(); }}>
        <div className="flex flex-wrap gap-1.5" role="group">{kinds.map((k) => <Chip key={k} on={k === type} onClick={() => setType(k)}>{t.fee[k]}</Chip>)}</div>
        <div className="flex gap-2">
          <input aria-label={t.fee.amount} placeholder={t.fee.amount} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))} className={cx(boxClass, 'num h-10 w-28 shrink-0')} />
          <input aria-label={t.fee.note} placeholder={t.fee.note} value={note} onChange={(e) => setNote(e.target.value)} className={cx(boxClass, 'h-10 min-w-0 flex-1')} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t.fee.paidBy}>{money && MODES.map((m) => <Chip key={m} on={m === mode} onClick={() => setMode(m)}>{t.fee[m as 'cash']}</Chip>)}</div>
          <Button type="submit" small kind="secondary" busy={busy} disabled={paise <= 0}>{t.fee.add}</Button>
        </div>
      </form>
      {entries.length > 0 && (
        <ul className="flex flex-col">
          {(all ? entries : entries.slice(0, 3)).map((e) => {
            const off = !!e.reversed || !!e.reverses_id;
            return (
              <li key={e.id} className="group flex min-h-9 items-center gap-2 border-t border-rule py-1 text-[13px]">
                <span className="min-w-0 flex-1">
                  <span className={cx('font-medium', off && 'text-ink-muted line-through')}>{t.fee[e.entry_type]}{e.payment_mode !== 'none' && ` · ${t.fee[e.payment_mode]}`}</span>
                  <span className="block truncate text-xs text-ink-muted">{ago(e.recorded_at, t)} · {e.staff_name}{e.reverses_id ? ` · ${t.d.correction}` : ''}{e.reference_note && ` · ${e.reference_note}`}</span>
                </span>
                {!off && <button type="button" onClick={() => setReversing(e)} className="press rounded px-2 py-1 text-xs text-ink-muted underline underline-offset-2 hover:text-danger">{t.fee.reverse}</button>}
                <span className={cx('num font-medium', off && 'text-ink-muted line-through')}>{formatInr(e.amount_paise)}</span>
              </li>
            );
          })}
        </ul>
      )}
      {entries.length > 3 && <Button small kind="quiet" className="self-start" onClick={() => setAll(!all)}>{all ? t.common.close : `${t.fee.entries.split(' (')[0]}: ${entries.length}`}</Button>}
      {reversing && <Reverse e={reversing} onClose={() => setReversing(null)} />}
    </div>
  );
}

function Reverse({ e, onClose }: { e: FeeRow; onClose: () => void }) {
  const t = useT();
  const [note, setNote] = useState('');
  const { busy, act } = useAct();
  return (
    <Dialog title={t.d.reverseTitle} onClose={onClose}>
      <p className="num font-medium">{t.fee[e.entry_type]} · {formatInr(e.amount_paise)} · {day(e.recorded_at, t)}</p>
      <p>{t.d.reverseBody}</p>
      <form className="flex flex-col gap-4" onSubmit={async (ev) => { ev.preventDefault(); if (await act(() => write('fee_reverse', { id: e.id, note }))) onClose(); }}>
        <input autoFocus aria-label={t.fee.note} placeholder={t.fee.note} value={note} onChange={(x) => setNote(x.target.value)} className={inputClass} />
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t.common.cancel}</Button><Button type="submit" kind="danger" busy={busy}>{t.fee.reverse}</Button></div>
      </form>
    </Dialog>
  );
}
