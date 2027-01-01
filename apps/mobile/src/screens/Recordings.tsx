import React, { useId, useState } from 'react';
import { View } from 'react-native';
import { Pause, Play } from 'lucide-react-native';
import { fill, type VoiceRecording } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { useApp, useData } from '../shell/context';
import { getActiveConsent, getPatient, listRecordings, purgeRecording, revokeConsentAndPurgeRecordings, updateVoiceTranscript } from '../db/repository';
import { Bar, Button, Card, Confirm, Empty, Field, Header, Notice, Page, Sheet, T, Waiting, k } from '../ui/kit';
import { useAutosave } from '../ui/autosave';
import { day, length } from '../ui/when';
import { emptyAudioTrash, findAudio } from '../voice/recordings';
import { getInstalledModelId } from '../voice/transcriber';
import { play, startedBy, usePlayer, useRecordingId, useWriting, writeTranscript } from '../voice/session';

/** Plays from `fromMs`, only when tapped, and goes on where it was paused. */
export function Player({ rec, fromMs = 0 }: { rec: VoiceRecording; fromMs?: number }) {
  const { s, attempt } = useApp();
  const now = usePlayer();
  const recording = useRecordingId();
  const here = useData(() => findAudio(rec), [rec.id, rec.audio_sha256, rec.status]);
  // The same recording can be on the screen twice, at another place in it.
  const me = useId();
  const mine = now?.id === rec.id && startedBy(me) ? now : null;
  const playing = mine?.state === 'playing';
  const at = mine && mine.state !== 'ended' ? mine.ms : fromMs;
  if (rec.status === 'purged') return <T color="inkMuted">{s.recording.audioDeleted}</T>;
  if (here.data === null) return <T color="inkMuted">{s.recording.audioElsewhere}</T>;
  return (
    <View style={[k.row, { gap: 12 }]}>
      <Button title={playing ? s.common.pause : s.common.play} icon={playing ? Pause : Play} disabled={!!recording}
        onPress={() => (playing ? SimiliaNative.stopPlaying() : attempt(() => play(rec, at, me)))} />
      <View style={{ flex: 1 }}><Bar part={at / Math.max(1, rec.duration_ms)} /></View>
      <T size={13} color="inkMuted" digits>{`${length(at)} / ${length(rec.duration_ms)}`}</T>
    </View>
  );
}

function Transcript({ rec, onClose }: { rec: VoiceRecording; onClose: () => void }) {
  const { db, actor, deviceId, s } = useApp();
  const [text, setText] = useAutosave(rec.edited_transcript || rec.raw_transcript, (editedTranscript) => updateVoiceTranscript(db, actor, deviceId, rec.id, { editedTranscript }));
  return (
    <Sheet title={s.voice.editedTranscript} sub={s.recording.guess} onClose={onClose} closeLabel={s.common.close}>
      <Player rec={rec} />
      <Field name={s.voice.editedTranscript} hideName multiline value={text} onChangeText={setText} />
      {rec.raw_transcript && rec.raw_transcript !== text ? <><T size={13} weight="medium" color="inkMuted">{s.voice.rawTranscript}</T><T size={14} selectable>{rec.raw_transcript}</T></> : null}
    </Sheet>
  );
}

export function RecordingCard({ rec }: { rec: VoiceRecording & { visit_date: string } }) {
  const { db, actor, deviceId, s, x, locale, nav, attempt } = useApp();
  const writing = useWriting();
  const recording = useRecordingId();
  const model = useData(getInstalledModelId, []);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);
  const mine = writing?.id === rec.id ? writing : null;
  const text = rec.edited_transcript || rec.raw_transcript;
  const transcribe = async () => {
    setFailed(false);
    try {
      await writeTranscript(db, actor, deviceId, rec);
    } catch {
      setFailed(true);
    }
  };
  return (
    <Card>
      <T size={13} color="inkMuted" digits>{`${day(rec.visit_date, locale)} · ${length(rec.duration_ms)}`}</T>
      <Player rec={rec} />
      {mine ? <><T size={14} live>{s.recording.transcribing}</T><Bar part={mine.part} /></> : null}
      {text ? <><T size={12} color="inkMuted">{s.recording.guess}</T><T lines={4}>{text}</T></> : null}
      {failed ? <T color="danger" live>{s.recording.transcriptFailed}</T> : null}
      {!text && !mine && rec.status !== 'purged' && model.data === null ? <T size={14} color="inkMuted">{s.recording.noModel}</T> : null}
      <View style={k.wrap}>
        {text ? <Button title={s.common.edit} kind="secondary" onPress={() => setOpen(true)} /> : null}
        {!mine && rec.status !== 'purged' && model.data ? <Button title={x.transcribe} kind="secondary" disabled={!!writing || !!recording} onPress={transcribe} /> : null}
        {!text && model.data === null && rec.status !== 'purged' ? <Button title={s.model.title} kind="plain" onPress={() => nav.clinic('model')} /> : null}
        {rec.status === 'purged' ? null : <Button title={x.deleteAudio} kind="plain" onPress={() => setDeleting(true)} />}
      </View>
      {open ? <Transcript rec={rec} onClose={() => setOpen(false)} /> : null}
      {deleting ? (
        <Confirm danger title={x.deleteAudio} body={x.deleteAudioBody} yes={x.deleteAudio} no={s.common.cancel} onClose={() => setDeleting(false)}
          onYes={() => attempt(async () => { SimiliaNative.stopPlaying(); await purgeRecording(db, actor, deviceId, rec.id); await emptyAudioTrash(db); })} />
      ) : null}
    </Card>
  );
}

export function Recordings({ patientId }: { patientId: string }) {
  const { db, actor, deviceId, s, x, nav, attempt } = useApp();
  const [withdrawing, setWithdrawing] = useState(false);
  const patient = useData(() => getPatient(db, actor, patientId), [db, actor.id, patientId]);
  const recs = useData(() => listRecordings(db, actor, patientId), [db, actor.id, patientId]);
  const consent = useData(() => getActiveConsent(db, actor, patientId), [db, actor.id, patientId]);
  const recording = useRecordingId();
  return (
    <Page header={<Header title={x.recordings} sub={patient.data?.full_name} onBack={nav.back} backLabel={s.common.back} />}>
      {recs.error ? <Notice tone="stop" text={recs.error} /> : null}
      {!recs.data ? <Waiting /> : recs.data.length ? recs.data.map((r) => <RecordingCard key={r.id} rec={r} />) : <Empty title={x.noRecordings} />}
      {consent.data ? <Button title={s.recording.withdraw} kind="danger" disabled={!!recording} onPress={() => setWithdrawing(true)} /> : null}
      {withdrawing ? (
        <Confirm danger title={s.recording.withdraw} body={fill(s.recording.withdrawBody, { name: patient.data?.full_name ?? '' })} yes={s.recording.withdraw} no={s.common.cancel} onClose={() => setWithdrawing(false)}
          onYes={() => attempt(async () => { SimiliaNative.stopPlaying(); await revokeConsentAndPurgeRecordings(db, actor, deviceId, patientId); await emptyAudioTrash(db); })} />
      ) : null}
    </Page>
  );
}
