import type { DesignPage, Layer } from './types.js';

/**
 * クリッピングマスクの基底レイヤー解決（Photoshop 準拠）:
 * クリップされたレイヤーは「自分より下にある最も近い非クリップレイヤー」の形で抜かれる。
 * 編集キャンバス（fabric）と書き出し（SVG レンダラー）の両方がこの関数を使うことで
 * WYSIWYG を保証する。基底が無い場合（最背面、または下がすべてクリップ層）は undefined。
 */
export function clipBaseFor(page: DesignPage, layerId: string): Layer | undefined {
  const index = page.layerOrder.indexOf(layerId);
  if (index <= 0) return undefined;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = page.layers[page.layerOrder[cursor]!];
    if (!candidate) continue;
    if (!candidate.clipToBelow) return candidate;
  }
  return undefined;
}
