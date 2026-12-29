(() => {
  const number = new Intl.NumberFormat('fa-IR');
  window.planCatalog = (async () => {
    try {
      const response = await fetch('/api/payment/plans', { signal: AbortSignal.timeout(10000) });
      const data = await response.json();
      if (!response.ok || !data.ok || !Array.isArray(data.plans)) return null;
      const plans = new Map(data.plans.map(plan => [plan.id, plan]));
      document.querySelectorAll('[data-catalog-plan]').forEach(card => {
        const plan = plans.get(card.dataset.catalogPlan);
        if (!plan) return;
        const price = card.querySelector('[data-plan-price]');
        const limit = card.querySelector('[data-plan-limit]');
        const pdf = card.querySelector('[data-plan-pdf]');
        const period = card.querySelector('[data-plan-period]');
        if (price) price.textContent = number.format(plan.price);
        if (limit) limit.textContent = number.format(plan.dailyLimit) + ' سؤال در روز';
        if (period && plan.durationDays) period.textContent = 'تومان / ' + number.format(plan.durationDays) + ' روز';
        if (!pdf) return;
        pdf.textContent = plan.pdfEnabled ? 'دانلود PDF' : 'بدون دانلود PDF';
        const row = pdf.closest('li');
        if (!row) return;
        row.classList.toggle('off', !plan.pdfEnabled);
        const icon = row.querySelector('i');
        if (icon) icon.className = plan.pdfEnabled ? 'bi bi-check-lg feature-check me-2' : 'bi bi-x-lg feature-cross me-2';
      });
      return plans;
    } catch {
      return null;
    }
  })();
})();