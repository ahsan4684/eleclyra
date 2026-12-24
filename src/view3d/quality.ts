/**
 * Graphics quality for the 3D view. Machines that draw WebGL on the CPU (no usable GPU) get a lighter pipeline:
 * 1x resolution, no antialiasing or shadow maps, plain PBR materials and a lower animation rate.
 * `?gfx=high` or `?gfx=low` in the address bar overrides the automatic choice.
 */

export type GfxQuality = 'high' | 'low';

export interface GfxProfile {
  quality: GfxQuality;
  dpr: number | [number, number];
  antialias: boolean;
  shadows: boolean;
  /** resolution of the generated reflection environment */
  envResolution: number;
  /** minimum time between animation frames while the simulation runs */
  frameIntervalMs: number;
}

export const GFX_PROFILES: Record<GfxQuality, GfxProfile> = {
  high: { quality: 'high', dpr: [1, 1.75], antialias: true, shadows: true, envResolution: 128, frameIntervalMs: 31 },
  low: { quality: 'low', dpr: 1, antialias: false, shadows: false, envResolution: 64, frameIntervalMs: 100 },
};

export function classifyRenderer(renderer: string): GfxQuality {
  return /swiftshader|llvmpipe|softpipe|software|basic render|mesa offscreen/i.test(renderer) ? 'low' : 'high';
}

/** `null` when this browser cannot create a WebGL context at all. */
export function detectGfx(search: string): GfxProfile | null {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
  if (!gl) return null;
  const forced = new URLSearchParams(search).get('gfx');
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return GFX_PROFILES[forced === 'high' || forced === 'low' ? forced : classifyRenderer(name)];
}
