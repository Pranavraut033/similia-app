import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BookOpen, CalendarDays, Hospital, Users, type LucideIcon } from 'lucide-react-native';
import { canAccess, fill } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { listJournals } from '../db/repository';
import { Books } from '../screens/Books';
import { Clinic } from '../screens/Clinic';
import { Patients } from '../screens/Patients';
import { Today } from '../screens/Today';
import { motion } from '../theme/theme';
import { Button, Press, T, k } from '../ui/kit';
import { useFoot, useKeyboard } from '../ui/keyboard';
import { useCovered } from '../ui/layer';
import { length } from '../ui/when';
import { useRecorder, useRecordingId } from '../voice/session';
import { useApp, useBack, useColors, useData, useLayout, type Tab, type Toast } from './context';

const ICONS: Record<Tab, LucideIcon> = { today: CalendarDays, patients: Users, books: BookOpen, clinic: Hospital };

function TabBar({ rail }: { rail: boolean }) {
  const { s, nav, actor } = useApp();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const tabs = (['today', 'patients', 'books', 'clinic'] as const).filter((t) => t !== 'books' || canAccess(actor.role, 'books'));
  return (
    <View
      accessibilityRole="tablist"
      style={[
        { backgroundColor: c.surface, borderColor: c.rule, gap: 4, padding: 6 },
        rail
          ? { flex: 1, width: 88 + insets.left, borderRightWidth: 1, paddingTop: insets.top + 12, paddingLeft: insets.left + 6 }
          : { flexDirection: 'row', borderTopWidth: 1, paddingBottom: insets.bottom + 6 },
      ]}
    >
      {tabs.map((tab) => {
        const on = nav.place.tab === tab;
        const Icon = ICONS[tab];
        return (
          <Press key={tab} role="tab" selected={on} label={s.tabs[tab]} onPress={() => nav.tab(tab)} style={[{ minHeight: 56, borderRadius: 16, backgroundColor: on ? c.forestSoft : 'transparent' }, !rail && { flex: 1 }]}>
            <View style={{ alignItems: 'center', gap: 2, paddingVertical: 4 }}>
              <Icon size={22} color={c[on ? 'forest' : 'inkMuted']} />
              <T size={12} weight={on ? 'bold' : 'medium'} color={on ? 'forest' : 'inkMuted'}>{s.tabs[tab]}</T>
            </View>
          </Press>
        );
      })}
    </View>
  );
}

/** Recording is always in sight, wherever the doctor goes while it runs. */
function RecordingBar() {
  const { db, s, x, nav, actor } = useApp();
  const c = useColors();
  const rec = useRecorder();
  const id = useRecordingId();
  const { data: owner } = useData(async () => (id ? ((await listJournals(db)).find((j) => j.id === id) ?? null) : null), [db, id]);
  if (!rec) return null;
  const top = nav.place.pages.at(-1);
  if (nav.place.tab === 'patients' && owner && nav.place.patientId === owner.patientId && top?.kind === 'visit' && top.visitId === owner.visitId) return null;
  const open = owner && canAccess(actor.role, 'visits_clinical') ? () => nav.openPatient(owner.patientId, [{ kind: 'visit', visitId: owner.visitId }]) : undefined;
  return (
    <Animated.View entering={FadeInDown.duration(motion.enter)} style={[k.row, { backgroundColor: c.dangerSoft, paddingHorizontal: 12, paddingVertical: 6, gap: 8 }]}>
      <Press onPress={open} label={x.openRecording} style={{ flex: 1, minHeight: 48 }}>
        <View style={[k.row, { gap: 10, paddingHorizontal: 8 }]}>
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.danger }} />
          <T weight="medium" color="danger" digits>{fill(s.recording.running, { time: length(rec.ms) })}</T>
        </View>
      </Press>
      <Button title={s.recording.stop} kind="danger" onPress={() => SimiliaNative.stopRecording()} />
    </Animated.View>
  );
}

export function ToastView({ toast, onGone }: { toast: Toast; onGone: () => void }) {
  const { s, attempt } = useApp();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { rail } = useLayout();
  const keyboard = useKeyboard();
  const foot = useFoot();
  const covered = useCovered();
  const left = useSharedValue(1);
  const time = toast.undo || toast.kind === 'error' ? 5000 : 2500;
  useEffect(() => {
    left.value = 1;
    left.value = withTiming(0, { duration: time });
    const t = setTimeout(onGone, time);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast]);
  const bar = useAnimatedStyle(() => ({ width: `${left.value * 100}%` }));
  return (
    <Animated.View
      entering={FadeInDown.duration(motion.enter)}
      exiting={FadeOutDown.duration(motion.fade)}
      accessibilityLiveRegion="polite"
      style={[{ position: 'absolute', left: 16, right: 16, alignItems: 'center' }, covered ? { top: insets.top + 12 } : { bottom: Math.max(keyboard ? keyboard + 12 : insets.bottom + (rail ? 20 : 84), foot + 12) }]}
      pointerEvents="box-none"
    >
      <View style={{ backgroundColor: toast.kind === 'error' ? c.dangerSoft : c.ink, borderRadius: 12, overflow: 'hidden', maxWidth: 520, elevation: 6 }}>
        <View style={[k.row, { paddingLeft: 16, paddingRight: toast.undo ? 6 : 16, minHeight: 48, gap: 12 }]}>
          <T color={toast.kind === 'error' ? 'danger' : 'paper'} style={{ flexShrink: 1, paddingVertical: 10 }}>{toast.text}</T>
          {toast.undo ? (
            <Press label={s.common.undo} onPress={() => { onGone(); attempt(toast.undo!); }} style={{ minHeight: 48, borderRadius: 8 }}>
              <T weight="bold" color="paper" style={{ paddingHorizontal: 12, textDecorationLine: 'underline' }}>{s.common.undo}</T>
            </Press>
          ) : null}
        </View>
        {toast.undo ? <Animated.View style={[{ height: 3, backgroundColor: c.amber }, bar]} /> : null}
      </View>
    </Animated.View>
  );
}

/** First in the tree, so every open screen and sheet is asked before it. */
function ShellBack() {
  const { nav } = useApp();
  const { tab, pages, clinic, patientId } = nav.place;
  useBack(() => {
    const here = tab === 'patients' ? pages.length > 0 || !!patientId : tab === 'clinic' ? !!clinic : false;
    if (!here && tab === 'today') return false;
    if (here) nav.back();
    else nav.tab('today');
    return true;
  });
  return null;
}

/**
 * One tree for every width. Turning the device only moves things: no screen is taken down, so text, the
 * scroll position and a running recording stay.
 */
export function Shell() {
  const { nav } = useApp();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { rail } = useLayout();
  const { tab, pages } = nav.place;
  const covered = useCovered();
  const [seen, setSeen] = useState<ReadonlySet<Tab>>(new Set([tab]));
  useEffect(() => setSeen((v) => (v.has(tab) ? v : new Set([...v, tab]))), [tab]);
  // On a phone the case gets the whole height.
  const hideBar = !rail && tab === 'patients' && pages.length > 0;
  const pane = (t: Tab, page: React.ReactNode) =>
    tab === t || seen.has(t) ? <View key={t} style={{ flex: 1, display: tab === t ? 'flex' : 'none' }}>{page}</View> : null;

  return (
    // Under a sheet the page is out of reach for a screen reader too.
    <View style={{ flex: 1, backgroundColor: c.paper }} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
      <ShellBack />
      <View style={{ flex: 1, flexDirection: rail ? 'row' : 'column-reverse' }}>
        <View style={{ display: hideBar ? 'none' : 'flex' }}><TabBar rail={rail} /></View>
        <View style={{ flex: 1, paddingTop: insets.top, paddingRight: insets.right, paddingBottom: rail || hideBar ? insets.bottom : 0 }}>
          <RecordingBar />
          {pane('today', <Today />)}
          {pane('patients', <Patients />)}
          {pane('books', <Books />)}
          {pane('clinic', <Clinic />)}
        </View>
      </View>
    </View>
  );
}
