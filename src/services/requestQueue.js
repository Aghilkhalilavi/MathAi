// src/services/requestQueue.js
// ════════════════════════════════════════════════════════════════
// صف درخواست‌های AI با کنترل همزمانی
// برای ۵۰۰۰ کاربر همزمان بدون overload کردن Mistral
// ════════════════════════════════════════════════════════════════

export class AIRequestQueue {
  constructor({
    maxConcurrent = 8,    // حداکثر درخواست موازی به Mistral
    maxQueue      = 500,  // حداکثر انتظار در صف
    timeoutMs     = 120000, // timeout کل (شامل انتظار صف)
    retryDelay    = 500,
  } = {}) {
    this.maxConcurrent = maxConcurrent;
    this.maxQueue      = maxQueue;
    this.timeoutMs     = timeoutMs;
    this.retryDelay    = retryDelay;
    this.active  = 0;
    this.queue   = [];
    this.stats   = {
      processed: 0, rejected: 0, queued: 0,
      maxActiveEver: 0, maxQueueEver: 0,
      totalWaitMs: 0,
    };
  }

  // درخواست را به صف اضافه کن یا اجرا کن
  async run(fn) {
    if (this.active >= this.maxConcurrent && this.queue.length >= this.maxQueue) {
      this.stats.rejected++;
      return Promise.reject(new Error('سرور شلوغ است (صف پر). لطفاً چند لحظه صبر کنید.'));
    }

    return new Promise((resolve, reject) => {
      const enqueuedAt = Date.now();
      const deadline = enqueuedAt + this.timeoutMs;

      const task = { fn, resolve, reject, enqueuedAt, deadline };

      if (this.active < this.maxConcurrent) {
        this._execute(task);
      } else {
        this.queue.push(task);
        this.stats.queued++;
        this.stats.maxQueueEver = Math.max(this.stats.maxQueueEver, this.queue.length);
      }
    });
  }

  async _execute(task) {
    if (Date.now() > task.deadline) {
      task.reject(new Error('درخواست timeout شد در صف.'));
      this._next();
      return;
    }

    this.active++;
    this.stats.maxActiveEver = Math.max(this.stats.maxActiveEver, this.active);
    this.stats.totalWaitMs += Date.now() - task.enqueuedAt;

    try {
      const result = await task.fn();
      this.stats.processed++;
      task.resolve(result);
    } catch (err) {
      task.reject(err);
    } finally {
      this.active--;
      this._next();
    }
  }

  _next() {
    if (this.queue.length > 0 && this.active < this.maxConcurrent) {
      const next = this.queue.shift();
      this._execute(next);
    }
  }

  getStats() {
    return {
      ...this.stats,
      active:   this.active,
      queued:   this.queue.length,
      avgWaitMs: this.stats.processed > 0
        ? Math.round(this.stats.totalWaitMs / this.stats.processed)
        : 0,
    };
  }

  status() {
    return {
      active: this.active,
      queued: this.queue.length,
      capacity: this.maxConcurrent,
      queueCapacity: this.maxQueue,
      load: Math.round((this.active / this.maxConcurrent) * 100),
    };
  }
}

// ── Token Budget Tracker ──────────────────────────────────────
export class TokenBudget {
  constructor({
    dailyTokenLimit  = 5_000_000,  // 5M tokens/day
    monthlyTokenLimit = 100_000_000, // 100M tokens/month
    alertAtPercent   = 80,
    costPerMInput    = 0.003,   // $3/1M (Mistral Large)
    costPerMOutput   = 0.009,   // $9/1M
  } = {}) {
    this.limits = { daily: dailyTokenLimit, monthly: monthlyTokenLimit };
    this.alertAt = alertAtPercent;
    this.pricing = { input: costPerMInput/1_000_000, output: costPerMOutput/1_000_000 };
    this.daily   = { input: 0, output: 0, total: 0, cost: 0, date: this._today() };
    this.monthly = { input: 0, output: 0, total: 0, cost: 0, month: this._month() };
    this.allTime  = { input: 0, output: 0, total: 0, cost: 0 };
    this.alerts   = [];
  }

  track(promptTokens = 0, completionTokens = 0) {
    const totalTokens = promptTokens + completionTokens;
    const cost = (promptTokens * this.pricing.input) + (completionTokens * this.pricing.output);

    // Reset if new day/month
    if (this.daily.date !== this._today()) {
      this.daily = { input:0, output:0, total:0, cost:0, date: this._today() };
    }
    if (this.monthly.month !== this._month()) {
      this.monthly = { input:0, output:0, total:0, cost:0, month: this._month() };
    }

    for (const bucket of [this.daily, this.monthly, this.allTime]) {
      bucket.input  += promptTokens;
      bucket.output += completionTokens;
      bucket.total  += totalTokens;
      bucket.cost   += cost;
    }

    // Check alerts
    const dailyPct = (this.daily.total / this.limits.daily) * 100;
    const monthlyPct = (this.monthly.total / this.limits.monthly) * 100;

    if (dailyPct >= this.alertAt && !this.alerts.includes('daily_'+this._today())) {
      this.alerts.push('daily_'+this._today());
      console.warn(`⚠️  [TokenBudget] Daily usage at ${dailyPct.toFixed(0)}% (${this.daily.total.toLocaleString()} / ${this.limits.daily.toLocaleString()})`);
    }
    // Check BEFORE adding tokens: if we were already over limit from previous call, throw
    if (this._budgetExceeded) {
      const err = this._budgetExceeded;
      this._budgetExceeded = null;
      throw err;
    }
    // After adding: check if now over limit, mark for next call
    if (this.daily.total >= this.limits.daily) {
      const err = new Error('سقف توکن روزانه به پایان رسید. فردا دوباره تلاش کنید.');
      err.code = 'DAILY_LIMIT_EXCEEDED';
      this._budgetExceeded = err;
      // Don't throw now — throw on the next AI call to avoid blocking current response
    }

    return { promptTokens, completionTokens, totalTokens, cost };
  }

  canSolve(estimatedTokens = 4000) {
    if (this._budgetExceeded) return false;
    const remaining = this.limits.daily - this.daily.total;
    return remaining >= estimatedTokens;
  }

  report() {
    return {
      daily: {
        used: this.daily.total,
        limit: this.limits.daily,
        pct: Math.round(this.daily.total/this.limits.daily*100),
        costUSD: Math.round(this.daily.cost * 1000000) / 1000000, // 6 decimal places
        remaining: this.limits.daily - this.daily.total,
      },
      monthly: {
        used: this.monthly.total,
        limit: this.limits.monthly,
        pct: Math.round(this.monthly.total/this.limits.monthly*100),
        costUSD: Math.round(this.monthly.cost * 1000000) / 1000000,
      },
      allTime: {
        total: this.allTime.total,
        costUSD: +this.allTime.cost.toFixed(4),
        avgPerQuery: 0, // calculated externally
      },
    };
  }

  _today() { return new Date().toISOString().slice(0,10); }
  _month() { return new Date().toISOString().slice(0,7); }
}
