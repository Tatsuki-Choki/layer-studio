import { useEffect, useRef, useState } from 'react';
import { ArrowRight, FileUp, Moon, Plus, Settings2, Sparkles, Sun, WandSparkles } from 'lucide-react';
import { studioApi } from '../lib/api';
import { readableDate } from '../lib/model';
import { useEditorStore, type ThemeMode } from '../store/editor-store';

const presets = [
  { name: '正方形', detail: '1080 × 1080', width: 1080, height: 1080, className: 'preset-square' },
  { name: 'ストーリー', detail: '1080 × 1920', width: 1080, height: 1920, className: 'preset-story' },
  { name: '横長', detail: '1920 × 1080', width: 1920, height: 1080, className: 'preset-wide' },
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
  const reduceMotion = useEditorStore((state) => state.reduceMotion);
  const toggleMotion = useEditorStore((state) => state.toggleMotion);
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
          <span className="brand-mark"><Sparkles size={18} /></span>
          <span><strong>Layer Studio</strong><small>LOCAL DESIGN SPACE</small></span>
        </a>
        <div className="home-actions">
          <button className="icon-button" onClick={() => setSettingsOpen((value) => !value)} aria-label="表示設定"><Settings2 size={18} /></button>
          <button className="glass-button" onClick={() => fileRef.current?.click()}><FileUp size={16} />読み込む</button>
          <input ref={fileRef} hidden type="file" accept="application/json,image/png,image/jpeg,image/webp" onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void importFile(file);
            event.currentTarget.value = '';
          }} />
        </div>
        {settingsOpen && (
          <div className="settings-popover glass-panel">
            <p className="eyebrow">APPEARANCE</p>
            <div className="segmented" aria-label="テーマ">
              {(['system', 'light', 'dark'] as ThemeMode[]).map((mode) => (
                <button key={mode} className={theme === mode ? 'active' : ''} onClick={() => setTheme(mode)}>
                  {mode === 'light' ? <Sun size={14} /> : mode === 'dark' ? <Moon size={14} /> : <WandSparkles size={14} />}
                  {mode === 'system' ? '自動' : mode === 'light' ? '明るい' : '暗い'}
                </button>
              ))}
            </div>
            <label className="toggle-row"><span>透明度を下げる<small>Glassを不透明にします</small></span><input type="checkbox" checked={reduceTransparency} onChange={toggleTransparency} /></label>
            <label className="toggle-row"><span>動きを減らす<small>拡大・弾性表現を停止</small></span><input type="checkbox" checked={reduceMotion} onChange={toggleMotion} /></label>
          </div>
        )}
      </header>

      <section className="home-hero">
        <div className="hero-copy">
          <p className="eyebrow"><span className="live-dot" />PRIVATE · LOCAL · LAYERED</p>
          <h1>アイデアを、<br /><em>触れられる形へ。</em></h1>
          <p>ブラウザの直感とCLIの精密さが、同じキャンバスで出会う。すべてのレイヤーはあなたのMacに保存されます。</p>
        </div>
        <div className="hero-orbit" aria-hidden="true">
          <div className="orbit-card card-back"><span /></div>
          <div className="orbit-card card-middle"><span>Layer 02</span></div>
          <div className="orbit-card card-front"><strong>Make<br />space.</strong><i /></div>
        </div>
      </section>

      <section className="create-section">
        <div className="section-heading"><div><p className="eyebrow">NEW CANVAS</p><h2>何をつくりますか？</h2></div></div>
        <div className="preset-grid">
          {presets.map((preset) => (
            <button key={preset.name} className="preset-card glass-panel" onClick={() => void createDocument({ name: `${preset.name}デザイン`, width: preset.width, height: preset.height })}>
              <span className={`preset-visual ${preset.className}`}><i /></span>
              <span><strong>{preset.name}</strong><small>{preset.detail}</small></span>
              <ArrowRight size={18} />
            </button>
          ))}
          <button className="preset-card glass-panel custom-card" onClick={() => setCustomOpen(true)}>
            <span className="preset-visual preset-custom"><Plus size={24} /></span>
            <span><strong>カスタム</strong><small>サイズを指定</small></span>
            <ArrowRight size={18} />
          </button>
        </div>
      </section>

      <section className="recent-section">
        <div className="section-heading"><div><p className="eyebrow">RECENT WORK</p><h2>最近のデザイン</h2></div><span>{recent.length} projects</span></div>
        {loading ? <div className="empty-state glass-panel">読み込んでいます…</div> : recent.length ? (
          <div className="recent-grid">
            {recent.map((document) => (
              <button className="recent-card" key={document.id} onClick={() => void openDocument(document.id)}>
                <span className="recent-preview" style={{ '--preview-background': document.canvas.background } as React.CSSProperties}>
                  <img
                    src={studioApi.exportUrl(document.id, 'png')}
                    alt={`${document.name}のサムネイル`}
                    loading="lazy"
                  />
                </span>
                <span className="recent-meta"><strong>{document.name}</strong><small>{document.canvas.width} × {document.canvas.height} · {readableDate(document.updatedAt)}</small></span>
              </button>
            ))}
          </div>
        ) : <div className="empty-state glass-panel"><Sparkles size={22} /><strong>最初のキャンバスを開きましょう</strong><span>上のプリセットから、数秒で始められます。</span></div>}
      </section>

      {customOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setCustomOpen(false)}>
          <form className="modal-card glass-panel" onMouseDown={(event) => event.stopPropagation()} onSubmit={(event) => {
            event.preventDefault();
            setCustomOpen(false);
            void createDocument({ name: 'カスタムデザイン', width, height });
          }}>
            <p className="eyebrow">CUSTOM CANVAS</p><h2>サイズを決める</h2>
            <div className="size-inputs"><label>幅<input type="number" min="1" max="32768" value={width} onChange={(event) => setWidth(Number(event.target.value))} /></label><span>×</span><label>高さ<input type="number" min="1" max="32768" value={height} onChange={(event) => setHeight(Number(event.target.value))} /></label></div>
            <div className="modal-actions"><button type="button" className="glass-button" onClick={() => setCustomOpen(false)}>キャンセル</button><button className="primary-button">作成する<ArrowRight size={16} /></button></div>
          </form>
        </div>
      )}
    </main>
  );
}
