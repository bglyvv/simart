import { useMemo, useState } from 'react';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Select from '../components/ui/Select';
import ChatView from '../components/chat/ChatView';
import { useAppStore, useActiveChild } from '../store/useAppStore';
import type { Viewer } from '../lib/chatService';

/** /usaq-mesajlari (parent view) — a child's chats with teachers and groups,
 *  read-only: nothing can be sent and nothing is marked as read. */
export default function ParentMessagesPage() {
  const openMenu = useOpenMobileMenu();
  const token = useAppStore((s) => s.parent?.token);
  const allChildren = useAppStore((s) => s.children);
  const children = useMemo(() => allChildren.filter((c) => !!c.childId), [allChildren]);
  const active = useActiveChild();
  const [picked, setPicked] = useState<string | null>(null);
  const childId = picked ?? (children.find((c) => c.childId === active?.childId) ?? children[0])?.childId ?? null;
  const viewer = useMemo<Viewer | null>(
    () => (token && childId ? { kind: 'child', token, id: childId } : null),
    [token, childId],
  );

  return (
    <AppShell>
      <Topbar
        title="Uşaq Mesajları"
        subtitle="Uşağınızın müəllimləri və sinif qrupları ilə yazışması"
        onMenuClick={openMenu}
        actions={
          children.length > 1 ? (
            <Select
              value={childId ?? ''}
              onChange={setPicked}
              aria-label="Uşaq"
              fullWidth={false}
              className="w-44 font-semibold"
              options={children.map((c) => ({ value: c.childId ?? '', label: c.name }))}
            />
          ) : undefined
        }
      />
      <div className="p-4 md:p-6">
        {viewer ? (
          <ChatView
            key={viewer.id}
            viewer={viewer}
            readOnly
            className="h-[calc(100dvh-var(--beta-h)-76px-64px-2rem)] md:h-[calc(100dvh-var(--beta-h)-76px-3rem)]"
          />
        ) : (
          <Card padding="lg" className="text-center text-body text-text-700">
            Mesajlar qeydiyyatdan keçmiş uşaq profilləri üçündür.
          </Card>
        )}
      </div>
    </AppShell>
  );
}
