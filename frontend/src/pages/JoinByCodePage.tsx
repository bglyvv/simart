import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { Link2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import AuthLayout from '../components/AuthLayout';
import Button from '../components/ui/Button';
import LoadingState from '../components/ui/LoadingState';
import { useAppStore, useFamilySession, useLinkContext } from '../store/useAppStore';
import {
  previewInvite,
  linkAccount,
  linkErrorText,
  normalizeInviteCode,
  formatInviteCode,
  wrongKindText,
  linkOutcomeText,
  linkBlockedText,
  linkedToastText,
  type InvitePreview,
} from '../lib/identityService';

type State =
  | { status: 'loading' }
  | { status: 'ready'; preview: InvitePreview }
  | { status: 'error'; message: string };

/** /qosul/:code — what an invite link (and its QR) opens. Logged in: a
 *  preview ("X ilə bağlanılsın?") and a confirm. Logged out: the login page,
 *  which comes back here afterwards (signup keeps the same `next`). */
export default function JoinByCodePage() {
  const { code: rawCode = '' } = useParams();
  const navigate = useNavigate();
  const session = useFamilySession();
  const applyMe = useAppStore((s) => s.applyMe);
  const childCount = useAppStore((s) => s.children.length);
  const linkCtx = useLinkContext();
  // A child whose family already has two parents can't link anyone: said up
  // front, with «Bağla» off (the backend would answer `family_full`).
  const blocked = linkBlockedText(linkCtx);
  const code = normalizeInviteCode(rawCode);
  const token = session?.token ?? '';
  const kind = session?.kind ?? 'parent';

  const [state, setState] = useState<State>({ status: 'loading' });
  const [linking, setLinking] = useState(false);

  useEffect(() => {
    if (!code || !token) return;
    let cancelled = false;
    previewInvite(code, token)
      .then((preview) => {
        if (cancelled) return;
        setState(preview.kind === kind ? { status: 'error', message: wrongKindText(kind) } : { status: 'ready', preview });
      })
      .catch((err) => {
        if (!cancelled) setState({ status: 'error', message: linkErrorText(err, kind) });
      });
    return () => {
      cancelled = true;
    };
  }, [code, token, kind]);

  if (!session || !token) {
    return <Navigate to={`/giris?next=${encodeURIComponent(`/qosul/${code ?? rawCode}`)}`} replace />;
  }

  const home = kind === 'child' ? '/ana-sehife' : childCount > 0 ? '/aile-qapisi' : '/usaq-elave-et';

  async function link() {
    if (!code || state.status !== 'ready' || blocked) return;
    setLinking(true);
    try {
      const me = await linkAccount(code, token);
      applyMe(me);
      toast.success(linkedToastText(state.preview.name, kind));
      navigate(kind === 'child' ? '/sosial' : me.kind === 'parent' && me.children.length > 0 ? '/aile-qapisi' : '/usaq-elave-et', {
        replace: true,
      });
    } catch (err) {
      setState({ status: 'error', message: linkErrorText(err, kind) });
    } finally {
      setLinking(false);
    }
  }

  const current: State = !code
    ? { status: 'error', message: 'Kod düzgün deyil. Kod 8 simvoldan ibarətdir, məsələn ABCD-2345.' }
    : state;

  return (
    <AuthLayout
      eyebrow="Ailə Profili"
      title={kind === 'child' ? 'Hesabları bağla.' : 'Hesabları bağlayın.'}
      description="Valideyn və uşaq hesabı bir ailədə birləşəndə bütün bölmələr açılır."
    >
      <div className="flex flex-col items-center text-center">
        {current.status === 'loading' && <LoadingState label="Kod yoxlanılır…" />}

        {current.status === 'ready' && (
          <>
            <div className="flex size-16 items-center justify-center rounded-full bg-surface-alt text-text-700">
              <Link2 size={28} aria-hidden />
            </div>
            <h2 className="mt-5 font-display text-h2 font-semibold break-words text-text-900">
              {current.preview.name} ilə bağlanılsın?
            </h2>
            <p role={blocked ? 'alert' : undefined} className={`mt-3 ${blocked ? 'font-medium text-error' : 'text-text-500'}`}>
              {blocked ?? linkOutcomeText(current.preview.name, linkCtx)}
            </p>
            <p className="mt-2 font-mono text-body-sm text-text-400">{code && formatInviteCode(code)}</p>
            <div className="mt-7 flex w-full flex-col-reverse gap-3 sm:flex-row">
              <Button variant="outline" full onClick={() => navigate(home)} disabled={linking}>
                Ləğv et
              </Button>
              <Button full onClick={link} loading={linking} disabled={!!blocked}>
                Bağla
              </Button>
            </div>
          </>
        )}

        {current.status === 'error' && (
          <>
            <div className="flex size-16 items-center justify-center rounded-full bg-error-tint text-error">
              <TriangleAlert size={28} aria-hidden />
            </div>
            <h2 className="mt-5 font-display text-h2 font-semibold text-text-900">Bağlamaq alınmadı</h2>
            <p role="alert" className="mt-3 text-text-500">
              {current.message}
            </p>
            <Button full className="mt-7" onClick={() => navigate(home)}>
              Ana səhifəyə qayıt
            </Button>
          </>
        )}
      </div>
    </AuthLayout>
  );
}
