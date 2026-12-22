import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const expected = new Set(JSON.parse(readFileSync('client-files.json')));
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
for (const name of tracked) {
  if (!expected.delete(name)) throw new Error('Unexpected public source file: ' + name);
}
if (expected.size) throw new Error('Missing client files: ' + [...expected].join(', '));
