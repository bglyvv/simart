import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Mail, Phone, Store, X } from 'lucide-react';
import { toast } from 'sonner';
import AdminShell, { useOpenMobileMenu } from '../components/AdminShell';
import Topbar from '../components/PageTopbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Tabs from '../components/ui/Tabs';
import Badge from '../components/ui/Badge';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import LoadingState from '../components/ui/LoadingState';
import EmptyState from '../components/ui/EmptyState';
import { formatDateTime } from '../lib/examService';
import { useAdminStore } from '../store/useAdminStore';
import { approvePartner, listPartners, rejectPartner, type AdminPartner, type PartnerStatus } from '../lib/partnerService';
import { businessTypes } from '../data/partnerAuth.json';

const STATUS_BADGE: Record<PartnerStatus, { label: string; tone: 'amber' | 'green' | 'red' }> = {
  pending: { label: 'Təsdiq gözləyir', tone: 'amber' },
  active: { label: 'Aktiv', tone: 'green' },
  rejected: { label: 'Rədd edildi', tone: 'red' },
};

const EMPTY_TEXT: Record<PartnerStatus, string> = {
  pending: 'Gözləyən müraciət yoxdur.',
  active: 'Hələ aktiv partnyor yoxdur.',
  rejected: 'Rədd edilmiş müraciət yoxdur.',
};

const TYPE_LABEL: Record<string, string> = Object.fromEntries(businessTypes.map((t) => [t.value, t.label]));

/** /admin/partners — businesses sign up on /partners/qeydiyyat and wait here
 *  for approval («Gözləyənlər», first). The admin approves or rejects them;
 *  a rejected one can still be approved later. Partners have no
 *  deactivation. */
export default function AdminPartnersPage() {
  const openMenu = useOpenMobileMenu();
  const token = useAdminStore((s) => s.admin?.token ?? '');
  const [tab, setTab] = useState<PartnerStatus>('pending');
  // Every partner, split into the tabs here so the pending count is known.
  const [partners, setPartners] = useState<AdminPartner[] | null>(null);
  const [rejecting, setRejecting] = useState<AdminPartner | null>(null);
  const [approving, setApproving] = useState<AdminPartner | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // On the first load with nothing pending, open «Aktiv» instead.
  const firstLoad = useRef(true);

  const load = useCallback(() => {
    listPartners(token)
      .then((list) => {
        setPartners(list);
        if (firstLoad.current) {
          firstLoad.current = false;
          if (!list.some((p) => p.status === 'pending')) setTab('active');
        }
      })
      .catch((err) => {
        setPartners((prev) => prev ?? []);
        // A fixed id: a repeated load (StrictMode, a reload after an action)
        // replaces the toast instead of stacking a second one.
        toast.error(err instanceof Error ? err.message : 'Partnyorlar yüklənmədi.', { id: 'admin-partners-load' });
      });
  }, [token]);
  useEffect(load, [load]);

  const pendingCount = partners?.filter((p) => p.status === 'pending').length ?? 0;
  const shown = partners?.filter((p) => p.status === tab) ?? null;

  async function act(id: string, action: () => Promise<void>, success: string) {
    setBusyId(id);
    try {
      await action();
      toast.success(success);
    } catch (err) {
      // 404/409: someone else changed it meanwhile; the reload shows how.
      toast.error(err instanceof Error ? err.message : 'Alınmadı.');
    } finally {
      setBusyId(null);
      load();
    }
  }

  return (
    <AdminShell>
      <Topbar title="Partnyorlar" subtitle="Partnyor hesabları və qeydiyyat müraciətləri" onMenuClick={openMenu} />
      <div className="flex flex-col gap-5 p-4 sm:p-8">
        <Tabs
          ariaLabel="Partnyorlar"
          idPrefix="partners"
          tabs={[
            { key: 'pending', label: pendingCount ? `Gözləyənlər (${pendingCount})` : 'Gözləyənlər' },
            { key: 'active', label: 'Aktiv' },
            { key: 'rejected', label: 'Rədd edilənlər' },
          ]}
          active={tab}
          onChange={setTab}
        />
        {shown === null ? (
          <LoadingState />
        ) : shown.length === 0 ? (
          <EmptyState icon={<Store size={22} />} title={EMPTY_TEXT[tab]} />
        ) : (
          <Card padding="md">
            <ul className="flex flex-col divide-y divide-border-soft">
              {shown.map((p) => {
                const badge = STATUS_BADGE[p.status] ?? STATUS_BADGE.active;
                const busy = busyId === p.partnerId;
                const typeLabel = p.businessType ? TYPE_LABEL[p.businessType] ?? p.businessType : null;
                return (
                  <li key={p.partnerId} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-[min(100%,15rem)] flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-text-900 [overflow-wrap:anywhere]">{p.businessName}</p>
                        <Badge tone={badge.tone} className="!px-2 !py-0.5">
                          {badge.label}
                        </Badge>
                        {typeLabel && (
                          <Badge tone="purple" className="!px-2 !py-0.5">
                            {typeLabel}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 flex items-start gap-1.5 text-body-sm text-text-500">
                        <Mail size={14} aria-hidden className="mt-0.5 shrink-0" />
                        <span className="[overflow-wrap:anywhere]">{p.email}</span>
                      </p>
                      {p.phone && (
                        <p className="mt-0.5 flex items-start gap-1.5 text-body-sm text-text-500">
                          <Phone size={14} aria-hidden className="mt-0.5 shrink-0" />
                          <a href={`tel:${p.phone.replace(/[^\d+]/g, '')}`} className="tabular-nums hover:text-text-900 hover:underline">
                            {p.phone}
                          </a>
                        </p>
                      )}
                      <p className="mt-0.5 text-caption text-text-400">
                        {`Qeydiyyat: ${formatDateTime(p.createdAt)}`}
                        {p.status !== 'pending' && p.reviewedAt
                          ? ` · ${p.status === 'active' ? 'Təsdiqlənib' : 'Rədd edilib'}: ${formatDateTime(p.reviewedAt)}`
                          : ''}
                      </p>
                    </div>
                    {p.status === 'pending' ? (
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" loading={busy} onClick={() => setApproving(p)}>
                          <Check size={14} aria-hidden /> Təsdiqlə
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setRejecting(p)}>
                          <X size={14} aria-hidden className="text-error" /> Rədd et
                        </Button>
                      </div>
                    ) : p.status === 'rejected' ? (
                      <Button size="sm" variant="secondary" loading={busy} onClick={() => setApproving(p)}>
                        <Check size={14} aria-hidden /> Təsdiqlə
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>

      <ConfirmDialog
        open={!!approving}
        onClose={() => setApproving(null)}
        title="Partnyoru təsdiqləmək?"
        confirmLabel="Təsdiqlə"
        text={`${approving?.businessName ?? ''} partnyor panelinə daxil olub mükafat kodlarını təsdiqləyə və mükafat təklif edə biləcək.`}
        onConfirm={() => {
          const p = approving;
          setApproving(null);
          if (p) act(p.partnerId, () => approvePartner(p.partnerId, token), `${p.businessName} təsdiqləndi. İndi daxil ola bilər.`);
        }}
      />

      <ConfirmDialog
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title="Müraciəti rədd etmək?"
        tone="danger"
        confirmLabel="Rədd et"
        text={`${rejecting?.businessName ?? ''} partnyor kimi daxil ola bilməyəcək. Fikrinizi dəyişsəniz, «Rədd edilənlər» bölməsindən sonradan təsdiqləyə bilərsiniz.`}
        onConfirm={() => {
          const p = rejecting;
          setRejecting(null);
          if (p) act(p.partnerId, () => rejectPartner(p.partnerId, token), 'Müraciət rədd edildi.');
        }}
      />
    </AdminShell>
  );
}
