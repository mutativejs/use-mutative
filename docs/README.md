**use-mutative**

***

# use-mutative

![Node CI](https://github.com/mutativejs/use-mutative/workflows/Node%20CI/badge.svg)
[![Coverage Status](https://coveralls.io/repos/github/mutativejs/use-mutative/badge.svg?branch=main)](https://coveralls.io/github/mutativejs/use-mutative?branch=main)
[![npm](https://img.shields.io/npm/v/use-mutative.svg)](https://www.npmjs.com/package/use-mutative)
![license](https://img.shields.io/npm/l/use-mutative)

Update nested React state by editing a draft. [Mutative](https://mutative.js.org/) turns your edits into an immutable update and leaves the previous state untouched.

- [`useMutative`](#usemutative) works like `useState` and lets you edit a draft in the updater.
- [`useMutativeReducer`](#usemutativereducer) works like `useReducer` and lets you edit a draft in the reducer.

Both hooks can return [patches and inverse patches](#patches) to replay or reverse changes.

```tsx
import { useMutative } from 'use-mutative';

export function Profile() {
  const [state, updateState] = useMutative({
    user: { name: 'Alice', age: 20 },
  });

  function celebrateBirthday() {
    updateState((draft) => {
      draft.user.age += 1;
    });
  }

  return (
    <>
      <p>
        {state.user.name} is {state.user.age}.
      </p>
      <button onClick={celebrateBirthday}>Celebrate birthday</button>
    </>
  );
}
```

## Installation

Install both packages in your React app using pnpm or npm.

```bash
pnpm add mutative use-mutative
```

```bash
npm install mutative use-mutative
```

| `use-mutative` | Required `mutative` version |
| -------------- | --------------------------- |
| `2.0.1`        | `>=2.0.2 <3`                |
| `2.0.0`        | `>=2.0.0 <3`                |

If your app still uses Mutative 1.x, stay on `use-mutative` 1.x or follow the [Mutative v2 migration guide](https://mutative.js.org/docs/advanced-guides/migration-v2/).

## API

### useMutative()

`useMutative(initialState, options?)` returns `[state, updateState]` by default. You can pass an initial value or a function that creates it.

Pass a function to edit the draft, or pass a value to replace the entire state. Here, `addTodo` appends an item and `clearTodos` replaces the list with an empty array.

```ts
import { useMutative } from 'use-mutative';

export function useTodos() {
  const [todos, updateTodos] = useMutative<string[]>([]);

  function addTodo(text: string) {
    updateTodos((draft) => {
      draft.push(text);
    });
  }

  function clearTodos() {
    updateTodos([]);
  }

  return { todos, addTodo, clearTodos };
}
```

When you edit a draft, you can return nothing or return the root draft itself, as in `updateTodos((draft) => draft.reverse())`. The braces around `draft.push(text)` keep the updater from returning the new array length. The updater must be [synchronous](#asynchronous-work).

The setter keeps its identity when options change. If you call it during the same component's render, in a callback ref, or in a child's layout effect, the update uses the new options. A suspended render leaves the visible tree's options intact.

Keep updaters pure. When you call the setter in an event handler, it may evaluate the updater immediately with the last committed options, even if the handler also schedules an options change. React can replay the updater on a different state.

### useMutativeReducer()

`useMutativeReducer(reducer, initializerArg, initializer?, options?)` returns `[state, dispatch]` by default. For each action, the reducer can edit the draft or return a replacement state. As with an updater, a reducer that edits the draft can return nothing or return the root draft. The reducer must also be [synchronous](#asynchronous-work).

```tsx
import { rawReturn, type Draft } from 'mutative';
import { useMutativeReducer } from 'use-mutative';

const initialState = { count: 0 };
type Action = { type: 'add'; amount: number } | { type: 'reset' };

function reducer(draft: Draft<typeof initialState>, action: Action) {
  switch (action.type) {
    case 'add':
      draft.count += action.amount;
      return;
    case 'reset':
      return rawReturn(initialState);
  }
}

export function Counter() {
  const [state, dispatch] = useMutativeReducer(reducer, initialState);

  return (
    <>
      <output>{state.count}</output>
      <button onClick={() => dispatch({ type: 'add', amount: 1 })}>
        Add one
      </button>
      <button onClick={() => dispatch({ type: 'reset' })}>Reset</button>
    </>
  );
}
```

The reset action returns `initialState`, which contains no drafts. Wrapping it in [`rawReturn()`](https://mutative.js.org/docs/api-reference/rawreturn/) lets Mutative skip the draft search outside strict mode and avoids a development warning. Only use `rawReturn()` when the entire value is free of drafts.

See the [API reference](https://github.com/mutativejs/use-mutative/blob/main/docs/modules.md) for the full TypeScript signatures.

### Asynchronous work

Await a request in an event handler, then pass the result to the setter or dispatch an action. Updaters and reducers cannot return a promise. Mutative revokes the draft when the callback returns, so you cannot use it after an `await`.

If you need to keep the promise itself, store it in a field such as `{ request: promise }`. With the default options, Mutative cannot use a promise as the root state for the next update.

### Patches

With `{ enablePatches: true }`, both hooks return patches and inverse patches as the third and fourth tuple entries. Use `apply(previousState, patches)` from Mutative to replay the changes from the last committed state to the current render. Use `apply(state, inversePatches)` to reverse them.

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

React can commit an urgent update before an earlier, less urgent update of the same state, then replay the urgent update on top of the earlier one. This happens, for example, when the earlier update is in `startTransition()`, or with React 18 when it is in a timer or a network callback and the urgent update is in `flushSync()`. If the replay starts from an older state, the hooks use a single `replace` patch at the root in each direction.

React can also run a setter before you enable patches or change their format. If the recorded patches are missing or incompatible with the current options, the hooks return root replacements in the current format.

Inside a hidden `<Activity>`, React doesn't run effects, so the patches start from the state before it was hidden rather than from the last commit. When it's shown again, its effects get all the changes made while it was hidden.

#### Migrating patches to Mutative v2

Keep these changes in mind when [migrating to Mutative v2](https://mutative.js.org/docs/advanced-guides/migration-v2/#patches).

- The patches of a nested draft come before those of its parents, as in Immer. Applying them gives the same state as before, but tests that pin the patches of Mutative v1 may need new snapshots.
- A patch value can be the same object that the next state holds, and with `enableAutoFreeze` it is frozen with the state. Copy a patch value before you change it.
- Passing a new state to the setter of `useMutative()` or returning one from a recipe or reducer produces a `replace` patch at the root. Use `apply(state, patches)` for root replacements. Passing `mutable: true` throws because the state cannot be replaced in place.

## Performance

When `useMutative` has no pending updates, passing the current value to the setter or leaving the draft unchanged can skip a render. If a transition is pending, React may need to replay the update. For example, resetting a count to `0` can still matter when the visible count is `0` and a pending transition increments it.

[Mutative's benchmarks](https://mutative.js.org/docs/getting-started/performance/) measure data updates with Mutative, Immer, and hand-written reducers. They exclude React scheduling and rendering. To measure the effect on your app, profile a representative interaction with your own state and patch settings.

## License

`use-mutative` is [MIT licensed](https://github.com/mutativejs/use-mutative/blob/main/LICENSE).
