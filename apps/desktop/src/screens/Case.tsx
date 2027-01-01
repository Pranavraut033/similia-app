import { EXAM_FIELDS, GENERAL_FIELDS, SYMPTOM_NOTE_FIELDS, type CaseLine, type VisitSymptoms } from '@similia/core';
import { ChevronRight, Play, Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useCommand, write } from '../api';
import { fieldName, lineDetails, notNoted, stillThere, symptomTexts, readSymptoms, useVisit, type VisitWriter } from '../case';
import { ago, clock, day, fill, inDays, noonOf, span, useT } from '../strings';
import type { AppointmentRow, Chart, Me, RecordingRow, VisitRow } from '../types';
import { AutoText, boxClass, Button, Chip, Confirm, cx, Empty, IconButton, Note, Pill, Section, toast, useAct, useDraft, Waiting } from '../ui';
import { PatientFees } from './Fees';
import { Player } from './Player';
import { Prescription, RxCard, type RxDraftState } from './Rx';

/** The whole case on one page: what the patient says in the middle, what comes of it on the right. */
export function CasePage({ me, patientId, appointments }: { me: Me; patientId: string; appointments: AppointmentRow[] }) {
  const chart = useCommand<Chart>('chart', { id: patientId });
  if (!chart.data) return <Waiting error={chart.error} reload={chart.reload} />;
  return <OpenCase me={me} chart={chart.data} appointments={appointments} />;
}

function OpenCase({ me, chart, appointments }: { me: Me; chart: Chart; appointments: AppointmentRow[] }) {
  const t = useT();
  const pid = chart.patient.id;
  const todays = appointments.find((a) => ['in_consultation', 'checked_in', 'scheduled'].includes(a.status) && new Date(a.scheduled_at).toDateString() === new Date().toDateString());
  const w = useVisit(chart, todays?.id ?? null);
  const [rx, setRx, clearRx] = useDraft<RxDraftState>(`rx:${pid}`, pid, { line: '', items: [], notes: '' });
  const [playing, setPlaying] = useState<{ id: string; at: number } | null>(null);
  const earlier = chart.visits.filter((v) => v.id !== w.visit?.id);
  const answered = new Set((w.symptoms.lines ?? []).map((l) => l.follows_id).filter(Boolean));
  const before = stillThere(earlier);
  const open = before.filter((l) => !answered.has(l.id));
  const own = (w.symptoms.lines ?? []).filter((l) => !l.follows_id || !before.some((b) => b.id === l.follows_id));
  const here = chart.recordings.filter((r) => r.visit_id === w.visit?.id);
  const replay = (l: CaseLine) => (l.recording_id && chart.recordings.some((r) => r.id === l.recording_id && r.audio_here) ? () => setPlaying({ id: l.recording_id!, at: l.at_ms ?? 0 }) : undefined);
  const patch = (id: string, change: Partial<CaseLine>) => w.edit((s) => ({ ...s, lines: (s.lines ?? []).map((l) => (l.id === id ? tidy({ ...l, ...change }) : l)) }));
  const remove = (l: CaseLine) => {
    const at = (w.symptoms.lines ?? []).findIndex((x) => x.id === l.id);
    void w.edit((s) => ({ ...s, lines: (s.lines ?? []).filter((x) => x.id !== l.id) }));
    toast(t.d.lineRemoved, { undo: () => w.edit((s) => { const lines = [...(s.lines ?? [])]; lines.splice(at, 0, l); return { ...s, lines }; }) });
  };
  const answer = (l: CaseLine, change: CaseLine['change']) =>
    w.edit((s) => {
      const lines = s.lines ?? [];
      const old = lines.find((x) => x.follows_id === l.id);
      if (!old) return { ...s, lines: [...lines, { id: crypto.randomUUID(), text: l.text, follows_id: l.id, change, ...(l.filed_under ? { filed_under: l.filed_under } : {}) }] };
      return { ...s, lines: old.change === change ? lines.filter((x) => x !== old) : lines.map((x) => (x === old ? { ...x, change } : x)) };
    });
  const title = w.visit ? (w.visit.visit_type === 'initial_case' || !earlier.length ? t.visit.first : t.visit.followUp) : earlier.length ? t.visit.new : t.visit.first;

  return (
    <div className="case grid min-h-0 flex-1 gap-x-6 gap-y-6">
      <section className="flex min-h-0 min-w-0 flex-col" aria-label={title}>
        <div className="scrolls -mx-1 min-h-0 flex-1 px-1">
          <div className="flex min-h-9 items-center justify-between gap-2">
            <h3 className="font-bold">{title}<span className="num font-normal text-ink-muted">{w.visit && ` · ${ago(w.visit.visit_date, t)}`}</span></h3>
            <span role="status" className={cx('text-xs', w.state === 'waiting' ? 'font-medium text-amber' : 'text-ink-muted')}>{w.state === 'waiting' ? t.d.notSaved : w.state === 'saving' ? '' : w.visit ? t.d.savedAll : t.visit.draftSaved}</span>
          </div>

          {before.length > 0 && (
            <div className="mb-3 rounded-[10px] bg-paper-alt px-3 py-2">
              <Section right={open.length > 0 && open.length < before.length && <span className="num text-xs text-ink-muted">{t.visit.notAsked}: {open.length}</span>}>{t.d.lastTime}</Section>
              <ul>
                {before.map((l) => <Before key={l.id} l={l} now={(w.symptoms.lines ?? []).find((x) => x.follows_id === l.id)?.change} onAnswer={(c) => void answer(l, c)} />)}
              </ul>
            </div>
          )}

          <ul>{own.map((l) => <Line key={l.id} l={l} onPatch={(c) => patch(l.id, c)} onRemove={() => remove(l)} onReplay={replay(l)} />)}</ul>
          {!!w.symptoms.rubrics?.length && (
            <div className="pt-2">
              <Section>{t.d.rubrics}</Section>
              <ul className="flex flex-col">
                {w.symptoms.rubrics.map((r) => (
                  <li key={r.rubric_id} className="flex items-center gap-2 border-t border-rule py-1"><span className="flex-1">{r.text} <span className="text-xs text-ink-muted">{r.book}</span></span><IconButton label={fill(t.d.removeItem, { name: r.text })} onClick={() => w.edit((s) => ({ ...s, rubrics: s.rubrics?.filter((x) => x.rubric_id !== r.rubric_id) }))}><X className="size-4" /></IconButton></li>
                ))}
              </ul>
            </div>
          )}
          {here.length > 0 && <Recordings list={here} chart={chart} playing={playing} onPlaying={setPlaying} />}
          {w.visit && <More w={w} chart={chart} />}
          <History chart={chart} earlier={earlier} canOpen={!w.visit} onOpen={w.reopen} playing={playing} onPlaying={setPlaying} />
        </div>
        <Composer pid={pid} first={!w.visit && !before.length} onAdd={(l) => { const done = w.edit((s) => ({ ...s, lines: [...(s.lines ?? []), l] })); setTimeout(() => document.querySelector(`[data-line="${l.id}"]`)?.scrollIntoView({ block: 'nearest' }), 50); return done; }} />
      </section>

      <aside className="case-side scrolls -mx-1 flex min-h-0 min-w-0 flex-col gap-5 px-1 pb-4">
        <Prescription chart={chart} w={w} draft={rx} setDraft={setRx} clearDraft={clearRx} />
        {w.visit && <SeeAgain w={w} />}
        <PatientFees patientId={pid} visitId={w.visit?.id} me={me} />
        {w.visit && <Finish w={w} chart={chart} rxLeft={rx.items.length > 0 || !!rx.line.trim()} />}
      </aside>
    </div>
  );
}

/** Drops what was emptied, so nothing blank is stored. */
const tidy = (l: CaseLine): CaseLine => Object.fromEntries(Object.entries(l).filter(([k, v]) => k === 'text' || (v !== '' && v !== undefined))) as unknown as CaseLine;

const CHANGES = ['better', 'same', 'worse', 'gone'] as const;

function Before({ l, now, onAnswer }: { l: CaseLine; now?: CaseLine['change']; onAnswer: (c: CaseLine['change']) => void }) {
  const t = useT();
  const names = { better: t.visit.better, same: t.visit.sameAsBefore, worse: t.visit.worse, gone: t.visit.gone };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-rule py-1.5 first:border-0">
      <span className={cx('min-w-[160px] flex-1 transition-colors', now === 'gone' && 'text-ink-muted')}><span className="strike" data-on={now === 'gone' || undefined}>{l.text}</span></span>
      <span className="flex gap-1" role="group" aria-label={l.text}>{CHANGES.map((c) => <Chip key={c} on={now === c} onClick={() => onAnswer(c)} size="s">{names[c]}</Chip>)}</span>
    </li>
  );
}

function Line({ l, onPatch, onRemove, onReplay }: { l: CaseLine; onPatch: (c: Partial<CaseLine>) => Promise<boolean>; onRemove: () => void; onReplay?: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const details = lineDetails(l, t);
  const fields = [['since', t.visit.since], ['where', t.visit.where], ['feels_like', t.visit.feelsLike], ['better', t.visit.betterFrom], ['worse', t.visit.worseFrom]] as const;
  return (
    <li data-line={l.id} className="line group flex gap-2 border-b border-rule/60 py-1">
      <span aria-hidden className={cx('mt-3 size-2 shrink-0 rounded-full', l.marked ? 'bg-amber' : 'bg-rule')} />
      <div className="min-w-0 flex-1">
        <AutoText bare multiline value={l.text} label={l.text ? t.common.edit : t.visit.writeWhatWasSaid} placeholder={l.marked ? t.visit.writeWhatWasSaid : undefined} onSave={(text) => (text || l.marked ? onPatch({ text }) : onRemove())} className="text-base leading-snug" />
        {(details || l.marked) && !open && <p className="px-1.5 pb-1 text-[13px] text-ink-muted">{[l.marked && (l.at_ms !== undefined ? fill(t.visit.markedAt, { time: span(l.at_ms) }) : t.visit.marked), details].filter(Boolean).join(' · ')}</p>}
        {open && (
          <div className="unfold grid grid-cols-2 gap-2 px-1.5 pt-1 pb-2">
            {fields.map(([k, name]) => (
              <label key={k} className="flex flex-col gap-0.5 text-xs font-medium text-ink-muted">{name}<AutoText value={l[k] ?? ''} label={name} onSave={(v) => onPatch({ [k]: v })} className="text-sm font-normal text-ink" /></label>
            ))}
            <label className="flex flex-col gap-0.5 text-xs font-medium text-ink-muted">{t.visit.fileUnder}<FileSelect value={l.filed_under ?? ''} onChange={(v) => void onPatch({ filed_under: (v || undefined) as CaseLine['filed_under'] })} className="h-9 w-full text-sm font-normal text-ink" /></label>
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-start pt-0.5">
        {onReplay && <IconButton label={t.visit.replay} onClick={onReplay}><Play className="size-4" /></IconButton>}
<IconButton label={open ? t.common.done : t.visit.addDetail} aria-expanded={open} onClick={() => setOpen(!open)} className={cx('opacity-0 group-focus-within:opacity-100 group-hover:opacity-100', open && 'opacity-100')}><ChevronRight className={cx('turn size-4', open && 'rotate-90')} /></IconButton>
        <IconButton label={t.common.delete} onClick={onRemove} className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"><X className="size-4" /></IconButton>
      </div>
    </li>
  );
}

function FileSelect({ value, onChange, className, empty }: { value: string; onChange: (v: string) => void; className?: string; empty?: string }) {
  const t = useT();
  const groups = [[t.clinical.symptoms, SYMPTOM_NOTE_FIELDS], [t.visit.generals, GENERAL_FIELDS], [t.visit.examination, EXAM_FIELDS]] as const;
  return (
    <select aria-label={t.visit.fileUnder} value={value} onChange={(e) => onChange(e.target.value)} className={cx(boxClass, className ?? 'h-10 w-full')}>
      <option value="">{empty ?? '–'}</option>
      {groups.map(([name, keys]) => <optgroup key={name} label={name}>{keys.map((k) => <option key={k} value={k}>{fieldName(k, t)}</option>)}</optgroup>)}
    </select>
  );
}

const QUICK = ['mind', 'modalities', 'thermal', 'thirst', 'sleep'] as const;

/** The one place to write. Enter adds the line; a label adds it already filed. */
function Composer({ pid, first, onAdd }: { pid: string; first: boolean; onAdd: (l: CaseLine) => Promise<boolean> }) {
  const t = useT();
  const [text, setText, clear] = useDraft(`visit:new:${pid}`, pid, '');
  const input = useRef<HTMLTextAreaElement>(null);
  const add = (filed?: string) => {
    const said = text.trim();
    input.current?.focus();
    if (!said) return;
    clear();
    void onAdd({ id: crypto.randomUUID(), text: said, ...(filed ? { filed_under: filed as CaseLine['filed_under'] } : {}) }).then((ok) => {
      if (!ok) setText((now) => now || said);
    });
  };
  return (
    <form className="composer shrink-0 border-t border-rule bg-paper pt-3 pb-4" onSubmit={(e) => { e.preventDefault(); add(); }}>
      <textarea
        ref={input}
        rows={1}
        autoFocus
        aria-label={t.visit.next}
        placeholder={first ? t.visit.next : t.visit.nextNew}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // While Hindi is being composed, Enter belongs to the keyboard.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            add();
          }
        }}
        className="typed w-full resize-none rounded-xl border-2 border-forest bg-surface px-4 py-2.5 text-base [field-sizing:content]"
      />
      <div className="flex flex-wrap items-center gap-1.5 pt-2">
        {QUICK.map((k) => <Chip key={k} disabled={!text.trim()} onClick={() => add(k)} size="s">{fieldName(k, t)}</Chip>)}
        <FileSelect value="" empty={t.visit.more} onChange={(v) => v && add(v)} className="h-7 w-[104px] text-xs" />
        <span className="flex-1 text-right text-xs text-ink-muted">{t.d.nextLine}</span>
      </div>
    </form>
  );
}

/** Everything a visit can hold beyond its lines. Closed until wanted; what is filled in shows. */
function More({ w, chart }: { w: VisitWriter; chart: Chart }) {
  const t = useT();
  const v = w.visit!;
  const s = w.symptoms;
  const [title, setTitle] = useState('');
  const [value, setValue] = useState('');
  const big = [
    ['chief_complaints', t.clinical.chiefComplaints], ['diagnosis', t.visit.diagnosis], ['progress_notes', t.clinical.progressNotes],
    ...(chart.patient.sex === 'male' ? [] : [['female_complaint', t.visit.femaleComplaint]]), ['during_acute', t.visit.duringAcute], ['other_treatment', t.visit.otherTreatment],
  ] as [keyof VisitRow, string][];
  const group = (g: 'examination' | 'notes' | 'generals', k: string, text: string) => w.edit((x) => ({ ...x, [g]: Object.fromEntries(Object.entries({ ...x[g], [k]: text }).filter(([, y]) => y)) }));
  const setCustom = (custom: VisitSymptoms['custom']) => w.edit((x) => ({ ...x, custom }));
  const written = [...SYMPTOM_NOTE_FIELDS.filter((k) => s.notes?.[k]).map((k) => ['notes', k] as const), ...GENERAL_FIELDS.filter((k) => s.generals?.[k]).map((k) => ['generals', k] as const)];
  const filled = big.filter(([k]) => v[k]).length + Object.keys(s.examination ?? {}).length + (s.custom?.length ?? 0) + written.length;
  return (
    <details className="fold mt-3 rounded-[10px] border border-rule bg-surface" open={filled > 0 || undefined}>
      <summary className="press flex h-10 items-center gap-2 rounded-[10px] px-3 font-medium select-none hover:bg-paper-alt"><ChevronRight aria-hidden className="turn size-4" />{t.visit.more}: {t.visit.diagnosis.toLowerCase()}, {t.visit.examination.toLowerCase()}, {t.clinical.progressNotes.toLowerCase()}</summary>
      <div className="flex flex-col gap-3 px-3 pt-1 pb-3">
        {big.map(([k, name]) => <label key={k} className="flex flex-col gap-0.5 text-xs font-medium text-ink-muted">{name}<AutoText multiline value={(v[k] as string) ?? ''} label={name} onSave={(x) => w.save({ [k]: x })} className="text-sm font-normal text-ink" /></label>)}
        {written.map(([g, k]) => <label key={k} className="flex flex-col gap-0.5 text-xs font-medium text-ink-muted">{fieldName(k, t)}<AutoText multiline value={(s[g] as Record<string, string>)[k] ?? ''} label={fieldName(k, t)} onSave={(x) => group(g, k, x)} className="text-sm font-normal text-ink" /></label>)}
        <Section>{t.visit.examination}</Section>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
          {EXAM_FIELDS.map((k) => <label key={k} className="flex flex-col gap-0.5 text-xs font-medium text-ink-muted">{t.exam[k]}<AutoText value={s.examination?.[k] ?? ''} label={t.exam[k]} onSave={(x) => group('examination', k, x)} className="text-sm font-normal text-ink" /></label>)}
        </div>
        {s.custom?.map((c, i) => <label key={c.title} className="flex flex-col gap-0.5 text-xs font-medium text-ink-muted">{c.title}<AutoText value={c.value} label={c.title} onSave={(x) => setCustom(x ? s.custom!.map((y, j) => (j === i ? { ...y, value: x } : y)) : s.custom!.filter((_, j) => j !== i))} className="text-sm font-normal text-ink" /></label>)}
        <form className="flex items-center gap-2" onSubmit={(e) => {
          e.preventDefault();
          const same = s.custom?.some((c) => c.title.toLowerCase() === title.trim().toLowerCase());
          if (!title.trim() || !value.trim() || same) return;
          void setCustom([...(s.custom ?? []), { group: 'complaints', title: title.trim(), value: value.trim() }]);
          setTitle('');
          setValue('');
        }}>
          <input aria-label={t.visit.fieldTitle} placeholder={t.visit.ownField} value={title} onChange={(e) => setTitle(e.target.value)} className={cx(boxClass, 'h-9 w-44')} />
          <input aria-label={title || t.visit.ownField} value={value} onChange={(e) => setValue(e.target.value)} className={cx(boxClass, 'h-9 min-w-0 flex-1')} />
          <Button type="submit" small disabled={!title.trim() || !value.trim()}><Plus aria-hidden className="size-4" />{t.common.add}</Button>
        </form>
      </div>
    </details>
  );
}

function SeeAgain({ w }: { w: VisitWriter }) {
  const t = useT();
  const at = w.visit!.next_followup_at;
  const choices: [string, string][] = [[t.visit.week1, inDays(7)], [t.visit.weeks2, inDays(14)], [t.visit.month1, inDays(30)]];
  const date = at ? new Date(at) : null;
  const local = date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : '';
  return (
    <div className="flex flex-col gap-2">
      <Section right={at && <Pill tone="go">{day(at, t)}</Pill>}>{t.visit.seeAgain}</Section>
      <div className="flex flex-wrap gap-1.5">
        {choices.map(([name, d]) => <Chip key={name} on={d === local} onClick={() => void w.save({ next_followup_at: d === local ? null : noonOf(d) })}>{name}</Chip>)}
        <input type="date" aria-label={t.visit.pickDate} title={t.visit.pickDate} min={inDays(0)} value={local} onChange={(e) => void w.save({ next_followup_at: e.target.value ? noonOf(e.target.value) : null })} className={cx(boxClass, 'num h-8 w-[136px] text-[13px]')} />
      </div>
    </div>
  );
}

function Finish({ w, chart, rxLeft }: { w: VisitWriter; chart: Chart; rxLeft: boolean }) {
  const t = useT();
  const { busy, act } = useAct();
  const id = w.visit!.id;
  const hasRx = chart.prescriptions.some((p) => p.visit_id === id);
  const left = notNoted(w.symptoms);
  const empty = !(w.symptoms.lines?.length || w.symptoms.rubrics?.length) && !hasRx;
  const close = () => act(async () => {
    const at = new Date().toISOString();
    if (await w.save({ closed_at: at })) toast(t.d.visitClosed, { undo: () => write('visit_save', { id, patientId: chart.patient.id, set: { closed_at: null }, was: { closed_at: at } }) });
  });
  const discard = () => act(async () => {
    const at = new Date().toISOString();
    if (await w.save({ deleted_at: at })) toast(t.d.visitRemoved, { undo: () => write('visit_save', { id, patientId: chart.patient.id, set: { deleted_at: null }, was: { deleted_at: at } }) });
  });
  return (
    <div className="flex flex-col gap-2 border-t border-rule pt-4">
      {left.length > 0 && <p className="text-[13px] text-ink-muted" title={t.visit.reminders}><span className="font-medium">{t.visit.notNoted}:</span> {left.map((k) => fieldName(k, t).toLowerCase()).join(', ')}</p>}
      {rxLeft && <Note>{t.rx.title}: {t.d.notSavedRx}</Note>}
      <Button kind={hasRx ? 'primary' : 'secondary'} busy={busy} disabled={rxLeft} onClick={close}>{hasRx ? t.visit.close : t.visit.closeWithoutRx}</Button>
      {empty && <Button small kind="quiet" onClick={discard}>{t.d.discardVisit}</Button>}
    </div>
  );
}

// ---- what was, further down the same page ----

function History({ chart, earlier, canOpen, onOpen, playing, onPlaying }: { chart: Chart; earlier: VisitRow[]; canOpen: boolean; onOpen: (v: VisitRow) => void; playing: { id: string; at: number } | null; onPlaying: (p: { id: string; at: number } | null) => void }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2 pt-5 pb-4">
      <Section>{t.d.earlier}</Section>
      {earlier.length === 0 && <Empty>{t.d.noEarlier}</Empty>}
      {earlier.map((v) => {
        const s = readSymptoms(v.symptoms_json);
        const texts = symptomTexts(s, t);
        const rx = chart.prescriptions.filter((p) => p.visit_id === v.id);
        const recs = chart.recordings.filter((r) => r.visit_id === v.id);
        const rows = [[t.clinical.chiefComplaints, v.chief_complaints], [t.visit.diagnosis, v.diagnosis], [t.clinical.progressNotes, v.progress_notes], [t.visit.femaleComplaint, v.female_complaint], [t.visit.duringAcute, v.during_acute], [t.visit.otherTreatment, v.other_treatment], [t.visit.seeAgain, v.next_followup_at && day(v.next_followup_at, t)]].filter((r) => r[1]);
        return (
          <details key={v.id} className="fold rounded-[10px] border border-rule bg-surface">
            <summary className="press flex items-center gap-2 rounded-[10px] px-3 py-2 select-none hover:bg-paper-alt">
              <ChevronRight aria-hidden className="turn size-4 shrink-0" />
              <span className="min-w-0 flex-1"><span className="num font-medium">{day(v.visit_date, t)}</span> <span className="text-ink-muted">· {v.visit_type === 'initial_case' ? t.visit.first : t.visit.followUp}</span><span className="block truncate text-[13px] text-ink-muted">{v.chief_complaints || s.lines?.[0]?.text || v.progress_notes || t.d.empty}</span></span>
              {rx.some((p) => !p.replaced) && <Pill>℞ {rx.find((p) => !p.replaced)!.items.length}</Pill>}
            </summary>
            <div className="flex flex-col gap-3 px-4 pt-1 pb-4">
              {rows.map(([name, text]) => <p key={name} className="whitespace-pre-line"><span className="text-xs font-medium text-ink-muted">{name}</span><br />{text}</p>)}
              {texts.length > 0 && <ul className="list-disc space-y-0.5 pl-5">{texts.map((x, i) => <li key={i}>{x}</li>)}</ul>}
              {rx.map((p) => <RxCard key={p.id} rx={p} visit={v} chart={chart} />)}
              {recs.length > 0 && <Recordings list={recs} chart={chart} playing={playing} onPlaying={onPlaying} />}
              <div className="flex items-center justify-between text-xs text-ink-muted"><span>{v.doctor_name} · {clock(v.visit_date, t)}</span>{canOpen && <Button small onClick={() => onOpen(v)}>{t.visit.reopen}</Button>}</div>
            </div>
          </details>
        );
      })}
    </div>
  );
}

function Recordings({ list, chart, playing, onPlaying }: { list: RecordingRow[]; chart: Chart; playing: { id: string; at: number } | null; onPlaying: (p: { id: string; at: number } | null) => void }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const live = list.some((r) => r.status !== 'purged');
  return (
    <div className="pt-3">
      <Section right={live && <Button small kind="remove" onClick={() => setAsking(true)}>{t.recording.withdraw}</Button>}>{t.d.recordings} ({list.length})</Section>
      <ul className="flex flex-col gap-2">{list.map((r) => <Recording key={r.id} r={r} at={playing?.id === r.id ? playing : null} consent={chart.consents.find((c) => c.id === r.consent_id)} onStop={() => onPlaying(null)} />)}</ul>
      {asking && <Confirm title={t.d.withdrawTitle} body={fill(t.recording.withdrawBody, { name: chart.patient.full_name })} yes={t.recording.withdraw} onYes={() => write('consent_withdraw', { patientId: chart.patient.id })} onClose={() => setAsking(false)} />}
    </div>
  );
}

function Recording({ r, at, consent }: { r: RecordingRow; at: { id: string; at: number } | null; consent?: Chart['consents'][number]; onStop: () => void }) {
  const t = useT();
  const gone = r.status === 'purged';
  return (
    <li className="rounded-[10px] border border-rule bg-surface p-3">
      {gone ? <p className="text-ink-muted">{t.recording.audioDeleted}</p> : r.audio_here ? <Player id={r.id} ms={r.duration_ms} at={at} /> : <p className="text-ink-muted">{span(r.duration_ms)} · {t.recording.audioElsewhere}</p>}
      {r.raw_transcript && (
        <details className="fold pt-1">
          <summary className="press flex h-8 items-center gap-1.5 text-[13px] font-medium text-ink-muted select-none hover:text-ink"><ChevronRight aria-hidden className="turn size-3.5" />{t.voice.rawTranscript}. {t.recording.guess}</summary>
          <p className="max-h-[240px] overflow-y-auto rounded-lg bg-paper-alt p-3 whitespace-pre-line text-ink-muted select-text">{r.raw_transcript}</p>
          {!r.edited_transcript && <Button small kind="quiet" onClick={() => write('transcript_save', { id: r.id, set: { edited_transcript: r.raw_transcript }, was: { edited_transcript: '' } })}>{t.recording.copyToEdit}</Button>}
        </details>
      )}
      {r.edited_transcript && <label className="flex flex-col gap-0.5 pt-1 text-xs font-medium text-ink-muted">{t.voice.editedTranscript}<AutoText multiline value={r.edited_transcript} label={t.voice.editedTranscript} onSave={(x) => write('transcript_save', { id: r.id, set: { edited_transcript: x }, was: { edited_transcript: r.edited_transcript } }).then(() => true, () => false)} className="text-sm font-normal text-ink" /></label>}
      {consent && <p className="pt-1 text-xs text-ink-muted">{fill(t.d.consentBy, { name: consent.granted_by_name || '–', when: day(consent.granted_at, t) })}{consent.guardian_relation && ` (${consent.guardian_relation})`}</p>}
    </li>
  );
}

