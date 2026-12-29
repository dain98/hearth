import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "test/browser",
  outputDir: "dist/browser-results",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { trace: "retain-on-failure", locale: "en-US" },
  projects: [
    { name: "chromium", use: devices["Desktop Chrome"] },
    { name: "firefox", use: devices["Desktop Firefox"] },
    // The engine behind every browser on an iPhone.
    { name: "webkit", use: devices["Desktop Safari"] },
  ],
});
