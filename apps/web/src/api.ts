export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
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
export async function api<T>(method: string, params: object = {}): Promise<T> {
  const r = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params }),
  });
  const body = await json(r);
  if (!r.ok) throw new ApiError((body as { error?: string }).error ?? '请求失败', r.status);
  return body as T;
}
async function post(path: string, body?: object) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok)
    throw new ApiError(((await json(r)) as { error?: string }).error ?? '请求失败', r.status);
}
export const login = (token: string) => post('/login', { token });
export const logout = () => post('/logout');
