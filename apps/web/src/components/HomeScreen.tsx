import { useEffect, useMemo, useRef, useState } from 'react';
import { ArchiveIcon, ArrowRightIcon, AutoThemeIcon, ImportIcon, MoonIcon, PencilIcon, PlusIcon, RestoreIcon, SlidersIcon, SparkIcon, SunIcon, TrashIcon } from './icons';
import { studioApi } from '../lib/api';
import { readableDate } from '../lib/model';
import { useEditorStore, type ThemeMode } from '../store/editor-store';

type HomeSort = 'updated' | 'created' | 'name';
const HOME_SORT_KEY = 'layer-studio-home-sort';

function persistedHomeSort(): HomeSort {
  const value = localStorage.getItem(HOME_SORT_KEY);
  return value === 'created' || value === 'name' ? value : 'updated';
}

const presets = [
  { name: '正方形', detail: '1080 × 1080', width: 1080, height: 1080, className: 'preset-square' },
  { name: 'Instagramフィード', detail: '1080 × 1350', width: 1080, height: 1350, className: 'preset-feed' },
  { name: 'ストーリー', detail: '1080 × 1920', width: 1080, height: 1920, className: 'preset-story' },
  { name: '横長', detail: '1920 × 1080', width: 1920, height: 1080, className: 'preset-wide' },
  { name: 'YouTubeサムネイル', detail: '1280 × 720', width: 1280, height: 720, className: 'preset-thumb' },
];

export function HomeScreen() {
  const recent = useEditorStore((state) => state.recent);
  const archived = useEditorStore((state) => state.archived);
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
  const deleteDocuments = useEditorStore((state) => state.deleteDocuments);
  const renameDocument = useEditorStore((state) => state.renameDocument);
  const archiveDocument = useEditorStore((state) => state.archiveDocument);
  const restoreDocument = useEditorStore((state) => state.restoreDocument);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: string; value: string } | null>(null);
  const [sort, setSort] = useState<HomeSort>(persistedHomeSort);
  const [showArchived, setShowArchived] = useState(false);
  const [archiveSelectionMode, setArchiveSelectionMode] = useState(false);
  const [selectedArchiveIds, setSelectedArchiveIds] = useState<string[]>([]);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [width, setWidth] = useState(1200);
  const [height, setHeight] = useState(900);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { void bootstrap(); }, [bootstrap]);
  useEffect(() => {
    const archivedIds = new Set(archived.map((document) => document.id));
    setSelectedArchiveIds((ids) => ids.filter((id) => archivedIds.has(id)));
  }, [archived]);

  const changeSort = (value: HomeSort) => {
    setSort(value);
    localStorage.setItem(HOME_SORT_KEY, value);
  };
  const commitRename = () => {
    if (renameTarget) void renameDocument(renameTarget.id, renameTarget.value);
    setRenameTarget(null);
  };
  const toggleArchiveSelection = (id: string) => {
    setSelectedArchiveIds((ids) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]);
  };
  const leaveArchiveSelection = () => {
    setArchiveSelectionMode(false);
    setSelectedArchiveIds([]);
  };
  const displayedDocuments = useMemo(() => {
    const list = [...(showArchived ? archived : recent)];
    if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    else if (sort === 'created') list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    else list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list;
  }, [showArchived, archived, recent, sort]);

  return (
    <main className="home-shell">
      <header className="home-header glass-panel">
        <a className="brand" href="/" aria-label="Layer Studio ホーム">
          <span><strong>Layer Studio</strong><small>LOCAL DESIGN SPACE</small></span>
        </a>
        <div className="home-actions">
          <button className="icon-button" onClick={() => setSettingsOpen((value) => !value)} aria-label="表示設定"><SlidersIcon size={18} /></button>
          <button className="glass-button" onClick={() => fileRef.current?.click()}><ImportIcon size={16} />読み込む</button>
          <input ref={fileRef} hidden type="file" accept="application/json,image/png,image/jpeg,image/webp,.psd,.psb" onChange={(event) => {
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
        <div className="section-heading">
          <div><p className="eyebrow">ライブラリ</p><h2>{showArchived ? 'アーカイブ' : '最近のデザイン'}</h2></div>
          <div className="library-heading-actions">
            <div className="home-list-tabs" role="group" aria-label="デザイン一覧">
              <button className={!showArchived ? 'active' : ''} onClick={() => { setShowArchived(false); leaveArchiveSelection(); }}>デザイン</button>
              <button className={showArchived ? 'active' : ''} onClick={() => setShowArchived(true)}>アーカイブ</button>
            </div>
            {showArchived && (archiveSelectionMode ? <>
              <button className="library-action" onClick={() => setSelectedArchiveIds(selectedArchiveIds.length === displayedDocuments.length ? [] : displayedDocuments.map((document) => document.id))}>
                {selectedArchiveIds.length === displayedDocuments.length ? '選択解除' : 'すべて選択'}
              </button>
              <button className="library-action danger" disabled={!selectedArchiveIds.length} onClick={() => setBulkDeleteOpen(true)}>{selectedArchiveIds.length}件を削除</button>
              <button className="library-action" onClick={leaveArchiveSelection}>完了</button>
            </> : <button className="library-action" disabled={!displayedDocuments.length} onClick={() => setArchiveSelectionMode(true)}>選択</button>)}
            <label className="home-sort">
              <span>並べ替え</span>
              <select value={sort} onChange={(event) => changeSort(event.target.value as HomeSort)}>
                <option value="updated">更新が新しい順</option>
                <option value="created">作成が新しい順</option>
                <option value="name">名前順</option>
              </select>
            </label>
            <span>{displayedDocuments.length} 項目</span>
          </div>
        </div>
        {loading ? <div className="empty-state glass-panel">読み込んでいます…</div> : displayedDocuments.length ? (
          <div className="recent-grid">
            {displayedDocuments.map((document) => {
              const renaming = renameTarget?.id === document.id;
              const preview = (
                <span className="recent-preview" style={{ '--preview-background': document.canvas.background } as React.CSSProperties}>
                  <img
                    src={studioApi.exportUrl(document.id, 'png', 1, document.firstPageId)}
                    alt={`${document.name}のサムネイル`}
                    loading="lazy"
                  />
                </span>
              );
              const detail = <small>{document.pageCount}ページ · {document.canvas.width} × {document.canvas.height} · {readableDate(document.updatedAt)}</small>;
              return (
                <div className={`recent-card${selectedArchiveIds.includes(document.id) ? ' selected' : ''}`} key={document.id}>
                  {showArchived && archiveSelectionMode && (
                    <button
                      className="archive-select-control"
                      aria-label={`${document.name}を選択`}
                      aria-pressed={selectedArchiveIds.includes(document.id)}
                      onClick={() => toggleArchiveSelection(document.id)}
                    >{selectedArchiveIds.includes(document.id) ? '✓' : ''}</button>
                  )}
                  {renaming ? <>
                    <button className="recent-open" onClick={() => void openDocument(document.id)}>{preview}</button>
                    <span className="recent-meta">
                      <input
                        className="rename-input"
                        value={renameTarget.value}
                        autoFocus
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => setRenameTarget({ id: document.id, value: event.target.value })}
                        onBlur={commitRename}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') setRenameTarget(null);
                        }}
                        aria-label={`${document.name}の新しい名前`}
                      />
                      {detail}
                    </span>
                  </> : (
                    <button className="recent-open" onClick={() => showArchived && archiveSelectionMode ? toggleArchiveSelection(document.id) : void openDocument(document.id)}>
                      {preview}
                      <span className="recent-meta"><strong>{document.name}</strong>{detail}</span>
                    </button>
                  )}
                  {!archiveSelectionMode && <div className="recent-card-actions">
                    <button className="recent-card-action" aria-label={`${document.name}の名前を変更`} title="名前を変更" onClick={() => setRenameTarget({ id: document.id, value: document.name })}><PencilIcon size={14} /></button>
                    {showArchived ? <>
                      <button className="recent-card-action" aria-label={`${document.name}を復元`} title="復元" onClick={() => void restoreDocument(document.id)}><RestoreIcon size={14} /></button>
                      <button className="recent-card-action danger" aria-label={`${document.name}を削除`} title="完全に削除" onClick={() => setDeleteTarget({ id: document.id, name: document.name })}><TrashIcon size={14} /></button>
                    </> : <button className="recent-card-action" aria-label={`${document.name}をアーカイブ`} title="アーカイブ" onClick={() => void archiveDocument(document.id)}><ArchiveIcon size={14} /></button>}
                  </div>}
                </div>
              );
            })}
          </div>
        ) : <div className="empty-state glass-panel"><SparkIcon size={22} /><strong>{showArchived ? 'アーカイブは空です' : '最初のキャンバスを開きましょう'}</strong><span>{showArchived ? '不要なデザインをアーカイブすると、ここに表示されます。' : '上のプリセットから、数秒で始められます。'}</span></div>}
      </section>

      {deleteTarget && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setDeleteTarget(null)}>
          <div className="modal-card glass-panel confirm-card" role="alertdialog" aria-label="デザインの削除" onMouseDown={(event) => event.stopPropagation()}>
            <p className="eyebrow">デザインの削除</p>
            <h2>「{deleteTarget.name}」を削除しますか？</h2>
            <p className="confirm-note">この操作は取り消せません。必要なら削除せず復元してください。</p>
            <div className="modal-actions">
              <button type="button" className="glass-button" onClick={() => setDeleteTarget(null)}>キャンセル</button>
              <button type="button" className="danger-button" onClick={() => { void deleteDocument(deleteTarget.id); setDeleteTarget(null); }}>削除する</button>
            </div>
          </div>
        </div>
      )}

      {bulkDeleteOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setBulkDeleteOpen(false)}>
          <div className="modal-card glass-panel confirm-card" role="alertdialog" aria-label="選択したデザインの削除" onMouseDown={(event) => event.stopPropagation()}>
            <p className="eyebrow">一括削除</p>
            <h2>選択した{selectedArchiveIds.length}件を削除しますか？</h2>
            <p className="confirm-note">この操作は取り消せません。</p>
            <div className="modal-actions">
              <button type="button" className="glass-button" onClick={() => setBulkDeleteOpen(false)}>キャンセル</button>
              <button type="button" className="danger-button" onClick={() => {
                const ids = [...selectedArchiveIds];
                setBulkDeleteOpen(false);
                leaveArchiveSelection();
                void deleteDocuments(ids);
              }}>削除する</button>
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
