import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlignBottomIcon, AlignCenterXIcon, AlignCenterYIcon, AlignLeftIcon, AlignRightIcon, AlignTopIcon,
  ArrowLeftIcon, BringFrontIcon, BrushIcon, ChevronDownIcon, CloseIcon, CopyIcon, CursorIcon, DistributeHorizontalIcon, DistributeVerticalIcon, EllipseIcon,
  ExportIcon, EyedropperIcon, EyeIcon, EyeOffIcon, FitIcon, GripIcon, HandIcon, ImageIcon, ImportIcon, LayersIcon, LineIcon,
  LockIcon, MinusIcon, PlusIcon, RectIcon, RedoIcon, ScissorsIcon, SendBackIcon, ShapesIcon, SidebarIcon,
  SlidersIcon, TextIcon, TrashIcon, UndoIcon, UnlockIcon,
} from './icons';
import { clipBaseFor, expandGroupedLayerIds, graphemeIndexFromCodeUnitOffset, hasImageAdjustments, remapTextMetadataForEdit, shapePoints, splitGraphemes, TEXT_LIMITS, type AlignmentMode, type BlendMode, type GradientStop, type ImageAdjustments, type Layer, type ShapeKind, type TextGradient } from '@layer-studio/core';
import { CanvasStage } from './CanvasStage';
import { pickColor } from '../lib/eyedropper';
import { clamp, FONT_LABELS, FONT_OPTIONS, layerColor, LAYER_LABELS, SHAPE_LABELS } from '../lib/model';
import { studioApi } from '../lib/api';
import { activePage, useEditorStore, type EditorTool } from '../store/editor-store';

/** input[type=color] に渡せる形へ正規化（不正値は黒）。全カラー入力共通。 */
const safeHex = (value: string) => (/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000');

const SHAPE_KINDS: ShapeKind[] = ['triangle', 'diamond', 'pentagon', 'hexagon', 'star', 'arrow'];

/**
 * ツールレールの祖先要素の overflow に一切依存しない配置。rail 右側に十分な余白があれば
 * トリガーの右に、なければ下に開く（狭い画面で横並びになるレールでも安全）。
 */
function anchoredFlyoutStyle(anchor: HTMLElement, width: number): CSSProperties {
  const rect = anchor.getBoundingClientRect();
  const margin = 10;
  if (rect.right + margin + width <= window.innerWidth - 8) {
    return { position: 'fixed', left: rect.right + margin, top: rect.top + rect.height / 2, transform: 'translateY(-50%)' };
  }
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  return { position: 'fixed', left, top: rect.bottom + margin };
}

const tools: Array<{ id: EditorTool; label: string; icon: ReactNode; shortcut: string }> = [
  { id: 'select', label: '選択', icon: <CursorIcon />, shortcut: 'V' },
  { id: 'hand', label: '移動', icon: <HandIcon />, shortcut: 'H' },
  { id: 'text', label: 'テキスト', icon: <TextIcon />, shortcut: 'T' },
  { id: 'rectangle', label: '長方形', icon: <RectIcon />, shortcut: 'R' },
  { id: 'ellipse', label: '楕円', icon: <EllipseIcon />, shortcut: 'E' },
  { id: 'line', label: '線', icon: <LineIcon />, shortcut: 'L' },
  { id: 'brush', label: 'ブラシ', icon: <BrushIcon />, shortcut: 'B' },
];

const ALIGN_ACTIONS: Array<{ mode: AlignmentMode; icon: ReactNode; label: string; minCount?: number }> = [
  { mode: 'left', icon: <AlignLeftIcon />, label: '左揃え' },
  { mode: 'horizontal-center', icon: <AlignCenterXIcon />, label: '左右中央' },
  { mode: 'right', icon: <AlignRightIcon />, label: '右揃え' },
  { mode: 'top', icon: <AlignTopIcon />, label: '上揃え' },
  { mode: 'vertical-center', icon: <AlignCenterYIcon />, label: '上下中央' },
  { mode: 'bottom', icon: <AlignBottomIcon />, label: '下揃え' },
  { mode: 'distribute-horizontal', icon: <DistributeHorizontalIcon />, label: '水平に等間隔', minCount: 3 },
  { mode: 'distribute-vertical', icon: <DistributeVerticalIcon />, label: '垂直に等間隔', minCount: 3 },
];

function alignActionTitle(action: (typeof ALIGN_ACTIONS)[number], selectedCount: number) {
  if (action.minCount && selectedCount < action.minCount) return `${action.label}（${action.minCount}個以上選択）`;
  if (!action.minCount && selectedCount === 1) return `${action.label}（キャンバス基準）`;
  return action.label;
}

function TopbarAlignControls() {
  const alignSelected = useEditorStore((state) => state.alignSelected);
  const selectedCount = useEditorStore((state) => state.selectedIds.length);
  const hasLocked = useEditorStore((state) => {
    const page = activePage(state);
    return state.selectedIds.some((id) => page?.layers[id]?.locked);
  });
  const renderButton = (action: (typeof ALIGN_ACTIONS)[number]) => (
    <button
      key={action.mode}
      className="icon-button"
      disabled={hasLocked || selectedCount < (action.minCount ?? 1)}
      title={alignActionTitle(action, selectedCount)}
      aria-label={action.label}
      onClick={() => void alignSelected(action.mode)}
    >{action.icon}</button>
  );
  return (
    <div className="align-controls" role="group" aria-label="整列と分布">
      {ALIGN_ACTIONS.filter((action) => !action.minCount).map(renderButton)}
      <span className="align-controls-divider" />
      {ALIGN_ACTIONS.filter((action) => action.minCount).map(renderButton)}
    </div>
  );
}

export function EditorScreen() {
  const envelope = useEditorStore((state) => state.envelope)!;
  const activePageId = useEditorStore((state) => state.activePageId)!;
  const page = activePage({ envelope, activePageId })!;
  const selectedIds = useEditorStore((state) => state.selectedIds);
  const tool = useEditorStore((state) => state.tool);
  const setTool = useEditorStore((state) => state.setTool);
  const goHome = useEditorStore((state) => state.goHome);
  const applyCommands = useEditorStore((state) => state.applyCommands);
  const undo = useEditorStore((state) => state.undo);
  const redo = useEditorStore((state) => state.redo);
  const deleteSelected = useEditorStore((state) => state.deleteSelected);
  const duplicateSelected = useEditorStore((state) => state.duplicateSelected);
  const copy = useEditorStore((state) => state.copy);
  const paste = useEditorStore((state) => state.paste);
  const nudgeSelected = useEditorStore((state) => state.nudgeSelected);
  const saveState = useEditorStore((state) => state.saveState);
  const connected = useEditorStore((state) => state.connected);
  const zoom = useEditorStore((state) => state.zoom);
  const setZoom = useEditorStore((state) => state.setZoom);
  const rightPanelOpen = useEditorStore((state) => state.rightPanelOpen);
  const toggleRightPanel = useEditorStore((state) => state.toggleRightPanel);
  const shapeKind = useEditorStore((state) => state.shapeKind);
  const setShapeKind = useEditorStore((state) => state.setShapeKind);
  const loadAssetLibrary = useEditorStore((state) => state.loadAssetLibrary);
  const [exportOpen, setExportOpen] = useState(false);
  const [shapeFlyoutOpen, setShapeFlyoutOpen] = useState(false);
  const [assetPanelOpen, setAssetPanelOpen] = useState(false);
  const [title, setTitle] = useState(envelope.document.name);
  const imageInput = useRef<HTMLInputElement>(null);
  const shapeButtonRef = useRef<HTMLButtonElement>(null);
  const imageButtonRef = useRef<HTMLButtonElement>(null);
  const uploadImage = useEditorStore((state) => state.uploadImage);
  const brushColor = useEditorStore((state) => state.brushColor);
  const brushWidth = useEditorStore((state) => state.brushWidth);
  const setBrushColor = useEditorStore((state) => state.setBrushColor);
  const setBrushWidth = useEditorStore((state) => state.setBrushWidth);

  useEffect(() => setTitle(envelope.document.name), [envelope.document.name]);
  useEffect(() => { if (tool !== 'shape') setShapeFlyoutOpen(false); }, [tool]);
  useEffect(() => {
    if (!shapeFlyoutOpen && !assetPanelOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setShapeFlyoutOpen(false);
      setAssetPanelOpen(false);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [shapeFlyoutOpen, assetPanelOpen]);

  const toggleAssetPanel = () => {
    setAssetPanelOpen((open) => {
      const next = !open;
      if (next) void loadAssetLibrary();
      return next;
    });
  };
  useEffect(() => {
    // Canva-compatible keyboard map (https://www.canva.com/ja_jp/help/canva-keyboard-shortcuts/)
    let spaceHeldTool: EditorTool | null = null;
    const isEditableTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement && target.matches('input, textarea, select, [contenteditable="true"]');
    const selectedTextLayers = (state: ReturnType<typeof useEditorStore.getState>) => {
      const page = activePage(state);
      if (!page) return [] as Array<Extract<Layer, { type: 'text' }>>;
      return state.selectedIds
        .map((id) => page.layers[id])
        .filter((layer): layer is Extract<Layer, { type: 'text' }> => layer?.type === 'text' && !layer.locked);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const state = useEditorStore.getState();
      const page = activePage(state);
      if (!page) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      // Space (hold): temporarily pan with the hand tool
      if (event.code === 'Space' && !mod) {
        event.preventDefault();
        if (!event.repeat && spaceHeldTool === null) {
          spaceHeldTool = state.tool;
          state.setTool('hand');
        }
        return;
      }

      if (mod) {
        if (key === 'z') { event.preventDefault(); void (event.shiftKey ? redo() : undo()); return; }
        if (key === 'y') { event.preventDefault(); void redo(); return; }
        if (key === 'd') { event.preventDefault(); void duplicateSelected(); return; }
        if (key === 'g') {
          event.preventDefault();
          void (event.shiftKey ? state.ungroupSelected() : state.groupSelected());
          return;
        }
        if (key === 'c') { event.preventDefault(); void copy(); return; }
        if (key === 'v') return; // ネイティブの paste イベントで処理（画像ペースト対応のため）
        if (key === 'a') { event.preventDefault(); state.setSelectedIds([...page.layerOrder]); return; }
        if (key === 's') { event.preventDefault(); state.notify('変更は自動保存されています'); return; }
        if (event.key === '=' || event.key === '+' || event.code === 'Equal') { event.preventDefault(); state.setZoom(state.zoom + 0.1); return; }
        if (event.key === '-' || event.code === 'Minus') { event.preventDefault(); state.setZoom(state.zoom - 0.1); return; }
        if (event.key === '0' || event.code === 'Digit0') { event.preventDefault(); state.setZoom(1); return; }
        if (event.key === ']' || event.code === 'BracketRight') { event.preventDefault(); void state.reorderSelected(event.altKey ? 'front' : 'forward'); return; }
        if (event.key === '[' || event.code === 'BracketLeft') { event.preventDefault(); void state.reorderSelected(event.altKey ? 'back' : 'backward'); return; }
        if (key === 'b') {
          const layers = selectedTextLayers(state);
          if (layers.length) {
            event.preventDefault();
            const makeBold = layers.some((layer) => layer.fontWeight < 600);
            void state.applyCommands(layers.map((layer) => ({
              type: 'layer.patch' as const, pageId: page.id, layerId: layer.id, patch: { fontWeight: makeBold ? 700 : 400 },
            })));
          }
          return;
        }
        return;
      }

      // Option + ←/→: letter-spacing (kerning) on selected text layers
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const layers = selectedTextLayers(state);
        if (layers.length) {
          event.preventDefault();
          const delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 2 : 0.5);
          void state.applyCommands(layers.map((layer) => ({
            type: 'layer.patch' as const,
            pageId: page.id,
            layerId: layer.id,
            patch: { letterSpacing: clamp(Math.round((layer.letterSpacing + delta) * 10) / 10, TEXT_LIMITS.letterSpacing.min, TEXT_LIMITS.letterSpacing.max) },
          })));
          return;
        }
      }

      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void deleteSelected(); return; }

      const nudge = event.shiftKey ? 10 : 1;
      if (event.key === 'ArrowLeft') { event.preventDefault(); void nudgeSelected(-nudge, 0); return; }
      if (event.key === 'ArrowRight') { event.preventDefault(); void nudgeSelected(nudge, 0); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); void nudgeSelected(0, -nudge); return; }
      if (event.key === 'ArrowDown') { event.preventDefault(); void nudgeSelected(0, nudge); return; }

      const shortcut: Record<string, EditorTool> = { v: 'select', h: 'hand', t: 'text', r: 'rectangle', e: 'ellipse', c: 'ellipse', l: 'line', b: 'brush' };
      if (shortcut[key]) { setTool(shortcut[key]!); return; }
      if (event.key === 'Escape') state.setSelectedIds([]);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space' && spaceHeldTool !== null) {
        useEditorStore.getState().setTool(spaceHeldTool);
        spaceHeldTool = null;
      }
    };

    // クリップボードの画像はそのまま画像レイヤーとして配置する
    const onPaste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const imageItem = [...(event.clipboardData?.items ?? [])].find((item) => item.type.startsWith('image/'));
      const file = imageItem?.getAsFile();
      event.preventDefault();
      if (file) {
        void useEditorStore.getState().uploadImage(file);
        return;
      }
      void paste();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('paste', onPaste);
    };
  }, [copy, deleteSelected, duplicateSelected, nudgeSelected, paste, redo, setTool, undo]);

  const saveTitle = () => {
    const clean = title.trim();
    if (clean && clean !== envelope.document.name) void applyCommands([{ type: 'document.patch', patch: { name: clean } }]);
    else setTitle(envelope.document.name);
  };

  return (
    <main className="editor-shell">
      <header className="editor-topbar glass-panel">
        <button className="back-button" onClick={() => void goHome()}><ArrowLeftIcon size={17} /><span>ホーム</span></button>
        <div className="document-title"><input value={title} onChange={(event) => setTitle(event.target.value)} onBlur={saveTitle} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} aria-label="文書名" /></div>
        <div className="history-controls">
          <button className="icon-button" onClick={() => void undo()} aria-label="取り消す"><UndoIcon size={17} /></button>
          <button className="icon-button" onClick={() => void redo()} aria-label="やり直す"><RedoIcon size={17} /></button>
        </div>
        <TopbarAlignControls />
        <div className="save-indicator"><i className={connected ? 'online' : ''} /><span>{saveState === 'saving' ? '保存中…' : saveState === 'error' ? '要確認' : '保存済み'}</span></div>
        <button className="icon-button" onClick={toggleRightPanel} aria-label="インスペクタ表示"><SidebarIcon size={18} /></button>
        <div className="export-wrap">
          <button className="primary-button compact" onClick={() => setExportOpen((value) => !value)}><ExportIcon size={16} />書き出す<ChevronDownIcon size={14} /></button>
          {exportOpen && <ExportMenu documentId={envelope.document.id} pageId={page.id} onClose={() => setExportOpen(false)} />}
        </div>
      </header>

      <aside className="tool-rail glass-panel" aria-label="編集ツール">
        {tools.map((item) => <button key={item.id} className={`tool-button ${tool === item.id ? 'active' : ''}`} onClick={() => setTool(item.id)} aria-label={item.label} title={`${item.label} (${item.shortcut})`}>{item.icon}</button>)}
        <button ref={shapeButtonRef} className={`tool-button ${tool === 'shape' ? 'active' : ''}`} onClick={() => setShapeFlyoutOpen((value) => !value)} aria-label="図形" title="図形">
          <ShapesIcon />
        </button>
        {shapeFlyoutOpen && shapeButtonRef.current && (
          <ShapeFlyout
            anchor={shapeButtonRef.current}
            activeShape={shapeKind}
            onPick={(kind) => { setShapeKind(kind); setTool('shape'); setShapeFlyoutOpen(false); }}
          />
        )}
        <span className="rail-divider" />
        <button ref={imageButtonRef} className={`tool-button ${assetPanelOpen ? 'active' : ''}`} onClick={toggleAssetPanel} aria-label="画像" title="画像">
          <ImageIcon />
        </button>
        {assetPanelOpen && imageButtonRef.current && (
          <AssetPanel anchor={imageButtonRef.current} onClose={() => setAssetPanelOpen(false)} onUploadClick={() => imageInput.current?.click()} />
        )}
        <input ref={imageInput} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
          const file = event.target.files?.[0]; if (file) void uploadImage(file); event.currentTarget.value = '';
        }} />
      </aside>

      <section className="workspace" aria-label="キャンバスワークスペース">
        {tool === 'brush' && <div className="brush-toolbar glass-panel" aria-label="ブラシ設定"><BrushIcon size={16} /><label><span>色</span><input type="color" aria-label="ブラシの色" value={safeHex(brushColor)} onChange={(event) => setBrushColor(event.target.value)} /></label><label className="brush-width"><span>太さ</span><input type="range" aria-label="ブラシの太さ" min="1" max="80" value={brushWidth} onChange={(event) => setBrushWidth(Number(event.target.value))} /><b>{Math.round(brushWidth)} px</b></label></div>}
        <div className="workspace-scroll">
          <div className="canvas-surround"><CanvasStage key={page.id} document={page} /></div>
        </div>
        <PageStrip />
        <div className="zoom-control glass-panel"><button onClick={() => setZoom(zoom - 0.1)} aria-label="縮小"><MinusIcon size={14} /></button><input type="range" min="10" max="200" value={Math.round(zoom * 100)} style={{ '--slider-fill': `${((Math.round(zoom * 100) - 10) / 190) * 100}%` } as React.CSSProperties} onChange={(event) => setZoom(Number(event.target.value) / 100)} /><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(zoom + 0.1)} aria-label="拡大"><PlusIcon size={14} /></button><button onClick={() => setZoom(Math.min(0.9, 720 / page.canvas.height))} aria-label="画面に合わせる"><FitIcon size={15} /></button></div>
      </section>

      {rightPanelOpen && <Inspector />}
      {!rightPanelOpen && <button className="reopen-inspector glass-panel" onClick={toggleRightPanel} aria-label="インスペクタを開く"><SidebarIcon size={18} /></button>}
      {selectedIds.length > 0 && <div className="selection-count">{selectedIds.length} layer{selectedIds.length > 1 ? 's' : ''}</div>}
    </main>
  );
}

function ExportMenu({ documentId, pageId, onClose }: { documentId: string; pageId: string; onClose: () => void }) {
  return <div className="export-menu glass-panel"><p className="eyebrow">書き出し</p>{(['png', 'svg', 'json'] as const).map((format) => <a key={format} href={studioApi.exportUrl(documentId, format, format === 'png' ? 2 : 1, format === 'json' ? undefined : pageId)} download onClick={onClose}><span className={`format-badge ${format}`}>{format.toUpperCase()}</span><span><strong>{format === 'png' ? '現在のページ · PNG 2×' : format === 'svg' ? '現在のページ · SVG' : '全ページ · Layer Studio JSON'}</strong><small>{format === 'json' ? '画像を含む編集可能形式' : '選択中のページを書き出し'}</small></span><ExportIcon size={15} /></a>)}</div>;
}

function ShapePreview({ kind }: { kind: ShapeKind }) {
  const points = shapePoints(kind, 26, 26, { pointCount: 5, innerRatio: 0.5 });
  return <svg viewBox="0 0 26 26" width="22" height="22" aria-hidden="true"><polygon points={points.map((point) => `${point.x},${point.y}`).join(' ')} fill="currentColor" /></svg>;
}

const SHAPE_FLYOUT_WIDTH = 176;
const ASSET_PANEL_WIDTH = 264;

function ShapeFlyout({ anchor, activeShape, onPick }: { anchor: HTMLElement; activeShape: ShapeKind; onPick: (kind: ShapeKind) => void }) {
  return createPortal(
    <div className="shape-flyout glass-panel" role="menu" aria-label="図形を選ぶ" style={anchoredFlyoutStyle(anchor, SHAPE_FLYOUT_WIDTH)}>
      <p className="eyebrow">図形</p>
      <div className="shape-grid">
        {SHAPE_KINDS.map((kind) => (
          <button key={kind} className={`shape-option ${activeShape === kind ? 'active' : ''}`} onClick={() => onPick(kind)} title={SHAPE_LABELS[kind]} aria-label={SHAPE_LABELS[kind]}>
            <ShapePreview kind={kind} />
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}

function AssetPanel({ anchor, onClose, onUploadClick }: { anchor: HTMLElement; onClose: () => void; onUploadClick: () => void }) {
  const assetLibrary = useEditorStore((state) => state.assetLibrary);
  const placeAsset = useEditorStore((state) => state.placeAsset);
  return createPortal(
    <div className="asset-panel glass-panel" role="menu" aria-label="画像を選ぶ" style={anchoredFlyoutStyle(anchor, ASSET_PANEL_WIDTH)}>
      <div className="asset-panel-head"><p className="eyebrow">画像</p><button className="icon-button tiny" onClick={onClose} aria-label="閉じる"><CloseIcon size={13} /></button></div>
      <button className="glass-button asset-upload-button" onClick={onUploadClick}><ImportIcon size={15} />アップロード</button>
      {assetLibrary.length ? (
        <div className="asset-grid">
          {assetLibrary.map((asset) => (
            <button key={asset.id} className="asset-thumb" onClick={() => void placeAsset(asset)} title={asset.name} aria-label={`${asset.name}を配置`}>
              <img src={studioApi.assetUrl(asset.id)} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      ) : <div className="asset-empty"><ImageIcon size={20} /><span>まだ画像がありません</span></div>}
    </div>,
    document.body,
  );
}

function PageStrip() {
  const envelope = useEditorStore((state) => state.envelope)!;
  const activePageId = useEditorStore((state) => state.activePageId)!;
  const setActivePage = useEditorStore((state) => state.setActivePage);
  const addPage = useEditorStore((state) => state.addPage);
  const duplicatePage = useEditorStore((state) => state.duplicatePage);
  const deletePage = useEditorStore((state) => state.deletePage);
  const reorderPage = useEditorStore((state) => state.reorderPage);
  return <nav className="page-strip glass-panel" aria-label="ページ一覧">
    <div className="page-strip-scroll">{envelope.document.pages.map((page, index) => <button
      key={page.id}
      className={`page-chip ${page.id === activePageId ? 'active' : ''}`}
      onClick={() => setActivePage(page.id)}
      draggable
      onDragStart={(event) => event.dataTransfer.setData('text/page-id', page.id)}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => { event.preventDefault(); const moving = event.dataTransfer.getData('text/page-id'); if (moving) void reorderPage(moving, index); }}
    ><span className="page-number">{index + 1}</span><span className="page-miniature" style={{ background: page.canvas.background }}><img src={studioApi.exportUrl(envelope.document.id, 'png', 1, page.id)} alt="" loading="lazy" /></span><span className="page-label">{page.name}</span></button>)}</div>
    <div className="page-actions"><button onClick={() => void addPage()} title="空白ページを追加"><PlusIcon size={15} /></button><button onClick={() => void duplicatePage(activePageId)} title="現在のページを複製"><CopyIcon size={14} /></button><button onClick={() => void deletePage(activePageId)} title="現在のページを削除" disabled={envelope.document.pages.length === 1}><TrashIcon size={14} /></button></div>
  </nav>;
}

function Inspector() {
  const envelope = useEditorStore((state) => state.envelope)!;
  const activePageId = useEditorStore((state) => state.activePageId)!;
  const page = activePage({ envelope, activePageId })!;
  const selectedIds = useEditorStore((state) => state.selectedIds);
  const rightTab = useEditorStore((state) => state.rightTab);
  const setRightTab = useEditorStore((state) => state.setRightTab);
  const toggleRightPanel = useEditorStore((state) => state.toggleRightPanel);
  const selected = selectedIds.map((id) => page.layers[id]).filter(Boolean) as Layer[];
  return <aside className="inspector glass-panel">
    <div className="inspector-head"><div className="panel-tabs"><button className={rightTab === 'properties' ? 'active' : ''} onClick={() => setRightTab('properties')}><SlidersIcon size={15} />プロパティ</button><button className={rightTab === 'layers' ? 'active' : ''} onClick={() => setRightTab('layers')}><LayersIcon size={15} />レイヤー</button></div><button className="icon-button tiny" onClick={toggleRightPanel}><CloseIcon size={15} /></button></div>
    <div className="inspector-body">{rightTab === 'properties' ? <PropertiesPanel layers={selected} /> : <LayersPanel />}</div>
  </aside>;
}

function PropertiesPanel({ layers }: { layers: Layer[] }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const alignSelected = useEditorStore((state) => state.alignSelected);
  const duplicateSelected = useEditorStore((state) => state.duplicateSelected);
  const groupSelected = useEditorStore((state) => state.groupSelected);
  const ungroupSelected = useEditorStore((state) => state.ungroupSelected);
  const deleteSelected = useEditorStore((state) => state.deleteSelected);
  const reorderSelected = useEditorStore((state) => state.reorderSelected);
  const envelope = useEditorStore((state) => state.envelope);
  const activePageId = useEditorStore((state) => state.activePageId);
  if (!layers.length) return <div className="panel-empty"><CursorIcon size={24} /><strong>レイヤーを選択</strong><span>キャンバスまたはレイヤー一覧から選択すると、ここで数値を編集できます。</span></div>;
  const layer = layers[0]!;
  const page = envelope && activePage({ envelope, activePageId });
  // クリップの基底（下の非クリップレイヤー）が無ければ ON にしても見た目が変わらないため無効化する。
  // すでに ON のものは基底が消えていても OFF に戻せるよう常に操作可能にしておく。
  const clipBase = layers.length === 1 && page ? clipBaseFor(page, layer.id) : undefined;
  const clipUnavailable = !layer.clipToBelow && !clipBase;
  return <>
    <section className="property-section"><div className="property-title"><span className="layer-type-dot" style={{ background: layerColor(layer) }} /><div><small>{layers.length > 1 ? `${layers.length} LAYERS` : LAYER_LABELS[layer.type]}</small><strong>{layers.length > 1 ? '複数選択' : layer.name}</strong></div></div></section>
    <section className="property-section"><h3>配置</h3><div className="align-grid">{ALIGN_ACTIONS.map((action) => <button key={action.mode} disabled={layers.length < (action.minCount ?? 1)} onClick={() => void alignSelected(action.mode)} title={alignActionTitle(action, layers.length)}>{action.icon}</button>)}</div><div className="field-grid two"><NumberField label="X" value={layer.x} disabled={layers.length > 1 || layer.locked} onCommit={(value) => void patchLayer(layer.id, { x: value })} /><NumberField label="Y" value={layer.y} disabled={layers.length > 1 || layer.locked} onCommit={(value) => void patchLayer(layer.id, { y: value })} /><NumberField label="W" value={layer.width} min={layer.type === 'path' || layer.type === 'line' ? 0 : 1} disabled={layers.length > 1 || layer.locked || (layer.type === 'path' && layer.pathBounds.width === 0)} onCommit={(value) => void patchLayer(layer.id, { width: value })} /><NumberField label="H" value={layer.height} min={layer.type === 'path' || layer.type === 'line' ? 0 : 1} disabled={layers.length > 1 || layer.locked || (layer.type === 'path' && layer.pathBounds.height === 0)} onCommit={(value) => void patchLayer(layer.id, { height: value })} /></div><NumberField label="回転" suffix="°" value={layer.rotation} disabled={layers.length > 1 || layer.locked} onCommit={(value) => void patchLayer(layer.id, { rotation: value })} /></section>
    {layers.length === 1 && <LayerStyle layer={layer} />}
    <section className="property-section"><h3>アレンジ</h3><div className="action-grid"><button onClick={() => void reorderSelected('front')}><BringFrontIcon />最前面</button><button onClick={() => void reorderSelected('back')}><SendBackIcon />最背面</button><button onClick={() => void duplicateSelected()}><CopyIcon />複製</button><button className="danger" onClick={() => void deleteSelected()}><TrashIcon />削除</button></div>{layers.length > 1 && <div className="group-action-grid"><button disabled={layers.some((item) => !!item.groupId || item.locked)} onClick={() => void groupSelected()}><LayersIcon size={14} />グループ化</button><button disabled={!layers.some((item) => !!item.groupId) || layers.some((item) => item.locked)} onClick={() => void ungroupSelected()}><CloseIcon size={14} />グループ解除</button></div>}{layers.length === 1 && <label className="style-head clip-head"><span>クリッピングマスク<small>{clipBase ? `「${clipBase.name}」の形で切り抜く` : '下のレイヤーの形で切り抜く'}</small></span><input className="macos-switch" type="checkbox" checked={!!layer.clipToBelow} disabled={layer.locked || clipUnavailable} onChange={() => void patchLayer(layer.id, { clipToBelow: !layer.clipToBelow })} /></label>}</section>
  </>;
}

function LayerStyle({ layer }: { layer: Layer }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const textSelection = useEditorStore((state) => state.textSelection);
  const setTextSelection = useEditorStore((state) => state.setTextSelection);
  const cutoutBusy = useEditorStore((state) => state.cutoutBusy);
  const cutoutSelected = useEditorStore((state) => state.cutoutSelected);
  return <section className="property-section"><h3>スタイル</h3>
    {layer.type === 'image' && <button className="cutout-button" disabled={cutoutBusy || layer.locked} onClick={() => void cutoutSelected()}><ScissorsIcon size={15} />{cutoutBusy ? '被写体を解析中…' : '被写体を切り抜く'}</button>}
    {layer.type === 'image' && <ImageCropPanel layer={layer} />}
    {layer.type === 'image' && <ImageOutlinePanel layer={layer} />}
    {layer.type === 'image' && <ImageAdjustPanel layer={layer} />}
    {layer.type === 'text' && <><label className="textarea-field"><span>テキスト</span><textarea
      value={layer.text}
      disabled={layer.locked}
      onChange={(event) => void patchLayer(layer.id, remapTextMetadataForEdit(layer, event.target.value))}
      onSelect={(event) => {
        const target = event.currentTarget;
        const start = graphemeIndexFromCodeUnitOffset(layer.text, target.selectionStart);
        const end = graphemeIndexFromCodeUnitOffset(layer.text, target.selectionEnd);
        setTextSelection({ layerId: layer.id, start, end });
      }}
    /></label><div className="field-grid two"><NumberField label="サイズ" value={layer.fontSize} min={6} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { fontSize: value })} /><NumberField label="太さ" value={layer.fontWeight} min={100} max={900} step={100} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { fontWeight: value })} /></div><ColorField label="文字色" value={layer.fill} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { fill: value })} />{textSelection?.layerId === layer.id && textSelection.end > textSelection.start && <TextRangeStylePanel layer={layer} start={textSelection.start} end={textSelection.end} />}<TextStylePanel layer={layer} /></>}
    {(layer.type === 'rectangle' || layer.type === 'ellipse') && <><ColorField label="塗り" value={layer.fill} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { fill: value })} /><ColorField label="線" value={layer.stroke} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { stroke: value })} /><NumberField label="線幅" value={layer.strokeWidth} min={0} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { strokeWidth: value })} />{layer.type === 'rectangle' && <NumberField label="角丸" value={layer.cornerRadius} min={0} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { cornerRadius: value })} />}</>}
    {layer.type === 'line' && <><ColorField label="線" value={layer.stroke} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { stroke: value })} /><NumberField label="線幅" value={layer.strokeWidth} min={1} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { strokeWidth: value })} /></>}
    {layer.type === 'path' && <PathStyleFields layer={layer} />}
    {layer.type === 'shape' && <><ColorField label="塗り" value={layer.fill} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { fill: value })} /><ColorField label="線" value={layer.stroke} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { stroke: value })} /><NumberField label="線幅" value={layer.strokeWidth} min={0} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { strokeWidth: value })} />{layer.shape === 'star' && <div className="field-grid two"><NumberField label="頂点数" value={layer.pointCount ?? 5} min={3} max={24} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { pointCount: Math.round(value) })} /><NumberField label="内径比" suffix="%" value={Math.round((layer.innerRatio ?? 0.5) * 100)} min={10} max={90} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { innerRatio: value / 100 })} /></div>}</>}
    <LayerEffectsPanel layer={layer} />
    <label className="range-field"><span>不透明度 <b>{Math.round(layer.opacity * 100)}%</b></span><input type="range" min="0" max="100" value={Math.round(layer.opacity * 100)} style={{ '--slider-fill': `${Math.round(layer.opacity * 100)}%` } as React.CSSProperties} disabled={layer.locked} onChange={(event) => void patchLayer(layer.id, { opacity: Number(event.target.value) / 100 })} /></label>
  </section>;
}

function PathStyleFields({ layer }: { layer: Extract<Layer, { type: 'path' }> }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const patch = (value: Record<string, unknown>) => void patchLayer(layer.id, value);
  return <>
    <ColorField label="線" value={layer.stroke} disabled={layer.locked} onChange={(value) => patch({ stroke: value })} />
    <NumberField label="線幅" value={layer.strokeWidth} min={0.5} max={200} disabled={layer.locked} onCommit={(value) => patch({ strokeWidth: value })} />
    <label className="style-head"><span>塗り</span><input className="macos-switch" type="checkbox" checked={layer.fill !== null} disabled={layer.locked} onChange={() => patch({ fill: layer.fill === null ? layer.stroke : null })} /></label>
    {layer.fill !== null && <ColorField label="塗り色" value={layer.fill} disabled={layer.locked} onChange={(value) => patch({ fill: value })} />}
    <div className="path-style-label">線端</div>
    <div className="mini-segmented" role="group" aria-label="線端">
      {(['butt', 'round', 'square'] as const).map((value) => <button key={value} className={layer.strokeLineCap === value ? 'active' : ''} disabled={layer.locked} onClick={() => patch({ strokeLineCap: value })}>{value === 'butt' ? 'フラット' : value === 'round' ? '丸' : '角'}</button>)}
    </div>
    <div className="path-style-label">線の角</div>
    <div className="mini-segmented" role="group" aria-label="線の角">
      {(['miter', 'round', 'bevel'] as const).map((value) => <button key={value} className={layer.strokeLineJoin === value ? 'active' : ''} disabled={layer.locked} onClick={() => patch({ strokeLineJoin: value })}>{value === 'miter' ? '尖り' : value === 'round' ? '丸' : '面取り'}</button>)}
    </div>
    {layer.fill !== null && <><div className="path-style-label">塗りルール</div><div className="mini-segmented cols-2" role="group" aria-label="塗りルール">
      <button className={layer.fillRule === 'nonzero' ? 'active' : ''} disabled={layer.locked} onClick={() => patch({ fillRule: 'nonzero' })}>標準</button>
      <button className={layer.fillRule === 'evenodd' ? 'active' : ''} disabled={layer.locked} onClick={() => patch({ fillRule: 'evenodd' })}>交互</button>
    </div></>}
  </>;
}

/** キャンバス編集中またはテキスト欄で選択した範囲だけ、色・太さを上書きする。 */
function TextRangeStylePanel({ layer, start, end }: {
  layer: Extract<Layer, { type: 'text' }>;
  start: number;
  end: number;
}) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const charStylesRef = useRef(layer.charStyles ?? {});
  useEffect(() => { charStylesRef.current = layer.charStyles ?? {}; }, [layer.charStyles]);
  const graphemes = splitGraphemes(layer.text);
  const indexes = Array.from({ length: Math.max(0, Math.min(end, graphemes.length) - start) }, (_, offset) => start + offset)
    .filter((index) => graphemes[index] !== '\n');
  if (!indexes.length) return null;
  const fills = indexes.map((index) => layer.charStyles?.[String(index)]?.fill ?? layer.fill);
  const weights = indexes.map((index) => layer.charStyles?.[String(index)]?.fontWeight ?? layer.fontWeight);
  const fill = fills.every((value) => value === fills[0]) ? fills[0]! : layer.fill;
  const weight = weights.every((value) => value === weights[0]) ? weights[0]! : layer.fontWeight;

  const update = (value: { fill?: string; fontWeight?: number }, reset = false) => {
    // 連続操作がサーバー応答より速くても、直前の変更を上書きしない。
    const charStyles = structuredClone(charStylesRef.current);
    indexes.forEach((index) => {
      const key = String(index);
      if (reset) {
        delete charStyles[key];
        return;
      }
      const next = { ...(charStyles[key] ?? {}) };
      if (value.fill !== undefined) {
        if (value.fill === layer.fill) delete next.fill;
        else next.fill = value.fill;
      }
      if (value.fontWeight !== undefined) {
        if (value.fontWeight === layer.fontWeight) delete next.fontWeight;
        else next.fontWeight = value.fontWeight;
      }
      if (Object.keys(next).length) charStyles[key] = next;
      else delete charStyles[key];
    });
    charStylesRef.current = charStyles;
    void patchLayer(layer.id, { charStyles });
  };

  return <div className="style-group text-range-style">
    <div className="style-head"><span>選択文字の書式<small>{start + 1}–{Math.min(end, graphemes.length)}文字目</small></span><button className="text-button" disabled={layer.locked} onClick={() => update({}, true)}>解除</button></div>
    <ColorField label="選択文字色" value={fill} disabled={layer.locked} onChange={(value) => update({ fill: value })} />
    <div className="field-grid"><NumberField label="選択文字の太さ" value={weight} min={100} max={900} step={100} disabled={layer.locked} onCommit={(value) => update({ fontWeight: Math.round(value / 100) * 100 })} /></div>
  </div>;
}

function LayersPanel() {
  const envelope = useEditorStore((state) => state.envelope)!;
  const activePageId = useEditorStore((state) => state.activePageId)!;
  const page = activePage({ envelope, activePageId })!;
  const selectedIds = useEditorStore((state) => state.selectedIds);
  const setSelectedIds = useEditorStore((state) => state.setSelectedIds);
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const applyCommands = useEditorStore((state) => state.applyCommands);
  const order = [...page.layerOrder].reverse();
  return <div className="layer-list" role="tree" aria-label="レイヤー一覧">{order.map((id) => {
    const layer = page.layers[id]!;
    const selected = selectedIds.includes(id);
    return <div key={id} role="treeitem" aria-selected={selected} draggable={!layer.locked} className={`layer-row ${selected ? 'selected' : ''} ${!layer.visible ? 'is-hidden' : ''} ${layer.clipToBelow ? 'clipped' : ''} ${layer.groupId ? 'is-grouped' : ''}`} onClick={(event) => setSelectedIds(event.shiftKey ? Array.from(new Set([...selectedIds, id])) : [id], { expandGroups: !(event.metaKey || event.ctrlKey), preserveTab: true })} onDragStart={(event) => event.dataTransfer.setData('text/layer-id', id)} onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
      event.preventDefault(); const movingId = event.dataTransfer.getData('text/layer-id'); if (!movingId || movingId === id) return;
      const movingIds = expandGroupedLayerIds(page, [movingId]);
      void applyCommands([{ type: 'layer.reorder', pageId: page.id, layerIds: movingIds, toIndex: page.layerOrder.indexOf(id) }], movingIds);
    }}><span className="drag-handle"><GripIcon size={12} /></span><span className="layer-thumbnail" style={{ color: layerColor(layer) }}>{layer.type === 'text' ? <TextIcon /> : layer.type === 'ellipse' ? <EllipseIcon /> : layer.type === 'line' ? <LineIcon /> : layer.type === 'path' ? <BrushIcon /> : layer.type === 'image' ? <ImageIcon /> : layer.type === 'shape' ? <ShapesIcon /> : <RectIcon />}</span>{layer.groupId && <span className="group-badge" title="グループ化済み" aria-label="グループ化済み">G</span>}<input value={layer.name} onClick={(event) => event.stopPropagation()} onChange={(event) => void patchLayer(id, { name: event.target.value || LAYER_LABELS[layer.type] })} aria-label={`${layer.name}の名前`} /><button onClick={(event) => { event.stopPropagation(); void patchLayer(id, { visible: !layer.visible }); }} aria-label={layer.visible ? '非表示にする' : '表示する'}>{layer.visible ? <EyeIcon /> : <EyeOffIcon />}</button><button onClick={(event) => { event.stopPropagation(); void patchLayer(id, { locked: !layer.locked }); }} aria-label={layer.locked ? 'ロック解除' : 'ロック'}>{layer.locked ? <LockIcon /> : <UnlockIcon />}</button></div>;
  })}{!order.length && <div className="panel-empty"><LayersIcon size={23} /><strong>まだレイヤーがありません</strong><span>左のツールから追加してください。</span></div>}</div>;
}

function FontFamilyField({ layer }: { layer: Extract<Layer, { type: 'text' }> }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const [draft, setDraft] = useState(layer.fontFamily);
  useEffect(() => setDraft(layer.fontFamily), [layer.fontFamily]);
  const commit = () => {
    const value = draft.trim();
    if (!value) setDraft(layer.fontFamily);
    else if (value !== layer.fontFamily) void patchLayer(layer.id, { fontFamily: value });
  };
  return <label className="font-family-field"><span>フォント<small>{FONT_LABELS[draft] ?? '端末に導入済みのCSSフォント名'}</small></span><input
    list="layer-studio-font-options"
    value={draft}
    disabled={layer.locked}
    onChange={(event) => setDraft(event.target.value)}
    onBlur={commit}
    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
  /><datalist id="layer-studio-font-options">{FONT_OPTIONS.map((family) => <option key={family} value={family}>{FONT_LABELS[family]}</option>)}</datalist></label>;
}

function TextStylePanel({ layer }: { layer: Extract<Layer, { type: 'text' }> }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const patch = (value: Record<string, unknown>) => void patchLayer(layer.id, value);
  const vertical = layer.writingMode === 'vertical';
  const strokes = layer.strokes ?? [];
  const gradient = layer.gradient;
  const glow = layer.outerGlow;
  return <>
    <FontFamilyField layer={layer} />
    <div className="mini-segmented" role="group" aria-label={vertical ? '縦書きの揃え' : 'テキストの揃え'}>
      {vertical
        ? (['top', 'center', 'bottom'] as const).map((mode) => (
          <button key={mode} className={(layer.verticalAlign ?? 'top') === mode ? 'active' : ''} disabled={layer.locked} onClick={() => patch({ verticalAlign: mode })}>{mode === 'top' ? '上揃え' : mode === 'center' ? '中央' : '下揃え'}</button>
        ))
        : (['left', 'center', 'right'] as const).map((mode) => (
          <button key={mode} className={layer.textAlign === mode ? 'active' : ''} disabled={layer.locked} onClick={() => patch({ textAlign: mode })}>{mode === 'left' ? '左揃え' : mode === 'center' ? '中央' : '右揃え'}</button>
        ))}
    </div>
    <label className="style-head"><span>縦書き</span><input className="macos-switch" type="checkbox" checked={vertical} disabled={layer.locked} onChange={() => patch({ writingMode: vertical ? 'horizontal' : 'vertical' })} /></label>

    <div className="style-group">
      <div className="style-head"><span>境界線</span><button className="icon-button tiny" aria-label="境界線を追加" disabled={layer.locked || strokes.length >= TEXT_LIMITS.maxStrokes} onClick={() => patch({ strokes: [...strokes, { color: '#1d1d1f', width: 2 }] })}><PlusIcon size={13} /></button></div>
      {strokes.map((stroke, index) => (
        <div className="stroke-row" key={index}>
          <input className="swatch-input" type="color" value={safeHex(stroke.color)} disabled={layer.locked} aria-label={`境界線${index + 1}の色`} onChange={(event) => patch({ strokes: strokes.map((item, cursor) => (cursor === index ? { ...item, color: event.target.value } : item)) })} />
          <EyedropperButton label={`境界線${index + 1}の色をスポイトで選択`} disabled={layer.locked} onPick={(value) => patch({ strokes: strokes.map((item, cursor) => (cursor === index ? { ...item, color: value } : item)) })} />
          <NumberField label="太さ" value={stroke.width} min={TEXT_LIMITS.strokeWidth.min} max={TEXT_LIMITS.strokeWidth.max} disabled={layer.locked} onCommit={(value) => patch({ strokes: strokes.map((item, cursor) => (cursor === index ? { ...item, width: value } : item)) })} />
          <button className="icon-button tiny" aria-label={`境界線${index + 1}を削除`} disabled={layer.locked} onClick={() => patch({ strokes: strokes.filter((_, cursor) => cursor !== index) })}><CloseIcon size={12} /></button>
        </div>
      ))}
    </div>

    <div className="style-group">
      <label className="style-head"><span>グラデーション</span><input className="macos-switch" type="checkbox" checked={!!gradient?.enabled} disabled={layer.locked} onChange={() => patch({ gradient: gradient?.enabled ? { ...gradient, enabled: false } : { enabled: true, angle: gradient?.angle ?? 90, stops: gradient?.stops ?? [{ offset: 0, color: layer.fill }, { offset: 1, color: '#0a84ff' }] } })} /></label>
      {gradient?.enabled && <>
        <GradientStopsEditor key={layer.id} gradient={gradient} disabled={layer.locked} onChange={(next) => patch({ gradient: next })} />
        <div className="field-grid" style={{ marginTop: 8 }}><NumberField label="角度" suffix="°" value={gradient.angle} min={-360} max={360} disabled={layer.locked} onCommit={(value) => patch({ gradient: { ...gradient, angle: value } })} /></div>
      </>}
    </div>

    <div className="style-group">
      <label className="style-head"><span>光彩（外側）</span><input className="macos-switch" type="checkbox" checked={!!glow?.enabled} disabled={layer.locked} onChange={() => patch({ outerGlow: glow?.enabled ? { ...glow, enabled: false } : { enabled: true, color: glow?.color ?? '#ffd60a', blur: glow?.blur ?? 12, opacity: glow?.opacity ?? 0.8 } })} /></label>
      {glow?.enabled && <>
        <ColorField label="色" value={glow.color} disabled={layer.locked} onChange={(value) => patch({ outerGlow: { ...glow, color: value } })} />
        <div className="field-grid" style={{ marginTop: 8 }}><NumberField label="サイズ" value={glow.blur} min={TEXT_LIMITS.effectBlur.min} max={TEXT_LIMITS.effectBlur.max} disabled={layer.locked} onCommit={(value) => patch({ outerGlow: { ...glow, blur: value } })} /></div>
        <DeferredOpacityRange value={glow.opacity} disabled={layer.locked} onCommit={(value) => patch({ outerGlow: { ...glow, opacity: value } })} />
      </>}
    </div>

  </>;
}

const GRADIENT_STOP_LIMITS = { min: 2, max: 32 } as const;

/** グラデーションのCSSプレビュー用に color-mix で不透明度を焼き込む（opacity省略時は1扱い） */
function gradientStopCss(stop: GradientStop): string {
  const opacity = stop.opacity ?? 1;
  if (opacity >= 1) return stop.color;
  return `color-mix(in srgb, ${stop.color} ${Math.round(opacity * 100)}%, transparent)`;
}

/** ストップ列エディタ：プレビューバー＋マーカー＋選択中ストップの色・位置・不透明度編集 */
function GradientStopsEditor({ gradient, disabled = false, onChange }: { gradient: TextGradient; disabled?: boolean; onChange: (next: TextGradient) => void }) {
  const stops = gradient.stops;
  const [selectedIndex, setSelectedIndex] = useState(0);
  const clampedIndex = Math.min(selectedIndex, stops.length - 1);
  const sorted = [...stops].sort((a, b) => a.offset - b.offset);
  const selected = stops[clampedIndex];

  /** ストップ配列を更新し、offset順に並べ替えた上で、編集対象だったストップを再選択する */
  const commit = (nextStops: GradientStop[], focusStop: GradientStop) => {
    const resorted = [...nextStops].sort((a, b) => a.offset - b.offset);
    const nextIndex = resorted.indexOf(focusStop);
    setSelectedIndex(nextIndex < 0 ? 0 : nextIndex);
    onChange({ ...gradient, stops: resorted });
  };

  const updateSelected = (patch: Partial<GradientStop>) => {
    if (!selected) return;
    const focusStop: GradientStop = {
      offset: patch.offset ?? selected.offset,
      color: patch.color ?? selected.color,
      opacity: patch.opacity !== undefined ? patch.opacity : selected.opacity,
    };
    commit(stops.map((stop, index) => (index === clampedIndex ? focusStop : stop)), focusStop);
  };

  const addStop = () => {
    if (!selected || stops.length >= GRADIENT_STOP_LIMITS.max) return;
    const sortedIndex = sorted.indexOf(selected);
    const neighbor = sorted[sortedIndex + 1] ?? sorted[sortedIndex - 1];
    const offset = neighbor ? (selected.offset + neighbor.offset) / 2 : selected.offset;
    const newStop: GradientStop = { offset: Math.min(1, Math.max(0, offset)), color: selected.color, opacity: selected.opacity };
    commit([...stops, newStop], newStop);
  };

  const deleteStop = () => {
    if (stops.length <= GRADIENT_STOP_LIMITS.min) return;
    const remaining = stops.filter((_, index) => index !== clampedIndex);
    const focusStop = remaining[Math.min(clampedIndex, remaining.length - 1)];
    if (!focusStop) return;
    commit(remaining, focusStop);
  };

  const barBackground = `linear-gradient(to right, ${sorted.map((stop) => `${gradientStopCss(stop)} ${stop.offset * 100}%`).join(', ')})`;

  return (
    <div className="gradient-stops-editor">
      <div className="gradient-bar" style={{ background: barBackground }}>
        {stops.map((stop, index) => (
          <button
            key={index}
            type="button"
            className={`gradient-stop-marker${index === clampedIndex ? ' active' : ''}`}
            style={{ left: `${stop.offset * 100}%`, background: safeHex(stop.color) }}
            aria-label={`ストップ${index + 1}を選択（${Math.round(stop.offset * 100)}%）`}
            disabled={disabled}
            onClick={() => setSelectedIndex(index)}
          />
        ))}
      </div>
      <div className="gradient-stop-toolbar">
        <span>ストップ {clampedIndex + 1} / {stops.length}</span>
        <button type="button" className="icon-button tiny" aria-label="ストップを追加" disabled={disabled || stops.length >= GRADIENT_STOP_LIMITS.max} onClick={addStop}><PlusIcon size={13} /></button>
        <button type="button" className="icon-button tiny" aria-label="ストップを削除" disabled={disabled || stops.length <= GRADIENT_STOP_LIMITS.min} onClick={deleteStop}><CloseIcon size={12} /></button>
      </div>
      {selected && <>
        <ColorField label="色" value={selected.color} disabled={disabled} onChange={(value) => updateSelected({ color: value })} />
        <div className="field-grid two" style={{ marginTop: 8 }}>
          <NumberField label="位置" suffix="%" value={Math.round(selected.offset * 100)} min={0} max={100} disabled={disabled} onCommit={(value) => updateSelected({ offset: clamp(value, 0, 100) / 100 })} />
          <NumberField label="不透明度" suffix="%" value={Math.round((selected.opacity ?? 1) * 100)} min={0} max={100} disabled={disabled} onCommit={(value) => updateSelected({ opacity: clamp(value, 0, 100) / 100 })} />
        </div>
      </>}
    </div>
  );
}

const BLEND_MODES: Array<{ value: BlendMode; label: string }> = [
  { value: 'normal', label: '通常' },
  { value: 'multiply', label: '乗算' },
  { value: 'screen', label: 'スクリーン' },
  { value: 'overlay', label: 'オーバーレイ' },
];

/** 全レイヤー共通の描画モードとドロップシャドウ。 */
function LayerEffectsPanel({ layer }: { layer: Layer }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const patch = (value: Record<string, unknown>) => void patchLayer(layer.id, value);
  const shadow = layer.dropShadow;
  const shadowRef = useRef(shadow);
  useEffect(() => { shadowRef.current = shadow; }, [shadow]);
  const patchShadow = (value: Partial<NonNullable<Layer['dropShadow']>>) => {
    const current = shadowRef.current ?? {
      enabled: false,
      color: '#000000',
      offsetX: 3,
      offsetY: 3,
      blur: 6,
      opacity: 0.5,
    };
    const next = { ...current, ...value };
    shadowRef.current = next;
    patch({ dropShadow: next });
  };
  return <>
    <div className="style-group">
      <label className="select-field">
        <span>描画モード</span>
        <select
          aria-label="描画モード"
          value={layer.blendMode ?? 'normal'}
          disabled={layer.locked}
          onChange={(event) => patch({ blendMode: event.target.value as BlendMode })}
        >
          {BLEND_MODES.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
        </select>
      </label>
    </div>
    <div className="style-group">
      <label className="style-head"><span>ドロップシャドウ</span><input className="macos-switch" type="checkbox" checked={!!shadow?.enabled} disabled={layer.locked} onChange={() => patchShadow({ enabled: !shadowRef.current?.enabled })} /></label>
      {shadow?.enabled && <>
        <ColorField label="色" value={shadow.color} disabled={layer.locked} onChange={(value) => patchShadow({ color: value })} />
        <div className="field-grid two" style={{ marginTop: 8 }}>
          <NumberField label="X" value={shadow.offsetX} min={TEXT_LIMITS.effectOffset.min} max={TEXT_LIMITS.effectOffset.max} disabled={layer.locked} onCommit={(value) => patchShadow({ offsetX: value })} />
          <NumberField label="Y" value={shadow.offsetY} min={TEXT_LIMITS.effectOffset.min} max={TEXT_LIMITS.effectOffset.max} disabled={layer.locked} onCommit={(value) => patchShadow({ offsetY: value })} />
        </div>
        <div className="field-grid"><NumberField label="ぼかし" value={shadow.blur} min={TEXT_LIMITS.effectBlur.min} max={TEXT_LIMITS.effectBlur.max} disabled={layer.locked} onCommit={(value) => patchShadow({ blur: value })} /></div>
        <DeferredOpacityRange value={shadow.opacity} disabled={layer.locked} onCommit={(value) => patchShadow({ opacity: value })} />
      </>}
    </div>
  </>;
}

const ADJUSTMENT_FIELDS: Array<{ key: keyof ImageAdjustments; label: string }> = [
  { key: 'brightness', label: '明るさ' },
  { key: 'contrast', label: 'コントラスト' },
  { key: 'saturation', label: '彩度' },
  { key: 'temperature', label: '色温度' },
];

/** フレームを満たす非破壊クロップ。元画像は変更せず、焦点とズームだけを保存する。 */
function ImageCropPanel({ layer }: { layer: Extract<Layer, { type: 'image' }> }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const crop = layer.crop;
  const patchCrop = (patch: Partial<NonNullable<typeof crop>>) => {
    const current = crop ?? { focalX: 0.5, focalY: 0.5, zoom: 1 };
    void patchLayer(layer.id, { crop: { ...current, ...patch } });
  };
  return (
    <div className="style-group">
      <label className="style-head"><span>フレームに合わせて切り抜く</span><input
        className="macos-switch"
        type="checkbox"
        checked={!!crop}
        disabled={layer.locked}
        onChange={() => void patchLayer(layer.id, { crop: crop ? null : { focalX: 0.5, focalY: 0.5, zoom: 1 } })}
      /></label>
      {crop && <>
        <CropSlider label="ズーム" value={Math.round(crop.zoom * 100)} min={100} max={1000} suffix="%" disabled={layer.locked} onCommit={(value) => patchCrop({ zoom: value / 100 })} />
        <CropSlider label="左右の焦点" value={Math.round(crop.focalX * 100)} min={0} max={100} suffix="%" disabled={layer.locked} onCommit={(value) => patchCrop({ focalX: value / 100 })} />
        <CropSlider label="上下の焦点" value={Math.round(crop.focalY * 100)} min={0} max={100} suffix="%" disabled={layer.locked} onCommit={(value) => patchCrop({ focalY: value / 100 })} />
        <button className="cutout-button subtle" disabled={layer.locked} onClick={() => void patchLayer(layer.id, { crop: { focalX: 0.5, focalY: 0.5, zoom: 1 } })}><UndoIcon size={13} />クロップを中央に戻す</button>
      </>}
    </div>
  );
}

function ImageOutlinePanel({ layer }: { layer: Extract<Layer, { type: 'image' }> }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const outline = layer.outline;
  return <div className="style-group">
    <label className="style-head"><span>ステッカー縁取り<small>透明部分の輪郭に沿って外側へ追加</small></span><input
      className="macos-switch"
      type="checkbox"
      checked={!!outline?.enabled}
      disabled={layer.locked}
      onChange={() => void patchLayer(layer.id, {
        outline: outline?.enabled
          ? { ...outline, enabled: false }
          : { enabled: true, color: outline?.color ?? '#ffffff', width: outline?.width ?? 12 },
      })}
    /></label>
    {outline?.enabled && <><ColorField label="縁取り色" value={outline.color} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { outline: { ...outline, color: value } })} /><div className="field-grid"><NumberField label="縁取り幅" value={outline.width} min={0.5} max={40} step={0.5} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { outline: { ...outline, width: value } })} /></div></>}
  </div>;
}

/** Lightroom 風レタッチ。値はレイヤーの adjustments に保存され、書き出しにも同じ補正が乗る。 */
function ImageAdjustPanel({ layer }: { layer: Extract<Layer, { type: 'image' }> }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const adjustments = layer.adjustments ?? {};
  return (
    <div className="style-group">
      <div className="style-head">
        <span>レタッチ</span>
        <button
          className="icon-button tiny"
          aria-label="レタッチをリセット"
          title="レタッチをリセット"
          disabled={layer.locked || !hasImageAdjustments(layer.adjustments)}
          onClick={() => void patchLayer(layer.id, { adjustments: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 } })}
        ><UndoIcon size={13} /></button>
      </div>
      {ADJUSTMENT_FIELDS.map(({ key, label }) => (
        <AdjustmentSlider
          key={key}
          label={label}
          value={adjustments[key] ?? 0}
          disabled={layer.locked}
          onCommit={(value) => void patchLayer(layer.id, { adjustments: { ...adjustments, [key]: value } })}
        />
      ))}
    </div>
  );
}

/** 不透明度（0〜1）のスライダー。ドラッグ中はローカル値、離した時にコミット（光彩・シャドウ用） */
function DeferredOpacityRange({ value, onCommit, disabled }: { value: number; onCommit: (value: number) => void; disabled?: boolean | undefined }) {
  const percent = Math.round(value * 100);
  const [draft, setDraft] = useState(percent);
  useEffect(() => setDraft(percent), [percent]);
  const commit = () => { if (draft !== percent) onCommit(draft / 100); };
  return (
    <label className="range-field">
      <span>不透明度 <b>{draft}%</b></span>
      <input
        type="range"
        min={0}
        max={100}
        value={draft}
        style={{ '--slider-fill': `${draft}%` } as React.CSSProperties}
        disabled={disabled}
        onChange={(event) => setDraft(Number(event.target.value))}
        onPointerUp={commit}
        onBlur={commit}
        onKeyUp={(event) => { if (event.key.startsWith('Arrow')) commit(); }}
      />
    </label>
  );
}

/** ドラッグ中はローカル値で表示し、離した時だけコミットする（サーバー往復と再描画を1回に抑える） */
function AdjustmentSlider({ label, value, onCommit, disabled }: { label: string; value: number; onCommit: (value: number) => void; disabled?: boolean | undefined }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  return (
    <label className="range-field adjust-field">
      <span>{label} <b>{draft > 0 ? `+${Math.round(draft)}` : Math.round(draft)}</b></span>
      <input
        type="range"
        min={-100}
        max={100}
        step={1}
        value={draft}
        aria-label={label}
        style={{ '--slider-fill': `${(draft + 100) / 2}%` } as React.CSSProperties}
        disabled={disabled}
        onChange={(event) => setDraft(Number(event.target.value))}
        onPointerUp={commit}
        onBlur={commit}
        onKeyUp={(event) => { if (event.key.startsWith('Arrow')) commit(); }}
      />
    </label>
  );
}

function CropSlider({ label, value, min, max, suffix, onCommit, disabled }: { label: string; value: number; min: number; max: number; suffix: string; onCommit: (value: number) => void; disabled?: boolean | undefined }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  const fill = ((draft - min) / Math.max(1, max - min)) * 100;
  return (
    <label className="range-field adjust-field">
      <span>{label} <b>{Math.round(draft)}{suffix}</b></span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={draft}
        aria-label={label}
        style={{ '--slider-fill': `${fill}%` } as React.CSSProperties}
        disabled={disabled}
        onChange={(event) => setDraft(Number(event.target.value))}
        onPointerUp={commit}
        onBlur={commit}
        onKeyUp={(event) => { if (event.key.startsWith('Arrow')) commit(); }}
      />
    </label>
  );
}

function NumberField({ label, value, onCommit, min, max, step = 1, suffix, disabled }: { label: string; value: number; onCommit: (value: number) => void; min?: number; max?: number; step?: number; suffix?: string; disabled?: boolean }) {
  const [draft, setDraft] = useState(String(Math.round(value * 100) / 100));
  useEffect(() => setDraft(String(Math.round(value * 100) / 100)), [value]);
  const commit = () => { const parsed = Number(draft); if (Number.isFinite(parsed)) onCommit(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed))); else setDraft(String(value)); };
  return <label className="number-field"><span>{label}</span><input type="number" value={draft} min={min} max={max} step={step} disabled={disabled} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />{suffix && <i>{suffix}</i>}</label>;
}

/** すべての色選択シーンに置くスポイト。画面（または編集キャンバス）から1色拾って onPick へ渡す。 */
function EyedropperButton({ label, onPick, disabled }: { label: string; onPick: (value: string) => void; disabled?: boolean | undefined }) {
  return (
    <button
      type="button"
      className="icon-button tiny eyedropper-button"
      aria-label={label}
      title="スポイトで色を拾う"
      disabled={disabled}
      onClick={() => void pickColor().then((color) => { if (color) onPick(color); })}
    >
      <EyedropperIcon size={13} />
    </button>
  );
}

function ColorField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return <label className="color-field"><span>{label}</span><input type="color" value={safeHex(value)} disabled={disabled} onChange={(event) => onChange(event.target.value)} /><EyedropperButton label={`${label}をスポイトで選択`} disabled={disabled} onPick={onChange} /><code>{value}</code></label>;
}
