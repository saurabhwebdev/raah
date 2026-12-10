import { randomUUID } from 'node:crypto';
import type { CallbackRequest, MessageCallback, MessagingProvider, SendResult, SmsProvider } from './types';

export interface Logger {
  log(line: string): void;
}

const defaultLogger: Logger = { log: (l) => console.log(l) };

export interface SentMessage {
  id: string;
  template: string;
  to: string;
  variables: Record<string, string>;
}

/** Dev/test adapter: logs and records messages. */
export class ConsoleMessagingProvider implements MessagingProvider {
  private readonly records: SentMessage[] = [];
  constructor(private readonly logger: Logger = defaultLogger) {}

  get sent(): SentMessage[] {
    return this.records.map((m) => ({ ...m, variables: { ...m.variables } }));
  }

  clear(): void {
    this.records.length = 0;
  }

  async send(template: string, to: string, variables: Record<string, string>): Promise<SendResult> {
    if (!template) throw new Error('template is required');
    if (!to) throw new Error('recipient is required');
    const id = `console-msg-${randomUUID()}`;
    this.records.push({ id, template, to, variables: { ...variables } });
    this.logger.log(`[messaging] ${template} -> ${to} ${JSON.stringify(variables)}`);
    return { id, status: 'sent' };
  }

  parseCallback(req: CallbackRequest): MessageCallback | null {
    const b = req.body;
    if (typeof b !== 'object' || b === null) return null;
    const { id, status } = b as { id?: unknown; status?: unknown };
    if (typeof id !== 'string' || !id) return null;
    if (!['queued', 'sent', 'delivered', 'read', 'failed'].includes(status as string)) return null;
    return { id, status: status as MessageCallback['status'], raw: b };
  }
}

export interface SentSms {
  id: string;
  to: string;
  body: string;
}

export class ConsoleSmsProvider implements SmsProvider {
  private readonly records: SentSms[] = [];
  /** DEV ONLY. Must never be honoured outside the console adapter, and the console adapters must not be selectable when NODE_ENV=production. */
  readonly fixedOtp: string;
  private readonly logger: Logger;

  constructor(opts: { logger?: Logger; fixedOtp?: string } = {}) {
    this.logger = opts.logger ?? defaultLogger;
    this.fixedOtp = opts.fixedOtp ?? '123456';
  }

  get sent(): SentSms[] {
    return this.records.map((m) => ({ ...m }));
  }

  clear(): void {
    this.records.length = 0;
  }

  async send(to: string, body: string): Promise<{ id: string }> {
    if (!to) throw new Error('recipient is required');
    if (!body) throw new Error('body is required');
    const id = `console-sms-${randomUUID()}`;
    this.records.push({ id, to, body });
    this.logger.log(`[sms] -> ${to}: ${body}`);
    return { id };
  }
}
