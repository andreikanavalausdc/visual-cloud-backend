const windowMs = 60_000;
const attemptsPerClient = 5;
const attemptsPerWindow = 20;

export class RegistrationRateLimit {
  private readonly clients = new Map<string, number>();
  private deadline = 0;
  private total = 0;

  reserve(client: string, now = performance.now()): number {
    if (now >= this.deadline) {
      this.clients.clear();
      this.deadline = now + windowMs;
      this.total = 0;
    }
    const count = this.clients.get(client) ?? 0;
    if (count >= attemptsPerClient || this.total >= attemptsPerWindow) {
      return Math.ceil((this.deadline - now) / 1000);
    }
    this.clients.set(client, count + 1);
    this.total += 1;
    return 0;
  }
}
