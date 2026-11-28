import { spawn } from 'node:child_process';
import { findService } from '../server/discovery.js';
import { ownerTokenFile } from '../server/auth.js';
import { requestOpenLink } from '../server/client.js';
/**
 * Opens the URL in the default browser and reports whether the launcher succeeded.
 * BATON_BROWSER overrides the launcher (used by tests); otherwise `open` on macOS, `xdg-open` elsewhere.
 */
export function openBrowser(url: string): Promise<boolean> {
  const command =
    process.env.BATON_BROWSER ?? (process.platform === 'darwin' ? 'open' : 'xdg-open');
  return new Promise((ok) => {
    const p = spawn(command, [url], { stdio: 'ignore' });
    const timer = setTimeout(() => ok(true), 10000);
    p.on('error', () => {
      clearTimeout(timer);
      ok(false);
    });
    p.on('exit', (code) => {
      clearTimeout(timer);
      ok(code === 0);
    });
  });
}
/** Signs a browser into the service already running for this state directory (legacy `ui open`). */
export async function openRunningService(directory: string, print: boolean) {
  const service = await findService(directory);
  if (service.status !== 'running')
    throw new Error(
      service.status === 'mismatch'
        ? 'running service uses protocol ' +
          service.discovery.protocolVersion +
          ' but this CLI expects a different version; restart the service'
        : 'Baton service is not running for ' + directory + '; start it with `baton start`',
    );
  const link = await requestOpenLink(service.discovery.url, ownerTokenFile(directory));
  if (print) console.log(link.url);
  else if (!(await openBrowser(link.url)))
    throw new Error('could not open a browser; rerun with --print-url');
}
