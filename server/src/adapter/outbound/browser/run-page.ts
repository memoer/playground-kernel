import type { PageOperator } from '@/adapter/outbound/browser/page-operator.js';
import type { PageReader } from '@/adapter/outbound/browser/page-reader.js';
import type { WatchedSession } from '@/adapter/outbound/browser/watched-session.js';
import type {
  ActionResult,
  BrowserPage,
  ElementFacts,
  PageDialog,
  PageView,
  ScreenPoint,
} from '@/application/port/outbound/browser-page.port.js';

export interface Entry {
  readonly userId: string;
  readonly conversationId: string;
  readonly session: WatchedSession;
  readonly reader: PageReader;
  readonly operator: PageOperator;
  deleted: boolean;
}

export type Act = <T>(call: (entry: Entry) => Promise<T>) => Promise<T>;

export class RunPage implements BrowserPage {
  public constructor(
    private readonly act: Act,
    private readonly afterOpen: (entry: Entry, url: string) => Promise<void>,
  ) {}

  public open(url: string): Promise<PageView> {
    return this.act(async (entry) => {
      const view = await entry.operator.open(url);
      await this.afterOpen(entry, url);
      return view;
    });
  }

  public currentUrl(): Promise<string> {
    return this.act((entry) => entry.operator.currentUrl());
  }

  public read(part: number): Promise<PageView> {
    return this.act((entry) => entry.reader.read(part));
  }

  public look(): Promise<string> {
    return this.act((entry) => entry.reader.look());
  }

  public inspect(ref: string): Promise<ElementFacts | null> {
    return this.act((entry) => entry.operator.inspect(ref));
  }

  public inspectAt(x: number, y: number): Promise<ElementFacts | null> {
    return this.act((entry) => entry.operator.inspectAt(x, y));
  }

  public click(ref: string, acceptDialog?: PageDialog | 'any'): Promise<ActionResult> {
    return this.act((entry) => entry.operator.click(ref, acceptDialog));
  }

  public type(
    ref: string,
    text: string,
    pressEnter: boolean,
    acceptDialog?: PageDialog | 'any',
  ): Promise<ActionResult> {
    return this.act((entry) => entry.operator.type(ref, text, pressEnter, acceptDialog));
  }

  public clickAt(x: number, y: number, text: string | null): Promise<ActionResult> {
    return this.act((entry) => entry.operator.clickAt(x, y, text));
  }

  public drag(from: ScreenPoint, to: ScreenPoint): Promise<ActionResult> {
    return this.act((entry) => entry.operator.drag(from, to));
  }

  public scroll(x: number, y: number, steps: number): Promise<string> {
    return this.act((entry) => entry.operator.scroll(x, y, steps));
  }
}
