import { readConfigGroup } from './config.js';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { checkerRuntime } from '../workspace/offline-check.js';
import { createCommitTree, type GitIdentity } from './commit.js';
import { runGitChild } from './git-child.js';

export type SignFormat = 'openpgp' | 'ssh' | 'x509';
export type SignFailureReason = 'locked' | 'key_missing' | 'unsupported_format' | 'other';

export interface SigningConfig {
  required: boolean;
  format: SignFormat;
  signingKey: string | null;
  gpgProgram: string | null;
}

export function redactGitOutput(raw: string): string {
  return raw
    .replace(/([a-z]+:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,})\b/g, '[REDACTED]')
    .replace(/--passphrase\S*\s+\S+/gi, '--passphrase [REDACTED]');
}

/** Reads repository signing config and combines with project `requireSigning` flag (R25.15). */
export function readSigningConfig(repoPath: string, projectRequireSigning: boolean): SigningConfig {
  const get = (args: string[]) => {
    const r = spawnSync('git', ['-C', repoPath, ...args], {
      encoding: 'utf8',
      timeout: 5_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return r.status === 0 ? r.stdout.trim() : '';
  };
  const gpgSign = get(['config', '--bool', '--get', 'commit.gpgsign']) === 'true';
  const config = readConfigGroup(repoPath, 'signing');
  const value = (key: string) => (config ? config.get(key) : get(['config', '--get', key]));
  const rawFormat = (value('gpg.format') || 'openpgp').toLowerCase();
  const format: SignFormat =
    rawFormat === 'ssh' ? 'ssh' : rawFormat === 'x509' ? 'x509' : 'openpgp';
  const signingKey = value('user.signingkey') || null;
  const gpgProgram = value('gpg.program') || null;
  return {
    required: projectRequireSigning || gpgSign,
    format,
    signingKey,
    gpgProgram,
  };
}

/**
 * Pure environment sanitizer for non-interactive signing (R25.16, Property 80 & 81):
 * Removes `GPG_TTY` and `DISPLAY`, sets `SSH_ASKPASS_REQUIRE=never`, never passes `--passphrase*`.
 */
export function signingEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  origGpgProgram?: string | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (k === 'GPG_TTY' || k === 'DISPLAY') continue;
    out[k] = v;
  }
  out.SSH_ASKPASS_REQUIRE = 'never';
  out.GIT_TERMINAL_PROMPT = '0';
  if (origGpgProgram) out.BATON_ORIG_GPG = origGpgProgram;
  return out;
}

/** Pure classifier for signing failures (R25.17～25.19, Property 80). */
export function classifySignFailure(
  format: SignFormat,
  exitCode: number | null,
  stderr: string,
): SignFailureReason {
  if (format === 'x509') return 'unsupported_format';
  const text = stderr.toLowerCase();
  if (
    text.includes('no secret key') ||
    text.includes('signingkey') ||
    text.includes('key missing') ||
    text.includes('not configured')
  ) {
    return 'key_missing';
  }
  if (
    exitCode === null ||
    (format === 'ssh' && text.includes('no private key found')) ||
    text.includes('pinentry') ||
    text.includes('no passphrase') ||
    text.includes('passphrase') ||
    text.includes('agent') ||
    text.includes('locked') ||
    text.includes('cancelled') ||
    text.includes('inappropriate ioctl') ||
    text.includes('timeout')
  ) {
    return 'locked';
  }
  return 'other';
}

/** Checks whether a commit object carries a `gpgsig` or `gpgsig-sha256` header (R25.16, Property 80). */
export function commitHasSignatureHeader(repoPath: string, commitSha: string): boolean {
  const r = spawnSync('git', ['-C', repoPath, 'cat-file', 'commit', commitSha], {
    encoding: 'utf8',
    timeout: 5_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.status !== 0) return false;
  return /^(?:gpgsig|gpgsig-sha256) /m.test(r.stdout);
}

/** Pre-checks agent cache availability before attempting signing (R25.17). */
export function precheckSigningAgent(cfg: SigningConfig): {
  ok: boolean;
  reason?: SignFailureReason;
} {
  if (!cfg.required) return { ok: true };
  if (cfg.format === 'x509') return { ok: false, reason: 'unsupported_format' };
  if (cfg.format === 'ssh') {
    if (!cfg.signingKey) return { ok: false, reason: 'key_missing' };
    const r = spawnSync('ssh-add', ['-L'], {
      encoding: 'utf8',
      timeout: 5_000,
      env: signingEnv(process.env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.status !== 0 || !r.stdout.trim()) return { ok: false, reason: 'locked' };
    return { ok: true };
  }
  // OpenPGP
  const r = spawnSync('gpg-connect-agent', ['KEYINFO --list', '/bye'], {
    encoding: 'utf8',
    timeout: 5_000,
    env: signingEnv(process.env, cfg.gpgProgram),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.status !== 0) return { ok: false, reason: 'locked' };
  return { ok: true };
}

/**
 * Creates a squash commit, enforcing non-interactive signing when required (R25.15～25.20, Property 80).
 * Never produces an unsigned commit when `cfg.required` is true.
 */
export function createSignedSquashCommit(input: {
  repoPath: string;
  tree: string;
  parent: string;
  message: string;
  identity: GitIdentity;
  signing: SigningConfig;
  gpgWrapperPath?: string;
}):
  | { ok: true; commit: string; signatureStatus: 'signed' | 'unsigned' }
  | { ok: false; reason: SignFailureReason; detail: string } {
  if (!input.signing.required) {
    const res = createCommitTree({
      repoPath: input.repoPath,
      tree: input.tree,
      parent: input.parent,
      message: input.message,
      identity: input.identity,
    });
    if (!res.ok) {
      return { ok: false, reason: 'other', detail: redactGitOutput(res.stderr) };
    }
    return { ok: true, commit: res.commit, signatureStatus: 'unsigned' };
  }

  if (input.signing.format === 'x509') {
    return {
      ok: false,
      reason: 'unsupported_format',
      detail: 'x509 signing format is not supported',
    };
  }

  if (input.signing.format === 'ssh') {
    const agent = precheckSigningAgent(input.signing);
    if (!agent.ok)
      return { ok: false, reason: agent.reason!, detail: 'SSH signing agent unavailable' };
  }
  const env = signingEnv(process.env, input.signing.gpgProgram);
  return runSignedCommitTreeDirect(input, env);
}

function runSignedCommitTreeDirect(
  input: {
    repoPath: string;
    tree: string;
    parent: string;
    message: string;
    identity: GitIdentity;
    signing: SigningConfig;
    gpgWrapperPath?: string;
  },
  env: Record<string, string>,
):
  | { ok: true; commit: string; signatureStatus: 'signed' }
  | { ok: false; reason: SignFailureReason; detail: string } {
  const preArgs: string[] = ['-C', input.repoPath];
  if (input.signing.format === 'openpgp') {
    const wrapper =
      input.gpgWrapperPath ?? resolve(dirname(checkerRuntime().script), 'gpg-nopin.sh');
    if (!existsSync(wrapper))
      return { ok: false, reason: 'other', detail: 'non-interactive GPG wrapper unavailable' };
    preArgs.push('-c', `gpg.program=${wrapper}`, '-c', `gpg.openpgp.program=${wrapper}`);
  }
  const signFlag = input.signing.signingKey ? `-S${input.signing.signingKey}` : '-S';
  const args = [
    ...preArgs,
    'commit-tree',
    input.tree,
    '-p',
    input.parent,
    signFlag,
    '-m',
    input.message,
  ];
  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith('GIT_')) mergedEnv[k] = v;
  }
  mergedEnv.GIT_AUTHOR_NAME = input.identity.name;
  mergedEnv.GIT_AUTHOR_EMAIL = input.identity.email;
  mergedEnv.GIT_COMMITTER_NAME = input.identity.name;
  mergedEnv.GIT_COMMITTER_EMAIL = input.identity.email;
  mergedEnv.GIT_TERMINAL_PROMPT = '0';

  const r = runGitChild(args, mergedEnv, 30000);
  if (r.status !== 0) {
    const reason = classifySignFailure(input.signing.format, r.status, r.stderr ?? '');
    return { ok: false, reason, detail: redactGitOutput(r.stderr ?? 'signing failed') };
  }
  const commit = r.stdout.trim();
  if (!commit || !commitHasSignatureHeader(input.repoPath, commit)) {
    return {
      ok: false,
      reason: 'other',
      detail: 'signed commit missing gpgsig header; refusing unsigned commit',
    };
  }
  return { ok: true, commit, signatureStatus: 'signed' };
}
