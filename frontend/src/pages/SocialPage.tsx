import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import Textarea from '../components/ui/Textarea';
import Input from '../components/ui/Input';
import LoadingState from '../components/ui/LoadingState';
import ErrorState from '../components/ui/ErrorState';
import { isOffline } from '../lib/net';
import { toast } from 'sonner';
import { Heart, MessageCircle, ChevronDown, Send, Plus, Check, Settings as SettingsIcon } from 'lucide-react';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar, { AvatarButton, XpPill, NotificationBell, IconButton } from '../components/Topbar';
import Badge from '../components/ui/Badge';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import ThemeArt from '../components/illustrations/ThemeArt';
import ThemeAvatar from '../components/illustrations/ThemeAvatar';
import AddParentCard from '../components/AddParentCard';
import { useIsIllustratedTheme } from '../lib/useActiveTheme';
import { useAppStore, useActiveChild, EMPTY_RECORD, useFamilySession } from '../store/useAppStore';
import {
  fetchPosts,
  createPost,
  likePost,
  unlikePost,
  fetchComments,
  createComment,
  fetchLeaderboard,
  approvePost,
  isParentRequired,
  MAX_CAPTION_LENGTH,
  type SocialPost,
  type SocialComment,
  type LeaderboardEntry,
} from '../lib/socialService';
import data from '../data/social.json';

/** A handle like "@UlduzKəşfiyyatçı_44" as words ("Ulduz Kəşfiyyatçı"), so
 *  an empty avatar falls back to sensible initials ("UK"). */
function handleName(handle: string): string {
  return handle.replace(/^@/, '').replace(/_\d+$/, '').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
}

type StatusFilter = 'all' | 'pending' | 'approved';
const STATUS_FILTER_LABEL: Record<StatusFilter, string> = {
  all: 'Hamısı',
  pending: 'Gözləyən',
  approved: 'Təsdiqlənmiş',
};

// Same safe, pre-approved set AddChildPage's avatar picker already uses — no
// free-form image upload anywhere in this feature, matching the page's own
// "real fotolar GÖSTƏRİLMİR" safety rule.
const MEDIA_EMOJI_OPTIONS = ['📖', '🧩', '🏃', '🎨', '⚽', '🎵', '🧪', '🌱'];

export default function SocialPage() {
  const illustrated = useIsIllustratedTheme();
  const openMenu = useOpenMobileMenu();
  const navigate = useNavigate();
  const session = useFamilySession();
  const child = useActiveChild();
  const xp = child?.xp ?? 0;
  const likedPosts = child?.likedPosts ?? EMPTY_RECORD;
  const toggleLike = useAppStore((s) => s.toggleLike);
  const useBackend = !!(session?.familyId && child?.childId);
  const allChildren = useAppStore((s) => s.children);
  // Approving is a parent action — Sosial itself isn't PIN-gated (a child
  // browses it every day), so the real "Təsdiqlə" control only ever renders
  // once the parent has unlocked the dashboard this session, same session
  // flag HabitsPage's create-habit card and Liqalar's redeem lock both use.
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  // Only this family's own children's posts can actually be approved here —
  // the backend enforces this too (SocialChildOwnership), this just avoids
  // showing a "Təsdiqlə" action that would 403 on click for someone else's post.
  const ownChildIds = useMemo(
    () => new Set(allChildren.map((c) => c.childId).filter((id): id is string => !!id)),
    [allChildren],
  );

  const [posts, setPosts] = useState<SocialPost[] | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [composing, setComposing] = useState(false);
  const [caption, setCaption] = useState('');
  const [mediaEmoji, setMediaEmoji] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  // A child account with no parent can't use Social: the backend refuses
  // every call with `parent_required`. Known up front from the account's link
  // state, and also caught from any call's 403 (the link state may be stale);
  // that one is remembered for the family it happened in, so linking (which
  // moves the child into the parent's family) clears it.
  const childAccountLinked = useAppStore((s) => (s.childAccount ? s.childAccount.linked : null));
  const [gateHitFor, setGateHitFor] = useState<string | null>(null);
  const parentRequired =
    childAccountLinked === false || (gateHitFor !== null && gateHitFor === (session?.familyId ?? ''));
  function noteGate(err: unknown): boolean {
    if (!isParentRequired(err)) return false;
    setGateHitFor(session?.familyId ?? '');
    return true;
  }

  const filteredPosts = useMemo(() => {
    if (!posts || statusFilter === 'all') return posts ?? [];
    return posts.filter((p) => p.approvalStatus === statusFilter);
  }, [posts, statusFilter]);

  // Real, computed entirely from the already-fetched posts array — no new
  // backend query needed for this.
  const stats = useMemo(() => {
    const rows = posts ?? [];
    return {
      approved: rows.filter((p) => p.approvalStatus === 'approved').length,
      pending: rows.filter((p) => p.approvalStatus === 'pending').length,
      totalLikes: rows.reduce((sum, p) => sum + p.likeCount, 0),
      totalComments: rows.reduce((sum, p) => sum + p.commentCount, 0),
    };
  }, [posts]);

  function load() {
    if (!session?.familyId || !child?.childId) return;
    setLoadError(false);
    Promise.all([fetchPosts(child.childId, session.token), fetchLeaderboard(session.token)])
      .then(([postsResult, leaderboardResult]) => {
        setPosts(postsResult);
        setLeaderboard(leaderboardResult);
      })
      .catch((err) => {
        if (noteGate(err)) return;
        console.error('Sosial lenta yüklənmədi:', err);
        setLoadError(true);
      });
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (useBackend && childAccountLinked !== false) load();
  }, [useBackend, session?.familyId, child?.childId, childAccountLinked]);

  async function handleToggleLike(post: SocialPost) {
    if (!session || !child?.childId) return;
    const wasLiked = post.likedByMe;
    setPosts((rows) =>
      rows?.map((p) =>
        p.id === post.id
          ? { ...p, likedByMe: !wasLiked, likeCount: p.likeCount + (wasLiked ? -1 : 1) }
          : p,
      ) ?? rows,
    );
    try {
      await (wasLiked ? unlikePost : likePost)(child.childId, post.id, session.token);
    } catch (err) {
      // Roll back the optimistic flip on failure.
      setPosts((rows) =>
        rows?.map((p) =>
          p.id === post.id ? { ...p, likedByMe: wasLiked, likeCount: post.likeCount } : p,
        ) ?? rows,
      );
      if (!noteGate(err)) toast.error(isOffline(err) ? (err as Error).message : 'Bəyənmə göndərilə bilmədi.');
    }
  }

  async function handleApprove(post: SocialPost) {
    if (!session) return;
    const previous = post.approvalStatus;
    setPosts((rows) => rows?.map((p) => (p.id === post.id ? { ...p, approvalStatus: 'approved' } : p)) ?? rows);
    try {
      await approvePost(post.id, session.token);
    } catch (err) {
      // Never claim it's approved if the call actually failed.
      setPosts((rows) => rows?.map((p) => (p.id === post.id ? { ...p, approvalStatus: previous } : p)) ?? rows);
      toast.error(isOffline(err) ? (err as Error).message : 'Təsdiqlənə bilmədi.');
    }
  }

  async function handleSubmitPost() {
    if (!session || !child?.childId) return;
    const trimmed = caption.trim();
    if (!trimmed) {
      toast.error('Paylaşım üçün mətn yazın.');
      return;
    }
    setPosting(true);
    try {
      const created = await createPost(child.childId, trimmed, mediaEmoji, session.token);
      setPosts((rows) => (rows ? [created, ...rows] : [created]));
      setCaption('');
      setMediaEmoji(null);
      setComposing(false);
      toast.success('Paylaşım dərc edildi!');
    } catch (err) {
      if (!noteGate(err)) toast.error(isOffline(err) ? (err as Error).message : 'Paylaşım göndərilə bilmədi.');
    } finally {
      setPosting(false);
    }
  }

  return (
    <AppShell>
      <Topbar
        title={data.topbar.title}
        subtitle={data.topbar.subtitle}
        onMenuClick={openMenu}
        actions={
          <>
            <XpPill><span className="tabular-nums">⭐ {xp.toLocaleString('az-AZ')} XP</span></XpPill>
            <NotificationBell />
            <IconButton label="Tənzimləmələr" onClick={() => navigate('/tənzimləmələr')}><SettingsIcon size={17} /></IconButton>
            <AvatarButton />
          </>
        }
      />

      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        {parentRequired && session ? (
          <AddParentCard token={session.token} onLinked={() => setGateHitFor(null)} />
        ) : (
        <div className="mx-auto max-w-6xl">
          {/* The greeting banner belongs to the "İllüstrasiyalı" theme only. */}
          {illustrated && (
            <Card variant="soft" padding="lg" className="th-hero mb-6 flex items-center justify-between gap-6 overflow-hidden">
              <ThemeArt name="kids" className="-mb-6 -ml-2 hidden h-[132px] w-auto shrink-0 self-end sm:-mb-8 sm:block" />
              <div className="relative flex-1">
                <h2 className="th-hero-title font-display text-h3 font-semibold text-text-900">Ailə Sosial Məkanı</h2>
                <p className="th-hero-text mt-1 text-body-sm text-text-500">
                  Uşaqlarınız burada təhlükəsiz şəkildə paylaşım edə, yaradıcılıqlarını göstərə bilərlər.
                </p>
              </div>
            </Card>
          )}

          <div className={`grid gap-6 ${authedAsParent ? 'lg:grid-cols-[1fr_320px]' : ''}`}>
          <div className="flex min-w-0 flex-col gap-6">
            {/* Posting is the child's own action — a parent who has unlocked
                the dashboard this session shouldn't be able to compose a post
                "as" whichever child happens to be active, same reasoning as
                HabitsPage's create-habit card and Sosial's own approve action
                going the other way. */}
            {useBackend && !authedAsParent && (
              <Card padding="lg" data-tour="social-actions">
                {!composing ? (
                  <Button variant="secondary" size="sm" onClick={() => setComposing(true)}>
                    <Plus size={15} /> Yeni Paylaşım
                  </Button>
                ) : (
                  <div className="flex flex-col gap-3">
                    <Textarea
                      variant="bold"
                      size="sm"
                      value={caption}
                      onChange={(e) => setCaption(e.target.value.slice(0, MAX_CAPTION_LENGTH))}
                      placeholder="Bu gün nə etdin? (real ad və ya yer yazma)"
                      aria-label="Paylaşım mətni"
                      rows={3}
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-caption tabular-nums text-text-500">{caption.length} / {MAX_CAPTION_LENGTH}</span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          aria-pressed={mediaEmoji === null}
                          onClick={() => setMediaEmoji(null)}
                          className={`press flex size-9 items-center justify-center rounded-lg border-2 text-sm ${mediaEmoji === null ? 'border-primary bg-surface-alt' : 'border-border-soft'}`}
                          aria-label="Şəkilsiz"
                        >
                          ∅
                        </button>
                        {MEDIA_EMOJI_OPTIONS.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            aria-pressed={mediaEmoji === emoji}
                            onClick={() => setMediaEmoji(emoji)}
                            className={`press flex size-9 items-center justify-center rounded-lg border-2 text-base ${mediaEmoji === emoji ? 'border-primary bg-surface-alt' : 'border-border-soft'}`}
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <Button type="button" size="sm" variant="success" loading={posting} onClick={handleSubmitPost}>
                        <Send size={14} /> Paylaş
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setComposing(false)}>Ləğv et</Button>
                    </div>
                  </div>
                )}
              </Card>
            )}

            {useBackend && posts === null && !loadError && <LoadingState inline />}
            {useBackend && loadError && <ErrorState inline message="Sosial lenta yüklənmədi." />}

            {useBackend && authedAsParent && posts !== null && (
              <div className="flex gap-2">
                {(Object.keys(STATUS_FILTER_LABEL) as StatusFilter[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={statusFilter === f}
                    onClick={() => setStatusFilter(f)}
                    className={`press rounded-full border px-4 py-2 text-body-sm font-semibold transition-colors ${
                      statusFilter === f ? 'border-primary bg-primary text-white' : 'border-border text-text-700 hover:bg-surface-alt'
                    }`}
                  >
                    {STATUS_FILTER_LABEL[f]}
                  </button>
                ))}
              </div>
            )}

            {useBackend
              ? filteredPosts.map((post) => (
                  <PostCard
                    key={post.id}
                    post={post}
                    canApprove={authedAsParent && ownChildIds.has(post.childId)}
                    onToggleLike={() => handleToggleLike(post)}
                    onApprove={() => handleApprove(post)}
                    onCommentAdded={() =>
                      setPosts((rows) =>
                        rows?.map((p) => (p.id === post.id ? { ...p, commentCount: p.commentCount + 1 } : p)) ?? rows,
                      )
                    }
                    childId={child!.childId!}
                    token={session!.token}
                  />
                ))
              : data.posts.map((post, postIndex) => {
                  const liked = !!likedPosts[post.handle];
                  const likeCount = post.likes + (liked ? 1 : 0);
                  const mediaStyle = post.mediaFrom
                    ? { backgroundImage: `linear-gradient(135deg, ${post.mediaFrom}, ${post.mediaTo})` }
                    : { backgroundColor: post.mediaColor };
                  return (
                      <Card key={post.handle} padding="lg">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-3">
                            <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-alt text-lg"><ThemeAvatar emoji={post.avatarEmoji} name={handleName(post.handle)} /></span>
                            <div className="min-w-0">
                              <p className="truncate font-bold text-text-900">{post.handle}</p>
                              <p className="text-caption text-text-500">{post.timeAgo}</p>
                            </div>
                          </div>
                          <Badge tone="blue">✓ VALİDEYN TƏSDİQLƏDİ</Badge>
                        </div>

                        <div style={mediaStyle} className="flex aspect-[21/9] items-center justify-center rounded-xl text-5xl">
                          {post.mediaEmoji}
                        </div>

                        <p className="mt-3 text-body text-text-700">{post.caption}</p>

                        <div className="mt-3 flex items-center gap-4" data-tour={postIndex === 0 ? 'social-actions' : undefined}>
                          <motion.button
                            type="button"
                            aria-pressed={liked}
                            whileTap={{ scale: 0.92 }}
                            onClick={() => toggleLike(post.handle)}
                            className={`-mx-2 flex min-h-11 items-center gap-1.5 rounded-full px-2 text-body-sm font-bold transition-colors ${liked ? 'text-error' : 'text-text-500'}`}
                          >
                            <Heart size={16} fill={liked ? 'currentColor' : 'none'} /> <span className="tabular-nums">{likeCount}</span> Bəyənmə
                          </motion.button>
                          <span className="flex items-center gap-1.5 text-body-sm font-bold text-text-500">
                            <MessageCircle size={16} /> {post.comments} Şərh
                          </span>
                        </div>
                      </Card>
                  );
                })}
          </div>

          {/* Moderation insight (stats, leaderboard) is a parent-oversight
              concern — a child just browses/posts, with none of this chrome. */}
          {authedAsParent && (
            <div className="flex min-w-0 flex-col gap-6">
              {useBackend && posts !== null && (
                <Card padding="lg">
                  <h3 className="font-display font-semibold text-text-900">Lenta Statistikası</h3>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <StatTile label="Təsdiqlənmiş" value={stats.approved} />
                    <StatTile label="Gözləyən" value={stats.pending} />
                    <StatTile label="Ümumi Bəyənmə" value={stats.totalLikes} />
                    <StatTile label="Ümumi Şərh" value={stats.totalComments} />
                  </div>
                </Card>
              )}

              <Card padding="lg">
                <h3 className="font-display font-semibold text-text-900">{data.leaderboard.title}</h3>
                <p className="mb-4 mt-1 text-caption text-text-500">{data.leaderboard.note}</p>
                <div className="flex flex-col gap-3">
                  {(useBackend ? leaderboard ?? [] : null)?.map((row, i) => (
                    <div key={row.childId} className="flex items-center gap-3">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-alt text-xs font-bold text-text-500">
                        {i + 1}
                      </span>
                      <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-alt text-base">
                        <ThemeAvatar emoji={row.avatarEmoji} name={handleName(row.handle)} />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-body-sm font-bold text-text-900">{row.handle}</span>
                      <span className="shrink-0 text-body-sm font-bold tabular-nums text-sand-text">{row.totalXp} XP</span>
                    </div>
                  ))}
                  {!useBackend &&
                    data.leaderboard.rows.map((row) => (
                      <div key={row.rank} className="flex items-center gap-3">
                        <span
                          style={{ color: row.rankColor }}
                          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-alt text-xs font-bold"
                        >
                          {row.rank}
                        </span>
                        <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-alt text-base">
                          <ThemeAvatar emoji={row.avatarEmoji} name={row.name} />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-body-sm font-bold text-text-900">{row.name}</span>
                        <span className="shrink-0 text-body-sm font-bold text-sand-text">{row.xp}</span>
                      </div>
                    ))}
                </div>
              </Card>
            </div>
          )}
          </div>
        </div>
        )}
      </main>
    </AppShell>
  );
}

function PostCard({
  post,
  canApprove,
  onToggleLike,
  onApprove,
  onCommentAdded,
  childId,
  token,
}: {
  post: SocialPost;
  canApprove: boolean;
  onToggleLike: () => void;
  onApprove: () => void;
  onCommentAdded: () => void;
  childId: string;
  token: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [comments, setComments] = useState<SocialComment[] | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [approving, setApproving] = useState(false);

  async function handleApproveClick() {
    setApproving(true);
    try {
      await onApprove();
    } finally {
      setApproving(false);
    }
  }

  function toggleExpanded() {
    const next = !expanded;
    setExpanded(next);
    if (next && comments === null) {
      fetchComments(post.id, token)
        .then(setComments)
        .catch((err) => console.error('Şərhlər yüklənmədi:', err));
    }
  }

  async function submitComment() {
    const trimmed = commentDraft.trim();
    if (!trimmed) return;
    setSubmittingComment(true);
    try {
      const created = await createComment(childId, post.id, trimmed, null, token);
      setComments((rows) => (rows ? [...rows, created] : [created]));
      setCommentDraft('');
      onCommentAdded();
    } catch (err) {
      toast.error(isOffline(err) ? (err as Error).message : 'Şərh göndərilə bilmədi.');
    } finally {
      setSubmittingComment(false);
    }
  }

  return (
      <Card padding="lg">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-alt text-lg"><ThemeAvatar emoji={post.avatarEmoji} name={handleName(post.handle)} /></span>
            <div className="min-w-0">
              <p className="truncate font-bold text-text-900">{post.handle}</p>
            </div>
          </div>
          {post.approvalStatus === 'approved' ? (
            <Badge tone="green">✓ Təsdiqləndi</Badge>
          ) : canApprove ? (
            <Button type="button" size="sm" variant="secondary" loading={approving} onClick={handleApproveClick}>
              <Check size={13} /> Təsdiqlə
            </Button>
          ) : (
            <Badge tone="amber">Təsdiq Gözlənilir</Badge>
          )}
        </div>

        {post.mediaEmoji && (
          <div className="flex aspect-[21/9] items-center justify-center rounded-xl bg-surface-alt text-5xl">
            {post.mediaEmoji}
          </div>
        )}

        <p className="mt-3 text-body text-text-700">{post.caption}</p>

        <div className="mt-3 flex items-center gap-4">
          <motion.button
            type="button"
            aria-pressed={post.likedByMe}
            whileTap={{ scale: 0.92 }}
            onClick={onToggleLike}
            className={`-mx-2 flex min-h-11 items-center gap-1.5 rounded-full px-2 text-body-sm font-bold transition-colors ${post.likedByMe ? 'text-error' : 'text-text-500'}`}
          >
            <Heart size={16} fill={post.likedByMe ? 'currentColor' : 'none'} /> <span className="tabular-nums">{post.likeCount}</span> Bəyənmə
          </motion.button>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={toggleExpanded}
            className="press flex min-h-11 items-center gap-1.5 rounded-full px-2 text-body-sm font-bold text-text-500 hover:text-text-900"
          >
            <MessageCircle size={16} /> <span className="tabular-nums">{post.commentCount}</span> Şərh
            <ChevronDown size={14} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
          </button>
        </div>

        {expanded && (
          <div className="mt-4 flex flex-col gap-3 border-t border-border-soft pt-4">
            {comments === null && <LoadingState inline />}
            {comments?.map((c) => (
              <div key={c.id} className="flex items-start gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-alt text-sm"><ThemeAvatar emoji={c.avatarEmoji} name={handleName(c.handle)} /></span>
                <div className="min-w-0">
                  <p className="text-caption font-bold text-text-900">{c.handle}</p>
                  <p className="text-body-sm text-text-700">{c.body}</p>
                </div>
              </div>
            ))}
            {comments?.length === 0 && <p className="text-caption text-text-500">Hələ şərh yoxdur.</p>}
            <div className="flex gap-2">
              <Input
                variant="bold"
                size="sm"
                fullWidth={false}
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && submitComment()}
                placeholder="Şərh yaz..."
                aria-label="Şərh"
                enterKeyHint="send"
                className="min-w-0 flex-1"
              />
              <Button type="button" size="sm" variant="primary" loading={submittingComment} onClick={submitComment} aria-label="Şərhi göndər">
                <Send size={13} />
              </Button>
            </div>
          </div>
        )}
      </Card>
  );
}

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl bg-surface-alt px-3 py-2.5">
      <p className="text-body-lg font-bold tabular-nums text-text-900">{value}</p>
      <p className="text-caption text-text-500">{label}</p>
    </div>
  );
}
