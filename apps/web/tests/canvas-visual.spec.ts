import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_CANVAS_BACKGROUND } from '@layer-studio/core';
import { DEFAULT_LAYER_FILLS, DEFAULT_ZOOM } from '../src/lib/model';

const screenshotRoot = '../../../output/playwright';
const DOC_SIZE = 1080; // 「正方形」プリセットのサイズ
/** doc座標⇔CSS座標の変換に使う（ストア初期ズームと同一ソース） */
const ZOOM = DEFAULT_ZOOM;

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

// アプリの既定色を参照する（既定が変わってもテストが追従する）
const RECT_FILL = hexToRgb(DEFAULT_LAYER_FILLS.rectangle);
const ELLIPSE_FILL = hexToRgb(DEFAULT_LAYER_FILLS.ellipse);
const BACKGROUND = hexToRgb(DEFAULT_CANVAS_BACKGROUND);

test.use({ viewport: { width: 1440, height: 900 } });

function canvas(page: Page) {
  return page.getByRole('application', { name: /編集キャンバス/ });
}

async function createSquareDocument(page: Page) {
  await page.goto('/');
  await page.locator('.preset-card').filter({ hasText: '正方形' }).first().click();
  await expect(canvas(page)).toBeVisible();
}

/** Fabricのlower/upper canvasを画面と同じ順で合成し、doc座標のピクセル色を読む。 */
async function samplePixel(page: Page, docX: number, docY: number): Promise<Rgb | null> {
  return page.evaluate(([x, y, docWidth]) => {
    const lower = document.querySelector<HTMLCanvasElement>('.canvas-frame canvas.lower-canvas');
    if (!lower || !lower.width) return null;
    const scale = lower.width / docWidth!;
    const pixelX = Math.round(x! * scale);
    const pixelY = Math.round(y! * scale);
    const bottom = lower.getContext('2d')?.getImageData(pixelX, pixelY, 1, 1).data;
    const upper = document.querySelector<HTMLCanvasElement>('.canvas-frame canvas.upper-canvas');
    const top = upper?.getContext('2d')?.getImageData(pixelX, pixelY, 1, 1).data;
    if (!bottom) return null;
    if (!top || top[3] === 0) return [bottom[0], bottom[1], bottom[2]] as [number, number, number];
    const topAlpha = top[3]! / 255;
    const bottomAlpha = bottom[3]! / 255;
    const alpha = topAlpha + bottomAlpha * (1 - topAlpha);
    if (alpha === 0) return [0, 0, 0] as [number, number, number];
    return [0, 1, 2].map((index) => Math.round(
      (top[index]! * topAlpha + bottom[index]! * bottomAlpha * (1 - topAlpha)) / alpha,
    )) as [number, number, number];
  }, [docX, docY, DOC_SIZE]);
}

/** FabricのキャッシュGroupを含む、画面に最終合成されたCanvasの色を読む。 */
async function sampleCompositedCanvasPixels(page: Page, points: Array<[number, number]>): Promise<Rgb[]> {
  const lowerCanvas = page.locator('.canvas-frame canvas.lower-canvas');
  const bounds = await lowerCanvas.boundingBox();
  if (!bounds) throw new Error('Canvas bounds are unavailable');
  const screenshot = await page.screenshot();
  return page.evaluate(async ({ source, canvasBounds, targets, docSize }) => {
    const bitmap = await createImageBitmap(await (await fetch(source)).blob());
    const probe = document.createElement('canvas');
    probe.width = bitmap.width;
    probe.height = bitmap.height;
    const ctx = probe.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const screenshotScaleX = bitmap.width / window.innerWidth;
    const screenshotScaleY = bitmap.height / window.innerHeight;
    return targets.map(([x, y]) => {
      const pixelX = Math.round((canvasBounds.x + (x / docSize) * canvasBounds.width) * screenshotScaleX);
      const pixelY = Math.round((canvasBounds.y + (y / docSize) * canvasBounds.height) * screenshotScaleY);
      const data = ctx.getImageData(pixelX, pixelY, 1, 1).data;
      return [data[0], data[1], data[2]] as [number, number, number];
    });
  }, {
    source: `data:image/png;base64,${screenshot.toString('base64')}`,
    canvasBounds: bounds,
    targets: points,
    docSize: DOC_SIZE,
  });
}

function matches(actual: Rgb | null, expected: Rgb, tolerance = 16) {
  return !!actual && actual.every((value, index) => Math.abs(value - expected[index]!) <= tolerance);
}

/** 非同期レンダリング完了を待ちながらピクセル色を検証する */
async function expectPixel(page: Page, docX: number, docY: number, expected: Rgb, label: string) {
  await expect
    .poll(
      async () => {
        const actual = await samplePixel(page, docX, docY);
        return matches(actual, expected) ? 'match' : `rgb(${actual?.join(',') ?? 'null'})`;
      },
      { message: `${label} (${docX},${docY}) → rgb(${expected.join(',')})`, timeout: 7_000 },
    )
    .toBe('match');
}

async function setField(page: Page, label: string, value: number) {
  const input = page.getByLabel(label, { exact: true });
  await input.fill(String(value));
  await input.press('Enter');
  await expect(page.getByText('保存済み')).toBeVisible();
}

async function fieldValue(page: Page, label: string) {
  return Number(await page.getByLabel(label, { exact: true }).inputValue());
}

/** doc 座標を CSS 位置（キャンバス要素基準）に変換してクリック */
async function clickCanvasAt(page: Page, docX: number, docY: number) {
  await canvas(page).click({ position: { x: docX * ZOOM, y: docY * ZOOM } });
}

/** サーバー書き出しのPNGをブラウザ内でデコードし、doc座標のピクセル色を読む */
async function sampleExportedPng(page: Page, documentId: string, points: Array<[number, number]>): Promise<Rgb[]> {
  return page.evaluate(async ({ docId, targets }) => {
    const response = await fetch(`/api/v1/documents/${docId}/export?format=png&scale=1`);
    const bitmap = await createImageBitmap(await response.blob());
    const probe = document.createElement('canvas');
    probe.width = bitmap.width;
    probe.height = bitmap.height;
    const ctx = probe.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return targets.map(([x, y]) => {
      const data = ctx.getImageData(x!, y!, 1, 1).data;
      return [data[0], data[1], data[2]] as [number, number, number];
    });
  }, { docId: documentId, targets: points });
}

/** input[type=range] へ値を注入して commit（pointerup）まで発火させる */
async function setSlider(page: Page, label: string, value: number) {
  await page.getByLabel(label, { exact: true }).evaluate((element, target) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, String(target));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  }, value);
  await expect(page.getByText('保存済み')).toBeVisible();
}

async function dragOnCanvas(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, options?: { shift?: boolean }) {
  const target = canvas(page);
  await target.hover({ position: { x: from.x * ZOOM, y: from.y * ZOOM } });
  const box = (await target.boundingBox())!;
  if (options?.shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(box.x + to.x * ZOOM, box.y + to.y * ZOOM, { steps: 8 });
  await page.mouse.up();
  if (options?.shift) await page.keyboard.up('Shift');
  await expect(page.getByText('保存済み')).toBeVisible();
}

test('クリッピングマスク: 下のレイヤー形状で切り抜かれる（視覚検証）', async ({ page }) => {
  await createSquareDocument(page);

  // 基底: 青い長方形 (100,100)-(400,400)
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await clickCanvasAt(page, 540, 540);
  await setField(page, 'X', 100);
  await setField(page, 'Y', 100);
  await setField(page, 'W', 300);
  await setField(page, 'H', 300);
  await setField(page, '角丸', 0);

  // 上: オレンジの楕円 (200,200)-(500,500) — 右下が長方形からはみ出す
  await page.getByRole('button', { name: /^楕円$/ }).click();
  await clickCanvasAt(page, 800, 800);
  await setField(page, 'X', 200);
  await setField(page, 'Y', 200);
  await setField(page, 'W', 300);
  await setField(page, 'H', 300);

  // クリップ前: はみ出し部分は楕円色
  await expectPixel(page, 330, 330, ELLIPSE_FILL, 'クリップ前・交差部');
  await expectPixel(page, 460, 350, ELLIPSE_FILL, 'クリップ前・はみ出し部');
  await expectPixel(page, 150, 150, RECT_FILL, 'クリップ前・長方形のみ');

  // 楕円にクリッピングマスクを適用（下＝長方形の形で切り抜く）
  // 制御コンポーネントのためサーバー反映後に checked が変わる → click + ポーリングで検証
  const clipSwitch = page.locator('.clip-head input.macos-switch');
  await clipSwitch.click();
  await expect(clipSwitch).toBeChecked();

  // クリップ後: 交差部は楕円色のまま、はみ出し部は背景色に戻り、長方形は不変
  await expectPixel(page, 330, 330, ELLIPSE_FILL, 'クリップ後・交差部');
  await expectPixel(page, 460, 350, BACKGROUND, 'クリップ後・はみ出し部が消える');
  await expectPixel(page, 150, 150, RECT_FILL, 'クリップ後・長方形のみ');

  await page.screenshot({ path: `${screenshotRoot}/layer-studio-clipping-mask.png`, fullPage: true });

  // 解除すると再びはみ出し部が見える
  await clipSwitch.click();
  await expect(clipSwitch).not.toBeChecked();
  await expectPixel(page, 460, 350, ELLIPSE_FILL, 'クリップ解除後・はみ出し部が戻る');
});

test('クリッピングマスク: 画像ベースは不透明ピクセル（アルファ）の形で抜かれる', async ({ page }) => {
  await createSquareDocument(page);

  // 透過PNG（中央に不透明の赤い円・四隅は透明）をブラウザ内で生成してアップロード
  const dataUrl = await page.evaluate(() => {
    const source = document.createElement('canvas');
    source.width = 400;
    source.height = 400;
    const ctx = source.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.beginPath();
    ctx.arc(200, 200, 180, 0, Math.PI * 2);
    ctx.fill();
    return source.toDataURL('image/png');
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: 'circle.png',
    mimeType: 'image/png',
    buffer: Buffer.from(dataUrl.split(',')[1]!, 'base64'),
  });
  await expect(page.getByText('保存済み')).toBeVisible();

  // 画像を (300,300)-(700,700) に配置 → 円の中心 (500,500)、半径180
  await setField(page, 'X', 300);
  await setField(page, 'Y', 300);
  await expectPixel(page, 500, 500, [255, 0, 0], '画像の円が描画される');

  // 画像の上に青い長方形 (300,300)-(700,500) を重ねてクリップON
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await clickCanvasAt(page, 880, 880);
  await setField(page, 'X', 300);
  await setField(page, 'Y', 300);
  await setField(page, 'W', 400);
  await setField(page, 'H', 200);
  await setField(page, '角丸', 0);
  await expectPixel(page, 320, 320, RECT_FILL, 'クリップ前・画像の透明部分の上も長方形が見える');

  const clipSwitch = page.locator('.clip-head input.macos-switch');
  await clipSwitch.click();
  await expect(clipSwitch).toBeChecked();

  // 円の内側は残り、バウンディングボックス内でも透明部分は抜ける
  await expectPixel(page, 500, 400, RECT_FILL, 'クリップ後・円の内側は長方形が残る');
  await expectPixel(page, 320, 320, BACKGROUND, 'クリップ後・透明部分（bbox内）は抜ける');
  await expectPixel(page, 500, 600, [255, 0, 0], 'クリップ後・長方形の外は画像がそのまま');
  await page.screenshot({ path: `${screenshotRoot}/layer-studio-clipping-mask-alpha.png`, fullPage: true });

  // 書き出しPNG（サーバーレンダリング）でも同じ形で抜かれる
  const documentId = page.url().split('/').pop()!;
  const exported = await sampleExportedPng(page, documentId, [[500, 400], [320, 320], [500, 600]]);
  expect(matches(exported[0]!, RECT_FILL), `書き出し・円の内側: ${exported[0]}`).toBe(true);
  expect(matches(exported[1]!, BACKGROUND), `書き出し・透明部分: ${exported[1]}`).toBe(true);
  expect(matches(exported[2]!, [255, 0, 0]), `書き出し・長方形の外: ${exported[2]}`).toBe(true);
});

test('画像のステッカー縁取りが透過輪郭に沿い、PNG書き出しと一致する', async ({ page }) => {
  await createSquareDocument(page);
  const dataUrl = await page.evaluate(() => {
    const source = document.createElement('canvas');
    source.width = 240;
    source.height = 240;
    const ctx = source.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.beginPath();
    ctx.arc(120, 120, 80, 0, Math.PI * 2);
    ctx.fill();
    return source.toDataURL('image/png');
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: 'outline-circle.png',
    mimeType: 'image/png',
    buffer: Buffer.from(dataUrl.split(',')[1]!, 'base64'),
  });
  await setField(page, 'X', 300);
  await setField(page, 'Y', 300);

  const outlineGroup = page.locator('.style-group').filter({ hasText: 'ステッカー縁取り' });
  await outlineGroup.locator('input.macos-switch').click();
  await outlineGroup.locator('input[type="color"]').fill('#00ff00');
  await expect(page.getByText('保存済み')).toBeVisible();

  await expectPixel(page, 420, 420, [255, 0, 0], '縁取り後の画像本体');
  await expectPixel(page, 506, 420, [0, 255, 0], '透明輪郭の外側に縁取り');
  await expectPixel(page, 522, 420, BACKGROUND, '縁取り幅の外は背景');

  const documentId = page.url().split('/').pop()!;
  const exported = await sampleExportedPng(page, documentId, [[420, 420], [506, 420], [522, 420]]);
  expect(matches(exported[0]!, [255, 0, 0]), `書き出し・本体: ${exported[0]}`).toBe(true);
  expect(matches(exported[1]!, [0, 255, 0]), `書き出し・縁取り: ${exported[1]}`).toBe(true);
  expect(matches(exported[2]!, BACKGROUND), `書き出し・背景: ${exported[2]}`).toBe(true);

  // 元画像より縮小した場合も、縁取り幅は文書pxのまま維持されキャッシュ端で切れない。
  await setField(page, 'W', 120);
  await setField(page, 'H', 120);
  await expectPixel(page, 360, 360, [255, 0, 0], '縮小後の画像本体');
  await expectPixel(page, 407, 360, [0, 255, 0], '縮小後も縁取りが切れない');
  await expectPixel(page, 416, 360, BACKGROUND, '縮小後の縁取り外');
  const scaledExport = await sampleExportedPng(page, documentId, [[360, 360], [407, 360], [416, 360]]);
  expect(matches(scaledExport[0]!, [255, 0, 0])).toBe(true);
  expect(matches(scaledExport[1]!, [0, 255, 0])).toBe(true);
  expect(matches(scaledExport[2]!, BACKGROUND)).toBe(true);
});

test('画像クロップの焦点位置が非破壊で保存され、PNG書き出しと一致する', async ({ page }) => {
  await createSquareDocument(page);
  const dataUrl = await page.evaluate(() => {
    const source = document.createElement('canvas');
    source.width = 400;
    source.height = 200;
    const ctx = source.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 200, 200);
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(200, 0, 200, 200);
    return source.toDataURL('image/png');
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: 'crop-focus.png',
    mimeType: 'image/png',
    buffer: Buffer.from(dataUrl.split(',')[1]!, 'base64'),
  });
  await setField(page, 'W', 200);
  await setField(page, 'H', 200);

  const cropGroup = page.locator('.style-group').filter({ hasText: 'フレームに合わせて切り抜く' });
  await cropGroup.locator('input.macos-switch').click();
  await setSlider(page, '左右の焦点', 0);
  await expectPixel(page, 440, 540, [255, 0, 0], '左焦点のクロップ');
  await setSlider(page, '左右の焦点', 100);
  await expectPixel(page, 440, 540, [0, 0, 255], '右焦点のクロップ');

  const documentId = page.url().split('/').pop()!;
  const [exported] = await sampleExportedPng(page, documentId, [[440, 540]]);
  expect(matches(exported!, [0, 0, 255]), `書き出し・右焦点: ${exported}`).toBe(true);
  await page.reload();
  await expectPixel(page, 440, 540, [0, 0, 255], '再読込後の右焦点');
});

test('塗りと線を持つレイヤーの影・描画モードが本体を濁らせずPNGと一致する', async ({ page }) => {
  await createSquareDocument(page);
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await clickCanvasAt(page, 450, 400);
  await setField(page, 'X', 300);
  await setField(page, 'Y', 300);
  await setField(page, 'W', 300);
  await setField(page, 'H', 200);
  await setField(page, '角丸', 0);
  await page.locator('.color-field').filter({ hasText: /^塗り/ }).locator('input[type="color"]').fill('#ff0000');
  await page.locator('.color-field').filter({ hasText: /^線/ }).locator('input[type="color"]').fill('#0000ff');
  await setField(page, '線幅', 30);
  await page.getByLabel('描画モード').selectOption('multiply');

  const shadowGroup = page.locator('.style-group').filter({ hasText: 'ドロップシャドウ' });
  await shadowGroup.locator('input.macos-switch').click();
  const documentId = page.url().split('/').pop()!;
  const setShadowNumber = async (label: string, value: number) => {
    const input = shadowGroup.getByLabel(label, { exact: true });
    await input.fill(String(value));
    await input.press('Enter');
    const key = label === 'X' ? 'offsetX' : label === 'Y' ? 'offsetY' : 'blur';
    await expect.poll(async () => page.evaluate(async ({ id, property }) => {
      const snapshot = await (await fetch(`/api/v1/documents/${id}`)).json();
      const layer = Object.values(snapshot.document.pages[0].layers)[0] as any;
      return layer.dropShadow?.[property];
    }, { id: documentId, property: key })).toBe(value);
  };
  await setShadowNumber('X', 20);
  await setShadowNumber('Y', 20);
  await setShadowNumber('ぼかし', 0);
  await expect(page.getByText('保存済み')).toBeVisible();
  await page.keyboard.press('Escape');

  const points: Array<[number, number]> = [[450, 400], [305, 400], [625, 400]];
  const canvasPixels = await sampleCompositedCanvasPixels(page, points);
  const exported = await sampleExportedPng(page, documentId, points);
  expect(matches(canvasPixels[0], [255, 0, 0]), `Canvas本体: ${canvasPixels[0]}`).toBe(true);
  expect(matches(exported[0]!, [255, 0, 0]), `PNG本体: ${exported[0]}`).toBe(true);
  points.forEach((_, index) => {
    expect(matches(canvasPixels[index], exported[index]!, 28), `Canvas/PNG差 point${index}: ${canvasPixels[index]} / ${exported[index]}`).toBe(true);
  });
});

test('レタッチ: 明るさ・色温度がキャンバスと書き出しPNGに同じく反映される', async ({ page }) => {
  await createSquareDocument(page);

  // 中間グレー(#808080)の不透明画像をアップロード（中央 440,440-640,640 に配置される）
  const dataUrl = await page.evaluate(() => {
    const source = document.createElement('canvas');
    source.width = 200;
    source.height = 200;
    const ctx = source.getContext('2d')!;
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 200, 200);
    return source.toDataURL('image/png');
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: 'gray.png',
    mimeType: 'image/png',
    buffer: Buffer.from(dataUrl.split(',')[1]!, 'base64'),
  });
  await expect(page.getByText('保存済み')).toBeVisible();
  await expectPixel(page, 540, 540, [128, 128, 128], 'アップロード直後の中間グレー');

  // 明るさ +50 → 128 + 0.25×255 ≒ 192
  await setSlider(page, '明るさ', 50);
  await expectPixel(page, 540, 540, [192, 192, 192], '明るさ+50');

  // 色温度 +100 → 赤が持ち上がり青が下がる（暖色）
  await setSlider(page, '色温度', 100);
  await expect
    .poll(async () => {
      const rgb = await samplePixel(page, 540, 540);
      return rgb ? rgb[0]! - rgb[2]! : 0;
    }, { message: '暖色シフトで R > B', timeout: 7_000 })
    .toBeGreaterThan(30);

  // 書き出しPNGがキャンバス表示と一致する（同じカラーマトリクスが乗る）
  const canvasRgb = (await samplePixel(page, 540, 540))!;
  const documentId = page.url().split('/').pop()!;
  const [exported] = await sampleExportedPng(page, documentId, [[540, 540]]);
  exported!.forEach((channel, index) => {
    expect(Math.abs(channel - canvasRgb[index]!), `書き出しとキャンバスの色差 ch${index}: ${exported} vs ${canvasRgb}`).toBeLessThanOrEqual(12);
  });

  // リセットで元のグレーに戻る
  await page.getByRole('button', { name: 'レタッチをリセット' }).click();
  await expectPixel(page, 540, 540, [128, 128, 128], 'リセット後');
});

test('全面background layerの上でも図形を描画できる', async ({ page }) => {
  await createSquareDocument(page);

  // アートボード全面を覆う背景レイヤー
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await clickCanvasAt(page, 540, 540);
  await setField(page, 'X', 0);
  await setField(page, 'Y', 0);
  await setField(page, 'W', DOC_SIZE);
  await setField(page, 'H', DOC_SIZE);
  await setField(page, '角丸', 0);
  await expectPixel(page, 540, 540, RECT_FILL, '背景レイヤー');

  // 背景の真上でドラッグして楕円を描く
  await page.getByRole('button', { name: /^楕円$/ }).click();
  await dragOnCanvas(page, { x: 300, y: 300 }, { x: 600, y: 500 });

  await page.getByRole('button', { name: /レイヤー/ }).click();
  await expect(page.getByRole('treeitem')).toHaveCount(2);

  // ドラッグ範囲どおりのサイズで生成され、背景の上に見えている
  await page.getByRole('button', { name: /プロパティ/ }).click();
  expect(await fieldValue(page, 'W')).toBeGreaterThan(280);
  expect(await fieldValue(page, 'W')).toBeLessThan(320);
  await expectPixel(page, 450, 400, ELLIPSE_FILL, '背景上に描いた楕円');
});

test('Shift＋ドラッグで正方形として作成される', async ({ page }) => {
  await createSquareDocument(page);
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await dragOnCanvas(page, { x: 200, y: 200 }, { x: 500, y: 350 }, { shift: true });

  const width = await fieldValue(page, 'W');
  const height = await fieldValue(page, 'H');
  expect(Math.abs(width - height)).toBeLessThan(0.5);
  expect(width).toBeGreaterThan(280); // 長辺(300)側に揃う
});

test('Shift＋コーナードラッグで縦横比を維持してリサイズできる', async ({ page }) => {
  await createSquareDocument(page);
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await clickCanvasAt(page, 400, 300);
  await setField(page, 'X', 100);
  await setField(page, 'Y', 100);
  await setField(page, 'W', 300);
  await setField(page, 'H', 150);

  // 右下コーナー (400,250) を Shift を押しながら外側へドラッグ
  await dragOnCanvas(page, { x: 400, y: 250 }, { x: 520, y: 310 }, { shift: true });

  const width = await fieldValue(page, 'W');
  const height = await fieldValue(page, 'H');
  expect(width).toBeGreaterThan(310); // 実際に拡大された
  expect(width / height).toBeGreaterThan(1.94); // 元の比率 2:1 を維持
  expect(width / height).toBeLessThan(2.06);
});

test('スポイト: ネイティブEyeDropperの色が反映される', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { EyeDropper: unknown }).EyeDropper = class {
      async open() { return { sRGBHex: '#12AB34' }; }
    };
  });
  await createSquareDocument(page);
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await clickCanvasAt(page, 540, 540);

  await page.getByRole('button', { name: '塗りをスポイトで選択' }).click();
  await expect(page.getByText('保存済み')).toBeVisible();
  await expect(page.locator('.color-field', { hasText: '塗り' }).locator('code')).toHaveText('#12ab34');
  await expectPixel(page, 540, 540, [18, 171, 52], 'スポイトで塗り替えた長方形');
});

test('スポイト: フォールバックはキャンバスのピクセル色を拾う', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'EyeDropper', { value: undefined, configurable: true });
  });
  await createSquareDocument(page);

  // 青い長方形と、離れた場所にオレンジの楕円
  await page.getByRole('button', { name: /^長方形$/ }).click();
  await clickCanvasAt(page, 540, 540);
  await setField(page, 'X', 100);
  await setField(page, 'Y', 100);
  await setField(page, 'W', 300);
  await setField(page, 'H', 300);
  await page.getByRole('button', { name: /^楕円$/ }).click();
  await clickCanvasAt(page, 800, 800);
  await expectPixel(page, 800, 800, ELLIPSE_FILL, '楕円の初期色');

  // 楕円選択のままスポイトで長方形の上をクリック → 楕円の塗りが長方形の青になる
  await page.getByRole('button', { name: '塗りをスポイトで選択' }).click();
  await clickCanvasAt(page, 250, 250);
  await expect(page.getByText('保存済み')).toBeVisible();
  await expect(page.locator('.color-field', { hasText: '塗り' }).locator('code')).toHaveText('#5d78ff');
  await expectPixel(page, 800, 800, RECT_FILL, 'スポイト後の楕円');
});
