import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { fill, localDateTime, type Locale, type UiStrings } from '@similia/core';

const tag = (l: Locale) => (l === 'hi' ? 'hi-IN' : 'en-IN');

export function day(iso: string, locale: Locale): string {
  const d = new Date(iso);
  return d.toLocaleDateString(tag(locale), { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}
export const weekday = (d: Date, locale: Locale) => d.toLocaleDateString(tag(locale), { weekday: 'short', day: 'numeric', month: 'short' });
export const clock = (iso: string) => localDateTime(iso).time;

export function ago(iso: string, s: UiStrings): string {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(new Date(iso))) / 86_400_000);
  if (days > 1) return fill(s.common.daysAgo, { n: days });
  if (days === 1) return s.common.yesterday;
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  // Under two it would read "1 minutes ago".
  return minutes > 1 && minutes < 60 ? fill(s.common.minutesAgo, { n: minutes }) : `${s.common.today} ${clock(iso)}`;
}

/** 65000 as 1:05 */
export function length(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(Math.floor(sec / 60) % 60)}:${two(sec % 60)}` : `${Math.floor(sec / 60)}:${two(sec % 60)}`;
}

/** Null if the person cancelled. */
export function pick(mode: 'date' | 'time', value: Date, minimumDate?: Date): Promise<Date | null> {
  return new Promise((resolve) =>
    DateTimePickerAndroid.open({ mode, value, minimumDate, is24Hour: true, onValueChange: (_e, d) => resolve(d), onDismiss: () => resolve(null) }),
  );
}

/** Midday, so that the date stays the same in whatever zone it is read. */
export function inDays(n: number, from = new Date()): Date {
  return new Date(from.getFullYear(), from.getMonth(), from.getDate() + n, 12);
}
