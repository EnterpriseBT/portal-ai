export default {
  // CI's "Unit Tests: checks" ran out of heap (about 2 GB) in the api and core
  // suites at once (#1232, and #1184's branch). A worker that has grown past
  // 1 GB is restarted between test files, so memory held across files (ESM
  // module graphs under --experimental-vm-modules) can't accumulate.
  workerIdleMemoryLimit: "1GB",
  // Use ts-jest preset for ESM
  preset: "ts-jest/presets/default-esm",

  // Set test environment to jsdom for React
  testEnvironment: "jest-environment-jsdom",

  // Specify root directory
  rootDir: ".",

  // Module paths
  modulePaths: ["<rootDir>/src"],

  // File extensions Jest should look for
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json"],

  // Transform files with ts-jest
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        useESM: true,
        tsconfig: "tsconfig.json",
      },
    ],
  },

  // Treat these extensions as ESM
  extensionsToTreatAsEsm: [".ts", ".tsx"],

  // Module name mapper for path aliases and static assets
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
    "\\.svg$": "<rootDir>/src/__tests__/__mocks__/svgMock.ts",
    "^uuid$": "<rootDir>/../../node_modules/uuid/dist/index.js",
    "^@portalai/spreadsheet-parsing$":
      "<rootDir>/../spreadsheet-parsing/src/index.ts",
  },

  // Setup files to run after Jest is initialized
  setupFilesAfterEnv: ["<rootDir>/src/__tests__/setup.ts"],

  // Test match patterns
  testMatch: ["**/__tests__/**/*.test.ts?(x)"],

  // Coverage configuration
  collectCoverageFrom: [
    "src/**/*.{ts,tsx}",
    "!src/**/*.d.ts",
    "!src/__tests__/**",
    "!src/index.ts",
  ],

  coverageThreshold: {
    global: {
      branches: 80,
      functions: 80,
      lines: 80,
      statements: 80,
    },
  },

  // Ignore patterns
  testPathIgnorePatterns: ["/node_modules/", "/dist/"],

  // Clear mocks between tests
  clearMocks: true,

  // Verbose output
  verbose: true,
};
