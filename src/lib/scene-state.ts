// Shared, mutable state between the DOM (GSAP ScrollTrigger) and the Three.js scene.
// Kept as a plain object so the render loop can read it every frame without React re-renders.

export const sceneState = {
  /** 0 while the hero is fully in view, 1 once it has scrolled away. */
  heroProgress: 0,
  /** 0 when the top of the aviation chapter appears at the bottom of the screen, 1 when it locks in place. */
  flightEnter: 0,
  /** 0 when the aviation chapter locks, 1 when the plane has flown through it. */
  flightProgress: 0,
  /** Normalised pointer, -1..1 on both axes. */
  pointer: { x: 0, y: 0 },
  /** True when the OS asks for reduced motion. */
  reducedMotion: false,
}

/**
 * Pass to every <Canvas resize>. By default the canvas waits for a 50 ms pause in scrolling before it
 * measures itself, and it draws nothing until it has. A canvas that mounts mid-scroll would stay blank
 * for as long as the visitor keeps scrolling. These canvases take no pointer events, so their position
 * on the page never matters: measure at once, and ignore scrolling.
 */
export const measureAtOnce = { scroll: false, debounce: 0 }

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
