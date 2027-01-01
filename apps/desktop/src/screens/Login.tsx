import { isValidPin } from '@similia/core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { call, type ApiError } from '../api';
import { fill, useT } from '../strings';
import type { Status } from '../types';
import { Button, Chip, boxClass, cx, Field, inputClass, say, useAct } from '../ui';
import { RestoreForm } from './Backup';

const Frame = ({ name, children }: { name: string; children: React.ReactNode }) => (
  <div className="scrolls grid h-full place-items-center p-6">
    <div className="flex w-[380px] max-w-full flex-col gap-6">
      <div>
        <p className="font-bold text-forest">Similia</p>
        <h1 className="text-2xl font-bold">{name}</h1>
      </div>
      {children}
    </div>
  </div>
);

export function Login({ status, onDone }: { status: Status; onDone: () => Promise<void> }) {
  const t = useT();
  const [who, setWho] = useState(() => localStorage.getItem('who') ?? '');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [tries, setTries] = useState(0);
  const [forgot, setForgot] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { busy, act } = useAct();
  const person = status.people.find((p) => p.id === who) ?? status.people[0];
  const left = Math.max(0, Math.ceil((until - now) / 1000));

  useEffect(() => {
    if (!left) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [left > 0]);
  useEffect(() => input.current?.focus(), [who, left === 0]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!person || left) return;
    void act(async () => {
      await call('login', { staffId: person.id, pin });
      localStorage.setItem('who', person.id);
      await onDone();
    }, (e) => {
      setPin('');
      setError(e);
      setTries((n) => n + 1);
      if (e.seconds) {
        setNow(Date.now());
        setUntil(Date.now() + e.seconds * 1000);
      }
      input.current?.focus();
    });
  };

  if (forgot) {
    return (
      <Frame name={t.d.forgotPin}>
        <p>{t.d.forgotPinBody}</p>
        <RestoreForm onDone={onDone} />
        <Button onClick={() => setForgot(false)}>{t.common.back}</Button>
      </Frame>
    );
  }
  const message = left ? fill(t.login.wait, { seconds: left }) : error && error.code !== 'wait' ? say(error, t) : null;
  return (
    <Frame name={status.clinicName}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-2 text-ink-muted">{t.login.whoComputer}</legend>
          <div className="flex flex-wrap gap-2">
            {status.people.map((p) => (
              <Chip key={p.id} on={p.id === person?.id} disabled={!p.can_sign_in} title={p.can_sign_in ? t.roles[p.role] : t.login.notOnThisDevice} onClick={() => { setWho(p.id); setPin(''); setError(null); setUntil(0); }} size="l">
                {p.name}
              </Chip>
            ))}
          </div>
        </fieldset>
        {person && (
          <div key={tries} className={cx(tries > 0 && 'shake')}>
            <Field label={fill(t.d.pinFor, { name: person.name })} error={message}>
              {(p) => <input {...p} ref={input} type="password" inputMode="numeric" autoComplete="off" maxLength={8} disabled={left > 0} value={pin} onChange={(e) => { setPin(e.target.value.replace(/\D/g, '')); setError(null); }} className={cx(boxClass, 'num h-12 w-full text-xl tracking-[0.4em]')} />}
            </Field>
          </div>
        )}
        <Button type="submit" kind="primary" busy={busy} disabled={!isValidPin(pin) || left > 0}>{t.common.unlock}</Button>
      </form>
      <button type="button" className="self-start text-[13px] text-ink-muted underline underline-offset-2 hover:text-ink" onClick={() => setForgot(true)}>{t.d.forgotPin}</button>
    </Frame>
  );
}

/** Two boxes for a new PIN. Calls back with it once both are the same and long enough. */
export function PinPair({ onPin }: { onPin: (pin: string | null) => void }) {
  const t = useT();
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const good = isValidPin(a) && a === b;
  useEffect(() => onPin(good ? a : null), [a, b]);
  const digits = (s: string) => s.replace(/\D/g, '').slice(0, 8);
  return (
    <div className="grid grid-cols-2 items-start gap-3">
      <Field label={t.setup.choosePin}>{(p) => <input {...p} type="password" inputMode="numeric" autoComplete="new-password" value={a} onChange={(e) => setA(digits(e.target.value))} className={cx(inputClass, 'num tracking-[0.3em]')} />}</Field>
      <Field label={t.setup.repeatPin} error={b.length >= a.length && b && a !== b ? t.setup.pinsDiffer : null}>{(p) => <input {...p} type="password" inputMode="numeric" autoComplete="new-password" value={b} onChange={(e) => setB(digits(e.target.value))} className={cx(inputClass, 'num tracking-[0.3em]')} />}</Field>
    </div>
  );
}

/** After a restore from the lock screen. */
export function NewAdminPin({ status, onDone }: { status: Status; onDone: () => Promise<void> }) {
  const t = useT();
  const admins = status.people.filter((p) => p.role === 'admin_doctor');
  const [who, setWho] = useState(admins[0]?.id ?? '');
  const [pin, setPin] = useState<string | null>(null);
  const { busy, act } = useAct();
  return (
    <Frame name={t.d.chooseNewPin}>
      <p>{t.d.restoredPin}</p>
      <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); if (pin) void act(() => call('new_admin_pin', { staffId: who, pin }).then(onDone)); }}>
        <div className="flex flex-wrap gap-2">{admins.map((p) => <Chip key={p.id} on={p.id === who} onClick={() => setWho(p.id)}>{p.name}</Chip>)}</div>
        <PinPair onPin={setPin} />
        <Button type="submit" kind="primary" busy={busy} disabled={!pin || !who}>{t.common.save}</Button>
      </form>
    </Frame>
  );
}
