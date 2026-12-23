import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { Toaster } from 'sonner';
import { adminRoutes } from '../routes/adminRoutes';

/** The admin panel alone, for admin.simart.az: the same /admin/… addresses as
 *  in the full app. "/" and anything unknown go to /admin, which sends a
 *  signed-out visitor to /admin/login. */
export default function AdminApp() {
  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <Toaster position="top-center" richColors closeButton theme="light" />
        <Routes>
          {adminRoutes}
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Routes>
      </BrowserRouter>
    </MotionConfig>
  );
}
