import { z } from 'zod';

const identifierSchema = z.string().trim().min(1).max(160);
const timestampSchema = z.string().datetime({ offset: true });

function isLocalCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1]!;
}

export const localDateSchema = z.string().refine(isLocalCalendarDate, {
  message: 'Expected a valid local calendar date in YYYY-MM-DD format',
});

const entityMetadata = {
  id: identifierSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
};

export const lifeAreaSchema = z.object({
  ...entityMetadata,
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).optional(),
}).strict();

const scheduleRuleBase = z.object({
  ...entityMetadata,
  name: z.string().trim().min(1).max(160),
  // Optional for rules created before a habit link was introduced.
  habitId: identifierSchema.optional(),
  timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  durationMinutes: z.number().int().min(0).max(24 * 60).optional(),
  enabled: z.boolean(),
});

const weekdayApplicabilitySchema = z.object({
  kind: z.literal('weekdays'),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1),
}).strict();

const rotationApplicabilitySchema = z.object({
  kind: z.literal('rotation'),
  startsOn: localDateSchema,
  cycleLengthDays: z.number().int().min(1).max(366),
  activeDayOffsets: z.array(z.number().int().min(0)),
}).strict();

const datesApplicabilitySchema = z.object({
  kind: z.literal('dates'),
  dates: z.array(localDateSchema).min(1),
}).strict().superRefine(({ dates }, context) => {
  if (new Set(dates).size !== dates.length) {
    context.addIssue({ code: 'custom', path: ['dates'], message: 'Dates must not contain duplicates' });
  }
});

export const scheduleRuleSchema = scheduleRuleBase.extend({
  applicability: z.discriminatedUnion('kind', [weekdayApplicabilitySchema, rotationApplicabilitySchema, datesApplicabilitySchema]),
}).strict().superRefine(({ applicability }, context) => {
  if (applicability.kind === 'weekdays' && new Set(applicability.weekdays).size !== applicability.weekdays.length) {
    context.addIssue({ code: 'custom', path: ['applicability', 'weekdays'], message: 'Weekdays must not contain duplicates' });
  }
  if (applicability.kind === 'rotation') {
    if (applicability.activeDayOffsets.some((offset) => offset >= applicability.cycleLengthDays)) {
      context.addIssue({ code: 'custom', path: ['applicability', 'activeDayOffsets'], message: 'Offsets must be inside the rotation cycle' });
    }
    if (new Set(applicability.activeDayOffsets).size !== applicability.activeDayOffsets.length) {
      context.addIssue({ code: 'custom', path: ['applicability', 'activeDayOffsets'], message: 'Offsets must not contain duplicates' });
    }
  }
});

export const habitSchema = z.object({
  ...entityMetadata,
  name: z.string().trim().min(1).max(160),
  description: z.string().max(2000).optional(),
  // Routines have schedules; independent habits can be tracked without one.
  kind: z.enum(['routine', 'habit']).optional(),
  lifeAreaId: identifierSchema.optional(),
  trackingMode: z.enum(['count', 'time', 'both']).optional(),
}).strict();

export const habitLogStatusSchema = z.enum(['pending', 'completed', 'skipped']);

export const habitLogSchema = z.object({
  ...entityMetadata,
  habitId: identifierSchema,
  localDate: localDateSchema,
  status: habitLogStatusSchema,
  reason: z.string().trim().max(2000).optional(),
  completedAt: timestampSchema.optional(),
  count: z.number().int().min(0).max(1000000).optional(),
  durationMinutes: z.number().int().min(0).max(24 * 60).optional(),
}).strict();

const taskWeekdayRecurrenceSchema = z.object({
  kind: z.literal('weekdays'),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1),
}).strict().superRefine(({ weekdays }, context) => {
  if (new Set(weekdays).size !== weekdays.length) {
    context.addIssue({ code: 'custom', path: ['weekdays'], message: 'Weekdays must not contain duplicates' });
  }
});

export const taskScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), date: localDateSchema }).strict(),
  taskWeekdayRecurrenceSchema,
]);

export const projectSchema = z.object({
  ...entityMetadata,
  name: z.string().trim().min(1).max(160),
  description: z.string().max(4000).optional(),
  goal: z.string().max(1000).optional(),
  status: z.enum(['active', 'completed', 'archived']),
  lifeAreaId: identifierSchema.optional(),
}).strict();

export const taskSchema = z.object({
  ...entityMetadata,
  projectId: identifierSchema,
  title: z.string().trim().min(1).max(240),
  description: z.string().max(4000).optional(),
  status: z.enum(['todo', 'in_progress', 'done', 'cancelled']),
  schedule: taskScheduleSchema.optional(),
  timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  durationMinutes: z.number().int().positive().max(24 * 60).optional(),
  reminderEnabled: z.boolean().optional(),
}).strict();

export const taskOccurrenceSchema = z.object({
  ...entityMetadata,
  taskId: identifierSchema,
  localDate: localDateSchema,
  status: z.enum(['completed', 'skipped']),
  reason: z.string().trim().max(2000).optional(),
  completedAt: timestampSchema.optional(),
}).strict();

export const timeEntrySchema = z.object({
  ...entityMetadata,
  taskId: identifierSchema,
  localDate: localDateSchema,
  durationMinutes: z.number().int().positive().max(24 * 60),
  startedAt: timestampSchema.optional(),
  endedAt: timestampSchema.optional(),
  note: z.string().max(2000).optional(),
}).strict();

export const activeTimerSchema = z.object({
  ...entityMetadata,
  id: z.literal('active'),
  taskId: identifierSchema,
  startedAt: timestampSchema,
  heartbeatAt: timestampSchema,
}).strict();

export const missedActivitySchema = z.object({
  habitId: identifierSchema.optional(),
  taskId: identifierSchema.optional(),
  activity: z.string().trim().min(1).max(240),
  reason: z.string().trim().min(1).max(2000),
}).strict().superRefine(({ habitId, taskId }, context) => {
  if (habitId && taskId) context.addIssue({ code: 'custom', path: ['taskId'], message: 'A missed activity can link to a routine or a task, not both' });
});

export const lateActivitySchema = z.object({
  habitId: identifierSchema.optional(),
  taskId: identifierSchema.optional(),
  activity: z.string().trim().min(1).max(240),
  reason: z.string().trim().min(1).max(2000),
}).strict().superRefine(({ habitId, taskId }, context) => {
  if (Boolean(habitId) === Boolean(taskId)) context.addIssue({ code: 'custom', path: ['habitId'], message: 'A late activity must link to exactly one routine or task' });
});

export const dayReviewSchema = z.object({
  ...entityMetadata,
  localDate: localDateSchema,
  reflection: z.string().max(8000),
  missedActivities: z.array(missedActivitySchema),
  lateActivities: z.array(lateActivitySchema).default([]),
  completedHabitIds: z.array(identifierSchema).default([]),
  completedTaskIds: z.array(identifierSchema).default([]),
  mood: z.enum(['great', 'good', 'okay', 'low', 'rough']).optional(),
  finishReason: z.enum(['all_complete', 'bedtime', 'manual']).optional(),
}).strict();

export const calendarEventSchema = z.object({
  ...entityMetadata,
  title: z.string().trim().min(1).max(200),
  localDate: localDateSchema,
  endLocalDate: localDateSchema.optional(),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  location: z.string().trim().max(300).optional(),
  notes: z.string().max(4000).optional(),
}).strict().superRefine((event, context) => {
  const endDate = event.endLocalDate ?? event.localDate;
  if (endDate < event.localDate) {
    context.addIssue({ code: 'custom', path: ['endLocalDate'], message: 'End date must be on or after the start date' });
  }
  if (event.endTime && !event.startTime) {
    context.addIssue({ code: 'custom', path: ['endTime'], message: 'An end time needs a start time' });
  }
  if (event.startTime && event.endTime && endDate === event.localDate && event.endTime <= event.startTime) {
    context.addIssue({ code: 'custom', path: ['endTime'], message: 'End time must be after start time' });
  }
});

export type LifeArea = z.infer<typeof lifeAreaSchema>;
export type ScheduleRule = z.infer<typeof scheduleRuleSchema>;
export type Habit = z.infer<typeof habitSchema>;
export type HabitLog = z.infer<typeof habitLogSchema>;
export type HabitLogStatus = z.infer<typeof habitLogStatusSchema>;
export type Project = z.infer<typeof projectSchema>;
export type Task = z.infer<typeof taskSchema>;
export type TaskSchedule = z.infer<typeof taskScheduleSchema>;
export type TaskOccurrence = z.infer<typeof taskOccurrenceSchema>;
export type TimeEntry = z.infer<typeof timeEntrySchema>;
export type ActiveTimer = z.infer<typeof activeTimerSchema>;
export type DayReview = z.infer<typeof dayReviewSchema>;
export type CalendarEvent = z.infer<typeof calendarEventSchema>;

export const entitySchemas = {
  lifeAreas: lifeAreaSchema,
  scheduleRules: scheduleRuleSchema,
  habits: habitSchema,
  habitLogs: habitLogSchema,
  projects: projectSchema,
  tasks: taskSchema,
  taskOccurrences: taskOccurrenceSchema,
  timeEntries: timeEntrySchema,
  activeTimers: activeTimerSchema,
  dayReviews: dayReviewSchema,
  calendarEvents: calendarEventSchema,
} as const;

export type EntityByStore = {
  lifeAreas: LifeArea;
  scheduleRules: ScheduleRule;
  habits: Habit;
  habitLogs: HabitLog;
  projects: Project;
  tasks: Task;
  taskOccurrences: TaskOccurrence;
  timeEntries: TimeEntry;
  activeTimers: ActiveTimer;
  dayReviews: DayReview;
  calendarEvents: CalendarEvent;
};

export type StoreName = keyof EntityByStore;
