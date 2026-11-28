import { useState, type FormEvent } from 'react';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './Login.module.css';
interface Props {
  /** Resolves true when the token was accepted; the field is only cleared then. */
  onSubmit: (token: string) => Promise<boolean>;
}
export function Login({ onSubmit }: Props) {
  const [token, setToken] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await onSubmit(token)) setToken('');
  };
  return (
    <section className={f.surface} aria-labelledby="login-title">
      <h1 id="login-title" className={s.title}>
        连接本地工作台
      </h1>
      <form onSubmit={submit}>
        <label className={f.field}>
          本地访问令牌
          <input
            name="token"
            type="password"
            required
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.currentTarget.value)}
          />
        </label>
        <button className={b.primary}>连接工作台</button>
      </form>
    </section>
  );
}
