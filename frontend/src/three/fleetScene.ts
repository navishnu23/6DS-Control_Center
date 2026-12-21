/**
 * Fleet operations deck — SWAPX digital twin of the real stations.
 *
 * Every element encodes live data — nothing is simulated or invented:
 *  - One SWAPX station per station ID recorded on swaps (no hard-coded IDs, no generic hub). The ID floats above it.
 *  - Station status = the live state of the vehicles active there (same rules as the vehicle cards):
 *      available → green beacon · swap running → purple beacon + platform · awaiting result → amber pulsing beacon ·
 *      cooldown → countdown ring on the platform (900 s, server clock) · failed → red · offline → dimmed, no beacon.
 *  - Industrial look: sealed concrete floor with painted bay markings, stations stand still (no spin, no bob, no
 *    particle streams), shadows always on, restrained glow.
 *  - Camera: Auto (follows selection) or Front / Rear / Left / Right / Top / Isometric, each auto-fitted to the subject
 *    (the swap bay, the featured vehicle, the selected station or the whole deck); drag = orbit, right/Shift-drag = pan,
 *    wheel (after clicking into the scene) or buttons = zoom. Orbit/zoom/pan never move the scene's own layout.
 *  - Selecting a station brings up the VINs mapped to it (from its swap records) as vehicles chosen by BP:
 *      1 BP electric scooter · 2 BP electric bike · 3 BP electric auto — each with its SWAPX battery packs.
 *    During a swap at this station a pack moves to the station while "placed in station" and returns glowing cyan
 *    once "received from station".
 *  - The selected VIN (from the station list, the station dropdown or a vehicle card) is featured on the RIGHT of the
 *    scene: its own vehicle model (by BP), full VIN above it, soft cyan highlight, its packs following the real steps.
 *    It slides in, turns once into a three-quarter view and then holds still (a slow sway only, none in reduced motion);
 *    selecting another VIN slides the previous one out. The fleet keeps the left and centre of the view.
 */
import * as THREE from 'three'
import type { FleetData, FleetNode, StationNode } from './types'
import { gfxTier, type PickInfo, type SceneFactory } from './support'
import { damp, disposeScene, fmtMMSS, industrialFloor, label, makeRenderer, PAL, Rig } from './kit'
import { buildStation, createKit, type Station } from './swapx'
import { buildPack, buildVehicle, createModelKit, type Pack, type VehicleModel } from './models'
import { createSwapSim } from './swapSim'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { CamView, SimCtl, SimStatus } from './types'

const COOLDOWN_S = 900
const ARC_SEG = 96
const PURPLE = 0xa78bfa
const VS = 0.7 // vehicle scale in the deck
const PACK_S = 1.35
const DECK_COLOR: Record<string, number> = {
  AVAILABLE: PAL.green, IN_PROGRESS: PURPLE, AWAITING: PAL.amber, COOLDOWN: PAL.amber, FAILED: PAL.red, INACTIVE: PAL.grey,
}
const STATUS_TEXT: Record<string, string> = {
  AVAILABLE: 'Available', IN_PROGRESS: 'Swap running', AWAITING: 'Awaiting result', COOLDOWN: 'Cooldown', FAILED: 'Failed · cooldown', INACTIVE: 'Inactive',
}
const SCREEN: Record<string, string> = { AVAILABLE: 'READY', IN_PROGRESS: 'SWAPPING', AWAITING: 'AWAITING', COOLDOWN: 'COOLDOWN', FAILED: 'FAILED', INACTIVE: 'INACTIVE' }
const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`
const vKey = (n: FleetNode) => (n.status === 'IN_PROGRESS' && n.awaiting ? 'AWAITING' : n.status)
const TONE: Record<string, string> = { AVAILABLE: 'green', IN_PROGRESS: 'purple', AWAITING: 'amber', COOLDOWN: 'amber', FAILED: 'red', INACTIVE: 'grey' }

interface StObj {
  data: StationNode
  st: Station
  tag: THREE.Sprite
  sub: THREE.Sprite | null
  subText: string
  beacon: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>
  beaconHalo: THREE.Sprite
  arc: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  arcTrack: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  bayLines: THREE.Mesh
  want: THREE.Vector3
  yaw: number
  color: THREE.Color
  hover: number
  dim: number
  fade: number
  angle: number
  phase: number
}

/** The featured (selected) VIN on the right of the view. */
interface Feat {
  vin: string
  bp: number
  model: VehicleModel
  packs: Pack[]
  tag: THREE.Sprite
  sub: THREE.Sprite | null
  subText: string
  pad: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  pos: THREE.Vector3
  appear: number
  leaving: boolean
  turn: number
  color: THREE.Color
}

interface VObj {
  vin: string
  bp: number
  model: VehicleModel
  packs: Pack[]
  label: THREE.Sprite
  want: THREE.Vector3
  appear: number
  hover: number
  color: THREE.Color
}

export const create: SceneFactory = ({ canvas, serverOffsetMs, onStatus }) => {
  const renderer = makeRenderer(canvas)
  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog(PAL.bg, 14, 40)
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200)
  const rig = new Rig(camera)
  const kit = createKit()
  const mk = createModelKit()

  // balanced workshop lighting: sky/ground fill, a soft key from above-front, a cool fill and a static cyan rim
  scene.add(new THREE.HemisphereLight(0xb8c6d4, 0x0a0c0f, 0.7))
  const key = new THREE.DirectionalLight(0xffffff, 0.75); key.position.set(6, 11, 9); scene.add(key)
  const fill = new THREE.DirectionalLight(0x9fd8ff, 0.35); fill.position.set(-8, 4, 6); scene.add(fill)
  const rim = new THREE.PointLight(PAL.cyan, 6, 30, 1.6); rim.position.set(-7, 5, -6); scene.add(rim)
  const floor = industrialFloor(70)
  scene.add(floor)
  // soft studio reflections for the PBR paint, metal and glass (cheap: one prefiltered environment)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  pmrem.dispose()
  scene.environment = envTex
  scene.environmentIntensity = 0.32
  // shadows (high quality): one shadow light whose frustum follows what the camera looks at (tight during a swap).
  // Low quality (phones, low-power machines): no shadow pass — the biggest single saving on mobile GPUs.
  const lowGfx = gfxTier() === 'low'
  renderer.shadowMap.enabled = !lowGfx
  renderer.shadowMap.type = THREE.PCFShadowMap
  const sun = new THREE.DirectionalLight(0xfff4e8, 1.05)
  sun.castShadow = !lowGfx
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 40
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02; sun.shadow.radius = 4
  let shadowHalf = 0
  const shadowArea = (half: number) => {
    if (Math.abs(half - shadowHalf) < 0.05) return
    shadowHalf = half
    const c = sun.shadow.camera
    c.left = -half; c.right = half; c.top = half; c.bottom = -half; c.updateProjectionMatrix()
  }
  scene.add(sun, sun.target)

  const stations = new Map<string, StObj>()
  const vehicles = new Map<string, VObj>()
  const beaconGeo = new THREE.SphereGeometry(0.06, 16, 12)
  let data: FleetData = { stations: [], vehicles: {}, selStation: null, selVin: null }

  // featured vehicle: shared pad / ring geometry and one cyan light that follows it (always in the scene, so
  // selecting a VIN never recompiles shaders)
  const padGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  const ringGeo = new THREE.RingGeometry(0.94, 1, 96)
  const featLight = new THREE.PointLight(PAL.cyan, 0, 9, 1.6); scene.add(featLight)
  let feat: Feat | null = null
  const leaving: Feat[] = []

  // human-operated swap simulation of the featured VIN's swap, at its station (see swapSim.ts)
  const sim = createSwapSim(mk, kit.tex.glow, scene)
  sim.bay.visible = false
  let simOn = false
  let ctl: SimCtl = { paused: false, follow: true, resetNonce: 0, liveNonce: 0 }
  let lastStatus: SimStatus | null | undefined
  // manual camera orbit (mouse drag), zoom and pan, on top of every view
  let uYaw = 0, uPitch = 0, uZoom = 1
  const uPan = new THREE.Vector2()
  let view: CamView = 'auto'
  let camSeen = { nonce: -1, zoomIn: 0, zoomOut: 0 }
  const resetUser = () => { uYaw = 0; uPitch = 0; uZoom = 1; uPan.set(0, 0) }
  /** solid meshes cast and receive the (always-on) shadows; glows, rings and labels do not */
  const shade = (root: THREE.Object3D) => root.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    const mat = m.material as THREE.Material
    const solid = !mat.transparent && mat.blending !== THREE.AdditiveBlending && mat.visible
    m.castShadow = solid; m.receiveShadow = solid
  })
  // painted bay markings (shared): safety-yellow outline of the vehicle bay in front of each station + a stop line
  const paint = new THREE.MeshStandardMaterial({ color: 0xc9a43a, roughness: 0.75, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2 })
  const bayGeo = (() => {
    const strips: THREE.BufferGeometry[] = []
    const strip = (cx: number, cz: number, w: number, d: number) => strips.push(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(cx, 0, cz))
    const X0 = 0.25, X1 = 3.35, Z0 = 1.15, Z1 = 3.15, T = 0.06
    strip((X0 + X1) / 2, Z0, X1 - X0, T); strip((X0 + X1) / 2, Z1, X1 - X0, T)
    strip(X0, (Z0 + Z1) / 2, T, Z1 - Z0); strip(X1, (Z0 + Z1) / 2, T, Z1 - Z0)
    strip((-0.75 + X0) / 2, Z0, X0 + 0.75, T)  // walkway edge in front of the cabinet, joining the bay
    const n = strips.reduce((a, g) => a + g.attributes.position.count, 0)
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3); const idx: number[] = []
    let o = 0
    for (const g of strips) {
      pos.set(g.attributes.position.array as Float32Array, o * 3); nor.set(g.attributes.normal.array as Float32Array, o * 3)
      for (const i of g.index!.array) idx.push(i + o)
      o += g.attributes.position.count; g.dispose()
    }
    const out = new THREE.BufferGeometry()
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setIndex(idx)
    return out
  })()

  // ---------------- stations
  const makeStation = (d: StationNode): StObj => {
    const st = buildStation(kit, `st:${d.id}`)
    shade(st.root)
    const color = new THREE.Color(DECK_COLOR[d.status])
    const root = st.root
    const bayLines = new THREE.Mesh(bayGeo, paint); bayLines.position.y = 0.003; bayLines.receiveShadow = true; root.add(bayLines)
    const beacon = new THREE.Mesh(beaconGeo, new THREE.MeshBasicMaterial({ color: color.clone(), transparent: true, opacity: 0.95, toneMapped: false }))
    beacon.position.y = 2.2; root.add(beacon)
    const beaconHalo = new THREE.Sprite(new THREE.SpriteMaterial({ map: kit.tex.glow, color: color.clone(), transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }))
    beaconHalo.scale.setScalar(0.3); beacon.add(beaconHalo)
    const tag = label(d.id, { size: 24, mono: true, color: '#d8e0e8', scale: d.id.length > 12 ? 0.7 : 0.8 }); tag.position.y = 2.62; root.add(tag)
    const arcTrack = new THREE.Mesh(new THREE.RingGeometry(0.9, 0.96, ARC_SEG), new THREE.MeshBasicMaterial({ color: 0x1b222a, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }))
    arcTrack.rotation.x = -Math.PI / 2; arcTrack.position.y = 0.012; root.add(arcTrack)
    const arc = new THREE.Mesh(new THREE.RingGeometry(0.9, 0.96, ARC_SEG, 1, Math.PI / 2, Math.PI * 2), new THREE.MeshBasicMaterial({ color: PAL.amber, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }))
    arc.rotation.x = -Math.PI / 2; arc.position.y = 0.016; root.add(arc)
    scene.add(root)
    return { data: d, st, tag, sub: null, subText: '', beacon, beaconHalo, arc, arcTrack, bayLines, want: new THREE.Vector3(), yaw: 0, color, hover: 0, dim: 0, fade: 1, angle: 0, phase: Math.random() * Math.PI * 2 }
  }
  const disposeSprite = (s: THREE.Sprite) => { s.material.map?.dispose(); s.material.dispose() }
  const removeStation = (s: StObj) => {
    scene.remove(s.st.root)
    s.beacon.material.dispose(); s.beaconHalo.material.dispose(); disposeSprite(s.tag); if (s.sub) disposeSprite(s.sub)
    s.arc.geometry.dispose(); s.arc.material.dispose(); s.arcTrack.geometry.dispose(); s.arcTrack.material.dispose()
    s.st.root.remove(s.bayLines)  // shared geometry / material: disposed with the scene
    s.st.dispose()
  }

  // ---------------- vehicles of the selected station
  const makeVehicle = (vin: string, bp: number): VObj => {
    const model = buildVehicle(mk, bp)
    model.group.scale.setScalar(VS)
    model.hit.userData.id = `v:${vin}`
    shade(model.group)
    scene.add(model.group)
    const packs = Array.from({ length: bp }, () => { const p = buildPack(mk); p.group.scale.setScalar(PACK_S); shade(p.group); scene.add(p.group); return p })
    const lab = label(vin.slice(-6), { size: 22, mono: true, color: '#9aa6b2', scale: 0.6 }); scene.add(lab)
    return { vin, bp, model, packs, label: lab, want: new THREE.Vector3(), appear: 0, hover: 0, color: new THREE.Color(PAL.green) }
  }
  const removeVehicle = (v: VObj) => {
    scene.remove(v.model.group, v.label, ...v.packs.map((p) => p.group))
    v.model.dispose(); v.packs.forEach((p) => p.dispose()); disposeSprite(v.label)
  }

  const makeFeat = (vin: string, bp: number): Feat => {
    const model = buildVehicle(mk, bp)
    model.hit.userData.id = `f:${vin}`
    // the deck's own selection pad is replaced by the featured cyan pad
    model.group.children.forEach((c) => { const m = (c as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined; if (m && m.blending === THREE.AdditiveBlending) c.visible = false })
    shade(model.group)
    scene.add(model.group)
    const packs = Array.from({ length: bp }, () => { const p = buildPack(mk); shade(p.group); scene.add(p.group); return p })
    const tag = label(vin, { size: 24, mono: true, color: '#e8f4f8', scale: 0.8 }); scene.add(tag)
    const pad = new THREE.Mesh(padGeo, new THREE.MeshBasicMaterial({ map: kit.tex.glow, color: PAL.cyan, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }))
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: PAL.cyan, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }))
    ring.rotation.x = -Math.PI / 2
    scene.add(pad, ring)
    return { vin, bp, model, packs, tag, sub: null, subText: '', pad, ring, pos: new THREE.Vector3(), appear: 0, leaving: false, turn: -1.1, color: new THREE.Color(PAL.cyan) }
  }
  const removeFeat = (f: Feat) => {
    scene.remove(f.model.group, f.tag, f.pad, f.ring, ...f.packs.map((p) => p.group))
    if (f.sub) { scene.remove(f.sub); disposeSprite(f.sub) }
    f.model.dispose(); f.packs.forEach((p) => p.dispose()); disposeSprite(f.tag)
    f.pad.material.dispose(); f.ring.material.dispose()
  }

  // ---------------- layout & camera
  const BASE = 0.55
  let radius = 4.6
  let orbit = BASE
  let aspect = 2
  let viewH = 400
  let hovered: string | null = null
  const fwd = (yaw: number) => new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))
  const side = (yaw: number) => new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
  const narrow = () => Math.max(1, 1.7 / Math.max(0.5, aspect))

  const overview = () => {
    const n = stations.size
    const d = (radius * 1.05 + (n <= 1 ? 4.2 : 5.2)) * narrow(), h = radius * 0.45 + 3.1
    const cx = n > 1 ? Math.sin(BASE) * radius * 0.45 : 0, cz = n > 1 ? Math.cos(BASE) * radius * 0.45 : 0
    rig.wantPos.set(cx + Math.sin(orbit) * d, h, cz + Math.cos(orbit) * d)
    rig.wantTarget.set(cx, 1.0, cz)
  }
  const vehicleSlots = (s: StObj, n: number) => {
    const F = fwd(s.yaw), L = side(s.yaw)
    const perRow = Math.min(6, Math.max(1, n))
    // during a simulated swap the bay in front of the station is in use: the other VINs line up on its left
    if (simOn) return Array.from({ length: n }, (_, i) => s.want.clone().addScaledVector(L, -2.0 - (i % 3) * 1.7).addScaledVector(F, 0.9 + Math.floor(i / 3) * 1.8))
    return Array.from({ length: n }, (_, i) => {
      const row = Math.floor(i / perRow), inRow = Math.min(perRow, n - row * perRow), col = i % perRow
      return s.want.clone().addScaledVector(F, 2.5 + row * 2.0).addScaledVector(L, (col - (inRow - 1) / 2) * 2.1)
    })
  }
  /** the auto view's camera (before presets, orbit, zoom and pan): the featured vehicle is laid out against it */
  const autoPos = new THREE.Vector3(0, 4, 10), autoTarget = new THREE.Vector3()
  /** horizontal basis of a view: right, forward (towards the target) and the visible half-width there */
  const viewBasis = (pos = autoPos, target = autoTarget) => {
    const f = target.clone().sub(pos); f.y = 0
    const D = pos.distanceTo(target)
    f.normalize()
    const R = new THREE.Vector3(-f.z, 0, f.x)
    const halfW = D * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * aspect
    return { R, f, D, halfW }
  }
  /** station-local point (x along the station's side, z out of its front) → world */
  const stLocal = (s: StObj, x: number, y: number, z: number) => s.want.clone().addScaledVector(side(s.yaw), x).addScaledVector(fwd(s.yaw), z).setY(y)
  /** swap view: station + vehicle bay; in follow mode closer, tracking the operator and what they work on */
  const simView = () => {
    const s = stations.get(data.sim!.station)
    if (!s) return
    const nw = narrow()
    if (ctl.follow) {
      const f = sim.focusPoint()
      const c = new THREE.Vector3(0.9, 0.95, 1.3).lerp(f, 0.6)
      rig.wantTarget.copy(stLocal(s, c.x, c.y, c.z))
      // front-right three-quarter view, so the operator never hides the hands-on work
      // farther for longer vehicles; lower for the auto so the view goes in under its canopy
      const big = sim.vehicleLength() > 2 ? 1 : sim.vehicleLength() > 1.7 ? 0.4 : 0
      rig.wantPos.copy(stLocal(s, c.x + 2.3 + big * 0.9, c.y + 1.6 - big * 0.45, c.z + (3.9 + big * 1.9) * nw))
    } else {
      rig.wantTarget.copy(stLocal(s, 1.0, 0.95, 1.3))
      rig.wantPos.copy(stLocal(s, 2.4, 3.3, 1.3 + 6.2 * nw))
    }
  }
  /** user's drag orbit around the current target */
  const applyOrbit = () => {
    if (!uYaw && !uPitch) return
    const off = rig.wantPos.clone().sub(rig.wantTarget)
    const sph = new THREE.Spherical().setFromVector3(off)
    sph.theta += uYaw
    sph.phi = THREE.MathUtils.clamp(sph.phi + uPitch, 0.02, 1.45)
    rig.wantPos.copy(rig.wantTarget).add(new THREE.Vector3().setFromSpherical(sph))
  }
  /** user's zoom (distance factor) and pan (screen-plane offset in metres: right, up) */
  const applyZoomPan = () => {
    if (uZoom !== 1) {
      // offset first: copy() would otherwise overwrite the position before the offset is read
      const off = rig.wantPos.clone().sub(rig.wantTarget).multiplyScalar(uZoom)
      rig.wantPos.copy(rig.wantTarget).add(off)
    }
    if (uPan.lengthSq()) {
      const fw = rig.wantTarget.clone().sub(rig.wantPos).normalize()
      const R = new THREE.Vector3().crossVectors(fw, camera.up).normalize()
      const U = new THREE.Vector3().crossVectors(R, fw).normalize()
      const off = R.multiplyScalar(uPan.x).addScaledVector(U, uPan.y)
      rig.wantPos.add(off); rig.wantTarget.add(off)
    }
  }
  /**
   * Zoom by `f` about a point on screen (normalised -1..1) so that point stays put under the cursor; without a point,
   * about the subject (selected vehicle, swap bay, station or deck) so it never zooms into empty floor.
   */
  const zoomAt = (f: number, x?: number, y?: number) => {
    // never closer than 1.8 m to the point looked at (the camera would pass into the vehicle or the station)
    const D = rig.wantPos.distanceTo(rig.wantTarget)
    const minZ = Math.max(0.25, 1.8 / Math.max(0.01, D / uZoom))
    const nz = THREE.MathUtils.clamp(uZoom * f, Math.min(minZ, uZoom), 3)
    const k = nz / uZoom
    if (Math.abs(k - 1) < 1e-4) return
    let px = x, py = y
    if (px === undefined || py === undefined) {
      // where the subject's centre is in the wanted view
      const probe = camera.clone(); probe.position.copy(rig.wantPos); probe.lookAt(rig.wantTarget); probe.updateMatrixWorld()
      const p = subject().c.clone().project(probe); px = p.x; py = p.y
    }
    px = THREE.MathUtils.clamp(px, -1, 1); py = THREE.MathUtils.clamp(py, -1, 1)
    const tv = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), th = tv * aspect
    uPan.x = THREE.MathUtils.clamp(uPan.x + px * th * D * (1 - k), -25, 25)
    uPan.y = THREE.MathUtils.clamp(uPan.y + py * tv * D * (1 - k), -25, 25)
    uZoom = nz
    cameraFor()
  }
  /** featured vehicle's place on the right of the auto view, its scale and its nose direction */
  const featAnchor = () => {
    const { R, f: Fv, halfW } = viewBasis()
    const pos = autoTarget.clone().addScaledVector(R, halfW * 0.56).addScaledVector(Fv, -0.4).setY(0)
    const fs = THREE.MathUtils.clamp(halfW * 0.17, 0.75, 1.7)
    // three-quarter view: nose towards the fleet (left) and slightly towards the camera
    const nose = R.clone().multiplyScalar(-Math.cos(0.55)).addScaledVector(Fv, -Math.sin(0.55))
    return { pos, fs, nose, R, Fv, halfW }
  }
  /** what a preset view frames: centre, bounding radius, and the subject's front direction (vehicle nose / station front) */
  const subject = () => {
    const sd = data.sim
    const ss = simOn && sd ? stations.get(sd.station) : null
    if (ss) return { c: stLocal(ss, 1.3, 0.75, 1.6), r: sim.vehicleLength() > 2 ? 2.9 : 2.5, nose: side(ss.yaw) }
    if (feat && !feat.leaving) { const a = featAnchor(); return { c: a.pos.clone().setY(0.55 * a.fs), r: feat.model.length * a.fs * 0.6 + 0.3, nose: a.nose } }
    const s = data.selStation ? stations.get(data.selStation) : null
    if (s) return { c: s.want.clone().setY(1.0), r: 1.7, nose: fwd(s.yaw) }
    const n = stations.size
    const c = n > 1 ? new THREE.Vector3(Math.sin(BASE) * radius * 0.45, 0.9, Math.cos(BASE) * radius * 0.45) : new THREE.Vector3(0, 0.9, 0)
    return { c, r: (n > 1 ? radius : 0) + 2.2, nose: fwd(BASE) }
  }
  /** Front / Rear / Left / Right / Top / Isometric, auto-fitted so the whole subject is in view */
  const presetView = () => {
    const { c, r, nose } = subject()
    const N = nose.clone().setY(0).normalize(), Rt = new THREE.Vector3(-N.z, 0, N.x), up = new THREE.Vector3(0, 1, 0)
    const dir = view === 'front' ? N.clone().addScaledVector(up, 0.22)
      : view === 'rear' ? N.clone().negate().addScaledVector(up, 0.22)
      : view === 'left' ? Rt.clone().negate().addScaledVector(up, 0.22)
      : view === 'right' ? Rt.clone().addScaledVector(up, 0.22)
      : view === 'top' ? up.clone().addScaledVector(N, -0.01)
      : N.clone().multiplyScalar(0.75).addScaledVector(Rt, 0.75).addScaledVector(up, 0.85)
    dir.normalize()
    const vh = THREE.MathUtils.degToRad(camera.fov / 2), hh = Math.atan(Math.tan(vh) * aspect)
    rig.wantTarget.copy(c)
    rig.wantPos.copy(c).addScaledVector(dir, (r / Math.sin(Math.min(vh, hh))) * 1.05)
  }
  const cameraFor = () => {
    if (simOn) simView()
    else { cameraBase(); autoPos.copy(rig.wantPos); autoTarget.copy(rig.wantTarget) }
    if (view !== 'auto') presetView()
    applyOrbit()
    applyZoomPan()
  }
  const cameraBase = () => {
    baseView()
    if (!data.selVin) return
    // a VIN is featured: pull back a little and slide the view right, so the fleet keeps the left and centre
    rig.wantPos.add(rig.wantPos.clone().sub(rig.wantTarget).multiplyScalar(vehicles.size > 3 ? 0.24 : 0.14))
    const { R, halfW } = viewBasis(rig.wantPos, rig.wantTarget)
    const shift = R.multiplyScalar(halfW * 0.3)
    rig.wantPos.add(shift); rig.wantTarget.add(shift)
  }
  const baseView = () => {
    const s = data.selStation ? stations.get(data.selStation) : null
    if (!s) { overview(); return }
    const F = fwd(s.yaw), L = side(s.yaw)
    const n = vehicles.size
    const rows = Math.ceil(n / 6), cols = Math.min(6, Math.max(1, n))
    const depth = n ? 2.5 + (rows - 1) * 2.0 : 0
    const center = s.want.clone().addScaledVector(F, depth * 0.5)
    const dist = (Math.max(cols * 2.1 * 0.72, depth + 2.2) + 2.6) * narrow()
    rig.wantTarget.copy(center).setY(0.85)
    rig.wantPos.copy(center).addScaledVector(F, dist).addScaledVector(L, 0.8).setY(dist * 0.33 + 1.2)
  }

  const relayout = () => {
    const list = [...stations.values()].sort((a, b) => a.data.id.localeCompare(b.data.id))
    const span = Math.min(Math.PI * 1.15, Math.max(0, list.length - 1) * 0.62)
    radius = Math.max(4.6, span ? ((list.length - 1) * 2.4) / span : 4.6)
    list.forEach((s, i) => {
      const a = BASE + (list.length > 1 ? span * (i / (list.length - 1) - 0.5) : 0)
      if (list.length === 1) s.want.set(0, 0, 0); else s.want.set(Math.sin(a) * radius, 0, Math.cos(a) * radius)
      s.yaw = BASE + (a - BASE) * 0.4
      s.st.root.rotation.y = s.yaw
      if (s.st.root.position.lengthSq() === 0 && list.length > 1) s.st.root.position.copy(s.want).multiplyScalar(0.6)
    })
  }

  let first = true
  let lastSel = ''
  let lastSubj = ''
  const update = (raw: unknown) => {
    data = raw as FleetData
    const seen = new Set<string>()
    for (const d of data.stations ?? []) {
      seen.add(d.id)
      const s = stations.get(d.id)
      if (s) s.data = d; else stations.set(d.id, makeStation(d))
    }
    for (const [id, s] of stations) if (!seen.has(id)) { removeStation(s); stations.delete(id) }
    relayout()
    // swap simulation: the featured VIN's swap, shown at its own station while that station is selected
    const sd = data.sim ?? null
    const wasOn = simOn
    simOn = !!sd && sd.vin === data.selVin && sd.station === data.selStation && stations.has(sd.station)
    const c = data.simCtl ?? ctl
    const jump = c.liveNonce !== ctl.liveNonce
    if (c.resetNonce !== ctl.resetNonce) resetUser()
    // camera toolbar: a view (or Fit / Reset) re-fits from scratch; zoom buttons are counters
    let camTool = false, zoomSteps = 0
    const cam = data.cam
    if (cam) {
      if (camSeen.nonce === -1) view = cam.view
      else {
        if (cam.nonce !== camSeen.nonce) { view = cam.view; resetUser(); camTool = true }
        const steps = (cam.zoomOut - camSeen.zoomOut) - (cam.zoomIn - camSeen.zoomIn)
        if (steps) zoomSteps = steps
      }
      camSeen = { nonce: cam.nonce, zoomIn: cam.zoomIn, zoomOut: cam.zoomOut }
    }
    const camChange = c.follow !== ctl.follow || c.resetNonce !== ctl.resetNonce || camTool
    ctl = { ...c }
    sim.set(simOn ? sd : null, jump)
    sim.bay.visible = simOn
    // vehicles: only the VINs mapped to the selected station (the one being swapped stands in the bay instead)
    const sel = data.selStation ? stations.get(data.selStation) : null
    const want = new Map((sel?.data.vins ?? []).filter((v) => !(simOn && v.vin === sd!.vin)).map((v) => [v.vin, v.bp]))
    for (const [vin, v] of vehicles) if (!want.has(vin) || want.get(vin) !== v.bp) { removeVehicle(v); vehicles.delete(vin) }
    for (const [vin, bp] of want) if (!vehicles.has(vin)) vehicles.set(vin, makeVehicle(vin, bp))
    if (sel) {
      const row = sel.data.vins.filter((m) => vehicles.has(m.vin))
      const slots = vehicleSlots(sel, row.length)
      row.forEach((m, i) => {
        const v = vehicles.get(m.vin)!
        v.want.copy(slots[i])
        v.model.group.rotation.y = sel.yaw
        if (v.appear === 0) v.model.group.position.copy(sel.want)
      })
    }
    // featured VIN: replace smoothly when the selection (or its BP) changes; during its swap it stands in the bay instead
    const fv = data.selVin && !simOn ? data.vehicles[data.selVin] : null
    const fbp = fv ? (sel?.data.vins.find((m) => m.vin === fv.vin)?.bp ?? fv.bp) : 0
    if (feat && (!fv || feat.vin !== fv.vin || feat.bp !== fbp)) { feat.leaving = true; leaving.push(feat); feat = null }
    if (fv && !feat) feat = makeFeat(fv.vin, fbp)
    const selKey = `${data.selStation}|${data.selVin}|${vehicles.size}|${stations.size}|${simOn}`
    // a new station / VIN is a new subject: frame it fresh (zoom, pan and orbit belong to the previous one)
    const subjKey = `${data.selStation}|${data.selVin}`
    if (subjKey !== lastSubj) { if (lastSubj !== '') resetUser(); lastSubj = subjKey }
    if (selKey !== lastSel || camChange || wasOn !== simOn) { lastSel = selKey; cameraFor() }
    if (zoomSteps) zoomAt(Math.pow(1.18, zoomSteps))
    if (first) { rig.jump(); first = false }
  }

  // ---------------- per frame
  let time = 0
  const tmp = new THREE.Color()
  const frame = (dt: number, animate: boolean) => {
    if (animate) time += dt
    let moving = false
    const now = Date.now() + serverOffsetMs()
    const k = damp(5, dt || 0.016)
    const sel = data.selStation

    for (const s of stations.values()) {
      const d = s.data, st = s.st
      const before = st.root.position.distanceToSquared(s.want)
      st.root.position.lerp(s.want, k)
      if (before > 1e-5) moving = true
      tmp.setHex(DECK_COLOR[d.status])
      if (Math.abs(s.color.r - tmp.r) + Math.abs(s.color.g - tmp.g) + Math.abs(s.color.b - tmp.b) > 0.004) moving = true
      s.color.lerp(tmp, k)
      const id = `st:${d.id}`
      const isSel = sel === d.id
      s.hover += ((hovered === id || isSel ? 1 : 0) - s.hover) * k

      // dimmed when offline (or every vehicle inactive); others fade back while one station is explored
      const wantDim = !d.online || d.status === 'INACTIVE' ? 1 : 0
      // while one station is explored the others step away entirely (clean view, nothing in the way)
      const wantFade = (d.status === 'INACTIVE' ? 0.35 : 1) * (sel && !isSel ? 0 : 1)
      if (Math.abs(s.dim - wantDim) > 0.003 || Math.abs(s.fade - wantFade) > 0.003) moving = true
      s.dim += (wantDim - s.dim) * k
      s.fade += (wantFade - s.fade) * k
      const lum = 1 - s.dim * 0.5
      for (const m of st.shaded) {
        m.mat.color.copy(m.base).multiplyScalar(lum)
        const tr = s.fade < 0.98
        if (m.mat.transparent !== tr) { m.mat.transparent = tr; m.mat.needsUpdate = true }
        m.mat.opacity = s.fade
      }
      st.screenMat.opacity = s.fade * (1 - s.dim * 0.45)
      st.root.visible = s.fade > 0.02
      s.tag.material.opacity = s.fade
      if (s.sub) s.sub.material.opacity = s.fade

      // the cabinet stands still, facing its bay (a real station does not turn or float)
      st.body.rotation.y = 0
      st.body.position.y = 0.05
      s.bayLines.visible = isSel && s.fade > 0.02  // only the explored station's bay (overview stations stand close together)

      // status-coloured platform edge (steady, restrained)
      st.segMat.color.copy(s.color)
      st.segMat.opacity = (0.35 + s.hover * 0.3) * s.fade * (1 - s.dim * 0.5)
      st.glowMat.opacity = (0.06 + s.hover * 0.08) * s.fade * (1 - s.dim * 0.6)

      // beacon (online only)
      const beaconOn = d.online && d.status !== 'INACTIVE'
      s.beacon.visible = beaconOn
      if (beaconOn) {
        s.beacon.material.color.copy(s.color); s.beaconHalo.material.color.copy(s.color)
        const fast = d.status === 'AWAITING'
        const p = animate ? 0.5 + 0.5 * Math.sin(time * (fast ? 5.5 : 2.2) + s.phase) : 0.5
        s.beacon.scale.setScalar(1 + (fast ? 0.45 : 0.18) * p)
        s.beaconHalo.material.opacity = (fast ? 0.2 + 0.35 * p : 0.2 + 0.12 * p) * s.fade
      }

      // cooldown countdown ring
      const rem = d.cooldownUntil ? Math.max(0, (d.cooldownUntil - now) / 1000) : 0
      const frac = Math.min(1, rem / COOLDOWN_S)
      s.arc.visible = frac > 0 && !d.running
      s.arcTrack.visible = s.arc.visible
      if (s.arc.visible) {
        s.arc.geometry.setDrawRange(0, Math.max(0, Math.round(frac * ARC_SEG)) * 6)
        s.arc.material.color.setHex(d.status === 'FAILED' ? PAL.red : PAL.amber)
      }

      // live display + VIN count label
      const detail = d.running ? `${d.running} SWAP${d.running > 1 ? 'S' : ''} LIVE` : rem > 0 ? `NEXT ${fmtMMSS(rem)}` : `${d.vins.length} VIN${d.vins.length === 1 ? '' : 'S'} MAPPED`
      const idShort = d.id.length > 18 ? `${d.id.slice(0, 17)}…` : d.id
      const sc = simOn && data.sim?.station === d.id ? sim.screen() : null
      st.setScreen(sc
        ? { title: 'SWAPX', status: sc.status, detail: sc.detail, foot: `${idShort} · ${d.online ? 'ON' : 'OFF'}`, color: sc.color }
        : { title: 'SWAPX', status: SCREEN[d.status], detail, foot: `${idShort} · ${d.online ? 'ON' : 'OFF'}`, color: hex(DECK_COLOR[d.status]) })
      const subText = !d.swaps ? 'No swaps yet' : `${d.vins.length} VIN${d.vins.length === 1 ? '' : 's'}${d.online ? '' : ' · offline'}`
      if (subText !== s.subText) {
        if (s.sub) { s.st.root.remove(s.sub); disposeSprite(s.sub) }
        s.sub = label(subText, { size: 19, mono: true, color: '#8ea3b0', scale: 0.7 }); s.sub.position.y = 2.42; s.st.root.add(s.sub)
        s.subText = subText
      }
    }

    // vehicles of the selected station
    const selSt = sel ? stations.get(sel) : null
    for (const v of vehicles.values()) {
      const n = data.vehicles[v.vin]
      if (!n || !selSt) continue
      const sk = vKey(n)
      if (v.appear < 1) { v.appear = Math.min(1, v.appear + (animate ? dt * 2.2 : 1)); moving = true }
      const before = v.model.group.position.distanceToSquared(v.want)
      v.model.group.position.lerp(v.want, k)
      if (before > 1e-5) moving = true
      const id = `v:${v.vin}`
      v.hover += ((hovered === id || data.selVin === v.vin ? 1 : 0) - v.hover) * k
      v.model.group.scale.setScalar(VS * (0.6 + 0.4 * v.appear) * (1 + v.hover * 0.05))
      tmp.setHex(DECK_COLOR[sk]); v.color.lerp(tmp, k)
      v.model.setColor(v.color, v.hover)
      v.label.position.copy(v.model.group.position).setY(v.bp === 3 ? 1.75 : 1.2)
      v.label.material.opacity = data.selVin && data.selVin !== v.vin ? 0.3 : 1

      // battery packs: beside the vehicle; at the station while placed in station (swap here), glowing once back
      const F = fwd(selSt.yaw), L = side(selSt.yaw)
      const runningHere = n.status === 'IN_PROGRESS' && n.station === sel
      v.packs.forEach((p, j) => {
        const inStation = runningHere && j < n.bpIn && j >= n.bpOut
        const returned = runningHere && j < n.bpOut
        const target = inStation
          ? selSt.want.clone().addScaledVector(F, 0.62).addScaledVector(L, (j - (v.packs.length - 1) / 2) * 0.3).setY(0.055)
          : v.model.group.position.clone().addScaledVector(F, (v.model.width * VS) / 2 + 0.32).addScaledVector(L, (j - (v.packs.length - 1) / 2) * 0.3).setY(0)
        if (p.group.position.distanceToSquared(target) > 1e-5) moving = true
        p.group.position.lerp(target, k)
        p.group.rotation.y = selSt.yaw
        p.group.scale.setScalar(PACK_S * (0.6 + 0.4 * v.appear))
        p.set(returned ? 1.0 : inStation ? 0.45 : 0, 1)
      })
    }

    // ---- featured VIN on the right of the (auto) view
    const { pos: anchor, fs, nose, R, Fv, halfW } = featAnchor()
    const faceYaw = Math.atan2(-nose.z, nose.x)
    const across = R.clone().multiplyScalar(-1)
    const stepFeat = (fo: Feat) => {
      const n = data.vehicles[fo.vin]
      const goal = fo.leaving ? 0 : 1
      const was = fo.appear
      fo.appear += (goal - fo.appear) * (animate ? damp(fo.leaving ? 5 : 3.2, dt || 0.016) : 1)
      if (Math.abs(fo.appear - goal) < 0.002) fo.appear = goal
      if (fo.appear !== was) moving = true
      const e = fo.appear
      // slide in from beyond the right edge; slide out the same way
      fo.pos.copy(anchor).addScaledVector(R, (1 - e) * halfW * 0.7)
      // arrive with one smooth turn into the three-quarter view, then hold (gentle sway only)
      if (!fo.leaving) {
        const before = fo.turn
        fo.turn += (0 - fo.turn) * (animate ? damp(1.6, dt || 0.016) : 1)
        if (Math.abs(fo.turn) < 0.001) fo.turn = 0
        if (fo.turn !== before) moving = true
      }
      const sway = 0
      const g = fo.model.group
      g.position.copy(fo.pos)
      g.rotation.y = faceYaw + fo.turn + sway
      g.scale.setScalar(fs * (0.75 + 0.25 * e))
      const vis = e > 0.01
      g.visible = vis
      // cyan highlight: soft pad + thin ring; the accent strip shows the live status colour
      const r = fo.model.length * fs * 0.62
      fo.pad.position.copy(fo.pos).setY(0.006); fo.pad.scale.set(r * 2.6, 1, r * 2.6); fo.pad.material.opacity = 0.14 * e
      fo.ring.position.copy(fo.pos).setY(0.01); fo.ring.scale.setScalar(r * 1.05); fo.ring.material.opacity = 0.45 * e
      if (n) { tmp.setHex(DECK_COLOR[vKey(n)]); fo.color.lerp(tmp, k) }
      fo.model.setColor(fo.color, 1)
      // full VIN above, live status just below it
      const top = (fo.bp === 3 ? 2.05 : 1.45) * fs
      fo.tag.position.copy(fo.pos).setY(top + 0.25); fo.tag.material.opacity = e
      const sk = n ? vKey(n) : 'INACTIVE'
      let subText = ''
      if (n) {
        subText = STATUS_TEXT[sk]
        if (n.status === 'IN_PROGRESS' && !n.awaiting) subText += ` · step ${n.stepsDone}/${n.stepsTotal}`
        if (n.station) subText += ` · ${n.station}`
      }
      if (subText !== fo.subText) {
        if (fo.sub) { scene.remove(fo.sub); disposeSprite(fo.sub) }
        fo.sub = subText ? label(subText, { size: 18, mono: true, color: hex(DECK_COLOR[sk]), scale: 0.85 }) : null
        if (fo.sub) scene.add(fo.sub)
        fo.subText = subText
      }
      if (fo.sub) { fo.sub.position.copy(fo.pos).setY(top - 0.02); fo.sub.material.opacity = e }
      // its battery packs beside it, following the real steps: placed in station → lifted away; back → glowing
      const run = !!n && n.status === 'IN_PROGRESS'
      fo.packs.forEach((p, j) => {
        const inSt = run && j < n.bpIn && j >= n.bpOut
        const back = run && j < n.bpOut
        const home = fo.pos.clone().addScaledVector(Fv, -(fo.model.width * fs) / 2 - 0.3 * fs).addScaledVector(across, (j - (fo.packs.length - 1) / 2) * 0.34 * fs)
        if (p.group.position.distanceToSquared(home) > 1e-5) moving = true
        p.group.position.lerp(home, e < 1 ? 1 : k)
        p.group.rotation.y = faceYaw
        p.group.scale.setScalar(PACK_S * fs * 0.8 * (0.75 + 0.25 * e))
        p.group.visible = vis
        const pulse = animate ? 0.5 + 0.5 * Math.sin(time * 3 + j) : 0.5
        p.set(back ? 0.6 + 0.4 * pulse : inSt ? 0.45 : 0, (inSt ? 0.45 : 1) * Math.min(1, e * 1.4))
      })
    }
    if (feat) {
      stepFeat(feat)
      featLight.position.copy(feat.pos).add(new THREE.Vector3(0, 2.2 * fs, 0)).addScaledVector(Fv, -1.2)
      featLight.intensity = 5 * feat.appear
    } else featLight.intensity = 0
    for (let i = leaving.length - 1; i >= 0; i--) {
      stepFeat(leaving[i])
      if (leaving[i].appear <= 0) { removeFeat(leaving[i]); leaving.splice(i, 1) }
    }

    // ---- human-operated swap at the selected station
    if (simOn) {
      const s = stations.get(data.sim!.station)
      if (s) {
        sim.bay.position.copy(s.st.root.position)
        sim.bay.rotation.y = s.yaw
        if (sim.tick(dt, animate, ctl.paused)) moving = true
        if (ctl.follow) cameraFor()
      }
    }
    // shadow light: tight over the swap bay, otherwise covering what the camera looks at
    const bayS = simOn ? stations.get(data.sim!.station) : null
    if (bayS) { sun.target.position.copy(stLocal(bayS, 0.9, 0, 1.3)); shadowArea(4.5) }
    else { sun.target.position.copy(rig.wantTarget).setY(0); shadowArea(THREE.MathUtils.clamp(rig.wantPos.distanceTo(rig.wantTarget) * 0.6, 4.5, 13)) }
    sun.position.copy(sun.target.position).add(new THREE.Vector3(2.5, 7, 4))
    const st = simOn ? sim.status() : null
    if (st !== lastStatus) { lastStatus = st; onStatus?.(st) }

    if (rig.step(dt || 0.016)) moving = true
    // fog travels with the camera: zooming out never fades the deck into black
    const camD = rig.pos.distanceTo(rig.target)
    const fog = scene.fog as THREE.Fog
    fog.near = camD + 6; fog.far = camD + 30
    renderer.render(scene, camera)
    return moving
  }

  const ray = new THREE.Raycaster()
  const pick = (x: number, y: number): PickInfo | null => {
    ray.setFromCamera(new THREE.Vector2(x, y), camera)
    const targets: THREE.Object3D[] = [...(feat ? [feat.model.hit] : []), ...[...vehicles.values()].map((v) => v.model.hit), ...[...stations.values()].filter((s) => s.st.root.visible).map((s) => s.st.hit)]
    const hit = ray.intersectObjects(targets, false)[0]
    const id = (hit?.object.userData.id as string | undefined) ?? null
    hovered = id
    if (!id) return null
    const now = Date.now() + serverOffsetMs()
    if (id.startsWith('st:')) {
      const d = stations.get(id.slice(3))!.data
      const rem = d.cooldownUntil ? (d.cooldownUntil - now) / 1000 : 0
      const lines = [STATUS_TEXT[d.status], `${!d.swaps ? 'No swaps yet' : d.online ? 'Online' : 'Offline'} · ${d.vins.length} VIN${d.vins.length === 1 ? '' : 's'} mapped · ${d.swaps} swaps`]
      if (d.running) lines.push(`${d.running} swap${d.running > 1 ? 's' : ''} running here`)
      if (rem > 0 && !d.running) lines.push(`Cooldown ${fmtMMSS(rem)}`)
      lines.push('Click to explore its VINs')
      return { id, title: `Station ${d.id}`, lines, tone: TONE[d.status] }
    }
    const vin = id.slice(2)
    const n = data.vehicles[vin]
    const m = stations.get(data.selStation ?? '')?.data.vins.find((x) => x.vin === vin)
    if (!n) return null
    const sk = vKey(n)
    const rem = n.cooldownUntil ? (n.cooldownUntil - now) / 1000 : 0
    const lines = [STATUS_TEXT[sk]]
    if (n.status === 'IN_PROGRESS' && !n.awaiting) lines.push(`Step ${n.stepsDone} of ${n.stepsTotal} · packs in ${n.bpIn} · back ${n.bpOut}`)
    if (rem > 0) lines.push(`Next swap in ${fmtMMSS(rem)}`)
    if (m) lines.push(`${m.swaps} swaps here · ${m.failures} failed`)
    lines.push(id.startsWith('f:') ? 'Click to open its card' : 'Click to feature this vehicle')
    return { id, title: n.label ? `${vin} · ${n.label}` : vin, lines, tone: TONE[sk] }
  }

  return {
    update,
    resize: (w, h) => { renderer.setSize(w, h, false); viewH = Math.max(1, h); aspect = w / viewH; camera.aspect = aspect; camera.updateProjectionMatrix(); cameraFor() },
    frame,
    pick,
    focus: () => cameraFor(),
    lean: (x, y) => rig.lean.set(x, y),
    drag: (dx, dy) => {
      uYaw -= dx * 0.006
      uPitch = THREE.MathUtils.clamp(uPitch - dy * 0.004, -1.4, 0.8)
      cameraFor()
    },
    pan: (dx, dy) => {
      // one pixel = the visible height at the target / viewport height (so the scene follows the pointer)
      const k = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * rig.wantPos.distanceTo(rig.wantTarget)) / viewH
      uPan.x = THREE.MathUtils.clamp(uPan.x - dx * k, -25, 25)
      uPan.y = THREE.MathUtils.clamp(uPan.y + dy * k, -25, 25)
      cameraFor()
    },
    zoom: (f, x, y) => zoomAt(f, x, y),
    dispose: () => {
      sim.dispose()
      envTex.dispose()
      floor.material.roughnessMap?.dispose()
      bayGeo.dispose(); paint.dispose()
      for (const s of stations.values()) removeStation(s)
      for (const v of vehicles.values()) removeVehicle(v)
      if (feat) removeFeat(feat)
      leaving.forEach(removeFeat); leaving.length = 0
      stations.clear(); vehicles.clear()
      padGeo.dispose(); ringGeo.dispose()
      beaconGeo.dispose(); kit.dispose(); mk.dispose()
      disposeScene(scene, renderer)
    },
  }
}
