import React, { useState } from 'react';
import { View } from 'react-native';
import { EXAM_FIELDS, GENERAL_FIELDS, SYMPTOM_NOTE_FIELDS, fill, type CaseLine, type UiStrings, type VoiceRecording } from '@similia/core';
import { useApp } from '../shell/context';
import { heardAround } from '../case/lines';
import { patchVisit } from '../db/repository';
import { useAutosave } from '../ui/autosave';
import { Button, Card, Chip, Field, Sheet, T, k } from '../ui/kit';
import { length } from '../ui/when';
import { Player } from './Recordings';

type Filed = NonNullable<CaseLine['filed_under']>;
export const filedName = (f: Filed, s: UiStrings): string => ({ ...s.notes, ...s.generals, ...s.exam })[f];
const FIRST: readonly Filed[] = ['mind', 'sleep', 'appetite', 'thirst', 'stool', 'urine', 'thermal', 'bp'];
const ALL: readonly Filed[] = [...SYMPTOM_NOTE_FIELDS, ...GENERAL_FIELDS, ...EXAM_FIELDS];
const DETAILS = ['since', 'where', 'feels_like', 'better', 'worse'] as const;

/** Everything about one line. Only its words are ever needed; the rest is there when it helps. */
export function LineSheet({ line, visitId, rec, sub, onClose }: { line: CaseLine; visitId: string; rec?: VoiceRecording; sub: string; onClose: () => void }) {
  const { db, actor, deviceId, s, x, attempt, toast } = useApp();
  const [value, set, flush] = useAutosave(line, (l) => patchVisit(db, actor, deviceId, visitId, { lines: [l] }));
  const [open, setOpen] = useState<readonly string[]>(DETAILS.filter((d) => line[d]));
  const [more, setMore] = useState(!!line.filed_under && !FIRST.includes(line.filed_under));
  const names = { since: s.visit.since, where: s.visit.where, feels_like: s.visit.feelsLike, better: s.visit.betterFrom, worse: s.visit.worseFrom };
  const close = () => {
    flush().catch(() => {});
    onClose();
  };
  const remove = () =>
    attempt(async () => {
      await flush();
      await patchVisit(db, actor, deviceId, visitId, { removeLines: [line.id] });
      onClose();
      toast({ text: x.lineRemoved, undo: () => patchVisit(db, actor, deviceId, visitId, { lines: [value] }) });
    });
  const heard = rec && line.at_ms !== undefined ? heardAround(rec.segments_json, line.at_ms) : '';
  return (
    <Sheet title={line.marked && line.at_ms !== undefined ? fill(s.visit.markedAt, { time: length(line.at_ms) }) : s.visit.addDetail} sub={sub} onClose={close} closeLabel={s.common.done}>
      {rec && line.at_ms !== undefined ? <View style={{ gap: 4 }}><Player rec={rec} fromMs={Math.max(0, line.at_ms - 10_000)} /><T size={12} color="inkMuted">{x.minutesBefore}</T></View> : null}
      <Field name={s.visit.writeWhatWasSaid} hideName={!line.marked} big multiline autoFocus={!line.text} value={value.text} onChangeText={(text) => set({ ...value, text })} />
      {heard ? (
        <Card>
          <T size={12} color="inkMuted">{s.recording.guess}</T>
          <T>{heard}</T>
          <View style={k.wrap}><Button title={s.recording.copyToEdit} kind="secondary" onPress={() => set({ ...value, text: value.text ? `${value.text} ${heard}` : heard })} /></View>
        </Card>
      ) : null}
      <T size={12} color="inkMuted">{s.visit.reminders}</T>
      <View style={k.wrap}>{DETAILS.map((d) => <Chip key={d} title={names[d]} on={open.includes(d)} onPress={() => setOpen(open.includes(d) && !value[d] ? open.filter((o) => o !== d) : [...new Set([...open, d])])} />)}</View>
      {DETAILS.filter((d) => open.includes(d)).map((d) => <Field key={d} name={names[d]} value={value[d] ?? ''} onChangeText={(v) => set({ ...value, [d]: v || undefined })} />)}
      <T size={12} color="inkMuted">{s.visit.fileUnder}</T>
      <View style={k.wrap}>
        {(more ? ALL : FIRST).map((f) => <Chip key={f} title={filedName(f, s)} on={value.filed_under === f} onPress={() => set({ ...value, filed_under: value.filed_under === f ? undefined : f })} />)}
        {more ? null : <Chip title={s.visit.more} onPress={() => setMore(true)} />}
      </View>
      <Button title={s.common.done} onPress={close} />
      <Button title={x.removeLine} kind="plain" onPress={remove} />
    </Sheet>
  );
}
