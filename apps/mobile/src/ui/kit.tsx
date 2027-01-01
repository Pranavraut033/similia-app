import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type StyleProp, type TextInputProps, type TextStyle, type ViewStyle,
} from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, LinearTransition, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, X, type LucideIcon } from 'lucide-react-native';
import { useBack, useColors, useLayout } from '../shell/context';
import { fonts, motion, type Color } from '../theme/theme';
import { Avoid, Foot, useKeyboard } from './keyboard';
import { Layer } from './layer';

export type Kind = 'primary' | 'secondary' | 'danger' | 'plain';
export type Tone = 'neutral' | 'go' | 'wait' | 'stop';
const TONES: Record<Tone, [fill: Color, text: Color]> = {
  neutral: ['paperAlt', 'inkMuted'],
  go: ['forestSoft', 'forest'],
  wait: ['amberSoft', 'amber'],
  stop: ['dangerSoft', 'danger'],
};

interface TProps {
  children: ReactNode;
  size?: number;
  weight?: keyof typeof fonts;
  color?: Color;
  /** Digits of equal width, for times and money in a column. */
  digits?: boolean;
  center?: boolean;
  lines?: number;
  heading?: boolean;
  live?: boolean;
  selectable?: boolean;
  style?: StyleProp<TextStyle>;
}
export function T({ children, size = 15, weight = 'regular', color = 'ink', digits, center, lines, heading, live, selectable, style }: TProps) {
  const c = useColors();
  return (
    <Text
      numberOfLines={lines}
      selectable={selectable}
      accessibilityRole={heading ? 'header' : undefined}
      accessibilityLiveRegion={live ? 'polite' : undefined}
      style={[
        { fontFamily: fonts[weight], fontSize: size, lineHeight: Math.round(size * (size > 20 ? 1.25 : 1.4)), color: c[color] },
        digits && { fontVariant: ['tabular-nums'] },
        center && { textAlign: 'center' },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

interface PressProps {
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  selected?: boolean;
  label?: string;
  hint?: string;
  role?: 'button' | 'tab' | 'radio' | 'link' | 'switch';
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}
/** Everything that can be tapped: it gives way under the finger, and shows where the keyboard is. */
export function Press({ onPress, onLongPress, disabled, selected, label, hint, role = 'button', busy, style, children }: PressProps) {
  const c = useColors();
  const scale = useSharedValue(1);
  const [focused, setFocused] = useState(false);
  const moving = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const to = (v: number) => (scale.value = withTiming(v, { duration: motion.press }));
  return (
    <Animated.View style={[moving, style, { overflow: 'hidden' }, focused && { outlineWidth: 2, outlineStyle: 'solid', outlineColor: c.forest, outlineOffset: 2 }]}>
      <Pressable
        accessibilityRole={role}
        accessibilityLabel={label}
        accessibilityHint={hint}
        accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy, ...(role === 'switch' ? { checked: !!selected } : { selected }) }}
        disabled={disabled || busy || !onPress}
        onPress={onPress}
        onLongPress={onLongPress}
        onPressIn={() => to(0.97)}
        onPressOut={() => to(1)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        android_ripple={{ color: c.rule }}
        style={{ flexGrow: 1, alignSelf: 'stretch', justifyContent: 'center' }}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

interface ButtonProps {
  title: string;
  onPress: () => unknown;
  kind?: Kind;
  icon?: LucideIcon;
  disabled?: boolean;
  grow?: boolean;
  label?: string;
}
/** Shows that it is working, and cannot be pressed twice meanwhile. */
export function Button({ title, onPress, kind = 'primary', icon: Icon, disabled, grow, label }: ButtonProps) {
  const c = useColors();
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  const [fill, text, stroke]: [string, Color, string] = disabled
    ? [c.paperAlt, 'inkMuted', c.paperAlt]
    : kind === 'primary' ? [c.forest, 'onForest', c.forest]
    : kind === 'danger' ? [c.dangerSoft, 'danger', c.danger]
    : kind === 'plain' ? ['transparent', 'forest', 'transparent']
    : [c.surface, 'ink', c.rule];
  const press = () => {
    const work = onPress();
    if (!(work instanceof Promise)) return;
    setBusy(true);
    work.catch(() => {}).finally(() => live.current && setBusy(false));
  };
  return (
    <Press onPress={press} disabled={disabled} busy={busy} label={label ?? title} style={[{ minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: stroke, backgroundColor: fill }, grow && { flex: 1 }]}>
      <View style={[k.row, { justifyContent: 'center', gap: 8, paddingHorizontal: kind === 'plain' ? 10 : 16, paddingVertical: 10 }]}>
        {busy ? <ActivityIndicator size="small" color={c[text]} /> : Icon ? <Icon size={18} color={c[text]} /> : null}
        <T weight="medium" color={text} center style={{ flexShrink: 1 }}>{title}</T>
      </View>
    </Press>
  );
}

export function IconButton({ icon: Icon, label, onPress, color = 'ink', disabled }: { icon: LucideIcon; label: string; onPress: () => void; color?: Color; disabled?: boolean }) {
  const c = useColors();
  return (
    <Press onPress={onPress} label={label} disabled={disabled} style={{ width: 48, height: 48, borderRadius: 24 }}>
      <View style={{ alignItems: 'center' }}><Icon size={22} color={c[disabled ? 'rule' : color]} /></View>
    </Press>
  );
}

export function Chip({ title, on, onPress, role = 'button' }: { title: string; on?: boolean; onPress: () => void; role?: 'button' | 'radio' | 'tab' }) {
  const c = useColors();
  return (
    <Press onPress={onPress} selected={!!on} role={role} style={{ minHeight: 44, borderRadius: 22, borderWidth: 1, borderColor: on ? c.forest : c.rule, backgroundColor: on ? c.forest : c.surface }}>
      <T size={14} weight="medium" color={on ? 'onForest' : 'inkMuted'} style={{ paddingHorizontal: 16, paddingVertical: 8 }}>{title}</T>
    </Press>
  );
}

/** One of several. Tapping the chosen one again clears it, where that is allowed. */
export function Chips<V extends string>({ options, value, onChange, clearable, label }: { options: readonly (readonly [V, string])[]; value: V | null; onChange: (v: V | null) => void; clearable?: boolean; label?: string }) {
  return (
    <View accessibilityRole={clearable ? undefined : 'radiogroup'} accessibilityLabel={label} style={k.wrap}>
      {options.map(([v, title]) => (
        <Chip key={v} title={title} on={v === value} role={clearable ? 'button' : 'radio'} onPress={() => (v !== value ? onChange(v) : clearable && onChange(null))} />
      ))}
    </View>
  );
}

export function Pill({ text, tone = 'neutral' }: { text: string; tone?: Tone }) {
  const c = useColors();
  const [fill, color] = TONES[tone];
  return (
    <Animated.View key={text} entering={FadeInDown.duration(motion.fade)} style={{ backgroundColor: c[fill], borderRadius: 6, paddingHorizontal: 10, paddingVertical: 4, alignSelf: 'flex-start' }}>
      <T size={12} weight="medium" color={color}>{text}</T>
    </Animated.View>
  );
}

interface FieldProps extends Omit<TextInputProps, 'onChange' | 'style'> {
  name: string;
  error?: string;
  hideName?: boolean;
  inputRef?: React.Ref<React.ComponentRef<typeof TextInput>>;
  big?: boolean;
}
export function Field({ name, error, hideName, inputRef, big, ...input }: FieldProps) {
  const c = useColors();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 4 }}>
      {hideName ? null : <T size={13} weight="medium" color="inkMuted">{name}</T>}
      <TextInput
        ref={inputRef}
        accessibilityLabel={error ? `${name}. ${error}` : name}
        placeholderTextColor={c.inkMuted}
        selectionColor={c.forest}
        {...input}
        onFocus={(e) => { setFocused(true); input.onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); input.onBlur?.(e); }}
        style={{
          fontFamily: fonts.regular, fontSize: big ? 17 : 16, color: c.ink, backgroundColor: c.surface, borderRadius: big ? 14 : 10,
          // The border grows inwards, so nothing around the field moves.
          borderWidth: focused || error ? 2 : 1, padding: focused || error ? 11 : 12, borderColor: error ? c.danger : focused ? c.forest : c.rule,
          minHeight: 48, maxHeight: big && input.multiline ? 180 : undefined, textAlignVertical: input.multiline ? 'top' : 'center',
        }}
      />
      {error ? <T size={13} color="danger" live>{error}</T> : null}
    </View>
  );
}

export function Card({ children, tone, style }: { children: ReactNode; tone?: Exclude<Tone, 'neutral'>; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return <View style={[k.card, { backgroundColor: tone ? c[TONES[tone][0]] : c.surface, borderColor: tone ? c[TONES[tone][1]] : c.rule }, style]}>{children}</View>;
}

/** A line of a list that opens something. */
export function Row({ title, sub, pill, tone, onPress, selected, icon: Icon, right }: { title: string; sub?: string; pill?: string; tone?: Tone; onPress?: () => void; selected?: boolean; icon?: LucideIcon; right?: ReactNode }) {
  const c = useColors();
  const inside = (
    <View style={[k.row, { gap: 12, padding: 14 }]}>
      {Icon ? <Icon size={20} color={c.forest} /> : null}
      <View style={{ flex: 1, gap: 2 }}>
        <T size={16} weight="medium">{title}</T>
        {sub ? <T size={13} color="inkMuted">{sub}</T> : null}
      </View>
      {pill ? <Pill text={pill} tone={tone} /> : null}
      {right}
      {onPress && !right ? <ChevronRight size={18} color={c.inkMuted} /> : null}
    </View>
  );
  const look = { borderRadius: 10, borderWidth: 1, borderColor: selected ? c.forest : c.rule, backgroundColor: selected ? c.forestSoft : c.surface };
  return onPress ? <Press onPress={onPress} selected={selected} label={[title, sub, pill].filter(Boolean).join(', ')} style={look}>{inside}</Press> : <View style={look}>{inside}</View>;
}

export const Section = ({ children }: { children: ReactNode }) => <T size={14} weight="bold" color="forest" heading style={{ marginTop: 8 }}>{children}</T>;

export function Notice({ text, tone = 'wait', action, onAction }: { text: string; tone?: Exclude<Tone, 'neutral'>; action?: string; onAction?: () => unknown }) {
  return (
    <Card tone={tone}>
      <T size={14} color={TONES[tone][1]} live>{text}</T>
      {action && onAction ? <View style={{ alignItems: 'flex-start' }}><Button title={action} kind="secondary" onPress={onAction} /></View> : null}
    </Card>
  );
}

export function Empty({ title, body, action, onAction }: { title: string; body?: string; action?: string; onAction?: () => void }) {
  return (
    <View style={{ alignItems: 'center', gap: 10, paddingVertical: 48, paddingHorizontal: 16 }}>
      <T size={18} weight="bold" center>{title}</T>
      {body ? <T color="inkMuted" center>{body}</T> : null}
      {action && onAction ? <Button title={action} onPress={onAction} /> : null}
    </View>
  );
}

export function Waiting() {
  const c = useColors();
  const [late, setLate] = useState(false);
  // Most lists are there before anyone could read this.
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 300);
    return () => clearTimeout(t);
  }, []);
  return <View style={{ padding: 32 }}>{late ? <ActivityIndicator color={c.forest} /> : null}</View>;
}

export function Header({ title, sub, onBack, backLabel, right }: { title: string; sub?: string; onBack?: () => void; backLabel?: string; right?: ReactNode }) {
  return (
    <View style={[k.row, { gap: 8, paddingVertical: 8, paddingRight: 16, paddingLeft: onBack ? 4 : 20, minHeight: 64 }]}>
      {onBack ? <IconButton icon={ChevronLeft} label={backLabel ?? ''} onPress={onBack} /> : null}
      <View style={{ flex: 1 }}>
        <T size={22} weight="bold" lines={2} heading>{title}</T>
        {sub ? <T size={13} color="inkMuted" lines={2}>{sub}</T> : null}
      </View>
      {right}
    </View>
  );
}

/** A page: header, scrolling body, and what stays above the keyboard. Lines never get longer than they can be read. */
export function Page({ header, children, footer, scrollRef, onHeight, onEnd }: { header?: ReactNode; children: ReactNode; footer?: ReactNode; scrollRef?: React.Ref<React.ComponentRef<typeof ScrollView>>; onHeight?: (h: number) => void; onEnd?: () => void }) {
  return (
    <Avoid style={{ flex: 1 }}>
      {header}
      <ScrollView
        ref={scrollRef}
        onLayout={onHeight ? (e) => onHeight(e.nativeEvent.layout.height) : undefined}
        keyboardShouldPersistTaps="handled"
        onScroll={onEnd ? ({ nativeEvent: e }) => e.contentOffset.y + e.layoutMeasurement.height > e.contentSize.height - 400 && onEnd() : undefined}
        scrollEventThrottle={100}
        contentContainerStyle={k.body}
      >
        {children}
      </ScrollView>
      {footer ? <Foot style={k.footer}>{footer}</Foot> : null}
    </Avoid>
  );
}

/** From the bottom on a phone, in the middle on a wide screen. */
export function Sheet({ title, sub, onClose, closeLabel, children }: { title: string; sub?: string; onClose: () => void; closeLabel: string; children: ReactNode }) {
  const c = useColors();
  const { rail } = useLayout();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboard();
  // Not `entering`: that keeps the height the sheet had at first, so a list loaded meanwhile hangs out of it, where taps are lost.
  const shown = useSharedValue(0);
  useEffect(() => void (shown.value = withTiming(1, { duration: motion.enter })), [shown]);
  const rising = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: 25 * (1 - shown.value) }] }));
  useBack(() => {
    Keyboard.dismiss();
    onClose();
    return true;
  });
  return (
    <Layer>
      <Animated.View entering={FadeIn.duration(motion.fade)} style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(8,14,11,0.5)' }]}>
        <Pressable accessibilityLabel={closeLabel} accessibilityRole="button" onPress={onClose} style={{ flex: 1 }} />
      </Animated.View>
      <Avoid pointerEvents="box-none" style={{ flex: 1, justifyContent: rail ? 'center' : 'flex-end', alignItems: 'center', paddingTop: insets.top + 16 }}>
        <Animated.View
          accessibilityViewIsModal
          style={[
            rising,
            { backgroundColor: c.paper, width: '100%', maxWidth: 600, borderTopLeftRadius: 20, borderTopRightRadius: 20, flexShrink: 1 },
            rail ? { borderRadius: 20 } : { paddingBottom: keyboard ? 0 : insets.bottom },
          ]}
        >
          <View style={[k.row, { paddingLeft: 20, paddingRight: 6, paddingTop: 10, gap: 8 }]}>
            <View style={{ flex: 1 }}>
              <T size={19} weight="bold" heading>{title}</T>
              {sub ? <T size={13} color="inkMuted">{sub}</T> : null}
            </View>
            <IconButton icon={X} label={closeLabel} onPress={onClose} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ padding: 20, paddingTop: 10, gap: 12 }}>{children}</ScrollView>
        </Animated.View>
      </Avoid>
    </Layer>
  );
}

/** For what cannot be undone. Everything else offers Undo afterwards instead. */
export function Confirm({ title, body, yes, no, danger, onYes, onClose }: { title: string; body: string; yes: string; no: string; danger?: boolean; onYes: () => unknown; onClose: () => void }) {
  return (
    <Sheet title={title} onClose={onClose} closeLabel={no}>
      <T>{body}</T>
      <Button title={yes} kind={danger ? 'danger' : 'primary'} onPress={async () => { await onYes(); onClose(); }} />
      <Button title={no} kind="secondary" onPress={onClose} />
    </Sheet>
  );
}

/** A new line rises into place, and the ones around it make room. */
export function Rise({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <Animated.View entering={FadeInDown.duration(motion.enter)} exiting={FadeOut.duration(motion.fade)} layout={LinearTransition.duration(motion.move)} style={style}>{children}</Animated.View>;
}

export function Bar({ part }: { part: number }) {
  const c = useColors();
  return (
    <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(part * 100) }} style={{ height: 6, borderRadius: 3, backgroundColor: c.rule, overflow: 'hidden' }}>
      <View style={{ height: 6, width: `${Math.max(0, Math.min(1, part)) * 100}%`, backgroundColor: c.amber }} />
    </View>
  );
}

export const k = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  card: { borderWidth: 1, borderRadius: 10, padding: 14, gap: 8 },
  body: { padding: 20, paddingTop: 4, gap: 12, width: '100%', maxWidth: 760, alignSelf: 'center', paddingBottom: 32 },
  footer: { paddingHorizontal: 20, paddingVertical: 10, gap: 10, width: '100%', maxWidth: 760, alignSelf: 'center' },
});
