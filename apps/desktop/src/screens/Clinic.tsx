import type { ClinicConfig, Locale, StaffRole } from '@similia/core';
import { useState } from 'react';
import { theme, setTheme, type Theme } from '../App';
import { useCommand, write } from '../api';
import { ago, fill, useT } from '../strings';
import type { ClinicInfo, Me, StaffRow } from '../types';
import { AutoText, Button, Card, Chip, Dialog, Field, inputClass, Page, Pill, say, Section, toast, useAct, Waiting } from '../ui';
import { PinPair } from './Login';

export function Clinic({ me, locale, onLocale, refresh }: { me: Me; locale: Locale; onLocale: (l: Locale) => void; refresh: () => Promise<void> }) {
  const t = useT();
  const info = useCommand<ClinicInfo>('clinic');
  const [editing, setEditing] = useState<StaffRow | 'new' | null>(null);
  const [look, setLook] = useState<Theme>(theme);
  const [log, setLog] = useState(false);
  if (!info.data) return <Page title={t.tabs.clinic}><Waiting error={info.error} reload={info.reload} /></Page>;
  const { clinic, staff } = info.data;
  const save = async (set: Partial<ClinicConfig>) => {
    try {
      const was = Object.fromEntries(Object.keys(set).map((k) => [k, clinic[k as keyof ClinicConfig]]));
      await write('clinic_save', { set, was });
      await refresh();
      return true;
    } catch (e) {
      toast(say(e, t), { bad: true });
      return false;
    }
  };
  const fields: ['clinic_name' | 'address' | 'phone' | 'doctor_reg_no', string][] = [['clinic_name', t.setup.clinicName], ['address', t.patient.address], ['phone', t.patient.phone], ['doctor_reg_no', t.setup.regNo]];
  const row = (name: string, children: React.ReactNode) => <div className="flex flex-wrap items-center gap-2 border-t border-rule py-2 first:border-0"><span className="w-44 text-ink-muted">{name}</span>{children}</div>;
  return (
    <Page title={t.tabs.clinic}>
      <Section>{t.clinic.details} <span className="font-normal text-ink-muted">· {t.clinic.detailsHint}</span></Section>
      <Card className="py-2">{fields.map(([k, name]) => <div key={k} className="grid grid-cols-[176px_minmax(0,1fr)] items-center gap-2 border-t border-rule py-1 first:border-0"><span className="text-ink-muted">{name}</span><AutoText bare value={clinic[k]} label={name} placeholder="–" onSave={(v) => save({ [k]: v })} /></div>)}</Card>

      <Section right={<Button small onClick={() => setEditing('new')}>{t.clinic.addStaff}</Button>}>{t.clinic.staff}</Section>
      <ul className="divide-y divide-rule overflow-hidden rounded-[10px] border border-rule bg-surface">
        {staff.map((s) => (
          <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{s.name}{s.id === me.id && <span className="font-normal text-ink-muted"> ({t.d.you.toLowerCase()})</span>}</span><span className="block text-[13px] text-ink-muted">{t.roles[s.role]}{s.reg_no && ` · ${s.reg_no}`}</span></span>
            <Pill tone={s.active ? 'go' : 'neutral'}>{s.active ? t.clinic.active : t.clinic.inactive}</Pill>
            <Button small onClick={() => setEditing(s)}>{t.common.edit}</Button>
          </li>
        ))}
      </ul>

      <Section>{t.d.thisComputer}</Section>
      <Card className="py-2">
        {row(t.clinic.language, <><Chip on={locale === 'en'} onClick={() => onLocale('en')}>English</Chip><Chip lang="hi" on={locale === 'hi'} onClick={() => onLocale('hi')}>हिन्दी</Chip></>)}
        {row(t.clinic.theme, ([['system', t.clinic.themeSystem], ['light', t.clinic.themeLight], ['dark', t.clinic.themeDark]] as [Theme, string][]).map(([id, name]) => <Chip key={id} on={look === id} onClick={() => { setTheme(id); setLook(id); }}>{name}</Chip>))}
        {row(fill(t.clinic.lockAfter, { n: clinic.auto_lock_minutes }), [1, 2, 5, 10, 15, 30].map((n) => <Chip key={n} className="num" on={clinic.auto_lock_minutes === n} onClick={() => void save({ auto_lock_minutes: n })}>{n}</Chip>))}
      </Card>
      <Section right={<Button small kind="quiet" aria-expanded={log} onClick={() => setLog(!log)}>{log ? t.common.close : t.d.show}</Button>}>{t.clinic.activity}</Section>
      {log && <Activity />}
      {editing && <Staff s={editing === 'new' ? null : editing} onClose={() => { setEditing(null); void refresh(); }} />}
    </Page>
  );
}

function Staff({ s, onClose }: { s: StaffRow | null; onClose: () => void }) {
  const t = useT();
  const [f, setF] = useState({ name: s?.name ?? '', role: (s?.role ?? 'receptionist') as StaffRole, reg_no: s?.reg_no ?? '', active: s ? s.active : (1 as 0 | 1) });
  const [pin, setPin] = useState<string | null>(null);
  const [newPin, setNewPin] = useState(!s);
  const { busy, act } = useAct();
  const ok = f.name.trim() && (f.role === 'receptionist' || f.reg_no.trim()) && (!newPin || pin);
  return (
    <Dialog title={s ? s.name : t.clinic.addStaff} onClose={onClose}>
      <form className="flex flex-col gap-4" onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        void act(async () => {
          const was = s && { name: s.name, role: s.role, reg_no: s.reg_no, active: s.active };
          await write('staff_save', { ...(s ? { id: s.id } : {}), set: f, was, ...(newPin ? { pin } : {}) });
          toast(t.common.saved);
          onClose();
        });
      }}>
        <Field label={t.patient.name}>{(p) => <input {...p} autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={inputClass} />}</Field>
        <fieldset><legend className="pb-1 text-xs font-medium text-ink-muted">{t.clinic.role}</legend><div className="flex flex-wrap gap-2">{(['receptionist', 'doctor', 'admin_doctor'] as const).map((r) => <Chip key={r} on={f.role === r} onClick={() => setF({ ...f, role: r })}>{t.roles[r]}</Chip>)}</div></fieldset>
        {f.role !== 'receptionist' && <Field label={t.setup.regNo}>{(p) => <input {...p} value={f.reg_no} onChange={(e) => setF({ ...f, reg_no: e.target.value })} className={inputClass} />}</Field>}
        {newPin ? <PinPair onPin={setPin} /> : <Button className="self-start" onClick={() => setNewPin(true)}>{t.clinic.newPin}</Button>}
        {s && <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-forest" checked={!!f.active} onChange={(e) => setF({ ...f, active: e.target.checked ? 1 : 0 })} />{t.clinic.active}</label>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t.common.cancel}</Button><Button type="submit" kind="primary" busy={busy} disabled={!ok}>{t.common.save}</Button></div>
      </form>
    </Dialog>
  );
}

function Activity() {
  const t = useT();
  const log = useCommand<{ id: string; at: string; action: string; staff_name: string | null }[]>('activity');
  if (!log.data) return <Waiting error={log.error} reload={log.reload} />;
  return <Card className="py-1">{log.data.length === 0 ? t.d.activityNone : <ul>{log.data.map((a) => <li key={a.id} className="flex gap-3 border-t border-rule py-1.5 text-[13px] first:border-0"><span className="num w-40 text-ink-muted">{ago(a.at, t)}</span><span className="flex-1">{(t.d.actions as Record<string, string>)[a.action] ?? a.action}</span><span className="text-ink-muted">{a.staff_name}</span></li>)}</ul>}</Card>;
}
