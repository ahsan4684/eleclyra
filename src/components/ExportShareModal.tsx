import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useReturnFocus } from './useReturnFocus';
import { Copy, Download, FileCode2, FileSpreadsheet, Image as ImageIcon, Link2, MonitorDown, PenTool, X } from 'lucide-react';
import { bomCsv } from '../export/bom.ts';
import { downloadBlob, exportFileName } from '../export/download.ts';
import { schematicPng, schematicSvg } from '../export/schematicImage.ts';
import { spiceNetlist } from '../export/spice.ts';
import { canInstall, onInstallChange, promptInstall } from '../share/pwa.ts';
import { SHARE_LIMITS, buildShareUrl, encodeSharePayload, readSharePayload } from '../share/shareLink.ts';
import { useCircuitStore } from '../store/circuitStore.ts';

interface ExportShareModalProps {
  open: boolean;
  onClose: () => void;
}

type Message = { kind: 'ok' | 'warn' | 'error'; text: string };

const MESSAGE_STYLE: Record<Message['kind'], string> = {
  ok: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
  warn: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  error: 'border-rose-500/40 bg-rose-500/10 text-rose-200',
};

const BUTTON = 'flex items-center gap-1.5 rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-slate-200 hover:border-cyan-400';
const PRIMARY = 'flex items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 font-semibold text-cyan-200 hover:bg-cyan-500/25';
const INPUT = 'min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-400';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

export function ExportShareModal({ open, onClose }: ExportShareModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useReturnFocus(open);
  const linkRef = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState('');
  const [pasted, setPasted] = useState('');
  const [message, setMessage] = useState<Message | null>(null);
  const installable = useSyncExternalStore(onInstallChange, canInstall, () => false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setLink('');
      setPasted('');
      setMessage(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // read at click time: the modal should not re-render with every board edit
  const doc = () => useCircuitStore.getState().document;

  const copy = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      linkRef.current?.select();
      return false;
    }
  };

  const makeLink = async () => {
    try {
      const payload = await encodeSharePayload(doc());
      const url = buildShareUrl(payload, window.location);
      setLink(url);
      const copied = await copy(url);
      const done = copied ? 'Link copied.' : 'Link ready: copy it from the box.';
      const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
      if (payload.length > SHARE_LIMITS.warnEncodedChars) {
        setMessage({ kind: 'warn', text: `${done} It is long (${Math.ceil(url.length / 1000)}k characters), so some chat and mail programs may cut it.` });
      } else if (local) {
        setMessage({ kind: 'ok', text: `${done} This app runs on your computer, so the other person pastes the link into the box below in their own Eleclyra.` });
      } else {
        setMessage({ kind: 'ok', text: done });
      }
    } catch (e) {
      setLink('');
      setMessage({ kind: 'error', text: errorText(e) });
    }
  };

  const openPasted = () => {
    const payload = readSharePayload(pasted.trim());
    if (!payload) {
      setMessage({ kind: 'error', text: 'That is not an Eleclyra share link.' });
      return;
    }
    onClose();
    // SharedLinkPrompt takes it from here and asks before replacing anything
    window.location.hash = `c=${payload}`;
  };

  const run = async (what: string, make: () => string | void | Promise<string | void>) => {
    try {
      const note = await make();
      setMessage(note ? { kind: 'warn', text: note } : { kind: 'ok', text: `${what} downloaded.` });
    } catch (e) {
      setMessage({ kind: 'error', text: errorText(e) });
    }
  };

  const exportBom = () =>
    run('Parts list', () => {
      const d = doc();
      downloadBlob(exportFileName(d.name, '-parts.csv'), new Blob([bomCsv(d)], { type: 'text/csv;charset=utf-8' }));
    });
  const exportSpice = () =>
    run('SPICE netlist', () => {
      const d = doc();
      const { text, skipped } = spiceNetlist(d);
      downloadBlob(exportFileName(d.name, '.cir'), new Blob([text], { type: 'text/plain;charset=utf-8' }));
      if (skipped.length > 0) {
        return `SPICE netlist downloaded. ${skipped.length} part${skipped.length > 1 ? 's have' : ' has'} no SPICE equivalent and ${skipped.length > 1 ? 'are' : 'is'} listed in the file as not included.`;
      }
    });
  const exportPng = () =>
    run('PNG picture', async () => {
      const d = doc();
      downloadBlob(exportFileName(d.name, '.png'), await schematicPng(d));
    });
  const exportSvg = () =>
    run('SVG drawing', () => {
      const d = doc();
      downloadBlob(exportFileName(d.name, '.svg'), new Blob([schematicSvg(d)], { type: 'image/svg+xml' }));
    });

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="share-dialog-title" aria-modal="true"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
      className="m-auto w-full max-w-xl rounded-xl border border-cyan-500/30 bg-slate-950/95 p-0 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
        <h1 id="share-dialog-title" className="text-sm font-bold tracking-wide text-cyan-300">
          Share and export
        </h1>
        <form method="dialog">
          <button type="submit" aria-label="Close" className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
            <X className="h-4 w-4" />
          </button>
        </form>
      </div>

      <div className="space-y-4 p-5 text-xs">
        <section className="space-y-2">
          <h2 className="font-semibold text-slate-200">Share as a link</h2>
          <p className="text-slate-400">
            The whole circuit, including its code and custom ICs, is packed into the link itself. Nothing is uploaded.
          </p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void makeLink()} className={PRIMARY}>
              <Link2 className="h-3.5 w-3.5" /> Create link
            </button>
            {link && (
              <>
                <input ref={linkRef} readOnly value={link} aria-label="Share link" onFocus={(e) => e.target.select()} className={INPUT} />
                <button
                  type="button"
                  aria-label="Copy link"
                  onClick={() => void copy(link).then((ok) => ok && setMessage({ kind: 'ok', text: 'Link copied.' }))}
                  className={BUTTON}
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              openPasted();
            }}
          >
            <input value={pasted} onChange={(e) => setPasted(e.target.value)} aria-label="Paste a share link" placeholder="Paste a share link to open it" className={INPUT} />
            <button type="submit" disabled={!pasted.trim()} className={`${BUTTON} disabled:opacity-40`}>
              Open
            </button>
          </form>
        </section>

        <section className="space-y-2">
          <h2 className="font-semibold text-slate-200">Export</h2>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => void exportPng()} className={BUTTON}>
              <ImageIcon className="h-3.5 w-3.5" /> Schematic picture (PNG)
            </button>
            <button type="button" onClick={() => void exportSvg()} className={BUTTON}>
              <PenTool className="h-3.5 w-3.5" /> Schematic drawing (SVG)
            </button>
            <button type="button" onClick={() => void exportBom()} className={BUTTON}>
              <FileSpreadsheet className="h-3.5 w-3.5" /> Parts list (CSV)
            </button>
            <button type="button" onClick={() => void exportSpice()} className={BUTTON}>
              <FileCode2 className="h-3.5 w-3.5" /> SPICE netlist (.cir)
            </button>
          </div>
        </section>

        {installable && (
          <section className="flex items-center justify-between gap-3 rounded-md border border-slate-800 bg-slate-900/60 px-3 py-2">
            <span className="flex items-center gap-2 text-slate-300">
              <Download className="h-3.5 w-3.5 text-cyan-300" /> Install Eleclyra to use it offline in its own window.
            </span>
            <button type="button" onClick={() => void promptInstall()} className={PRIMARY}>
              <MonitorDown className="h-3.5 w-3.5" /> Install app
            </button>
          </section>
        )}

        {message && (
          <p role="status" className={`rounded-md border px-3 py-2 ${MESSAGE_STYLE[message.kind]}`}>
            {message.text}
          </p>
        )}
      </div>
    </dialog>
  );
}
