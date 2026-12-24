/** The analysis tabs. Each reads the circuit it is given, runs a job in the worker and shows the result. */
import { useState } from 'react';
import type { CircuitDocument } from '../engine/types.ts';
import { isStimulusType, type AcResult } from './ac.ts';
import { acUnsupportedParts, netName, type NetInfo, type Prepared } from './common.ts';
import { downloadCsv, toCsv } from './csv.ts';
import { MAX_SWEEP_TRACES, sweepParamOf, type OpResult, type SweepResult } from './dc.ts';
import { Plot } from './Plot.tsx';
import { formatSI, parseSI } from './plotMath.ts';
import { FFT_SIZES, type FftResult } from './transient.ts';
import type { WindowKind } from './fft.ts';
import { useAnalysisJob } from './useAnalysisJob.ts';
import { CsvButton, DataTable, Field, inputClass, Notices, RunBar, Stat } from './ui.tsx';

export interface TabProps {
  doc: CircuitDocument;
  prepared: Prepared;
  nets: NetInfo[];
}

/** The user's choice while it still exists in the circuit, otherwise a sensible default. */
function pick<T>(chosen: T | null, options: T[], fallback: T | undefined): T | undefined {
  return chosen !== null && options.includes(chosen) ? chosen : (fallback ?? options[0]);
}

/** Net on the second scope probe (usually the output), else the last net. */
function defaultOutput({ doc, prepared, nets }: TabProps): number | undefined {
  const key = doc.probes.filter((p) => p.enabled && p.targetKey)[1]?.targetKey;
  const node = key ? prepared.netlist.pinToNode[key] : undefined;
  if (nets.some((n) => n.node === node)) return node;
  // A net joining several pins, not a loose pin such as an unused meter jack
  return ([...nets].reverse().find((n) => n.label.includes(', ')) ?? nets[nets.length - 1])?.node;
}

function NetSelect({ nets, value, onChange }: { nets: NetInfo[]; value: number | undefined; onChange: (node: number) => void }) {
  return (
    <select className={`${inputClass} max-w-64`} value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>
      {nets.map((n) => (
        <option key={n.node} value={n.node}>
          {netName(n)}
        </option>
      ))}
    </select>
  );
}

const safeName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'circuit';

// ---------------------------------------------------------------------------------------------------------------

function opCsv(r: OpResult): string {
  return toCsv(
    ['kind', 'name', 'pin', 'voltage_V', 'current_A', 'power_W'],
    [
      ...r.nets.map((n) => ['net', n.name, '', n.voltage, null, null]),
      ...r.parts.flatMap((p) => p.pins.map((pin) => ['part', p.label, pin.label, p.vAcross, pin.current, p.power])),
    ],
  );
}

export function OperatingPointTab({ doc }: TabProps) {
  const job = useAnalysisJob<'op'>();
  const r = job.result;
  return (
    <div className="space-y-3">
      <p className="text-slate-400">Steady DC state: capacitors open, inductors shorted, sources at their DC value.</p>
      <div className="flex flex-wrap items-center gap-3">
        <RunBar {...job} onRun={() => job.run({ kind: 'op', request: { doc } })} onCancel={job.cancel} />
        {r && <CsvButton onClick={() => downloadCsv(`${safeName(doc.name)}-dc-operating-point.csv`, opCsv(r))} />}
      </div>
      <Notices error={job.error} warnings={r?.warnings} stale={r !== null && job.doc !== doc} />
      {r && (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <DataTable head={['Net', 'Voltage']} rows={r.nets.map((n) => [n.name, formatSI(n.voltage, 'V')])} />
          <DataTable
            head={['Part', 'V across', 'Current into pin', 'Power']}
            rows={r.parts.map((p) => [
              p.label,
              p.vAcross === null ? '—' : formatSI(p.vAcross, 'V'),
              <span key="i" className="flex flex-col">
                {p.pins.map((pin, k) => (
                  <span key={k}>
                    {pin.label}: {formatSI(pin.current, 'A')}
                  </span>
                ))}
              </span>,
              formatSI(p.power, 'W'),
            ])}
          />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------

function SweepView({ r, name }: { r: SweepResult; name: string }) {
  const [cursor, setCursor] = useState<number | null>(null);
  // The plot needs ascending x; a downward sweep is simply drawn mirrored
  const down = r.x[0]! > r.x[r.x.length - 1]!;
  const order = (a: number[]) => (down ? [...a].reverse() : a);
  const x = order(r.x);
  const xName = `${r.param.component} ${r.param.label.toLowerCase()}`;
  const exportCsv = () =>
    downloadCsv(
      `${safeName(name)}-dc-sweep.csv`,
      toCsv(
        [`${xName} ${r.param.unit}`.trim(), ...r.voltages.map((t) => `${t.name} V`), ...(r.current ? [`${r.current.name} A`] : [])],
        r.x.map((v, i) => [v, ...r.voltages.map((t) => t.y[i]!), ...(r.current ? [r.current.y[i]!] : [])]),
      ),
    );
  return (
    <div className="space-y-3">
      <CsvButton onClick={exportCsv} />
      {r.voltages.length > 0 && (
        <Plot
          title="Net voltages"
          x={x}
          traces={r.voltages.map((t) => ({ name: t.name, y: order(t.y) }))}
          xLog={r.log}
          xName={xName}
          xUnit={r.param.unit}
          yName="Voltage"
          yUnit="V"
          height={r.current ? 240 : 320}
          cursor={cursor}
          onCursor={setCursor}
        />
      )}
      {r.current && (
        <Plot
          title="Current"
          x={x}
          traces={[{ name: r.current.name, y: order(r.current.y) }]}
          xLog={r.log}
          xName={xName}
          xUnit={r.param.unit}
          yName="Current"
          yUnit="A"
          height={200}
          cursor={cursor}
          onCursor={setCursor}
        />
      )}
    </div>
  );
}

export function SweepTab(props: TabProps) {
  const { doc, nets } = props;
  const job = useAnalysisJob<'sweep'>();
  const targets = doc.components.filter((c) => sweepParamOf(c));
  const [compChoice, setComp] = useState<string | null>(null);
  const ids = targets.map((c) => c.id);
  const compId = pick(compChoice, ids, targets.find((c) => c.type === 'dc_source')?.id);
  const target = targets.find((c) => c.id === compId);
  const param = target ? sweepParamOf(target) : null;

  // Start/stop defaults follow the chosen part until the user types their own
  const nominal = target && param ? Number(target.props[param.key] ?? 0) : 0;
  const defaults =
    param?.key === 'wiper'
      ? ['0', '1']
      : param?.key === 'resistance'
        ? [String(Math.max(1, nominal / 10)), String(Math.max(10, nominal * 10))]
        : ['0', String(nominal > 0 ? nominal * 2 : 5)];
  const [range, setRange] = useState<{ id: string; start: string; stop: string } | null>(null);
  const start = range && range.id === compId ? range.start : defaults[0]!;
  const stop = range && range.id === compId ? range.stop : defaults[1]!;
  const [points, setPoints] = useState('201');
  const [log, setLog] = useState(false);
  const [nodeChoice, setNodes] = useState<number[] | null>(null);
  const fallback = defaultOutput(props);
  const nodes = (nodeChoice ?? (fallback === undefined ? [] : [fallback])).filter((n) => nets.some((x) => x.node === n));
  const [currentChoice, setCurrentOf] = useState('');
  const currentOf = doc.components.some((c) => c.id === currentChoice) ? currentChoice : '';

  const run = () =>
    job.run({
      kind: 'sweep',
      request: {
        doc,
        compId: compId ?? '',
        start: parseSI(start),
        stop: parseSI(stop),
        points: parseSI(points) || 201,
        log,
        nodes,
        currentOf: currentOf || undefined,
      },
    });

  if (targets.length === 0) return <p className="text-slate-400">Add a DC source, resistor or potentiometer to sweep.</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Sweep">
          <select className={inputClass} value={compId} onChange={(e) => setComp(e.target.value)}>
            {targets.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label} — {sweepParamOf(c)!.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`From${param?.unit ? ` (${param.unit})` : ''}`}>
          <input className={`${inputClass} w-24`} value={start} onChange={(e) => setRange({ id: compId ?? '', start: e.target.value, stop })} />
        </Field>
        <Field label={`To${param?.unit ? ` (${param.unit})` : ''}`}>
          <input className={`${inputClass} w-24`} value={stop} onChange={(e) => setRange({ id: compId ?? '', start, stop: e.target.value })} />
        </Field>
        <Field label="Points (max 1001)">
          <input className={`${inputClass} w-20`} value={points} onChange={(e) => setPoints(e.target.value)} />
        </Field>
        <label className="flex items-center gap-1.5 pb-1.5 text-slate-300">
          <input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} /> Log steps
        </label>
        <Field label="Also plot the current of">
          <select className={inputClass} value={currentOf} onChange={(e) => setCurrentOf(e.target.value)}>
            <option value="">none</option>
            {doc.components
              .filter((c) => c.type !== 'ground' && c.type !== 'custom_ic')
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
          </select>
        </Field>
      </div>
      <fieldset className="scroller flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
        <legend className="mb-1 text-[11px] font-medium text-slate-400">Plot these nets (up to {MAX_SWEEP_TRACES})</legend>
        {nets.map((n) => {
          const on = nodes.includes(n.node);
          return (
            <button
              key={n.node}
              type="button"
              aria-pressed={on}
              disabled={!on && nodes.length >= MAX_SWEEP_TRACES}
              onClick={() => setNodes(on ? nodes.filter((x) => x !== n.node) : [...nodes, n.node])}
              className={`rounded-md border px-2 py-0.5 disabled:opacity-40 ${on ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100' : 'border-slate-700 text-slate-400 hover:text-slate-200'}`}
            >
              {netName(n)}
            </button>
          );
        })}
      </fieldset>
      <RunBar {...job} disabled={nodes.length === 0 && !currentOf} onRun={run} onCancel={job.cancel} />
      <Notices error={job.error} warnings={job.result?.warnings} stale={job.result !== null && job.doc !== doc} />
      {job.result && <SweepView r={job.result} name={doc.name} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------

function AcView({ r, name }: { r: AcResult; name: string }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const corners = [r.lowCorner && { ...r.lowCorner, side: 'Lower' }, r.highCorner && { ...r.highCorner, side: 'Upper' }].filter(
    (c) => c !== null,
  );
  const markers = corners.map((c) => ({ x: c.freq, label: `−3 dB ${formatSI(c.freq, 'Hz')}` }));
  const exportCsv = () =>
    downloadCsv(
      `${safeName(name)}-ac-response.csv`,
      toCsv(
        ['frequency_Hz', `gain_${r.gainUnit}`, 'phase_deg'],
        r.freq.map((f, i) => [f, r.gainDb[i]!, r.phaseDeg[i]!]),
      ),
    );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-stretch gap-2">
        <Stat label="Peak gain" value={formatSI(r.peak.gainDb, r.gainUnit)} note={`at ${formatSI(r.peak.freq, 'Hz')}`} />
        {corners.map((c) => (
          <Stat key={c.side} label={`${c.side} −3 dB`} value={formatSI(c.freq, 'Hz')} note={`phase ${formatSI(c.phaseDeg, '°', 3)}`} />
        ))}
        {corners.length === 0 && <Stat label="−3 dB" value="none" note="flat over this range" />}
        {r.unityFreq !== null && <Stat label="Unity gain (0 dB)" value={formatSI(r.unityFreq, 'Hz')} />}
      </div>
      <CsvButton onClick={exportCsv} />
      <Plot
        title={`Gain, ${r.sourceName} → ${r.outputName}`}
        x={r.freq}
        traces={[{ name: 'Gain', y: r.gainDb }]}
        xLog
        xName="Frequency"
        xUnit="Hz"
        yName="Gain"
        yUnit={r.gainUnit}
        markers={markers}
        cursor={cursor}
        onCursor={setCursor}
      />
      <Plot
        title="Phase"
        x={r.freq}
        traces={[{ name: 'Phase', y: r.phaseDeg }]}
        xLog
        xName="Frequency"
        xUnit="Hz"
        yName="Phase"
        yUnit="°"
        height={200}
        markers={markers.map((m) => ({ x: m.x, label: '' }))}
        cursor={cursor}
        onCursor={setCursor}
      />
    </div>
  );
}

export function AcTab(props: TabProps) {
  const { doc, nets, prepared } = props;
  const job = useAnalysisJob<'ac'>();
  const sources = doc.components.filter(isStimulusType);
  const [sourceChoice, setSource] = useState<string | null>(null);
  const sourceId = pick(sourceChoice, sources.map((c) => c.id), sources.find((c) => c.type === 'func_gen')?.id);
  const [outChoice, setOut] = useState<number | null>(null);
  const outNode = pick(outChoice, nets.map((n) => n.node), defaultOutput(props));
  const [fStart, setStart] = useState('1');
  const [fStop, setStop] = useState('1M');
  const [ppd, setPpd] = useState('40');
  const unsupported = acUnsupportedParts(prepared);

  if (sources.length === 0) return <p className="text-slate-400">Add a signal generator, DC source or battery to drive the sweep.</p>;
  return (
    <div className="space-y-3">
      <p className="text-slate-400">
        Small-signal response: every part is linearised at the DC operating point and the chosen source is driven with 1 V (or 1 A).
        Parts have no junction capacitance, so very high frequencies are optimistic.
      </p>
      {unsupported.length > 0 && (
        <div role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200">
          <p className="font-semibold">AC response is not available for this circuit. These parts have no small-signal model:</p>
          <ul className="mt-1 list-disc pl-5">
            {unsupported.slice(0, 10).map((u, i) => (
              <li key={i}>
                {u.label}: {u.reason}
              </li>
            ))}
            {unsupported.length > 10 && <li>… and {unsupported.length - 10} more.</li>}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Input source">
          <select className={inputClass} value={sourceId} onChange={(e) => setSource(e.target.value)}>
            {sources.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Output net">
          <NetSelect nets={nets} value={outNode} onChange={setOut} />
        </Field>
        <Field label="From (Hz)">
          <input className={`${inputClass} w-24`} value={fStart} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="To (Hz)">
          <input className={`${inputClass} w-24`} value={fStop} onChange={(e) => setStop(e.target.value)} />
        </Field>
        <Field label="Points per decade">
          <input className={`${inputClass} w-20`} value={ppd} onChange={(e) => setPpd(e.target.value)} />
        </Field>
      </div>
      <RunBar
        {...job}
        disabled={unsupported.length > 0 || outNode === undefined}
        onRun={() =>
          job.run({
            kind: 'ac',
            request: { doc, sourceId: sourceId ?? '', outNode: outNode ?? 0, fStart: parseSI(fStart), fStop: parseSI(fStop), pointsPerDecade: parseSI(ppd) || 40 },
          })
        }
        onCancel={job.cancel}
      />
      <Notices error={job.error} warnings={job.result?.warnings} stale={job.result !== null && job.doc !== doc} />
      {job.result && <AcView r={job.result} name={doc.name} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------

function FftView({ r, name }: { r: FftResult; name: string }) {
  const [timeCursor, setTimeCursor] = useState<number | null>(null);
  const [freqCursor, setFreqCursor] = useState<number | null>(null);
  const [decibels, setDecibels] = useState(true);
  const spec = decibels ? r.amplitude.map((a) => 20 * Math.log10(Math.max(a, 1e-6))) : r.amplitude;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-stretch gap-2">
        <Stat
          label="Strongest tone"
          value={r.fundamental ? formatSI(r.fundamental.freq, 'Hz') : 'none'}
          note={r.fundamental ? `${formatSI(r.fundamental.amplitude, 'V')} peak` : 'the signal does not change'}
        />
        <Stat label="Mean (DC)" value={formatSI(r.dc, 'V')} />
        <Stat label="AC RMS" value={formatSI(r.acRms, 'V')} />
        <Stat label="THD (2nd–10th)" value={r.thdPercent === null ? '—' : `${r.thdPercent.toPrecision(3)} %`} />
        <Stat label="Resolution" value={formatSI(r.sampleRate / r.signal.length, 'Hz', 3)} note={`up to ${formatSI(r.sampleRate / 2, 'Hz', 3)}`} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <CsvButton
          label="Spectrum CSV"
          onClick={() => downloadCsv(`${safeName(name)}-spectrum.csv`, toCsv(['frequency_Hz', 'amplitude_V_peak'], r.freq.map((f, i) => [f, r.amplitude[i]!])))}
        />
        <CsvButton
          label="Waveform CSV"
          onClick={() => downloadCsv(`${safeName(name)}-waveform.csv`, toCsv(['time_s', 'voltage_V'], r.time.map((t, i) => [t, r.signal[i]!])))}
        />
        <label className="flex items-center gap-1.5 text-slate-300">
          <input type="checkbox" checked={decibels} onChange={(e) => setDecibels(e.target.checked)} /> Decibels (dBV peak)
        </label>
      </div>
      <Plot
        title={`Spectrum of ${r.outputName}`}
        x={r.freq}
        traces={[{ name: 'Amplitude', y: spec }]}
        xName="Frequency"
        xUnit="Hz"
        yName="Amplitude"
        yUnit={decibels ? 'dBV' : 'V'}
        height={260}
        cursor={freqCursor}
        onCursor={setFreqCursor}
      />
      <Plot
        title="Recorded waveform"
        x={r.time}
        traces={[{ name: 'Voltage', y: r.signal, color: '#00a888' }]}
        xName="Time"
        xUnit="s"
        yName="Voltage"
        yUnit="V"
        height={200}
        cursor={timeCursor}
        onCursor={setTimeCursor}
      />
    </div>
  );
}

export function FftTab(props: TabProps) {
  const { doc, nets } = props;
  const job = useAnalysisJob<'fft'>();
  const [netChoice, setNet] = useState<number | null>(null);
  const node = pick(netChoice, nets.map((n) => n.node), defaultOutput(props));
  const gen = doc.components.find((c) => c.type === 'func_gen');
  const [rateChoice, setRate] = useState<string | null>(null);
  const rate = rateChoice ?? String(Math.min(500_000, Math.max(100, gen ? Number(gen.props.frequency ?? 120) * 64 : 10_000)));
  const [samples, setSamples] = useState<number>(4096);
  const [settle, setSettle] = useState('0.1');
  const [window, setWindow] = useState<WindowKind>('hann');
  const rateHz = parseSI(rate);

  return (
    <div className="space-y-3">
      <p className="text-slate-400">
        Starts a fresh simulation (analog, logic and firmware), records one net at a fixed rate and shows its frequency content.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Net">
          <NetSelect nets={nets} value={node} onChange={setNet} />
        </Field>
        <Field label="Sample rate (Hz)">
          <input className={`${inputClass} w-24`} value={rate} onChange={(e) => setRate(e.target.value)} />
        </Field>
        <Field label="Samples">
          <select className={inputClass} value={samples} onChange={(e) => setSamples(Number(e.target.value))}>
            {FFT_SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Settle first (s)">
          <input className={`${inputClass} w-20`} value={settle} onChange={(e) => setSettle(e.target.value)} />
        </Field>
        <Field label="Window">
          <select className={inputClass} value={window} onChange={(e) => setWindow(e.target.value as WindowKind)}>
            <option value="hann">Hann</option>
            <option value="blackmanharris">Blackman-Harris</option>
            <option value="rect">Rectangular</option>
          </select>
        </Field>
        <span className="pb-1.5 text-slate-500">{rateHz > 0 ? `captures ${formatSI(samples / rateHz, 's', 3)}` : ''}</span>
      </div>
      <RunBar
        {...job}
        disabled={node === undefined}
        onRun={() =>
          job.run({ kind: 'fft', request: { doc, node: node ?? 0, sampleRate: rateHz, samples, settle: parseSI(settle), window } })
        }
        onCancel={job.cancel}
      />
      <Notices error={job.error} warnings={job.result?.warnings} stale={job.result !== null && job.doc !== doc} />
      {job.result && <FftView r={job.result} name={doc.name} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------

export function ToleranceTab({ doc }: TabProps) {
  const job = useAnalysisJob<'tolerance'>();
  const r = job.result;
  const [percent, setPercent] = useState('5');
  const [runs, setRuns] = useState('200');
  const exportCsv = () =>
    r &&
    downloadCsv(
      `${safeName(doc.name)}-tolerance.csv`,
      toCsv(
        ['net', 'nominal_V', 'min_V', 'mean_V', 'max_V', 'std_dev_V'],
        r.nets.map((n) => [n.name, n.nominal, n.min, n.mean, n.max, n.stdDev]),
      ),
    );
  return (
    <div className="space-y-3">
      <p className="text-slate-400">Solves the DC point many times with every resistor off by a random amount within its tolerance.</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Resistor tolerance (±%)">
          <input className={`${inputClass} w-24`} value={percent} onChange={(e) => setPercent(e.target.value)} />
        </Field>
        <Field label="Runs (max 2000)">
          <input className={`${inputClass} w-24`} value={runs} onChange={(e) => setRuns(e.target.value)} />
        </Field>
        <RunBar {...job} onRun={() => job.run({ kind: 'tolerance', request: { doc, percent: parseSI(percent), runs: parseSI(runs) } })} onCancel={job.cancel} />
        {r && <CsvButton onClick={exportCsv} />}
      </div>
      <Notices error={job.error} warnings={r?.warnings} stale={r !== null && job.doc !== doc} />
      {r && (
        <DataTable
          head={['Net', 'Nominal', 'Lowest', 'Mean', 'Highest', 'Std. deviation']}
          rows={r.nets.map((n) => [n.name, ...[n.nominal, n.min, n.mean, n.max, n.stdDev < 1e-9 ? 0 : n.stdDev].map((v) => formatSI(v, 'V'))])}
        />
      )}
    </div>
  );
}
