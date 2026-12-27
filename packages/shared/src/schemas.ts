import { z } from 'zod';
import { ROLES } from './rbac.js';

export const OBJECT_TYPES = [
  'sticky',
  'rect',
  'ellipse',
  'text',
  'connector',
  'frame',
] as const;

export type ObjectType = (typeof OBJECT_TYPES)[number];

export const PointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

export type Point = z.infer<typeof PointSchema>;

export const BoardObjectSchema = z.object({
  id: z.string().min(1),
  type: z.enum(OBJECT_TYPES),
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(0),
  h: z.number().finite().min(0),
  text: z.string().default(''),
  color: z.string().optional(),
  strokeColor: z.string().optional(),
  strokeWidth: z.number().finite().min(0).max(20).optional(),
  fontSize: z.number().finite().min(8).max(144).optional(),
  zIndex: z.number().finite().default(0),
  rotation: z.number().finite().optional(),
  locked: z.boolean().optional(),
  parentId: z.string().nullable().optional(),
  fromId: z.string().nullable().optional(),
  toId: z.string().nullable().optional(),
  fromPoint: PointSchema.nullable().optional(),
  toPoint: PointSchema.nullable().optional(),
  createdBy: z.string().optional(),
  updatedBy: z.string().optional(),
  createdAt: z.number().optional(),
  updatedAt: z.number().optional(),
});

export type BoardObject = z.infer<typeof BoardObjectSchema>;

export const CreateObjectInputSchema = z.object({
  id: z.string().min(1).optional(),
  type: z.enum(OBJECT_TYPES),
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(0),
  h: z.number().finite().min(0),
  text: z.string().default(''),
  color: z.string().optional(),
  strokeColor: z.string().optional(),
  strokeWidth: z.number().finite().min(0).max(20).optional(),
  fontSize: z.number().finite().min(8).max(144).optional(),
  zIndex: z.number().finite().optional(),
  rotation: z.number().finite().optional(),
  locked: z.boolean().optional(),
  parentId: z.string().nullable().optional(),
  fromId: z.string().nullable().optional(),
  toId: z.string().nullable().optional(),
  fromPoint: PointSchema.nullable().optional(),
  toPoint: PointSchema.nullable().optional(),
});

export type CreateObjectInput = z.infer<typeof CreateObjectInputSchema>;

export const PatchObjectInputSchema = z.object({
  type: z.enum(OBJECT_TYPES).optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  w: z.number().finite().min(0).optional(),
  h: z.number().finite().min(0).optional(),
  text: z.string().optional(),
  color: z.string().optional(),
  strokeColor: z.string().optional(),
  strokeWidth: z.number().finite().min(0).max(20).optional(),
  fontSize: z.number().finite().min(8).max(144).optional(),
  zIndex: z.number().finite().optional(),
  rotation: z.number().finite().optional(),
  locked: z.boolean().optional(),
  parentId: z.string().nullable().optional(),
  fromId: z.string().nullable().optional(),
  toId: z.string().nullable().optional(),
  fromPoint: PointSchema.nullable().optional(),
  toPoint: PointSchema.nullable().optional(),
});
export type PatchObjectInput = z.infer<typeof PatchObjectInputSchema>;

export const RoleSchema = z.enum(ROLES);

export const RegisterSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6).max(128),
  displayName: z.string().min(1).max(80),
});

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const CreateWorkspaceSchema = z.object({
  name: z.string().min(1).max(120),
});

export const CreateBoardSchema = z.object({
  title: z.string().min(1).max(160),
  templateKey: z.enum(['retro', 'user-journey']).optional(),
});

export const UpdateBoardSchema = z.object({
  title: z.string().min(1).max(160).optional(),
});

export const CreateShareLinkSchema = z.object({
  role: z.enum(['editor', 'commenter', 'viewer']),
  expiresInHours: z.number().int().min(1).max(24 * 365).optional(),
});

export const CreateCommentSchema = z.object({
  objectId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  body: z.string().min(1).max(4000),
});

export const UpdateCommentSchema = z.object({
  body: z.string().min(1).max(4000).optional(),
  resolved: z.boolean().optional(),
});

export const AI_JOB_TYPES = ['cluster', 'diagram', 'summary', 'critique', 'voice'] as const;
export type AiJobType = (typeof AI_JOB_TYPES)[number];

export const AI_JOB_STATUSES = [
  'queued',
  'running',
  'applying',
  'completed',
  'failed',
] as const;
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];

export const CreateAiJobSchema = z.object({
  type: z.enum(AI_JOB_TYPES),
  prompt: z.string().max(4000).optional(),
  selectedObjectIds: z.array(z.string()).optional(),
  transcript: z.string().max(10000).optional(),
});

export type CreateAiJobInput = z.infer<typeof CreateAiJobSchema>;

export interface ActionItem {
  text: string;
  owner?: string;
  priority?: 'high' | 'medium' | 'low';
}

export interface BoardSummary {
  text: string;
  themes: string[];
  actionItems: ActionItem[];
  jobId: string;
  updatedAt: number;
}

export interface AiJobRecord {
  id: string;
  boardId: string;
  requestedBy: string;
  type: AiJobType;
  status: AiJobStatus;
  progress: number;
  message: string;
  input: Record<string, unknown>;
  result: Record<string, unknown> | null;
  inverseOps: AiInverseOp[] | null;
  error: string | null;
  undoneAt: string | null;
  undoneBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AiInverseOp =
  | { kind: 'delete_object'; objectId: string }
  | { kind: 'restore_object'; objectId: string; fields: Record<string, unknown> }
  | { kind: 'restore_meta'; key: string; value: unknown };

export interface EvalSessionResponse {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

export const DEFAULT_COLORS_BY_TYPE: Record<ObjectType, { fill: string; stroke: string }> = {
  sticky: { fill: '#FEF08A', stroke: '#EAB308' },
  rect: { fill: '#DBEAFE', stroke: '#3B82F6' },
  ellipse: { fill: '#DCFCE7', stroke: '#22C55E' },
  text: { fill: 'transparent', stroke: '#0F172A' },
  connector: { fill: 'transparent', stroke: '#475569' },
  frame: { fill: 'rgba(241, 245, 249, 0.55)', stroke: '#64748B' },
};

export const AVATAR_PALETTE = [
  '#2563EB',
  '#7C3AED',
  '#DB2777',
  '#EA580C',
  '#059669',
  '#0891B2',
  '#CA8A04',
  '#DC2626',
] as const;

export function pickAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}
