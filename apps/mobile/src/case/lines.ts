import { cleanCustomFields, type CaseLine, type CaseRubric, type CustomField, type VisitSymptoms } from '@similia/core';

/** What to change in a case. Anything left out stays as it is. */
export interface SymptomPatch {
  /** Added, or put in place of the line with the same id. */
  lines?: CaseLine[];
  removeLines?: string[];
  addRubrics?: CaseRubric[];
  removeRubrics?: string[];
  generals?: VisitSymptoms['generals'];
  examination?: VisitSymptoms['examination'];
  notes?: VisitSymptoms['notes'];
  /** The whole list, since titles have to be compared with each other. */
  custom?: CustomField[];
}

export function readSymptoms(json: string): VisitSymptoms {
  try {
    const v: unknown = JSON.parse(json || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as VisitSymptoms) : {};
  } catch {
    return {};
  }
}

/** An emptied text is removed, so "not noted yet" stays true. */
function mergeTexts<T extends Partial<Record<string, string>>>(old: T | undefined, change: T | undefined): T | undefined {
  if (!change) return old;
  const out = Object.fromEntries(Object.entries({ ...old, ...change }).filter(([, v]) => v?.trim())) as T;
  return Object.keys(out).length ? out : undefined;
}

export function applySymptomPatch(old: VisitSymptoms, p: SymptomPatch): VisitSymptoms {
  let lines = old.lines ?? [];
  for (const line of p.lines ?? []) {
    lines = lines.some((l) => l.id === line.id) ? lines.map((l) => (l.id === line.id ? line : l)) : [...lines, line];
  }
  if (p.removeLines) lines = lines.filter((l) => !p.removeLines!.includes(l.id));
  let rubrics = old.rubrics ?? [];
  for (const r of p.addRubrics ?? []) if (!rubrics.some((x) => x.rubric_id === r.rubric_id)) rubrics = [...rubrics, r];
  if (p.removeRubrics) rubrics = rubrics.filter((r) => !p.removeRubrics!.includes(r.rubric_id));
  const custom = p.custom ? cleanCustomFields(p.custom) : (old.custom ?? []);
  const next: VisitSymptoms = {
    ...old,
    lines: lines.length ? lines : undefined,
    rubrics: rubrics.length ? rubrics : undefined,
    notes: mergeTexts(old.notes, p.notes),
    generals: mergeTexts(old.generals, p.generals),
    examination: mergeTexts(old.examination, p.examination),
    custom: custom.length ? custom : undefined,
  };
  return JSON.parse(JSON.stringify(next)) as VisitSymptoms;
}

/** Both versions of a case in one: every line of each. Where the same line differs, the text of each is kept. */
export function mergeSymptoms(shown: VisitSymptoms, other: VisitSymptoms): VisitSymptoms {
  const lines = [...(shown.lines ?? [])];
  for (const line of other.lines ?? []) {
    const at = lines.findIndex((l) => l.id === line.id);
    if (at < 0) lines.push(line);
    else {
      const mine = lines[at]!;
      const text = mine.text && line.text && mine.text !== line.text ? `${mine.text} / ${line.text}` : mine.text || line.text;
      lines[at] = { ...line, ...JSON.parse(JSON.stringify(mine)), text };
    }
  }
  const both = <T extends Partial<Record<string, string>>>(a: T | undefined, b: T | undefined): T => {
    const out: Record<string, string> = { ...b } as Record<string, string>;
    for (const [k, v] of Object.entries(a ?? {})) if (v) out[k] = out[k] && out[k] !== v ? `${v} / ${out[k]}` : v;
    return out as T;
  };
  const custom = [...(shown.custom ?? [])];
  for (const f of other.custom ?? []) {
    const at = custom.findIndex((c) => c.title.toLowerCase() === f.title.toLowerCase());
    if (at < 0) custom.push(f);
    else if (custom[at]!.value !== f.value) custom[at] = { ...custom[at]!, value: `${custom[at]!.value} / ${f.value}` };
  }
  return applySymptomPatch({ lines, custom, notes: both(shown.notes, other.notes), generals: both(shown.generals, other.generals), examination: both(shown.examination, other.examination) }, { addRubrics: [...(shown.rubrics ?? []), ...(other.rubrics ?? [])] });
}

/** A case as plain sentences, for the timeline and for comparing two versions. */
export function symptomTexts(s: VisitSymptoms): string[] {
  const line = (l: CaseLine) => [l.text, l.where, l.since, l.feels_like, l.better && `+ ${l.better}`, l.worse && `− ${l.worse}`].filter(Boolean).join(' · ');
  return [
    ...(s.lines ?? []).map(line).filter(Boolean),
    ...[s.notes, s.generals, s.examination].flatMap((g) => Object.entries(g ?? {}).map(([k, v]) => `${k.replaceAll('_', ' ')}: ${v}`)),
    ...(s.custom ?? []).map((c) => `${c.title}: ${c.value}`),
    ...(s.rubrics ?? []).map((r) => `${r.text} (${r.book})`),
  ];
}

/** The line a chain of answers began with. */
const rootId = (l: CaseLine): string => l.follows_id ?? l.id;

/**
 * What the patient has said before and is not gone, for a follow-up to ask about. `earlier` is oldest first.
 * Its latest answer comes along; one that was not asked about last time is still in the list.
 */
export function carriedLines(earlier: readonly VisitSymptoms[]): (CaseLine & { root: string })[] {
  const seen = new Map<string, CaseLine & { root: string }>();
  for (const v of earlier) {
    for (const l of v.lines ?? []) {
      if (!l.text) continue;
      seen.set(rootId(l), { ...seen.get(rootId(l)), ...l, root: rootId(l) });
    }
  }
  return [...seen.values()].filter((l) => l.change !== 'gone');
}

/** The answer to a line of an earlier visit. A changed mind keeps the details already written under it. */
export function answerTo(asked: CaseLine & { root: string }, old: CaseLine | undefined, change: NonNullable<CaseLine['change']>, newId: string): CaseLine {
  return old ? { ...old, change } : { id: newId, text: asked.text, follows_id: asked.root, ...(asked.filed_under ? { filed_under: asked.filed_under } : {}), change };
}

/** What nobody has written anything about yet. A reminder, not a requirement. */
export function notNoted(s: VisitSymptoms, wanted: readonly NonNullable<CaseLine['filed_under']>[]): NonNullable<CaseLine['filed_under']>[] {
  const texts: Partial<Record<string, string>> = { ...s.notes, ...s.generals, ...s.examination };
  return wanted.filter((f) => !texts[f] && !(s.lines ?? []).some((l) => l.filed_under === f));
}

/** What the speech model heard around a moment. */
export function heardAround(segmentsJson: string, atMs: number): string {
  try {
    const all = JSON.parse(segmentsJson) as { start_ms: number; end_ms: number; text: string }[];
    return all.filter((g) => g.end_ms > atMs - 10_000 && g.start_ms < atMs + 20_000).map((g) => g.text).join(' ').trim();
  } catch {
    return '';
  }
}
