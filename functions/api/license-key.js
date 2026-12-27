// Cloudflare Pages Function: /api/license-key?session_id=cs_...
// 購入直後の画面（/thanks）に、発行したライセンスキーを返す。
// session_id は購入者のブラウザーにだけ渡る推測できない値なので、これを購入者の証明として扱う。

import { ensureSubscriptionTable } from "../_lib/subscriptions.js";

// URL が後から他人の目に触れてもキーを読めないよう、表示できる期間を区切る
const VISIBLE_HOURS = 72;

function json(status, body) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
}

export async function onRequestGet(context) {
    const { request, env } = context;
    const sessionId = new URL(request.url).searchParams.get("session_id") || "";
    if (!/^cs_[A-Za-z0-9_]{20,250}$/.test(sessionId)) {
        return json(400, { success: false, error: "INVALID_SESSION" });
    }

    try {
        await ensureSubscriptionTable(env.DB);
        const row = await env.DB.prepare(
            `SELECT l.license_key, l.product_id, l.max_activations,
                    s.created_at < datetime('now', ?) AS expired
             FROM license_subscriptions s JOIN licenses l ON l.id = s.license_id
             WHERE s.session_id = ?`
        ).bind(`-${VISIBLE_HOURS} hours`, sessionId).first();

        // Stripe からの購入通知がまだ届いていないこともある。画面側で少し待って問い合わせ直す
        if (!row) return json(404, { success: false, error: "NOT_READY" });
        if (row.expired) return json(410, { success: false, error: "EXPIRED" });

        return json(200, {
            success: true,
            license_key: row.license_key,
            product_id: row.product_id,
            max_machines: row.max_activations || 2
        });
    } catch (err) {
        console.error("[LicenseKey] error:", err);
        return json(500, { success: false, error: "SERVER_ERROR" });
    }
}
