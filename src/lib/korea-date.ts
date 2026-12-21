import { Inject, Injectable } from '@nestjs/common';

export type Clock = () => Date;

export const CLOCK = Symbol('CLOCK');

@Injectable()
export class KoreaDate {
  private static readonly TIME_ZONE = 'Asia/Seoul';

  private static readonly DAY = new Intl.DateTimeFormat('en-CA', {
    timeZone: KoreaDate.TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  private static readonly WEEKDAY = new Intl.DateTimeFormat('ko-KR', {
    timeZone: KoreaDate.TIME_ZONE,
    weekday: 'short',
  });

  public constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  public today(): string {
    return KoreaDate.DAY.format(this.clock());
  }

  public describe(): string {
    return `${this.today()} (${KoreaDate.WEEKDAY.format(this.clock())})`;
  }
}
