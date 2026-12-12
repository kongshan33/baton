import { getLocale, tr } from './i18n';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
async function json(r: Response): Promise<unknown> {
  try {
    return await r.json();
  } catch {
    return {};
  }
}
/** Calls a service method with the session cookie; errors carry the HTTP status. */
export async function api<T>(
  method: string,
  params: object = {},
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch('/api', {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Baton-Locale': getLocale() },
    body: JSON.stringify({ method, params }),
  });
  const body = await json(r);
  if (!r.ok) {
    const details = (body ?? {}) as Record<string, unknown>;
    throw new ApiError(
      typeof details.error === 'string' ? details.error : tr('请求失败', 'Request failed'),
      r.status,
      details,
    );
  }
  return body as T;
}
async function post(path: string, body?: object) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Baton-Locale': getLocale() },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok)
    throw new ApiError(
      ((await json(r)) as { error?: string }).error ?? tr('请求失败', 'Request failed'),
      r.status,
    );
}
export const connectSession = () => post('/session');
export const logout = () => post('/logout');
