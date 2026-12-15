import { constants, accessSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

const desktopChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Desktop Chrome creates a singleton socket outside the disposable HOME on macOS.
// Playwright's real Chrome Headless Shell needs no desktop profile. Treat it like
// the existing local Chrome executable, never download a browser during checks.
export function testChrome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  browserCache?: string,
) {
  if (env.BATON_CHROME !== undefined) return env.BATON_CHROME;
  if (platform !== 'darwin' || !env.HOME || env.HOME !== env.TMPDIR) return desktopChrome;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  try {
    const cache = browserCache ?? join(userInfo().homedir, 'Library', 'Caches', 'ms-playwright');
    const builds = readdirSync(cache)
      .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    for (const build of builds) {
      const path = join(cache, build, 'chrome-headless-shell-mac-' + arch, 'chrome-headless-shell');
      try {
        accessSync(path, constants.X_OK);
        return path;
      } catch {
        // Incomplete or incompatible installation.
      }
    }
  } catch {
    // No local Playwright installation. Keep the original Chrome checks.
  }
  return desktopChrome;
}

// Chromium on macOS stages downloads in its own temp directory before moving
// them to Playwright. Keep both operations within the existing check grant.
export function chromeLaunch(executablePath: string) {
  const { HOME, TMPDIR, PATH } = process.env;
  return {
    executablePath,
    headless: true,
    ...(process.platform === 'darwin' && TMPDIR && HOME === TMPDIR
      ? { env: { PATH, HOME, TMPDIR, MAC_CHROMIUM_TMPDIR: TMPDIR } }
      : {}),
  };
}
