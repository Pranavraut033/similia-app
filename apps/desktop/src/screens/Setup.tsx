import type { Locale } from '@similia/core';
import { useState } from 'react';
import { call } from '../api';
import { useT } from '../strings';
import type { Status } from '../types';
import { Button, Chip, Field, inputClass, Note, useAct } from '../ui';
import { RestoreForm } from './Backup';
import { PinPair } from './Login';
import { PairingCode } from './Pairing';

type Way = 'new' | 'join' | 'restore';

export function Setup({ status, locale, onLocale, onDone }: { status: Status; locale: Locale; onLocale: (l: Locale) => void; onDone: () => Promise<void> }) {
  const t = useT();
  const [way, setWay] = useState<Way | null>(status.joinRefused ? 'join' : null);
  const { busy, act } = useAct();
  const ways: [Way, string, string][] = [
    ['new', t.setup.newClinic, t.d.newHint],
    ['join', t.setup.joinComputer, t.d.joinHint],
    ['restore', t.setup.restore, t.d.restoreHint],
  ];
  return (
    <div className="scrolls h-full p-6">
      <div className="mx-auto flex w-[520px] max-w-full flex-col gap-6 pt-[8vh]">
        <div className="flex items-start justify-between">
          <div>
            <p className="font-bold text-forest">Similia</p>
            <h1 className="text-2xl font-bold">{status.stage === 'waiting' ? status.clinicName : t.setup.title}</h1>
          </div>
          <div className="flex gap-2">
            <Chip on={locale === 'en'} onClick={() => onLocale('en')}>English</Chip>
            <Chip on={locale === 'hi'} onClick={() => onLocale('hi')} lang="hi">हिन्दी</Chip>
          </div>
        </div>
        {status.stage === 'waiting' ? (
          <>
            <Note tone="go">{t.d.joinWaiting}</Note>
            <PairingCode command="setup_code" quiet />
            <Button className="self-start" busy={busy} onClick={() => act(() => call('setup_cancel').then(onDone))}>{t.d.joinCancel}</Button>
          </>
        ) : way === null ? (
          <>
            <p className="text-ink-muted">{t.d.newOrOld}</p>
            <div className="flex flex-col gap-2">
              {ways.map(([id, name, hint]) => (
                <button key={id} type="button" onClick={() => setWay(id)} className="press rounded-[10px] border border-rule bg-surface px-5 py-4 text-left hover:border-forest hover:bg-forest-soft">
                  <span className="block text-base font-semibold">{name}</span>
                  <span className="block text-ink-muted">{hint}</span>
                </button>
              ))}
            </div>
            <Note>{t.clinic.testBuild}</Note>
          </>
        ) : (
          <>
            {way === 'new' && <NewClinic locale={locale} onDone={onDone} />}
            {way === 'join' && <>{status.joinRefused && <Note tone="stop">{t.d.joinNoAdmin}</Note>}<p>{t.d.joinSteps}</p><PairingCode command="setup_code" /></>}
            {way === 'restore' && <RestoreForm onDone={onDone} />}
            <Button className="self-start" onClick={() => setWay(null)}>{t.common.back}</Button>
          </>
        )}
      </div>
    </div>
  );
}

function NewClinic({ locale, onDone }: { locale: Locale; onDone: () => Promise<void> }) {
  const t = useT();
  const [f, setF] = useState({ clinicName: '', name: '', regNo: '', address: '', phone: '' });
  const [pin, setPin] = useState<string | null>(null);
  const { busy, act } = useAct();
  const put = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const missing = !f.clinicName.trim() || !f.name.trim() || !f.regNo.trim() || !pin;
  const box = (k: keyof typeof f, label: string, first?: boolean) => <Field label={label}>{(p) => <input {...p} autoFocus={first} value={f[k]} onChange={put(k)} className={inputClass} />}</Field>;
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (!missing) void act(() => call('setup_new', { ...f, pin, locale }).then(onDone)); }}>
      {box('clinicName', t.setup.clinicName, true)}
      <div className="grid grid-cols-2 gap-3">{box('name', t.setup.doctorName)}{box('regNo', t.setup.regNo)}</div>
      {box('address', `${t.d.addressNeeded} (${t.clinic.detailsHint.toLowerCase()})`)}
      {box('phone', `${t.patient.phone} (${t.common.optional.toLowerCase()})`)}
      <PinPair onPin={setPin} />
      <Note>{t.setup.forgottenPin}</Note>
      <Button type="submit" kind="primary" busy={busy} disabled={missing}>{t.setup.title}</Button>
    </form>
  );
}
