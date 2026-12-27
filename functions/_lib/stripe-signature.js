// Stripe-Signature ヘッダーの検証（https://docs.stripe.com/webhooks/signature-verification）

const TOLERANCE_SECONDS = 300;

function hexToBytes(hex) {
    if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
    return Uint8Array.from(hex.match(/../g), b => parseInt(b, 16));
}

// 本文は受信したままの文字列を渡す（JSON を解析して作り直すと署名が合わなくなる）
export async function verifyStripeSignature(rawBody, header, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
    if (!header || !secret) return false;

    let timestamp = "";
    const signatures = [];
    for (const part of header.split(",")) {
        const i = part.indexOf("=");
        const name = part.slice(0, i).trim();
        const value = part.slice(i + 1).trim();
        if (name === "t") timestamp = value;
        else if (name === "v1") signatures.push(value);
    }
    if (!/^\d+$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
        "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const signed = encoder.encode(`${timestamp}.${rawBody}`);
    for (const signature of signatures) {
        const bytes = hexToBytes(signature);
        if (bytes && await crypto.subtle.verify("HMAC", key, bytes, signed)) return true;
    }
    return false;
}
