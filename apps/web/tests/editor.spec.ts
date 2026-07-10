import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../cli/dist/index.js', import.meta.url));
const screenshotRoot = '../../../output/playwright';

test('home, browser editing, persistence, and CLI live sync', async ({ page }) => {
  page.on('pageerror', (error) => console.error(`PAGE ERROR: ${error.message}`));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /何をつくりますか/ })).toBeVisible();
  const squarePreset = page.locator('.preset-card').filter({ hasText: '正方形' }).first();
  await expect(squarePreset).toBeVisible();
  await page.screenshot({ path: `${screenshotRoot}/layer-studio-home.png`, fullPage: true });

  await squarePreset.click();
  await expect(page).toHaveURL(/\/document\/[0-9a-f-]{36}$/i);
  await expect(page.getByRole('application', { name: /編集キャンバス/ })).toBeVisible();

  await page.getByRole('button', { name: /^テキスト$/ }).click();
  await page.getByRole('application', { name: /編集キャンバス/ }).click({ position: { x: 280, y: 220 } });
  await expect(page.getByText('保存済み')).toBeVisible();

  await page.getByRole('button', { name: /^長方形$/ }).click();
  await page.getByRole('application', { name: /編集キャンバス/ }).click({ position: { x: 120, y: 600 } });
  const rotation = page.getByLabel('回転');
  await rotation.fill('12');
  await rotation.press('Enter');
  await expect(page.getByText('保存済み')).toBeVisible();
  await page.getByRole('button', { name: /レイヤー/ }).click();
  await expect(page.getByRole('treeitem')).toHaveCount(2);

  const documentId = page.url().split('/').pop()!;
  await execFileAsync(process.execPath, [
    cliPath, '--json', 'layer', 'add', documentId, 'ellipse',
    '--name', 'CLI Circle', '--x', '140', '--y', '120', '--width', '220', '--height', '220',
  ]);
  await expect(page.locator('input[value="CLI Circle"]')).toBeVisible({ timeout: 500 });
  await expect(page.getByRole('treeitem')).toHaveCount(3);

  await page.screenshot({ path: `${screenshotRoot}/layer-studio-editor.png`, fullPage: true });
  await page.reload();
  await expect(page.getByRole('application', { name: /編集キャンバス/ })).toBeVisible();
  await page.getByRole('button', { name: /レイヤー/ }).click();
  await expect(page.locator('input[value="CLI Circle"]')).toBeVisible();
  await expect(page.getByRole('treeitem')).toHaveCount(3);
});

test('dark and reduced-transparency appearance settings', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '表示設定' }).click();
  await page.getByRole('button', { name: /暗い/ }).click();
  await page.getByText('透明度を下げる').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-reduce-transparency', 'true');
  await page.screenshot({ path: `${screenshotRoot}/layer-studio-home-dark.png`, fullPage: true });
});

test('adds, duplicates, reorders, and deletes pages', async ({ page }) => {
  await page.goto('/');
  await page.locator('.preset-card').filter({ hasText: '正方形' }).first().click();
  await expect(page.locator('.page-chip')).toHaveCount(1);
  await page.getByTitle('空白ページを追加').click();
  await expect(page.locator('.page-chip')).toHaveCount(2);
  await page.getByTitle('現在のページを複製').click();
  await expect(page.locator('.page-chip')).toHaveCount(3);
  await page.locator('.page-chip').nth(2).dragTo(page.locator('.page-chip').first());
  await expect(page.locator('.page-chip').first()).toHaveClass(/active/);
  await page.getByTitle('現在のページを削除').click();
  await expect(page.locator('.page-chip')).toHaveCount(2);
  await expect(page.getByRole('application', { name: /編集キャンバス/ })).toBeVisible();
});
