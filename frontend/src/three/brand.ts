/**
 * Official brand assets, supplied by SUN Mobility — never redrawn here.
 *
 * Drop the official files into `frontend/public/` and rebuild (or straight into `frontend/dist/` for the running server):
 *   brand/sun-mobility-logo.svg   (preferred)  or  brand/sun-mobility-logo.png   — the full logo, transparent background
 *   models/operator.glb           — optional licensed, rigged human operator (see operatorGlb.ts)
 *
 * The logo (supplied 2026-12-19) is used on the operator's polo, the station nameplate and side panel, and the
 * battery packs. If the file is ever missing they show the plain words "SUN MOBILITY" in neutral type (no emblem).
 */
const LOGO_URLS = ['/brand/sun-mobility-logo.svg', '/brand/sun-mobility-logo.png']

/** True when the URL serves a real file (the SPA answers unknown paths with index.html). */
export async function assetExists(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: 'GET', cache: 'no-cache' })
    if (!r.ok) return false
    const t = r.headers.get('content-type') ?? ''
    return !t.includes('text/html')
  } catch { return false }
}

let logo: Promise<HTMLImageElement | null> | null = null
/** The official logo image, or null when it has not been supplied. Loaded once per page. */
export function officialLogo(): Promise<HTMLImageElement | null> {
  logo ??= (async () => {
    for (const url of LOGO_URLS) {
      if (!(await assetExists(url))) continue
      const img = new Image()
      img.decoding = 'async'
      img.src = url
      try { await img.decode(); if (img.naturalWidth > 0) return img } catch { /* try the next one */ }
    }
    return null
  })()
  return logo
}

function rrect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r)
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath()
}

/** The logo's fitted size inside a w × h box (aspect kept). */
export function logoFit(img: HTMLImageElement, w: number, h: number) {
  const iw = img.naturalWidth || 1, ih = img.naturalHeight || 1
  const s = Math.min(w / iw, h / ih)
  return { w: iw * s, h: ih * s }
}

/**
 * Draw the logo (aspect kept, centred) — or the plain-text stand-in — into a box on a canvas.
 * `card` puts the artwork on a light rounded card (its navy wordmark is unreadable straight on dark surfaces).
 */
export function drawLogo(c: CanvasRenderingContext2D, img: HTMLImageElement | null, x: number, y: number, w: number, h: number,
  card?: string) {
  if (img) {
    if (card) {
      const pad = Math.min(w, h) * 0.12
      const f = logoFit(img, w - 2 * pad, h - 2 * pad)
      const cw = f.w + 2 * pad, ch = f.h + 2 * pad
      rrect(c, x + (w - cw) / 2, y + (h - ch) / 2, cw, ch, Math.min(cw, ch) * 0.18); c.fillStyle = card; c.fill()
      c.drawImage(img, x + (w - f.w) / 2, y + (h - f.h) / 2, f.w, f.h)
      return
    }
    const f = logoFit(img, w, h)
    c.drawImage(img, x + (w - f.w) / 2, y + (h - f.h) / 2, f.w, f.h)
    return
  }
  // stand-in: the company name in plain type only (no emblem is drawn)
  c.fillStyle = '#eef2f6'
  c.textAlign = 'center'; c.textBaseline = 'middle'
  const fs = Math.floor(h * 0.36)
  c.font = `700 ${fs}px Inter, 'Segoe UI', Arial, sans-serif`
  c.fillText('SUN', x + w / 2, y + h * 0.3)
  c.fillText('MOBILITY', x + w / 2, y + h * 0.72)
}

/** Repaint a canvas texture (same canvas, same size) once the official logo has loaded. */
export function paintWhenLogo(tex: { image: unknown; needsUpdate: boolean },
  draw: (c: CanvasRenderingContext2D, img: HTMLImageElement, w: number, h: number) => void) {
  officialLogo().then((img) => {
    if (!img) return
    const cv = tex.image as HTMLCanvasElement
    draw(cv.getContext('2d')!, img, cv.width, cv.height)
    tex.needsUpdate = true
  })
}
