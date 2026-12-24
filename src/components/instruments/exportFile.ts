/** Downloads made by the instruments (CSV text, screen PNG). */

function saveBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function fileStem(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'capture';
}

/** Saves the instrument screen with a caption strip below it (settings and readings). */
export function savePng(screen: HTMLCanvasElement, filename: string, caption: Array<{ text: string; color: string }>): void {
  const scale = screen.width / Math.max(1, screen.getBoundingClientRect().width);
  const lineH = Math.round(16 * scale);
  const out = document.createElement('canvas');
  out.width = screen.width;
  out.height = screen.height + caption.length * lineH + (caption.length ? Math.round(8 * scale) : 0);
  const ctx = out.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#040812';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(screen, 0, 0);
  ctx.font = `600 ${Math.round(11 * scale)}px ui-monospace, monospace`;
  ctx.textBaseline = 'middle';
  caption.forEach((line, i) => {
    ctx.fillStyle = line.color;
    ctx.fillText(line.text, Math.round(8 * scale), screen.height + Math.round(4 * scale) + lineH * (i + 0.5));
  });
  out.toBlob((blob) => {
    if (blob) saveBlob(filename, blob);
  }, 'image/png');
}
