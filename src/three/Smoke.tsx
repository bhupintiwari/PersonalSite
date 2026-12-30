import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { sceneState } from '../lib/scene-state'

const vertex = /* glsl */ `
  attribute vec3 aAt;
  attribute float aWhen;
  attribute vec4 aSeed;
  uniform float uQ;
  uniform float uTime;
  uniform float uThrust;
  uniform float uScale;
  varying vec2 vUv;
  varying float vA;
  varying float vLife;
  varying vec2 vSeed;

  void main() {
    // How long ago, in distance flown, the aircraft passed this spot.
    float life = (uQ - aWhen) / 0.62;
    vLife = clamp(life, 0.0, 1.0);
    vUv = uv;
    vSeed = aSeed.xy * 17.0;

    vec3 p = aAt;
    // Swirl: slow rolling loops that widen as the smoke ages, faster while the throttle is open.
    float roll = uTime * (0.35 + aSeed.x * 0.4) + aWhen * 26.0 + aSeed.y * 1.6;
    float spread = pow(vLife, 0.85) * uScale;
    p.x += sin(roll) * 0.2 * spread;
    p.y += cos(roll * 0.9) * 0.24 * spread;
    p.xy += (aSeed.zw - 0.5) * (0.05 + 0.5 * vLife) * uScale;
    // It sinks and is pushed back, more so in the wash of a fast pass.
    p.xy += vec2(-0.32, -0.26) * spread * (0.7 + uThrust * 0.8);

    float size = mix(0.13, 1.25, pow(vLife, 0.7)) * (0.8 + aSeed.z * 0.5) * (1.0 + uThrust * 0.22) * uScale;
    float ang = aSeed.w * 6.2832 + (aSeed.x - 0.5) * (uTime * 0.5 + vLife * 3.0);
    vec2 corner = mat2(cos(ang), sin(ang), -sin(ang), cos(ang)) * position.xy * size;

    float born = smoothstep(0.0, 0.035, life);
    float gone = pow(1.0 - vLife, 1.6);
    vA = life <= 0.0 ? 0.0 : born * gone * mix(0.5, 1.0, uThrust);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    mv.xy += vA > 0.002 ? corner : vec2(0.0);
    gl_Position = projectionMatrix * mv;
  }
`

const fragment = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform vec3 uLit;
  uniform vec3 uShade;
  varying vec2 vUv;
  varying float vA;
  varying float vLife;
  varying vec2 vSeed;

  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }

  void main() {
    if (vA < 0.003) discard;
    vec2 c = vUv - 0.5;
    float d = length(c) * 2.0;
    // Billows: two layers of noise drifting through a round falloff, eating further in with age.
    float n = noise(vUv * 3.0 + vSeed + uTime * 0.18) * 0.62 + noise(vUv * 6.5 - vSeed - uTime * 0.27) * 0.38;
    float body = smoothstep(1.0, 0.1, d + (n - 0.5) * (0.5 + vLife * 0.7));
    float a = body * (0.45 + n * 0.75) * vA * uOpacity;
    if (a < 0.003) discard;
    gl_FragColor = vec4(mix(uShade, uLit, clamp(n * 1.25 - 0.1, 0.0, 1.0)), a);
    #include <colorspace_fragment>
  }
`

type Props = {
  births: { at: Float32Array; when: Float32Array }
  live: { q: number; thrust: number }
  scale: number
  dark: boolean
}

/**
 * Engine smoke. Every puff belongs to a fixed spot on the route: it appears as the aircraft passes,
 * then rolls, widens and thins with distance. Scrolling lays more of it, scrolling back takes it up again.
 */
export function Smoke({ births, live, scale, dark }: Props) {
  const geometry = useMemo(() => {
    const n = births.when.length
    const plane = new THREE.PlaneGeometry(1, 1)
    const g = new THREE.InstancedBufferGeometry()
    g.index = plane.index
    g.setAttribute('position', plane.attributes.position)
    g.setAttribute('uv', plane.attributes.uv)
    const seed = new Float32Array(n * 4).map(() => Math.random())
    g.setAttribute('aAt', new THREE.InstancedBufferAttribute(births.at, 3))
    g.setAttribute('aWhen', new THREE.InstancedBufferAttribute(births.when, 1))
    g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4))
    g.instanceCount = n
    return g
  }, [births])
  useEffect(() => () => geometry.dispose(), [geometry])

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uQ: { value: 0 },
          uTime: { value: 0 },
          uThrust: { value: 0 },
          uScale: { value: 1 },
          uOpacity: { value: 0.3 },
          uLit: { value: new THREE.Color() },
          uShade: { value: new THREE.Color() },
        },
      }),
    [],
  )
  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    const u = material.uniforms
    u.uLit.value.set(dark ? '#e6ebfb' : '#c3c7d1')
    u.uShade.value.set(dark ? '#7f88a6' : '#7d8392')
    u.uOpacity.value = dark ? 0.26 : 0.3
    u.uScale.value = scale
  }, [material, dark, scale])

  useFrame((_, dt) => {
    const u = material.uniforms
    u.uQ.value = live.q
    u.uThrust.value = live.thrust
    // Time runs faster under thrust, so the billows visibly boil while you scroll and drift when you stop.
    if (!sceneState.reducedMotion) u.uTime.value += Math.min(dt, 0.05) * (0.6 + live.thrust * 3.2)
  })

  return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={-1} />
}
