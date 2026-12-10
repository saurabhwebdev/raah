import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const p = (...a) => join(root, ...a);
export const exists = (...a) => existsSync(p(...a));
export const text = (...a) => readFileSync(p(...a), 'utf8');
export const json = (...a) => JSON.parse(text(...a));
