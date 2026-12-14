import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./tests/browser',testMatch:'independent-onboarding.guide.ts',timeout:180000,workers:1,retries:0,use:{browserName:'chromium',headless:true,trace:'off',screenshot:'off',video:'off'},reporter:'line'});
