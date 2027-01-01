import * as Notifications from 'expo-notifications';
import type * as SQLite from 'expo-sqlite';
import { fill, localDateTime, type UiStrings } from '@similia/core';
import { listFollowupDays } from '../db/repository';

/** One a day at eight, with a number and no names: a locked phone shows it to anyone. */
export async function planFollowupNotices(db: SQLite.SQLiteDatabase, s: UiStrings): Promise<void> {
  await Notifications.cancelAllScheduledNotificationsAsync();
  if (!(await Notifications.getPermissionsAsync()).granted) return;
  const days = new Map<string, number>();
  for (const { due_at } of await listFollowupDays(db, new Date().toISOString())) {
    const { date } = localDateTime(due_at);
    days.set(date, (days.get(date) ?? 0) + 1);
  }
  await Notifications.setNotificationChannelAsync('followups', { name: s.followUp.title, importance: Notifications.AndroidImportance.DEFAULT });
  // Android keeps a limited number of alarms per app; later days are planned as the earlier ones pass.
  for (const [date, n] of [...days].sort().slice(0, 30)) {
    const at = new Date(`${date}T08:00:00`);
    if (at.getTime() <= Date.now()) continue;
    await Notifications.scheduleNotificationAsync({
      content: { title: s.appName, body: fill(s.followUp.notification, { n }) },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId: 'followups' },
    });
  }
}
