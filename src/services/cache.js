// src/services/cache.js
// In-memory LRU response cache with TTL (ported from Python ResponseCache)

export class ResponseCache {
  constructor(maxSize = 500, ttlDays = 30) {
    this.maxSize = maxSize;
    this.ttlMs = ttlDays * 24 * 60 * 60 * 1000;
    /** @type {Map<string, {value: string, expiresAt: number}>} */
    this.store = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (this.ttlMs === 0 || Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    // LRU: re-insert to move to end
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlSeconds = null) {
    const ttlMs = ttlSeconds ? ttlSeconds * 1000 : this.ttlMs;
    // Evict oldest if full
    if (this.store.size >= this.maxSize && !this.store.has(key)) {
      const oldest = this.store.keys().next().value;
      this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  delete(key) {
    this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }

  get size() {
    return this.store.size;
  }
}

// -------------------------------------------------------
// Per-user rate limiter (sliding window, in-memory)
// -------------------------------------------------------
export class RateLimiter {
  constructor(limit = 20, windowSeconds = 60) {
    this.limit = limit;
    this.windowMs = windowSeconds * 1000;
    /** @type {Map<string, number[]>} */
    this.store = new Map();
  }

  check(userId) {
    const now = Date.now();
    const key = String(userId);
    const timestamps = (this.store.get(key) ?? []).filter(t => now - t < this.windowMs);

    if (timestamps.length >= this.limit) {
      const waitMs = this.windowMs - (now - timestamps[0]);
      return { allowed: false, waitSeconds: Math.ceil(waitMs / 1000) };
    }

    timestamps.push(now);
    this.store.set(key, timestamps);
    return { allowed: true, waitSeconds: 0 };
  }
}
export { ResponseCache as Cache };
