import React, { useEffect, useRef, useState } from 'react';
import { Linking, ScrollView, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { BookOpen, Check, ChevronLeft, Mic, Square } from 'lucide-react-native';
import { fill, parseHlc, type CaseLine, type CustomField, type SpeechLanguageHint, type Visit as VisitRow, type VisitSymptoms } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { useApp, useColors, useData, useDraft, useLayout } from '../shell/context';
import { answerTo, carriedLines, readSymptoms } from '../case/lines';
import { getActiveConsent, getLocal, getPatient, grantRecordingConsent, listJournals, listPrescriptions, listRecordings, listVisits, patchVisit, reopenVisit, staffNames, uuid, type VisitPatch } from '../db/repository';
import { getPairedHub, lastSync, runSync } from '../sync/client';
import { explain } from '../shell/errors';
import { useAutosave } from '../ui/autosave';
import { Button, Card, Chip, Chips, Field, Header, IconButton, Notice, Page, Press, Rise, Row, Section, Sheet, T, Waiting, k } from '../ui/kit';
import { ago, day, length } from '../ui/when';
import { startRecording } from '../voice/recordings';
import { askForMicrophone, recordedMs, recordingId, useRecorder, useRecordingId } from '../voice/session';
import { LineSheet, filedName } from './Line';
import { RecordingCard } from './Recordings';

const TEXTS = ['chief_complaints', 'diagnosis', 'progress_notes', 'other_treatment', 'female_complaint', 'during_acute'] as const;
type Editing = { title: string; value: string; save: (v: string) => Promise<unknown> };

function RecordingClock({ kind }: { kind: string }) {
  const { s } = useApp();
  const c = useColors();
  const rec = useRecorder();
  if (!rec) return <T size={13} color="inkMuted">{kind}</T>;
  return (
    <View style={[k.row, { gap: 6 }]}>
      {/* Grows with the voice: a glance shows that sound is arriving. */}
      <View style={{ width: 14, alignItems: 'center' }}><View style={{ width: 6 + 8 * Math.min(1, rec.level * 2), height: 6 + 8 * Math.min(1, rec.level * 2), borderRadius: 7, backgroundColor: c.danger }} /></View>
      <T size={13} weight="medium" color="danger" digits>{fill(s.recording.running, { time: length(rec.ms) })}</T>
    </View>
  );
}

/** The case as one running page: what the patient says, a line at a time. Every line is saved as it is added. */
export function Visit({ patientId, visitId }: { patientId: string; visitId: string }) {
  const { db, actor, deviceId, s, x, locale, nav, attempt, toast } = useApp();
  const c = useColors();
  const { wide } = useLayout();
  const running = useRecordingId();
  const [mine, setMine] = useState(false);
  const [asking, setAsking] = useState(false);
  const [noMic, setNoMic] = useState(false);
  const [openLine, setOpenLine] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [ownField, setOwnField] = useState(false);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const typedAt = useRef<number | null>(null);
  // Enter on a real keyboard arrives twice, before the box is empty again.
  const taken = useRef('');
  const seen = useRef({ height: 0, linesEnd: 0 });
  // The newest line stays in sight; below it there are only buttons.
  const showLast = () => void setTimeout(() => scroll.current?.scrollTo({ y: Math.max(0, seen.current.linesEnd - seen.current.height + 16), animated: true }), 150);
  const draft = useDraft(`visit:${visitId}`, patientId, '');

  const patient = useData(() => getPatient(db, actor, patientId), [db, actor.id, patientId]);
  const visits = useData(() => listVisits(db, actor, patientId), [db, actor.id, patientId]);
  const recs = useData(() => listRecordings(db, actor, patientId), [db, actor.id, patientId]);
  const rx = useData(() => listPrescriptions(db, actor, patientId), [db, actor.id, patientId]);
  const names = useData(() => staffNames(db), [db]);
  const stale = useData(async () => {
    if (!(await getPairedHub())) return null;
    const last = await lastSync(db);
    return !last || last.at < new Date(new Date().setHours(0, 0, 0, 0)).toISOString() ? { at: last?.at ?? null } : null;
  }, [db]);
  // Whose recording is running: this visit's, or another's.
  useEffect(() => {
    let live = true;
    if (!running) setMine(false);
    else {
      listJournals(db).then((all) => live && setMine(all.some((j) => j.id === running && j.visitId === visitId))).catch(() => {});
    }
    return () => void (live = false);
  }, [running, db, visitId]);

  const visit: VisitRow | undefined = visits.data?.find((v) => v.id === visitId);
  const page = nav.place.pages.at(-1);
  const wantsRecording = page?.kind === 'visit' && page.record;
  useEffect(() => {
    if (!wantsRecording || !visit) return;
    nav.replace({ kind: 'visit', visitId });
    void record();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsRecording, !!visit]);

  if (!visit || !patient.data) {
    return visits.data ? <Page header={<Header title="" onBack={nav.back} backLabel={s.common.back} />}><Notice tone="stop" text={visits.error || s.common.empty} /></Page> : <Waiting />;
  }

  const symptoms: VisitSymptoms = readSymptoms(visit.symptoms_json);
  const lines = symptoms.lines ?? [];
  const earlier = (visits.data ?? []).filter((v) => v.visit_date < visit.visit_date).reverse();
  const carried = carriedLines(earlier.map((v) => readSymptoms(v.symptoms_json)));
  const answers = new Map(lines.filter((l) => l.follows_id).map((l) => [l.follows_id!, l]));
  const fresh = lines.filter((l) => !l.follows_id || !carried.some((e) => e.root === l.follows_id));
  const here = (recs.data ?? []).filter((r) => r.visit_id === visitId);
  const current = (rx.data ?? []).find((r) => r.visit_id === visitId && !r.replaced);
  const patch = (p: VisitPatch) => patchVisit(db, actor, deviceId, visitId, p);
  const kind = `${visit.visit_type === 'initial_case' ? s.visit.first : s.visit.followUp} · ${day(visit.visit_date, locale)}`;

  const add = async (): Promise<boolean> => {
    const text = draft.value.trim();
    if (!text || text === taken.current) return true;
    taken.current = text;
    const line: CaseLine = { id: uuid(), text, ...(mine && recordingId() ? { recording_id: recordingId()!, at_ms: typedAt.current ?? recordedMs() } : {}) };
    typedAt.current = null;
    // Queued before the draft goes, so the words are always in one of the two places.
    const saving = patch({ lines: [line] });
    draft.clear();
    try {
      await saving;
    } catch (e) {
      taken.current = '';
      draft.set(text);
      toast({ kind: 'error', text: explain(e, s) });
      return false;
    }
    showLast();
    return true;
  };
  // What is still in the box was said in this visit too.
  const finish = async () => {
    if (await add()) nav.push({ kind: 'close', visitId });
  };
  const mark = () => {
    const id = recordingId();
    if (!id) return;
    const at_ms = recordedMs();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    void attempt(async () => {
      await patch({ lines: [{ id: uuid(), text: '', marked: true, recording_id: id, at_ms }] });
      showLast();
    });
  };
  async function record() {
    if (recordingId()) return toast({ kind: 'error', text: x.otherRecording });
    const consent = await attempt(() => getActiveConsent(db, actor, patientId));
    if (consent === undefined) return;
    if (!consent) return setAsking(true);
    await begin(consent.id);
  }
  async function begin(consentId: string) {
    setAsking(false);
    if (!(await askForMicrophone())) return setNoMic(true);
    setNoMic(false);
    await attempt(async () => {
      const language = ((await getLocal(db, 'speech_language')) ?? 'auto') as SpeechLanguageHint;
      await startRecording(db, actor, { patientId, visitId, consentId, language }, { title: s.recording.notification, stop: s.recording.stop });
    });
  }
  const answer = (l: (typeof carried)[number], change: CaseLine['change'] | null) => {
    const old = answers.get(l.root);
    return attempt(async () => {
      if (change) return patch({ lines: [answerTo(l, old, change, uuid())] });
      if (!old) return;
      await patch({ removeLines: [old.id] });
      toast({ text: x.lineRemoved, undo: () => patch({ lines: [old] }) });
    });
  };

  // Written texts are shown; empty ones are only offered.
  const texts = TEXTS.filter((t) => t !== 'female_complaint' || patient.data!.sex !== 'male');
  const textName = { chief_complaints: s.clinical.chiefComplaints, diagnosis: s.visit.diagnosis, progress_notes: s.clinical.progressNotes, other_treatment: s.visit.otherTreatment, female_complaint: s.visit.femaleComplaint, during_acute: s.visit.duringAcute };
  const groups = [['notes', symptoms.notes], ['generals', symptoms.generals], ['examination', symptoms.examination]] as const;
  const filed = groups.flatMap(([g, values]) => Object.entries(values ?? {}).map(([f, v]) => ({ g, f: f as NonNullable<CaseLine['filed_under']>, v: v ?? '' })));
  const custom = symptoms.custom ?? [];
  const setCustom = (at: number, value: string) => patch({ custom: custom.map((f, i) => (i === at ? { ...f, value } : f)) });
  const opened = lines.find((l) => l.id === openLine);
  const saved = parseHlc(visit.hlc).ms;

  const meta = (l: CaseLine) =>
    [l.at_ms !== undefined ? length(l.at_ms) : '', l.where, l.since, l.feels_like, l.better && `${s.visit.betterFrom}: ${l.better}`, l.worse && `${s.visit.worseFrom}: ${l.worse}`, l.filed_under && filedName(l.filed_under, s), l.marked && !l.text ? s.visit.replay : ''].filter(Boolean).join(' · ');

  return (
    <>
      <Page
        scrollRef={scroll}
        onHeight={(h) => void (seen.current.height = h)}
        header={
          <View style={[k.row, { paddingRight: 12, paddingLeft: 4, paddingVertical: 8, gap: 6, minHeight: 64 }]}>
            <IconButton icon={ChevronLeft} label={s.common.back} onPress={nav.back} />
            <View style={{ flex: 1 }}>
              <T size={20} weight="bold" lines={2} heading>{patient.data.full_name}</T>
              {mine ? <RecordingClock kind={kind} /> : <T size={13} color="inkMuted">{kind}</T>}
            </View>
            {wide ? <IconButton icon={BookOpen} label={nav.place.booksBeside ? x.patientList : x.booksBeside} color={nav.place.booksBeside ? 'forest' : 'ink'} onPress={() => nav.setBooksBeside(!nav.place.booksBeside)} /> : null}
            {mine ? <Button title={s.recording.stop} icon={Square} kind="danger" onPress={() => SimiliaNative.stopRecording()} /> : <Button title={x.record} icon={Mic} kind="secondary" onPress={record} />}
            {visit.closed_at || mine ? null : <Button title={s.common.done} icon={Check} onPress={finish} />}
          </View>
        }
        footer={
          <>
            <View style={[k.row, { gap: 8, alignItems: 'flex-end' }]}>
              <View style={{ flex: 1 }}>
                <Field name={s.visit.next} hideName big multiline submitBehavior="submit" returnKeyType="done" value={draft.value} placeholder={carried.length ? s.visit.nextNew : s.visit.next}
                  onChangeText={(v) => { taken.current = ''; if (!draft.value && v && mine) typedAt.current = recordedMs(); draft.set(v); }} onSubmitEditing={() => void add()} />
              </View>
              <Button title={s.common.add} label={x.addLine} disabled={!draft.value.trim()} onPress={add} />
            </View>
            {mine ? (
              <Press onPress={mark} label={s.visit.mark} style={{ minHeight: 72, borderRadius: 14, borderWidth: 1, borderColor: c.amber, backgroundColor: c.amberSoft }}>
                <T size={18} weight="bold" color="amber" center>{s.visit.mark}</T>
              </Press>
            ) : null}
          </>
        }
      >
        {noMic ? <Notice text={s.recording.micNeeded} action={s.recording.openSettings} onAction={() => Linking.openSettings()} /> : null}
        {stale.data ? <Notice text={fill(x.staleCase, { when: stale.data.at ? ago(stale.data.at, s) : s.sync.never })} action={s.common.syncNow} onAction={() => attempt(async () => { await runSync(db); stale.reload(); })} /> : null}
        {visit.closed_at ? <Notice tone="go" text={x.visitClosed} action={s.visit.reopen} onAction={() => attempt(() => reopenVisit(db, actor, deviceId, visitId))} /> : null}

        {carried.length ? <Section>{x.earlier}</Section> : null}
        {carried.map((l) => {
          const a = answers.get(l.root);
          return (
            <Card key={l.root}>
              <Press onPress={a ? () => setOpenLine(a.id) : undefined} label={l.text} style={{ borderRadius: 8 }}>
                <T size={16}>{a?.text ?? l.text}</T>
                {a ? (meta(a) ? <T size={12} color="inkMuted">{meta(a)}</T> : null) : <T size={12} color="inkMuted">{s.visit.notAsked}</T>}
              </Press>
              <Chips label={l.text} clearable value={a?.change ?? null} onChange={(v) => void answer(l, v)} options={[['better', s.visit.better], ['same', s.visit.sameAsBefore], ['worse', s.visit.worse], ['gone', s.visit.gone]]} />
            </Card>
          );
        })}

        {!lines.length && !carried.length && !filed.length ? <T color="inkMuted">{x.nothingWritten}</T> : null}
        {fresh.map((l) => (
          <Rise key={l.id}>
            <Press onPress={() => setOpenLine(l.id)} label={`${l.text || s.visit.marked}. ${meta(l)}`} hint={s.visit.addDetail} style={{ borderRadius: 8, minHeight: 48 }}>
              <View style={{ flexDirection: 'row', gap: 12, paddingVertical: 8, paddingHorizontal: 4 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 8, backgroundColor: l.marked ? c.amber : c.rule }} />
                <View style={{ flex: 1, gap: 2 }}>
                  <T size={16} color={l.text ? 'ink' : 'amber'}>{l.text || s.visit.marked}</T>
                  <T size={12} color="inkMuted" digits>{meta(l) || s.visit.addDetail}</T>
                </View>
              </View>
            </Press>
          </Rise>
        ))}
        <View onLayout={(e) => void (seen.current.linesEnd = e.nativeEvent.layout.y)} />

        {texts.filter((t) => visit[t]).map((t) => <Row key={t} title={visit[t]} sub={textName[t]} onPress={() => setEditing({ title: textName[t], value: visit[t], save: (v) => patch({ [t]: v }) })} />)}
        {filed.map(({ g, f, v }) => <Row key={`${g}${f}`} title={v} sub={filedName(f, s)} onPress={() => setEditing({ title: filedName(f, s), value: v, save: (n) => patch({ [g]: { [f]: n } }) })} />)}
        {custom.map((f, i) => <Row key={f.title} title={f.value} sub={f.title} onPress={() => setEditing({ title: f.title, value: f.value, save: (v) => setCustom(i, v) })} />)}
        {symptoms.rubrics?.length ? (
          <Card>
            <Section>{x.rubrics}</Section>
            {symptoms.rubrics.map((r) => (
              <View key={r.rubric_id} style={[k.row, { gap: 8 }]}>
                <View style={{ flex: 1 }}><T>{r.text}</T><T size={12} color="amber">{r.book}</T></View>
                <Button title={x.remove} kind="plain" label={`${x.remove}, ${r.text}`} onPress={() => attempt(async () => { await patch({ removeRubrics: [r.rubric_id] }); toast({ text: x.remove, undo: () => patch({ addRubrics: [r] }) }); })} />
              </View>
            ))}
          </Card>
        ) : null}

        <Section>{x.alsoWrite}</Section>
        <View style={k.wrap}>
          {texts.filter((t) => !visit[t]).map((t) => <Chip key={t} title={textName[t]} onPress={() => setEditing({ title: textName[t], value: '', save: (v) => patch({ [t]: v }) })} />)}
          <Chip title={s.visit.ownField} onPress={() => setOwnField(true)} />
        </View>

        {current ? <Row title={current.items.map((i) => `${i.remedy_name} ${i.potency}`).join(', ')} sub={s.rx.title} onPress={() => nav.push({ kind: 'rx', visitId })} /> : (
          <View style={k.wrap}><Button title={x.prescribe} kind="secondary" onPress={() => nav.push({ kind: 'rx', visitId })} /></View>
        )}
        {here.map((r) => <RecordingCard key={r.id} rec={r} />)}
        <T size={12} color="inkMuted">{fill(s.common.changedBy, { name: names.data?.[visit.updated_by] ?? '?', when: ago(new Date(saved).toISOString(), s) })}</T>
      </Page>

      {opened ? <LineSheet key={opened.id} line={opened} visitId={visitId} rec={(recs.data ?? []).find((r) => r.id === opened.recording_id)} sub={patient.data.full_name} onClose={() => setOpenLine(null)} /> : null}
      {editing ? <TextSheet key={editing.title} {...editing} onClose={() => setEditing(null)} /> : null}
      {ownField ? <OwnField patientId={patientId} visitId={visitId} onClose={() => setOwnField(false)} onAdd={(f) => patch({ custom: [...custom, f] })} /> : null}
      {asking ? <Consent patientId={patientId} name={patient.data.full_name} onYes={begin} onClose={() => setAsking(false)} /> : null}
    </>
  );
}

function TextSheet({ title, value, save, onClose }: Editing & { onClose: () => void }) {
  const { s } = useApp();
  const [text, setText, flush] = useAutosave(value, save);
  const close = () => {
    flush().catch(() => {});
    onClose();
  };
  return (
    <Sheet title={title} sub={s.visit.draftSaved} onClose={close} closeLabel={s.common.done}>
      <Field name={title} hideName big multiline autoFocus value={text} onChangeText={setText} />
      <Button title={s.common.done} onPress={close} />
    </Sheet>
  );
}

function OwnField({ patientId, visitId, onAdd, onClose }: { patientId: string; visitId: string; onAdd: (f: CustomField) => Promise<unknown>; onClose: () => void }) {
  const { s, x, attempt } = useApp();
  const draft = useDraft<CustomField>(`own:${visitId}`, patientId, { group: 'complaints', title: '', value: '' });
  const [f, setF] = [draft.value, draft.set];
  return (
    <Sheet title={s.visit.ownField} onClose={onClose} closeLabel={s.common.close}>
      <Chips options={[['complaints', x.fieldOf.complaints], ['generals', x.fieldOf.generals], ['examination', x.fieldOf.examination]]} value={f.group} onChange={(group) => group && setF({ ...f, group })} />
      <Field name={s.visit.fieldTitle} autoFocus value={f.title} onChangeText={(title) => setF({ ...f, title })} />
      <Field name={f.title || s.appointment.notes} multiline value={f.value} onChangeText={(value) => setF({ ...f, value })} />
      <Button title={s.common.add} disabled={!f.title.trim() || !f.value.trim()} onPress={() => attempt(async () => { await onAdd(f); draft.clear(); onClose(); })} />
    </Sheet>
  );
}

function Consent({ patientId, name, onYes, onClose }: { patientId: string; name: string; onYes: (consentId: string) => Promise<unknown>; onClose: () => void }) {
  const { db, actor, deviceId, s, attempt } = useApp();
  const [guardian, setGuardian] = useState<{ name: string; relation: string } | null>(null);
  const grant = (by: string, relation = '') =>
    attempt(async () => {
      await onYes(await grantRecordingConsent(db, actor, deviceId, patientId, by, 'verbal_logged', relation));
    });
  return (
    <Sheet title={s.recording.ask} sub={name} onClose={onClose} closeLabel={s.common.close}>
      <T>{s.recording.askBody}</T>
      {guardian ? (
        <>
          <Field name={s.recording.guardianName} autoFocus autoCapitalize="words" value={guardian.name} onChangeText={(v) => setGuardian({ ...guardian, name: v })} />
          <Field name={s.patient.relation} value={guardian.relation} onChangeText={(v) => setGuardian({ ...guardian, relation: v })} />
          <Button title={s.recording.guardianYes} disabled={!guardian.name.trim() || !guardian.relation.trim()} onPress={() => grant(guardian.name.trim(), guardian.relation.trim())} />
        </>
      ) : (
        <>
          <Button title={s.recording.patientYes} onPress={() => grant(name)} />
          <Button title={s.recording.guardianYes} kind="secondary" onPress={() => setGuardian({ name: '', relation: '' })} />
        </>
      )}
      <Button title={s.recording.no} kind="secondary" onPress={onClose} />
    </Sheet>
  );
}
