import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import type * as SQLite from 'expo-sqlite';
import { fill, type CaseRubric } from '@similia/core';
import { useApp, useBack, useColors, useData } from '../shell/context';
import { readSymptoms } from '../case/lines';
import { buildGrid, chapterPage, getRubrics, listAphorisms, listBookRemedies, listBooks, listChapters, readRemedy, searchRubrics, searchText, type Book, type Rubric } from '../db/books';
import { getPatient, listVisits, loadDraft, patchVisit, saveDraft } from '../db/repository';
import { Button, Card, Chips, Empty, Field, Header, Notice, Page, Press, Row, Section, T, Waiting, k } from '../ui/kit';

type Where = { at: 'home' } | { at: 'book'; book: Book } | { at: 'chapter'; book: Book; chapter: string } | { at: 'remedy'; id: string; name: string } | { at: 'grid' };

/** Rubrics go into the open case, or into a grid of their own while there is none. */
function useGrid(beside: boolean) {
  const { db, actor, deviceId, nav, picked, setPicked, attempt, toast, s, x } = useApp();
  const page = nav.place.pages.at(-1);
  const at = page?.kind === 'visit' || page?.kind === 'rx' ? page.visitId : null;
  const patientId = nav.place.patientId;
  const open = useData(async () => {
    const visit = at && patientId ? (await listVisits(db, actor, patientId)).find((v) => v.id === at) : undefined;
    // From the Books tab an old case is out of sight, so nothing is written into it.
    if (!visit || (visit.closed_at && !beside)) return null;
    return { name: (await getPatient(db, actor, patientId!))?.full_name ?? '', rubrics: readSymptoms(visit.symptoms_json).rubrics ?? [] };
  }, [db, actor.id, at, patientId, beside]);
  const visitId = open.data ? at : null;
  const list = open.data ? open.data.rubrics : picked;
  return {
    visitId,
    whose: open.data ? fill(s.rx.forPatient, { name: open.data.name }) : '',
    list,
    add: (r: Rubric) =>
      attempt(async () => {
        const one: CaseRubric = { rubric_id: r.id, text: `${r.chapter}; ${r.text}`, book: r.book };
        if (visitId) await patchVisit(db, actor, deviceId, visitId, { addRubrics: [one] });
        else if (!picked.some((p) => p.rubric_id === r.id)) setPicked([...picked, one]);
        toast({ text: open.data ? `${x.addedToCase}: ${open.data.name}` : x.addedToGrid });
      }),
    remove: (id: string) =>
      attempt(async () => {
        if (visitId) await patchVisit(db, actor, deviceId, visitId, { removeRubrics: [id] });
        else setPicked(picked.filter((p) => p.rubric_id !== id));
      }),
  };
}
type Grid = ReturnType<typeof useGrid>;

export function Books({ beside }: { beside?: boolean }) {
  const { books, s, nav } = useApp();
  const [stack, setStack] = useState<Where[]>([{ at: 'home' }]);
  const [query, setQuery] = useState('');
  const grid = useGrid(!!beside);
  const where = stack.at(-1)!;
  const go = (w: Where) => setStack([...stack, w]);
  const back = () => setStack(stack.slice(0, -1));
  useBack(() => {
    if (stack.length < 2 || (!beside && nav.place.tab !== 'books') || (beside && nav.place.tab !== 'patients')) return false;
    back();
    return true;
  });
  if (!books) return <Page header={<Header title={s.tabs.books} />}><Notice tone="stop" text={s.books.notInstalled} /></Page>;
  const up = { onBack: stack.length > 1 ? back : undefined, backLabel: s.common.back };
  switch (where.at) {
    case 'home': return <Home db={books} query={query} setQuery={setQuery} go={go} grid={grid} />;
    case 'book': return <OneBook db={books} book={where.book} go={go} up={up} />;
    case 'chapter': return <Chapter db={books} book={where.book} chapter={where.chapter} grid={grid} up={up} />;
    case 'remedy': return <Remedy db={books} id={where.id} name={where.name} grid={grid} up={up} />;
    case 'grid': return <GridView db={books} grid={grid} up={up} />;
  }
}
type Up = { onBack?: () => void; backLabel: string };
type Db = SQLite.SQLiteDatabase;

function RubricCard({ r, grid }: { r: Rubric; grid: Grid }) {
  const { s, x } = useApp();
  const [all, setAll] = useState(false);
  const inside = grid.list.some((g) => g.rubric_id === r.id);
  const shown = all ? r.remedies : r.remedies.slice(0, 12);
  return (
    <Card>
      <T size={16} weight="bold">{`${r.chapter}; ${r.text}`}</T>
      <T size={12} color="amber">{`${r.book} · ${fill(s.books.remedies, { n: r.remedies.length })}`}</T>
      <T size={14} color="inkMuted" selectable>{shown.join(', ')}</T>
      <View style={k.wrap}>
        <Button title={inside ? x.remove : grid.visitId ? s.books.addToCase : s.books.addToGrid} kind={inside ? 'plain' : 'secondary'} onPress={() => (inside ? grid.remove(r.id) : grid.add(r))} />
        {r.remedies.length > 12 && !all ? <Button title={x.showAll} kind="plain" onPress={() => setAll(true)} /> : null}
      </View>
    </Card>
  );
}

function Home({ db, query, setQuery, go, grid }: { db: Db; query: string; setQuery: (q: string) => void; go: (w: Where) => void; grid: Grid }) {
  const { s, x } = useApp();
  const [kind, setKind] = useState<'rubrics' | 'text'>('rubrics');
  const list = useData(() => listBooks(db), [db]);
  const q = query.trim();
  const hits = useData(async () => (q.length < 2 ? null : { rubrics: await searchRubrics(db, q), text: await searchText(db, q) }), [db, q]);
  const found = hits.data;
  // An empty half is skipped while the other has something: "nothing in the books" has to be true.
  const other = kind === 'rubrics' ? 'text' : 'rubrics';
  const at = found && !found[kind].length && found[other].length ? other : kind;
  return (
    <Page header={<Header title={s.tabs.books} sub={[grid.whose, s.books.noGrades].filter(Boolean).join(' · ')} right={grid.list.length ? <Button title={`${s.books.grid} ${grid.list.length}`} kind="secondary" onPress={() => go({ at: 'grid' })} /> : undefined} />}>
      <Field name={s.books.search} value={query} onChangeText={setQuery} autoCorrect={false} autoCapitalize="none" returnKeyType="search" />
      {hits.error ? <Notice tone="stop" text={hits.error} /> : null}
      {found ? (
        <>
          <Chips value={at} onChange={(v) => v && setKind(v)} options={[['rubrics', `${x.rubrics} ${found.rubrics.length}${found.rubrics.length === 40 ? '+' : ''}`], ['text', `${x.inBooks} ${found.text.length}${found.text.length === 20 ? '+' : ''}`]]} />
          {found[at].length ? null : <Empty title={fill(s.books.noResults, { query: q })} />}
          {at === 'rubrics'
            ? found.rubrics.map((r) => <RubricCard key={r.id} r={r} grid={grid} />)
            : found.text.map((t) => (
              <Card key={t.id}>
                <Press onPress={() => go({ at: 'remedy', id: t.remedy_id, name: t.remedy })} label={`${t.remedy}, ${t.heading}`} style={{ borderRadius: 8, minHeight: 48 }}>
                  <T size={16} weight="bold">{t.remedy}</T>
                  <T size={12} color="amber">{[t.book, t.heading].filter(Boolean).join(' · ')}</T>
                  <T size={14} color="inkMuted" lines={4}>{t.body}</T>
                </Press>
              </Card>
            ))}
        </>
      ) : q.length >= 2 ? <Waiting /> : (
        list.data?.map((b) => <Row key={b.id} title={b.title} sub={[b.author, b.year, b.quality_note].filter(Boolean).join(' · ')} onPress={() => go({ at: 'book', book: b })} />)
      )}
    </Page>
  );
}

function OneBook({ db, book, go, up }: { db: Db; book: Book; go: (w: Where) => void; up: Up }) {
  const { s, x } = useApp();
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(60);
  const isRepertory = book.category === 'repertory';
  const treatise = book.category === 'treatise';
  const rows = useData(async () => {
    if (treatise) return (await listAphorisms(db)).map((a) => ({ key: String(a.number), title: `§ ${a.number}`, body: a.body_text, open: null }));
    if (isRepertory) return (await listChapters(db, book.id)).map((c) => ({ key: c, title: c, body: '', open: { at: 'chapter', book, chapter: c } as Where }));
    return (await listBookRemedies(db, book.id)).map((r) => ({ key: r.id, title: r.canonical_name, body: r.common_name, open: { at: 'remedy', id: r.id, name: r.canonical_name } as Where }));
  }, [db, book.id]);
  const q = query.trim().toLowerCase();
  const list = (rows.data ?? []).filter((r) => !q || r.title.toLowerCase().includes(q) || r.body.toLowerCase().includes(q));
  return (
    <Page header={<Header title={book.title} sub={`${book.author} · ${book.year}`} {...up} />} onEnd={() => shown < list.length && setShown(shown + 60)}>
      {book.quality_note ? <Notice text={book.quality_note} /> : null}
      <Field name={isRepertory || treatise ? s.common.search : x.allRemedies} value={query} onChangeText={(v) => { setQuery(v); setShown(60); }} autoCorrect={false} />
      {!rows.data ? <Waiting /> : list.length ? null : <Empty title={fill(s.books.noResults, { query: q })} />}
      {list.slice(0, shown).map((r) => (r.open ? <Row key={r.key} title={r.title} sub={r.body} onPress={() => go(r.open!)} /> : <View key={r.key} style={{ gap: 4 }}><Section>{r.title}</Section><T selectable>{r.body}</T></View>))}
    </Page>
  );
}

function Chapter({ db, book, chapter, grid, up }: { db: Db; book: Book; chapter: string; grid: Grid; up: Up }) {
  const { x } = useApp();
  const [count, setCount] = useState(50);
  const rows = useData(() => chapterPage(db, book.id, chapter, 0, count), [db, book.id, chapter, count]);
  const [last, setLast] = useState<Rubric[]>([]);
  if (rows.data && rows.data !== last) setLast(rows.data);
  return (
    <Page header={<Header title={chapter} sub={[grid.whose, book.title].filter(Boolean).join(' · ')} {...up} />}>
      {last.length ? last.map((r) => <RubricCard key={r.id} r={r} grid={grid} />) : <Waiting />}
      {last.length === count ? <Button title={x.showAll} kind="secondary" onPress={() => setCount(count + 50)} /> : null}
    </Page>
  );
}

function Remedy({ db, id, name, grid, up }: { db: Db; id: string; name: string; grid: Grid; up: Up }) {
  const { db: clinic, actor, s, nav, attempt } = useApp();
  const parts = useData(() => readRemedy(db, id), [db, id]);
  const page = nav.place.pages.at(-1);
  const { visitId } = grid;
  const prescribe = () =>
    attempt(async () => {
      // Into the line being written; what is already in the prescription stays.
      const key = `rx:${page?.kind === 'rx' && page.amends ? page.amends : visitId}`;
      const old = await loadDraft<object>(clinic, actor, key);
      await saveDraft(clinic, actor, key, nav.place.patientId!, { items: null, ...old, line: `${name} `, fixed: { remedy: name, remedyId: id } });
      nav.openPatient(nav.place.patientId, [...nav.place.pages.filter((p) => p.kind !== 'rx'), { kind: 'rx', visitId: visitId! }]);
    });
  let book = '';
  return (
    <Page header={<Header title={name} sub={grid.whose} {...up} right={visitId && page?.kind === 'visit' ? <Button title={s.clinical.addToRx} kind="secondary" onPress={prescribe} /> : undefined} />}>
      <Notice text={s.books.ocr} />
      {!parts.data ? <Waiting /> : parts.data.map((p) => {
        const first = p.book !== book;
        book = p.book;
        return (
          <View key={p.id} style={{ gap: 4 }}>
            {first ? <T size={17} weight="bold" color="amber" heading>{p.book}</T> : null}
            {p.heading ? <Section>{p.heading}</Section> : null}
            <T selectable>{p.body}</T>
          </View>
        );
      })}
    </Page>
  );
}

function GridView({ db, grid, up }: { db: Db; grid: Grid; up: Up }) {
  const { s, x } = useApp();
  const c = useColors();
  const ids = grid.list.map((r) => r.rubric_id);
  const rubrics = useData(() => getRubrics(db, ids), [db, ids.join()]);
  const [shown, setShown] = useState(60);
  const rows = buildGrid(rubrics.data ?? []);
  const letter = (i: number) => String.fromCharCode(65 + (i % 26));
  const cell = { width: 34, alignItems: 'center' as const };
  return (
    <Page header={<Header title={s.books.grid} sub={[grid.whose, s.books.coverage].filter(Boolean).join(' · ')} {...up} />} onEnd={() => shown < rows.length && setShown(shown + 60)}>
      {ids.length ? null : <Empty title={x.gridEmpty} />}
      {rubrics.data?.map((r, i) => (
        <Card key={r.id} style={[k.row, { paddingVertical: 4 }]}>
          <T weight="bold" color="forest">{letter(i)}</T>
          <View style={{ flex: 1, paddingHorizontal: 8 }}><T size={14}>{`${r.chapter}; ${r.text}`}</T><T size={12} color="amber">{r.book}</T></View>
          <Button title={x.remove} kind="plain" label={`${x.remove}, ${r.text}`} onPress={() => grid.remove(r.id)} />
        </Card>
      ))}
      {rows.length ? (
        <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }}>
          <View style={{ flex: 1, minWidth: 220 + 34 * (ids.length + 1) }}>
            <View style={[k.row, { paddingVertical: 8 }]}>
              <T size={13} weight="bold" style={{ flex: 1 }}>{s.rx.remedy}</T>
              {ids.map((id, i) => <View key={id} style={cell}><T size={13} weight="bold">{letter(i)}</T></View>)}
              <View style={cell}><T size={13} weight="bold">#</T></View>
            </View>
            {rows.slice(0, shown).map((r) => (
              <View key={r.remedy} accessible accessibilityLabel={`${r.remedy}: ${r.has.map((h, i) => (h ? letter(i) : '')).filter(Boolean).join(', ')}`} style={[k.row, { paddingVertical: 10, borderTopWidth: 1, borderColor: c.rule }]}>
                <T size={14} style={{ flex: 1 }}>{r.remedy}</T>
                {r.has.map((h, i) => <View key={i} style={cell}><View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: h ? c.forest : c.paperAlt, borderWidth: h ? 0 : 1, borderColor: c.rule }} /></View>)}
                <View style={cell}><T size={14} digits>{r.count}</T></View>
              </View>
            ))}
          </View>
        </ScrollView>
      ) : null}
    </Page>
  );
}
