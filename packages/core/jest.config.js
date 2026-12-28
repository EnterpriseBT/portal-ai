export default {
  // CI's "Unit Tests: checks" ran out of heap (about 2 GB) in the api and core
  // suites at once (#1232, and #1184's branch). A worker that has grown past
  // 1 GB is restarted between test files, so memory held across files (ESM
  // module graphs under --experimental-vm-modules) can't accumulate.
  workerIdleMemoryLimit: "1GB",
  preset: "ts-jest/presets/default-esm",

  testEnvironment: "jest-environment-jsdom",

  rootDir: ".",

  modulePaths: ["<rootDir>/src"],

  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json"],

  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        useESM: true,
        tsconfig: "tsconfig.json",
      },
    ],
  },

  extensionsToTreatAsEsm: [".ts", ".tsx"],

  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
    "\\.svg$": "<rootDir>/src/__tests__/__mocks__/svgMock.ts",
    "^uuid$": "<rootDir>/../../node_modules/uuid/dist/index.js",
    "^@portalai/spreadsheet-parsing$":
      "<rootDir>/../spreadsheet-parsing/src/index.ts",
  },

  setupFilesAfterEnv: ["<rootDir>/src/__tests__/setup.ts"],

  testMatch: ["**/__tests__/**/*.test.ts?(x)"],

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

  testPathIgnorePatterns: ["/node_modules/", "/dist/"],

  clearMocks: true,

  verbose: true,
};
