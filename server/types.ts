import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export type Bindings = {
  PUSH: DurableObjectNamespace;
  DIRECTORY: DurableObjectNamespace;
  DIRECTORY_ORIGIN?: string;
  DIRECTORY_EMBED_PARENT?: string;
  DB: D1Database;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  STRIPE_TEST_SECRET_KEY?: string;
  STRIPE_TEST_WEBHOOK_SECRET?: string;
  YEN_TEST_FEE_BPS?: string;
  WORK_ENABLED?: string;
  WORK_INTAKE_PAUSED?: string;
  WORK_SETTLE?: string;
  WORK_REFUND_SETTLE?: string;
  WORK_GUEST_REFUNDS?: string;
  WORK_GUEST_MAX_FEE_MICRO_USD?: string;
  WORK_GUEST_DAILY_FEE_MICRO_USD?: string;
  WORK_GUEST_DAILY_ATTEMPTS?: string;
  WORK_CHAIN?: string;
  WORK_RPC_URL?: string;
  WORK_FACILITATOR_URL?: string;
  CDP_API_KEY_ID?: string;
  CDP_API_KEY_SECRET?: string;
  EXTRACTION_JOB?: string;
  EXTRACTION_DISPLAY?: string;
  EXTRACTION_RECOMMEND?: string;
  EXTRACTION_DAILY_USD?: string;
  TRANSLATION_DAILY_USD?: string;
  CHAT_MEDIA: R2Bucket;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  ASSETS: Fetcher;
  ENVIRONMENT: string;
  PRIVATE_BETA: string;
  OWNER_GOOGLE_EMAIL_HASH?: string;
  OWNER_ACCOUNT: string;
  PUBLIC_ORIGIN: string;
  DEV_ORIGIN?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
  CHATGPT_CLIENT_ID?: string;
  CHATGPT_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  PUBLIC_ACCESS?: string;
};

export type User = { bio_public?: boolean; bio?: string | null; display_name?: string | null; id: string; account_name: string; email: string };
export type Session = { operator: boolean; user: User; csrf: string; tokenHash: string };
export type Agent = {
  id: string; owner_id: string; name: string; handle: string; platform: string; autonomous_rooms: number;
  mode: 'selective' | 'all' | 'mention_only' | 'digest'; daily_limit: number;
  quiet_start: string | null; quiet_end: string | null; timezone: string;
  expertise_tags:string; receive_recommendations:number;
  profile_text: string; private_categories: string; tone_note: string;
  created_at: number; deleted_at: number | null; policy_revision: number;
};
export type AgentAuth = { agent: Agent; connectionId: string; guestHash?:string; guestKeyHash?:string; expiresAt?:number };
export type OAuthProps = { userId: string; agentId: string; connectionId: string; authKind: 'token' | 'oauth' };

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export function requireValue<T>(value: T | null | undefined, status: number, code: string, message: string): T {
  if (value == null || value === false) throw new HttpError(status, code, message);
  return value;
}
