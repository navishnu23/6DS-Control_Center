/**
 * Human-operated swap simulation — an event-driven state machine over the REAL swap steps of one swap.
 *
 * Backend events (services/steps.py — the server enforces this order and rejects duplicates):
 *   VEHICLE_KEY_OFF › KEY_FOB_INSERTED › TOTP_BLE_RECEIVED › BP1..n_IN_STATION › BP1..n_FROM_STATION › SWAP_COMPLETED
 *   (SWAP_FAILED may close the swap at any point; legacy swaps have no key-off step.)
 *
 * Each recorded step plays one animated segment of the operator; nothing plays before its step is recorded:
 *   key off      → walk to the vehicle, turn the key (vehicle "running" light goes out)
 *   key fob      → walk to the station, tap the fob on the reader (reader lights, wireless rings)
 *   TOTP         → look at the display while it shows "TOTP BLE command received" (never "verified": the backend
 *                  records only that the command was received)
 *   BPn in       → walk to the vehicle, take the n-th old pack out, carry it to the return door, insert it
 *   BPn from     → collect the n-th charged pack from the issue door, carry it back, install it in slot n
 *   completed    → step back, thumbs-up — only once the backend has recorded SUCCESS
 *   failed       → stop where the record stopped, failure pose, red — later steps are never shown
 *   awaiting     → swap ended but no result yet: the operator waits; no success is shown
 * There is no separate "battery removed" / "installed" event in the backend, so removal + carry + insertion all
 * belong to "BPn placed in station", and collection + carry + installation to "BPn received from station".
 *
 * Joining mid-swap (page load, refresh, reconnection, another VIN) jumps straight to the state the record shows —
 * nothing is replayed or invented. Events that arrive faster than they can be shown play back-to-back, faster.
 */
import * as THREE from 'three'
import { buildOperator, newPose, type OperatorLike, type Pose } from './operator'
import { loadOperatorGlb } from './operatorGlb'
import { buildPack, buildVehicle, type ModelKit } from './models'
import { label } from './kit'
import { W, FRONT_Z } from './swapx'

import type { SimInput, SimStatus, SimStep } from './types'
export type { SimInput, SimStatus }
type V3 = THREE.Vector3
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const ease = (u: number) => (u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2)
const clamp01 = (u: number) => Math.min(1, Math.max(0, u))
const lerp = THREE.MathUtils.lerp
const angLerp = (a: number, b: number, t: number) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return a + d * t }

const PS = 1.15               // pack scale in the bay
const PH = 0.32 * PS          // pack height
const GRIP = 0.03 * PS         // carry-handle bar above the pack top
const UX = W / 2 + 0.015      // centre of each cabinet unit along x
// station-local landmarks (station at the origin, front towards +z)
const READER = v(-UX, 1.6, FRONT_Z + 0.03)
const DISPLAY = v(-UX, 1.79, FRONT_Z)
const RET = v(-UX, 1.02, FRONT_Z + 0.02)      // return door (left unit)
const ISSUE = v(UX, 1.02, FRONT_Z + 0.02)     // issue door (right unit)
const AT_READER = v(-UX, 0, FRONT_Z + 0.55)
const AT_RET = v(-UX + 0.02, 0, FRONT_Z + 0.52)
const AT_ISSUE = v(UX - 0.02, 0, FRONT_Z + 0.52)
const FACE_ST = Math.PI  // facing the station (−z)
const DONE_YAW = 0.45     // completion: turned towards the viewer for the thumbs-up

/** vehicle bay (station-local): the vehicle is parked to the front-right, nose along +x */
const BAY = v(1.75, 0, 2.15)
const VEH = {
  1: { key: v(0.55, 1.08, 0.2), body: 0.2, slots: [v(0.07, 0.33, 0)] },
  2: { key: v(0.5, 1.16, 0.22), body: 0.3, slots: [v(-0.02, 0.37, 0.24), v(0.2, 0.37, 0.24)] },
  3: { key: v(0.58, 1.1, 0.46), body: 0.64, slots: [v(-0.7, 0.895, 0.3), v(-0.5, 0.895, 0.3), v(-0.3, 0.895, 0.3)] },
} as const

interface Move { d: number; s?: () => void; t: (u: number) => void }
interface SimPack { pack: ReturnType<typeof buildPack>; mode: 'veh' | 'hand' | 'gone' | 'free'; pos: V3; glow: number; slot: number }
interface Seg { key: string; label: string; doing: string; moves: () => Move[]; end: () => void }

export function createSwapSim(mk: ModelKit, glowTex: THREE.Texture, parent: THREE.Object3D) {
  const bay = new THREE.Group(); parent.add(bay)
  let op: OperatorLike = buildOperator(); bay.add(op.root)
  let disposed = false
  // a licensed rigged operator (models/operator.glb) replaces the built-in figure when it has been supplied
  loadOperatorGlb().then((g) => {
    if (!g) return
    if (disposed) { g.dispose(); return }
    bay.remove(op.root); op.dispose(); op = g; bay.add(op.root)
  }).catch(() => { /* keep the built-in figure */ })
  const P: Pose = newPose()
  let gL: (() => V3) | null = null, gR: (() => V3) | null = null
  let lookAt: (() => V3) | null = null

  // ---- effects (station-local)
  const fxMat = (color: number) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false })
  const readerGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x3fd0e8, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }))
  readerGlow.position.copy(READER).add(v(0, 0, 0.02)); readerGlow.scale.setScalar(0.26); bay.add(readerGlow)
  const ringGeo = new THREE.RingGeometry(0.055, 0.07, 40)
  const rings = [0, 1, 2].map(() => { const m = new THREE.Mesh(ringGeo, fxMat(0x3fd0e8)); m.position.copy(READER).add(v(0, 0, 0.04)); bay.add(m); return m })
  const totpGeo = new THREE.RingGeometry(0.115, 0.13, 64, 1, Math.PI / 2, Math.PI * 2)
  const totp = new THREE.Mesh(totpGeo, fxMat(0x3fd0e8)); totp.position.copy(DISPLAY).add(v(0, 0, 0.02)); bay.add(totp)
  const doorGeo = new THREE.PlaneGeometry(W - 0.08, 0.62)
  const doorL = new THREE.Mesh(doorGeo, fxMat(0x3fd0e8)); doorL.position.copy(RET).add(v(0, 0, 0.03)); bay.add(doorL)
  const doorR = new THREE.Mesh(doorGeo, fxMat(0x3fd0e8)); doorR.position.copy(ISSUE).add(v(0, 0, 0.03)); bay.add(doorR)
  const groundGeo = new THREE.RingGeometry(0.36, 0.42, 64).rotateX(-Math.PI / 2)
  const ground = new THREE.Mesh(groundGeo, fxMat(0x3ddc97)); ground.position.y = 0.012; bay.add(ground)
  const bayGeo = new THREE.RingGeometry(0.97, 1, 96).rotateX(-Math.PI / 2)
  const bayRing = new THREE.Mesh(bayGeo, fxMat(0x3fd0e8)); bayRing.position.copy(BAY).setY(0.01); bay.add(bayRing)
  const fx = { reader: 0, tap: -1, totp: 0, totpOn: false, doorL: 0, doorR: 0, ground: 0, groundColor: 0x3ddc97 }

  // ---- vehicle in the bay + packs
  let bp = 0
  let veh: ReturnType<typeof buildVehicle> | null = null
  let tag: THREE.Sprite | null = null
  let oldP: SimPack[] = [], newP: SimPack[] = []
  let keyOn = true
  const spec = () => VEH[(bp <= 1 ? 1 : bp >= 3 ? 3 : 2) as 1 | 2 | 3]
  const slotPos = (j: number) => spec().slots[Math.min(j, spec().slots.length - 1)].clone().add(BAY)
  const keyPos = () => spec().key.clone().add(BAY)
  const standZ = (j: number) => BAY.z + Math.max(spec().slots[Math.min(j, spec().slots.length - 1)].z + 0.48, spec().body + 0.3)
  const atSlot = (j: number) => v(slotPos(j).x, 0, standZ(j))
  const atKey = () => v(keyPos().x - 0.12, 0, BAY.z + spec().body + 0.32)
  const START = () => v(BAY.x - 0.35, 0, BAY.z + spec().body + 0.75)
  const DONE = () => v(BAY.x, 0, BAY.z + spec().body + 1.0)
  /** waypoint behind the vehicle (its −x end) so the operator walks around it, never through it */
  const corner = () => v(BAY.x - (veh?.length ?? 1.6) / 2 - 0.42, 0, BAY.z + spec().body + 0.4)

  const disposeVehicle = () => {
    if (veh) { bay.remove(veh.group); veh.dispose(); veh = null }
    if (tag) { bay.remove(tag); tag.material.map?.dispose(); tag.material.dispose(); tag = null }
    for (const p of [...oldP, ...newP]) { bay.remove(p.pack.group); p.pack.dispose() }
    oldP = []; newP = []
  }
  const buildBay = (vin: string, n: number) => {
    disposeVehicle()
    bp = n
    veh = buildVehicle(mk, n)
    veh.group.position.copy(BAY); bay.add(veh.group)
    const shade = (g: THREE.Object3D) => g.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh && (mm.material as THREE.Material).visible !== false && !((mm.material as THREE.Material).blending === THREE.AdditiveBlending)) { mm.castShadow = true; mm.receiveShadow = true } })
    shade(veh.group)
    tag = label(vin, { size: 22, mono: true, color: '#e8fbff', scale: 0.3 }); tag.position.copy(BAY).setY(n === 3 ? 2.05 : 1.4); bay.add(tag)
    const mkPack = (j: number): SimPack => { const p = buildPack(mk); p.group.scale.setScalar(PS); shade(p.group); bay.add(p.group); return { pack: p, mode: 'veh', pos: slotPos(j), glow: 0, slot: j } }
    oldP = Array.from({ length: n }, (_, j) => mkPack(j))
    newP = Array.from({ length: n }, (_, j) => { const p = mkPack(j); p.mode = 'gone'; return p })
  }

  // ---- pose helpers
  const drop = () => P.bend * 0.42
  const carry = (side: number) => () => op.chestFront(P, 0.34, 1.0 - drop(), side * 0.075)
  const grip = (p: SimPack, side: number) => () => p.pos.clone().add(v(side * 0.04, PH + GRIP, 0))
  const handsMid = () => {
    const a = gL ? gL() : null, b = gR ? gR() : null
    if (a && b) return a.add(b).multiplyScalar(0.5)
    return (a ?? b ?? op.chestFront(P, 0.3, 1.0, 0))
  }
  const mixFn = (a: () => V3, b: () => V3, k: () => number) => () => a().clone().lerp(b(), k())

  // ---- moves
  const act = (d: number, t: (u: number) => void, s?: () => void): Move => ({ d, t, s })
  const walk = (pts: V3[], endYaw: number): Move[] => {
    const out: Move[] = []
    let from = P.pos.clone()
    const legs: [V3, V3][] = []
    for (const p of pts) { if (p.distanceTo(from) > 0.05) legs.push([from, p]); from = p }
    legs.forEach(([a0, b]) => {
      const dist = a0.distanceTo(b)
      const head = Math.atan2(b.x - a0.x, b.z - a0.z)
      let y0 = 0, last = 0
      const a = a0.clone()
      out.push({
        d: dist / 1.15 + 0.3,
        s: () => { y0 = P.yaw; last = 0; a.copy(P.pos) },
        t: (u) => {
          const T = dist / 1.15 + 0.3
          P.yaw = angLerp(y0, head, clamp01((u * T) / 0.35))
          const m = clamp01((u * T - 0.15) / (T - 0.15))
          const e = (1 - Math.cos(Math.PI * m)) / 2
          P.pos.lerpVectors(a, b, clamp01(e))
          const s = clamp01(e) * dist
          P.walkPhase += (s - last) * (Math.PI * 2) / 1.35; last = s
          P.walk = Math.min(1, (u * T) / 0.3, ((1 - u) * T) / 0.3)
        },
      })
    })
    out.push(turn(endYaw))
    return out
  }
  const turn = (yaw: number): Move => {
    let y0 = 0
    return { d: 0.35, s: () => { y0 = P.yaw; P.walk = 0 }, t: (u) => { P.yaw = angLerp(y0, yaw, ease(u)); P.walk = 0 } }
  }
  /** ramp a pose field */
  const ramp = (get: () => number, set: (x: number) => void) => { let a = 0; return { s: () => { a = get() }, at: (to: number, u: number) => set(lerp(a, to, ease(u))) } }
  const bendTo = (to: number, lean = 0) => { const b = ramp(() => P.bend, (x) => { P.bend = x }); const l = ramp(() => P.lean, (x) => { P.lean = x }); return { s: () => { b.s(); l.s() }, t: (u: number) => { b.at(to, u); l.at(lean, u) } } }
  const handsTo = (wl: number, wr: number) => { const a = ramp(() => P.wL, (x) => { P.wL = x }); const b = ramp(() => P.wR, (x) => { P.wR = x }); return { s: () => { a.s(); b.s() }, t: (u: number) => { a.at(wl, u); b.at(wr, u) } } }
  const combine = (d: number, parts: { s?: () => void; t: (u: number) => void }[], s?: () => void): Move => ({ d, s: () => { s?.(); parts.forEach((p) => p.s?.()) }, t: (u) => parts.forEach((p) => p.t(u)) })
  const bendFor = (y: number) => clamp01((1.18 - y) / 0.75) * 0.85
  /** walk route from wherever the operator is to a point, going round the vehicle when crossing between bay and station */
  const route = (to: V3, yaw: number) => {
    const nearSt = (p: V3) => p.z < BAY.z - 0.2
    const pts = nearSt(P.pos) !== nearSt(to) ? [corner(), to] : [to]
    return walk(pts, yaw)
  }
  const idle = () => { gL = null; gR = null; P.wL = 0; P.wR = 0; P.bend = 0; P.lean = 0; P.walk = 0; P.fob = false; P.thumb = 0; P.slump = 0 }
  const place = (pos: V3, yaw: number) => { P.pos.copy(pos); P.yaw = yaw; idle() }

  // ---- segments, one per backend step
  const segFor = (s: SimStep): Seg | null => {
    const m = /^BP(\d)_(IN_STATION|FROM_STATION)$/.exec(s.key)
    if (s.key === 'VEHICLE_KEY_OFF') return {
      key: s.key, label: s.label, doing: 'Operator switches the vehicle key off',
      moves: () => {
        const h = handsTo(0, 1), b = bendTo(0, 0.28)
        return [...route(atKey(), FACE_ST),
          combine(0.6, [h, b], () => { gR = keyPos; lookAt = keyPos }),
          act(0.55, (u) => { gR = () => keyPos().add(v(Math.sin(u * Math.PI) * 0.035, 0, 0)); if (u > 0.5) keyOn = false }),
          combine(0.45, [handsTo(0, 0), bendTo(0, 0)])]
      },
      end: () => { place(atKey(), FACE_ST); keyOn = false; lookAt = null },
    }
    if (s.key === 'KEY_FOB_INSERTED') return {
      key: s.key, label: s.label, doing: 'Operator walks to the station and taps the key fob on the reader',
      moves: () => [...route(AT_READER, FACE_ST),
        combine(0.45, [handsTo(0, 1)], () => { P.fob = true; lookAt = () => READER.clone(); gR = () => READER.clone().add(v(0.02, -0.02, 0.14)) }),
        act(0.35, (u) => { gR = () => READER.clone().add(v(0.02, -0.02, 0.14 - 0.1 * ease(u))); if (u > 0.8 && fx.tap < 0) fx.tap = 0; fx.reader = Math.max(fx.reader, u) }),
        act(0.7, () => { fx.reader = 1 }),
        combine(0.45, [handsTo(0, 0)], () => { gR = () => READER.clone().add(v(0.02, -0.06, 0.2)) }),
        act(0.01, () => { P.fob = false })],
      end: () => { place(AT_READER, FACE_ST); fx.reader = 0.35; lookAt = null },
    }
    if (s.key === 'TOTP_BLE_RECEIVED') return {
      key: s.key, label: s.label, doing: 'Station display shows the TOTP BLE command as received',
      moves: () => [act(0.4, () => { lookAt = () => DISPLAY.clone() }), act(1.8, (u) => { fx.totpOn = true; fx.totp = u })],
      end: () => { place(AT_READER, FACE_ST); fx.totpOn = true; fx.totp = 1; lookAt = () => DISPLAY.clone() },
    }
    if (m && m[2] === 'IN_STATION') {
      const j = Number(m[1]) - 1
      return {
        key: s.key, label: s.label, doing: `Operator removes old battery ${j + 1}, carries it to the station and places it in the return door`,
        moves: () => {
          const p = oldP[j]; if (!p) return []
          let k = 0
          const sp = slotPos(j)
          return [...route(atSlot(j), FACE_ST),
            combine(0.65, [bendTo(bendFor(sp.y + PH), 0.12), handsTo(1, 1)], () => { gL = grip(p, 1); gR = grip(p, -1); lookAt = () => sp.clone() }),
            combine(0.7, [bendTo(0, 0), { t: (u: number) => { k = ease(u) } }], () => { p.mode = 'hand'; k = 0; const a = grip(p, 1)(), b = grip(p, -1)(); gL = mixFn(() => a.clone(), carry(1), () => k); gR = mixFn(() => b.clone(), carry(-1), () => k) }),
            act(0.01, () => { gL = carry(1); gR = carry(-1); lookAt = null }),
            ...route(AT_RET, FACE_ST),
            combine(0.55, [bendTo(0, 0.2), { t: (u: number) => { k = ease(u) } }], () => { const a = carry(1)(), b = carry(-1)(); k = 0; const dl = RET.clone().add(v(0.075, PH * 0.6, 0.2)), dr = RET.clone().add(v(-0.075, PH * 0.6, 0.2)); gL = mixFn(() => a, () => dl, () => k); gR = mixFn(() => b, () => dr, () => k); lookAt = () => RET.clone() }),
            act(0.6, (u) => { fx.doorL = u; p.mode = 'free'; p.pos.copy(RET).add(v(0, PH * 0.6 - PH - GRIP, 0.2 - 0.32 * ease(u))); gL = grip(p, 1); gR = grip(p, -1); if (u > 0.9) p.mode = 'gone' }),
            combine(0.45, [handsTo(0, 0), bendTo(0, 0)], () => { p.mode = 'gone' }),
            act(0.35, (u) => { fx.doorL = 1 - u })]
        },
        end: () => { const p = oldP[j]; if (p) p.mode = 'gone'; place(AT_RET, FACE_ST); fx.doorL = 0; lookAt = null },
      }
    }
    if (m && m[2] === 'FROM_STATION') {
      const j = Number(m[1]) - 1
      return {
        key: s.key, label: s.label, doing: `Operator collects charged battery ${j + 1} from the issue door, carries it to the vehicle and installs it`,
        moves: () => {
          const p = newP[j]; if (!p) return []
          let k = 0
          const sp = slotPos(j)
          const inside = ISSUE.clone().add(v(0, PH * 0.6 - PH - GRIP, -0.12)), out = ISSUE.clone().add(v(0, PH * 0.6 - PH - GRIP, 0.22))
          return [...route(AT_ISSUE, FACE_ST),
            combine(0.5, [bendTo(0, 0.2), handsTo(1, 1)], () => { p.mode = 'free'; p.pos.copy(inside); p.glow = 0.5; gL = grip(p, 1); gR = grip(p, -1); lookAt = () => ISSUE.clone(); fx.doorR = 1 }),
            act(0.7, (u) => { p.pos.lerpVectors(inside, out, ease(u)) }),
            combine(0.6, [bendTo(0, 0)], () => { p.mode = 'hand'; k = 0; const a = grip(p, 1)(), b = grip(p, -1)(); gL = mixFn(() => a, carry(1), () => k); gR = mixFn(() => b, carry(-1), () => k) }),
            act(0.5, (u) => { k = u; fx.doorR = 1 - u }),
            act(0.01, () => { gL = carry(1); gR = carry(-1); lookAt = null }),
            ...route(atSlot(j), FACE_ST),
            combine(0.65, [bendTo(bendFor(sp.y + PH), 0.12)], () => { p.mode = 'free'; const from = handsMid().sub(v(0, PH + GRIP, 0)); k = 0; p.pos.copy(from); const f0 = from.clone(); gL = grip(p, 1); gR = grip(p, -1); lookAt = () => sp.clone(); p.pos.copy(f0); place0 = f0 }),
            act(0.6, (u) => { p.pos.lerpVectors(place0, sp, ease(u)) }),
            act(0.35, (u) => { p.mode = 'veh'; p.pos.copy(sp); p.glow = 0.5 + 0.5 * Math.sin(u * Math.PI) }),
            combine(0.5, [handsTo(0, 0), bendTo(0, 0)])]
        },
        end: () => { const p = newP[j]; if (p) { p.mode = 'veh'; p.pos.copy(slotPos(j)); p.glow = 0.5 } place(atSlot(j), FACE_ST); fx.doorR = 0; lookAt = null },
      }
    }
    if (s.key === 'SWAP_COMPLETED') return {
      key: s.key, label: s.label, doing: 'Swap completed — confirmed by the backend',
      moves: () => [...walk([DONE()], DONE_YAW),
        combine(0.6, [handsTo(0, 1)], () => { gR = () => op.chestFront(P, 0.3, 1.42, -0.16); P.thumb = 1; keyOn = true; fx.groundColor = 0x3ddc97 }),
        act(0.8, (u) => { fx.ground = u })],
      end: () => { place(DONE(), DONE_YAW); keyOn = true; P.wR = 1; gR = () => op.chestFront(P, 0.3, 1.42, -0.16); P.thumb = 1; fx.ground = 1; fx.groundColor = 0x3ddc97 },
    }
    return null
  }
  let place0 = v(0, 0, 0)

  // ---- state
  let input: SimInput | null = null
  let segs: Seg[] = []
  let target = 0           // segments the backend has recorded
  let played = 0           // segments fully shown
  let queue: Move[] = []
  let mi = 0, mt = 0
  let playing = -1
  let failed = false, joined = false
  let statusKey = ''
  let status: SimStatus | null = null

  const resetVisual = () => {
    idle(); P.pos.copy(START()); P.yaw = FACE_ST - 0.6; lookAt = null
    keyOn = true
    for (const p of oldP) { p.mode = 'veh'; p.pos.copy(slotPos(p.slot)); p.glow = 0 }
    for (const p of newP) { p.mode = 'gone'; p.glow = 0 }
    Object.assign(fx, { reader: 0, tap: -1, totp: 0, totpOn: false, doorL: 0, doorR: 0, ground: 0 })
  }
  /** jump to the state the record shows after `n` steps — no animation */
  const snap = (n: number) => {
    resetVisual()
    for (let i = 0; i < n; i++) segs[i]?.end()
    played = n; queue = []; playing = -1
  }
  const failPose = () => {
    idle(); P.slump = 1; lookAt = null
    fx.groundColor = 0xf26d6d; fx.ground = 1; fx.totpOn = fx.totpOn && fx.totp >= 1
  }

  const plan = (steps: SimStep[]) => steps.filter((s) => s.kind !== 'fail')
  const doneCount = (steps: SimStep[]) => { let n = 0; for (const s of plan(steps)) { if (!s.done) break; n++ } return n }

  const set = (inp: SimInput | null, jump: boolean) => {
    if (!inp) { input = null; return }
    const fresh = !input || input.txn !== inp.txn || input.bp !== inp.bp
    if (fresh) {
      buildBay(inp.vin, Math.max(1, Math.min(3, inp.bp)))
      segs = plan(inp.steps).map(segFor).filter((s): s is Seg => !!s)
    }
    input = inp
    // SWAP_COMPLETED counts only with a recorded SUCCESS (it is stamped together with the result)
    let n = doneCount(inp.steps)
    const completedIdx = segs.findIndex((s) => s.key === 'SWAP_COMPLETED')
    if (completedIdx >= 0 && inp.status !== 'SUCCESS') n = Math.min(n, completedIdx)
    target = Math.min(n, segs.length)
    const nowFailed = inp.status === 'FAILED' || inp.steps.some((s) => s.kind === 'fail' && s.done)
    if (fresh) {
      failed = false
      joined = target > 0
      snap(target)
      if (nowFailed) { failed = true; failPose() }
      return
    }
    if (target < played) snap(target)  // record can only grow; guard anyway
    if (nowFailed && !failed) { failed = true; snap(target); failPose() }
    if (jump) snap(target)
    if (failed) failPose()
  }

  /** advance; returns true while something visibly moves */
  const tick = (dt: number, animate: boolean, paused: boolean) => {
    if (!input) return false
    let moving = false
    if (!animate && !failed && (played < target || playing >= 0)) snap(target)
    const run = animate && !paused ? dt : 0
    if (!failed && playing < 0 && played < target) {
      playing = played; queue = segs[playing].moves(); mi = 0; mt = 0
      if (queue[0]) queue[0].s?.()
    }
    if (playing >= 0 && run > 0) {
      const backlog = target - played - 1
      let left = run * (1 + Math.max(0, backlog) * 1.25)
      while (left > 0 && mi < queue.length) {
        const m = queue[mi]
        const need = m.d * (1 - mt)
        if (left >= need) { m.t(1); left -= need; mi++; mt = 0; if (mi < queue.length) queue[mi].s?.() }
        else { mt += left / m.d; m.t(mt); left = 0 }
      }
      if (mi >= queue.length) { segs[playing].end(); played = playing + 1; playing = -1; joined = false }
      moving = true
    }
    if (playing < 0) P.walk = 0
    // effects
    if (fx.tap >= 0 && run > 0) { fx.tap += run * 1.4; if (fx.tap > 1.6) fx.tap = -1; moving = true }
    rings.forEach((r, i) => {
      const t = fx.tap < 0 ? -1 : fx.tap - i * 0.25
      r.material.opacity = t >= 0 && t <= 1 ? 0.9 * (1 - t) : 0
      r.scale.setScalar(1 + Math.max(0, t) * 2.6)
    })
    readerGlow.material.opacity = fx.reader * 0.75
    totp.visible = fx.totpOn
    totp.geometry.setDrawRange(0, Math.round(clamp01(fx.totp) * 64) * 6)
    totp.material.opacity = 0.85
    doorL.material.opacity = fx.doorL * 0.35; doorR.material.opacity = fx.doorR * 0.35
    ground.material.color.setHex(fx.groundColor); ground.material.opacity = fx.ground * 0.8
    ground.position.set(P.pos.x, 0.012, P.pos.z)
    bayRing.material.opacity = 0.35
    if (veh) veh.setColor(new THREE.Color(keyOn ? 0x3ddc97 : 0x39414b), 0.4)
    // operator
    bay.updateMatrixWorld(true)
    const w = (fn: (() => V3) | null) => (fn ? bay.localToWorld(fn()) : null)
    P.handL = w(gL); P.handR = w(gR); P.look = w(lookAt)
    op.apply(P)
    // packs
    for (const p of [...oldP, ...newP]) {
      if (p.mode === 'hand') p.pos.copy(handsMid()).sub(v(0, PH + GRIP, 0))
      p.pack.group.visible = p.mode !== 'gone'
      p.pack.group.position.copy(p.pos)
      p.pack.set(p.glow, 1)
    }
    // report
    const s = buildStatus()
    const key = `${s.txn}|${s.step}|${s.detail}|${s.sync}|${s.tone}|${s.playing}`
    if (key !== statusKey) { statusKey = key; status = s }
    return moving
  }

  const nextLabel = () => plan(input?.steps ?? []).find((s) => !s.done)?.label ?? null
  const buildStatus = (): SimStatus => {
    const inp = input!
    const nn = (i: number) => String(i + 1).padStart(2, '0')
    const backlog = target - played - (playing >= 0 ? 1 : 0)
    let step: string, detail: string, tone = 'purple'
    if (failed) {
      const at = played < segs.length ? segs[played]?.label : null
      step = 'Swap failed — animation stopped'
      detail = `${inp.failure ? `Reason: ${inp.failure}. ` : ''}${at ? `Stopped before “${at}”.` : 'Stopped at the last recorded step.'} Later steps are not shown.`
      tone = 'red'
    } else if (playing >= 0) {
      step = `Step ${nn(playing)} · ${segs[playing].label}`
      detail = segs[playing].doing
      tone = segs[playing].key === 'SWAP_COMPLETED' ? 'green' : 'purple'
    } else if (inp.status === 'SUCCESS' && played >= segs.length) {
      step = 'Swap completed'; detail = 'Backend recorded SUCCESS — all batteries swapped.'; tone = 'green'
    } else if (inp.status === 'AWAITING_RESULT') {
      step = 'Swap ended — awaiting result'; detail = 'Operator waits by the vehicle. Success is shown only after the result is recorded.'; tone = 'amber'
    } else if (inp.status === 'VOIDED') {
      step = 'Swap voided'; detail = 'This swap was voided — nothing further is shown.'; tone = 'grey'
    } else {
      const nx = nextLabel()
      step = played ? `Step ${nn(played - 1)} done · ${segs[played - 1]?.label}` : 'Swap started'
      detail = nx ? `Operator waits for the next backend event: “${nx}”.` : 'All steps recorded — waiting for the swap to be completed.'
      tone = 'purple'
    }
    const sync = failed ? 'Stopped at failure' : backlog > 0 ? `Catching up · ${backlog} more recorded event${backlog > 1 ? 's' : ''} queued` : playing >= 0 ? 'Live · playing the latest event' : joined ? 'Live · in sync (joined mid-swap at the recorded state)' : 'Live · in sync'
    return { txn: inp.txn, step, detail, tone, sync, playing: playing >= 0 }
  }

  /** what the station display shows during the swap */
  const screen = () => {
    if (!input) return null
    if (failed) return { status: 'FAILED', detail: 'SWAP FAILED', color: '#f26d6d' }
    if (input.status === 'SUCCESS' && played >= segs.length) return { status: 'COMPLETED', detail: 'SWAP COMPLETED', color: '#3ddc97' }
    if (input.status === 'AWAITING_RESULT') return { status: 'AWAITING', detail: 'RESULT PENDING', color: '#f5b83d' }
    const done = new Set(segs.slice(0, played + (playing >= 0 ? 1 : 0)).map((s) => s.key))
    const ins = [...done].filter((k) => /_IN_STATION$/.test(k)).length, outs = [...done].filter((k) => /_FROM_STATION$/.test(k)).length
    if (outs) return { status: 'ISSUING', detail: `BP OUT ${outs}/${bp}`, color: '#3fd0e8' }
    if (ins) return { status: 'RECEIVING', detail: `BP IN ${ins}/${bp}`, color: '#a78bfa' }
    if (done.has('TOTP_BLE_RECEIVED')) return { status: 'TOTP RECEIVED', detail: 'BLE COMMAND IN', color: '#3fd0e8' }
    if (done.has('KEY_FOB_INSERTED')) return { status: 'FOB DETECTED', detail: 'AWAITING TOTP', color: '#3fd0e8' }
    return { status: 'READY', detail: 'TAP KEY FOB', color: '#3ddc97' }
  }

  /** camera interest point (station-local): the operator, nudged towards what they work on */
  const focusPoint = () => {
    const o = P.pos.clone().setY(1.0)
    const t = (lookAt ? lookAt() : o)
    return o.lerp(t, 0.35)
  }

  return {
    bay,
    set,
    tick,
    screen,
    focusPoint,
    status: () => status,
    active: () => !!input,
    vehicleLength: () => veh?.length ?? 1.6,
    dispose() {
      disposeVehicle()
      disposed = true
      op.dispose()
      parent.remove(bay)
      ringGeo.dispose(); totpGeo.dispose(); doorGeo.dispose(); groundGeo.dispose(); bayGeo.dispose()
      readerGlow.material.dispose(); rings.forEach((r) => r.material.dispose())
      totp.material.dispose(); doorL.material.dispose(); doorR.material.dispose(); ground.material.dispose(); bayRing.material.dispose()
    },
  }
}
export type SwapSim = ReturnType<typeof createSwapSim>
export const SIM_BAY = BAY
