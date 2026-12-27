import { useEffect, useRef, useState } from 'react';
import type { BoardSession, PeerPresence } from '../crdt/boardSession';
import { CanvasEngine, type EditingOverlayState, type ToolMode } from './CanvasEngine';

interface Props {
  session: BoardSession;
  tool: ToolMode;
  canWrite: boolean;
  peers: PeerPresence[];
  onEngineReady: (engine: CanvasEngine) => void;
  onSelectionChanged: (ids: string[]) => void;
  onToolChanged: (tool: ToolMode) => void;
  onStatsChanged: (stats: { zoom: number; visibleCount: number; totalCount: number; fps: number }) => void;
}

export function BoardCanvas({
  session,
  tool,
  canWrite,
  peers,
  onEngineReady,
  onSelectionChanged,
  onToolChanged,
  onStatsChanged,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<CanvasEngine | null>(null);
  const [editing, setEditing] = useState<EditingOverlayState | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new CanvasEngine(canvas, session, canWrite);
    engineRef.current = engine;
    engine.onSelectionChanged = onSelectionChanged;
    engine.onToolChanged = onToolChanged;
    engine.onEditObject = setEditing;
    engine.onStatsChanged = onStatsChanged;
    onEngineReady(engine);

    const prevOnObj = session.onObjectsChanged;
    session.onObjectsChanged = () => {
      prevOnObj?.();
      engine.requestRender();
    };

    return () => {
      session.onObjectsChanged = prevOnObj;
      engine.destroy();
      engineRef.current = null;
    };
    // Mount engine once per board session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  useEffect(() => {
    engineRef.current?.setTool(tool);
  }, [tool]);

  useEffect(() => {
    engineRef.current?.setCanWrite(canWrite);
  }, [canWrite]);

  useEffect(() => {
    engineRef.current?.setPeers(peers);
  }, [peers]);

  const commitEdit = () => {
    if (!editing) return;
    session.patchObject(editing.objectId, { text: editing.text });
    setEditing(null);
  };

  return (
    <div className="canvas-stage">
      <canvas ref={canvasRef} className="board-canvas" />
      {editing && (
        <textarea
          autoFocus
          className="inline-editor"
          style={{
            left: editing.screenX,
            top: editing.screenY,
            width: editing.screenW,
            height: editing.screenH,
          }}
          value={editing.text}
          onChange={(e) => setEditing({ ...editing, text: e.target.value })}
          onBlur={commitEdit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setEditing(null);
            } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              commitEdit();
            }
          }}
        />
      )}
    </div>
  );
}
