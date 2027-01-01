import { ChevronLeft } from 'lucide-react';
import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { call, useCommand, useSearch } from '../api';
import { addRubric } from '../case';
import { fill, useT } from '../strings';
import type { BookHit, Go, Place } from '../types';
import { Button, Chip, boxClass, cx, Empty, Note, Section, toast, useAct, Waiting } from '../ui';
import type { RxDraftState } from './Rx';

// The last search stays while the app is open: going to the case and back is the usual way to use this.
let lastQuery = '';

export function Books({ place, go }: { place: Place; go: Go }) {
  const t = useT();
  const [query, setQuery] = useState(lastQuery);
  const asked = useDeferredValue(query.trim());
  const [open, setOpen] = useState<string | null>(null);
  const [organon, setOrganon] = useState(false);
  const found = useSearch<BookHit[]>('book_search', asked.length > 1 ? { query: asked } : null);
  const input = useRef<HTMLInputElement>(null);
  const { act } = useAct();
  useEffect(() => {
    lastQuery = query;
  }, [query]);
  useEffect(() => input.current?.select(), []);
  const who = place.patientId && place.patientName ? { id: place.patientId, name: place.patientName } : null;
  const hits = asked.length > 1 ? found.data ?? [] : [];
  const rubrics = hits.filter((h) => h.kind === 'rubric');
  const texts = hits.filter((h) => h.kind === 'mm');
  const put = (h: BookHit) => act(async () => {
    const undo = await addRubric(who!.id, { rubric_id: h.id, text: h.title, book: h.subtitle });
    toast(fill(t.d.rubricAdded, { name: who!.name }), { undo });
  });
  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <section className="flex min-h-0 flex-col border-r border-rule px-6 pt-5">
        <div className="flex items-center justify-between gap-3 pb-3">
          <h1 className="text-2xl font-bold">{t.tabs.books}</h1>
          {who ? <Button small onClick={() => go('patients', who)}><ChevronLeft aria-hidden className="size-4" />{who.name}</Button> : null}
        </div>
        <div className="flex gap-2 pb-3">
          <input ref={input} autoFocus type="search" aria-label={t.d.searchBooks} placeholder={t.d.searchBooks} value={query} onChange={(e) => { setQuery(e.target.value); setOrganon(false); }} className={cx(boxClass, 'h-10 min-w-0 flex-1')} />
          <Chip on={organon} size="l" onClick={() => { setOrganon(!organon); setOpen(null); }}>{t.d.organon}</Chip>
        </div>
        <div className="scrolls -mx-1 flex min-h-0 flex-1 flex-col gap-3 px-1 pb-6">
          {!who && <p className="text-[13px] text-ink-muted">{t.d.noCaseOpen}</p>}
          {asked.length > 1 && !found.data && <Waiting error={found.error} reload={found.reload} />}
          {asked.length > 1 && found.data && hits.length === 0 && <Empty>{fill(t.books.noResults, { query: asked })}</Empty>}
          {rubrics.length > 0 && <Section>{t.d.rubrics} ({rubrics.length})</Section>}
          {rubrics.length > 0 && <Note>{t.books.ocr} {t.books.noGrades}</Note>}
          <ul className="flex flex-col">
            {rubrics.map((h) => (
              <li key={h.id} className="group border-t border-rule py-2">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1"><p className="font-medium select-text">{h.title}</p><p className="text-xs text-ink-muted">{h.subtitle} · {fill(t.books.remedies, { n: h.remedies.length })}</p></div>
                  {who && <Button small onClick={() => put(h)}>{t.books.addToCase}</Button>}
                </div>
                {h.remedies.length > 0 && <Remedies names={h.remedies} />}
              </li>
            ))}
          </ul>
          {texts.length > 0 && <Section>{t.d.materiaMedica} ({texts.length})</Section>}
          <ul className="flex flex-col gap-1">
            {texts.map((h) => (
              <li key={h.id}>
                <button type="button" aria-current={open === h.remedyId ? 'true' : undefined} onClick={() => { setOpen(h.remedyId); setOrganon(false); }} className={cx('press w-full rounded-lg px-3 py-2 text-left', open === h.remedyId ? 'bg-forest-soft' : 'hover:bg-paper-alt')}>
                  <span className="font-medium">{h.title}</span> <span className="text-xs text-ink-muted">{h.subtitle}</span>
                  <span className="line-clamp-2 text-[13px] text-ink-muted">{h.snippet}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <section className="scrolls min-h-0 px-6 py-5">
        {organon ? <Organon query={asked} /> : open ? <Remedy key={open} id={open} who={who} go={go} /> : <div className="grid h-full place-items-center text-center text-ink-muted">{t.d.readAll}</div>}
      </section>
    </div>
  );
}

function Remedies({ names }: { names: string[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? names : names.slice(0, 14);
  return <p className="pt-1 text-[13px] select-text">{shown.join(', ')}{names.length > 14 && <> <button type="button" className="font-medium text-forest underline underline-offset-2" onClick={() => setAll(!all)}>{all ? '–' : `+${names.length - 14}`}</button></>}</p>;
}

function Remedy({ id, who, go }: { id: string; who: { id: string; name: string } | null; go: Go }) {
  const t = useT();
  const { act } = useAct();
  const r = useCommand<{ remedy: { canonical_name: string; abbrev: string; common_name: string | null }; sections: { id: number; section_heading: string; body_text: string; title: string; author: string; year: number }[] }>('book_remedy', { id });
  if (!r.data) return <Waiting error={r.error} reload={r.reload} />;
  const { remedy, sections } = r.data;
  const name = remedy.canonical_name;
  const prescribe = () => act(async () => {
    const key = `rx:${who!.id}`;
    const old = (await call<RxDraftState | null>('draft_get', { key })) ?? { line: '', items: [], notes: '' };
    await call('draft_save', { key, patientId: who!.id, body: { ...old, line: `${name} `, remedy: { typed: name, name, id } } });
    go('patients', who!);
  });
  let book = '';
  return (
    <article className="mx-auto max-w-[68ch] select-text">
      <header className="flex items-start justify-between gap-3 pb-2">
        <div><h2 className="text-xl font-bold">{name}</h2><p className="text-ink-muted">{[remedy.abbrev, remedy.common_name].filter(Boolean).join(' · ')}</p></div>
        {who && <Button small onClick={prescribe}>{t.d.addRemedyToRx}</Button>}
      </header>
      <Note>{t.books.ocr}</Note>
      {sections.map((s) => {
        const head = s.title !== book;
        book = s.title;
        return (
          <section key={s.id} className="pt-3">
            {head && <p className="mb-2 border-t border-rule pt-3 text-[13px] text-ink-muted">{s.title}, {s.author}, {s.year}</p>}
            <h3 className="text-[13px] font-bold text-forest">{s.section_heading}</h3>
            <p className="leading-relaxed whitespace-pre-line">{s.body_text}</p>
          </section>
        );
      })}
    </article>
  );
}

function Organon({ query }: { query: string }) {
  const t = useT();
  const o = useCommand<{ number: number; body_text: string }[]>('book_organon');
  if (!o.data) return <Waiting error={o.error} reload={o.reload} />;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const n = /^\d+$/.test(query) ? Number(query) : null;
  const list = o.data.filter((a) => (n ? a.number === n : words.every((w) => a.body_text.toLowerCase().includes(w))));
  return (
    <div className="mx-auto flex max-w-[68ch] flex-col gap-4 select-text">
      <h2 className="text-xl font-bold">{t.d.organon}</h2>
      {list.length === 0 && <Empty>{fill(t.books.noResults, { query })}</Empty>}
      {list.map((a) => <section key={a.number} className="[content-visibility:auto]"><h3 className="num text-[13px] font-bold text-forest">{fill(t.d.aphorism, { n: a.number })}</h3><p className="leading-relaxed whitespace-pre-line">{a.body_text}</p></section>)}
    </div>
  );
}
