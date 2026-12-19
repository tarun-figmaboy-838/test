import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// End-to-end runs against the production build (npm run build), served by vite preview on 127.0.0.1:4173.
// 3D runs get generous timeouts in case WebGL falls back to software rendering.

/** Use the newest locally installed Chromium headless shell when this Playwright's own build is missing. */
function localChromium(): string | undefined {
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!existsSync(cache)) return undefined;
  const shells = readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse();
  for (const d of shells) {
    const exe = join(cache, d, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell');
    if (existsSync(exe)) return exe;
  }
  return undefined;
}

/** Newest installed build of a browser, for when this Playwright's own build has not been downloaded. */
function localBuild(prefix: string, rel: string): string | undefined {
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!existsSync(cache)) return undefined;
  for (const d of readdirSync(cache).filter((x) => x.startsWith(prefix)).sort().reverse()) {
    const exe = join(cache, d, rel);
    if (existsSync(exe)) return exe;
  }
  return undefined;
}

const chromiumExe = process.env.PW_CHROMIUM ?? localChromium();
const firefoxExe = process.env.PW_FIREFOX ?? localBuild('firefox-', 'firefox/Nightly.app/Contents/MacOS/firefox');
const webkitExe = process.env.PW_WEBKIT ?? localBuild('webkit-', 'pw_run.sh');
// macOS: render on the real GPU through ANGLE Metal. Elsewhere: software WebGL, slower but available everywhere.
const gl = process.platform === 'darwin' && !process.env.PW_SOFTWARE_GL
  ? ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu']
  : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 240_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['json', { outputFile: 'docs/qa/e2e-results.json' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1366, height: 768 },
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npx vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: true,
    timeout: 60_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 }, launchOptions: { executablePath: chromiumExe, args: gl } } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1366, height: 768 }, launchOptions: { executablePath: firefoxExe } }, grep: /@cross/ },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1366, height: 768 }, launchOptions: { executablePath: webkitExe } }, grep: /@cross/ },
  ],
});
