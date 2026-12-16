import { useEffect, useState } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { buildEditorHref, EDITORS, editorLabel, usePreferredEditor } from './editorLink';
import s from './CodeBlock.module.css';

interface Props {
  code: string;
  label?: string;
  diff?: boolean;
  maxHeight?: string;
  className?: string;
  testId?: string;
  /** Workspace or repository root used to build editor deep-links on diff file/line numbers. */
  basePath?: string | null;
  /** Fallback repo-relative file path when displaying a sliced hunk without a `diff --git` header. */
  filePath?: string | null;
}

type DiffLineKind = 'file' | 'meta' | 'hunk' | 'add' | 'del' | 'context' | 'plain';

interface ParsedDiffLine {
  text: string;
  kind: DiffLineKind;
  file?: string;
  displayLine?: number;
  jumpLine?: number;
}

function isUnifiedDiff(text: string): boolean {
  return /^(?:diff --git |@@ -\d+|--- a\/|\+\+\+ b\/)/m.test(text);
}

function stripGitPrefix(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/^"|"$/g, '');
  if (!trimmed || trimmed === '/dev/null') return undefined;
  return trimmed.replace(/^[ab]\//, '');
}

function parseDiffLines(lines: string[], defaultFile?: string | null): ParsedDiffLine[] {
  let currentFile = defaultFile?.trim() || undefined;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  return lines.map((text) => {
    if (text.startsWith('diff --git ')) {
      inHunk = false;
      const quoted = text.match(/^diff --git "a\/(.+?)" "b\/(.+?)"$/);
      const plain = !quoted ? text.match(/^diff --git a\/(.+?) b\/(.+)$/) : null;
      const nextFile = quoted?.[2] ?? plain?.[2];
      if (nextFile) currentFile = nextFile;
      return { text, kind: 'file', file: currentFile };
    }
    if (text.startsWith('+++ ')) {
      inHunk = false;
      const nextFile = stripGitPrefix(text.slice(4));
      if (nextFile) currentFile = nextFile;
      return { text, kind: 'meta', file: currentFile };
    }
    if (text.startsWith('--- ')) {
      inHunk = false;
      const prevFile = stripGitPrefix(text.slice(4));
      if (!currentFile && prevFile) currentFile = prevFile;
      return { text, kind: 'meta', file: currentFile };
    }
    if (
      text.startsWith('index ') ||
      text.startsWith('new file mode ') ||
      text.startsWith('deleted file mode ') ||
      text.startsWith('rename from ') ||
      text.startsWith('rename to ')
    ) {
      inHunk = false;
      return { text, kind: 'meta', file: currentFile };
    }
    const hunkMatch = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      inHunk = true;
      return {
        text,
        kind: 'hunk',
        file: currentFile,
        jumpLine: Math.max(1, newLine),
      };
    }
    if (inHunk) {
      if (text.startsWith('+')) {
        const lineNo = newLine++;
        return { text, kind: 'add', file: currentFile, displayLine: lineNo, jumpLine: lineNo };
      }
      if (text.startsWith('-')) {
        const lineNo = oldLine++;
        return {
          text,
          kind: 'del',
          file: currentFile,
          displayLine: lineNo,
          jumpLine: Math.max(1, newLine),
        };
      }
      if (text.startsWith('\\ No newline at end of file')) {
        return { text, kind: 'meta', file: currentFile };
      }
      const lineNo = newLine++;
      oldLine++;
      return { text, kind: 'context', file: currentFile, displayLine: lineNo, jumpLine: lineNo };
    }
    return { text, kind: 'plain', file: currentFile };
  });
}

const KIND_CLASS: Partial<Record<DiffLineKind, string>> = {
  file: s.fileLine,
  meta: s.metaLine,
  hunk: s.hunkLine,
  add: s.addLine,
  del: s.delLine,
};

/**
 * High-contrast dark code & unified-diff viewer with bounded scroll height,
 * soft-wrap toggle, verified clipboard copy, and clickable editor file:line jumps.
 */
export function CodeBlock({
  code,
  label,
  diff,
  maxHeight,
  className,
  testId,
  basePath,
  filePath,
}: Props) {
  const { tr } = useI18n();
  const [wrap, setWrap] = useState(true);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [editor, setEditor] = usePreferredEditor();

  useEffect(() => {
    if (copyState === 'idle') return;
    const timer = window.setTimeout(
      () => setCopyState('idle'),
      copyState === 'failed' ? 2800 : 1600,
    );
    return () => window.clearTimeout(timer);
  }, [copyState]);

  async function handleCopy() {
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyState('failed');
        return;
      }
      await navigator.clipboard.writeText(code);
      setCopyState('copied');
    } catch {
      // Never claim clipboard success when writeText fails or is blocked.
      setCopyState('failed');
    }
  }

  const lines = code.split('\n');
  const highlightDiff = diff ?? isUnifiedDiff(code);
  const lineCount = lines.length > 1 && lines.at(-1) === '' ? lines.length - 1 : lines.length;
  const parsed = highlightDiff ? parseDiffLines(lines, filePath) : null;
  const hasLineNumbers = Boolean(parsed?.some((item) => item.displayLine != null));
  const hasEditorLinks = Boolean(
    basePath &&
      parsed?.some((item) => item.file && (item.kind === 'file' || item.jumpLine != null)),
  );
  const activeEditorName = editorLabel(editor);

  return (
    <div className={cx(s.box, className)} data-testid={testId}>
      <div className={s.toolbar}>
        <span className={s.meta}>
          {label && <span className={s.label}>{label}</span>}
          <span className={s.count}>
            {tr(`${lineCount} 行`, `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`)}
          </span>
        </span>
        <div className={s.tools}>
          {hasEditorLinks && (
            <select
              className={s.editorSelect}
              aria-label={tr('点击行号打开的编辑器', 'Editor for line links')}
              value={editor}
              onChange={(event) => setEditor(event.target.value as typeof editor)}
            >
              {EDITORS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className={s.toolBtn}
            aria-pressed={wrap}
            onClick={() => setWrap((prev) => !prev)}
          >
            {wrap ? tr('取消换行', 'No wrap') : tr('自动换行', 'Wrap')}
          </button>
          <button
            type="button"
            className={cx(s.toolBtn, copyState === 'failed' && s.toolBtnFailed)}
            onClick={() => void handleCopy()}
          >
            {copyState === 'copied'
              ? tr('已复制', 'Copied')
              : copyState === 'failed'
                ? tr('复制失败', 'Copy failed')
                : tr('复制', 'Copy')}
          </button>
          <span
            className={s.srOnly}
            role={copyState === 'idle' ? undefined : 'status'}
            aria-live="polite"
            aria-atomic="true"
          >
            {copyState === 'copied'
              ? tr('已复制到剪贴板', 'Copied to clipboard')
              : copyState === 'failed'
                ? tr('未能写入剪贴板，请手动复制', 'Clipboard unavailable. Copy manually.')
                : ''}
          </span>
        </div>
      </div>
      <pre
        tabIndex={0}
        className={cx(s.pre, !wrap && s.nowrap, hasLineNumbers && s.withGutter)}
        style={maxHeight ? { maxHeight } : undefined}
      >
        {parsed
          ? parsed.map((item, i) => {
              const cls = KIND_CLASS[item.kind];
              const suffix = i < parsed.length - 1 ? '\n' : '';
              const lineHref =
                basePath && item.file && item.jumpLine != null
                  ? buildEditorHref(editor, basePath, item.file, item.jumpLine)
                  : null;
              const fileHref =
                basePath && item.file && item.kind === 'file'
                  ? buildEditorHref(editor, basePath, item.file)
                  : null;
              const gutter = hasLineNumbers ? (
                item.displayLine != null && lineHref ? (
                  <a
                    className={s.lineLink}
                    data-inline-link=""
                    href={lineHref}
                    title={tr(
                      `在 ${activeEditorName} 中打开 ${item.file}:${item.jumpLine}`,
                      `Open ${item.file}:${item.jumpLine} in ${activeEditorName}`,
                    )}
                  >
                    {item.displayLine}
                  </a>
                ) : item.kind === 'hunk' && lineHref ? (
                  <a
                    className={s.lineLink}
                    data-inline-link=""
                    href={lineHref}
                    title={tr(
                      `在 ${activeEditorName} 中打开 ${item.file}:${item.jumpLine}`,
                      `Open ${item.file}:${item.jumpLine} in ${activeEditorName}`,
                    )}
                  >
                    :{item.jumpLine}
                  </a>
                ) : (
                  <span className={s.lineNum} aria-hidden="true">
                    {item.displayLine ?? ''}
                  </span>
                )
              ) : null;
              return (
                <span key={i} className={cx(s.row, cls)}>
                  {gutter}
                  {fileHref ? (
                    <a
                      className={s.fileLink}
                      data-inline-link=""
                      href={fileHref}
                      title={tr(
                        `在 ${activeEditorName} 中打开 ${item.file}`,
                        `Open ${item.file} in ${activeEditorName}`,
                      )}
                    >
                      {item.text}
                    </a>
                  ) : (
                    <span className={s.lineText}>{item.text}</span>
                  )}
                  {suffix}
                </span>
              );
            })
          : code}
      </pre>
    </div>
  );
}
