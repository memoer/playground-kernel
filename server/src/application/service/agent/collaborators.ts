import type { TemporaryLink } from '@/application/port/outbound/browser-page.port.js';
import type { BlockSymptom } from '@/domain/enums/run-outcome.js';
import type { RunContext } from '@/application/service/run/run-context.js';

export const USER_QUESTIONS = Symbol('USER_QUESTIONS');
export const RUN_EVENTS = Symbol('RUN_EVENTS');
export const SITE_DIRECTORY = Symbol('SITE_DIRECTORY');
export const LOGIN_DESK = Symbol('LOGIN_DESK');

export type QuestionKind =
  'approve_action' | 'confirm_site' | 'login_method' | 'fill_login' | 'save_login' | 'use_live_view' | 'ask_user';

export interface QuestionOption {
  id: string;
  label: string;
  recommended?: boolean;
}

export interface NewQuestion {
  kind: QuestionKind;
  text: string;
  options: QuestionOption[];
  allowsText?: boolean;
  link?: () => Promise<TemporaryLink>;
  answeredBy?: Promise<string>;
}

export interface UserAnswer {
  optionId: string;
  text?: string;
}

export class QuestionExpiredError extends Error {}

export interface UserQuestions {
  ask(run: RunContext, question: NewQuestion): Promise<UserAnswer>;
}

export interface RunEvents {
  step(run: RunContext, text: string): Promise<void>;
  notice(run: RunContext, text: string): Promise<void>;
  image(run: RunContext, pngBase64: string, caption: string): Promise<void>;
  observe(run: RunContext, host: string, symptom: BlockSymptom): Promise<void>;
}

export interface SiteMatch {
  name: string;
  url: string;
  loginUrl: string | null;
  category: string;
  notes: string;
  confirmed: boolean;
}

export interface SiteDirectory {
  find(userId: string, name: string, requestText: string, ownerWords: readonly string[]): Promise<SiteMatch[]>;
  isApproved(userId: string, host: string): Promise<boolean>;
  findNameByHost(userId: string, host: string): Promise<string | null>;
  remember(userId: string, site: { name: string; url: string }): Promise<void>;
}

export type LoginStatus =
  | 'submitted'
  | 'still_on_login_page'
  | 'done_in_live_view'
  | 'user_forgot_login'
  | 'user_cancelled'
  | 'login_host_not_approved'
  | 'login_page_not_secure'
  | 'password_field_not_found'
  | 'login_tries_used_up'
  | 'unknown';

export interface LoginRequest {
  usernameRef: string | null;
  passwordRef: string | null;
  submitRef: string | null;
  methods: string[];
}

export interface LoginDesk {
  willUseKeptLogin(run: RunContext, request: LoginRequest): Promise<boolean>;
  logIn(run: RunContext, request: LoginRequest): Promise<LoginStatus>;
  confirmLogin(run: RunContext, signedIn: boolean): Promise<void>;
  handOver(run: RunContext, request: string): Promise<'done' | 'cancelled'>;
  endRun(runId: string, signal?: AbortSignal): Promise<void>;
}
