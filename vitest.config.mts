import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
  // REACT_DIR=test/react17/node_modules pnpm test:react
  const reactDir = process.env.REACT_DIR;
  if (mode === 'react' && !reactDir) {
    throw new Error(
      'Set REACT_DIR to the node_modules folder of the React version to test.'
    );
  }

  return {
    define: { __DEV__: false },
    resolve: {
      alias: reactDir
        ? {
            react: resolve(reactDir, 'react'),
            'react-dom': resolve(reactDir, 'react-dom'),
            '@testing-library/react': resolve('test/testing-library-react.js'),
          }
        : undefined,
    },
    test: {
      environment: 'jsdom',
      // Testing Library registers cleanup through the global afterEach hook.
      globals: true,
      coverage: {
        provider: 'v8',
        include: ['src/**/*.ts'],
        reporter: ['text', 'lcov'],
      },
    },
  };
});
