/**
 * Central, auditable resource limits for every untrusted-input path
 * (file import, drag & drop, localStorage restore, script sandbox, remote responses).
 *
 * Raising a limit here is a security decision: each value bounds memory / CPU that a hostile
 * `.circuit.json`, `.ic.json`, firmware image, script or remote response can consume.
 */
export const LIMITS = {
  // ---- file / text sizes (UTF-16 code units for text, bytes for binary) ----
  maxCircuitFileChars: 24 * 1024 * 1024,
  maxIcFileChars: 8 * 1024 * 1024,
  maxFileBytes: 32 * 1024 * 1024,
  maxFirmwareHexChars: 16 * 1024 * 1024,
  maxFirmwareBinaryBytes: 16 * 1024 * 1024,
  maxFirmwareBase64Chars: 24 * 1024 * 1024,
  maxSourceChars: 256 * 1024, // Verilog / SPICE / C sketch fed to the in-browser compilers

  // ---- JSON structure ----
  maxJsonDepth: 48,
  maxJsonNodes: 2_000_000,

  // ---- schematic object counts ----
  maxComponents: 20_000,
  maxWires: 60_000,
  maxWirePoints: 4_096,
  maxProbes: 4,
  maxCustomIcs: 128,
  maxIcPins: 512,
  maxSubcircuitComponents: 4_000,
  maxSubcircuitWires: 12_000,
  maxPortBindings: 2_048,
  /** Total primitives produced by recursive subcircuit/SPICE expansion (expansion-bomb guard). */
  maxExpandedComponents: 60_000,

  // ---- property bags / strings ----
  maxPropsPerComponent: 256,
  maxPropKeyChars: 64,
  maxPropStringChars: 512 * 1024,
  maxLabelChars: 64,
  maxIdChars: 96,
  maxDescriptionChars: 2_000,
  maxScriptSourceChars: 64 * 1024,
  maxVerilogIcChars: 256 * 1024,
  maxSpiceIcChars: 256 * 1024,
  maxSvgChars: 128 * 1024,
  maxCoordinate: 1_000_000,

  // ---- script sandbox ----
  /** Loop iterations a single onTick() call may execute before it is aborted and the script disabled. */
  scriptLoopIterationsPerTick: 200_000,
  /** Wall-clock ms of a loop-bearing onTick() call tolerated before it is aborted. */
  scriptWallMsPerTick: 40,
  /** Persistent `state` object key cap per script instance. */
  scriptStateMaxKeys: 256,

  // ---- remote responses ----
  maxRemoteJsonBytes: 1 * 1024 * 1024,
  maxRemoteFirmwareBytes: 8 * 1024 * 1024,
  remoteTimeoutMs: 8_000,
  compilerTimeoutMs: 30_000,
} as const;
