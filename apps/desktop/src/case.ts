import { EXAM_FIELDS, GENERAL_FIELDS, localDayRange, SYMPTOM_NOTE_FIELDS, type CaseLine, type CaseRubric, type CustomField, type Visit, type VisitSymptoms } from '@similia/core';
import { useEffect, useReducer, useRef } from 'react';
import { ApiError, call, checkPulse } from './api';
import { useT } from './strings';
import type { Chart, VisitRow } from './types';
import { say, toast, useUnsaved } from './ui';

export function readSymptoms(json: string | undefined): VisitSymptoms {
  try {
    const v: unknown = JSON.parse(json || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as VisitSymptoms) : {};
  } catch {
    return {};
  }
}

/** Both versions of a case in one. Where the same line or field differs, the text of each is kept. */
export function mergeSymptoms(a: VisitSymptoms, b: VisitSymptoms): VisitSymptoms {
  const both = (x = '', y = '') => (!x || !y || x === y ? x || y : `${x} / ${y}`);
  const lines = [...(a.lines ?? [])];
  for (const l of b.lines ?? []) {
    const at = lines.findIndex((x) => x.id === l.id);
    if (at < 0) lines.push(l);
    else {
      const mine = lines[at]!;
      const out = { ...l, ...mine, text: both(mine.text, l.text) };
      for (const k of ['since', 'where', 'feels_like', 'better', 'worse'] as const) if (mine[k] || l[k]) out[k] = both(mine[k], l[k]);
      lines[at] = out;
    }
  }
  const texts = (x: Record<string, string | undefined> = {}, y: Record<string, string | undefined> = {}) => Object.fromEntries([...new Set([...Object.keys(x), ...Object.keys(y)])].map((k) => [k, both(x[k], y[k])]));
  const custom: CustomField[] = [...(a.custom ?? [])];
  for (const f of b.custom ?? []) {
    const at = custom.findIndex((c) => c.title.toLowerCase() === f.title.toLowerCase());
    if (at < 0) custom.push(f);
    else custom[at] = { ...custom[at]!, value: both(custom[at]!.value, f.value) };
  }
  const rubrics = [...(a.rubrics ?? [])];
  for (const r of b.rubrics ?? []) if (!rubrics.some((x) => x.rubric_id === r.rubric_id)) rubrics.push(r);
  return { ...b, ...a, lines, rubrics, custom, notes: texts(a.notes, b.notes), generals: texts(a.generals, b.generals), examination: texts(a.examination, b.examination) };
}

type T = ReturnType<typeof useT>;

/** The name of what a line is filed under. */
export function fieldName(key: string, t: T): string {
  return (t.notes as Record<string, string>)[key] ?? (t.generals as Record<string, string>)[key] ?? (t.exam as Record<string, string>)[key] ?? key;
}

export function lineDetails(l: CaseLine, t: T): string {
  return [
    l.filed_under && fieldName(l.filed_under, t),
    l.where,
    l.since && `${t.visit.since.toLowerCase()}: ${l.since}`,
    l.feels_like && `${t.visit.feelsLike.toLowerCase()}: ${l.feels_like}`,
    l.better && `${t.visit.betterFrom.toLowerCase()}: ${l.better}`,
    l.worse && `${t.visit.worseFrom.toLowerCase()}: ${l.worse}`,
  ].filter(Boolean).join(' · ');
}

/** A case as plain sentences, for reading back and for comparing two versions. */
export function symptomTexts(s: VisitSymptoms, t: T): string[] {
  const change = { better: t.visit.better, same: t.visit.sameAsBefore, worse: t.visit.worse, gone: t.visit.gone };
  return [
    ...(s.lines ?? []).map((l) => [l.text || t.visit.marked, l.change && change[l.change], lineDetails(l, t)].filter(Boolean).join(' · ')),
    ...[s.notes, s.generals, s.examination].flatMap((g) => Object.entries(g ?? {}).filter(([, v]) => v).map(([k, v]) => `${fieldName(k, t)}: ${v}`)),
    ...(s.custom ?? []).map((c) => `${c.title}: ${c.value}`),
    ...(s.rubrics ?? []).map((r) => `${r.text} (${r.book})`),
  ];
}

/** What the patient still had at the end of the earlier visits: the newest answer to each line, without what is gone. */
export function stillThere(earlier: readonly Visit[]): CaseLine[] {
  const open = new Map<string, CaseLine>();
  for (const v of [...earlier].sort((a, b) => a.visit_date.localeCompare(b.visit_date))) {
    for (const l of readSymptoms(v.symptoms_json).lines ?? []) {
      if (l.follows_id) {
        const before = open.get(l.follows_id);
        open.delete(l.follows_id);
        if (l.change !== 'gone' && (l.text || before)) open.set(l.id, { ...l, text: l.text || before!.text });
      } else if (l.text) open.set(l.id, l);
    }
  }
  return [...open.values()];
}

/** Among what homoeopaths usually ask, what no line or field of this visit covers. */
export function notNoted(s: VisitSymptoms): string[] {
  const has = new Set([...(s.lines ?? []).map((l) => l.filed_under), ...Object.keys({ ...s.notes, ...s.generals })]);
  return ['mind', 'thermal', 'thirst', 'appetite', 'sleep', 'stool'].filter((k) => !has.has(k as never));
}



// ---- the visit being written ----

type Patch = Partial<Visit>;
const pick = (row: Visit, keys: string[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, (row as unknown as Record<string, unknown>)[k]]));
const isOpen = (v: Visit) => !v.closed_at && !v.deleted_at;

export interface VisitWriter {
  /** The visit as typed, or null before its first line. */
  visit: VisitRow | null;
  symptoms: VisitSymptoms;
  state: 'saved' | 'saving' | 'waiting';
  save: (set: Patch) => Promise<boolean>;
  edit: (change: (s: VisitSymptoms) => VisitSymptoms) => Promise<boolean>;
  /** Makes the visit exist, for a prescription written before any line. Its id. */
  ensure: () => Promise<string>;
  /** Goes on with an earlier visit. */
  reopen: (v: VisitRow) => void;
}

/**
 * Keeps one visit in step with the database. Changes go out one at a time, each with what it replaced,
 * so an edit made on a phone in between becomes a conflict and is not lost. A change that could not be
 * stored is tried again and stays on screen.
 */
export function useVisit(chart: Chart, appointmentId: string | null): VisitWriter {
  const t = useT();
  const [, render] = useReducer((n: number) => n + 1, 0);
  const s = useRef({ id: '', base: null as VisitRow | null, seen: false, pending: {} as Patch, sending: {} as Patch, run: null as Promise<boolean> | null, stuck: false, chosen: '', live: true }).current;
  if (!s.id) s.id = crypto.randomUUID();
  const latest = useRef({ chart, appointmentId, t });
  latest.current = { chart, appointmentId, t };

  const take = () => {
    if (s.run) return;
    const { chart } = latest.current;
    const today = localDayRange(new Date()).from;
    if (s.base) {
      const row = chart.visits.find((v) => v.id === s.base!.id);
      // An answer that was on its way while we saved is older than what we have.
      if (row && row.hlc < s.base.hlc) return;
      if (row && isOpen(row)) {
        s.base = row;
        s.seen = true;
        return;
      }
      if (!row && !s.seen) return;
      s.base = null;
      s.chosen = '';
      s.id = crypto.randomUUID();
    }
    const open = chart.visits.find((v) => isOpen(v) && (v.id === s.chosen || v.visit_date >= today));
    if (open) {
      s.base = open;
      s.id = open.id;
      s.seen = true;
    }
  };
  const taken = useRef<Chart | null>(null);
  if (taken.current !== chart) {
    taken.current = chart;
    take();
  }

  const send = async (): Promise<boolean> => {
    let ok = true;
    while (Object.keys(s.pending).length) {
      s.sending = s.pending;
      s.pending = {};
      const { chart, appointmentId } = latest.current;
      const patientId = chart.patient.id;
      try {
        const args = s.base
          ? { id: s.id, patientId, set: s.sending, was: pick(s.base, Object.keys(s.sending)) }
          : { id: s.id, patientId, set: { visit_type: chart.visits.length ? 'follow_up' : 'initial_case', appointment_id: appointmentId, ...s.sending } };
        const row = await call<VisitRow | null>('visit_save', args);
        s.base = row && isOpen(row) ? row : null;
        s.seen = false;
        if (!s.base) {
          s.id = crypto.randomUUID();
          s.chosen = '';
        }
        s.sending = {};
        s.stuck = false;
      } catch (e) {
        const code = e instanceof ApiError ? e.code : 'failed';
        if (['forbidden', 'invalid', 'gone'].includes(code)) {
          s.sending = {};
          ok = false;
          toast(say(e, latest.current.t), { bad: true });
        } else {
          s.pending = { ...s.sending, ...s.pending };
          s.sending = {};
          s.stuck = true;
          render();
          if (code === 'locked' || !s.live) return false;
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
      render();
    }
    return ok;
  };
  const kick = (): Promise<boolean> => {
    s.run ??= send().finally(() => {
      s.run = null;
      take();
      render();
      void checkPulse().catch(() => {});
    });
    render();
    return s.run;
  };
  const save = (set: Patch) => {
    s.pending = { ...s.pending, ...set };
    return kick();
  };
  useUnsaved(() => s.run ?? undefined);
  useEffect(() => {
    s.live = true;
    return () => void (s.live = false);
  }, []);

  const shown = (): VisitRow | null => (s.base || Object.keys(s.pending).length || Object.keys(s.sending).length ? ({ id: s.id, symptoms_json: '{}', visit_date: new Date().toISOString(), ...s.base, ...s.sending, ...s.pending } as VisitRow) : null);
  const visit = shown();
  return {
    visit,
    symptoms: readSymptoms(visit?.symptoms_json),
    state: s.stuck ? 'waiting' : s.run ? 'saving' : 'saved',
    save,
    edit: (change) => {
      const next = change(readSymptoms(shown()?.symptoms_json));
      return save({ symptoms_json: JSON.stringify(next) });
    },
    ensure: async () => {
      if (!s.base) {
        const id = s.id;
        if (!(await save({ symptoms_json: shown()?.symptoms_json ?? '{}' }))) throw new ApiError('failed', 'visit');
        return id;
      }
      return s.base.id;
    },
    reopen: (v) => {
      if (s.base || s.run) return;
      s.chosen = v.id;
      s.id = v.id;
      s.base = v;
      s.seen = false;
      if (v.closed_at) void save({ closed_at: null });
      else render();
    },
  };
}

/** From the books, where the case page is not open: adds a rubric to today's visit, or starts one. */
export async function addRubric(patientId: string, rubric: CaseRubric): Promise<() => Promise<unknown>> {
  const chart = await call<Chart>('chart', { id: patientId });
  const today = localDayRange(new Date()).from;
  const open = chart.visits.find((v) => isOpen(v) && v.visit_date >= today);
  const id = open?.id ?? crypto.randomUUID();
  const put = async (change: (r: CaseRubric[]) => CaseRubric[]) => {
    const now = open || change([]).length === 0 ? (await call<Chart>('chart', { id: patientId })).visits.find((v) => v.id === id) : undefined;
    const old = readSymptoms(now?.symptoms_json);
    const symptoms_json = JSON.stringify({ ...old, rubrics: change(old.rubrics ?? []) });
    await call('visit_save', now ? { id, patientId, set: { symptoms_json }, was: { symptoms_json: now.symptoms_json } } : { id, patientId, set: { visit_type: chart.visits.length ? 'follow_up' : 'initial_case', symptoms_json } });
    await checkPulse();
  };
  await put((r) => (r.some((x) => x.rubric_id === rubric.rubric_id) ? r : [...r, rubric]));
  return () => put((r) => r.filter((x) => x.rubric_id !== rubric.rubric_id));
}
