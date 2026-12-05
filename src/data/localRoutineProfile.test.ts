import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, DATABASE_NAME, deleteDatabase } from './database';
import {
  habitLogsRepository,
  habitsRepository,
  routineBlocksRepository,
  scheduleRulesRepository,
} from './repositories';
import { applyLocalRoutineProfile, LocalRoutineProfileError, type LocalRoutineProfile } from './localRoutineProfile';

const profile: LocalRoutineProfile = {
  id: 'test-profile',
  blocks: [{ name: 'Morning', startTime: '04:00', endTime: '09:00', weekdays: [0, 1, 2, 3, 4, 5, 6] }],
  routines: [{ matches: ['persiapan pagi'], name: 'Morning preparation', block: 'Morning', priority: 'keep', durationMinutes: 10, minimumDurationMinutes: 5, splittable: false }],
};

beforeEach(async () => deleteDatabase(DATABASE_NAME));
afterEach(async () => { await closeDatabase(DATABASE_NAME); });

async function addRoutine(name = 'Persiapan pagi') {
  const habit = await habitsRepository.create({ name, kind: 'routine' });
  const rule = await scheduleRulesRepository.create({
    name,
    habitId: habit.id,
    enabled: true,
    applicability: { kind: 'weekdays', weekdays: [0, 1, 2, 3, 4, 5, 6] },
    timeOfDay: '04:00',
    durationMinutes: 10,
  });
  return { habit, rule };
}

describe('private local routine profile', () => {
  it('creates blocks and renames/configures routines atomically while preserving old logs', async () => {
    const { habit, rule } = await addRoutine();
    const log = await habitLogsRepository.upsert({ habitId: habit.id, localDate: '2026-10-25', status: 'completed' });

    const result = await applyLocalRoutineProfile(profile);

    expect(result).toMatchObject({ status: 'applied', blocksCreated: 1, routinesUpdated: 1 });
    expect(await routineBlocksRepository.list()).toMatchObject([{ name: 'Morning', startTime: '04:00', endTime: '09:00' }]);
    expect(await habitsRepository.get(habit.id)).toMatchObject({ name: 'Morning preparation' });
    expect(await scheduleRulesRepository.get(rule.id)).toMatchObject({
      name: 'Morning preparation',
      timeOfDay: '04:00',
      durationMinutes: 10,
      minimumDurationMinutes: 5,
      priority: 'keep',
      applicability: { kind: 'weekdays', weekdays: [0, 1, 2, 3, 4, 5, 6] },
    });
    expect(await habitLogsRepository.get(log.id)).toMatchObject({ status: 'completed', localDate: '2026-10-25' });
  });

  it('leaves all records untouched when a routine cannot be mapped', async () => {
    await addRoutine('A different saved name');

    await expect(applyLocalRoutineProfile(profile)).rejects.toBeInstanceOf(LocalRoutineProfileError);

    expect(await routineBlocksRepository.list()).toHaveLength(0);
    expect(await habitsRepository.list()).toMatchObject([{ name: 'A different saved name' }]);
    const savedRules = await scheduleRulesRepository.list();
    expect(savedRules).toHaveLength(1);
    expect(savedRules[0]?.name).toBe('A different saved name');
    expect(savedRules[0]?.blockId).toBeUndefined();
  });

  it('does not overwrite routine blocks a person has already set up', async () => {
    const { habit } = await addRoutine();
    await routineBlocksRepository.create({ name: 'My own block', startTime: '05:00', endTime: '08:00', weekdays: [1], enabled: true, position: 0 });

    await expect(applyLocalRoutineProfile(profile)).rejects.toBeInstanceOf(LocalRoutineProfileError);

    expect(await routineBlocksRepository.list()).toMatchObject([{ name: 'My own block' }]);
    expect(await habitsRepository.get(habit.id)).toMatchObject({ name: 'Persiapan pagi' });
  });

  it('maps same-named Saturday and weekday work routines by their saved weekdays', async () => {
    const weekdayRide = await habitsRepository.create({ name: 'GoRide / On-Bid (hari kerja & Minggu)', kind: 'routine' });
    const saturdayRide = await habitsRepository.create({ name: 'GoRide / On-Bid (Sabtu)', kind: 'routine' });
    const weekdays = [0, 1, 2, 3, 4];
    await scheduleRulesRepository.create({ name: weekdayRide.name, habitId: weekdayRide.id, enabled: true, applicability: { kind: 'weekdays', weekdays }, timeOfDay: '09:00' });
    await scheduleRulesRepository.create({ name: saturdayRide.name, habitId: saturdayRide.id, enabled: true, applicability: { kind: 'weekdays', weekdays: [6] }, timeOfDay: '14:00' });
    const rideSettings = profile.routines.find((routine) => routine.name === 'Morning preparation')!;
    const rideProfile: LocalRoutineProfile = {
      id: 'ride-profile',
      blocks: [{ name: 'Afternoon', startTime: '09:00', endTime: '18:00', weekdays: [0, 1, 2, 3, 4, 5, 6] }],
      routines: [
        { ...rideSettings, matches: ['goride on bid'], weekdays, name: 'GoRide / On-Bid', block: 'Afternoon', priority: 'protect', durationMinutes: 540, minimumDurationMinutes: 120 },
        { ...rideSettings, matches: ['goride on bid'], weekdays: [6], name: 'GoRide / On-Bid (Saturday)', block: 'Afternoon', priority: 'protect', durationMinutes: 240, minimumDurationMinutes: 60 },
      ],
    };

    const result = await applyLocalRoutineProfile(rideProfile);

    expect(result.routinesUpdated).toBe(2);
    expect(await habitsRepository.get(weekdayRide.id)).toMatchObject({ name: 'GoRide / On-Bid' });
    expect(await habitsRepository.get(saturdayRide.id)).toMatchObject({ name: 'GoRide / On-Bid (Saturday)' });
    const savedRules = await scheduleRulesRepository.list();
    expect(savedRules.find((rule) => rule.name === 'GoRide / On-Bid')).toMatchObject({ durationMinutes: 540, applicability: { kind: 'weekdays', weekdays } });
    expect(savedRules.find((rule) => rule.name === 'GoRide / On-Bid (Saturday)')).toMatchObject({ durationMinutes: 240, applicability: { kind: 'weekdays', weekdays: [6] } });
  });
});
