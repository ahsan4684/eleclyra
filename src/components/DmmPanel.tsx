import { useEffect } from 'react';
import { dmmRedJack, findDmmLeads } from '../canvas/dmmProbe.ts';
import { getAllWorldPins } from '../engine/catalog.ts';
import { DMM_BASE_UNIT, DMM_MODE_LABEL, DMM_MODE_LIST, DMM_RANGES, dmmEng, readDmmMode } from '../engine/models/dmm.ts';
import type { PlacedComponent } from '../engine/types.ts';
import { useCircuitStore } from '../store/circuitStore.ts';
import { BarGraph, SevenSegment, barFraction } from './instruments/dmmFace.tsx';

/** Continuity beeper (opt-in via the `sound` prop); audible while the meter is shown in the inspector. */
function useBeeper(on: boolean): void {
  useEffect(() => {
    if (!on || typeof AudioContext === 'undefined') return;
    const audio = new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 2700;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(audio.destination);
    osc.start();
    return () => {
      osc.stop();
      void audio.close();
    };
  }, [on]);
}

const btn = (active: boolean): string =>
  `rounded border px-1.5 py-1 text-[10px] font-semibold transition ${
    active
      ? 'border-amber-400 bg-amber-400/20 text-amber-200'
      : 'border-slate-700 text-slate-300 hover:border-amber-400/60'
  }`;

export function DmmPanel({ comp }: { comp: PlacedComponent }) {
  const doc = useCircuitStore((s) => s.document);
  const d = useCircuitStore((s) => s.componentTelemetry[comp.id]?.dmm);
  const update = useCircuitStore((s) => s.updateComponentProp);
  const moveRed = useCircuitStore((s) => s.moveDmmRedLead);
  const setTool = useCircuitStore((s) => s.setTool);
  const setViewMode = useCircuitStore((s) => s.setViewMode);

  const mode = readDmmMode(comp);
  const ranges = DMM_RANGES[mode];
  const range = String(comp.props.range ?? 'auto');
  const minMax = String(comp.props.minMax ?? 'off');
  const fuseBlown = Boolean(d?.fuseBlown || comp.props.fuseBlown);
  useBeeper(Boolean(d?.beeping && comp.props.sound));

  const lead = findDmmLeads(doc, comp, 'red')[0];
  const jack = getAllWorldPins(comp, doc.customIcs).find((p) => p.pinId === dmmRedJack(comp));
  const wrongJack =
    lead !== undefined &&
    jack !== undefined &&
    ![lead.points[0], lead.points[lead.points.length - 1]].some((p) => p?.x === jack.x && p?.y === jack.y);

  return (
    <div className="space-y-2 rounded-lg border border-amber-500/30 bg-slate-900/65 p-2.5">
      <div
        className="rounded-md border-4 border-slate-950 bg-gradient-to-b from-[#c3d3ac] to-[#aabb93] px-2 py-1.5 font-mono text-[#1b2616] shadow-[inset_0_2px_6px_rgba(0,0,0,0.35)]"
        data-testid="dmm-readout"
      >
        <div className="flex justify-between text-[10px] font-bold">
          <span>
            {[d?.auto ? 'AUTO' : '', d?.hold ? 'HOLD' : '', d?.rel ? 'REL' : '', d && d.minMax !== 'off' ? d.minMax.toUpperCase() : '', d?.beeping ? 'BEEP' : '', fuseBlown ? 'FUSE' : '']
              .filter(Boolean)
              .join(' ')}
          </span>
          <span>{DMM_MODE_LABEL[mode]}</span>
        </div>
        <div className="flex items-end justify-end gap-1.5 py-1">
          <SevenSegment text={d?.text ?? '----'} />
          <span className="w-9 shrink-0 text-sm font-bold">{d?.unit ?? ''}</span>
        </div>
        <BarGraph fraction={d ? barFraction(d.value, ranges[d.rangeIdx] ?? 0, d.overload) : 0} />
        <div className="flex justify-between gap-2 pt-0.5 text-[10px]">
          <span>{d?.secondary ?? (d ? '' : 'Run the simulation')}</span>
          <span>{d ? `RNG ${d.range}` : ''}</span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1">
        {DMM_MODE_LIST.map((m) => (
          <button
            key={m}
            type="button"
            className={btn(m === mode)}
            onClick={() => {
              update(comp.id, 'range', 'auto');
              update(comp.id, 'mode', m);
            }}
          >
            {DMM_MODE_LABEL[m]}
          </button>
        ))}
      </div>

      <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
        Range
        <select
          aria-label="DMM range"
          value={range}
          disabled={ranges.length === 1}
          onChange={(e) => update(comp.id, 'range', e.target.value)}
          className="rounded border border-slate-700 bg-slate-950/80 px-2 py-1 font-mono text-xs text-slate-100"
        >
          <option value="auto">Auto</option>
          {ranges.length > 1 &&
            ranges.map((fs, i) => (
              <option key={fs} value={String(i + 1)}>
                {dmmEng(fs, DMM_BASE_UNIT[mode])}
              </option>
            ))}
        </select>
      </label>

      <div className="grid grid-cols-4 gap-1">
        <button type="button" className={btn(Boolean(comp.props.hold))} onClick={() => update(comp.id, 'hold', !comp.props.hold)}>
          HOLD
        </button>
        <button type="button" className={btn(Boolean(comp.props.rel))} onClick={() => update(comp.id, 'rel', !comp.props.rel)}>
          REL
        </button>
        <button
          type="button"
          className={btn(minMax !== 'off')}
          onClick={() => update(comp.id, 'minMax', minMax === 'off' ? 'max' : minMax === 'max' ? 'min' : 'off')}
        >
          {minMax === 'off' ? 'MIN/MAX' : minMax.toUpperCase()}
        </button>
        <button type="button" className={btn(Boolean(comp.props.sound))} onClick={() => update(comp.id, 'sound', !comp.props.sound)}>
          Sound
        </button>
      </div>

      {fuseBlown && (
        <button
          type="button"
          className="w-full rounded border border-rose-500 bg-rose-500/20 px-2 py-1 text-[11px] text-rose-200"
          onClick={() => {
            update(comp.id, 'fuseBlown', false);
            update(comp.id, 'fuseReset', Number(comp.props.fuseReset ?? 0) + 1);
          }}
        >
          Fuse blown — replace fuse
        </button>
      )}
      {wrongJack && (
        <button
          type="button"
          className="w-full rounded border border-rose-400/70 px-2 py-1 text-[11px] text-rose-200"
          onClick={() => moveRed(comp.id)}
        >
          Move red lead to the {dmmRedJack(comp) === 'ma' ? 'A' : 'VΩ'} jack
        </button>
      )}
      <button
        type="button"
        className="w-full rounded border border-amber-500/50 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/10"
        onClick={() => {
          setViewMode('2d');
          setTool('dmm');
        }}
      >
        Probe with this meter (D)
      </button>
      <div className="text-[10px] leading-snug text-slate-500">
        {mode === 'dca' || mode === 'aca'
          ? 'Current: break the circuit and put the meter in series (A and COM).'
          : mode === 'ohms' || mode === 'continuity' || mode === 'diode' || mode === 'capacitance'
            ? 'The meter drives its own test source: power the circuit off first.'
            : 'Connect in parallel (VΩ and COM). Input impedance 10 MΩ.'}
      </div>
    </div>
  );
}
