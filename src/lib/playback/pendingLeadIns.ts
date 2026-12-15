/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export type LeadInRequest = { key: string; sidBytes: ArrayBuffer; songIndex: number; seconds: number };

/** Lead-ins waiting for the lead-in renderer, oldest first; a tune may wait with a short and a long one. */
export class PendingLeadIns {
  private readonly requests = new Map<string, LeadInRequest>();

  get size(): number {
    return this.requests.size;
  }

  add(request: LeadInRequest): void {
    this.requests.set(`${request.key}@${request.seconds}`, request);
  }

  /** The oldest request, taken off the queue. */
  take(): LeadInRequest | null {
    const next = this.requests.entries().next();
    if (next.done) return null;
    this.requests.delete(next.value[0]);
    return next.value[1];
  }

  /** Drop every request but those for `keys`. */
  retainOnly(keys: readonly string[]): void {
    for (const [id, request] of this.requests) if (!keys.includes(request.key)) this.requests.delete(id);
  }

  clear(): void {
    this.requests.clear();
  }
}
