export type RunStatus = 'running' | 'waiting_for_user' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export type RunResult = 'succeeded' | 'failed' | 'unknown';

export type BlockSymptom = 'captcha' | 'access_denied' | 'rate_limited' | 'other';

export type FailureCode =
  | 'kernel_unavailable'
  | 'browser_limit'
  | 'model_unavailable'
  | 'model_rejected'
  | 'model_refused'
  | 'turn_limit'
  | 'time_limit'
  | 'context_limit'
  | 'question_expired'
  | 'server_restarted'
  | 'internal_error';
