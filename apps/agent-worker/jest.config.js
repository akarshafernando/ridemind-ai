module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  collectCoverageFrom: ['src/**/*.(t|j)s'],
  coverageDirectory: './coverage',
  testEnvironment: 'node',
  // ADK's CommonJS build requires the ESM-only `lodash-es` package. Node 24
  // can require ESM, but Jest's CJS runtime cannot; map it to the equivalent
  // CommonJS lodash build for tests only.
  moduleNameMapper: {
    '^lodash-es$': 'lodash',
  },
};
