// Run against the production build with `pnpm test:retention` after `pnpm build`.
process.env.NODE_ENV = 'production';
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');
const { JSDOM } = require('jsdom');
const React = require('react');
const { rawReturn } = require('mutative');
const { useMutative, useMutativeReducer } = require('..');

global.window = new JSDOM().window;
global.document = window.document;
const { createRoot } = require('react-dom/client');
const { flushSync } = require('react-dom');

const initial = { id: 0 };
const options = { enablePatches: true };
let update;

function Probe() {
  const [, setState] = useMutative(initial, options);
  const [, dispatch] = useMutativeReducer(
    (_, next) => rawReturn(next),
    initial,
    undefined,
    options
  );
  const [count, setCount] = React.useState(0);
  React.useLayoutEffect(() => {
    update = (next) => {
      setState(next);
      dispatch(next);
      setCount((n) => n + 1);
    };
  }, [setState, dispatch]);
  return count;
}

async function checkRetention(reset) {
  const refs = [];
  for (let id = 1; id <= 50; id += 1) {
    flushSync(() => {
      const value = { id };
      refs.push(new WeakRef(value));
      update(value);
      if (reset) update(initial);
    });
  }
  // A WeakRef keeps its target alive until the end of the current job.
  await setImmediate();
  global.gc();
  const retained = refs.filter((ref) => ref.deref()).length;
  // React can still hold the current and previous render.
  assert.ok(
    retained <= 2,
    `Retained ${retained} of 50 ${reset ? 'discarded' : 'committed'} states`
  );
}

async function main() {
  const root = createRoot(document.createElement('div'));
  try {
    flushSync(() => root.render(React.createElement(Probe)));
    await checkRetention(true);
    await checkRetention(false);
  } finally {
    root.unmount();
    window.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
