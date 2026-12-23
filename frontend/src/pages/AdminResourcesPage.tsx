import { useCallback, useEffect, useState } from 'react';
import { RotateCw, ServerOff } from 'lucide-react';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/PageTopbar';
import Button from '../components/ui/Button';
import Card from '../components/ui/Card';
import EmptyState from '../components/ui/EmptyState';
import DatabaseSection from '../components/resources/DatabaseSection';
import RenderSection from '../components/resources/RenderSection';
import ServerSection from '../components/resources/ServerSection';
import { atLeastVisible, usePolling, useResource } from '../components/resources/useResource';
import {
  RESOURCES_MISSING,
  fetchDatabaseResources,
  fetchRenderResources,
  fetchServerResources,
  type RenderRange,
} from '../lib/resourcesService';

const SERVER_REFRESH_MS = 10_000;

/** /admin/resources — is the server and the database healthy, and how full
 *  are they? Three sections that load and fail on their own. Only the server
 *  section refreshes by itself: the database one would wake a sleeping
 *  database, so it loads on open and on «Yenilə» only. */
export default function AdminResourcesPage() {
  const openMenu = useOpenMobileMenu();
  const [range, setRange] = useState<RenderRange>('24h');
  const [refreshing, setRefreshing] = useState(false);

  const server = useResource(fetchServerResources);
  const database = useResource(fetchDatabaseResources);
  const render = useResource(useCallback((signal: AbortSignal) => fetchRenderResources(range, signal), [range]));
  const { reload: reloadServer } = server;
  const { reload: reloadDatabase } = database;
  const { reload: reloadRender } = render;

  // An older backend doesn't have the page: nothing to repeat.
  usePolling(reloadServer, SERVER_REFRESH_MS, !server.error?.missing);
  useEffect(() => {
    void reloadDatabase();
  }, [reloadDatabase]);
  // On open, and again when the range changes.
  useEffect(() => {
    void reloadRender();
  }, [reloadRender]);

  async function refreshAll() {
    setRefreshing(true);
    await atLeastVisible(Promise.all([reloadServer(), reloadDatabase(), reloadRender()]));
    setRefreshing(false);
  }

  const missing = [server, database, render].every((r) => !r.data && r.error?.missing);

  return (
    <AdminShell>
      <Topbar
        title="Resurslar"
        subtitle="Serverin və məlumat bazasının vəziyyəti"
        onMenuClick={openMenu}
        actions={
          <Button type="button" size="sm" variant="secondary" loading={refreshing} onClick={refreshAll}>
            <RotateCw size={15} aria-hidden /> Yenilə
          </Button>
        }
      />
      <div className="flex flex-col gap-5 p-4 sm:p-8">
        {missing ? (
          <Card padding="lg">
            <EmptyState
              icon={<ServerOff size={22} />}
              title={RESOURCES_MISSING}
              text="Serverin yeni versiyası yayımlanandan sonra «Yenilə» düyməsini basın."
            />
          </Card>
        ) : (
          <>
            <ServerSection resource={server} />
            <DatabaseSection resource={database} />
            <RenderSection resource={render} range={range} onRange={setRange} />
          </>
        )}
      </div>
    </AdminShell>
  );
}
