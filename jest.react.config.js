// Runs the tests with another React version than the one in package.json.
// REACT_DIR names the node_modules folder that holds it, with a matching
// @testing-library/react, and @testing-library/react-hooks for React 17.
// The Node CI workflow tests React 17 and 19 this way, for example:
//
//   npm install --prefix /tmp/react19 react@19 react-dom@19 @testing-library/react@16 @testing-library/dom@10
//   REACT_DIR=/tmp/react19/node_modules yarn test:react
const path = require('path');
const { jest: config } = require('./package.json');

if (!process.env.REACT_DIR) {
  throw new Error(
    'Set REACT_DIR to the node_modules folder of the React version to test.'
  );
}

const reactDir = path.resolve(process.env.REACT_DIR);

module.exports = {
  ...config,
  moduleNameMapper: {
    '^react$': path.join(reactDir, 'react'),
    '^react/(.*)$': path.join(reactDir, 'react/$1'),
    '^react-dom$': path.join(reactDir, 'react-dom'),
    '^react-dom/(.*)$': path.join(reactDir, 'react-dom/$1'),
    '^@testing-library/react$': '<rootDir>/test/testing-library-react.js',
  },
};
