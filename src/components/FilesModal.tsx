import { useEffect, useRef, useState } from 'react';
import { useReturnFocus } from './useReturnFocus';
import { Copy, Download, FilePlus2, FolderOpen, Pencil, Save, Trash2, Upload, X } from 'lucide-react';
import {
  cleanFileName,
  deleteFile,
  duplicateFile,
  freeFileName,
  listFiles,
  renameFile,
  saveFile,
  type SavedFile,
} from '../files/fileLibrary.ts';
import { downloadBlob, exportFileName } from '../export/download.ts';
import { useCircuitStore } from '../store/circuitStore.ts';
import { LIMITS } from '../security/limits.ts';

interface FilesModalProps {
  open: boolean;
  onClose: () => void;
  /** Name of the circuit on the board */
  currentName: string;
  /** The circuit on the board as `.circuit.json` text */
  getJson: () => string;
  /** Loads `.circuit.json` text onto the board; throws when the text is not a valid circuit */
  openJson: (json: string) => void;
  /** Empties the board */
  onNewBlank: () => void;
}

export function downloadText(filename: string, text: string): void {
  downloadBlob(filename, new Blob([text], { type: 'application/json' }));
}

const circuitFileName = (name: string) => exportFileName(name, '.circuit.json');

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function FilesModal({ open, onClose, currentName, getJson, openJson, onNewBlank }: FilesModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useReturnFocus(open);
  const pickerRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<SavedFile[]>([]);
  const [name, setName] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmBlank, setConfirmBlank] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);

  const refresh = () => {
    const s = storage();
    setFiles(s ? listFiles(s) : []);
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      refresh();
      setName(currentName);
      setMessage(null);
      setConfirmDelete(null);
      setConfirmBlank(false);
      setRenaming(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, currentName]);

  const say = (kind: 'ok' | 'error', text: string) => setMessage({ kind, text });

  const handleSave = () => {
    const s = storage();
    if (!s) return say('error', 'This browser blocks saving. Use Export to keep the circuit as a file.');
    const res = saveFile(s, name, getJson());
    if (!res.ok) return say('error', res.error);
    // the board takes the saved name, so exports and the next save use it too
    useCircuitStore.setState((st) => ({ document: { ...st.document, name: res.file.name } }));
    setName(res.file.name);
    refresh();
    say('ok', `Saved "${res.file.name}" in this browser.`);
  };

  const handleOpen = (f: SavedFile) => {
    try {
      openJson(f.json);
      say('ok', `Opened "${f.name}".`);
      onClose();
    } catch (e) {
      say('error', `That file could not be opened: ${e instanceof Error ? e.message : 'invalid circuit'}`);
    }
  };

  const handleDelete = (f: SavedFile) => {
    const s = storage();
    if (s && deleteFile(s, f.id)) say('ok', `Deleted "${f.name}". The circuit on the board was not changed.`);
    else say('error', 'The file could not be deleted.');
    setConfirmDelete(null);
    refresh();
  };

  const handleDuplicate = (f: SavedFile) => {
    const s = storage();
    if (!s) return;
    const res = duplicateFile(s, f.id);
    if (res.ok) say('ok', `Duplicated as "${res.file.name}".`);
    else say('error', res.error);
    refresh();
  };

  const handleRename = () => {
    const s = storage();
    if (!s || !renaming) return;
    if (renameFile(s, renaming.id, renaming.value)) say('ok', `Renamed to "${cleanFileName(renaming.value)}".`);
    else say('error', 'That name is already used by another saved file.');
    setRenaming(null);
    refresh();
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    void (async () => {
      let opened = 0;
      const problems: string[] = [];
      for (const file of picked.slice(0, 20)) {
        if (file.size > LIMITS.maxFileBytes) {
          problems.push(`${file.name}: too large`);
          continue;
        }
        const text = await file.text();
        try {
          openJson(text); // validates with the hardened importer; the last valid file stays on the board
          const s = storage();
          opened++;
          if (s) {
            // never overwrite a circuit saved earlier just because the imported file has the same name
            const res = saveFile(s, freeFileName(s, file.name.replace(/\.circuit\.json$|\.json$/i, '')), text);
            // rename only: reopening would ask about unknown scripts a second time
            if (res.ok) useCircuitStore.setState((st) => ({ document: { ...st.document, name: res.file.name } }));
            else problems.push(`${file.name}: opened but not saved. ${res.error}`);
          }
        } catch (err) {
          problems.push(`${file.name}: ${err instanceof Error ? err.message : 'not a circuit file'}`);
        }
      }
      refresh();
      if (problems.length > 0) say('error', `${opened} opened. Could not import: ${problems.join('; ')}`);
      else if (opened > 0) say('ok', `Imported ${opened} file${opened > 1 ? 's' : ''}; they are saved in this browser and the last one is open.`);
    })();
  };

  const kb = (f: SavedFile) => `${Math.max(1, Math.round(f.json.length / 1024))} KB`;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="files-dialog-title" aria-modal="true"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
      className="m-auto w-full max-w-2xl rounded-xl border border-cyan-500/30 bg-slate-950/95 p-0 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
        <h1 id="files-dialog-title" className="text-sm font-bold tracking-wide text-cyan-300">
          Circuit files
        </h1>
        <form method="dialog">
          <button type="submit" aria-label="Close" className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
            <X className="h-4 w-4" />
          </button>
        </form>
      </div>

      <div className="space-y-4 p-5 text-xs">
        <section className="space-y-2">
          <h2 className="font-semibold text-slate-200">This circuit</h2>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label="File name"
              maxLength={LIMITS.maxLabelChars}
              className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100 outline-none focus:border-cyan-400"
            />
            <button type="button" onClick={handleSave} className="flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 font-semibold text-cyan-200 hover:bg-cyan-500/25">
              <Save className="h-3.5 w-3.5" /> Save in browser
            </button>
            <button
              type="button"
              onClick={() => downloadText(circuitFileName(name), getJson())}
              className="flex items-center gap-1 rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-slate-200 hover:border-cyan-400"
            >
              <Download className="h-3.5 w-3.5" /> Export to computer
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => pickerRef.current?.click()}
              className="flex items-center gap-1 rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-slate-200 hover:border-cyan-400"
            >
              <Upload className="h-3.5 w-3.5" /> Import from computer
            </button>
            <input ref={pickerRef} type="file" multiple accept=".json,application/json" aria-label="Import circuit files" className="hidden" onChange={handleImport} />
            {!confirmBlank ? (
              <button
                type="button"
                onClick={() => setConfirmBlank(true)}
                className="flex items-center gap-1 rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-slate-200 hover:border-rose-400"
              >
                <FilePlus2 className="h-3.5 w-3.5" /> New blank circuit
              </button>
            ) : (
              <span className="flex items-center gap-2 rounded-md border border-rose-500/50 bg-rose-500/10 px-3 py-1.5 text-rose-200">
                Clear the board? Unsaved work is lost.
                <button
                  type="button"
                  onClick={() => {
                    onNewBlank();
                    setConfirmBlank(false);
                    onClose();
                  }}
                  className="rounded bg-rose-500 px-2 py-0.5 font-semibold text-white"
                >
                  Clear
                </button>
                <button type="button" onClick={() => setConfirmBlank(false)} className="rounded px-2 py-0.5 text-slate-300 hover:bg-slate-800">
                  Keep
                </button>
              </span>
            )}
          </div>
        </section>

        {message && (
          <p role="status" className={`rounded-md border px-3 py-2 ${message.kind === 'ok' ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' : 'border-rose-500/40 bg-rose-500/10 text-rose-200'}`}>
            {message.text}
          </p>
        )}

        <section className="space-y-2">
          <h2 className="font-semibold text-slate-200">Saved in this browser ({files.length})</h2>
          {files.length === 0 ? (
            <p className="rounded-md border border-slate-800 bg-slate-900/60 px-3 py-4 text-slate-400">
              Nothing saved yet. Type a name above and press “Save in browser”. Saved files stay on this computer and are not uploaded anywhere.
            </p>
          ) : (
            <ul className="scroller max-h-72 space-y-1.5 overflow-y-auto pr-1">
              {files.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-2 rounded-md border border-slate-800 bg-slate-900/70 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    {renaming?.id === f.id ? (
                      <input
                        autoFocus
                        value={renaming.value}
                        onChange={(e) => setRenaming({ id: f.id, value: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleRename();
                          if (e.key === 'Escape') {
                            e.preventDefault(); // cancel the rename only, not the whole dialog
                            setRenaming(null);
                          }
                        }}
                        onBlur={handleRename}
                        aria-label="New file name"
                        className="w-full rounded border border-cyan-500/50 bg-slate-950 px-1.5 py-0.5 text-slate-100 outline-none"
                      />
                    ) : (
                      <div className="truncate font-semibold text-slate-100">{f.name}</div>
                    )}
                    <div className="text-[10px] text-slate-500">
                      {new Date(f.savedAt).toLocaleString()} · {kb(f)}
                    </div>
                  </div>
                  <button type="button" onClick={() => handleOpen(f)} title="Open on the board" className="flex items-center gap-1 rounded px-2 py-1 text-cyan-300 hover:bg-cyan-500/10">
                    <FolderOpen className="h-3.5 w-3.5" /> Open
                  </button>
                  <button type="button" onClick={() => downloadText(circuitFileName(f.name), f.json)} title="Download as a file" className="flex items-center gap-1 rounded px-2 py-1 text-slate-300 hover:bg-slate-800">
                    <Download className="h-3.5 w-3.5" /> Export
                  </button>
                  <button type="button" onClick={() => setRenaming({ id: f.id, value: f.name })} title="Rename" className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => handleDuplicate(f)} title="Duplicate" aria-label={`Duplicate ${f.name}`} className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  {confirmDelete === f.id ? (
                    <span className="flex items-center gap-1.5 text-rose-200">
                      Delete?
                      <button type="button" onClick={() => handleDelete(f)} className="rounded bg-rose-500 px-2 py-0.5 font-semibold text-white">
                        Yes, delete
                      </button>
                      <button type="button" onClick={() => setConfirmDelete(null)} className="rounded px-2 py-0.5 text-slate-300 hover:bg-slate-800">
                        No
                      </button>
                    </span>
                  ) : (
                    <button type="button" onClick={() => setConfirmDelete(f.id)} title="Delete this saved file" className="flex items-center gap-1 rounded px-2 py-1 text-rose-300 hover:bg-rose-500/10">
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </dialog>
  );
}
