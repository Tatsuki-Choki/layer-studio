import { useEffect, useRef } from 'react';
import {
  ActiveSelection,
  Canvas,
  Ellipse,
  FabricImage,
  Line,
  Rect,
  Textbox,
  type FabricObject,
} from 'fabric';
import type { DocumentV1, Layer } from '@layer-studio/core';
import { studioApi } from '../lib/api';
import { useEditorStore } from '../store/editor-store';

type StudioObject = FabricObject & { layerId?: string };

function baseOptions(layer: Layer) {
  return {
    left: layer.x,
    top: layer.y,
    angle: layer.rotation,
    opacity: layer.opacity,
    visible: layer.visible,
    selectable: !layer.locked,
    evented: !layer.locked,
    lockMovementX: layer.locked,
    lockMovementY: layer.locked,
    lockRotation: layer.locked,
    lockScalingX: layer.locked,
    lockScalingY: layer.locked,
    transparentCorners: false,
    cornerStyle: 'circle' as const,
    cornerColor: '#ffffff',
    cornerStrokeColor: '#5677ff',
    borderColor: '#5677ff',
    cornerSize: 12,
    borderScaleFactor: 1.5,
    padding: 1,
  };
}

async function objectFromLayer(layer: Layer): Promise<StudioObject> {
  let object: StudioObject;
  if (layer.type === 'text') {
    object = new Textbox(layer.text, {
      ...baseOptions(layer),
      width: layer.width,
      fontFamily: layer.fontFamily,
      fontSize: layer.fontSize,
      fontWeight: layer.fontWeight,
      lineHeight: layer.lineHeight,
      charSpacing: layer.fontSize ? (layer.letterSpacing / layer.fontSize) * 1000 : 0,
      textAlign: layer.textAlign,
      fill: layer.fill,
      editable: !layer.locked,
      splitByGrapheme: true,
    }) as StudioObject;
  } else if (layer.type === 'rectangle') {
    object = new Rect({
      ...baseOptions(layer), width: layer.width, height: layer.height,
      fill: layer.fill, stroke: layer.stroke, strokeWidth: layer.strokeWidth,
      rx: layer.cornerRadius, ry: layer.cornerRadius,
    }) as StudioObject;
  } else if (layer.type === 'ellipse') {
    object = new Ellipse({
      ...baseOptions(layer), rx: layer.width / 2, ry: layer.height / 2,
      fill: layer.fill, stroke: layer.stroke, strokeWidth: layer.strokeWidth,
    }) as StudioObject;
  } else if (layer.type === 'line') {
    object = new Line([0, 0, layer.width, layer.height], {
      ...baseOptions(layer), stroke: layer.stroke, strokeWidth: layer.strokeWidth,
      strokeLineCap: 'round',
    }) as StudioObject;
  } else {
    const image = await FabricImage.fromURL(studioApi.assetUrl(layer.assetId), { crossOrigin: 'anonymous' });
    image.set({
      ...baseOptions(layer),
      scaleX: layer.width / Math.max(1, image.width),
      scaleY: layer.height / Math.max(1, image.height),
    });
    object = image as StudioObject;
  }
  object.layerId = layer.id;
  return object;
}

function layerIdsFromSelection(target?: FabricObject | null): string[] {
  if (!target) return [];
  if (target instanceof ActiveSelection) {
    return target.getObjects().map((item) => (item as StudioObject).layerId).filter(Boolean) as string[];
  }
  const id = (target as StudioObject).layerId;
  return id ? [id] : [];
}

function patchFromObject(object: StudioObject, layer: Layer): Record<string, unknown> {
  const scaleX = Math.abs(object.scaleX ?? 1);
  const scaleY = Math.abs(object.scaleY ?? 1);
  const patch: Record<string, unknown> = {
    x: object.left ?? layer.x,
    y: object.top ?? layer.y,
    width: Math.max(1, object.width * scaleX),
    height: Math.max(1, object.height * scaleY),
    rotation: object.angle ?? 0,
  };
  if (layer.type === 'text') {
    patch.text = (object as Textbox).text;
    patch.fontSize = Math.max(6, layer.fontSize * scaleY);
    patch.width = Math.max(1, object.width * scaleX);
  }
  return patch;
}

export function CanvasStage({ document }: { document: DocumentV1 }) {
  const canvasElement = useRef<HTMLCanvasElement>(null);
  const fabricCanvas = useRef<Canvas | null>(null);
  const generation = useRef(0);
  const syncingSelection = useRef(false);
  const selectedIds = useEditorStore((state) => state.selectedIds);
  const setSelectedIds = useEditorStore((state) => state.setSelectedIds);
  const applyCommands = useEditorStore((state) => state.applyCommands);
  const addLayer = useEditorStore((state) => state.addLayer);
  const tool = useEditorStore((state) => state.tool);
  const setTool = useEditorStore((state) => state.setTool);
  const zoom = useEditorStore((state) => state.zoom);
  const setZoom = useEditorStore((state) => state.setZoom);
  const documentRef = useRef(document);
  const toolRef = useRef(tool);
  const zoomRef = useRef(zoom);
  documentRef.current = document;
  toolRef.current = tool;
  zoomRef.current = zoom;

  useEffect(() => {
    if (!canvasElement.current) return;
    const canvas = new Canvas(canvasElement.current, {
      preserveObjectStacking: true,
      selection: true,
      backgroundColor: document.canvas.background,
      fireRightClick: true,
      stopContextMenu: true,
    });
    canvas.lowerCanvasEl.removeAttribute('aria-label');
    canvas.lowerCanvasEl.setAttribute('aria-hidden', 'true');
    canvas.upperCanvasEl.setAttribute('role', 'application');
    canvas.upperCanvasEl.setAttribute('aria-label', `${documentRef.current.name}の編集キャンバス`);
    canvas.upperCanvasEl.setAttribute('tabindex', '0');
    fabricCanvas.current = canvas;

    const syncSelection = (event: any) => {
      if (syncingSelection.current) return;
      const ids = layerIdsFromSelection(event.selected?.length > 1
        ? new ActiveSelection(event.selected, { canvas })
        : event.selected?.[0] ?? event.target);
      const current = useEditorStore.getState().selectedIds;
      if (ids.length !== current.length || ids.some((id, index) => id !== current[index])) setSelectedIds(ids);
    };
    canvas.on('selection:created', syncSelection);
    canvas.on('selection:updated', syncSelection);
    canvas.on('selection:cleared', () => {
      if (!syncingSelection.current && useEditorStore.getState().selectedIds.length) setSelectedIds([]);
    });

    const commit = async (event: any) => {
      const target = event.target as StudioObject | ActiveSelection | undefined;
      if (!target) return;
      let objects: StudioObject[];
      if (target instanceof ActiveSelection) {
        const ids = layerIdsFromSelection(target);
        syncingSelection.current = true;
        canvas.discardActiveObject();
        syncingSelection.current = false;
        objects = target.getObjects() as StudioObject[];
        setSelectedIds(ids);
      } else objects = [target];
      const commands = objects.flatMap((object) => {
        const id = object.layerId;
        const layer = id ? documentRef.current.layers[id] : undefined;
        if (!id || !layer || layer.locked) return [];
        return [{ type: 'layer.patch' as const, layerId: id, patch: patchFromObject(object, layer) }];
      });
      if (commands.length) await applyCommands(commands, objects.map((item) => item.layerId!).filter(Boolean));
    };
    canvas.on('object:modified', commit);
    canvas.on('text:editing:exited', commit);
    let panState: { x: number; y: number; left: number; top: number; container: HTMLElement } | null = null;
    canvas.on('mouse:down', (event: any) => {
      const currentTool = toolRef.current;
      if (currentTool === 'hand') {
        const container = canvas.upperCanvasEl.closest('.workspace-scroll') as HTMLElement | null;
        if (container) {
          panState = { x: event.e.clientX, y: event.e.clientY, left: container.scrollLeft, top: container.scrollTop, container };
          canvas.defaultCursor = 'grabbing';
          event.e.preventDefault();
        }
        return;
      }
      if (event.target || currentTool === 'select') return;
      const point = canvas.getScenePoint(event.e);
      void addLayer(currentTool, { x: point.x - 60, y: point.y - 40 });
      setTool('select');
    });
    canvas.on('mouse:move', (event: any) => {
      if (!panState) return;
      panState.container.scrollLeft = panState.left - (event.e.clientX - panState.x);
      panState.container.scrollTop = panState.top - (event.e.clientY - panState.y);
    });
    canvas.on('mouse:up', () => {
      if (!panState) return;
      panState = null;
      canvas.defaultCursor = toolRef.current === 'hand' ? 'grab' : 'default';
    });
    canvas.on('mouse:wheel', (event: any) => {
      if (!event.e.ctrlKey && !event.e.metaKey) return;
      event.e.preventDefault();
      setZoom(zoomRef.current * (event.e.deltaY > 0 ? 0.9 : 1.1));
    });
    return () => {
      generation.current += 1;
      fabricCanvas.current = null;
      canvas.dispose();
    };
  }, []);

  useEffect(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    canvas.skipTargetFind = tool === 'hand';
    canvas.selection = tool === 'select';
    canvas.defaultCursor = tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair';
    canvas.requestRenderAll();
  }, [tool]);

  useEffect(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    canvas.upperCanvasEl.setAttribute('aria-label', `${document.name}の編集キャンバス`);
    const currentGeneration = ++generation.current;
    const render = async () => {
      syncingSelection.current = true;
      canvas.discardActiveObject();
      canvas.clear();
      canvas.backgroundColor = document.canvas.background;
      canvas.setDimensions({ width: document.canvas.width * zoom, height: document.canvas.height * zoom });
      canvas.setZoom(zoom);
      const objects = await Promise.all(document.layerOrder.map(async (id) => {
        const layer = document.layers[id];
        return layer ? objectFromLayer(layer) : undefined;
      }));
      if (currentGeneration !== generation.current) { syncingSelection.current = false; return; }
      const existing = objects.filter(Boolean) as StudioObject[];
      existing.forEach((object) => canvas.add(object));
      const selected = existing.filter((object) => object.layerId && selectedIds.includes(object.layerId));
      if (selected.length === 1) canvas.setActiveObject(selected[0]!);
      else if (selected.length > 1) canvas.setActiveObject(new ActiveSelection(selected, { canvas }));
      canvas.requestRenderAll();
      syncingSelection.current = false;
    };
    void render();
  }, [document, zoom]);

  useEffect(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    const objects = canvas.getObjects() as StudioObject[];
    const selected = objects.filter((object) => object.layerId && selectedIds.includes(object.layerId));
    const activeIds = layerIdsFromSelection(canvas.getActiveObject());
    if (activeIds.length === selectedIds.length && activeIds.every((id, index) => id === selectedIds[index])) return;
    syncingSelection.current = true;
    canvas.discardActiveObject();
    if (selected.length === 1) canvas.setActiveObject(selected[0]!);
    else if (selected.length > 1) canvas.setActiveObject(new ActiveSelection(selected, { canvas }));
    canvas.requestRenderAll();
    syncingSelection.current = false;
  }, [selectedIds]);

  return (
    <div className={`canvas-frame ${tool === 'hand' ? 'is-hand' : ''}`} style={{ width: document.canvas.width * zoom, height: document.canvas.height * zoom }}>
      <canvas ref={canvasElement} aria-label={`${document.name}の編集キャンバス`} />
    </div>
  );
}
