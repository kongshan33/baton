import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { installRoot } from './state.js';

export type MenubarLaunchResult =
  | { status: 'launched'; appPath: string }
  | {
      status: 'skipped';
      reason: 'disabled' | 'unsupported_platform' | 'not_built' | 'state_mismatch';
    }
  | { status: 'failed'; appPath: string; reason: string };

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return existsSync(parent) ? resolve(realpathSync(parent), basename(path)) : resolve(path);
  }
}

function unescapeXml(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'");
}

/** Reads `BatonStateDirectory` from a built `Baton.app/Contents/Info.plist`. */
export function readMenubarStateDir(appPath: string): string | null {
  const plistPath = resolve(appPath, 'Contents/Info.plist');
  if (!existsSync(plistPath)) return null;
  try {
    const xml = readFileSync(plistPath, 'utf8');
    const match = xml.match(/<key>BatonStateDirectory<\/key>\s*<string>([^<]+)<\/string>/);
    return match ? unescapeXml(match[1].trim()) : null;
  } catch {
    return null;
  }
}

function candidateApps(): string[] {
  const explicit = process.env.BATON_MENUBAR_APP?.trim();
  if (explicit) return [resolve(explicit)];
  return [
    resolve(installRoot(), 'work/p7/macos/Baton.app'),
    resolve(homedir(), 'Applications/Baton.app'),
    '/Applications/Baton.app',
  ];
}

/**
 * Best-effort launch of the macOS menu bar companion (`Baton.app`) in the background when a built
 * bundle exists for `stateDir`. Never throws and never launches an app bound to a different state
 * directory (so isolated test runs do not pop up the user's menu bar app).
 */
export async function launchMenubar(
  stateDir: string,
  options: { disabled?: boolean } = {},
): Promise<MenubarLaunchResult> {
  const envDisabled =
    process.env.BATON_NO_MENUBAR === '1' || process.env.BATON_NO_MENUBAR === 'true';
  if (options.disabled || envDisabled) return { status: 'skipped', reason: 'disabled' };

  const launcher = process.env.BATON_MENUBAR_LAUNCHER?.trim();
  if (!launcher && process.platform !== 'darwin')
    return { status: 'skipped', reason: 'unsupported_platform' };

  const target = canonical(stateDir);
  const existing = candidateApps().filter((app) => existsSync(resolve(app, 'Contents/Info.plist')));
  if (existing.length === 0) return { status: 'skipped', reason: 'not_built' };

  const matched = existing.find((app) => {
    const bound = readMenubarStateDir(app);
    return bound !== null && canonical(bound) === target;
  });
  if (!matched) return { status: 'skipped', reason: 'state_mismatch' };

  const command = launcher || 'open';
  const args = launcher ? [matched] : ['-g', matched];
  return new Promise((done) => {
    const child = spawn(command, args, { stdio: 'ignore' });
    const timer = setTimeout(() => done({ status: 'launched', appPath: matched }), 10000);
    child.on('error', (e) => {
      clearTimeout(timer);
      done({ status: 'failed', appPath: matched, reason: e.message });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) done({ status: 'launched', appPath: matched });
      else done({ status: 'failed', appPath: matched, reason: 'launcher exited with ' + code });
    });
  });
}
