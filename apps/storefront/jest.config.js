// Unit tests for the storefront's pure modules (SEO builders, content, CSP, review display helpers).
// Run by `npm run verify` (stage "storefront unit tests"). SWC transpiles, so type errors are `tsc`'s job.
module.exports = {
  transform: {
    "^.+\\.[jt]sx?$": ["@swc/jest", { jsc: { parser: { syntax: "typescript", tsx: true, decorators: true }, transform: { react: { runtime: "automatic" } } } }],
  },
  testEnvironment: "node",
  setupFilesAfterEnv: ["<rootDir>/jest.setup.js"],
  moduleFileExtensions: ["js", "ts", "tsx", "json"],
  testMatch: ["<rootDir>/src/**/__tests__/**/*.unit.spec.[jt]s?(x)", "<rootDir>/__tests__/**/*.unit.spec.[jt]s?(x)"],
  moduleNameMapper: {
    "^@lib/(.*)$": "<rootDir>/src/lib/$1",
    "^@modules/(.*)$": "<rootDir>/src/modules/$1",
    // One React for the shop and its libraries, as in the build (scripts/one-react.cjs): next to them npm puts React 18.
    "^(react|react-dom|react/jsx-runtime|react/jsx-dev-runtime)$": "<rootDir>/node_modules/$1",
  },
  modulePathIgnorePatterns: ["<rootDir>/.next", "<rootDir>/.next-"],
}
