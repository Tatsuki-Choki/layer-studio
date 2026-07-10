import type {
  AlignmentMode,
  CommandBatch,
  DocumentEnvelope,
  EditorCommand,
  Layer,
  LayerType,
} from '@layer-studio/core';
import { create } from 'zustand';
import { ApiError, studioApi, type DocumentSummary } from '../lib/api';
import { clamp, makeLayer } from '../lib/model';

export type EditorTool = 'select' | 'hand' | 'text' | 'rectangle' | 'ellipse' | 'line';
export type SaveState = 'idle' | 'saving' | 'saved' | 'error';
export type ThemeMode = 'system' | 'light' | 'dark';
export type RightPanelTab = 'properties' | 'layers';

type StudioState = {
  recent: DocumentSummary[];
  envelope: DocumentEnvelope | null;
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
  reduceMotion: boolean;
  toast: string | null;
  error: string | null;
  bootstrap: () => Promise<void>;
  createDocument: (input: { name?: string; width: number; height: number; background?: string }) => Promise<void>;
  openDocument: (id: string, updateHistory?: boolean) => Promise<void>;
  goHome: () => Promise<void>;
  importFile: (file: File) => Promise<void>;
  applyCommands: (commands: EditorCommand[], preferredSelection?: string[]) => Promise<DocumentEnvelope | undefined>;
  patchLayer: (layerId: string, patch: Record<string, unknown>) => Promise<void>;
  addLayer: (type: Exclude<LayerType, 'image'>, at?: { x: number; y: number }) => Promise<void>;
  uploadImage: (file: File) => Promise<void>;
  deleteSelected: () => Promise<void>;
  duplicateSelected: () => Promise<void>;
  reorderSelected: (direction: 'front' | 'forward' | 'backward' | 'back') => Promise<void>;
  alignSelected: (mode: AlignmentMode) => Promise<void>;
  nudgeSelected: (dx: number, dy: number) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  copy: () => Promise<void>;
  paste: () => Promise<void>;
  setSelectedIds: (ids: string[]) => void;
  setTool: (tool: EditorTool) => void;
  setZoom: (zoom: number) => void;
  setRightTab: (tab: RightPanelTab) => void;
  toggleRightPanel: () => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTransparency: () => void;
  toggleMotion: () => void;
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
      reduceMotion: boolean;
    }>;
    return {
      theme: parsed.theme ?? 'system',
      reduceTransparency: parsed.reduceTransparency ?? false,
      reduceMotion: parsed.reduceMotion ?? false,
    };
  } catch {
    return { theme: 'system' as const, reduceTransparency: false, reduceMotion: false };
  }
}

function saveSettings(state: Pick<StudioState, 'theme' | 'reduceTransparency' | 'reduceMotion'>) {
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

function cleanSelection(envelope: DocumentEnvelope, ids: string[]) {
  return ids.filter((id) => Boolean(envelope.document.layers[id]));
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
          selectedIds: cleanSelection(envelope, state.selectedIds),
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
          selectedIds: cleanSelection(envelope, preferredSelection ?? state.selectedIds),
        }));
        return envelope;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          const fresh = await studioApi.getDocument(current.document.id);
          set((state) => ({
            envelope: fresh,
            selectedIds: cleanSelection(fresh, state.selectedIds),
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

  const runHistory = (direction: 'undo' | 'redo') => enqueue(async () => {
    const current = get().envelope;
    if (!current) return;
    set({ saveState: 'saving' });
    try {
      const envelope = await studioApi.history(current.document.id, direction, clientId, current.revision);
      set((state) => ({
        envelope,
        selectedIds: cleanSelection(envelope, state.selectedIds),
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
    reduceMotion: initialSettings.reduceMotion,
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
        set({ envelope, selectedIds: [], loading: false, saveState: 'saved', tool: 'select' });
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
        set({ envelope, loading: false, saveState: 'saved', tool: 'select' });
        attachSocket(id);
      } catch (error) {
        set({ loading: false, error: messageFromError(error), envelope: null });
        notify(messageFromError(error));
      }
    },

    goHome: async () => {
      connectionGeneration += 1;
      closeSocket?.();
      closeSocket = undefined;
      window.history.pushState({}, '', '/');
      set({ envelope: null, selectedIds: [], connected: false, tool: 'select' });
      await get().bootstrap();
    },

    importFile: async (file) => {
      set({ loading: true });
      try {
        const envelope = await studioApi.importFile(file);
        window.history.pushState({}, '', `/document/${envelope.document.id}`);
        set({ envelope, selectedIds: [], loading: false, saveState: 'saved' });
        attachSocket(envelope.document.id);
      } catch (error) {
        set({ loading: false });
        notify(messageFromError(error));
      }
    },

    applyCommands: runCommands,

    patchLayer: async (layerId, patch) => {
      await runCommands([{ type: 'layer.patch', layerId, patch }]);
    },

    addLayer: async (type, at) => {
      const document = get().envelope?.document;
      if (!document) return;
      const layer = makeLayer(type, {
        x: at?.x ?? Math.max(40, (document.canvas.width - (type === 'ellipse' ? 240 : 360)) / 2),
        y: at?.y ?? Math.max(40, (document.canvas.height - (type === 'ellipse' ? 240 : 180)) / 2),
      });
      await runCommands([{ type: 'layer.create', layer }], [layer.id]);
      set({ tool: 'select', rightTab: 'properties' });
    },

    uploadImage: async (file) => {
      const document = get().envelope?.document;
      if (!document) return;
      if (file.size > 25 * 1024 * 1024) {
        notify('画像は25MB以下を選択してください');
        return;
      }
      set({ saveState: 'saving' });
      try {
        const asset = await studioApi.uploadAsset(file);
        const width = Math.min(asset.width, document.canvas.width * 0.7);
        const height = width * (asset.height / asset.width);
        const layer = makeLayer('image', {
          asset,
          width,
          height,
          x: (document.canvas.width - width) / 2,
          y: (document.canvas.height - height) / 2,
        });
        await runCommands([
          { type: 'asset.attach', asset },
          { type: 'layer.create', layer },
        ], [layer.id]);
        set({ rightTab: 'properties' });
      } catch (error) {
        set({ saveState: 'error' });
        notify(messageFromError(error));
      }
    },

    deleteSelected: async () => {
      const ids = get().selectedIds.filter((id) => !get().envelope?.document.layers[id]?.locked);
      if (!ids.length) return;
      await runCommands([{ type: 'layer.delete', layerIds: ids }], []);
    },

    duplicateSelected: async () => {
      const ids = get().selectedIds;
      if (!ids.length) return;
      const newIds = ids.map(() => crypto.randomUUID());
      await runCommands([{ type: 'layer.duplicate', layerIds: ids, newIds, offset: 20 }], newIds);
    },

    reorderSelected: async (direction) => {
      const { envelope, selectedIds } = get();
      if (!envelope || !selectedIds.length) return;
      const order = envelope.document.layerOrder;
      const indices = selectedIds.map((id) => order.indexOf(id)).filter((index) => index >= 0);
      if (!indices.length) return;
      const min = Math.min(...indices);
      const max = Math.max(...indices);
      const toIndex = direction === 'front' ? order.length
        : direction === 'forward' ? Math.min(order.length, max + 2)
          : direction === 'backward' ? Math.max(0, min - 1)
            : 0;
      await runCommands([{ type: 'layer.reorder', layerIds: selectedIds, toIndex }]);
    },

    alignSelected: async (mode) => {
      const ids = get().selectedIds;
      if (!ids.length) return;
      await runCommands([{
        type: 'layer.align',
        layerIds: ids,
        mode,
        relativeTo: ids.length === 1 ? 'canvas' : 'selection',
      }]);
    },

    nudgeSelected: async (dx, dy) => {
      const { envelope, selectedIds } = get();
      if (!envelope) return;
      const commands: EditorCommand[] = selectedIds.flatMap((id) => {
        const layer = envelope.document.layers[id];
        if (!layer || layer.locked) return [];
        return [{ type: 'layer.patch' as const, layerId: id, patch: { x: layer.x + dx, y: layer.y + dy } }];
      });
      if (commands.length) await runCommands(commands);
    },

    undo: () => runHistory('undo'),
    redo: () => runHistory('redo'),

    copy: async () => {
      const { envelope, selectedIds } = get();
      if (!envelope || !selectedIds.length) return;
      set({ clipboardIds: selectedIds });
      const layers = selectedIds.map((id) => envelope.document.layers[id]).filter(Boolean) as Layer[];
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
      let sourceIds = clipboardIds.filter((id) => envelope.document.layers[id]);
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
            await runCommands(layers.map((layer) => ({ type: 'layer.create' as const, layer })), layers.map((layer) => layer.id));
            return;
          }
        } catch {
          return;
        }
      }
      if (!sourceIds.length) return;
      const newIds = sourceIds.map(() => crypto.randomUUID());
      await runCommands([{ type: 'layer.duplicate', layerIds: sourceIds, newIds, offset: 20 }], newIds);
    },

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
    toggleMotion: () => {
      const reduceMotion = !get().reduceMotion;
      set({ reduceMotion });
      saveSettings({ ...get(), reduceMotion });
    },
  };
});
