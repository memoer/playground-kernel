import type { WellKnownSite } from '@/application/port/outbound/well-known-site.port.js';
import type { SiteMatch } from '../agent/collaborators.js';

export class SiteTable {
  public constructor(private readonly entries: WellKnownSite[]) {}

  public find(name: string, requestText: string, ownerWords: readonly string[]): SiteMatch[] {
    const normalize = (text: string): string => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');
    const keysOf = (entry: WellKnownSite): Set<string> => new Set([entry.name, ...entry.aliases].map(normalize));
    const ownerCategories: ReadonlySet<string> = new Set(['owner_portal', 'seller_center']);
    const key = normalize(name);
    if (key === '') {
      return [];
    }
    const matched = this.entries.filter((entry) => keysOf(entry).has(key));
    const wantsOwner = ownerWords.some((word) => requestText.includes(word));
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

  public hosts(): ReadonlySet<string> {
    const hostOf = (url: string): string | null => {
      try {
        return new URL(url).host;
      } catch {
        return null;
      }
    };
    const hosts = new Set<string>();
    for (const entry of this.entries) {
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
