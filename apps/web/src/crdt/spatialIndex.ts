import RBush from 'rbush';
import type { BoardObject } from '@mirro/shared';

interface SpatialEntry {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
  obj: BoardObject;
}

/**
 * R-tree spatial index keeping viewport culling & hit-testing O(log N)
 * even with 2,000+ objects on the infinite canvas.
 */
export class SpatialIndex {
  private tree = new RBush<SpatialEntry>();
  private entries = new Map<string, SpatialEntry>();

  rebuild(objects: BoardObject[]): void {
    this.tree.clear();
    this.entries.clear();
    const bulk: SpatialEntry[] = objects.map((obj) => this.makeEntry(obj));
    for (const e of bulk) {
      this.entries.set(e.id, e);
    }
    if (bulk.length > 0) {
      this.tree.load(bulk);
    }
  }

  upsert(obj: BoardObject): void {
    const prev = this.entries.get(obj.id);
    if (prev) {
      this.tree.remove(prev);
    }
    const next = this.makeEntry(obj);
    this.entries.set(obj.id, next);
    this.tree.insert(next);
  }

  remove(id: string): void {
    const prev = this.entries.get(id);
    if (prev) {
      this.tree.remove(prev);
      this.entries.delete(id);
    }
  }

  query(minX: number, minY: number, maxX: number, maxY: number): BoardObject[] {
    const hits = this.tree.search({ minX, minY, maxX, maxY });
    const out = hits.map((h: SpatialEntry) => h.obj);
    out.sort((a: BoardObject, b: BoardObject) => (a.zIndex ?? 0) - (b.zIndex ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
    return out;
  }

  getAll(): BoardObject[] {
    return Array.from(this.entries.values()).map((e) => e.obj);
  }

  get(id: string): BoardObject | undefined {
    return this.entries.get(id)?.obj;
  }

  get size(): number {
    return this.entries.size;
  }

  private makeEntry(obj: BoardObject): SpatialEntry {
    const pad = obj.type === 'connector' ? 24 : 4;
    let minX = obj.x - pad;
    let minY = obj.y - pad;
    let maxX = obj.x + obj.w + pad;
    let maxY = obj.y + obj.h + pad;

    if (obj.type === 'connector') {
      const fromObj = obj.fromId ? this.entries.get(obj.fromId)?.obj : undefined;
      const toObj = obj.toId ? this.entries.get(obj.toId)?.obj : undefined;
      if (fromObj && toObj) {
        const fx = fromObj.x + fromObj.w / 2;
        const fy = fromObj.y + fromObj.h / 2;
        const tx = toObj.x + toObj.w / 2;
        const ty = toObj.y + toObj.h / 2;
        minX = Math.min(fx, tx) - pad;
        minY = Math.min(fy, ty) - pad;
        maxX = Math.max(fx, tx) + pad;
        maxY = Math.max(fy, ty) + pad;
      }
    }
    return { minX, minY, maxX, maxY, id: obj.id, obj };
  }
}
