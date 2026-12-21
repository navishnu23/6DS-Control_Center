/**
 * Energy core (Overview dashboard).
 *
 * Encodes the dashboard's own figures (same filters as the KPIs below it):
 *  - Orbit ring: finished swaps split into success (green) and failed (red) arcs; length = share. Grey when no data.
 *  - Core: the official SUN Mobility emblem; the glow behind it brightens and pulses with the swaps running right now.
 *  - 1 BP · 2 BP · 3 BP: one, two or three real SUN Mobility packs on a black charging dock. The dock's green
 *    windows fill to that configuration's share of finished swaps (also shown in %), with a particle stream into
 *    the core proportional to the share.
 */
import * as THREE from 'three'
import type { EnergyData } from './types'
import type { PickInfo, SceneFactory } from './support'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { damp, disposeScene, floorGrid, label, makeRenderer, PAL, Rig } from './kit'
import { buildPack, createModelKit, PACK } from './models'

const CORE = new THREE.Vector3(-2.15, 1.75, 0)
const PACK_X = [0.95, 2.75, 4.55]
const CAM_Z = 8.6
const PACK_S = 3.3          // pack model scale (real pack 0.32 m tall → readable next to the core)
const DOCK_W = 1.62, DOCK_H = 0.52
const FLOW_N = 22

export const create: SceneFactory = ({ canvas }) => {
  const renderer = makeRenderer(canvas)
  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog(PAL.bg, 12, 30)
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100)
  const rig = new Rig(camera)
  rig.wantPos.set(1.3, 2.7, CAM_Z); rig.wantTarget.set(1.3, 1.35, 0); rig.jump()

  scene.add(new THREE.HemisphereLight(0x9fb3c8, 0x05070a, 0.75))
  const key = new THREE.DirectionalLight(0xffffff, 1.2); key.position.set(4, 9, 7); scene.add(key)
  const coreLight = new THREE.PointLight(PAL.cyan, 4, 10, 1.6); coreLight.position.copy(CORE); scene.add(coreLight)
  const grid = floorGrid(16); scene.add(grid)

  // ---------------- core + orbit ring
  // core = the official SUN Mobility emblem (always facing the viewer), with a cyan glow behind it
  // whose brightness follows the number of swaps running right now
  const canvasTex = (s: number, draw: (c: CanvasRenderingContext2D) => void) => {
    const cv = document.createElement('canvas'); cv.width = cv.height = s; draw(cv.getContext('2d')!)
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t
  }
  const glowTex = canvasTex(128, (c) => {
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64)
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)')
    c.fillStyle = g; c.fillRect(0, 0, 128, 128)
  })
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: PAL.cyan, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }))
  glow.position.copy(CORE); glow.scale.setScalar(3.1); scene.add(glow)
  const core = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, fog: false, toneMapped: false, opacity: 0 }))
  core.position.copy(CORE); core.scale.setScalar(1.62); core.renderOrder = 2; core.userData.id = 'core'; scene.add(core)
  let alive = true
  new THREE.TextureLoader().load('/brand/sun-mobility-emblem.png', (t) => {
    if (!alive) { t.dispose(); return }
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4
    core.material.map = t; core.material.opacity = 1; core.material.needsUpdate = true
  })
  let coreI = 0.5
  // ring faces the viewer, tilted back a little so it reads as an orbit around the core
  const ringGroup = new THREE.Group(); ringGroup.position.copy(CORE); ringGroup.rotation.set(-0.5, 0.35, 0); scene.add(ringGroup)
  const ringMat = (c: number, o = 1) => new THREE.MeshStandardMaterial({ color: c, emissive: new THREE.Color(c), emissiveIntensity: 0.9, transparent: o < 1, opacity: o })
  const okArc = new THREE.Mesh(new THREE.TorusGeometry(1.55, 0.06, 12, 160, 0.0001), ringMat(PAL.green))
  const badArc = new THREE.Mesh(new THREE.TorusGeometry(1.55, 0.06, 12, 160, 0.0001), ringMat(PAL.red))
  const track = new THREE.Mesh(new THREE.TorusGeometry(1.55, 0.025, 8, 160), ringMat(PAL.line, 0.8))
  track.userData.id = 'core'
  ringGroup.add(track, okArc, badArc)
  const rateTag = label('—', { size: 30, mono: true, color: '#e7ecf2', scale: 1.3 }); rateTag.position.copy(CORE).add(new THREE.Vector3(0, 1.95, 0.3)); scene.add(rateTag)

  // ---------------- battery packs: the real SUN Mobility pack (models.ts) on a black charging dock
  // 1 BP → one pack, 2 BP → two, 3 BP → three. The dock's green windows fill to that configuration's share of
  // finished swaps (one window per pack slot), and the tag shows the share in %.
  const mk = createModelKit()
  const dockGeo = new RoundedBoxGeometry(DOCK_W, DOCK_H, 0.66, 3, 0.07)
  const deckGeo = new RoundedBoxGeometry(DOCK_W - 0.06, 0.035, 0.6, 2, 0.012)
  const winGeo = new RoundedBoxGeometry(0.26, 0.36, 0.02, 3, 0.1)
  const fillGeo = new RoundedBoxGeometry(0.17, 1, 0.012, 2, 0.004)
  const hitGeo = new THREE.BoxGeometry(DOCK_W, DOCK_H + PACK.h * PACK_S + 0.1, 0.8)
  const dockMat = new THREE.MeshStandardMaterial({ color: 0x0e1012, metalness: 0.45, roughness: 0.38 })
  const deckMat = new THREE.MeshStandardMaterial({ color: 0xbfc5cb, metalness: 0.85, roughness: 0.3 })
  const winMat = new THREE.MeshStandardMaterial({ color: 0x0b1a0f, emissive: new THREE.Color(0x39d353), emissiveIntensity: 0.12, metalness: 0.2, roughness: 0.15 })
  const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false })
  const TOP = DOCK_H + PACK.h * PACK_S
  const packs = PACK_X.map((x, i) => {
    const g = new THREE.Group(); g.position.set(x, 0, 0.4); scene.add(g)
    const dock = new THREE.Mesh(dockGeo, dockMat); dock.position.y = DOCK_H / 2; g.add(dock)
    const deck = new THREE.Mesh(deckGeo, deckMat); deck.position.y = DOCK_H + 0.005; g.add(deck)
    const n = i + 1, gap = 0.52
    const fillMat = new THREE.MeshStandardMaterial({ color: 0x1d7a2c, emissive: new THREE.Color(0x39d353), emissiveIntensity: 0.9, roughness: 0.3 })
    const fills: THREE.Mesh[] = []
    const units = Array.from({ length: n }, (_, j) => {
      const px = (j - (n - 1) / 2) * gap
      // green charge window on the dock front, under each pack slot
      const win = new THREE.Mesh(winGeo, winMat); win.position.set(px, DOCK_H * 0.5, 0.33); g.add(win)
      const fill = new THREE.Mesh(fillGeo, fillMat); fill.position.set(px, DOCK_H * 0.5 - 0.15, 0.342); fill.scale.y = 0.001; g.add(fill)
      fills.push(fill)
      const p = buildPack(mk)
      p.group.scale.setScalar(PACK_S); p.group.position.set(px, DOCK_H + 0.02, 0)
      p.group.rotation.y = -0.5 // turn the logo side towards the viewer
      g.add(p.group)
      return p
    })
    const hit = new THREE.Mesh(hitGeo, hitMat); hit.position.y = (DOCK_H + PACK.h * PACK_S + 0.1) / 2; hit.userData.id = `bp${i + 1}`; g.add(hit)
    const tag = label(`${i + 1} BP`, { size: 26, mono: true, color: '#aab4c0', scale: 0.85 }); tag.position.set(0, TOP + 0.42, 0.2); g.add(tag)
    const flowGeo = new THREE.BufferGeometry(); flowGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FLOW_N * 3), 3))
    const flow = new THREE.Points(flowGeo, new THREE.PointsMaterial({ color: PAL.cyan, size: 0.09, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }))
    flow.frustumCulled = false; scene.add(flow)
    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(x, TOP + 0.1, 0.4), new THREE.Vector3((x + CORE.x) / 2, 3.6 - i * 0.25, 0.2), CORE.clone())
    return { g, hit, fills, fillMat, units, tag, tagText: '', flow, curve, share: 0, shown: 0, count: 0 }
  })
  const setTag = (p: (typeof packs)[number], text: string) => {
    if (text === p.tagText) return
    p.tagText = text
    const fresh = label(text, { size: 26, mono: true, color: '#aab4c0', scale: 0.85 })
    p.tag.material.map?.dispose(); p.tag.material.map = fresh.material.map; p.tag.material.needsUpdate = true; p.tag.scale.copy(fresh.scale)
    fresh.material.dispose()
  }

  let d: EnergyData = { success: 0, failed: 0, rate: null, bp: [0, 0, 0], active: 0, cooling: 0, available: 0, registered: 0 }
  let okShown = 0
  const setArcs = (ok: number) => {
    const total = d.success + d.failed
    const okA = total ? Math.max(0.0001, ok * Math.PI * 2) : 0.0001
    const badA = total ? Math.max(0.0001, (1 - ok) * Math.PI * 2) : 0.0001
    okArc.geometry.dispose(); badArc.geometry.dispose()
    okArc.geometry = new THREE.TorusGeometry(1.55, 0.06, 12, 160, okA)
    badArc.geometry = new THREE.TorusGeometry(1.55, 0.06, 12, 160, badA)
    badArc.rotation.z = okA
    okArc.visible = total > 0 && ok > 0
    badArc.visible = total > 0 && ok < 1
  }
  let rateText = ''
  const update = (raw: unknown) => {
    d = raw as EnergyData
    const tot = d.bp[0] + d.bp[1] + d.bp[2]
    packs.forEach((p, i) => {
      p.count = d.bp[i]; p.share = tot ? d.bp[i] / tot : 0
      setTag(p, tot ? `${i + 1} BP  ${Math.round(p.share * 100)}%` : `${i + 1} BP`)
    })
    const t = d.rate === null ? '—' : `${d.rate.toFixed(1)}%`
    if (t !== rateText) {
      rateText = t
      const fresh = label(t, { size: 30, mono: true, color: '#e7ecf2', scale: 1.3 })
      rateTag.material.map?.dispose(); rateTag.material.map = fresh.material.map; rateTag.material.needsUpdate = true; rateTag.scale.copy(fresh.scale)
      fresh.material.dispose()
    }
  }

  let time = 0
  const frame = (dt: number, animate: boolean) => {
    const step = dt || 0.016
    if (animate) time += step
    let moving = false
    const k = damp(3, step)
    const total = d.success + d.failed
    const okTarget = total ? d.success / total : 0
    if (Math.abs(okShown - okTarget) > 0.0005) { okShown += (okTarget - okShown) * k; setArcs(okShown); moving = true }
    else if (okShown !== okTarget || (total === 0 && okArc.visible)) { okShown = okTarget; setArcs(okShown) }

    const act = Math.min(1, d.active / 3)
    const wantI = 0.35 + act * 1.4 + (animate && d.active ? 0.3 * Math.sin(time * 3.2) : 0)
    coreI += (wantI - coreI) * k
    coreLight.intensity = 2 + coreI * 4
    glow.material.opacity = 0.3 + coreI * 0.35
    if (animate) ringGroup.rotation.z += step * 0.12

    packs.forEach((p, i) => {
      const before = p.shown
      p.shown += (p.share - p.shown) * k
      if (Math.abs(before - p.shown) > 1e-4) moving = true
      const h = Math.max(0.001, p.shown * 0.3)
      for (const f of p.fills) { f.scale.y = h; f.position.y = DOCK_H * 0.5 - 0.15 + h / 2 }
      p.fillMat.emissiveIntensity = 0.5 + p.shown * 1.2
      p.flow.visible = p.share > 0
      if (p.flow.visible) {
        const n = Math.max(3, Math.round(FLOW_N * p.share))
        const pos = p.flow.geometry.attributes.position as THREE.BufferAttribute
        for (let j = 0; j < FLOW_N; j++) {
          if (j >= n) { pos.setXYZ(j, 0, -50, 0); continue }
          const t = ((animate ? time * 0.32 : 0) + j / n + i * 0.17) % 1
          const q = p.curve.getPoint(t); pos.setXYZ(j, q.x, q.y, q.z)
        }
        pos.needsUpdate = true
      }
    })
    if (rig.step(step)) moving = true
    renderer.render(scene, camera)
    return moving
  }

  const ray = new THREE.Raycaster()
  const pick = (x: number, y: number): PickInfo | null => {
    ray.setFromCamera(new THREE.Vector2(x, y), camera)
    const hit = ray.intersectObjects([core, track, ...packs.map((p) => p.hit)], false)[0]
    const id = hit?.object.userData.id as string | undefined
    if (!id) return null
    if (id === 'core') {
      const total = d.success + d.failed
      return { id, title: 'Swap outcome', tone: total ? (d.rate !== null && d.rate >= 90 ? 'green' : 'amber') : 'grey',
        lines: [total ? `Success rate ${d.rate?.toFixed(1)}%` : 'No finished swaps yet', `${d.success} successful · ${d.failed} failed`, `${d.active} swap${d.active === 1 ? '' : 's'} running now`] }
    }
    const i = Number(id.slice(2)) - 1
    const p = packs[i]
    return { id, title: `${i + 1} BP configuration`, tone: 'cyan', lines: [`${p.count} finished swap${p.count === 1 ? '' : 's'}`, `${(p.share * 100).toFixed(1)}% of all finished swaps`] }
  }

  return {
    update,
    resize: (w, h) => {
      renderer.setSize(w, h, false)
      camera.aspect = w / Math.max(1, h)
      // keep the whole composition in frame on narrow screens
      const far = camera.aspect < 2 ? CAM_Z * (2 / Math.max(0.6, camera.aspect)) : CAM_Z
      rig.wantPos.set(1.3, 2.7 + (far - CAM_Z) * 0.2, far)
      camera.updateProjectionMatrix()
    },
    frame,
    pick,
    focus: () => {},
    lean: (x, y) => rig.lean.set(x, y),
    dispose: () => {
      alive = false; core.material.map?.dispose(); glowTex.dispose()
      packs.forEach((p) => { p.units.forEach((u) => u.dispose()); p.fillMat.dispose() }); mk.dispose()
      okArc.geometry.dispose(); badArc.geometry.dispose(); disposeScene(scene, renderer); void grid
    },
  }
}
