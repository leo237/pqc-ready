import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  use: {
    // Serve the repo root and open the site under /site/ so the tests run under a subpath,
    // the same as GitHub Pages serves it under /pqc-ready/.
    baseURL: `http://127.0.0.1:${PORT}/site/`,
    // Locally use the installed Chrome; CI installs Playwright's Chromium.
    ...devices["Desktop Chrome"],
    channel: process.env.CI ? undefined : "chrome",
  },
  webServer: {
    command: `python3 -m http.server ${PORT} --bind 127.0.0.1 -d .`,
    url: `http://127.0.0.1:${PORT}/site/`,
    reuseExistingServer: !process.env.CI,
    stdout: "ignore",
    stderr: "ignore",
  },
});
