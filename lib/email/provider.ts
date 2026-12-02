/**
 * Email Provider Interface & Mock Delivery Adapter
 *
 * Keeps actual email delivery mocked by default while providing a clean
 * interface to plug in a real transactional email provider (e.g. AWS SES,
 * Resend, SendGrid) behind ENABLE_LIVE_EMAIL=true later.
 */

export interface VerificationEmailParams {
  email: string;
  code: string;
  expiresAt: string;
  name?: string;
}

export interface EmailSendResult {
  success: boolean;
  provider: string;
  messageId?: string;
  error?: string;
  timestamp: string;
}

export interface IEmailProvider {
  readonly name: string;
  sendVerificationCode(params: VerificationEmailParams): Promise<EmailSendResult>;
}

/**
 * Mock Email Provider for local development and automated tests.
 * Does NOT send any external emails.
 */
export class MockEmailProvider implements IEmailProvider {
  public readonly name = "mock_email_provider";
  public sentMessages: Array<VerificationEmailParams & { messageId: string; sentAt: string }> = [];

  async sendVerificationCode(params: VerificationEmailParams): Promise<EmailSendResult> {
    const sentAt = new Date().toISOString();
    const messageId = `MOCK-EMAIL-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

    this.sentMessages.push({
      ...params,
      messageId,
      sentAt,
    });

    if (process.env.NODE_ENV !== "production") {
      console.info(
        `[RakshAI MockEmailProvider] Verification code for ${params.email}: ${params.code} (expires ${params.expiresAt})`
      );
    }

    return {
      success: true,
      provider: this.name,
      messageId,
      timestamp: sentAt,
    };
  }

  public reset(): void {
    this.sentMessages = [];
  }
}

/**
 * Placeholder for a future real transactional email provider (e.g. SES/Resend/SendGrid).
 * Fails closed until a real transport is wired in.
 */
export class UnconfiguredLiveEmailProvider implements IEmailProvider {
  public readonly name = "live_email_unconfigured";

  async sendVerificationCode(_params: VerificationEmailParams): Promise<EmailSendResult> {
    return {
      success: false,
      provider: this.name,
      error: "Live email provider is enabled (ENABLE_LIVE_EMAIL=true) but no transport is configured.",
      timestamp: new Date().toISOString(),
    };
  }
}

export function isLiveEmailEnabled(): boolean {
  return process.env.ENABLE_LIVE_EMAIL === "true";
}

let defaultMockProvider: MockEmailProvider | null = null;

export function getDefaultMockEmailProvider(): MockEmailProvider {
  if (!defaultMockProvider) {
    defaultMockProvider = new MockEmailProvider();
  }
  return defaultMockProvider;
}

export function buildEmailProvider(): IEmailProvider {
  if (isLiveEmailEnabled()) {
    console.warn(
      "[RakshAI] ENABLE_LIVE_EMAIL=true is set, but no live email transport is wired yet."
    );
    return new UnconfiguredLiveEmailProvider();
  }
  return getDefaultMockEmailProvider();
}
