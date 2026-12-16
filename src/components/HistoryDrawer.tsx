import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Folder,
  FolderOpen,
  MessageSquare,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { STRINGS } from '@shared/i18n';
import type { AppLanguage, ConversationRecord } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';

function formatDayGroup(ts: number, lang: AppLanguage): string {
  const th = STRINGS[lang].history;
  const now = new Date();
  const d = new Date(ts);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startToday - startDay) / 86400000);
  if (diffDays === 0) return th.today;
  if (diffDays === 1) return th.yesterday;
  if (diffDays < 7) return th.thisWeek;
  return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', {
    day: 'numeric',
    month: 'short',
  });
}

export const HistoryDrawer: React.FC = () => {
  const {
    settings,
    historyOpen,
    setHistoryOpen,
    conversations,
    activeConversationId,
    selectConversation,
    startNewConversation,
    renameConversation,
    renameTopicFolder,
    deleteConversation,
    deleteConversations,
  } = useAppStore();

  const t = STRINGS[settings.language];
  const isHe = settings.language === 'he';
  const [query, setQuery] = useState('');
  const [groupBy, setGroupBy] = useState<'topic' | 'date'>('topic');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editingGroupKey, setEditingGroupKey] = useState<string | null>(null);
  const [editGroupName, setEditGroupName] = useState('');
  const [armedDeleteGroup, setArmedDeleteGroup] = useState<string | null>(null);
  const armTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (armTimerRef.current !== null) {
        window.clearTimeout(armTimerRef.current);
      }
    };
  }, []);

  const disarmDeleteGroup = () => {
    if (armTimerRef.current !== null) {
      window.clearTimeout(armTimerRef.current);
      armTimerRef.current = null;
    }
    setArmedDeleteGroup(null);
  };

  const armDeleteGroup = (groupKey: string) => {
    if (armTimerRef.current !== null) {
      window.clearTimeout(armTimerRef.current);
    }
    setArmedDeleteGroup(groupKey);
    armTimerRef.current = window.setTimeout(() => {
      armTimerRef.current = null;
      setArmedDeleteGroup(null);
    }, 3500);
  };
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('sunsync_collapsed_folders');
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  const toggleGroupCollapsed = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem('sunsync_collapsed_folders', JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      return next;
    });
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.topic.toLowerCase().includes(q) ||
        c.summary.toLowerCase().includes(q)
    );
  }, [conversations, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, ConversationRecord[]>();
    for (const conv of filtered) {
      const key =
        groupBy === 'topic'
          ? conv.topic || t.history.general
          : formatDayGroup(conv.updatedAt, settings.language);
      const list = map.get(key) ?? [];
      list.push(conv);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [filtered, groupBy, settings.language, t.history.general]);

  if (!historyOpen) return null;

  const commitEdit = async (id: string) => {
    if (editTitle.trim()) {
      await renameConversation(id, editTitle.trim());
    }
    setEditingId(null);
  };

  return (
    <div dir={t.dir} className="absolute inset-0 z-40 flex bg-black/50 backdrop-blur-[2px]">
      <div
        className={`flex h-full w-[82%] max-w-[330px] flex-col border-e border-black/10 shadow-2xl dark:border-white/[0.14] ${
          settings.uiStyle === 'classic'
            ? 'bg-[#f8fafc] dark:bg-[#161923]'
            : 'sunsync-glass-shell'
        }`}
      >
        <div
          data-tauri-drag-region
          className="flex select-none items-center justify-between border-b border-black/10 px-3.5 py-3 dark:border-white/10"
        >
          <span className="pointer-events-none text-sm font-semibold text-ink">{t.history.title}</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={startNewConversation}
              className="flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-medium text-white hover:bg-accent-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t.history.newBtn}</span>
            </button>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-secondary hover:bg-black/5 dark:hover:bg-white/10"
              title={settings.language === 'he' ? 'חזור לצ׳אט' : 'Back to chat'}
            >
              {t.dir === 'rtl' ? (
                <ArrowRight className="h-4 w-4" />
              ) : (
                <ArrowLeft className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {/* Search & Grouping */}
        <div className="space-y-2 border-b border-black/10 p-2.5 dark:border-white/10">
          <div className="flex items-center gap-2 rounded-lg border border-black/10 bg-surface px-2.5 py-1.5 dark:border-white/10">
            <Search className="h-3.5 w-3.5 text-ink-muted" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.history.searchPlaceholder}
              className="w-full bg-transparent text-xs text-ink placeholder:text-ink-muted focus:outline-none"
            />
          </div>
          <div className="flex gap-1 rounded-lg bg-surface p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setGroupBy('topic')}
              className={`flex-1 rounded-md py-1 font-medium transition ${
                groupBy === 'topic' ? 'bg-accent text-white' : 'text-ink-secondary'
              }`}
            >
              {t.history.byTopic}
            </button>
            <button
              type="button"
              onClick={() => setGroupBy('date')}
              className={`flex-1 rounded-md py-1 font-medium transition ${
                groupBy === 'date' ? 'bg-accent text-white' : 'text-ink-secondary'
              }`}
            >
              {t.history.byDate}
            </button>
          </div>
        </div>

        {/* Grouped List */}
        <div className="flex-1 space-y-3 overflow-y-auto p-2.5">
          {grouped.length === 0 ? (
            <div className="py-10 text-center text-xs text-ink-muted">{t.history.empty}</div>
          ) : (
            grouped.map(([groupLabel, items]) => {
              const groupKey = `${groupBy}:${groupLabel}`;
              const isSearching = query.trim().length > 0;
              const isCollapsed = !isSearching && Boolean(collapsedGroups[groupKey]);
              const isEditingFolder = editingGroupKey === groupKey;
              const isArmedDelete = armedDeleteGroup === groupKey;
              const CollapsedChevron = t.dir === 'rtl' ? ChevronLeft : ChevronRight;

              const commitFolderRename = async () => {
                const nextName = editGroupName.trim();
                setEditingGroupKey(null);
                if (!nextName || nextName === groupLabel) return;
                await renameTopicFolder(
                  items.map((c) => c.id),
                  nextName
                );
                if (collapsedGroups[groupKey]) {
                  setCollapsedGroups((prev) => {
                    const next = { ...prev };
                    delete next[groupKey];
                    next[`${groupBy}:${nextName}`] = true;
                    try {
                      localStorage.setItem('sunsync_collapsed_folders', JSON.stringify(next));
                    } catch {
                      // ignore
                    }
                    return next;
                  });
                }
              };

              return (
                <div key={groupLabel}>
                  <div className="group/folder mb-1 flex items-center gap-1 rounded-lg transition hover:bg-black/5 dark:hover:bg-white/[0.06]">
                    {isEditingFolder ? (
                      <div className="flex flex-1 items-center gap-1.5 px-1.5 py-1">
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-accent" />
                        <input
                          autoFocus
                          value={editGroupName}
                          onChange={(e) => setEditGroupName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void commitFolderRename();
                            if (e.key === 'Escape') setEditingGroupKey(null);
                          }}
                          className="w-full rounded bg-surface px-1.5 py-0.5 text-[11px] font-semibold text-ink focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void commitFolderRename()}
                          className="rounded p-0.5 text-emerald-400 hover:bg-emerald-500/15"
                          title={isHe ? 'שמור שם תיקייה' : 'Save folder name'}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          aria-expanded={!isCollapsed}
                          onClick={() => {
                            disarmDeleteGroup();
                            toggleGroupCollapsed(groupKey);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-1 text-start text-[11px] font-semibold text-ink-secondary transition hover:text-ink"
                        >
                          {isCollapsed ? (
                            <CollapsedChevron className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                          )}
                          {isCollapsed ? (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-accent" />
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-accent" />
                          )}
                          <span className="truncate">{groupLabel}</span>
                          <span className="text-[10px] font-normal text-ink-muted">
                            ({items.length})
                          </span>
                        </button>

                        <div
                          className={`me-1 flex shrink-0 items-center gap-0.5 transition ${
                            isArmedDelete
                              ? 'opacity-100'
                              : 'opacity-0 group-hover/folder:opacity-100'
                          }`}
                        >
                          {groupBy === 'topic' && (
                            <button
                              type="button"
                              onClick={() => {
                                disarmDeleteGroup();
                                setEditingGroupKey(groupKey);
                                setEditGroupName(groupLabel);
                              }}
                              className="rounded p-1 text-ink-secondary transition hover:text-ink"
                              title={isHe ? 'שנה שם תיקייה' : 'Rename folder'}
                            >
                              <Edit3 className="h-3 w-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              if (!isArmedDelete) {
                                armDeleteGroup(groupKey);
                                return;
                              }
                              disarmDeleteGroup();
                              await deleteConversations(items.map((c) => c.id));
                              setCollapsedGroups((prev) => {
                                const next = { ...prev };
                                delete next[groupKey];
                                try {
                                  localStorage.setItem(
                                    'sunsync_collapsed_folders',
                                    JSON.stringify(next)
                                  );
                                } catch {
                                  // ignore
                                }
                                return next;
                              });
                            }}
                            className={`rounded p-1 transition ${
                              isArmedDelete
                                ? 'bg-rose-500 text-white shadow-sm hover:bg-rose-600'
                                : 'text-ink-secondary hover:text-rose-400'
                            }`}
                            title={
                              isArmedDelete
                                ? isHe
                                  ? `לחץ שוב למחיקת ${items.length} שיחות בתיקייה`
                                  : `Click again to delete all ${items.length} chats`
                                : isHe
                                  ? `מחק תיקייה (${items.length} שיחות)`
                                  : `Delete folder (${items.length} chats)`
                            }
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                  {!isCollapsed && (
                    <div className="ms-3 space-y-1 border-s border-black/10 ps-2.5 dark:border-white/[0.12]">
                      {items.map((conv) => {
                        const active = conv.id === activeConversationId;
                        const isEditing = editingId === conv.id;
                        return (
                          <div
                            key={conv.id}
                            className={`group flex items-center justify-between gap-1.5 rounded-xl px-2.5 py-2 transition ${
                              active
                                ? 'bg-accent-soft text-ink ring-1 ring-accent/40'
                                : 'hover:bg-black/5 dark:hover:bg-white/5'
                            }`}
                          >
                            {isEditing ? (
                              <div className="flex flex-1 items-center gap-1">
                                <input
                                  autoFocus
                                  value={editTitle}
                                  onChange={(e) => setEditTitle(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') commitEdit(conv.id);
                                    if (e.key === 'Escape') setEditingId(null);
                                  }}
                                  className="w-full rounded bg-surface px-1.5 py-0.5 text-xs text-ink focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => commitEdit(conv.id)}
                                  className="text-emerald-400"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => selectConversation(conv.id)}
                                className="flex min-w-0 flex-1 items-center gap-2 text-start"
                              >
                                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-xs font-medium text-ink">
                                    {conv.title}
                                  </div>
                                  <div className="text-[10px] text-ink-muted">
                                    {conv.topic} · {t.history.messagesCount(conv.messageCount)}
                                  </div>
                                </div>
                              </button>
                            )}

                            {!isEditing && (
                              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingId(conv.id);
                                    setEditTitle(conv.title);
                                  }}
                                  className="rounded p-1 text-ink-secondary hover:text-ink"
                                  title={t.history.rename}
                                >
                                  <Edit3 className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => deleteConversation(conv.id)}
                                  className="rounded p-1 text-ink-secondary hover:text-rose-400"
                                  title={t.history.delete}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Click outside to dismiss */}
      <div className="flex-1" onClick={() => setHistoryOpen(false)} />
    </div>
  );
};
