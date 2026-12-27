import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import type { OnApplicationShutdown } from '@nestjs/common';

import type { AuthEnvironment } from '../../configs/schema.config';

export interface EmailTransport {
  send(command: SendEmailCommand): Promise<unknown>;
  destroy?(): void;
}

const deliveryTimeoutMs = 8_000;

const messages = {
  verification: {
    path: '/verify-email',
    subject: 'Confirm your Visual Cloud email address',
    introduction: 'Confirm your email address for Visual Cloud using the link below.',
    lifetime: '24 hours',
    notice: 'If you did not request this email, do not confirm the address. You can ignore this message.',
    failure: 'Auth: verification email delivery failed',
  },
  passwordReset: {
    path: '/reset-password',
    subject: 'Reset your Visual Cloud password',
    introduction: 'Use the link below to choose a new password for your Visual Cloud account.',
    lifetime: '30 minutes',
    notice: 'If you did not request a password reset, ignore this email. Your password will stay the same.',
    failure: 'Auth: password reset email delivery failed',
  },
};

export class VerificationMailer implements OnApplicationShutdown {
  private readonly pending = new Set<Promise<void>>();
  private readonly transport: EmailTransport;

  constructor(
    private readonly settings: AuthEnvironment,
    transport?: EmailTransport,
  ) {
    if (transport) {
      this.transport = transport;
    } else {
      const client = new SESv2Client({ region: settings.AUTH_SES_REGION, maxAttempts: 1 });
      this.transport = {
        send: (command) => client.send(command, { abortSignal: AbortSignal.timeout(deliveryTimeoutMs) }),
        destroy: () => client.destroy(),
      };
    }
  }

  deliver(email: string, token: string): void {
    this.enqueue('verification', email, token);
  }

  deliverPasswordReset(email: string, token: string): void {
    this.enqueue('passwordReset', email, token);
  }

  private enqueue(kind: keyof typeof messages, email: string, token: string): void {
    const task = this.send(kind, email, token).finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  private async send(kind: keyof typeof messages, email: string, token: string): Promise<void> {
    const message = messages[kind];
    let timer: NodeJS.Timeout | undefined;
    try {
      const url = new URL(message.path, this.settings.APP_ORIGIN);
      url.hash = 'token=' + token;
      const text = [
        message.introduction,
        url.href,
        `This link can be used once and expires in ${message.lifetime}.`,
        message.notice,
      ].join('\n\n');
      const command = new SendEmailCommand({
        FromEmailAddress: this.settings.AUTH_SES_FROM,
        Destination: { ToAddresses: [email] },
        Content: {
          Simple: {
            Subject: { Data: message.subject, Charset: 'UTF-8' },
            Body: { Text: { Data: text, Charset: 'UTF-8' } },
          },
        },
      });

      // Bound shutdown even if credential resolution or a custom transport stalls before an HTTP request.
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Delivery timeout')), deliveryTimeoutMs);
      });
      await Promise.race([this.transport.send(command), deadline]);
    } catch {
      console.error(message.failure);
    } finally {
      clearTimeout(timer);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.pending);
    this.transport.destroy?.();
  }
}
