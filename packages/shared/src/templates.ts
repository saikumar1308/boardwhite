import type { CreateObjectInput } from './schemas.js';

export type TemplateKey = 'retro' | 'user-journey';

export function buildTemplateObjects(
  templateKey: TemplateKey,
  idFactory: () => string
): Array<CreateObjectInput & { id: string }> {
  if (templateKey === 'retro') {
    const f1 = idFactory();
    const f2 = idFactory();
    const f3 = idFactory();
    return [
      { id: f1, type: 'frame', x: 60, y: 80, w: 320, h: 460, text: 'Went Well', color: 'rgba(220,252,231,0.5)', strokeColor: '#16A34A', zIndex: -10 },
      { id: f2, type: 'frame', x: 420, y: 80, w: 320, h: 460, text: 'To Improve', color: 'rgba(254,249,195,0.55)', strokeColor: '#CA8A04', zIndex: -10 },
      { id: f3, type: 'frame', x: 780, y: 80, w: 320, h: 460, text: 'Action Items', color: 'rgba(219,234,254,0.55)', strokeColor: '#2563EB', zIndex: -10 },
      { id: idFactory(), type: 'sticky', x: 90, y: 140, w: 260, h: 100, text: 'Sub-2s load on 2k objects', color: '#BBF7D0', strokeColor: '#22C55E', parentId: f1, zIndex: 1 },
      { id: idFactory(), type: 'sticky', x: 90, y: 260, w: 260, h: 100, text: 'Zero conflicts during sprint demo', color: '#BBF7D0', strokeColor: '#22C55E', parentId: f1, zIndex: 2 },
      { id: idFactory(), type: 'sticky', x: 450, y: 140, w: 260, h: 100, text: 'Reduce connector overlap', color: '#FEF08A', strokeColor: '#EAB308', parentId: f2, zIndex: 3 },
      { id: idFactory(), type: 'sticky', x: 450, y: 260, w: 260, h: 100, text: 'Add keyboard shortcuts cheat sheet', color: '#FEF08A', strokeColor: '#EAB308', parentId: f2, zIndex: 4 },
      { id: idFactory(), type: 'sticky', x: 810, y: 140, w: 260, h: 100, text: 'Ship Redis replica alerting', color: '#BFDBFE', strokeColor: '#3B82F6', parentId: f3, zIndex: 5 },
    ];
  }

  // user-journey
  const stages = ['Discover', 'Onboard', 'Collaborate', 'Share & Export'];
  const colors = ['#E0E7FF', '#DBEAFE', '#DCFCE7', '#FCE7F3'];
  const strokes = ['#6366F1', '#3B82F6', '#22C55E', '#EC4899'];
  const items: Array<CreateObjectInput & { id: string }> = [];
  const frameIds: string[] = [];

  stages.forEach((stage, idx) => {
    const x = 60 + idx * 340;
    const fid = idFactory();
    frameIds.push(fid);
    items.push({
      id: fid,
      type: 'frame',
      x,
      y: 80,
      w: 300,
      h: 440,
      text: `${idx + 1}. ${stage}`,
      color: 'rgba(248,250,252,0.75)',
      strokeColor: strokes[idx],
      zIndex: -10,
    });
    items.push({
      id: idFactory(),
      type: 'sticky',
      x: x + 20,
      y: 140,
      w: 260,
      h: 95,
      text: stage === 'Discover' ? 'Opens shared board link' : stage === 'Onboard' ? 'Signs in & sees live cursors' : stage === 'Collaborate' ? 'Clusters ideas with AI facilitator' : 'Exports PDF summary for team',
      color: colors[idx],
      strokeColor: strokes[idx],
      parentId: fid,
      zIndex: idx * 3 + 1,
    });
    items.push({
      id: idFactory(),
      type: 'sticky',
      x: x + 20,
      y: 255,
      w: 260,
      h: 95,
      text: stage === 'Discover' ? 'Needs clear role badge' : stage === 'Onboard' ? 'Expects instant load' : stage === 'Collaborate' ? 'Uses Ctrl+Z safely' : 'Shares read-only link',
      color: '#FEF9C3',
      strokeColor: '#EAB308',
      parentId: fid,
      zIndex: idx * 3 + 2,
    });
    if (idx > 0) {
      items.push({
        id: idFactory(),
        type: 'connector',
        x: x - 40,
        y: 300,
        w: 40,
        h: 0,
        text: '',
        fromId: frameIds[idx - 1],
        toId: fid,
        strokeColor: '#64748B',
        strokeWidth: 2,
        zIndex: 0,
      });
    }
  });
  return items;
}

/**
 * Generates a deterministic 2,000-object board distributed cleanly across a grid
 * for load-time benchmarking and 60fps viewport-culling tests.
 */
export function generateBenchmarkObjects(count = 2000): Array<CreateObjectInput & { id: string }> {
  const cols = 50;
  const cellW = 240;
  const cellH = 180;
  const palette = ['#FEF08A', '#BFDBFE', '#BBF7D0', '#FBCFE8', '#FED7AA', '#DDD6FE'];
  const types: Array<CreateObjectInput['type']> = ['sticky', 'rect', 'ellipse', 'text'];
  const objects: Array<CreateObjectInput & { id: string }> = [];

  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellW;
    const y = row * cellH;
    const type = i % 25 === 0 ? 'frame' : types[i % types.length];

    if (type === 'frame') {
      objects.push({
        id: `bench-${i}`,
        type: 'frame',
        x: x - 16,
        y: y - 24,
        w: 220,
        h: 160,
        text: `Group ${Math.floor(i / 25) + 1}`,
        color: 'rgba(241,245,249,0.5)',
        strokeColor: '#64748B',
        zIndex: -10,
      });
    } else if (i % 17 === 0 && i > 0) {
      objects.push({
        id: `bench-${i}`,
        type: 'connector',
        x,
        y,
        w: 180,
        h: 20,
        text: '',
        fromId: `bench-${i - 1}`,
        toId: `bench-${Math.min(i + 1, count - 1)}`,
        strokeColor: '#64748B',
        strokeWidth: 1.5,
        zIndex: 0,
      });
    } else {
      const color = palette[i % palette.length];
      objects.push({
        id: `bench-${i}`,
        type,
        x,
        y,
        w: type === 'text' ? 180 : 190,
        h: type === 'text' ? 50 : 120,
        text: `Node #${i + 1}: Collaborative item`,
        color: type === 'text' ? 'transparent' : color,
        strokeColor: '#475569',
        zIndex: i,
      });
    }
  }
  return objects;
}
