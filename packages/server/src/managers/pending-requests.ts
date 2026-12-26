export class PendingRequests<Value> {
  private pending = new Map<string, (value: Value | null) => void>();

  waitFor(requestId: string, timeoutMs: number): Promise<Value | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.resolve(requestId, null), timeoutMs);
      this.pending.set(requestId, (value) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve(value);
      });
    });
  }

  resolve(requestId: string, value: Value | null): void {
    this.pending.get(requestId)?.(value);
  }

  resolveAll(value: Value | null): void {
    for (const finish of this.pending.values()) finish(value);
  }
}
