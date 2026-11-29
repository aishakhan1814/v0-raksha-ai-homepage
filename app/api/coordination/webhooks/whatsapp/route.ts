import { WhatsAppWebhookAdapter } from "../../../../../lib/coordination/webhooks/adapters/whatsapp-adapter.ts";
import { getWebhookProcessor } from "../../../../../lib/coordination/webhooks/processor.ts";

const whatsappAdapter = new WhatsAppWebhookAdapter();
function getVerifyToken(): string | null {
  const token = process.env.WHATSAPP_VERIFY_TOKEN?.trim();
  return token || null;
}

/**
 * GET: Meta WhatsApp Webhook Verification Challenge
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (mode === "subscribe") {
    const verifyToken = getVerifyToken();
    if (!verifyToken) {
      return Response.json({ success: false, error: "Webhook verification is not configured" }, { status: 503 });
    }
    if (token === verifyToken) return new Response(challenge || "OK", { status: 200 });
    return Response.json({ success: false, error: "Webhook verification failed" }, { status: 403 });
  }

  return Response.json({
    status: "active",
    channel: "WHATSAPP",
    provider: "meta_whatsapp_cloud_api",
    message: "RakshAI Inbound WhatsApp Webhook Gateway Active"
  });
}

/**
 * POST: Meta WhatsApp Inbound Message Event
 */
export async function POST(req: Request) {
  let rawBody = "";
  try {
    rawBody = await req.text();
  } catch (err: any) {
    return Response.json(
      { success: false, error: "Failed to read request body" },
      { status: 400 }
    );
  }

  const processor = getWebhookProcessor();
  const result = await processor.processWebhook(whatsappAdapter, req, rawBody);

  return Response.json(result, { status: result.statusCode });
}
