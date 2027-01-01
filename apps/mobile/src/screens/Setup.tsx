import React, { useState } from 'react';
import type * as SQLite from 'expo-sqlite';
import { isValidPin, type Locale, type StaffMember, type UiStrings } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { useBack } from '../shell/context';
import { explain } from '../shell/errors';
import { setupClinic } from '../db/repository';
import { hashPin } from '../security/auth';
import { pairWithDesktopQr, runSync } from '../sync/client';
import type { Extra } from '../text';
import { Button, Card, Chips, Field, Header, Notice, Page, Row, T } from '../ui/kit';
import { Restore } from './Restore';
import { Scan } from './Scan';

/** Two PIN fields that say what is wrong with them. `onPin` gets null until they agree. */
export function PinFields({ s, onPin }: { s: UiStrings; onPin: (pin: string | null) => void }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const tell = (x: string, y: string) => onPin(isValidPin(x) && x === y ? x : null);
  const props = { keyboardType: 'number-pad', secureTextEntry: true, maxLength: 8 } as const;
  return (
    <>
      <Field name={s.setup.choosePin} value={a} onChangeText={(v) => { setA(v); tell(v, b); }} {...props} />
      <Field name={s.setup.repeatPin} value={b} onChangeText={(v) => { setB(v); tell(a, v); }} error={b.length >= a.length && b && a !== b ? s.setup.pinsDiffer : ''} {...props} />
    </>
  );
}

interface Props {
  db: SQLite.SQLiteDatabase;
  deviceId: string;
  s: UiStrings;
  x: Extra;
  locale: Locale;
  setLocale: (l: Locale) => void;
  /** Paired before, but the clinic never arrived. */
  paired: boolean;
  onReady: (staff: StaffMember | null) => Promise<void>;
}

/** The first start: a new clinic, one from the computer, or one from a backup. */
export function Setup({ db, deviceId, s, x, locale, setLocale, paired, onReady }: Props) {
  const [step, setStep] = useState<'choose' | 'new' | 'restore'>('choose');
  const [scanning, setScanning] = useState(false);
  const [clinicName, setClinicName] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [regNo, setRegNo] = useState('');
  const [pin, setPin] = useState<string | null>(null);
  const [error, setError] = useState('');

  useBack(() => {
    if (step === 'choose') return false;
    setStep('choose');
    return true;
  });

  const create = async () => {
    try {
      await onReady(await setupClinic(db, deviceId, { clinicName, doctorName, regNo, pinHash: await hashPin(pin!), locale }));
    } catch (e) {
      setError(explain(e, s));
    }
  };
  const join = async (raw: string) => {
    try {
      await pairWithDesktopQr(db, raw, deviceId, SimiliaNative.deviceName);
      await runSync(db);
    } catch (e) {
      throw new Error(explain(e, s));
    }
    setScanning(false);
    await onReady(null);
  };
  const again = async () => {
    setError('');
    try {
      await runSync(db);
      await onReady(null);
    } catch (e) {
      setError(explain(e, s));
    }
  };

  const scanner = scanning ? <Scan s={s} x={x} onCode={join} onClose={() => setScanning(false)} /> : null;
  if (step === 'new') {
    const ready = !!clinicName.trim() && !!doctorName.trim() && !!regNo.trim() && !!pin;
    return (
      <Page header={<Header title={s.setup.newClinic} onBack={() => setStep('choose')} backLabel={s.common.back} />}
        footer={<><Button title={s.setup.newClinic} disabled={!ready} onPress={create} />{ready ? null : <T size={13} color="inkMuted" center>{pin ? s.setup.enterClinicAndName : s.setup.choosePin}</T>}</>}>
        <Field name={s.setup.clinicName} value={clinicName} onChangeText={setClinicName} autoCapitalize="words" />
        <Field name={s.setup.doctorName} value={doctorName} onChangeText={setDoctorName} autoCapitalize="words" />
        <Field name={s.setup.regNo} value={regNo} onChangeText={setRegNo} autoCapitalize="characters" />
        <PinFields s={s} onPin={setPin} />
        <Notice text={s.setup.forgottenPin} />
        {error ? <Notice tone="stop" text={error} /> : null}
      </Page>
    );
  }
  if (step === 'restore') {
    return (
      <Page header={<Header title={s.setup.restore} onBack={() => setStep('choose')} backLabel={s.common.back} />}>
        <Restore s={s} x={x} onDone={() => onReady(null)} />
      </Page>
    );
  }
  return (
    <Page header={<Header title={s.setup.title} sub={s.clinic.testBuild} />}>
      <Chips label={s.clinic.language} options={[['en', 'English'], ['hi', 'हिन्दी']]} value={locale} onChange={(l) => l && setLocale(l)} />
      {paired ? (
        <Card tone="wait">
          <T>{x.syncAgain}</T>
          {error ? <T color="danger" live>{error}</T> : null}
          <Button title={s.common.syncNow} onPress={again} />
        </Card>
      ) : (
        <Row title={s.setup.newClinic} onPress={() => setStep('new')} />
      )}
      <Row title={s.setup.joinPhone} sub={s.sync.scan} onPress={() => setScanning(true)} />
      <Row title={s.setup.restore} onPress={() => setStep('restore')} />
      {scanner}
    </Page>
  );
}
