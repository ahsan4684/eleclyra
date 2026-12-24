import type { HelpSection } from './content.ts';

/** Sections containing every word of the query, best match first (title, then keywords, then text). */
export function searchHelp(sections: readonly HelpSection[], query: string): HelpSection[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...sections];
  const scored: Array<{ section: HelpSection; score: number; index: number }> = [];
  sections.forEach((section, index) => {
    const title = section.title.toLowerCase();
    const keywords = section.keywords.toLowerCase();
    const body = section.body.join(' ').toLowerCase();
    let score = 0;
    for (const w of words) {
      const s = (title.includes(w) ? 10 : 0) + (keywords.includes(w) ? 5 : 0) + (body.includes(w) ? 1 : 0);
      if (s === 0) return;
      score += s;
    }
    scored.push({ section, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((s) => s.section);
}
