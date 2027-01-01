import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Keyboard, StatusBar, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as ScreenCapture from 'expo-screen-capture';
import type * as SQLite from 'expo-sqlite';
import { InstrumentSans_400Regular } from '@expo-google-fonts/instrument-sans/400Regular';
import { InstrumentSans_500Medium } from '@expo-google-fonts/instrument-sans/500Medium';
import { InstrumentSans_700Bold } from '@expo-google-fonts/instrument-sans/700Bold';
import { useFonts } from 'expo-font';
import { UI_STRINGS, canAccess, type CaseRubric, type Locale, type StaffMember } from '@similia/core';
import { Shell, ToastView } from './shell/Shell';
import { AppContext, Colors, START, type App as AppValue, type Nav, type Place, type Toast } from './shell/context';
import { explain } from './shell/errors';
import { idleMs, used } from './shell/idle';
import { planFollowupNotices } from './shell/reminders';
import { removePlainPdfs } from './case/pdf';
import { getDeviceId, openBooksDb, openClinicDb } from './db/client';
import { getClinic, getLocal, getSignedIn, listRecordings, listSignIn, onDataChange, setLocal } from './db/repository';
import { Lock } from './screens/Lock';
import { Restore } from './screens/Restore';
import { Setup } from './screens/Setup';
import { systemUiOpen } from './security/system-ui';
import { getPairedHub, runSync } from './sync/client';
import { EXTRA } from './text';
import { palettes, type ThemeChoice } from './theme/theme';
import { setRootHeight } from './ui/keyboard';
import { Button, T } from './ui/kit';
import { Layers } from './ui/layer';
import { fileRecordings } from './voice/recordings';
import { onRecordingStopped, recordingId, writeTranscript } from './voice/session';

declare const process: { env: { EXPO_PUBLIC_ALLOW_SCREENSHOTS?: string } };
// Only for test builds that have to be photographed. Off unless set while building.
const SCREENSHOTS = process.env.EXPO_PUBLIC_ALLOW_SCREENSHOTS === '1';
const SYNC_EVERY_MS = 5 * 60_000;

interface Opened {
  db: SQLite.SQLiteDatabase;
  healthy: boolean;
  deviceId: string;
  clinicName: string;
  lockMinutes: number;
  people: number;
  paired: boolean;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Root />
    </SafeAreaProvider>
  );
}

function Root() {
  const [fontsLoaded, fontError] = useFonts({ InstrumentSans_400Regular, InstrumentSans_500Medium, InstrumentSans_700Bold });
  const system = useColorScheme();
  const [theme, setThemeState] = useState<ThemeChoice>('system');
  const [locale, setLocaleState] = useState<Locale>('en');
  const [opened, setOpened] = useState<Opened | null>(null);
  const [books, setBooks] = useState<SQLite.SQLiteDatabase | null>(null);
  const [bootError, setBootError] = useState('');
  const [actor, setActor] = useState<StaffMember | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [place, setPlace] = useState<Place>(START);
  const [picked, setPicked] = useState<CaseRubric[]>([]);
  const lastStaff = useRef<string | null>(null);

  const palette = palettes[theme === 'system' ? (system === 'dark' ? 'dark' : 'light') : theme];
  const s = UI_STRINGS[locale];
  const x = EXTRA[locale];
  const db = opened?.db ?? null;
  const deviceId = opened?.deviceId ?? '';

  const lock = useCallback(() => {
    removePlainPdfs().catch(() => {});
    setActor(null);
    setToast(null);
  }, []);

  const load = useCallback(async () => {
    try {
      const { db: d, healthy } = await openClinicDb();
      const base = { db: d, healthy, deviceId: await getDeviceId(), clinicName: 'Similia', lockMinutes: 5, people: 0, paired: false };
      if (healthy) {
        const clinic = await getClinic(d);
        const chosen = (await getLocal(d, 'language')) as Locale | null;
        const look = (await getLocal(d, 'theme')) as ThemeChoice | null;
        if (chosen ?? clinic?.default_locale) setLocaleState(chosen ?? clinic!.default_locale);
        if (look) setThemeState(look);
        base.clinicName = clinic?.clinic_name || 'Similia';
        base.lockMinutes = clinic?.auto_lock_minutes ?? 5;
        base.people = (await listSignIn(d)).length;
        base.paired = !!(await getPairedHub());
      }
      setOpened(base);
      setBootError('');
    } catch (e) {
      setBootError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (!SCREENSHOTS) ScreenCapture.preventScreenCaptureAsync().catch(() => {});
    load();
    removePlainPdfs().catch(() => {});
    openBooksDb().then(setBooks).catch(() => {});
  }, [load]);

  // Names, the lock time and the person's own rights can change here or by a sync.
  useEffect(() => {
    if (!db || !opened?.healthy) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const [clinic, people, me] = [await getClinic(db), await listSignIn(db), actor && (await getSignedIn(db, actor.id))];
      setOpened((o) => o && o.db === db ? { ...o, clinicName: clinic?.clinic_name || 'Similia', lockMinutes: clinic?.auto_lock_minutes ?? 5, people: people.length } : o);
      // With other rights nothing that is already on the screen may stay there.
      if (actor && (!me || me.role !== actor.role)) {
        lastStaff.current = null;
        lock();
      } else if (me && me.name !== actor!.name) setActor(me);
    };
    const off = onDataChange(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        refresh().catch(() => {});
        planFollowupNotices(db, s).catch(() => {});
      }, 500);
    });
    planFollowupNotices(db, s).catch(() => {});
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [db, opened?.healthy, actor, lock, s]);

  // Android says "background" for its own dialogs too; those are ours and come back.
  useEffect(() => {
    let left = 0;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        left = Date.now();
        if (!systemUiOpen()) lock();
      } else if (state === 'active' && left) {
        if (Date.now() - left > (opened?.lockMinutes ?? 5) * 60_000) lock();
        left = 0;
      }
    });
    return () => sub.remove();
  }, [lock, opened?.lockMinutes]);

  useEffect(() => {
    if (!actor || !db) return;
    const idle = setInterval(() => {
      // While the patient talks nobody touches the screen. Turning it off still locks.
      if (idleMs() > (opened?.lockMinutes ?? 5) * 60_000 && !recordingId() && !systemUiOpen()) lock();
    }, 10_000);
    const sync = async () => {
      if (await getPairedHub()) await runSync(db);
    };
    sync().catch(() => {});
    const every = setInterval(() => sync().catch(() => {}), SYNC_EVERY_MS);
    return () => {
      clearInterval(idle);
      clearInterval(every);
    };
  }, [actor, db, lock, opened?.lockMinutes]);

  // However a recording ended, it becomes a row at once, signed in or not.
  const actorRef = useRef(actor);
  actorRef.current = actor;
  const wordsRef = useRef(s);
  wordsRef.current = s;
  useEffect(() => {
    if (!db || !opened?.healthy) return;
    const file = async (reason: string) => {
      const { saved, failed } = await fileRecordings(db, deviceId);
      const r = wordsRef.current.recording;
      if (failed) setToast({ kind: 'error', text: wordsRef.current.common.error });
      else if (saved.length) {
        setToast({ text: reason === 'interrupted' ? r.interrupted : reason === 'storage' ? r.storageFull : reason === 'found' ? r.recovered : r.saved, kind: reason === 'storage' ? 'error' : 'ok' });
      }
      const me = actorRef.current;
      if (!me || !canAccess(me.role, 'voice_recordings')) return;
      for (const id of saved) {
        const row = await db.getFirstAsync<{ patient_id: string }>('SELECT patient_id FROM voice_recordings WHERE id = ?', [id]);
        const rec = row && (await listRecordings(db, me, row.patient_id)).find((v) => v.id === id);
        if (rec) await writeTranscript(db, me, deviceId, rec);
      }
    };
    file('found').catch(() => {});
    return onRecordingStopped((e) => void file(e.reason).catch(() => {}));
  }, [db, deviceId, opened?.healthy]);

  const nav = useMemo<Nav>(() => {
    const change = (f: (p: Place) => Place) => setPlace(f);
    return {
      place,
      tab: (tab) => change((p) => (p.tab === tab ? (tab === 'clinic' ? { ...p, clinic: null } : tab === 'patients' && !p.pages.length ? { ...p, patientId: null } : p) : { ...p, tab })),
      openPatient: (patientId, pages = []) => change((p) => ({ ...p, tab: 'patients', patientId, pages })),
      push: (page) => change((p) => ({ ...p, pages: [...p.pages, page] })),
      replace: (page) => change((p) => ({ ...p, pages: [...p.pages.slice(0, -1), page] })),
      back: () => change((p) => (p.tab === 'clinic' ? { ...p, clinic: null } : p.pages.length ? { ...p, pages: p.pages.slice(0, -1) } : { ...p, patientId: null })),
      clinic: (clinic) => change((p) => ({ ...p, tab: 'clinic', clinic })),
      setBooksBeside: (booksBeside) => change((p) => ({ ...p, booksBeside })),
    };
  }, [place]);

  const app = useMemo<AppValue | null>(
    () =>
      db && actor
        ? {
            db, books, deviceId, actor, s, x, locale, theme, nav, lock, picked, setPicked,
            toast: setToast,
            setLocale: (l) => {
              setLocaleState(l);
              setLocal(db, 'language', l).catch(() => {});
            },
            setTheme: (t) => {
              setThemeState(t);
              setLocal(db, 'theme', t).catch(() => {});
            },
            attempt: async (work) => {
              try {
                return await work();
              } catch (e) {
                setToast({ kind: 'error', text: explain(e, s) });
                return undefined;
              }
            },
            reopen: async (restored) => {
              if (restored) {
                lock();
                setPlace(START);
                lastStaff.current = null;
              }
              await load();
            },
          }
        : null,
    [db, books, deviceId, actor, s, x, locale, theme, nav, lock, picked, load],
  );

  const unlocked = (staff: StaffMember) => {
    used();
    Keyboard.dismiss();
    // The next person starts fresh, not on somebody else's patient.
    if (lastStaff.current !== staff.id) {
      setPlace(START);
      setPicked([]);
    }
    lastStaff.current = staff.id;
    setActor(staff);
  };

  let screen: React.ReactNode;
  if (bootError) {
    screen = (
      <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 12 }}>
        <T size={20} weight="bold" color="danger" heading>{x.cannotOpen}</T>
        <T>{bootError}</T>
        <T>{x.doNotUninstall}</T>
        <Button title={s.common.tryAgain} onPress={load} />
      </View>
    );
  } else if (!opened || (!fontsLoaded && !fontError)) {
    screen = null;
  } else if (!opened.healthy) {
    screen = (
      <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 12, maxWidth: 600, alignSelf: 'center' }}>
        <T size={20} weight="bold" color="danger" heading>{s.security.corruptedDbTitle}</T>
        <T>{s.security.corruptedDbBody}</T>
        <T>{x.doNotUninstall}</T>
        <Restore s={s} x={x} onDone={load} />
      </View>
    );
  } else if (!opened.people) {
    screen = <Setup db={opened.db} deviceId={deviceId} s={s} x={x} locale={locale} setLocale={setLocaleState} paired={opened.paired} onReady={async (staff) => { await load(); if (staff) unlocked(staff); }} />;
  } else if (!app) {
    screen = <Lock db={opened.db} deviceId={deviceId} clinicName={opened.clinicName} s={s} x={x} lastStaffId={lastStaff.current} onUnlocked={unlocked} />;
  }

  return (
    <Colors.Provider value={palette}>
      <StatusBar barStyle={palette === palettes.dark ? 'light-content' : 'dark-content'} />
      <View
        style={{ flex: 1, backgroundColor: palette.paper }}
        onLayout={(e) => setRootHeight(e.nativeEvent.layout.height)}
        onStartShouldSetResponderCapture={() => {
          used();
          return false;
        }}
      >
        {app ? (
          <AppContext.Provider value={app}>
            <Shell />
            <Layers />
            {toast ? <ToastView toast={toast} onGone={() => setToast(null)} /> : null}
          </AppContext.Provider>
        ) : (
          <>
            <SafeAreaView style={{ flex: 1 }}>{screen}</SafeAreaView>
            <Layers />
          </>
        )}
      </View>
    </Colors.Provider>
  );
}
