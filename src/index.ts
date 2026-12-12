import {
  create,
  rawReturn,
  type Immutable,
  type Patches,
  type Options,
  type Draft,
  type PatchesOptions,
} from 'mutative';
import {
  useState,
  useReducer,
  useCallback,
  useMemo,
  useRef,
  type Dispatch,
  useEffect,
} from 'react';

type DraftFunction<S> = (draft: Draft<S>) => void;
type Updater<S> = (value: S | (() => S) | DraftFunction<S>) => void;

type InitialValue<I extends any> = I extends (...args: any) => infer R ? R : I;

type Result<S, O extends PatchesOptions, F extends boolean> = O extends
  | true
  | object
  ? [F extends true ? Immutable<S> : S, Updater<S>, Patches<O>, Patches<O>]
  : F extends true
    ? [Immutable<S>, Updater<S>]
    : [S, Updater<S>];

// React can reach the same value through different updates. Give each result
// its own identity so that one update cannot overwrite another's patches.
interface Snapshot {
  value: unknown;
}

interface Transition {
  base: Snapshot;
  patches: Patches;
  inversePatches: Patches;
  /**
   * The order in which the updates ran.
   */
  id: number;
}

/**
 * Keeps the patches of each update with the state that the update produced,
 * instead of collecting them whenever React runs an update: React can run an
 * update before the render that uses it (when an effect updates the state),
 * run it twice (in Strict Mode), or run it again on another state (when it
 * rebases an update in concurrent rendering).
 */
interface PatchesTracker {
  /**
   * The state of the last commit, which the patches of a render start from.
   */
  committed: Snapshot;
  /**
   * The update that produced each state, keyed by that state.
   */
  transitions: Map<Snapshot, Transition>;
  lastId: number;
}

/**
 * Keep React's Object.is bailouts, including a batch that returns to the
 * committed value. In particular, +0 and -0 are different state values.
 */
function updateSnapshot(
  tracker: PatchesTracker,
  base: Snapshot,
  recipe: (draft: any) => void,
  options?: Options<PatchesOptions, boolean>
) {
  const result = create(base.value, recipe, options);
  const update = options?.enablePatches
    ? (result as [unknown, Patches, Patches])
    : null;
  const value = update ? update[0] : result;
  if (Object.is(value, tracker.committed.value)) return tracker.committed;
  if (Object.is(value, base.value)) return base;

  const next = { value };
  if (update) {
    tracker.lastId += 1;
    tracker.transitions.set(next, {
      base,
      patches: update[1],
      inversePatches: update[2],
      id: tracker.lastId,
    });
  }
  return next;
}

/**
 * Returns the patches from the committed state to `state`, following the
 * updates that produced `state` back to the committed state.
 */
function getPatches(
  { committed, transitions }: PatchesTracker,
  state: Snapshot
): [Patches, Patches] {
  const chain: Transition[] = [];
  let current = state;
  while (current !== committed) {
    const transition = transitions.get(current);
    if (!transition) {
      // No updates lead from the committed state to `state`, as when React
      // rebased an update onto an older state: replace the whole state.
      return [
        [{ op: 'replace', path: [], value: state.value }],
        [{ op: 'replace', path: [], value: committed.value }],
      ];
    }
    chain.push(transition);
    current = transition.base;
  }
  const patches: Patches = [];
  const inversePatches: Patches = [];
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    for (const patch of chain[index].patches) patches.push(patch);
  }
  for (const transition of chain) {
    for (const patch of transition.inversePatches) inversePatches.push(patch);
  }
  return [patches, inversePatches];
}

/**
 * Returns the patches from the committed state to `state` when
 * `enablePatches` is set, and drops the updates that a commit no longer needs.
 */
function usePatches(
  trackerRef: { current: PatchesTracker | null },
  state: Snapshot,
  enablePatches: unknown
) {
  if (trackerRef.current === null) {
    trackerRef.current = {
      committed: state,
      transitions: new Map(),
      lastId: 0,
    };
  }
  const tracker = trackerRef.current;
  const { lastId } = tracker;
  useEffect(() => {
    tracker.committed = state;
    // Keep the updates that ran after this render, and those that start from
    // the committed state, which a later render can still apply.
    tracker.transitions.forEach((transition, next) => {
      if (transition.id <= lastId && transition.base !== state) {
        tracker.transitions.delete(next);
      }
    });
  });
  return enablePatches ? getPatches(tracker, state) : null;
}

/**
 * `useMutative` is a hook that is similar to `useState` but it uses `mutative` to handle the state updates.
 *
 *  @example
 *
 * ```ts
 * import { act, renderHook } from '@testing-library/react';
 *
 * import { useMutative } from '../src/index';
 *
 * const { result } = renderHook(() => useMutative({ items: [1] }));
 * const [state, updateState] = result.current;
 * act(() =>
 *   updateState((draft) => {
 *     draft.items.push(2);
 *   })
 * );
 * const [nextState] = result.current;
 * expect(nextState).toEqual({ items: [1, 2] });
 * ```
 */
function useMutative<
  S,
  F extends boolean = false,
  O extends PatchesOptions = false,
>(
  /**
   * The initial state. You may optionally provide an initializer function to calculate the initial state.
   */
  initialValue: S,
  /**
   * Options for the `useMutative` hook.
   */
  options?: Options<O, F>
) {
  const trackerRef = useRef<PatchesTracker | null>(null);
  const [state, setState] = useState<Snapshot>(() => ({
    value: typeof initialValue === 'function' ? initialValue() : initialValue,
  }));
  const updateState = useCallback((updater: any) => {
    setState((latest) => {
      const updaterFn =
        typeof updater === 'function'
          ? updater
          : // A value passed to `updateState()` holds no drafts, so `rawReturn()`
            // skips searching it, except in strict mode, and the warning about it.
            () =>
              typeof updater === 'object' && updater !== null
                ? rawReturn(updater)
                : updater;
      return updateSnapshot(trackerRef.current!, latest, updaterFn, options);
    });
  }, []);
  const patches = usePatches(trackerRef, state, options?.enablePatches);
  return (
    patches
      ? [state.value, updateState, ...patches]
      : [state.value, updateState]
  ) as Result<InitialValue<S>, O, F>;
}

type ReducerResult<
  S,
  A,
  O extends PatchesOptions,
  F extends boolean,
> = O extends true | object
  ? [F extends true ? Immutable<S> : S, Dispatch<A>, Patches<O>, Patches<O>]
  : F extends true
    ? [Immutable<S>, Dispatch<A>]
    : [S, Dispatch<A>];

type Reducer<S, A> = (draftState: Draft<S>, action: A) => void | S | undefined;

function useMutativeReducer<
  S,
  A,
  I,
  F extends boolean = false,
  O extends PatchesOptions = false,
>(
  reducer: Reducer<S, A>,
  initializerArg: S & I,
  initializer: (arg: S & I) => S,
  options?: Options<O, F>
): ReducerResult<S, A, O, F>;

function useMutativeReducer<
  S,
  A,
  I,
  F extends boolean = false,
  O extends PatchesOptions = false,
>(
  reducer: Reducer<S, A>,
  initializerArg: I,
  initializer: (arg: I) => S,
  options?: Options<O, F>
): ReducerResult<S, A, O, F>;

function useMutativeReducer<
  S,
  A,
  F extends boolean = false,
  O extends PatchesOptions = false,
>(
  reducer: Reducer<S, A>,
  initialState: S,
  initializer?: undefined,
  options?: Options<O, F>
): ReducerResult<S, A, O, F>;

/**
 * `useMutativeReducer` is a hook that is similar to `useReducer` but it uses `mutative` to handle the state updates.
 *
 * @example
 *
 * ```ts
 * import { act, renderHook } from '@testing-library/react';
 * import { type Draft } from 'mutative';
 *
 * import { useMutativeReducer } from '../src/index';
 *
 * const { result } = renderHook(() =>
 *   useMutativeReducer(
 *     (
 *       draft: Draft<Readonly<{ count: number }>>,
 *       action: {
 *         type: 'increment';
 *       }
 *     ) => {
 *       switch (action.type) {
 *         case 'increment':
 *           draft.count += 1;
 *       }
 *     },
 *     { count: 0 }
 *   )
 * );
 * const [, dispatch] = result.current;
 * act(() => dispatch({ type: 'increment' }));
 * expect(result.current[0]).toEqual({ count: 1 });
 * ```
 */
function useMutativeReducer<
  S,
  A,
  I,
  F extends boolean = false,
  O extends PatchesOptions = false,
>(
  /**
   * A function that returns the next state tree, given the current state tree and the action to handle.
   */
  reducer: Reducer<S, A>,
  /**
   * The initial state. You may optionally provide an initializer function to calculate the initial state.
   */
  initializerArg: S & I,
  /**
   * An initializer function that returns the initial state. It will be called with `initializerArg`.
   */
  initializer?: (arg: S & I) => S,
  /**
   * Options for the `useMutativeReducer` hook.
   */
  options?: Options<O, F>
): ReducerResult<S, A, O, F> {
  const trackerRef = useRef<PatchesTracker | null>(null);
  const cachedReducer = useMemo(
    () => (state: Snapshot, action: A) =>
      updateSnapshot(
        trackerRef.current!,
        state,
        (draft) => reducer(draft, action),
        options
      ),
    [reducer]
  );
  const [state, dispatch] = useReducer(
    cachedReducer,
    initializerArg,
    (arg) => ({
      value: initializer ? initializer(arg) : arg,
    })
  );
  const patches = usePatches(trackerRef, state, options?.enablePatches);
  return (
    patches ? [state.value, dispatch, ...patches] : [state.value, dispatch]
  ) as ReducerResult<S, A, O, F>;
}

export {
  type DraftFunction,
  type Updater,
  type InitialValue,
  type Result,
  type ReducerResult,
  type Reducer,
  useMutative,
  useMutativeReducer,
};
