import { useEffect, useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { toast } from 'sonner';
import { Check, Copy, Link2, QrCode, RefreshCw, ScanLine, Share2 } from 'lucide-react';
import Button from './ui/Button';
import Input from './ui/Input';
import Modal from './ui/Modal';
import ConfirmDialog from './ui/ConfirmDialog';
import ErrorState from './ui/ErrorState';
import QrScanner from './QrScanner';
import { useAppStore, useLinkContext } from '../store/useAppStore';
import {
  fetchInvite,
  regenerateInvite,
  previewInvite,
  linkAccount,
  linkErrorText,
  normalizeInviteCode,
  formatInviteCode,
  wrongKindText,
  linkOutcomeText,
  linkBlockedText,
  linkedToastText,
  type AccountKind,
  type InviteInfo,
  type InvitePreview,
  type Me,
} from '../lib/identityService';

/** Who the other side is, in words, for the account that holds this card. */
const OTHER = {
  parent: { one: 'uşaq', code: 'Uşağın kodu', give: 'Bu kodu, linki və ya QR-ı uşağınıza göndərin — o, öz hesabından daxil edib sizə qoşulacaq.' },
  child: { one: 'valideyn', code: 'Valideynin kodu', give: 'Bu kodu, linki və ya QR-ı valideyninə göndər — o, öz hesabından daxil edib sənə qoşulacaq.' },
} as const;

/** Linking a parent and a child account, from either side: this account's own
 *  code (big, `XXXX-XXXX`), its link and QR with copy/share, "Yeni kod yarat",
 *  and a field to enter (or scan) the other side's code, with a preview and a
 *  confirm before linking. Used on the parent's add-child page and Settings,
 *  and on the child's Social lock screen and its "Valideynlərim" card. */
export default function InviteCard({
  token,
  kind,
  onLinked,
  showOwnCode = true,
  showEnterCode = true,
  className = '',
}: {
  token: string;
  /** The kind of the account holding this card. */
  kind: AccountKind;
  onLinked?: (me: Me) => void;
  showOwnCode?: boolean;
  /** Off for a linked child: it is already in a family, so only its own code
   *  (for a second parent) makes sense. */
  showEnterCode?: boolean;
  className?: string;
}) {
  return (
    <div className={`flex flex-col gap-6 ${className}`}>
      {showOwnCode && <OwnCode token={token} kind={kind} />}
      {showEnterCode && <EnterCode token={token} kind={kind} onLinked={onLinked} />}
    </div>
  );
}

function OwnCode({ token, kind }: { token: string; kind: AccountKind }) {
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [confirmNew, setConfirmNew] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const [showQr, setShowQr] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    let cancelled = false;
    fetchInvite(token)
      .then((i) => {
        if (cancelled) return;
        setInvite(i);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [token, reloadKey]);

  async function copy(text: string, what: 'code' | 'link') {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 1600);
    } catch {
      toast.error(kind === 'child' ? 'Kopyalamaq alınmadı. Mətni əl ilə seç.' : 'Kopyalamaq alınmadı. Mətni əl ilə seçin.');
    }
  }

  async function share() {
    if (!invite) return;
    try {
      await navigator.share({
        title: 'SİMART',
        text: `SİMART-da mənə qoşul. Kod: ${invite.code}`,
        url: invite.url,
      });
    } catch {
      // Cancelled by the user, or not allowed: nothing to report.
    }
  }

  async function regenerate() {
    setRegenerating(true);
    try {
      const fresh = await regenerateInvite(token);
      setInvite(fresh);
      toast.success('Yeni kod yaradıldı. Köhnə kod artıq işləmir.');
      setConfirmNew(false);
    } catch (err) {
      toast.error(linkErrorText(err, kind));
    } finally {
      setRegenerating(false);
    }
  }

  if (failed) {
    return <ErrorState inline message="Kod yüklənmədi." onRetry={() => setReloadKey((k) => k + 1)} />;
  }

  return (
    <section aria-label={kind === 'child' ? 'Mənim kodum' : 'Sizin kodunuz'} className="flex flex-col gap-4">
      <div className="rounded-xl bg-surface-alt px-4 py-5 text-center">
        <p className="text-caption font-bold uppercase tracking-wide text-text-500">
          {kind === 'child' ? 'Mənim kodum' : 'Sizin kodunuz'}
        </p>
        <p
          className="mt-2 font-mono text-[28px] font-bold leading-none tracking-[0.12em] text-text-900 tabular-nums sm:text-[34px]"
          aria-live="polite"
        >
          {invite ? invite.code : '····-····'}
        </p>
        <p className="mx-auto mt-3 max-w-sm text-body-sm text-text-500">{OTHER[kind].give}</p>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <Button size="sm" variant="outline" disabled={!invite} onClick={() => invite && copy(invite.code, 'code')}>
          {copied === 'code' ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
          {copied === 'code' ? 'Kopyalandı' : 'Kodu kopyala'}
        </Button>
        <Button size="sm" variant="outline" disabled={!invite} onClick={() => invite && copy(invite.url, 'link')}>
          {copied === 'link' ? <Check size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}
          {copied === 'link' ? 'Kopyalandı' : 'Linki kopyala'}
        </Button>
        <Button size="sm" variant="outline" disabled={!invite} onClick={() => setShowQr((v) => !v)} aria-expanded={showQr}>
          <QrCode size={15} aria-hidden /> {showQr ? 'QR-ı gizlət' : 'QR kod'}
        </Button>
        {canShare && (
          <Button size="sm" variant="outline" disabled={!invite} onClick={share}>
            <Share2 size={15} aria-hidden /> Paylaş
          </Button>
        )}
      </div>

      {showQr && invite && (
        <div className="flex flex-col items-center gap-2">
          {/* Always dark on white, whatever the theme, so any camera reads it. */}
          <div className="rounded-xl bg-white p-3">
            <QRCodeSVG value={invite.url} size={176} marginSize={1} title={`QR: ${invite.code}`} />
          </div>
          <p className="max-w-full text-center text-caption break-all text-text-500">{invite.url}</p>
        </div>
      )}

      <button
        type="button"
        onClick={() => setConfirmNew(true)}
        disabled={!invite}
        className="flex min-h-11 items-center gap-1.5 self-start rounded-sm px-1 text-body-sm font-semibold text-text-500 transition-colors hover:text-text-900 disabled:opacity-50"
      >
        <RefreshCw size={14} aria-hidden /> Yeni kod yarat
      </button>

      <ConfirmDialog
        open={confirmNew}
        onClose={() => setConfirmNew(false)}
        onConfirm={regenerate}
        loading={regenerating}
        title="Yeni kod yaradılsın?"
        text="Köhnə kod, link və QR dərhal işləməyi dayandıracaq. Artıq bağlı olan hesablar bağlı qalır."
        confirmLabel="Yeni kod yarat"
      />
    </section>
  );
}

function EnterCode({ token, kind, onLinked }: { token: string; kind: AccountKind; onLinked?: (me: Me) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [pending, setPending] = useState<{ code: string; preview: InvitePreview } | null>(null);
  const [linking, setLinking] = useState(false);
  const applyMe = useAppStore((s) => s.applyMe);
  const linkCtx = useLinkContext();

  async function check(raw: string) {
    const code = normalizeInviteCode(raw);
    if (!code) {
      setError('Kod düzgün deyil. Kod 8 simvoldan ibarətdir, məsələn ABCD-2345.');
      return;
    }
    const blocked = linkBlockedText(linkCtx);
    if (blocked) {
      setError(blocked);
      return;
    }
    setError('');
    setChecking(true);
    try {
      const preview = await previewInvite(code, token);
      if (preview.kind === kind) setError(wrongKindText(kind));
      else setPending({ code, preview });
    } catch (err) {
      setError(linkErrorText(err, kind));
    } finally {
      setChecking(false);
    }
  }

  async function link() {
    if (!pending) return;
    setLinking(true);
    try {
      const me = await linkAccount(pending.code, token);
      applyMe(me);
      toast.success(linkedToastText(pending.preview.name, kind));
      setPending(null);
      setValue('');
      onLinked?.(me);
    } catch (err) {
      setPending(null);
      setError(linkErrorText(err, kind));
    } finally {
      setLinking(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void check(value);
  }

  return (
    <section aria-label="Kodu daxil et" className="flex flex-col gap-3">
      <h4 className="font-display text-body-lg font-semibold text-text-900">Kodu daxil et</h4>
      <p className="-mt-2 text-body-sm text-text-500">
        {kind === 'child' ? 'Valideynin sənə kod göndəribsə, onu buraya yaz və ya QR-ı skan et.' : 'Uşağınız sizə kod göndəribsə, onu buraya yazın və ya QR-ı skan edin.'}
      </p>
      <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
        <Input
          value={value}
          onChange={(e) => {
            setValue(e.target.value.toUpperCase());
            if (error) setError('');
          }}
          placeholder="XXXX-XXXX"
          aria-label={OTHER[kind].code}
          aria-invalid={!!error || undefined}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={40}
          className="font-mono tracking-[0.08em]"
        />
        <div className="flex gap-2">
          <Button type="submit" size="md" loading={checking} className="flex-1 sm:flex-none">
            Yoxla
          </Button>
          <Button type="button" variant="outline" size="md" onClick={() => setScanOpen(true)} aria-label="QR kodu skan et">
            <ScanLine size={16} aria-hidden /> <span className="sm:hidden">Skan et</span>
          </Button>
        </div>
      </form>
      {error && (
        <p role="alert" className="text-body-sm font-medium text-error">
          {error}
        </p>
      )}

      <Modal open={scanOpen} onClose={() => setScanOpen(false)} title="QR kodu skan et">
        {scanOpen && (
          <QrScanner
            onScan={(text) => {
              setScanOpen(false);
              setValue(formatInviteCode(normalizeInviteCode(text) ?? text.slice(0, 40)));
              void check(text);
            }}
          />
        )}
      </Modal>

      <ConfirmDialog
        open={!!pending}
        onClose={() => setPending(null)}
        onConfirm={link}
        loading={linking}
        title={pending ? `${pending.preview.name} ilə bağlanılsın?` : ''}
        text={
          pending ? linkOutcomeText(pending.preview.name, linkCtx) : undefined
        }
        confirmLabel="Bağla"
      />
    </section>
  );
}
