/**
 * Moment Telemetry Proxy — Cloudflare Worker
 *
 * Keeps your Discord webhook URL private (stored as a Cloudflare Secret: DISCORD_WEBHOOK_URL),
 * enforces strict 3-field validation (build_version, error_origin, error),
 * and rate-limits incoming reports per IP.
 */

const MAX_BODY_BYTES = 4096;
const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PER_WINDOW = 10;

// Best-effort per-isolate rate limiter (free tier, zero KV/D1 needed)
const ipHits = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  const entry = ipHits.get(ip);
  if (!entry || now > entry.resetAt) {
    ipHits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_PER_WINDOW;
}

function clean(val, maxLen) {
  if (typeof val !== "string") return "";
  return val
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/```/g, "'''")
    .trim()
    .slice(0, maxLen);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method !== "POST" || url.pathname !== "/report") {
      return new Response("Not Found", { status: 404 });
    }

    if (!env.DISCORD_WEBHOOK_URL) {
      return new Response("Telemetry not configured", { status: 503 });
    }

    const contentLength = Number(request.headers.get("content-length") || "0");
    if (contentLength > MAX_BODY_BYTES) {
      return new Response("Payload too large", { status: 413 });
    }

    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    if (isRateLimited(ip)) {
      return new Response("Rate limited", { status: 429 });
    }

    let raw;
    try {
      raw = await request.text();
    } catch {
      return new Response("Bad Request", { status: 400 });
    }
    if (raw.length > MAX_BODY_BYTES) {
      return new Response("Payload too large", { status: 413 });
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return new Response("Invalid payload", { status: 400 });
    }

    const buildVersion = clean(data.build_version, 64);
    const errorOrigin = clean(data.error_origin, 80);
    const errorMsg = clean(data.error, 1000);

    if (!buildVersion || !errorOrigin || !errorMsg) {
      return new Response("Missing required fields", { status: 400 });
    }

    const discordPayload = {
      username: "Moment Telemetry",
      embeds: [
        {
          title: "Error Report",
          color: 15548997,
          fields: [
            { name: "Build Version", value: `\`${buildVersion}\``, inline: true },
            { name: "Error Origin", value: `\`${errorOrigin}\``, inline: true },
            { name: "Error", value: `\`\`\`\n${errorMsg}\n\`\`\``, inline: false },
          ],
          timestamp: new Date().toISOString(),
        },
      ],
    };

    const res = await fetch(env.DISCORD_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(discordPayload),
    });

    if (!res.ok) {
      return new Response("Upstream error", { status: 502 });
    }

    return new Response(null, { status: 204 });
  },
};
