// src/context/academicSearch.js
// ════════════════════════════════════════════════════════════════
// MathContextEngine — جستجوی آکادمیک موازی
// منابع: arXiv، Wikipedia، MathWorld، Semantic Scholar، nLab
// ════════════════════════════════════════════════════════════════
import { recognizeTopic, getSearchSources } from '../domains/topicRecognizer.js';

export class MathContextEngine {
  constructor({
    timeout = 10000,
    maxPapers = 3,
    enabled = true,
    useSemanticScholar = true,
    useOpenAlex = true,
  } = {}) {
    this.timeout  = timeout;
    this.maxPapers = maxPapers;
    this.enabled   = enabled;
    // پیدا شد ۲۰۲۶-۰۹-۰۶: قبلاً این دو فلگ گرفته می‌شدن ولی هیچ‌جا ذخیره/
    // استفاده نمی‌شدن — یعنی «Semantic Scholar/OpenAlex» فقط توی کامنتِ
    // بالایِ فایل ادعا شده بودن، هیچ فچِ واقعی‌ای وجود نداشت
    this.useSemanticScholar = useSemanticScholar;
    this.useOpenAlex = useOpenAlex;
    this.cache     = new Map();
    this.stats     = { calls: 0, hits: 0, misses: 0, errors: 0 };
  }

  async enrichQuery(query) {
    if (!this.enabled) return null;
    this.stats.calls++;

    // Recognize topic for targeted search
    const topic = recognizeTopic(query);

    // Cache key based on query keywords
    const cacheKey = query.toLowerCase().replace(/\s+/g, '_').substring(0, 80);
    if (this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey);
      if (Date.now() - cached.ts < 3600000) {
        this.stats.hits++;
        return { ...cached.data, fromCache: true };
      }
    }

    // Fetch sources in parallel — پیدا شد ۲۰۲۶-۰۹-۰۶: قبلاً اینجا فقط سه‌تایِ
    // اول (بدونِ توجه به این‌که کدومشون واقعاً پیاده‌سازی شدن) گرفته می‌شد
    // (`.slice(0,3)`)؛ چون getSearchSources با MathStackExchange/Wikipedia/
    // arXiv شروع می‌شه و _fetchSource فقط Wikipedia/arXiv/MathWorld رو
    // می‌فهمه، MathWorld (که واقعاً پیاده‌سازی شده، فقط جایگاهش چهارمه) هیچ‌وقت
    // اجرا نمی‌شد. حالا اول فقط منابعی که واقعاً یه fetch-handler دارن نگه
    // داشته می‌شن (و Semantic Scholar/OpenAlex طبقِ فلگ‌هایِ سازنده فیلتر
    // می‌شن)، بعد همه‌شون موازی fetch می‌شن — نه فقط سه‌تایِ اول
    const HANDLED_SOURCES = new Set(['Wikipedia', 'arXiv', 'MathWorld', 'SemanticScholar', 'OpenAlex']);
    const allSources = topic ? getSearchSources(topic) : [];
    const sources = allSources.filter(s => HANDLED_SOURCES.has(s.name)
      && (s.name !== 'SemanticScholar' || this.useSemanticScholar)
      && (s.name !== 'OpenAlex' || this.useOpenAlex));
    const fetches  = sources.map(s => this._fetchSource(s, topic, query));
    const results  = await Promise.allSettled(fetches);
    const pieces   = results
      .filter(r => r.status === 'fulfilled' && r.value)
      .map(r => r.value);

    if (!pieces.length) {
      this.stats.misses++;
      return null;
    }

    this.stats.hits++;
    const contextData = {
      topic: topic?.nameFa || null,
      context: this._buildContext(topic, pieces, query),
      topicNameFa: topic?.nameFa,
      topicNameEn: topic?.nameEn,
      domain: topic?.domain,
      books: topic?.books || [],
      sources: pieces,
    };

    this.cache.set(cacheKey, { data: contextData, ts: Date.now() });
    return contextData;
  }

  async _fetchSource(source, topic, query) {
    const ctrl = new AbortController();
    const tid  = setTimeout(() => ctrl.abort(), this.timeout);
    try {
      switch (source.name) {
        case 'Wikipedia':        return await this._fetchWiki(source, topic, query, ctrl.signal);
        case 'arXiv':            return await this._fetchArxiv(source, topic, query, ctrl.signal);
        case 'MathWorld':        return this._getMathWorldDef(topic);
        case 'SemanticScholar':  return await this._fetchSemanticScholar(source, topic, query, ctrl.signal);
        case 'OpenAlex':         return await this._fetchOpenAlex(source, topic, query, ctrl.signal);
        default:          return null;
      }
    } catch { return null; }
    finally { clearTimeout(tid); }
  }

  async _fetchWiki(source, topic, query, signal) {
    if (!source.url) return null;
    const res = await fetch(source.url, { signal, headers: { 'User-Agent': 'MathSolverAI/2.0' } });
    if (!res.ok) return null;
    const data = await res.json();
    const items = data.query?.search || [];
    if (!items.length) return null;
    return {
      source: 'Wikipedia',
      title: items[0].title,
      content: items[0].snippet?.replace(/<[^>]+>/g, '').substring(0, 400) || '',
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(items[0].title)}`,
    };
  }

  async _fetchArxiv(source, topic, query, signal) {
    if (!source.url) return null;
    const res = await fetch(source.url, { signal, headers: { 'User-Agent': 'MathSolverAI/2.0' } });
    if (!res.ok) return null;
    const xml = await res.text();
    const titles = [...xml.matchAll(/<title>([\s\S]*?)<\/title>/g)]
      .slice(1, 4)
      .map(m => m[1].replace(/\s+/g, ' ').trim());
    if (!titles.length) return null;
    return {
      source: 'arXiv',
      content: `Recent papers: ${titles.join(' | ')}`,
      papers: titles,
    };
  }

  // Semantic Scholar — رایگان، بدونِ کلید (فقط برایِ سهمیه‌ی بالاتر کلید
  // اختیاریه، که اینجا لازم نداریم چون حجمِ درخواست کمه)
  async _fetchSemanticScholar(source, topic, query, signal) {
    if (!source.url) return null;
    const res = await fetch(source.url, { signal, headers: { 'User-Agent': 'MathSolverAI/2.0' } });
    if (!res.ok) return null;
    const data = await res.json();
    const items = data.data || [];
    if (!items.length) return null;
    const titles = items.map(p => p.title).filter(Boolean).slice(0, this.maxPapers);
    if (!titles.length) return null;
    return {
      source: 'SemanticScholar',
      content: `Related papers: ${titles.join(' | ')}`,
      papers: titles,
    };
  }

  // OpenAlex — کاملاً باز، بدونِ کلید؛ mailto (اگه ADMIN_EMAIL ست شده باشه)
  // توسطِ topicRecognizer.getSearchSources به URL اضافه شده («polite pool»)
  async _fetchOpenAlex(source, topic, query, signal) {
    if (!source.url) return null;
    const res = await fetch(source.url, { signal, headers: { 'User-Agent': 'MathSolverAI/2.0' } });
    if (!res.ok) return null;
    const data = await res.json();
    const items = data.results || [];
    if (!items.length) return null;
    const titles = items.map(w => w.title || w.display_name).filter(Boolean).slice(0, this.maxPapers);
    if (!titles.length) return null;
    return {
      source: 'OpenAlex',
      content: `Related works: ${titles.join(' | ')}`,
      papers: titles,
    };
  }

  _getMathWorldDef(topic) {
    if (!topic) return null;
    const DEFS = {
      riemannian:     'Riemannian manifold (M,g): smooth manifold with positive-definite metric tensor. Geodesics = locally shortest paths. Gauss-Bonnet: ∫K dA = 2πχ(M). Ricci curvature = trace of Riemann tensor.',
      manifolds:      'Smooth manifold: topological space with maximal smooth atlas. Tangent space TₓM via equivalence of curves. Differential forms ΩP(M). de Rham cohomology HᵖdR(M) = ker(d)/im(d).',
      holomorphic:    'Holomorphic f: ℂ→ℂ at z₀ if complex derivative exists. Equiv: Cauchy-Riemann ∂u/∂x=∂v/∂y, ∂u/∂y=-∂v/∂x. Power series. Cauchy: ∮f dz=0. Residue: ∮f dz=2πi Σ Res.',
      group_theory:   'Group (G,·): closure, associativity, identity, inverses. Lagrange: |H| divides |G|. Sylow: subgroup of order pᵏ. Isomorphism: G/ker(φ)≅im(φ). Classification of finite simple groups.',
      fourier:        'Fourier series: f(x)=Σcₙeⁱⁿˣ, cₙ=(1/2π)∫f·e⁻ⁱⁿˣ. Parseval: Σ|cₙ|²=‖f‖²/2π. Transform: f̂(ξ)=∫f·e⁻²πⁱˣᵉ. Convolution theorem: (f*g)̂=f̂·ĝ.',
      lebesgue:       'Lebesgue integral: ∫f dμ as supremum over simple functions. MCT: fₙ↗f → ∫fₙ→∫f. DCT: |fₙ|≤g ∈ L¹, fₙ→f → ∫fₙ→∫f. Fubini: double integral = iterated integral for L¹.',
      stochastic_proc:'Brownian motion Bₜ: B₀=0, independent increments, Bₜ-Bₛ~N(0,t-s), continuous paths. Martingale: E[Mₜ|ℱₛ]=Mₛ. Itô: df(Bₜ)=f\'dBₜ+½f\'\'dt.',
      linear_ode:     'Linear ODE y⁽ⁿ⁾+...+a₀y=f(x). Homogeneous: char eq rⁿ+...=0. Repeated root r (mult m): xᵏeʳˣ for k=0,...,m-1. Variation of parameters for particular solution.',
      convex:         'Convex set: λx+(1-λ)y∈C. Separating hyperplane. Strong duality (Slater): feasible interior → duality gap=0. KKT: stationarity, primal/dual feasibility, complementary slackness.',
      modular:        'a≡b(mod n): n|a-b. Fermat: aᵖ⁻¹≡1(mod p). Euler: aᵠ⁽ⁿ⁾≡1(mod n). CRT: coprime moduli → unique solution. Primitive root. LTE: vₚ(aⁿ-bⁿ)=vₚ(a-b)+vₚ(n).',
      triangle_geo:   'Circumcircle R=abc/4K. Incircle r=K/s. Euler line: O,G,H collinear OG:GH=1:2. Nine-point circle, radius R/2. Ptolemy: AC·BD=AB·CD+BC·AD. Power of a point.',
      black_scholes:  'BS PDE: ∂C/∂t+½σ²S²∂²C/∂S²+rS∂C/∂S-rC=0. Call: C=SN(d₁)-Ke⁻ʳᵀN(d₂). d₁=(ln(S/K)+(r+σ²/2)T)/σ√T. Greeks: Δ=N(d₁), Γ=∂²C/∂S², θ=∂C/∂t.',
    };
    const key = topic.subtopicId || topic.topicId;
    const def = DEFS[key] || DEFS[topic.topicId?.split('_')[0]];
    if (!def) return null;
    return { source: 'MathWorld', content: def, url: `https://mathworld.wolfram.com/${topic.nameEn?.split(' ').join('')}.html` };
  }

  _buildContext(topic, sources, query) {
    const lines = [];
    if (topic) {
      lines.push(`Topic: ${topic.nameFa} (${topic.nameEn})`);
      if (topic.books?.length) lines.push(`References: ${topic.books.slice(0,2).join(' | ')}`);
    }
    for (const s of sources.filter(Boolean)) {
      if (s.content) lines.push(`[${s.source}] ${s.content.substring(0, 300)}`);
    }
    return lines.join('\n');
  }

  getStats() { return { ...this.stats, cacheSize: this.cache.size }; }
}

export default MathContextEngine;
