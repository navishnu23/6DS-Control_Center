import * as THREE from 'three'
import { gfxTier } from './support'

/** Scene palette — mirrors the CSS tokens in index.css. */
export const PAL = {
  bg: 0x07090b, floor: 0x0b0e12, graphite: 0x151a20, charcoal: 0x1c222a, line: 0x26303b,
  cyan: 0x3fd0e8, blue: 0x4f8cff, green: 0x3ddc97, amber: 0xf5b83d, red: 0xf26d6d, grey: 0x5d6672, white: 0xe7ecf2,
}
export const STATUS_COLOR: Record<string, number> = {
  AVAILABLE: PAL.green, IN_PROGRESS: PAL.blue, AWAITING: PAL.amber, COOLDOWN: PAL.amber, FAILED: PAL.red, INACTIVE: PAL.grey,
}

export function makeRenderer(canvas: HTMLCanvasElement) {
  const low = gfxTier() === 'low'
  const r = new THREE.WebGLRenderer({ canvas, antialias: !low, alpha: true, powerPreference: low ? 'default' : 'high-performance' })
  r.setPixelRatio(Math.min(window.devicePixelRatio || 1, low ? 1.25 : 1.75))
  r.outputColorSpace = THREE.SRGBColorSpace
  r.toneMapping = THREE.ACESFilmicToneMapping
  r.toneMappingExposure = 1.05
  r.setClearColor(0x000000, 0)
  return r
}

/** Frame-rate independent exponential smoothing factor. */
export const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt)

/** Camera that eases towards a desired position/target. Reports whether it is still travelling. */
export class Rig {
  pos = new THREE.Vector3(); target = new THREE.Vector3()
  wantPos = new THREE.Vector3(); wantTarget = new THREE.Vector3()
  lean = new THREE.Vector2(); leanNow = new THREE.Vector2()
  cam: THREE.PerspectiveCamera
  constructor(cam: THREE.PerspectiveCamera) { this.cam = cam }
  jump() { this.pos.copy(this.wantPos); this.target.copy(this.wantTarget) }
  step(dt: number, rate = 3.2): boolean {
    const k = damp(rate, dt)
    this.pos.lerp(this.wantPos, k); this.target.lerp(this.wantTarget, k)
    this.leanNow.lerp(this.lean, damp(4, dt))
    const right = new THREE.Vector3().subVectors(this.pos, this.target).cross(this.cam.up).normalize()
    // pointer parallax in proportion to the viewing distance (a fixed offset swings a close-up view wildly)
    const s = Math.min(1, this.pos.distanceTo(this.target) / 12)
    this.cam.position.copy(this.pos).addScaledVector(right, -this.leanNow.x * 0.5 * s).add(new THREE.Vector3(0, this.leanNow.y * 0.3 * s, 0))
    this.cam.lookAt(this.target)
    return this.pos.distanceToSquared(this.wantPos) > 1e-4 || this.target.distanceToSquared(this.wantTarget) > 1e-4 || this.leanNow.distanceToSquared(this.lean) > 1e-5
  }
}

/** Crisp text label as a camera-facing sprite. */
export function label(text: string, opts: { color?: string; size?: number; weight?: number; mono?: boolean; scale?: number } = {}) {
  const { color = '#c9d2dc', size = 28, weight = 600, mono = false, scale = 1 } = opts
  const c = document.createElement('canvas')
  const ctx = c.getContext('2d')!
  const font = `${weight} ${size}px ${mono ? "'JetBrains Mono', ui-monospace, Consolas, monospace" : "Inter, 'Segoe UI', system-ui, sans-serif"}`
  ctx.font = font
  const w = Math.ceil(ctx.measureText(text).width) + 16, h = Math.ceil(size * 1.5)
  c.width = w; c.height = h
  ctx.font = font; ctx.fillStyle = color; ctx.textBaseline = 'middle'
  ctx.fillText(text, 8, h / 2)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }))
  const k = 0.0105 * scale
  s.scale.set(w * k, h * k, 1)
  return s
}

export function floorGrid(radius: number) {
  const g = new THREE.Group()
  const floor = new THREE.Mesh(new THREE.CircleGeometry(radius, 64), new THREE.MeshStandardMaterial({ color: PAL.floor, roughness: 0.95, metalness: 0.15 }))
  floor.rotation.x = -Math.PI / 2
  g.add(floor)
  const grid = new THREE.GridHelper(radius * 2, Math.round(radius * 2), PAL.line, 0x141a21)
  const gm = grid.material as THREE.Material
  gm.transparent = true; gm.opacity = 0.45; gm.depthWrite = false
  grid.position.y = 0.002
  g.add(grid)
  return g
}

/**
 * Industrial floor: sealed graphite concrete (procedural texture: aggregate speckle, trowel cloud, saw-cut joints
 * every 3 m) with a roughness variation, so reflections and contact shadows read as a real workshop floor.
 */
export function industrialFloor(radius: number) {
  const N = 512, TILE = 6  // one texture tile = 6 m, saw cuts every 3 m
  const make = (rough: boolean) => {
    const c = document.createElement('canvas'); c.width = c.height = N
    const x = c.getContext('2d')!
    x.fillStyle = rough ? '#c8c8c8' : '#15181c'; x.fillRect(0, 0, N, N)
    let seed = rough ? 7 : 3
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    // trowel clouds
    for (let i = 0; i < 90; i++) {
      const g = x.createRadialGradient(rnd() * N, rnd() * N, 0, rnd() * N, rnd() * N, 40 + rnd() * 120)
      const a = 0.025 + rnd() * 0.04
      g.addColorStop(0, rough ? `rgba(255,255,255,${a * 2})` : `rgba(60,66,74,${a})`); g.addColorStop(1, 'rgba(0,0,0,0)')
      x.fillStyle = g; x.fillRect(0, 0, N, N)
    }
    // aggregate speckle
    for (let i = 0; i < 9000; i++) {
      const v = rough ? 150 + rnd() * 100 : 18 + rnd() * 34
      x.fillStyle = `rgba(${v},${v},${v + (rough ? 0 : 3)},${0.25 + rnd() * 0.4})`
      x.fillRect(rnd() * N, rnd() * N, 1 + rnd() * 1.6, 1 + rnd() * 1.6)
    }
    // saw-cut joints
    x.strokeStyle = rough ? '#ffffff' : 'rgba(6,7,9,0.9)'; x.lineWidth = 2.2
    for (const p of [0, N / 2]) { x.beginPath(); x.moveTo(p + 1, 0); x.lineTo(p + 1, N); x.moveTo(0, p + 1); x.lineTo(N, p + 1); x.stroke() }
    const t = new THREE.CanvasTexture(c)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.repeat.set((radius * 2) / TILE, (radius * 2) / TILE)
    t.anisotropy = 8
    if (!rough) t.colorSpace = THREE.SRGBColorSpace
    return t
  }
  const map = make(false), roughnessMap = make(true)
  const mat = new THREE.MeshStandardMaterial({ map, roughnessMap, roughness: 0.82, metalness: 0.05, envMapIntensity: 0.6 })
  const floor = new THREE.Mesh(new THREE.CircleGeometry(radius, 96), mat)
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  return floor
}

export function edges(geo: THREE.BufferGeometry, color = PAL.cyan, opacity = 0.35) {
  return new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity }))
}

/** Free every GPU resource the scene holds. */
export function disposeScene(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  scene.traverse((o) => {
    const m = o as THREE.Mesh
    m.geometry?.dispose()
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
    mats.forEach((mat) => { (mat as THREE.MeshBasicMaterial).map?.dispose(); mat.dispose() })
  })
  renderer.dispose()
  renderer.forceContextLoss()
}

export const fmtMMSS = (sec: number) => {
  const s = Math.max(0, Math.round(sec))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
