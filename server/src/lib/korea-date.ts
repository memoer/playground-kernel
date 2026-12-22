import { Inject, Injectable } from '@nestjs/common';

export type Clock = () => Date;

export const CLOCK = Symbol('CLOCK');

@Injectable()
export class KoreaDate {
  private static readonly TIME_ZONE = 'Asia/Seoul';

  public constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  public today(): string {
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: KoreaDate.TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return day.format(this.clock());
  }

  public describe(): string {
    const weekday = new Intl.DateTimeFormat('ko-KR', {
      timeZone: KoreaDate.TIME_ZONE,
      weekday: 'short',
    });
    return `${this.today()} (${weekday.format(this.clock())})`;
  }
}
