import { habitLogsRepository, habitsRepository, scheduleRulesRepository, taskOccurrencesRepository, tasksRepository } from '../data/repositories';
import { resolveScheduledHabits, resolveScheduledTasks } from '../data/schedule';
import { getAppNotificationPermission, reminderSettingsChangedEvent, showAppNotification } from './platform';

const enabledKey = 'softly-forward-reminders-enabled';
const bedtimeKey = 'softly-forward-bedtime';

function localDateToday(): string {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function scheduleAt(time: string): Date {
  const [hours, minutes] = time.split(':').map(Number);
  const target = new Date();
  target.setHours(hours ?? 0, minutes ?? 0, 0, 0);
  return target;
}

export function startReminderScheduler(onError: (error: unknown) => void): () => void {
  let timers: number[] = [];
  let busy = false;
  let disposed = false;

  const clearTimers = () => {
    timers.forEach((timer) => window.clearTimeout(timer));
    timers = [];
  };

  const refresh = async () => {
    if (busy || disposed) return;
    busy = true;
    clearTimers();
    try {
      if (window.localStorage.getItem(enabledKey) !== 'true' || await getAppNotificationPermission() !== 'granted') return;

      const localDate = localDateToday();
      const [habits, rules, logs, tasks, occurrences] = await Promise.all([
        habitsRepository.list(),
        scheduleRulesRepository.list(),
        habitLogsRepository.list(),
        tasksRepository.list(),
        taskOccurrencesRepository.list(),
      ]);
      const scheduledHabits = resolveScheduledHabits(rules, habits, localDate);
      const scheduledTasks = resolveScheduledTasks(tasks, occurrences, localDate);
      const items = [
        ...scheduledHabits.flatMap(({ habit, rule }) => rule.timeOfDay ? [{ id: `routine-${habit.id}`, time: rule.timeOfDay, label: habit.name }] : []),
        ...scheduledTasks.flatMap(({ task }) => task.timeOfDay && task.reminderEnabled !== false ? [{ id: `task-${task.id}`, time: task.timeOfDay, label: task.title }] : []),
      ];
      const logsByHabit = new Map(logs.filter((log) => log.localDate === localDate).map((log) => [log.habitId, log]));
      const occurrencesByTask = new Map(occurrences.filter((item) => item.localDate === localDate).map((item) => [item.taskId, item]));

      for (const item of items) {
        const routineStatus = logsByHabit.get(item.id.slice('routine-'.length))?.status;
        const taskStatus = occurrencesByTask.get(item.id.slice('task-'.length))?.status;
        const isDone = item.id.startsWith('routine-')
          ? routineStatus === 'completed' || routineStatus === 'skipped'
          : taskStatus === 'completed' || taskStatus === 'skipped';
        const key = `softly-forward-notified:${localDate}:${item.id}:${item.time}`;
        if (isDone || window.localStorage.getItem(key)) continue;
        const delay = scheduleAt(item.time).getTime() - Date.now();
        if (delay <= 0) continue;
        timers.push(window.setTimeout(() => {
          void showAppNotification('Softly Forward reminder', item.label, key)
            .then(() => window.localStorage.setItem(key, 'sent'))
            .catch(onError);
        }, delay));
      }

      const bedtime = window.localStorage.getItem(bedtimeKey) ?? '22:00';
      const key = `softly-forward-bedtime-notified:${localDate}`;
      const delay = scheduleAt(bedtime).getTime() - Date.now();
      if (delay > 0 && !window.localStorage.getItem(key)) {
        timers.push(window.setTimeout(() => {
          void showAppNotification('Softly Forward · Finish day', 'Take a moment to review your day.', key)
            .then(() => window.localStorage.setItem(key, 'sent'))
            .catch(onError);
        }, delay));
      }
    } catch (cause) {
      onError(cause);
    } finally {
      busy = false;
    }
  };

  void refresh();
  const interval = window.setInterval(() => void refresh(), 60_000);
  window.addEventListener(reminderSettingsChangedEvent, refresh);
  return () => {
    disposed = true;
    clearTimers();
    window.clearInterval(interval);
    window.removeEventListener(reminderSettingsChangedEvent, refresh);
  };
}
