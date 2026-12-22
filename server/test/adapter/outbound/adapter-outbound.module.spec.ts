import { Test, type TestingModule } from '@nestjs/testing';
import { BROWSER_DRIVER } from '@/adapter/outbound/browser/browser-driver.js';
import { KernelBrowsers } from '@/adapter/outbound/kernel/kernel-browsers.js';
import { KernelVaults } from '@/adapter/outbound/kernel/kernel-vaults.js';
import { AppModule } from '@/app.module.js';
import { LOGIN_VAULT } from '@/application/port/outbound/login-vault.port.js';
import { SETTINGS, SettingsModule } from '@/settings.js';

describe('AdapterOutboundModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    const settings = SettingsModule.read({
      APP_ENV: 'staging',
      DATABASE_URL: 'postgres://unused',
      KERNEL_API_KEY: 'key-1',
      KERNEL_PROJECT_ID: 'project-1',
    });
    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SETTINGS)
      .useValue(settings)
      .compile();
  });

  it('[when]:the app is compiled, [then]:BROWSER_DRIVER is a KernelBrowsers', () => {
    expect(moduleRef.get(BROWSER_DRIVER)).toBeInstanceOf(KernelBrowsers);
  });

  it('[when]:the app is compiled, [then]:LOGIN_VAULT is the KernelVaults object', () => {
    expect(moduleRef.get(LOGIN_VAULT)).toBe(moduleRef.get(KernelVaults));
  });
});
