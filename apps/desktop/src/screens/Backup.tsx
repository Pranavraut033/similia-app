import { open, save } from '@tauri-apps/plugin-dialog';
import { localDateTime } from '@similia/core';
import { useState } from 'react';
import { call, usePulse, write } from '../api';
import { ago, fill, useT } from '../strings';
import { Button, Card, Confirm, Field, inputClass, Note, Page, say, Section, toast, useAct } from '../ui';

const FILTERS = [{ name: 'Similia', extensions: ['similia-bak'] }];
const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

export function Backup({ refresh }: { refresh: () => Promise<void> }) {
  const t = useT();
  const { lastBackupAt } = usePulse();
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const { busy, act } = useAct();
  const ready = pass.length >= 10 && pass === again;
  const make = () => act(async () => {
    const { date } = localDateTime(new Date().toISOString());
    const path = await save({ title: t.d.chooseWhere, defaultPath: `similia-${date}.similia-bak`, filters: FILTERS });
    if (!path) return;
    setMade(null);
    const { bytes } = await write<{ bytes: number }>('backup_make', { path, passphrase: pass });
    setMade(fill(t.d.backupDone, { mb: (bytes / 1_048_576).toFixed(1) }));
    setPass('');
    setAgain('');
  }, (e) => toast(`${t.backup.failed} ${say(e, t)}`, { bad: true }));
  return (
    <Page title={t.backup.title} sub={lastBackupAt ? fill(t.backup.last, { when: ago(lastBackupAt, t) }) : t.backup.never}>
      <Card className="flex flex-col gap-4">
        <p>{t.backup.why} {t.backup.encrypted}.</p>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (ready) void make(); }}>
          <div className="grid grid-cols-2 items-start gap-3">
            <Field label={t.backup.passphrase}>{(p) => <input {...p} type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} className={inputClass} />}</Field>
            <Field label={t.backup.again} error={again.length >= pass.length && again !== pass ? t.backup.differ : null}>{(p) => <input {...p} type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={inputClass} />}</Field>
          </div>
          <Note>{t.backup.forget}</Note>
          <div className="flex items-center gap-3">
            <Button type="submit" kind="primary" busy={busy} disabled={!ready}>{t.d.chooseWhere}</Button>
            {busy && <p role="status" className="late text-ink-muted">{t.backup.making}</p>}
          </div>
          {made && <Note tone="go">{made}</Note>}
        </form>
      </Card>
      <Section>{t.backup.restore}</Section>
      <Card><RestoreForm onDone={refresh} replaces /></Card>
    </Page>
  );
}

/** Used on a new computer, from the lock screen and here. */
export function RestoreForm({ onDone, replaces }: { onDone: () => Promise<void>; replaces?: boolean }) {
  const t = useT();
  const [path, setPath] = useState<string | null>(null);
  const [pass, setPass] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { busy, act } = useAct();
  const run = () => act(async () => {
    setError(null);
    await call('restore', { path, passphrase: pass });
    toast(t.backup.restored);
    await onDone();
  }, (e) => setError(e.code === 'failed' ? `${t.backup.wrong} (${e.message})` : say(e, t)));
  return (
    <form className="flex flex-col items-start gap-4" onSubmit={(e) => { e.preventDefault(); if (path && pass) replaces ? setAsking(true) : void run(); }}>
      <div className="flex items-center gap-3">
        <Button onClick={async () => { const p = await open({ title: t.d.chooseFile, filters: FILTERS }); if (p) { setPath(p); setError(null); } }}>{t.d.chooseFile}</Button>
        {path && <span className="min-w-0 truncate text-ink-muted" title={path}>{fill(t.d.chosen, { name: fileName(path) })}</span>}
      </div>
      {path && (
        <>
          <Field label={t.backup.passphrase} error={error} className="w-full max-w-[380px]">{(p) => <input {...p} type="password" autoFocus autoComplete="off" value={pass} onChange={(e) => { setPass(e.target.value); setError(null); }} className={inputClass} />}</Field>
          <div className="flex items-center gap-3">
            <Button type="submit" kind={replaces ? 'danger' : 'primary'} busy={busy} disabled={!pass}>{t.backup.restore}</Button>
            {busy && <p role="status" className="late text-ink-muted">{t.backup.restoring}</p>}
          </div>
        </>
      )}
      {asking && <Confirm title={t.backup.restore} body={`${t.backup.restoreBody} ${t.d.restoreKeeps}`} yes={t.d.restoreGo} onYes={async () => { setAsking(false); await run(); }} onClose={() => setAsking(false)} />}
    </form>
  );
}
