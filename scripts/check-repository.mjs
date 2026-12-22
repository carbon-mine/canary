import { readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, sep } from 'node:path';

const required = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', '.github/PULL_REQUEST_TEMPLATE.md'];
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);

for (const file of required) {
  if (!tracked.includes(file) || !readFileSync(file, 'utf8').trim()) {
    throw new Error(`Missing or empty guide: ${file}`);
  }
}

for (const file of tracked.filter(path => path.endsWith('.md'))) {
  const body = readFileSync(file, 'utf8');
  for (const [, href] of body.matchAll(/\]\(([^\s)]+)\)/g)) {
    if (/^(?:[a-z]+:|#|\/)/i.test(href)) continue;
    const target = resolve(dirname(file), decodeURIComponent(href.split(/[?#]/)[0]));
    if (!target.startsWith(process.cwd() + sep) || !statSync(target, { throwIfNoEntry: false })) {
      throw new Error(`${file}: broken link to ${href}`);
    }
  }
}

console.log('Required guides and relative Markdown links checked.');
