import { Global, Module } from '@nestjs/common';
import { ACTIVE_BROWSERS, BROWSER_DRIVER } from '@/adapter/outbound/browser/browser-driver.js';
import { BrowserRegistry } from '@/adapter/outbound/browser/browser-registry.js';
import { LoginFormFiller } from '@/adapter/outbound/browser/login-form.js';
import { ClaudeSessions } from '@/adapter/outbound/claude/claude-sessions.js';
import { KERNEL_CLIENT, KernelClientFactory } from '@/adapter/outbound/kernel/kernel-client.js';
import { KernelBrowsers } from '@/adapter/outbound/kernel/kernel-browsers.js';
import { KernelProfiles } from '@/adapter/outbound/kernel/kernel-profiles.js';
import { KernelReports } from '@/adapter/outbound/kernel/kernel-reports.js';
import { KernelVaults } from '@/adapter/outbound/kernel/kernel-vaults.js';
import { DatabaseModule } from '@/adapter/outbound/kysely/database.module.js';
import { SchemaCheck } from '@/adapter/outbound/kysely/schema-check.js';
import { AgentTextAdapter } from '@/adapter/outbound/repository/agent-text.adapter.js';
import { ConfirmedSiteAdapter } from '@/adapter/outbound/repository/confirmed-site.adapter.js';
import { ConversationEventAdapter } from '@/adapter/outbound/repository/conversation-event.adapter.js';
import { ConversationAdapter } from '@/adapter/outbound/repository/conversation.adapter.js';
import { QuestionAdapter } from '@/adapter/outbound/repository/question.adapter.js';
import { RunAdapter } from '@/adapter/outbound/repository/run.adapter.js';
import { SavedLoginAdapter } from '@/adapter/outbound/repository/saved-login.adapter.js';
import { UserAdapter } from '@/adapter/outbound/repository/user.adapter.js';
import { WellKnownSiteAdapter } from '@/adapter/outbound/repository/well-known-site.adapter.js';
import { AGENT_TEXT_PORT } from '@/application/port/outbound/agent-text.port.js';
import { BROWSER_PAGES } from '@/application/port/outbound/browser-page.port.js';
import { CONFIRMED_SITE_PORT } from '@/application/port/outbound/confirmed-site.port.js';
import { CONVERSATION_EVENT_PORT } from '@/application/port/outbound/conversation-event.port.js';
import { CONVERSATION_PORT } from '@/application/port/outbound/conversation.port.js';
import { LOGIN_FORM } from '@/application/port/outbound/login-form.port.js';
import { LOGIN_VAULT } from '@/application/port/outbound/login-vault.port.js';
import { MODEL_SESSIONS } from '@/application/port/outbound/model-session.port.js';
import { QUESTION_PORT } from '@/application/port/outbound/question.port.js';
import { RUN_PORT } from '@/application/port/outbound/run.port.js';
import { SAVED_LOGIN_PORT } from '@/application/port/outbound/saved-login.port.js';
import { TASK_REPORTS } from '@/application/port/outbound/task-report.port.js';
import { USER_PORT } from '@/application/port/outbound/user.port.js';
import { WELL_KNOWN_SITE_PORT } from '@/application/port/outbound/well-known-site.port.js';
import { SETTINGS, type Settings } from '@/settings.js';

@Global()
@Module({
  imports: [DatabaseModule.forRoot({ inject: [SETTINGS], useFactory: (settings: Settings) => settings.databaseUrl })],
  providers: [
    SchemaCheck,
    {
      provide: KERNEL_CLIENT,
      useFactory: (settings: Settings) => KernelClientFactory.create(settings),
      inject: [SETTINGS],
    },
    { provide: MODEL_SESSIONS, useFactory: (settings: Settings) => new ClaudeSessions(settings), inject: [SETTINGS] },
    KernelProfiles,
    KernelVaults,
    { provide: BROWSER_DRIVER, useClass: KernelBrowsers },
    { provide: LOGIN_VAULT, useExisting: KernelVaults },
    { provide: TASK_REPORTS, useClass: KernelReports },
    BrowserRegistry,
    { provide: BROWSER_PAGES, useExisting: BrowserRegistry },
    { provide: ACTIVE_BROWSERS, useExisting: BrowserRegistry },
    { provide: LOGIN_FORM, useClass: LoginFormFiller },
    { provide: AGENT_TEXT_PORT, useClass: AgentTextAdapter },
    { provide: CONFIRMED_SITE_PORT, useClass: ConfirmedSiteAdapter },
    { provide: CONVERSATION_EVENT_PORT, useClass: ConversationEventAdapter },
    { provide: CONVERSATION_PORT, useClass: ConversationAdapter },
    { provide: QUESTION_PORT, useClass: QuestionAdapter },
    { provide: RUN_PORT, useClass: RunAdapter },
    { provide: SAVED_LOGIN_PORT, useClass: SavedLoginAdapter },
    { provide: USER_PORT, useClass: UserAdapter },
    { provide: WELL_KNOWN_SITE_PORT, useClass: WellKnownSiteAdapter },
  ],
  exports: [
    AGENT_TEXT_PORT,
    BROWSER_PAGES,
    CONFIRMED_SITE_PORT,
    CONVERSATION_EVENT_PORT,
    CONVERSATION_PORT,
    LOGIN_FORM,
    LOGIN_VAULT,
    MODEL_SESSIONS,
    QUESTION_PORT,
    RUN_PORT,
    SAVED_LOGIN_PORT,
    TASK_REPORTS,
    USER_PORT,
    WELL_KNOWN_SITE_PORT,
  ],
})
export class AdapterOutboundModule {}
