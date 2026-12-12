import s from '../styles/message.module.css';
/**
 * A live region that is always in the DOM so assistive technology announces changes.
 * `danger` (default) is for failed requests; `warn` is for unmet preconditions and validation.
 */
export function ErrorLine({
  text,
  tone = 'danger',
}: {
  text: string | null | undefined;
  tone?: 'danger' | 'warn';
}) {
  return (
    <p role="alert" className={tone === 'warn' ? s.warn : s.error}>
      {text}
    </p>
  );
}
export function ResultLine({ text }: { text: string }) {
  return (
    <p role="status" className={s.result}>
      {text}
    </p>
  );
}
