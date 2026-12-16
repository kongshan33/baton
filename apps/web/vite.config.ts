import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
// jsdom's VM global has a non-configurable location. Keep suites that replace
// it in isolated threads, and give all other files their own VM context.
const navigationTests = [
  'AllTasksView',
  'App',
  'DraftView',
  'OnboardingWizard',
  'P0DraftReport',
  'PolicyBanner',
  'Shell',
  'Submit',
].map((name) => `src/${name}.test.tsx`);

// The service serves the build from apps/web/dist under its own CSP: no inline scripts, no inline styles,
// no `data:` URLs. Assets are therefore never inlined and every script and stylesheet is a file.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    sourcemap: false,
  },
  test: {
    maxWorkers: 4,
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    projects: [
      { extends: true, test: { name: 'navigation', pool: 'threads', include: navigationTests } },
      {
        extends: true,
        test: {
          name: 'components',
          pool: 'vmThreads',
          include: ['src/**/*.test.{ts,tsx}'],
          exclude: navigationTests,
        },
      },
    ],
    css: { modules: { classNameStrategy: 'non-scoped' } },
  },
});
