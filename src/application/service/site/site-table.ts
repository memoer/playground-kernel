import type { SiteMatch } from '../agent/collaborators.js';
import wellKnownSites from './well-known-sites.json' with { type: 'json' };
import siteOverrides from './site-overrides.json' with { type: 'json' };

export type PasswordLogin = 'yes' | 'no' | 'unknown';

export interface SiteEntry {
  name: string;
  aliases: string[];
  category: string;
  homeUrl: string;
  loginUrl: string | null;
  passwordLogin: PasswordLogin;
  notes: string;
}

export type SiteOverride = { name: string } & Partial<Omit<SiteEntry, 'name'>>;

const OWNER_CATEGORIES: ReadonlySet<string> = new Set(['owner_portal', 'seller_center']);
const OWNER_WORDS = ['매출', '정산', '사장님', '매장', '판매자', '셀러', '입점'];

const normalize = (text: string): string => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');

const isWebUrl = (value: string | undefined): value is string => {
  if (value === undefined) {
    return false;
  }
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

const keysOf = (entry: SiteEntry): Set<string> => new Set([entry.name, ...entry.aliases].map(normalize));

export class SiteTable {
  private readonly entries: SiteEntry[];

  public constructor(base: SiteEntry[], overrides: SiteOverride[]) {
    this.entries = base.map((entry) => ({ ...entry, aliases: [...entry.aliases] }));
    for (const override of overrides) {
      this.merge(override);
    }
  }

  public static load(): SiteTable {
    return new SiteTable(wellKnownSites as SiteEntry[], siteOverrides as SiteOverride[]);
  }

  public find(name: string, requestText: string): SiteMatch[] {
    const key = normalize(name);
    if (key === '') {
      return [];
    }
    const matched = this.entries.filter((entry) => keysOf(entry).has(key));
    const wantsOwner = OWNER_WORDS.some((word) => requestText.includes(word));
    const preferred = matched.filter((entry) => OWNER_CATEGORIES.has(entry.category) === wantsOwner);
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
    const hosts = new Set<string>();
    for (const entry of this.entries) {
      hosts.add(new URL(entry.homeUrl).host);
      if (entry.loginUrl !== null) {
        hosts.add(new URL(entry.loginUrl).host);
      }
    }
    return hosts;
  }

  private merge(override: SiteOverride): void {
    const label = `site entry ${JSON.stringify(override)}`;
    if (typeof override.name !== 'string' || normalize(override.name) === '') {
      throw new Error(`${label} has no name`);
    }
    if (override.loginUrl !== undefined && override.loginUrl !== null && !isWebUrl(override.loginUrl)) {
      throw new Error(`${label} needs an http or https loginUrl`);
    }
    const target = this.resolve(override.name);
    if (target === undefined) {
      this.entries.push(this.created(override, label));
      return;
    }
    const { name: _name, ...fields } = override;
    const homeHostChanged =
      fields.homeUrl !== undefined && new URL(fields.homeUrl).host !== new URL(target.homeUrl).host;
    Object.assign(target, fields);
    if (homeHostChanged && fields.loginUrl === undefined) {
      target.loginUrl = null;
    }
  }

  private created(override: SiteOverride, label: string): SiteEntry {
    if (!isWebUrl(override.homeUrl)) {
      throw new Error(`${label} needs an http or https homeUrl`);
    }
    return {
      aliases: [],
      category: 'other',
      loginUrl: null,
      passwordLogin: 'unknown',
      notes: '',
      ...override,
      homeUrl: override.homeUrl,
    };
  }

  private resolve(name: string): SiteEntry | undefined {
    const key = normalize(name);
    const byName = this.entries.filter((entry) => normalize(entry.name) === key);
    const found = byName.length > 0 ? byName : this.entries.filter((entry) => keysOf(entry).has(key));
    const [only, ...rest] = found;
    if (rest.length > 0) {
      throw new Error(`site override "${name}" matches more than one site`);
    }
    return only;
  }
}
