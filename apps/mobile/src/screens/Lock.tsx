import React, { useEffect, useRef, useState } from 'react';
import { AppState, Keyboard, ScrollView, TextInput, View } from 'react-native';
import type * as SQLite from 'expo-sqlite';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Delete, Fingerprint } from 'lucide-react-native';
import { fill, isValidPin, pinNeedsRehash, type StaffMember, type UiStrings } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { useColors, useData, useLayout } from '../shell/context';
import { getSignedIn, listSignIn, signIn, signInWait, storePinHash } from '../db/repository';
import { authenticateBiometric, biometricOwner, canUseBiometric, hashPin, verifyPin } from '../security/auth';
import { getPairedHub } from '../sync/client';
import type { Extra } from '../text';
import { Button, Chip, Notice, Press, T, k } from '../ui/kit';
import { length } from '../ui/when';
import { useRecorder } from '../voice/session';

interface Props {
  db: SQLite.SQLiteDatabase;
  deviceId: string;
  clinicName: string;
  s: UiStrings;
  x: Extra;
  lastStaffId: string | null;
  onUnlocked: (staff: StaffMember) => void;
}

function Dot({ on, wrong }: { on: boolean; wrong: boolean }) {
  const c = useColors();
  const size = useSharedValue(on ? 1 : 0);
  useEffect(() => void (size.value = withTiming(on ? 1 : 0, { duration: 120 })), [on, size]);
  const fillStyle = useAnimatedStyle(() => ({ transform: [{ scale: size.value }] }));
  return (
    <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: c.rule }}>
      <Animated.View style={[{ width: 14, height: 14, borderRadius: 7, backgroundColor: wrong ? c.danger : c.forest }, fillStyle]} />
    </View>
  );
}

function RecordingOn({ s }: { s: UiStrings }) {
  const rec = useRecorder();
  if (!rec) return null;
  return <Notice tone="stop" text={`${s.login.recordingOn} · ${length(rec.ms)}`} action={s.login.stopRecording} onAction={() => SimiliaNative.stopRecording()} />;
}

export function Lock({ db, deviceId, clinicName, s, x, lastStaffId, onUnlocked }: Props) {
  const c = useColors();
  const { height } = useLayout();
  const still = useReducedMotion();
  const { data: people = [] } = useData(() => listSignIn(db), [db]);
  const [chosen, setChosen] = useState<string | null>(lastStaffId);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState('');
  const [wait, setWait] = useState(0);
  const [checking, setChecking] = useState(false);
  const [owner, setOwner] = useState<string | null>(null);
  // Enter on a real keyboard arrives twice; one wrong PIN must not count as two.
  const busy = useRef(false);
  const shake = useSharedValue(0);
  const shaking = useAnimatedStyle(() => ({ transform: [{ translateX: shake.value }] }));
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);

  const able = people.filter((p) => p.can_sign_in);
  const who = people.find((p) => p.id === chosen) ?? (able.length === 1 ? able[0] : undefined);

  useEffect(() => {
    (async () => setOwner((await canUseBiometric()) ? await biometricOwner() : null))().catch(() => {});
  }, []);
  // Android puts the keyboard of the page before back when the screen comes on, over the keys below. Only
  // then: later it can come up by the keys of a connected keyboard, which need the focus that hiding takes.
  useEffect(() => {
    let since = Date.now();
    let again: ReturnType<typeof setTimeout>;
    const hide = () => {
      if (Date.now() - since > 3000) return;
      Keyboard.dismiss();
      clearTimeout(again);
      again = setTimeout(() => input.current?.focus(), 150);
    };
    if (Keyboard.isVisible()) hide();
    const shown = Keyboard.addListener('keyboardDidShow', hide);
    const woke = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      since = Date.now();
      if (Keyboard.isVisible()) hide();
      else input.current?.focus();
    });
    return () => {
      clearTimeout(again);
      shown.remove();
      woke.remove();
    };
  }, []);
  useEffect(() => {
    setPin('');
    setMessage('');
    if (who) signInWait(db, who.id).then(setWait).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who?.id]);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const type = (next: string) => {
    if (checking || wait) return;
    setMessage('');
    setPin(next.replace(/\D/g, '').slice(0, 8));
  };

  const unlock = async () => {
    if (!who || !isValidPin(pin) || busy.current) return;
    busy.current = true;
    setChecking(true);
    try {
      const result = await signIn(db, who.id, (hash) => verifyPin(pin, hash));
      if (result.ok) {
        // Only where this device may change staff: elsewhere the computer would refuse the new row.
        const hub = await getPairedHub();
        if (pinNeedsRehash(result.oldHash) && (!hub || hub.role === 'admin_doctor')) await storePinHash(db, deviceId, who.id, result.oldHash, await hashPin(pin)).catch(() => {});
        onUnlocked(result.staff);
        return;
      }
      setPin('');
      setWait(result.seconds);
      setMessage(result.reason === 'not_here' ? s.login.notOnThisDevice : result.reason === 'wrong' ? s.security.wrongPin : '');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      if (!still) shake.value = withSequence(...[4, -4, 4, -4, 0].map((x) => withTiming(x, { duration: 50 })));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : s.common.error);
    } finally {
      busy.current = false;
      setChecking(false);
    }
  };

  const finger = async () => {
    if (!owner || !(await authenticateBiometric(s.common.unlock))) return;
    const staff = await getSignedIn(db, owner);
    if (staff) onUnlocked(staff);
    else setMessage(s.login.notOnThisDevice);
  };

  const keyHeight = height < 480 ? 48 : 60;
  const key = (label: string, inside: React.ReactNode, onPress?: () => void) => (
    <Press key={label} label={label} onPress={onPress} disabled={!onPress || wait > 0} style={{ width: 88, height: keyHeight, borderRadius: 30, borderWidth: onPress ? 1 : 0, borderColor: c.rule, backgroundColor: onPress ? c.surface : 'transparent' }}>
      <View style={{ alignItems: 'center' }}>{inside}</View>
    </Press>
  );
  const digit = (d: string) => key(d, <T size={22} weight="medium" digits>{d}</T>, () => type(pin + d));

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, padding: 20, gap: 18, alignItems: 'center', justifyContent: 'center' }}>
      <RecordingOn s={s} />
      <T size={24} weight="bold" center heading>{clinicName}</T>
      <T color="inkMuted" center>{s.login.whoPhone}</T>
      <View style={[k.wrap, { justifyContent: 'center' }]}>
        {people.map((p) => <Chip key={p.id} title={p.name} role="radio" on={p.id === who?.id} onPress={() => setChosen(p.id)} />)}
      </View>
      {who && !who.can_sign_in ? (
        <T color="danger" center live>{s.login.notOnThisDevice}</T>
      ) : who ? (
        <>
          <Animated.View accessible accessibilityLabel={`${s.security.enterPin}, ${pin.length}`} style={[k.row, { gap: 14, height: 20 }, shaking]}>
            {Array.from({ length: Math.max(4, pin.length) }, (_, i) => <Dot key={i} on={i < pin.length} wrong={!!message} />)}
          </Animated.View>
          <T size={14} color="danger" center live>{wait > 0 ? fill(s.login.wait, { seconds: wait }) : message || ' '}</T>
          {/* Takes the keys of a connected keyboard. The buttons below write into the same number. */}
          <TextInput ref={input} value={pin} onChangeText={type} onSubmitEditing={unlock} autoFocus showSoftInputOnFocus={false} caretHidden secureTextEntry submitBehavior="submit"
            importantForAccessibility="no" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} />
          <View style={{ gap: 12 }}>
            {[['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']].map((r) => <View key={r[0]} style={[k.row, { gap: 14 }]}>{r.map(digit)}</View>)}
            <View style={[k.row, { gap: 14 }]}>
              {owner ? key(x.unlockWithFinger, <Fingerprint size={24} color={c.forest} />, finger) : <View style={{ width: 88 }} />}
              {digit('0')}
              {key(s.common.delete, <Delete size={22} color={c.inkMuted} />, () => type(pin.slice(0, -1)))}
            </View>
          </View>
          <View style={{ width: 292 }}><Button title={s.common.unlock} disabled={!isValidPin(pin) || wait > 0} onPress={unlock} /></View>
        </>
      ) : null}
    </ScrollView>
  );
}
