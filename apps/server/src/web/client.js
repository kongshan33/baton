export async function api(method, params = {}) {
  const r = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params }),
  });
  const b = await r.json();
  if (!r.ok) throw Object.assign(Error(b.error), { status: r.status });
  return b;
}
