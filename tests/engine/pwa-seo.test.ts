/** Static files that make the site installable and findable. */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const page = read('index.html');

describe('install and search files', () => {
  it('keeps the search console tag and links the manifest', () => {
    expect(page).toContain('name="google-site-verification" content="XtzxO3lFwFA0kQFnAOFEK5YzGM13P_DAMzDxV36rg7I"');
    expect(page).toContain('rel="manifest" href="/manifest.webmanifest"');
  });

  it('has valid structured data for the canonical address', () => {
    const json = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(page)![1]!;
    const url = /rel="canonical" href="([^"]+)"/.exec(page)![1]!;
    expect(JSON.parse(json).url).toBe(url);
    expect(read('public/sitemap.xml')).toContain(`<loc>${url}</loc>`);
  });

  it('ships every icon the manifest and the service worker name', () => {
    const manifest = JSON.parse(read('public/manifest.webmanifest')) as { icons: { src: string }[] };
    const cached = /const EXTRA = \[([^\]]+)\]/.exec(read('public/sw.js'))![1]!.match(/[\w.-]+\.\w+/g)!;
    for (const file of [...manifest.icons.map((i) => i.src), ...cached]) {
      expect(existsSync(new URL(`../../public/${file}`, import.meta.url)), file).toBe(true);
    }
  });
});
