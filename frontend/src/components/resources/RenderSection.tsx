import type { ReactNode } from 'react';
import { ExternalLink, KeyRound } from 'lucide-react';
import Badge from '../ui/Badge';
import EmptyState from '../ui/EmptyState';
import ErrorState from '../ui/ErrorState';
import { formatDateTime } from '../../lib/examService';
import type { LevelMetric, RenderRange, RenderResources, TotalMetric } from '../../lib/resourcesService';
import labels from '../../data/adminResources.json';
import { UNKNOWN, formatBytes, formatCores, formatCount, formatDuration } from './format';
import MetricChart from './MetricChart';
import { Fact, Facts, Section, SectionSkeleton } from './parts';
import type { Resource } from './useResource';

type Tone = 'green' | 'purple' | 'amber' | 'red';
const DEPLOY_STATUS = labels.deployStatuses as Record<string, { label: string; tone: Tone }>;
const REGIONS: Record<string, string> = labels.regions;
const PLANS: Record<string, string> = labels.plans;

const RANGES: { key: RenderRange; label: string }[] = [
  { key: '1h', label: '1 saat' },
  { key: '24h', label: '24 saat' },
  { key: '7d', label: '7 gün' },
];

/** The link comes from Render's answer: only its own dashboard is opened. */
function safeDashboardUrl(raw: string | null | undefined): string | null {
  try {
    const url = new URL(raw ?? '');
    return url.origin === 'https://dashboard.render.com' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const formatRequests = (n: number) => `${formatCount(n)}\u00a0sorğu`;
const byteUnit = (max: number) => (max >= 1024 ** 3 ? 1024 ** 3 : 1024 ** 2);

function levelSummary(metric: LevelMetric, format: (n: number | null) => string) {
  const values = metric.points.map((p) => p.v);
  const average = values.reduce((sum, v) => sum + v, 0) / values.length;
  return `Son: ${format(values[values.length - 1])} · Orta: ${format(average)} · Ən çoxu: ${format(Math.max(...values))} · Limit: ${format(metric.limit)}`;
}

function totalSummary(metric: TotalMetric, format: (n: number) => string) {
  return `Cəmi: ${format(metric.total)} · Bir intervalda ən çoxu: ${format(Math.max(...metric.points.map((p) => p.v)))}`;
}

function ChartCard({ title, metric, children }: { title: string; metric: LevelMetric | TotalMetric | null; children: () => ReactNode }) {
  return (
    <div className="min-w-0 rounded-sm border border-border-soft p-4">
      <h4 className="mb-2 text-body-sm font-semibold text-text-700">{title}</h4>
      {metric && metric.points.length > 0 ? (
        children()
      ) : (
        <div className="flex min-h-44 items-center justify-center text-center text-body-sm text-text-500">
          {metric ? 'Bu müddət üçün məlumat yoxdur.' : 'Məlum deyil: Render bu göstəricini vermədi.'}
        </div>
      )}
    </div>
  );
}

function StatusNotice({
  data,
  partial,
  retry,
  retrying,
}: {
  data: RenderResources;
  /** Some of the parts did come. */
  partial: boolean;
  retry: () => void;
  retrying: boolean;
}) {
  if (data.status === 'not_configured') {
    return (
      <EmptyState
        compact
        icon={<KeyRound size={22} />}
        title="Render hələ qoşulmayıb"
        text={
          <span className="block text-left">
            1. Render-də yalnız oxumaq icazəsi olan API açarı yaradın.
            <br />
            2. Açarı <b>simart-prod</b> xidmətinə <b className="[overflow-wrap:anywhere]">RENDER_API_KEY</b> adı ilə əlavə edin.
            <br />
            3. Server yenidən başlayandan sonra «Yenilə» düyməsini basın.
          </span>
        }
      />
    );
  }
  return (
    <ErrorState
      message={
        data.status === 'unauthorized'
          ? 'Render API açarını qəbul etmədi. simart-prod xidmətindəki RENDER_API_KEY dəyərini yoxlayın.'
          : partial
            ? 'Render məlumatın bir hissəsini vermədi.'
            : 'Render hazırda cavab vermir. Bir az sonra yenidən cəhd edin.'
      }
      inline={partial}
      onRetry={retry}
      retrying={retrying}
    />
  );
}

export default function RenderSection({
  resource,
  range,
  onRange,
}: {
  resource: Resource<RenderResources>;
  range: RenderRange;
  onRange: (range: RenderRange) => void;
}) {
  const { data, error, loading, retry, retrying } = resource;
  const metrics = data?.metrics ?? null;
  const hasParts = !!data && !!(data.service || data.deploys || Object.values(metrics ?? {}).some(Boolean));
  const service = data?.service ?? null;
  const dashboardUrl = safeDashboardUrl(service?.dashboardUrl);

  return (
    <Section
      id="resources-render"
      title="Render"
      text="Serverin yerləşdiyi platformanın öz göstəriciləri."
      badge={service?.suspended ? <Badge tone="red">Dayandırılıb</Badge> : undefined}
      busy={loading}
    >
      {!data ? (
        error ? (
          <ErrorState message={error.message} onRetry={retry} retrying={loading || retrying} />
        ) : (
          <SectionSkeleton className="h-96" />
        )
      ) : (
        <>
          {error ? (
            <ErrorState
              inline={hasParts}
              message={hasParts ? `${error.message} Əvvəlki məlumat göstərilir.` : error.message}
              onRetry={retry}
              retrying={loading || retrying}
            />
          ) : (
            data.status !== 'ok' && <StatusNotice data={data} partial={hasParts} retry={retry} retrying={loading || retrying} />
          )}
          {hasParts && (
            <>
              <Facts>
                <Fact label="Xidmət" value={service?.name ?? UNKNOWN} />
                <Fact label="Plan" value={service ? (PLANS[service.plan] ?? (service.plan || UNKNOWN)) : UNKNOWN} />
                <Fact label="Region" value={service ? (REGIONS[service.region] ?? (service.region || UNKNOWN)) : UNKNOWN} />
              </Facts>
              {dashboardUrl && (
                <a
                  href={dashboardUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="focus-ring inline-flex min-h-11 items-center gap-1.5 self-start rounded-sm text-body-sm font-semibold text-primary hover:underline"
                >
                  Render panelində aç <ExternalLink size={15} aria-hidden />
                  <span className="sr-only">(yeni vərəqdə)</span>
                </a>
              )}

              <div>
                <h3 className="text-body-sm font-semibold text-text-700">Son yayımlar</h3>
                {!data.deploys ? (
                  <p className="py-3 text-body-sm text-text-500">Məlum deyil: Render yayımları vermədi.</p>
                ) : data.deploys.length === 0 ? (
                  <p className="py-3 text-body-sm text-text-500">Hələ yayım olmayıb.</p>
                ) : (
                  <ul className="divide-y divide-border-soft">
                    {data.deploys.map((d) => {
                      const status = DEPLOY_STATUS[d.status] ?? { label: 'Status məlum deyil', tone: 'purple' as const };
                      return (
                        <li key={d.createdAt} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                          <div className="min-w-[min(100%,14rem)] flex-1">
                            <p className="text-body-sm font-medium text-text-900 [overflow-wrap:anywhere]">
                              {d.message || 'Açıqlama yoxdur'}
                            </p>
                            <p className="text-caption text-text-500">
                              {formatDateTime(d.createdAt)}
                              {d.commit && ` · ${d.commit}`}
                              {d.finishedAt &&
                                ` · ${formatDuration((Date.parse(d.finishedAt) - Date.parse(d.createdAt)) / 1000)} çəkib`}
                            </p>
                          </div>
                          <Badge tone={status.tone} className="!px-2 !py-0.5">
                            {status.label}
                          </Badge>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-body-sm font-semibold text-text-700">Tarixçə</h3>
                  <div role="group" aria-label="Müddət" className="flex gap-1 rounded-sm border border-border p-1">
                    {RANGES.map((r) => (
                      <button
                        key={r.key}
                        type="button"
                        aria-pressed={range === r.key}
                        onClick={() => onRange(r.key)}
                        className={`press focus-ring min-h-11 rounded-sm px-3 text-body-sm font-semibold ${
                          range === r.key ? 'bg-primary text-white' : 'text-text-700 hover:bg-surface-alt'
                        }`}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
                {error && data.range !== range ? (
                  // The old charts would stand under the wrong range.
                  <p className="py-6 text-center text-body-sm text-text-500">Bu müddət üçün qrafiklər yüklənmədi.</p>
                ) : (
                  <div
                    className={`grid gap-4 transition-opacity motion-reduce:transition-none xl:grid-cols-2 ${data.range !== range ? 'opacity-50' : ''}`}
                  >
                    <ChartCard title="Yaddaş" metric={metrics?.memory ?? null}>
                      {() => (
                        <MetricChart
                          title="Yaddaş"
                          {...metrics!.memory!}
                          range={data.range}
                          takenAt={data.takenAt}
                          format={formatBytes}
                          unitFor={byteUnit}
                          summary={levelSummary(metrics!.memory!, formatBytes)}
                        />
                      )}
                    </ChartCard>
                    <ChartCard title="Prosessor (nüvə)" metric={metrics?.cpu ?? null}>
                      {() => (
                        <MetricChart
                          title="Prosessor"
                          {...metrics!.cpu!}
                          range={data.range}
                          takenAt={data.takenAt}
                          format={formatCores}
                          summary={levelSummary(metrics!.cpu!, formatCores)}
                        />
                      )}
                    </ChartCard>
                    <ChartCard title="Trafik" metric={metrics?.bandwidth ?? null}>
                      {() => (
                        <MetricChart
                          title="Trafik"
                          points={metrics!.bandwidth!.points}
                          range={data.range}
                          takenAt={data.takenAt}
                          format={formatBytes}
                          unitFor={byteUnit}
                          summary={totalSummary(metrics!.bandwidth!, formatBytes)}
                        />
                      )}
                    </ChartCard>
                    <ChartCard title="Sorğular" metric={metrics?.requests ?? null}>
                      {() => (
                        <MetricChart
                          title="Sorğular"
                          points={metrics!.requests!.points}
                          range={data.range}
                          takenAt={data.takenAt}
                          format={formatRequests}
                          whole
                          summary={totalSummary(metrics!.requests!, formatRequests)}
                        />
                      )}
                    </ChartCard>
                  </div>
                )}
              </div>
            </>
          )}
          <p className="text-caption text-text-500">Son məlumat: {formatDateTime(data.takenAt)}</p>
        </>
      )}
    </Section>
  );
}
