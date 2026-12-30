import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { measureAtOnce, prefersReducedMotion } from '../lib/scene-state'
import { useIsMobile } from '../lib/useMedia'
import { useNearViewport } from '../lib/useNearViewport'

/** The canvas is this much larger than the photo, so points have somewhere to fly in from. */
const BLEED = 1.32
/** How far the nearest part of the picture stands off the card, in world units. */
const RELIEF = 0.17
const BUILD_SECONDS = 2.6

// Shared by the photo and the points, so a point always leaves exactly the spot the photo dissolves at.
const common = /* glsl */ `
  uniform sampler2D uDepth;
  uniform vec2 uTexScale;
  uniform vec2 uTexOffset;
  uniform vec2 uMouse;
  uniform float uTime;
  uniform float uBuild;
  uniform float uTouch;
  uniform float uRelief;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  vec2 texUv(vec2 uv) { return uv * uTexScale + uTexOffset; }

  // 0 = still scattered, 1 = settled. Sweeps up from the bottom left with a ragged edge.
  float settled(vec2 uv) {
    float delay = (uv.x * 0.35 + uv.y * 0.65) * 0.42 + noise(uv * 7.0) * 0.16;
    return smoothstep(0.0, 1.0, clamp((uBuild - delay) / 0.42, 0.0, 1.0));
  }
  // 0..1, how much the pointer has lifted this spot off the picture.
  float lifted(vec2 uv) {
    vec2 d = (uv - uMouse) * vec2(0.8, 1.0);
    float n = noise(uv * 11.0 + uTime * 0.25);
    return clamp(uTouch * exp(-dot(d, d) * 60.0) * (0.75 + n * 0.7), 0.0, 1.0);
  }
  // The relief flattens out towards the frame, so the card keeps straight edges.
  float relief(vec2 uv) {
    vec2 e = smoothstep(vec2(0.0), vec2(0.13), uv) * smoothstep(vec2(0.0), vec2(0.13), 1.0 - uv);
    return texture2D(uDepth, texUv(uv)).r * e.x * e.y * uRelief;
  }
`

const photoVertex = /* glsl */ `
  varying vec2 vUv;
  ${common}
  void main() {
    vUv = uv;
    vec3 p = position;
    p.z += relief(uv);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`

const photoFragment = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uTex;
  uniform vec2 uSize;
  uniform float uHover;
  uniform float uEdge;
  ${common}

  float rrect(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    // Measured in world units so the corners stay round whatever the aspect ratio.
    float sd = rrect((vUv - 0.5) * uSize, uSize * 0.5, 0.035);
    float px = fwidth(sd);
    float shape = 1.0 - smoothstep(-px, px * 0.25, sd);

    // Brushing never fully clears the photo; the points rise off a dimmed version of it.
    float solid = smoothstep(0.86, 1.0, settled(vUv)) * (1.0 - 0.62 * smoothstep(0.12, 0.7, lifted(vUv)));
    float a = shape * solid;
    if (a < 0.004) discard;

    vec3 col = texture2D(uTex, texUv(vUv)).rgb;
    // A soft highlight that slides across the surface with the pointer, and a hairline edge.
    float glare = pow(max(0.0, 1.0 - length((vUv - uMouse) * vec2(0.8, 1.0)) * 1.3), 2.5);
    col += glare * 0.045 * uHover;
    col += (1.0 - smoothstep(0.0, px * 1.6, abs(sd + px))) * uEdge;

    gl_FragColor = vec4(col, a);
    #include <colorspace_fragment>
  }
`

const pointVertex = /* glsl */ `
  attribute vec4 aSeed;
  varying vec3 vCol;
  varying float vA;
  uniform sampler2D uTex;
  uniform float uPx;
  uniform float uCell;
  ${common}

  void main() {
    float s = settled(uv);
    float l = lifted(uv);
    float away = 1.0 - s;

    vec3 p = position;
    p.z += relief(uv);

    // Arriving: each point spirals in from its own spot in a loose cloud around the frame.
    float ang = aSeed.x * 6.2832 + away * 2.4;
    vec3 cloud = vec3(cos(ang), sin(ang), (aSeed.y - 0.5) * 2.2) * (0.16 + aSeed.z * 0.42);
    cloud.xy += vec2(-0.12, -0.2);
    p += cloud * away * away;
    p.xy += vec2(sin(uTime * 0.9 + aSeed.w * 6.28), cos(uTime * 0.8 + aSeed.x * 6.28)) * 0.02 * away;

    // Touched: points float up towards the viewer and open out around the pointer.
    vec2 dir = uv - uMouse;
    p.z += l * (0.04 + aSeed.y * 0.26);
    p.xy += dir * l * (0.1 + aSeed.z * 0.35);
    p.xy += vec2(sin(uTime * 1.6 + aSeed.x * 6.28), cos(uTime * 1.4 + aSeed.w * 6.28)) * 0.012 * l;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    vec3 c = texture2D(uTex, texUv(uv)).rgb;
    float lum = dot(c, vec3(0.299, 0.587, 0.114));
    vCol = c * 1.12;
    float solid = smoothstep(0.86, 1.0, s) * (1.0 - smoothstep(0.12, 0.7, l));
    vA = smoothstep(0.0, 0.3, s) * (1.0 - solid);
    gl_PointSize = vA < 0.004 ? 0.0 : uCell * uPx / -mv.z * (0.62 + sqrt(lum) * 0.75);
  }
`

const pointFragment = /* glsl */ `
  varying vec3 vCol;
  varying float vA;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = (1.0 - smoothstep(0.38, 0.5, d)) * vA;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vCol, a);
    #include <colorspace_fragment>
  }
`

type SharedState = { px: number; py: number; hover: number; kick: number }

function loadTexture(src: string, srgb: boolean) {
  return new Promise<THREE.Texture>((resolve, reject) => {
    new THREE.TextureLoader().load(
      src,
      (t) => {
        if (srgb) t.colorSpace = THREE.SRGBColorSpace
        t.minFilter = THREE.LinearFilter
        t.generateMipmaps = false
        resolve(t)
      },
      undefined,
      reject,
    )
  })
}

let webgl: boolean | null = null
function hasWebGL() {
  if (webgl === null) {
    const gl = document.createElement('canvas').getContext('webgl2')
    webgl = !!gl
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return webgl
}

type PictureProps = { src: string; depth: string; focus: number; state: SharedState; onBuilt: () => void; onFail: () => void }

/** The photo as a relief surface, plus the points it is assembled from and dissolves into. */
function Picture({ src, depth, focus, state, onBuilt, onFail }: PictureProps) {
  const group = useRef<THREE.Group>(null!)
  const { viewport, size, camera } = useThree()
  const mobile = useIsMobile()
  const reduced = useMemo(() => prefersReducedMotion(), [])
  const [ready, setReady] = useState(false)

  const w = viewport.width / BLEED
  const h = viewport.height / BLEED

  const uniforms = useMemo(
    () => ({
      uTex: { value: null as THREE.Texture | null },
      uDepth: { value: null as THREE.Texture | null },
      uTexScale: { value: new THREE.Vector2(1, 1) },
      uTexOffset: { value: new THREE.Vector2(0, 0) },
      uMouse: { value: new THREE.Vector2(0.5, 0.5) },
      uSize: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 },
      uBuild: { value: reduced ? 1 : 0 },
      uTouch: { value: 0 },
      uHover: { value: 0 },
      uRelief: { value: RELIEF },
      uEdge: { value: 0.09 },
      uPx: { value: 1000 },
      uCell: { value: 0.01 },
    }),
    [reduced],
  )

  const [photo, points] = useMemo(() => {
    const base = { uniforms, transparent: true, depthWrite: false, depthTest: false }
    return [
      new THREE.ShaderMaterial({ ...base, vertexShader: photoVertex, fragmentShader: photoFragment }),
      new THREE.ShaderMaterial({ ...base, vertexShader: pointVertex, fragmentShader: pointFragment }),
    ]
  }, [uniforms])
  useEffect(() => () => { photo.dispose(); points.dispose() }, [photo, points])

  const cols = mobile ? 104 : 160
  const cloud = useMemo(() => {
    const rows = Math.round((cols * h) / w)
    const n = cols * rows
    const pos = new Float32Array(n * 3)
    const uv = new Float32Array(n * 2)
    const seed = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) {
      const u = ((i % cols) + 0.5) / cols
      const v = (Math.floor(i / cols) + 0.5) / rows
      pos[i * 3] = (u - 0.5) * w
      pos[i * 3 + 1] = (v - 0.5) * h
      uv[i * 2] = u
      uv[i * 2 + 1] = v
      for (let k = 0; k < 4; k++) seed[i * 4 + k] = Math.random()
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4))
    return g
  }, [cols, w, h])
  useEffect(() => () => cloud.dispose(), [cloud])

  useEffect(() => {
    let alive = true
    let loaded: THREE.Texture[] = []
    Promise.all([loadTexture(src, true), loadTexture(depth, false)])
      .then((t) => {
        if (!alive) { t.forEach((x) => x.dispose()); return }
        loaded = t
        uniforms.uTex.value = t[0]
        uniforms.uDepth.value = t[1]
        setReady(true)
      })
      .catch(() => { if (alive) onFail() })
    return () => { alive = false; loaded.forEach((x) => x.dispose()) }
  }, [src, depth, uniforms, onFail])

  useEffect(() => {
    // The source photo is square. Cover-fit it, sliding the crop to `focus` (0 = left, 1 = right).
    const sx = Math.min(1, w / h)
    uniforms.uTexScale.value.set(sx, 1)
    uniforms.uTexOffset.value.set((1 - sx) * focus, 0)
    uniforms.uSize.value.set(w, h)
    uniforms.uCell.value = w / cols
  }, [w, h, cols, focus, uniforms])

  const sm = useRef({ x: 0, y: 0, hover: 0, touch: 0, mx: 0.5, my: 0.5, t: 0, build: reduced ? 1 : 0, told: false })

  useFrame((s, rawDt) => {
    if (!ready) return
    const dt = Math.min(rawDt, 0.05)
    const v = sm.current
    v.t += dt
    if (v.build < 1) v.build = Math.min(1, v.build + dt / BUILD_SECONDS)
    if (v.build >= 0.8 && !v.told) { v.told = true; onBuilt() }

    const k = 1 - Math.exp(-dt * 5)
    v.x += (state.px - v.x) * k
    v.y += (state.py - v.y) * k
    v.hover += (state.hover - v.hover) * k
    const follow = 1 - Math.exp(-dt * 11)
    v.mx += ((state.px + 1) / 2 - v.mx) * follow
    v.my += ((1 - state.py) / 2 - v.my) * follow
    // Pointer movement feeds the lift, and it settles again on its own.
    v.touch = Math.min(1, v.touch + state.kick) * Math.exp(-dt * 1.5)
    state.kick = 0

    uniforms.uTime.value = v.t
    uniforms.uBuild.value = v.build
    uniforms.uHover.value = v.hover
    uniforms.uTouch.value = reduced ? 0 : v.touch
    uniforms.uMouse.value.set(v.mx, v.my)
    const fov = ((camera as THREE.PerspectiveCamera).fov * Math.PI) / 180
    uniforms.uPx.value = (size.height * s.gl.getPixelRatio()) / (2 * Math.tan(fov / 2))

    if (reduced) return
    const idle = 1 - v.hover * 0.7
    group.current.rotation.y = v.x * 0.24 + Math.sin(v.t * 0.55) * 0.075 * idle
    group.current.rotation.x = v.y * 0.16 + Math.cos(v.t * 0.43) * 0.04 * idle
  })

  if (!ready) return null
  return (
    <group ref={group}>
      <mesh material={photo} renderOrder={0} frustumCulled={false}>
        <planeGeometry args={[w, h, 96, 120]} />
      </mesh>
      {!reduced && <points geometry={cloud} material={points} renderOrder={1} frustumCulled={false} />}
    </group>
  )
}

type Props = { src: string; depth: string; alt: string; focus?: number }

/**
 * The portrait: a cloud of points that gathers into the photo when it scrolls into view.
 * The photo then stands in relief, tilts with the pointer, and breaks back into points where it is brushed.
 * Renders only while on screen.
 */
export default function Portrait({ src, depth, alt, focus = 1 }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(false)
  const [seen, setSeen] = useState(false)
  const [built, setBuilt] = useState(false)
  const [plain, setPlain] = useState(() => !hasWebGL())
  const [host, setHost] = useState<Element | null>(null)
  const near = useNearViewport(host)
  const state = useRef<SharedState>({ px: 0, py: 0, hover: 0, kick: 0 }).current

  const onBuilt = useCallback(() => setBuilt(true), [])
  const onFail = useCallback(() => setPlain(true), [])

  // Leaving the neighbourhood drops the canvas, so the next visit builds the picture again.
  useEffect(() => { if (!near) { setSeen(false); setBuilt(false) } }, [near])

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    setHost(el)
    const io = new IntersectionObserver(
      ([e]) => {
        setActive(e.isIntersecting)
        if (e.intersectionRatio >= 0.3) setSeen(true)
      },
      { threshold: [0, 0.3] },
    )
    io.observe(el)
    let lastX = 0, lastY = 0
    let rect = el.getBoundingClientRect()
    let stale = true
    const invalidate = () => { stale = true }
    window.addEventListener('scroll', invalidate, { passive: true })
    window.addEventListener('resize', invalidate, { passive: true })
    const enter = (e: PointerEvent) => { lastX = e.clientX; lastY = e.clientY; stale = true; state.hover = 1 }
    const move = (e: PointerEvent) => {
      // Measuring on every move forces a layout; refresh only after a scroll or resize.
      if (stale) { rect = el.getBoundingClientRect(); stale = false }
      state.px = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1))
      state.py = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1))
      state.hover = 1
      state.kick += Math.min(0.14, Math.hypot(e.clientX - lastX, e.clientY - lastY) * 0.005)
      lastX = e.clientX; lastY = e.clientY
    }
    const leave = () => { state.hover = 0; state.px = 0; state.py = 0 }
    el.addEventListener('pointerenter', enter)
    el.addEventListener('pointermove', move, { passive: true })
    el.addEventListener('pointerleave', leave)
    el.addEventListener('pointercancel', leave)
    return () => {
      io.disconnect()
      window.removeEventListener('scroll', invalidate)
      window.removeEventListener('resize', invalidate)
      el.removeEventListener('pointerenter', enter)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
      el.removeEventListener('pointercancel', leave)
    }
  }, [state])

  // No WebGL, or the files did not load: just show the photo.
  if (plain) return <img src={src} alt={alt} width={800} height={800} loading="lazy" decoding="async" />

  return (
    <div className={`portrait${built ? ' is-built' : ''}`} ref={wrap} role="img" aria-label={alt}>
      {near && (
        <div className="portrait-canvas" style={{ inset: `${((1 - BLEED) / 2) * 100}%` }}>
          <Canvas
            dpr={[1, 2]}
            resize={measureAtOnce}
            frameloop={active && seen ? 'always' : 'never'}
            camera={{ position: [0, 0, 3], fov: 30, near: 0.1, far: 10 }}
            gl={{ antialias: true, alpha: true, stencil: false, powerPreference: 'high-performance' }}
          >
            <Picture src={src} depth={depth} focus={focus} state={state} onBuilt={onBuilt} onFail={onFail} />
          </Canvas>
        </div>
      )}
    </div>
  )
}
