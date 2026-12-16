import { useMemo } from 'react';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import ChatView from '../components/chat/ChatView';
import { useAppStore, useActiveChild } from '../store/useAppStore';
import type { Viewer } from '../lib/chatService';

/** /mesajlar — the child's chats with their teachers and class groups. */
export default function MessagesPage() {
  const openMenu = useOpenMobileMenu();
  const token = useAppStore((s) => s.parent?.token);
  const childId = useActiveChild()?.childId;
  const viewer = useMemo<Viewer | null>(
    () => (token && childId ? { kind: 'child', token, id: childId } : null),
    [token, childId],
  );
  return (
    <AppShell>
      <Topbar title="Mesajlar" subtitle="Müəllimlərinlə və sinif qruplarınla yazış" onMenuClick={openMenu} />
      <div className="p-4 md:p-6">
        {viewer ? (
          <ChatView viewer={viewer} className="h-[calc(100dvh-var(--beta-h)-76px-64px-2rem)] md:h-[calc(100dvh-var(--beta-h)-76px-3rem)]" />
        ) : (
          <Card padding="lg" className="text-center text-body text-text-700">
            Mesajlar qeydiyyatdan keçmiş uşaq profili üçündür. Valideyn hesabı ilə daxil olun.
          </Card>
        )}
      </div>
    </AppShell>
  );
}
