import type { AntiSabotagePolicy, RiskTier } from '../domain/types.js';
import { matchPathPattern } from './diff-parser.js';

const sensitiveComponent =
  /(?:^|[/_.-])(?:auth(?:entication|orization)?|oauth|payments?|billing|migrations?|ci|policy|policies|gates?\d*|kernel)(?:$|[/_.-])/i;
const deliveryControl =
  /^(?:\.github\/(?:workflows|actions)\/|\.circleci\/|apps\/server\/src\/core\/|packages\/harness\/|tools\/remote-authority\/)/i;
const sensitiveFile =
  /(?:^|\/)(?:Jenkinsfile|CODEOWNERS|AGENTS\.md|SKILL\.md|package-lock\.json|npm-shrinkwrap\.json|[^/]+\.lock|pnpm-lock\.yaml|go\.sum|requirements[^/]*\.txt)$/i;
const doc =
  /^(?:[^/.][^/]*\.(?:md|rst)|(?:docs?|guides?)\/.+\.(?:md|rst|txt)|.+\/README\.(?:md|rst))$/i;

export function assessRisk(
  paths: string[],
  policy: AntiSabotagePolicy,
  highContract: boolean,
  previous: RiskTier | undefined,
  ordinaryFiles: boolean,
  escapePaths: ReadonlySet<string> = new Set(),
) {
  const patterns = [...policy.protectedPaths, ...(policy.highRiskPaths ?? [])];
  const sensitivePaths = paths.filter(
    (path) =>
      escapePaths.has(path) ||
      sensitiveComponent.test(path) ||
      deliveryControl.test(path) ||
      sensitiveFile.test(path) ||
      patterns.some((pattern) => matchPathPattern(path, pattern)),
  );
  let tier: RiskTier = 'standard';
  if (previous === 'high' || highContract || sensitivePaths.length) tier = 'high';
  else if (
    previous !== 'standard' &&
    ordinaryFiles &&
    paths.length &&
    paths.every((path) => doc.test(path))
  )
    tier = 'docs';
  return { tier, sensitivePaths };
}
