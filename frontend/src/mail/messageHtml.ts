/** Builds the document shown in the reader's sandboxed iframe.
 *
 *  The server has already sanitised the HTML. This is the second and third
 *  line of defence: anything executable or navigating is dropped again here,
 *  and the page itself carries a CSP that allows nothing but inline styles
 *  and images. Remote images need the user's click (`showImages`), because
 *  loading one tells the sender the mail was opened. */

const BLOCKED = 'script, iframe, frame, frameset, object, embed, applet, form, input, button, select, textarea, link, meta, base, style, svg, math, template, noscript, audio, video';

const STYLES = `
  html, body { margin: 0; padding: 0; height: auto !important; min-height: 0 !important; background: #fff; }
  body { display: flow-root; overflow-x: auto; overflow-y: hidden; color: #192544; overflow-wrap: anywhere;
    font: 15px/1.55 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
  img { max-width: 100%; height: auto; }
  img[data-remote-src]:not([src]) { display: none; }
  a { color: #6d35ed; }
  pre { white-space: pre-wrap; }
  blockquote { margin: 0 0 0 4px; padding-left: 12px; border-left: 1px solid #e1dbf7; color: #5b6482; }
`;

function isSafeLink(href: string): boolean {
  return /^(https?|mailto|tel):/i.test(href.trim());
}

export function messageDocument(html: string, showImages: boolean): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll(BLOCKED).forEach((el) => el.remove());
  for (const el of doc.body.querySelectorAll('*')) {
    for (const { name } of [...el.attributes]) {
      if (/^on/i.test(name) || name === 'srcset' || name === 'background' || name === 'ping') el.removeAttribute(name);
    }
  }
  for (const link of doc.body.querySelectorAll('a, area')) {
    if (!isSafeLink(link.getAttribute('href') ?? '')) link.removeAttribute('href');
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
  }
  for (const img of doc.body.querySelectorAll('img')) {
    const remote = img.getAttribute('data-remote-src') ?? '';
    if (showImages && /^https?:/i.test(remote)) img.setAttribute('src', remote);
    else if (!/^data:image\//i.test(img.getAttribute('src') ?? '')) img.removeAttribute('src');
  }

  const images = showImages ? 'data: https: http:' : 'data:';
  const csp = `default-src 'none'; img-src ${images}; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'`;
  return `<!doctype html><html lang="und"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${STYLES}</style></head><body>${doc.body.innerHTML}</body></html>`;
}
