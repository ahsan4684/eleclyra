import { useState } from 'react';
import { AlertTriangle, Code2, Cpu, Download, Info, RotateCw, Trash2, Zap } from 'lucide-react';
import { formatEng } from '../canvas/symbols.ts';
import { getComponentDef } from '../engine/catalog.ts';
import { serializeCustomIcFile } from '../engine/customIc/packager.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import { liveSimRef, useCircuitStore } from '../store/circuitStore.ts';
import { DeviceDisplayPanel } from './DeviceDisplayPanel.tsx';
import { DmmPanel } from './DmmPanel.tsx';

/** Keeps what is typed as text until Enter or leaving the field, so "-5", "0.5" or "4e3" can be entered */
function NumberField({
  label,
  value,
  min,
  max,
  step,
  onCommit,
}: {
  label?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const num = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(num)) return;
    onCommit(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, num)));
  };
  return (
    <input
      type="number"
      aria-label={label}
      value={draft ?? value}
      min={min}
      max={max}
      step={step ?? 'any'}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') setDraft(null);
      }}
      className="w-full rounded border border-slate-700 bg-slate-950/80 px-2 py-1 font-mono text-xs text-cyan-200 tabular-nums outline-none focus:border-cyan-400"
    />
  );
}

export function PropertyInspector() {
  const document = useCircuitStore((s) => s.document);
  const selectedCompIds = useCircuitStore((s) => s.selectedCompIds);
  const componentTelemetry = useCircuitStore((s) => s.componentTelemetry);
  const mcuStates = useCircuitStore((s) => s.mcuStates);
  const fpgaStates = useCircuitStore((s) => s.fpgaStates);
  const diagnostics = useCircuitStore((s) => s.diagnostics);

  const updateComponentProp = useCircuitStore((s) => s.updateComponentProp);
  const updateComponentLabel = useCircuitStore((s) => s.updateComponentLabel);
  const rotateSelected = useCircuitStore((s) => s.rotateSelected);
  const deleteSelected = useCircuitStore((s) => s.deleteSelected);
  const setShowCodeStudio = useCircuitStore((s) => s.setShowCodeStudio);
  const setShowCustomIcStudio = useCircuitStore((s) => s.setShowCustomIcStudio);

  const selectedComp =
    selectedCompIds.length === 1
      ? document.components.find((c) => c.id === selectedCompIds[0]) ?? null
      : null;

  const def = selectedComp ? getComponentDef(selectedComp, document.customIcs) : null;
  const customIc =
    selectedComp?.type === 'custom_ic'
      ? document.customIcs?.[String(selectedComp.props.customIcId ?? '')]
      : undefined;
  const tel = selectedComp ? componentTelemetry[selectedComp.id] : undefined;
  const mcu = selectedComp && isMcuComponentType(selectedComp.type) ? mcuStates[selectedComp.id] : undefined;
  const fpga = selectedComp?.type === 'fpga' ? fpgaStates[selectedComp.id] : undefined;
  const sim = liveSimRef.current;

  // nothing selected: give the space back to the board
  if (!selectedComp) return null;

  return (
    <aside className="glass-panel z-10 flex w-72 shrink-0 flex-col overflow-hidden rounded-xl border border-cyan-500/20 shadow-[0_8px_32px_rgba(0,0,0,0.6)]">
      <div className="border-b border-slate-800/80 px-3 py-2.5">
        <div className="text-[11px] font-bold tracking-widest text-slate-400 uppercase">
          Inspector &amp; Telemetry
        </div>
      </div>

      <div className="scroller flex-1 space-y-3 overflow-y-auto p-3">
        {selectedComp && def ? (
          <>
            {/* Selected Component Header */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/65 p-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-cyan-300">{def.name}</div>
                  <div className="mt-0.5 text-[11px] leading-snug text-slate-400">
                    {def.description}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={rotateSelected}
                    title="Rotate 90°"
                    className="rounded border border-slate-700 p-1 text-slate-300 hover:border-cyan-400 hover:text-cyan-300"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={deleteSelected}
                    title="Delete Component"
                    className="rounded border border-slate-700 p-1 text-slate-300 hover:border-rose-400 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <label className="text-[11px] text-slate-400" htmlFor="comp-label-input">
                  Designator
                </label>
                <input
                  id="comp-label-input"
                  type="text"
                  value={selectedComp.label}
                  maxLength={32}
                  onChange={(e) => updateComponentLabel(selectedComp.id, e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-950/80 px-2 py-1 font-mono text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
              </div>
            </div>

            {selectedComp.type === 'dmm' && <DmmPanel comp={selectedComp} />}

            {/* Editable Properties */}
            {def.propSchemas.length > 0 && selectedComp.type !== 'dmm' && (
              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/65 p-2.5">
                <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                  Parameters
                </div>
                {def.propSchemas.map((schema) => {
                  const val = selectedComp.props[schema.key] ?? def.defaultProps[schema.key];
                  return (
                    <div key={schema.key} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-300">{schema.label}</span>
                        {schema.unit && <span className="font-mono text-slate-500">{schema.unit}</span>}
                      </div>

                      {schema.kind === 'number' && (
                        <NumberField
                          key={`${selectedComp.id}:${schema.key}`}
                          label={schema.label}
                          value={Number(val ?? 0)}
                          min={schema.min}
                          max={schema.max}
                          step={schema.step}
                          onCommit={(num) => updateComponentProp(selectedComp.id, schema.key, num)}
                        />
                      )}

                      {schema.kind === 'range' && (
                        <div className="flex items-center gap-2">
                          <input
                            type="range"
                            aria-label={schema.label}
                            value={Number(val ?? 0.5)}
                            min={schema.min ?? 0}
                            max={schema.max ?? 1}
                            step={schema.step ?? 0.01}
                            onChange={(e) =>
                              updateComponentProp(selectedComp.id, schema.key, Number(e.target.value))
                            }
                            className="flex-1"
                          />
                          <span className="w-11 text-right font-mono text-[11px] text-cyan-300 tabular-nums">
                            {Math.round(Number(val ?? 0) * 100)}%
                          </span>
                        </div>
                      )}

                      {schema.kind === 'select' && (
                        <select
                          aria-label={schema.label}
                          value={String(val ?? schema.options?.[0]?.value ?? '')}
                          onChange={(e) =>
                            updateComponentProp(selectedComp.id, schema.key, e.target.value)
                          }
                          className="w-full rounded border border-slate-700 bg-slate-950/80 px-2 py-1 text-xs text-slate-100 outline-none focus:border-cyan-400"
                        >
                          {schema.options?.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      )}

                      {schema.kind === 'code' && (
                        <textarea
                          aria-label={schema.label}
                          value={String(val ?? '')}
                          rows={schema.key.toLowerCase().includes('text') ? 2 : 1}
                          spellCheck={false}
                          maxLength={20000}
                          onChange={(e) => updateComponentProp(selectedComp.id, schema.key, e.target.value)}
                          className="w-full resize-y rounded border border-slate-700 bg-slate-950/80 px-2 py-1 font-mono text-xs text-cyan-200 outline-none focus:border-cyan-400"
                        />
                      )}

                      {schema.kind === 'boolean' && (
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                          <input
                            type="checkbox"
                            checked={Boolean(val)}
                            onChange={(e) =>
                              updateComponentProp(selectedComp.id, schema.key, e.target.checked)
                            }
                          />
                          <span>{Boolean(val) ? 'Active / Closed' : 'Inactive / Open'}</span>
                        </label>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Real-Time MNA Pin & Power Telemetry */}
            {tel && (
              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/65 p-2.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                    <Zap className="h-3 w-3 text-cyan-400" /> Live Physics
                  </span>
                  <span className="font-mono text-[11px] text-emerald-300 tabular-nums">
                    P = {formatEng(tel.powerWatts, 'W')}
                  </span>
                </div>

                {(tel.overloaded || tel.burnedOut) && (
                  <div className="flex items-center gap-1.5 rounded border border-rose-500/50 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-300">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{tel.failureReason ?? 'Thermal / Current Rating Exceeded!'}</span>
                  </div>
                )}

                {tel.socPct !== undefined && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Battery SoC</span>
                    <span className="font-mono text-emerald-300 tabular-nums">{tel.socPct}%</span>
                  </div>
                )}

                {tel.motorRpm !== undefined && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Actuator Speed / Pos</span>
                    <span className="font-mono text-amber-300 tabular-nums">{tel.motorRpm}</span>
                  </div>
                )}

                {tel.latchState && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Device State</span>
                    <span className="font-mono text-cyan-300">{tel.latchState}</span>
                  </div>
                )}

                {tel.brightness !== undefined && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Luminance</span>
                    <span className="font-mono text-cyan-300 tabular-nums">
                      {Math.round(tel.brightness * 100)}%
                    </span>
                  </div>
                )}

                {tel.relayClosed !== undefined && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Armature</span>
                    <span
                      className={`font-mono font-semibold ${
                        tel.relayClosed ? 'text-emerald-300' : 'text-slate-300'
                      }`}
                    >
                      {tel.relayClosed ? 'ENERGIZED (COM→NO)' : 'RESTING (COM→NC)'}
                    </span>
                  </div>
                )}

                {tel.display && <DeviceDisplayPanel display={tel.display} />}

                {tel.lcdLines && !tel.display && (
                  <div className="rounded border border-cyan-500/30 bg-slate-950/85 px-2 py-1.5 font-mono text-[11px] leading-snug text-cyan-200">
                    <div className="mb-0.5 text-[9px] font-semibold tracking-wider text-slate-400 uppercase">
                      LCD DDRAM Screen
                    </div>
                    <div className="whitespace-pre">{tel.lcdLines[0]}</div>
                    <div className="whitespace-pre">{tel.lcdLines[1]}</div>
                  </div>
                )}

                <div className="max-h-36 space-y-1 overflow-y-auto pr-1 font-mono text-[11px] tabular-nums">
                  {def.pins.map((pin, idx) => {
                    const node = sim?.pinToNode[`${selectedComp.id}:${pin.id}`];
                    const v = node !== undefined ? (sim?.nodeVoltages[node] ?? 0) : 0;
                    const raw = tel.pinCurrents[idx] ?? 0;
                    // Under 1 nA is solver leakage, not a current worth reading.
                    const cur = Math.abs(raw) < 1e-9 ? 0 : raw;
                    return (
                      <div
                        key={pin.id}
                        className="flex items-center justify-between rounded bg-slate-950/60 px-2 py-0.5"
                      >
                        <span className="text-slate-400">{pin.label}</span>
                        <span className="text-slate-200">{(Math.abs(v) < 0.005 ? 0 : v).toFixed(2)} V</span>
                        <span className="text-cyan-300">{formatEng(cur, 'A')}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* WASM RV32 MCU Live Debugger Card */}
            {mcu && (
              <div className="space-y-2 rounded-lg border border-cyan-500/30 bg-slate-900/75 p-2.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1 text-[10px] font-bold tracking-wider text-cyan-300 uppercase">
                    <Cpu className="h-3 w-3" />{' '}
                    {mcu.arch === 'avr_atmega328p'
                      ? 'AVR8 ATmega328P'
                      : mcu.arch === 'arm_rp2040'
                        ? 'RP2040 ARM M0+'
                        : 'WASM RV32IM Core'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCodeStudio(true, selectedComp.id)}
                    className="flex items-center gap-1 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/30"
                  >
                    <Code2 className="h-3 w-3" /> Firmware
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1 font-mono text-[11px] tabular-nums">
                  <div className="rounded bg-slate-950/70 px-2 py-1">
                    <span className="text-slate-500">PC </span>
                    <span className="text-cyan-300">0x{mcu.pc.toString(16).padStart(4, '0')}</span>
                  </div>
                  <div className="rounded bg-slate-950/70 px-2 py-1">
                    <span className="text-slate-500">CYC </span>
                    <span className="text-emerald-300">{mcu.cycles.toLocaleString()}</span>
                  </div>
                </div>

                <div className="text-[10px] font-semibold text-slate-400">
                  ADC[0..2]:{' '}
                  <span className="font-mono text-amber-300 tabular-nums">
                    {mcu.adcValues.slice(0, 3).join(' · ')}
                  </span>
                </div>

                <div className="grid grid-cols-4 gap-1 font-mono text-[10px] tabular-nums">
                  {mcu.registers.slice(1, 17).map((rVal, i) => (
                    <div
                      key={i + 1}
                      className="truncate rounded bg-slate-950/60 px-1 py-0.5 text-slate-300"
                      title={`x${i + 1} = ${rVal} (0x${(rVal >>> 0).toString(16)})`}
                    >
                      <span className="text-slate-500">x{i + 1}:</span>
                      {(rVal >>> 0).toString(16)}
                    </div>
                  ))}
                </div>

                {mcu.uartOutput && (
                  <div className="rounded border border-slate-800 bg-black/60 p-1.5 font-mono text-[10px] text-emerald-300">
                    <div className="mb-0.5 text-[9px] text-slate-500 uppercase">UART Serial</div>
                    <pre className="max-h-24 overflow-y-auto whitespace-pre-wrap">{mcu.uartOutput}</pre>
                  </div>
                )}
              </div>
            )}

            {/* Verilog FPGA Fabric Card */}
            {fpga && (
              <div className="space-y-2 rounded-lg border border-purple-500/30 bg-slate-900/75 p-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[10px] font-bold tracking-wider text-purple-300 uppercase">
                      FPGA Synthesis
                    </span>
                    <div className="font-mono text-[10px] text-slate-400">
                      {fpga.boardProfile === 'artix7_35t' ? 'Artix-7 XC7A35T' : 'Lattice iCE40-HX8K'} ·
                      {' '}A:{fpga.bankAVccio.toFixed(1)}V B:{fpga.bankBVccio.toFixed(1)}V
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCodeStudio(true, selectedComp.id)}
                    className="flex items-center gap-1 rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-purple-200 hover:bg-purple-500/30"
                  >
                    <Code2 className="h-3 w-3" /> Verilog
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1 text-center font-mono text-[11px] tabular-nums">
                  <div className="rounded bg-slate-950/70 py-1">
                    <div className="text-[9px] text-slate-500">LUTs</div>
                    <div className="text-purple-300">{fpga.lutCount}</div>
                  </div>
                  <div className="rounded bg-slate-950/70 py-1">
                    <div className="text-[9px] text-slate-500">DFFs</div>
                    <div className="text-cyan-300">{fpga.ffCount}</div>
                  </div>
                  <div className="rounded bg-slate-950/70 py-1">
                    <div className="text-[9px] text-slate-500">NETS</div>
                    <div className="text-emerald-300">{fpga.netCount}</div>
                  </div>
                </div>

                {/* Onboard Slide Switches (SW0..SW3) & Status LEDs (LD0..LD3) */}
                <div className="space-y-1.5 rounded bg-slate-950/60 p-2">
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>Onboard Switches</span>
                    <div className="flex items-center gap-1.5">
                      {[0, 1, 2, 3].map((bit) => {
                        const ledOn = ((fpga.onboardLeds >> bit) & 1) === 1;
                        return (
                          <span
                            key={bit}
                            title={`Onboard LD${bit}: ${ledOn ? 'HIGH' : 'LOW'}`}
                            className={`inline-block h-2 w-2 rounded-full border ${
                              ledOn
                                ? 'border-emerald-300 bg-emerald-400 shadow-[0_0_6px_#10b981]'
                                : 'border-slate-700 bg-slate-800'
                            }`}
                          />
                        );
                      })}
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {[0, 1, 2, 3].map((bit) => {
                      const active = ((fpga.onboardSwitches >> bit) & 1) === 1;
                      return (
                        <button
                          key={bit}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            const nextMask = fpga.onboardSwitches ^ (1 << bit);
                            updateComponentProp(selectedComp.id, 'swMask', nextMask);
                          }}
                          className={`rounded border py-1 font-mono text-[10px] font-semibold transition ${
                            active
                              ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-200'
                              : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                          }`}
                        >
                          SW{bit}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-0.5 font-mono text-[11px] tabular-nums">
                  {Object.entries(fpga.regValues).map(([k, v]) => (
                    <div key={k} className="flex justify-between rounded bg-slate-950/60 px-2 py-0.5">
                      <span className="text-slate-400">{k}</span>
                      <span className="text-purple-200">
                        {v} (0x{v.toString(16)})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Custom IC Quick Actions */}
            {customIc && (
              <div className="space-y-2 rounded-lg border border-cyan-500/30 bg-slate-900/75 p-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold tracking-wider text-cyan-300 uppercase">
                    Custom IC ({customIc.packageType.toUpperCase()} · {customIc.brainMode})
                  </span>
                </div>
                {tel?.scriptError && (
                  <div className="rounded border border-rose-500/40 bg-rose-950/40 px-2 py-1 font-mono text-[10px] text-rose-200">
                    Script error: {tel.scriptError}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowCustomIcStudio(true, customIc.id)}
                    className="flex items-center justify-center gap-1 rounded bg-cyan-500/20 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/30"
                  >
                    <Code2 className="h-3 w-3" /> Edit IC
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const json = serializeCustomIcFile(customIc);
                      const blob = new Blob([json], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const a = window.document.createElement('a');
                      a.href = url;
                      a.download = `${customIc.shortName.toLowerCase()}.ic.json`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                    className="flex items-center justify-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:border-cyan-400"
                  >
                    <Download className="h-3 w-3" /> .ic.json
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="rounded-lg border border-slate-800/80 bg-slate-900/45 p-3 text-xs text-slate-400">
            Select any component on the schematic to inspect real-time voltages, currents, power dissipation, and parameters.
          </div>
        )}

        {/* Netlist & Solver Diagnostics */}
        {diagnostics.length > 0 && (
          <div className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
            <div className="flex items-center gap-1 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
              <Info className="h-3 w-3 text-cyan-400" /> Netlist Diagnostics
            </div>
            {diagnostics.map((d, i) => (
              <div
                key={i}
                className={`rounded px-2 py-1 text-[11px] ${
                  d.severity === 'error'
                    ? 'bg-rose-500/15 text-rose-300'
                    : d.severity === 'warn'
                      ? 'bg-amber-500/15 text-amber-300'
                      : 'bg-slate-800/70 text-slate-300'
                }`}
              >
                {d.message}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
