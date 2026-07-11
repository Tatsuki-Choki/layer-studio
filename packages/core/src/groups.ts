import type { DesignPage } from './types.js';

/**
 * 選択中レイヤーが属するグループを展開し、ページの背面→前面順で返す。
 * 存在しないIDは除外する。groupIdを持たないレイヤーはそのまま残す。
 */
export function expandGroupedLayerIds(page: DesignPage, layerIds: readonly string[]): string[] {
  const selected = new Set(layerIds);
  const groupIds = new Set<string>();
  for (const id of layerIds) {
    const groupId = page.layers[id]?.groupId;
    if (groupId) groupIds.add(groupId);
  }
  return page.layerOrder.filter((id) => {
    const layer = page.layers[id];
    return Boolean(layer && (selected.has(id) || (layer.groupId && groupIds.has(layer.groupId))));
  });
}

/** 選択中レイヤーが属するグループIDを重複なしで返す。 */
export function groupIdsForLayers(page: DesignPage, layerIds: readonly string[]): string[] {
  return [...new Set(layerIds.map((id) => page.layers[id]?.groupId).filter((id): id is string => Boolean(id)))];
}

/** 選択レイヤーが属するグループのどれかに、ロック済みメンバーが含まれるかを返す。 */
export function hasLockedGroupMember(page: DesignPage, layerIds: readonly string[]): boolean {
  const groupIds = new Set(groupIdsForLayers(page, layerIds));
  if (!groupIds.size) return false;
  return Object.values(page.layers).some((layer) => (
    layer.locked && Boolean(layer.groupId && groupIds.has(layer.groupId))
  ));
}
