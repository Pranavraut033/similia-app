import { localDayRange } from '@similia/core';
import { useRef } from 'react';
import { useCommand, write } from '../api';
import { useSlide } from '../motion';
import { day, fill, inDays, useT } from '../strings';
import type { FollowUpRow, Go } from '../types';
import { Button, Empty, Page, Pill, Section, toast, useAct, Waiting, type Tone } from '../ui';

export function FollowUps({ go }: { go: Go }) {
  const t = useT();
  const until = localDayRange(new Date(`${inDays(30)}T12:00`)).to;
  const list = useCommand<FollowUpRow[]>('followups', { until });
  const box = useRef<HTMLDivElement>(null);
  const { act } = useAct();
  const { from, to } = localDayRange(new Date());
  useSlide(box, (list.data ?? []).map((r) => r.id).join());
  const all = list.data ?? [];
  const groups: [string, Tone, FollowUpRow[]][] = [
    [t.d.overdue, 'wait', all.filter((r) => r.due_at < from)],
    [t.followUp.dueToday, 'go', all.filter((r) => r.due_at >= from && r.due_at < to)],
    [t.d.upcoming, 'neutral', all.filter((r) => r.due_at >= to)],
  ];
  const finish = (r: FollowUpRow) => act(async () => {
    await write('followup_status', { id: r.id, to: 'done' });
    toast(fill(t.d.followUpDone, { name: r.patient_name }), { undo: () => write('followup_status', { id: r.id, to: 'pending' }) });
  });
  return (
    <Page title={t.followUp.title}>
      {!list.data ? <Waiting error={list.error} reload={list.reload} /> : all.length === 0 ? <Empty>{t.followUp.none}</Empty> : (
        <div ref={box} className="flex flex-col gap-5">
          {groups.filter((g) => g[2].length).map(([name, tone, rows]) => (
            <section key={name}>
              <Section>{name} ({rows.length})</Section>
              <ul className="divide-y divide-rule overflow-hidden rounded-[10px] border border-rule bg-surface">
                {rows.map((r) => (
                  <li key={r.id} data-slide={r.id} className="flex items-center gap-3 px-4 py-2.5">
                    <button type="button" className="press min-w-0 flex-1 rounded text-left hover:text-forest" onClick={() => go('patients', { id: r.patient_id, name: r.patient_name })}>
                      <span className="block truncate font-medium">{r.patient_name}</span>
                      <span className="num block text-[13px] text-ink-muted select-text">{r.clinic_uid}{r.patient_phone && ` · ${r.patient_phone}`}</span>
                    </button>
                    <Pill tone={tone}>{day(r.due_at, t)}</Pill>
                    <Button small onClick={() => finish(r)}>{t.followUp.markDone}</Button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Page>
  );
}
