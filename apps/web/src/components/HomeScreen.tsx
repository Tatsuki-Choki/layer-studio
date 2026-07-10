import { useEffect, useRef, useState } from 'react';
import { ArrowRightIcon, AutoThemeIcon, ImportIcon, MoonIcon, PlusIcon, SlidersIcon, SparkIcon, SunIcon, TrashIcon } from './icons';
import { studioApi } from '../lib/api';
import { readableDate } from '../lib/model';
import { useEditorStore, type ThemeMode } from '../store/editor-store';

const presets = [
  { name: '正方形', detail: '1080 × 1080', width: 1080, height: 1080, className: 'preset-square' },
  { name: 'Instagramフィード', detail: '1080 × 1350', width: 1080, height: 1350, className: 'preset-feed' },
  { name: 'ストーリー', detail: '1080 × 1920', width: 1080, height: 1920, className: 'preset-story' },
  { name: '横長', detail: '1920 × 1080', width: 1920, height: 1080, className: 'preset-wide' },
  { name: 'YouTubeサムネイル', detail: '1280 × 720', width: 1280, height: 720, className: 'preset-thumb' },
];

export function HomeScreen() {
  const recent = useEditorStore((state) => state.recent);
  const loading = useEditorStore((state) => state.loading);
  const bootstrap = useEditorStore((state) => state.bootstrap);
  const createDocument = useEditorStore((state) => state.createDocument);
  const openDocument = useEditorStore((state) => state.openDocument);
  const importFile = useEditorStore((state) => state.importFile);
  const theme = useEditorStore((state) => state.theme);
  const setTheme = useEditorStore((state) => state.setTheme);
  const reduceTransparency = useEditorStore((state) => state.reduceTransparency);
  const toggleTransparency = useEditorStore((state) => state.toggleTransparency);
  const deleteDocument = useEditorStore((state) => state.deleteDocument);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [width, setWidth] = useState(1200);
  const [height, setHeight] = useState(900);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { void bootstrap(); }, [bootstrap]);

  return (
    <main className="home-shell">
      <header className="home-header glass-panel">
        <a className="brand" href="/" aria-label="Layer Studio ホーム">
          <span><strong>Layer Studio</strong><small>LOCAL DESIGN SPACE</small></span>
        </a>
        <div className="home-actions">
          <button className="icon-button" onClick={() => setSettingsOpen((value) => !value)} aria-label="表示設定"><SlidersIcon size={18} /></button>
          <button className="glass-button" onClick={() => fileRef.current?.click()}><ImportIcon size={16} />読み込む</button>
          <input ref={fileRef} hidden type="file" accept="application/json,image/png,image/jpeg,image/webp" onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void importFile(file);
            event.currentTarget.value = '';
          }} />
        </div>
        {settingsOpen && (
          <div className="settings-popover glass-panel">
            <p className="eyebrow">外観</p>
            <div className="segmented" aria-label="テーマ">
              {(['system', 'light', 'dark'] as ThemeMode[]).map((mode) => (
                <button key={mode} className={theme === mode ? 'active' : ''} onClick={() => setTheme(mode)}>
                  {mode === 'light' ? <SunIcon size={14} /> : mode === 'dark' ? <MoonIcon size={14} /> : <AutoThemeIcon size={14} />}
                  {mode === 'system' ? '自動' : mode === 'light' ? '明るい' : '暗い'}
                </button>
              ))}
            </div>
            <label className="toggle-row"><span>透明度を下げる<small>Glassを不透明にします</small></span><input className="macos-switch" type="checkbox" checked={reduceTransparency} onChange={toggleTransparency} /></label>
          </div>
        )}
      </header>

      <section className="create-section">
        <div className="section-heading"><div><p className="eyebrow">新規キャンバス</p><h2>何をつくりますか？</h2></div></div>
        <div className="preset-grid">
          {presets.map((preset) => (
            <button key={preset.name} className="preset-card glass-panel" onClick={() => void createDocument({ name: `${preset.name}デザイン`, width: preset.width, height: preset.height })}>
              <span className={`preset-visual ${preset.className}`}><i /></span>
              <span><strong>{preset.name}</strong><small>{preset.detail}</small></span>
              <ArrowRightIcon size={18} />
            </button>
          ))}
          <button className="preset-card glass-panel custom-card" onClick={() => setCustomOpen(true)}>
            <span className="preset-visual preset-custom"><PlusIcon size={24} /></span>
            <span><strong>カスタム</strong><small>サイズを指定</small></span>
            <ArrowRightIcon size={18} />
          </button>
        </div>
      </section>

      <section className="recent-section">
        <div className="section-heading"><div><p className="eyebrow">最近の項目</p><h2>最近のデザイン</h2></div><span>{recent.length} 項目</span></div>
        {loading ? <div className="empty-state glass-panel">読み込んでいます…</div> : recent.length ? (
          <div className="recent-grid">
            {recent.map((document) => (
              <div className="recent-card" key={document.id}>
                <button className="recent-open" onClick={() => void openDocument(document.id)}>
                  <span className="recent-preview" style={{ '--preview-background': document.canvas.background } as React.CSSProperties}>
                    <img
                      src={studioApi.exportUrl(document.id, 'png', 1, document.firstPageId)}
                      alt={`${document.name}のサムネイル`}
                      loading="lazy"
                    />
                  </span>
                  <span className="recent-meta"><strong>{document.name}</strong><small>{document.pageCount}ページ · {document.canvas.width} × {document.canvas.height} · {readableDate(document.updatedAt)}</small></span>
                </button>
                <button className="recent-delete" aria-label={`${document.name}を削除`} onClick={() => setDeleteTarget({ id: document.id, name: document.name })}><TrashIcon size={14} /></button>
              </div>
            ))}
          </div>
        ) : <div className="empty-state glass-panel"><SparkIcon size={22} /><strong>最初のキャンバスを開きましょう</strong><span>上のプリセットから、数秒で始められます。</span></div>}
      </section>

      {deleteTarget && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setDeleteTarget(null)}>
          <div className="modal-card glass-panel confirm-card" role="alertdialog" aria-label="デザインの削除" onMouseDown={(event) => event.stopPropagation()}>
            <p className="eyebrow">デザインの削除</p>
            <h2>「{deleteTarget.name}」を削除しますか？</h2>
            <p className="confirm-note">この操作は取り消せません。書き出したファイルには影響しません。</p>
            <div className="modal-actions">
              <button type="button" className="glass-button" onClick={() => setDeleteTarget(null)}>キャンセル</button>
              <button type="button" className="danger-button" onClick={() => { void deleteDocument(deleteTarget.id); setDeleteTarget(null); }}>削除する</button>
            </div>
          </div>
        </div>
      )}

      {customOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setCustomOpen(false)}>
          <form className="modal-card glass-panel" onMouseDown={(event) => event.stopPropagation()} onSubmit={(event) => {
            event.preventDefault();
            setCustomOpen(false);
            void createDocument({ name: 'カスタムデザイン', width, height });
          }}>
            <p className="eyebrow">カスタムサイズ</p><h2>サイズを決める</h2>
            <div className="size-inputs"><label>幅<input type="number" min="1" max="32768" value={width} onChange={(event) => setWidth(Number(event.target.value))} /></label><span>×</span><label>高さ<input type="number" min="1" max="32768" value={height} onChange={(event) => setHeight(Number(event.target.value))} /></label></div>
            <div className="modal-actions"><button type="button" className="glass-button" onClick={() => setCustomOpen(false)}>キャンセル</button><button className="primary-button">作成する<ArrowRightIcon size={16} /></button></div>
          </form>
        </div>
      )}
    </main>
  );
}
