module.exports = {
  root: true,
  extends: ['@impact-erp/eslint-config'],
  parserOptions: {
    project: ['./tsconfig.json', './packages/*/tsconfig.json'],
  },
  ignorePatterns: [
    'node_modules/',
    'dist/',
    'build/',
    'docs/',
    '*.config.*',
    '*.d.ts',
    'coverage/',
    'playwright-report/',
    'migrations/',
  ],
};