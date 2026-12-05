import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      exclude: [
        'node_modules/',
        'dist/',
        'dist-lib/',
        'src/**/*.d.ts',
        'src/**/*.test.ts',
        'src/app/**',
        'src/samples/**',
        'src/index.ts',
        'src/engine/adapters/**',
        'src/engine/loaders/**',
      ],
      thresholds: {
        statements: 60,
        branches: 55,
        functions: 55,
        lines: 60,
      },
    },
    testTimeout: 10000,
    hookTimeout: 10000,
  },
});
