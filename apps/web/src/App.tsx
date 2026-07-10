import { useEffect } from 'react';
import { HomeScreen } from './components/HomeScreen';
import { EditorScreen } from './components/EditorScreen';
import { useEditorStore } from './store/editor-store';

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
  const reduceMotion = useEditorStore((state) => state.reduceMotion);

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

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.reduceTransparency = String(reduceTransparency);
    document.documentElement.dataset.reduceMotion = String(reduceMotion);
  }, [reduceMotion, reduceTransparency, theme]);

  return (
    <div className="app-root">
      <div className="ambient ambient-a" />
      <div className="ambient ambient-b" />
      {envelope ? <EditorScreen /> : <HomeScreen />}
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
