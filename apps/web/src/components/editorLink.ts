import { useEffect, useState } from 'react';

export type EditorId = 'vscode' | 'cursor' | 'windsurf' | 'zed';

export const EDITORS: ReadonlyArray<{ id: EditorId; label: string; scheme: string }> = [
  { id: 'vscode', label: 'VS Code', scheme: 'vscode' },
  { id: 'cursor', label: 'Cursor', scheme: 'cursor' },
  { id: 'windsurf', label: 'Windsurf', scheme: 'windsurf' },
  { id: 'zed', label: 'Zed', scheme: 'zed' },
];

const STORAGE_KEY = 'baton.editor';
const listeners = new Set<(editor: EditorId) => void>();

function isEditorId(value: string | null): value is EditorId {
  return EDITORS.some((item) => item.id === value);
}

export function getPreferredEditor(): EditorId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isEditorId(stored)) return stored;
  } catch {
    // Storage unavailable; fall back to default.
  }
  return 'vscode';
}

export function setPreferredEditor(next: EditorId) {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Ignore storage errors.
  }
  for (const listener of listeners) listener(next);
}

export function usePreferredEditor(): [EditorId, (next: EditorId) => void] {
  const [editor, setEditor] = useState<EditorId>(getPreferredEditor);
  useEffect(() => {
    listeners.add(setEditor);
    return () => {
      listeners.delete(setEditor);
    };
  }, []);
  return [editor, setPreferredEditor];
}

export function editorLabel(id: EditorId): string {
  return EDITORS.find((item) => item.id === id)?.label ?? 'VS Code';
}

export function parseFileLocation(location: string): { file: string; line?: number } {
  const match = location.match(/^(.+?):(\d+)$/);
  if (!match) return { file: location };
  const line = Number(match[2]);
  return Number.isInteger(line) && line > 0 ? { file: match[1], line } : { file: location };
}

function encodePath(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/');
  const withLeadingSlash = normalized.startsWith('/') ? normalized : `/${normalized}`;
  return withLeadingSlash
    .split('/')
    .map((segment, index) => {
      if (index === 1 && /^[a-zA-Z]:$/.test(segment)) return segment;
      return encodeURIComponent(segment);
    })
    .join('/');
}

/**
 * Builds a local editor deep-link (`vscode://file/...`, `cursor://file/...`, etc.)
 * from a workspace/repository base path and a repo-relative file path.
 */
export function buildEditorHref(
  editor: EditorId,
  basePath: string | null | undefined,
  relativeFile: string | null | undefined,
  line?: number | null,
): string | null {
  const root = basePath?.trim();
  const rel = relativeFile?.trim();
  if (!root || !rel || rel === '/dev/null') return null;

  const cleanRel = rel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (cleanRel.split('/').includes('..')) return null;

  const cleanRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const fullPath =
    cleanRel.startsWith(`${cleanRoot}/`) || cleanRel === cleanRoot
      ? cleanRel
      : `${cleanRoot}/${cleanRel.replace(/^\/+/, '')}`;

  const scheme = EDITORS.find((item) => item.id === editor)?.scheme ?? 'vscode';
  const lineSuffix = line != null && Number.isInteger(line) && line > 0 ? `:${line}` : '';
  return `${scheme}://file${encodePath(fullPath)}${lineSuffix}`;
}

export function openEditorHref(href: string) {
  const link = document.createElement('a');
  link.href = href;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
