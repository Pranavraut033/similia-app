import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { ApiError, call } from './api';
import { fill, useT, type Strings } from './strings';

export const cx = (...c: (string | false | null | undefined)[]): string => c.filter(Boolean).join(' ');

// ---- buttons, chips, pills ----

const KINDS = {
  primary: 'bg-forest text-on-forest hover:bg-forest-hover',
  secondary: 'bg-surface text-ink border border-rule hover:bg-paper-alt',
  danger: 'bg-danger-soft text-danger hover:brightness-95',
  quiet: 'text-forest hover:bg-forest-soft',
  remove: 'text-danger hover:bg-danger-soft',
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof KINDS; busy?: boolean; small?: boolean; ref?: Ref<HTMLButtonElement> };

/** While busy it keeps its words and its width, and does not answer a second click. */
export function Button({ kind = 'secondary', busy, small, className, children, disabled, onClick, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled}
      aria-busy={busy || undefined}
      onClick={busy ? (e) => e.preventDefault() : onClick}
      className={cx(
        'press relative inline-flex shrink-0 items-center justify-center gap-2 rounded-[10px] font-medium select-none disabled:bg-paper-alt disabled:text-ink-muted disabled:border-transparent',
        small ? 'h-8 px-3 text-[13px]' : 'h-10 px-4',
        KINDS[kind],
        className,
      )}
    >
      <span className={cx('inline-flex items-center gap-2', busy && 'away')}>{children}</span>
      {busy && <Loader2 aria-hidden className="late absolute size-4 turning" />}
    </button>
  );
}

export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className={cx('press inline-grid size-8 shrink-0 place-items-center rounded-lg text-ink-muted hover:bg-paper-alt hover:text-ink disabled:opacity-40', className)}>
      {children}
    </button>
  );
}

const SIZES = { s: 'h-7 px-2.5 text-xs', m: 'h-8 px-3 text-[13px]', l: 'h-10 px-4' };

export function Chip({ on, size = 'm', children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean; size?: keyof typeof SIZES }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      {...rest}
      className={cx(
        'press inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium whitespace-nowrap transition-colors select-none disabled:opacity-50',
        on ? 'border-forest bg-forest text-on-forest' : 'border-rule bg-surface text-ink-muted hover:bg-paper-alt hover:text-ink',
        SIZES[size],
        className,
      )}
    >
      {children}
    </button>
  );
}

export type Tone = 'neutral' | 'go' | 'wait' | 'stop';
const TONES: Record<Tone, string> = { neutral: 'bg-paper-alt text-ink-muted', go: 'bg-forest-soft text-forest', wait: 'bg-amber-soft text-amber', stop: 'bg-danger-soft text-danger' };

export const Pill = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => (
  <span className={cx('num inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-colors duration-150', TONES[tone])}>{children}</span>
);

export const Note = ({ tone = 'wait', children, className }: { tone?: Tone; children: ReactNode; className?: string }) => (
  <div className={cx('rounded-lg px-3 py-2 text-[13px]', TONES[tone], className)}>{children}</div>
);

export const Section = ({ children, right }: { children: ReactNode; right?: ReactNode }) => (
  <div className="sec flex min-h-8 items-center justify-between gap-2">
    <h3 className="text-[13px] font-bold text-forest">{children}</h3>
    {right}
  </div>
);

// ---- typing ----

/** Without a size, for a box that sets its own. */
export const boxClass = 'typed rounded-[10px] border border-rule bg-surface px-3 text-ink hover:border-ink-muted disabled:bg-paper-alt disabled:text-ink-muted';
export const inputClass = cx(boxClass, 'h-10 w-full');

/** A label above whatever is typed into, and what is wrong with it below. */
export function Field({ label, error, hint, children, className }: { label: string; error?: string | null; hint?: string; children: (props: { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }) => ReactNode; className?: string }) {
  const id = useId();
  const under = error || hint;
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-xs font-medium text-ink-muted">{label}</label>
      {children({ id, ...(error ? { 'aria-invalid': true as const } : {}), ...(under ? { 'aria-describedby': `${id}-u` } : {}) })}
      {under && <p id={`${id}-u`} role={error ? 'alert' : undefined} className={cx('text-xs', error ? 'text-danger' : 'text-ink-muted')}>{under}</p>}
    </div>
  );
}

// Everything typed but not yet stored. Locking and closing the window wait for it.
const unsaved = new Set<() => unknown>();
export const flushAll = async (): Promise<void> => {
  await Promise.allSettled([...unsaved].map((f) => f()));
};

export function useUnsaved(flush: () => unknown): void {
  const latest = useRef(flush);
  latest.current = flush;
  useEffect(() => {
    const f = () => latest.current();
    unsaved.add(f);
    return () => {
      unsaved.delete(f);
      void f();
    };
  }, []);
}

/** Saves by itself: shortly after typing stops, and when it loses focus. `onSave` answers false to put the old text back. */
export function AutoText({ value, onSave, label, multiline, bare, placeholder, className, type = 'text', inputMode, maxLength }: {
  value: string;
  onSave: (text: string) => Promise<boolean | void> | void;
  label: string;
  multiline?: boolean;
  /** Looks like plain text until it is pointed at. */
  bare?: boolean;
  placeholder?: string;
  className?: string;
  type?: string;
  inputMode?: 'numeric' | 'tel';
  maxLength?: number;
}) {
  const [text, setText] = useState(value);
  const now = useRef(value);
  const sent = useRef(value);
  const timer = useRef(0);
  const latest = useRef({ onSave, value });
  latest.current = { onSave, value };
  const put = (s: string) => {
    now.current = s;
    setText(s);
  };
  useEffect(() => {
    // A change from elsewhere, unless there is typing here that is not stored yet.
    if (value !== sent.current && now.current.trim() === sent.current) {
      sent.current = value;
      put(value);
    }
  }, [value]);
  const flush = async () => {
    clearTimeout(timer.current);
    const next = now.current.trim();
    if (next === sent.current.trim()) return;
    sent.current = next;
    if ((await latest.current.onSave(next)) === false) {
      sent.current = latest.current.value;
      put(latest.current.value);
    }
  };
  useUnsaved(flush);
  const props = {
    'aria-label': label,
    title: bare ? label : undefined,
    placeholder,
    maxLength,
    value: text,
    onChange: (e: { target: { value: string } }) => {
      put(e.target.value);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, 700);
    },
    onBlur: () => void flush(),
    className: cx(bare ? 'typed w-full rounded-md border border-transparent bg-transparent px-1.5 hover:border-rule focus:bg-surface' : cx(boxClass, 'w-full'), multiline ? 'resize-none py-1.5 [field-sizing:content]' : bare ? 'h-8' : 'h-9', className),
  };
  return multiline ? <textarea rows={bare ? 1 : 2} {...props} /> : <input type={type} inputMode={inputMode} {...props} />;
}

/** What is being typed survives a lock, a crash and going to another patient. */
export function useDraft<T>(key: string, patientId: string, empty: T): [T, (next: T | ((old: T) => T)) => void, () => void] {
  const [value, setValue] = useState(empty);
  const state = useRef({ value: empty, touched: false, dirty: false, timer: 0 });
  const write = () => {
    const s = state.current;
    clearTimeout(s.timer);
    if (!s.dirty) return;
    s.dirty = false;
    const gone = JSON.stringify(s.value) === JSON.stringify(empty);
    return call('draft_save', { key, patientId, body: gone ? null : s.value }).catch(() => {
      s.dirty = true;
    });
  };
  useUnsaved(write);
  useEffect(() => {
    call<T | null>('draft_get', { key }).then((d) => {
      if (d === null || state.current.touched) return;
      state.current.value = d;
      setValue(d);
    }, () => {});
  }, [key]);
  const set = useCallback((next: T | ((old: T) => T)) => {
    const s = state.current;
    s.value = typeof next === 'function' ? (next as (old: T) => T)(s.value) : next;
    s.touched = s.dirty = true;
    setValue(s.value);
    clearTimeout(s.timer);
    s.timer = window.setTimeout(write, 400);
  }, []);
  return [value, set, () => set(empty)];
}

// ---- what went wrong, in words ----

export function say(e: unknown, t: Strings): string {
  const { code, message, seconds } = e instanceof ApiError ? e : new ApiError('failed', String(e));
  switch (code) {
    case 'locked': return t.d.locked;
    case 'forbidden': return t.d.forbidden;
    case 'gone': case 'moved': case 'started': return t.d.gone;
    case 'wrong_pin': return t.security.wrongPin;
    case 'wait': return fill(t.login.wait, { seconds: seconds ?? 0 });
    case 'not_here': return t.login.notOnThisDevice;
    case 'bad_pin': return t.d.needPin;
    case 'last_admin': return t.clinic.lastAdmin;
    case 'no_audio': return t.recording.audioElsewhere;
    case 'no_books': return t.books.notInstalled;
    case 'different_clinic': return t.syncErrors.different_clinic;
    default: return /not connected to a network/.test(message) ? t.d.offline : `${t.common.error}. ${message}`;
  }
}

/** Runs one thing at a time and says so when it fails. */
export function useAct(): { busy: boolean; act: (work: () => Promise<unknown>, onFail?: (e: ApiError) => void) => Promise<boolean> } {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const act = async (work: () => Promise<unknown>, onFail?: (e: ApiError) => void) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    try {
      await work();
      return true;
    } catch (e) {
      if (onFail) onFail(e as ApiError);
      else toast(say(e, t), { bad: true });
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, act };
}

// ---- messages, with a way back ----

interface Message { id: number; text: string; undo?: () => Promise<unknown>; bad?: boolean }
let messages: Message[] = [];
let nextId = 1;
const watchers = new Set<() => void>();
const putMessages = (m: Message[]) => {
  messages = m;
  watchers.forEach((w) => w());
};
export const clearToasts = () => putMessages([]);

export function toast(text: string, o: { undo?: () => Promise<unknown>; bad?: boolean } = {}): void {
  // A newer notice replaces the last one; a failure stays beside it.
  putMessages([...messages.filter((m) => m.bad).slice(-1), { id: nextId++, text, ...o }]);
}

function Toast({ m }: { m: Message }) {
  const t = useT();
  const [held, setHeld] = useState(false);
  const drop = () => putMessages(messages.filter((x) => x.id !== m.id));
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(drop, m.bad ? 9000 : 6000);
    return () => clearTimeout(timer);
  }, [held]);
  return (
    <div
      role={m.bad ? 'alert' : 'status'}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className={cx('toast pointer-events-auto flex max-w-[460px] items-center gap-3 rounded-[10px] py-2 pr-2 pl-4 shadow-lg', m.bad ? 'bg-danger-soft text-danger' : 'bg-ink text-paper')}
    >
      <span className="py-1">{m.text}</span>
      {m.undo && (
        <button type="button" className="press h-8 rounded-lg px-3 font-semibold underline underline-offset-2 hover:opacity-80" onClick={() => { drop(); void m.undo!().then(() => toast(t.d.undone), (e) => toast(say(e, t), { bad: true })); }}>
          {t.common.undo}
        </button>
      )}
      <button type="button" aria-label={t.common.close} className="press grid size-8 place-items-center rounded-lg hover:opacity-70" onClick={drop}><X className="size-4" /></button>
    </div>
  );
}

export function Toasts() {
  const list = useSyncExternalStore((w) => (watchers.add(w), () => watchers.delete(w)), () => messages);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // A popover opened last lies above any dialog, where a failure would otherwise go unseen.
    if (box.current?.matches(':popover-open')) box.current.hidePopover();
    if (list.length) box.current?.showPopover();
  }, [list]);
  return <div ref={box} popover="manual" className="toasts pointer-events-none">{list.map((m) => <Toast key={m.id} m={m} />)}</div>;
}

// ---- dialogs ----

/** The platform's own dialog: it keeps the focus inside, closes on Esc and gives the focus back. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const d = ref.current!;
    const from = document.activeElement as HTMLElement | null;
    if (!d.open) d.showModal();
    return () => {
      d.close();
      from?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
      className={cx('sheet m-auto max-h-[88vh] rounded-2xl border border-rule bg-paper p-0 text-ink shadow-2xl', wide ? 'w-[720px]' : 'w-[440px]', 'max-w-[94vw]')}
    >
      <div className="flex max-h-[88vh] flex-col">
        <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
          <h2 id={titleId} className="text-lg font-bold">{title}</h2>
          <IconButton label={t.common.close} onClick={onClose}><X className="size-4" /></IconButton>
        </header>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-1 pb-5">{children}</div>
      </div>
    </dialog>
  );
}

/** Only for what cannot be undone. */
export function Confirm({ title, body, yes, onYes, onClose }: { title: string; body: ReactNode; yes: string; onYes: () => Promise<unknown>; onClose: () => void }) {
  const t = useT();
  const { busy, act } = useAct();
  return (
    <Dialog title={title} onClose={onClose}>
      <div>{body}</div>
      <div className="flex justify-end gap-2">
        <Button autoFocus onClick={onClose}>{t.common.cancel}</Button>
        <Button kind="danger" busy={busy} onClick={async () => (await act(onYes)) && onClose()}>{yes}</Button>
      </div>
    </Dialog>
  );
}

// ---- lists: waiting, empty, failed ----

export function List<T>({ of, empty, children, className }: { of: { data: T[] | undefined; error: ApiError | null; reload: () => void }; empty: ReactNode; children: (item: T) => ReactNode; className?: string }) {
  if (of.data) return of.data.length ? <ul className={cx('flex flex-col gap-2', className)}>{of.data.map(children)}</ul> : <Empty>{empty}</Empty>;
  return <Waiting error={of.error} reload={of.reload} />;
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="rounded-[10px] border border-dashed border-rule px-4 py-6 text-center text-ink-muted">{children}</div>;

export function Waiting({ error, reload }: { error?: ApiError | null; reload?: () => void }) {
  const t = useT();
  if (!error) return <p className="late px-1 py-4 text-ink-muted" role="status">{t.common.loading}</p>;
  if (error.code === 'locked') return null;
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-[10px] bg-danger-soft p-4 text-danger">
      <p className="flex gap-2"><AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />{say(error, t)}</p>
      {reload && <Button small onClick={reload}>{t.common.tryAgain}</Button>}
    </div>
  );
}

/** A column that scrolls by itself, with its title staying put. */
export const Column = ({ title, sub, action, children, className }: { title: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={cx('flex min-h-0 min-w-0 flex-col', className)}>
    <header className="flex shrink-0 items-start justify-between gap-3 pb-3">
      <div className="min-w-0">
        <h2 className="truncate text-lg font-bold">{title}</h2>
        {sub && <p className="text-[13px] text-ink-muted">{sub}</p>}
      </div>
      {action}
    </header>
    <div className="scrolls -mx-1 flex min-h-0 flex-1 flex-col gap-3 px-1 pb-4">{children}</div>
  </section>
);

/** A whole page of one column, for the screens beside the daily work. */
export const Page = ({ title, sub, action, children }: { title: string; sub?: ReactNode; action?: ReactNode; children: ReactNode }) => (
  <div className="scrolls h-full px-6 py-5">
    <div className="mx-auto flex max-w-[860px] flex-col gap-2.5 [&>.sec]:mt-3">
      <header className="flex items-start justify-between gap-4 pb-1">
        <div>
          <h1 className="text-2xl font-bold">{title}</h1>
          {sub && <p className="text-ink-muted">{sub}</p>}
        </div>
        {action}
      </header>
      {children}
    </div>
  </div>
);

export const Card = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cx('rounded-[10px] border border-rule bg-surface p-4', className)}>{children}</div>;
