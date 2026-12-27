export const ROLES = ['owner', 'editor', 'commenter', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'board:read'
  | 'board:write_objects'
  | 'board:comment'
  | 'board:manage_members'
  | 'board:manage_shares'
  | 'board:delete'
  | 'board:restore'
  | 'board:compact'
  | 'board:run_ai'
  | 'board:export';

const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set<Permission>([
    'board:read',
    'board:write_objects',
    'board:comment',
    'board:manage_members',
    'board:manage_shares',
    'board:delete',
    'board:restore',
    'board:compact',
    'board:run_ai',
    'board:export',
  ]),
  editor: new Set<Permission>([
    'board:read',
    'board:write_objects',
    'board:comment',
    'board:restore',
    'board:compact',
    'board:run_ai',
    'board:export',
  ]),
  commenter: new Set<Permission>([
    'board:read',
    'board:comment',
    'board:export',
  ]),
  viewer: new Set<Permission>([
    'board:read',
    'board:export',
  ]),
};

export function hasPermission(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function canWriteObjects(role: Role | null | undefined): boolean {
  return hasPermission(role, 'board:write_objects');
}

export function canComment(role: Role | null | undefined): boolean {
  return hasPermission(role, 'board:comment');
}

export function higherRole(a: Role, b: Role): Role {
  const rank: Record<Role, number> = { viewer: 0, commenter: 1, editor: 2, owner: 3 };
  return rank[a] >= rank[b] ? a : b;
}
