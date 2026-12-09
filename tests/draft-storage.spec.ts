import { expect, test } from '@playwright/test';

test('a stale tab cannot overwrite an uploaded file saved by another tab', async ({ context, page }) => {
  const second = await context.newPage();
  try {
    for (const tab of [page, second]) {
      await tab.goto('/');
      await expect(tab.locator('.bw-save')).toContainText('已保存到此浏览器');
    }
    const save = async (tab: typeof page, filename: string) => tab.evaluate(async name => {
      const path = '/src/lib/batchWorkflow.ts';
      const { emptyBatch, saveDraft } = await import(/* @vite-ignore */ path);
      const draft = emptyBatch();
      draft.assets = [{ id: name, name, file: new Blob(['order label'], { type: 'application/pdf' }) }];
      try { await saveDraft(draft); return ''; }
      catch (error) { return (error as Error).message; }
    }, filename);

    expect(await save(page, 'first.pdf')).toBe('');
    expect(await save(second, 'second.pdf')).toContain('另一个标签页已修改此批次');
    await second.reload();
    await expect(second.locator('.bw-save')).toContainText('已保存到此浏览器');
    const saved = await second.evaluate(async () => {
      const path = '/src/lib/batchWorkflow.ts';
      const { loadDraft } = await import(/* @vite-ignore */ path);
      const { name, file } = (await loadDraft()).assets[0];
      return { name, mimeType: file.type, content: await file.text() };
    });
    expect(saved).toEqual({ name: 'first.pdf', mimeType: 'application/pdf', content: 'order label' });
  } finally {
    await second.close();
  }
});
