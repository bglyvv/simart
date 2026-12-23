// Build-time switches: one Vite project, four sites. Vite replaces the env
// values at build time, so the unused branches are dropped from each bundle.
//
// - VITE_APP=mail (set only on the email.simart.az Netlify project, or by
//   `npm run dev:mail`) → the staff mail page and none of the app's code.
// - VITE_APP=admin (set only on the admin.simart.az Netlify project, or by
//   `npm run dev:admin`) → only the /admin pages, without the family,
//   teacher, partner and public ones. Set VITE_SITE_URL there too: links to
//   the main site (the quiz QR) are built from it.
//   Both win over VITE_MAINTENANCE, so staff keep working while the main site
//   is being rebuilt.
// - VITE_MAINTENANCE=1 (set only on the production Netlify project while the
//   site is being rebuilt) → every address shows the «Saytımız yenilənir!»
//   page and none of the real app's code is loaded: no router, stores, API
//   calls, guide tour or banner.
// - None set → the real app.
if (import.meta.env.VITE_APP === 'mail') {
  void import('./mail/mountMail')
} else if (import.meta.env.VITE_APP === 'admin') {
  void import('./admin/mountAdmin')
} else if (import.meta.env.VITE_MAINTENANCE === '1') {
  void import('./maintenance/mountMaintenance')
} else {
  void import('./mountApp')
}
