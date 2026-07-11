import { lazy, Suspense, useEffect } from 'react';
import { HomeScreen } from './components/HomeScreen';
import { useEditorStore } from './store/editor-store';

// fabric.js を含む重いエディタ本体は遅延読み込みし、ホーム画面の初期表示を最速にする
const editorModule = () => import('./components/EditorScreen');
const EditorScreen = lazy(() => editorModule().then((module) => ({ default: module.EditorScreen })));

function documentIdFromPath() {
  const match = /^\/document\/([0-9a-f-]{36})$/i.exec(window.location.pathname);
  return match?.[1];
}

export function App() {
  const envelope = useEditorStore((state) => state.envelope);
  const openDocument = useEditorStore((state) => state.openDocument);
  const goHome = useEditorStore((state) => state.goHome);
  const theme = useEditorStore((state) => state.theme);
  const reduceTransparency = useEditorStore((state) => state.reduceTransparency);

  useEffect(() => {
    const id = documentIdFromPath();
    if (id) void openDocument(id, false);
    const onPopState = () => {
      const nextId = documentIdFromPath();
      if (nextId) void openDocument(nextId, false);
      else void goHome();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [goHome, openDocument]);

  // ホーム表示中のアイドル時間にエディタのチャンクを先読みし、ドキュメントを開く瞬間の待ちを無くす
  useEffect(() => {
    const idle = (window as { requestIdleCallback?: (callback: () => void) => number }).requestIdleCallback ?? ((callback: () => void) => window.setTimeout(callback, 300));
    idle(() => void editorModule());
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.reduceTransparency = String(reduceTransparency);
  }, [reduceTransparency, theme]);

  return (
    <div className="app-root">
      {envelope ? <Suspense fallback={null}><EditorScreen /></Suspense> : <HomeScreen />}
      <GlobalFeedback />
    </div>
  );
}

function GlobalFeedback() {
  const toast = useEditorStore((state) => state.toast);
  const error = useEditorStore((state) => state.error);
  const importReport = useEditorStore((state) => state.importReport);
  const dismissImportReport = useEditorStore((state) => state.dismissImportReport);
  return (
    <>
      {toast && <div className="toast" role="status">{toast}</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {importReport && (
        <div className="modal-backdrop" role="presentation" onMouseDown={dismissImportReport}>
          <div className="modal-card glass-panel import-report" role="dialog" aria-label="PSD取り込みレポート" onMouseDown={(event) => event.stopPropagation()}>
            <p className="eyebrow">PSD取り込みレポート</p>
            <h2>「{importReport.name}」を取り込みました</h2>
            <p className="import-report-note">{importReport.warnings.length}件の項目は完全には再現できていません。非表示の「PSD参照（元の見た目）」レイヤーを表示すると、元の見た目と比較できます。</p>
            <ul className="import-report-list">
              {importReport.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
            </ul>
            <div className="modal-actions"><button type="button" className="primary-button" onClick={dismissImportReport}>OK</button></div>
          </div>
        </div>
      )}
    </>
  );
}
