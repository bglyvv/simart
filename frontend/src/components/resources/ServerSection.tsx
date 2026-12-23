import { CircleCheck, OctagonAlert } from 'lucide-react';
import ErrorState from '../ui/ErrorState';
import EmptyState from '../ui/EmptyState';
import { formatDateTime } from '../../lib/examService';
import type { ServerResources } from '../../lib/resourcesService';
import labels from '../../data/adminResources.json';
import { UNKNOWN, formatBytes, formatCores, formatCount, formatDuration, usageLevel, worstHealth } from './format';
import { Fact, Facts, HealthBadge, Section, SectionSkeleton, UsageMeter } from './parts';
import type { Resource } from './useResource';

const SERVICE_LABELS: Record<string, string> = labels.services;

export default function ServerSection({ resource }: { resource: Resource<ServerResources> }) {
  const { data, error, loading, retry, retrying } = resource;
  const down = data?.services.filter((s) => !s.ok).length ?? 0;
  const health = data
    ? error
      ? 'stale'
      : down > 0
        ? 'critical'
        : worstHealth([
            usageLevel(data.memory.usedBytes, data.memory.limitBytes),
            usageLevel(data.cpu.usedCores, data.cpu.limitCores),
          ])
    : null;

  return (
    <Section
      id="resources-server"
      title="Server"
      text="Açıq səhifədə hər 10 saniyədən bir yenilənir."
      badge={health && <HealthBadge health={health} />}
      busy={loading && !data}
    >
      {!data ? (
        error ? (
          <ErrorState message={error.message} onRetry={retry} retrying={loading || retrying} />
        ) : (
          <SectionSkeleton className="h-96" />
        )
      ) : (
        <>
          <div className="grid gap-5 md:grid-cols-2">
            <UsageMeter label="Yaddaş" used={data.memory.usedBytes} limit={data.memory.limitBytes} format={formatBytes} />
            <UsageMeter label="Prosessor" used={data.cpu.usedCores} limit={data.cpu.limitCores} format={formatCores} />
          </div>

          <Facts>
            <Fact
              label="Fasiləsiz işləyir"
              value={formatDuration(data.uptimeSeconds)}
              note={`Başlayıb: ${formatDateTime(data.startedAt)}`}
            />
            <Fact label="Versiya" value={data.version ?? UNKNOWN} />
            <Fact
              label="Baza bağlantıları"
              value={`${formatCount(data.dbPool.inUse)} istifadədə`}
              note={`${formatCount(data.dbPool.open)} açıq, ən çoxu ${formatCount(data.dbPool.max)}`}
            />
            <Fact
              label="Canlı viktorinalar"
              value={formatCount(data.live.quizzes)}
              note={`${formatCount(data.live.quizPlayers)} oyunçu`}
            />
            <Fact
              label="Canlı dərslər"
              value={formatCount(data.live.lessons)}
              note={`${formatCount(data.live.lessonStudents)} şagird`}
            />
          </Facts>

          <div>
            <h3 className="mb-2 text-body-sm font-semibold text-text-700">
              Xidmətlər{down > 0 && <span className="text-error"> · {down} xidmət işləmir</span>}
            </h3>
            {data.services.length === 0 ? (
              <EmptyState compact title="Xidmətlər haqqında məlumat yoxdur." />
            ) : (
              <ul className="grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3">
                {data.services.map((s) => (
                  <li key={s.name} className="flex items-center justify-between gap-3 border-b border-border-soft py-2 text-body-sm">
                    <span className="min-w-0 text-text-700">{SERVICE_LABELS[s.name] ?? s.name}</span>
                    {s.ok ? (
                      <span className="flex shrink-0 items-center gap-1.5 text-success">
                        <CircleCheck size={15} aria-hidden /> İşləyir
                      </span>
                    ) : (
                      <span className="flex shrink-0 items-center gap-1.5 font-semibold text-error">
                        <OctagonAlert size={15} aria-hidden /> İşləmir
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Room for the longest message, so a failed refresh moves nothing. */}
          <p className="min-h-14 text-caption text-text-500 sm:min-h-10 xl:min-h-5">
            {error ? (
              <span role="alert" className="font-medium text-error">
                {error.message} Son məlumat: {formatDateTime(data.takenAt)}.
              </span>
            ) : (
              `Son məlumat: ${formatDateTime(data.takenAt)}`
            )}
          </p>
        </>
      )}
    </Section>
  );
}
