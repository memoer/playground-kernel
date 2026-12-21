import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

export interface UsersTable {
  id: Generated<string>;
  display_name: string;
  access_key_hash: string;
  permission_level: Generated<'ask_every_time' | 'ask_before_changes' | 'allow_all'>;
  revoked_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface ConversationsTable {
  id: Generated<string>;
  user_id: string;
  last_event_seq: Generated<number>;
  ended_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface RunsTable {
  id: Generated<string>;
  conversation_id: string;
  user_id: string;
  client_message_id: string;
  user_text: string;
  answer: string | null;
  status: 'running' | 'waiting_for_user' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  result: 'succeeded' | 'failed' | 'unknown' | null;
  failure_code: string | null;
  site_host: string | null;
  replay_ids: Generated<string[]>;
  kernel_task_id: string | null;
  reported_at: NullableTimestamp;
  ended_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface RunObservationsTable {
  run_id: string;
  n: number;
  symptom: 'captcha' | 'access_denied' | 'rate_limited' | 'other';
  host: string;
  occurred_at: Date | string;
  created_at: Timestamp;
}

export interface ConversationEventsTable {
  conversation_id: string;
  seq: number;
  type: string;
  payload: unknown;
  created_at: Timestamp;
}

export interface QuestionsTable {
  id: Generated<string>;
  run_id: string;
  kind: string;
  payload: unknown;
  answer: unknown;
  status: Generated<'pending' | 'answered' | 'expired' | 'cancelled'>;
  expires_at: Date | string;
  closed_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface ConfirmedSitesTable {
  user_id: string;
  host: string;
  name: string;
  name_key: string;
  url: string;
  created_at: Timestamp;
}

export interface WellKnownSitesTable {
  id: Generated<string>;
  name: string;
  aliases: Generated<string[]>;
  category: string;
  home_url: string;
  login_url: string | null;
  notes: Generated<string>;
  created_at: Timestamp;
}

export interface SavedLoginsTable {
  id: Generated<string>;
  user_id: string;
  login_host: string;
  item_key: string;
  item_id: string | null;
  run_id: string | null;
  status: 'collecting' | 'trial' | 'kept' | 'needs_update' | 'deleting';
  created_at: Timestamp;
}

export interface AgentTextsTable {
  key: string;
  version: number;
  content: string;
  created_at: Timestamp;
}

export interface AgentWordsTable {
  kind: 'change' | 'read' | 'read_ending' | 'owner';
  word: string;
  created_at: Timestamp;
}

export interface Database {
  users: UsersTable;
  conversations: ConversationsTable;
  runs: RunsTable;
  run_observations: RunObservationsTable;
  conversation_events: ConversationEventsTable;
  questions: QuestionsTable;
  confirmed_sites: ConfirmedSitesTable;
  well_known_sites: WellKnownSitesTable;
  saved_logins: SavedLoginsTable;
  agent_texts: AgentTextsTable;
  agent_words: AgentWordsTable;
}
