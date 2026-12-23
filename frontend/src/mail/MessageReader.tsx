import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Download, Forward, ImageOff, Loader2, Mail, MailOpen, Paperclip, PenLine, Reply, ReplyAll, Star } from 'lucide-react';
import { toast } from 'sonner';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import ErrorState from '../components/ui/ErrorState';
import Skeleton from '../components/ui/Skeleton';
import { initialsOf } from '../components/ui/initials';
import copy from '../data/mail.json';
import { fetchMailAttachment, mailErrorCode, type MailAddress, type MailAttachment, type MailMessage, type MessageRef } from '../lib/mailService';
import IconButton from './IconButton';
import { HtmlBody, TextBody } from './MessageBody';
import { replyRecipients } from './composeStore';
import { displayName, fileSize, fill, fullAddress, longDate, safeName, sameEmail } from './format';
import { changeFlags, openMessage, useMailbox } from './mailboxStore';
import { ACTION_ICONS, FOLDER_ACTIONS, type ActionKey } from './messageActions';
import { mailToken } from './session';

const text = copy.reader;

export interface ReaderHandlers {
  onBack: () => void;
  onAction: (action: ActionKey, uids: number[]) => void;
  onReply: (message: MailMessage, all: boolean) => void;
  onForward: (message: MailMessage) => void;
  onEditDraft: (message: MailMessage) => void;
  onMailTo: (email: string) => void;
}

export default function MessageReader(handlers: ReaderHandlers) {
  const open = useMailbox((s) => s.open);
  if (!open) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState icon={<Mail size={22} />} title={copy.empty.reader.title} text={copy.empty.reader.text} />
      </div>
    );
  }
  const key = `${open.folder}/${open.uidValidity}-${open.uid}`;
  if (open.message) return <Message key={key} message={open.message} source={open} {...handlers} />;
  return (
    <>
      <div className="flex h-14 shrink-0 items-center border-b border-border px-2 md:hidden">
        <IconButton label={copy.actions.back} onClick={handlers.onBack}>
          <ArrowLeft size={20} aria-hidden />
        </IconButton>
      </div>
      {open.status === 'error' ? (
        <ReaderError key={key} source={open} code={open.error} onBack={handlers.onBack} />
      ) : (
        <ReaderSkeleton />
      )}
    </>
  );
}

function ReaderError({ source, code, onBack }: { source: MessageRef; code: ReturnType<typeof mailErrorCode> | null; onBack: () => void }) {
  const gone = code === 'not_found' || code === 'stale' || code === 'invalid';
  if (!gone) return <ErrorState message={copy.errors[code ?? 'unknown']} onRetry={() => void openMessage(source)} className="px-6 pt-24!" />;
  return (
    <div role="alert" className="flex flex-1 items-center justify-center px-6">
      <EmptyState
        icon={<MailOpen size={22} />}
        title={text.gone}
        action={
          <Button type="button" size="sm" variant="secondary" onClick={onBack}>
            {text.toList}
          </Button>
        }
      />
    </div>
  );
}

function Message({ message, source, onBack, onAction, onReply, onForward, onEditDraft, onMailTo }: { message: MailMessage; source: MessageRef } & ReaderHandlers) {
  const own = useMailbox((s) => s.address);
  // The list is the fresher of the two after a refresh.
  const listed = useMailbox((s) =>
    s.folder === source.folder && s.uidValidity === source.uidValidity ? s.messages.find((m) => m.uid === source.uid) : undefined,
  );
  const { seen, flagged } = listed ?? message;
  const [showImages, setShowImages] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Opened from the list or a link: start reading at the subject, unless the
  // user is already busy elsewhere (writing a letter).
  useEffect(() => {
    if (!document.activeElement?.closest('[data-letter]')) headingRef.current?.focus({ preventScroll: true });
  }, []);

  const { folder, uid, uidValidity } = source;
  const isDraft = folder === 'drafts';
  const everyone = replyRecipients(message, own, true);
  const canReplyAll = everyone.to.length + everyone.cc.length > replyRecipients(message, own, false).to.length;

  const replies: { key: string; label: string; icon: ReactNode; run: () => void }[] = isDraft
    ? [{ key: 'edit', label: copy.actions.editDraft, icon: <PenLine size={17} aria-hidden />, run: () => onEditDraft(message) }]
    : [
        { key: 'reply', label: copy.actions.reply, icon: <Reply size={17} aria-hidden />, run: () => onReply(message, false) },
        ...(canReplyAll
          ? [{ key: 'all', label: copy.actions.replyAll, icon: <ReplyAll size={17} aria-hidden />, run: () => onReply(message, true) }]
          : []),
        { key: 'forward', label: copy.actions.forward, icon: <Forward size={17} aria-hidden />, run: () => onForward(message) },
      ];

  return (
    <article className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-0.5 border-b border-border px-2">
        <IconButton label={copy.actions.back} onClick={onBack} className="md:hidden">
          <ArrowLeft size={20} aria-hidden />
        </IconButton>
        {replies.map((r) => (
          <button
            key={r.key}
            type="button"
            title={r.label}
            onClick={r.run}
            className="press focus-ring-inset hidden h-10 shrink-0 items-center gap-2 rounded-sm px-3 text-body-sm font-medium text-text-700 hover:bg-surface-alt hover:text-text-900 md:flex pointer-coarse:h-11"
          >
            {r.icon}
            <span className="sr-only lg:not-sr-only">{r.label}</span>
          </button>
        ))}
        <span className="flex-1" />
        {!isDraft && folder !== 'sent' && (
          <IconButton
            label={seen ? copy.actions.markUnread : copy.actions.markRead}
            onClick={() => {
              void changeFlags(folder, uidValidity, [uid], { seen: !seen });
              // Staying would look read again; the list shows it as unread.
              if (seen) onBack();
            }}
          >
            {seen ? <Mail size={18} aria-hidden /> : <MailOpen size={18} aria-hidden />}
          </IconButton>
        )}
        <IconButton
          label={flagged ? copy.list.unstar : copy.list.star}
          aria-pressed={flagged}
          onClick={() => void changeFlags(folder, uidValidity, [uid], { flagged: !flagged })}
        >
          <Star size={18} aria-hidden className={flagged ? 'fill-sand text-sand' : ''} />
        </IconButton>
        {FOLDER_ACTIONS[folder].map((action) => (
          <IconButton key={action} label={copy.actions[action]} onClick={() => onAction(action, [uid])}>
            {ACTION_ICONS[action]}
          </IconButton>
        ))}
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-4xl px-4 py-5 lg:px-8">
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="font-display text-h3 font-semibold text-text-900 outline-none [overflow-wrap:anywhere]"
          >
            {message.subject.trim() || copy.list.noSubject}
          </h2>
          <Envelope message={message} />
          {message.attachments.length > 0 && <Attachments list={message.attachments} source={source} />}

          <div className="mt-5 border-t border-border-soft pt-5">
            {message.html && message.hasRemoteImages && !showImages && (
              <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-sm bg-bg px-4 py-2">
                <p className="flex min-w-56 flex-1 items-center gap-2.5 text-caption text-text-700">
                  <ImageOff size={16} aria-hidden className="shrink-0" />
                  {text.imagesBlocked}
                </p>
                <button
                  type="button"
                  onClick={() => setShowImages(true)}
                  className="focus-ring h-10 rounded-sm text-body-sm font-semibold text-primary hover:underline"
                >
                  {text.showImages}
                </button>
              </div>
            )}
            {message.html ? <HtmlBody html={message.html} showImages={showImages} /> : <TextBody text={message.text} onMailTo={onMailTo} />}
          </div>
        </div>
      </div>

      {/* Phones: the replies sit within the thumb's reach. */}
      <div className="flex shrink-0 gap-1 border-t border-border px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] md:hidden">
        {replies.map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={r.run}
            className="press focus-ring-inset flex h-12 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-sm text-[12px] leading-tight font-medium text-text-700"
          >
            {r.icon}
            <span className="max-w-full truncate">{r.label}</span>
          </button>
        ))}
      </div>
    </article>
  );
}

function Envelope({ message }: { message: MailMessage }) {
  const [open, setOpen] = useState(false);
  const { from } = message;
  // A reply that goes somewhere else is worth seeing before writing it.
  const otherReply = message.replyTo.filter((a) => !from || !sameEmail(a.email, from.email));
  const rows: [string, MailAddress[]][] = [
    [text.to, message.to],
    [text.cc, message.cc],
    [text.bcc, message.bcc],
  ];
  const recipients = [...message.to, ...message.cc, ...message.bcc].map(displayName).join(', ');

  return (
    <div className="mt-4 flex gap-3">
      <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-alt text-body-sm font-semibold text-primary">
        {from ? initialsOf(displayName(from)) : '?'}
      </span>
      <div className="min-w-0 flex-1 text-body-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <p className="min-w-0 [overflow-wrap:anywhere]">
            <span className="font-semibold text-text-900">{from ? displayName(from) : copy.list.noSender}</span>
            {from && safeName(from) && <span className="text-text-500"> {from.email}</span>}
          </p>
          <time dateTime={message.date} className="text-caption text-text-500 tabular-nums">
            {longDate(message.date)}
          </time>
        </div>
        {open ? (
          <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
            {rows.map(([label, list]) =>
              list.length ? (
                <div key={label} className="contents">
                  <dt className="text-text-500">{label}</dt>
                  <dd className="text-text-700 [overflow-wrap:anywhere]">{list.map(fullAddress).join(', ')}</dd>
                </div>
              ) : null,
            )}
          </dl>
        ) : null}
        <p className="flex items-center gap-2 text-caption text-text-500">
          {!open && recipients && (
            <span className="min-w-0 truncate">
              {text.to}: {recipients}
            </span>
          )}
          {recipients && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              className="focus-ring -my-1 shrink-0 rounded-sm py-1 font-medium text-primary hover:underline pointer-coarse:-my-2 pointer-coarse:py-3"
            >
              {open ? text.hideDetails : text.details}
            </button>
          )}
        </p>
        {otherReply.length > 0 && (
          <p className="mt-1 text-caption text-text-700 [overflow-wrap:anywhere]">
            {text.replyTo}: {otherReply.map(fullAddress).join(', ')}
          </p>
        )}
      </div>
    </div>
  );
}

function Attachments({ list, source }: { list: MailAttachment[]; source: MessageRef }) {
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());

  async function download(attachment: MailAttachment) {
    if (busy.has(attachment.index)) return;
    const token = mailToken();
    setBusy((b) => new Set(b).add(attachment.index));
    try {
      const url = URL.createObjectURL(await fetchMailAttachment(source, attachment.index, token));
      const link = document.createElement('a');
      link.href = url;
      link.download = attachment.filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      if (mailErrorCode(err) !== 'unauthorized') toast.error(text.downloadFailed);
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(attachment.index);
        return next;
      });
    }
  }

  return (
    <section className="mt-4" aria-label={fill(text.attachments, { n: list.length })}>
      <ul className="flex flex-wrap gap-2">
        {list.map((attachment) => (
          <li key={attachment.index} className="max-w-full">
            <button
              type="button"
              aria-label={`${fill(text.download, { name: attachment.filename })}, ${fileSize(attachment.size)}`}
              aria-busy={busy.has(attachment.index) || undefined}
              title={attachment.filename}
              onClick={() => void download(attachment)}
              className="press focus-ring flex h-11 max-w-full items-center gap-2 rounded-sm border border-border px-3 text-body-sm text-text-900 hover:bg-surface-alt"
            >
              <Paperclip size={15} aria-hidden className="shrink-0 text-text-500" />
              <span className="max-w-56 min-w-0 truncate">{attachment.filename}</span>
              <span className="shrink-0 text-caption text-text-500">{fileSize(attachment.size)}</span>
              {busy.has(attachment.index) ? (
                <Loader2 size={15} aria-hidden className="shrink-0 animate-spin text-primary motion-reduce:animate-none" />
              ) : (
                <Download size={15} aria-hidden className="shrink-0 text-primary" />
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReaderSkeleton() {
  return (
    <div aria-busy className="mx-auto w-full max-w-4xl px-4 py-5 md:mt-14 lg:px-8">
      <Skeleton className="h-6 w-3/5" />
      <div className="mt-5 flex gap-3">
        <Skeleton className="size-10 shrink-0" rounded="rounded-full" />
        <div className="flex-1">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-2 h-3 w-56 max-w-full" />
        </div>
      </div>
      <div className="mt-10 flex flex-col gap-3">
        {['w-full', 'w-11/12', 'w-4/5', 'w-2/3'].map((w) => (
          <Skeleton key={w} className={`h-3.5 ${w}`} />
        ))}
      </div>
    </div>
  );
}
