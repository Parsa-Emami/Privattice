import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./tests/browser',testMatch:'clone-to-value.spec.ts',timeout:120000,workers:1,use:{browserName:'chromium',headless:true,launchOptions:process.env.WEB_TEST_CHROMIUM?{executablePath:process.env.WEB_TEST_CHROMIUM,args:['--no-sandbox']}:{}},reporter:'list'});
