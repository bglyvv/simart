import { CloudOff, KeyRound, Lock, MailX, PlugZap, WifiOff, type LucideIcon } from 'lucide-react';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import copy from '../data/mail.json';
import type { MailErrorCode } from '../lib/mailService';

type ProblemKey = 'forbidden' | 'not_configured' | 'mail_auth_failed' | 'mail_unavailable' | 'offline' | 'unknown';

const ICONS: Record<ProblemKey, LucideIcon> = {
  forbidden: Lock,
  not_configured: PlugZap,
  mail_auth_failed: KeyRound,
  mail_unavailable: CloudOff,
  offline: WifiOff,
  unknown: MailX,
};

/** The mailbox can't be shown at all. Says which side the problem is on, so
 *  nobody signs out and in again for something only the server can fix. */
export default function ProblemState({
  code,
  retrying,
  onRetry,
  onSignOut,
}: {
  code: MailErrorCode;
  retrying: boolean;
  onRetry: () => void;
  onSignOut: () => void;
}) {
  const key = code in ICONS ? (code as ProblemKey) : 'unknown';
  const Icon = ICONS[key];
  return (
    <div role="alert" className="flex flex-1 items-center justify-center overflow-y-auto bg-surface px-6">
      <EmptyState
        icon={<Icon size={22} />}
        title={copy.problems[key].title}
        text={copy.problems[key].text}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {key === 'forbidden' ? (
              <Button type="button" size="sm" onClick={onSignOut}>
                {copy.problems.otherAccount}
              </Button>
            ) : (
              <>
                <Button type="button" size="sm" loading={retrying} onClick={onRetry}>
                  {copy.problems.retry}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={onSignOut}>
                  {copy.nav.signOut}
                </Button>
              </>
            )}
          </div>
        }
      />
    </div>
  );
}
