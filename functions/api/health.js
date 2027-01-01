// Cloudflare Pages Function: /api/health
// D1 接続確認およびヘルスチェック API

export async function onRequestGet(context) {
    const { env } = context;

    try {
        // 誰でも開ける URL なので、発行件数やエラーの詳細は返さない
        await env.DB.prepare("SELECT 1 FROM licenses LIMIT 1").first();

        return new Response(JSON.stringify({
            status: "healthy",
            d1_connected: true,
            timestamp: new Date().toISOString()
        }), {
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Access-Control-Allow-Origin": "*"
            }
        });
    } catch (err) {
        console.error("[Health] error:", err);
        return new Response(JSON.stringify({
            status: "error",
            d1_connected: false
        }), {
            status: 500,
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Access-Control-Allow-Origin": "*"
            }
        });
    }
}
