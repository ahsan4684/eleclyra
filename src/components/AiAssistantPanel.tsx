import { useMemo, useRef, useState } from 'react';
import { Check, ClipboardCopy, Loader2, Send, Sparkles, X } from 'lucide-react';
import { buildSystemPrompt, buildUserMessage } from '../ai/aiContext.ts';
import { buildDocumentFromSpec, documentToSpec, mcuProgram, parseAiReply, validateAiCode, type AiCodeEdit, type AiReply } from '../ai/aiSpec.ts';
import { askClaude, DEFAULT_AI_MODEL } from '../ai/anthropicClient.ts';
import { saveFile } from '../files/fileLibrary.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import { compileNetlist } from '../engine/netlist.ts';
import { LIMITS } from '../security/limits.ts';
import { useCircuitStore } from '../store/circuitStore.ts';
import { serializeCircuitFile } from '../types/circuit.ts';

const KEY_STORE = 'eleclyra.ai.key';
const MODEL_STORE = 'eleclyra.ai.model';
const MODE_STORE = 'eleclyra.ai.mode';

const EXAMPLES = [
  'Blink an LED on D13 once per second',
  'Make a traffic light with three LEDs',
  'Read a potentiometer and print the value on the serial console',
  'Fade an LED with PWM',
];

function readStore(kind: 'session' | 'local', key: string): string {
  try {
    return (kind === 'session' ? window.sessionStorage : window.localStorage).getItem(key) ?? '';
  } catch {
    return '';
  }
}
function writeStore(kind: 'session' | 'local', key: string, value: string | null): void {
  try {
    const s = kind === 'session' ? window.sessionStorage : window.localStorage;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
  } catch {
    // storage may be blocked
  }
}

interface Applied {
  kind: 'ok' | 'error';
  text: string;
}

export function AiAssistantPanel({ onApplied }: { onApplied?: () => void }) {
  const setShow = useCircuitStore((s) => s.setShowAiAssistant);
  const document = useCircuitStore((s) => s.document);
  const selectedCompIds = useCircuitStore((s) => s.selectedCompIds);
  const activeCodeTargetId = useCircuitStore((s) => s.activeCodeTargetId);
  const importDocument = useCircuitStore((s) => s.importDocument);
  const flashMcuCode = useCircuitStore((s) => s.flashMcuCode);
  const updateComponentProp = useCircuitStore((s) => s.updateComponentProp);
  const compileFpgaCode = useCircuitStore((s) => s.compileFpgaCode);

  const [prompt, setPrompt] = useState('');
  const [task, setTask] = useState<'circuit' | 'code'>('circuit');
  const [useKey, setUseKey] = useState(() => readStore('local', MODE_STORE) !== 'paste');
  const [apiKey, setApiKey] = useState(() => readStore('local', KEY_STORE) || readStore('session', KEY_STORE));
  const [remember, setRemember] = useState(() => readStore('local', KEY_STORE) !== '');
  const [model, setModel] = useState(() => readStore('local', MODEL_STORE) || DEFAULT_AI_MODEL);
  const [busy, setBusy] = useState(false);
  const [pasted, setPasted] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState<AiReply | null>(null);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const programmable = useMemo(
    () => document.components.filter((c) => isMcuComponentType(c.type) || c.type === 'fpga'),
    [document.components],
  );
  const target = useMemo(() => {
    const picked = [...selectedCompIds, activeCodeTargetId ?? ''].find((id) => programmable.some((c) => c.id === id));
    return programmable.find((c) => c.id === picked) ?? programmable[0] ?? null;
  }, [selectedCompIds, activeCodeTargetId, programmable]);

  const effectiveTask = task === 'code' && target ? 'code' : 'circuit';

  const buildMessages = () => {
    const current = document.components.length > 0 ? documentToSpec(document) : undefined;
    return {
      system: buildSystemPrompt(),
      user: buildUserMessage({ request: prompt.trim(), current, target: target?.id, mode: effectiveTask }),
    };
  };

  const takeReply = (text: string) => {
    const parsed = parseAiReply(text);
    if ('error' in parsed) {
      setError(parsed.error);
      setReply(null);
      return;
    }
    setError(null);
    setApplied(null);
    setReply(parsed.reply);
  };

  // Clearing the field or unticking "remember" removes the stored key at once, not at the next request
  const changeKey = (value: string) => {
    setApiKey(value);
    if (value.trim()) return;
    writeStore('local', KEY_STORE, null);
    writeStore('session', KEY_STORE, null);
  };
  const changeRemember = (on: boolean) => {
    setRemember(on);
    if (on) return;
    writeStore('local', KEY_STORE, null);
    writeStore('session', KEY_STORE, apiKey.trim() || null);
  };

  const persistSettings = () => {
    writeStore('local', MODE_STORE, useKey ? 'key' : 'paste');
    writeStore('local', MODEL_STORE, model.trim() || null);
    if (useKey && apiKey.trim()) {
      if (remember) {
        writeStore('local', KEY_STORE, apiKey.trim());
        writeStore('session', KEY_STORE, null);
      } else {
        writeStore('session', KEY_STORE, apiKey.trim());
        writeStore('local', KEY_STORE, null);
      }
    }
  };

  const ask = async () => {
    if (!prompt.trim()) return setError('Write what you want first.');
    persistSettings();
    setBusy(true);
    setError(null);
    setReply(null);
    setApplied(null);
    abortRef.current = new AbortController();
    try {
      const { system, user } = buildMessages();
      const text = await askClaude({ apiKey, model, system, user, signal: abortRef.current.signal });
      takeReply(text);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const copyPrompt = async () => {
    if (!prompt.trim()) return setError('Write what you want first.');
    persistSettings();
    const { system, user } = buildMessages();
    const text = `${system}\n\n# Request\n${user}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
      setError(null);
    } catch {
      setError('The browser did not allow copying. Allow clipboard access and try again.');
    }
  };

  const applyCode = (edits: AiCodeEdit[]): string[] => {
    const done: string[] = [];
    for (const e of edits) {
      const comp = useCircuitStore.getState().document.components.find((c) => c.id === e.target);
      if (!comp) continue;
      if (e.source.length > LIMITS.maxSourceChars) continue;
      if (comp.type === 'fpga') compileFpgaCode(comp.id, e.source);
      else if (isMcuComponentType(comp.type)) {
        const program = mcuProgram(comp, e);
        if ('errors' in program) continue;
        if (e.language === 'python') updateComponentProp(comp.id, 'python', e.source);
        flashMcuCode(comp.id, program.code, program.mode);
      } else continue;
      done.push(comp.label);
    }
    return done;
  };

  const apply = () => {
    if (!reply) return;
    if (reply.circuit) {
      const built = buildDocumentFromSpec(reply.circuit, reply.code ?? []);
      if (!built.document) {
        setApplied({ kind: 'error', text: `Not applied. ${built.errors.join(' ')}` });
        return;
      }
      // keep the board that is being replaced
      let backup = '';
      if (document.components.length > 0) {
        try {
          const json = JSON.stringify(serializeCircuitFile(document, compileNetlist(document.components, document.wires, document.customIcs)));
          const res = saveFile(window.localStorage, `Before AI: ${document.name}`.slice(0, 60), json);
          backup = res.ok ? ` Your previous circuit was saved in Files as "${res.file.name}".` : '';
        } catch {
          backup = '';
        }
      }
      importDocument(built.document);
      onApplied?.();
      const warn = built.warnings.length > 0 ? ` Notes: ${built.warnings.slice(0, 4).join(' ')}` : '';
      setApplied({ kind: 'ok', text: `Circuit built: ${built.document.components.length} parts, ${built.document.wires.length} wire segments.${backup}${warn}` });
      return;
    }
    // check every file before loading any, so a mistake never replaces working code
    const problems = (reply.code ?? []).flatMap((e) => {
      const comp = document.components.find((c) => c.id === e.target);
      return comp ? validateAiCode(comp, e) : [];
    });
    if (problems.length > 0) {
      setApplied({ kind: 'error', text: `Not applied. ${problems.join(' ')}` });
      return;
    }
    const names = applyCode(reply.code ?? []);
    setApplied(
      names.length > 0
        ? { kind: 'ok', text: `Code loaded into ${names.join(', ')} and started. Watch the Console tab in Code.` }
        : { kind: 'error', text: 'No microcontroller or FPGA with that id is on the board.' },
    );
  };

  const preview = useMemo(() => {
    if (!reply?.circuit) return null;
    const built = buildDocumentFromSpec(reply.circuit, reply.code ?? []);
    return { errors: built.errors, warnings: built.warnings, parts: reply.circuit.parts.length, nets: reply.circuit.nets.length };
  }, [reply]);

  const inputCls =
    'w-full rounded border border-slate-700 bg-slate-950/80 px-2 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400';

  return (
    <aside
      aria-label="AI assistant"
      className="glass-panel flex w-[410px] shrink-0 flex-col overflow-hidden rounded-xl border border-fuchsia-500/30"
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-fuchsia-200">
          <Sparkles className="h-4 w-4" /> AI assistant
        </div>
        <button type="button" onClick={() => setShow(false)} aria-label="Close AI assistant" className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="scroller flex-1 space-y-3 overflow-y-auto p-3 text-xs">
        <p className="text-slate-400">
          Say what you want in plain words. The AI builds the circuit (parts and wires) and writes the code for your microcontroller or FPGA. You check it, then press Apply.
        </p>

        <div className="flex gap-1 rounded-md border border-slate-700 bg-slate-900/70 p-0.5">
          {(
            [
              ['circuit', 'Build / change the circuit'],
              ['code', target ? `Write code for ${target.label}` : 'Write code (add a chip first)'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              disabled={id === 'code' && !target}
              onClick={() => setTask(id)}
              className={`flex-1 rounded px-2 py-1 font-semibold transition disabled:opacity-40 ${effectiveTask === id ? 'bg-fuchsia-500/25 text-fuchsia-100' : 'text-slate-400 hover:text-slate-200'}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            maxLength={4000}
            aria-label="What should the AI do?"
            placeholder={effectiveTask === 'code' ? 'e.g. blink the LED on pin D13 and print "tick" every second' : 'e.g. an Arduino that blinks three LEDs in turn'}
            className={`${inputCls} resize-y`}
          />
          <div className="mt-1.5 flex flex-wrap gap-1">
            {EXAMPLES.map((ex) => (
              <button key={ex} type="button" onClick={() => setPrompt(ex)} className="rounded-full border border-slate-700 px-2 py-0.5 text-[10px] text-slate-400 hover:border-fuchsia-400 hover:text-fuchsia-200">
                {ex}
              </button>
            ))}
          </div>
        </div>

        <details className="rounded-md border border-slate-800 bg-slate-900/50 p-2" open={!apiKey && useKey}>
          <summary className="cursor-pointer font-semibold text-slate-200">How to connect the AI</summary>
          <div className="mt-2 space-y-2">
            <label className="flex items-start gap-2">
              <input type="radio" checked={useKey} onChange={() => setUseKey(true)} className="mt-0.5" />
              <span>
                <b className="text-slate-100">Use my Claude API key</b> — answers appear here by themselves.
              </span>
            </label>
            {useKey && (
              <div className="space-y-1.5 pl-5">
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  onChange={(e) => changeKey(e.target.value)}
                  aria-label="Claude API key"
                  placeholder="sk-ant-..."
                  className={inputCls}
                />
                <input value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model" className={inputCls} />
                <label className="flex items-center gap-1.5 text-slate-400">
                  <input type="checkbox" checked={remember} onChange={(e) => changeRemember(e.target.checked)} />
                  Remember the key on this computer (otherwise it is forgotten when you close the tab)
                </label>
                <p className="text-[10px] leading-snug text-amber-300/90">
                  Pressing “Ask AI” sends your request, your circuit and the part list to api.anthropic.com. Your key never goes anywhere else.
                </p>
              </div>
            )}
            <label className="flex items-start gap-2">
              <input type="radio" checked={!useKey} onChange={() => setUseKey(false)} className="mt-0.5" />
              <span>
                <b className="text-slate-100">Copy &amp; paste</b> — no key. Copy the request, paste it into any AI chat, paste its answer back here.
              </span>
            </label>
          </div>
        </details>

        {useKey ? (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void ask()}
              disabled={busy}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-fuchsia-500/80 px-3 py-2 font-bold text-white hover:bg-fuchsia-500 disabled:opacity-60"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {busy ? 'Thinking… (can take a minute)' : 'Ask AI'}
            </button>
            {busy && (
              <button type="button" onClick={() => abortRef.current?.abort()} className="rounded-md border border-slate-600 px-3 text-slate-200 hover:bg-slate-800">
                Stop
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <button type="button" onClick={() => void copyPrompt()} className="flex w-full items-center justify-center gap-1.5 rounded-md bg-fuchsia-500/80 px-3 py-2 font-bold text-white hover:bg-fuchsia-500">
              {copied ? <Check className="h-4 w-4" /> : <ClipboardCopy className="h-4 w-4" />}
              {copied ? 'Copied — paste it into your AI chat' : '1. Copy the request for the AI'}
            </button>
            <textarea
              value={pasted}
              onChange={(e) => setPasted(e.target.value)}
              rows={4}
              aria-label="Paste the AI's answer here"
              placeholder="2. Paste the AI's answer here"
              className={`${inputCls} resize-y font-mono`}
            />
            <button type="button" onClick={() => takeReply(pasted)} disabled={!pasted.trim()} className="w-full rounded-md border border-fuchsia-400/60 px-3 py-1.5 font-semibold text-fuchsia-100 hover:bg-fuchsia-500/10 disabled:opacity-40">
              3. Read the answer
            </button>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
            {error}
          </p>
        )}

        {reply && (
          <div className="space-y-2 rounded-md border border-fuchsia-500/30 bg-slate-900/70 p-3">
            {reply.explanation && <p className="text-slate-100">{reply.explanation}</p>}
            {preview && (
              <p className="text-slate-300">
                Circuit: <b>{preview.parts}</b> parts, <b>{preview.nets}</b> connections.
              </p>
            )}
            {preview && preview.errors.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-rose-200">
                {preview.errors.slice(0, 8).map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            )}
            {preview && preview.errors.length === 0 && preview.warnings.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-amber-200">
                {preview.warnings.slice(0, 6).map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            )}
            {(reply.code ?? []).map((c, i) => (
              <details key={i} className="rounded border border-slate-700 bg-slate-950/70 p-2" open={!reply.circuit}>
                <summary className="cursor-pointer text-slate-200">
                  Code for <b>{c.target}</b> ({c.language}, {c.source.split('\n').length} lines)
                </summary>
                <pre className="scroller mt-1 max-h-56 overflow-auto font-mono text-[10px] whitespace-pre text-emerald-200">{c.source}</pre>
              </details>
            ))}
            {preview && preview.errors.length > 0 ? (
              <p className="text-slate-400">Fix the problems above by asking the AI again with what went wrong.</p>
            ) : (
              <button type="button" onClick={apply} className="w-full rounded-md bg-emerald-500/85 px-3 py-2 font-bold text-white hover:bg-emerald-500">
                {reply.circuit ? 'Apply: build this on the board' : 'Apply: load this code and run it'}
              </button>
            )}
            {reply.circuit && <p className="text-[10px] text-slate-500">Building replaces the board. Your current circuit is saved in Files first.</p>}
          </div>
        )}

        {applied && (
          <p role="status" className={`rounded-md border px-3 py-2 ${applied.kind === 'ok' ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' : 'border-rose-500/40 bg-rose-500/10 text-rose-200'}`}>
            {applied.text}
          </p>
        )}
      </div>
    </aside>
  );
}
