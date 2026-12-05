import { expect, test } from '@playwright/test';

async function enterWorkspace(page: import('@playwright/test').Page) {
  await page.goto('/');
  const skipSetup = page.getByRole('button', { name: 'Skip setup' });
  if (await skipSetup.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false)) await skipSetup.click();
}

async function openTaskPlan(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'All tasks', exact: true }).click();
}

test('Plan steps launch a resumable focus workspace with task context and ambient sound', async ({ page }) => {
  await enterWorkspace(page);
  const taskTitle = `Focus flow ${Date.now()}`;
  const taskId = await page.evaluate(async (title) => {
    const { tasksRepository } = await import('/src/data/repositories.ts');
    return (await tasksRepository.create({ title, status: 'todo' })).id;
  }, taskTitle);
  await openTaskPlan(page);

  const row = page.locator('.all-task-row').filter({ has: page.getByRole('heading', { name: taskTitle, exact: true }) });
  await expect(row).toBeVisible();
  await page.getByRole('button', { name: 'Add a small step' }).click();
  await page.getByRole('textbox', { name: `Add a small step to ${taskTitle}` }).fill('Open one note');
  await page.getByRole('button', { name: 'Add step' }).click();
  await expect.poll(() => page.evaluate(async (id) => {
    const { tasksRepository } = await import('/src/data/repositories.ts');
    return (await tasksRepository.get(id))?.subtasks?.map(({ title }) => title);
  }, taskId)).toEqual(['Open one note']);

  await row.click({ button: 'right' });
  await page.getByRole('menu', { name: `Actions for ${taskTitle}` }).getByRole('menuitem', { name: 'Focus now' }).click();
  const focus = page.getByRole('dialog', { name: taskTitle });
  await expect(focus.getByRole('heading', { name: taskTitle })).toBeVisible();
  await expect(focus.getByRole('checkbox', { name: 'Open one note' })).toBeVisible();

  await focus.getByRole('button', { name: /Timer/ }).click();
  await expect(focus.getByRole('spinbutton', { name: 'Timer seconds' })).toBeVisible();
  await focus.getByRole('button', { name: /Pomodoro/ }).click();
  await expect(focus.getByRole('button', { name: '25 / 5' })).toBeVisible();
  await expect(focus.getByRole('button', { name: '35 / 5' })).toBeVisible();
  await focus.getByRole('textbox', { name: 'Name this timer template' }).fill('Gentle 15');
  await focus.getByLabel('Focus minutes').fill('15');
  await focus.getByLabel('Break minutes').fill('3');
  await focus.getByRole('button', { name: 'Save template' }).click();
  await expect(focus.getByRole('button', { name: 'Gentle 15', exact: true })).toBeVisible();
  await focus.getByRole('button', { name: /Flowmodoro/ }).click();
  await expect(focus).toContainText('rest time is calculated as focus time ÷ 5');
  await focus.getByRole('button', { name: /Count up/ }).click();
  await expect(focus).toContainText('The timer counts up until you choose to pause or finish.');
  await focus.getByRole('button', { name: 'Rain', exact: true }).click();
  const ambienceRequest = page.waitForResponse('**/sounds/ambience/rain.ogg');
  await focus.getByRole('button', { name: 'Start focus' }).click();
  expect([200, 206]).toContain((await ambienceRequest).status());

  await expect(focus.getByText('Rain ambience')).toBeVisible();
  const taskCueRequest = page.waitForResponse('**/sounds/soft-bell.wav');
  await focus.getByRole('checkbox', { name: 'Open one note' }).check();
  expect([200, 206]).toContain((await taskCueRequest).status());
  await expect.poll(() => page.evaluate(async (id) => {
    const { tasksRepository } = await import('/src/data/repositories.ts');
    return (await tasksRepository.get(id))?.subtasks?.[0]?.completed;
  }, taskId)).toBe(true);

  await focus.getByRole('button', { name: 'Pause' }).click();
  await focus.getByRole('button', { name: 'Resume focus' }).click();
  await focus.getByRole('button', { name: 'Minimize focus session' }).click();
  await expect(page.getByRole('complementary', { name: 'Current focus session' })).toBeVisible();
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Current focus session' })).toBeVisible();
  await page.getByRole('button', { name: 'Open focus session' }).click();
  const restored = page.getByRole('dialog', { name: taskTitle });
  await restored.getByRole('button', { name: 'Finish for now' }).click();
  await expect(restored).toContainText('Session complete');
  await restored.getByRole('button', { name: 'Back to Plan' }).click();

  await page.getByRole('button', { name: 'Open settings' }).click();
  const sounds = page.locator('.settings-card').filter({ has: page.getByRole('heading', { name: 'Sounds' }) });
  await expect(sounds.getByRole('button', { name: /Soft bell/ })).toHaveAttribute('aria-pressed', 'true');
  await sounds.getByRole('button', { name: /Bright chime/ }).click();
  const cueRequest = page.waitForResponse('**/sounds/bright-chime.wav');
  await sounds.getByRole('button', { name: 'Preview' }).click();
  expect([200, 206]).toContain((await cueRequest).status());
  await sounds.getByRole('checkbox', { name: 'Task completed' }).uncheck();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('softly-forward-sound-settings') ?? '{}'))).toMatchObject({
    enabled: true, choice: 'bright-chime', cues: { task: false },
  });
});

test('a short custom countdown ends the focus session and returns task time', async ({ page }) => {
  await enterWorkspace(page);
  const taskTitle = `Countdown ${Date.now()}`;
  await page.evaluate(async (title) => {
    const { tasksRepository } = await import('/src/data/repositories.ts');
    await tasksRepository.create({ title, status: 'todo' });
  }, taskTitle);
  await openTaskPlan(page);
  const row = page.locator('.all-task-row').filter({ has: page.getByRole('heading', { name: taskTitle, exact: true }) });
  await row.locator('.all-task-options summary').click();
  await row.getByRole('button', { name: 'Focus now' }).click();
  const focus = page.getByRole('dialog', { name: taskTitle });
  await focus.getByRole('button', { name: /Timer/ }).click();
  await focus.getByRole('spinbutton', { name: 'Timer hours' }).fill('0');
  await focus.getByRole('spinbutton', { name: 'Timer minutes' }).fill('0');
  await focus.getByRole('spinbutton', { name: 'Timer seconds' }).fill('1');
  const timerCueRequest = page.waitForResponse('**/sounds/soft-bell.wav');
  await focus.getByRole('button', { name: 'Start focus' }).click();
  await expect(focus.getByText('Session complete')).toBeVisible({ timeout: 5000 });
  expect([200, 206]).toContain((await timerCueRequest).status());
  await expect(focus.getByRole('button', { name: 'Back to Plan' })).toBeVisible();
});

test('Flowmodoro keeps counting up until a break is requested', async ({ page }) => {
  await enterWorkspace(page);
  const taskTitle = `Flowmodoro ${Date.now()}`;
  await page.evaluate(async (title) => {
    const { tasksRepository } = await import('/src/data/repositories.ts');
    await tasksRepository.create({ title, status: 'todo' });
  }, taskTitle);
  await openTaskPlan(page);
  const row = page.locator('.all-task-row').filter({ has: page.getByRole('heading', { name: taskTitle, exact: true }) });
  await row.locator('.all-task-options summary').click();
  await row.getByRole('button', { name: 'Focus now' }).click();
  const focus = page.getByRole('dialog', { name: taskTitle });
  await focus.getByRole('button', { name: /Flowmodoro/ }).click();
  await focus.getByRole('button', { name: 'Start focus' }).click();

  await expect(focus.getByText('Focus', { exact: true })).toBeVisible();
  await expect(focus.locator('.focus-clock-value')).not.toHaveText('00:00', { timeout: 4_000 });
  await expect(focus.getByText('Session complete')).toHaveCount(0);
  await focus.getByRole('button', { name: 'Take break' }).click();
  await expect(focus.getByText('Rest', { exact: true })).toBeVisible();
  await expect(focus).toContainText('Suggested rest');
  await focus.getByRole('button', { name: 'Finish for now' }).click();
  await expect(focus.getByText('Session complete')).toBeVisible();
});
