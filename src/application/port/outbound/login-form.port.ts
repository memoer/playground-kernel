import type { RunContext } from '@/application/service/run/run-context.js';

export const LOGIN_FORM = Symbol('LOGIN_FORM');

export type LoginFormResult =
  'form_gone' | 'form_still_shown' | 'secret_echoed' | 'unknown' | 'password_field_not_found' | 'wrong_host';

export interface LoginFormTarget {
  loginHost: string;
  usernameRef: string | null;
  passwordRef: string;
  submitRef: string | null;
}

export interface LoginForm {
  fillAndSubmit(run: RunContext, target: LoginFormTarget): Promise<LoginFormResult>;
}
