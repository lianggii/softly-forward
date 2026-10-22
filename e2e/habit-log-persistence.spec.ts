import { expect, test, type Page } from '@playwright/test';

async function openRoutineGroupFor(page: Page, routineName: string) {
  const group = page.locator('.routine-group').filter({ hasText: routineName }).first();
  if (await group.getAttribute('open') === null) await group.locator('summary').click();
}

async function confirmFinishDay(page: Page) {
  await page.getByRole('button', { name: 'Review and finish day' }).click();
  await expect(page.getByRole('dialog', { name: 'Finish this day?' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm and finish day' }).click();
}

test('a fresh workspace starts empty and accepts user-created Life Areas', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Life Areas' }).click();
  await expect(page.getByRole('heading', { name: 'No Life Areas yet' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Life Area name' }).fill('My area');
  await page.getByRole('button', { name: 'Add area' }).click();
  await expect(page.getByRole('heading', { name: 'My area' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Life Areas' }).click();
  await expect(page.getByRole('heading', { name: 'My area' })).toBeVisible();
});

test('completed and skipped HabitLogs survive a browser reload', async ({ page }) => {
  await page.goto('/');

  const created = await page.evaluate(async () => {
    const { habitsRepository, habitLogsRepository } = await import('/src/data/repositories.ts');
    const completedHabit = await habitsRepository.create({ name: 'Reload completed' });
    const skippedHabit = await habitsRepository.create({ name: 'Reload skipped' });
    const completed = await habitLogsRepository.upsert({
      habitId: completedHabit.id,
      localDate: '2026-10-20',
      status: 'completed',
    });
    const skipped = await habitLogsRepository.upsert({
      habitId: skippedHabit.id,
      localDate: '2026-10-20',
      status: 'skipped',
      reason: 'Unexpected travel',
    });
    return { completedId: completed.id, skippedId: skipped.id };
  });

  await page.reload();
  const records = await page.evaluate(async (ids) => {
    const { habitLogsRepository } = await import('/src/data/repositories.ts');
    return Promise.all(ids.map((id) => habitLogsRepository.get(id)));
  }, [created.completedId, created.skippedId]);

  expect(records[0]?.status).toBe('completed');
  expect(records[1]?.status).toBe('skipped');
  expect(records[1]?.reason).toBe('Unexpected travel');
});

test('the routine tracker saves a skipped reason and restores it after reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Routines', exact: true }).click();
  await page.getByRole('textbox', { name: 'New routine' }).fill('Read a few pages');
  await page.getByRole('button', { name: 'Add routine' }).first().click();
  await page.getByLabel('Reminder time').fill('04:00');
  for (const day of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) {
    await page.getByRole('checkbox', { name: day }).check();
  }
  await page.getByRole('button', { name: 'Add routine' }).last().click();

  await page.getByRole('button', { name: 'Today' }).click();
  await openRoutineGroupFor(page, 'Read a few pages');
  const card = page.locator('.agenda-card').filter({ has: page.getByRole('heading', { name: 'Read a few pages' }) });
  await expect(card).toBeVisible();
  await expect(card.locator('time')).toHaveText('04:00');
  await card.getByRole('button', { name: 'Skipped' }).click();
  await expect(card.locator('.status-label')).toHaveText('skipped');

  await page.getByRole('button', { name: 'Finish day', exact: true }).click();
  await page.getByRole('textbox', { name: 'What stood out today?' }).fill('I made progress on other work.');
  const finishItem = page.locator('.finish-item').filter({ has: page.getByRole('heading', { name: 'Read a few pages' }) });
  await expect(finishItem.getByRole('button', { name: 'Didn’t happen' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('textbox', { name: 'Why didn’t it happen?' }).fill('A late workday');
  await confirmFinishDay(page);
  await expect(page.locator('.feedback.success')).toContainText('Day review saved');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Hari ini sudah selesai' })).toBeVisible();
  await expect(page.locator('.agenda-card')).toHaveCount(0);
  await page.getByRole('button', { name: 'Lihat jurnal hari ini' }).click();
  const restoredItem = page.locator('.finish-item').filter({ has: page.getByRole('heading', { name: 'Read a few pages' }) });
  await expect(restoredItem.getByRole('button', { name: 'Didn’t happen' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('textbox', { name: 'Why didn’t it happen?' })).toHaveValue('A late workday');
  await expect(page.getByRole('textbox', { name: 'What stood out today?' })).toHaveValue('I made progress on other work.');
});

test('Finish day marks a selected untracked routine skipped with its reason', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Routines', exact: true }).click();
  await page.getByRole('textbox', { name: 'New routine' }).fill('Practice session');
  await page.getByRole('button', { name: 'Add routine' }).first().click();
  for (const day of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) {
    await page.getByRole('checkbox', { name: day }).check();
  }
  await page.getByRole('button', { name: 'Add routine' }).last().click();

  await page.getByRole('button', { name: 'Today' }).click();
  await openRoutineGroupFor(page, 'Practice session');
  const agendaCard = page.locator('.agenda-card').filter({ has: page.getByRole('heading', { name: 'Practice session' }) });
  await expect(agendaCard.locator('.status-label')).toHaveText('not tracked');
  await page.getByRole('button', { name: 'Finish day', exact: true }).click();
  const finishItem = page.locator('.finish-item').filter({ has: page.getByRole('heading', { name: 'Practice session' }) });
  await finishItem.getByRole('button', { name: 'Didn’t happen' }).click();
  await finishItem.getByRole('textbox', { name: 'Why didn’t it happen?' }).fill('I needed an early night.');
  await confirmFinishDay(page);

  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hari ini sudah selesai' })).toBeVisible();
  await page.getByRole('button', { name: 'Lihat jurnal hari ini' }).click();
  const restoredItem = page.locator('.finish-item').filter({ has: page.getByRole('heading', { name: 'Practice session' }) });
  await expect(restoredItem.getByRole('button', { name: 'Didn’t happen' })).toHaveAttribute('aria-pressed', 'true');
  await expect(restoredItem.getByRole('textbox', { name: 'Why didn’t it happen?' })).toHaveValue('I needed an early night.');
});

test('a routine scheduled for a specific date appears only on that date', async ({ page }) => {
  await page.goto('/');
  const dates = await page.evaluate(() => {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const format = (date: Date) => `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return { today: format(today), yesterday: format(yesterday) };
  });
  await page.getByRole('button', { name: 'Routines', exact: true }).click();
  await page.getByRole('textbox', { name: 'New routine' }).fill('Activity A');
  await page.getByRole('button', { name: 'Add routine' }).first().click();
  await page.getByRole('radio', { name: 'Specific dates' }).check();
  await page.getByLabel('Routine date').fill(dates.today);
  await page.getByRole('button', { name: 'Add routine' }).last().click();

  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await openRoutineGroupFor(page, 'Activity A');
  await expect(page.getByRole('heading', { name: 'Activity A' })).toBeVisible();
  await page.getByLabel('Choose a day').fill(dates.yesterday);
  await expect(page.getByRole('heading', { name: 'No routines or tasks planned' })).toBeVisible();
});

test('projects, tasks, and time entries stay linked and visible after reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('textbox', { name: 'New project' }).fill('Garden refresh');
  await page.getByRole('button', { name: 'Add project' }).click();
  await page.getByRole('textbox', { name: 'New task for Garden refresh' }).fill('Prepare the planting plan');
  await page.getByRole('button', { name: 'Add task' }).click();

  const taskRow = page.locator('.task-row').filter({ hasText: 'Prepare the planting plan' });
  await taskRow.getByRole('combobox', { name: 'Status for Prepare the planting plan' }).selectOption('in_progress');
  await taskRow.locator('details.time-entry-details > summary').click();
  await taskRow.getByRole('spinbutton', { name: 'Minutes spent on Prepare the planting plan' }).fill('35');
  await taskRow.getByRole('button', { name: 'Save' }).click();
  await expect(taskRow.getByText('35 min tracked')).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  const restoredTask = page.locator('.task-row').filter({ hasText: 'Prepare the planting plan' });
  await expect(restoredTask.getByText('35 min tracked')).toBeVisible();
  await expect(restoredTask.getByRole('combobox', { name: 'Status for Prepare the planting plan' })).toHaveValue('in_progress');
  await page.getByRole('button', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { name: 'No routines or tasks planned' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Prepare the planting plan' })).toHaveCount(0);
});

test('a running task timer survives reload and saves its duration when stopped', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('textbox', { name: 'New project' }).fill('Timer workflow');
  await page.getByRole('button', { name: 'Add project' }).click();
  await page.getByRole('textbox', { name: 'New task for Timer workflow' }).fill('Review the desktop flow');
  await page.getByRole('button', { name: 'Add task' }).click();

  const taskRow = page.locator('.task-row').filter({ hasText: 'Review the desktop flow' });
  await taskRow.getByRole('button', { name: 'Start timer' }).click();
  await expect(page.locator('.running-timer')).toContainText('Review the desktop flow');
  await page.waitForTimeout(1200);
  await page.reload();
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();

  const restoredTask = page.locator('.task-row').filter({ hasText: 'Review the desktop flow' });
  await expect(page.locator('.running-timer')).toContainText('Review the desktop flow');
  await restoredTask.getByRole('button', { name: /Stop ·/ }).click();
  await expect(page.getByRole('status')).toContainText('Timer stopped. 1 min added');
  await expect(restoredTask.getByText('1 min tracked')).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await expect(page.locator('.running-timer')).toHaveCount(0);
  await expect(page.locator('.task-row').filter({ hasText: 'Review the desktop flow' }).getByText('1 min tracked')).toBeVisible();
});

test('scheduled project task status and reason remain in Today and Archive after reload', async ({ page }) => {
  await page.goto('/');
  const date = await page.evaluate(() => {
    const today = new Date();
    return `${String(today.getFullYear()).padStart(4, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  });
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('textbox', { name: 'New project' }).fill('Administration');
  await page.getByRole('button', { name: 'Add project' }).click();
  await page.getByRole('textbox', { name: 'New task for Administration' }).fill('Prepare the attendance sheet');
  await page.locator('.task-schedule-details > summary').click();
  await page.getByLabel('Task schedule').selectOption('once');
  await page.getByLabel('Task date').fill(date);
  await page.getByRole('button', { name: 'Add task' }).click();

  await page.getByRole('button', { name: 'Today' }).click();
  const card = page.locator('.agenda-card').filter({ has: page.getByRole('heading', { name: 'Prepare the attendance sheet' }) });
  await expect(card).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept('Waiting for source data'));
  await card.getByRole('button', { name: 'Skip occurrence' }).click();
  await expect(card.locator('.status-label')).toHaveText('skipped');

  await page.reload();
  await page.getByRole('button', { name: 'Today' }).click();
  const restored = page.locator('.agenda-card').filter({ has: page.getByRole('heading', { name: 'Prepare the attendance sheet' }) });
  await expect(restored.locator('.missed-reason')).toHaveText('Waiting for source data');
  await page.getByText('More', { exact: true }).click();
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByText('Prepare the attendance sheet')).toBeVisible();
  await expect(page.getByText(/Waiting for source data/)).toBeVisible();
});

test('calendar events stay separate from routines and survive reload', async ({ page }) => {
  await page.goto('/');
  const today = await page.evaluate(() => {
    const date = new Date();
    return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  });

  await page.getByRole('button', { name: 'Calendar', exact: true }).click();
  await page.getByRole('button', { name: '+ Add event' }).click();
  await page.getByRole('textbox', { name: 'What is happening?' }).fill('Coffee with a friend');
  await page.locator('.event-form').getByLabel('Starts on').fill(today);
  await page.getByText('Time, place, and notes').click();
  await page.getByLabel('Starts at').fill('16:00');
  await page.getByLabel('Ends at').fill('17:00');
  await page.getByLabel('Place').fill('Community center');
  await page.getByRole('button', { name: 'Save event' }).click();
  await expect(page.getByRole('status')).toContainText('Event saved');
  await expect(page.getByRole('heading', { name: 'Coffee with a friend' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Calendar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Coffee with a friend' })).toBeVisible();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page.getByText('Coffee with a friend')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No routines or tasks planned' })).toBeVisible();
});

test('independent habits log count and time, and the dark theme survives reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Habits', exact: true }).click();
  await page.getByRole('textbox', { name: 'New habit' }).fill('Drink water');
  await page.getByLabel('Tracking style').selectOption('both');
  await page.locator('form.create-row').filter({ has: page.getByRole('textbox', { name: 'New habit' }) }).getByRole('button', { name: 'Add habit' }).click();
  await expect(page.getByRole('status')).toContainText('Habit saved');

  const card = page.locator('.habit-card').filter({ has: page.getByRole('heading', { name: 'Drink water' }) });
  await card.getByRole('button', { name: '+1 count' }).click();
  await card.getByRole('spinbutton', { name: 'Minutes spent on Drink water' }).fill('15');
  await card.getByRole('button', { name: 'Add time' }).click();
  await expect(card.locator('.habit-tracking-values')).toContainText('1 count today');
  await expect(card.locator('.habit-tracking-values')).toContainText('15 min today');

  await page.reload();
  await page.getByRole('button', { name: 'Habits', exact: true }).click();
  const restoredCard = page.locator('.habit-card').filter({ has: page.getByRole('heading', { name: 'Drink water' }) });
  await expect(restoredCard.locator('.habit-tracking-values')).toContainText('1 count today');
  await expect(restoredCard.locator('.habit-tracking-values')).toContainText('15 min today');

  await page.getByRole('button', { name: 'Dark mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Light mode' })).toHaveAttribute('aria-pressed', 'true');
});

test('recurring project tasks appear on matching dates without becoming routines', async ({ page }) => {
  await page.goto('/');
  const dates = await page.evaluate(() => {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const format = (date: Date) => `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return { today: format(today), yesterday: format(yesterday) };
  });

  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('textbox', { name: 'New project' }).fill('Weekly admin work');
  await page.getByRole('button', { name: 'Add project' }).click();
  await page.getByRole('textbox', { name: 'New task for Weekly admin work' }).fill('Review the attendance sheet');
  await page.locator('.task-schedule-details > summary').click();
  await page.getByLabel('Task schedule').selectOption('daily');
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByRole('status')).toContainText('Task saved');

  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByLabel('Choose a day').fill(dates.today);
  await expect(page.getByRole('heading', { name: 'Review the attendance sheet' })).toBeVisible();
  await page.getByLabel('Choose a day').fill(dates.yesterday);
  await expect(page.getByRole('heading', { name: 'Review the attendance sheet' })).toBeVisible();
  await expect(page.locator('.agenda-card')).toHaveCount(1);
  await page.getByLabel('Choose a day').fill(dates.today);
  await expect(page.getByRole('heading', { name: 'Review the attendance sheet' })).toBeVisible();
});

test('Finish Day lets the user select completion and save a late reason', async ({ page }) => {
  const scheduledTime = await page.evaluate(() => {
    const now = new Date();
    if (now.getHours() === 0 && now.getMinutes() === 0) return null;
    const due = new Date(now.getTime() - 5 * 60_000);
    if (due.toDateString() !== now.toDateString()) due.setHours(0, 0, 0, 0);
    return `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`;
  });
  test.skip(scheduledTime === null, 'A past time within today is not available at exactly midnight.');

  await page.goto('/');
  await page.getByRole('button', { name: 'Routines', exact: true }).click();
  await page.getByRole('textbox', { name: 'New routine' }).fill('Late practice');
  await page.getByRole('button', { name: 'Add routine' }).first().click();
  await page.getByLabel('Reminder time').fill(scheduledTime!);
  for (const day of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) {
    await page.getByRole('checkbox', { name: day }).check();
  }
  await page.getByRole('button', { name: 'Add routine' }).last().click();

  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await openRoutineGroupFor(page, 'Late practice');
  const agendaCard = page.locator('.agenda-card').filter({ has: page.getByRole('heading', { name: 'Late practice' }) });
  await expect(agendaCard.locator('.overdue-label')).toContainText('Past its planned time');
  await page.getByRole('button', { name: 'Finish day', exact: true }).click();
  const finishItem = page.locator('.finish-item').filter({ has: page.getByRole('heading', { name: 'Late practice' }) });
  await finishItem.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(finishItem.getByRole('button', { name: 'Done', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await finishItem.getByRole('button', { name: 'Done late' }).click();
  await finishItem.getByRole('textbox', { name: 'Why was it late?' }).fill('A work call ran long.');
  await confirmFinishDay(page);
  await expect(page.locator('.finish-success-summary')).toContainText('1 late');

  await page.getByRole('button', { name: 'Back to Today' }).click();
  await expect(page.getByRole('heading', { name: 'Hari ini sudah selesai' })).toBeVisible();
  await page.getByRole('button', { name: 'Lihat jurnal hari ini' }).click();
  const archivedItem = page.locator('.finish-item').filter({ has: page.getByRole('heading', { name: 'Late practice' }) });
  await expect(archivedItem.getByRole('button', { name: 'Done late' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('textbox', { name: 'Why was it late?' })).toHaveValue('A work call ran long.');
});
