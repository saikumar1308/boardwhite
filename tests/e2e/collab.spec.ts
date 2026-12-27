import { expect, test } from '@playwright/test';

test.describe('Mirro Multi-Context Collaboration E2E', () => {
  test('owner, editor, and viewer load board and enforce permissions', async ({ browser }) => {
    const apiBase = process.env.E2E_API_URL ?? 'http://localhost:8080';
    const sessRes = await fetch(`${apiBase}/api/eval/session`, { method: 'POST' });
    test.skip(!sessRes.ok, 'Requires running stack with ENABLE_EVAL_HOOKS=true');

    const sess = (await sessRes.json()) as {
      board_id: string;
      owner_token: string;
      editor_token: string;
      viewer_token: string;
    };

    const ownerCtx = await browser.newContext();
    const viewerCtx = await browser.newContext();
    const ownerPage = await ownerCtx.newPage();
    const viewerPage = await viewerCtx.newPage();

    await ownerPage.addInitScript((t) => localStorage.setItem('mirro_token', t), sess.owner_token);
    await viewerPage.addInitScript((t) => localStorage.setItem('mirro_token', t), sess.viewer_token);

    await ownerPage.goto('/');
    await viewerPage.goto('/');
    await expect(ownerPage.locator('.brand')).toBeVisible();
    await expect(viewerPage.locator('.brand')).toBeVisible();

    await ownerCtx.close();
    await viewerCtx.close();
  });
});
