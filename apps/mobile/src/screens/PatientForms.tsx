import React from 'react';
import type { Patient } from '@similia/core';
import { useApp, useData, useDraft } from '../shell/context';
import { getPatient, updatePatient, updatePatientHistory } from '../db/repository';
import { Button, Chips, Field, Header, Notice, Page, Waiting } from '../ui/kit';
import { sexes } from './Patients';

/** Starts from what is on record; what was changed and not saved is still there after a lock. */
function useForm<K extends keyof Patient>(kind: string, patientId: string, keys: readonly K[]) {
  const { db, actor } = useApp();
  const patient = useData(() => getPatient(db, actor, patientId), [db, actor.id, patientId]);
  const draft = useDraft<Partial<Pick<Patient, K>>>(`${kind}:${patientId}`, patientId, {});
  const ready = !!patient.data && draft.ready;
  return {
    ready,
    patient: patient.data,
    changed: keys.some((f) => draft.value[f] !== undefined && draft.value[f] !== patient.data?.[f]),
    get: (f: K) => (draft.value[f] ?? patient.data?.[f] ?? '') as string,
    set: (f: K, v: string) => draft.set({ ...draft.value, [f]: v }),
    clear: draft.clear,
  };
}

const PERSON = ['full_name', 'phone', 'dob_or_age', 'sex', 'address', 'area', 'pincode', 'blood_group', 'occupation', 'emergency_name', 'emergency_phone', 'emergency_relation'] as const;

export function EditPatient({ patientId }: { patientId: string }) {
  const { db, actor, deviceId, s, nav, attempt, toast } = useApp();
  const f = useForm('patient', patientId, PERSON);
  if (!f.ready) return <Waiting />;
  const text = (key: (typeof PERSON)[number], name: string, more: object = {}) => <Field name={name} value={f.get(key)} onChangeText={(v) => f.set(key, v)} {...more} />;
  const missing = !f.get('full_name').trim() ? s.patient.name : !f.get('dob_or_age').trim() ? s.patient.age : '';
  const save = () =>
    attempt(async () => {
      await updatePatient(db, actor, deviceId, patientId, {
        fullName: f.get('full_name'), phone: f.get('phone'), dobOrAge: f.get('dob_or_age'), sex: f.get('sex') as Patient['sex'], address: f.get('address'), area: f.get('area'), pincode: f.get('pincode'),
        bloodGroup: f.get('blood_group'), occupation: f.get('occupation'), emergencyName: f.get('emergency_name'), emergencyPhone: f.get('emergency_phone'), emergencyRelation: f.get('emergency_relation'),
      });
      f.clear();
      toast({ text: s.common.saved });
      nav.back();
    });
  return (
    <Page header={<Header title={f.patient!.full_name} sub={f.patient!.clinic_uid} onBack={nav.back} backLabel={s.common.back} />}
      footer={<Button title={s.common.save} disabled={!f.changed || !!missing} onPress={save} />}>
      {text('full_name', s.patient.name, { autoCapitalize: 'words', error: f.get('full_name').trim() ? '' : s.common.required })}
      {text('dob_or_age', s.patient.age, { error: f.get('dob_or_age').trim() ? '' : s.common.required })}
      <Chips label={s.patient.sex} options={sexes(s)} value={f.get('sex') as Patient['sex']} onChange={(v) => v && f.set('sex', v)} />
      {text('phone', s.patient.phone, { keyboardType: 'phone-pad' })}
      {text('address', s.patient.address, { multiline: true })}
      {text('area', s.patient.area)}
      {text('pincode', s.patient.pincode, { keyboardType: 'number-pad' })}
      {text('blood_group', s.patient.bloodGroup, { autoCapitalize: 'characters' })}
      {text('occupation', s.patient.occupation)}
      {text('emergency_name', s.patient.emergency, { autoCapitalize: 'words' })}
      {text('emergency_phone', `${s.patient.emergency}: ${s.patient.phone}`, { keyboardType: 'phone-pad' })}
      {text('emergency_relation', `${s.patient.emergency}: ${s.patient.relation}`)}
    </Page>
  );
}

const PAST = ['allergies', 'medical_history', 'family_history', 'past_treatment'] as const;

export function EditHistory({ patientId }: { patientId: string }) {
  const { db, actor, deviceId, s, nav, attempt, toast } = useApp();
  const f = useForm('history', patientId, PAST);
  if (!f.ready) return <Waiting />;
  const names = { allergies: s.patient.allergies, medical_history: s.clinical.medicalHistory, family_history: s.clinical.familyHistory, past_treatment: s.patient.pastTreatment };
  const save = () =>
    attempt(async () => {
      await updatePatientHistory(db, actor, deviceId, patientId, { allergies: f.get('allergies'), medicalHistory: f.get('medical_history'), familyHistory: f.get('family_history'), pastTreatment: f.get('past_treatment') });
      f.clear();
      toast({ text: s.common.saved });
      nav.back();
    });
  return (
    <Page header={<Header title={s.patient.history} sub={f.patient!.full_name} onBack={nav.back} backLabel={s.common.back} />} footer={<Button title={s.common.save} disabled={!f.changed} onPress={save} />}>
      {PAST.map((key) => <Field key={key} name={names[key]} multiline value={f.get(key)} onChangeText={(v) => f.set(key, v)} />)}
      {f.changed ? <Notice tone="go" text={s.visit.draftSaved} /> : null}
    </Page>
  );
}
