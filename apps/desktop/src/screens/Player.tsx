import { Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { recordingUrl } from '../api';
import { span, useT } from '../strings';
import { IconButton } from '../ui';

/** Plays a recording. The sound is decrypted in Rust piece by piece and never written to disk. */
export function Player({ id, ms, at }: { id: string; ms: number; at: { at: number } | null }) {
  const t = useT();
  const audio = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [now, setNow] = useState(0);
  const [bad, setBad] = useState(false);
  const total = ms / 1000;
  const play = () => {
    // One voice at a time.
    document.querySelectorAll('audio').forEach((a) => a !== audio.current && a.pause());
    audio.current?.play().catch(() => setBad(true));
  };
  useEffect(() => {
    if (!at || !audio.current) return;
    audio.current.currentTime = at.at / 1000;
    audio.current.scrollIntoView({ block: 'nearest' });
    play();
  }, [at]);
  const seek = (s: number) => {
    if (audio.current) audio.current.currentTime = Math.max(0, Math.min(total, s));
    setNow(s);
  };
  if (bad) return <p role="alert" className="text-danger">{t.common.error}. <button type="button" className="underline" onClick={() => setBad(false)}>{t.common.tryAgain}</button></p>;
  return (
    <div className="flex items-center gap-2">
      <audio ref={audio} src={recordingUrl(id)} preload="none" onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => setOn(false)} onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)} onError={() => setBad(true)} />
      <IconButton label={on ? t.common.pause : t.common.play} onClick={() => (on ? audio.current?.pause() : play())} className="bg-forest! text-on-forest! hover:bg-forest-hover!">{on ? <Pause className="size-4" /> : <Play className="size-4" />}</IconButton>
      <input type="range" aria-label={t.visit.replay} aria-valuetext={span(now * 1000)} min={0} max={Math.max(1, total)} step={1} value={Math.min(now, total)} onChange={(e) => seek(Number(e.target.value))} className="min-w-0 flex-1 accent-forest" />
      <span className="num text-[13px] text-ink-muted">{span(now * 1000)} / {span(ms)}</span>
    </div>
  );
}
