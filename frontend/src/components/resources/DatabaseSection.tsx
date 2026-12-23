import { Fragment } from 'react';
import EmptyState from '../ui/EmptyState';
import ErrorState from '../ui/ErrorState';
import { formatDateTime } from '../../lib/examService';
import type { DatabaseResources } from '../../lib/resourcesService';
import { UNKNOWN, formatBytes, formatCount, usageLevel, worstHealth } from './format';
import { HealthBadge, Section, SectionSkeleton, UsageMeter } from './parts';
import type { Resource } from './useResource';

export default function DatabaseSection({ resource }: { resource: Resource<DatabaseResources> }) {
  const { data, error, loading, retry, retrying } = resource;
  const health = data
    ? error
      ? 'stale'
      : worstHealth([usageLevel(data.sizeBytes, data.limitBytes), usageLevel(data.connections, data.maxConnections)])
    : null;

  return (
    <Section
      id="resources-database"
      title="Məlumat bazası"
      text="Yatan bazanı oyatmamaq üçün yalnız səhifə açılanda və «Yenilə» düyməsi ilə yüklənir."
      badge={health && <HealthBadge health={health} />}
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
          {error && <ErrorState inline message={`${error.message} Əvvəlki məlumat göstərilir.`} onRetry={retry} retrying={loading || retrying} />}
          <div className="grid gap-5 md:grid-cols-2">
            <UsageMeter label="Həcm" used={data.sizeBytes} limit={data.limitBytes} format={formatBytes} />
            <UsageMeter label="Bağlantılar" used={data.connections} limit={data.maxConnections} format={formatCount} />
          </div>

          {data.tables.length === 0 ? (
            <EmptyState compact title="Bazada cədvəl yoxdur." />
          ) : (
            <table className="w-full table-fixed text-body-sm">
              <caption className="pb-2 text-left font-semibold text-text-700">
                Ən böyük cədvəllər{' '}
                <span className="font-normal text-text-500">
                  ({formatCount(data.tables.length)} / {formatCount(data.tableCount)})
                </span>
              </caption>
              <thead>
                <tr className="border-b border-border text-caption text-text-500">
                  <th scope="col" className="py-2 text-left font-medium">
                    Cədvəl
                  </th>
                  <th scope="col" className="w-20 py-2 text-right font-medium sm:w-1/4">
                    Həcm
                  </th>
                  <th scope="col" className="w-26 py-2 pl-2 text-right font-medium sm:w-1/4">
                    Sətir (təxmini)
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.tables.map((t) => (
                  <tr key={t.name} className="border-b border-border-soft">
                    <th scope="row" className="py-2 pr-2 text-left font-medium text-text-900 [overflow-wrap:anywhere]">
                      {/* A long name breaks after an underscore. */}
                      {t.name.split(/(?<=_)/).map((part, i) => (
                        <Fragment key={i}>
                          {i > 0 && <wbr />}
                          {part}
                        </Fragment>
                      ))}
                    </th>
                    <td className="py-2 text-right text-caption text-text-700 tabular-nums [overflow-wrap:anywhere] sm:text-body-sm">{formatBytes(t.sizeBytes)}</td>
                    <td className="py-2 pl-2 text-right text-caption text-text-700 tabular-nums [overflow-wrap:anywhere] sm:text-body-sm">
                      {t.rows == null ? <span className="text-text-500">{UNKNOWN}</span> : `~${formatCount(t.rows).replace(/\u00a0/g, ' ')}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="text-caption text-text-500">Son məlumat: {formatDateTime(data.takenAt)}</p>
        </>
      )}
    </Section>
  );
}
