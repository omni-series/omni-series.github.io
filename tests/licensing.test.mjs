// ライセンスサーバー（functions/）の回帰テスト。実行: node --test tests/licensing.test.mjs（Node.js 24 以降）
// 本番のデータベースや Stripe には接続しない。D1 の代わりにメモリー上の SQLite を使う。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

// サイト側に package.json を置かずに ES モジュールとして読み込むため、一時フォルダーへ写す
const dir = mkdtempSync(join(tmpdir(), "licensing-"));
writeFileSync(join(dir, "package.json"), '{"type":"module"}');
for (const f of ["_lib/stripe-signature.js", "_lib/subscriptions.js", "api/webhook.js", "api/verify.js", "api/deactivate.js", "api/license-key.js", "api/health.js"]) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), readFileSync(new URL(`../functions/${f}`, import.meta.url)));
}
const load = f => import(pathToFileURL(join(dir, f)));
const [webhook, verify, deactivate, licenseKey, health] =
    await Promise.all(["api/webhook.js", "api/verify.js", "api/deactivate.js", "api/license-key.js", "api/health.js"].map(load));
rmSync(dir, { recursive: true, force: true });

const SECRET = "whsec_testonly";
const silent = () => {};
console.warn = silent;
console.error = silent;

class Statement {
    constructor(db, sql, args = []) { Object.assign(this, { db, sql, args }); }
    bind(...args) { return new Statement(this.db, this.sql, args); }
    exec() {
        const s = this.db.prepare(this.sql);
        if (s.columns().length) return { results: s.all(...this.args), meta: { changes: 0 } };
        return { results: [], meta: { changes: Number(s.run(...this.args).changes) } };
    }
    async first() { return this.exec().results[0] ?? null; }
    async all() { return this.exec(); }
    async run() { return this.exec(); }
}

function server({ legacy = false } = {}) {
    const raw = new DatabaseSync(":memory:");
    raw.exec(`CREATE TABLE licenses (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, license_key TEXT UNIQUE NOT NULL,
        product_id TEXT NOT NULL, plan_name TEXT NOT NULL, status TEXT DEFAULT 'active', max_activations INTEGER DEFAULT 2,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE activations (id INTEGER PRIMARY KEY AUTOINCREMENT, license_id INTEGER, machine_guid TEXT, machine_name TEXT,
        last_seen_at TEXT DEFAULT CURRENT_TIMESTAMP);`);
    // 公開済みのサーバーが作った表と購入記録
    if (legacy) raw.exec(`CREATE TABLE license_subscriptions (session_id TEXT PRIMARY KEY, license_id INTEGER NOT NULL, customer_id TEXT,
        subscription_id TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, ended_at TEXT);
        INSERT INTO licenses (email, license_key, product_id, plan_name, max_activations) VALUES ('a@example.com','OPE-OLD','omnipane','OmniPane Explorer Standard',2);
        INSERT INTO license_subscriptions (session_id, license_id, subscription_id) VALUES ('cs_old',1,'sub_old');`);
    const db = {
        prepare: sql => new Statement(raw, sql),
        async batch(list) {
            raw.exec("BEGIN");
            try { const r = list.map(s => s.exec()); raw.exec("COMMIT"); return r; }
            catch (e) { raw.exec("ROLLBACK"); throw e; }
        }
    };
    const env = { DB: db, STRIPE_WEBHOOK_SECRET: SECRET };
    let clock = 1000;
    const send = async (type, object, created = ++clock) => {
        const body = JSON.stringify({ type, created, data: { object } });
        const t = Math.floor(Date.now() / 1000);
        const sig = createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");
        const res = await webhook.onRequestPost({ env, request: new Request("http://x/api/webhook", {
            method: "POST", body, headers: { "Stripe-Signature": `t=${t},v1=${sig}` } }) });
        assert.equal(res.status, 200, await res.clone().text());
        return (await res.json()).action;
    };
    const post = async (api, key, pc) => (await api.onRequestPost({ env, request: new Request("http://x", {
        method: "POST", body: JSON.stringify({ license_key: key, machine_guid: pc, product_id: "omnipane" }) }) })).json();
    return {
        raw, db, send,
        buy: (n, product = "omnipane_professional", o = {}) => send("checkout.session.completed", {
            id: `cs_${n}`, subscription: `sub_${n}`, customer: `cus_${n}`, payment_status: "paid",
            customer_details: { email: "A@example.com" }, metadata: { product_id: product }, ...o }),
        seats: (n, quantity, type = "updated", created) =>
            send(`customer.subscription.${type}`, { id: `sub_${n}`, items: { data: [{ quantity }] } }, created),
        end: n => send("customer.subscription.deleted", { id: `sub_${n}` }),
        license: () => ({ ...raw.prepare("SELECT plan_name, status, max_activations AS max, license_key AS key FROM licenses").get() }),
        count: () => raw.prepare("SELECT COUNT(*) AS n FROM licenses").get().n,
        verify: (key, pc) => post(verify, key, pc),
        release: (key, pc) => post(deactivate, key, pc)
    };
}
const PRO = "OmniPane Explorer Professional", STD = "OmniPane Explorer Standard";
const is = (s, plan, max, status = "active") => {
    const l = s.license();
    assert.deepEqual([l.plan_name, l.max, l.status], [plan, max, status]);
};

test("1つだけの購入は PC 2 台のまま", async () => {
    const s = server();
    assert.equal(await s.buy("1"), "license_issued");
    is(s, PRO, 2);
});

test("同じメールアドレスの買い足しは、同じキーの台数を増やす", async () => {
    const s = server();
    await s.buy("1"); const { key } = s.license();
    await s.buy("2");
    is(s, PRO, 4); assert.equal(s.license().key, key); assert.equal(s.count(), 1);
    assert.equal(await s.buy("2"), "already_processed"); is(s, PRO, 4);
    assert.equal(await s.end("1"), "other_subscription_active"); is(s, PRO, 2);
    assert.equal(await s.end("2"), "subscription_canceled"); assert.equal(s.license().status, "canceled");
    assert.equal(await s.buy("2"), "already_processed"); assert.equal(s.license().status, "canceled");
    await s.buy("3"); is(s, PRO, 2); assert.equal(s.license().key, key);
});

test("上位への買い替え中は上位の台数だけを数え、終われば残った契約に戻る", async () => {
    const s = server();
    await s.buy("1", "omnipane_standard"); await s.buy("2");
    is(s, PRO, 2);
    await s.end("2"); is(s, STD, 2);
});

test("下位を買い足しても、上位のプランは下がらない", async () => {
    const s = server();
    await s.buy("1"); await s.buy("2", "omnipane_standard");
    is(s, PRO, 2);
});

test("別の製品の購入は、別のキーになる", async () => {
    const s = server();
    await s.buy("1"); await s.buy("2", "filestudio_pro");
    assert.equal(s.count(), 2); is(s, PRO, 2);
});

test("購入数量は、通知の順番によらず台数に反映する", async () => {
    const before = server();
    assert.equal(await before.seats("1", 5, "created"), "quantity_recorded");
    await before.buy("1"); is(before, PRO, 10);
    const after = server();
    await after.buy("1");
    assert.equal(await after.seats("1", 5, "created"), "quantity_updated"); is(after, PRO, 10);
});

test("決済リンクで決めた台数は、数量 1 あたりの台数として扱う", async () => {
    const s = server();
    await s.seats("1", 3, "created");
    await s.buy("1", undefined, { metadata: { product_id: "omnipane_enterprise", max_activations: "2" } });
    is(s, "OmniPane Explorer Enterprise", 6);
});

test("契約途中の増減を反映し、古い通知は使わない", async () => {
    const s = server();
    await s.buy("1");
    await s.seats("1", 3, "updated", 5000); is(s, PRO, 6);
    await s.seats("1", 2, "updated", 6000); is(s, PRO, 4);
    assert.equal(await s.seats("1", 3, "updated", 5000), "outdated");
    assert.equal(await s.seats("1", 9, "created", 7000), "outdated"); is(s, PRO, 4);
});

test("数量の変わらない更新では、手作業で増やした台数を戻さない", async () => {
    const s = server();
    await s.buy("1"); s.raw.exec("UPDATE licenses SET max_activations = 20");
    assert.equal(await s.seats("1", 1), "quantity_unchanged");
    assert.equal(await s.seats("1", 1), "quantity_unchanged");
    is(s, PRO, 20);
});

test("数量を読み取れない契約では、何も変えない", async () => {
    const s = server();
    await s.buy("1");
    assert.equal(await s.send("customer.subscription.updated", { id: "sub_1", items: { data: [{ quantity: 2 }, { quantity: 3 }] } }), "ignored");
    assert.equal(await s.send("customer.subscription.updated", { id: "sub_1" }), "ignored");
    is(s, PRO, 2);
});

test("この変更より前の購入も、買い足しと数量の変更ができる", async () => {
    const add = server({ legacy: true });
    await add.buy("2", "omnipane_standard"); is(add, STD, 4);
    await add.end("old"); is(add, STD, 2);
    const change = server({ legacy: true });
    await change.seats("old", 4); is(change, STD, 8);
    const end = server({ legacy: true });
    assert.equal(await end.end("old"), "subscription_canceled"); assert.equal(end.license().status, "canceled");
    assert.equal(await end.end("old"), "already_processed");
});

test("途中で失敗した購入は、再送でやり直せる", async () => {
    const s = server();
    const batch = s.db.batch; let calls = 0;
    s.db.batch = async list => { if (++calls === 2) throw new Error("temporary"); return batch(list); };
    await assert.rejects(s.buy("1"));
    assert.equal(await s.buy("1"), "license_issued");
    is(s, PRO, 2); assert.equal(s.count(), 1);
});

test("席を減らすと先に登録した PC から使え、解除すると次の PC が使える", async () => {
    const s = server();
    await s.buy("1"); await s.seats("1", 2);
    const { key } = s.license();
    for (const pc of ["A", "B", "C", "D"]) assert.equal((await s.verify(key, pc)).success, true);
    assert.equal((await s.verify(key, "E")).error, "DEVICE_LIMIT_EXCEEDED");
    await s.seats("1", 1);
    assert.equal((await s.verify(key, "A")).success, true);
    assert.equal((await s.verify(key, "B")).max_machines, 2);
    assert.equal((await s.verify(key, "C")).error, "DEVICE_LIMIT_EXCEEDED");
    await s.release(key, "A");
    assert.equal((await s.verify(key, "C")).success, true);
    assert.equal((await s.verify(key, "D")).error, "DEVICE_LIMIT_EXCEEDED");
});

test("購入完了ページに、合計の台数を返す", async () => {
    const s = server(); const id = "cs_" + "x".repeat(24);
    await s.buy("1"); await s.buy("2", undefined, { id });
    const res = await licenseKey.onRequestGet({ env: { DB: s.db }, request: new Request(`http://x/api/license-key?session_id=${id}`) });
    const body = await res.json();
    assert.equal(body.max_machines, 4); assert.equal(body.license_key, s.license().key);
});

test("稼働確認は、発行件数もエラーの詳細も返さない", async () => {
    const s = server(); await s.buy("1");
    const ok = await health.onRequestGet({ env: { DB: s.db } });
    assert.equal(ok.status, 200);
    assert.deepEqual(Object.keys(await ok.json()).sort(), ["d1_connected", "status", "timestamp"]);
    s.raw.exec("DROP TABLE licenses");
    const ng = await health.onRequestGet({ env: { DB: s.db } });
    assert.equal(ng.status, 500);
    assert.deepEqual(await ng.json(), { status: "error", d1_connected: false });
});
