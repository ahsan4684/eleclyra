import { sanitizeFileStem } from '../security/safeJson.ts';

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = window.document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  // revoking at once can cancel the download in some browsers
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function exportFileName(circuitName: string, extension: string): string {
  return `${sanitizeFileStem(circuitName, 'circuit')}${extension}`;
}
