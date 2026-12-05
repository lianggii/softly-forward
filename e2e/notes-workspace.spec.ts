import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  const skipSetup = page.getByRole('button', { name: 'Skip setup' });
  if (await skipSetup.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false)) {
    await skipSetup.click();
  }
});

test('Notes page has its own actions, functional tag filters, and editable notes', async ({ page }) => {
  const seed = await page.evaluate(async () => {
    const { notebooksRepository, notesRepository } = await import('/src/data/repositories.ts');
    const library = await notebooksRepository.create({ name: 'Workspace test library' });
    const archive = await notebooksRepository.create({ name: 'Workspace test archive' });
    const first = await notesRepository.create({ notebookId: library.id, title: 'Alpha note', markdown: 'first body', tags: ['focus'], pinned: false });
    const second = await notesRepository.create({ notebookId: library.id, title: 'Beta note', markdown: 'second body', tags: ['focus', 'reference'], pinned: false });
    return { libraryId: library.id, archiveId: archive.id, firstId: first.id, secondId: second.id };
  });

  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Alpha note' })).toBeVisible();
  await expect(page.locator('.app-sidebar')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Pin note' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Attach date' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit tags' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Move note to notebook' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share note' })).toBeVisible();

  await page.getByRole('button', { name: 'Filter and sort notes' }).click();
  await page.getByRole('checkbox', { name: 'reference' }).check();
  await expect(page.getByRole('button', { name: /Beta note/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Alpha note/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Filter and sort notes' })).toHaveClass(/has-filter/);
  await page.getByRole('button', { name: 'CLEAR FILTER' }).click();
  await expect(page.getByRole('button', { name: /Alpha note/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Beta note/ })).toBeVisible();

  await page.getByRole('button', { name: 'Pin note' }).click();
  await expect(page.getByRole('button', { name: 'Unpin note' })).toBeVisible();
  await page.getByRole('button', { name: 'Attach date' }).click();
  await page.getByLabel('Attached date').fill('2026-10-28');
  await page.getByRole('button', { name: 'Edit tags' }).click();
  await page.getByPlaceholder('Add a tag…').fill('tested');
  await page.getByPlaceholder('Add a tag…').press('Enter');
  await page.getByRole('button', { name: 'Move note to notebook' }).click();
  await page.getByRole('combobox', { name: 'Move note to notebook' }).selectOption(seed.archiveId);

  const body = page.getByRole('textbox', { name: 'Note content' });
  await body.click();
  await body.press('Control+a');
  await body.pressSequentially('italic note text');
  await expect(body).toContainText('italic note text');
  await body.evaluate((editor) => {
    const target = editor.querySelector('p') ?? editor;
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await body.press('Control+i');
  await expect.poll(async () => page.evaluate(async (noteId) => {
    const { notesRepository } = await import('/src/data/repositories.ts');
    return notesRepository.get(noteId);
  }, seed.secondId)).toMatchObject({
    notebookId: seed.archiveId,
    localDate: '2026-10-28',
    pinned: true,
    tags: ['focus', 'reference', 'tested'],
    markdown: '_italic note text_',
  });

  await page.getByRole('button', { name: 'Create a note' }).click();
  await expect(page.getByRole('textbox', { name: 'Note title' })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const { notesRepository } = await import('/src/data/repositories.ts');
    return (await notesRepository.list()).length;
  })).toBe(3);
});

test('Notes selection and create button follow the active palette', async ({ page }) => {
  await page.evaluate(async () => {
    const { notebooksRepository, notesRepository } = await import('/src/data/repositories.ts');
    const notebook = await notebooksRepository.create({ name: 'Theme palette test' });
    await notesRepository.create({ notebookId: notebook.id, title: 'Palette sample', markdown: '', tags: [], pinned: false });
  });

  const taskTab = page.getByRole('button', { name: 'Plan', exact: true });
  const before = await taskTab.boundingBox();
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page.getByRole('button', { name: /Palette sample/ })).toBeVisible();
  await page.getByRole('button', { name: /Palette sample/ }).click();
  const after = await taskTab.boundingBox();
  expect(before).not.toBeNull();
  expect(after).not.toBeNull();
  expect(Math.abs(after!.x - before!.x)).toBeLessThan(2);
  expect(Math.abs(after!.width - before!.width)).toBeLessThan(2);
  await expect(page.locator('.note-format-tools')).toBeHidden();

  const palette = await page.evaluate(() => {
    const activeNote = document.querySelector('.note-list-item.active')!;
    const createButton = document.querySelector('.notes-create-button')!;
    const sample = document.createElement('span');
    document.body.append(sample);
    sample.style.backgroundColor = 'var(--accent)';
    const accent = getComputedStyle(sample).backgroundColor;
    sample.style.backgroundColor = 'var(--page-bg)';
    const foreground = getComputedStyle(sample).backgroundColor;
    sample.style.backgroundColor = 'var(--accent-soft)';
    const selectedBackground = getComputedStyle(sample).backgroundColor;
    sample.style.color = 'var(--accent-strong)';
    const selectedForeground = getComputedStyle(sample).color;
    const result = {
      accent,
      foreground,
      selectedBackground,
      selectedForeground,
      selectedNote: getComputedStyle(activeNote).backgroundColor,
      selectedNoteText: getComputedStyle(activeNote).color,
      createButton: getComputedStyle(createButton).backgroundColor,
      createButtonIcon: getComputedStyle(createButton).color,
    };
    sample.remove();
    return result;
  });
  expect(palette.selectedNote).toBe(palette.selectedBackground);
  expect(palette.createButton).toBe(palette.accent);
  expect(palette.selectedNoteText).toBe(palette.selectedForeground);
  expect(palette.createButtonIcon).toBe(palette.foreground);

  await taskTab.click();
  const taskPage = await taskTab.boundingBox();
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  const notesPage = await taskTab.boundingBox();
  expect(Math.abs(notesPage!.x - taskPage!.x)).toBeLessThan(2);
  expect(Math.abs(notesPage!.width - taskPage!.width)).toBeLessThan(2);
  await expect(page.locator('.global-tab-nav button')).toHaveCount(5);
  await page.getByRole('button', { name: 'Journal', exact: true }).click();
  await expect(page.locator('.global-tab-nav button')).toHaveCount(5);
});
