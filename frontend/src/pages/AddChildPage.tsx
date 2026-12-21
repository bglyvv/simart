import { Navigate, useNavigate } from 'react-router-dom';
import { ArrowLeft, LogOut } from 'lucide-react';
import AuthLayout from '../components/AuthLayout';
import InviteCard from '../components/InviteCard';
import { useAppStore } from '../store/useAppStore';
import data from '../data/familyAuth.json';

const { linkChild: copy } = data;

/** /usaq-elave-et — "Uşaq əlavə et". Children sign up themselves now; a
 *  parent links one with the child's code (or gives the child their own code,
 *  link or QR). A parent with no children yet lands here after signup and
 *  login. */
export default function AddChildPage() {
  const navigate = useNavigate();
  const parent = useAppStore((s) => s.parent);
  const isChildAccount = useAppStore((s) => !!s.childAccount);
  const childCount = useAppStore((s) => s.children.length);
  const resetAll = useAppStore((s) => s.resetAll);

  if (isChildAccount) return <Navigate to="/ana-sehife" replace />;
  if (!parent) return <Navigate to="/giris" replace />;

  function signOut() {
    resetAll();
    navigate('/giris');
  }

  return (
    <AuthLayout eyebrow={copy.eyebrow} title={copy.title} description={copy.description}>
      <div className="flex items-center justify-between gap-3">
        {childCount > 0 ? (
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="-ml-2 flex min-h-11 items-center gap-2 rounded-sm px-2 text-body-sm font-semibold text-text-500 transition-colors hover:text-text-900"
          >
            <ArrowLeft size={16} aria-hidden /> Geri
          </button>
        ) : (
          <span />
        )}
        {childCount === 0 && (
          <button
            type="button"
            onClick={signOut}
            className="-mr-2 flex min-h-11 items-center gap-2 rounded-sm px-2 text-body-sm font-semibold text-text-500 transition-colors hover:text-text-900"
          >
            <LogOut size={16} aria-hidden /> Çıxış
          </button>
        )}
      </div>

      <h2 className="mt-2 font-display text-h2 font-semibold text-text-900">Uşaq əlavə et</h2>
      <p className="mt-2 mb-7 text-text-500">
        Uşağınız SİMART-da öz hesabını yaradır («Qeydiyyat» → «Uşaq»). Sonra hesablarınızı kodla bağlayın.
      </p>

      <InviteCard
        token={parent.token}
        kind="parent"
        onLinked={(me) => {
          if (me.kind === 'parent' && me.children.length > 0) navigate('/aile-qapisi');
        }}
      />
    </AuthLayout>
  );
}
