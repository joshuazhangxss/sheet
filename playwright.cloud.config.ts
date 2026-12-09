import { defineConfig } from '@playwright/test';

const database = '.wrangler/order-test-state';
const config = 'wrangler.test-links.jsonc';
const testLink = 'A'.repeat(43);

export default defineConfig({
  testDir: './tests-cloud',
  workers: 1,
  timeout: 60_000,
  use: { baseURL: 'http://127.0.0.1:5195', viewport: { width: 390, height: 844 }, trace: 'retain-on-failure' },
  webServer: {
    command: `npx --no-install wrangler d1 migrations apply warehouse-cloud-tests --local --persist-to ${database} --config ${config} && npx --no-install wrangler dev --config ${config} --persist-to ${database} --var WAREHOUSE_OPEN_LINK:${testLink} --ip 127.0.0.1 --port 5195`,
    url: 'http://127.0.0.1:5195',
    timeout: 90_000,
    reuseExistingServer: false,
  },
});
