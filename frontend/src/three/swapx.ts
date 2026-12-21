/**
 * SWAPX battery-swapping station, built from lightweight three.js geometry (no external model).
 * Follows the real unit (reference photos + CAD front view): two cabinets side by side, each with a charcoal
 * body, black arched head with a lit display and light nameplate, tall red-orange door with a long recessed
 * handle and the SWAPX wordmark, dark band, red-orange lower drawer with a slot handle and diamond-mesh vent,
 * on a black frame with feet; the nameplate and side panel carry the official SUN Mobility logo.
 * Shared geometry/textures are created once per scene; each station gets its own materials so it can be dimmed
 * (offline) or faded (inactive) independently.
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { drawLogo, paintWhenLogo } from './brand'

/** one cabinet */
export const W = 0.42, D = 0.55
const GAP = 0.03
export const FRONT_Z = D / 2
const FRONT = FRONT_Z
const CHARCOAL = 0x2a2e33, BLACK = 0x15181b, RED = 0xe4421d

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h
  draw(cv.getContext('2d')!, w, h)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4
  return t
}

function rrect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r)
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath()
}

const SANS = "Inter, 'Segoe UI', system-ui, sans-serif"
const MONO = "'JetBrains Mono', ui-monospace, Consolas, monospace"

/** SWAPX wordmark: dark letters, the X drawn as two crossing strokes with a lighter accent stroke */
function wordmark(c: CanvasRenderingContext2D, cx: number, y: number, size: number) {
  c.font = `800 ${size}px ${SANS}`; c.textBaseline = 'alphabetic'
  const sw = c.measureText('SWAP').width, xw = size * 0.62
  const x0 = cx - (sw + xw) / 2
  c.fillStyle = '#1a1d20'; c.fillText('SWAP', x0, y)
  const xl = x0 + sw + size * 0.04, top = y - size * 0.72
  c.lineCap = 'butt'
  c.strokeStyle = '#1a1d20'; c.lineWidth = size * 0.17
  c.beginPath(); c.moveTo(xl, top); c.lineTo(xl + xw, y); c.stroke()
  c.strokeStyle = '#f7a27c'; c.lineWidth = size * 0.13
  c.beginPath(); c.moveTo(xl + xw, top); c.lineTo(xl, y); c.stroke()
}

/** Shared geometry + textures for every station in a scene. */
export function createKit() {
  const door = canvasTex(192, 416, (c, w, h) => {
    const g = c.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#d63a17'); g.addColorStop(0.5, '#ee4d22'); g.addColorStop(1, '#d43816')
    c.fillStyle = g; c.fillRect(0, 0, w, h)
    const sh = c.createLinearGradient(0, 0, 0, h); sh.addColorStop(0, 'rgba(255,255,255,.08)'); sh.addColorStop(0.5, 'rgba(255,255,255,0)'); sh.addColorStop(1, 'rgba(0,0,0,.12)')
    c.fillStyle = sh; c.fillRect(0, 0, w, h)
    c.strokeStyle = 'rgba(0,0,0,.25)'; c.lineWidth = 2; c.strokeRect(2, 2, w - 4, h - 4)
    wordmark(c, w / 2, h * 0.66, 38)
  })
  const drawer = canvasTex(192, 160, (c, w, h) => {
    c.fillStyle = '#e0441f'; c.fillRect(0, 0, w, h)
    c.strokeStyle = 'rgba(0,0,0,.25)'; c.lineWidth = 2; c.strokeRect(2, 2, w - 4, h - 4)
    // slot handle
    rrect(c, 26, 12, w - 52, 20, 10); c.fillStyle = '#2b2f33'; c.fill()
    rrect(c, 34, 17, w - 68, 10, 5); c.fillStyle = '#0d0f11'; c.fill()
    // diamond-mesh vent
    c.save(); rrect(c, 18, 48, w - 36, h - 62, 10); c.clip()
    c.fillStyle = '#c23a1a'; c.fillRect(0, 0, w, h)
    c.strokeStyle = 'rgba(20,16,14,.85)'; c.lineWidth = 2.2
    for (let i = -h; i < w + h; i += 9) {
      c.beginPath(); c.moveTo(i, 48); c.lineTo(i + (h - 14), h); c.stroke()
      c.beginPath(); c.moveTo(i, h); c.lineTo(i + (h - 14), 48); c.stroke()
    }
    c.restore()
  })
  // light nameplate under the display: the official logo (brand.ts) once loaded, plain name until then
  const plateBg = (c: CanvasRenderingContext2D, w: number, h: number) => {
    c.clearRect(0, 0, w, h); rrect(c, 3, 3, w - 6, h - 6, 24); c.fillStyle = '#e9ecef'; c.fill()
  }
  const plate = canvasTex(576, 84, (c, w, h) => {
    plateBg(c, w, h)
    c.font = `700 39px ${SANS}`; c.fillStyle = '#3a4046'; c.textBaseline = 'middle'; c.textAlign = 'center'; c.fillText('SUN MOBILITY', w / 2, h / 2 + 2)
  })
  paintWhenLogo(plate, (c, img, w, h) => { plateBg(c, w, h); drawLogo(c, img, 0, h * 0.12, w, h * 0.76) })
  // dark side panel carrying the logo on a light card
  const sideBg = (c: CanvasRenderingContext2D, w: number, h: number) => {
    const g = c.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#1b1e21'); g.addColorStop(1, '#101214')
    c.fillStyle = g; c.fillRect(0, 0, w, h)
  }
  const sidePanel = canvasTex(256, 512, (c, w, h) => {
    sideBg(c, w, h); drawLogo(c, null, 20, 150, w - 40, 120)
  })
  paintWhenLogo(sidePanel, (c, img, w, h) => { sideBg(c, w, h); drawLogo(c, img, 14, 150, w - 28, 120, '#f4f6f8') })
  const glow = canvasTex(128, 128, (c, w) => {
    const g = c.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2)
    g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(0.35, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)')
    c.fillStyle = g; c.fillRect(0, 0, w, w)
  })
  const shadow = canvasTex(128, 128, (c, w) => {
    const g = c.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2)
    g.addColorStop(0, 'rgba(0,0,0,.85)'); g.addColorStop(0.6, 'rgba(0,0,0,.35)'); g.addColorStop(1, 'rgba(0,0,0,0)')
    c.fillStyle = g; c.fillRect(0, 0, w, w)
  })

  const arch = new THREE.CylinderGeometry(W / 2, W / 2, D, 36, 1, false, Math.PI / 2, Math.PI); arch.rotateX(Math.PI / 2)
  const geo = {
    body: new RoundedBoxGeometry(W, 1.48, D, 3, 0.025),
    head: new THREE.BoxGeometry(W, 0.12, D),
    arch,
    bezel: new THREE.PlaneGeometry(0.2, 0.12),
    screen: new THREE.PlaneGeometry(0.17, 0.095),
    plate: new THREE.PlaneGeometry(0.34, 0.05),
    door: new RoundedBoxGeometry(W - 0.03, 0.88, 0.024, 2, 0.01),
    handle: new RoundedBoxGeometry(0.07, 0.36, 0.03, 3, 0.03),
    handleIn: new RoundedBoxGeometry(0.036, 0.3, 0.014, 3, 0.016),
    drawer: new RoundedBoxGeometry(W - 0.03, 0.34, 0.03, 2, 0.01),
    side: new THREE.PlaneGeometry(D - 0.06, 1.1),
    plinth: new THREE.BoxGeometry(2 * W + GAP + 0.04, 0.07, D + 0.02),
    foot: new THREE.BoxGeometry(0.08, 0.06, 0.08),
    platform: new THREE.CylinderGeometry(0.78, 0.84, 0.05, 64),
    platTop: new THREE.RingGeometry(0.34, 0.74, 64),
    seg: new THREE.RingGeometry(0.68, 0.72, 24, 1, 0, Math.PI / 2 - 0.28),
    glow: new THREE.PlaneGeometry(2.6, 2.6).rotateX(-Math.PI / 2),
    shadow: new THREE.PlaneGeometry(1.3, 0.95).rotateX(-Math.PI / 2),
    hit: new THREE.BoxGeometry(1.0, 2.1, 0.75),
  }
  return {
    geo, tex: { door, drawer, plate, sidePanel, glow, shadow },
    dispose() { Object.values(geo).forEach((g) => g.dispose()); [door, drawer, plate, sidePanel, glow, shadow].forEach((t) => t.dispose()) },
  }
}
export type Kit = ReturnType<typeof createKit>

export interface Station {
  root: THREE.Group
  /** the twin cabinet itself (turns / floats); the platform stays on the floor */
  body: THREE.Group
  spin: THREE.Group
  segMat: THREE.MeshBasicMaterial
  glowMat: THREE.MeshBasicMaterial
  hit: THREE.Mesh
  /** materials faded / dimmed by status, with their base colours */
  shaded: { mat: THREE.MeshStandardMaterial; base: THREE.Color }[]
  screenMat: THREE.MeshBasicMaterial
  setScreen: (lines: { title: string; status: string; detail: string; foot: string; color: string }) => void
  dispose: () => void
}

export function buildStation(kit: Kit, id: string): Station {
  const { geo, tex } = kit
  const own: THREE.Material[] = []
  const shaded: Station['shaded'] = []
  const std = (p: THREE.MeshStandardMaterialParameters) => {
    const m = new THREE.MeshStandardMaterial(p); own.push(m); shaded.push({ mat: m, base: m.color.clone() }); return m
  }
  const body = std({ color: CHARCOAL, metalness: 0.4, roughness: 0.5 })
  const black = std({ color: BLACK, metalness: 0.35, roughness: 0.45 })
  const doorM = std({ color: 0xffffff, map: tex.door, metalness: 0.2, roughness: 0.42 })
  const redEdge = std({ color: RED, metalness: 0.2, roughness: 0.45 })
  const drawerM = std({ color: 0xffffff, map: tex.drawer, metalness: 0.2, roughness: 0.48 })
  const plateM = std({ color: 0xffffff, map: tex.plate, metalness: 0.1, roughness: 0.4 })
  const sideM = std({ color: 0xffffff, map: tex.sidePanel, metalness: 0.3, roughness: 0.5 })
  const handleM = std({ color: 0x33383d, metalness: 0.5, roughness: 0.35 })
  const handleIn = std({ color: 0x0b0d0f, metalness: 0.3, roughness: 0.6 })

  const root = new THREE.Group()
  const cab = new THREE.Group(); cab.position.y = 0.05; root.add(cab)
  const add = (g: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], x: number, y: number, z: number, parent: THREE.Object3D = cab) => {
    const mesh = new THREE.Mesh(g, m); mesh.position.set(x, y, z); parent.add(mesh); return mesh
  }

  // live display (both cabinets show the station state)
  const sc = document.createElement('canvas'); sc.width = 256; sc.height = 144
  const sctx = sc.getContext('2d')!
  const stex = new THREE.CanvasTexture(sc); stex.colorSpace = THREE.SRGBColorSpace; stex.anisotropy = 4
  const screenMat = new THREE.MeshBasicMaterial({ map: stex, toneMapped: false, transparent: true }); own.push(screenMat)

  // frame + feet
  add(geo.plinth, black, 0, 0.115, 0)
  for (const x of [-(W + GAP / 2), W + GAP / 2]) for (const z of [-D / 2 + 0.06, D / 2 - 0.06]) add(geo.foot, black, x * 0.92, 0.05, z)

  for (const side of [-1, 1]) {
    const x = side * (W / 2 + GAP / 2)
    const unit = new THREE.Group(); unit.position.x = x; cab.add(unit)
    // charcoal body (the dark band above the drawer and under the head shows between the panels)
    add(geo.body, body, 0, 0.15 + 0.74, 0, unit)
    add(geo.head, black, 0, 1.69, 0, unit)
    add(geo.arch, black, 0, 1.75, 0, unit)
    add(geo.bezel, black, 0, 1.79, FRONT + 0.002, unit)
    add(geo.screen, screenMat, 0, 1.79, FRONT + 0.004, unit)
    add(geo.plate, plateM, 0, 1.6, FRONT + 0.003, unit)
    // door with SWAPX + long recessed handle
    add(geo.door, [redEdge, redEdge, redEdge, redEdge, doorM, redEdge], 0, 1.07, FRONT + 0.013, unit)
    add(geo.handle, handleM, -0.12, 1.3, FRONT + 0.032, unit)
    add(geo.handleIn, handleIn, -0.12, 1.3, FRONT + 0.046, unit)
    // lower drawer with slot handle + mesh vent
    add(geo.drawer, [redEdge, redEdge, redEdge, redEdge, drawerM, redEdge], 0, 0.36, FRONT + 0.016, unit)
    // outer side panel with the SUN MOBILITY mark (right cabinet's outer face)
    if (side > 0) { const p = add(geo.side, sideM, W / 2 + 0.002, 1.1, 0, unit); p.rotation.y = Math.PI / 2 }
  }

  // platform (stays still) with rotating light segments
  const platM = new THREE.MeshStandardMaterial({ color: 0x0e1419, metalness: 0.85, roughness: 0.28 }); own.push(platM)
  const plat = new THREE.Mesh(geo.platform, platM); plat.position.y = 0.025; root.add(plat)
  const topM = new THREE.MeshStandardMaterial({ color: 0x151d24, metalness: 0.9, roughness: 0.22, side: THREE.DoubleSide }); own.push(topM)
  const top = new THREE.Mesh(geo.platTop, topM); top.rotation.x = -Math.PI / 2; top.position.y = 0.051; root.add(top)
  const shadowM = new THREE.MeshBasicMaterial({ map: tex.shadow, transparent: true, depthWrite: false, opacity: 0.85 }); own.push(shadowM)
  const shadow = new THREE.Mesh(geo.shadow, shadowM); shadow.position.y = 0.053; root.add(shadow)
  const spin = new THREE.Group(); spin.position.y = 0.054; root.add(spin)
  const segMat = new THREE.MeshBasicMaterial({ color: 0x3fd0e8, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }); own.push(segMat)
  for (let i = 0; i < 4; i++) { const s = new THREE.Mesh(geo.seg, segMat); s.rotation.set(-Math.PI / 2, 0, i * (Math.PI / 2)); spin.add(s) }
  // soft cyan reflection pool on the floor around the platform
  const glowMat = new THREE.MeshBasicMaterial({ map: tex.glow, color: 0x3fd0e8, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending }); own.push(glowMat)
  const glow = new THREE.Mesh(geo.glow, glowMat); glow.position.y = 0.006; root.add(glow)

  const hitMat = new THREE.MeshBasicMaterial({ visible: false }); own.push(hitMat)
  const hit = new THREE.Mesh(geo.hit, hitMat); hit.position.y = 1.05; hit.userData.id = id; root.add(hit)

  let lastKey = ''
  const setScreen: Station['setScreen'] = ({ title, status, detail, foot, color }) => {
    const k = title + status + detail + foot + color
    if (k === lastKey) return
    lastKey = k
    const c = sctx
    c.fillStyle = '#e9f1f4'; c.fillRect(0, 0, 256, 144) // lit display, as on the real unit
    c.fillStyle = '#0f1e24'; c.fillRect(0, 0, 256, 30)
    c.fillStyle = '#7fe3f2'; c.font = `700 17px ${SANS}`; c.textBaseline = 'middle'; c.fillText(title, 12, 15)
    c.fillStyle = color; c.beginPath(); c.arc(238, 15, 7, 0, Math.PI * 2); c.fill()
    c.fillStyle = '#0f1e24'; c.font = `800 28px ${SANS}`; c.textBaseline = 'top'; c.fillText(status, 12, 40)
    c.fillStyle = color; c.fillRect(12, 74, 60, 4)
    c.fillStyle = '#23343b'; c.font = `600 19px ${MONO}`; c.fillText(detail, 12, 86)
    c.fillStyle = '#5b6b72'; c.font = `500 14px ${MONO}`; c.fillText(foot, 12, 118)
    stex.needsUpdate = true
  }

  return {
    root, body: cab, spin, segMat, glowMat, hit, shaded, screenMat, setScreen,
    dispose: () => { own.forEach((m) => m.dispose()); stex.dispose() },
  }
}
