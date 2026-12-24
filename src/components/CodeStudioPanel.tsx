import { useEffect, useId, useRef, useState } from 'react';
import Editor, { loader, type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  Cpu,
  Download,
  FolderOpen,
  Play,
  RotateCcw,
  Server,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import {
  DEFAULT_FPGA_VERILOG,
  FPGA_SPI_SLAVE_VERILOG,
  FPGA_UART_TX_VERILOG,
} from '../engine/fpga/verilog.ts';
import { expandVerilogPorts } from '../engine/fpga/boards.ts';
import { buildDefaultAvrBlinkHex } from '../engine/mcu/avrInstance.ts';
import { asmChipFor, assembleAvr } from '../code/avrAsm.ts';
import { buildIntelHex, encodeBytesToBase64 } from '../engine/mcu/firmwareParsers.ts';
import {
  componentTypeToArchId,
  type McuComponentType,
  getMcuDescriptor,
  isMcuComponentType,
} from '../engine/mcu/registry.ts';
import { buildDefaultRp2040BlinkBin } from '../engine/mcu/rp2040Instance.ts';
import type { FirmwareBinaryPayload } from '../engine/mcu/virtualMcu.ts';
import { isDemoSource } from '../engine/mcu/sketchMcu.ts';
import DebuggerPanel from './DebuggerPanel.tsx';
import { useCircuitStore } from '../store/circuitStore.ts';
import BlocksEditor from './BlocksEditor.tsx';
import { pythonTemplate } from '../python/boards.ts';
import { compilePython } from '../python/compile.ts';
import { LIMITS } from '../security/limits.ts';
import { parseJsonSafe } from '../security/safeJson.ts';

// Bundle Monaco locally with Vite Web Worker so it works offline with zero CDN requests
if (typeof window !== 'undefined' && !(window as unknown as { MonacoEnvironment?: unknown }).MonacoEnvironment) {
  (window as unknown as { MonacoEnvironment: { getWorker: () => Worker } }).MonacoEnvironment = {
    getWorker() {
      return new editorWorker();
    },
  };
  loader.config({ monaco });
}

const DEFAULT_ASM_TEMPLATE = `; Bare-metal RV32IM Assembly for EleclyraUno WASM Core
; MMIO: GPIO_DIR=0x40000000, GPIO_OUT=0x40000004, MICROS=0x40000084
.text
  li s0, 0x40000000
  li t0, 0x2000        ; Bit 13 (D13)
  sw t0, 0(s0)         ; pinMode(13, OUTPUT)
blink_loop:
  sw t0, 4(s0)         ; D13 HIGH
  li a0, 200000
  call delay_us
  sw zero, 4(s0)       ; D13 LOW
  li a0, 200000
  call delay_us
  j blink_loop

delay_us:
  lw t1, 0x84(s0)
d_wait:
  lw t2, 0x84(s0)
  sub t3, t2, t1
  bltu t3, a0, d_wait
  ret
`;

const ABI_NAMES = [
  'zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2',
  's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5',
  'a6', 'a7', 's2', 's3', 's4', 's5', 's6', 's7',
  's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6',
];

const MAX_SOURCE_BYTES = 200 * 1024;
const MCU_SOURCE_EXTS = ['py', 'ino', 'c', 'cpp', 'cc', 'h', 'hpp', 's', 'asm'];
const FPGA_SOURCE_EXTS = ['v', 'sv', 'vh', 'svh'];

/** AVR assembly, recognised by its mnemonics (the chip's `mode` turns into 'hex' once it is flashed) */
const looksLikeAvrAsm = (src: string) => !/[{}]/.test(src) && /^\s*(ldi|sbi|cbi|rjmp|sts|out|\.equ|\.org|\.def)\b/m.test(src);

const FIRMWARE_EXTS = ['hex', 'ihex', 'elf', 'bin'];

/** Input line of the serial monitor; sends a newline like the Arduino IDE's default */
function SerialInput({ compId }: { compId: string }) {
  const sendSerial = useCircuitStore((s) => s.sendSerial);
  const [text, setText] = useState('');
  return (
    <form
      className="flex gap-1 border-t border-slate-800 p-1"
      onSubmit={(e) => {
        e.preventDefault();
        sendSerial(compId, `${text}\n`);
        setText('');
      }}
    >
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Serial input"
        placeholder="Type a message for Serial RX"
        className="min-w-0 flex-1 rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-200"
      />
      <button type="submit" className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-slate-700">
        Send
      </button>
    </form>
  );
}

export default function CodeStudioPanel() {
  const uid = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sourceInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  const document = useCircuitStore((s) => s.document);
  const activeCodeTargetId = useCircuitStore((s) => s.activeCodeTargetId);
  const mcuStates = useCircuitStore((s) => s.mcuStates);
  const fpgaStates = useCircuitStore((s) => s.fpgaStates);
  const compilerEndpoint = useCircuitStore((s) => s.compilerEndpoint);
  const flashMcuCode = useCircuitStore((s) => s.flashMcuCode);
  const flashMcuBinary = useCircuitStore((s) => s.flashMcuBinary);
  const compileFpgaCode = useCircuitStore((s) => s.compileFpgaCode);
  const updateComponentProp = useCircuitStore((s) => s.updateComponentProp);
  const setCompilerEndpoint = useCircuitStore((s) => s.setCompilerEndpoint);
  const setShowCodeStudio = useCircuitStore((s) => s.setShowCodeStudio);

  const programmableComps = document.components.filter(
    (c) => isMcuComponentType(c.type) || c.type === 'fpga',
  );
  const targetComp =
    programmableComps.find((c) => c.id === activeCodeTargetId) ?? programmableComps[0] ?? null;
  const isMcuTarget = Boolean(targetComp && isMcuComponentType(targetComp.type));
  const mcuDesc =
    targetComp && isMcuComponentType(targetComp.type)
      ? getMcuDescriptor(targetComp.type, targetComp.props)
      : undefined;

  const [draftCode, setDraftCode] = useState('');
  const [mcuMode, setMcuMode] = useState<'c' | 'asm'>('c');
  const [pyMode, setPyMode] = useState(false);
  const [pyErrors, setPyErrors] = useState<Array<{ line: number; col: number; message: string }>>([]);
  // unsaved text of the other language while switching between C and Python
  const otherDraft = useRef<string | null>(null);
  const [bottomTab, setBottomTab] = useState<'console' | 'disasm' | 'regs' | 'pins'>('console');
  const activeMcuTab = bottomTab === 'disasm' || bottomTab === 'regs' ? bottomTab : 'console';
  const activeFpgaTab = bottomTab === 'pins' ? 'pins' : 'console';
  const [showEndpointCfg, setShowEndpointCfg] = useState(false);
  const [debugging, setDebugging] = useState(false);
  const [showBlocks, setShowBlocks] = useState(false);
  const [remoteStatus, setRemoteStatus] = useState<{
    kind: 'idle' | 'busy' | 'ok' | 'err';
    message: string;
  }>({ kind: 'idle', message: '' });

  // Sync draft editor buffer when switching target IC or preset
  useEffect(() => {
    setRemoteStatus({ kind: 'idle', message: '' });
  }, [targetComp?.id]);

  useEffect(() => {
    setPyMode(false);
    setPyErrors([]);
    otherDraft.current = null;
    if (!targetComp) {
      setDraftCode('');
      return;
    }
    if (isMcuComponentType(targetComp.type)) {
      // show the Python source only while the flashed sketch is still the one generated from it
      const py = String(targetComp.props.python ?? '');
      const arch = componentTypeToArchId(targetComp.type, targetComp.props);
      const isPy = py !== '' && compilePython(py, arch).code === targetComp.props.code;
      setPyMode(isPy);
      setDraftCode(isPy ? py : String(targetComp.props.code ?? ''));
      setMcuMode(targetComp.props.mode === 'asm' ? 'asm' : 'c');
    } else {
      setDraftCode(String(targetComp.props.verilog ?? ''));
    }
  }, [targetComp?.id, targetComp?.props.code, targetComp?.props.verilog, targetComp?.props.mode, targetComp?.props.python]);

  // Sketches run on the built-in core on every board; uploaded binaries and the demo firmware do not
  const canDebug =
    isMcuTarget &&
    targetComp !== null &&
    !targetComp.props.firmwareData &&
    (targetComp.type === 'mcu_rv32' || !isDemoSource(String(targetComp.props.code ?? '')));
  const mcuTel = isMcuTarget && targetComp ? mcuStates[targetComp.id] : undefined;
  const fpgaTel = targetComp?.type === 'fpga' ? fpgaStates[targetComp.id] : undefined;
  const compileErrors = isMcuTarget
    ? (pyErrors.length > 0 ? pyErrors : (mcuTel?.compileErrors ?? []))
    : (fpgaTel?.compileErrors ?? []);
  const compileWarnings = isMcuTarget ? [] : (fpgaTel?.compileWarnings ?? []);
  const isCompiledOk = isMcuTarget ? pyErrors.length === 0 && Boolean(mcuTel?.compiled) : Boolean(fpgaTel?.compiled);

  // Sync Monaco squiggle error markers
  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!model) return;
    const markers: monaco.editor.IMarkerData[] = compileErrors.map((err) => ({
      severity: monaco.MarkerSeverity.Error,
      message: err.message,
      startLineNumber: Math.max(1, err.line),
      startColumn: Math.max(1, err.col),
      endLineNumber: Math.max(1, err.line),
      endColumn: Math.max(2, err.col + 12),
    }));
    monaco.editor.setModelMarkers(model, 'eleclyra', markers);
  }, [compileErrors]);

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
  };

  const handleCompile = async () => {
    if (!targetComp) return;
    if (targetComp.type === 'fpga') {
      compileFpgaCode(targetComp.id, draftCode);
      return;
    }
    if (!isMcuComponentType(targetComp.type)) return;

    if (pyMode) {
      const result = compilePython(draftCode, componentTypeToArchId(targetComp.type, targetComp.props));
      setPyErrors(result.errors);
      if (!result.ok) {
        setRemoteStatus({ kind: 'idle', message: '' });
        return;
      }
      updateComponentProp(targetComp.id, 'python', draftCode);
      flashMcuCode(targetComp.id, result.code, 'c');
      setRemoteStatus({ kind: 'idle', message: result.warnings[0] ?? '' });
      return;
    }

    // 1. Direct Intel HEX pasted in editor works offline for all MCU cores
    if (draftCode.trim().startsWith(':')) {
      flashMcuBinary(targetComp.id, {
        format: 'hex',
        data: draftCode.trim(),
        fileName: 'inline.hex',
      });
      setRemoteStatus({ kind: 'ok', message: 'Flashed inline Intel HEX locally into WASM core.' });
      return;
    }

    // AVR / Pico assembly: assembled here for ATmega328P boards, never sent to a C compiler
    if (targetComp.type !== 'mcu_rv32' && (mcuMode === 'asm' || looksLikeAvrAsm(draftCode))) {
      const asmChip = asmChipFor(componentTypeToArchId(targetComp.type, targetComp.props));
      if (!asmChip) {
        setRemoteStatus({
          kind: 'err',
          message: 'Assembly is built in for AVR and RV32 boards only. For this chip upload a .hex/.elf/.bin.',
        });
        return;
      }
      const asm = assembleAvr(draftCode, asmChip);
      const first = asm.errors[0];
      if (first) {
        setRemoteStatus({ kind: 'err', message: `Line ${first.line}: ${first.message} (${asm.errors.length} error(s))` });
        return;
      }
      updateComponentProp(targetComp.id, 'code', draftCode); // keeps the source in the circuit
      flashMcuBinary(targetComp.id, { format: 'hex', data: buildIntelHex(asm.bytes), fileName: 'assembly.hex' });
      setRemoteStatus({ kind: 'ok', message: `Assembled ${asm.bytes.length} bytes and flashed.` });
      return;
    }

    // 2. Built-in instant RV32IM local compiler (zero server dependency)
    if (targetComp.type === 'mcu_rv32') {
      flashMcuCode(targetComp.id, draftCode, mcuMode);
      setRemoteStatus({ kind: 'idle', message: '' });
      return;
    }

    // Arduino sketches (setup/loop) run on every board with the built-in compiler
    if (/\b(setup|loop)\s*\(/.test(draftCode)) {
      flashMcuCode(targetComp.id, draftCode, 'c');
      setRemoteStatus({ kind: 'idle', message: '' });
      return;
    }

    // 3. ATmega328P / RP2040 configurable GCC compilation endpoint (/server/compiler/)
    const archId = componentTypeToArchId(targetComp.type, targetComp.props);
    const endpoint = compilerEndpoint.trim();
    if (!endpoint) {
      setRemoteStatus({
        kind: 'err',
        message: 'Set a compiler endpoint URL (or upload a .hex/.elf/.bin file directly).',
      });
      setShowEndpointCfg(true);
      return;
    }

    setRemoteStatus({ kind: 'busy', message: `Compiling ${archId} via ${endpoint}...` });
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        credentials: 'omit',
        signal: AbortSignal.timeout(LIMITS.compilerTimeoutMs),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          arch: archId,
          code: draftCode,
          fCpu: Number(targetComp.props.clockHz ?? mcuDesc?.defaultClockHz ?? 16_000_000),
        }),
      });
      const body = await resp.text();
      if (body.length > LIMITS.maxRemoteFirmwareBytes) throw new Error('compiler response too large');
      const json = parseJsonSafe(body) as {
        ok?: boolean;
        format?: 'hex' | 'elf' | 'bin';
        data?: string;
        error?: string;
      };
      const formatOk = json.format === undefined || ['hex', 'elf', 'bin'].includes(json.format);
      if (!resp.ok || !json.ok || typeof json.data !== 'string' || !json.data || !formatOk) {
        setRemoteStatus({
          kind: 'err',
          message: json.error || `Compiler HTTP ${resp.status}. You can also upload a local .hex/.elf/.bin.`,
        });
        return;
      }
      flashMcuBinary(targetComp.id, {
        format: json.format ?? 'hex',
        data: json.data,
        fileName: `${targetComp.label.toLowerCase()}_compiled.${json.format ?? 'hex'}`,
      });
      setRemoteStatus({ kind: 'ok', message: `Compiled & flashed ${archId} binary to worker core.` });
    } catch {
      setRemoteStatus({
        kind: 'err',
        message: `Cannot reach compiler endpoint (${endpoint}). Start /server/compiler or upload a .hex/.elf/.bin binary.`,
      });
    }
  };

  const uploadFirmware = async (file: File) => {
    if (!targetComp || !isMcuComponentType(targetComp.type)) return;

    if (file.size > LIMITS.maxFirmwareBinaryBytes) {
      setRemoteStatus({ kind: 'err', message: `${file.name} is too large to flash.` });
      return;
    }
    const lower = file.name.toLowerCase();
    let payload: FirmwareBinaryPayload;
    if (lower.endsWith('.hex') || lower.endsWith('.ihex')) {
      payload = { format: 'hex', data: await file.text(), fileName: file.name };
    } else if (lower.endsWith('.elf')) {
      const buf = new Uint8Array(await file.arrayBuffer());
      payload = { format: 'elf', data: encodeBytesToBase64(buf), fileName: file.name };
    } else {
      const buf = new Uint8Array(await file.arrayBuffer());
      payload = { format: 'bin', data: encodeBytesToBase64(buf), fileName: file.name };
    }
    flashMcuBinary(targetComp.id, payload);
    setRemoteStatus({
      kind: 'ok',
      message: `Loaded local firmware ${file.name} (${payload.format.toUpperCase()}) into ${mcuDesc?.name ?? 'MCU'}.`,
    });
  };

  const handleUploadFirmware = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await uploadFirmware(file);
  };

  // Loads source text into the editor only; compiling stays a separate, explicit step.
  // The props sync effect does not re-run here, so the loaded draft is kept.
  const handleOpenFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !targetComp) return;
    const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
    if (isMcuTarget && FIRMWARE_EXTS.includes(ext)) {
      await uploadFirmware(file);
      return;
    }
    const reject = (reason: string) =>
      setRemoteStatus({ kind: 'err', message: `${file.name} ${reason}` });
    const allowed = isMcuTarget ? MCU_SOURCE_EXTS : FPGA_SOURCE_EXTS;
    if (ext === 'uf2') return reject('is UF2, which is not supported. Use the .hex, .elf or .bin from the same build.');
    if (!allowed.includes(ext)) return reject(`cannot be opened for this chip. Use .${allowed.join(' .')}`);
    if (file.size > MAX_SOURCE_BYTES) return reject('is over the 200 KB limit.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Control bytes other than tab, newlines and form feed mean this is not text
    if (bytes.some((b) => b < 9 || (b > 13 && b < 32))) return reject('looks binary, not text.');
    setDraftCode(new TextDecoder().decode(bytes).replace(/\r\n?/g, '\n'));
    setPyMode(ext === 'py');
    setPyErrors([]);
    if (isMcuTarget) setMcuMode(ext === 's' || ext === 'asm' ? 'asm' : 'c');
    setRemoteStatus({ kind: 'ok', message: `Opened ${file.name}` });
  };

  const handleSaveFile = () => {
    if (!targetComp) return;
    const ext = !isMcuTarget ? 'v' : pyMode ? 'py' : mcuMode === 'asm' || looksLikeAvrAsm(draftCode) ? 's' : 'ino';
    const name = `${targetComp.label.replace(/[^\w-]+/g, '_') || 'source'}.${ext}`;
    const url = URL.createObjectURL(new Blob([draftCode], { type: 'text/plain' }));
    // `document` is the circuit document in this component, hence window.document
    const link = window.document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setRemoteStatus({ kind: 'ok', message: `Saved ${name}` });
  };

  const handleLoadBootDemo = () => {
    if (!targetComp) return;
    if (targetComp.type === 'mcu_avr') {
      flashMcuBinary(targetComp.id, {
        format: 'hex',
        data: buildDefaultAvrBlinkHex(),
        fileName: 'atmega328p_boot.hex',
      });
      setRemoteStatus({ kind: 'ok', message: 'Loaded built-in ATmega328P blink + USART0 demo HEX.' });
    } else if (targetComp.type === 'mcu_rp2040') {
      flashMcuBinary(targetComp.id, {
        format: 'bin',
        data: encodeBytesToBase64(buildDefaultRp2040BlinkBin()),
        fileName: 'pico_m0plus_boot.bin',
      });
      setRemoteStatus({ kind: 'ok', message: 'Loaded built-in RP2040 ARM M0+ blink + UART0 demo BIN.' });
    }
  };

  const handleModeSwitch = (nextMode: 'c' | 'asm') => {
    // Re-clicking the active mode must not replace opened source with the template
    if (nextMode === mcuMode && !pyMode) return;
    setPyMode(false);
    setPyErrors([]);
    setMcuMode(nextMode);
    if (nextMode === 'asm' && !draftCode.trim().startsWith(';')) {
      setDraftCode(DEFAULT_ASM_TEMPLATE);
    }
  };

  const togglePython = () => {
    const saved = String((pyMode ? targetComp?.props.code : targetComp?.props.python) ?? '');
    const next = otherDraft.current ?? (pyMode ? saved : saved || pythonTemplate(componentTypeToArchId(targetComp!.type as McuComponentType, targetComp!.props)));
    otherDraft.current = draftCode;
    setDraftCode(next);
    setPyMode(!pyMode);
    setPyErrors([]);
    setMcuMode('c');
    setShowBlocks(false);
  };

  return (
    <aside className="glass-panel z-10 flex w-[430px] shrink-0 flex-col overflow-hidden rounded-xl border border-purple-500/25 shadow-[0_8px_32px_rgba(0,0,0,0.6)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
        <div className="flex items-center gap-2">
          <Code2 className="h-4 w-4 text-purple-400" />
          <span className="text-xs font-bold tracking-wider text-slate-200 uppercase">
            Firmware / RTL Studio
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {programmableComps.length > 0 && (
            <select
              aria-label="Select Programmable IC"
              value={targetComp?.id ?? ''}
              onChange={(e) => setShowCodeStudio(true, e.target.value)}
              className="max-w-[165px] truncate rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-cyan-300 outline-none"
            >
              {programmableComps.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} (
                  {c.type === 'mcu_avr'
                    ? 'AVR8'
                    : c.type === 'mcu_rp2040'
                      ? 'RP2040'
                      : c.type === 'mcu_rv32'
                        ? 'RV32'
                        : 'FPGA'}
                  )
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setShowCodeStudio(false)}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            aria-label="Close IDE"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {targetComp ? (
        <>
          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800/80 bg-slate-950/60 px-2 py-1.5">
            <div className="flex items-center gap-1.5">
              {isMcuTarget && (
                <button
                  type="button"
                  aria-pressed={showBlocks}
                  onClick={() => setShowBlocks((v) => !v)}
                  title="Program this chip with blocks instead of typing"
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                    showBlocks
                      ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-300'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-cyan-300'
                  }`}
                >
                  Blocks
                </button>
              )}
              {isMcuTarget && (
                <button
                  type="button"
                  aria-pressed={pyMode}
                  onClick={togglePython}
                  title="Write MicroPython (a subset); it is translated to C for this board"
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                    pyMode
                      ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-300'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-cyan-300'
                  }`}
                >
                  Python
                </button>
              )}
              {targetComp.type === 'mcu_rv32' ? (
                <div className="flex rounded border border-slate-700 bg-slate-900 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => handleModeSwitch('c')}
                    className={`rounded px-2 py-0.5 font-medium whitespace-nowrap ${
                      mcuMode === 'c' && !pyMode ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400'
                    }`}
                  >
                    Arduino C
                  </button>
                  <button
                    type="button"
                    onClick={() => handleModeSwitch('asm')}
                    className={`rounded px-2 py-0.5 font-medium whitespace-nowrap ${
                      mcuMode === 'asm' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400'
                    }`}
                  >
                    RV32IM ASM
                  </button>
                </div>
              ) : isMcuTarget ? (
                <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  {targetComp.type === 'mcu_avr' ? 'avr8js' : 'rp2040js'}
                </span>
              ) : (
                <div className="flex items-center gap-1.5">
                  <span className="rounded border border-purple-500/40 bg-purple-500/10 px-2 py-0.5 font-mono text-[11px] text-purple-300">
                    {fpgaTel?.boardProfile === 'artix7_35t' ? 'Artix-7 35T' : 'iCE40-HX8K'}
                  </span>
                  <select
                    aria-label="Load Verilog RTL Template"
                    value=""
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!targetComp) return;
                      const tpl =
                        val === 'counter'
                          ? DEFAULT_FPGA_VERILOG
                          : val === 'spi'
                            ? FPGA_SPI_SLAVE_VERILOG
                            : val === 'uart'
                              ? FPGA_UART_TX_VERILOG
                              : null;
                      if (tpl) {
                        setDraftCode(tpl);
                        compileFpgaCode(targetComp.id, tpl);
                      }
                    }}
                    className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 outline-none focus:border-purple-400"
                  >
                    <option value="">RTL Templates…</option>
                    <option value="counter">4-Bit Counter + 7-Seg</option>
                    <option value="spi">SPI Mode-0 Slave</option>
                    <option value="uart">UART 8N1 Beacon TX</option>
                  </select>
                </div>
              )}

              <span
                className={`flex items-center gap-1 text-[11px] font-medium whitespace-nowrap ${
                  isCompiledOk ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {isCompiledOk ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {isMcuTarget
                      ? `${mcuTel?.instructionCount ?? 0} ${targetComp.type === 'mcu_avr' ? 'w' : 'inst'}`
                      : `${fpgaTel?.lutCount ?? 0} LUT`}
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3.5 w-3.5" />
                    {compileErrors.length} err
                  </>
                )}
              </span>
            </div>

            <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
              <button
                type="button"
                onClick={() => sourceInputRef.current?.click()}
                disabled={remoteStatus.kind === 'busy'}
                title={
                  isMcuTarget
                    ? 'Open file (.py .ino .c .cpp .h .s .asm, or .hex/.elf/.bin firmware)'
                    : 'Open file (.v .sv)'
                }
                aria-label="Open file"
                className="rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-cyan-300 disabled:opacity-50"
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>
              <input
                ref={sourceInputRef}
                type="file"
                accept={(isMcuTarget ? [...MCU_SOURCE_EXTS, ...FIRMWARE_EXTS] : FPGA_SOURCE_EXTS)
                  .map((x) => `.${x}`)
                  .join(',')}
                aria-label="Choose source file to open"
                className="hidden"
                onChange={handleOpenFile}
              />
              <button
                type="button"
                onClick={handleSaveFile}
                disabled={remoteStatus.kind === 'busy'}
                title={`Save file (.${!isMcuTarget ? 'v' : pyMode ? 'py' : mcuMode === 'asm' ? 's' : 'ino'})`}
                aria-label="Save file"
                className="rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-cyan-300 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
              </button>

              {isMcuTarget && (
                <>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    title="Upload compiled firmware (.hex, .elf or .bin) from this computer"
                    aria-label="Upload firmware"
                    className="rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-cyan-300"
                  >
                    <Upload className="h-3.5 w-3.5" />
                  </button>
                  <input
                    ref={fileInputRef}
                    id={`${uid}-fw-upload`}
                    type="file"
                    accept=".hex,.ihex,.elf,.bin"
                    aria-label="Upload compiled firmware binary (.hex, .elf, or .bin)"
                    className="hidden"
                    onChange={handleUploadFirmware}
                  />

                  {(targetComp.type === 'mcu_avr' || targetComp.type === 'mcu_rp2040') && (
                    <button
                      type="button"
                      onClick={handleLoadBootDemo}
                      title="Restore built-in hardware demo binary"
                      className="rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-emerald-300"
                      aria-label="Restore built-in demo firmware"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowEndpointCfg((v) => !v)}
                    aria-expanded={showEndpointCfg}
                    title="Configure remote avr-gcc / arm-none-eabi-gcc compiler endpoint"
                    className={`rounded-md border p-1 ${
                      showEndpointCfg
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-300'
                        : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                    aria-label="Configure Compilation Endpoint"
                  >
                    <Server className="h-3.5 w-3.5" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={handleCompile}
                disabled={remoteStatus.kind === 'busy'}
                className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold whitespace-nowrap transition disabled:opacity-50 ${
                  isMcuTarget
                    ? 'bg-cyan-500/25 text-cyan-200 hover:bg-cyan-500/35'
                    : 'bg-purple-500/25 text-purple-200 hover:bg-purple-500/35'
                }`}
              >
                <Play className="h-3 w-3" />
                {isMcuTarget ? 'Compile & Run' : 'Synthesize RTL'}
              </button>
              {canDebug && (
                <button
                  type="button"
                  onClick={() => setDebugging((v) => !v)}
                  aria-pressed={debugging}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium ${
                    debugging ? 'border-amber-400/60 bg-amber-500/15 text-amber-200' : 'border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  Debug
                </button>
              )}
            </div>
          </div>

          {/* Configurable Compiler Endpoint Drawer */}
          {isMcuTarget && showEndpointCfg && (
            <div className="space-y-1 border-b border-slate-800 bg-slate-950/85 px-3 py-2 text-[11px]">
              <label htmlFor={`${uid}-endpoint`} className="block font-medium text-slate-300">
                GCC Compilation Endpoint URL
              </label>
              <span id={`${uid}-endpoint-hint`} className="block text-[10px] text-slate-400">
                Used by ATmega328P &amp; RP2040 C/C++ builds (run <code>node server/compiler/index.js</code> or Docker).
              </span>
              <input
                id={`${uid}-endpoint`}
                type="url"
                value={compilerEndpoint}
                onChange={(e) => setCompilerEndpoint(e.target.value)}
                aria-describedby={`${uid}-endpoint-hint`}
                className="eleclyra-url-input w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-cyan-200 outline-none focus:border-cyan-400"
              />
            </div>
          )}

          {/* Active Firmware & Endpoint Status Live Region */}
          {(mcuTel?.firmwareName || remoteStatus.message) && (
            <div
              aria-live="polite"
              className={`flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-1 text-[10px] font-mono ${
                remoteStatus.kind === 'err'
                  ? 'bg-rose-950/45 text-rose-200'
                  : 'bg-slate-950/75 text-cyan-300'
              }`}
            >
              <span className="truncate">
                {remoteStatus.message || `Loaded binary: ${mcuTel?.firmwareName}`}
              </span>
            </div>
          )}

          {/* Block editor, in place of the text editor */}
          {showBlocks && isMcuTarget && (
            <div className="min-h-0 flex-1">
              <BlocksEditor
                key={targetComp.id}
                value={String(targetComp.props.blocks ?? '')}
                onChange={(json) => updateComponentProp(targetComp.id, 'blocks', json)}
                arch={componentTypeToArchId(targetComp.type as Parameters<typeof componentTypeToArchId>[0], targetComp.props)}
                currentCode={draftCode}
                onApply={(code) => {
                  setDraftCode(code);
                  setPyMode(false);
                  setPyErrors([]);
                  setMcuMode('c');
                  setShowBlocks(false);
                }}
                onRun={(code) => {
                  setDraftCode(code);
                  setPyMode(false);
                  setPyErrors([]);
                  setMcuMode('c');
                  setRemoteStatus({ kind: 'idle', message: '' });
                  flashMcuCode(targetComp.id, code, 'c');
                }}
              />
            </div>
          )}

          {/* Monaco Code Editor */}
          <div className={showBlocks && isMcuTarget ? 'hidden' : 'min-h-0 flex-1'}>
            {debugging && canDebug ? (
              <DebuggerPanel componentId={targetComp.id} source={String(targetComp.props.code ?? '')} />
            ) : (
              <Editor
                height="100%"
                theme="vs-dark"
                language={
                  targetComp.type === 'fpga'
                    ? 'systemverilog'
                    : pyMode
                      ? 'python'
                      : mcuMode === 'c'
                      ? 'cpp'
                      : 'plaintext'
                }
                value={draftCode}
                onChange={(val) => setDraftCode(val ?? '')}
                onMount={handleMount}
                options={{
                  fontSize: 12,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  minimap: { enabled: false },
                  lineNumbersMinChars: 3,
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  tabSize: 2,
                  padding: { top: 8 },
                }}
              />
            )}
          </div>

          {/* Compile Errors Banner */}
          {compileErrors.length > 0 && (
            <div className="max-h-24 space-y-1 overflow-y-auto border-t border-rose-500/40 bg-rose-950/50 px-3 py-2 font-mono text-[11px] text-rose-200">
              {compileErrors.map((err, i) => (
                <div key={i}>
                  Line {err.line}:{err.col} — {err.message}
                </div>
              ))}
            </div>
          )}

          {compileWarnings.length > 0 && (
            <div className="max-h-24 space-y-1 overflow-y-auto border-t border-amber-500/40 bg-amber-950/50 px-3 py-2 font-mono text-[11px] text-amber-200">
              {compileWarnings.map((w, i) => (
                <div key={i}>
                  Warning, line {w.line}: {w.message}
                </div>
              ))}
            </div>
          )}

          {/* Bottom Hardware Monitor (UART / Disassembly / Registers / FPGA Pin Map) */}
          <div className="flex h-48 shrink-0 flex-col border-t border-slate-800 bg-slate-950/85">
            <div
              role="tablist"
              aria-label="Hardware Inspector Views"
              className="flex items-center gap-1 border-b border-slate-800/80 px-2 py-1 text-[11px]"
            >
              <button
                type="button"
                role="tab"
                id={`${uid}-tab-console`}
                aria-selected={isMcuTarget ? activeMcuTab === 'console' : activeFpgaTab === 'console'}
                aria-controls={`${uid}-panel-main`}
                onClick={() => setBottomTab('console')}
                className={`flex items-center gap-1 rounded px-2 py-0.5 ${
                  (isMcuTarget ? activeMcuTab === 'console' : activeFpgaTab === 'console')
                    ? 'bg-slate-800 text-emerald-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Terminal className="h-3 w-3" />
                {isMcuTarget ? 'UART Serial' : 'Synthesis & I/O'}
              </button>
              {isMcuTarget ? (
                <>
                  <button
                    type="button"
                    role="tab"
                    id={`${uid}-tab-disasm`}
                    aria-selected={activeMcuTab === 'disasm'}
                    aria-controls={`${uid}-panel-main`}
                    onClick={() => setBottomTab('disasm')}
                    className={`rounded px-2 py-0.5 ${
                      activeMcuTab === 'disasm'
                        ? 'bg-slate-800 text-cyan-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Disasm / Info
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id={`${uid}-tab-regs`}
                    aria-selected={activeMcuTab === 'regs'}
                    aria-controls={`${uid}-panel-main`}
                    onClick={() => setBottomTab('regs')}
                    className={`flex items-center gap-1 rounded px-2 py-0.5 ${
                      activeMcuTab === 'regs'
                        ? 'bg-slate-800 text-cyan-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Cpu className="h-3 w-3" /> Registers
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  role="tab"
                  id={`${uid}-tab-pins`}
                  aria-selected={activeFpgaTab === 'pins'}
                  aria-controls={`${uid}-panel-main`}
                  onClick={() => setBottomTab('pins')}
                  className={`rounded px-2 py-0.5 ${
                    activeFpgaTab === 'pins'
                      ? 'bg-slate-800 text-purple-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Pin Mapping ({fpgaTel?.ports.reduce((a, p) => a + p.width, 0) ?? 0} ports)
                </button>
              )}
            </div>

            <div
              role="tabpanel"
              id={`${uid}-panel-main`}
              aria-labelledby={
                isMcuTarget
                  ? `${uid}-tab-${activeMcuTab}`
                  : `${uid}-tab-${activeFpgaTab}`
              }
              className="scroller flex-1 overflow-y-auto p-2 font-mono text-[11px] tabular-nums"
            >
              {isMcuTarget && mcuTel && activeMcuTab === 'console' && (
                mcuTel.uartLog && mcuTel.uartLog.length > 0 ? (
                  <div>
                    <div className="mb-1 text-[10px] text-slate-500">
                      Times are simulated time when each line started, so they line up with the waveform.
                    </div>
                    {mcuTel.uartLog.map((l, i) => (
                      <div key={i} className="flex gap-2 whitespace-pre-wrap text-emerald-300">
                        <span className="w-20 shrink-0 text-right text-slate-500" title="Simulated time the line started">
                          {(l.t * 1000).toFixed(3)} ms
                        </span>
                        <span>{l.text}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap text-emerald-300">
                    {mcuTel.uartOutput || '// UART Serial Monitor ready — listening to TX pin...'}
                  </pre>
                )
              )}

              {isMcuTarget && mcuTel && activeMcuTab === 'disasm' && (
                <div className="space-y-0.5 text-slate-300">
                  {mcuTel.disassembly.map((line, i) => (
                    <div key={i} className="truncate">
                      {line}
                    </div>
                  ))}
                </div>
              )}

              {isMcuTarget && mcuTel && activeMcuTab === 'regs' && (
                <div className="grid grid-cols-4 gap-1">
                  {mcuTel.registers.map((val, r) => (
                    <div
                      key={r}
                      className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300"
                    >
                      <span className="text-slate-500">
                        {targetComp.type === 'mcu_rv32'
                          ? ABI_NAMES[r]
                          : targetComp.type === 'mcu_avr'
                            ? `r${r}`
                            : r === 13
                              ? 'sp'
                              : r === 14
                                ? 'lr'
                                : r === 15
                                  ? 'pc'
                                  : `r${r}`}
                        :
                      </span>{' '}
                      <span className="text-cyan-300">0x{(val >>> 0).toString(16)}</span>
                    </div>
                  ))}
                </div>
              )}

              {targetComp.type === 'fpga' && fpgaTel && activeFpgaTab === 'console' && (
                <div className="space-y-1.5 text-slate-300">
                  {fpgaTel.displayLog && fpgaTel.displayLog.length > 0 && (
                    <pre aria-label="Verilog $display output" className="max-h-24 overflow-y-auto whitespace-pre-wrap text-emerald-300">
                      {fpgaTel.displayLog.join('\n')}
                    </pre>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-purple-300">
                    <span>
                      {fpgaTel.moduleName}: {fpgaTel.lutCount} LUTs · {fpgaTel.ffCount} DFFs · {fpgaTel.netCount} Nets
                    </span>
                    <div className="flex items-center gap-1">
                      {[0, 1, 2, 3].map((bit) => {
                        const active = ((fpgaTel.onboardSwitches >> bit) & 1) === 1;
                        return (
                          <button
                            key={bit}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              updateComponentProp(
                                targetComp.id,
                                'swMask',
                                fpgaTel.onboardSwitches ^ (1 << bit),
                              )
                            }
                            className={`rounded border px-1.5 py-0.5 text-[10px] ${
                              active
                                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                                : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            SW{bit}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {Object.entries(fpgaTel.regValues).map(([k, v]) => (
                      <div key={k} className="flex justify-between rounded bg-slate-900 px-2 py-0.5">
                        <span className="text-slate-400">{k}</span>
                        <span className="text-cyan-300">
                          {v} (0b{v.toString(2).padStart(4, '0')})
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {targetComp.type === 'fpga' && fpgaTel && activeFpgaTab === 'pins' && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>
                      Bank A: {fpgaTel.bankAVccio.toFixed(1)}V · Bank B: {fpgaTel.bankBVccio.toFixed(1)}V
                    </span>
                    <button
                      type="button"
                      onClick={() => updateComponentProp(targetComp.id, 'portMapJson', '')}
                      className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-purple-400/50 hover:text-purple-200"
                    >
                      Auto-Map Pins
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-[10px]">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-500">
                          <th scope="col" className="py-1 pr-2 font-medium">Pin</th>
                          <th scope="col" className="py-1 pr-2 font-medium">Bank</th>
                          <th scope="col" className="py-1 pr-2 font-medium">Dir</th>
                          <th scope="col" className="py-1 font-medium">Verilog Port</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-900">
                        {(() => {
                          const allBits = expandVerilogPorts(fpgaTel.ports);
                          let currentMap: Record<string, string> = {};
                          try {
                            const raw = String(targetComp.props.portMapJson ?? '');
                            if (raw.trim()) currentMap = JSON.parse(raw) as Record<string, string>;
                          } catch {
                            currentMap = {};
                          }
                          return fpgaTel.pinBindings.map((b) => (
                            <tr key={b.pinId}>
                              <td className="py-1 pr-2 font-semibold text-slate-200">{b.label}</td>
                              <td className="py-1 pr-2 text-slate-400">
                                {b.bank} ({b.vccio.toFixed(1)}V)
                              </td>
                              <td
                                className={`py-1 pr-2 ${
                                  b.direction === 'out'
                                    ? 'text-emerald-300'
                                    : b.direction === 'in'
                                      ? 'text-cyan-300'
                                      : b.direction === 'inout'
                                        ? 'text-amber-300'
                                        : 'text-slate-600'
                                }`}
                              >
                                {b.direction}
                              </td>
                              <td className="py-1">
                                <select
                                  aria-label={`Map Verilog port to physical pin ${b.label}`}
                                  value={currentMap[b.pinId] ?? ''}
                                  onChange={(e) => {
                                    const next = { ...currentMap };
                                    if (!e.target.value) delete next[b.pinId];
                                    else next[b.pinId] = e.target.value;
                                    updateComponentProp(
                                      targetComp.id,
                                      'portMapJson',
                                      Object.keys(next).length > 0 ? JSON.stringify(next) : '',
                                    );
                                  }}
                                  className="w-full rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[10px] text-purple-200 outline-none focus:border-purple-400"
                                >
                                  <option value="">
                                    {b.portBit ? `auto (${b.portBit})` : 'unmapped'}
                                  </option>
                                  {allBits.map((bit) => (
                                    <option key={bit.bitSignal} value={bit.bitSignal}>
                                      {bit.bitSignal} ({bit.direction})
                                    </option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          ));
                        })()}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
            {isMcuTarget && targetComp && mcuTel && activeMcuTab === 'console' && <SerialInput key={targetComp.id} compId={targetComp.id} />}
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-xs text-slate-400">
          <Cpu className="mb-2 h-8 w-8 text-slate-600" />
          <p className="font-medium text-slate-300">No MCU or FPGA on Schematic</p>
          <p className="mt-1 text-slate-500">
            Place an EleclyraUno RV32, ATmega328P (AVR8), RP2040 Pico, or EleclyraFPGA ICE-64 from the palette to edit code or upload .hex/.elf/.bin firmware.
          </p>
        </div>
      )}
    </aside>
  );
}
