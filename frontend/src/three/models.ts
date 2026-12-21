/**
 * Lightweight three.js models for the fleet deck (no external assets):
 *  - Battery pack (SUN Mobility): brushed-silver body, black chamfered caps, green status LED, official SUN Mobility logo up the side.
 *  - Vehicles chosen by BP configuration: 1 BP electric scooter · 2 BP electric bike · 3 BP electric auto.
 * Geometry and textures are shared per scene (create once, dispose once); per-instance materials only where a
 * vehicle needs its own status colour.
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { drawLogo, paintWhenLogo } from './brand'

export const PACK = { w: 0.14, h: 0.32, d: 0.13 }
export { vehicleName } from './types'

const SANS = "Inter, 'Segoe UI', system-ui, sans-serif"

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h
  draw(cv.getContext('2d')!)
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4
  return t
}

export function createModelKit() {
  // ---- battery pack textures (brushed aluminium body; vertical SUN MOBILITY mark with green dot on the side)
  const brushed = (c: CanvasRenderingContext2D, w: number, h: number) => {
    const g = c.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#b9bec3'); g.addColorStop(0.45, '#e6e9ec'); g.addColorStop(1, '#c3c8cd')
    c.fillStyle = g; c.fillRect(0, 0, w, h)
    c.globalAlpha = 0.06; c.fillStyle = '#000'
    for (let y = 0; y < h; y += 3) c.fillRect(0, y + ((y * 7) % 2), w, 1)
    c.globalAlpha = 1
  }
  const packFront = canvasTex(128, 256, (c) => {
    brushed(c, 128, 256)
    // the vertical seam / channel seen on the real pack
    c.fillStyle = 'rgba(60,66,72,.35)'; c.fillRect(84, 0, 3, 256)
  })
  const packSide = canvasTex(256, 512, (c) => {
    c.scale(2, 2); brushed(c, 128, 256)
    c.save(); c.translate(70, 236); c.rotate(-Math.PI / 2)
    c.font = `700 22px ${SANS}`; c.textBaseline = 'middle'; c.fillStyle = '#2a2f35'; c.fillText('SUN MOBILITY', 10, 0)
    c.restore()
  })
  // official logo, running up the side of the pack (brand.ts)
  paintWhenLogo(packSide, (c, img, w, h) => {
    c.setTransform(1, 0, 0, 1, 0, 0); c.save(); c.scale(2, 2); brushed(c, 128, 256); c.restore()
    c.save(); c.translate(w * 0.5, h * 0.5); c.rotate(-Math.PI / 2)
    drawLogo(c, img, -h * 0.42, -w * 0.3, h * 0.84, w * 0.6)
    c.restore()
  })
  const g = {
    packBody: new RoundedBoxGeometry(PACK.w, PACK.h * 0.8, PACK.d, 3, 0.014),
    // black caps with chamfered (octagonal) corners, like the real pack
    packCap: new THREE.CylinderGeometry(0.5, 0.5, 1, 8).rotateY(Math.PI / 8),
    packGrip: new RoundedBoxGeometry(PACK.w * 0.55, 0.012, PACK.d * 0.32, 2, 0.005),
    packLed: new THREE.SphereGeometry(0.008, 10, 8),
    // vehicles
    rbox: new RoundedBoxGeometry(1, 1, 1, 2, 0.12),
    box: new THREE.BoxGeometry(1, 1, 1),
    rod: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
    light: new THREE.SphereGeometry(0.05, 16, 12),
    pad: new THREE.CircleGeometry(1, 40).rotateX(-Math.PI / 2),
    tyre: new THREE.TorusGeometry(0.85, 0.15, 16, 48),
    rim: new THREE.CylinderGeometry(1, 1, 1, 32).rotateX(Math.PI / 2),
    // detail parts
    disc: new THREE.CylinderGeometry(1, 1, 1, 32).rotateX(Math.PI / 2),
    spoke: new THREE.BoxGeometry(1, 1, 1),
    coil: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(Array.from({ length: 49 }, (_, i) => new THREE.Vector3(Math.cos(i * 0.785) * 0.5, i / 48 - 0.5, Math.sin(i * 0.785) * 0.5))), 96, 0.07, 6),
    lens: new THREE.SphereGeometry(0.5, 14, 10),
    packHandle: new THREE.TorusGeometry(0.5, 0.09, 8, 20, Math.PI),
    pin: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
    rib: new RoundedBoxGeometry(1, 1, 1, 1, 0.3),
  }
  // tyre tread: diagonal blocks as a bump map
  const tread = canvasTex(64, 256, (c) => {
    c.fillStyle = '#808080'; c.fillRect(0, 0, 64, 256)
    c.fillStyle = '#1a1a1a'
    for (let y = 0; y < 256; y += 16) { c.save(); c.translate(32, y); c.rotate(0.5); c.fillRect(-26, -2, 22, 5); c.fillRect(4, -2, 22, 5); c.restore() }
  })
  tread.colorSpace = THREE.NoColorSpace; tread.wrapS = tread.wrapT = THREE.RepeatWrapping; tread.repeat.set(1, 6)
  const plateTex = canvasTex(256, 96, (c) => {
    c.fillStyle = '#f4f5f2'; c.fillRect(0, 0, 256, 96); c.strokeStyle = '#111'; c.lineWidth = 6; c.strokeRect(5, 5, 246, 86)
  })
  const shared = {
    tyre: new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.88, metalness: 0.02, bumpMap: tread, bumpScale: 2.2 }),
    sidewall: new THREE.MeshStandardMaterial({ color: 0x1d2024, roughness: 0.8, metalness: 0.02 }),
    discSteel: new THREE.MeshStandardMaterial({ color: 0xb9c0c7, roughness: 0.32, metalness: 0.95 }),
    caliper: new THREE.MeshStandardMaterial({ color: 0x2a2e33, roughness: 0.4, metalness: 0.6 }),
    spring: new THREE.MeshStandardMaterial({ color: 0xd9452b, roughness: 0.35, metalness: 0.6 }),
    amber: new THREE.MeshStandardMaterial({ color: 0xffa21f, emissive: 0xff8a00, emissiveIntensity: 0.6, roughness: 0.2, transparent: true, opacity: 0.92 }),
    tail: new THREE.MeshStandardMaterial({ color: 0xd61f2c, emissive: 0xb0101c, emissiveIntensity: 0.7, roughness: 0.2 }),
    plate: new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.5 }),
    mat: new THREE.MeshStandardMaterial({ color: 0x1c1f23, roughness: 0.95, bumpMap: tread, bumpScale: 1.2 }),
    screen: new THREE.MeshBasicMaterial({ color: 0x3fd0e8, toneMapped: false }),
    gold: new THREE.MeshStandardMaterial({ color: 0xc9a13a, roughness: 0.3, metalness: 0.9 }),
    rim: new THREE.MeshStandardMaterial({ color: 0x9aa4ae, roughness: 0.3, metalness: 0.85 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x1b2026, roughness: 0.55, metalness: 0.35 }),
    seat: new THREE.MeshStandardMaterial({ color: 0x0f1114, roughness: 0.8, metalness: 0.05 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xc8d0d8, roughness: 0.25, metalness: 0.9 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x8fe3f0, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.28 }),
    lamp: new THREE.MeshBasicMaterial({ color: 0xe9f8ff, toneMapped: false }),
    teal: new THREE.MeshStandardMaterial({ color: 0x3d6f78, roughness: 0.45, metalness: 0.35 }),
    packBlack: new THREE.MeshStandardMaterial({ color: 0x121417, roughness: 0.4, metalness: 0.35 }),
    packLed: new THREE.MeshBasicMaterial({ color: 0x39d353, toneMapped: false }),
  }
  return {
    g, shared, tex: { packFront, packSide },
    dispose() {
      Object.values(g).forEach((x) => x.dispose()); Object.values(shared).forEach((m) => m.dispose())
      packFront.dispose(); packSide.dispose(); tread.dispose(); plateTex.dispose()
    },
  }
}
export type ModelKit = ReturnType<typeof createModelKit>

/** One SUN Mobility battery pack: brushed-silver body, black chamfered top and bottom caps, green status LED,
 *  vertical SUNMOBILITY mark. Its own body materials so it can glow (received back) or fade (in transit). */
export function buildPack(kit: ModelKit) {
  const { g, tex, shared } = kit
  const mk = (map: THREE.Texture) => new THREE.MeshStandardMaterial({ map, roughness: 0.32, metalness: 0.55, emissive: new THREE.Color(0x3fd0e8), emissiveIntensity: 0, transparent: true })
  const front = mk(tex.packFront), side = mk(tex.packSide), plain = mk(tex.packFront)
  const grp = new THREE.Group()
  const capW = PACK.w / Math.cos(Math.PI / 8), capD = PACK.d / Math.cos(Math.PI / 8)
  const base = new THREE.Mesh(g.packCap, shared.packBlack); base.scale.set(capW, PACK.h * 0.08, capD); base.position.y = PACK.h * 0.04; grp.add(base)
  // faces: +x, -x, +y, -y, +z (front), -z
  const body = new THREE.Mesh(g.packBody, [side, side, plain, plain, front, side])
  body.position.y = PACK.h * 0.08 + PACK.h * 0.4; grp.add(body)
  const cap = new THREE.Mesh(g.packCap, shared.packBlack); cap.scale.set(capW, PACK.h * 0.12, capD); cap.position.y = PACK.h * 0.94; grp.add(cap)
  // recessed base plate + carry handle (arched bar on two posts) — what the operator's hands close around
  const grip = new THREE.Mesh(g.packGrip, shared.seat); grip.position.y = PACK.h + 0.004; grp.add(grip)
  const handle = new THREE.Mesh(g.packHandle, shared.seat); handle.scale.set(0.1, 0.06, 0.12); handle.position.y = PACK.h + 0.004; grp.add(handle)
  // connector pins under the base
  for (const x of [-0.03, 0, 0.03]) { const p = new THREE.Mesh(g.pin, shared.gold); p.scale.set(0.008, 0.012, 0.008); p.position.set(x, -0.004, 0); grp.add(p) }
  const led = new THREE.Mesh(g.packLed, shared.packLed); led.position.set(0, PACK.h * 0.94, PACK.d / 2 + 0.006); grp.add(led)
  const mats = [front, side, plain]
  return {
    group: grp,
    set(glow: number, opacity: number) { for (const m of mats) { m.emissiveIntensity = glow; m.opacity = opacity } },
    dispose() { mats.forEach((m) => m.dispose()) },
  }
}export type Pack = ReturnType<typeof buildPack>

/** Side-profile silhouette (x forward, y up) extruded across z and centred — smooth panels from a few points. */
const profileCache = new WeakMap<ModelKit, Map<string, THREE.BufferGeometry>>()
function profile(kit: ModelKit, key: string, pts: [number, number][], depth: number, bevel = 0.018) {
  let m = profileCache.get(kit)
  if (!m) { m = new Map(); profileCache.set(kit, m); const d = kit.dispose; kit.dispose = () => { m!.forEach((x) => x.dispose()); d() } }
  let geo = m.get(key)
  if (!geo) {
    const s = new THREE.Shape(); s.moveTo(pts[0][0], pts[0][1]); s.splineThru(pts.slice(1).concat([pts[0]]).map(([x, y]) => new THREE.Vector2(x, y)))
    geo = new THREE.ExtrudeGeometry(s, { depth: depth - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 10 })
    geo.translate(0, 0, -(depth - bevel * 2) / 2); geo.computeVertexNormals(); m.set(key, geo)
  }
  return geo
}

/** Colour schemes taken from the fleet reference sheet. */
const SCHEME = {
  1: { a: 0xeef1f4, b: 0x2fb7c4, c: 0x34475e, trim: 0x1a1f26 },   // scooter: white body, teal panels, slate-blue seat/floor
  2: { a: 0x26579a, b: 0x2aa9b8, c: 0xf07a22, trim: 0x15181c },   // bike: navy tank, teal panels, orange accents
  3: { a: 0x32b9c4, b: 0xf39a1e, c: 0x1c1f23, trim: 0x15181c },   // auto: teal body, orange nose/trim, black canopy
} as const

/** Vehicle by BP configuration. Forward = +x, length along x; origin at ground centre. */
export function buildVehicle(kit: ModelKit, bp: number) {
  const { g, shared } = kit
  const grp = new THREE.Group()
  const sc = SCHEME[(bp <= 1 ? 1 : bp >= 3 ? 3 : 2) as 1 | 2 | 3]
  const own: THREE.Material[] = []
  // automotive paint: base coat + clear coat (reflects the studio environment)
  const paintOf = (color: number, rough = 0.32, metal = 0.45) => { const m = new THREE.MeshPhysicalMaterial({ color, roughness: rough, metalness: metal, clearcoat: rough < 0.45 ? 1 : 0.3, clearcoatRoughness: 0.08 }); own.push(m); return m }
  const A = paintOf(sc.a), B = paintOf(sc.b), C = paintOf(sc.c, 0.5, 0.3), trim = paintOf(sc.trim, 0.6, 0.3)
  const accent = new THREE.MeshBasicMaterial({ color: 0x3ddc97, toneMapped: false }); own.push(accent)
  const glowPad = new THREE.MeshBasicMaterial({ color: 0x3ddc97, transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending }); own.push(glowPad)
  const part = (geo: THREE.BufferGeometry, mat: THREE.Material, sx: number, sy: number, sz: number, x: number, y: number, z: number, rz = 0) => {
    const m = new THREE.Mesh(geo, mat); m.scale.set(sx, sy, sz); m.position.set(x, y, z); m.rotation.z = rz; grp.add(m); return m
  }
  const prof = (key: string, mat: THREE.Material, pts: [number, number][], depth: number, z = 0) => {
    const m = new THREE.Mesh(profile(kit, `${bp}:${key}`, pts, depth), mat); m.position.z = z; grp.add(m); return m
  }
  /** a thin rod between two points */
  const rodBetween = (mat: THREE.Material, r: number, a: [number, number, number], b: [number, number, number]) => {
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b), len = va.distanceTo(vb)
    const m = new THREE.Mesh(g.rod, mat); m.scale.set(r * 2, len, r * 2); m.position.copy(va).add(vb).multiplyScalar(0.5)
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize()); grp.add(m); return m
  }
  /** tyre (torus) + rim disc + hub; spokes for the bike */
  const wheel = (r: number, w: number, x: number, z: number, rimMat: THREE.Material, spokes = 0) => {
    const tyre = new THREE.Mesh(g.tyre, shared.tyre); tyre.scale.set(r, r, w / 0.3); tyre.position.set(x, r, z); grp.add(tyre)
    const rim = new THREE.Mesh(g.rim, rimMat); rim.scale.set(r * 0.72, r * 0.72, w * 0.7); rim.position.set(x, r, z); grp.add(rim)
    const hub = new THREE.Mesh(g.rim, shared.chrome); hub.scale.set(r * 0.22, r * 0.22, w * 1.05); hub.position.set(x, r, z); grp.add(hub)
    for (let i = 0; i < spokes; i++) { const s = part(g.box, trim, r * 1.3, r * 0.08, w * 0.8, x, r, z); s.rotation.z = (i / spokes) * Math.PI }
  }
  const mirrors = (x: number, y: number, half: number) => {
    for (const s of [-1, 1]) {
      rodBetween(trim, 0.008, [x, y, s * (half - 0.04)], [x - 0.02, y + 0.12, s * (half + 0.02)])
      const m = part(g.rbox, trim, 0.03, 0.06, 0.09, x - 0.02, y + 0.15, s * (half + 0.04))
      m.rotation.y = s * 0.3
    }
  }
  // ---- detail helpers
  /** brake disc + caliper on the outer (+z) side of a wheel */
  const brake = (r: number, x: number, z: number, side = 1) => {
    part(g.disc, shared.discSteel, r * 0.62, r * 0.62, 0.008, x, r, z + side * 0.004)
    part(g.rbox, shared.caliper, 0.05, 0.07, 0.03, x - r * 0.35, r + r * 0.32, z + side * 0.02)
  }
  /** coil-over shock between two points */
  const shock = (a: [number, number, number], b: [number, number, number]) => {
    rodBetween(shared.chrome, 0.012, a, b)
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b), len = va.distanceTo(vb)
    const c = new THREE.Mesh(g.coil, shared.spring); c.scale.set(0.05, len * 0.62, 0.05)
    c.position.copy(va).lerp(vb, 0.55); c.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize()); grp.add(c)
  }
  /** indicators (amber) at ±z, tail lamp (red), number plate */
  const indicators = (x: number, y: number, half: number) => { for (const s of [-1, 1]) part(g.lens, shared.amber, 0.035, 0.028, 0.035, x, y, s * half) }
  const tail = (x: number, y: number, w: number) => part(g.rbox, shared.tail, 0.03, 0.04, w, x, y, 0)
  const plate = (x: number, y: number, w = 0.2, facing = -1) => { const p = part(g.box, shared.plate, 0.006, w * 0.42, w, x, y, 0); p.rotation.y = 0; if (facing > 0) p.rotation.y = Math.PI; return p }
  const cluster = (x: number, y: number, tilt = 0.6) => { part(g.rbox, shared.caliper, 0.06, 0.03, 0.12, x, y, 0, tilt); part(g.box, shared.screen, 0.002, 0.018, 0.08, x + 0.031, y + 0.002, 0, tilt) }
  const grips = (x: number, y: number, half: number) => { for (const s of [-1, 1]) { const m = part(g.rod, shared.seat, 0.034, 0.1, 0.034, x, y, s * (half - 0.05)); m.rotation.x = Math.PI / 2 } }

  let length = 1.6, width = 0.5
  if (bp <= 1) {
    // ---- electric scooter: white body, teal side + front-fender panels, slate seat, step-through floor
    wheel(0.19, 0.11, 0.6, 0, shared.rim); wheel(0.19, 0.11, -0.58, 0, shared.rim)
    prof('rear', A, [[-0.12, 0.33], [-0.08, 0.56], [-0.4, 0.64], [-0.78, 0.68], [-0.9, 0.6], [-0.82, 0.44], [-0.6, 0.36], [-0.36, 0.3]], 0.34)
    prof('side', B, [[-0.16, 0.3], [-0.4, 0.3], [-0.66, 0.4], [-0.84, 0.47], [-0.8, 0.53], [-0.5, 0.5], [-0.18, 0.44]], 0.37)
    prof('floor', C, [[-0.16, 0.26], [0.3, 0.26], [0.3, 0.33], [-0.16, 0.33]], 0.3, 0)
    prof('apron', A, [[0.26, 0.28], [0.44, 0.34], [0.6, 0.6], [0.63, 0.96], [0.54, 1.03], [0.46, 0.94], [0.36, 0.6], [0.24, 0.38]], 0.38)
    prof('apronTeal', B, [[0.42, 0.33], [0.58, 0.55], [0.63, 0.8], [0.57, 0.82], [0.48, 0.58], [0.38, 0.4]], 0.4)
    prof('fender', B, [[0.42, 0.42], [0.6, 0.44], [0.8, 0.36], [0.78, 0.32], [0.6, 0.39], [0.44, 0.37]], 0.14)
    prof('seat', C, [[-0.08, 0.64], [-0.42, 0.68], [-0.76, 0.72], [-0.78, 0.78], [-0.45, 0.78], [-0.1, 0.72]], 0.3)
    prof('hugger', trim, [[-0.42, 0.36], [-0.58, 0.44], [-0.76, 0.38], [-0.72, 0.34], [-0.58, 0.4], [-0.46, 0.33]], 0.14)
    rodBetween(shared.chrome, 0.025, [0.6, 0.19, 0], [0.55, 1.02, 0])
    part(g.rbox, A, 0.16, 0.1, 0.34, 0.55, 1.06, 0)
    rodBetween(trim, 0.018, [0.55, 1.08, -0.3], [0.55, 1.08, 0.3])
    part(g.light, shared.lamp, 1.1, 0.8, 1.4, 0.64, 0.92, 0)
    part(g.light, shared.lamp, 0.7, 0.5, 1.1, -0.9, 0.62, 0).material = trim
    mirrors(0.55, 1.08, 0.28)
    part(g.box, accent, 0.44, 0.015, 0.3, 0.06, 0.25, 0)
    // details: front disc, rear coil shock, ribbed floor mat, chrome grab rail, lamps, plate, cluster, grips
    brake(0.19, 0.6, 0.06); shock([-0.5, 0.22, 0.1], [-0.62, 0.48, 0.1])
    for (let i = 0; i < 6; i++) part(g.rib, shared.mat, 0.03, 0.008, 0.26, -0.1 + i * 0.07, 0.334, 0)
    rodBetween(shared.chrome, 0.012, [-0.62, 0.8, 0.13], [-0.84, 0.76, 0.13]); rodBetween(shared.chrome, 0.012, [-0.62, 0.8, -0.13], [-0.84, 0.76, -0.13])
    rodBetween(shared.chrome, 0.012, [-0.84, 0.76, -0.13], [-0.84, 0.76, 0.13])
    indicators(0.6, 0.86, 0.14); indicators(-0.9, 0.58, 0.11); tail(-0.92, 0.62, 0.14); plate(-0.86, 0.42, 0.16)
    cluster(0.53, 1.13); grips(0.55, 1.08, 0.3)
    length = 1.6; width = 0.62
  } else if (bp === 2) {
    // ---- electric bike: naked streetfighter — navy tank with teal panels, orange shroud, black frame, raised tail
    wheel(0.3, 0.13, 0.74, 0, trim, 5); wheel(0.3, 0.15, -0.72, 0, trim, 5)
    prof('frame', trim, [[-0.12, 0.42], [0.3, 0.44], [0.5, 0.78], [0.42, 0.86], [0.05, 0.8], [-0.25, 0.86], [-0.3, 0.6]], 0.22)
    prof('battery', paintOf(0x23262b, 0.5, 0.5), [[-0.14, 0.38], [0.3, 0.38], [0.36, 0.62], [-0.12, 0.66]], 0.3)
    prof('tank', A, [[0.02, 0.82], [0.4, 0.86], [0.55, 1.0], [0.32, 1.1], [0.02, 1.06], [-0.14, 0.94]], 0.36)
    prof('tankTeal', B, [[0.12, 0.84], [0.42, 0.88], [0.5, 0.96], [0.34, 1.02], [0.12, 0.96]], 0.38)
    prof('shroud', C, [[0.24, 0.72], [0.52, 0.82], [0.56, 0.9], [0.4, 0.92], [0.22, 0.84]], 0.4)
    prof('seat', trim, [[-0.14, 0.95], [-0.5, 0.99], [-0.62, 1.04], [-0.5, 1.06], [-0.14, 1.02]], 0.26)
    prof('tail', B, [[-0.46, 0.92], [-0.8, 1.04], [-0.98, 1.16], [-0.96, 1.08], [-0.7, 0.96], [-0.5, 0.86]], 0.2)
    prof('tailOr', C, [[-0.62, 0.95], [-0.88, 1.07], [-0.86, 1.04], [-0.64, 0.93]], 0.22)
    rodBetween(trim, 0.03, [-0.72, 0.3, 0.07], [-0.1, 0.5, 0.07]); rodBetween(trim, 0.03, [-0.72, 0.3, -0.07], [-0.1, 0.5, -0.07])
    for (const z of [-0.075, 0.075]) rodBetween(paintOf(0xc9a13a, 0.3, 0.8), 0.024, [0.74, 0.3, z], [0.52, 1.04, z])
    prof('cowl', A, [[0.56, 0.9], [0.72, 0.96], [0.74, 1.08], [0.6, 1.16], [0.52, 1.06]], 0.24)
    part(g.light, shared.lamp, 0.9, 0.7, 1.4, 0.74, 1.02, 0)
    prof('fender', trim, [[0.6, 0.6], [0.78, 0.64], [0.95, 0.55], [0.92, 0.52], [0.76, 0.6], [0.62, 0.57]], 0.14)
    rodBetween(trim, 0.018, [0.5, 1.16, -0.36], [0.5, 1.16, 0.36])
    mirrors(0.5, 1.16, 0.34)
    part(g.box, accent, 0.4, 0.015, 0.24, 0.08, 0.37, 0)
    // details: twin front discs, rear disc, rear mono-shock, belt drive, foot pegs, lamps, plate, cluster, grips
    brake(0.3, 0.74, 0.08); brake(0.3, 0.74, -0.08, -1); brake(0.3, -0.72, 0.09)
    shock([-0.42, 0.42, 0], [-0.2, 0.82, 0])
    part(g.rbox, shared.seat, 0.6, 0.05, 0.03, -0.38, 0.33, 0.1, 0.22)
    for (const s of [-1, 1]) part(g.rod, shared.chrome, 0.02, 0.1, 0.02, -0.12, 0.36, s * 0.2).rotation.x = Math.PI / 2
    indicators(0.68, 1.02, 0.14); indicators(-0.92, 1.06, 0.1); tail(-0.99, 1.1, 0.1); plate(-0.95, 0.92, 0.16)
    cluster(0.56, 1.2, 0.8); grips(0.5, 1.16, 0.36)
    length = 1.9; width = 0.75
  } else {
    // ---- electric auto: teal body, orange nose / stripe / fenders, black canopy and rear, orange floor inside
    wheel(0.22, 0.14, 1.02, 0, B); wheel(0.22, 0.14, -0.62, 0.6, shared.rim); wheel(0.22, 0.14, -0.62, -0.6, shared.rim)
    part(g.box, trim, 2.0, 0.1, 1.12, -0.05, 0.34, 0)
    prof('nose', B, [[0.74, 0.32], [1.12, 0.4], [1.2, 0.74], [1.06, 0.98], [0.74, 1.0]], 0.7)
    prof('noseTeal', A, [[0.86, 0.4], [1.13, 0.46], [1.15, 0.64], [0.86, 0.62]], 0.74)
    prof('fenderF', B, [[0.86, 0.36], [1.02, 0.5], [1.2, 0.42], [1.18, 0.38], [1.02, 0.46], [0.9, 0.33]], 0.22)
    part(g.rbox, A, 1.62, 0.52, 1.28, -0.24, 0.62, 0)
    for (const z of [-0.645, 0.645]) part(g.box, B, 1.64, 0.08, 0.02, -0.24, 0.82, z)
    part(g.box, B, 0.02, 0.08, 1.3, -1.05, 0.82, 0)
    part(g.box, B, 0.7, 0.02, 1.08, -0.5, 0.885, 0)
    part(g.box, trim, 0.62, 0.02, 1.1, 0.25, 0.885, 0)
    for (const s of [-1, 1]) prof(`fenderR${s}`, A, [[-0.36, 0.38], [-0.6, 0.5], [-0.9, 0.38], [-0.86, 0.34], [-0.6, 0.45], [-0.4, 0.34]], 0.16, s * 0.6)
    part(g.box, A, 0.08, 0.32, 1.22, 0.72, 1.1, 0, 0.12)
    part(g.box, shared.glass, 0.03, 0.56, 1.06, 0.68, 1.48, 0, 0.1)
    part(g.rbox, C, 2.0, 0.1, 1.38, -0.16, 1.82, 0)
    part(g.rbox, C, 0.08, 0.86, 1.34, -1.1, 1.36, 0)
    part(g.rbox, C, 0.55, 0.36, 0.03, -0.82, 1.58, 0.67); part(g.rbox, C, 0.55, 0.36, 0.03, -0.82, 1.58, -0.67)
    for (const [x, z] of [[0.66, 0.6], [0.66, -0.6], [-0.5, 0.65], [-0.5, -0.65]]) part(g.box, C, 0.05, 0.92, 0.05, x, 1.36, z)
    part(g.box, B, 0.04, 0.04, 1.36, 0.66, 1.78, 0)
    part(g.rbox, C, 0.42, 0.14, 1.1, -0.72, 0.98, 0); part(g.rbox, C, 0.12, 0.38, 1.1, -0.92, 1.18, 0)
    part(g.rbox, C, 0.22, 0.12, 0.34, 0.36, 1.0, 0)
    rodBetween(trim, 0.016, [0.58, 1.1, -0.28], [0.58, 1.1, 0.28])
    part(g.light, shared.lamp, 1.1, 1.1, 0.7, 1.16, 0.86, 0.17); part(g.light, shared.lamp, 1.1, 1.1, 0.7, 1.16, 0.86, -0.17)
    mirrors(0.74, 1.28, 0.62)
    part(g.box, accent, 1.5, 0.02, 1.1, -0.28, 0.3, 0)
    // details: dashboard + meter, wiper, roof ribs, side grab rails, mud flaps, tail lamps, plates, spare wheel, front shock
    part(g.rbox, shared.caliper, 0.16, 0.12, 1.0, 0.62, 1.02, 0, 0.3); part(g.box, shared.screen, 0.004, 0.05, 0.12, 0.67, 1.06, 0, 0.3)
    rodBetween(trim, 0.006, [0.7, 1.22, -0.1], [0.66, 1.6, 0.2])
    for (const x of [-0.8, -0.3, 0.2]) part(g.box, C, 0.03, 0.03, 1.34, x, 1.885, 0)
    for (const s of [-1, 1]) rodBetween(shared.chrome, 0.012, [-0.5, 1.2, s * 0.66], [-0.5, 1.7, s * 0.66])
    for (const s of [-1, 1]) part(g.box, shared.seat, 0.02, 0.18, 0.2, -0.86, 0.3, s * 0.6)
    for (const s of [-1, 1]) part(g.rbox, shared.tail, 0.03, 0.12, 0.08, -1.12, 1.0, s * 0.5)
    plate(-1.13, 0.62, 0.24); plate(1.21, 0.5, 0.2, 1)
    indicators(1.12, 0.95, 0.3)
    const spare = new THREE.Mesh(g.tyre, shared.tyre); spare.scale.set(0.2, 0.2, 0.6); spare.rotation.y = Math.PI / 2; spare.position.set(-1.17, 1.3, 0); grp.add(spare)
    shock([1.02, 0.22, 0.09], [0.95, 0.62, 0.09])
    length = 2.4; width = 1.45
  }
  const pad = new THREE.Mesh(g.pad, glowPad); pad.scale.set(length * 0.62, 1, width * 0.9); pad.position.y = 0.008; grp.add(pad)
  const hit = new THREE.Mesh(g.box, new THREE.MeshBasicMaterial({ visible: false }))
  hit.scale.set(length, bp === 3 ? 1.9 : 1.3, Math.max(0.6, width)); hit.position.y = bp === 3 ? 0.95 : 0.65; grp.add(hit)
  return {
    group: grp, hit, length, width,
    setColor(c: THREE.Color, hover: number) { accent.color.copy(c); glowPad.color.copy(c); glowPad.opacity = 0.14 + hover * 0.2 },
    dispose() { own.forEach((m) => m.dispose()); (hit.material as THREE.Material).dispose() },
  }
}
export type VehicleModel = ReturnType<typeof buildVehicle>
