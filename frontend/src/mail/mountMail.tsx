import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import copy from '../data/mail.json'
import MailApp from './MailApp'

document.title = copy.title

const robots = document.createElement('meta')
robots.name = 'robots'
robots.content = 'noindex, nofollow'
document.head.appendChild(robots)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MailApp />
  </StrictMode>,
)
