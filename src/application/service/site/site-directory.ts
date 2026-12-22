import { Inject, Injectable } from '@nestjs/common';
import { CONFIRMED_SITE_PORT, type ConfirmedSitePort } from '@/application/port/outbound/confirmed-site.port.js';
import { WELL_KNOWN_SITE_PORT, type WellKnownSitePort } from '@/application/port/outbound/well-known-site.port.js';
import { LoginHost } from '@/domain/vo/login-host.js';
import type { SiteDirectory, SiteMatch } from '@/application/service/agent/collaborators.js';
import { SiteTable } from './site-table.js';

@Injectable()
export class SavedSiteDirectory implements SiteDirectory {
  public constructor(
    @Inject(CONFIRMED_SITE_PORT) private readonly confirmedSites: ConfirmedSitePort,
    @Inject(WELL_KNOWN_SITE_PORT) private readonly wellKnownSites: WellKnownSitePort,
    private readonly table: SiteTable,
  ) {}

  public async find(
    userId: string,
    name: string,
    requestText: string,
    ownerWords: readonly string[],
  ): Promise<SiteMatch[]> {
    const confirmed = await this.confirmedSites.findByUserIdAndNameKey(userId, this.table.nameKey(name));
    const entries = await this.wellKnownSites.findAll();
    return [
      ...confirmed.map((site) => ({
        name: site.name,
        url: site.url,
        loginUrl: null,
        category: 'other',
        notes: '',
        confirmed: true,
      })),
      ...this.table.find(entries, name, requestText, ownerWords),
    ];
  }

  public async isApproved(userId: string, host: string): Promise<boolean> {
    const approvalHost = (text: string): string | null => {
      const hostWithOddPart = /[\s/?#@:\\]/u;
      return hostWithOddPart.test(text) ? null : LoginHost.fromUrl(`https://${text}/`);
    };
    const approved = approvalHost(host);
    if (approved === null) {
      return false;
    }
    const entries = await this.wellKnownSites.findAll();
    const tableHosts = [...this.table.hosts(entries)].map(approvalHost);
    if (tableHosts.includes(approved)) {
      return true;
    }
    return this.confirmedSites.existsByUserIdAndHost(userId, approved);
  }

  public async findNameByHost(userId: string, host: string): Promise<string | null> {
    const hostOf = (url: string | null): string | null => (url === null ? null : LoginHost.fromUrl(url));
    const confirmed = await this.confirmedSites.findByUserIdAndHost(userId, host);
    if (confirmed) {
      return confirmed.name;
    }
    const table = await this.wellKnownSites.findAll();
    const names = table
      .filter((site) => hostOf(site.loginUrl) === host || hostOf(site.homeUrl) === host)
      .map((site) => site.name)
      .sort((a, b) => a.length - b.length || a.localeCompare(b));
    return names[0] ?? null;
  }

  public async remember(userId: string, site: { name: string; url: string }): Promise<void> {
    const host = LoginHost.fromUrl(site.url.replace(/^http:/iu, 'https:'));
    if (host === null || !/^https?:/iu.test(site.url)) {
      throw new Error(`the site ${site.name} has no address that can be remembered: ${site.url}`);
    }
    await this.confirmedSites.insert({
      userId,
      host,
      name: site.name,
      nameKey: this.table.nameKey(site.name),
      url: site.url,
    });
  }
}
