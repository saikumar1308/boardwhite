import { jsPDF } from 'jspdf';
import type { BoardObject } from '@mirro/shared';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function exportCanvasPng(canvas: HTMLCanvasElement, boardTitle: string): void {
  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, `${boardTitle.replace(/\s+/g, '-').toLowerCase()}.png`);
  }, 'image/png');
}

export function buildBoardSvg(objects: BoardObject[]): string {
  if (objects.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="100%" height="100%" fill="#F8FAFC"/></svg>`;
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const byId = new Map<string, BoardObject>();
  for (const o of objects) {
    byId.set(o.id, o);
    minX = Math.min(minX, o.x);
    minY = Math.min(minY, o.y);
    maxX = Math.max(maxX, o.x + o.w);
    maxY = Math.max(maxY, o.y + o.h);
  }
  const pad = 40;
  const vx = Math.floor(minX - pad);
  const vy = Math.floor(minY - pad);
  const vw = Math.max(200, Math.ceil(maxX - minX + pad * 2));
  const vh = Math.max(200, Math.ceil(maxY - minY + pad * 2));

  const sorted = [...objects].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  const elems: string[] = [];

  for (const o of sorted) {
    if (o.type === 'frame') {
      elems.push(
        `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="12" fill="${escapeXml(o.color ?? '#F1F5F9')}" stroke="${escapeXml(o.strokeColor ?? '#64748B')}" stroke-dasharray="8 6" stroke-width="1.5"/>` +
          `<text x="${o.x + 14}" y="${o.y + 24}" font-family="Inter,system-ui,sans-serif" font-size="13" font-weight="600" fill="#334155">${escapeXml(o.text)}</text>`
      );
    } else if (o.type === 'connector') {
      const f = o.fromId ? byId.get(o.fromId) : undefined;
      const t = o.toId ? byId.get(o.toId) : undefined;
      const fx = f ? f.x + f.w / 2 : (o.fromPoint?.x ?? o.x);
      const fy = f ? f.y + f.h / 2 : (o.fromPoint?.y ?? o.y);
      const tx = t ? t.x + t.w / 2 : (o.toPoint?.x ?? o.x + o.w);
      const ty = t ? t.y + t.h / 2 : (o.toPoint?.y ?? o.y + o.h);
      elems.push(
        `<line x1="${fx}" y1="${fy}" x2="${tx}" y2="${ty}" stroke="${escapeXml(o.strokeColor ?? '#475569')}" stroke-width="${o.strokeWidth ?? 2}" marker-end="url(#arrow)"/>`
      );
    } else if (o.type === 'ellipse') {
      elems.push(
        `<ellipse cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" rx="${o.w / 2}" ry="${o.h / 2}" fill="${escapeXml(o.color ?? '#DCFCE7')}" stroke="${escapeXml(o.strokeColor ?? '#22C55E')}" stroke-width="1.5"/>` +
          `<text x="${o.x + o.w / 2}" y="${o.y + o.h / 2 + 4}" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="13" font-weight="600" fill="#0F172A">${escapeXml(o.text)}</text>`
      );
    } else if (o.type === 'text') {
      elems.push(
        `<text x="${o.x}" y="${o.y + 18}" font-family="Inter,system-ui,sans-serif" font-size="${o.fontSize ?? 16}" font-weight="600" fill="${escapeXml(o.strokeColor ?? '#0F172A')}">${escapeXml(o.text)}</text>`
      );
    } else {
      elems.push(
        `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="8" fill="${escapeXml(o.color ?? '#FEF08A')}" stroke="${escapeXml(o.strokeColor ?? '#EAB308')}" stroke-width="1.5"/>` +
          `<text x="${o.x + 12}" y="${o.y + 26}" font-family="Inter,system-ui,sans-serif" font-size="13" font-weight="500" fill="#0F172A">${escapeXml(o.text.slice(0, 80))}</text>`
      );
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}">
  <defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto"><path d="M0,0 L0,6 L9,3 z" fill="#475569"/></marker></defs>
  <rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#F8FAFC"/>
  ${elems.join('\n  ')}
</svg>`;
}

export function exportBoardSvg(objects: BoardObject[], boardTitle: string): void {
  const svg = buildBoardSvg(objects);
  downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${boardTitle.replace(/\s+/g, '-').toLowerCase()}.svg`);
}

export function exportCanvasPdf(canvas: HTMLCanvasElement, boardTitle: string): void {
  const imgData = canvas.toDataURL('image/png');
  const w = canvas.clientWidth || 1200;
  const h = canvas.clientHeight || 800;
  const pdf = new jsPDF({
    orientation: w >= h ? 'landscape' : 'portrait',
    unit: 'px',
    format: [w, h],
  });
  pdf.addImage(imgData, 'PNG', 0, 0, w, h);
  pdf.save(`${boardTitle.replace(/\s+/g, '-').toLowerCase()}.pdf`);
}
