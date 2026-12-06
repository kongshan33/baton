/**
 * Credential detection for knowledge writes (R16.7). Only categories leave this module; the matched
 * text is never returned, logged or stored.
 */
export type SecretCategory =
  | 'api_key'
  | 'access_token'
  | 'bearer'
  | 'private_key'
  | 'conn_string_password'
  | 'local_credential';

const PATTERNS: [SecretCategory, RegExp][] = [
  ['private_key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ['bearer', /\bBearer\s+[A-Za-z0-9\-._~+/]{20,}=*/i],
  [
    'api_key',
    /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,})/,
  ],
  ['api_key', /\b[A-Za-z0-9_]*(?:API|SECRET)_?KEY\s*[:=]\s*['"]?[A-Za-z0-9_\-/+=]{16,}/i],
  [
    'access_token',
    /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,})/,
  ],
  ['access_token', /\b(?:access|auth|refresh)_?token\s*[:=]\s*['"]?[A-Za-z0-9_\-.]{20,}/i],
  ['access_token', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['conn_string_password', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@[^\s/]+/i],
];
/**
 * Values of credentials present on this machine (from the environment), compared as exact
 * substrings in memory. Short values are ignored to avoid matching ordinary words.
 */
export function localCredentials(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env)
    .filter(
      ([k, v]) =>
        typeof v === 'string' &&
        v.length >= 12 &&
        /(API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET|PASSWORD|_TOKEN)$/.test(k),
    )
    .map(([, v]) => v as string);
}
export function scan(
  text: string,
  local: readonly string[] = localCredentials(),
): SecretCategory[] {
  const found = new Set<SecretCategory>();
  for (const [category, re] of PATTERNS) if (re.test(text)) found.add(category);
  if (local.some((v) => text.includes(v))) found.add('local_credential');
  return [...found];
}

/** Keep references only, resolving rotated credentials at each redaction. */
const integrationEnvNames = new Set<string>();
export function protectEnvironmentReferences(names: readonly string[]) {
  for (const name of names) integrationEnvNames.add(name);
}
export function redactIntegrationValues(text: string) {
  for (const name of integrationEnvNames) {
    const value = process.env[name];
    if (value)
      text = text
        .split(value)
        .join('[REDACTED]')
        .split(encodeURIComponent(value))
        .join('[REDACTED]');
  }
  return text;
}
