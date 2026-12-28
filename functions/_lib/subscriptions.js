// 購入（Checkout Session）・Stripe の契約・ライセンスの対応表と、契約から決まる台数・プランの計算。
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
        db.prepare("CREATE INDEX IF NOT EXISTS idx_license_subscriptions_license ON license_subscriptions (license_id)"),
        // 購入ごとのプランと、数量 1 あたりの台数
        db.prepare(
            `CREATE TABLE IF NOT EXISTS purchase_terms (
                session_id TEXT PRIMARY KEY,
                plan_name TEXT NOT NULL,
                machines_per_seat INTEGER NOT NULL
            )`),
        // 契約の数量。契約の通知は購入の通知より先に届くことがあるため、ライセンスとは別に記録する
        db.prepare(
            `CREATE TABLE IF NOT EXISTS subscription_seats (
                subscription_id TEXT PRIMARY KEY,
                quantity INTEGER NOT NULL,
                event_created INTEGER NOT NULL
            )`)
    ]);
}

// purchase_terms ができる前の購入に、その時点のライセンスのプランと台数を割り当てる。
// 台数やプランを変える処理は、必ずこれを先に実行する
export function backfillTerms(db, licenseId) {
    return db.prepare(
        `INSERT OR IGNORE INTO purchase_terms (session_id, plan_name, machines_per_seat)
         SELECT s.session_id, l.plan_name, COALESCE(NULLIF(l.max_activations, 0), 2)
         FROM license_subscriptions s JOIN licenses l ON l.id = s.license_id
         WHERE s.license_id = ?`
    ).bind(licenseId);
}

// 続いている契約から、ライセンスのプランと台数を決め直す。続いている契約がなければ何も変えない。
// 上位のプランへ買い替える間は両方の契約が続くため、最上位のプランの契約だけを数える
// （下位のプランの分まで、上位のプランで使える台数に加えない）
export function applyActiveTerms(db, licenseId) {
    return db.prepare(
        `WITH active AS (
             SELECT t.plan_name,
                    t.machines_per_seat * COALESCE(q.quantity, 1) AS machines,
                    CASE WHEN LOWER(t.plan_name) LIKE '%enterprise%' THEN 3
                         WHEN LOWER(t.plan_name) LIKE '%pro%' THEN 2
                         WHEN LOWER(t.plan_name) LIKE '%standard%' THEN 1
                         ELSE 0 END AS plan_rank,
                    s.rowid AS purchase_order
             FROM license_subscriptions s
             JOIN purchase_terms t ON t.session_id = s.session_id
             LEFT JOIN subscription_seats q ON q.subscription_id = s.subscription_id
             WHERE s.license_id = ?1 AND s.ended_at IS NULL
         ), top AS (
             SELECT * FROM active WHERE plan_rank = (SELECT MAX(plan_rank) FROM active)
         )
         UPDATE licenses
         SET plan_name = (SELECT plan_name FROM top ORDER BY purchase_order DESC LIMIT 1),
             max_activations = (SELECT SUM(machines) FROM top),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?1 AND EXISTS (SELECT 1 FROM top)`
    ).bind(licenseId);
}
