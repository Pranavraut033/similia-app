import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from '../api';
import { fill, useT } from '../strings';
import { Button, cx, Note, say, Waiting } from '../ui';

interface Code { svgMarkup: string; host: string; expiresAt: number }
interface HubSeen { seen: { requestAt: number; pairAt: number; pairResult: string }; error: string | null; addresses: string[]; port: number }

/** The QR code, how long it works, and what to check when nothing arrives. */
export function PairingCode({ command, args, onPaired, quiet }: { command: 'setup_code' | 'pairing_code'; args?: { role: string }; onPaired?: () => void; quiet?: boolean }) {
  const t = useT();
  const [code, setCode] = useState<Code | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [hub, setHub] = useState<HubSeen | null>(null);
  const [net, setNet] = useState<string[]>([]);
  const [now, setNow] = useState(Date.now());
  const since = useRef(Date.now());
  const show = useCallback(() => {
    since.current = Date.now();
    setFailed(null);
    return call<Code>(command, args).then(setCode, (e) => (setCode(null), setFailed(e)));
  }, [command, args?.role]);

  useEffect(() => {
    if (!quiet) void show();
    const look = () => {
      setNow(Date.now());
      call<HubSeen>('hub_seen').then(setHub, () => {});
    };
    look();
    const timer = setInterval(look, 1000);
    // Only the admin may ask Windows, and it takes a second or two.
    if (command === 'pairing_code') call<string[]>('network').then(setNet, () => {});
    return () => clearInterval(timer);
  }, [show]);

  const result = hub && hub.seen.pairAt >= since.current ? hub.seen.pairResult : null;
  useEffect(() => {
    if (result === 'ok') onPaired?.();
  }, [result === 'ok']);
  if (quiet) return hub?.error ? <Note tone="stop">{fill(t.d.hubOff, { why: hub.error })}</Note> : null;
  if (failed) return <Waiting error={failed as never} reload={show} />;
  if (!code) return <Waiting />;

  const left = Math.max(0, Math.ceil((code.expiresAt - now) / 1000));
  const reached = !!hub && hub.seen.requestAt >= since.current;
  const waited = now - since.current > 35_000 || left === 0;
  const refused = result && result !== 'ok' ? (t.syncErrors as Record<string, string>)[result] ?? t.syncErrors.failed : null;
  const used = result === 'ok' || left === 0 || !!refused;
  return (
    <div className="flex flex-wrap items-start gap-6">
      <div className="flex flex-col items-center gap-2">
        <div className="relative rounded-[10px] border border-rule bg-white p-2">
          {/* Always dark on white: a phone cannot read it the other way round. */}
          <div className={cx('transition-opacity duration-300', used && 'opacity-10')} role="img" aria-label="QR" dangerouslySetInnerHTML={{ __html: code.svgMarkup.replace(/^<\?xml[^>]*>/, '') }} />
          {result === 'ok' && <svg aria-hidden viewBox="0 0 48 48" className="drawn absolute inset-0 m-auto size-24 text-[#1e4d3b]" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><circle cx="24" cy="24" r="20" pathLength="1" /><path d="M15 25l6 6 12-13" pathLength="1" /></svg>}
          {used && result !== 'ok' && <div className="absolute inset-0 grid place-items-center"><Button kind="primary" onClick={show}>{t.sync.newCode}</Button></div>}
        </div>
        <p className="num text-[13px] text-ink-muted" role="timer">{result === 'ok' ? t.sync.paired : left ? fill(t.d.secondsLeft, { n: left }) : t.d.codeOld}</p>
      </div>
      <div className="flex min-w-[240px] flex-1 flex-col gap-3">
        {result === 'ok' && <Note tone="go">{t.d.pairedNow}</Note>}
        {refused && <Note tone="stop">{refused}</Note>}
        {hub?.error && <Note tone="stop">{fill(t.d.hubOff, { why: hub.error })}</Note>}
        {net.includes('public') && <Note tone="stop">{t.d.isPublic}</Note>}
        {net.includes('blocked') && <Note tone="stop">{t.d.isBlocked}</Note>}
        {net.includes('no_rule') && <Note>{t.d.noRule}</Note>}
        {!result && reached && <Note tone="go">{t.d.arrivesBut}</Note>}
        {!result && !reached && waited && (
          <div className="rounded-lg bg-amber-soft px-3 py-2 text-[13px] text-amber">
            <p className="font-semibold">{t.d.nothingArrives}</p>
            <ol className="list-decimal space-y-1 pt-1 pl-5">
              <li>{t.d.checkWifi}</li>
              <li>{t.d.checkFirewall}</li>
              <li>{t.d.checkPublic}</li>
              <li>{t.d.checkVpn}</li>
            </ol>
          </div>
        )}
        {hub && hub.addresses.length > 0 && <p className="num text-[13px] text-ink-muted">{hub.addresses.map((a) => fill(t.d.addressIs, { address: `${a}:${hub.port}` })).join(' · ')}</p>}
      </div>
    </div>
  );
}
