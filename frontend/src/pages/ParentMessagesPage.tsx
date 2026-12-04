import { useMemo, useState } from 'react';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import ChatView from '../components/chat/ChatView';
import { useAppStore, useActiveChild } from '../store/useAppStore';
import type { Viewer } from '../lib/chatService';

/** /usaq-mesajlari (parent PIN) — a child's chats with teachers and groups,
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
            <select
              value={childId ?? ''}
              onChange={(e) => setPicked(e.target.value)}
              aria-label="Uşaq"
              className="h-10 rounded-sm border border-border bg-surface px-3 text-body-sm font-semibold text-text-900"
            >
              {children.map((c) => (
                <option key={c.localId} value={c.childId ?? ''}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : undefined
        }
      />
      <div className="p-4 md:p-6">
        {viewer ? (
          <ChatView
            key={viewer.id}
            viewer={viewer}
            readOnly
            className="h-[calc(100dvh-76px-64px-2rem)] md:h-[calc(100dvh-76px-3rem)]"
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
