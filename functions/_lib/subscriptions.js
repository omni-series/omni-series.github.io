// 購入（Checkout Session）・Stripe の契約・ライセンスの対応表。
// 解約通知にはメールアドレスが入らないため、契約番号からライセンスを探すのに使う。

export async function ensureSubscriptionTable(db) {
    await db.batch([
        db.prepare(
            `CREATE TABLE IF NOT EXISTS license_subscriptions (
                session_id TEXT PRIMARY KEY,
                license_id INTEGER NOT NULL,
                customer_id TEXT,
                subscription_id TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                ended_at TEXT
            )`),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_license_subscriptions_subscription ON license_subscriptions (subscription_id)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_license_subscriptions_license ON license_subscriptions (license_id)")
    ]);
}
