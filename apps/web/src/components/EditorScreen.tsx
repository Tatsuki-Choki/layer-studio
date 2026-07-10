import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
  AlignStartHorizontal, AlignStartVertical, ArrowDownToLine, ArrowLeft, ArrowUpToLine,
  BringToFront, ChevronDown, Circle, Copy, Download, Eye, EyeOff, Focus, Hand,
  ImagePlus, Layers3, LayoutPanelTop, Lock, Menu, Minus, MousePointer2, MoreHorizontal,
  Redo2, RectangleHorizontal, RotateCw, Settings2, Sparkles, Trash2, Type, Undo2,
  Unlock, X,
} from 'lucide-react';
import type { AlignmentMode, Layer } from '@layer-studio/core';
import { CanvasStage } from './CanvasStage';
import { layerColor, LAYER_LABELS } from '../lib/model';
import { studioApi } from '../lib/api';
import { useEditorStore, type EditorTool } from '../store/editor-store';

const tools: Array<{ id: EditorTool; label: string; icon: ReactNode; shortcut: string }> = [
  { id: 'select', label: '選択', icon: <MousePointer2 />, shortcut: 'V' },
  { id: 'hand', label: '移動', icon: <Hand />, shortcut: 'H' },
  { id: 'text', label: 'テキスト', icon: <Type />, shortcut: 'T' },
  { id: 'rectangle', label: '長方形', icon: <RectangleHorizontal />, shortcut: 'R' },
  { id: 'ellipse', label: '楕円', icon: <Circle />, shortcut: 'E' },
  { id: 'line', label: '線', icon: <Minus />, shortcut: 'L' },
];

export function EditorScreen() {
  const envelope = useEditorStore((state) => state.envelope)!;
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
  const [exportOpen, setExportOpen] = useState(false);
  const [title, setTitle] = useState(envelope.document.name);
  const imageInput = useRef<HTMLInputElement>(null);
  const uploadImage = useEditorStore((state) => state.uploadImage);

  useEffect(() => setTitle(envelope.document.name), [envelope.document.name]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.matches('input, textarea, select, [contenteditable="true"]')) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); void (event.shiftKey ? redo() : undo()); return; }
      if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); void redo(); return; }
      if (mod && event.key.toLowerCase() === 'd') { event.preventDefault(); void duplicateSelected(); return; }
      if (mod && event.key.toLowerCase() === 'c') { event.preventDefault(); void copy(); return; }
      if (mod && event.key.toLowerCase() === 'v') { event.preventDefault(); void paste(); return; }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void deleteSelected(); return; }
      const nudge = event.shiftKey ? 10 : 1;
      if (event.key === 'ArrowLeft') { event.preventDefault(); void nudgeSelected(-nudge, 0); return; }
      if (event.key === 'ArrowRight') { event.preventDefault(); void nudgeSelected(nudge, 0); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); void nudgeSelected(0, -nudge); return; }
      if (event.key === 'ArrowDown') { event.preventDefault(); void nudgeSelected(0, nudge); return; }
      const shortcut: Record<string, EditorTool> = { v: 'select', h: 'hand', t: 'text', r: 'rectangle', e: 'ellipse', l: 'line' };
      if (shortcut[event.key.toLowerCase()]) setTool(shortcut[event.key.toLowerCase()]!);
      if (event.key === 'Escape') useEditorStore.getState().setSelectedIds([]);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [copy, deleteSelected, duplicateSelected, nudgeSelected, paste, redo, setTool, undo]);

  const saveTitle = () => {
    const clean = title.trim();
    if (clean && clean !== envelope.document.name) void applyCommands([{ type: 'document.patch', patch: { name: clean } }]);
    else setTitle(envelope.document.name);
  };

  return (
    <main className="editor-shell">
      <header className="editor-topbar glass-panel">
        <div className="traffic-controls" aria-label="ウィンドウ操作">
          <button className="traffic red" onClick={() => void goHome()} aria-label="ホームへ戻る" />
          <button className="traffic yellow" onClick={toggleRightPanel} aria-label="パネル切替" />
          <button className="traffic green" onClick={() => void document.documentElement.requestFullscreen?.()} aria-label="フルスクリーン" />
        </div>
        <button className="back-button" onClick={() => void goHome()}><ArrowLeft size={17} /><span>ホーム</span></button>
        <div className="document-title"><Sparkles size={15} /><input value={title} onChange={(event) => setTitle(event.target.value)} onBlur={saveTitle} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} aria-label="文書名" /></div>
        <div className="history-controls">
          <button className="icon-button" onClick={() => void undo()} aria-label="取り消す"><Undo2 size={17} /></button>
          <button className="icon-button" onClick={() => void redo()} aria-label="やり直す"><Redo2 size={17} /></button>
        </div>
        <div className="save-indicator"><i className={connected ? 'online' : ''} /><span>{saveState === 'saving' ? '保存中…' : saveState === 'error' ? '要確認' : '保存済み'}</span></div>
        <button className="icon-button" onClick={toggleRightPanel} aria-label="インスペクタ表示"><LayoutPanelTop size={18} /></button>
        <div className="export-wrap">
          <button className="primary-button compact" onClick={() => setExportOpen((value) => !value)}><Download size={16} />書き出す<ChevronDown size={14} /></button>
          {exportOpen && <ExportMenu documentId={envelope.document.id} onClose={() => setExportOpen(false)} />}
        </div>
      </header>

      <aside className="tool-rail glass-panel" aria-label="編集ツール">
        <div className="rail-brand"><Sparkles size={18} /></div>
        {tools.map((item) => <button key={item.id} className={`tool-button ${tool === item.id ? 'active' : ''}`} onClick={() => setTool(item.id)} title={`${item.label} (${item.shortcut})`}>{item.icon}<span>{item.label}</span></button>)}
        <span className="rail-divider" />
        <button className="tool-button" onClick={() => imageInput.current?.click()}><ImagePlus /><span>画像</span></button>
        <input ref={imageInput} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
          const file = event.target.files?.[0]; if (file) void uploadImage(file); event.currentTarget.value = '';
        }} />
      </aside>

      <section className="workspace" aria-label="キャンバスワークスペース">
        <div className="workspace-scroll">
          <div className="canvas-surround"><CanvasStage document={envelope.document} /></div>
        </div>
        <div className="zoom-control glass-panel"><button onClick={() => setZoom(zoom - 0.1)} aria-label="縮小">−</button><input type="range" min="10" max="200" value={Math.round(zoom * 100)} onChange={(event) => setZoom(Number(event.target.value) / 100)} /><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(zoom + 0.1)} aria-label="拡大">＋</button><button onClick={() => setZoom(Math.min(0.9, 720 / envelope.document.canvas.height))} aria-label="画面に合わせる"><Focus size={15} /></button></div>
      </section>

      {rightPanelOpen && <Inspector />}
      {!rightPanelOpen && <button className="reopen-inspector glass-panel" onClick={toggleRightPanel} aria-label="インスペクタを開く"><Menu size={18} /></button>}
      {selectedIds.length > 0 && <div className="selection-count">{selectedIds.length} layer{selectedIds.length > 1 ? 's' : ''}</div>}
    </main>
  );
}

function ExportMenu({ documentId, onClose }: { documentId: string; onClose: () => void }) {
  return <div className="export-menu glass-panel"><p className="eyebrow">EXPORT</p>{(['png', 'svg', 'json'] as const).map((format) => <a key={format} href={studioApi.exportUrl(documentId, format, format === 'png' ? 2 : 1)} download onClick={onClose}><span className={`format-badge ${format}`}>{format.toUpperCase()}</span><span><strong>{format === 'png' ? 'PNG画像 · 2×' : format === 'svg' ? 'SVGベクター' : 'Layer Studio JSON'}</strong><small>{format === 'json' ? '画像を含む編集可能形式' : '現在のアートボードを書き出し'}</small></span><Download size={15} /></a>)}</div>;
}

function Inspector() {
  const envelope = useEditorStore((state) => state.envelope)!;
  const selectedIds = useEditorStore((state) => state.selectedIds);
  const rightTab = useEditorStore((state) => state.rightTab);
  const setRightTab = useEditorStore((state) => state.setRightTab);
  const toggleRightPanel = useEditorStore((state) => state.toggleRightPanel);
  const selected = selectedIds.map((id) => envelope.document.layers[id]).filter(Boolean) as Layer[];
  return <aside className="inspector glass-panel">
    <div className="inspector-head"><div className="panel-tabs"><button className={rightTab === 'properties' ? 'active' : ''} onClick={() => setRightTab('properties')}><Settings2 size={15} />プロパティ</button><button className={rightTab === 'layers' ? 'active' : ''} onClick={() => setRightTab('layers')}><Layers3 size={15} />レイヤー</button></div><button className="icon-button tiny" onClick={toggleRightPanel}><X size={15} /></button></div>
    <div className="inspector-body">{rightTab === 'properties' ? <PropertiesPanel layers={selected} /> : <LayersPanel />}</div>
  </aside>;
}

function PropertiesPanel({ layers }: { layers: Layer[] }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const alignSelected = useEditorStore((state) => state.alignSelected);
  const duplicateSelected = useEditorStore((state) => state.duplicateSelected);
  const deleteSelected = useEditorStore((state) => state.deleteSelected);
  const reorderSelected = useEditorStore((state) => state.reorderSelected);
  if (!layers.length) return <div className="panel-empty"><MousePointer2 size={24} /><strong>レイヤーを選択</strong><span>キャンバスまたはレイヤー一覧から選択すると、ここで数値を編集できます。</span></div>;
  const layer = layers[0]!;
  const alignments: Array<[AlignmentMode, ReactNode, string]> = [
    ['left', <AlignStartVertical />, '左揃え'], ['horizontal-center', <AlignCenterVertical />, '左右中央'], ['right', <AlignEndVertical />, '右揃え'],
    ['top', <AlignStartHorizontal />, '上揃え'], ['vertical-center', <AlignCenterHorizontal />, '上下中央'], ['bottom', <AlignEndHorizontal />, '下揃え'],
  ];
  return <>
    <section className="property-section"><div className="property-title"><span className="layer-type-dot" style={{ background: layerColor(layer) }} /><div><small>{layers.length > 1 ? `${layers.length} LAYERS` : LAYER_LABELS[layer.type]}</small><strong>{layers.length > 1 ? '複数選択' : layer.name}</strong></div></div></section>
    <section className="property-section"><h3>配置</h3><div className="align-grid">{alignments.map(([mode, icon, label]) => <button key={mode} onClick={() => void alignSelected(mode)} title={label}>{icon}</button>)}</div><div className="field-grid two"><NumberField label="X" value={layer.x} disabled={layers.length > 1 || layer.locked} onCommit={(value) => void patchLayer(layer.id, { x: value })} /><NumberField label="Y" value={layer.y} disabled={layers.length > 1 || layer.locked} onCommit={(value) => void patchLayer(layer.id, { y: value })} /><NumberField label="W" value={layer.width} min={1} disabled={layers.length > 1 || layer.locked} onCommit={(value) => void patchLayer(layer.id, { width: value })} /><NumberField label="H" value={layer.height} min={1} disabled={layers.length > 1 || layer.locked} onCommit={(value) => void patchLayer(layer.id, { height: value })} /></div><NumberField label="回転" suffix="°" value={layer.rotation} disabled={layers.length > 1 || layer.locked} onCommit={(value) => void patchLayer(layer.id, { rotation: value })} /></section>
    {layers.length === 1 && <LayerStyle layer={layer} />}
    <section className="property-section"><h3>アレンジ</h3><div className="action-grid"><button onClick={() => void reorderSelected('front')}><BringToFront />最前面</button><button onClick={() => void reorderSelected('back')}><ArrowDownToLine />最背面</button><button onClick={() => void duplicateSelected()}><Copy />複製</button><button className="danger" onClick={() => void deleteSelected()}><Trash2 />削除</button></div></section>
  </>;
}

function LayerStyle({ layer }: { layer: Layer }) {
  const patchLayer = useEditorStore((state) => state.patchLayer);
  return <section className="property-section"><h3>スタイル</h3>
    {layer.type === 'text' && <><label className="textarea-field"><span>テキスト</span><textarea value={layer.text} disabled={layer.locked} onChange={(event) => void patchLayer(layer.id, { text: event.target.value })} /></label><div className="field-grid two"><NumberField label="サイズ" value={layer.fontSize} min={6} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { fontSize: value })} /><NumberField label="太さ" value={layer.fontWeight} min={100} max={900} step={100} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { fontWeight: value })} /></div><ColorField label="文字色" value={layer.fill} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { fill: value })} /></>}
    {(layer.type === 'rectangle' || layer.type === 'ellipse') && <><ColorField label="塗り" value={layer.fill} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { fill: value })} /><ColorField label="線" value={layer.stroke} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { stroke: value })} /><NumberField label="線幅" value={layer.strokeWidth} min={0} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { strokeWidth: value })} />{layer.type === 'rectangle' && <NumberField label="角丸" value={layer.cornerRadius} min={0} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { cornerRadius: value })} />}</>}
    {layer.type === 'line' && <><ColorField label="線" value={layer.stroke} disabled={layer.locked} onChange={(value) => void patchLayer(layer.id, { stroke: value })} /><NumberField label="線幅" value={layer.strokeWidth} min={1} disabled={layer.locked} onCommit={(value) => void patchLayer(layer.id, { strokeWidth: value })} /></>}
    <label className="range-field"><span>不透明度 <b>{Math.round(layer.opacity * 100)}%</b></span><input type="range" min="0" max="100" value={Math.round(layer.opacity * 100)} disabled={layer.locked} onChange={(event) => void patchLayer(layer.id, { opacity: Number(event.target.value) / 100 })} /></label>
  </section>;
}

function LayersPanel() {
  const envelope = useEditorStore((state) => state.envelope)!;
  const selectedIds = useEditorStore((state) => state.selectedIds);
  const setSelectedIds = useEditorStore((state) => state.setSelectedIds);
  const patchLayer = useEditorStore((state) => state.patchLayer);
  const applyCommands = useEditorStore((state) => state.applyCommands);
  const order = [...envelope.document.layerOrder].reverse();
  return <div className="layer-list" role="tree" aria-label="レイヤー一覧">{order.map((id) => {
    const layer = envelope.document.layers[id]!;
    const selected = selectedIds.includes(id);
    return <div key={id} role="treeitem" aria-selected={selected} draggable={!layer.locked} className={`layer-row ${selected ? 'selected' : ''} ${!layer.visible ? 'is-hidden' : ''}`} onClick={(event) => setSelectedIds(event.shiftKey ? Array.from(new Set([...selectedIds, id])) : [id])} onDragStart={(event) => event.dataTransfer.setData('text/layer-id', id)} onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
      event.preventDefault(); const movingId = event.dataTransfer.getData('text/layer-id'); if (!movingId || movingId === id) return;
      void applyCommands([{ type: 'layer.reorder', layerIds: [movingId], toIndex: envelope.document.layerOrder.indexOf(id) }], [movingId]);
    }}><span className="drag-handle">⠿</span><span className="layer-thumbnail" style={{ color: layerColor(layer) }}>{layer.type === 'text' ? <Type /> : layer.type === 'ellipse' ? <Circle /> : layer.type === 'line' ? <Minus /> : layer.type === 'image' ? <ImagePlus /> : <RectangleHorizontal />}</span><input value={layer.name} onClick={(event) => event.stopPropagation()} onChange={(event) => void patchLayer(id, { name: event.target.value || LAYER_LABELS[layer.type] })} aria-label={`${layer.name}の名前`} /><button onClick={(event) => { event.stopPropagation(); void patchLayer(id, { visible: !layer.visible }); }} aria-label={layer.visible ? '非表示にする' : '表示する'}>{layer.visible ? <Eye /> : <EyeOff />}</button><button onClick={(event) => { event.stopPropagation(); void patchLayer(id, { locked: !layer.locked }); }} aria-label={layer.locked ? 'ロック解除' : 'ロック'}>{layer.locked ? <Lock /> : <Unlock />}</button></div>;
  })}{!order.length && <div className="panel-empty"><Layers3 size={23} /><strong>まだレイヤーがありません</strong><span>左のツールから追加してください。</span></div>}</div>;
}

function NumberField({ label, value, onCommit, min, max, step = 1, suffix, disabled }: { label: string; value: number; onCommit: (value: number) => void; min?: number; max?: number; step?: number; suffix?: string; disabled?: boolean }) {
  const [draft, setDraft] = useState(String(Math.round(value * 100) / 100));
  useEffect(() => setDraft(String(Math.round(value * 100) / 100)), [value]);
  const commit = () => { const parsed = Number(draft); if (Number.isFinite(parsed)) onCommit(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed))); else setDraft(String(value)); };
  return <label className="number-field"><span>{label}</span><input type="number" value={draft} min={min} max={max} step={step} disabled={disabled} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />{suffix && <i>{suffix}</i>}</label>;
}

function ColorField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return <label className="color-field"><span>{label}</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} disabled={disabled} onChange={(event) => onChange(event.target.value)} /><code>{value}</code></label>;
}
