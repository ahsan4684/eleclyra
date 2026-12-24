import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { liveSimRef, useCircuitStore } from '../store/circuitStore.ts';

/**
 * Render on demand. The canvas only draws when React changes the scene, the camera moves, or this pump asks: at a
 * capped rate while the simulation runs (LEDs, motors, current beads), and once per new snapshot when it is paused
 * (single step, reset). A paused, untouched board costs nothing.
 *
 * The shadow map is likewise only redrawn after the circuit changes, plus a slow refresh for moving parts.
 */
export function FramePump({ intervalMs, shadows, scene }: { intervalMs: number; shadows: boolean; scene: unknown }) {
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);
  const shadowFrames = useRef(3);
  const shadowAt = useRef(0);

  useEffect(() => {
    let id = 0;
    let last = 0;
    let seen: unknown = null;
    const tick = (now: number) => {
      id = requestAnimationFrame(tick);
      const running = useCircuitStore.getState().running;
      const sim = liveSimRef.current;
      if (!running && sim === seen) return;
      if (now - last < intervalMs) return;
      last = now;
      seen = sim;
      invalidate();
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [intervalMs, invalidate]);

  useEffect(() => {
    if (!shadows) return;
    gl.shadowMap.autoUpdate = false;
    return () => {
      gl.shadowMap.autoUpdate = true;
    };
  }, [gl, shadows]);

  // a few frames, because parts finish building their geometry and textures just after they mount
  useEffect(() => {
    shadowFrames.current = 3;
    invalidate();
  }, [scene, invalidate]);

  useFrame(() => {
    const now = performance.now();
    if (shadowFrames.current > 0) {
      shadowFrames.current--;
      invalidate();
    } else if (now - shadowAt.current < 500 || !useCircuitStore.getState().running) return;
    shadowAt.current = now;
    if (shadows) gl.shadowMap.needsUpdate = true;
  });

  return null;
}
