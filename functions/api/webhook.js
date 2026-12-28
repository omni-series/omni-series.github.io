// Cloudflare Pages Function: /api/webhook
// Stripe / 外部決済 Webhook 受信ハンドラー（複数商品対応・ライセンス自動発行・状態同期）
//
// 必要な環境変数: STRIPE_WEBHOOK_SECRET（Stripe の Webhook 署名シークレット whsec_...）
// 受け取るイベント: checkout.session.completed / checkout.session.async_payment_succeeded /
//                   customer.subscription.created / customer.subscription.updated（契約の数量） /
//                   customer.subscription.deleted / invoice.paid

import { verifyStripeSignature } from "../_lib/stripe-signature.js";
import { applyActiveTerms, backfillTerms, ensureSubscriptionTable } from "../_lib/subscriptions.js";

// 各プロダクト・プランのプリセット定義
const PRODUCT_CONFIGS = {
    // 1. OmniPane Explorer
    "omnipane": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Professional",
        maxActivations: 2
    },
    "omnipane_pro": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Professional",
        maxActivations: 2
    },
    "omnipane_professional": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Professional",
        maxActivations: 2
    },
    "omnipane_standard": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Standard",
        maxActivations: 2
    },
    "omnipane_enterprise": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Enterprise",
        maxActivations: 10
    },

    // 2. Omni Warp Helm
    "warphelm": {
        productId: "warphelm",
        prefix: "OWH",
        defaultPlan: "Omni Warp Helm Pro",
        maxActivations: 2
    },
    "warphelm_pro": {
        productId: "warphelm",
        prefix: "OWH",
        defaultPlan: "Omni Warp Helm Pro",
        maxActivations: 2
    },
    "omniwarphelm": {
        productId: "warphelm",
        prefix: "OWH",
        defaultPlan: "Omni Warp Helm Pro",
        maxActivations: 2
    },

    // 3. Omni File Studio
    "filestudio": {
        productId: "filestudio",
        prefix: "OFS",
        defaultPlan: "Omni File Studio Pro",
        maxActivations: 2
    },
    "filestudio_pro": {
        productId: "filestudio",
        prefix: "OFS",
        defaultPlan: "Omni File Studio Pro",
        maxActivations: 2
    },
    "omnifilestudio": {
        productId: "filestudio",
        prefix: "OFS",
        defaultPlan: "Omni File Studio Pro",
        maxActivations: 2
    },

    // 4. Omni Logbook
    "logbook": {
        productId: "logbook",
        prefix: "OLB",
        defaultPlan: "Omni Logbook Pro",
        maxActivations: 2
    },
    "logbook_pro": {
        productId: "logbook",
        prefix: "OLB",
        defaultPlan: "Omni Logbook Pro",
        maxActivations: 2
    },

    // 5. Omni Data Harbor
    "dataharbor": {
        productId: "dataharbor",
        prefix: "ODH",
        defaultPlan: "Omni Data Harbor Pro",
        maxActivations: 2
    },
    "dataharbor_pro": {
        productId: "dataharbor",
        prefix: "ODH",
        defaultPlan: "Omni Data Harbor Pro",
        maxActivations: 2
    },

    // 6. Stripe プラン・オファー ID の直接マッピング (trial/live)
    "price_1uegbafnot08dcftxm3ykhgy": {
        productId: "filestudio",
        prefix: "OFS",
        defaultPlan: "Omni File Studio Pro",
        maxActivations: 2
    },
    "to_1uedw8fnot08dcftbqld39hc": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Standard",
        maxActivations: 2
    },
    "to_1uedv4fnot08dcftcjpseh7w": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Standard",
        maxActivations: 2
    },
    "to_1ueepgfnot08dcfterhzefba": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Professional",
        maxActivations: 2
    },
    "to_1uee3yfnot08dcftuhnuog4t": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Professional",
        maxActivations: 2
    },
    "to_1uees7fnot08dcft0dq8pblv": {
        productId: "warphelm",
        prefix: "OWH",
        defaultPlan: "Omni Warp Helm Pro",
        maxActivations: 2
    },
    "to_1ueevvfnot08dcftn2ildxpk": {
        productId: "warphelm",
        prefix: "OWH",
        defaultPlan: "Omni Warp Helm Pro",
        maxActivations: 2
    },

    // 7. Stripe Payment Link スラッグの直接マッピング
    "9b65kd4i4e8rc5ue6wga80k": {
        productId: "filestudio",
        prefix: "OFS",
        defaultPlan: "Omni File Studio Pro",
        maxActivations: 2
    },
    "bje4gzdea8o78ti9qgga800": {
        productId: "filestudio",
        prefix: "OFS",
        defaultPlan: "Omni File Studio Pro",
        maxActivations: 2
    },
    "7sy5kdeie5bv0nce6wga80d": {
        productId: "warphelm",
        prefix: "OWH",
        defaultPlan: "Omni Warp Helm Pro",
        maxActivations: 2
    },
    "4gm5kd7ugawfee26euga80i": {
        productId: "warphelm",
        prefix: "OWH",
        defaultPlan: "Omni Warp Helm Pro",
        maxActivations: 2
    },
    "28edr9b6sfcv2vk9qgga80j": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Standard",
        maxActivations: 2
    },
    "drm9ata2o2pjb1q3siga80g": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Standard",
        maxActivations: 2
    },
    "evqaex0ro2pj6labyoga80h": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Professional",
        maxActivations: 2
    },
    "bje00j4i4fcv9xm8mcga80c": {
        productId: "omnipane",
        prefix: "OPE",
        defaultPlan: "OmniPane Explorer Professional",
        maxActivations: 2
    }
};

// 誤認しやすい 0, O, 1, I を除外した 12 桁のライセンスキー生成
function generateLicenseKey(prefix = "OPE") {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const segments = [];
    for (let s = 0; s < 3; s++) {
        let seg = "";
        const bytes = new Uint8Array(4);
        crypto.getRandomValues(bytes);
        for (let i = 0; i < 4; i++) {
            seg += chars[bytes[i] % chars.length];
        }
        segments.push(seg);
    }
    return `${prefix}-${segments.join("-")}`;
}

// Stripe ペイロードから商品情報（productId, planName, prefix, maxActivations）を解決
function resolveProductInfo(dataObject) {
    const metadata = dataObject.metadata || {};
    const refId = (dataObject.client_reference_id || "").toLowerCase();

    // 候補となる ID 群を順次チェック
    const candidateKeys = [
        metadata.product_id,
        metadata.productId,
        metadata.product,
        metadata.price_id,
        metadata.plan_id,
        dataObject.client_reference_id,
        dataObject.payment_link,
        dataObject.line_items?.data?.[0]?.price?.id,
        dataObject.lines?.data?.[0]?.price?.id,
        dataObject.plan?.id
    ].filter(Boolean).map(s => String(s).toLowerCase());

    let config = null;
    let candidateKey = "";
    for (const k of candidateKeys) {
        if (PRODUCT_CONFIGS[k]) {
            config = PRODUCT_CONFIGS[k];
            candidateKey = k;
            break;
        }
    }
    if (!config && candidateKeys.length > 0) {
        candidateKey = candidateKeys[0];
    }

    const productId = config?.productId || candidateKey || "filestudio";
    const prefix = metadata.prefix || config?.prefix || (productId.substring(0, 3).toUpperCase());
    const planName = metadata.plan_name || metadata.planName || metadata.plan || config?.defaultPlan || `${productId} Pro`;

    let maxActivations = parseInt(metadata.max_activations || metadata.maxActivations || "0", 10);
    if (!maxActivations || isNaN(maxActivations)) {
        maxActivations = config?.maxActivations || 2;
    }

    return { productId, planName, prefix, maxActivations };
}

function json(status, body) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" }
    });
}

// Stripe の参照は、ID の文字列か、展開されたオブジェクトのどちらかで届く
function idOf(ref) {
    return typeof ref === "string" ? ref : ref?.id || null;
}

// 1. チェックアウト完了（購入またはサブスクリプション開始）
async function handleCheckout(db, session) {
    // 後払いなどで支払いが済んでいなければ、async_payment_succeeded を待つ（無料体験は no_payment_required）
    if (session.payment_status === "unpaid") return { received: true, action: "waiting_for_payment" };

    const email = (session.customer_details?.email || session.customer_email || "").trim().toLowerCase();
    if (!email || !session.id) {
        console.warn("[Webhook] checkout session without email or id");
        return { received: true, action: "ignored" };
    }

    // 同じ通知は再送されることがある。解約後に届いた再送で、ライセンスを有効に戻さない
    const processed = await db.prepare(
        "SELECT license_id FROM license_subscriptions WHERE session_id = ?"
    ).bind(session.id).first();
    if (processed) return { received: true, action: "already_processed" };

    const { productId, planName, prefix, maxActivations } = resolveProductInfo(session);

    let license = await db.prepare(
        "SELECT id FROM licenses WHERE LOWER(email) = ? AND product_id = ?"
    ).bind(email, productId).first();

    if (!license) {
        const key = generateLicenseKey(prefix);
        await db.prepare(
            `INSERT INTO licenses (email, license_key, product_id, plan_name, status, max_activations)
             VALUES (?, ?, ?, ?, 'active', ?)`
        ).bind(email, key, productId, planName, maxActivations).run();
        license = await db.prepare("SELECT id FROM licenses WHERE license_key = ?").bind(key).first();
    }

    // すでにキーを持つ購入者の買い足し・買い直しは、同じキーの台数とプランに反映する。
    // 途中で失敗しても再送でやり直せるよう、購入の記録とまとめて確定する
    await db.batch([
        backfillTerms(db, license.id),
        db.prepare(
            `INSERT OR IGNORE INTO license_subscriptions (session_id, license_id, customer_id, subscription_id)
             VALUES (?, ?, ?, ?)`
        ).bind(session.id, license.id, idOf(session.customer), idOf(session.subscription)),
        db.prepare(
            "INSERT OR IGNORE INTO purchase_terms (session_id, plan_name, machines_per_seat) VALUES (?, ?, ?)"
        ).bind(session.id, planName, maxActivations),
        db.prepare("UPDATE licenses SET status = 'active' WHERE id = ?").bind(license.id),
        applyActiveTerms(db, license.id)
    ]);

    // 応答は Stripe の管理画面に残るため、キーやメールアドレスは含めない
    return { received: true, action: "license_issued" };
}

// 2. 契約の開始・変更。数量（席数）をライセンスの台数に反映する
async function handleSubscriptionChanged(db, subscription, eventType, eventCreated) {
    const items = subscription.items?.data || [];
    const quantity = items[0]?.quantity;
    if (!subscription.id || items.length !== 1 || !Number.isInteger(quantity) || quantity < 1) {
        console.warn(`[Webhook] Subscription ${subscription.id} has no single quantity`);
        return { received: true, action: "ignored" };
    }

    const known = await db.prepare(
        "SELECT quantity, event_created FROM subscription_seats WHERE subscription_id = ?"
    ).bind(subscription.id).first();
    // 通知は順番どおりに届くとは限らない。開始の通知は常に最も古いので、記録があれば使わない
    if (known && (eventType === "customer.subscription.created" || eventCreated < known.event_created)) {
        return { received: true, action: "outdated" };
    }

    const save = db.prepare(
        `INSERT INTO subscription_seats (subscription_id, quantity, event_created) VALUES (?, ?, ?)
         ON CONFLICT (subscription_id) DO UPDATE
         SET quantity = excluded.quantity, event_created = excluded.event_created
         WHERE excluded.event_created >= subscription_seats.event_created`
    ).bind(subscription.id, quantity, eventCreated);

    // 契約の更新のたびに届く。数量が同じなら、手作業で増やした台数を戻さないよう記録だけにする
    if (quantity === (known?.quantity ?? 1)) {
        await save.run();
        return { received: true, action: "quantity_unchanged" };
    }

    const findLink = () => db.prepare(
        "SELECT license_id FROM license_subscriptions WHERE subscription_id = ?"
    ).bind(subscription.id).first();
    let link = await findLink();
    if (!link) {
        // 購入の通知がまだなら、そちらの処理がこの数量を使う。
        // 記録する間に購入の処理が終わっていることもあるため、記録したあとにもう一度探す
        await save.run();
        link = await findLink();
        if (!link) return { received: true, action: "quantity_recorded" };
    }

    await db.batch([backfillTerms(db, link.license_id), save, applyActiveTerms(db, link.license_id)]);
    return { received: true, action: "quantity_updated" };
}

// 3. サブスクリプション終了（解約した期間の満了時に届く）
async function handleSubscriptionDeleted(db, subscription) {
    const link = await db.prepare(
        "SELECT license_id FROM license_subscriptions WHERE subscription_id = ? AND ended_at IS NULL"
    ).bind(subscription.id).first();
    if (!link) {
        const ended = await db.prepare(
            "SELECT 1 FROM license_subscriptions WHERE subscription_id = ?"
        ).bind(subscription.id).first();
        if (ended) return { received: true, action: "already_processed" };
        console.error(`[Webhook] No license is linked to canceled subscription ${subscription.id}`);
        return { received: true, action: "license_not_found" };
    }

    // 別の契約が続いているライセンスは止めず、残った契約の台数とプランに合わせる
    const results = await db.batch([
        backfillTerms(db, link.license_id),
        db.prepare(
            "UPDATE license_subscriptions SET ended_at = CURRENT_TIMESTAMP WHERE subscription_id = ? AND ended_at IS NULL"
        ).bind(subscription.id),
        applyActiveTerms(db, link.license_id),
        db.prepare(
            `UPDATE licenses SET status = 'canceled', updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND NOT EXISTS (
                 SELECT 1 FROM license_subscriptions WHERE license_id = ? AND ended_at IS NULL)`
        ).bind(link.license_id, link.license_id)
    ]);
    return { received: true, action: results[3].meta?.changes ? "subscription_canceled" : "other_subscription_active" };
}

// 4. 請求の支払い完了。対応表ができる前の購入者を、次の更新時に対応表へ登録する
async function handleInvoicePaid(db, invoice) {
    const subscriptionId = idOf(invoice.subscription) || idOf(invoice.parent?.subscription_details?.subscription);
    const email = (invoice.customer_email || "").trim().toLowerCase();
    // 初回の請求は checkout.session.completed 側で登録する
    if (!subscriptionId || !email || invoice.billing_reason !== "subscription_cycle") {
        return { received: true, action: "ignored" };
    }

    const linked = await db.prepare(
        "SELECT 1 FROM license_subscriptions WHERE subscription_id = ?"
    ).bind(subscriptionId).first();
    if (linked) return { received: true, action: "already_linked" };

    const { results } = await db.prepare(
        "SELECT id, product_id FROM licenses WHERE LOWER(email) = ? AND status = 'active'"
    ).bind(email).all();
    const priceIds = (invoice.lines?.data || [])
        .map(line => line.price?.id || line.pricing?.price_details?.price)
        .filter(Boolean).map(id => String(id).toLowerCase());
    const productId = priceIds.map(id => PRODUCT_CONFIGS[id]?.productId).find(Boolean);
    const candidates = productId ? results.filter(l => l.product_id === productId) : results;
    if (candidates.length !== 1) {
        // 別の製品のライセンスを取り違えて止めるより、登録せずに記録を残す
        console.error(`[Webhook] Could not link subscription ${subscriptionId}: ${candidates.length} candidate licenses`);
        return { received: true, action: "license_not_matched" };
    }

    await db.prepare(
        `INSERT OR IGNORE INTO license_subscriptions (session_id, license_id, customer_id, subscription_id)
         VALUES (?, ?, ?, ?)`
    ).bind(`sub:${subscriptionId}`, candidates[0].id, idOf(invoice.customer), subscriptionId).run();
    return { received: true, action: "subscription_linked" };
}

export async function onRequestPost(context) {
    const { request, env } = context;

    // 設定漏れのまま通知を受け入れない。エラーを返せば、Stripe が後で再送する
    if (!env.STRIPE_WEBHOOK_SECRET) {
        console.error("[Webhook] STRIPE_WEBHOOK_SECRET is not set");
        return json(500, { error: "Webhook is not configured" });
    }

    const rawBody = await request.text();
    if (!await verifyStripeSignature(rawBody, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET)) {
        return json(400, { error: "Invalid signature" });
    }

    try {
        const event = JSON.parse(rawBody);
        const object = event.data?.object;
        if (!object) return json(400, { error: "Invalid event payload" });

        await ensureSubscriptionTable(env.DB);

        switch (event.type) {
        case "checkout.session.completed":
        case "checkout.session.async_payment_succeeded":
            return json(200, await handleCheckout(env.DB, object));
        case "customer.subscription.created":
        case "customer.subscription.updated":
            return json(200, await handleSubscriptionChanged(env.DB, object, event.type, Number(event.created) || 0));
        case "customer.subscription.deleted":
            return json(200, await handleSubscriptionDeleted(env.DB, object));
        case "invoice.paid":
        case "invoice.payment_succeeded":
            return json(200, await handleInvoicePaid(env.DB, object));
        default:
            return json(200, { received: true, event: event.type });
        }
    } catch (err) {
        console.error("[Webhook] Processing error:", err);
        return json(500, { error: "Processing error" });
    }
}
