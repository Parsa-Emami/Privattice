import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./tests/browser',testMatch:'independent-onboarding.guide.ts',timeout:180000,workers:1,retries:0,expect:{timeout:10000},use:{browserName:'chromium',headless:true,actionTimeout:10000,navigationTimeout:15000,trace:'off',screenshot:'off',video:'off'},reporter:'line'});
