import s from '../styles/message.module.css';
/** A live region that is always in the DOM so assistive technology announces changes. */
export function ErrorLine({ text }: { text: string | null | undefined }) {
  return (
    <p role="alert" className={s.error}>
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
