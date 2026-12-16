import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { Brain, Target, Flame, Zap, Sparkles, TrendingDown, TrendingUp, Dumbbell, CheckCircle2, Timer } from 'lucide-react';
import { toast } from 'sonner';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar, { XpPill } from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import IconTile from '../components/ui/IconTile';
import RadarChart from '../components/RadarChart';
import InfoTip from '../components/ui/InfoTip';
import SkillRadarInfo from '../components/SkillRadarInfo';
import { Icon } from '../lib/icons';
import { useAppStore, useActiveChild, GAME_CATALOG, EMPTY_ARRAY } from '../store/useAppStore';
import { celebrate, bigCelebrate } from '../lib/confetti';
import { fetchGameLevels, fetchGamePlays, fetchOpenGameSessions, GameApiError, recordGamePlay, startGameSession, type GamePlay } from '../lib/gamesService';
import { formatTime } from '../lib/formatTime';
import {
  computeLevel,
  dailySeed,
  gameOfTheDay,
  gameXpAt,
  isToday,
  levelHint,
  LEVEL_LABEL,
  LEVEL_STYLE,
  LEVELS,
  START_LEVEL,
  type Difficulty,
  type GameLevel,
  type GameProps,
} from '../lib/gameDaily';
import { MONTHS_AZ, todayIso } from '../lib/dob';
import { averageScore, DAY_MS, fromBackend, fromLocal, inWindow, playStreak, skillScores, SKILLS, strongestWeakest } from '../lib/gameStats';
import MemoryGame from '../games/MemoryGame';
import SudokuGame from '../games/SudokuGame';
import SequenceGame from '../games/SequenceGame';
import ColorGame from '../games/ColorGame';
import WordGame from '../games/WordGame';
import TangramGame from '../games/TangramGame';
import gamesData from '../data/games.json';

const GAME_COMPONENTS: Record<string, ComponentType<GameProps>> = {
  memory: MemoryGame,
  sudoku: SudokuGame,
  sequence: SequenceGame,
  colors: ColorGame,
  words: WordGame,
  tangram: TangramGame,
};

export default function GamesPage() {
  const openMenu = useOpenMobileMenu();
  const parent = useAppStore((s) => s.parent);
  const child = useActiveChild();
  const xp = child?.xp ?? 0;
  const addXp = useAppStore((s) => s.addXp);
  const gameHistory = child?.gameHistory ?? EMPTY_ARRAY;
  const recordGameResult = useAppStore((s) => s.recordGameResult);
  const openLocalGame = useAppStore((s) => s.openLocalGame);

  // A child added through the real signup/login flow has both a familyId and
  // a childId — only then does a real play history exist to read from/write
  // to. A child added via the standalone "davam edə bilərsən" path keeps the
  // exact old local-only Zustand behavior, same split every other
  // backend-wired feature in this app already has.
  const useBackend = !!(parent?.familyId && child?.childId);

  const [activeGameId, setActiveGameId] = useState<string | null>(null);
  // the round being played: its level and seed are fixed when it opens, and
  // its clock started when it was first opened (`base`, device ms)
  const [session, setSession] = useState<{ difficulty: Difficulty; seed: string; sessionId: string | null; base: number } | null>(null);
  const [result, setResult] = useState<{ score: number; xp: number; change: 'up' | 'down' | null; level: Difficulty; seconds: number } | null>(null);
  // games a backend-synced child opened today and hasn't completed (clocks running)
  const [serverOpen, setServerOpen] = useState<Record<string, OpenGame>>({});
  // the game whose session is being opened on the server (button shows "Açılır…")
  const [opening, setOpening] = useState<string | null>(null);
  // the server's levels for a backend-synced child (local ones are computed)
  const [serverLevels, setServerLevels] = useState<Record<string, GameLevel>>({});

  // Real play history for a backend-synced child — replaces the local-only
  // `gameHistory` for stats/plays-count purposes. Null until the first fetch
  // resolves (or always, for a local-only child); stays empty rather than
  // blocking the page on a slow/failed fetch.
  const [backendPlays, setBackendPlays] = useState<GamePlay[]>([]);
  useEffect(() => {
    if (!useBackend || !child?.childId || !parent) return;
    let cancelled = false;
    fetchGamePlays(child.childId, parent.token, 300)
      .then((plays) => {
        if (!cancelled) setBackendPlays(plays);
      })
      .catch((err) => console.error('Oyun tarixçəsi yüklənmədi:', err));
    fetchGameLevels(child.childId, parent.token)
      .then((levels) => {
        if (!cancelled) setServerLevels(levels);
      })
      .catch((err) => console.error('Oyun səviyyələri yüklənmədi:', err));
    fetchOpenGameSessions(child.childId, parent.token)
      .then((list) => {
        if (cancelled) return;
        const at = Date.now();
        setServerOpen(Object.fromEntries(list.map((gs) => [gs.gameId, { sessionId: gs.id, difficulty: gs.difficulty, base: at - gs.elapsedSeconds * 1000 }])));
      })
      .catch((err) => console.error('Açıq oyunlar yüklənmədi:', err));
    return () => {
      cancelled = true;
    };
  }, [useBackend, child?.childId, parent?.token]);

  const activeGame = GAME_CATALOG.find((g) => g.id === activeGameId);
  const ActiveComponent = activeGameId ? GAME_COMPONENTS[activeGameId] : null;
  const childKey = child?.childId ?? child?.localId ?? 'child';
  const featured = gameOfTheDay(GAME_CATALOG);

  // where the child stands in each game: the server's answer for a synced
  // child, otherwise worked out from the local history with the same rules
  const levels = useMemo(() => {
    if (useBackend) return serverLevels;
    const out: Record<string, GameLevel> = {};
    for (const g of GAME_CATALOG) {
      const plays = gameHistory.filter((h) => h.gameId === g.id).reverse();
      out[g.id] = computeLevel(plays);
    }
    return out;
  }, [useBackend, serverLevels, gameHistory]);
  const levelOf = (id: string) => levels[id] ?? START_LEVEL;

  // Each game can be played once a day (the server enforces it too). This is
  // today's play of a game, if there is one (histories are newest first).
  const todaysPlay = (id: string) => {
    const history: readonly { gameId: string; playedAt: number | string; score: number; durationSeconds?: number | null }[] = useBackend ? backendPlays : gameHistory;
    return history.find((h) => h.gameId === id && isToday(h.playedAt)) ?? null;
  };
  const playedToday = (id: string) => todaysPlay(id) !== null;
  // a game opened today and not completed: its clock is still running
  const openOf = (id: string): OpenGame | null => {
    if (useBackend) return serverOpen[id] ?? null;
    const local = child?.openGames?.[id];
    return local && local.date === todayIso() ? { sessionId: null, difficulty: local.difficulty, base: local.startedAt } : null;
  };
  const playedCount = GAME_CATALOG.filter((g) => playedToday(g.id)).length;

  function begin(id: string, game: OpenGame) {
    setActiveGameId(id);
    setSession({ difficulty: game.difficulty, seed: dailySeed(childKey, id, game.difficulty, 0), sessionId: game.sessionId, base: game.base });
    setResult(null);
  }

  function refreshPlays() {
    if (child?.childId && parent) fetchGamePlays(child.childId, parent.token, 300).then(setBackendPlays).catch(() => {});
  }

  // this week's numbers and skill map, from the same history the page plays from
  const [now] = useState(() => Date.now());
  const stats = useMemo(() => {
    const records = useBackend ? fromBackend(backendPlays) : fromLocal(gameHistory);
    const week = inWindow(records, now - 7 * DAY_MS, Number.MAX_SAFE_INTEGER);
    const lastWeek = inWindow(records, now - 14 * DAY_MS, now - 7 * DAY_MS);
    const skills = skillScores(week);
    return {
      plays: week.length,
      avg: averageScore(week),
      streak: playStreak(records, now),
      xp: week.reduce((a, r) => a + r.xp, 0),
      skills,
      lastWeekSkills: skillScores(lastWeek),
      ...strongestWeakest(skills),
    };
  }, [useBackend, backendPlays, gameHistory, now]);
  // the game to practise next: one for the weakest skill, else one not played
  // this week; prefers a game of that skill not yet played today
  const skill = stats.weakest ?? stats.skills.find((sk) => sk.value === null) ?? null;
  const practiceGames = skill ? SKILLS.find((sk) => sk.key === skill.key)!.games : [];
  const practiceId = practiceGames.find((id) => !playedToday(id)) ?? practiceGames[0];
  const practice = skill ? { skill, game: GAME_CATALOG.find((g) => g.id === practiceId)! } : null;

  // Opening a game starts its clock (the server's session for a synced
  // child); opening it again the same day resumes it, clock still running.
  async function openGame(id: string) {
    if (playedToday(id)) {
      toast('Bu oyunu bu gün artıq oynamısan. Sabah yeni tapşırıq olacaq.');
      return;
    }
    if (useBackend && child?.childId && parent) {
      if (opening) return;
      setOpening(id);
      try {
        const gs = await startGameSession(child.childId, id, parent.token);
        const game: OpenGame = { sessionId: gs.id, difficulty: gs.difficulty, base: Date.now() - gs.elapsedSeconds * 1000 };
        setServerOpen((prev) => ({ ...prev, [id]: game }));
        begin(id, game);
        if (gs.resumed) toast(`Oyuna davam: vaxt ${formatTime(gs.elapsedSeconds)} əvvəl başlayıb.`);
        return;
      } catch (err) {
        if (err instanceof GameApiError && err.status === 409) {
          toast.error(err.message);
          refreshPlays();
          return;
        }
        // offline: play on with a device clock; the result is still saved if it can be
        console.error('Oyun sessiyası başlamadı:', err);
        begin(id, serverOpen[id] ?? { sessionId: null, difficulty: levelOf(id).difficulty, base: Date.now() });
        return;
      } finally {
        setOpening(null);
      }
    }
    const open = openOf(id);
    if (open) {
      begin(id, open);
      toast(`Oyuna davam: vaxt ${formatTime((Date.now() - open.base) / 1000)} əvvəl başlayıb.`);
      return;
    }
    const game: OpenGame = { sessionId: null, difficulty: levelOf(id).difficulty, base: Date.now() };
    openLocalGame(id, { date: todayIso(), startedAt: game.base, difficulty: game.difficulty });
    begin(id, game);
  }

  function announce(score: number, xp: number, before: Difficulty, after: Difficulty, seconds: number) {
    const change = LEVELS.indexOf(after) > LEVELS.indexOf(before) ? 'up' : LEVELS.indexOf(after) < LEVELS.indexOf(before) ? 'down' : null;
    setResult({ score, xp, change, level: after, seconds });
    if (score >= 80 || change === 'up') bigCelebrate();
    else celebrate();
    if (change === 'up') toast.success(`Təbriklər! ${activeGame?.title}: ${LEVEL_LABEL[after]} səviyyəyə keçdin 🚀`);
    else if (change === 'down') toast(`${activeGame?.title}: səviyyə ${LEVEL_LABEL[after]} oldu. Məşq et, yenə qalxacaqsan!`);
    else toast.success(`${activeGame?.title} bitdi! Nəticə: ${score}% (+${xp} XP)`);
  }

  async function handleFinish(score: number) {
    if (!activeGame || !session) return;
    const before = session.difficulty;
    // the game's time: from first opening it until now
    const seconds = Math.max(0, Math.round((Date.now() - session.base) / 1000));
    const gameId = activeGame.id;

    if (useBackend && child?.childId && parent) {
      try {
        const play = await recordGamePlay(child.childId, gameId, score, session.difficulty, parent.token, session.sessionId);
        addXp(play.xpAwarded);
        setBackendPlays((prev) => [play, ...prev]);
        setServerOpen((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== gameId)));
        const after = play.level?.difficulty ?? before;
        if (play.level) setServerLevels((prev) => ({ ...prev, [gameId]: play.level! }));
        announce(score, play.xpAwarded, before, after, play.durationSeconds ?? seconds);
        return;
      } catch (err) {
        if (err instanceof GameApiError && (err.status === 409 || err.status === 400)) {
          // already completed (e.g. in another tab): no XP, refresh the cards
          toast.error(err.message);
          closeModal();
          setServerOpen((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== gameId)));
          refreshPlays();
          return;
        }
        console.error('Oyun nəticəsi backend-ə yazıla bilmədi:', err);
        // Falls through to the local-only path below so the child still
        // gets credit for the play even if the network call failed.
      }
    }

    const xpEarned = gameXpAt(score, session.difficulty);
    addXp(xpEarned);
    const oldestFirst = gameHistory.filter((h) => h.gameId === activeGame.id).reverse();
    const after = computeLevel([...oldestFirst, { score, difficulty: session.difficulty }]).difficulty;
    recordGameResult({
      gameId: activeGame.id,
      gameTitle: activeGame.title,
      icon: activeGame.icon,
      iconBg: activeGame.iconBg,
      score,
      axis: activeGame.axis,
      difficulty: session.difficulty,
      durationSeconds: seconds,
    });
    announce(score, xpEarned, before, after, seconds);
  }

  // the child closing a game before it ends: the clock keeps running
  function dismiss() {
    if (session && result === null) toast('Vaxt getməyə davam edir. Oyuna bu gün qayıda bilərsən.');
    closeModal();
  }

  function closeModal() {
    setActiveGameId(null);
    setSession(null);
    setResult(null);
  }

  const [todayLabel] = useState(() => {
    const d = new Date();
    return `${d.getDate()} ${MONTHS_AZ[d.getMonth()].toLocaleLowerCase('az')}`;
  });

  return (
    <AppShell>
      <Topbar
        title={gamesData.topbar.title}
        subtitle={`${child?.name ?? 'Uşaq'} üçün ${gamesData.topbar.subtitle}`}
        onMenuClick={openMenu}
        actions={<XpPill><span className="tabular-nums">🎮 {xp.toLocaleString('az-AZ')} XP</span></XpPill>}
      />

      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-6xl">
          <p className="mb-6 flex items-center gap-2 text-body-sm font-semibold text-text-500">
            <InfoTip label="Oyunlar necə işləyir?">{gamesData.infoBanner}</InfoTip>
            <span>
              Bugünkü tapmacalar · {todayLabel} · <span className="tabular-nums">{playedCount}/{GAME_CATALOG.length}</span> oynanıldı
            </span>
          </p>

          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {GAME_CATALOG.map((g) => {
              const lv = levelOf(g.id);
              const isFeatured = g.id === featured.id;
              const today = todaysPlay(g.id);
              const open = today ? null : openOf(g.id);
              const todayTime = today ? playSeconds(today) : null;
              return (
                <div key={g.id} data-tour={isFeatured ? 'games-featured' : undefined}>
                  <Card padding="lg" className={`relative flex h-full flex-col ${isFeatured ? 'ring-2 ring-primary' : ''}`}>
                    {isFeatured && (
                      <span className="absolute -top-3 left-5 flex items-center gap-1 rounded-full bg-primary px-2.5 py-1 text-caption font-bold text-white shadow-soft">
                        <Sparkles size={12} /> Günün oyunu
                      </span>
                    )}
                    <div className="flex items-start justify-between gap-2">
                      <IconTile icon={<Icon name={g.icon} size={24} />} tint={g.iconBg} size="lg" rounded="md" />
                      <span className={`rounded-full px-2.5 py-1 text-caption font-bold ${LEVEL_STYLE[lv.difficulty]}`}>
                        {LEVEL_LABEL[lv.difficulty]}
                      </span>
                    </div>
                    <h3 className="mt-3 font-display font-semibold text-text-900">{g.title}</h3>
                    <p className="mt-1 flex-1 text-body-sm text-text-500">{g.description}</p>
                    <p className="mt-3 flex flex-wrap items-center gap-x-1 text-caption tabular-nums text-text-500">
                      {today ? (
                        <>
                          Bugünkü nəticə: {today.score}%{todayTime !== null && ` · ⏱ ${formatTime(todayTime)}`} · sabah yeni tapşırıq
                        </>
                      ) : open ? (
                        <>
                          <Timer size={13} className="text-primary" /> Başlanıb, vaxt gedir: <GameClock base={open.base} />
                        </>
                      ) : (
                        levelHint(lv)
                      )}
                    </p>
                    {today ? (
                      <p className="mt-3 flex items-center justify-center gap-1.5 rounded-xl bg-sage-tint px-3 py-2 text-body-sm font-semibold text-sage-text">
                        <CheckCircle2 size={16} /> Bu gün oynanıldı
                      </p>
                    ) : (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        full
                        className="mt-3"
                        loading={opening === g.id}
                        disabled={opening !== null && opening !== g.id}
                        onClick={() => openGame(g.id)}
                      >
                        {open ? 'Davam et ▶' : 'Oynamağa Başla ▶'}
                      </Button>
                    )}
                  </Card>
                </div>
              );
            })}
          </div>

          <p className="mb-4 mt-8 font-display text-h4 font-semibold text-text-900">🏅 Bu Həftəki Nailiyyətlər</p>
          <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-4">
                <StatCard icon={<Brain size={20} />} tint="purple" value={`${stats.plays} oyun`} label="Son 7 gündə oynanıldı" />
                <StatCard icon={<Target size={20} />} tint="green" value={stats.avg === null ? '—' : `%${stats.avg}`} label="Orta uğur nisbəti" />
                <StatCard icon={<Flame size={20} />} tint="amber" value={`${stats.streak} gün`} label="Ardıcıl oyun seriyası" />
                <StatCard icon={<Zap size={20} />} tint="blue" value={`+${stats.xp} XP`} label="Oyunlardan qazanılan XP" />
              </div>
              {practice && (
                <Card padding="lg" className="flex flex-wrap items-center gap-4">
                  <span className="flex size-10 items-center justify-center rounded-xl bg-sand-tint text-sand-text">
                    <Dumbbell size={20} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-text-900">
                      {practice.skill.value === null ? `Bu həftə ${practice.skill.label} hələ yoxlanmayıb` : `Məşq et: ${practice.skill.label}`}
                    </p>
                    <p className="text-body-sm text-text-500">
                      {practice.game.title} oyna{stats.strongest && stats.strongest.key !== practice.skill.key ? ` · ən güclü sahən: ${stats.strongest.label}` : ''}
                    </p>
                  </div>
                  {playedToday(practice.game.id) ? (
                    <span className="text-caption font-semibold text-text-500">Sabah yenidən</span>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={opening === practice.game.id}
                      disabled={opening !== null && opening !== practice.game.id}
                      onClick={() => openGame(practice.game.id)}
                    >
                      {openOf(practice.game.id) ? 'Davam et ▶' : 'Oyna ▶'}
                    </Button>
                  )}
                </Card>
              )}
            </div>
            <Card padding="lg" className="min-w-0">
              <h3 className="flex items-center gap-2 font-display font-semibold text-text-900">
                Bacarıq xəritəm
                <InfoTip label="Bal necə hesablanır?" align="end">
                  <SkillRadarInfo />
                </InfoTip>
              </h3>
              <p className="mt-1 text-caption text-text-500">Son 7 gün · qırıq xətt: əvvəlki həftə</p>
              <div className="mt-2">
                <RadarChart axes={stats.skills} previous={stats.lastWeekSkills} size={300} />
              </div>
              {stats.plays === 0 && <p className="text-center text-caption text-text-500">Bir oyun oyna, xəritən dolmağa başlasın!</p>}
            </Card>
          </div>
        </div>
      </main>

      <Modal
        open={!!activeGameId}
        onClose={dismiss}
        title={activeGame && session ? `${activeGame.title} · ${LEVEL_LABEL[session.difficulty]}` : activeGame?.title}
      >
        {ActiveComponent && session && result === null && (
          <>
            <p className="-mt-2 mb-3 flex items-center gap-1.5 text-caption text-text-500">
              <Timer size={14} className="text-primary" />
              <span className="font-bold text-text-900">
                <GameClock base={session.base} />
              </span>
              · vaxt oyunu açanda başladı, bitirəndə dayanacaq
            </p>
            <ActiveComponent key={session.seed} onFinish={handleFinish} difficulty={session.difficulty} seed={session.seed} />
          </>
        )}
        {result !== null && activeGame && (
          <div className="flex flex-col items-center py-4 text-center">
            <p className="text-5xl">{result.change === 'up' ? '🚀' : result.score >= 80 ? '🏆' : result.score >= 50 ? '🎉' : '💪'}</p>
            <p className="mt-3 font-display text-h3 font-semibold tabular-nums text-text-900">Nəticə: {result.score}%</p>
            <p className="mt-1 text-body-sm font-semibold text-primary">+{result.xp} XP</p>
            <p className="mt-1 flex items-center gap-1 text-body-sm text-text-500">
              <Timer size={14} /> Vaxt: {formatTime(result.seconds)}
            </p>
            <p className="mt-1 text-body-sm text-text-500">
              {result.score >= 80 ? 'Əla iş! Davam et!' : result.score >= 50 ? 'Yaxşı cəhd!' : 'Növbəti dəfə daha yaxşı olacaq!'}
            </p>
            {result.change && (
              <p
                className={`mt-4 flex items-center gap-2 rounded-full px-4 py-2 text-body-sm font-bold ${
                  result.change === 'up' ? LEVEL_STYLE[result.level] : 'bg-surface-alt text-text-700'
                }`}
              >
                {result.change === 'up' ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
                {result.change === 'up' ? `Yeni səviyyə: ${LEVEL_LABEL[result.level]}` : `Səviyyə: ${LEVEL_LABEL[result.level]}`}
              </p>
            )}
            <p className="mt-4 text-caption text-text-500">Bu oyunu bu gün oynadın. Sabah yeni tapşırıq gələcək.</p>
            <div className="mt-4 flex w-full gap-3">
              <Button variant="primary" full onClick={closeModal}>Bağla</Button>
            </div>
          </div>
        )}
      </Modal>
    </AppShell>
  );
}

interface OpenGame {
  sessionId: string | null;
  difficulty: Difficulty;
  /** device ms when the game's clock started */
  base: number;
}

/** Seconds a completed play took (backend plays and local results). */
function playSeconds(p: { durationSeconds?: number | null }): number | null {
  return p.durationSeconds ?? null;
}

/** A clock counting up from `base` (device ms), ticking every second. */
function GameClock({ base }: { base: number }) {
  const [at, setAt] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setAt(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="tabular-nums">{formatTime((at - base) / 1000)}</span>;
}

function StatCard({ icon, tint, value, label }: { icon: ReactNode; tint: 'purple' | 'green' | 'amber' | 'blue'; value: string; label: string }) {
  const tintClass = { purple: 'bg-surface-alt text-text-700', green: 'bg-sage-tint text-sage-text', amber: 'bg-sand-tint text-sand-text', blue: 'bg-surface-alt text-text-700' }[tint];
  return (
    <Card padding="lg" className="flex flex-col items-center text-center sm:items-start sm:text-left">
      <span className={`flex size-10 items-center justify-center rounded-xl ${tintClass}`}>{icon}</span>
      <p className="mt-3 font-display text-h4 font-semibold tabular-nums text-text-900">{value}</p>
      <p className="text-caption text-text-500">{label}</p>
    </Card>
  );
}
