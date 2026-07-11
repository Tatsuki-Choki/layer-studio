import { expect, test, type Route } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../cli/dist/index.js', import.meta.url));
const screenshotRoot = '../../../output/playwright';
const primaryClickModifier: 'Meta' | 'Control' = process.platform === 'darwin' ? 'Meta' : 'Control';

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

test('archives designs outside the home list and restores them', async ({ page }) => {
  await page.goto('/');
  await page.locator('.preset-card').filter({ hasText: '正方形' }).first().click();
  await expect(page).toHaveURL(/\/document\/[0-9a-f-]{36}$/i);
  const documentId = page.url().split('/').pop()!;
  await page.getByRole('button', { name: 'ホーム' }).click();
  const targetCard = page.locator('.recent-card').filter({ has: page.locator(`img[src*="${documentId}"]`) });
  await expect(targetCard).toBeVisible();

  await targetCard.getByRole('button', { name: '正方形デザインをアーカイブ' }).click();
  await expect(targetCard).toHaveCount(0);
  await page.getByRole('button', { name: 'アーカイブ', exact: true }).click();
  const archivedCard = page.locator('.recent-card').filter({ has: page.locator(`img[src*="${documentId}"]`) });
  await expect(archivedCard).toBeVisible();

  await archivedCard.getByRole('button', { name: '正方形デザインを復元' }).click();
  await expect(archivedCard).toHaveCount(0);
  await page.getByRole('button', { name: 'デザイン', exact: true }).click();
  await expect(page.locator('.recent-card').filter({ has: page.locator(`img[src*="${documentId}"]`) })).toBeVisible();
});

test('selects and permanently deletes multiple archived designs', async ({ page, request }) => {
  const suffix = Math.random().toString(36).slice(2, 9);
  const names = [`一括削除A-${suffix}`, `一括削除B-${suffix}`];
  const ids: string[] = [];
  for (const name of names) {
    const created = await request.post('/api/v1/documents', { data: { name, width: 320, height: 320 } });
    expect(created.ok()).toBeTruthy();
    const payload = await created.json() as { document: { id: string } };
    ids.push(payload.document.id);
    const archived = await request.post(`/api/v1/documents/${payload.document.id}/archive`, { data: { archived: true } });
    expect(archived.ok()).toBeTruthy();
  }

  await page.goto('/');
  await page.getByRole('button', { name: 'アーカイブ', exact: true }).click();
  await page.getByRole('button', { name: '選択', exact: true }).click();
  for (const name of names) await page.getByRole('button', { name: `${name}を選択` }).click();
  await page.getByRole('button', { name: '2件を削除' }).click();
  await expect(page.getByRole('alertdialog', { name: '選択したデザインの削除' })).toBeVisible();
  await page.getByRole('alertdialog', { name: '選択したデザインの削除' }).getByRole('button', { name: '削除する' }).click();

  for (const id of ids) {
    await expect(page.locator('.recent-card').filter({ has: page.locator(`img[src*="${id}"]`) })).toHaveCount(0);
  }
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

test('groups layers, expands selection, transforms atomically, and ungroups', async ({ page }) => {
  await page.goto('/');
  await page.locator('.preset-card').filter({ hasText: '正方形' }).first().click();
  const canvas = page.getByRole('application', { name: /編集キャンバス/ });

  await page.getByRole('button', { name: /^長方形$/ }).click();
  await canvas.click({ position: { x: 220, y: 220 } });
  await page.getByRole('button', { name: /^楕円$/ }).click();
  await canvas.click({ position: { x: 520, y: 420 } });
  await expect(page.getByText('保存済み')).toBeVisible();

  // Fabricのselection:updatedは差分しか返さないため、Canvas上のShift選択で全件同期できることを確認する。
  await canvas.click({ position: { x: 220, y: 220 }, modifiers: ['Shift'] });
  await page.getByRole('button', { name: /レイヤー/ }).click();
  const rows = page.getByRole('treeitem');
  await expect(rows).toHaveCount(2);
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);

  await page.keyboard.press('Control+g');
  await expect(page.getByText('グループ化しました')).toBeVisible();
  await expect(page.locator('.group-badge')).toHaveCount(2);

  const documentId = page.url().split('/').pop()!;
  const grouped = await page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/documents/${id}`);
    return response.json();
  }, documentId) as { document: { pages: Array<{ layers: Record<string, { x: number; y: number; width: number; height: number; groupId?: string }> }> } };
  const groupedLayers = Object.entries(grouped.document.pages[0]!.layers).filter(([, layer]) => layer.groupId);
  expect(groupedLayers).toHaveLength(2);
  expect(new Set(groupedLayers.map(([, layer]) => layer.groupId)).size).toBe(1);
  const initialPositions = Object.fromEntries(groupedLayers.map(([id, layer]) => [id, layer.x]));

  // 片方を通常クリックしても、同じgroupIdの全レイヤーが選択される。
  await rows.nth(0).locator('.drag-handle').click();
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);

  // ⌘/Ctrlクリックはグループ内編集。HTTP応答・外部WS更新・undoを挟んでも子単体選択を維持する。
  await rows.nth(0).locator('.drag-handle').click({ modifiers: [primaryClickModifier] });
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);
  await execFileAsync(process.execPath, [
    cliPath, '--json', 'layer', 'set', documentId, groupedLayers[0]![0], '--name', 'WS Group Member',
  ]);
  await expect(page.locator('input[value="WS Group Member"]')).toBeVisible({ timeout: 1_000 });
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);

  const beforeChildNudge = await page.evaluate(async (id) => {
    const value = await (await fetch(`/api/v1/documents/${id}`)).json();
    return Object.fromEntries(Object.entries(value.document.pages[0].layers)
      .filter(([, layer]: any) => layer.groupId)
      .map(([layerId, layer]: any) => [layerId, layer.y]));
  }, documentId) as Record<string, number>;
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => page.evaluate(async ({ id, positions }) => {
    const value = await (await fetch(`/api/v1/documents/${id}`)).json();
    return Object.entries(value.document.pages[0].layers)
      .filter(([layerId, layer]: any) => layer.groupId && layer.y === positions[layerId] + 1).length;
  }, { id: documentId, positions: beforeChildNudge })).toBe(1);
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => page.evaluate(async ({ id, positions }) => {
    const value = await (await fetch(`/api/v1/documents/${id}`)).json();
    return Object.entries(value.document.pages[0].layers)
      .filter(([, layer]: any) => layer.groupId)
      .every(([layerId, layer]: any) => layer.y === positions[layerId]);
  }, { id: documentId, positions: beforeChildNudge })).toBe(true);
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);

  // 兄弟がロック中なら、未ロックの子だけを編集選択していても移動・削除を全体拒否する。
  await rows.nth(0).locator('.drag-handle').click();
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);
  await rows.nth(0).getByRole('button', { name: 'ロック', exact: true }).click();
  await expect(rows.nth(0).getByRole('button', { name: 'ロック解除' })).toBeVisible();
  await rows.nth(1).locator('.drag-handle').click({ modifiers: [primaryClickModifier] });
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);
  const beforeLockedTransform = await page.evaluate(async (id) => {
    const value = await (await fetch(`/api/v1/documents/${id}`)).json();
    return Object.fromEntries(Object.entries(value.document.pages[0].layers)
      .filter(([, layer]: any) => layer.groupId)
      .map(([layerId, layer]: any) => [layerId, { x: layer.x, y: layer.y }]));
  }, documentId);
  const lockedCanvasBox = (await canvas.boundingBox())!;
  await page.mouse.move(lockedCanvasBox.x + 220, lockedCanvasBox.y + 220);
  await page.mouse.down();
  await page.mouse.move(lockedCanvasBox.x + 250, lockedCanvasBox.y + 240, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const afterLockedTransform = await page.evaluate(async (id) => {
    const value = await (await fetch(`/api/v1/documents/${id}`)).json();
    return Object.fromEntries(Object.entries(value.document.pages[0].layers)
      .filter(([, layer]: any) => layer.groupId)
      .map(([layerId, layer]: any) => [layerId, { x: layer.x, y: layer.y }]));
  }, documentId);
  expect(afterLockedTransform).toEqual(beforeLockedTransform);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('status')).toHaveText('ロック中のレイヤーを含むグループは移動できません');
  await page.keyboard.press('Delete');
  await expect(page.getByRole('status')).toHaveText('ロック中のレイヤーを含むグループは削除できません');
  await expect(rows).toHaveCount(2);
  await rows.nth(0).getByRole('button', { name: 'ロック解除' }).click();
  await expect(rows.nth(0).getByRole('button', { name: 'ロック', exact: true })).toBeVisible();
  await rows.nth(0).locator('.drag-handle').click();
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);

  // ActiveSelectionを実際にドラッグしても、全メンバーが同じ差分で移動する。
  const canvasBox = (await canvas.boundingBox())!;
  const start = {
    // 長方形を作成したクリック位置。ActiveSelection内の不透明部分を確実につかむ。
    x: canvasBox.x + 220,
    y: canvasBox.y + 220,
  };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 36, start.y + 18, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByText('保存済み')).toBeVisible();
  await expect.poll(async () => page.evaluate(async ({ id, positions }) => {
    const response = await fetch(`/api/v1/documents/${id}`);
    const value = await response.json();
    return Object.entries(value.document.pages[0].layers)
      .filter(([, layer]: any) => layer.groupId)
      .every(([layerId, layer]: any) => layer.x > positions[layerId]);
  }, { id: documentId, positions: initialPositions }), { timeout: 5_000 }).toBe(true);
  const afterDrag = await page.evaluate(async (id) => {
    const value = await (await fetch(`/api/v1/documents/${id}`)).json();
    return Object.entries(value.document.pages[0].layers).filter(([, layer]: any) => layer.groupId);
  }, documentId) as Array<[string, { x: number }] >;
  const deltas = afterDrag.map(([id, layer]) => layer.x - initialPositions[id]);
  expect(Math.abs(deltas[0]! - deltas[1]!)).toBeLessThan(0.01);
  const positions = Object.fromEntries(afterDrag.map(([id, layer]) => [id, layer.x]));

  // キーボード移動はpatchManyの1履歴として全メンバーへ反映される。
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/documents/${id}`);
    return response.json();
  }, documentId).then((value: any) => Object.entries(value.document.pages[0].layers)
    .filter(([, layer]: any) => layer.groupId)
    .every(([id, layer]: any) => layer.x === positions[id] + 1))).toBe(true);

  await page.reload();
  await page.getByRole('button', { name: /レイヤー/ }).click();
  await page.getByRole('treeitem').first().locator('.drag-handle').click();
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);

  await page.keyboard.press('Control+z');
  await expect.poll(async () => page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/documents/${id}`);
    return response.json();
  }, documentId).then((value: any) => Object.entries(value.document.pages[0].layers)
    .filter(([, layer]: any) => layer.groupId)
    .every(([id, layer]: any) => layer.x === positions[id]))).toBe(true);

  await page.keyboard.press('Control+Shift+g');
  await expect(page.getByText('グループを解除しました')).toBeVisible();
  await expect(page.locator('.group-badge')).toHaveCount(0);
  await page.getByRole('treeitem').first().locator('.drag-handle').click();
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);
});

test('reorders every grouped layer as one layer-panel block', async ({ page }) => {
  await page.goto('/');
  await page.locator('.preset-card').filter({ hasText: '正方形' }).first().click();
  const canvas = page.getByRole('application', { name: /編集キャンバス/ });

  await page.getByRole('button', { name: /^長方形$/ }).click();
  await canvas.click({ position: { x: 220, y: 220 } });
  await page.getByRole('button', { name: /^楕円$/ }).click();
  await canvas.click({ position: { x: 520, y: 420 } });
  await page.getByRole('button', { name: /レイヤー/ }).click();
  const rows = page.getByRole('treeitem');
  await rows.nth(0).locator('.drag-handle').click();
  await rows.nth(1).locator('.drag-handle').click({ modifiers: ['Shift'] });
  await page.keyboard.press('Control+g');
  await expect(page.locator('.group-badge')).toHaveCount(2);

  await page.getByRole('button', { name: /^長方形$/ }).click();
  await canvas.click({ position: { x: 760, y: 200 } });
  await page.getByRole('button', { name: /レイヤー/ }).click();
  await expect(rows).toHaveCount(3);

  const documentId = page.url().split('/').pop()!;
  const before = await page.evaluate(async (id) => (
    await (await fetch(`/api/v1/documents/${id}`)).json()
  ).document.pages[0], documentId) as { layerOrder: string[]; layers: Record<string, { groupId?: string }> };
  const groupedIds = before.layerOrder.filter((id) => before.layers[id]?.groupId);
  const outsideId = before.layerOrder.find((id) => !before.layers[id]?.groupId)!;
  expect(groupedIds).toHaveLength(2);

  await page.locator('.layer-row.is-grouped').first().dragTo(page.locator('.layer-row:not(.is-grouped)'));
  await expect.poll(async () => page.evaluate(async (id) => {
    const value = await (await fetch(`/api/v1/documents/${id}`)).json();
    return value.document.pages[0].layerOrder;
  }, documentId)).toEqual([outsideId, ...groupedIds]);
  await expect(page.locator('.group-badge')).toHaveCount(2);
});

test('shows no success toast when group or ungroup persistence fails', async ({ page }) => {
  await page.goto('/');
  await page.locator('.preset-card').filter({ hasText: '正方形' }).first().click();
  const canvas = page.getByRole('application', { name: /編集キャンバス/ });
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await canvas.click({ position: { x: 220, y: 220 } });
  await page.getByRole('button', { name: /^楕円$/ }).click();
  await canvas.click({ position: { x: 520, y: 420 } });
  await page.getByRole('button', { name: /レイヤー/ }).click();
  const rows = page.getByRole('treeitem');
  await rows.nth(0).locator('.drag-handle').click();
  await rows.nth(1).locator('.drag-handle').click({ modifiers: ['Shift'] });

  const documentId = page.url().split('/').pop()!;
  const commandsUrl = `**/api/v1/documents/${documentId}/commands`;
  const failGroup = async (route: Route) => route.fulfill({
    status: 500,
    json: { error: { code: 'TEST_FAILURE', message: 'テスト用のグループ保存失敗' } },
  });
  await page.route(commandsUrl, failGroup);
  await page.keyboard.press('Control+g');
  await expect(page.getByRole('status')).toHaveText('テスト用のグループ保存失敗');
  await expect(page.getByText('グループ化しました')).toHaveCount(0);
  await expect(page.locator('.group-badge')).toHaveCount(0);

  await page.unroute(commandsUrl, failGroup);
  await page.keyboard.press('Control+g');
  await expect(page.getByRole('status')).toHaveText('グループ化しました');
  await expect(page.locator('.group-badge')).toHaveCount(2);

  const failUngroup = async (route: Route) => route.fulfill({
    status: 500,
    json: { error: { code: 'TEST_FAILURE', message: 'テスト用のグループ解除失敗' } },
  });
  await page.route(commandsUrl, failUngroup);
  await page.keyboard.press('Control+Shift+g');
  await expect(page.getByRole('status')).toHaveText('テスト用のグループ解除失敗');
  await expect(page.getByText('グループを解除しました')).toHaveCount(0);
  await expect(page.locator('.group-badge')).toHaveCount(2);
});

test('draws an editable brush path and preserves it in SVG export', async ({ page }) => {
  await page.goto('/');
  await page.locator('.preset-card').filter({ hasText: '正方形' }).first().click();
  const canvas = page.getByRole('application', { name: /編集キャンバス/ });
  await page.getByRole('button', { name: /^ブラシ$/ }).click();
  await expect(page.getByLabel('ブラシ設定')).toBeVisible();

  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 180, box.y + 220);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 280, { steps: 8 });
  await page.mouse.move(box.x + 360, box.y + 210, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByText('保存済み')).toBeVisible();

  const documentId = page.url().split('/').pop()!;
  await expect.poll(async () => page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/documents/${id}`);
    const value = await response.json();
    return Object.values(value.document.pages[0].layers).find((layer: any) => layer.type === 'path') as any;
  }, documentId)).not.toBeNull();

  const stored = await page.evaluate(async (id) => (await (await fetch(`/api/v1/documents/${id}`)).json()).document.pages[0], documentId) as any;
  const drawn = Object.values(stored.layers).find((layer: any) => layer.type === 'path') as any;
  expect(drawn.path.length).toBeGreaterThan(2);
  expect(drawn.strokeLineCap).toBe('round');

  await page.getByRole('button', { name: /レイヤー/ }).click();
  await page.getByRole('treeitem').first().locator('.drag-handle').click();
  await page.getByRole('button', { name: /プロパティ/ }).click();
  const width = page.getByLabel('線幅', { exact: true });
  await width.fill('18');
  await width.press('Enter');
  await page.getByRole('group', { name: '線端' }).getByRole('button', { name: 'フラット' }).click();
  await page.getByRole('group', { name: '線の角' }).getByRole('button', { name: '面取り' }).click();
  await page.locator('label.style-head').filter({ hasText: /^塗り/ }).locator('input.macos-switch').click();
  await page.getByRole('group', { name: '塗りルール' }).getByRole('button', { name: '交互' }).click();
  await expect(page.getByText('保存済み')).toBeVisible();

  const svg = await page.evaluate(async (id) => (await fetch(`/api/v1/documents/${id}/export?format=svg`)).text(), documentId);
  expect(svg).toContain('<path d="M ');
  expect(svg).toContain('stroke-width="18"');
  expect(svg).toContain('stroke-linecap="butt"');
  expect(svg).toContain('stroke-linejoin="bevel"');
  expect(svg).toContain('fill-rule="evenodd"');
  expect(svg).toContain('vector-effect="non-scaling-stroke"');
});

test('styles only the selected text range', async ({ page }) => {
  await page.goto('/');
  await page.locator('.preset-card').filter({ hasText: '正方形' }).first().click();
  const canvas = page.getByRole('application', { name: /編集キャンバス/ });
  await page.getByRole('button', { name: /^テキスト$/ }).click();
  await canvas.click({ position: { x: 300, y: 240 } });

  const textarea = page.locator('.textarea-field textarea');
  await textarea.fill('A🇯🇵B');
  await expect(page.getByText('保存済み')).toBeVisible();
  await textarea.evaluate((element) => {
    const input = element as HTMLTextAreaElement;
    input.focus();
    input.setSelectionRange(1, 5);
    input.dispatchEvent(new Event('select', { bubbles: true }));
  });
  await expect(page.getByText('選択文字の書式')).toBeVisible();
  await page.locator('.text-range-style input[type="color"]').fill('#ef5b3f');
  const weight = page.getByLabel('選択文字の太さ', { exact: true });
  await weight.fill('800');
  await weight.press('Enter');
  await expect(page.getByText('保存済み')).toBeVisible();

  const documentId = page.url().split('/').pop()!;
  const style = await page.evaluate(async (id) => {
    const value = await (await fetch(`/api/v1/documents/${id}`)).json();
    return Object.values(value.document.pages[0].layers).find((layer: any) => layer.type === 'text')?.charStyles?.['1'];
  }, documentId);
  expect(style).toEqual({ fill: '#ef5b3f', fontWeight: 800 });
});
