// @testing-library/react from REACT_DIR, for jest.react.config.js. Its
// versions for React 17 have no renderHook(), so that one comes from
// @testing-library/react-hooks.
const path = require('path');

const reactDir = path.resolve(process.env.REACT_DIR);
const testingLibrary = require(path.join(reactDir, '@testing-library/react'));

module.exports = testingLibrary.renderHook
  ? testingLibrary
  : {
      ...testingLibrary,
      renderHook: require(
        path.join(reactDir, '@testing-library/react-hooks/dom')
      ).renderHook,
    };
