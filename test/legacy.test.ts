import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { vi } from 'vitest';

import type { Updater } from '../src/index';

// Use the oldest supported renderer for this file, even in a matrix run.
// Both the renderer and the hook must load the same copy of React.
const load = createRequire(resolve(__dirname, 'react16/package.json'));
const React: typeof import('react') = load('react');
const ReactDOM: typeof import('react-dom') = load('react-dom');
vi.doMock('react', () => ({ ...React, default: React }));

it('uses the new mark when React 16.8.0 still has the previous eager reducer', async () => {
  const { useMutative } = await import('../src/index');
  class Box {
    count = 0;
  }
  const initial = { box: new Box() };
  const container = document.createElement('div');
  function Counter({ active }: { active: boolean }) {
    const [state, update] = useMutative(initial, {
      mark: (value) =>
        active && value instanceof Box ? 'immutable' : undefined,
    });
    return React.createElement(
      'div',
      {
        ref: (node: HTMLDivElement | null) => {
          if (node && active && state.box.count === 0) {
            update((draft) => {
              draft.box.count++;
            });
          }
        },
      },
      state.box.count
    );
  }
  try {
    expect(React.version).toBe('16.8.0');
    ReactDOM.render(React.createElement(Counter, { active: false }), container);
    ReactDOM.render(React.createElement(Counter, { active: true }), container);
    expect(initial.box.count).toBe(0);
    expect(container.textContent).toBe('1');
  } finally {
    ReactDOM.unmountComponentAtNode(container);
  }
});

it('skips no-ops on the state committed by a render-phase update', async () => {
  const { useMutative } = await import('../src/index');
  const container = document.createElement('div');
  const renders = vi.fn<() => void>();
  let set!: Updater<number>;
  function Counter({ active }: { active: boolean }) {
    renders();
    const [state, update] = useMutative(0);
    React.useLayoutEffect(() => {
      set = update;
    });
    if (active && state === 0) update(1);
    return React.createElement('div', null, state);
  }
  const tree = (active: boolean) =>
    React.createElement(
      React.StrictMode,
      null,
      React.createElement(Counter, { active })
    );
  try {
    ReactDOM.render(tree(false), container);
    ReactDOM.render(tree(true), container);
    expect(container.textContent).toBe('1');
    renders.mockClear();
    set((n) => n);
    expect(renders).not.toHaveBeenCalled();
    set((n) => n + 1);
    expect(container.textContent).toBe('2');
    renders.mockClear();
    set((n) => n);
    expect(renders).not.toHaveBeenCalled();
  } finally {
    ReactDOM.unmountComponentAtNode(container);
  }
});
