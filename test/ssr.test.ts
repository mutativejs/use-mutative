// @vitest-environment node
import React from 'react';
import { renderToString } from 'react-dom/server';
import { vi } from 'vitest';

import { useMutative, useMutativeReducer } from '../src/index';

test('renders on the server without layout effect warnings', () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  function App() {
    const [state] = useMutative({ count: 1 }, { enablePatches: true });
    const [reduced] = useMutativeReducer(
      (draft: { count: number }) => draft,
      { count: 2 },
      undefined,
      { enablePatches: true }
    );
    return React.createElement('div', null, state.count + reduced.count);
  }
  try {
    expect(typeof window).toBe('undefined');
    expect(renderToString(React.createElement(App))).toMatch(
      /^<div[^>]*>3<\/div>$/
    );
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
