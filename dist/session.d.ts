import type { OpencodeClient, SessionRecord } from "./types.js";
export declare function fetchSessionRecord(client: OpencodeClient, sessionID: string): Promise<SessionRecord | null>;
