import { redactIntegrationValues } from '../domain/secrets.js';
/** Replaces login codes, bearer values, session cookies and known token values with a placeholder. */
export function redact(text: string, secrets: string[] = []) {
  let out = text
    .replace(/([?&]code=)[^&\s"'`]+/g, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/(baton_session=)[^;\s,"'`]+/g, '$1[REDACTED]');
  for (const s of secrets) {
    if (s.length < 16) continue;
    out = out.split(s).join('[REDACTED]');
    const encoded = encodeURIComponent(s);
    if (encoded !== s) out = out.split(encoded).join('[REDACTED]');
  }
  return redactIntegrationValues(out);
}
