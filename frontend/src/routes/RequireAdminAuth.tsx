import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAdminStore } from '../store/useAdminStore';

/** Gates the admin panel, a separate persona/store from the family side. In
 *  its own file (not Guards.tsx) so the admin-only build doesn't pull in the
 *  family, partner and teacher stores or the landing page. */
export default function RequireAdminAuth({ children }: { children: ReactNode }) {
  const authedAsAdmin = useAdminStore((s) => s.authedAsAdmin);
  if (!authedAsAdmin) return <Navigate to="/admin/login" replace />;
  return <>{children}</>;
}
