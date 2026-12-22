import { Inject, Injectable } from '@nestjs/common';
import { BROWSER_PAGES, type BrowserPages } from '@/application/port/outbound/browser-page.port.js';
import type { RunContext } from '@/application/service/run/run-context.js';
import {
  LOGIN_DESK,
  RUN_EVENTS,
  SITE_DIRECTORY,
  USER_QUESTIONS,
  type LoginDesk,
  type RunEvents,
  type SiteDirectory,
  type UserQuestions,
} from './collaborators.js';
import { PermissionPolicy } from './permission-policy.js';
import { ToolRunner } from './tool-runner.js';

@Injectable()
export class ToolRunners {
  public constructor(
    @Inject(BROWSER_PAGES) private readonly pages: BrowserPages,
    private readonly policy: PermissionPolicy,
    @Inject(USER_QUESTIONS) private readonly questions: UserQuestions,
    @Inject(RUN_EVENTS) private readonly events: RunEvents,
    @Inject(SITE_DIRECTORY) private readonly sites: SiteDirectory,
    @Inject(LOGIN_DESK) private readonly login: LoginDesk,
  ) {}

  public forRun(run: RunContext): ToolRunner {
    return new ToolRunner(
      run,
      this.pages.forRun(run),
      this.policy,
      this.questions,
      this.events,
      this.sites,
      this.login,
    );
  }
}
