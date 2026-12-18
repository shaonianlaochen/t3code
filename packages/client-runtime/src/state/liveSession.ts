import type { RpcSession } from "../rpc/session.ts";

// Compare projections without retaining a socket, its credentials, or a session ID on disk.
const sessions = new WeakMap<RpcSession, symbol>();

export function liveSessionKey(session: RpcSession) {
  const key = sessions.get(session) ?? Symbol();
  sessions.set(session, key);
  return key;
}
