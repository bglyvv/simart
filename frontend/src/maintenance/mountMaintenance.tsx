import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import MaintenancePage from './MaintenancePage'

document.title = 'SİMART · Saytımız yenilənir'

const robots = document.createElement('meta')
robots.name = 'robots'
robots.content = 'noindex'
document.head.appendChild(robots)

document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#1d013f')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MaintenancePage />
  </StrictMode>,
)
