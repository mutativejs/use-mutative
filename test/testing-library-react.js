// React 17 needs renderHook from @testing-library/react-hooks. Newer versions
// provide it directly in @testing-library/react.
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
