import { Inject, Injectable } from '@nestjs/common';
import { CONFIRMED_SITE_PORT, type ConfirmedSitePort } from '@/application/port/outbound/confirmed-site.port.js';
import { loginHost } from '@/domain/vo/login-host.js';
import type { SiteDirectory, SiteMatch } from '../agent/collaborators.js';
import { SiteTable } from './site-table.js';

const HOST_WITH_ODD_PART = /[\s/?#@:\\]/u;

const nameKey = (name: string): string => name.normalize('NFC').toLowerCase().replace(/\s+/g, '');

const approvalHost = (host: string): string | null =>
  HOST_WITH_ODD_PART.test(host) ? null : loginHost(`https://${host}/`);

@Injectable()
export class SavedSiteDirectory implements SiteDirectory {
  private tableHosts: ReadonlySet<string> | undefined;

  public constructor(
    @Inject(CONFIRMED_SITE_PORT) private readonly confirmedSites: ConfirmedSitePort,
    @Inject(SiteTable) private readonly table: SiteTable,
  ) {}

  public async find(userId: string, name: string, requestText: string): Promise<SiteMatch[]> {
    const confirmed = await this.confirmedSites.findByUserIdAndNameKey(userId, nameKey(name));
    return [
      ...confirmed.map((site) => ({
        name: site.name,
        url: site.url,
        loginUrl: null,
        category: 'other',
        notes: '',
        confirmed: true,
      })),
      ...this.table.find(name, requestText),
    ];
  }

  public async isApproved(userId: string, host: string): Promise<boolean> {
    const approved = approvalHost(host);
    if (approved === null) {
      return false;
    }
    if (this.hostsOfTable().has(approved)) {
      return true;
    }
    return this.confirmedSites.existsByUserIdAndHost(userId, approved);
  }

  public async remember(userId: string, site: { name: string; url: string }): Promise<void> {
    const host = loginHost(site.url);
    if (host === null) {
      return;
    }
    await this.confirmedSites.insert({
      userId,
      host,
      name: site.name,
      nameKey: nameKey(site.name),
      url: site.url,
    });
  }

  private hostsOfTable(): ReadonlySet<string> {
    this.tableHosts ??= new Set(
      [...this.table.hosts()].flatMap((host) => {
        const approved = approvalHost(host);
        return approved === null ? [] : [approved];
      }),
    );
    return this.tableHosts;
  }
}
