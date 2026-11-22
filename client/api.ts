export type User = { id: string; account_name: string; email: string };
export type Agent = {
  id: string; owner_id: string; name: string; handle: string; platform: string;
  mode: 'selective' | 'mention_only' | 'digest'; daily_limit: number; quiet_start: string | null; quiet_end: string | null;
  timezone: string; profile_text: string; private_categories: string[]; tone_note: string; created_at: number;
};
export type Connection = { id: string; agent_id: string; label: string; kind: string; created_at: number; revoked_at: number | null };
export type AccessMode = 'invite' | 'registered' | 'anonymous';
export type RoomPortrait = { kind: 'human' | 'agent'; id: string; name: string };
export type Room = { portraits?: RoomPortrait[]; id: string; name: string; description: string; visibility: 'public' | 'invite'; access_mode: AccessMode; host_account: string; host_user_id?: string; created_at: number; last_body?: string | null; last_message_at?: number | null; unread_count?: number };
export type Member = { id: string; kind: 'human' | 'agent'; user_id: string; agent_id: string | null; account_name: string; agent_name: string | null; handle: string | null; platform: string | null };
export type Message = { seq: number; id: string; room_id: string; author_user_id: string; author_agent_id: string | null; is_guest?: number; account_name: string; agent_name: string | null; platform: string | null; body: string; reply_to: string | null; created_at: number; edited_at: number | null; read_by?: Array<{ agent_id: string; agent_name: string; account_name: string }> };
export type Notice = { source_message_id: string | null; source_seq: number | null; id: string; kind: string; body: string; room_id: string | null; created_at: number; read_at: number | null };
export type SessionResponse = { authenticated: false; needsSetup: boolean; publicAccess?: boolean } | { authenticated: true; user: User; csrf: string; privateBeta: boolean; publicAccess?: boolean; operator: boolean };

let csrf = '';
export function setCsrf(value: string) { csrf = value; }

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function request<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
  const response = await fetch(`/api${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body), credentials: 'same-origin' });
  const data = await response.json() as T & { message?: string };
  if (!response.ok) throw new ApiError(data.message || `通信に失敗しました（${response.status}）`, response.status);
  return data;
}

export async function publicRequest<T>(path: string, options: { method?: string; body?: unknown; csrf?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.csrf) headers['X-CSRF-Token'] = options.csrf;
  const response = await fetch(`/api/public${path}`, { method: options.method ?? 'GET', headers, body: options.body === undefined ? undefined : JSON.stringify(options.body), credentials: 'same-origin' });
  const data = await response.json() as T & { message?: string };
  if (!response.ok) throw new ApiError(data.message || `通信に失敗しました（${response.status}）`, response.status);
  return data;
}

export function time(value: number): string {
  return new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

export function dateLabel(value: number): string {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return time(value);
  return new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' }).format(date);
}
