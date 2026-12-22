import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LogOut, Columns2, User, TrendingUp, TrendingDown } from 'lucide-react';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar, { AvatarButton } from '../components/Topbar';
import Card from '../components/ui/Card';
import Skeleton from '../components/ui/Skeleton';
import RadarChart from '../components/RadarChart';
import IconTile from '../components/ui/IconTile';
import InfoTip from '../components/ui/InfoTip';
import SkillRadarInfo from '../components/SkillRadarInfo';
import { Icon } from '../lib/icons';
import { useAppStore, useActiveChild, GAME_CATALOG, type ChildProfile } from '../store/useAppStore';
import data from '../data/parentDashboard.json';
import { formatAzTime } from '../lib/date';
import { formatDateTime } from '../lib/examService';
import { LEVEL_LABEL, LEVEL_STYLE } from '../lib/gameDaily';
import { formatTime } from '../lib/formatTime';
import {
  activeDays,
  averageScore,
  DAY_MS,
  gamesForSkill,
  inWindow,
  skillScores,
  strongestWeakest,
  useChildPlays,
  type PlayRecord,
} from '../lib/gameStats';
import AvatarGlyph from '../components/ui/AvatarGlyph';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import ChildSwitcher from '../components/ChildSwitcher';

type Range = 'daily' | 'weekly' | 'monthly';
const RANGE_LABEL: Record<Range, string> = { daily: 'Gündəlik', weekly: 'Həftəlik', monthly: 'Aylıq' };
const RANGE_DAYS: Record<Range, number> = { daily: 1, weekly: 7, monthly: 30 };
const PREVIOUS_LABEL: Record<Range, string> = { daily: 'dünən', weekly: 'əvvəlki həftə', monthly: 'əvvəlki ay' };

/** Everything the page shows for one child and one period: the plays in the
 *  window, the skill radar (this period and the one before), averages and
 *  the strongest/weakest skill. Pure, so the comparison view can run it once
 *  per child. Built on the real play history (`useChildPlays`): the backend's
 *  for a synced child, the local one otherwise. */
function computeChildAnalytics(records: readonly PlayRecord[], range: Range, now: number) {
  const span = RANGE_DAYS[range] * DAY_MS;
  const current = inWindow(records, now - span, now + 1).sort((a, b) => b.playedAt - a.playedAt);
  const previous = inWindow(records, now - 2 * span, now - span);
  const skills = skillScores(current);
  const previousSkills = skillScores(previous);
  const { strongest, weakest } = strongestWeakest(skills);
  const unmeasured = skills.filter((s) => s.value === null);

  // overall skill level vs the previous period, over the skills measured in both
  const both = skills.filter((s, i) => s.value !== null && previousSkills[i].value !== null);
  const trend = both.length
    ? Math.round(both.reduce((a, s) => a + s.value! - previousSkills.find((p) => p.key === s.key)!.value!, 0) / both.length)
    : null;

  return {
    current,
    skills,
    previousSkills,
    strongest,
    weakest,
    unmeasured,
    trend,
    avg: averageScore(current),
    days: activeDays(current),
  };
}

function whenLabel(at: number, now: number): string {
  const d = new Date(at);
  const today = new Date(now);
  const yesterday = new Date(now - DAY_MS);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return `Bu gün, ${formatAzTime(d)}`;
  if (same(d, yesterday)) return `Dünən, ${formatAzTime(d)}`;
  return formatDateTime(d.toISOString());
}

export default function ParentDashboardPage() {
  const openMenu = useOpenMobileMenu();
  const navigate = useNavigate();
  const child = useActiveChild();
  const parent = useAppStore((s) => s.parent);
  const allChildren = useAppStore((s) => s.children);
  const resetAll = useAppStore((s) => s.resetAll);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [range, setRange] = useState<Range>('weekly');
  // A one-time snapshot, not a live clock — this page doesn't need the
  // filter boundary to tick in real time, and computing it during render
  // would call the impure Date.now() there.
  const [now] = useState(() => Date.now());
  // Hidden entirely for a single-child family, same as the sidebar's own
  // ChildSwitcher — there's nothing to compare yet.
  const [mode, setMode] = useState<'single' | 'compare'>('single');

  const { records, loading } = useChildPlays(child, parent);
  const a = useMemo(() => computeChildAnalytics(records, range, now), [records, range, now]);
  const name = child?.name ?? 'Uşağınız';

  // Leave first, then clear: clearing while still here would let the route
  // guard redirect to plain /giris before this navigate runs.
  function signOut() {
    navigate('/giris', { replace: true });
    resetAll();
  }

  return (
    <AppShell>
      <Topbar
        title={data.topbar.title}
        subtitle={data.topbar.subtitle}
        onMenuClick={openMenu}
        actions={
          <>
            <button
              onClick={() => setConfirmSignOut(true)}
              type="button"
              className="press flex size-11 items-center justify-center rounded-full border border-border text-text-500 transition-colors hover:bg-surface-alt"
              aria-label="Çıxış"
              title="Çıxış"
            >
              <LogOut size={17} />
            </button>
            <AvatarButton />
          </>
        }
      />

      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-6xl">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-2" role="group" aria-label="Dövr">
              {(Object.keys(RANGE_LABEL) as Range[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  aria-pressed={range === r}
                  className={`press min-h-11 rounded-full border px-4 py-2 text-body-sm font-semibold transition-colors ${
                    range === r ? 'border-primary bg-primary text-white' : 'border-border text-text-700 hover:bg-surface-alt'
                  }`}
                >
                  {RANGE_LABEL[r]}
                </button>
              ))}
            </div>

            {allChildren.length > 1 && (
              <div className="flex gap-2" role="group" aria-label="Görünüş">
                <button
                  type="button"
                  onClick={() => setMode('single')}
                  aria-pressed={mode === 'single'}
                  className={`press flex min-h-11 items-center gap-1.5 rounded-full border px-4 py-2 text-body-sm font-semibold transition-colors ${
                    mode === 'single' ? 'border-primary bg-primary text-white' : 'border-border text-text-700 hover:bg-surface-alt'
                  }`}
                >
                  <User size={14} aria-hidden /> Tək
                </button>
                <button
                  type="button"
                  onClick={() => setMode('compare')}
                  aria-pressed={mode === 'compare'}
                  className={`press flex min-h-11 items-center gap-1.5 rounded-full border px-4 py-2 text-body-sm font-semibold transition-colors ${
                    mode === 'compare' ? 'border-primary bg-primary text-white' : 'border-border text-text-700 hover:bg-surface-alt'
                  }`}
                >
                  <Columns2 size={14} aria-hidden /> Müqayisə et
                </button>
              </div>
            )}
          </div>

          {mode === 'compare' && allChildren.length > 1 ? (
            <div className="-mx-4 overflow-x-auto px-4 sm:-mx-8 sm:px-8">
              <div className="grid gap-6" style={{ gridTemplateColumns: `repeat(${allChildren.length}, minmax(260px, 1fr))` }}>
                {allChildren.map((c) => (
                  <ChildAnalyticsColumn key={c.localId} childProfile={c} range={range} now={now} />
                ))}
              </div>
            </div>
          ) : (
            <div className="grid gap-6 lg:grid-cols-[260px_1fr] xl:grid-cols-[280px_1fr_300px]">
              <Card padding="lg" className="flex min-w-0 flex-col gap-5">
                <div className="flex flex-col items-center text-center">
                  <span className="flex size-16 items-center justify-center rounded-full bg-primary text-3xl">
                    <AvatarGlyph emoji={child?.avatar ?? data.profile.avatarEmoji} name={name} />
                  </span>
                  <p className="mt-3 font-bold text-text-900">{name}</p>
                  <p className="text-caption text-text-500">{child ? `${child.age} yaş · ` : ''}İzlənən profil</p>
                  {/* Whose data this is: the same picker as the sidebar's,
                      here too so it's at hand on a phone. */}
                  {allChildren.length > 1 && (
                    <div className="mt-3 w-full text-left" data-tour="analytics-child-switcher">
                      <ChildSwitcher />
                    </div>
                  )}
                </div>
                <StatList range={range} a={a} loading={loading} />
              </Card>

              <Card padding="lg" className="min-w-0" aria-busy={loading} data-tour="analytics-radar">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="flex items-center gap-2 font-display font-semibold text-text-900">
                      {data.radar.title}
                      <InfoTip label="Bal necə hesablanır?">
                        <SkillRadarInfo />
                      </InfoTip>
                    </h3>
                    <p className="mt-1 text-body-sm text-text-500">{data.radar.subtitle}</p>
                  </div>
                  <TrendBadge trend={a.trend} range={range} />
                </div>
                <div className="mt-6" data-tour="analytics-radar-chart">
                  <RadarChart axes={a.skills} previous={a.previousSkills} />
                </div>
                <RadarLegend range={range} showPrevious={a.previousSkills.some((s) => s.value !== null)} />
                {!loading && a.current.length === 0 && (
                  <p className="mt-2 text-center text-caption text-text-500">Seçilmiş dövrdə oyun oynanmayıb — xəritə ilk oyundan sonra dolacaq.</p>
                )}
              </Card>

              {/* Below xl the side column sits under the other two, its cards side by side. */}
              <div className="flex min-w-0 flex-col gap-6 lg:col-span-2 lg:grid lg:grid-cols-2 lg:items-start xl:col-span-1 xl:flex xl:items-stretch">
                <Card padding="lg">
                  <p className="flex items-center gap-2 text-body-sm font-bold uppercase tracking-wide text-text-500">
                    <Icon name="lightbulb" size={20} className="shrink-0 text-sand-text" />
                    Pedaqoji Qiymətləndirmə
                  </p>
                  <Insight name={name} a={a} loading={loading} />
                </Card>

                <Card padding="lg">
                  <h3 className="mb-4 font-display font-semibold text-text-900">Son Oyun Nəticələri</h3>
                  {loading ? (
                    <div className="flex flex-col gap-3" aria-busy role="status" aria-label="Yüklənir…">
                      {[0, 1, 2].map((i) => (
                        <div key={i} className="flex items-center gap-3">
                          <Skeleton className="size-10 shrink-0" rounded="rounded-xl" />
                          <div className="flex flex-1 flex-col gap-1.5">
                            <Skeleton className="h-4 w-3/5" />
                            <Skeleton className="h-3 w-2/5" />
                          </div>
                          <Skeleton className="h-4 w-9" />
                        </div>
                      ))}
                    </div>
                  ) : a.current.length === 0 ? (
                    <p className="text-body-sm text-text-500">Seçilmiş dövr üçün oyun nəticəsi yoxdur.</p>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {a.current.slice(0, 5).map((g, i) => {
                        const game = GAME_CATALOG.find((c) => c.id === g.gameId);
                        return (
                          <div key={i} className="flex items-center gap-3">
                            <IconTile icon={<Icon name={game?.icon ?? 'game'} size={18} />} tint={game?.iconBg ?? 'purple-100'} />
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-body-sm font-bold text-text-900">{game?.title ?? g.gameId}</p>
                              <p className="flex flex-wrap items-center gap-x-1.5 text-caption text-text-500">
                                {whenLabel(g.playedAt, now)}
                                {g.difficulty && (
                                  <span className={`rounded-full px-2 py-px text-caption font-bold ${LEVEL_STYLE[g.difficulty]}`}>{LEVEL_LABEL[g.difficulty]}</span>
                                )}
                                {g.durationSeconds !== null && <span title="Oyun vaxtı" className="tabular-nums">⏱ {formatTime(g.durationSeconds)}</span>}
                              </p>
                            </div>
                            <span className={`text-body-sm font-bold tabular-nums ${g.score >= 50 ? 'text-success' : 'text-amber-text'}`}>{g.score}%</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>
              </div>
            </div>
          )}
        </div>
      </main>

      <ConfirmDialog
        open={confirmSignOut}
        onClose={() => setConfirmSignOut(false)}
        onConfirm={signOut}
        title="Hesabdan çıxılsın?"
        text="Yenidən daxil olmaq üçün e-poçtunuz və şifrəniz lazım olacaq."
        confirmLabel="Çıx"
      />
    </AppShell>
  );
}

type Analytics = ReturnType<typeof computeChildAnalytics>;

function StatList({ range, a, loading }: { range: Range; a: Analytics; loading: boolean }) {
  const dash = loading ? '…' : '—';
  return (
    <div className="flex flex-col gap-3">
      <Stat label={`${RANGE_LABEL[range].toLocaleUpperCase('az')} OYNANAN OYUN`} value={loading ? dash : `${a.current.length} sessiya`} />
      {range !== 'daily' && <Stat label="AKTİV GÜN" value={loading ? dash : `${a.days} / ${RANGE_DAYS[range]} gün`} />}
      <Stat label="ORTA NƏTİCƏ" value={a.avg === null ? dash : `${a.avg}%`} />
      <Stat label="ƏN GÜCLÜ SAHƏ" value={a.strongest ? `${a.strongest.label} · ${a.strongest.value}` : dash} accent />
      <Stat label="GÜCLƏNDİRİLMƏLİ SAHƏ" value={a.weakest ? `${a.weakest.label} · ${a.weakest.value}` : dash} />
    </div>
  );
}

function TrendBadge({ trend, range }: { trend: number | null; range: Range }) {
  if (trend === null) return null;
  const up = trend >= 0;
  return (
    <span
      className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-caption font-bold tabular-nums ${up ? 'bg-sage-tint text-sage-text' : 'bg-sand-tint text-sand-text'}`}
      title={`Ölçülən sahələrin orta dəyişməsi, ${PREVIOUS_LABEL[range]} ilə müqayisədə`}
    >
      {up ? <TrendingUp size={14} aria-hidden /> : <TrendingDown size={14} aria-hidden />}
      {up ? '+' : ''}
      {trend} bal · {PREVIOUS_LABEL[range]}
    </span>
  );
}

function RadarLegend({ range, showPrevious }: { range: Range; showPrevious: boolean }) {
  return (
    <div className="mt-3 flex flex-col items-center gap-1 text-caption text-text-500">
      <div className="flex flex-wrap justify-center gap-4">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-4 rounded-sm border-2 border-sage bg-sage/35" /> Bu dövr
        </span>
        {showPrevious && (
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0 w-4 border-t-2 border-dashed border-text-400" /> {PREVIOUS_LABEL[range][0].toLocaleUpperCase('az') + PREVIOUS_LABEL[range].slice(1)}
          </span>
        )}
      </div>
    </div>
  );
}

function Insight({ name, a, loading }: { name: string; a: Analytics; loading: boolean }) {
  const text = 'mt-3 text-body-sm leading-relaxed text-text-700';
  if (loading) {
    return (
      <div className="mt-3 flex flex-col gap-2" aria-busy role="status" aria-label="Yüklənir…">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  }
  if (!a.strongest) {
    return <p className={text}>Seçilmiş dövrdə {name} heç bir zəka oyunu oynamayıb. Gündə bir-iki qısa oyun bacarıq xəritəsini doldurmağa kömək edəcək.</p>;
  }
  return (
    <div className={text}>
      <p>
        {name} ən güclü nəticəni <b>{a.strongest.label}</b> sahəsində göstərir ({a.strongest.value} bal).
        {a.weakest && (
          <>
            {' '}
            <b>{a.weakest.label}</b> sahəsini gücləndirmək üçün <b>{gamesForSkill(a.weakest.key)}</b> tövsiyə olunur.
          </>
        )}
      </p>
      {a.unmeasured.length > 0 && (
        <p className="mt-2 text-text-500">
          Bu dövrdə ölçülməyən: {a.unmeasured.map((s) => s.label).join(', ')}. Bunun üçün {a.unmeasured.map((s) => gamesForSkill(s.key)).join(', ')} oynamaq olar.
        </p>
      )}
    </div>
  );
}

/** One child's column in the side-by-side comparison view — the same math as
 * the single-child view, with that child's own play history. */
function ChildAnalyticsColumn({ childProfile, range, now }: { childProfile: ChildProfile; range: Range; now: number }) {
  const parent = useAppStore((s) => s.parent);
  const { records, loading } = useChildPlays(childProfile, parent);
  const a = useMemo(() => computeChildAnalytics(records, range, now), [records, range, now]);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card padding="lg" className="flex flex-col items-center gap-2 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-primary text-2xl"><AvatarGlyph emoji={childProfile.avatar} name={childProfile.name} /></span>
        <p className="font-bold text-text-900">{childProfile.name}</p>
        <p className="text-caption text-text-500">{childProfile.age} yaş</p>
        <div className="mt-2 w-full text-left">
          <StatList range={range} a={a} loading={loading} />
        </div>
      </Card>

      <Card padding="lg" className="min-w-0" aria-busy={loading}>
        <div className="flex justify-end">
          <TrendBadge trend={a.trend} range={range} />
        </div>
        <div className="flex justify-center">
          <RadarChart axes={a.skills} previous={a.previousSkills} size={240} />
        </div>
        {!loading && a.current.length === 0 && (
          <p className="mt-3 text-center text-caption text-text-500">Seçilmiş dövrdə oyun oynanmayıb.</p>
        )}
      </Card>
    </div>
  );
}

function Stat({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="border-t border-border-soft pt-3 first:border-0 first:pt-0">
      <p className="text-caption font-bold tracking-wide text-text-500">{label}</p>
      <p className={`mt-1 text-body-lg font-bold tabular-nums ${accent ? 'text-success' : 'text-text-900'}`}>{value}</p>
    </div>
  );
}
