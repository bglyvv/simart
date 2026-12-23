// Build-time switches: one Vite project, three sites. Vite replaces the env
// values at build time, so the unused branches are dropped from each bundle.
//
// - VITE_APP=mail (set only on the email.simart.az Netlify project, or by
//   `npm run dev:mail`) → the staff mail page and none of the app's code. It
//   wins over VITE_MAINTENANCE, so the inbox keeps working while the main site
//   is being rebuilt.
// - VITE_MAINTENANCE=1 (set only on the production Netlify project while the
//   site is being rebuilt) → every address shows the «Saytımız yenilənir!»
//   page and none of the real app's code is loaded: no router, stores, API
//   calls, guide tour or banner.
// - Neither set → the real app.
if (import.meta.env.VITE_APP === 'mail') {
  void import('./mail/mountMail')
} else if (import.meta.env.VITE_MAINTENANCE === '1') {
  void import('./maintenance/mountMaintenance')
} else {
  void import('./mountApp')
}
