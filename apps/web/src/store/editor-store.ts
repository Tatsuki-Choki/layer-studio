import type {
  AlignmentMode,
  AssetRef,
  CommandBatch,
  DesignPage,
  DocumentEnvelope,
  EditorCommand,
  Layer,
  LayerType,
  ShapeKind,
} from '@layer-studio/core';
import { create } from 'zustand';
import { ApiError, studioApi, type DocumentSummary } from '../lib/api';
import { clamp, defaultLayerSize, defaultShapeSize, makeLayer } from '../lib/model';

export type EditorTool = 'select' | 'hand' | 'text' | 'rectangle' | 'ellipse' | 'line' | 'shape';
export type SaveState = 'idle' | 'saving' | 'saved' | 'error';
export type ThemeMode = 'system' | 'light' | 'dark';
export type RightPanelTab = 'properties' | 'layers';

type StudioState = {
  recent: DocumentSummary[];
  envelope: DocumentEnvelope | null;
  activePageId: string | null;
  selectedIds: string[];
  clipboardIds: string[];
  tool: EditorTool;
  zoom: number;
  loading: boolean;
  saveState: SaveState;
  connected: boolean;
  rightTab: RightPanelTab;
  rightPanelOpen: boolean;
  theme: ThemeMode;
  reduceTransparency: boolean;
  toast: string | null;
  error: string | null;
  bootstrap: () => Promise<void>;
  createDocument: (input: { name?: string; width: number; height: number; background?: string }) => Promise<void>;
  openDocument: (id: string, updateHistory?: boolean) => Promise<void>;
  deleteDocument: (id: string) => Promise<void>;
  goHome: () => Promise<void>;
  importFile: (file: File) => Promise<void>;
  applyCommands: (commands: EditorCommand[], preferredSelection?: string[]) => Promise<DocumentEnvelope | undefined>;
  patchLayer: (layerId: string, patch: Record<string, unknown>) => Promise<void>;
  addLayer: (
    type: Exclude<LayerType, 'image'>,
    seed?: { x?: number; y?: number; width?: number; height?: number; flipY?: boolean | undefined; shape?: ShapeKind | undefined },
  ) => Promise<void>;
  uploadImage: (file: File) => Promise<void>;
  cutoutBusy: boolean;
  cutoutSelected: () => Promise<void>;
  shapeKind: ShapeKind;
  setShapeKind: (kind: ShapeKind) => void;
  assetLibrary: AssetRef[];
  loadAssetLibrary: () => Promise<void>;
  placeAsset: (asset: AssetRef) => Promise<void>;
  deleteSelected: () => Promise<void>;
  duplicateSelected: () => Promise<void>;
  reorderSelected: (direction: 'front' | 'forward' | 'backward' | 'back') => Promise<void>;
  alignSelected: (mode: AlignmentMode) => Promise<void>;
  nudgeSelected: (dx: number, dy: number) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  copy: () => Promise<void>;
  paste: () => Promise<void>;
  setActivePage: (pageId: string) => void;
  addPage: () => Promise<void>;
  duplicatePage: (pageId: string) => Promise<void>;
  deletePage: (pageId: string) => Promise<void>;
  reorderPage: (pageId: string, toIndex: number) => Promise<void>;
  setSelectedIds: (ids: string[]) => void;
  setTool: (tool: EditorTool) => void;
  setZoom: (zoom: number) => void;
  setRightTab: (tab: RightPanelTab) => void;
  toggleRightPanel: () => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTransparency: () => void;
  notify: (message: string) => void;
};

const CLIENT_KEY = 'layer-studio-client-id';
const SETTINGS_KEY = 'layer-studio-settings';

function persistentClientId() {
  const existing = localStorage.getItem(CLIENT_KEY);
  if (existing && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(existing)) return existing;
  const created = crypto.randomUUID();
  localStorage.setItem(CLIENT_KEY, created);
  return created;
}

function persistedSettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<{
      theme: ThemeMode;
      reduceTransparency: boolean;
    }>;
    return {
      theme: parsed.theme ?? 'system',
      reduceTransparency: parsed.reduceTransparency ?? false,
    };
  } catch {
    return { theme: 'system' as const, reduceTransparency: false };
  }
}

function saveSettings(state: Pick<StudioState, 'theme' | 'reduceTransparency'>) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state));
}

const clientId = persistentClientId();
const initialSettings = persistedSettings();
let commandQueue = Promise.resolve<unknown>(undefined);
let closeSocket: (() => void) | undefined;
let connectionGeneration = 0;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = commandQueue.then(operation, operation);
  commandQueue = next.catch(() => undefined);
  return next;
}

function messageFromError(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return '予期しないエラーが発生しました';
}

function activePage(state: Pick<StudioState, 'envelope' | 'activePageId'>): DesignPage | undefined {
  return state.envelope?.document.pages.find((page) => page.id === state.activePageId) ?? state.envelope?.document.pages[0];
}

function cleanSelection(envelope: DocumentEnvelope, pageId: string | null, ids: string[]) {
  const page = envelope.document.pages.find((candidate) => candidate.id === pageId) ?? envelope.document.pages[0];
  return ids.filter((id) => Boolean(page?.layers[id]));
}

export const useEditorStore = create<StudioState>((set, get) => {
  const notify = (message: string) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = setTimeout(() => set({ toast: null }), 2800);
  };

  const attachSocket = (documentId: string) => {
    const generation = ++connectionGeneration;
    closeSocket?.();
    closeSocket = studioApi.subscribe(
      documentId,
      (event) => {
        if (generation !== connectionGeneration) return;
        const current = get().envelope;
        if (!current || current.document.id !== documentId || event.revision < current.revision) return;
        const envelope = { revision: event.revision, document: event.document };
        set((state) => ({
          envelope,
          activePageId: envelope.document.pages.some((page) => page.id === state.activePageId) ? state.activePageId : envelope.document.pages[0]!.id,
          selectedIds: cleanSelection(envelope, state.activePageId, state.selectedIds),
          connected: true,
          saveState: event.clientId === clientId ? state.saveState : 'saved',
        }));
      },
      (connected) => {
        if (generation === connectionGeneration) set({ connected });
      },
    );
  };

  const runCommands = async (commands: EditorCommand[], preferredSelection?: string[]) => {
    return enqueue(async () => {
      const current = get().envelope;
      if (!current) return undefined;
      set({ saveState: 'saving', error: null });
      const batch: CommandBatch = {
        commandId: crypto.randomUUID(),
        clientId,
        baseRevision: current.revision,
        commands,
      };
      try {
        const envelope = await studioApi.sendCommands(current.document.id, batch);
        set((state) => ({
          envelope,
          saveState: 'saved',
          selectedIds: cleanSelection(envelope, state.activePageId, preferredSelection ?? state.selectedIds),
        }));
        return envelope;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          const fresh = await studioApi.getDocument(current.document.id);
          set((state) => ({
            envelope: fresh,
            selectedIds: cleanSelection(fresh, state.activePageId, state.selectedIds),
            saveState: 'error',
          }));
          notify('別の操作を反映しました。もう一度お試しください');
        } else {
          set({ saveState: 'error', error: messageFromError(error) });
          notify(messageFromError(error));
        }
        return undefined;
      }
    });
  };

  /** アップロード済み・新規いずれのアセットも、この共通経路でキャンバス中央に画像レイヤーとして配置する */
  const placeAssetLayer = async (asset: AssetRef) => {
    const page = activePage(get());
    if (!page) return;
    const width = Math.min(asset.width, page.canvas.width * 0.7);
    const height = width * (asset.height / asset.width);
    const layer = makeLayer('image', {
      asset,
      width,
      height,
      x: (page.canvas.width - width) / 2,
      y: (page.canvas.height - height) / 2,
    });
    await runCommands([
      { type: 'asset.attach', asset },
      { type: 'layer.create', pageId: page.id, layer },
    ], [layer.id]);
    set({ rightTab: 'properties' });
  };

  const runHistory = (direction: 'undo' | 'redo') => enqueue(async () => {
    const current = get().envelope;
    if (!current) return;
    set({ saveState: 'saving' });
    try {
      const envelope = await studioApi.history(current.document.id, direction, clientId, current.revision);
      set((state) => ({
        envelope,
        selectedIds: cleanSelection(envelope, state.activePageId, state.selectedIds),
        saveState: 'saved',
      }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const fresh = await studioApi.getDocument(current.document.id);
        set({ envelope: fresh, saveState: 'error' });
      } else {
        set({ saveState: 'error' });
      }
      notify(direction === 'undo' ? 'これ以上取り消せません' : 'これ以上やり直せません');
    }
  });

  return {
    recent: [],
    envelope: null,
    activePageId: null,
    selectedIds: [],
    clipboardIds: [],
    tool: 'select',
    zoom: 0.72,
    loading: false,
    saveState: 'idle',
    connected: false,
    rightTab: 'properties',
    rightPanelOpen: true,
    theme: initialSettings.theme,
    reduceTransparency: initialSettings.reduceTransparency,
    toast: null,
    error: null,

    notify,

    bootstrap: async () => {
      set({ loading: true, error: null });
      try {
        const recent = await studioApi.listDocuments();
        set({ recent, loading: false });
      } catch (error) {
        set({ loading: false, error: messageFromError(error) });
      }
    },

    createDocument: async (input) => {
      set({ loading: true, error: null });
      try {
        const envelope = await studioApi.createDocument(input);
        window.history.pushState({}, '', `/document/${envelope.document.id}`);
        set({ envelope, activePageId: envelope.document.pages[0]!.id, selectedIds: [], loading: false, saveState: 'saved', tool: 'select' });
        attachSocket(envelope.document.id);
      } catch (error) {
        set({ loading: false, error: messageFromError(error) });
        notify(messageFromError(error));
      }
    },

    openDocument: async (id, updateHistory = true) => {
      set({ loading: true, error: null, selectedIds: [] });
      try {
        const envelope = await studioApi.getDocument(id);
        if (updateHistory) window.history.pushState({}, '', `/document/${id}`);
        set({ envelope, activePageId: envelope.document.pages[0]!.id, loading: false, saveState: 'saved', tool: 'select' });
        attachSocket(id);
      } catch (error) {
        set({ loading: false, error: messageFromError(error), envelope: null });
        notify(messageFromError(error));
      }
    },

    deleteDocument: async (id) => {
      try {
        await studioApi.deleteDocument(id);
        set((state) => ({ recent: state.recent.filter((document) => document.id !== id) }));
        notify('デザインを削除しました');
      } catch (error) {
        notify(messageFromError(error));
      }
    },

    goHome: async () => {
      connectionGeneration += 1;
      closeSocket?.();
      closeSocket = undefined;
      window.history.pushState({}, '', '/');
      set({ envelope: null, activePageId: null, selectedIds: [], connected: false, tool: 'select' });
      await get().bootstrap();
    },

    importFile: async (file) => {
      set({ loading: true });
      try {
        const envelope = await studioApi.importFile(file);
        window.history.pushState({}, '', `/document/${envelope.document.id}`);
        set({ envelope, activePageId: envelope.document.pages[0]!.id, selectedIds: [], loading: false, saveState: 'saved' });
        attachSocket(envelope.document.id);
      } catch (error) {
        set({ loading: false });
        notify(messageFromError(error));
      }
    },

    applyCommands: runCommands,

    patchLayer: async (layerId, patch) => {
      const pageId = get().activePageId ?? undefined;
      await runCommands([{ type: 'layer.patch', pageId, layerId, patch }]);
    },

    addLayer: async (type, seed) => {
      const page = activePage(get());
      if (!page) return;
      const shape = type === 'shape' ? (seed?.shape ?? get().shapeKind) : undefined;
      const fallback = type === 'shape' ? defaultShapeSize(shape!) : defaultLayerSize(type);
      const layer = makeLayer(type, {
        x: seed?.x ?? Math.max(40, (page.canvas.width - fallback.width) / 2),
        y: seed?.y ?? Math.max(40, (page.canvas.height - fallback.height) / 2),
        width: seed?.width ?? fallback.width,
        height: seed?.height ?? fallback.height,
        flipY: seed?.flipY,
        shape,
      });
      await runCommands([{ type: 'layer.create', pageId: page.id, layer }], [layer.id]);
      set({ tool: 'select', rightTab: 'properties' });
    },

    uploadImage: async (file) => {
      const page = activePage(get());
      if (!page) return;
      if (file.size > 25 * 1024 * 1024) {
        notify('画像は25MB以下を選択してください');
        return;
      }
      set({ saveState: 'saving' });
      try {
        const asset = await studioApi.uploadAsset(file);
        set((state) => ({ assetLibrary: [asset, ...state.assetLibrary.filter((item) => item.id !== asset.id)] }));
        await placeAssetLayer(asset);
      } catch (error) {
        set({ saveState: 'error' });
        notify(messageFromError(error));
      }
    },

    cutoutBusy: false,

    cutoutSelected: async () => {
      const page = activePage(get());
      if (!page || get().cutoutBusy) return;
      const target = get().selectedIds
        .map((id) => page.layers[id])
        .find((candidate): candidate is Extract<Layer, { type: 'image' }> => candidate?.type === 'image');
      if (!target) { notify('画像レイヤーを選択してください'); return; }
      if (target.locked) { notify('ロック中のレイヤーは編集できません'); return; }
      set({ cutoutBusy: true });
      try {
        const asset = await studioApi.cutoutAsset(target.assetId);
        await runCommands([
          { type: 'asset.attach', asset },
          { type: 'layer.patch', pageId: page.id, layerId: target.id, patch: { assetId: asset.id } },
        ], [target.id]);
        notify('被写体を切り抜きました');
      } catch (error) {
        notify(messageFromError(error));
      } finally {
        set({ cutoutBusy: false });
      }
    },

    shapeKind: 'triangle',
    setShapeKind: (shapeKind) => set({ shapeKind }),

    assetLibrary: [],
    loadAssetLibrary: async () => {
      try {
        const assetLibrary = await studioApi.listAssets();
        set({ assetLibrary: assetLibrary.slice().reverse() });
      } catch (error) {
        notify(messageFromError(error));
      }
    },
    placeAsset: async (asset) => {
      try {
        await placeAssetLayer(asset);
      } catch (error) {
        notify(messageFromError(error));
      }
    },

    deleteSelected: async () => {
      const page = activePage(get());
      const ids = get().selectedIds.filter((id) => !page?.layers[id]?.locked);
      if (!ids.length) return;
      await runCommands([{ type: 'layer.delete', pageId: page?.id, layerIds: ids }], []);
    },

    duplicateSelected: async () => {
      const ids = get().selectedIds;
      if (!ids.length) return;
      const newIds = ids.map(() => crypto.randomUUID());
      await runCommands([{ type: 'layer.duplicate', pageId: get().activePageId ?? undefined, layerIds: ids, newIds, offset: 20 }], newIds);
    },

    reorderSelected: async (direction) => {
      const { envelope, selectedIds } = get();
      if (!envelope || !selectedIds.length) return;
      const page = activePage(get());
      if (!page) return;
      const order = page.layerOrder;
      const indices = selectedIds.map((id) => order.indexOf(id)).filter((index) => index >= 0);
      if (!indices.length) return;
      const min = Math.min(...indices);
      const max = Math.max(...indices);
      const toIndex = direction === 'front' ? order.length
        : direction === 'forward' ? Math.min(order.length, max + 2)
          : direction === 'backward' ? Math.max(0, min - 1)
            : 0;
      await runCommands([{ type: 'layer.reorder', pageId: page.id, layerIds: selectedIds, toIndex }]);
    },

    alignSelected: async (mode) => {
      const ids = get().selectedIds;
      if (!ids.length) return;
      await runCommands([{
        type: 'layer.align',
        pageId: get().activePageId ?? undefined,
        layerIds: ids,
        mode,
        relativeTo: ids.length === 1 ? 'canvas' : 'selection',
      }]);
    },

    nudgeSelected: async (dx, dy) => {
      const { selectedIds } = get();
      const page = activePage(get());
      if (!page) return;
      const commands: EditorCommand[] = selectedIds.flatMap((id) => {
        const layer = page.layers[id];
        if (!layer || layer.locked) return [];
        return [{ type: 'layer.patch' as const, pageId: page.id, layerId: id, patch: { x: layer.x + dx, y: layer.y + dy } }];
      });
      if (commands.length) await runCommands(commands);
    },

    undo: () => runHistory('undo'),
    redo: () => runHistory('redo'),

    copy: async () => {
      const { envelope, selectedIds } = get();
      if (!envelope || !selectedIds.length) return;
      set({ clipboardIds: selectedIds });
      const page = activePage(get());
      const layers = selectedIds.map((id) => page?.layers[id]).filter(Boolean) as Layer[];
      try {
        await navigator.clipboard.writeText(JSON.stringify({ type: 'layer-studio-layers', layers }));
      } catch {
        // Clipboard permission is optional; the in-memory clipboard still works.
      }
      notify(`${layers.length}個のレイヤーをコピーしました`);
    },

    paste: async () => {
      const { clipboardIds, envelope } = get();
      if (!envelope) return;
      const page = activePage(get());
      if (!page) return;
      let sourceIds = clipboardIds.filter((id) => page.layers[id]);
      if (!sourceIds.length) {
        try {
          const parsed = JSON.parse(await navigator.clipboard.readText()) as { type?: string; layers?: Layer[] };
          if (parsed.type === 'layer-studio-layers' && parsed.layers?.length) {
            const layers = parsed.layers.map((source) => ({
              ...source,
              id: crypto.randomUUID(),
              name: `${source.name} のコピー`,
              x: source.x + 20,
              y: source.y + 20,
              locked: false,
            })) as Layer[];
            await runCommands(layers.map((layer) => ({ type: 'layer.create' as const, pageId: page.id, layer })), layers.map((layer) => layer.id));
            return;
          }
        } catch {
          return;
        }
      }
      if (!sourceIds.length) return;
      const newIds = sourceIds.map(() => crypto.randomUUID());
      await runCommands([{ type: 'layer.duplicate', pageId: page.id, layerIds: sourceIds, newIds, offset: 20 }], newIds);
    },

    setActivePage: (activePageId) => set({ activePageId, selectedIds: [], tool: 'select' }),
    addPage: async () => {
      const source = activePage(get());
      if (!source) return;
      const page: DesignPage = { id: crypto.randomUUID(), name: `ページ ${get().envelope!.document.pages.length + 1}`, canvas: { ...source.canvas }, layerOrder: [], layers: {} };
      const result = await runCommands([{ type: 'page.create', page }]);
      if (result) set({ activePageId: page.id, selectedIds: [] });
    },
    duplicatePage: async (pageId) => {
      const source = get().envelope?.document.pages.find((page) => page.id === pageId);
      if (!source) return;
      const idMap = new Map(source.layerOrder.map((id) => [id, crypto.randomUUID()]));
      const page: DesignPage = {
        ...structuredClone(source), id: crypto.randomUUID(), name: `${source.name}のコピー`,
        layerOrder: source.layerOrder.map((id) => idMap.get(id)!),
        layers: Object.fromEntries(source.layerOrder.map((id) => { const layer = structuredClone(source.layers[id]!); layer.id = idMap.get(id)!; return [layer.id, layer]; })),
      };
      const index = get().envelope!.document.pages.findIndex((candidate) => candidate.id === pageId) + 1;
      const result = await runCommands([{ type: 'page.create', page, index }]);
      if (result) set({ activePageId: page.id, selectedIds: [] });
    },
    deletePage: async (pageId) => {
      const pages = get().envelope?.document.pages;
      if (!pages || pages.length <= 1) { notify('最後のページは削除できません'); return; }
      const index = pages.findIndex((page) => page.id === pageId);
      const nextId = pages[index + 1]?.id ?? pages[index - 1]?.id ?? pages[0]!.id;
      const result = await runCommands([{ type: 'page.delete', pageId }]);
      if (result) set({ activePageId: nextId, selectedIds: [] });
    },
    reorderPage: async (pageId, toIndex) => { await runCommands([{ type: 'page.reorder', pageId, toIndex }]); },

    setSelectedIds: (selectedIds) => set({ selectedIds, rightTab: selectedIds.length ? 'properties' : get().rightTab }),
    setTool: (tool) => set({ tool }),
    setZoom: (zoom) => set({ zoom: clamp(zoom, 0.1, 2) }),
    setRightTab: (rightTab) => set({ rightTab, rightPanelOpen: true }),
    toggleRightPanel: () => set((state) => ({ rightPanelOpen: !state.rightPanelOpen })),
    setTheme: (theme) => {
      set({ theme });
      saveSettings({ ...get(), theme });
    },
    toggleTransparency: () => {
      const reduceTransparency = !get().reduceTransparency;
      set({ reduceTransparency });
      saveSettings({ ...get(), reduceTransparency });
    },
  };
});
