import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DictationButton } from './components/DictationButton';

function Composer() {
  const input = useRef<HTMLInputElement>(null);
  const [value, onGoal] = useState('补充接口说明');
  return (
    <>
      <input value={value} ref={input} onChange={(e) => onGoal(e.target.value)} />
      <DictationButton input={input} busy={false} onGoal={onGoal} />
    </>
  );
}

class Recognition {
  static latest: Recognition;
  constructor() {
    Recognition.latest = this;
  }
  get processLocally() {
    return this.local;
  }
  set processLocally(value: boolean) {
    this.local = value;
  }
  local = false;
  lang = '';
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  onresult!: (ev: { results: { transcript: string }[][] }) => void;
  onerror!: (ev: { error: string }) => void;
  onend!: () => void;
}
const mic = () => screen.getByRole('button', { name: '开始听写' });
afterEach(() => vi.unstubAllGlobals());

it('starts only on demand, requests on-device recognition and replaces just the selection', () => {
  vi.stubGlobal('SpeechRecognition', Recognition);
  render(<Composer />);
  const goal = screen.getByRole('textbox') as HTMLInputElement;
  goal.setSelectionRange(2, 4);
  fireEvent.click(mic());
  const session = Recognition.latest;
  expect(session.start).toHaveBeenCalledTimes(1);
  expect(session.local).toBe(true);
  expect(session.lang).toBe('zh-CN');
  fireEvent.click(screen.getByRole('button', { name: '结束听写' }));
  expect(session.stop).toHaveBeenCalledTimes(1);
  act(() => {
    session.onresult({ results: [[{ transcript: '安装' }]] });
    session.onend();
  });
  expect(goal).toHaveValue('补充安装说明');
  expect(goal).toHaveFocus();
  expect(mic()).toHaveAttribute('aria-pressed', 'false');
});

it('never starts a recognizer without local-only support', () => {
  const remote = vi.fn();
  vi.stubGlobal('SpeechRecognition', remote);
  render(<Composer />);
  fireEvent.click(mic());
  expect(remote).not.toHaveBeenCalled();
  expect(screen.getByText(/本机听写不可用/).parentElement).toHaveAttribute('data-tone', 'info');
  expect(screen.getByRole('textbox')).toHaveFocus();
});

it('aborts on keyboard edits and Escape, discards late results and reports permission failures', () => {
  vi.stubGlobal('SpeechRecognition', Recognition);
  render(<Composer />);
  fireEvent.click(mic());
  const old = Recognition.latest;
  fireEvent.input(screen.getByRole('textbox'), { target: { value: '手动修改' } });
  expect(old.abort).toHaveBeenCalledOnce();
  act(() => old.onresult({ results: [[{ transcript: '旧值' }]] }));
  expect(screen.getByRole('textbox')).toHaveValue('手动修改');
  fireEvent.click(mic());
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(Recognition.latest.abort).toHaveBeenCalledOnce();
  fireEvent.click(mic());
  act(() => Recognition.latest.onerror({ error: 'not-allowed' }));
  expect(mic()).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByText(/无法使用麦克风/).parentElement).toHaveAttribute('data-tone', 'error');
});
