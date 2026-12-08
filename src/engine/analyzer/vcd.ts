import type { LogicChannelMeta, LogicSampleEvent } from '../types.ts';

function vcdSignalId(index: number): string {
  // Printable non-whitespace ASCII identifiers from '!' (33) to '~' (126)
  const alphabetSize = 94;
  if (index < alphabetSize) {
    return String.fromCharCode(33 + index);
  }
  const hi = Math.floor(index / alphabetSize) - 1;
  const lo = index % alphabetSize;
  return `${String.fromCharCode(33 + hi)}${String.fromCharCode(33 + lo)}`;
}

function sanitizeVcdName(name: string, index: number): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^_+/, '');
  return cleaned.length > 0 ? cleaned : `sig_${index}`;
}

/**
 * Generates an IEEE 1364-2001 standard Value Change Dump (.vcd) file string
 * compatible with GTKWave, PulseView / sigrok, and WaveDrom.
 */
export function exportLogicCaptureToVcd(
  channels: LogicChannelMeta[],
  samples: LogicSampleEvent[],
  circuitName = 'Eleclyra',
): string {
  const lines: string[] = [];
  const isoDate = new Date().toISOString();

  lines.push(`$date\n   ${isoDate}\n$end`);
  lines.push(`$version\n   Eleclyra Mixed-Signal Logic Analyzer (${circuitName})\n$end`);
  lines.push(`$timescale 1us $end`);
  lines.push(`$scope module logic_capture $end`);

  const ids: string[] = [];
  const usedNames = new Set<string>();
  for (let i = 0; i < channels.length; i++) {
    const id = vcdSignalId(i);
    ids.push(id);
    let sigName = sanitizeVcdName(channels[i]!.label, i);
    if (usedNames.has(sigName)) sigName = `${sigName}_${i}`;
    usedNames.add(sigName);
    lines.push(`$var wire 1 ${id} ${sigName} $end`);
  }

  lines.push(`$upscope $end`);
  lines.push(`$enddefinitions $end`);

  if (channels.length === 0 || samples.length === 0) {
    lines.push(`$dumpvars\n$end`);
    return `${lines.join('\n')}\n`;
  }

  const t0 = samples[0]!.t;
  const initBits = samples[0]!.bits;

  lines.push(`#0`);
  lines.push(`$dumpvars`);
  for (let i = 0; i < channels.length; i++) {
    const bit = (initBits >>> i) & 1;
    lines.push(`${bit}${ids[i]}`);
  }
  lines.push(`$end`);

  let prevBits = initBits;
  let lastUs = 0;

  for (let k = 1; k < samples.length; k++) {
    const ev = samples[k]!;
    const changed = ev.bits ^ prevBits;
    if (changed === 0) continue;

    let us = Math.round((ev.t - t0) * 1e6);
    if (us <= lastUs) us = lastUs + 1;
    lastUs = us;

    lines.push(`#${us}`);
    for (let i = 0; i < channels.length; i++) {
      if ((changed >>> i) & 1) {
        const bit = (ev.bits >>> i) & 1;
        lines.push(`${bit}${ids[i]}`);
      }
    }
    prevBits = ev.bits;
  }

  return `${lines.join('\n')}\n`;
}
