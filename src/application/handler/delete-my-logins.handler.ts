import { Inject, Injectable } from '@nestjs/common';
import type {
  DeleteMyLogins,
  DeleteMyLoginsInput,
  DeleteMyLoginsResult,
} from '@/application/port/inbound/delete-my-logins.port.js';
import { BROWSER_PAGES, type BrowserPages } from '@/application/port/outbound/browser-page.port.js';
import { LOGIN_VAULT, type LoginVault } from '@/application/port/outbound/login-vault.port.js';
import { RUN_PORT, type RunPort } from '@/application/port/outbound/run.port.js';
import { SAVED_LOGIN_PORT, type SavedLoginPort } from '@/application/port/outbound/saved-login.port.js';

@Injectable()
export class DeleteMyLoginsHandler implements DeleteMyLogins {
  public constructor(
    @Inject(RUN_PORT) private readonly runs: RunPort,
    @Inject(BROWSER_PAGES) private readonly pages: BrowserPages,
    @Inject(LOGIN_VAULT) private readonly vault: LoginVault,
    @Inject(SAVED_LOGIN_PORT) private readonly logins: SavedLoginPort,
  ) {}

  public async execute(input: DeleteMyLoginsInput): Promise<DeleteMyLoginsResult> {
    if ((await this.runs.findActiveByUserId(input.userId)) !== null) {
      return { status: 'run_in_progress' };
    }
    await this.pages.deleteForUser(input.userId);
    await this.vault.deleteVault(input.userId);
    await this.pages.deleteProfile(input.userId);
    await this.logins.deleteAllByUserId(input.userId);
    return { status: 'deleted' };
  }
}
