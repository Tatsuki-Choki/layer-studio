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
  return (
    <>
      {toast && <div className="toast" role="status">{toast}</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
    </>
  );
}
