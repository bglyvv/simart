import { useEffect } from 'react';
import { useAdminStore } from '../store/useAdminStore';
import { listAdmins } from './adminService';

/** For admin pages that open with public data only (Məzmun, Vərdişlər,
 *  Kitablar): one request with the admin's token, so an ended session goes to
 *  /admin/login on opening too, not at the first change (see
 *  adminSession.ts). Any other failure is ignored. */
export function useAdminSessionCheck() {
  const token = useAdminStore((s) => s.admin?.token);
  useEffect(() => {
    if (token) listAdmins(token).catch(() => {});
  }, [token]);
}
