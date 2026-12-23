import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { getDataDir } from "@/lib/paths";

const minute = 60;
const policies = {
  login: { window: 10 * minute, total: 25, perIdentity: 5 },
  "2fa": { window: 10 * minute, total: 25, perIdentity: 5 },
  sms: { window: 10 * minute, total: 25, perIdentity: 5 },
  send: { window: 60 * minute, total: 20, perIdentity: 5 },
  captcha: { window: minute, total: 20 },
} as const;

type LoginAction = keyof typeof policies;
type Bucket = { key: string; window: number; limit: number };
type Entry = { attempts: number; expires: number };

function bucketsFor(action: LoginAction, identity?: string): Bucket[] {
  const policy = policies[action];
  const limits: Bucket[] = [{ key: action, window: policy.window, limit: policy.total }];
  if (!identity || !("perIdentity" in policy)) return limits;
  const key =
    action + ":" + createHash("sha256").update(identity).digest("hex");
  limits.push({ key, window: policy.window, limit: policy.perIdentity });
  if (action === "send")
    limits.push({ key: key + ":resend", window: minute, limit: 1 });
  return limits;
}

// The counters live in the desktop data directory, so reloads and restarts
// share the same limits. Untrusted forwarded IP headers play no part.
function withCounters<T>(operation: (db: Database.Database) => T): T {
  const directory = getDataDir();
  mkdirSync(directory, { recursive: true });
  const db = new Database(join(directory, "randian-login.sqlite"), {
    timeout: 2000,
  });
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS login_attempts (
      key TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL,
      expires INTEGER NOT NULL
    )`);
    return operation(db);
  } finally {
    db.close();
  }
}

export function takeLoginAttempt(
  action: LoginAction,
  identity?: string,
): number {
  const buckets = bucketsFor(action, identity);
  return withCounters((db) => {
    const prune = db.prepare("DELETE FROM login_attempts WHERE expires <= ?");
    const select = db.prepare(
      "SELECT attempts, expires FROM login_attempts WHERE key = ?",
    );
    const increment = db.prepare(`
      INSERT INTO login_attempts (key, attempts, expires) VALUES (?, 1, ?)
      ON CONFLICT(key) DO UPDATE SET attempts = attempts + 1
    `);
    return db
      .transaction(() => {
        const now = Math.floor(Date.now() / 1000);
        prune.run(now);
        let wait = 0;
        for (const bucket of buckets) {
          const row = select.get(bucket.key) as Entry | undefined;
          if (row && row.attempts >= bucket.limit)
            wait = Math.max(wait, row.expires - now);
        }
        if (wait) return wait;
        for (const bucket of buckets)
          increment.run(bucket.key, now + bucket.window);
        return 0;
      })
      .immediate();
  });
}

export function recordUpstreamLimit(
  action: LoginAction,
  identity: string | undefined,
  retryAfter: number,
) {
  const buckets = bucketsFor(action, identity);
  // Apply an upstream limit to the most specific bucket available.
  const bucket = buckets[1] ?? buckets[0];
  withCounters((db) => {
    db.prepare(
      `
      INSERT INTO login_attempts (key, attempts, expires) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        expires = CASE WHEN attempts >= excluded.attempts THEN MAX(expires, excluded.expires) ELSE excluded.expires END,
        attempts = MAX(attempts, excluded.attempts)
    `,
    ).run(bucket.key, bucket.limit, Math.floor(Date.now() / 1000) + retryAfter);
  });
}
