// Build-time switch. With VITE_MAINTENANCE=1 (set only on the production
// Netlify project while the site is being rebuilt) every address shows the
// «Saytımız yenilənir!» page and none of the real app's code is loaded: no
// router, stores, API calls, guide tour or banner. Unset → the real app.
// Vite replaces the env value at build time, so the unused branch is dropped.
if (import.meta.env.VITE_MAINTENANCE === '1') {
  void import('./maintenance/mountMaintenance')
} else {
  void import('./mountApp')
}
