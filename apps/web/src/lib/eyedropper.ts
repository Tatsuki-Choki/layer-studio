/** ネイティブ EyeDropper API（Chrome / Edge）の最小型定義 */
type NativeEyeDropper = { open: () => Promise<{ sRGBHex: string }> };

export function hasNativeEyeDropper(): boolean {
  return typeof (window as { EyeDropper?: unknown }).EyeDropper === 'function';
}

/**
 * 画面上の色を1色拾う。ネイティブの EyeDropper API があればそれを（画面全体から拾える）、
 * 無い環境（Safari / Firefox）では編集キャンバスのピクセルをサンプリングする。
 * キャンセル時（Esc など）は null を返す。
 */
export async function pickColor(): Promise<string | null> {
  const Ctor = (window as unknown as { EyeDropper?: new () => NativeEyeDropper }).EyeDropper;
  if (Ctor) {
    try {
      const { sRGBHex } = await new Ctor().open();
      return sRGBHex.toLowerCase();
    } catch {
      return null; // ユーザーによるキャンセル
    }
  }
  return pickColorFromCanvas();
}

function toHex(data: Uint8ClampedArray): string {
  return `#${[data[0]!, data[1]!, data[2]!].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

/** フォールバック: 次の1クリックで編集キャンバス上のピクセル色を返す */
function pickColorFromCanvas(): Promise<string | null> {
  return new Promise((resolve) => {
    const previousCursor = document.body.style.cursor;
    document.body.style.cursor = 'crosshair';
    const cleanup = () => {
      document.body.style.cursor = previousCursor;
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cleanup();
      resolve(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      cleanup();
      const canvas = document.querySelector<HTMLCanvasElement>('.canvas-frame canvas.lower-canvas');
      if (!canvas) { resolve(null); return; }
      const rect = canvas.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) {
        resolve(null);
        return;
      }
      const x = Math.floor((event.clientX - rect.left) * (canvas.width / rect.width));
      const y = Math.floor((event.clientY - rect.top) * (canvas.height / rect.height));
      try {
        const data = canvas.getContext('2d')?.getImageData(x, y, 1, 1).data;
        resolve(data ? toHex(data) : null);
      } catch {
        resolve(null); // CORS 汚染などで読めない場合
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
  });
}
