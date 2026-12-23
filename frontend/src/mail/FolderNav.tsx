import { Link } from 'react-router-dom';
import { FileText, Inbox, LogOut, OctagonAlert, PenLine, Send, Signature, Trash2, type LucideIcon } from 'lucide-react';
import LogoMark from '../components/LogoMark';
import copy from '../data/mail.json';
import { FOLDER_SLUGS, type FolderSlug } from '../lib/mailService';
import { fill } from './format';
import { useMailbox } from './mailboxStore';

const ICONS: Record<FolderSlug, LucideIcon> = {
  inbox: Inbox,
  sent: Send,
  drafts: FileText,
  spam: OctagonAlert,
  trash: Trash2,
};

/** The folders. `rail`: icons only until xl (tablets and small laptops);
 *  otherwise the full list, as in the phone drawer. */
export default function FolderNav({
  active,
  rail = false,
  onCompose,
  onSignatures,
  onSignOut,
}: {
  active: FolderSlug;
  rail?: boolean;
  onCompose: () => void;
  onSignatures: () => void;
  onSignOut: () => void;
}) {
  const folders = useMailbox((s) => s.folders);
  const address = useMailbox((s) => s.address);

  // In the rail, labels stay for screen readers and show from xl.
  const label = rail ? 'sr-only xl:not-sr-only xl:min-w-0 xl:flex-1 xl:truncate' : 'min-w-0 flex-1 truncate';
  const item = `focus-ring-inset relative flex h-11 w-full items-center gap-3 rounded-sm text-body-sm ${
    rail ? 'justify-center xl:justify-start xl:px-3' : 'px-3'
  }`;

  return (
    <div className="flex h-full flex-col gap-1 overflow-y-auto border-r border-border bg-bg p-3">
      <div className={`flex h-12 items-center ${rail ? 'justify-center xl:justify-start xl:px-2' : 'px-2'}`}>
        {rail && (
          <span className="xl:hidden">
            <LogoMark height={18} />
          </span>
        )}
        <span className={rail ? 'hidden xl:block' : ''}>
          <LogoMark height={34} />
        </span>
      </div>

      <button
        type="button"
        onClick={onCompose}
        title={copy.nav.compose}
        className={`press focus-ring my-2 flex h-11 items-center justify-center gap-2 rounded-sm bg-primary text-body-sm font-semibold text-white hover:brightness-95`}
      >
        <PenLine size={17} aria-hidden className="shrink-0" />
        <span className={rail ? 'sr-only xl:not-sr-only' : ''}>{copy.nav.compose}</span>
      </button>

      <nav aria-label={copy.nav.label}>
        <ul className="flex flex-col gap-0.5">
          {FOLDER_SLUGS.map((slug) => {
            const Icon = ICONS[slug];
            const counts = folders?.find((f) => f.slug === slug);
            // Drafts are never "unread"; how many there are is what helps.
            const count = !counts || slug === 'sent' ? 0 : slug === 'drafts' ? counts.total : counts.unread;
            const current = slug === active;
            return (
              <li key={slug}>
                <Link
                  to={`/${slug}`}
                  aria-current={current ? 'page' : undefined}
                  title={copy.folders[slug]}
                  className={`${item} transition-colors ${
                    current ? 'bg-surface-alt font-semibold text-primary' : 'font-medium text-text-700 hover:bg-surface-alt/60'
                  }`}
                >
                  <Icon size={18} aria-hidden className="shrink-0" />
                  <span className={label}>{copy.folders[slug]}</span>
                  {count > 0 && (
                    <span
                      className={`text-caption tabular-nums ${slug === 'inbox' ? 'font-semibold' : ''} ${
                        rail
                          ? 'absolute top-0.5 right-0 rounded-full bg-primary px-1.5 leading-[18px] text-white xl:static xl:bg-transparent xl:px-0 xl:text-inherit'
                          : ''
                      }`}
                    >
                      <span aria-hidden>{count > 999 ? '999+' : count}</span>
                      <span className="sr-only">
                        {fill(slug === 'drafts' ? copy.nav.count : copy.nav.unread, { n: count })}
                      </span>
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="mt-auto border-t border-border pt-2">
        {address && (
          <p className={`truncate px-3 py-1 text-caption text-text-500 ${rail ? 'hidden xl:block' : ''}`} title={address}>
            {address}
          </p>
        )}
        <button
          type="button"
          onClick={onSignatures}
          title={copy.nav.signatures}
          aria-haspopup="dialog"
          className={`${item} font-medium text-text-700 transition-colors hover:bg-surface-alt/60`}
        >
          <Signature size={18} aria-hidden className="shrink-0" />
          <span className={`${label} text-left`}>{copy.nav.signatures}</span>
        </button>
        <button
          type="button"
          onClick={onSignOut}
          title={copy.nav.signOut}
          className={`${item} font-medium text-text-700 transition-colors hover:bg-surface-alt/60`}
        >
          <LogOut size={18} aria-hidden className="shrink-0" />
          <span className={`${label} text-left`}>{copy.nav.signOut}</span>
        </button>
      </div>
    </div>
  );
}
