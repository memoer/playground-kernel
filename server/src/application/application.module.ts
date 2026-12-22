import { Global, Module } from '@nestjs/common';
import { KoreaDate, CLOCK } from '@/lib/korea-date.js';
import { AnswerQuestionHandler } from '@/application/handler/answer-question.handler.js';
import { CancelRunHandler } from '@/application/handler/cancel-run.handler.js';
import { CreateConversationHandler } from '@/application/handler/create-conversation.handler.js';
import { DeleteConversationHandler } from '@/application/handler/delete-conversation.handler.js';
import { DeleteMyLoginsHandler } from '@/application/handler/delete-my-logins.handler.js';
import { GetConversationHandler } from '@/application/handler/get-conversation.handler.js';
import { GetEventsHandler } from '@/application/handler/get-events.handler.js';
import { GetImageHandler } from '@/application/handler/get-image.handler.js';
import { GetMeHandler } from '@/application/handler/get-me.handler.js';
import { GetQuestionLinkHandler } from '@/application/handler/get-question-link.handler.js';
import { SendMessageHandler } from '@/application/handler/send-message.handler.js';
import { UpdateMyPermissionHandler } from '@/application/handler/update-my-permission.handler.js';
import { ANSWER_QUESTION } from '@/application/port/inbound/answer-question.port.js';
import { CANCEL_RUN } from '@/application/port/inbound/cancel-run.port.js';
import { CREATE_CONVERSATION } from '@/application/port/inbound/create-conversation.port.js';
import { DELETE_CONVERSATION } from '@/application/port/inbound/delete-conversation.port.js';
import { DELETE_MY_LOGINS } from '@/application/port/inbound/delete-my-logins.port.js';
import { GET_CONVERSATION } from '@/application/port/inbound/get-conversation.port.js';
import { GET_EVENTS } from '@/application/port/inbound/get-events.port.js';
import { GET_IMAGE } from '@/application/port/inbound/get-image.port.js';
import { GET_ME } from '@/application/port/inbound/get-me.port.js';
import { GET_QUESTION_LINK } from '@/application/port/inbound/get-question-link.port.js';
import { SEND_MESSAGE } from '@/application/port/inbound/send-message.port.js';
import { UPDATE_MY_PERMISSION } from '@/application/port/inbound/update-my-permission.port.js';
import { AgentLoop } from '@/application/service/agent/agent-loop.js';
import { AgentTextBook } from '@/application/service/agent/agent-text-book.js';
import { LOGIN_DESK, RUN_EVENTS, SITE_DIRECTORY, USER_QUESTIONS } from '@/application/service/agent/collaborators.js';
import { PermissionPolicy } from '@/application/service/agent/permission-policy.js';
import { QuestionClock } from '@/application/service/agent/question-clock.js';
import { ToolRunners } from '@/application/service/agent/tool-runners.js';
import { EventLog } from '@/application/service/conversation/event-log.js';
import { ImageStore } from '@/application/service/conversation/image-store.js';
import { QuestionDesk } from '@/application/service/conversation/question-desk.js';
import { LoginGuide } from '@/application/service/login/login-guide.js';
import { AppLifecycle } from '@/application/service/run/app-lifecycle.js';
import { RunRegistry } from '@/application/service/run/run-registry.js';
import { RunReporter } from '@/application/service/run/run-reporter.js';
import { SavedSiteDirectory } from '@/application/service/site/site-directory.js';
import { SiteTable } from '@/application/service/site/site-table.js';

const handlers = [
  { provide: ANSWER_QUESTION, useClass: AnswerQuestionHandler },
  { provide: CANCEL_RUN, useClass: CancelRunHandler },
  { provide: CREATE_CONVERSATION, useClass: CreateConversationHandler },
  { provide: DELETE_CONVERSATION, useClass: DeleteConversationHandler },
  { provide: DELETE_MY_LOGINS, useClass: DeleteMyLoginsHandler },
  { provide: GET_CONVERSATION, useClass: GetConversationHandler },
  { provide: GET_EVENTS, useClass: GetEventsHandler },
  { provide: GET_IMAGE, useClass: GetImageHandler },
  { provide: GET_ME, useClass: GetMeHandler },
  { provide: GET_QUESTION_LINK, useClass: GetQuestionLinkHandler },
  { provide: SEND_MESSAGE, useClass: SendMessageHandler },
  { provide: UPDATE_MY_PERMISSION, useClass: UpdateMyPermissionHandler },
];

@Global()
@Module({
  providers: [
    { provide: CLOCK, useValue: () => new Date() },
    KoreaDate,
    ImageStore,
    EventLog,
    { provide: RUN_EVENTS, useExisting: EventLog },
    QuestionDesk,
    { provide: QuestionClock, useFactory: (desk: QuestionDesk) => new QuestionClock(desk), inject: [QuestionDesk] },
    { provide: USER_QUESTIONS, useExisting: QuestionClock },
    SiteTable,
    SavedSiteDirectory,
    { provide: SITE_DIRECTORY, useExisting: SavedSiteDirectory },
    LoginGuide,
    { provide: LOGIN_DESK, useExisting: LoginGuide },
    AgentTextBook,
    PermissionPolicy,
    ToolRunners,
    AgentLoop,
    RunReporter,
    RunRegistry,
    AppLifecycle,
    ...handlers,
  ],
  exports: handlers.map((handler) => handler.provide),
})
export class ApplicationModule {}
