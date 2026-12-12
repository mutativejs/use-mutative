# Changelog

## 2.0.1

This release fixes how `useMutative` and `useMutativeReducer` track patches when React batches, retries, or reorders updates.

### Upgrading

- **Use Mutative 2.0.2 or later in the 2.x series.** Earlier versions can apply an edit twice when replaying patches for a [shared draft](https://github.com/unadlib/mutative/pull/218). If you pinned 2.0.0 or 2.0.1, upgrade both packages together.

  ```sh
  pnpm add use-mutative@2.0.1 mutative@^2.0.2
  ```

- **Keep updater functions and reducers synchronous.** Returning a promise now throws a clear error. Await the result before calling the setter or dispatching an action. To keep a promise in state, store it in an object field.
- **Check implicit returns in TypeScript.** Recipes can return the draft, a replacement state, or nothing. Use `draft => { draft.push(item); }` to avoid returning the array length.

### Patch fixes

- Forward and inverse patches now follow the updates React commits, including updates replayed in Strict Mode or during concurrent rendering.
- Setters and dispatchers now respect changes to patch options. When React replays an update against a different base or the patch format changes, a root replacement can represent the full change.
- Root replacements use the empty string for JSON Pointer paths and `[]` for array paths. Updates between `+0` and `-0` preserve React's `Object.is` semantics.
- The hooks release obsolete patch history so discarded updates can be garbage collected.
