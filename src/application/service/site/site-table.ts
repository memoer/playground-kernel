import { Injectable } from '@nestjs/common';
import type { WellKnownSite } from '@/application/port/outbound/well-known-site.port.js';
import type { SiteMatch } from '@/application/service/agent/collaborators.js';

@Injectable()
export class SiteTable {
  public nameKey(name: string): string {
    return name.normalize('NFC').toLowerCase().replace(/\s+/g, '');
  }

  public find(
    entries: readonly WellKnownSite[],
    name: string,
    requestText: string,
    ownerWords: readonly string[],
  ): SiteMatch[] {
    const key = this.nameKey(name);
    if (key === '') {
      return [];
    }
    const keysOf = (entry: WellKnownSite): Set<string> =>
      new Set([entry.name, ...entry.aliases].map((text) => this.nameKey(text)));
    const matched = entries.filter((entry) => keysOf(entry).has(key));
    const wantsOwner = ownerWords.some((word) => requestText.includes(word));
    const ownerCategories: ReadonlySet<string> = new Set(['owner_portal', 'seller_center']);
    const preferred = matched.filter((entry) => ownerCategories.has(entry.category) === wantsOwner);
    return (preferred.length > 0 ? preferred : matched).map((entry) => ({
      name: entry.name,
      url: entry.homeUrl,
      loginUrl: entry.loginUrl,
      category: entry.category,
      notes: entry.notes,
      confirmed: false,
    }));
  }

  public hosts(entries: readonly WellKnownSite[]): ReadonlySet<string> {
    const hostOf = (url: string): string | null => {
      try {
        return new URL(url).host;
      } catch {
        return null;
      }
    };
    const hosts = new Set<string>();
    for (const entry of entries) {
      for (const url of [entry.homeUrl, entry.loginUrl]) {
        const host = url === null ? null : hostOf(url);
        if (host !== null) {
          hosts.add(host);
        }
      }
    }
    return hosts;
  }
}
