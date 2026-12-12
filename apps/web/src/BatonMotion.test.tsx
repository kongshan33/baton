import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { Hero } from './components/Hero';
import { Mascot } from './components/Mascot';
import { useHomeReaction } from './hooks/useBatonReaction';

let allowed: boolean;
beforeEach(() => {
  allowed = true;
  vi.useFakeTimers();
  const media = new EventTarget();
  vi.stubGlobal('matchMedia', () => Object.assign(media, { matches: allowed }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function reduce() {
  allowed = false;
  act(() => {
    window.matchMedia('').dispatchEvent(new Event('change'));
  });
}
function hero(celebrating = false) {
  return (
    <Hero
      mood="idle"
      greeting="今天"
      canAsk
      goal=""
      busy={false}
      onGoal={vi.fn()}
      onAsk={vi.fn()}
      onManual={vi.fn()}
      celebrating={celebrating}
    />
  );
}

it('types examples only into the idle placeholder and stops on focus or reduced motion', () => {
  render(hero());
  const field = screen.getByRole('textbox');
  expect(screen.queryByText(/协调者会先调查仓库/)).not.toBeInTheDocument();
  const hint = field.getAttribute('placeholder');
  act(() => {
    vi.advanceTimersByTime(1980);
  });
  expect(field.getAttribute('placeholder')).toBe('修复登');
  expect(field).toHaveValue('');
  expect(screen.getByRole('button', { name: '交给 Baton' })).toBeDisabled();
  fireEvent.focus(field);
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(field.getAttribute('placeholder')).toBe(hint);
  fireEvent.blur(field);
  reduce();
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(field.getAttribute('placeholder')).toBe(hint);
});

it('celebrates live clear and delivery transitions once, never the initial snapshot or a resync', () => {
  const { result, rerender } = renderHook(
    ({ project, needs, done }: { project: string; needs: number | null; done: number | null }) =>
      useHomeReaction(project, needs, done),
    {
      initialProps: { project: 'p', needs: 2, done: 0 } as {
        project: string;
        needs: number | null;
        done: number | null;
      },
    },
  );
  expect(result.current.event).toBeNull();
  rerender({ project: 'p', needs: null, done: null });
  rerender({ project: 'p', needs: 0, done: 1 });
  expect(result.current.event).toBeNull();
  rerender({ project: 'p', needs: 1, done: 1 });
  rerender({ project: 'p', needs: 0, done: 1 });
  expect(result.current.event?.reaction).toBe('celebrate');
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  rerender({ project: 'p', needs: 0, done: 1 });
  expect(result.current.event).toBeNull();
  rerender({ project: 'q', needs: 0, done: 3 });
  expect(result.current.event).toBeNull();
  rerender({ project: 'q', needs: 0, done: 4 });
  expect(result.current.event?.reaction).toBe('celebrate');
  reduce();
  expect(result.current.event).toBeNull();
  rerender({ project: 'q', needs: 0, done: 5 });
  expect(result.current.event).toBeNull();
});

it('uses two pill eyes, a single status light and an orbit only while working', () => {
  const { rerender } = render(<Mascot mood="need" />);
  const face = screen.getByRole('img', { name: 'Baton · 需要你' });
  expect(face.querySelectorAll('rect[width="7"][height="13"]')).toHaveLength(2);
  expect(face.querySelectorAll('circle')).toHaveLength(1);
  expect(face.querySelector('circle')).toHaveAttribute('cx', '54');

  rerender(<Mascot mood="work" />);
  expect(face).toHaveAccessibleName('Baton · 正在推进');
  expect(face.querySelector('.orbit')).not.toBeNull();
  reduce();
  expect(face.querySelector('.orbit')).toBeNull();
  expect(face).toHaveAccessibleName('Baton · 正在推进');
});

it('removes the sixteen decorative particles immediately when motion is disabled', () => {
  const { container } = render(hero(true));
  expect(container.querySelectorAll('.burst rect')).toHaveLength(16);
  reduce();
  expect(container.querySelector('[data-reaction]')).toBeNull();
  expect(container.querySelector('.burst')).toBeNull();
});
