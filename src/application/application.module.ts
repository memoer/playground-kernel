import { Global, Module } from '@nestjs/common';
import { KoreaDate, CLOCK } from '@/lib/korea-date.js';
import { AnswerQuestionHandler } from './handler/answer-question.handler.js';
import { CancelRunHandler } from './handler/cancel-run.handler.js';
import { CreateConversationHandler } from './handler/create-conversation.handler.js';
import { DeleteConversationHandler } from './handler/delete-conversation.handler.js';
import { DeleteMyLoginsHandler } from './handler/delete-my-logins.handler.js';
import { GetConversationHandler } from './handler/get-conversation.handler.js';
import { GetEventsHandler } from './handler/get-events.handler.js';
import { GetImageHandler } from './handler/get-image.handler.js';
import { GetMeHandler } from './handler/get-me.handler.js';
import { GetQuestionLinkHandler } from './handler/get-question-link.handler.js';
import { SendMessageHandler } from './handler/send-message.handler.js';
import { UpdateMyPermissionHandler } from './handler/update-my-permission.handler.js';
import { ANSWER_QUESTION } from './port/inbound/answer-question.port.js';
import { CANCEL_RUN } from './port/inbound/cancel-run.port.js';
import { CREATE_CONVERSATION } from './port/inbound/create-conversation.port.js';
import { DELETE_CONVERSATION } from './port/inbound/delete-conversation.port.js';
import { DELETE_MY_LOGINS } from './port/inbound/delete-my-logins.port.js';
import { GET_CONVERSATION } from './port/inbound/get-conversation.port.js';
import { GET_EVENTS } from './port/inbound/get-events.port.js';
import { GET_IMAGE } from './port/inbound/get-image.port.js';
import { GET_ME } from './port/inbound/get-me.port.js';
import { GET_QUESTION_LINK } from './port/inbound/get-question-link.port.js';
import { SEND_MESSAGE } from './port/inbound/send-message.port.js';
import { UPDATE_MY_PERMISSION } from './port/inbound/update-my-permission.port.js';
import { AgentLoop, QuestionClock } from './service/agent/agent-loop.js';
import { AgentTextBook } from './service/agent/agent-texts.js';
import { LOGIN_DESK, RUN_EVENTS, SITE_DIRECTORY, USER_QUESTIONS } from './service/agent/collaborators.js';
import { PermissionPolicy } from './service/agent/permission-policy.js';
import { ToolRunners } from './service/agent/tool-runner.js';
import { EventLog } from './service/conversation/event-log.js';
import { ImageStore } from './service/conversation/image-store.js';
import { QuestionDesk } from './service/conversation/question-desk.js';
import { LoginGuide } from './service/login/login-guide.js';
import { AppLifecycle } from './service/run/app-lifecycle.js';
import { RunRegistry } from './service/run/run-registry.js';
import { RunReporter } from './service/run/run-reporter.js';
import { SavedSiteDirectory } from './service/site/site-directory.js';
import { SiteTable } from './service/site/site-table.js';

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
