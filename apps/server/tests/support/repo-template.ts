import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const templates = new Map<string, string>();

/** The seed never leaves this test process. Every checkout gets private files,
 * including its index, object database, refs, config and executable hooks. */
export function freshRepo(destination: string, variant: string, init: (repo: string) => void) {
  if (existsSync(destination)) throw new Error('fixture repository already exists');
  const { HOME, PATH, GIT_CONFIG_GLOBAL, GIT_TEMPLATE_DIR } = process.env;
  const key = JSON.stringify([variant, HOME, PATH, GIT_CONFIG_GLOBAL, GIT_TEMPLATE_DIR]);
  let seed = templates.get(key);
  if (!seed) {
    mkdirSync('work/p0', { recursive: true });
    seed = mkdtempSync(resolve('work/p0/git-template-'));
    const root = seed;
    process.once('exit', () => rmSync(root, { recursive: true, force: true }));
    init(seed);
    templates.set(key, seed);
  }
  cpSync(seed, destination, {
    recursive: true,
    force: false,
    errorOnExist: true,
    verbatimSymlinks: true,
  });
}
