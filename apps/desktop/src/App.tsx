import { Archive, BookOpen, CalendarClock, CalendarDays, Lock, RefreshCw, Settings, Users, Wallet, type LucideIcon } from 'lucide-react';
import type { Locale } from '@similia/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { call, checkPulse, LOCKED, usePulse } from './api';
import { Backup } from './screens/Backup';
import { Books } from './screens/Books';
import { Clinic } from './screens/Clinic';
import { FollowUps } from './screens/FollowUps';
import { Fees } from './screens/Fees';
import { Login, NewAdminPin } from './screens/Login';
import { Patients } from './screens/Patients';
import { Setup } from './screens/Setup';
import { Sync } from './screens/Sync';
import { Today } from './screens/Today';
import { fill, STRINGS, StringsContext, useT } from './strings';
import { isDoctor, type Go, type Me, type Place, type Screen, type Status } from './types';
import { clearToasts, cx, flushAll, Toasts, Waiting } from './ui';

export type Theme = 'system' | 'light' | 'dark';
const dark = matchMedia('(prefers-color-scheme: dark)');
export const theme = (): Theme => (localStorage.getItem('theme') as Theme | null) ?? 'system';
export function setTheme(next: Theme = theme()): void {
  localStorage.setItem('theme', next);
  document.documentElement.dataset.theme = next === 'system' ? (dark.matches ? 'dark' : 'light') : next;
}
dark.addEventListener('change', () => setTheme());
setTheme();

const START: Place = { screen: 'today', patientId: null, patientName: '' };

export function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [locale, setLocale] = useState<Locale>(() => (localStorage.getItem('locale') === 'hi' ? 'hi' : 'en'));
  // Where each person was, so a lock does not lose their place. No names or notes: those leave the screen.
  const places = useRef(new Map<string, Place>());
  const refresh = useCallback(() => call<Status>('status').then((s) => (setStatus(s), setFailed(null)), setFailed), []);
  const me = status?.me ?? null;
  const shown = status?.locale && !localStorage.getItem('locale') ? status.locale : locale;

  useEffect(() => void refresh(), [refresh]);
  useEffect(() => {
    // While nobody is signed in, a phone may be bringing the clinic and its staff.
    if (me) return;
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [me, refresh]);
  useEffect(() => {
    const out = () => {
      clearToasts();
      setStatus((s) => s && { ...s, me: null });
      void refresh();
    };
    const save = () => void flushAll();
    window.addEventListener(LOCKED, out);
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener(LOCKED, out);
      window.removeEventListener('pagehide', save);
    };
  }, [refresh]);
  useEffect(() => {
    document.documentElement.lang = shown;
  }, [shown]);

  const chooseLocale = (l: Locale) => {
    localStorage.setItem('locale', l);
    setLocale(l);
  };
  const key = status ? (me ? `in-${me.id}` : status.stage + status.resetAdminPin) : 'wait';
  return (
    <StringsContext value={STRINGS[shown]}>
      <div key={key} className="h-full">
        {!status ? (
          <div className="grid h-full place-items-center p-8"><Waiting error={failed as never} reload={refresh} /></div>
        ) : me ? (
          <Shell me={me} status={status} places={places.current} locale={shown} onLocale={chooseLocale} refresh={refresh} />
        ) : status.resetAdminPin ? (
          <NewAdminPin status={status} onDone={refresh} />
        ) : status.stage !== 'ready' ? (
          <Setup status={status} locale={shown} onLocale={chooseLocale} onDone={refresh} />
        ) : (
          <Login status={status} onDone={refresh} />
        )}
      </div>
      <Toasts />
    </StringsContext>
  );
}

function Shell({ me, status, places, locale, onLocale, refresh }: { me: Me; status: Status; places: Map<string, Place>; locale: Locale; onLocale: (l: Locale) => void; refresh: () => Promise<void> }) {
  const t = useT();
  const { conflicts, hubError } = usePulse();
  const [place, setPlace] = useState<Place>(places.get(me.id) ?? START);
  const doctor = isDoctor(me);
  const admin = me.role === 'admin_doctor';
  const go: Go = useCallback((screen, patient) => {
    setPlace((p) => {
      const next = { screen, patientId: patient?.id ?? p.patientId, patientName: patient?.name ?? p.patientName };
      places.set(me.id, { ...next, patientName: '' });
      return next;
    });
  }, [me.id, places]);

  useEffect(() => {
    const look = () => void checkPulse().catch(() => {});
    look();
    const timer = setInterval(look, 4000);
    // Only real use keeps the session open.
    let last = 0;
    const touch = () => {
      if (Date.now() - last < 15_000) return;
      last = Date.now();
      void call('touch').catch(() => {});
    };
    touch();
    const used = ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const;
    used.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const keys = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key === 'k' && doctor) {
        e.preventDefault();
        go('books');
      } else if (e.key === 'l') {
        e.preventDefault();
        void lock();
      } else if (e.key === 'p') {
        // Never the screen: only a prescription is meant for paper.
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', keys);
    return () => {
      clearInterval(timer);
      used.forEach((e) => window.removeEventListener(e, touch));
      window.removeEventListener('keydown', keys);
    };
  }, [doctor, go]);

  const lock = async () => {
    await flushAll();
    await call('lock');
    window.dispatchEvent(new Event(LOCKED));
  };

  const nav: [Screen, string, LucideIcon, boolean][] = [
    ['today', t.tabs.today, CalendarDays, true],
    ['patients', t.tabs.patients, Users, true],
    ['followUps', t.d.nav.followUps, CalendarClock, true],
    ['fees', t.d.nav.fees, Wallet, true],
    ['books', t.tabs.books, BookOpen, doctor],
    ['sync', t.sync.title, RefreshCw, doctor],
    ['backup', t.backup.title, Archive, admin],
    ['clinic', t.tabs.clinic, Settings, admin],
  ];
  const mac = navigator.userAgent.includes('Mac');
  const common = { me, go, place };

  return (
    <div className="flex h-full">
      <aside className="flex w-[60px] shrink-0 flex-col gap-1 border-r border-rule bg-surface p-2 min-[1080px]:w-[224px] min-[1080px]:p-4">
        <div className="hidden pb-4 min-[1080px]:block">
          <p className="text-xl font-bold text-forest">{t.appName}</p>
          <p className="truncate text-xs text-ink-muted" title={status.clinicName}>{status.clinicName}</p>
        </div>
        <nav aria-label={t.d.nav.main} className="flex flex-col gap-1">
          {nav.filter((n) => n[3]).map(([id, name, Icon]) => {
            const on = place.screen === id;
            const badge = id === 'sync' ? conflicts : 0;
            return (
              <button
                key={id}
                type="button"
                aria-current={on ? 'page' : undefined}
                title={name}
                onClick={() => go(id)}
                className={cx('press relative flex h-10 items-center gap-3 rounded-lg px-3 text-left font-medium transition-colors select-none max-[1079px]:justify-center', on ? 'bg-forest text-on-forest' : 'text-ink-muted hover:bg-paper-alt hover:text-ink')}
              >
                <Icon aria-hidden className="size-[18px] shrink-0" />
                <span className="flex-1 truncate max-[1079px]:sr-only">{name}</span>
                {id === 'books' && <kbd className={cx('font-sans text-[11px] max-[1079px]:hidden', !on && 'text-ink-muted')}>{mac ? '⌘K' : 'Ctrl K'}</kbd>}
                {badge > 0 && <span key={badge} className="pop num grid h-5 min-w-5 place-items-center rounded-full bg-amber-soft px-1.5 text-xs font-bold text-amber max-[1079px]:absolute max-[1079px]:top-0 max-[1079px]:right-0" aria-label={fill(t.conflict.count, { n: badge })}>{badge}</span>}
                {id === 'sync' && hubError && !badge && <span className="size-2 rounded-full bg-danger max-[1079px]:absolute max-[1079px]:top-1 max-[1079px]:right-1" title={fill(t.d.hubOff, { why: hubError })} />}
              </button>
            );
          })}
        </nav>
        <div className="flex-1" />
        <div className="hidden pb-1 min-[1080px]:block">
          <p className="truncate font-medium">{me.name}</p>
          <p className="text-xs text-ink-muted">{t.roles[me.role]}</p>
        </div>
        <button type="button" onClick={() => void lock()} title={`${t.common.lock}, ${mac ? '⌘L' : 'Ctrl L'}`} className="press flex h-10 items-center gap-3 rounded-lg px-3 font-medium text-ink-muted select-none hover:bg-paper-alt hover:text-ink max-[1079px]:justify-center">
          <Lock aria-hidden className="size-[18px] shrink-0" />
          <span className="max-[1079px]:sr-only">{t.common.lock}</span>
        </button>
      </aside>
      <main key={place.screen} className="min-w-0 flex-1">
        {place.screen === 'today' && <Today {...common} />}
        {place.screen === 'patients' && <Patients {...common} />}
        {place.screen === 'followUps' && <FollowUps go={go} />}
        {place.screen === 'fees' && <Fees go={go} />}
        {place.screen === 'books' && doctor && <Books place={place} go={go} />}
        {place.screen === 'sync' && doctor && <Sync me={me} go={go} />}
        {place.screen === 'backup' && admin && <Backup refresh={refresh} />}
        {place.screen === 'clinic' && admin && <Clinic me={me} locale={locale} onLocale={onLocale} refresh={refresh} />}
      </main>
    </div>
  );
}
