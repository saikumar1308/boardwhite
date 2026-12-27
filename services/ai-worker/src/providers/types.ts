import type { ActionItem, BoardObject } from '@mirro/shared';

export interface ClusterPlan {
  groups: Array<{
    theme: string;
    color: string;
    strokeColor: string;
    stickyIds: string[];
  }>;
}

export interface DiagramPlan {
  title: string;
  nodes: Array<{
    key: string;
    label: string;
    type: 'rect' | 'ellipse';
    layer: number;
    color: string;
    strokeColor: string;
  }>;
  edges: Array<{
    from: string;
    to: string;
    label?: string;
  }>;
}

export interface SummaryPlan {
  text: string;
  themes: string[];
  actionItems: ActionItem[];
}

export interface CritiquePlan {
  comments: Array<{
    objectId: string | null;
    severity: 'info' | 'warning' | 'critical';
    body: string;
  }>;
}

export interface VoicePlan {
  stickies: Array<{
    text: string;
    color: string;
  }>;
}

export interface AiProvider {
  name: 'mock' | 'openai' | 'anthropic';
  clusterStickies(stickies: BoardObject[], prompt?: string): Promise<ClusterPlan>;
  generateDiagram(prompt: string): Promise<DiagramPlan>;
  summarizeBoard(objects: BoardObject[], prompt?: string): Promise<SummaryPlan>;
  critiqueDesign(objects: BoardObject[], prompt?: string): Promise<CritiquePlan>;
  voiceToStickies(transcript: string): Promise<VoicePlan>;
}
