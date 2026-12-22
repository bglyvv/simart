import './MaintenancePage.css'
import banner from '../assets/maintenance/banner.webp'
import logo from '../assets/simart-logo-on-dark.png'

/** The temporary «Saytımız yenilənir!» page shown on every address while
 *  VITE_MAINTENANCE=1. Self-contained: its own CSS and font, nothing from the
 *  app. The illustration is decorative; the text says everything. */
export default function MaintenancePage() {
  return (
    <main className="mt-page">
      <div className="mt-art" aria-hidden="true">
        <img src={banner} alt="" width={1672} height={941} decoding="async" fetchPriority="high" />
      </div>
      <div className="mt-copy">
        <img className="mt-logo" src={logo} alt="SİMART" width={800} height={312} />
        <h1 className="mt-title">
          <span className="mt-title-1">Saytımız</span>{' '}
          <span className="mt-title-2">yenilənir!</span>
        </h1>
        <p className="mt-sub">
          Tezliklə yeniliklərlə <br />
          geri dönəcəyik!
        </p>
      </div>
    </main>
  )
}
