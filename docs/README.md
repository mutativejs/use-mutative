**use-mutative**

***

# use-mutative

![Node CI](https://github.com/mutativejs/use-mutative/workflows/Node%20CI/badge.svg)
[![Coverage Status](https://coveralls.io/repos/github/mutativejs/use-mutative/badge.svg?branch=main)](https://coveralls.io/github/mutativejs/use-mutative?branch=main)
[![npm](https://img.shields.io/npm/v/use-mutative.svg)](https://www.npmjs.com/package/use-mutative)
![license](https://img.shields.io/npm/l/use-mutative)

A hook to use [Mutative](https://github.com/unadlib/mutative) as a React hook to efficient update react state immutable with mutable way.

`use-mutative` is 2-6x faster than `useState()` with spread operation, more than 10x faster than `useImmer()`. [Read more about the performance comparison in Mutative](https://mutative.js.org/docs/getting-started/performance).

## Installation

Yarn

```bash
yarn add mutative use-mutative
```

NPM

```bash
npm install mutative use-mutative
```

`use-mutative` 2.x requires `mutative` 2.x. If your app still depends on `mutative` 1.x, use `use-mutative` 1.x, or upgrade with the [migration guide from Mutative v1 to v2](https://mutative.js.org/docs/advanced-guides/migration-v2).

## API

### useMutative()

Provide you can create immutable state easily with mutable way.

```tsx
import { useMutative } from 'use-mutative';

export function App() {
  const [todos, setTodos] = useMutative([{ text: 'todo' }]);
  return (
    <>
      <button
        onClick={() => {
          // set todos with draft mutable
          setTodos((draft) => {
            draft.push({ text: 'todo 2' });
          });
        }}
      >
        click
      </button>
      <button
        onClick={() => {
          // also can override value directly
          setTodos([{ text: 'todo' }, { text: 'todo 2' }]);
        }}
      >
        click
      </button>
    </>
  );
}
```

### useMutativeReducer()

Provide you can create immutable state easily with mutable way in reducer way.

> A reducer changes the draft and returns nothing, or returns a new state. Wrap a returned value that holds no drafts in [`rawReturn()`](https://mutative.js.org/docs/api-reference/rawreturn), so that Mutative skips searching it for drafts, except in strict mode, and development builds don't warn about it. Never wrap a value that holds drafts.

```tsx
import { rawReturn, type Draft } from 'mutative';
import { useMutativeReducer } from 'use-mutative';

const initialState = {
  count: 0,
};

function reducer(
  draft: Draft<typeof initialState>,
  action: { type: 'reset' | 'increment' | 'decrement' }
) {
  switch (action.type) {
    case 'reset':
      return rawReturn(initialState);
    case 'increment':
      return void draft.count++;
    case 'decrement':
      return void draft.count--;
  }
}

export function App() {
  const [state, dispatch] = useMutativeReducer(reducer, initialState);

  return (
    <div>
      Count: {state.count}
      <br />
      <button onClick={() => dispatch({ type: 'increment' })}>Increment</button>
      <button onClick={() => dispatch({ type: 'decrement' })}>Decrement</button>
      <button onClick={() => dispatch({ type: 'reset' })}>Reset</button>
    </div>
  );
}
```

More detail about `use-mutative` can be found in [API docs](https://github.com/mutativejs/use-mutative/blob/main/docs/modules.md)

### Patches

With `{ enablePatches: true }`, both hooks return patches and inverse patches as the third and fourth tuple entries. The patches take the last committed state to the state of the current render. The inverse patches take it back.

React can render more than once before committing an update. The starting point changes only when React commits. On the first render, or when the state is unchanged since the last commit, both arrays are empty.

```tsx
import { useMutative } from 'use-mutative';

export function useCounter() {
  const [state, updateState, patches, inversePatches] = useMutative(
    { count: 0 },
    { enablePatches: true }
  );
  return { state, updateState, patches, inversePatches };
}
```

For `useMutativeReducer()`, pass `undefined` as the third argument if you don't need an initializer.

```tsx
import { useMutativeReducer } from 'use-mutative';

export function useCounterReducer() {
  const [state, dispatch, patches, inversePatches] = useMutativeReducer(
    (draft: { count: number }, increment: number) => {
      draft.count += increment;
    },
    { count: 0 },
    undefined,
    { enablePatches: true }
  );
  return { state, dispatch, patches, inversePatches };
}
```

By default, `path` is an array of keys and shortening an array produces a `replace` patch for its `length`. For [JSON Patch](https://jsonpatch.com/) operations on JSON objects and arrays, pass `enablePatches: { pathAsArray: false, arrayLengthAssignment: false }`. This gives you JSON Pointer paths and a `remove` patch for each removed index. The root path is `[]` by default and `""` with `pathAsArray: false`.

React can commit an urgent update before an earlier `startTransition()` update, then replay the urgent update on top of the transition. If the replay starts from an older state, the hooks use a single `replace` patch at the root in each direction.

React can also run a setter before you enable patches or change their format. If the recorded patches are missing or incompatible with the current options, the hooks return root replacements in the current format.

Since Mutative v2 (see the [migration guide](https://mutative.js.org/docs/advanced-guides/migration-v2#patches)):

- The patches of a nested draft come before those of its parents, as in Immer. Applying them gives the same state as before, but tests that pin the patches of Mutative v1 may need new snapshots.
- A patch value can be the same object that the next state holds, and with `enableAutoFreeze` it is frozen with the state. Copy a patch value before you change it.
- Passing a new state to the setter of `useMutative()` or returning one from a recipe or reducer produces a `replace` patch at the root. Use `apply(state, patches)` for root replacements. Passing `mutable: true` throws because the state cannot be replaced in place.

## License

`use-mutative` is [MIT licensed](https://github.com/mutativejs/use-mutative/blob/main/LICENSE).
