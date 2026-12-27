import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Circle,
  Download,
  Frame,
  Hand,
  History,
  LayoutTemplate,
  LogOut,
  MessageSquare,
  MousePointer2,
  Plus,
  Redo2,
  Share2,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { canComment, canWriteObjects, type AiJobRecord, type BoardSummary, type Role, type TemplateKey } from '@mirro/shared';
import {
  api,
  type AuthUser,
  type BoardMember,
  type BoardMeta,
  type CommentItem,
  type NotificationItem,
  type SnapshotVersion,
  type Workspace,
} from './api/client';
import { BoardSession, type ConnectionState, type LiveAiJob, type PeerPresence } from './crdt/boardSession';
import { BoardCanvas } from './canvas/BoardCanvas';
import type { CanvasEngine, ToolMode } from './canvas/CanvasEngine';
import { exportBoardSvg, exportCanvasPdf, exportCanvasPng } from './canvas/export';
import {
  AiPanel,
  CommentsPanel,
  HistoryPanel,
  NotificationsDrawer,
  ShareModal,
} from './components/Panels';

type RightDrawer = 'none' | 'comments' | 'ai' | 'history' | 'notifications';

export function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('mirro_token'));
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [boards, setBoards] = useState<BoardMeta[]>([]);
  const [newBoardTitle, setNewBoardTitle] = useState('');

  const [activeBoard, setActiveBoard] = useState<BoardMeta | null>(null);
  const [members, setMembers] = useState<BoardMember[]>([]);
  const [session, setSession] = useState<BoardSession | null>(null);
  const engineRef = useRef<CanvasEngine | null>(null);

  const [tool, setTool] = useState<ToolMode>('select');
  const [connState, setConnState] = useState<ConnectionState>('connecting');
  const [peers, setPeers] = useState<PeerPresence[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [stats, setStats] = useState({ zoom: 1, visibleCount: 0, totalCount: 0, fps: 60 });

  const [drawer, setDrawer] = useState<RightDrawer>('none');
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showTemplateMenu, setShowTemplateMenu] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [shareLinks, setShareLinks] = useState<Array<{ id: string; role: Role; createdAt: string }>>([]);
  const [lastShareToken, setLastShareToken] = useState<string | null>(null);

  const [comments, setComments] = useState<CommentItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [versions, setVersions] = useState<SnapshotVersion[]>([]);
  const [liveAiJobs, setLiveAiJobs] = useState<LiveAiJob[]>([]);
  const [persistedAiJobs, setPersistedAiJobs] = useState<AiJobRecord[]>([]);
  const [summary, setSummary] = useState<BoardSummary | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const refreshWorkspaces = useCallback(async () => {
    const wsRes = await api.listWorkspaces();
    setWorkspaces(wsRes.workspaces);
    if (wsRes.workspaces.length > 0) {
      const id = wsRes.workspaces[0].id;
      setActiveWorkspaceId(id);
      const bRes = await api.listBoards(id);
      setBoards(bRes.boards);
    }
  }, []);

  const refreshNotifications = useCallback(async () => {
    const res = await api.listNotifications();
    setNotifications(res.notifications);
    setUnreadCount(res.unreadCount);
  }, []);

  // Hydrate auth session on boot
  useEffect(() => {
    if (!token) return;
    api.token = token;
    api
      .me()
      .then(async (res) => {
        setUser(res.user);
        await refreshWorkspaces();
        await refreshNotifications();

        // Check URL share token join flow
        const params = new URLSearchParams(window.location.search);
        const shareToken = params.get('share');
        if (shareToken) {
          const joined = await api.joinShareLink(shareToken);
          window.history.replaceState({}, '', window.location.pathname);
          await openBoard(joined.boardId, res.user, token);
          notify(`Joined board as ${joined.role}`);
        }
      })
      .catch(() => {
        localStorage.removeItem('mirro_token');
        setToken(null);
        setUser(null);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const openBoard = useCallback(
    async (boardId: string, currentUser = user, currentToken = token) => {
      if (!currentUser || !currentToken) return;
      const meta = await api.getBoard(boardId);
      setActiveBoard(meta.board);
      setMembers(meta.members);
      setDrawer('none');

      const nextSession = new BoardSession({
        boardId,
        token: currentToken,
        user: {
          id: currentUser.id,
          displayName: currentUser.displayName,
          avatarColor: currentUser.avatarColor,
          role: meta.board.role ?? 'viewer',
        },
      });
      nextSession.onStateChanged = setConnState;
      nextSession.onPeersChanged = setPeers;
      nextSession.onUndoChanged = (u, r) => {
        setCanUndo(u);
        setCanRedo(r);
      };
      nextSession.onSummaryChanged = setSummary;
      nextSession.onAiJobsChanged = (jobs) => {
        setLiveAiJobs(jobs);
        void api.listAiJobs(boardId).then((res) => setPersistedAiJobs(res.jobs)).catch(() => {});
      };
      nextSession.onAuthError = (_code, message) => notify(message);
      nextSession.onServerEvent = (evt) => {
        if (evt.type === 'comment_created') {
          void api.listComments(boardId).then((r) => setComments(r.comments));
          void refreshNotifications();
        } else if (evt.type === 'snapshot_restored') {
          notify('Board restored to checkpoint');
          void api.listVersions(boardId).then((r) => setVersions(r.versions));
        } else if (evt.type === 'ai_job_updated') {
          void api.listAiJobs(boardId).then((r) => setPersistedAiJobs(r.jobs));
        }
      };

      setSession((prev) => {
        prev?.destroy();
        return nextSession;
      });

      await nextSession.start(() => api.fetchSnapshotBinary(boardId));
      if (nextSession.loadTimeMs !== null) {
        notify(`Loaded board in ${nextSession.loadTimeMs} ms`);
      }

      const [cRes, vRes, jRes] = await Promise.all([
        api.listComments(boardId),
        api.listVersions(boardId),
        api.listAiJobs(boardId),
      ]);
      setComments(cRes.comments);
      setVersions(vRes.versions);
      setPersistedAiJobs(jRes.jobs);
    },
    [notify, refreshNotifications, token, user]
  );

  // Keyboard shortcuts: Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Delete/Backspace
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!session) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) session.redo();
        else session.undo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.length > 0 && canWriteObjects(activeBoard?.role)) {
        e.preventDefault();
        session.deleteObjects(selectedIds);
        setSelectedIds([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeBoard?.role, selectedIds, session]);

  const submitAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const res =
        authMode === 'register'
          ? await api.register(email, password, displayName || 'Mirro User')
          : await api.login(email, password);
      localStorage.setItem('mirro_token', res.token);
      api.token = res.token;
      setToken(res.token);
      setUser(res.user);
    } catch (err) {
      setAuthError((err as Error).message);
    }
  };

  const logout = () => {
    session?.destroy();
    setSession(null);
    setActiveBoard(null);
    localStorage.removeItem('mirro_token');
    api.token = null;
    setToken(null);
    setUser(null);
  };

  if (!user || !token) {
    return (
      <div className="auth-page">
        <form className="auth-card" onSubmit={(e) => void submitAuth(e)}>
          <div className="brand">
            <span className="brand-dot">M</span> Mirro
          </div>
          <h1>{authMode === 'register' ? 'Create your workspace' : 'Welcome back'}</h1>
          <p>Realtime collaborative whiteboard powered by Yjs CRDTs & AI facilitator.</p>
          {authError && <div className="error-banner">{authError}</div>}
          {authMode === 'register' && (
            <input
              placeholder="Display name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
          )}
          <input
            type="email"
            placeholder="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <input
            type="password"
            placeholder="Password (min 6 chars)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button className="btn primary" type="submit">
            {authMode === 'register' ? 'Get Started' : 'Sign In'}
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={() => setAuthMode(authMode === 'register' ? 'login' : 'register')}
          >
            {authMode === 'register' ? 'Already have an account? Sign in' : 'Need an account? Register'}
          </button>
        </form>
      </div>
    );
  }

  if (!activeBoard || !session) {
    const createNewBoard = async (templateKey?: TemplateKey) => {
      if (!activeWorkspaceId) return;
      const title = newBoardTitle.trim() || (templateKey ? `${templateKey === 'retro' ? 'Sprint Retro' : 'User Journey'}` : 'Untitled Board');
      const res = await api.createBoard(activeWorkspaceId, title, templateKey);
      setNewBoardTitle('');
      setBoards((prev) => [res.board, ...prev]);
      await openBoard(res.board.id);
    };

    return (
      <div className="dashboard-page">
        <div className="dashboard-container">
          <div className="dashboard-header">
            <div className="brand">
              <span className="brand-dot">M</span> Mirro Workspaces
            </div>
            <div className="topbar-right">
              <span className="muted small">{user.displayName}</span>
              <button className="btn" onClick={logout}><LogOut size={14} /> Sign Out</button>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              style={{ maxWidth: 280 }}
              placeholder="New board title..."
              value={newBoardTitle}
              onChange={(e) => setNewBoardTitle(e.target.value)}
            />
            <button className="btn primary" onClick={() => void createNewBoard()}>
              <Plus size={14} /> Blank Board
            </button>
            <button className="btn" onClick={() => void createNewBoard('retro')}>
              <LayoutTemplate size={14} /> Retro Template
            </button>
            <button className="btn" onClick={() => void createNewBoard('user-journey')}>
              <LayoutTemplate size={14} /> User Journey Template
            </button>
          </div>

          <div className="board-grid">
            {boards.map((b) => (
              <div key={b.id} className="board-card" onClick={() => void openBoard(b.id)}>
                <h3>{b.title}</h3>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className="badge">{b.role ?? 'owner'}</span>
                  <span className="muted small">{b.objectCount} objects</span>
                </div>
              </div>
            ))}
          </div>
          {boards.length === 0 && (
            <div className="chip-info">No boards yet in {workspaces[0]?.name ?? 'your workspace'}. Create one above!</div>
          )}
        </div>
      </div>
    );
  }

  const userRole = activeBoard.role ?? 'viewer';
  const writable = canWriteObjects(userRole);
  const commentable = canComment(userRole);
  const getCanvasEl = () => document.querySelector<HTMLCanvasElement>('.board-canvas');

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div
            className="brand"
            onClick={() => {
              session.destroy();
              setSession(null);
              setActiveBoard(null);
              void refreshWorkspaces();
            }}
          >
            <span className="brand-dot">M</span> Mirro
          </div>
          <input
            className="board-title-input"
            value={activeBoard.title}
            disabled={!writable}
            onChange={(e) => setActiveBoard({ ...activeBoard, title: e.target.value })}
            onBlur={() => writable && void api.updateBoard(activeBoard.id, activeBoard.title)}
          />
          <span className="badge">{userRole}</span>
          <span className={`conn-pill ${connState}`}>{connState}</span>
        </div>

        <div className="topbar-right">
          <div className="avatar-stack" title="Online collaborators">
            <span className="avatar-dot" style={{ background: user.avatarColor }} title={`${user.displayName} (you)`}>
              {user.displayName[0]}
            </span>
            {peers.map((p) => (
              <span key={p.clientId} className="avatar-dot" style={{ background: p.color }} title={`${p.name} (${p.role})`}>
                {p.name[0]}
              </span>
            ))}
          </div>

          <button className="icon-btn" disabled={!canUndo} onClick={() => session.undo()} title="Undo (local edits only · Ctrl+Z)">
            <Undo2 size={16} />
          </button>
          <button className="icon-btn" disabled={!canRedo} onClick={() => session.redo()} title="Redo (Ctrl+Shift+Z)">
            <Redo2 size={16} />
          </button>

          <div className="dropdown-wrap">
            <button className="btn" onClick={() => { setShowTemplateMenu((v) => !v); setShowExportMenu(false); }}>
              <LayoutTemplate size={14} /> Templates
            </button>
            {showTemplateMenu && (
              <div className="dropdown-menu">
                <button disabled={!writable} onClick={async () => {
                  await api.applyTemplate(activeBoard.id, 'retro');
                  setShowTemplateMenu(false);
                  notify('Retro template added');
                }}>Sprint Retro</button>
                <button disabled={!writable} onClick={async () => {
                  await api.applyTemplate(activeBoard.id, 'user-journey');
                  setShowTemplateMenu(false);
                  notify('User Journey template added');
                }}>User Journey</button>
                <button disabled={!writable} onClick={async () => {
                  await api.seedBenchmark(activeBoard.id, 2000);
                  setShowTemplateMenu(false);
                  engineRef.current?.fitToContent();
                  notify('Seeded 2,000 objects!');
                }}>Seed 2,000-Object Benchmark</button>
              </div>
            )}
          </div>

          <div className="dropdown-wrap">
            <button className="btn" onClick={() => { setShowExportMenu((v) => !v); setShowTemplateMenu(false); }}>
              <Download size={14} /> Export
            </button>
            {showExportMenu && (
              <div className="dropdown-menu">
                <button onClick={() => {
                  const c = getCanvasEl();
                  if (c) exportCanvasPng(c, activeBoard.title);
                  setShowExportMenu(false);
                }}>Export as PNG</button>
                <button onClick={() => {
                  exportBoardSvg(session.spatialIndex.getAll(), activeBoard.title);
                  setShowExportMenu(false);
                }}>Export as SVG</button>
                <button onClick={() => {
                  const c = getCanvasEl();
                  if (c) exportCanvasPdf(c, activeBoard.title);
                  setShowExportMenu(false);
                }}>Export as PDF</button>
              </div>
            )}
          </div>

          <button className="icon-btn" onClick={() => setDrawer(drawer === 'history' ? 'none' : 'history')} title="Version History">
            <History size={16} />
          </button>
          <button className="icon-btn" onClick={() => setDrawer(drawer === 'comments' ? 'none' : 'comments')} title="Comments">
            <MessageSquare size={16} />
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              setDrawer(drawer === 'notifications' ? 'none' : 'notifications');
              void refreshNotifications();
            }}
            title="Notifications"
          >
            <Bell size={16} />
            {unreadCount > 0 && <span className="notif-badge">{unreadCount}</span>}
          </button>
          <button
            className="btn"
            onClick={async () => {
              if (userRole === 'owner') {
                const links = await api.listShareLinks(activeBoard.id);
                setShareLinks(links.links);
              }
              setShowShareModal(true);
            }}
          >
            <Share2 size={14} /> Share
          </button>
          <button className="btn ai-btn" onClick={() => setDrawer(drawer === 'ai' ? 'none' : 'ai')}>
            <Sparkles size={14} /> AI
          </button>
        </div>
      </header>

      <main className="workspace-area">
        <div className="toolbar">
          <button className={`tool-btn ${tool === 'select' ? 'active' : ''}`} onClick={() => setTool('select')} title="Select"><MousePointer2 size={18} /></button>
          <button className={`tool-btn ${tool === 'pan' ? 'active' : ''}`} onClick={() => setTool('pan')} title="Pan"><Hand size={18} /></button>
          <button className={`tool-btn ${tool === 'sticky' ? 'active' : ''}`} disabled={!writable} onClick={() => setTool('sticky')} title="Sticky Note"><StickyNote size={18} /></button>
          <button className={`tool-btn ${tool === 'rect' ? 'active' : ''}`} disabled={!writable} onClick={() => setTool('rect')} title="Rectangle"><Square size={18} /></button>
          <button className={`tool-btn ${tool === 'ellipse' ? 'active' : ''}`} disabled={!writable} onClick={() => setTool('ellipse')} title="Ellipse"><Circle size={18} /></button>
          <button className={`tool-btn ${tool === 'text' ? 'active' : ''}`} disabled={!writable} onClick={() => setTool('text')} title="Text"><Type size={18} /></button>
          <button className={`tool-btn ${tool === 'connector' ? 'active' : ''}`} disabled={!writable} onClick={() => setTool('connector')} title="Connector"><ArrowRight size={18} /></button>
          <button className={`tool-btn ${tool === 'frame' ? 'active' : ''}`} disabled={!writable} onClick={() => setTool('frame')} title="Frame"><Frame size={18} /></button>
          {selectedIds.length > 0 && writable && (
            <button
              className="tool-btn"
              onClick={() => {
                session.deleteObjects(selectedIds);
                setSelectedIds([]);
              }}
              title="Delete Selected"
            >
              <Trash2 size={17} color="#dc2626" />
            </button>
          )}
        </div>

        <BoardCanvas
          session={session}
          tool={tool}
          canWrite={writable}
          peers={peers}
          onEngineReady={(eng) => {
            engineRef.current = eng;
          }}
          onSelectionChanged={setSelectedIds}
          onToolChanged={setTool}
          onStatsChanged={setStats}
        />

        <div className="stats-hud">
          <span>{Math.round(stats.zoom * 100)}%</span>
          <span>{stats.visibleCount}/{stats.totalCount} objs</span>
          <span>{stats.fps} fps</span>
          {session.loadTimeMs !== null && <span>load {session.loadTimeMs}ms</span>}
          <button className="text-btn" onClick={() => engineRef.current?.fitToContent()}>Fit</button>
        </div>

        {drawer === 'comments' && (
          <CommentsPanel
            comments={comments}
            selectedObjectId={selectedIds[0] ?? null}
            canComment={commentable}
            onAddComment={async (body, objId, parentId) => {
              const res = await api.createComment(activeBoard.id, body, objId, parentId);
              setComments((prev) => [...prev, res.comment]);
            }}
            onResolve={async (id, resolved) => {
              const res = await api.resolveComment(activeBoard.id, id, resolved);
              setComments((prev) => prev.map((c) => (c.id === id ? res.comment : c)));
            }}
            onClose={() => setDrawer('none')}
          />
        )}

        {drawer === 'ai' && (
          <AiPanel
            selectedCount={selectedIds.length}
            liveJobs={liveAiJobs}
            persistedJobs={persistedAiJobs}
            summary={summary}
            canRunAi={writable}
            onRunJob={async (type, prompt) => {
              const res = await api.createAiJob(activeBoard.id, {
                type,
                prompt,
                selectedObjectIds: type === 'cluster' ? selectedIds : undefined,
              });
              setPersistedAiJobs((prev) => [res.job, ...prev]);
              notify(`Dispatched AI ${type} job`);
            }}
            onVoiceSubmit={async (transcript) => {
              const res = await api.voiceToStickies(activeBoard.id, transcript);
              setPersistedAiJobs((prev) => [res.job, ...prev]);
              notify('Voice-to-sticky job queued');
            }}
            onUndoJob={async (jobId) => {
              await api.undoAiJob(activeBoard.id, jobId);
              const jRes = await api.listAiJobs(activeBoard.id);
              setPersistedAiJobs(jRes.jobs);
              notify('AI job undone safely');
            }}
            onClose={() => setDrawer('none')}
          />
        )}

        {drawer === 'history' && (
          <HistoryPanel
            versions={versions}
            canEdit={writable}
            onCreateSnapshot={async (label) => {
              await api.createSnapshot(activeBoard.id, label);
              const vRes = await api.listVersions(activeBoard.id);
              setVersions(vRes.versions);
              notify('Snapshot saved');
            }}
            onCompact={async () => {
              await api.compact(activeBoard.id);
              const vRes = await api.listVersions(activeBoard.id);
              setVersions(vRes.versions);
              notify('Incremental frames compacted');
            }}
            onRestore={async (versionId) => {
              await api.restoreVersion(activeBoard.id, versionId);
              const vRes = await api.listVersions(activeBoard.id);
              setVersions(vRes.versions);
              notify('Board restored cleanly');
            }}
            onClose={() => setDrawer('none')}
          />
        )}

        {drawer === 'notifications' && (
          <NotificationsDrawer
            notifications={notifications}
            unreadCount={unreadCount}
            onMarkRead={async (id) => {
              await api.markNotificationRead(id);
              await refreshNotifications();
            }}
            onMarkAllRead={async () => {
              await api.markAllNotificationsRead();
              await refreshNotifications();
            }}
            onClose={() => setDrawer('none')}
          />
        )}
      </main>

      {showShareModal && (
        <ShareModal
          members={members}
          shareLinks={shareLinks}
          lastCreatedToken={lastShareToken}
          canManage={userRole === 'owner'}
          onCreateLink={async (role) => {
            const res = await api.createShareLink(activeBoard.id, role);
            setLastShareToken(res.link.token);
            const links = await api.listShareLinks(activeBoard.id);
            setShareLinks(links.links);
          }}
          onRevokeLink={async (id) => {
            await api.revokeShareLink(activeBoard.id, id);
            setShareLinks((prev) => prev.filter((l) => l.id !== id));
          }}
          onClose={() => setShowShareModal(false)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
export default App;
