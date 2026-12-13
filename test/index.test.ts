import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { expectTypeOf, vi } from 'vitest';
import { act, render, renderHook } from '@testing-library/react';
import { rawReturn, type Draft, apply } from 'mutative';
import React, { useState } from 'react';

import { useMutative, useMutativeReducer, type Updater } from '../src/index';

/**
 * Calls `onMount` in an effect when it mounts.
 */
function OnMount({ onMount }: { onMount: () => void }) {
  const initialOnMount = React.useRef(onMount);
  React.useEffect(() => initialOnMount.current(), []);
  return null;
}

/**
 * Runs a test only with React 18 and later, which have `startTransition()`.
 */
const itWithTransitions = 'startTransition' in React ? it : it.skip;

/**
 * Runs a test only with React 19.2 and later, which have `<Activity>`.
 */
const itWithActivity = 'Activity' in React ? it : it.skip;

function expectAsyncRecipeError(action: () => void) {
  const message = 'must be synchronous';
  // React 17 and 18 also send the render error to jsdom's window.
  function onError(event: ErrorEvent) {
    if (event.error?.message?.includes(message)) event.preventDefault();
  }
  window.addEventListener('error', onError);
  try {
    expect(action).toThrow(message);
  } finally {
    window.removeEventListener('error', onError);
  }
}

/**
 * Expects the patches of each commit to turn the state of the commit before it
 * into its state, and its inverse patches to turn its state back.
 */
function expectPatchesBetweenCommits(commits: any[][]) {
  for (let index = 1; index < commits.length; index += 1) {
    const [previousState] = commits[index - 1];
    const [state, , patches, inversePatches] = commits[index];
    expect(apply(previousState, patches)).toEqual(state);
    expect(apply(state, inversePatches)).toEqual(previousState);
  }
}

describe('patch paths', () => {
  const initial = { a: 0, b: 0 };
  const options = { enablePatches: { pathAsArray: false } } as const;

  itWithTransitions(
    'uses the options in effect when a pending update renders',
    () => {
      const increment = (draft: typeof initial) => {
        draft.a += 1;
      };
      const { result } = renderHook(() => {
        const [enabled, setEnabled] = useState(false);
        const config = { enablePatches: enabled && options.enablePatches };
        const state = useMutative(initial, config);
        const reducer = useMutativeReducer(
          increment,
          initial,
          undefined,
          config
        );
        return { setEnabled, state, reducer };
      });
      const { setEnabled, state, reducer } = result.current;
      expect(state).toHaveLength(2);
      expect(reducer).toHaveLength(2);
      act(() => {
        React.startTransition(() => {
          state[1](increment);
          reducer[1](undefined);
        });
        setEnabled(true);
      });
      // React ran the setter before tracking was enabled. The reducer
      // runs later with tracking enabled and can provide granular patches.
      const next = result.current.state;
      expect(next[0]).toEqual({ a: 1, b: 0 });
      expect(next[2]).toEqual([{ op: 'replace', path: '', value: next[0] }]);
      expect(next[3]).toEqual([{ op: 'replace', path: '', value: initial }]);
      expect(result.current.reducer[2]).toEqual([
        { op: 'replace', path: '/a', value: 1 },
      ]);
      expect(result.current.reducer[3]).toEqual([
        { op: 'replace', path: '/a', value: 0 },
      ]);
    }
  );

  itWithTransitions(
    'never mixes path formats or reruns an eager recipe to convert them',
    () => {
      const { result } = renderHook(() => {
        const [pointers, setPointers] = useState(false);
        return {
          setPointers,
          value: useMutative(initial, {
            enablePatches: { pathAsArray: !pointers },
          }),
        };
      });
      const increment = vi.fn<(draft: typeof initial) => void>((draft) => {
        draft.a += 1;
      });
      const {
        setPointers,
        value: [, setState],
      } = result.current;
      act(() => {
        React.startTransition(() => setState(increment));
        setPointers(true);
      });
      const [state, , patches, inverse] = result.current.value;
      expect(increment).toHaveBeenCalledTimes(1);
      expect(patches).toEqual([{ op: 'replace', path: '', value: state }]);
      expect(inverse).toEqual([{ op: 'replace', path: '', value: initial }]);
      expect(apply(initial, patches)).toEqual(state);
      expect(apply(state, inverse)).toEqual(initial);
    }
  );

  it('uses the current patch options with stable setters and dispatchers', () => {
    const remove = (draft: number[]) => {
      draft.pop();
    };
    const { result, rerender } = renderHook(
      ({ pointers }: { pointers: boolean }) => {
        const config = {
          enablePatches: {
            pathAsArray: !pointers,
            arrayLengthAssignment: !pointers,
          },
        };
        return [
          useMutative([1, 2], config),
          useMutativeReducer(remove, [1, 2], undefined, config),
        ] as const;
      },
      { initialProps: { pointers: false } }
    );
    const [[, setState], [, dispatch]] = result.current;
    rerender({ pointers: true });
    act(() => {
      setState(remove);
      dispatch(undefined);
    });
    expect(result.current[0][1]).toBe(setState);
    expect(result.current[1][1]).toBe(dispatch);
    for (const [, , patches, inversePatches] of result.current) {
      expect(patches).toEqual([{ op: 'remove', path: '/1' }]);
      expect(inversePatches).toEqual([{ op: 'add', path: '/1', value: 2 }]);
    }
    rerender({ pointers: false });
    act(() => {
      setState(remove);
      dispatch(undefined);
    });
    for (const [, , patches] of result.current) {
      expect(patches).toEqual([{ op: 'replace', path: ['length'], value: 0 }]);
    }
  });

  it('applies updated options when a layout effect updates state', () => {
    const increment = (draft: typeof initial) => {
      draft.a += 1;
    };
    const { result, rerender } = renderHook(
      ({ active }: { active: boolean }) => {
        const config = {
          enableAutoFreeze: active,
          enablePatches: active && options.enablePatches,
        };
        const state = useMutative(initial, config);
        const reducer = useMutativeReducer(
          increment,
          initial,
          undefined,
          config
        );
        const [stateValue, updateState] = state;
        const [, dispatchAction] = reducer;
        React.useLayoutEffect(() => {
          if (active && stateValue.a === 0) {
            updateState(increment);
            dispatchAction(undefined);
          }
        }, [active, stateValue.a, updateState, dispatchAction]);
        return [state, reducer] as const;
      },
      { initialProps: { active: false } }
    );
    const [[, setState], [, dispatch]] = result.current;
    rerender({ active: true });

    expect(result.current[0][1]).toBe(setState);
    expect(result.current[1][1]).toBe(dispatch);
    for (const [state, , patches, inversePatches] of result.current) {
      expect(state).toEqual({ a: 1, b: 0 });
      expect(Object.isFrozen(state)).toBe(true);
      expect(patches).toEqual([{ op: 'replace', path: '/a', value: 1 }]);
      expect(inversePatches).toEqual([{ op: 'replace', path: '/a', value: 0 }]);
    }
  });

  it('uses the empty JSON Pointer for replacements within a batch', () => {
    const replacement = { a: 1, b: 0 };
    const { result } = renderHook(
      () =>
        [
          useMutative(initial, options),
          useMutativeReducer(
            (draft: typeof initial, action: 'reset' | 'increment') => {
              if (action === 'reset') return rawReturn(replacement);
              draft.b += 1;
            },
            initial,
            undefined,
            options
          ),
        ] as const
    );
    const [[, setState], [, dispatch]] = result.current;
    act(() => {
      setState(replacement);
      setState((draft) => {
        draft.b += 1;
      });
      dispatch('reset');
      dispatch('increment');
    });

    for (const [state, , patches, inversePatches] of result.current) {
      expect(patches).toEqual([
        { op: 'replace', path: '', value: replacement },
        { op: 'replace', path: '/b', value: 1 },
      ]);
      expect(inversePatches).toEqual([
        { op: 'replace', path: '/b', value: 0 },
        { op: 'replace', path: '', value: initial },
      ]);
      expect(apply(initial, patches)).toEqual(state);
      expect(apply(state, inversePatches)).toEqual(initial);
    }
  });

  itWithTransitions('uses the empty JSON Pointer for rebased updates', () => {
    const { result } = renderHook(
      () =>
        [
          useMutative(initial, options),
          useMutativeReducer(
            (draft: typeof initial, key: keyof typeof initial) => {
              draft[key] += 1;
            },
            initial,
            undefined,
            options
          ),
        ] as const
    );
    const [[, setState], [, dispatch]] = result.current;
    act(() => {
      React.startTransition(() => {
        setState((draft) => {
          draft.a += 1;
        });
        dispatch('a');
      });
      setState((draft) => {
        draft.b += 1;
      });
      dispatch('b');
    });

    const urgent = { a: 0, b: 1 };
    for (const [state, , patches, inversePatches] of result.current) {
      expect(state).toEqual({ a: 1, b: 1 });
      expect(patches).toEqual([{ op: 'replace', path: '', value: state }]);
      expect(inversePatches).toEqual([
        { op: 'replace', path: '', value: urgent },
      ]);
      expect(apply(urgent, patches)).toEqual(state);
      expect(apply(state, inversePatches)).toEqual(urgent);
    }
  });
});

it('both hooks replay edits to a shared list exactly once', () => {
  const initial = { rows: [[7, 4], [5]], preview: { rows: [] as number[][] } };
  const options = { enablePatches: true } as const;
  function edit(draft: typeof initial) {
    // Reading the child before the second location matters for patch order.
    const first = draft.rows[0];
    if (draft.preview.rows.length === 0) draft.preview.rows = draft.rows;
    first.push(9);
    draft.rows.unshift(first);
  }
  const { result } = renderHook(
    () =>
      [
        useMutative(initial, options),
        useMutativeReducer(edit, initial, undefined, options),
      ] as const
  );
  const [[, update], [, dispatch]] = result.current;
  act(() => {
    update(edit);
    dispatch(undefined);
  });
  for (const [state, , patches, inverse] of result.current) {
    expect(state.rows[0]).toEqual([7, 4, 9]);
    expect(state.preview.rows).toBe(state.rows);
    expect(apply(initial, patches)).toEqual(state);
    expect(apply(state, inverse)).toEqual(initial);
  }
});

it('both hooks can replace and clear a promise in a state field', () => {
  type State = { request: Promise<number> | null };
  const initial: State = { request: null };
  const options = { enablePatches: true } as const;
  function setRequest(draft: State, request: State['request']) {
    draft.request = request;
  }
  const { result } = renderHook(() => ({
    state: useMutative(initial, options),
    reducer: useMutativeReducer(setRequest, initial, undefined, options),
  }));

  for (const request of [Promise.resolve(1), Promise.resolve(2), null]) {
    const { state, reducer } = result.current;
    act(() => {
      state[1]((draft) => setRequest(draft, request));
      reducer[1](request);
    });
    expect(result.current.state[0].request).toBe(request);
    expect(result.current.reducer[0].request).toBe(request);
  }
});

describe('useMutative', () => {
  it.each([false, true])(
    'skips rendering no-op updates with enablePatches=%s',
    (enablePatches) => {
      const renders = vi.fn<() => void>();
      const { result } = renderHook(() => {
        renders();
        return useMutative({ count: 0 }, { enablePatches });
      });
      const [initial, setState] = result.current;
      renders.mockClear();
      act(() => setState(initial));
      act(() =>
        setState((draft) => {
          draft.count = 0;
        })
      );
      expect(renders).not.toHaveBeenCalled();
    }
  );

  it('[useMutative] with normal init state', () => {
    const { result } = renderHook(() => useMutative({ items: [1] }));
    const [, setState] = result.current;
    act(() =>
      setState((draft) => {
        draft.items.push(2);
      })
    );
    const [nextState] = result.current;
    expect(nextState).toEqual({ items: [1, 2] });
  });

  it('[useMutative] array state with callback return', () => {
    const source: Readonly<number[]> = [1];

    const { result } = renderHook(() => useMutative(source));

    expect(result.current).toHaveLength(2);

    const [state, setState] = result.current;
    expect(state).toEqual([1]);
    expect(typeof setState).toBe('function');

    act(() => setState(() => [1, 2]));

    const [state2] = result.current;
    expect(state2).toEqual([1, 2]);
  });

  it('[useMutative] accepts a generic recipe that returns its draft', () => {
    function useList<T>(initial: T[]) {
      const [items, setItems, patches, inverse] = useMutative(initial, {
        enablePatches: true,
      });
      const reverse = () => setItems((draft) => draft.reverse());
      return { items, reverse, patches, inverse };
    }

    const initial = [{ id: 1 }, { id: 2 }];
    const { result } = renderHook(() => useList(initial));
    act(() => result.current.reverse());

    const { items, patches, inverse } = result.current;
    expect(items).toEqual([{ id: 2 }, { id: 1 }]);
    expect(initial).toEqual([{ id: 1 }, { id: 2 }]);
    expect(apply(initial, patches)).toEqual(items);
    expect(apply(items, inverse)).toEqual(initial);
  });

  it('[useMutative] array state with new value', () => {
    const source: Readonly<number[]> = [1];

    const { result } = renderHook(() => useMutative(source));

    expect(result.current).toHaveLength(2);

    const [state, setState] = result.current;
    expect(state).toEqual([1]);
    expect(typeof setState).toBe('function');

    act(() => setState([1, 2]));

    const [state2] = result.current;
    expect(state2).toEqual([1, 2]);
  });

  it('[useMutative] set new values without warnings', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useMutative({ items: [1] }));
    act(() => result.current[1]({ items: [2] }));
    expect(result.current[0]).toEqual({ items: [2] });

    const { result: strictResult } = renderHook(() =>
      useMutative({ items: [1] }, { strict: true })
    );
    act(() => strictResult.current[1]({ items: [2] }));
    expect(strictResult.current[0]).toEqual({ items: [2] });

    const { result: countResult } = renderHook(() => useMutative(0));
    act(() => countResult.current[1](1));
    expect(countResult.current[0]).toBe(1);

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('[useMutative] set a new value with patches and auto-freeze', () => {
    const baseState = { items: [1] };
    const { result } = renderHook(() =>
      useMutative(baseState, { enablePatches: true, enableAutoFreeze: true })
    );
    const nextState = { items: [2] };
    act(() => result.current[1](nextState));

    const [state, , patches, inversePatches] = result.current;
    expect(state).toBe(nextState);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.items)).toBe(true);
    expect(patches).toEqual([{ op: 'replace', path: [], value: nextState }]);
    expect(inversePatches).toEqual([
      { op: 'replace', path: [], value: baseState },
    ]);
    expect(apply(baseState, patches)).toEqual(nextState);
    expect(apply(nextState, inversePatches)).toEqual(baseState);
  });

  it('[useMutative] distinguishes a direct promise value from a recipe result', () => {
    const promise = Promise.resolve(1);
    const { result } = renderHook(() =>
      useMutative<Promise<number> | null, false, true>(null, {
        enablePatches: true,
      })
    );
    act(() => result.current[1](promise));

    expect(result.current[0]).toBe(promise);
    expect(result.current[2]).toEqual([
      { op: 'replace', path: [], value: promise },
    ]);
  });

  it.each([false, true])(
    '[useMutative] rejects an async recipe that resumes after draft revocation with enablePatches=%s',
    async (enablePatches) => {
      let resumed = false;
      let updateState: Updater<{ count: number }> = () => {};
      function Counter() {
        const [, setState] = useMutative({ count: 0 }, { enablePatches });
        React.useEffect(() => {
          updateState = setState;
        });
        return null;
      }
      render(React.createElement(Counter));

      expectAsyncRecipeError(() =>
        act(() => {
          // @ts-expect-error A recipe can't return a promise.
          updateState(async (draft) => {
            await Promise.resolve();
            resumed = true;
            draft.count += 1;
          });
        })
      );
      // Give Vitest a turn to report any unhandled rejection from the draft.
      await setImmediate();
      expect(resumed).toBe(true);
    }
  );

  it('[useMutative] rejects a recipe returning a promise from another realm', () => {
    const promise: Promise<number> = runInNewContext('Promise.resolve(1)');
    expect(promise).not.toBeInstanceOf(Promise);
    function Counter() {
      const [, update] = useMutative<Promise<number> | null>(null);
      React.useEffect(() => update(() => promise), [update]);
      return null;
    }

    expectAsyncRecipeError(() => render(React.createElement(Counter)));
  });

  it('[useMutative] accepts a replacement with a then method from another realm', () => {
    const onThen = vi.fn<() => void>();
    const replace: (items: number[]) => { items: number[] } = runInNewContext(
      'items => ({ items, then: onThen, [Symbol.toStringTag]: "Promise" })',
      { onThen }
    );
    const { result } = renderHook(() => useMutative({ items: [1] }));
    act(() => result.current[1]((draft) => replace(draft.items)));
    expect(result.current[0]).toHaveProperty('then', onThen);
    expect(result.current[0].items).toEqual([1]);
    expect(onThen).not.toHaveBeenCalled();
  });

  it('[useMutative] with initializer', () => {
    const { result } = renderHook(() =>
      useMutative(() => ({
        items: [1],
      }))
    );

    expect(result.current).toHaveLength(2);

    const [state, setState] = result.current;
    expect(state).toEqual({ items: [1] });
    expect(typeof setState).toBe('function');

    act(() =>
      setState((draft) => {
        draft.items.push(2);
      })
    );

    const [state2] = result.current;
    expect(state2).toEqual({ items: [1, 2] });
  });

  it('[useMutative] with multiple updates', () => {
    const { result } = renderHook(() =>
      useMutative({
        items: [1],
      })
    );

    const [, setState] = result.current;
    act(() => {
      setState((draft) => {
        draft.items.push(2);
      });

      setState((draft) => {
        draft.items.push(3);
      });
    });
    const [nextState] = result.current;
    expect(nextState).toEqual({ items: [1, 2, 3] });
  });

  it('[useMutative] with patches', () => {
    const { result } = renderHook(() =>
      useMutative(
        () => ({
          items: [1],
        }),
        { enablePatches: true }
      )
    );

    expect(result.current).toHaveLength(4);

    const [state, setState, patches, inversePatches] = result.current;
    expect(state).toEqual({ items: [1] });
    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    act(() =>
      setState((draft) => {
        draft.items.push(2);
      })
    );

    const [state2, , patches2, inversePatches2] = result.current;

    expect(state2).toEqual({ items: [1, 2] });
    expect(patches2).toHaveLength(1);
    expect(patches2).toEqual([{ op: 'add', path: ['items', 1], value: 2 }]);
    expect(inversePatches2).toHaveLength(1);
    expect(inversePatches2).toEqual([
      { op: 'replace', path: ['items', 'length'], value: 1 },
    ]);

    act(() => setState({ items: [123] }));
    const [state3] = result.current;
    expect(state3).toEqual({ items: [123] });
  });

  it('[useMutative] with patches and multiple updates', () => {
    const baseState = [1];
    const { result } = renderHook(() =>
      useMutative(() => baseState, { enablePatches: true })
    );

    expect(result.current).toHaveLength(4);

    let [state, setState, patches, inversePatches] = result.current;
    expect(state).toEqual([1]);
    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    act(() => {
      setState((draft) => {
        draft.push(2);
        draft.push(999);
      });
      setState((draft) => {
        draft.push(3);
        draft.push(4);
      });
      setState((draft) => {
        draft.shift();
        draft.push(5);
      });
    });

    [state, setState, patches, inversePatches] = result.current;
    const mutateState = () => {
      const state = [1];
      state.push(2);
      state.push(999);
      //
      state.push(3);
      state.push(4);
      //
      state.shift();
      state.push(5);
      return state;
    };
    expect(baseState).toEqual([1]);
    expect(state).toEqual([2, 999, 3, 4, 5]);
    expect(mutateState()).toEqual([2, 999, 3, 4, 5]);
    expect(patches).toEqual([
      { op: 'add', path: [1], value: 2 },
      { op: 'add', path: [2], value: 999 },
      { op: 'add', path: [3], value: 3 },
      { op: 'add', path: [4], value: 4 },
      { op: 'replace', path: [0], value: 2 },
      { op: 'replace', path: [1], value: 999 },
      { op: 'replace', path: [2], value: 3 },
      { op: 'replace', path: [3], value: 4 },
      { op: 'replace', path: [4], value: 5 },
    ]);
    expect(inversePatches).toEqual([
      { op: 'replace', path: [0], value: 1 },
      { op: 'replace', path: [1], value: 2 },
      { op: 'replace', path: [2], value: 999 },
      { op: 'replace', path: [3], value: 3 },
      { op: 'replace', path: [4], value: 4 },
      { op: 'replace', path: ['length'], value: 3 },
      { op: 'replace', path: ['length'], value: 1 },
    ]);
    expect(apply(baseState, patches)).toEqual(state);
    expect(apply(state, inversePatches)).toEqual(baseState);
  });

  it('[useMutative] with patches and multiple updates, other state', () => {
    const baseState = [1];
    const { result } = renderHook(() => {
      return [
        useMutative(() => baseState, { enablePatches: true }) as any,
        useState(0),
      ];
    });

    let [[state, setState, patches, inversePatches], [state0, setState0]] =
      result.current;
    expect(state0).toEqual(0);
    expect(state).toEqual([1]);
    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    act(() => {
      setState0(1);
    });

    [[state, setState, patches, inversePatches], [state0, setState0]] =
      result.current;
    expect(state0).toEqual(1);
    expect(state).toEqual([1]);
    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    act(() => {
      setState((draft: any) => {
        draft.push(2);
        draft.push(999);
      });
      setState((draft: any) => {
        draft.push(3);
        draft.push(4);
      });
      setState((draft: any) => {
        draft.shift();
        draft.push(5);
      });
    });

    [[state, setState, patches, inversePatches], [state0, setState0]] =
      result.current;
    const mutateState = () => {
      const state = [1];
      state.push(2);
      state.push(999);
      //
      state.push(3);
      state.push(4);
      //
      state.shift();
      state.push(5);
      return state;
    };
    expect(baseState).toEqual([1]);
    expect(state).toEqual([2, 999, 3, 4, 5]);
    expect(mutateState()).toEqual([2, 999, 3, 4, 5]);
    expect(patches).toEqual([
      { op: 'add', path: [1], value: 2 },
      { op: 'add', path: [2], value: 999 },
      { op: 'add', path: [3], value: 3 },
      { op: 'add', path: [4], value: 4 },
      { op: 'replace', path: [0], value: 2 },
      { op: 'replace', path: [1], value: 999 },
      { op: 'replace', path: [2], value: 3 },
      { op: 'replace', path: [3], value: 4 },
      { op: 'replace', path: [4], value: 5 },
    ]);
    expect(inversePatches).toEqual([
      { op: 'replace', path: [0], value: 1 },
      { op: 'replace', path: [1], value: 2 },
      { op: 'replace', path: [2], value: 999 },
      { op: 'replace', path: [3], value: 3 },
      { op: 'replace', path: [4], value: 4 },
      { op: 'replace', path: ['length'], value: 3 },
      { op: 'replace', path: ['length'], value: 1 },
    ]);
    expect(apply(baseState, patches)).toEqual(state);
    expect(apply(state, inversePatches)).toEqual(baseState);
  });

  it('[useMutative] with patches and multiple updates in StrictMode', () => {
    const baseState = [1];
    const { result } = renderHook(
      () => useMutative(() => baseState, { enablePatches: true }),
      { wrapper: React.StrictMode }
    );

    expect(result.current).toHaveLength(4);

    let [state, setState, patches, inversePatches] = result.current;
    expect(state).toEqual([1]);
    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    act(() => {
      setState((draft) => {
        draft.push(2);
        draft.push(999);
      });
      setState((draft) => {
        draft.push(3);
        draft.push(4);
      });
      setState((draft) => {
        draft.shift();
        draft.push(5);
      });
    });

    [state, setState, patches, inversePatches] = result.current;
    const mutateState = () => {
      const state = [1];
      state.push(2);
      state.push(999);
      //
      state.push(3);
      state.push(4);
      //
      state.shift();
      state.push(5);
      return state;
    };
    expect(baseState).toEqual([1]);
    expect(state).toEqual([2, 999, 3, 4, 5]);
    expect(mutateState()).toEqual([2, 999, 3, 4, 5]);
    expect(patches).toEqual([
      { op: 'add', path: [1], value: 2 },
      { op: 'add', path: [2], value: 999 },
      { op: 'add', path: [3], value: 3 },
      { op: 'add', path: [4], value: 4 },
      { op: 'replace', path: [0], value: 2 },
      { op: 'replace', path: [1], value: 999 },
      { op: 'replace', path: [2], value: 3 },
      { op: 'replace', path: [3], value: 4 },
      { op: 'replace', path: [4], value: 5 },
    ]);
    expect(inversePatches).toEqual([
      { op: 'replace', path: [0], value: 1 },
      { op: 'replace', path: [1], value: 2 },
      { op: 'replace', path: [2], value: 999 },
      { op: 'replace', path: [3], value: 3 },
      { op: 'replace', path: [4], value: 4 },
      { op: 'replace', path: ['length'], value: 3 },
      { op: 'replace', path: ['length'], value: 1 },
    ]);
    expect(apply(baseState, patches)).toEqual(state);
    expect(apply(state, inversePatches)).toEqual(baseState);
  });

  it('[useMutative] with patches and multiple updates, other state in StrictMode', () => {
    const baseState = [1];
    const { result } = renderHook(
      () => {
        return [
          useMutative(() => baseState, { enablePatches: true }) as any,
          useState(0),
        ];
      },
      { wrapper: React.StrictMode }
    );

    let [[state, setState, patches, inversePatches], [state0, setState0]] =
      result.current;
    expect(state0).toEqual(0);
    expect(state).toEqual([1]);
    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    act(() => {
      setState0(1);
    });

    [[state, setState, patches, inversePatches], [state0, setState0]] =
      result.current;
    expect(state0).toEqual(1);
    expect(state).toEqual([1]);
    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    act(() => {
      setState((draft: any) => {
        draft.push(2);
        draft.push(999);
      });
      setState((draft: any) => {
        draft.push(3);
        draft.push(4);
      });
      setState((draft: any) => {
        draft.shift();
        draft.push(5);
      });
    });

    [[state, setState, patches, inversePatches], [state0, setState0]] =
      result.current;
    const mutateState = () => {
      const state = [1];
      state.push(2);
      state.push(999);
      //
      state.push(3);
      state.push(4);
      //
      state.shift();
      state.push(5);
      return state;
    };
    expect(baseState).toEqual([1]);
    expect(state).toEqual([2, 999, 3, 4, 5]);
    expect(mutateState()).toEqual([2, 999, 3, 4, 5]);
    expect(patches).toEqual([
      { op: 'add', path: [1], value: 2 },
      { op: 'add', path: [2], value: 999 },
      { op: 'add', path: [3], value: 3 },
      { op: 'add', path: [4], value: 4 },
      { op: 'replace', path: [0], value: 2 },
      { op: 'replace', path: [1], value: 999 },
      { op: 'replace', path: [2], value: 3 },
      { op: 'replace', path: [3], value: 4 },
      { op: 'replace', path: [4], value: 5 },
    ]);
    expect(inversePatches).toEqual([
      { op: 'replace', path: [0], value: 1 },
      { op: 'replace', path: [1], value: 2 },
      { op: 'replace', path: [2], value: 999 },
      { op: 'replace', path: [3], value: 3 },
      { op: 'replace', path: [4], value: 4 },
      { op: 'replace', path: ['length'], value: 3 },
      { op: 'replace', path: ['length'], value: 1 },
    ]);
    expect(apply(baseState, patches)).toEqual(state);
    expect(apply(state, inversePatches)).toEqual(baseState);
  });

  it('[useMutative] with patches of an update from a child effect', () => {
    const renders: unknown[] = [];
    function Counter() {
      const [state, setState, patches, inversePatches] = useMutative(
        { count: 0 },
        { enablePatches: true }
      );
      renders.push([state, patches, inversePatches]);
      return React.createElement(OnMount, {
        onMount: () =>
          setState((draft) => {
            draft.count += 1;
          }),
      });
    }
    render(React.createElement(Counter));

    // The patches of the first render are still empty after the update.
    expect(renders).toEqual([
      [{ count: 0 }, [], []],
      [
        { count: 1 },
        [{ op: 'replace', path: ['count'], value: 1 }],
        [{ op: 'replace', path: ['count'], value: 0 }],
      ],
    ]);
  });

  it('[useMutative] with patches of an update from a layout effect', () => {
    const renders: unknown[] = [];
    function Counter() {
      const [state, setState, patches, inversePatches] = useMutative(
        { count: 0 },
        { enablePatches: true }
      );
      React.useLayoutEffect(() => {
        if (state.count === 0) {
          setState((draft) => {
            draft.count += 1;
          });
        }
      }, [state.count, setState]);
      renders.push([state, patches, inversePatches]);
      return null;
    }
    render(React.createElement(Counter));

    expect(renders).toEqual([
      [{ count: 0 }, [], []],
      [
        { count: 1 },
        [{ op: 'replace', path: ['count'], value: 1 }],
        [{ op: 'replace', path: ['count'], value: 0 }],
      ],
    ]);
  });

  it('[useMutative] with patches of an update from a child effect in StrictMode', () => {
    const commits: any[][] = [];
    let mounts = 0;
    function Counter() {
      const value = useMutative({ count: 0 }, { enablePatches: true });
      React.useEffect(() => {
        commits.push(value);
      });
      const [, setState] = value;
      return React.createElement(OnMount, {
        onMount: () => {
          mounts += 1;
          setState((draft) => {
            draft.count += 1;
          });
        },
      });
    }
    render(
      React.createElement(React.StrictMode, null, React.createElement(Counter))
    );

    // Strict Mode runs the effects of a mount twice since React 18.
    expect(mounts).toBe(Number.parseInt(React.version, 10) >= 18 ? 2 : 1);
    const [state, , patches] = commits[commits.length - 1];
    expect(state).toEqual({ count: mounts });
    expect(patches).toEqual(
      Array.from({ length: mounts }, (_, index) => ({
        op: 'replace',
        path: ['count'],
        value: index + 1,
      }))
    );
    expectPatchesBetweenCommits(commits);
  });

  itWithActivity(
    '[useMutative] with patches of updates in a hidden Activity',
    () => {
      const commits: any[][] = [];
      let updateState: Updater<{ count: number }> = () => {};
      function Counter() {
        const value = useMutative({ count: 0 }, { enablePatches: true });
        React.useEffect(() => {
          // The setter keeps its identity while the Activity is hidden.
          updateState = value[1];
          commits.push(value);
        });
        return null;
      }
      const activity = (mode: 'visible' | 'hidden') =>
        React.createElement(
          (React as any).Activity,
          { mode },
          React.createElement(Counter)
        );
      const increment = () =>
        act(() =>
          updateState((draft) => {
            draft.count += 1;
          })
        );
      const { rerender } = render(activity('visible'));
      rerender(activity('hidden'));
      increment();
      increment();
      rerender(activity('visible'));
      increment();

      // React runs no effects in a hidden Activity. When it is shown again, the
      // effects get the patches of the updates made while it was hidden.
      expect(commits.map(([state]) => state)).toEqual([
        { count: 0 },
        { count: 2 },
        { count: 3 },
      ]);
      expect(commits[1].slice(2)).toEqual([
        [
          { op: 'replace', path: ['count'], value: 1 },
          { op: 'replace', path: ['count'], value: 2 },
        ],
        [
          { op: 'replace', path: ['count'], value: 1 },
          { op: 'replace', path: ['count'], value: 0 },
        ],
      ]);
      expect(commits[2][2]).toEqual([
        { op: 'replace', path: ['count'], value: 3 },
      ]);
      expectPatchesBetweenCommits(commits);
    }
  );

  itWithTransitions(
    '[useMutative] with patches when a transition update is applied after a later update',
    () => {
      const commits: any[][] = [];
      const { result } = renderHook(() => {
        const value = useMutative({ a: 0, b: 0 }, { enablePatches: true });
        React.useEffect(() => {
          commits.push(value);
        });
        return value;
      });

      act(() => {
        React.startTransition(() =>
          result.current[1]((draft) => {
            draft.a = 1;
          })
        );
        result.current[1]((draft) => {
          draft.b = 1;
        });
      });

      // React renders the later update first, then applies it again after the
      // transition update.
      expect(commits.map(([state]) => state)).toEqual([
        { a: 0, b: 0 },
        { a: 0, b: 1 },
        { a: 1, b: 1 },
      ]);
      expectPatchesBetweenCommits(commits);
    }
  );

  itWithTransitions(
    '[useMutative] keeps the sign of zero when replaying a pending update',
    () => {
      const { result } = renderHook(() =>
        useMutative(1, { enablePatches: true })
      );
      const [, setState] = result.current;
      act(() => {
        React.startTransition(() => setState(-0));
        // These urgent updates visit +0 and return to 1. When React replays
        // them on top of the transition they both leave -0 alone.
        setState((n) => (n === 1 ? 0 : n));
        setState((n) => (Object.is(n, 0) ? 1 : n));
      });

      const [state, , patches, inversePatches] = result.current;
      expect(state).toBe(-0);
      expect(patches).toEqual([{ op: 'replace', path: [], value: -0 }]);
      expect(inversePatches).toEqual([{ op: 'replace', path: [], value: 1 }]);
    }
  );

  itWithTransitions(
    '[useMutative] bails out when a transition reaches the value already committed',
    () => {
      const commits: number[] = [];
      const { result } = renderHook(() => {
        const value = useMutative(1, { enablePatches: true });
        React.useEffect(() => {
          commits.push(value[0]);
        });
        return value;
      });
      const [, setState] = result.current;
      act(() => {
        React.startTransition(() => setState(2));
        setState(2);
      });
      expect(commits).toEqual([1, 2]);
    }
  );

  it('[useMutative] with patches of updates that return to an earlier state', () => {
    const first = { count: 1 };
    const second = { count: 2 };
    const commits: any[][] = [];
    const { result } = renderHook(() => {
      const value = useMutative({ count: 0 }, { enablePatches: true });
      React.useEffect(() => {
        commits.push(value);
      });
      return value;
    });

    act(() => {
      result.current[1](first);
      result.current[1](second);
      result.current[1](first);
    });

    expect(result.current[0]).toBe(first);
    expect(result.current[2].map((patch) => patch.value)).toEqual([
      first,
      second,
      first,
    ]);
    expectPatchesBetweenCommits(commits);
  });

  itWithTransitions(
    '[useMutative] with patches of a transition update that waits for another state',
    () => {
      const { result } = renderHook(() => [
        useMutative({ a: 0 }, { enablePatches: true }),
        useState(0),
      ]);

      act(() => {
        React.startTransition(() =>
          (result.current[0][1] as any)((draft: { a: number }) => {
            draft.a = 1;
          })
        );
        (result.current[1][1] as any)(1);
      });

      const [[state, , patches, inversePatches], [count]] = result.current;
      expect(state).toEqual({ a: 1 });
      expect(count).toBe(1);
      expect(patches).toEqual([{ op: 'replace', path: ['a'], value: 1 }]);
      expect(inversePatches).toEqual([
        { op: 'replace', path: ['a'], value: 0 },
      ]);
    }
  );

  it('[useMutative] with patches of an update during render', () => {
    const { result, rerender } = renderHook(
      ({ value }: { value: number }) => {
        const [state, setState, patches, inversePatches] = useMutative(
          { value: 0 },
          { enablePatches: true }
        );
        // Store a prop in the state while rendering, as React suggests
        // instead of an effect.
        if (state.value !== value) {
          setState((draft) => {
            draft.value = value;
          });
        }
        return [state, patches, inversePatches];
      },
      { initialProps: { value: 0 } }
    );

    rerender({ value: 1 });

    expect(result.current).toEqual([
      { value: 1 },
      [{ op: 'replace', path: ['value'], value: 1 }],
      [{ op: 'replace', path: ['value'], value: 0 }],
    ]);
  });
});

describe('useMutativeReducer', () => {
  const initState = {
    title: 'cool',
    cars: [{ text: '🚘' }],
  };

  function reducer(
    draft: Draft<Readonly<typeof initState>>,
    action: {
      type: 'reset' | 'increment' | 'decrement' | 'reset-with-rawReturn';
    }
  ) {
    switch (action.type) {
      case 'reset':
        return initState;
      case 'reset-with-rawReturn':
        // !!! this will improve the performance
        return rawReturn(initState);
      case 'increment':
        draft.title += 'l';
        draft.cars.push({ text: '🚘' });
        return void 0;
      case 'decrement':
        draft.title = draft.title.slice(0, -1);
        draft.cars.pop();
        return void 0;
    }
  }
  it('[useMutativeReducer] with normal init state', () => {
    const { result } = renderHook(() => useMutativeReducer(reducer, initState));

    expect(result.current).toHaveLength(2);

    const [state, dispatch] = result.current;
    expect(state).toEqual({
      title: 'cool',
      cars: [{ text: '🚘' }],
    });
    expect(typeof dispatch).toBe('function');

    act(() => dispatch({ type: 'increment' }));

    const [state2] = result.current;
    expect(state2).toEqual({
      title: 'cooll',
      cars: [{ text: '🚘' }, { text: '🚘' }],
    });
  });

  it('[useMutativeReducer] accepts a generic reducer that returns its draft', () => {
    function useList<T>(initial: T[]) {
      const [items, dispatch, patches, inverse] = useMutativeReducer(
        (draft: Draft<T[]>, _action: 'reverse') => draft.reverse(),
        initial,
        undefined,
        { enablePatches: true }
      );
      const [inferredItems, dispatchInferred] = useMutativeReducer(
        (draft, _action: 'reverse') => draft.reverse(),
        initial
      );
      const reverse = () => {
        dispatch('reverse');
        dispatchInferred('reverse');
      };
      return { items, inferredItems, reverse, patches, inverse };
    }

    const initial = [{ id: 1 }, { id: 2 }];
    const { result } = renderHook(() => useList(initial));
    act(() => result.current.reverse());

    const { items, inferredItems, patches, inverse } = result.current;
    expectTypeOf(items).toEqualTypeOf<typeof initial>();
    expectTypeOf(inferredItems).toEqualTypeOf<typeof initial>();
    expect(items).toEqual([{ id: 2 }, { id: 1 }]);
    expect(inferredItems).toEqual([{ id: 2 }, { id: 1 }]);
    expect(initial).toEqual([{ id: 1 }, { id: 2 }]);
    expect(apply(initial, patches)).toEqual(items);
    expect(apply(items, inverse)).toEqual(initial);
  });

  it('infers replacement state when the initial value is an empty array', () => {
    const append = (items: string[], item: string) => [...items, item];
    const appendToList = (state: { items: string[] }, item: string) => ({
      items: append(state.items, item),
    });
    const { result } = renderHook(() => ({
      direct: useMutativeReducer(append, []),
      lazy: useMutativeReducer(append, 0, () => []),
      nested: useMutativeReducer(appendToList, { items: [] }),
    }));
    const { direct, lazy, nested } = result.current;
    expectTypeOf(direct[0]).toEqualTypeOf<string[]>();
    expectTypeOf(lazy[0]).toEqualTypeOf<string[]>();
    expectTypeOf(nested[0]).toEqualTypeOf<{ items: string[] }>();
    expectTypeOf(direct[1]).parameter(0).toEqualTypeOf<string>();
    act(() => {
      direct[1]('a');
      lazy[1]('b');
      nested[1]('c');
    });
    expect(result.current.direct[0]).toEqual(['a']);
    expect(result.current.lazy[0]).toEqual(['b']);
    expect(result.current.nested[0]).toEqual({ items: ['c'] });
  });

  it('infers the entire state union from a replacement reducer', () => {
    type State = { status: 'idle' } | { status: 'ready'; value: number };
    const load = (_state: State, value: number): State => ({
      status: 'ready',
      value,
    });
    const { result } = renderHook(() =>
      useMutativeReducer(load, { status: 'idle' }, undefined, {
        enablePatches: true,
      })
    );
    expectTypeOf(result.current[0]).toEqualTypeOf<State>();
    act(() => result.current[1](42));
    const [state, , patches, inverse] = result.current;
    expect(state).toEqual({ status: 'ready', value: 42 });
    expect(apply({ status: 'idle' }, patches)).toEqual(state);
    expect(apply(state, inverse)).toEqual({ status: 'idle' });
  });

  it('[useMutativeReducer] with initializer', () => {
    const { result } = renderHook(() =>
      useMutativeReducer(reducer, initState, (state) => {
        state.title = 'changed title ';
        return state;
      })
    );

    expect(result.current).toHaveLength(2);

    const [state, dispatch] = result.current;
    expect(state).toEqual({
      title: 'changed title ',
      cars: [{ text: '🚘' }],
    });
    expect(typeof dispatch).toBe('function');

    act(() => dispatch({ type: 'increment' }));

    const [state2] = result.current;
    expect(state2).toEqual({
      title: 'changed title l',
      cars: [{ text: '🚘' }, { text: '🚘' }],
    });
  });

  it('[useMutativeReducer] with patches', () => {
    const { result } = renderHook(() =>
      useMutativeReducer(
        reducer,
        initState,
        (state) => {
          state.title = 'changed title ';
          return state;
        },
        { enablePatches: true }
      )
    );

    expect(result.current).toHaveLength(4);

    const [state, dispatch, patches, inversePatches] = result.current;
    expect(state).toEqual({
      title: 'changed title ',
      cars: [{ text: '🚘' }],
    });

    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    expect(typeof dispatch).toBe('function');

    act(() => {
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
    });

    const [state1, dispatch1, patches1, inversePatches1] = result.current;
    expect(state1).toEqual({
      title: 'changed title ll',
      cars: [{ text: '🚘' }, { text: '🚘' }, { text: '🚘' }],
    });
    expect(apply(state, patches1)).toEqual(state1);
    expect(apply(state1, inversePatches1)).toEqual(state);

    act(() => dispatch1({ type: 'reset' }));

    const [state2, , patches2, inversePatches2] = result.current;
    expect(state2).toEqual({
      title: 'changed title ',
      cars: [{ text: '🚘' }],
    });
    expect(apply(state1, patches2)).toEqual(state2);
    expect(apply(state2, inversePatches2)).toEqual(state1);
  });

  it('[useMutativeReducer] with patches in StrictMode', () => {
    const { result } = renderHook(
      () =>
        useMutativeReducer(
          reducer,
          initState,
          (state) => {
            state.title = 'changed title ';
            return state;
          },
          { enablePatches: true }
        ),
      { wrapper: React.StrictMode }
    );

    expect(result.current).toHaveLength(4);

    const [state, dispatch, patches, inversePatches] = result.current;
    expect(state).toEqual({
      title: 'changed title ',
      cars: [{ text: '🚘' }],
    });

    expect(patches).toEqual([]);
    expect(inversePatches).toEqual([]);

    expect(typeof dispatch).toBe('function');

    act(() => {
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
    });

    const [state1, dispatch1, patches1, inversePatches1] = result.current;
    expect(state1).toEqual({
      title: 'changed title ll',
      cars: [{ text: '🚘' }, { text: '🚘' }, { text: '🚘' }],
    });
    expect(apply(state, patches1)).toEqual(state1);
    expect(apply(state1, inversePatches1)).toEqual(state);

    act(() => dispatch1({ type: 'reset' }));

    const [state2, , patches2, inversePatches2] = result.current;
    expect(state2).toEqual({
      title: 'changed title ',
      cars: [{ text: '🚘' }],
    });
    expect(apply(state1, patches2)).toEqual(state2);
    expect(apply(state2, inversePatches2)).toEqual(state1);
  });

  it('[useMutativeReducer] show warning when change `enablePatches` dynamically', () => {
    const spy = vi.spyOn(console, 'warn');
    const { result, rerender } = renderHook(
      ({ enablePatches = true }: { enablePatches?: boolean } = {}) =>
        useMutativeReducer(reducer, initState, undefined, { enablePatches })
    );
    const [, dispatch] = result.current;

    rerender({ enablePatches: false });
    act(() => dispatch({ type: 'reset' }));

    expect(spy).toHaveBeenCalledTimes(1);

    act(() => dispatch({ type: 'reset-with-rawReturn' }));

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('[useMutativeReducer] return rawReturn() without warnings in strict mode', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() =>
      useMutativeReducer(reducer, initState, undefined, { strict: true })
    );

    act(() => result.current[1]({ type: 'increment' }));
    act(() => result.current[1]({ type: 'reset-with-rawReturn' }));

    expect(result.current[0]).toBe(initState);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('[useMutativeReducer] honors rawReturn() for a promise value', () => {
    const promise = Promise.resolve(1);
    const { result } = renderHook(() =>
      useMutativeReducer(
        (_draft: unknown, action: Promise<number>) => rawReturn(action),
        null as Promise<number> | null
      )
    );
    act(() => result.current[1](promise));

    expect(result.current[0]).toBe(promise);
  });

  it.each([false, true])(
    '[useMutativeReducer] handles a late rejection from an async reducer with enablePatches=%s',
    async (enablePatches) => {
      let resumed = false;
      async function asyncReducer(_draft: { count: number }) {
        await Promise.resolve();
        resumed = true;
        throw new Error('late rejection');
      }
      let dispatch: (action: unknown) => void = () => {};
      function Counter() {
        const [, dispatchAction] = useMutativeReducer(
          // @ts-expect-error A reducer can't return a promise.
          asyncReducer,
          { count: 0 },
          undefined,
          { enablePatches }
        );
        React.useEffect(() => {
          dispatch = dispatchAction;
        });
        return null;
      }
      render(React.createElement(Counter));

      expectAsyncRecipeError(() => act(() => dispatch({})));
      await setImmediate();
      expect(resumed).toBe(true);
    }
  );

  it('[useMutativeReducer] show dispatch many times in one tick', () => {
    const { result } = renderHook(() =>
      useMutativeReducer(reducer, initState, undefined, { enablePatches: true })
    );
    const [, dispatch] = result.current;

    act(() => {
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
    });

    const copyInitState = JSON.parse(JSON.stringify(initState));
    const mutateState = () => {
      const dispatch = (action: any) => reducer(copyInitState, action);
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      return copyInitState;
    };

    const [state, , patches, inversePatches] = result.current;
    expect(state).toEqual(mutateState());
    expect(apply(initState, patches)).toEqual(state);
    expect(apply(state, inversePatches)).toEqual(initState);
  });

  it('[useMutativeReducer] show dispatch many times in one tick and StrictMode', () => {
    const { result } = renderHook(
      () =>
        useMutativeReducer(reducer, initState, undefined, {
          enablePatches: true,
        }),
      { wrapper: React.StrictMode }
    );
    const [, dispatch] = result.current;

    act(() => {
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
    });

    const copyInitState = JSON.parse(JSON.stringify(initState));
    const mutateState = () => {
      const dispatch = (action: any) => reducer(copyInitState, action);
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      dispatch({ type: 'increment' });
      return copyInitState;
    };

    const [state, , patches, inversePatches] = result.current;
    expect(state).toEqual(mutateState());
    expect(apply(initState, patches)).toEqual(state);
    expect(apply(state, inversePatches)).toEqual(initState);
  });

  it('[useMutativeReducer] with patches of a dispatch from a child effect', () => {
    const renders: any[][] = [];
    function Cars() {
      const [state, dispatch, patches, inversePatches] = useMutativeReducer(
        reducer,
        initState,
        undefined,
        { enablePatches: true }
      );
      renders.push([state, dispatch, patches, inversePatches]);
      return React.createElement(OnMount, {
        onMount: () => dispatch({ type: 'increment' }),
      });
    }
    render(React.createElement(Cars));

    expect(renders.map(([state]) => state.cars.length)).toEqual([1, 2]);
    expect(renders[0][2]).toEqual([]);
    expectPatchesBetweenCommits(renders);
  });

  itWithTransitions(
    '[useMutativeReducer] with patches when a transition dispatch is applied after a later dispatch',
    () => {
      const commits: any[][] = [];
      const { result } = renderHook(() => {
        const value = useMutativeReducer(reducer, initState, undefined, {
          enablePatches: true,
        });
        React.useEffect(() => {
          commits.push(value);
        });
        return value;
      });

      act(() => {
        React.startTransition(() => result.current[1]({ type: 'increment' }));
        result.current[1]({ type: 'decrement' });
      });

      expect(commits.map(([state]) => state.cars.length)).toEqual([1, 0, 1]);
      expectPatchesBetweenCommits(commits);
    }
  );

  it('[useMutativeReducer] with patches of a dispatch during render', () => {
    const { result, rerender } = renderHook(
      ({ cars }: { cars: number }) => {
        const [state, dispatch, patches, inversePatches] = useMutativeReducer(
          reducer,
          initState,
          undefined,
          { enablePatches: true }
        );
        if (state.cars.length < cars) {
          dispatch({ type: 'increment' });
        }
        return [state, patches, inversePatches] as const;
      },
      { initialProps: { cars: 1 } }
    );

    rerender({ cars: 2 });

    const [state, patches, inversePatches] = result.current;
    expect(state.cars).toHaveLength(2);
    expect(apply(initState, patches)).toEqual(state);
    expect(apply(state, inversePatches)).toEqual(initState);
  });
});
