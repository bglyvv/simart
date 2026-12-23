/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set for local dev via .env.development; unset in a production build until
   * a real backend is deployed somewhere (see contentService.ts). */
  readonly VITE_API_BASE_URL?: string;
  /** '1' → the whole site shows only the maintenance page (see main.tsx). */
  readonly VITE_MAINTENANCE?: string;
  /** 'mail' → only the staff mail page for email.simart.az; 'admin' → only
   * the admin panel for admin.simart.az (see main.tsx). */
  readonly VITE_APP?: string;
  /** The main website's origin, e.g. https://simart.az, for a build that runs
   * on another address. Defaults to the current origin (see lib/siteUrl.ts). */
  readonly VITE_SITE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
