/**
 * v0.8 Squash Commit Trailers (R33.4, Task 36.3).
 * Shared by Merge_Queue (commit generation) and offline `baton verify <commit>`.
 */
export interface BatonCommitTrailers {
  taskId: string;
  policyHash: string;
  gatesPassed: string[];
  reviewedBy: string;
  treeHash: string;
  evidenceDigest: string;
}

export const REQUIRED_BATON_TRAILERS = [
  'Baton-Task',
  'Baton-Policy-Hash',
  'Baton-Gates-Passed',
  'Baton-Reviewed-By',
  'Baton-Tree-Hash',
  'Baton-Evidence-Digest',
] as const;

export type BatonTrailerKey = (typeof REQUIRED_BATON_TRAILERS)[number];

/** Formats the 6 v0.8 Baton trailers into canonical git trailer lines. */
export function formatBatonTrailers(t: BatonCommitTrailers): string {
  return [
    `Baton-Task: ${t.taskId}`,
    `Baton-Policy-Hash: ${t.policyHash}`,
    `Baton-Gates-Passed: ${t.gatesPassed.join(',')}`,
    `Baton-Reviewed-By: ${t.reviewedBy}`,
    `Baton-Tree-Hash: ${t.treeHash}`,
    `Baton-Evidence-Digest: ${t.evidenceDigest}`,
  ].join('\n');
}

/** Appends v0.8 Baton trailers to a commit message with a blank line separator when needed. */
export function appendBatonTrailers(commitMessage: string, t: BatonCommitTrailers): string {
  const trimmed = commitMessage.trimEnd();
  return `${trimmed}\n\n${formatBatonTrailers(t)}\n`;
}

export interface ParsedBatonTrailers {
  ok: boolean;
  missing: BatonTrailerKey[];
  raw: Partial<Record<BatonTrailerKey, string>>;
  trailers?: BatonCommitTrailers;
}

/** Parses and validates the 6 mandatory v0.8 Baton trailers from a raw commit message. */
export function parseBatonTrailers(commitMessage: string): ParsedBatonTrailers {
  const raw: Partial<Record<BatonTrailerKey, string>> = {};
  const lines = commitMessage.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^(Baton-[A-Za-z-]+):\s*(.+?)\s*$/);
    if (!m) continue;
    const key = m[1] as BatonTrailerKey;
    if ((REQUIRED_BATON_TRAILERS as readonly string[]).includes(key)) {
      raw[key] = m[2];
    }
  }
  const missing = REQUIRED_BATON_TRAILERS.filter((k) => !raw[k]?.trim());
  if (missing.length > 0) {
    return { ok: false, missing, raw };
  }
  return {
    ok: true,
    missing: [],
    raw,
    trailers: {
      taskId: raw['Baton-Task']!,
      policyHash: raw['Baton-Policy-Hash']!,
      gatesPassed: raw['Baton-Gates-Passed']!.split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      reviewedBy: raw['Baton-Reviewed-By']!,
      treeHash: raw['Baton-Tree-Hash']!,
      evidenceDigest: raw['Baton-Evidence-Digest']!,
    },
  };
}
