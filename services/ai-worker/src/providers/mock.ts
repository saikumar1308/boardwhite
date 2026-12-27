import type { BoardObject } from '@mirro/shared';
import type {
  AiProvider,
  ClusterPlan,
  CritiquePlan,
  DiagramPlan,
  SummaryPlan,
  VoicePlan,
} from './types.js';

const THEME_RULES: Array<{ theme: string; keywords: string[]; color: string; strokeColor: string }> = [
  {
    theme: 'Performance & Scale',
    keywords: ['perf', 'fast', 'slow', 'latency', 'cache', 'scale', 'load', '2k', 'fps', 'redis', 'memory', 'speed'],
    color: 'rgba(219, 234, 254, 0.55)',
    strokeColor: '#2563EB',
  },
  {
    theme: 'Reliability & Sync',
    keywords: ['sync', 'crdt', 'offline', 'reconnect', 'bug', 'crash', 'conflict', 'retry', 'backup', 'restore', 'fail'],
    color: 'rgba(220, 252, 231, 0.55)',
    strokeColor: '#16A34A',
  },
  {
    theme: 'Security & Permissions',
    keywords: ['auth', 'jwt', 'rbac', 'role', 'token', 'viewer', 'permission', 'security', 'share', 'access'],
    color: 'rgba(254, 226, 226, 0.55)',
    strokeColor: '#DC2626',
  },
  {
    theme: 'UX & Design',
    keywords: ['ui', 'ux', 'design', 'cursor', 'canvas', 'zoom', 'export', 'pdf', 'comment', 'dark', 'shortcut', 'mobile'],
    color: 'rgba(243, 232, 255, 0.55)',
    strokeColor: '#7C3AED',
  },
];

const FALLBACK_THEME = {
  theme: 'General Ideas',
  color: 'rgba(254, 249, 195, 0.55)',
  strokeColor: '#CA8A04',
};

/**
 * Deterministic, zero-API-key AI provider for CI, offline dev, and reliable demos/evals.
 */
export class MockAiProvider implements AiProvider {
  name: 'mock' = 'mock';

  async clusterStickies(stickies: BoardObject[]): Promise<ClusterPlan> {
    const buckets = new Map<string, { color: string; strokeColor: string; stickyIds: string[] }>();
    for (const sticky of stickies) {
      const text = sticky.text.toLowerCase();
      const matched = THEME_RULES.find((r) => r.keywords.some((kw) => text.includes(kw)));
      const theme = matched?.theme ?? FALLBACK_THEME.theme;
      const color = matched?.color ?? FALLBACK_THEME.color;
      const strokeColor = matched?.strokeColor ?? FALLBACK_THEME.strokeColor;
      if (!buckets.has(theme)) {
        buckets.set(theme, { color, strokeColor, stickyIds: [] });
      }
      buckets.get(theme)!.stickyIds.push(sticky.id);
    }

    // Preserve deterministic order
    const groups = Array.from(buckets.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([theme, info]) => ({
        theme,
        color: info.color,
        strokeColor: info.strokeColor,
        stickyIds: info.stickyIds,
      }));
    return { groups };
  }

  async generateDiagram(prompt: string): Promise<DiagramPlan> {
    const lower = prompt.toLowerCase();

    if (lower.includes('url shortener') || lower.includes('bitly') || lower.includes('short url')) {
      return {
        title: 'URL Shortener Architecture',
        nodes: [
          { key: 'client', label: 'Client / Browser', type: 'ellipse', layer: 0, color: '#E0E7FF', strokeColor: '#4F46E5' },
          { key: 'cdn', label: 'Edge CDN / WAF', type: 'rect', layer: 1, color: '#DBEAFE', strokeColor: '#2563EB' },
          { key: 'api', label: 'Redirect & Shorten API', type: 'rect', layer: 2, color: '#DCFCE7', strokeColor: '#16A34A' },
          { key: 'kgs', label: 'Key Gen Service (Base62)', type: 'rect', layer: 2, color: '#FEF9C3', strokeColor: '#CA8A04' },
          { key: 'cache', label: 'Redis Hot Cache', type: 'rect', layer: 3, color: '#FEE2E2', strokeColor: '#DC2626' },
          { key: 'db', label: 'Postgres / KV Store', type: 'rect', layer: 3, color: '#F3E8FF', strokeColor: '#7C3AED' },
          { key: 'analytics', label: 'Click Analytics Queue', type: 'rect', layer: 3, color: '#FFEDD5', strokeColor: '#EA580C' },
        ],
        edges: [
          { from: 'client', to: 'cdn', label: 'HTTPS' },
          { from: 'cdn', to: 'api', label: 'route' },
          { from: 'api', to: 'kgs', label: 'alloc ID' },
          { from: 'api', to: 'cache', label: 'lookup' },
          { from: 'api', to: 'db', label: 'persist' },
          { from: 'api', to: 'analytics', label: 'async event' },
        ],
      };
    }

    if (lower.includes('chat') || lower.includes('messaging') || lower.includes('realtime')) {
      return {
        title: 'Realtime Messaging Architecture',
        nodes: [
          { key: 'client', label: 'Web / Mobile Clients', type: 'ellipse', layer: 0, color: '#E0E7FF', strokeColor: '#4F46E5' },
          { key: 'gw', label: 'WebSocket Gateway', type: 'rect', layer: 1, color: '#DBEAFE', strokeColor: '#2563EB' },
          { key: 'pubsub', label: 'Redis Pub/Sub Fan-out', type: 'rect', layer: 2, color: '#FEE2E2', strokeColor: '#DC2626' },
          { key: 'svc', label: 'Message & Presence Svc', type: 'rect', layer: 2, color: '#DCFCE7', strokeColor: '#16A34A' },
          { key: 'db', label: 'Message Store', type: 'rect', layer: 3, color: '#F3E8FF', strokeColor: '#7C3AED' },
          { key: 'push', label: 'Push Notifications', type: 'rect', layer: 3, color: '#FFEDD5', strokeColor: '#EA580C' },
        ],
        edges: [
          { from: 'client', to: 'gw', label: 'WSS' },
          { from: 'gw', to: 'pubsub', label: 'publish' },
          { from: 'gw', to: 'svc', label: 'persist' },
          { from: 'svc', to: 'db', label: 'write' },
          { from: 'svc', to: 'push', label: 'offline fan-out' },
        ],
      };
    }

    const cleanTitle = prompt.trim().slice(0, 48) || 'System Architecture';
    return {
      title: cleanTitle,
      nodes: [
        { key: 'user', label: 'User / Client', type: 'ellipse', layer: 0, color: '#E0E7FF', strokeColor: '#4F46E5' },
        { key: 'edge', label: 'API Gateway / LB', type: 'rect', layer: 1, color: '#DBEAFE', strokeColor: '#2563EB' },
        { key: 'core', label: 'Core Service', type: 'rect', layer: 2, color: '#DCFCE7', strokeColor: '#16A34A' },
        { key: 'worker', label: 'Async Worker', type: 'rect', layer: 2, color: '#FEF9C3', strokeColor: '#CA8A04' },
        { key: 'cache', label: 'Redis Cache / Queue', type: 'rect', layer: 3, color: '#FEE2E2', strokeColor: '#DC2626' },
        { key: 'db', label: 'Primary Database', type: 'rect', layer: 3, color: '#F3E8FF', strokeColor: '#7C3AED' },
      ],
      edges: [
        { from: 'user', to: 'edge', label: 'request' },
        { from: 'edge', to: 'core', label: 'forward' },
        { from: 'core', to: 'cache', label: 'enqueue/cache' },
        { from: 'core', to: 'db', label: 'read/write' },
        { from: 'cache', to: 'worker', label: 'consume' },
      ],
    };
  }

  async summarizeBoard(objects: BoardObject[]): Promise<SummaryPlan> {
    const stickies = objects.filter((o) => o.type === 'sticky' && o.text.trim());
    const frames = objects.filter((o) => o.type === 'frame' && o.text.trim());
    const shapes = objects.filter((o) => o.type === 'rect' || o.type === 'ellipse');
    const connectors = objects.filter((o) => o.type === 'connector');

    const themes = frames.length > 0
      ? frames.slice(0, 5).map((f) => f.text.trim())
      : ['Collaboration', 'Reliability', 'Performance'];

    const actionItems = stickies.slice(0, 4).map((s, idx) => ({
      text: `Follow up: ${s.text.trim().slice(0, 72)}`,
      priority: (idx === 0 ? 'high' : idx === 1 ? 'medium' : 'low') as 'high' | 'medium' | 'low',
    }));

    if (actionItems.length === 0) {
      actionItems.push(
        { text: 'Add sticky notes or system components to capture team alignment', priority: 'medium' },
        { text: 'Assign owners and milestones to top-priority frames', priority: 'low' }
      );
    }

    const text = `Board contains ${objects.length} objects (${stickies.length} stickies, ${shapes.length} shapes, ${connectors.length} connectors, ${frames.length} frames). Key themes: ${themes.join(', ')}.`;
    return { text, themes, actionItems };
  }

  async critiqueDesign(objects: BoardObject[]): Promise<CritiquePlan> {
    const shapes = objects.filter((o) => o.type === 'rect' || o.type === 'ellipse');
    const connectors = objects.filter((o) => o.type === 'connector');
    const comments: CritiquePlan['comments'] = [];

    if (shapes.length === 0) {
      return {
        comments: [
          {
            objectId: null,
            severity: 'info',
            body: '[AI Critique] No architecture shapes found yet. Try Text-to-Diagram first, then run Critique again.',
          },
        ],
      };
    }

    const hasCache = shapes.some((s) => /cache|redis/i.test(s.text));
    const hasDb = shapes.some((s) => /db|database|postgres|store|sql|mongo/i.test(s.text));
    const hasQueue = shapes.some((s) => /queue|kafka|worker|async|bull/i.test(s.text));
    const dbNode = shapes.find((s) => /db|database|postgres|store/i.test(s.text)) ?? shapes[shapes.length - 1];
    const apiNode = shapes.find((s) => /api|gateway|service|server/i.test(s.text)) ?? shapes[0];

    if (hasDb && !hasCache) {
      comments.push({
        objectId: dbNode.id,
        severity: 'warning',
        body: '[AI Critique · Scalability] Read-heavy traffic hits the database directly. Add a Redis/CDN caching layer with TTL + invalidation strategy.',
      });
    } else if (hasDb) {
      comments.push({
        objectId: dbNode.id,
        severity: 'info',
        body: '[AI Critique · Reliability] Document primary/replica failover, automated backups, and connection pooling (e.g., PgBouncer) for the data tier.',
      });
    }

    if (apiNode) {
      comments.push({
        objectId: apiNode.id,
        severity: 'warning',
        body: '[AI Critique · Resilience] Add rate limiting, circuit breakers, and explicit SLO latency budgets on this entry service.',
      });
    }

    if (!hasQueue && shapes.length >= 3) {
      comments.push({
        objectId: null,
        severity: 'info',
        body: '[AI Critique · Decoupling] Consider an async queue/worker for slow side effects (analytics, webhooks, notifications) to keep p99 latency low.',
      });
    }

    if (connectors.length === 0 && shapes.length > 1) {
      comments.push({
        objectId: shapes[0].id,
        severity: 'critical',
        body: '[AI Critique · Clarity] Shapes are disconnected—add connectors labeled with protocols (HTTPS/gRPC/WSS) to clarify data flow.',
      });
    }

    return { comments: comments.slice(0, 4) };
  }

  async voiceToStickies(transcript: string): Promise<VoicePlan> {
    const rawParts = transcript
      .split(/[\n.!?]+|\band then\b|\balso\b/gi)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);
    const palette = ['#FEF08A', '#BFDBFE', '#BBF7D0', '#FBCFE8', '#FED7AA'];
    const parts = rawParts.length > 0 ? rawParts : [transcript.trim().slice(0, 140)];
    return {
      stickies: parts.slice(0, 10).map((text, idx) => ({
        text: text[0].toUpperCase() + text.slice(1),
        color: palette[idx % palette.length],
      })),
    };
  }
}
