/**
 * Swap operator — a jointed human figure built in code (no external asset), dressed in the SUN Mobility uniform
 * from the reference sheet: navy polo with teal-tipped collar and sleeve cuffs, logo on the left chest and large on
 * the back, black cargo trousers with side pockets, grey sneakers with teal accents and white soles; curly dark hair,
 * glasses, short beard and a black watch on the left wrist.
 *
 * Skeleton: pelvis › spine › neck › head · shoulder › upper arm › forearm › hand › finger joints · hip › thigh › shin › foot.
 * Procedural walking and squatting (feet stay planted), two-bone IK for the hands (they meet the key, the fob reader
 * and the battery handles) and fingers that close while gripping.
 *
 * The logo is the official file from brand.ts — drawn as supplied, never redrawn. Faces +z; 1.75 m tall.
 * A licensed rigged GLB can replace this figure (operatorGlb.ts) behind the same OperatorLike interface.
 */
import * as THREE from 'three'
import { drawLogo, officialLogo } from './brand'

const SKIN = 0xa8724f, NAVY = 0x16203a, TEAL = 0x22b3c0, TROUSERS = 0x16181c, SHOE = 0x60666d, SOLE = 0xeef1f3, HAIR = 0x141110

const L1 = 0.29, L2 = 0.265        // upper arm, forearm
const T = 0.42, S = 0.41           // thigh, shin
const HIP_H = 0.93
const DOWN = new THREE.Vector3(0, -1, 0)

export interface Pose {
  pos: THREE.Vector3
  yaw: number
  /** walking: phase advances with distance travelled */
  walk: number
  walkPhase: number
  /** 0 standing … 1 deep squat with forward lean */
  bend: number
  /** extra forward lean of the upper body without squatting (reaching into a cabinet) */
  lean: number
  /** hand targets in world space with blend weight 0..1 (0 = free swing) */
  handL: THREE.Vector3 | null; wL: number
  handR: THREE.Vector3 | null; wR: number
  look: THREE.Vector3 | null
  fob: boolean
  thumb: number
  slump: number
}

export function newPose(): Pose {
  return { pos: new THREE.Vector3(), yaw: 0, walk: 0, walkPhase: 0, bend: 0, lean: 0, handL: null, wL: 0, handR: null, wR: 0, look: null, fob: false, thumb: 0, slump: 0 }
}

/** What the swap simulation needs from any operator figure (built-in or a loaded GLB). */
export interface OperatorLike {
  root: THREE.Object3D
  apply(p: Pose): void
  /** a point in front of the figure (in the parent's space): `fwd` ahead, `up` high, `side` to its left */
  chestFront(p: Pose, fwd: number, up: number, side?: number): THREE.Vector3
  dispose(): void
}

/** world point in front of a pose, in the pose's own (parent) space */
export function chestFrontOf(p: Pose, fwd: number, up: number, side = 0) {
  const f = new THREE.Vector3(Math.sin(p.yaw), 0, Math.cos(p.yaw))
  const r = new THREE.Vector3(-f.z, 0, f.x)
  return p.pos.clone().addScaledVector(f, fwd).addScaledVector(r, side).setY(up)
}

/** small deterministic pseudo-random sequence (same figure every time) */
const rand = (() => { let s = 7; return () => { s = (s * 16807) % 2147483647; return s / 2147483647 } })

function fabricTex(base: string, seed: number) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128
  const c = cv.getContext('2d')!
  c.fillStyle = base; c.fillRect(0, 0, 128, 128)
  const r = rand(); for (let i = 0; i < seed; i++) r()
  // fine knit: alternating rows of tiny loops
  for (let y = 0; y < 128; y += 2) for (let x = 0; x < 128; x += 2) {
    const v = 110 + Math.floor(r() * 50) + ((x + y) % 4 === 0 ? 20 : 0)
    c.fillStyle = `rgb(${v},${v},${v})`; c.fillRect(x, y, 2, 2)
  }
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(6, 6)
  return t
}

export function buildOperator(): OperatorLike & { setOpacity(o: number): void } {
  const knit = fabricTex('#808080', 3), twill = fabricTex('#808080', 11)
  twill.repeat.set(4, 10)
  const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(o)
  const mats = {
    skin: new THREE.MeshPhysicalMaterial({ color: SKIN, roughness: 0.52, metalness: 0, sheen: 0.4, sheenColor: new THREE.Color(0xd8a080), sheenRoughness: 0.6 }),
    lip: std({ color: 0x7a4436, roughness: 0.5 }),
    polo: std({ color: NAVY, roughness: 0.88, bumpMap: knit, bumpScale: 0.6 }),
    teal: std({ color: TEAL, roughness: 0.7 }),
    trousers: std({ color: TROUSERS, roughness: 0.9, bumpMap: twill, bumpScale: 0.5 }),
    seam: std({ color: 0x0d0e10, roughness: 0.95 }),
    shoe: std({ color: SHOE, roughness: 0.75, bumpMap: knit, bumpScale: 0.4 }),
    shoeTeal: std({ color: TEAL, roughness: 0.6 }),
    sole: std({ color: SOLE, roughness: 0.6 }),
    hair: std({ color: HAIR, roughness: 0.95 }),
    eyeW: std({ color: 0xf2efe9, roughness: 0.3 }),
    iris: std({ color: 0x24170f, roughness: 0.25 }),
    frame: std({ color: 0x1a1c1f, roughness: 0.35, metalness: 0.4 }),
    lens: new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05, metalness: 0, transmission: 0.9, transparent: true, opacity: 0.25 }),
    watch: std({ color: 0x0d0e10, roughness: 0.4, metalness: 0.3 }),
    watchFace: std({ color: 0x050607, roughness: 0.15, metalness: 0.6 }),
    button: std({ color: 0x0c1222, roughness: 0.5 }),
    fob: std({ color: 0x0f1114, roughness: 0.35, metalness: 0.6 }),
    fobLed: new THREE.MeshBasicMaterial({ color: 0x3fd0e8, toneMapped: false }),
    logoChest: std({ color: 0xffffff, roughness: 0.85, transparent: true, polygonOffset: true, polygonOffsetFactor: -2 }),
    logoBack: std({ color: 0xffffff, roughness: 0.85, transparent: true, polygonOffset: true, polygonOffsetFactor: -2 }),
  }

  // logo prints: official artwork when supplied (brand.ts), plain-text stand-in otherwise
  const print = (w: number, h: number) => {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4
    const paint = (img: HTMLImageElement | null) => { const c = cv.getContext('2d')!; c.clearRect(0, 0, w, h); drawLogo(c, img, w * 0.04, h * 0.06, w * 0.92, h * 0.88, '#f4f6f8'); t.needsUpdate = true }
    paint(null)
    return { t, paint }
  }
  const chestPrint = print(256, 128), backPrint = print(512, 256)
  mats.logoChest.map = chestPrint.t; mats.logoBack.map = backPrint.t
  let alive = true
  officialLogo().then((img) => { if (alive && img) { chestPrint.paint(img); backPrint.paint(img) } })

  const geos: THREE.BufferGeometry[] = []
  const G = <T extends THREE.BufferGeometry>(g: T) => { geos.push(g); return g }
  const m = (g: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent?: THREE.Object3D) => {
    const o = new THREE.Mesh(g, mat); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; parent?.add(o); return o
  }
  const lathe = (pts: [number, number][], seg = 32) => G(new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg))

  const root = new THREE.Group()
  const pelvis = new THREE.Group(); pelvis.position.y = HIP_H; root.add(pelvis)

  // ---- hips (trousers) with a belt line under the polo hem
  const hips = m(G(new THREE.SphereGeometry(0.1, 28, 18)), mats.trousers, 0, -0.01, 0, pelvis); hips.scale.set(1.62, 1.05, 1.15)

  // ---- torso: elliptical polo body (lathe), collar with teal tipping, placket and buttons, hem
  const spine = new THREE.Group(); spine.position.y = 0.07; pelvis.add(spine)
  const ZS = 0.66
  const torsoPts: [number, number][] = [[0.158, -0.13], [0.162, -0.1], [0.152, 0.02], [0.146, 0.14], [0.155, 0.26], [0.17, 0.36], [0.176, 0.43], [0.172, 0.48], [0.15, 0.53], [0.1, 0.565], [0.062, 0.58]]
  const torso = m(lathe(torsoPts, 40), mats.polo, 0, 0, 0, spine); torso.scale.z = ZS
  const hem = m(G(new THREE.TorusGeometry(0.159, 0.006, 6, 40)), mats.polo, 0, -0.125, 0, spine); hem.rotation.x = Math.PI / 2; hem.scale.y = ZS
  // collar: a soft roll round the neck, flat points falling at the front, teal tipping
  const collar = m(G(new THREE.TorusGeometry(0.066, 0.017, 10, 36)), mats.polo, 0, 0.575, -0.004, spine); collar.rotation.x = Math.PI / 2 - 0.12; collar.scale.y = 0.82
  const tip = m(G(new THREE.TorusGeometry(0.068, 0.0045, 6, 36)), mats.teal, 0, 0.589, -0.004, spine); tip.rotation.x = Math.PI / 2 - 0.12; tip.scale.y = 0.82
  for (const s of [-1, 1]) {
    const pt = m(G(new THREE.BoxGeometry(0.06, 0.045, 0.006)), mats.polo, s * 0.034, 0.548, 0.072, spine); pt.rotation.set(-0.5, 0, s * 0.55)
    const pk = m(G(new THREE.BoxGeometry(0.06, 0.004, 0.0062)), mats.teal, s * 0.046, 0.532, 0.081, spine); pk.rotation.set(-0.5, 0, s * 0.55)
  }
  m(G(new THREE.BoxGeometry(0.03, 0.12, 0.004)), mats.polo, 0, 0.46, 0.118, spine).rotation.x = -0.12
  for (const y of [0.49, 0.44]) m(G(new THREE.SphereGeometry(0.0055, 8, 6)), mats.button, 0, y, 0.122 - (0.49 - y) * 0.12, spine)

  // logo prints on curved patches that follow the polo: small on the left chest, large across the upper back
  const patch = (r: number, h: number, theta0: number, len: number, mat: THREE.Material, y: number) => {
    const g = G(new THREE.CylinderGeometry(r, r, h, 24, 1, true, theta0 - len / 2, len))
    const o = m(g, mat, 0, y, 0, spine); o.scale.z = ZS; o.castShadow = false; return o
  }
  patch(0.1745, 0.055, 0.5, 0.62, mats.logoChest, 0.41)   // wearer's left chest (+x)
  patch(0.177, 0.14, Math.PI, 1.55, mats.logoBack, 0.37)  // upper back

  // ---- neck & head: skull, jaw, ears, nose, eyes, brows, beard, moustache, curly hair, glasses
  const neck = new THREE.Group(); neck.position.y = 0.53; spine.add(neck)
  m(G(new THREE.CylinderGeometry(0.047, 0.053, 0.11, 20)), mats.skin, 0, 0.03, 0.004, neck)
  const head = new THREE.Group(); head.position.y = 0.115; neck.add(head)
  m(G(new THREE.SphereGeometry(0.1, 36, 28)), mats.skin, 0, 0.022, -0.004, head).scale.set(0.9, 1.07, 1.0)
  m(G(new THREE.SphereGeometry(0.08, 28, 20)), mats.skin, 0, -0.04, 0.02, head).scale.set(0.86, 0.78, 0.92)
  for (const s of [-1, 1]) m(G(new THREE.SphereGeometry(0.022, 14, 10)), mats.skin, s * 0.09, 0.008, -0.006, head).scale.set(0.42, 1, 0.72)
  const nose = m(G(new THREE.ConeGeometry(0.016, 0.05, 12)), mats.skin, 0, 0.0, 0.094, head); nose.rotation.x = 0.35
  m(G(new THREE.SphereGeometry(0.0135, 12, 10)), mats.skin, 0, -0.022, 0.101, head).scale.set(1.25, 0.9, 1)
  for (const s of [-1, 1]) {
    m(G(new THREE.SphereGeometry(0.0115, 14, 10)), mats.eyeW, s * 0.032, 0.02, 0.082, head).scale.set(1.15, 0.8, 0.7)
    m(G(new THREE.SphereGeometry(0.0062, 12, 8)), mats.iris, s * 0.032, 0.02, 0.09, head)
    const brow = m(G(new THREE.BoxGeometry(0.036, 0.0065, 0.01)), mats.hair, s * 0.033, 0.042, 0.092, head); brow.rotation.z = -s * 0.1
  }
  m(G(new THREE.BoxGeometry(0.028, 0.006, 0.006)), mats.lip, 0, -0.051, 0.093, head)
  // short beard over the jaw and chin + moustache
  const beard = m(G(new THREE.SphereGeometry(0.084, 28, 16, Math.PI * 0.05, Math.PI * 0.9, Math.PI * 0.42, Math.PI * 0.44)), mats.hair, 0, -0.036, 0.022, head)
  beard.scale.set(0.9, 0.84, 0.97); beard.rotation.y = 0
  const tache = m(G(new THREE.CapsuleGeometry(0.006, 0.03, 4, 8)), mats.hair, 0, -0.04, 0.094, head); tache.rotation.z = Math.PI / 2
  // hair: a base cap + tight curls packed over the crown, sides and back
  const cap = m(G(new THREE.SphereGeometry(0.103, 32, 18, 0, Math.PI * 2, 0, Math.PI * 0.5)), mats.hair, 0, 0.03, -0.01, head); cap.scale.set(0.93, 0.95, 1.02)
  const curlGeo = G(new THREE.IcosahedronGeometry(1, 1))
  const rnd = rand()
  for (let i = 0; i < 120; i++) {
    const th = Math.acos(1 - rnd() * 1.15)          // polar angle from the top
    const ph = rnd() * Math.PI * 2
    const front = Math.cos(ph) > 0.35 && th > 0.75  // keep the forehead clear
    if (front || th > 1.55) continue
    const r = 0.104 + rnd() * 0.012
    const c = m(curlGeo, mats.hair, Math.sin(th) * Math.sin(ph) * r * 0.93, 0.03 + Math.cos(th) * r * 0.98 + (th < 0.5 ? 0.012 : 0), Math.sin(th) * Math.cos(ph) * r - 0.01, head)
    c.scale.setScalar(0.017 + rnd() * 0.01); c.rotation.set(rnd() * 3, rnd() * 3, 0)
  }
  // glasses: dark rectangular frames, bridge and temples
  for (const s of [-1, 1]) {
    const rim = m(G(new THREE.TorusGeometry(0.019, 0.0024, 6, 28)), mats.frame, s * 0.033, 0.02, 0.104, head); rim.scale.set(1.22, 0.86, 1)
    m(G(new THREE.CircleGeometry(0.019, 24)), mats.lens, s * 0.033, 0.02, 0.104, head).scale.set(1.22, 0.86, 1)
    const tmp = m(G(new THREE.BoxGeometry(0.003, 0.004, 0.1)), mats.frame, s * 0.088, 0.024, 0.055, head); tmp.rotation.y = s * 0.08
  }
  m(G(new THREE.BoxGeometry(0.018, 0.003, 0.003)), mats.frame, 0, 0.026, 0.107, head)

  // ---- arms: polo sleeve with teal-tipped cuff, bare forearm, hand with jointed fingers; watch on the left wrist
  const fingerGeo = [G(new THREE.CapsuleGeometry(0.0085, 0.028, 4, 8)), G(new THREE.CapsuleGeometry(0.0078, 0.022, 4, 8))]
  const arm = (side: 1 | -1) => {
    const shoulder = new THREE.Group(); shoulder.position.set(side * 0.19, 0.455, -0.005); spine.add(shoulder)
    m(G(new THREE.SphereGeometry(0.062, 20, 14)), mats.polo, 0, 0, 0, shoulder).scale.set(1, 0.95, 0.92)
    const upper = new THREE.Group(); shoulder.add(upper)
    m(G(new THREE.CylinderGeometry(0.06, 0.056, 0.16, 20, 1, true)), mats.polo, 0, -0.08, 0, upper)
    const cuff = m(G(new THREE.TorusGeometry(0.056, 0.0055, 6, 24)), mats.teal, 0, -0.158, 0, upper); cuff.rotation.x = Math.PI / 2
    m(G(new THREE.CapsuleGeometry(0.045, 0.2, 6, 16)), mats.skin, 0, -0.16, 0, upper)
    const fore = new THREE.Group(); fore.position.y = -L1; upper.add(fore)
    m(G(new THREE.SphereGeometry(0.041, 14, 10)), mats.skin, 0, 0, 0, fore)
    const fa = m(G(new THREE.CylinderGeometry(0.039, 0.028, L2, 18)), mats.skin, 0, -L2 / 2, 0, fore); fa.scale.z = 0.85
    if (side === 1) {
      const band = m(G(new THREE.TorusGeometry(0.03, 0.006, 6, 20)), mats.watch, 0, -L2 + 0.03, 0, fore); band.rotation.x = Math.PI / 2; band.scale.y = 0.85
      m(G(new THREE.BoxGeometry(0.012, 0.03, 0.026)), mats.watchFace, side * 0.031, -L2 + 0.03, 0, fore)
    }
    const hand = new THREE.Group(); hand.position.y = -L2; fore.add(hand)
    // palm faces the body side (−side·x); fingers hang down and curl towards the palm
    const palm = m(G(new THREE.SphereGeometry(0.05, 16, 12)), mats.skin, 0, -0.045, 0, hand); palm.scale.set(0.36, 1, 0.84)
    const fingers: THREE.Group[][] = []
    ;[-0.027, -0.009, 0.009, 0.026].forEach((z, i) => {
      const len = [0.92, 1.0, 0.97, 0.8][i]
      const j1 = new THREE.Group(); j1.position.set(0, -0.09, z); hand.add(j1)
      m(fingerGeo[0], mats.skin, 0, -0.022 * len, 0, j1).scale.y = len
      const j2 = new THREE.Group(); j2.position.y = -0.046 * len; j1.add(j2)
      m(fingerGeo[1], mats.skin, 0, -0.017 * len, 0, j2).scale.y = len
      fingers.push([j1, j2])
    })
    const thumb = new THREE.Group(); thumb.position.set(-side * 0.012, -0.035, 0.036); hand.add(thumb)
    m(fingerGeo[0], mats.skin, 0, -0.024, 0, thumb).scale.set(1.12, 1, 1.12)
    thumb.rotation.set(0.5, 0, side * 0.35)
    return { shoulder, upper, fore, hand, fingers, thumb }
  }

  // ---- legs: tapered trouser legs with cargo pockets, knees, flared hem over the sneakers
  const leg = (side: 1 | -1) => {
    const hip = new THREE.Group(); hip.position.set(side * 0.092, -0.03, 0); pelvis.add(hip)
    m(G(new THREE.CylinderGeometry(0.084, 0.063, T, 22)), mats.trousers, 0, -T / 2, 0, hip)
    m(G(new THREE.BoxGeometry(0.024, 0.15, 0.11)), mats.trousers, side * 0.073, -T * 0.6, 0.004, hip).rotation.z = side * 0.06
    m(G(new THREE.BoxGeometry(0.026, 0.035, 0.114)), mats.trousers, side * 0.076, -T * 0.6 + 0.075, 0.004, hip).rotation.z = side * 0.06
    m(G(new THREE.BoxGeometry(0.0255, 0.002, 0.112)), mats.seam, side * 0.0775, -T * 0.6 + 0.057, 0.004, hip)
    const knee = new THREE.Group(); knee.position.y = -T; hip.add(knee)
    m(G(new THREE.SphereGeometry(0.064, 18, 12)), mats.trousers, 0, 0, 0, knee)
    m(G(new THREE.CylinderGeometry(0.061, 0.054, S, 22)), mats.trousers, 0, -S / 2, 0, knee)
    const ankle = new THREE.Group(); ankle.position.y = -S; knee.add(ankle)
    // sneaker: grey knit upper, teal side swoosh and heel, white sole, laces
    const up = m(G(new THREE.SphereGeometry(0.06, 22, 14)), mats.shoe, 0, -0.03, 0.048, ankle); up.scale.set(0.78, 0.62, 2.1)
    m(G(new THREE.CylinderGeometry(0.045, 0.05, 0.06, 18)), mats.shoe, 0, -0.012, -0.004, ankle)
    const sole = m(G(new THREE.CapsuleGeometry(0.044, 0.18, 6, 14)), mats.sole, 0, -0.07, 0.05, ankle); sole.rotation.x = Math.PI / 2; sole.scale.set(1.05, 1, 0.42)
    const sw = m(G(new THREE.BoxGeometry(0.004, 0.022, 0.12)), mats.shoeTeal, side * 0.046, -0.04, 0.045, ankle); sw.rotation.x = -0.15
    m(G(new THREE.BoxGeometry(0.004, 0.022, 0.12)), mats.shoeTeal, -side * 0.046, -0.04, 0.045, ankle).rotation.x = -0.15
    m(G(new THREE.BoxGeometry(0.07, 0.03, 0.02)), mats.shoeTeal, 0, -0.035, -0.052, ankle)
    for (let k = 0; k < 4; k++) m(G(new THREE.BoxGeometry(0.04, 0.003, 0.006)), mats.sole, 0, 0.0 - k * 0.006, 0.07 + k * 0.022, ankle).rotation.x = -0.5
    return { hip, knee, ankle }
  }
  const A = { L: arm(1), R: arm(-1) }   // +x is the figure's left (it faces +z)
  const Lg = { L: leg(1), R: leg(-1) }
  // key fob in the right hand
  const fob = m(G(new THREE.BoxGeometry(0.03, 0.012, 0.055)), mats.fob, 0.012, -0.1, 0.02, A.R.hand)
  m(G(new THREE.SphereGeometry(0.005, 8, 6)), mats.fobLed, 0, 0.008, 0.018, fob)

  // ---- solve
  const tmpQ = new THREE.Quaternion(), freeQ = new THREE.Quaternion(), freeF = new THREE.Quaternion()
  const ik = (a: typeof A.L, side: 1 | -1, target: THREE.Vector3, w: number, swing: number) => {
    freeQ.setFromEuler(new THREE.Euler(swing, 0, side * 0.07))
    freeF.setFromEuler(new THREE.Euler(-0.22 - Math.max(0, -swing) * 0.4, 0, 0))
    if (w <= 0.001) { a.upper.quaternion.copy(freeQ); a.fore.quaternion.copy(freeF); return }
    const t = spine.worldToLocal(target.clone()).sub(a.shoulder.position)
    // the hand's grip point sits ~9 cm past the wrist: aim the wrist short of the target
    const reach = L2 + 0.075
    const d = THREE.MathUtils.clamp(t.length(), 0.1, L1 + reach - 0.002)
    const dir = t.clone().normalize()
    const a1 = Math.acos(THREE.MathUtils.clamp((L1 * L1 + d * d - reach * reach) / (2 * L1 * d), -1, 1))
    const pole = new THREE.Vector3(side * 0.5, -0.45, -0.75).normalize()
    const pp = pole.sub(dir.clone().multiplyScalar(pole.dot(dir)))
    if (pp.lengthSq() < 1e-6) pp.set(0, 0, -1); pp.normalize()
    const u = dir.clone().multiplyScalar(Math.cos(a1)).addScaledVector(pp, Math.sin(a1)).normalize()
    const elbow = u.clone().multiplyScalar(L1)
    const f = dir.clone().multiplyScalar(d).sub(elbow).normalize()
    tmpQ.setFromUnitVectors(DOWN, u)
    a.upper.quaternion.copy(freeQ).slerp(tmpQ, w)
    const fl = f.applyQuaternion(a.upper.quaternion.clone().invert())
    tmpQ.setFromUnitVectors(DOWN, fl)
    a.fore.quaternion.copy(freeF).slerp(tmpQ, w)
  }
  const curl = (a: typeof A.L, side: 1 | -1, g: number, thumbUp = 0) => {
    for (const [j1, j2] of a.fingers) { j1.rotation.z = -side * (0.15 + g * 1.25); j2.rotation.z = -side * (0.1 + g * 1.3) }
    a.thumb.rotation.set(0.5 - g * 0.3 - thumbUp * 1.6, 0, side * (0.35 + g * 0.5))
    if (thumbUp) for (const [j1, j2] of a.fingers) { j1.rotation.z = -side * 1.5; j2.rotation.z = -side * 1.5 }
  }

  const apply = (p: Pose) => {
    root.position.copy(p.pos)
    root.rotation.y = p.yaw
    const b = THREE.MathUtils.clamp(p.bend, 0, 1)
    const th = -1.25 * b, kn = 2.05 * b
    const drop = T * (1 - Math.cos(th)) + S * (1 - Math.cos(th + kn))
    const footZ = T * Math.sin(-th) - S * Math.sin(th + kn)
    const ph = p.walkPhase, w = p.walk
    const bob = w * 0.022 * Math.abs(Math.cos(ph))
    pelvis.position.set(0, HIP_H - drop - bob, -footZ * 0.9)
    pelvis.rotation.y = w * 0.05 * Math.sin(ph)
    for (const [lg, s] of [[Lg.L, 1], [Lg.R, -1]] as const) {
      const swing = w * 0.46 * Math.sin(ph) * s
      const lift = w * 0.75 * Math.max(0, Math.sin(ph + (s > 0 ? -0.9 : Math.PI - 0.9)))
      lg.hip.rotation.x = th - swing
      lg.knee.rotation.x = kn + lift + w * 0.06
      lg.ankle.rotation.x = -(th + kn) * 0.95 + swing * 0.35 - lift * 0.35
    }
    spine.rotation.x = 0.6 * b + p.lean + p.slump * 0.14
    spine.rotation.y = -w * 0.08 * Math.sin(ph)
    if (p.look) {
      root.updateMatrixWorld(true)
      const l = neck.worldToLocal(p.look.clone())
      head.rotation.y = THREE.MathUtils.clamp(Math.atan2(l.x, l.z), -0.9, 0.9)
      head.rotation.x = THREE.MathUtils.clamp(-Math.atan2(l.y - 0.12, Math.hypot(l.x, l.z)), -0.5, 0.6)
    } else { head.rotation.set(0.08 + p.slump * 0.4 - b * 0.3, 0, 0) }
    root.updateMatrixWorld(true)
    ik(A.L, 1, p.handL ?? new THREE.Vector3(), p.handL ? p.wL : 0, -w * 0.38 * Math.sin(ph))
    ik(A.R, -1, p.handR ?? new THREE.Vector3(), p.handR ? p.wR : 0, w * 0.38 * Math.sin(ph))
    // fingers close while a hand is holding something; thumbs-up gesture on completion
    curl(A.L, 1, p.handL ? p.wL * 0.85 : 0.08)
    curl(A.R, -1, p.handR ? p.wR * (p.fob ? 0.55 : 0.85) : 0.08, p.thumb)
    fob.visible = p.fob
  }

  return {
    root, apply,
    chestFront: chestFrontOf,
    setOpacity(o: number) {
      for (const mat of Object.values(mats)) {
        const t = o < 0.999 || mat === mats.lens || mat === mats.logoChest || mat === mats.logoBack
        if (mat.transparent !== t) { mat.transparent = t; mat.needsUpdate = true }
        if (mat !== mats.lens) mat.opacity = o
      }
    },
    dispose() {
      alive = false
      geos.forEach((g) => g.dispose()); Object.values(mats).forEach((mm) => mm.dispose())
      knit.dispose(); twill.dispose(); chestPrint.t.dispose(); backPrint.t.dispose()
    },
  }
}
export type Operator = ReturnType<typeof buildOperator>
