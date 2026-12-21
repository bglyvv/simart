import { Lock } from 'lucide-react';
import Card from './ui/Card';
import InviteCard from './InviteCard';
import type { Me } from '../lib/identityService';

/** What an unlinked child account sees in place of the Social feed: why it is
 *  locked, and its own code/link/QR plus a field for a parent's code. */
export default function AddParentCard({ token, onLinked }: { token: string; onLinked?: (me: Me) => void }) {
  return (
    <Card padding="lg" className="mx-auto w-full max-w-2xl">
      <div className="flex items-start gap-4">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-surface-alt text-text-700">
          <Lock size={22} aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 className="font-display text-h3 font-semibold text-text-900">Valideyn əlavə et</h2>
          <p className="mt-1 text-body-sm text-text-500">
            Sosial bölmə valideynin hesabı səninkinə bağlandıqdan sonra açılır. Qalan bütün bölmələrdən indi də istifadə edə
            bilərsən.
          </p>
        </div>
      </div>
      <div className="mt-6">
        <InviteCard token={token} kind="child" onLinked={onLinked} />
      </div>
    </Card>
  );
}
