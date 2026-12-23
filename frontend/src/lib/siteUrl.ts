/** Where the main website (quiz join page, teacher login…) lives.
 *
 *  Links that must open there are built from this instead of
 *  `location.origin`, because the admin-only build runs on its own address
 *  (admin.simart.az) and has none of those pages. `VITE_SITE_URL` is a full
 *  origin, e.g. `https://simart.az`; without it the current origin is used. */
const configured = import.meta.env.VITE_SITE_URL?.trim().replace(/\/+$/, '');

export const SITE_ORIGIN = configured || window.location.origin;

/** The same without the scheme, for addresses people read and type. */
export const SITE_HOST = SITE_ORIGIN.replace(/^https?:\/\//, '');
