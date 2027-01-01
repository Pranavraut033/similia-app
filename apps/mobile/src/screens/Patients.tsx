import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { UserPlus } from 'lucide-react-native';
import { fill, formatInr, parsePatientLine, type Sex } from '@similia/core';
import { useApp, useColors, useData, useDraft, useLayout } from '../shell/context';
import { countPatients, createPatient, findSamePatient, listPatientRows } from '../db/repository';
import { ageText, patientSub } from '../text';
import { Button, Card, Chip, Chips, Empty, Field, Header, Notice, Row, Section, Sheet, T, Waiting, k } from '../ui/kit';
import { Avoid } from '../ui/keyboard';
import { day } from '../ui/when';
import { BeforeClose } from './BeforeClose';
import { Books } from './Books';
import { Chart } from './Chart';
import { Fees } from './Fees';
import { EditHistory, EditPatient } from './PatientForms';
import { Recordings } from './Recordings';
import { Rx } from './Rx';
import { Visit } from './Visit';

/** List and chart. Side by side where there is room, one at a time where there is not. */
export function Patients() {
  const { nav, x } = useApp();
  const c = useColors();
  const { wide } = useLayout();
  const { patientId, pages, booksBeside } = nav.place;
  const page = pages.at(-1);
  const inCase = page?.kind === 'visit' || page?.kind === 'rx';
  const beside = wide && booksBeside && inCase;
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <View style={[wide ? { width: beside ? 380 : 340, borderRightWidth: 1, borderColor: c.rule } : { flex: 1 }, !wide && patientId ? { display: 'none' } : null]}>
        <View style={{ flex: 1, display: beside ? 'none' : 'flex' }}><PatientList /></View>
        {beside ? <Books beside /> : null}
      </View>
      <View style={[{ flex: 1 }, !wide && !patientId ? { display: 'none' } : null]}>
        {patientId ? <Open key={patientId} /> : <Empty title={x.pickPatient} />}
      </View>
    </View>
  );
}

function Open() {
  const { nav } = useApp();
  const id = nav.place.patientId!;
  const page = nav.place.pages.at(-1);
  switch (page?.kind) {
    case 'visit': return <Visit key={page.visitId} patientId={id} visitId={page.visitId} />;
    case 'close': return <BeforeClose patientId={id} visitId={page.visitId} />;
    case 'rx': return <Rx patientId={id} visitId={page.visitId} amends={page.amends} />;
    case 'fees': return <Fees patientId={id} visitId={page.visitId} />;
    case 'edit': return <EditPatient patientId={id} />;
    case 'history': return <EditHistory patientId={id} />;
    case 'recordings': return <Recordings patientId={id} />;
    default: return <Chart patientId={id} />;
  }
}

function PatientList() {
  const { db, actor, s, x, locale, nav } = useApp();
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const list = useData(() => listPatientRows(db, actor, query, archived), [db, actor.id, actor.role, query, archived]);
  const total = useData(() => countPatients(db, actor), [db, actor.id]);
  return (
    <Avoid style={{ flex: 1 }}>
      <Header title={s.tabs.patients} sub={fill(s.patient.count, { n: total.data ?? 0 })} right={<Button title={s.common.add} icon={UserPlus} label={s.patient.new} kind="secondary" onPress={() => setAdding(true)} />} />
      <View style={{ paddingHorizontal: 20, paddingBottom: 10, gap: 8 }}>
        <Field name={s.common.search} hideName value={query} onChangeText={setQuery} placeholder={s.patient.searchHint} returnKeyType="search" autoCorrect={false} />
        {archived || query ? <View style={k.wrap}><Chip title={s.patient.archived} on={archived} onPress={() => setArchived(!archived)} /></View> : null}
      </View>
      <FlatList
        data={list.data ?? []}
        keyExtractor={(p) => p.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24, gap: 8 }}
        renderItem={({ item: p }) => (
          <Row title={p.full_name} sub={[patientSub(p, s), p.last_seen && fill(s.patient.lastSeen, { date: day(p.last_seen, locale) })].filter(Boolean).join(' · ')}
            pill={p.pending_paise > 0 ? fill(s.fee.due, { amount: formatInr(p.pending_paise) }) : undefined} tone="wait"
            selected={nav.place.patientId === p.id} onPress={() => nav.openPatient(p.id)} />
        )}
        ListEmptyComponent={
          list.error ? <Notice tone="stop" text={list.error} action={s.common.tryAgain} onAction={list.reload} />
          : !list.data ? <Waiting />
          : query ? <Empty title={fill(s.patient.noMatch, { query })} action={s.patient.new} onAction={() => setAdding(true)} />
          : archived ? <Empty title={s.common.empty} />
          : <Empty title={x.noPatients} body={x.noPatientsBody} action={s.patient.new} onAction={() => setAdding(true)} />
        }
      />
      {adding ? <NewPatient onClose={() => setAdding(false)} /> : null}
    </Avoid>
  );
}

export const sexes = (s: ReturnType<typeof useApp>['s']) => [['female', s.patient.female], ['male', s.patient.male], ['other', s.patient.other]] as const;

/** One line is enough. What it does not say is asked for, never guessed. */
function NewPatient({ onClose }: { onClose: () => void }) {
  const { db, actor, deviceId, s, nav, attempt } = useApp();
  const draft = useDraft('patient:new', '', { line: '', age: '', sex: null as Sex | null, phone: '' });
  const v = draft.value;
  const read = parsePatientLine(v.line);
  const age = read.age ?? v.age.trim();
  const sex = read.sex ?? v.sex;
  const phone = read.phone ?? v.phone.trim();
  const named = !!read.full_name;
  const same = useData(() => (named ? findSamePatient(db, actor, { full_name: read.full_name, phone }) : Promise.resolve(null)), [db, read.full_name, phone]);
  const missing = [!age && s.patient.age, !sex && s.patient.sex].filter(Boolean) as string[];
  const add = () =>
    attempt(async () => {
      const id = await createPatient(db, actor, deviceId, { fullName: read.full_name, phone, dobOrAge: age, sex: sex! });
      draft.clear();
      onClose();
      nav.openPatient(id);
    });
  return (
    <Sheet title={s.patient.new} sub={s.patient.oneLineHint} onClose={onClose} closeLabel={s.common.close}>
      <Field name={s.patient.oneLine} big autoFocus autoCapitalize="words" autoCorrect={false} value={v.line} onChangeText={(line) => draft.set({ ...v, line })} />
      {named ? (
        <>
          <Section>{s.patient.check}</Section>
          <Card>
            <T size={22} weight="bold">{read.full_name}</T>
            <T size={16} color={missing.length ? 'danger' : 'ink'} live>
              {[age && ageText(age, s), sex && s.patient[sex], read.phone].filter(Boolean).join(' · ')}
              {missing.length ? `${age || sex ? ' · ' : ''}${fill(s.patient.stillNeeded, { what: missing.join(', ') })}` : ''}
            </T>
          </Card>
          {read.age ? null : <Field name={s.patient.age} value={v.age} onChangeText={(a) => draft.set({ ...v, age: a })} placeholder="34 / 1992-05-14" />}
          {read.sex ? null : <Chips label={s.patient.sex} options={sexes(s)} value={v.sex} onChange={(sx) => draft.set({ ...v, sex: sx })} />}
          {read.phone ? null : <Field name={`${s.patient.phone} (${s.common.optional})`} value={v.phone} onChangeText={(phone) => draft.set({ ...v, phone })} keyboardType="phone-pad" />}
          {same.data ? (
            <Notice text={fill(s.patient.same, { name: `${same.data.full_name} (${same.data.clinic_uid})` })} action={s.patient.openExisting} onAction={() => { onClose(); nav.openPatient(same.data!.id); }} />
          ) : null}
        </>
      ) : null}
      <Button title={same.data ? s.patient.addAnyway : s.patient.addThis} kind={same.data ? 'secondary' : 'primary'} disabled={!named || missing.length > 0} onPress={add} />
      <T size={13} color="inkMuted">{s.patient.restLater}</T>
    </Sheet>
  );
}
