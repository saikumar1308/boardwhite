import type { BoardObject, ObjectType } from '@mirro/shared';
import type { BoardSession, PeerPresence } from '../crdt/boardSession';
import { drawBoardObject, drawPeerCursor } from './renderer';

export type ToolMode = 'select' | 'pan' | ObjectType;

export interface EditingOverlayState {
  objectId: string;
  text: string;
  screenX: number;
  screenY: number;
  screenW: number;
  screenH: number;
}

export class CanvasEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private session: BoardSession;
  private canWrite: boolean;

  private panX = 80;
  private panY = 80;
  private zoom = 1;
  private tool: ToolMode = 'select';
  private selectedIds = new Set<string>();
  private peers: PeerPresence[] = [];

  private rafId: number | null = null;
  private dirty = true;
  private destroyed = false;

  // Pointer interaction state
  private draggingMode: 'none' | 'pan' | 'move' | 'resize' | 'marquee' | 'connect' = 'none';
  private startScreen = { x: 0, y: 0 };
  private startWorld = { x: 0, y: 0 };
  private currentWorld = { x: 0, y: 0 };
  private panStart = { x: 0, y: 0 };
  private moveOrigins = new Map<string, { x: number; y: number; w: number; h: number }>();
  private resizeTargetId: string | null = null;
  private connectFromId: string | null = null;

  onSelectionChanged?: (ids: string[]) => void;
  onToolChanged?: (tool: ToolMode) => void;
  onEditObject?: (state: EditingOverlayState | null) => void;
  onStatsChanged?: (stats: { zoom: number; visibleCount: number; totalCount: number; fps: number }) => void;

  private lastFrameTs = performance.now();
  private smoothFps = 60;
  private lastCursorEmit = 0;

  constructor(canvas: HTMLCanvasElement, session: BoardSession, canWrite: boolean) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D canvas context');
    this.ctx = ctx;
    this.session = session;
    this.canWrite = canWrite;

    this.resize();
    this.bindEvents();
    this.scheduleRender();
  }

  setCanWrite(canWrite: boolean): void {
    this.canWrite = canWrite;
  }

  setTool(tool: ToolMode): void {
    this.tool = tool;
    this.canvas.style.cursor = tool === 'pan' ? 'grab' : tool === 'select' ? 'default' : 'crosshair';
    this.dirty = true;
  }

  setPeers(peers: PeerPresence[]): void {
    this.peers = peers;
    this.dirty = true;
  }

  getSelectedIds(): string[] {
    return Array.from(this.selectedIds);
  }

  zoomBy(factor: number): void {
    const rect = this.canvas.getBoundingClientRect();
    this.zoomAt(rect.width / 2, rect.height / 2, factor);
  }

  fitToContent(): void {
    const all = this.session.spatialIndex.getAll();
    if (all.length === 0) {
      this.panX = 80;
      this.panY = 80;
      this.zoom = 1;
      this.dirty = true;
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const o of all) {
      minX = Math.min(minX, o.x);
      minY = Math.min(minY, o.y);
      maxX = Math.max(maxX, o.x + o.w);
      maxY = Math.max(maxY, o.y + o.h);
    }
    const rect = this.canvas.getBoundingClientRect();
    const bw = Math.max(100, maxX - minX + 120);
    const bh = Math.max(100, maxY - minY + 120);
    this.zoom = Math.max(0.08, Math.min(1.5, Math.min(rect.width / bw, rect.height / bh)));
    this.panX = rect.width / 2 - ((minX + maxX) / 2) * this.zoom;
    this.panY = rect.height / 2 - ((minY + maxY) / 2) * this.zoom;
    this.dirty = true;
  }

  requestRender(): void {
    this.dirty = true;
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.panX) / this.zoom,
      y: (sy - this.panY) / this.zoom,
    };
  }

  private worldToScreen(wx: number, wy: number): { x: number; y: number } {
    return {
      x: wx * this.zoom + this.panX,
      y: wy * this.zoom + this.panY,
    };
  }

  private zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.screenToWorld(sx, sy);
    this.zoom = Math.max(0.05, Math.min(4, this.zoom * factor));
    this.panX = sx - before.x * this.zoom;
    this.panY = sy - before.y * this.zoom;
    this.dirty = true;
  }

  private hitTest(wx: number, wy: number): BoardObject | null {
    const hits = this.session.spatialIndex.query(wx - 4, wy - 4, wx + 4, wy + 4);
    for (let i = hits.length - 1; i >= 0; i--) {
      const o = hits[i];
      if (o.type === 'connector') continue;
      if (wx >= o.x && wx <= o.x + o.w && wy >= o.y && wy <= o.y + o.h) {
        return o;
      }
    }
    return null;
  }

  private hitTestResizeHandle(wx: number, wy: number): BoardObject | null {
    const tol = 12 / this.zoom;
    for (const id of this.selectedIds) {
      const o = this.session.spatialIndex.get(id);
      if (!o || o.type === 'connector') continue;
      if (Math.abs(wx - (o.x + o.w)) <= tol && Math.abs(wy - (o.y + o.h)) <= tol) {
        return o;
      }
    }
    return null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(sx, sy);
    this.startScreen = { x: sx, y: sy };
    this.startWorld = world;
    this.currentWorld = world;
    this.onEditObject?.(null);

    if (e.button === 1 || this.tool === 'pan') {
      this.draggingMode = 'pan';
      this.panStart = { x: this.panX, y: this.panY };
      this.canvas.setPointerCapture(e.pointerId);
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (this.tool === 'connector' && this.canWrite) {
      const target = this.hitTest(world.x, world.y);
      this.draggingMode = 'connect';
      this.connectFromId = target?.id ?? null;
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }

    if (this.tool !== 'select' && this.canWrite) {
      const dims: Record<ObjectType, { w: number; h: number; text: string }> = {
        sticky: { w: 200, h: 130, text: 'New sticky note' },
        rect: { w: 180, h: 80, text: 'Component' },
        ellipse: { w: 150, h: 85, text: 'Service' },
        text: { w: 180, h: 40, text: 'Heading text' },
        frame: { w: 380, h: 280, text: 'Frame' },
        connector: { w: 120, h: 0, text: '' },
      };
      const spec = dims[this.tool];
      const created = this.session.createObject({
        type: this.tool,
        x: Math.round(world.x - spec.w / 2),
        y: Math.round(world.y - spec.h / 2),
        w: spec.w,
        h: spec.h,
        text: spec.text,
      });
      this.selectedIds = new Set([created.id]);
      this.onSelectionChanged?.([created.id]);
      this.session.setCursor(world, [created.id]);
      this.tool = 'select';
      this.onToolChanged?.('select');
      this.canvas.style.cursor = 'default';
      this.dirty = true;
      return;
    }

    // Check resize handle first
    if (this.canWrite) {
      const handleTarget = this.hitTestResizeHandle(world.x, world.y);
      if (handleTarget) {
        this.draggingMode = 'resize';
        this.resizeTargetId = handleTarget.id;
        this.moveOrigins = new Map([[handleTarget.id, { x: handleTarget.x, y: handleTarget.y, w: handleTarget.w, h: handleTarget.h }]]);
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }
    }

    const hit = this.hitTest(world.x, world.y);
    if (hit) {
      if (e.shiftKey) {
        if (this.selectedIds.has(hit.id)) this.selectedIds.delete(hit.id);
        else this.selectedIds.add(hit.id);
      } else if (!this.selectedIds.has(hit.id)) {
        this.selectedIds = new Set([hit.id]);
      }
      this.onSelectionChanged?.(Array.from(this.selectedIds));
      this.session.setCursor(world, Array.from(this.selectedIds));

      if (this.canWrite) {
        this.draggingMode = 'move';
        this.moveOrigins.clear();
        for (const id of this.selectedIds) {
          const obj = this.session.spatialIndex.get(id);
          if (obj) this.moveOrigins.set(id, { x: obj.x, y: obj.y, w: obj.w, h: obj.h });
        }
        this.canvas.setPointerCapture(e.pointerId);
      }
      this.dirty = true;
      return;
    }

    // Empty canvas -> marquee select
    if (!e.shiftKey) {
      this.selectedIds.clear();
      this.onSelectionChanged?.([]);
      this.session.setCursor(world, []);
    }
    this.draggingMode = 'marquee';
    this.canvas.setPointerCapture(e.pointerId);
    this.dirty = true;
  };

  private onPointerMove = (e: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(sx, sy);
    this.currentWorld = world;

    const now = performance.now();
    if (now - this.lastCursorEmit > 35) {
      this.lastCursorEmit = now;
      this.session.setCursor(world);
    }

    if (this.draggingMode === 'pan') {
      this.panX = this.panStart.x + (sx - this.startScreen.x);
      this.panY = this.panStart.y + (sy - this.startScreen.y);
      this.dirty = true;
      return;
    }

    if (this.draggingMode === 'move' && this.canWrite) {
      const dx = world.x - this.startWorld.x;
      const dy = world.y - this.startWorld.y;
      const patches = Array.from(this.moveOrigins.entries()).map(([id, orig]) => ({
        id,
        patch: { x: Math.round(orig.x + dx), y: Math.round(orig.y + dy) },
      }));
      this.session.patchObjectsBatch(patches);
      this.dirty = true;
      return;
    }

    if (this.draggingMode === 'resize' && this.resizeTargetId && this.canWrite) {
      const orig = this.moveOrigins.get(this.resizeTargetId);
      if (orig) {
        const w = Math.max(48, Math.round(orig.w + (world.x - this.startWorld.x)));
        const h = Math.max(36, Math.round(orig.h + (world.y - this.startWorld.y)));
        this.session.patchObject(this.resizeTargetId, { w, h });
        this.dirty = true;
      }
      return;
    }

    if (this.draggingMode === 'marquee' || this.draggingMode === 'connect') {
      this.dirty = true;
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (this.draggingMode === 'marquee') {
      const minX = Math.min(this.startWorld.x, this.currentWorld.x);
      const minY = Math.min(this.startWorld.y, this.currentWorld.y);
      const maxX = Math.max(this.startWorld.x, this.currentWorld.x);
      const maxY = Math.max(this.startWorld.y, this.currentWorld.y);
      if (maxX - minX > 4 && maxY - minY > 4) {
        const hits = this.session.spatialIndex.query(minX, minY, maxX, maxY);
        const ids = hits.filter((h) => h.type !== 'frame').map((h) => h.id);
        this.selectedIds = new Set(ids);
        this.onSelectionChanged?.(ids);
        this.session.setCursor(this.currentWorld, ids);
      }
    } else if (this.draggingMode === 'connect' && this.canWrite) {
      const target = this.hitTest(this.currentWorld.x, this.currentWorld.y);
      if (this.connectFromId || target) {
        this.session.createObject({
          type: 'connector',
          x: Math.min(this.startWorld.x, this.currentWorld.x),
          y: Math.min(this.startWorld.y, this.currentWorld.y),
          w: Math.max(10, Math.abs(this.currentWorld.x - this.startWorld.x)),
          h: Math.max(10, Math.abs(this.currentWorld.y - this.startWorld.y)),
          text: '',
          fromId: this.connectFromId,
          toId: target && target.id !== this.connectFromId ? target.id : null,
          fromPoint: this.connectFromId ? null : this.startWorld,
          toPoint: target ? null : this.currentWorld,
        });
      }
      this.tool = 'select';
      this.onToolChanged?.('select');
    }

    if (this.canvas.hasPointerCapture(e.pointerId)) {
      this.canvas.releasePointerCapture(e.pointerId);
    }
    this.draggingMode = 'none';
    this.resizeTargetId = null;
    this.connectFromId = null;
    this.canvas.style.cursor = this.tool === 'pan' ? 'grab' : this.tool === 'select' ? 'default' : 'crosshair';
    this.dirty = true;
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (e.ctrlKey || e.metaKey) {
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      this.zoomAt(sx, sy, factor);
    } else {
      this.panX -= e.deltaX;
      this.panY -= e.deltaY;
      this.dirty = true;
    }
  };

  private onDoubleClick = (e: MouseEvent): void => {
    if (!this.canWrite) return;
    const rect = this.canvas.getBoundingClientRect();
    const world = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    const hit = this.hitTest(world.x, world.y);
    if (!hit) return;
    const pos = this.worldToScreen(hit.x, hit.y);
    this.onEditObject?.({
      objectId: hit.id,
      text: hit.text,
      screenX: pos.x,
      screenY: pos.y,
      screenW: Math.max(120, hit.w * this.zoom),
      screenH: Math.max(48, hit.h * this.zoom),
    });
  };

  private resize = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.parentElement?.getBoundingClientRect() ?? { width: window.innerWidth, height: window.innerHeight };
    this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    this.canvas.style.width = `${rect.width}px`;
    this.canvas.style.height = `${rect.height}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dirty = true;
  };

  private bindEvents(): void {
    window.addEventListener('resize', this.resize);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
  }

  private scheduleRender(): void {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(() => {
      if (this.dirty) {
        this.render();
        this.dirty = false;
      }
      this.scheduleRender();
    });
  }

  private render(): void {
    const now = performance.now();
    const dt = now - this.lastFrameTs;
    this.lastFrameTs = now;
    if (dt > 0) this.smoothFps = this.smoothFps * 0.85 + Math.min(120, 1000 / dt) * 0.15;

    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(0, 0, width, height);

    // Subtle infinite dot grid
    if (this.zoom >= 0.25) {
      const step = 32 * this.zoom;
      const offsetX = ((this.panX % step) + step) % step;
      const offsetY = ((this.panY % step) + step) % step;
      ctx.fillStyle = '#CBD5E1';
      for (let x = offsetX; x < width; x += step) {
        for (let y = offsetY; y < height; y += step) {
          ctx.fillRect(x, y, 1.5, 1.5);
        }
      }
    }

    ctx.save();
    ctx.translate(this.panX, this.panY);
    ctx.scale(this.zoom, this.zoom);

    const viewMin = this.screenToWorld(-40, -40);
    const viewMax = this.screenToWorld(width + 40, height + 40);
    const visible = this.session.spatialIndex.query(viewMin.x, viewMin.y, viewMax.x, viewMax.y);
    const lookup = (id: string) => this.session.spatialIndex.get(id);

    for (const obj of visible) {
      drawBoardObject(ctx, obj, lookup, this.zoom, this.selectedIds.has(obj.id));
    }

    // Marquee selection preview
    if (this.draggingMode === 'marquee') {
      const x = Math.min(this.startWorld.x, this.currentWorld.x);
      const y = Math.min(this.startWorld.y, this.currentWorld.y);
      const w = Math.abs(this.currentWorld.x - this.startWorld.x);
      const h = Math.abs(this.currentWorld.y - this.startWorld.y);
      ctx.fillStyle = 'rgba(37, 99, 235, 0.08)';
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 1.5 / this.zoom;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
    }

    // Active connector preview
    if (this.draggingMode === 'connect') {
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 2 / this.zoom;
      ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
      ctx.beginPath();
      ctx.moveTo(this.startWorld.x, this.startWorld.y);
      ctx.lineTo(this.currentWorld.x, this.currentWorld.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Collaborator cursors & name pills
    for (const peer of this.peers) {
      drawPeerCursor(ctx, peer, this.zoom);
    }

    ctx.restore();

    this.onStatsChanged?.({
      zoom: this.zoom,
      visibleCount: visible.length,
      totalCount: this.session.spatialIndex.size,
      fps: Math.round(this.smoothFps),
    });
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.resize);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
  }
}
