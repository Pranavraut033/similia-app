import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { BackHandler, useWindowDimensions } from 'react-native';
import type * as SQLite from 'expo-sqlite';
import type { CaseRubric, Locale, StaffMember, UiStrings } from '@similia/core';
import { loadDraft, onDataChange, saveDraft } from '../db/repository';
import type { Extra } from '../text';
import { used } from './idle';
import { palettes, type Palette, type ThemeChoice } from '../theme/theme';

export const Colors = createContext<Palette>(palettes.light);
export const useColors = () => useContext(Colors);

export type Tab = 'today' | 'patients' | 'books' | 'clinic';

/** What lies on top of an open chart. */
export type PatientPage =
  | { kind: 'visit'; visitId: string; record?: true }
  | { kind: 'close'; visitId: string }
  | { kind: 'rx'; visitId: string; amends?: string }
  | { kind: 'fees'; visitId?: string }
  | { kind: 'edit' }
  | { kind: 'history' }
  | { kind: 'recordings' };

export type ClinicPage = 'details' | 'staff' | 'sync' | 'conflicts' | 'model' | 'backup' | 'restore' | 'look' | 'activity';

/** Where the person is. Kept while the app is locked, so unlocking returns to the same line. */
export interface Place {
  tab: Tab;
  patientId: string | null;
  pages: PatientPage[];
  clinic: ClinicPage | null;
  /** Wide screens only: the books in the place of the patient list. */
  booksBeside: boolean;
}
export const START: Place = { tab: 'today', patientId: null, pages: [], clinic: null, booksBeside: false };

export interface Nav {
  place: Place;
  tab(tab: Tab): void;
  openPatient(id: string | null, pages?: PatientPage[]): void;
  push(page: PatientPage): void;
  replace(page: PatientPage): void;
  back(): void;
  clinic(page: ClinicPage | null): void;
  setBooksBeside(on: boolean): void;
}

export interface Toast {
  text: string;
  kind?: 'ok' | 'error';
  /** Offered for five seconds. */
  undo?: () => Promise<unknown>;
}

export interface App {
  db: SQLite.SQLiteDatabase;
  books: SQLite.SQLiteDatabase | null;
  deviceId: string;
  actor: StaffMember;
  s: UiStrings;
  x: Extra;
  locale: Locale;
  theme: ThemeChoice;
  setLocale(l: Locale): void;
  setTheme(t: ThemeChoice): void;
  nav: Nav;
  toast(t: Toast): void;
  /** Runs work, and says so if it fails. Resolves to undefined then. */
  attempt<T>(work: () => Promise<T>): Promise<T | undefined>;
  lock(): void;
  /** Opens the records again after a restore. A failed one leaves the person where they were, to read why. */
  reopen(restored: boolean): Promise<void>;
  /** Rubrics picked while no case is open. */
  picked: CaseRubric[];
  setPicked(r: CaseRubric[]): void;
}

export const AppContext = createContext<App | null>(null);
export function useApp(): App {
  const app = useContext(AppContext);
  if (!app) throw new Error('Signed out.');
  return app;
}

/** Follows the window, not the kind of device. A phone on its side is wide but too low for two panes. */
export function useLayout() {
  const { width, height } = useWindowDimensions();
  return { width, height, rail: width >= 600, wide: width >= 840 && height >= 480 };
}

/** Loads, and loads again after every change to the records. `data` is undefined until the first answer. */
export function useData<T>(load: () => Promise<T>, deps: readonly unknown[]): { data: T | undefined; error: string; reload: () => void } {
  const [state, setState] = useState<{ data: T | undefined; error: string }>({ data: undefined, error: '' });
  const run = useRef(() => {});
  useEffect(() => {
    let live = true;
    let latest = 0;
    run.current = () => {
      const mine = ++latest;
      load().then(
        (data) => live && mine === latest && setState({ data, error: '' }),
        (e) => live && mine === latest && setState((s) => ({ data: s.data, error: e instanceof Error ? e.message : String(e) })),
      );
    };
    setState((s) => (s.data === undefined ? s : { data: undefined, error: '' }));
    run.current();
    const off = onDataChange(() => run.current());
    return () => {
      live = false;
      off();
    };
    // The caller lists what `load` reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { ...state, reload: () => run.current() };
}

/**
 * Text that is not saved in the record yet. Written down as it is typed, so a lock, a crash or a look at
 * another patient loses nothing. `ready` is false until an earlier one has been read.
 */
export function useDraft<T>(key: string, patientId: string, empty: T) {
  const { db, actor } = useApp();
  const [value, setValue] = useState<T>(empty);
  const [ready, setReady] = useState(false);
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; write: () => void } | null>(null);
  const typed = useRef(false);
  useEffect(() => {
    let live = true;
    typed.current = false;
    setReady(false);
    setValue(empty);
    loadDraft<T>(db, actor, key)
      .then((d) => live && d !== null && !typed.current && setValue(d))
      .catch(() => {})
      .finally(() => live && setReady(true));
    return () => {
      live = false;
      pending.current?.write();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, db]);

  const save = (body: T | null) => {
    if (pending.current) clearTimeout(pending.current.timer);
    const write = () => {
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = null;
      saveDraft(db, actor, key, patientId, body).catch(() => {});
    };
    if (body === null) return write();
    pending.current = { timer: setTimeout(write, 300), write };
  };
  return {
    value,
    ready,
    set(next: T) {
      used();
      typed.current = true;
      setValue(next);
      save(next);
    },
    clear() {
      typed.current = true;
      setValue(empty);
      save(null);
    },
  };
}

/** The system's back button or gesture. The screen that appeared last is asked first; false passes it on. */
export function useBack(handle: () => boolean) {
  const latest = useRef(handle);
  latest.current = handle;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => latest.current());
    return () => sub.remove();
  }, []);
}
