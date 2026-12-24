/** One value slot of a block: pick what kind of value it is, then fill it in. Nests for math and comparisons. */
import { useEffect, useState } from 'react';
import {
  BLOCK_LIMITS,
  clampInt,
  COMPARE_OPS,
  exprChildren,
  FUNCTIONS,
  LOGIC_OPS,
  MATH_OPS,
  num,
  type CompareOp,
  type Expr,
  type ExprKind,
  type FunctionName,
  type LogicOp,
  type MathOp,
} from '../model.ts';
import type { BoardPins, PinOption } from '../pins.ts';

export const FIELD =
  'min-h-6 rounded border border-slate-700 bg-slate-950 px-1 py-0.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-400 focus-visible:ring-1 focus-visible:ring-cyan-400';

export function NumberField({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  // Keeps what is being typed ("-", "") until it is a whole number
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft((d) => (Number(d) === value && d.trim() !== '' ? d : String(value)));
  }, [value]);
  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label={label}
      value={draft}
      onChange={(e) => {
        const text = e.target.value;
        if (!/^-?\d{0,10}$/.test(text)) return;
        setDraft(text);
        if (/\d/.test(text)) onChange(clampInt(Number(text)));
      }}
      onBlur={() => setDraft(String(value))}
      className={`${FIELD} w-16`}
    />
  );
}

export function PinSelect({
  value,
  options,
  onChange,
  label,
}: {
  value: string;
  options: PinOption[];
  onChange: (pin: string) => void;
  label: string;
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={`${FIELD} max-w-28`}>
      {!options.some((o) => o.value === value) && <option value={value}>{value} (not on board)</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

const KIND_LABELS: Record<ExprKind, string> = {
  num: 'number',
  level: 'HIGH / LOW',
  var: 'variable',
  digitalRead: 'read pin',
  analogRead: 'read analog',
  millis: 'time (ms)',
  micros: 'time (\u00b5s)',
  serialAvailable: 'serial bytes waiting',
  serialRead: 'serial read',
  call: 'function',
  math: 'math',
  compare: 'compare',
  logic: 'and / or',
  not: 'not',
};

export interface ExprContext {
  pins: BoardPins;
  variables: string[];
}

const ARG_NAMES: Record<FunctionName, string[]> = {
  random: ['lowest', 'highest'],
  map: ['value', 'from low', 'from high', 'to low', 'to high'],
  constrain: ['value', 'lowest', 'highest'],
  min: ['first', 'second'],
  max: ['first', 'second'],
  abs: ['value'],
};

/** A function with sensible starting values, keeping `first` as its main input. */
function makeCall(fn: FunctionName, first: Expr): Expr {
  const rest: Record<FunctionName, number[]> = { random: [10], map: [0, 1023, 0, 255], constrain: [0, 255], min: [100], max: [100], abs: [] };
  return { kind: 'call', fn, args: [fn === 'random' ? num(1) : first, ...rest[fn].map(num)] };
}

/** Switching kind keeps what was there when it makes sense (e.g. number -> compare keeps it as the left side). */
function convert(from: Expr, kind: ExprKind, ctx: ExprContext): Expr {
  const inner: Expr = 'left' in from ? from.left : from.kind === 'not' ? from.arg : from;
  const digital = ctx.pins.digital[0]!.value;
  switch (kind) {
    case 'num':
      return num(inner.kind === 'num' ? inner.value : 0);
    case 'level':
      return { kind: 'level', value: 'HIGH' };
    case 'var':
      return { kind: 'var', name: ctx.variables[0]! };
    case 'digitalRead':
      return { kind: 'digitalRead', pin: digital };
    case 'analogRead':
      return { kind: 'analogRead', pin: ctx.pins.analog[0]?.value ?? 'A0' };
    case 'millis':
    case 'micros':
    case 'serialAvailable':
    case 'serialRead':
      return { kind };
    case 'call':
      return makeCall('map', inner);
    case 'math':
      return { kind: 'math', op: '+', left: inner, right: num(1) };
    case 'compare':
      return { kind: 'compare', op: '==', left: inner, right: num(0) };
    case 'logic':
      return { kind: 'logic', op: '&&', left: from, right: { kind: 'level', value: 'HIGH' } };
    case 'not':
      return { kind: 'not', arg: from.kind === 'not' ? from.arg : from };
  }
}

const exprHeight = (e: Expr): number => 1 + Math.max(0, ...exprChildren(e).map(exprHeight));

export function ExprField({
  value,
  onChange,
  ctx,
  label,
  depth = 1,
}: {
  value: Expr;
  onChange: (e: Expr) => void;
  ctx: ExprContext;
  label: string;
  depth?: number;
}) {
  const nested = value.kind === 'math' || value.kind === 'compare' || value.kind === 'logic' || value.kind === 'not' || value.kind === 'call';
  const child = (e: Expr, set: (next: Expr) => void, name: string) => (
    <ExprField value={e} onChange={set} ctx={ctx} label={`${label}, ${name}`} depth={depth + 1} />
  );
  const fits = (kind: ExprKind) => {
    if (kind === value.kind) return true;
    if (kind === 'var') return ctx.variables.length > 0;
    if (kind === 'math' || kind === 'compare' || kind === 'logic' || kind === 'not' || kind === 'call') {
      return depth - 1 + exprHeight(convert(value, kind, ctx)) <= BLOCK_LIMITS.maxExprDepth;
    }
    return true;
  };

  return (
    <span
      className={`inline-flex max-w-full flex-wrap items-center gap-1 ${
        nested ? 'rounded-lg border border-slate-600/70 bg-slate-900/70 p-1' : ''
      }`}
    >
      <select
        aria-label={`${label}: kind of value`}
        value={value.kind}
        onChange={(e) => onChange(convert(value, e.target.value as ExprKind, ctx))}
        className={`${FIELD} text-slate-400`}
      >
        {(Object.keys(KIND_LABELS) as ExprKind[]).filter(fits).map((k) => (
          <option key={k} value={k}>
            {KIND_LABELS[k]}
          </option>
        ))}
      </select>

      {value.kind === 'num' && <NumberField label={label} value={value.value} onChange={(n) => onChange(num(n))} />}
      {value.kind === 'level' && (
        <select
          aria-label={label}
          value={value.value}
          onChange={(e) => onChange({ kind: 'level', value: e.target.value === 'LOW' ? 'LOW' : 'HIGH' })}
          className={FIELD}
        >
          <option value="HIGH">HIGH</option>
          <option value="LOW">LOW</option>
        </select>
      )}
      {value.kind === 'var' && (
        <select aria-label={label} value={value.name} onChange={(e) => onChange({ kind: 'var', name: e.target.value })} className={FIELD}>
          {ctx.variables.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      )}
      {(value.kind === 'digitalRead' || value.kind === 'analogRead') && (
        <PinSelect
          label={`${label}: pin`}
          value={value.pin}
          options={value.kind === 'analogRead' ? ctx.pins.analog : ctx.pins.digital}
          onChange={(pin) => onChange({ kind: value.kind, pin })}
        />
      )}
      {(value.kind === 'math' || value.kind === 'compare' || value.kind === 'logic') && (
        <>
          {child(value.left, (left) => onChange({ ...value, left }), 'left side')}
          <select
            aria-label={`${label}: operator`}
            value={value.op}
            onChange={(e) => {
              const op = e.target.value;
              if (value.kind === 'math') onChange({ ...value, op: op as MathOp });
              else if (value.kind === 'compare') onChange({ ...value, op: op as CompareOp });
              else onChange({ ...value, op: op as LogicOp });
            }}
            className={`${FIELD} font-bold text-cyan-300`}
          >
            {(value.kind === 'math' ? MATH_OPS : value.kind === 'compare' ? COMPARE_OPS : LOGIC_OPS).map((op) => (
              <option key={op} value={op}>
                {op === '&&' ? 'and' : op === '||' ? 'or' : op}
              </option>
            ))}
          </select>
          {child(value.right, (right) => onChange({ ...value, right }), 'right side')}
        </>
      )}
      {value.kind === 'call' && (
        <>
          <select
            aria-label={`${label}: function`}
            value={value.fn}
            onChange={(e) => onChange(makeCall(e.target.value as FunctionName, value.args[0]!))}
            className={`${FIELD} font-bold text-cyan-300`}
          >
            {(Object.keys(FUNCTIONS) as FunctionName[]).map((fn) => (
              <option key={fn} value={fn}>
                {fn}
              </option>
            ))}
          </select>
          {value.args.map((arg, i) => (
            <span key={i} className="inline-flex flex-wrap items-center gap-1" title={ARG_NAMES[value.fn][i]}>
              <span className="text-[10px] text-slate-500">{ARG_NAMES[value.fn][i]}</span>
              {child(arg, (next) => onChange({ ...value, args: value.args.map((a, j) => (j === i ? next : a)) }), ARG_NAMES[value.fn][i]!)}
            </span>
          ))}
        </>
      )}
      {value.kind === 'not' && child(value.arg, (arg) => onChange({ kind: 'not', arg }), 'value to flip')}
    </span>
  );
}
