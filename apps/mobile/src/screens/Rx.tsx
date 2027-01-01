import React, { useState } from 'react';
import { View } from 'react-native';
import { Printer, Share2 } from 'lucide-react-native';
import { COMMON_POTENCIES, buildRxItem, canAccess, fill, parseRxLine, type Prescription, type PrescriptionItem, type RxDraft } from '@similia/core';
import { useApp, useColors, useData, useDraft } from '../shell/context';
import { printHtml, prescriptionHtml, shareHtml } from '../case/pdf';
import { suggestRemedies } from '../db/books';
import { amendPrescription, getPatient, issuePrescription, listPrescriptions, listVisits, type RxItemRow } from '../db/repository';
import { patientSub } from '../text';
import { Button, Chip, Field, Header, Notice, Page, Pill, Press, Rise, Section, Sheet, T, Waiting, k } from '../ui/kit';
import { day } from '../ui/when';

type RxWithItems = Prescription & { items: PrescriptionItem[]; replaced: number };

/** A prescription line drawn as the label on the vial, with its amber cap. */
export function Vial({ item, onPress }: { item: Pick<RxItemRow, 'remedy_name' | 'potency' | 'dose' | 'frequency' | 'duration_days' | 'instructions'>; onPress?: () => void }) {
  const { s } = useApp();
  const c = useColors();
  const line = [item.dose, item.frequency, item.duration_days ? fill(s.rx.days, { n: item.duration_days }) : '', item.instructions].filter(Boolean).join(' · ');
  return (
    <Press onPress={onPress} label={`${item.remedy_name} ${item.potency}, ${line}`} style={{ borderRadius: 10, borderWidth: 1, borderColor: c.rule, backgroundColor: c.surface }}>
      <View style={{ flexDirection: 'row' }}>
        <View style={{ width: 10, backgroundColor: c.amber }} />
        <View style={{ flex: 1, padding: 12, gap: 4, justifyContent: 'center' }}>
          <T size={17} weight="bold">{item.remedy_name || '—'}</T>
          <T size={14} color="inkMuted">{line || '—'}</T>
        </View>
        <View style={{ padding: 12, justifyContent: 'center' }}>
          <View style={{ minWidth: 52, height: 52, borderRadius: 26, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: c.amberSoft }}>
            <T size={14} weight="bold" color="amber">{item.potency || '?'}</T>
          </View>
        </View>
      </View>
    </Press>
  );
}

const toDraft = (i: RxItemRow): RxDraft => ({ remedy: i.remedy_name, remedyId: i.remedy_id, potency: i.potency, dose: i.dose, frequency: i.frequency, days: i.duration_days ? String(i.duration_days) : '', instructions: i.instructions });

export function Rx({ patientId, visitId, amends }: { patientId: string; visitId: string; amends?: string }) {
  const { db, books, actor, deviceId, s, x, nav, attempt, toast } = useApp();
  const patient = useData(() => getPatient(db, actor, patientId), [db, actor.id, patientId]);
  const visit = useData(async () => (await listVisits(db, actor, patientId)).find((v) => v.id === visitId) ?? null, [db, actor.id, visitId]);
  const all = useData(async (): Promise<RxWithItems[]> => (await listPrescriptions(db, actor, patientId)).filter((r) => r.visit_id === visitId), [db, actor.id, visitId]);
  // `fixed` is what was chosen or typed over the reading of the line.
  const draft = useDraft(`rx:${amends ?? visitId}`, patientId, { line: '', fixed: {} as Partial<RxDraft>, items: null as RxItemRow[] | null, editing: null as { at: number | null; value: RxDraft } | null });
  const v = draft.value;
  const editing = v.editing ?? null;
  const read: RxDraft = { ...parseRxLine(v.line), ...v.fixed };
  const built = buildRxItem(read);
  const suggestions = useData(() => (books && read.remedy && !read.remedyId ? suggestRemedies(books, read.remedy) : Promise.resolve([])), [books, read.remedy, read.remedyId]);

  if (!patient.data || !visit.data || !all.data || !draft.ready) return <Waiting />;
  const header = <Header title={s.rx.title} sub={`${fill(s.rx.forPatient, { name: patient.data.full_name })} · ${patientSub(patient.data, s)}`} onBack={nav.back} backLabel={s.common.back} />;

  const current = all.data.find((r) => !r.replaced);
  if (current && !amends) {
    return (
      <Page header={header}>
        <RxView rx={current} patient={patient.data} visit={visit.data} onChange={() => nav.push({ kind: 'rx', visitId, amends: current.id })} />
        {all.data.filter((r) => r.replaced).map((r) => <RxView key={r.id} rx={r} patient={patient.data!} visit={visit.data!} />)}
      </Page>
    );
  }

  const old = amends ? all.data.find((r) => r.id === amends) : undefined;
  // A change starts from what was prescribed.
  const items: RxItemRow[] = v.items ?? old?.items ?? [];
  const set = (p: Partial<typeof v>) => draft.set({ ...v, items: [...items], ...p });
  // A choice stands until its own part of the line is typed differently.
  const typed = (line: string) => {
    const [now, before, fixed] = [parseRxLine(line), parseRxLine(v.line), { ...v.fixed }];
    for (const f of ['remedy', 'potency', 'dose', 'frequency', 'days', 'instructions'] as const) if (now[f] !== before[f]) delete fixed[f];
    if (now.remedy !== before.remedy) delete fixed.remedyId;
    return { line, fixed: line.trim() ? fixed : {} };
  };
  const missingName = (m: string) => ({ remedy: s.rx.remedy, potency: s.clinical.potency, dose: s.clinical.dose, frequency: s.rx.howOften })[m] ?? s.clinical.durationDays;
  const add = () => set({ line: '', fixed: {}, items: [...items, built.item!] });
  const issue = () =>
    attempt(async () => {
      const list = items.map(({ remedy_name, remedy_id, potency, dose, frequency, duration_days, instructions }) => ({ remedy_name, remedy_id, potency, dose, frequency, duration_days, instructions }));
      if (amends) await amendPrescription(db, actor, deviceId, amends, list);
      else await issuePrescription(db, actor, deviceId, visitId, list);
      draft.clear();
      toast({ text: x.rxSaved });
      if (amends) nav.back();
    });

  return (
    <Page header={header} footer={<Button title={s.rx.issue} disabled={!items.length || !!v.line.trim()} onPress={issue} />}>
      {amends ? <Notice text={s.rx.changeBody} /> : null}
      {items.map((i, n) => <Rise key={`${n}${i.remedy_name}`}><Vial item={i} onPress={() => set({ editing: { at: n, value: toDraft(i) } })} /></Rise>)}
      <Field name={s.rx.write} big autoCorrect={false} value={v.line} placeholder={s.rx.writeHint} onChangeText={(line) => set(typed(line))}
        submitBehavior="submit" onSubmitEditing={() => built.item && add()} />
      {v.line.trim() ? (
        <>
          <Section>{s.rx.checkLabel}</Section>
          <Vial item={{ remedy_name: read.remedy, potency: read.potency, dose: read.dose, frequency: read.frequency, duration_days: Number(read.days) || 0, instructions: read.instructions }} onPress={() => set({ editing: { at: null, value: read } })} />
          {suggestions.data?.filter((r) => r.canonical_name !== read.remedy).length ? (
            <View style={k.wrap}>
              {suggestions.data.map((r) => <Chip key={r.id} title={fill(s.rx.didYouMean, { name: r.canonical_name })} onPress={() => set({ fixed: { ...v.fixed, remedy: r.canonical_name, remedyId: r.id } })} />)}
            </View>
          ) : null}
          {built.missing.length ? <T color="danger" live>{fill(s.rx.missing, { what: built.missing.map(missingName).join(', ') })}</T> : null}
          {read.remedy && !read.potency ? <View style={k.wrap}>{COMMON_POTENCIES.map((p) => <Chip key={p} title={p} onPress={() => set({ fixed: { ...v.fixed, potency: p } })} />)}</View> : null}
          <Button title={s.rx.addThis} kind="secondary" disabled={!built.item} onPress={add} />
        </>
      ) : null}
      {!items.length && !v.line ? <T color="inkMuted">{x.rxNone}</T> : null}
      {editing ? (
        <ItemSheet d={editing.value} setD={(value) => set({ editing: { ...editing, value } })} canRemove={editing.at !== null} onClose={() => set({ editing: null })}
          onRemove={() => {
            const gone = items[editing.at!]!;
            set({ items: items.filter((_, n) => n !== editing.at), editing: null });
            toast({ text: `${x.remove}: ${gone.remedy_name}`, undo: async () => draft.set({ ...v, items: [...items], editing: null }) });
          }}
          onSave={() => {
            const { item } = buildRxItem(editing.value);
            if (editing.at === null) set({ fixed: editing.value, editing: null });
            else if (item) set({ items: items.map((i, n) => (n === editing.at ? item : i)), editing: null });
          }} />
      ) : null}
    </Page>
  );
}

function ItemSheet({ d, setD, canRemove, onSave, onRemove, onClose }: { d: RxDraft; setD: (d: RxDraft) => void; canRemove: boolean; onSave: () => void; onRemove: () => void; onClose: () => void }) {
  const { s, x } = useApp();
  const names = { remedy: s.rx.remedy, potency: s.clinical.potency, dose: s.clinical.dose, frequency: s.clinical.frequency, days: s.clinical.durationDays, instructions: s.rx.instructions };
  const { missing } = buildRxItem(d);
  return (
    <Sheet title={s.common.edit} onClose={onClose} closeLabel={s.common.close}>
      {(['remedy', 'potency', 'dose', 'frequency', 'days', 'instructions'] as const).map((f) => (
        <Field key={f} name={names[f]} value={d[f]} keyboardType={f === 'days' ? 'number-pad' : 'default'} autoCorrect={false}
          // Another name is another remedy: the link to the book goes.
          onChangeText={(t) => setD({ ...d, [f]: t, ...(f === 'remedy' ? { remedyId: null } : {}) })}
          error={missing.some((m) => m.startsWith(f)) ? s.common.required : ''} />
      ))}
      <Button title={s.common.save} disabled={canRemove && missing.length > 0} onPress={onSave} />
      {canRemove ? <Button title={x.remove} kind="plain" onPress={onRemove} /> : null}
    </Sheet>
  );
}

function RxView({ rx, patient, visit, onChange }: { rx: RxWithItems; patient: Parameters<typeof prescriptionHtml>[1]['patient']; visit: Parameters<typeof prescriptionHtml>[1]['visit']; onChange?: () => void }) {
  const { db, actor, s, x, locale, nav, attempt } = useApp();
  const [noHead, setNoHead] = useState(false);
  const make = (use: (html: string) => Promise<void>) =>
    attempt(async () => {
      const html = await prescriptionHtml(db, { rx, patient, visit }, locale);
      setNoHead(!html);
      if (html) await use(html);
    });
  const admin = canAccess(actor.role, 'staff_management');
  return (
    <View style={{ gap: 10 }}>
      <View style={[k.row, { gap: 10 }]}><T size={14} color="inkMuted" digits>{day(rx.issued_at, locale)}</T><Pill text={rx.replaced ? s.rx.replaced : s.rx.current} tone={rx.replaced ? 'neutral' : 'go'} /></View>
      {rx.items.map((i) => <Vial key={i.id} item={i} />)}
      {noHead ? <Notice text={admin ? s.rx.letterheadMissing : `${s.rx.letterheadMissing} ${x.askAdmin}`} action={admin ? x.addDetails : undefined} onAction={() => { setNoHead(false); nav.clinic('details'); }} /> : null}
      <View style={k.wrap}>
        <Button title={s.rx.print} icon={Printer} kind={rx.replaced ? 'secondary' : 'primary'} onPress={() => make(printHtml)} />
        <Button title={s.rx.share} icon={Share2} kind="secondary" onPress={() => make((html) => shareHtml(html, `Rx ${patient.clinic_uid} ${day(rx.issued_at, 'en')}`))} />
        {onChange ? <Button title={s.rx.change} kind="plain" onPress={onChange} /> : null}
      </View>
    </View>
  );
}
