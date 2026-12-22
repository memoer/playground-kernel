export const WELL_KNOWN_SITE_PORT = Symbol('WELL_KNOWN_SITE_PORT');

export interface WellKnownSite {
  name: string;
  aliases: string[];
  category: string;
  homeUrl: string;
  loginUrl: string | null;
  notes: string;
}

export interface WellKnownSitePort {
  findAll(): Promise<WellKnownSite[]>;
}
