/** Git can replace an ignored file or a directory containing it during a tree update. */
export function pathCollisions(
  others: readonly string[],
  incoming: readonly string[],
  ignoreCase = false,
) {
  const key = (path: string) => (ignoreCase ? path.normalize('NFC').toLowerCase() : path);
  const files = new Set(incoming.map(key));
  const parents = new Set<string>();
  function anyParent(path: string, match: (prefix: string) => boolean) {
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      if (match(path.slice(0, i))) return true;
    }
    return false;
  }
  for (const path of files)
    anyParent(path, (prefix) => {
      parents.add(prefix);
      return false;
    });
  return others
    .filter((path) => {
      const name = key(path);
      return files.has(name) || parents.has(name) || anyParent(name, (prefix) => files.has(prefix));
    })
    .sort();
}
