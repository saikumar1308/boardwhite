import { useState } from 'react';
import {
  Bell,
  Check,
  Clock,
  Copy,
  History,
  MessageSquare,
  Mic,
  MicOff,
  RotateCcw,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { AiJobRecord, BoardSummary, Role } from '@mirro/shared';
import type { BoardMember, CommentItem, NotificationItem, SnapshotVersion } from '../api/client';
import type { LiveAiJob } from '../crdt/boardSession';
import { useVoiceInput } from '../hooks/useVoiceInput';

export function CommentsPanel({
  comments,
  selectedObjectId,
  canComment,
  onAddComment,
  onResolve,
  onClose,
}: {
  comments: CommentItem[];
  selectedObjectId: string | null;
  canComment: boolean;
  onAddComment: (body: string, objectId?: string | null, parentId?: string | null) => Promise<void>;
  onResolve: (commentId: string, resolved: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const roots = comments.filter((c) => !c.parentId);

  const submit = async () => {
    if (!draft.trim()) return;
    await onAddComment(draft.trim(), replyTo ? null : selectedObjectId, replyTo);
    setDraft('');
    setReplyTo(null);
  };

  return (
    <aside className="side-panel">
      <div className="panel-header">
        <span className="panel-title">
          <MessageSquare size={16} /> Comments ({comments.length})
        </span>
        <button className="icon-btn" onClick={onClose} title="Close"><X size={16} /></button>
      </div>
      <div className="panel-body">
        {selectedObjectId && (
          <div className="chip-info">Attaching new comments to selected object <code>{selectedObjectId.slice(0, 8)}</code></div>
        )}
        {roots.length === 0 && <p className="muted">No comments yet. Mention teammates with <code>@name</code>.</p>}
        {roots.map((c) => {
          const replies = comments.filter((r) => r.parentId === c.id);
          return (
            <div key={c.id} className={`comment-card ${c.source === 'ai-critique' ? 'ai-critique' : ''} ${c.resolved ? 'resolved' : ''}`}>
              <div className="comment-meta">
                <strong>{c.authorName}</strong>
                {c.source === 'ai-critique' && <span className="badge ai">AI Critique</span>}
                {c.objectId && <span className="badge">obj:{c.objectId.slice(0, 6)}</span>}
              </div>
              <p className="comment-text">{c.body}</p>
              {canComment && (
                <div className="comment-actions">
                  <button className="text-btn" onClick={() => setReplyTo(c.id)}>Reply</button>
                  <button className="text-btn" onClick={() => onResolve(c.id, !c.resolved)}>
                    <Check size={12} /> {c.resolved ? 'Reopen' : 'Resolve'}
                  </button>
                </div>
              )}
              {replies.length > 0 && (
                <div className="comment-replies">
                  {replies.map((r) => (
                    <div key={r.id} className="reply-item">
                      <strong>{r.authorName}</strong>: {r.body}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {canComment && (
        <div className="panel-footer">
          {replyTo && (
            <div className="replying-banner">
              Replying to thread <button className="text-btn" onClick={() => setReplyTo(null)}>Cancel</button>
            </div>
          )}
          <textarea
            rows={2}
            placeholder="Write a comment... Use @name to mention"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void submit();
            }}
          />
          <button className="btn primary" onClick={() => void submit()}>Post Comment</button>
        </div>
      )}
    </aside>
  );
}

export function AiPanel({
  selectedCount,
  liveJobs,
  persistedJobs,
  summary,
  canRunAi,
  onRunJob,
  onUndoJob,
  onVoiceSubmit,
  onClose,
}: {
  selectedCount: number;
  liveJobs: LiveAiJob[];
  persistedJobs: AiJobRecord[];
  summary: BoardSummary | null;
  canRunAi: boolean;
  onRunJob: (type: 'cluster' | 'diagram' | 'summary' | 'critique', prompt?: string) => Promise<void>;
  onUndoJob: (jobId: string) => Promise<void>;
  onVoiceSubmit: (transcript: string) => Promise<void>;
  onClose: () => void;
}) {
  const [prompt, setPrompt] = useState('draw the architecture of a URL shortener');
  const [voiceText, setVoiceText] = useState('');
  const [busy, setBusy] = useState(false);

  const voice = useVoiceInput((text) => {
    setVoiceText((prev) => (prev ? `${prev}. ${text}` : text));
  });

  const trigger = async (type: 'cluster' | 'diagram' | 'summary' | 'critique', p?: string) => {
    setBusy(true);
    try {
      await onRunJob(type, p);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="side-panel ai-panel">
      <div className="panel-header">
        <span className="panel-title">
          <Sparkles size={16} /> AI Facilitator
        </span>
        <button className="icon-btn" onClick={onClose}><X size={16} /></button>
      </div>
      <div className="panel-body">
        {!canRunAi && <div className="chip-info">Editor or Owner role required to run AI facilitator actions.</div>}

        <section className="ai-section">
          <h4>Text-to-Diagram</h4>
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe an architecture..."
          />
          <button
            className="btn primary"
            disabled={!canRunAi || busy}
            onClick={() => void trigger('diagram', prompt)}
          >
            Generate Editable Diagram
          </button>
        </section>

        <section className="ai-section">
          <h4>Board Actions</h4>
          <div className="btn-grid">
            <button className="btn" disabled={!canRunAi || busy} onClick={() => void trigger('cluster')}>
              Cluster Stickies {selectedCount > 0 ? `(${selectedCount})` : '(All)'}
            </button>
            <button className="btn" disabled={!canRunAi || busy} onClick={() => void trigger('summary')}>
              Summarize & Actions
            </button>
            <button className="btn" disabled={!canRunAi || busy} onClick={() => void trigger('critique')}>
              Critique My Design
            </button>
          </div>
        </section>

        <section className="ai-section">
          <h4>Voice-to-Sticky Notes</h4>
          <div className="voice-row">
            <textarea
              rows={2}
              value={voiceText}
              onChange={(e) => setVoiceText(e.target.value)}
              placeholder="Speak or paste brainstorming notes..."
            />
            {voice.supported && (
              <button
                className={`icon-btn mic-btn ${voice.listening ? 'active' : ''}`}
                onClick={voice.toggle}
                title={voice.listening ? 'Stop recording' : 'Start voice capture'}
              >
                {voice.listening ? <MicOff size={16} /> : <Mic size={16} />}
              </button>
            )}
          </div>
          <button
            className="btn"
            disabled={!canRunAi || busy || !voiceText.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                await onVoiceSubmit(voiceText);
                setVoiceText('');
              } finally {
                setBusy(false);
              }
            }}
          >
            Convert to Stickies
          </button>
        </section>

        {summary && (
          <section className="summary-card">
            <h4>Synced Board Summary</h4>
            <p>{summary.text}</p>
            <ul>
              {summary.actionItems.map((item, idx) => (
                <li key={idx}>
                  <span className={`prio ${item.priority ?? 'medium'}`}>{item.priority ?? 'med'}</span>{' '}
                  {item.text}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="ai-section">
          <h4>Live Jobs & Undo</h4>
          {liveJobs.length === 0 && persistedJobs.length === 0 && (
            <p className="muted">No AI jobs run yet on this board.</p>
          )}
          {(persistedJobs.length > 0 ? persistedJobs : []).map((job) => {
            const live = liveJobs.find((l) => l.id === job.id);
            const status = live?.status ?? job.status;
            const progress = live?.progress ?? job.progress;
            const message = live?.message ?? job.message;
            const undone = Boolean(job.undoneAt || live?.undone);
            const canUndo =
              canRunAi &&
              !undone &&
              status === 'completed' &&
              Array.isArray(job.inverseOps) &&
              job.inverseOps.length > 0;

            return (
              <div key={job.id} className="job-card">
                <div className="job-head">
                  <span className="badge ai">{job.type}</span>
                  <span className={`status-pill ${status}`}>{undone ? 'undone' : status}</span>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${Math.min(100, progress)}%` }} />
                </div>
                <p className="job-msg">{message}</p>
                {canUndo && (
                  <button className="text-btn danger" onClick={() => void onUndoJob(job.id)}>
                    <Undo2 size={12} /> Undo AI Job (Safe)
                  </button>
                )}
              </div>
            );
          })}
        </section>
      </div>
    </aside>
  );
}

export function HistoryPanel({
  versions,
  canEdit,
  onCreateSnapshot,
  onCompact,
  onRestore,
  onClose,
}: {
  versions: SnapshotVersion[];
  canEdit: boolean;
  onCreateSnapshot: (label: string) => Promise<void>;
  onCompact: () => Promise<void>;
  onRestore: (versionId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [label, setLabel] = useState('');

  return (
    <aside className="side-panel">
      <div className="panel-header">
        <span className="panel-title">
          <History size={16} /> Version History
        </span>
        <button className="icon-btn" onClick={onClose}><X size={16} /></button>
      </div>
      <div className="panel-body">
        {canEdit && (
          <div className="ai-section">
            <input
              placeholder="Checkpoint label..."
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <div className="btn-grid">
              <button
                className="btn primary"
                onClick={async () => {
                  await onCreateSnapshot(label.trim() || `Checkpoint ${new Date().toLocaleTimeString()}`);
                  setLabel('');
                }}
              >
                Save Snapshot
              </button>
              <button className="btn" onClick={() => void onCompact()}>Compact Frames</button>
            </div>
          </div>
        )}
        {versions.length === 0 && <p className="muted">No snapshots recorded yet.</p>}
        {versions.map((v) => (
          <div key={v.id} className="version-card">
            <div className="job-head">
              <strong>{v.label}</strong>
              <span className="badge">{v.kind}</span>
            </div>
            <div className="muted small">
              <Clock size={11} /> seq {v.seq} · {v.objectCount} objs · {(v.byteSize / 1024).toFixed(1)} KB
            </div>
            {canEdit && (
              <button className="text-btn" onClick={() => void onRestore(v.id)}>
                <RotateCcw size={12} /> Restore (Compensating CRDT)
              </button>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}

export function ShareModal({
  members,
  shareLinks,
  lastCreatedToken,
  canManage,
  onCreateLink,
  onRevokeLink,
  onClose,
}: {
  members: BoardMember[];
  shareLinks: Array<{ id: string; role: Role; createdAt: string }>;
  lastCreatedToken: string | null;
  canManage: boolean;
  onCreateLink: (role: 'editor' | 'commenter' | 'viewer') => Promise<void>;
  onRevokeLink: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [role, setRole] = useState<'editor' | 'commenter' | 'viewer'>('editor');
  const shareUrl = lastCreatedToken ? `${window.location.origin}?share=${lastCreatedToken}` : null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span className="panel-title"><Share2 size={16} /> Share & Permissions</span>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="panel-body">
          <h4>Board Members</h4>
          {members.map((m) => (
            <div key={m.userId} className="member-row">
              <span className="avatar-dot" style={{ background: m.avatarColor }}>{m.displayName[0]}</span>
              <span className="member-name">{m.displayName} <span className="muted small">({m.email})</span></span>
              <span className="badge">{m.role}</span>
            </div>
          ))}

          {canManage && (
            <>
              <h4 style={{ marginTop: 16 }}>Create Role-Scoped Share Link</h4>
              <div className="share-row">
                <select value={role} onChange={(e) => setRole(e.target.value as 'editor' | 'commenter' | 'viewer')}>
                  <option value="editor">Editor (read + write)</option>
                  <option value="commenter">Commenter (read + comment)</option>
                  <option value="viewer">Viewer (read-only)</option>
                </select>
                <button className="btn primary" onClick={() => void onCreateLink(role)}>Generate Link</button>
              </div>
              {shareUrl && (
                <div className="share-token-box">
                  <code>{shareUrl}</code>
                  <button className="icon-btn" onClick={() => void navigator.clipboard.writeText(shareUrl)} title="Copy">
                    <Copy size={14} />
                  </button>
                </div>
              )}
              {shareLinks.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <h4>Active Links</h4>
                  {shareLinks.map((l) => (
                    <div key={l.id} className="member-row">
                      <span className="badge">{l.role}</span>
                      <span className="muted small">Created {new Date(l.createdAt).toLocaleString()}</span>
                      <button className="icon-btn" onClick={() => void onRevokeLink(l.id)} title="Revoke">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function NotificationsDrawer({
  notifications,
  unreadCount,
  onMarkRead,
  onMarkAllRead,
  onClose,
}: {
  notifications: NotificationItem[];
  unreadCount: number;
  onMarkRead: (id: string) => Promise<void>;
  onMarkAllRead: () => Promise<void>;
  onClose: () => void;
}) {
  return (
    <aside className="side-panel">
      <div className="panel-header">
        <span className="panel-title"><Bell size={16} /> Notifications ({unreadCount})</span>
        <button className="icon-btn" onClick={onClose}><X size={16} /></button>
      </div>
      <div className="panel-body">
        {unreadCount > 0 && (
          <button className="text-btn" onClick={() => void onMarkAllRead()}>Mark all as read</button>
        )}
        {notifications.length === 0 && <p className="muted">You're all caught up.</p>}
        {notifications.map((n) => (
          <div
            key={n.id}
            className={`notif-card ${n.readAt ? 'read' : 'unread'}`}
            onClick={() => !n.readAt && void onMarkRead(n.id)}
          >
            <strong>{n.type === 'ai_critique' ? 'AI Design Critique' : 'Mention'}</strong>
            <p>{String(n.payload.excerpt ?? '')}</p>
            <span className="muted small">{new Date(n.createdAt).toLocaleString()}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
