import {
  create,
  rawReturn,
  type Immutable,
  type Patches,
  type Options,
  type Draft,
  type PatchesOptions,
} from 'mutative';
import React, {
  useState,
  useReducer,
  useCallback,
  useMemo,
  useRef,
  type Dispatch,
  useEffect,
  useLayoutEffect,
} from 'react';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

type DraftFunction<S> = (draft: Draft<S>) => void | S | Draft<S>;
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
  stringPaths: boolean;
  removeIndices: boolean;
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
  // React keeps pending snapshots alive. Discarded renders and intermediate
  // states of a cancelled batch can be collected without another commit.
  transitions: WeakMap<Snapshot, Transition>;
}

function assertSynchronous(value: unknown) {
  if (value === null || typeof value !== 'object') return;
  // Skip ordinary local replacements, including rawReturn() wrappers.
  if (value instanceof Object && !(value instanceof Promise)) return;

  try {
    // Native then recognizes promises from other realms without reading a
    // user-defined `then`. It also handles rejections after draft revocation.
    Promise.prototype.then.call(value, undefined, () => {});
  } catch {
    // A foreign object or an object with no prototype need not be a promise.
    return;
  }
  throw new Error(
    'Recipes and reducers in use-mutative must be synchronous and cannot return a promise.'
  );
}

/**
 * Keep React's Object.is bailouts, including a batch that returns to the
 * committed value. In particular, +0 and -0 are different state values.
 */
function updateSnapshot<S>(
  tracker: PatchesTracker,
  base: Snapshot,
  recipe: DraftFunction<S>,
  options?: Options<PatchesOptions, boolean>
) {
  const result = create<S, boolean, PatchesOptions>(
    base.value as S,
    (draft: Draft<S>) => {
      const value = recipe(draft);
      assertSynchronous(value);
      return value;
    },
    options
  );
  const enablePatches = options?.enablePatches;
  const update = enablePatches ? (result as [unknown, Patches, Patches]) : null;
  const value = update ? update[0] : result;
  if (Object.is(value, tracker.committed.value)) return tracker.committed;
  if (Object.is(value, base.value)) return base;

  const next = { value };
  if (update) {
    const format =
      typeof enablePatches === 'object' ? enablePatches : undefined;
    tracker.transitions.set(next, {
      base,
      patches: update[1],
      inversePatches: update[2],
      stringPaths: format?.pathAsArray === false,
      removeIndices: format?.arrayLengthAssignment === false,
    });
  }
  return next;
}

function appendPatches(target: Patches, source: Patches, stringPaths: boolean) {
  for (const patch of source) {
    // Mutative 2.0.x uses [] for root replacements even with string paths.
    target.push(
      stringPaths && patch.path.length === 0 ? { ...patch, path: '' } : patch
    );
  }
}

/**
 * Returns the patches from the committed state to `state`, following the
 * updates that produced `state` back to the committed state.
 */
function getPatches(
  { committed, transitions }: PatchesTracker,
  state: Snapshot,
  enablePatches: PatchesOptions
): [Patches, Patches] {
  const format = typeof enablePatches === 'object' ? enablePatches : undefined;
  const stringPaths = format?.pathAsArray === false;
  const removeIndices = format?.arrayLengthAssignment === false;
  const chain: Transition[] = [];
  let current = state;
  while (current !== committed) {
    const transition = transitions.get(current);
    if (
      !transition ||
      transition.stringPaths !== stringPaths ||
      transition.removeIndices !== removeIndices
    ) {
      // React may rebase onto an older state or run a setter before the
      // patch options change. Use the actual states in the current format
      // without running the recipe again.
      const replaceRoot = (value: unknown): Patches => [
        { op: 'replace', path: stringPaths ? '' : [], value },
      ];
      return [replaceRoot(state.value), replaceRoot(committed.value)];
    }
    chain.push(transition);
    current = transition.base;
  }
  const patches: Patches = [];
  const inversePatches: Patches = [];
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    appendPatches(patches, chain[index].patches, stringPaths);
  }
  for (const transition of chain) {
    appendPatches(inversePatches, transition.inversePatches, stringPaths);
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
  enablePatches?: PatchesOptions
) {
  if (trackerRef.current === null) {
    trackerRef.current = {
      committed: state,
      transitions: new WeakMap(),
    };
  }
  // The tracker is initialized once and keeps its identity across renders.
  // oxlint-disable-next-line react/refs
  const tracker = trackerRef.current;
  useEffect(() => {
    tracker.committed = state;
    // Cut the link to earlier snapshots without losing pending updates
    // that start from this one.
    tracker.transitions.delete(state);
  }, [tracker, state]);
  return enablePatches ? getPatches(tracker, state, enablePatches) : null;
}

function applyUpdater(draft: unknown, updater: unknown) {
  if (typeof updater === 'function') return updater(draft);
  // A value passed directly to the setter holds no drafts.
  return typeof updater === 'object' && updater !== null
    ? rawReturn(updater)
    : updater;
}

type StateOptions = Options<PatchesOptions, boolean>;

// React 18+ can publish the committed state before refs and child layout
// effects call the setter. Use the native useState bailout on those versions.
const useSnapshotEffect = React.useInsertionEffect ?? useIsomorphicLayoutEffect;
const supportsInsertion = typeof React.useInsertionEffect === 'function';
type StateAction = (base: Snapshot) => Snapshot;

function initSnapshot(value: unknown): Snapshot {
  return { value: typeof value === 'function' ? value() : value };
}

function useReducerSnapshot(initial: unknown) {
  // A fresh reducer makes React 16/17 re-evaluate updates during render.
  return useReducer(
    (base: Snapshot, action: StateAction) => action(base),
    initial,
    initSnapshot
  );
}

function useStateSnapshot(initial: unknown): [Snapshot, Dispatch<StateAction>] {
  return useState(() => initSnapshot(initial));
}

const useSnapshot = supportsInsertion ? useStateSnapshot : useReducerSnapshot;

// Inline options, including patch formats, can be new objects on each render.
function sameOptions(a?: StateOptions, b?: StateOptions) {
  if (a === b) return true;
  const left = a?.enablePatches ?? false;
  const right = b?.enablePatches ?? false;
  return (
    a?.mark === b?.mark &&
    a?.strict === b?.strict &&
    a?.enableAutoFreeze === b?.enableAutoFreeze &&
    (left === right ||
      (typeof left === 'object' &&
        typeof right === 'object' &&
        left.pathAsArray === right.pathAsArray &&
        left.arrayLengthAssignment === right.arrayLengthAssignment))
  );
}

function createStateQueue() {
  const trackerRef: { current: PatchesTracker | null } = { current: null };
  let committed: { state: Snapshot; options?: StateOptions } | undefined;
  let rendering: { options?: StateOptions } | undefined;
  let idle = false;
  let optionsChanged = false;

  function clearOptionsChange() {
    optionsChanged = false;
  }

  // Remember only which action finished on each snapshot. A native eager
  // evaluation starts a fresh chain even after React discards a render.
  const settled = new WeakMap<Snapshot, object>();
  let latest: object | undefined;

  function run(base: Snapshot, updater: unknown, options?: StateOptions) {
    return updateSnapshot(
      trackerRef.current!,
      base,
      (draft) => applyUpdater(draft, updater),
      options
    );
  }

  return {
    trackerRef,
    // React calls a functional update either synchronously during dispatch
    // or while this hook is reading its state. Only the latter may use
    // uncommitted options, including on a render-phase retry.
    beginRender(options?: StateOptions) {
      rendering = { options };
      // A render can suspend or bail out without a commit. Leave the
      // queue idle, but defer to React if a render-phase setter could
      // require different options from the visible tree.
      optionsChanged = !sameOptions(committed?.options, options);
      if (optionsChanged && idle && supportsInsertion) {
        // A render-phase setter runs synchronously. If the render never
        // commits, release the guard before the next event. Refs and layout
        // effects already see committed options via useInsertionEffect.
        Promise.resolve().then(clearOptionsChange);
      }
    },
    endRender() {
      rendering = undefined;
    },
    commit(state: Snapshot, options?: StateOptions) {
      committed = { state, options };
      clearOptionsChange();
      idle = !latest || settled.get(state) === latest;
    },
    dispatch(updater: unknown, send: Dispatch<StateAction>) {
      let cached: { base: Snapshot; next: Snapshot } | undefined;
      if (idle && committed && !optionsChanged) {
        const { state, options } = committed;
        try {
          const next = run(state, updater, options);
          if (next === state) return;
          cached = { base: state, next };
        } catch {
          // Let React handle errors during render.
        }
      }
      const previous = latest;
      const token = {};
      latest = token;
      idle = false;
      // A suspended or failed update can unwind the hook before endRender().
      rendering = undefined;
      send((state) => {
        const eager = !rendering;
        if (eager && !supportsInsertion && (optionsChanged || !committed)) {
          // Early React 16 may still have the previous reducer during a ref
          // or child layout effect. Force a render with the current reducer
          // before evaluating a recipe that could need a new mark.
          return { value: state.value };
        }
        // The last rendered state can include an abandoned render-phase
        // edit. Eager updates start from the state the user can see.
        const base = eager && committed ? committed.state : state;
        const options = rendering ? rendering.options : committed?.options;
        const next =
          cached?.base === base ? cached.next : run(base, updater, options);
        // Never certify an urgent update that skipped an earlier transition.
        if (eager || cached?.base === base || settled.get(base) === previous) {
          settled.set(next, token);
          // A no-op can also bail out during render, without running an
          // effect. Only the last action on the visible state may restore idle.
          if (
            latest === token &&
            state === committed?.state &&
            next === state &&
            (eager || !optionsChanged)
          ) {
            idle = true;
          }
        }
        if (eager) {
          cached = { base, next };
          // React 16.8 can also compare against the state from before a
          // render-phase edit. Its fresh reducer will replay the action.
          if (!supportsInsertion && next === base) return state;
        }
        return next;
      });
    },
  };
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
  const [queue] = useState(createStateQueue);
  queue.beginRender(options);
  const [state, send] = useSnapshot(initialValue);
  queue.endRender();
  useSnapshotEffect(() => {
    queue.commit(state, options);
  });
  const updateState = useCallback(
    (updater: unknown) => queue.dispatch(updater, send),
    [queue, send]
  );

  const patches = usePatches(queue.trackerRef, state, options?.enablePatches);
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

// Infer S from the initial state first. Inferring it from a returned generic
// draft (e.g. draft.reverse()) would make the next draft a Draft<Draft<S>>.
type Reducer<S, A> = (
  draftState: Draft<S>,
  action: A
) => void | [S][S extends any ? 0 : never] | Draft<S> | undefined;

/** @inline */
type ReplacementReducer<S, A> = (
  draft: Draft<S>,
  action: A
) => void | S | undefined;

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

// A replacement can describe more states than the initializer (e.g. [] or
// one member of a union). In that case also infer S from the return type.
function useMutativeReducer<
  S,
  A,
  I,
  F extends boolean = false,
  O extends PatchesOptions = false,
>(
  reducer: ReplacementReducer<S, A>,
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
  reducer: ReplacementReducer<S, A>,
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
  reducer: ReplacementReducer<S, A>,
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
      updateSnapshot<S>(
        trackerRef.current!,
        state,
        (draft) => reducer(draft, action),
        options
      ),
    [reducer, options]
  );
  const [state, dispatch] = useReducer(
    // Rebased updates need the same tracker as the original reducer call.
    // oxlint-disable-next-line react/refs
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
