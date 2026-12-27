import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import type { OnApplicationShutdown } from '@nestjs/common';

import type { AuthEnvironment } from '../../configs/schema.config';

export interface EmailTransport {
  send(command: SendEmailCommand): Promise<unknown>;
  destroy?(): void;
}

const deliveryTimeoutMs = 8_000;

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
    const task = this.send(email, token).finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  private async send(email: string, token: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const url = new URL('/verify-email', this.settings.APP_ORIGIN);
      url.hash = 'token=' + token;
      const text = [
        'Confirm your email address for Visual Cloud using the link below.',
        url.href,
        'This link can be used once and expires in 24 hours.',
        'If you did not request this email, do not confirm the address. You can ignore this message.',
      ].join('\n\n');
      const command = new SendEmailCommand({
        FromEmailAddress: this.settings.AUTH_SES_FROM,
        Destination: { ToAddresses: [email] },
        Content: {
          Simple: {
            Subject: { Data: 'Confirm your Visual Cloud email address', Charset: 'UTF-8' },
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
      console.error('Auth: verification email delivery failed');
    } finally {
      clearTimeout(timer);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.pending);
    this.transport.destroy?.();
  }
}
