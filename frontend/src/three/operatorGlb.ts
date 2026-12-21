/**
 * Optional licensed, rigged human operator (GLB) — replaces the built-in figure when supplied.
 *
 * Put the file at `frontend/public/models/operator.glb` (or `frontend/dist/models/operator.glb` for the running server).
 * Expected: a humanoid skinned mesh (Mixamo / Ready Player Me / Character Creator style bone names), facing +z, any
 * scale (it is normalised to 1.75 m), already dressed in the SUN Mobility uniform. Animation clips are used when
 * present, matched by name: idle, walk, and optionally crouch / pick up / lift (used while bending).
 *
 * The same event-driven Pose drives it: clips are blended by walk / bend weight; then the spine lean, head look and
 * both arms are posed on top with two-bone IK solved in WORLD space (independent of the rig's rest orientation),
 * so the hands meet the key, the fob reader and the battery handles exactly as with the built-in figure.
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { assetExists } from './brand'
import { chestFrontOf, type OperatorLike, type Pose } from './operator'

export const OPERATOR_GLB = '/models/operator.glb'
const HEIGHT = 1.75

/** find a bone by common humanoid names (case/prefix-insensitive) */
function finder(root: THREE.Object3D) {
  const bones: THREE.Bone[] = []
  root.traverse((o) => { if ((o as THREE.Bone).isBone) bones.push(o as THREE.Bone) })
  // 'mixamorig:LeftArm' / 'mixamorigLeftArm' / 'CC_Base_L_Upperarm' / 'LeftUpperArm' → comparable keys
  const norm = (s: string) => s.toLowerCase().replace(/^.*[:|]/, '').replace(/[^a-z0-9]/g, '').replace(/^(mixamorig\d*|ccbase|armature|bip\d*)/, '')
  return (...names: string[]) => {
    const want = names.map((n) => n.toLowerCase().replace(/[^a-z0-9]/g, ''))
    for (const w of want) { const b = bones.find((x) => norm(x.name) === w); if (b) return b }
    return null
  }
}

/** rotate `bone` (in world space) so that the direction from it to `child` points at `goal` */
function aimBone(bone: THREE.Object3D, child: THREE.Object3D, goal: THREE.Vector3, w: number) {
  if (w <= 0.001) return
  bone.updateWorldMatrix(true, true)
  const p = bone.getWorldPosition(new THREE.Vector3())
  const c = child.getWorldPosition(new THREE.Vector3())
  const from = c.sub(p).normalize(), to = goal.clone().sub(p).normalize()
  const delta = new THREE.Quaternion().setFromUnitVectors(from, to)
  if (w < 1) delta.slerp(new THREE.Quaternion(), 1 - w)
  const world = bone.getWorldQuaternion(new THREE.Quaternion())
  const parentW = bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion()
  bone.quaternion.copy(parentW.invert().multiply(delta.multiply(world)))
  bone.updateWorldMatrix(false, true)
}

/** two-bone IK in world space: upper → fore → hand, elbow bending towards `pole` */
function twoBone(upper: THREE.Object3D, fore: THREE.Object3D, hand: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3, w: number) {
  if (w <= 0.001) return
  const a = upper.getWorldPosition(new THREE.Vector3())
  const b = fore.getWorldPosition(new THREE.Vector3())
  const c = hand.getWorldPosition(new THREE.Vector3())
  const l1 = a.distanceTo(b), l2 = b.distanceTo(c)
  const t = target.clone().sub(a)
  const d = THREE.MathUtils.clamp(t.length(), 0.05, l1 + l2 - 1e-3)
  const dir = t.normalize()
  const ang = Math.acos(THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1))
  const pp = pole.clone().sub(a); pp.sub(dir.clone().multiplyScalar(pp.dot(dir)))
  if (pp.lengthSq() < 1e-8) pp.set(0, -1, 0); pp.normalize()
  const elbow = a.clone().addScaledVector(dir, Math.cos(ang) * l1).addScaledVector(pp, Math.sin(ang) * l1)
  aimBone(upper, fore, elbow, w)
  aimBone(fore, hand, a.clone().addScaledVector(dir, d), w)
}

export async function loadOperatorGlb(): Promise<OperatorLike | null> {
  if (!(await assetExists(OPERATOR_GLB))) return null
  const gltf = await new GLTFLoader().loadAsync(OPERATOR_GLB)
  const model = gltf.scene
  // normalise height, stand on the floor
  const box = new THREE.Box3().setFromObject(model)
  const h = box.max.y - box.min.y
  if (!(h > 0)) return null
  const k = HEIGHT / h
  const holder = new THREE.Group()
  model.scale.multiplyScalar(k)
  model.position.y -= box.min.y * k
  holder.add(model)
  const root = new THREE.Group(); root.add(holder)
  model.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false } })

  const B = finder(model)
  const bone = {
    spine: B('spine1', 'spine', 'chest'), chest: B('spine2', 'upperchest', 'chest'), head: B('head'), neck: B('neck'),
    lUp: B('leftarm', 'leftupperarm', 'lupperarm'), lFore: B('leftforearm', 'leftlowerarm', 'lforearm'), lHand: B('lefthand', 'lhand'),
    rUp: B('rightarm', 'rightupperarm', 'rupperarm'), rFore: B('rightforearm', 'rightlowerarm', 'rforearm'), rHand: B('righthand', 'rhand'),
    hips: B('hips', 'pelvis'),
  }
  // rest rotations of every bone posed here: restored each frame before the clips play, so the procedural layer
  // (lean, look, IK) is always applied on a clean pose instead of accumulating frame over frame
  const posed = Object.values(bone).filter((b): b is THREE.Bone => !!b)
  const rest = posed.map((b) => b.quaternion.clone())
  // rest pose with arms raised (T/A-pose, typical of raw Mixamo / CC exports): the upper arm points sideways, not down
  root.updateMatrixWorld(true)
  let armsRaised = false, armLen = 0.55
  if (bone.lUp && bone.lFore && bone.lHand) {
    const a = bone.lUp.getWorldPosition(new THREE.Vector3()), b = bone.lFore.getWorldPosition(new THREE.Vector3()), c = bone.lHand.getWorldPosition(new THREE.Vector3())
    armLen = a.distanceTo(b) + b.distanceTo(c)
    armsRaised = b.clone().sub(a).normalize().y > -0.75
  }
  // key fob held in the right hand
  const fob = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.012, 0.055), new THREE.MeshStandardMaterial({ color: 0x0f1114, roughness: 0.35, metalness: 0.6 }))
  fob.visible = false
  if (bone.rHand) { bone.rHand.add(fob); fob.scale.setScalar(1 / (k * bone.rHand.getWorldScale(new THREE.Vector3()).x || 1)) }

  // clip root motion would fight the simulation's placement: strip hip translation tracks (before binding)
  for (const c of gltf.animations) c.tracks = c.tracks.filter((t) => !(/hips|pelvis/i.test(t.name) && t.name.endsWith('.position')))
  const mixer = new THREE.AnimationMixer(model)
  const clip = (re: RegExp) => gltf.animations.find((a) => re.test(a.name)) ?? null
  const actions = {
    idle: clip(/idle|stand|breath/i), walk: clip(/walk/i), crouch: clip(/crouch|pick|lift|bend/i),
  }
  const act = Object.fromEntries(Object.entries(actions).filter(([, c]) => c).map(([n, c]) => {
    const a = mixer.clipAction(c!); a.play(); a.setEffectiveWeight(0); return [n, a]
  })) as Record<string, THREE.AnimationAction>

  let lastPhase = 0, last = performance.now()
  const apply = (p: Pose) => {
    root.position.copy(p.pos)
    root.rotation.y = p.yaw
    const now = performance.now(); const dt = Math.min(0.05, (now - last) / 1000); last = now
    posed.forEach((b, i) => b.quaternion.copy(rest[i]))
    // blend clips: walk by walk weight (time follows the stride), crouch by bend, idle the rest
    const wWalk = act.walk ? p.walk : 0
    const wCrouch = act.crouch ? Math.min(1, p.bend * 1.2) : 0
    if (act.walk) { act.walk.setEffectiveWeight(wWalk); act.walk.setEffectiveTimeScale(p.walk > 0.01 ? Math.max(0.2, Math.abs(p.walkPhase - lastPhase) / Math.max(dt, 1e-3) / (Math.PI * 2) * 1.0) : 0) }
    if (act.crouch) { act.crouch.setEffectiveWeight(wCrouch); act.crouch.setEffectiveTimeScale(0); act.crouch.time = (act.crouch.getClip().duration || 1) * 0.5 * Math.min(1, p.bend) }
    if (act.idle) act.idle.setEffectiveWeight(Math.max(0, 1 - wWalk - wCrouch))
    lastPhase = p.walkPhase
    mixer.update(dt)
    root.updateMatrixWorld(true)
    // lean / slump / bend without a crouch clip: bend the spine forward about the figure's right axis
    const lean = p.lean + p.slump * 0.15 + (act.crouch ? 0.25 : 0.7) * p.bend
    const sp = bone.spine ?? bone.chest
    if (sp && lean) {
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()))
      const q = new THREE.Quaternion().setFromAxisAngle(right, lean)
      const world = sp.getWorldQuaternion(new THREE.Quaternion())
      const parentW = sp.parent ? sp.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion()
      sp.quaternion.copy(parentW.invert().multiply(q.multiply(world)))
      sp.updateWorldMatrix(false, true)
    }
    // head look
    if (p.look && bone.head) {
      // turn the head (in world space) from the body's facing towards the look target, limited
      const hd = bone.head
      const hp = hd.getWorldPosition(new THREE.Vector3())
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()))
      const want = p.look.clone().sub(hp).normalize()
      const delta = new THREE.Quaternion().setFromUnitVectors(fwd, fwd.clone().lerp(want, 0.6).normalize())
      const world = hd.getWorldQuaternion(new THREE.Quaternion())
      const parentW = hd.parent ? hd.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion()
      hd.quaternion.copy(parentW.invert().multiply(delta.multiply(world)))
      hd.updateWorldMatrix(false, true)
    }
    // arms: world-space IK towards the hand targets, elbows down/back/out
    const pole = (s: number) => root.localToWorld(new THREE.Vector3(s * 0.6, 0.6, -0.6))
    const arm = (s: number, up: THREE.Object3D | null, fore: THREE.Object3D | null, hand: THREE.Object3D | null, target: THREE.Vector3 | null, w: number) => {
      if (!up || !fore || !hand) return
      if (!armsRaised) { if (target) twoBone(up, fore, hand, target, pole(s), w); return }
      // T/A-pose rig without arm animation: the free hand hangs by the hip (swinging with the stride), and is
      // blended towards the real target by the hand weight — always solved, so the arm never stays in T-pose
      const sh = root.worldToLocal(up.getWorldPosition(new THREE.Vector3()))
      const swing = p.walk * 0.14 * Math.sin(p.walkPhase) * s
      const hang = root.localToWorld(new THREE.Vector3(sh.x + s * 0.05, sh.y - armLen * 0.97, sh.z + 0.03 + swing))
      twoBone(up, fore, hand, target && w > 0 ? hang.lerp(target, Math.min(1, w)) : hang, pole(s), 1)
    }
    arm(1, bone.lUp, bone.lFore, bone.lHand, p.handL, p.wL)
    arm(-1, bone.rUp, bone.rFore, bone.rHand, p.handR, p.wR)
    fob.visible = p.fob
  }

  return {
    root,
    apply,
    chestFront: chestFrontOf,
    dispose() {
      mixer.stopAllAction()
      root.traverse((o) => {
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
        mats.forEach((x) => { Object.values(x).forEach((v) => { if ((v as THREE.Texture)?.isTexture) (v as THREE.Texture).dispose() }); x.dispose() })
      })
    },
  }
}
