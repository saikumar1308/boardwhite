import type { BoardObject } from '@mirro/shared';
import type { PeerPresence } from '../crdt/boardSession';

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    const words = para.split(' ');
    let current = '';
    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function drawBoardObject(
  ctx: CanvasRenderingContext2D,
  obj: BoardObject,
  allLookup: (id: string) => BoardObject | undefined,
  zoom: number,
  isSelected: boolean
): void {
  const showText = zoom >= 0.25; // LOD optimization for smooth 60fps at 2,000+ objects
  ctx.save();

  if (obj.type === 'frame') {
    ctx.fillStyle = obj.color ?? 'rgba(241,245,249,0.55)';
    ctx.strokeStyle = obj.strokeColor ?? '#64748B';
    ctx.lineWidth = (obj.strokeWidth ?? 1.5) / Math.max(zoom, 0.3);
    ctx.setLineDash([8 / Math.max(zoom, 0.4), 6 / Math.max(zoom, 0.4)]);
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 12);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    if (showText && obj.text) {
      ctx.fillStyle = '#334155';
      ctx.font = `600 13px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      ctx.fillText(obj.text, obj.x + 14, obj.y + 12, obj.w - 28);
    }
  } else if (obj.type === 'connector') {
    const fromObj = obj.fromId ? allLookup(obj.fromId) : undefined;
    const toObj = obj.toId ? allLookup(obj.toId) : undefined;
    const fx = fromObj ? fromObj.x + fromObj.w / 2 : (obj.fromPoint?.x ?? obj.x);
    const fy = fromObj ? fromObj.y + fromObj.h / 2 : (obj.fromPoint?.y ?? obj.y);
    const tx = toObj ? toObj.x + toObj.w / 2 : (obj.toPoint?.x ?? obj.x + obj.w);
    const ty = toObj ? toObj.y + toObj.h / 2 : (obj.toPoint?.y ?? obj.y + obj.h);

    ctx.strokeStyle = isSelected ? '#2563EB' : (obj.strokeColor ?? '#475569');
    ctx.lineWidth = (obj.strokeWidth ?? 2);
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // Arrowhead
    const angle = Math.atan2(ty - fy, tx - fx);
    const headLen = 11;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - headLen * Math.cos(angle - Math.PI / 6), ty - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(tx - headLen * Math.cos(angle + Math.PI / 6), ty - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();

    if (showText && obj.text) {
      const mx = (fx + tx) / 2;
      const my = (fy + ty) / 2;
      ctx.font = '500 11px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(obj.text).width;
      ctx.fillStyle = '#FFFFFF';
      drawRoundedRect(ctx, mx - tw / 2 - 6, my - 10, tw + 12, 20, 6);
      ctx.fill();
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(obj.text, mx, my);
      ctx.textAlign = 'start';
    }
  } else if (obj.type === 'sticky') {
    if (zoom > 0.35) {
      ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 4;
    }
    ctx.fillStyle = obj.color ?? '#FEF08A';
    ctx.strokeStyle = obj.strokeColor ?? '#EAB308';
    ctx.lineWidth = 1.2;
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 8);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.stroke();

    if (showText && obj.text) {
      const fontSize = obj.fontSize ?? 14;
      ctx.fillStyle = '#1E293B';
      ctx.font = `500 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      const lines = wrapLines(ctx, obj.text, obj.w - 24);
      const lineH = fontSize * 1.38;
      const maxLines = Math.max(1, Math.floor((obj.h - 24) / lineH));
      lines.slice(0, maxLines).forEach((line, i) => {
        ctx.fillText(line, obj.x + 12, obj.y + 12 + i * lineH, obj.w - 24);
      });
    }
  } else if (obj.type === 'rect') {
    ctx.fillStyle = obj.color ?? '#DBEAFE';
    ctx.strokeStyle = obj.strokeColor ?? '#3B82F6';
    ctx.lineWidth = obj.strokeWidth ?? 1.8;
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 10);
    ctx.fill();
    ctx.stroke();

    if (showText && obj.text) {
      const fontSize = obj.fontSize ?? 14;
      ctx.fillStyle = '#0F172A';
      ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = wrapLines(ctx, obj.text, obj.w - 20);
      const lineH = fontSize * 1.3;
      const startY = obj.y + obj.h / 2 - ((lines.length - 1) * lineH) / 2;
      lines.forEach((line, i) => ctx.fillText(line, obj.x + obj.w / 2, startY + i * lineH, obj.w - 20));
      ctx.textAlign = 'start';
    }
  } else if (obj.type === 'ellipse') {
    ctx.fillStyle = obj.color ?? '#DCFCE7';
    ctx.strokeStyle = obj.strokeColor ?? '#22C55E';
    ctx.lineWidth = obj.strokeWidth ?? 1.8;
    ctx.beginPath();
    ctx.ellipse(obj.x + obj.w / 2, obj.y + obj.h / 2, obj.w / 2, obj.h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (showText && obj.text) {
      const fontSize = obj.fontSize ?? 14;
      ctx.fillStyle = '#0F172A';
      ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = wrapLines(ctx, obj.text, obj.w * 0.78);
      const lineH = fontSize * 1.25;
      const startY = obj.y + obj.h / 2 - ((lines.length - 1) * lineH) / 2;
      lines.forEach((line, i) => ctx.fillText(line, obj.x + obj.w / 2, startY + i * lineH, obj.w * 0.8));
      ctx.textAlign = 'start';
    }
  } else if (obj.type === 'text') {
    if (showText) {
      const fontSize = obj.fontSize ?? 18;
      ctx.fillStyle = obj.strokeColor ?? '#0F172A';
      ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      const lines = wrapLines(ctx, obj.text || 'Text', obj.w);
      lines.forEach((line, i) => ctx.fillText(line, obj.x, obj.y + i * fontSize * 1.35));
    }
  }

  // Selection outline + SE resize handle
  if (isSelected && obj.type !== 'connector') {
    const pad = 3 / zoom;
    ctx.strokeStyle = '#2563EB';
    ctx.lineWidth = 2 / zoom;
    ctx.strokeRect(obj.x - pad, obj.y - pad, obj.w + pad * 2, obj.h + pad * 2);

    const hs = 9 / zoom;
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#2563EB';
    ctx.lineWidth = 2 / zoom;
    ctx.fillRect(obj.x + obj.w - hs / 2, obj.y + obj.h - hs / 2, hs, hs);
    ctx.strokeRect(obj.x + obj.w - hs / 2, obj.y + obj.h - hs / 2, hs, hs);
  }

  ctx.restore();
}

export function drawPeerCursor(
  ctx: CanvasRenderingContext2D,
  peer: PeerPresence,
  zoom: number
): void {
  if (!peer.cursor) return;
  const { x, y } = peer.cursor;
  const s = 1 / zoom;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);

  // Pointer arrow
  ctx.fillStyle = peer.color;
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 17);
  ctx.lineTo(4.5, 13.5);
  ctx.lineTo(10, 15.5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Name pill
  ctx.font = '600 11px Inter, system-ui, sans-serif';
  const label = peer.name;
  const tw = ctx.measureText(label).width;
  ctx.fillStyle = peer.color;
  drawRoundedRect(ctx, 10, 14, tw + 12, 20, 6);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 16, 24);

  ctx.restore();
}
