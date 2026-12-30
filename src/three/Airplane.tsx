import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { sceneState } from '../lib/scene-state'
import { Smoke } from './Smoke'

const WHITE = '#f3f2ee'
const GREY = '#cfd1d6'
const GRAPHITE = '#2b2c33'
const DARK = '#15161b'
const ACCENT = '#2141b8'

/* ---------- geometry: nose towards +x, wings along z, up is y ---------- */

const NOSE = 2.05
const TAIL = -2.12

/** Fuselage radius along its length, nose to tail. */
const HULL: [number, number][] = [
  [2.05, 0], [2.035, 0.035], [1.98, 0.08], [1.87, 0.128], [1.7, 0.168], [1.48, 0.192], [1.2, 0.2],
  [0.4, 0.2], [-0.4, 0.2], [-0.9, 0.198], [-1.2, 0.182], [-1.5, 0.148], [-1.8, 0.1], [-2.02, 0.056], [-2.1, 0.03], [TAIL, 0],
]

function hullGeometry() {
  const curve = new THREE.CatmullRomCurve3(HULL.map(([x, r]) => new THREE.Vector3(x, r, 0)), false, 'centripetal')
  // Tail first: LatheGeometry only faces outwards when its points run upwards.
  const pts = curve.getPoints(90).map((p) => new THREE.Vector2(Math.max(0, p.y), p.x)).reverse()
  const g = new THREE.LatheGeometry(pts, 48)
  g.rotateZ(-Math.PI / 2)
  const pos = g.attributes.position
  const uv = g.attributes.uv
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    // The nose dips a little and the tail sweeps up, as on the real thing.
    let y = pos.getY(i)
    if (x < -0.9) y += Math.pow((-0.9 - x) / 1.2, 1.6) * 0.1
    if (x > 1.45) y -= Math.pow((x - 1.45) / 0.6, 2) * 0.04
    pos.setY(i, y)
    // u runs tail to nose; v runs around the body.
    uv.setXY(i, (x - TAIL) / (NOSE - TAIL), uv.getX(i))
  }
  g.computeVertexNormals()
  return g
}

/** Paint for the fuselage: windows, doors, cockpit glass, belly and the coloured tail. */
function hullTexture(accent: string) {
  const W = 2048
  const H = 512
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d')!
  const X = (x: number) => ((x - TAIL) / (NOSE - TAIL)) * W
  g.fillStyle = WHITE
  g.fillRect(0, 0, W, H)
  // The belly is centred three quarters of the way down the canvas, the roof one quarter.
  g.fillStyle = '#b4b8c2'
  g.fillRect(0, H * 0.64, W, H * 0.22)
  // tail colour, on a slant
  g.fillStyle = accent
  g.beginPath()
  g.moveTo(0, 0); g.lineTo(X(-1.42), 0); g.lineTo(X(-1.12), H * 0.25); g.lineTo(X(-1.42), H * 0.5)
  g.lineTo(X(-1.72), H * 0.75); g.lineTo(X(-1.42), H); g.lineTo(0, H)
  g.closePath()
  g.fill()

  for (const [row, up] of [[0.03, 1], [0.47, -1]] as const) {
    const y = row * H
    g.fillStyle = DARK
    for (let x = -1.2; x < 1.52; x += 0.052) {
      if (Math.abs(x - 0.95) < 0.05 || Math.abs(x + 0.35) < 0.05) continue
      g.beginPath(); g.roundRect(X(x), y - 4, 11, 8, 4); g.fill()
    }
    g.strokeStyle = '#9a9da8'
    g.lineWidth = 2
    for (const x of [1.58, 0.95, -0.35, -1.3]) g.strokeRect(X(x) - 10, y - 14, 20, 30)
    // The two sides are mirror images on the canvas, so each needs its own flip to read correctly.
    g.save()
    g.translate(X(1.2), y + up * 34)
    g.scale(up, -up)
    g.fillStyle = accent
    g.font = '600 34px "Geist Variable", Helvetica, sans-serif'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('NEOGEN AIR', 0, 0)
    g.restore()
  }
  // cockpit glass
  g.fillStyle = DARK
  for (const [a, b] of [[0.1, 0.17], [0.18, 0.245], [0.255, 0.32], [0.33, 0.4]]) {
    g.beginPath(); g.roundRect(X(1.77), a * H, X(1.885) - X(1.77), (b - a) * H, 8); g.fill()
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

type Section = { at: number; lead: number; chord: number; thick: number; lift: number }
const FOIL: [number, number][] = [
  [0, 0], [0.02, 0.32], [0.1, 0.72], [0.28, 1], [0.5, 0.86], [0.75, 0.46], [1, 0.03],
  [0.75, -0.2], [0.5, -0.42], [0.28, -0.52], [0.1, -0.4], [0.02, -0.2],
]

/** Skins an aerofoil between sections. `sign` mirrors it; `upright` stands it up as a fin. */
function foilGeometry(sections: Section[], sign: 1 | -1 = 1, upright = false) {
  const n = FOIL.length
  const pos: number[] = []
  const idx: number[] = []
  for (const s of sections)
    for (const [cx, cy] of FOIL) {
      const x = s.lead - cx * s.chord
      const t = (cy * s.thick) / 1.5
      if (upright) pos.push(x, s.at, t)
      else pos.push(x, s.lift + t, sign * s.at)
    }
  for (let k = 0; k < sections.length - 1; k++)
    for (let i = 0; i < n; i++) {
      const a = k * n + i
      const b = k * n + ((i + 1) % n)
      if (sign === 1) idx.push(a, b, a + n, b, b + n, a + n)
      else idx.push(a, a + n, b, b, a + n, b + n)
    }
  const last = (sections.length - 1) * n
  for (let i = 1; i < n - 1; i++) idx.push(last, last + i, last + i + 1)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

const WING: Section[] = [
  { at: 0.08, lead: 0.68, chord: 1.02, thick: 0.13, lift: -0.11 },
  { at: 0.62, lead: 0.26, chord: 0.58, thick: 0.07, lift: -0.06 },
  { at: 1.25, lead: -0.2, chord: 0.38, thick: 0.04, lift: 0.01 },
  { at: 1.78, lead: -0.6, chord: 0.22, thick: 0.02, lift: 0.08 },
  { at: 2.02, lead: -0.88, chord: 0.05, thick: 0.006, lift: 0.115 },
]
const STAB: Section[] = [
  { at: 0.03, lead: -1.5, chord: 0.46, thick: 0.05, lift: 0.1 },
  { at: 0.76, lead: -1.98, chord: 0.17, thick: 0.015, lift: 0.17 },
]
const FIN: Section[] = [
  { at: 0.1, lead: -1.2, chord: 0.78, thick: 0.07, lift: 0 },
  { at: 0.3, lead: -1.42, chord: 0.6, thick: 0.06, lift: 0 },
  { at: 0.92, lead: -1.92, chord: 0.26, thick: 0.025, lift: 0 },
]

/** Engine shell: round the intake lip, along the cowl, and into the exhaust cone. */
const nacelle = () => {
  const pts = [[0.1, 0.18], [0.112, 0.26], [0.122, 0.29], [0.134, 0.28], [0.143, 0.18], [0.14, 0], [0.118, -0.16], [0.1, -0.2], [0.075, -0.19], [0.05, -0.28], [0.012, -0.35], [0, -0.355]]
  const g = new THREE.LatheGeometry(pts.map(([r, x]) => new THREE.Vector2(r, x)).reverse(), 32)
  g.rotateZ(-Math.PI / 2)
  return g
}
const ENGINE = { x: 0.34, y: -0.23, z: 0.64 }

function Engine({ side, shell }: { side: 1 | -1; shell: THREE.BufferGeometry }) {
  const fan = useRef<THREE.Group>(null!)
  useFrame((_, dt) => { if (!sceneState.reducedMotion) fan.current.rotation.x += dt * 14 })
  return (
    <group position={[ENGINE.x, ENGINE.y, side * ENGINE.z]}>
      <mesh geometry={shell}>
        <meshStandardMaterial color={GREY} roughness={0.28} metalness={0.45} side={THREE.DoubleSide} />
      </mesh>
      <group ref={fan} position={[0.19, 0, 0]}>
        <mesh rotation={[0, Math.PI / 2, 0]}>
          <circleGeometry args={[0.108, 28]} />
          <meshStandardMaterial color={DARK} roughness={0.7} />
        </mesh>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <mesh key={i} position={[0.004, 0, 0]} rotation={[(i * Math.PI) / 6, 0, 0]}>
            <boxGeometry args={[0.004, 0.2, 0.012]} />
            <meshStandardMaterial color="#6d707c" roughness={0.4} metalness={0.6} />
          </mesh>
        ))}
        <mesh position={[0.012, 0, 0]} scale={[1.5, 1, 1]}>
          <sphereGeometry args={[0.028, 14, 10]} />
          <meshStandardMaterial color={GREY} roughness={0.4} />
        </mesh>
      </group>
      {/* pylon */}
      <mesh position={[-0.08, 0.15, 0]} rotation={[0, 0, 0.12]}>
        <boxGeometry args={[0.36, 0.09, 0.03]} />
        <meshStandardMaterial color={GREY} roughness={0.5} />
      </mesh>
    </group>
  )
}

/* ---------- flight path ---------- */

/**
 * The route in fractions of the viewport, from first sight to climbing out.
 * Desktop keeps to the open space right of the boarding pass. By the time the section
 * locks in place (LOCK) the whole aircraft is on show, and it only leaves at the very end.
 */
const ROUTE = {
  desktop: [[0.09, -0.44], [0.15, -0.23], [0.205, -0.09], [0.24, -0.01], [0.275, 0.07], [0.33, 0.18], [0.5, 0.52]],
  // Upright tablets have no room beside the pass, so it crosses the open sky above the heading.
  tablet: [[-0.6, 0.27], [-0.34, 0.3], [-0.06, 0.335], [0.06, 0.35], [0.18, 0.365], [0.36, 0.4], [0.75, 0.5]],
  phone: [[-0.5, -0.36], [-0.3, -0.25], [-0.13, -0.13], [0, -0.03], [0.13, 0.08], [0.3, 0.22], [0.62, 0.48]],
}
const LOCK = 0.34

type Flight = { curve: THREE.CatmullRomCurve3; scale: number }
const tan = new THREE.Vector3()

/** Places `g` where the aircraft is at `q` (0..1) along the route. */
function pose(g: THREE.Object3D, f: Flight, q: number) {
  f.curve.getPoint(q, g.position)
  f.curve.getTangent(q, tan)
  const turn = Math.sin(Math.PI * q)
  g.scale.setScalar(f.scale)
  g.rotation.set(0.24 + turn * 0.24, -0.5 + turn * 0.16, Math.atan2(tan.y, tan.x) * 0.72, 'ZYX')
}

const PUFFS = 170

type Props = { mobile: boolean; dark: boolean }

/** A twin-engine airliner that climbs across the chapter as it scrolls, laying smoke as it goes. */
export function Airplane({ mobile, dark }: Props) {
  const rig = useRef<THREE.Group>(null!)
  const beacon = useRef<THREE.Mesh>(null!)
  const strobes = useRef<(THREE.Mesh | null)[]>([])
  const accent = dark ? '#6f8bff' : ACCENT
  const width = useThree((s) => s.viewport.width)
  const height = useThree((s) => s.viewport.height)

  const geo = useMemo(
    () => ({
      hull: hullGeometry(),
      wingL: foilGeometry(WING, 1),
      wingR: foilGeometry(WING, -1),
      stabL: foilGeometry(STAB, 1),
      stabR: foilGeometry(STAB, -1),
      fin: foilGeometry(FIN, 1, true),
      shell: nacelle(),
    }),
    [],
  )
  useEffect(() => () => Object.values(geo).forEach((g) => g.dispose()), [geo])
  const paint = useMemo(() => hullTexture(accent), [accent])
  useEffect(() => () => paint.dispose(), [paint])

  const flight = useMemo<Flight>(() => {
    const upright = !mobile && width < height
    const route = mobile ? ROUTE.phone : upright ? ROUTE.tablet : ROUTE.desktop
    // On squarer screens the pass reaches further across; keep clear of it.
    const nudge = !mobile && !upright && width < height * 1.45 ? 0.035 : 0
    const pts = route.map(([x, y]) => new THREE.Vector3((x + nudge) * width, y * height, 0))
    return {
      curve: new THREE.CatmullRomCurve3(pts, false, 'centripetal'),
      scale: mobile ? Math.min(0.62, width / 6.4) : upright ? width / 7.4 : Math.min(1.02, width / 11.5, height / 5.6),
    }
  }, [mobile, width, height])

  // Smoke stays where it was laid, so each puff's birthplace is worked out once per layout.
  const births = useMemo(() => {
    const o = new THREE.Object3D()
    const v = new THREE.Vector3()
    const at = new Float32Array(PUFFS * 2 * 3)
    const when = new Float32Array(PUFFS * 2)
    for (let i = 0; i < PUFFS; i++) {
      const q = i / (PUFFS - 1)
      pose(o, flight, q)
      o.updateMatrix()
      for (const side of [0, 1]) {
        v.set(ENGINE.x - 0.42, ENGINE.y, (side ? 1 : -1) * ENGINE.z).applyMatrix4(o.matrix)
        v.toArray(at, (i * 2 + side) * 3)
        when[i * 2 + side] = q
      }
    }
    return { at, when }
  }, [flight])

  const live = useRef({ q: -1, thrust: 0 }).current

  useFrame((state, dt) => {
    const t = state.clock.elapsedTime
    const reduced = sceneState.reducedMotion
    const target = mobile
      ? sceneState.flightProgress
      : sceneState.flightEnter * LOCK + sceneState.flightProgress * (1 - LOCK)
    const before = live.q < 0 ? target : live.q
    live.q = live.q < 0 || reduced ? target : THREE.MathUtils.damp(live.q, target, 4.5, dt)
    // Scrolling opens the throttle; the smoke reads this to thicken and churn.
    const speed = Math.min(1, (Math.abs(live.q - before) / Math.max(dt, 0.001)) * 2.6)
    live.thrust = THREE.MathUtils.damp(live.thrust, speed, speed > live.thrust ? 7 : 1.1, dt)

    const g = rig.current
    pose(g, flight, THREE.MathUtils.clamp(live.q, 0, 1))
    if (!reduced) {
      g.position.y += Math.sin(t * 1.3) * 0.025 * flight.scale
      g.rotation.x += Math.sin(t * 0.8) * 0.02
    }

    // Lights: red beacon slow, white strobes double-flash.
    ;(beacon.current.material as THREE.MeshStandardMaterial).emissiveIntensity = !reduced && (t * 1.2) % 1 < 0.15 ? 6 : 0.4
    const s = (t * 1.5) % 1
    const flash = !reduced && (s < 0.05 || (s > 0.12 && s < 0.17)) ? 8 : 0
    for (const m of strobes.current) if (m) (m.material as THREE.MeshStandardMaterial).emissiveIntensity = flash
  })

  return (
    <>
      <Smoke births={births} live={live} scale={flight.scale} dark={dark} />
      <group ref={rig}>
        <mesh geometry={geo.hull}>
          <meshStandardMaterial map={paint} roughness={0.32} metalness={0.08} />
        </mesh>
        {[geo.wingL, geo.wingR, geo.stabL, geo.stabR].map((g) => (
          <mesh key={g.uuid} geometry={g}>
            <meshStandardMaterial color={GREY} roughness={0.38} metalness={0.2} side={THREE.DoubleSide} />
          </mesh>
        ))}
        {/* wing box under the belly */}
        <mesh position={[0.12, -0.13, 0]} scale={[0.72, 0.1, 0.2]}>
          <sphereGeometry args={[1, 28, 16]} />
          <meshStandardMaterial color="#b4b8c2" roughness={0.45} />
        </mesh>
        <mesh geometry={geo.fin}>
          <meshStandardMaterial color={accent} roughness={0.4} side={THREE.DoubleSide} />
        </mesh>
        <Engine side={1} shell={geo.shell} />
        <Engine side={-1} shell={geo.shell} />
        <mesh ref={beacon} position={[-0.1, 0.205, 0]}>
          <sphereGeometry args={[0.016, 10, 8]} />
          <meshStandardMaterial color="#ff3b30" emissive="#ff3b30" emissiveIntensity={0.4} />
        </mesh>
        {([1, -1] as const).map((side, i) => (
          <mesh key={side} ref={(m) => { strobes.current[i] = m }} position={[-0.9, 0.115, side * 2.0]}>
            <sphereGeometry args={[0.014, 8, 6]} />
            <meshStandardMaterial color={GRAPHITE} emissive="#ffffff" emissiveIntensity={0} />
          </mesh>
        ))}
      </group>
    </>
  )
}
