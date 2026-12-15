import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import { tr } from '../domain/i18n.js';
import { ImportError, selectedFolder } from './repo.js';
export function pickerArgv() {
  const prompt = tr('选择要导入的 Git 仓库', 'Select a Git repository to import');
  return [
    '/usr/bin/osascript',
    '-e',
    'tell current application to activate',
    '-e',
    `POSIX path of (choose folder with prompt "${prompt}" default location (path to home folder))`,
  ];
}
export function classifyPickerResult(
  code: number | null,
  stdout: string,
  stderr: string,
  timedOut: boolean,
) {
  if (timedOut) return { status: 'timeout' } as const;
  const path = stdout.replace(/\r?\n$/, '').replace(/\/+$/, '') || '/';
  if (code === 0 && isAbsolute(stdout) && !path.includes('\0'))
    return { status: 'picked', path } as const;
  if (code !== 0 && stderr.includes('(-128)')) return { status: 'cancelled' } as const;
  if (/operation not permitted|permission denied|\(-1743\)/i.test(stderr))
    return { status: 'failed', reason: 'tcc_denied' } as const;
  return { status: 'failed', reason: stderr.slice(0, 256) || 'picker_failed' } as const;
}
export class FolderPicker {
  private stop?: () => Promise<void>;
  constructor(
    private readonly kill: (pid: number, opts: { graceMs: number }) => Promise<{ killed: boolean }>,
    private readonly redact: (s: string) => string,
    private readonly argv?: string[],
    private readonly platform = process.platform,
    private readonly timeout = 300000,
  ) {}
  available() {
    try {
      const cmd = (this.argv ?? pickerArgv())[0];
      accessSync(cmd, constants.X_OK);
      return this.platform === 'darwin';
    } catch {
      return false;
    }
  }
  pick() {
    if (!this.available()) throw new ImportError(501, 'picker_unavailable');
    if (this.stop) throw new ImportError(409, 'picker_busy');
    const argv = this.argv ?? pickerArgv();
    const env = Object.fromEntries(
      ['PATH', 'HOME', 'LANG', 'TMPDIR'].flatMap((k) =>
        process.env[k] ? [[k, process.env[k]]] : [],
      ),
    );
    const child = spawn(argv[0], argv.slice(1), {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let stdout = '',
      stderr = '',
      timedOut = false,
      cleanup: Promise<{ killed: boolean }> | undefined;
    const terminate = () =>
      (cleanup ??= child.pid
        ? this.kill(child.pid, { graceMs: 2000 })
        : Promise.resolve({ killed: true }));
    const cancel = () => {
      timedOut = true;
      void terminate();
    };
    const timer = setTimeout(cancel, this.timeout);
    child.stdout.setEncoding('utf8').on('data', (s: string) => {
      stdout = (stdout + s).slice(0, 8192);
    });
    child.stderr.setEncoding('utf8').on('data', (s: string) => {
      stderr = (stderr + s).slice(0, 8192);
    });
    child.on('error', () => {
      stderr = 'picker_failed';
    });
    const done = new Promise<number | null>((ok) => child.once('close', ok)).then(async (code) => {
      clearTimeout(timer);
      if (!(await terminate()).killed) throw new ImportError(409, 'picker_stop_unconfirmed');
      this.stop = undefined;
      const result = classifyPickerResult(code, stdout, this.redact(stderr), timedOut);
      if (result.status !== 'picked') return result;
      try {
        const { selected, root } = selectedFolder(result.path);
        if (root) return { status: 'picked', selected, root, relocated: root !== selected };
      } catch (error) {
        if (error instanceof ImportError && error.code === 'tcc_denied')
          return { status: 'failed', reason: error.code };
        /* A selected path may disappear before validation. */
      }
      return { status: 'not_git_repo' };
    });
    this.stop = async () => {
      cancel();
      await done;
    };
    return done;
  }
  async close() {
    await this.stop?.();
  }
}
