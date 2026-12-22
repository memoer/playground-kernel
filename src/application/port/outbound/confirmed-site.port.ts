export const CONFIRMED_SITE_PORT = Symbol('CONFIRMED_SITE_PORT');

export interface ConfirmedSite {
  userId: string;
  host: string;
  name: string;
  nameKey: string;
  url: string;
}

export interface ConfirmedSitePort {
  findByUserIdAndNameKey(userId: string, nameKey: string): Promise<ConfirmedSite[]>;
  findByUserIdAndHost(userId: string, host: string): Promise<ConfirmedSite | null>;
  existsByUserIdAndHost(userId: string, host: string): Promise<boolean>;
  insert(site: ConfirmedSite): Promise<void>;
}
