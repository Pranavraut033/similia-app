import { buildRxItem, COMMON_POTENCIES, parseRxLine, renderPrescriptionHtml, type RxDraft, type RxItemInput } from '@similia/core';
import { Printer, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { call, useCommand, write } from '../api';
import type { VisitWriter } from '../case';
import { ago, day, fill, useT, type Strings } from '../strings';
import type { Chart, ClinicInfo, RxRow, VisitRow } from '../types';
import { AutoText, Button, Chip, cx, IconButton, inputClass, Note, Pill, Section, toast, useAct } from '../ui';

/** `amend` is the visit whose prescription is being replaced. */
export interface RxDraftState { line: string; items: RxItemInput[]; notes: string; amend?: string; remedy?: { typed: string; name: string; id: string | null } }

const line = (i: Pick<RxItemInput, 'dose' | 'frequency' | 'duration_days' | 'instructions'>, t: Strings) =>
  [i.dose, i.frequency, i.duration_days ? fill(t.rx.days, { n: i.duration_days }) : '', i.instructions].filter(Boolean).join(' · ');

/** A prescription line, drawn like the label on a dispensary vial. */
export function Vial({ remedy, potency, text, missing, onRemove }: { remedy: string; potency: string; text: string; missing?: string; onRemove?: () => void }) {
  const t = useT();
  return (
    <div className="vial flex items-stretch overflow-hidden rounded-[10px] border border-rule bg-surface">
      <span aria-hidden className="w-2.5 shrink-0 bg-amber" />
      <div className="min-w-0 flex-1 px-3 py-2.5">
        <p className={cx('text-[17px] leading-tight font-bold break-words', !remedy && 'text-ink-muted')}>{remedy || t.rx.remedy}</p>
        {text && <p className="text-[13px] text-ink-muted">{text}</p>}
        {missing && <p className="text-[13px] font-medium text-amber">{missing}</p>}
      </div>
      <div className="flex items-center gap-1 pr-2">
        {onRemove && <IconButton label={fill(t.d.removeItem, { name: remedy })} onClick={onRemove}><X className="size-4" /></IconButton>}
        <span className="num grid size-[52px] place-items-center rounded-full bg-amber-soft text-sm font-bold text-amber">{potency || '–'}</span>
      </div>
    </div>
  );
}

export function RxCard({ rx, visit, chart, onChange }: { rx: RxRow; visit: VisitRow; chart: Chart; onChange?: () => void }) {
  const t = useT();
  const print = usePrint(chart);
  return (
    <div className={cx('flex flex-col gap-2', !!rx.replaced && 'rounded-[10px] border border-dashed border-rule p-2')}>
      <div className="flex items-center gap-2 text-[13px] text-ink-muted"><span className="num min-w-0 flex-1 truncate">{fill(t.d.rxFrom, { when: ago(rx.issued_at, t) })}</span>{!!rx.replaced && <Pill>{t.rx.replaced}</Pill>}</div>
      {rx.items.map((i) => <Vial key={i.id} remedy={i.remedy_name} potency={i.potency} text={line(i, t)} />)}
      {rx.notes && <p className="text-[13px]">{rx.notes}</p>}
      <div className="flex gap-2">
        <Button small onClick={() => print(rx, visit)}><Printer aria-hidden className="size-4" />{t.rx.print}</Button>
        {onChange && <Button small onClick={onChange}>{t.rx.change}</Button>}
      </div>
    </div>
  );
}

/** Prints through the system's own window. The page itself comes from packages/core, as on the phone. */
function usePrint(chart: Chart): (rx: RxRow, visit: VisitRow) => void {
  const t = useT();
  const info = useCommand<ClinicInfo>('clinic');
  return (rx, visit) => {
    const clinic = info.data?.clinic;
    if (!clinic) return;
    if (!clinic.address || !(rx.doctor_reg_no || clinic.doctor_reg_no)) return toast(t.rx.letterheadMissing, { bad: true });
    const html = renderPrescriptionHtml({
      clinic,
      doctor: { name: rx.doctor_name ?? '', reg_no: rx.doctor_reg_no ?? '' },
      patient: { ...chart.patient, allergies: chart.patient.allergies ?? '' },
      visit,
      prescription: rx,
      items: rx.items,
    }, t.locale);
    printHtml(html);
  };
}

function printHtml(html: string): void {
  document.querySelector('.print-only')?.remove();
  const page = new DOMParser().parseFromString(html, 'text/html');
  const host = document.createElement('div');
  host.className = 'print-only';
  host.lang = page.documentElement.lang;
  // Its own style sheet, kept apart from the app's.
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = (page.querySelector('style')?.textContent ?? '').replace(/@page\s*\{[^}]*\}/, '').replace(/\bbody\s*\{/, ':host {').replace('"Instrument Sans"', '"Instrument Sans Variable", "Nirmala UI"');
  root.append(style, ...page.body.childNodes);
  document.body.append(host);
  const title = document.title;
  document.title = page.title;
  const done = () => {
    document.title = title;
  };
  window.addEventListener('afterprint', done, { once: true });
  // Tauri answers window.print() on the Mac with a promise.
  Promise.resolve(window.print() as unknown).catch((e: unknown) => {
    done();
    toast(String((e as Error)?.message ?? e), { bad: true });
  });
}

const parsed = (d: RxDraftState): RxDraft => {
  const r = parseRxLine(d.line);
  return d.remedy && d.remedy.typed === r.remedy ? { ...r, remedy: d.remedy.name, remedyId: d.remedy.id } : r;
};

export function Prescription({ chart, w, draft, setDraft, clearDraft }: { chart: Chart; w: VisitWriter; draft: RxDraftState; setDraft: (n: RxDraftState | ((o: RxDraftState) => RxDraftState)) => void; clearDraft: () => void }) {
  const t = useT();
  const print = usePrint(chart);
  const { busy, act } = useAct();
  const visitOf = (r: RxRow) => chart.visits.find((v) => v.id === r.visit_id);
  // This visit's own, or the newest one while no visit is open.
  const current = chart.prescriptions.find((r) => !r.replaced && (w.visit ? r.visit_id === w.visit.id : true));
  const replacing = !!draft.amend;
  const writing = replacing || !current || draft.items.length > 0 || !!draft.line || (!w.visit && !!current);
  const old = chart.prescriptions.filter((r) => r.replaced && w.visit && r.visit_id === w.visit.id);
  const [more, setMore] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const now = parsed(draft);
  const typed = parseRxLine(draft.line).remedy;
  const { item, missing } = buildRxItem(now);
  const words: Record<string, string> = { remedy: t.rx.remedy, potency: t.clinical.potency, dose: t.clinical.dose, frequency: t.clinical.frequency };
  const suggestions = useSuggestions(typed);
  const other = draft.remedy?.typed === typed ? [] : suggestions.filter((s) => s.canonical_name.toLowerCase() !== typed.toLowerCase());
  const exact = suggestions.find((s) => s.canonical_name.toLowerCase() === typed.toLowerCase());

  const add = () => {
    if (!item) return;
    setDraft((d) => ({ ...d, line: '', remedy: undefined, items: [...d.items, { ...item, remedy_id: item.remedy_id ?? exact?.id ?? null }] }));
    input.current?.focus();
  };
  const save = (andPrint: boolean) => act(async () => {
    const visitId = draft.amend ?? (await w.ensure());
    const id = await write<string>('rx_save', { visitId, items: draft.items, notes: draft.notes });
    clearDraft();
    if (!andPrint) return;
    const fresh = await call<Chart>('chart', { id: chart.patient.id });
    const rx = fresh.prescriptions.find((r) => r.id === id);
    const visit = fresh.visits.find((v) => v.id === visitId);
    if (rx && visit) print(rx, visit);
  });
  const change = (r: RxRow) => {
    setDraft({ line: '', notes: r.notes, amend: r.visit_id, items: r.items.map(({ remedy_name, remedy_id, potency, dose, frequency, duration_days, instructions }) => ({ remedy_name, remedy_id, potency, dose, frequency, duration_days, instructions })) });
  };

  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-lg font-bold">{t.rx.title}</h3>
      {current && !replacing && <RxCard rx={current} visit={visitOf(current) ?? (w.visit as VisitRow)} chart={chart} onChange={() => change(current)} />}
      {writing && (
        <div className="flex flex-col gap-2.5">
          {replacing && <Note>{t.rx.changeBody}</Note>}
          {draft.items.map((i, n) => <Vial key={n + i.remedy_name} remedy={i.remedy_name} potency={i.potency} text={line(i, t)} onRemove={() => { setDraft((d) => ({ ...d, items: d.items.filter((_, m) => m !== n) })); toast(t.d.lineRemoved, { undo: async () => setDraft((d) => ({ ...d, items: [...d.items.slice(0, n), i, ...d.items.slice(n)] })) }); }} />)}
          <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <input ref={input} aria-label={t.rx.write} aria-describedby="rx-hint" placeholder={t.rx.write} value={draft.line} spellCheck={false} onChange={(e) => setDraft((d) => ({ ...d, line: e.target.value }))} className={inputClass} />
            <p id="rx-hint" className="text-xs text-ink-muted">{t.rx.writeHint}</p>
            {draft.line.trim() && (
              <>
                <Vial remedy={now.remedy} potency={now.potency} text={line({ dose: now.dose, frequency: now.frequency, duration_days: Number(now.days) || 0, instructions: now.instructions }, t)} missing={missing.length ? fill(t.rx.missing, { what: missing.map((m) => words[m] ?? m).join(', ').toLowerCase() }) : undefined} />
                {other.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group">
                    {other.slice(0, 4).map((s, n) => <Chip key={s.id} onClick={() => { setDraft((d) => ({ ...d, remedy: { typed, name: s.canonical_name, id: s.id } })); input.current?.focus(); }}>{n ? s.canonical_name : fill(t.rx.didYouMean, { name: s.canonical_name })}</Chip>)}
                  </div>
                )}
                {!now.potency && now.remedy && <div className="flex flex-wrap gap-1.5" role="group" aria-label={t.clinical.potency}>{COMMON_POTENCIES.map((p) => <Chip key={p} size="s" onClick={() => { setDraft((d) => ({ ...d, line: `${typed} ${p} ${d.line.trim().slice(typed.length).trim()} `.replace(/ +/g, ' ') })); input.current?.focus(); }}>{p}</Chip>)}</div>}
                <Button type="submit" small disabled={!item} className="self-start">{t.rx.addThis}</Button>
              </>
            )}
          </form>
          {draft.items.length > 0 && (
            <>
              <AutoText value={draft.notes} label={t.d.addNote} placeholder={t.d.addNote} onSave={(notes) => setDraft((d) => ({ ...d, notes }))} />
              <div className="flex flex-wrap gap-2">
                <Button kind="primary" busy={busy} disabled={!!draft.line.trim()} onClick={() => save(true)}><Printer aria-hidden className="size-4" />{t.d.saveAndPrint}</Button>
                <Button busy={busy} disabled={!!draft.line.trim()} onClick={() => save(false)}>{t.common.save}</Button>
              </div>
            </>
          )}
          {(replacing || draft.items.length > 0) && <Button small kind="quiet" className="self-start" onClick={() => { const kept = draft; clearDraft(); toast(t.visit.discard, { undo: async () => setDraft(kept) }); }}>{replacing ? t.common.cancel : t.visit.discard}</Button>}
        </div>
      )}
      {old.length > 0 && (
        <>
          <Button small kind="quiet" className="self-start" aria-expanded={more} onClick={() => setMore(!more)}>{t.rx.replaced} ({old.length})</Button>
          {more && old.map((r) => <RxCard key={r.id} rx={r} visit={visitOf(r)!} chart={chart} />)}
        </>
      )}
    </div>
  );
}

interface Remedy { id: string; canonical_name: string; abbrev: string }

function useSuggestions(typed: string): Remedy[] {
  const [found, setFound] = useState<{ typed: string; list: Remedy[] }>({ typed: '', list: [] });
  useEffect(() => {
    if (typed.length < 2) return;
    let live = true;
    const timer = setTimeout(() => call<Remedy[]>('remedy_suggest', { text: typed }).then((list) => live && setFound({ typed, list }), () => {}), 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [typed]);
  return found.typed === typed ? found.list : [];
}
