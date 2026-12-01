import { checksum, endpoint } from "./service.ts";

export type StoredSession = { server: string; account: string; confirmedHttp?: boolean };
export type Session = StoredSession & { token: string };
export type LegacySession = StoredSession & { token?: string };
type Credentials = { getSecret(id: string): string | null; setSecret(id: string, secret: string): void };

async function credentialId(session: StoredSession): Promise<string> {
  const identity = new TextEncoder().encode(JSON.stringify([session.server, session.account]));
  return "enterprise-library-sync-" + (await checksum(identity.buffer)).slice(0, 36);
}

export async function restoreSession(record: LegacySession | null | undefined, credentials: Credentials): Promise<Session | null> {
  if (!record || typeof record.server !== "string" || !record.account || typeof record.account !== "string") return null;
  let url: URL;
  try { url = endpoint(record.server); }
  catch { return null; }
  if (url.protocol === "http:" && record.confirmedHttp !== true) return null;
  const token = typeof record.token === "string" && record.token
    ? record.token : credentials.getSecret(await credentialId(record));
  if (!token) return null;
  return { server: record.server, account: record.account, confirmedHttp: record.confirmedHttp === true, token };
}

export async function saveSessionSettings<T extends { session: Session | null }>(
  next: T, previous: Session | null, credentials: Credentials,
  write: (settings: Omit<T, "session"> & { session: StoredSession | null }) => Promise<void>,
): Promise<void> {
  const { session, ...settings } = next;
  const stored = session && { server: session.server, account: session.account, confirmedHttp: session.confirmedHttp === true };
  if (session === previous) {
    await write({ ...settings, session: stored });
    return;
  }
  const key = session && await credentialId(session);
  const previousKey = previous && await credentialId(previous);
  const savedToken = key && credentials.getSecret(key);
  if (key && session && savedToken !== session.token) credentials.setSecret(key, session.token);
  try {
    await write({ ...settings, session: stored });
  } catch (error) {
    if (key) credentials.setSecret(key, savedToken ?? "");
    throw error;
  }
  if (previousKey && previousKey !== key) credentials.setSecret(previousKey, "");
}
