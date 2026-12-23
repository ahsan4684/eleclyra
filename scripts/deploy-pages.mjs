// Builds the site for https://<user>.github.io/eleclyra/ and publishes it to the gh-pages branch: npm run deploy
import { execFileSync, execSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

execSync('npm run build', { stdio: 'inherit', env: { ...process.env, ELECLYRA_BASE: '/eleclyra/' } });

const remote = git(['remote', 'get-url', 'origin']);
const name = git(['config', 'user.name']);
const email = git(['config', 'user.email']);
const source = git(['rev-parse', '--short', 'HEAD']);

const site = mkdtempSync(join(tmpdir(), 'eleclyra-pages-'));
try {
  cpSync('dist', site, { recursive: true });
  writeFileSync(join(site, '.nojekyll'), '');
  git(['init', '-q', '-b', 'gh-pages'], site);
  git(['config', 'user.name', name], site);
  git(['config', 'user.email', email], site);
  git(['config', 'core.autocrlf', 'false'], site);
  git(['add', '-A'], site);
  git(['commit', '-q', '-m', `Publish site built from ${source}`], site);
  // gh-pages holds only build output, so each publish replaces it
  execFileSync('git', ['push', '--force', remote, 'gh-pages'], { cwd: site, stdio: 'inherit' });
} finally {
  rmSync(site, { recursive: true, force: true });
}
console.log('Published. GitHub Pages takes a minute or two to update.');
