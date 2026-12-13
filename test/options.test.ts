import { act, render, renderHook } from '@testing-library/react';
import { apply } from 'mutative';
import React from 'react';
import { flushSync } from 'react-dom';
import { vi } from 'vitest';

import { useMutative, type Result } from '../src/index';

class Box {
  value = 0;
}

function markBox(value: unknown) {
  if (value instanceof Box) return 'immutable' as const;
}

function Child({ update }: { update: () => void }) {
  React.useLayoutEffect(update, [update]);
  return null;
}

it.each(['render', 'child layout effect', 'callback ref'])(
  'applies the new mark before a setter runs during %s',
  (phase) => {
    const initial = { box: new Box() };
    const commits: Result<typeof initial, true, boolean>[] = [];
    function Parent({ active }: { active: boolean }) {
      const result = useMutative(initial, {
        enablePatches: true,
        enableAutoFreeze: active,
        mark: (value) => (active ? markBox(value) : undefined),
      });
      const [state, update] = result;
      const increment = () => {
        if (active && state.box.value === 0) {
          update((draft) => {
            draft.box.value++;
          });
        }
      };
      React.useLayoutEffect(() => {
        commits.push(result);
      });
      if (phase === 'render') increment();
      return React.createElement(
        'div',
        {
          ref: (node: HTMLDivElement | null) => {
            if (node && phase === 'callback ref') increment();
          },
        },
        state.box.value,
        phase === 'child layout effect'
          ? React.createElement(Child, { update: increment })
          : null
      );
    }

    const { container, rerender } = render(
      React.createElement(Parent, { active: false })
    );
    const firstSetter = commits[0][1];
    rerender(React.createElement(Parent, { active: true }));
    const [state, setter, patches, inverse] = commits.at(-1)!;
    expect(initial.box.value).toBe(0);
    expect(container.textContent).toBe('1');
    expect(setter).toBe(firstSetter);
    expect(state.box).not.toBe(initial.box);
    expect(Object.isFrozen(state)).toBe(true);
    expect(patches).toEqual([
      { op: 'replace', path: ['box', 'value'], value: 1 },
    ]);
    expect(apply(initial, patches, { mark: markBox })).toEqual(state);
    expect(apply(state, inverse, { mark: markBox })).toEqual(initial);
  }
);

it('uses the current freeze and patch options for render-phase updates', () => {
  const { result, rerender } = renderHook(
    ({ value }: { value: number }) => {
      const enabled = value === 1;
      const result = useMutative(
        { value: 0 },
        {
          enableAutoFreeze: enabled,
          enablePatches: { pathAsArray: !enabled },
        }
      );
      if (result[0].value !== value) {
        result[1]((draft) => {
          draft.value = value;
        });
      }
      return result;
    },
    { initialProps: { value: 0 } }
  );
  rerender({ value: 1 });
  expect(Object.isFrozen(result.current[0])).toBe(true);
  expect(result.current[2]).toEqual([
    { op: 'replace', path: '/value', value: 1 },
  ]);
  rerender({ value: 2 });
  expect(Object.isFrozen(result.current[0])).toBe(false);
  expect(result.current[2]).toEqual([
    { op: 'replace', path: ['value'], value: 2 },
  ]);
});

it('uses the new patch format when only that option changes during render', () => {
  const { result, rerender } = renderHook(
    ({ size }: { size: number }) => {
      const value = useMutative([1, 2, 3], {
        enablePatches: {
          pathAsArray: size === 3,
          arrayLengthAssignment: size !== 1,
        },
      });
      if (value[0].length > size) {
        value[1]((draft) => {
          draft.pop();
        });
      }
      return value;
    },
    { initialProps: { size: 3 } }
  );
  rerender({ size: 2 });
  expect(result.current[2]).toEqual([
    { op: 'replace', path: '/length', value: 2 },
  ]);
  rerender({ size: 1 });
  expect(result.current[2]).toEqual([{ op: 'remove', path: '/1' }]);
});

it('can disable strict mode in the render that reads a class instance', () => {
  const { result, rerender } = renderHook(
    ({ strict }: { strict: boolean }) => {
      const [state, set] = useMutative(
        { box: new Box(), value: -1 },
        { strict }
      );
      if (!strict && state.value === -1) {
        set((draft) => {
          draft.value = draft.box.value;
        });
      }
      return state;
    },
    { initialProps: { strict: true } }
  );
  rerender({ strict: false });
  expect(result.current.value).toBe(0);
});

it('skips no-op renders after a render-phase edit in Strict Mode', () => {
  const renders = vi.fn<() => void>();
  const { result, rerender } = renderHook(
    ({ target }: { target: number }) => {
      renders();
      const [state, update] = useMutative({ value: 0, count: 0 });
      if (state.value !== target) {
        update((draft) => {
          draft.value = target;
        });
      }
      return { state, update };
    },
    { initialProps: { target: 0 }, wrapper: React.StrictMode }
  );
  const { update } = result.current;
  rerender({ target: 1 });
  expect(result.current.state.value).toBe(1);
  renders.mockClear();
  act(() => update(result.current.state));
  act(() => update(() => {}));
  expect(renders).not.toHaveBeenCalled();
  act(() =>
    update((draft) => {
      draft.count++;
    })
  );
  expect(result.current.state.count).toBe(1);
  renders.mockClear();
  act(() => update(() => {}));
  expect(renders).not.toHaveBeenCalled();
});

it('skips no-op renders after an unrelated reducer bails out', () => {
  const renders = vi.fn<() => void>();
  const { result } = renderHook(() => {
    renders();
    const [, dispatch] = React.useReducer((n: number) => n, 0);
    const [state, update] = useMutative({ n: 0 });
    return { dispatch, state, update };
  });
  const { dispatch, state, update } = result.current;
  act(() => dispatch());
  renders.mockClear();
  act(() => update(state));
  act(() => update(() => {}));
  expect(renders).not.toHaveBeenCalled();
});

describe.skipIf(!('startTransition' in React))('concurrent rendering', () => {
  it.each(['props', 'local state', 'local state and options'])(
    'skips no-op renders while a change to %s suspends',
    async (source) => {
      const changeOptions = source === 'local state and options';
      const pending = new Promise<never>(() => {});
      const renders = vi.fn<() => void>();
      const suspended = vi.fn<() => void>();
      const { result, rerender } = renderHook(
        ({ blocked }: { blocked: boolean }) => {
          renders();
          const [local, setLocal] = React.useState(false);
          const [state, update] = useMutative(
            { value: 0 },
            {
              enableAutoFreeze: blocked || (changeOptions && local),
              enablePatches: { pathAsArray: false },
            }
          );
          if (blocked || local) {
            suspended();
            throw pending;
          }
          return { state, update, setLocal };
        },
        {
          initialProps: { blocked: false },
          wrapper: ({ children }) =>
            React.createElement(React.Suspense, { fallback: null }, children),
        }
      );
      const { state, update, setLocal } = result.current;
      act(() =>
        React.startTransition(() => {
          if (source === 'props') rerender({ blocked: true });
          else setLocal(true);
        })
      );
      expect(suspended).toHaveBeenCalled();
      if (changeOptions) {
        // This call can run before React yields to the next event. If
        // React skips its commit, later no-ops must still bail out.
        await act(async () => update(() => {}));
      }
      renders.mockClear();
      suspended.mockClear();
      act(() => update(state));
      act(() => update(() => {}));
      act(() => update(() => {}));
      expect(renders).not.toHaveBeenCalled();
      expect(suspended).not.toHaveBeenCalled();
      expect(Object.isFrozen(state)).toBe(false);
    }
  );

  it('keeps the visible setter idle across Strict Mode retries and a suspended option change', async () => {
    const pending = new Promise<never>(() => {});
    const renders = vi.fn<() => void>();
    const suspended = vi.fn<() => void>();
    const { result, rerender } = renderHook(
      ({ target }: { target: number }) => {
        renders();
        const [blocked, setBlocked] = React.useState(false);
        const [state, update] = useMutative(
          { value: 0 },
          { enableAutoFreeze: blocked }
        );
        if (state.value !== target) {
          update((draft) => {
            draft.value = target;
          });
        }
        if (blocked) {
          suspended();
          throw pending;
        }
        return { state, update, setBlocked };
      },
      {
        initialProps: { target: 0 },
        wrapper: ({ children }) =>
          React.createElement(
            React.StrictMode,
            null,
            React.createElement(React.Suspense, { fallback: null }, children)
          ),
      }
    );
    rerender({ target: 1 });
    const { state, update, setBlocked } = result.current;
    expect(state.value).toBe(1);
    // React can skip the commit for this no-op. The next event still
    // needs to be able to bail out without retrying the suspended tree.
    act(() => update(() => {}));
    await act(async () => React.startTransition(() => setBlocked(true)));
    expect(suspended).toHaveBeenCalled();
    renders.mockClear();
    act(() => update(state));
    act(() => update(() => {}));
    act(() => update(() => {}));
    expect(renders).not.toHaveBeenCalled();
    expect(Object.isFrozen(state)).toBe(false);
  });

  it.each([false, true])(
    'isolates a suspended render from the visible tree (render-phase edit: %s)',
    (edit) => {
      const initial = { box: new Box(), visible: 0 };
      const pending = new Promise<never>(() => {});
      const suspended = vi.fn<() => void>();
      const renders = vi.fn<() => void>();
      const commits: Result<typeof initial, true, boolean>[] = [];
      function Blocker(): never {
        suspended();
        throw pending;
      }
      function Parent({ blocked }: { blocked: boolean }) {
        renders();
        const result = useMutative(initial, {
          mark: blocked ? markBox : undefined,
          enableAutoFreeze: blocked,
          enablePatches: true,
        });
        React.useLayoutEffect(() => {
          commits.push(result);
        });
        const [state, set] = result;
        if (edit && blocked && state.box.value === 0) {
          set((draft) => {
            draft.box.value++;
          });
        }
        return blocked
          ? React.createElement(Blocker)
          : React.createElement(
              'div',
              null,
              state.box.value,
              '/',
              state.visible
            );
      }
      const tree = (blocked: boolean) =>
        React.createElement(
          React.Suspense,
          { fallback: 'loading' },
          React.createElement(Parent, { blocked })
        );
      const { container, rerender } = render(tree(false));
      const [, update] = commits[0];
      act(() => React.startTransition(() => rerender(tree(true))));
      expect(suspended).toHaveBeenCalled();
      expect(container.textContent).toBe('0/0');
      act(() =>
        update((draft) => {
          draft.visible++;
        })
      );
      const [state, , patches, inverse] = commits.at(-1)!;
      expect(container.textContent).toBe('0/1');
      expect(initial.box.value).toBe(0);
      expect(state.box).toBe(initial.box);
      expect(Object.isFrozen(state)).toBe(false);
      expect(apply(initial, patches)).toEqual(state);
      expect(apply(state, inverse)).toEqual(initial);

      rerender(tree(false));
      act(() =>
        update((draft) => {
          draft.visible++;
        })
      );
      expect(container.textContent).toBe('0/2');
      const count = commits.length;
      renders.mockClear();
      act(() => update(commits.at(-1)![0]));
      act(() => update(() => {}));
      act(() => update(() => {}));
      expect(commits).toHaveLength(count);
      expect(renders).not.toHaveBeenCalled();
    }
  );

  it('replays a no-op after a skipped update in Strict Mode', () => {
    const { result } = renderHook(
      () => useMutative({ n: 0, other: 0 }, { enablePatches: true }),
      { wrapper: React.StrictMode }
    );
    const [, update] = result.current;
    const reset = () =>
      update((draft) => {
        draft.n = 0;
      });
    act(() => {
      React.startTransition(() =>
        update((draft) => {
          draft.n = 1;
        })
      );
      flushSync(() => {
        update((draft) => {
          draft.other++;
        });
        update(() => {});
      });
      // Reset looks redundant on the urgent state, but must be replayed
      // after the pending change to n.
      flushSync(reset);
    });
    expect(result.current[0]).toEqual({ n: 0, other: 1 });
  });
});
