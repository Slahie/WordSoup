import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:4187',
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.WORDSOUP_BROWSER || undefined },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [{
    command: 'npx --no-install vite build --outDir .qa/browser && npx --no-install vite preview --outDir .qa/browser --host 127.0.0.1 --port 4187 --strictPort --bypass-lock',
    env: {
      VITE_SUPABASE_URL: 'https://auth.wordsoup.test',
      VITE_SUPABASE_PUBLIC_KEY: 'browser-qa-publishable-key',
      VITE_TURNSTILE_SITE_KEY: '',
      VITE_ADS_PROVIDER: '',
    },
    url: 'http://127.0.0.1:4187',
    timeout: 60_000,
  }, {
    command: 'npx --no-install vite build --mode studio --outDir .qa/studio && npx --no-install vite preview --mode studio --outDir .qa/studio --host 127.0.0.1 --port 4188 --strictPort --bypass-lock',
    env: { SOUP_STUDIO_KEY: 'studio-browser-test-fixture' },
    url: 'http://127.0.0.1:4188',
    timeout: 60_000,
  }],
});
