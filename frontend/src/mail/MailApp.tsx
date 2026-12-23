import { useEffect } from 'react';
import { MotionConfig } from 'framer-motion';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { useAdminStore } from '../store/useAdminStore';
import copy from '../data/mail.json';
import MailLogin from './MailLogin';
import MailShell from './MailShell';
import { resetMailbox } from './mailboxStore';
import { ownerOf } from './session';
import { resetSignatures } from './signatureStore';

/** email.simart.az: the login form, or the shared inbox. Signing in keeps the
 *  address, so a link to a message opens it afterwards. */
export default function MailApp() {
  const owner = useAdminStore((s) => ownerOf(s.admin));

  // Nothing of one admin stays for the next, or once nobody is signed in. This
  // runs before the next inbox starts loading. The letter has its own rule.
  useEffect(
    () => () => {
      resetMailbox();
      resetSignatures();
    },
    [owner],
  );
  useEffect(() => {
    if (!owner) document.title = copy.title;
  }, [owner]);

  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <Toaster position="top-center" richColors closeButton theme="light" />
        {owner ? (
          <Routes>
            <Route path="/:folder/:message?" element={<MailShell key={owner} />} />
            <Route path="*" element={<Navigate to="/inbox" replace />} />
          </Routes>
        ) : (
          <MailLogin />
        )}
      </BrowserRouter>
    </MotionConfig>
  );
}
