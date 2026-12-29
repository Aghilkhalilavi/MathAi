// src/services/webSearchService.js
// ════════════════════════════════════════════════════════════════
// سرویس جستجوی اینترنت برای موضوعات ریاضی

// Node.js 18+ has built-in fetch; for older versions use node-fetch
// Node 18+ has built-in fetch; use it directly
const safeFetch = typeof fetch === 'function' ? fetch : (...args) => Promise.reject(new Error('fetch not available - upgrade to Node 18+'));
// منابع: Wikipedia، arXiv، MathWorld، nLab، AoPS، DLMF، ProofWiki
// نتایج مستقیم به AI context داده می‌شود تا جواب دقیق‌تر شود
// ════════════════════════════════════════════════════════════════
import { recognizeTopic, getSearchSources } from '../domains/topicRecognizer.js';
import { TYPE_TO_KEYWORDS } from '../teaching/curriculum.js';

const TIMEOUT = 8000; // 8 ثانیه برای هر request

// topicRecognizer.js فقط موضوعات پیشرفته/پژوهشی را پوشش می‌دهد (هندسه دیفرانسیل،
// جبر همولوژیک، فضاهای سوبولف، ...) — چیزهای پایه‌ای مثل «مشتق»/«انتگرال»/«معادله
// درجه دو» اصلاً در آن نیستند، پس recognizeTopic برای اکثر سوالات واقعی کاربران
// null برمی‌گرداند و جستجوی StackExchange/Wikipedia هیچ‌وقت اجرا نمی‌شود. این تابع
// از خروجی classifier محلی (که همان بلوک derivative/integral/equation/... را پوشش
// می‌دهد) یک topic ساختگیِ حداقلی می‌سازد تا حداقل جستجوی StackExchange کار کند
function buildFallbackTopic(analysisResult) {
  const type = analysisResult?.type;
  const keywords = type && TYPE_TO_KEYWORDS[type];
  if (!keywords) return null;
  const [fa, en] = keywords;
  // «انتگرال»/«معادله» به‌تنهایی برای جستجوی StackExchange خیلی کلی است و نتایج
  // نامرتبط برمی‌گرداند — زیرنوع (مثلاً chain_rule, by_parts, quadratic) که از
  // classifier محلی می‌آید، وقتی به عبارت طبیعی تبدیل شود، جستجو را دقیق‌تر می‌کند
  const subtype = analysisResult?.subtype;
  const subtypePhrase = subtype && subtype !== 'general' && subtype !== 'basic'
    ? subtype.replace(/_/g, ' ')
    : null;
  const searchTerm = subtypePhrase ? `${subtypePhrase} ${en}` : en;
  return {
    topicId: type,
    subtopicId: subtype || null,
    nameFa: fa,
    nameEn: en,
    domain: null,
    searchTerms: [searchTerm],
    arxivCats: undefined,
    books: [],
    score: 0,
    topic: { fa, en, searchTerms: [searchTerm] },
    subtopic: subtypePhrase ? { fa, en: searchTerm } : null,
  };
}

export class WebSearchService {
  constructor(opts = {}) {
    this.enabled = opts.enabled !== false;
    this.maxSources = opts.maxSources || 4;
    this.timeout = opts.timeout || TIMEOUT;
    this.cache = new Map(); // cache نتایج برای ۱ ساعت
    this.stats = { calls: 0, hits: 0, misses: 0, errors: 0, topicsFound: 0 };
  }

  // ── متد اصلی: دریافت context از اینترنت برای یک سوال ──────
  async getContext(query, analysisResult = null) {
    if (!this.enabled) return null;
    this.stats.calls++;

    // شناخت موضوع دقیق — اگر topicRecognizer (فقط موضوعات پیشرفته) چیزی نشناخت،
    // از نوع classifier محلی (derivative/integral/equation/...) برای سوالات پایه‌ای
    // که اکثریت واقعی کاربران هستند fallback می‌کنیم
    const topic = recognizeTopic(query) || buildFallbackTopic(analysisResult);
    if (!topic) {
      this.stats.misses++;
      return null;
    }
    this.stats.topicsFound++;

    // Cache check
    const cacheKey = `${topic.topicId}:${topic.subtopicId || ''}`;
    if (this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey);
      if (Date.now() - cached.ts < 3600000) { // 1 hour
        this.stats.hits++;
        return { ...cached.data, fromCache: true, topic };
      }
    }

    // جستجو در منابع موازی
    const sources = getSearchSources(topic).slice(0, this.maxSources);
    const results = await Promise.allSettled(
      sources.map(s => this._fetchSource(s, topic))
    );

    const contextPieces = [];
    for (const result of results) {
      if (result.status === 'fulfilled' && result.value) {
        contextPieces.push(result.value);
      }
    }

    if (contextPieces.length === 0) {
      this.stats.errors++;
      return { topic, context: null, books: topic.books || [] };
    }

    this.stats.hits++;

    const contextData = {
      topic,
      topicNameFa: topic.nameFa,
      topicNameEn: topic.nameEn,
      domain: topic.domain,
      books: topic.books || [],
      sources: contextPieces,
      context: this._buildContextString(topic, contextPieces),
      searchedAt: new Date().toISOString(),
    };

    // Cache ذخیره
    this.cache.set(cacheKey, { data: contextData, ts: Date.now() });
    return contextData;
  }

  // ── fetch هر source ──────────────────────────────────────────
  async _fetchSource(source, topic) {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), this.timeout);

    try {
      switch (source.name) {
        case 'MathStackExchange': return await this._fetchMathStackExchange(source, topic, ctrl.signal);
        case 'Wikipedia':     return await this._fetchWikipedia(source, topic, ctrl.signal);
        case 'arXiv':         return await this._fetchArxiv(source, topic, ctrl.signal);
        case 'MathWorld':     return await this._fetchMathWorld(source, topic, ctrl.signal);
        case 'nLab':          return await this._fetchNLab(source, topic, ctrl.signal);
        case 'AoPS':          return await this._fetchAoPS(source, topic, ctrl.signal);
        case 'ProofWiki':     return await this._fetchProofWiki(source, topic, ctrl.signal);
        default:              return null;
      }
    } catch (e) {
      if (e.name === 'AbortError') return null;
      console.warn(`[WebSearch] ${source.name} error:`, e.message.substring(0, 60));
      return null;
    } finally {
      clearTimeout(tid);
    }
  }

  // ── Math StackExchange (Stack Exchange API, no key needed at low volume) ──
  async _fetchMathStackExchange(source, topic, signal) {
    const res = await safeFetch(source.url, { signal, headers: { 'User-Agent': 'MathSolverBot/1.0' } });
    if (!res.ok) return null;
    const data = await res.json();
    const questions = (data.items || []).filter(q => q.accepted_answer_id).slice(0, 2);
    if (!questions.length) return null;

    // Fetch the accepted answer body for the top-ranked question
    const top = questions[0];
    let acceptedBody = '';
    try {
      const aUrl = `https://api.stackexchange.com/2.3/answers/${top.accepted_answer_id}?order=desc&sort=votes&site=math&filter=withbody`;
      const ar = await safeFetch(aUrl, { signal, headers: { 'User-Agent': 'MathSolverBot/1.0' } });
      if (ar.ok) {
        const ad = await ar.json();
        const body = ad.items?.[0]?.body || '';
        acceptedBody = body.replace(/<[^>]+>/g, ' ').replace(/&gt;/g, '>').replace(/&lt;/g, '<')
          .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().substring(0, 800);
      }
    } catch { /* fall back to titles only */ }

    const otherTitles = questions.slice(1).map(q => `• ${q.title}`).join('\n');
    const content = [
      `Q: ${top.title}`,
      acceptedBody ? `Accepted answer idea: ${acceptedBody}` : '',
      otherTitles ? `Related questions:\n${otherTitles}` : '',
    ].filter(Boolean).join('\n');

    return {
      source: 'MathStackExchange',
      type: 'qa_forum',
      content,
      url: top.link,
    };
  }

  // ── Wikipedia API ─────────────────────────────────────────────
  async _fetchWikipedia(source, topic, signal) {
    const res = await safeFetch(source.url, { signal, headers: { 'User-Agent': 'MathSolverBot/1.0' } });
    if (!res.ok) return null;
    const data = await res.json();
    const results = data.query?.search?.slice(0, 2) || [];
    if (!results.length) return null;

    // Fetch extract برای نتیجه اول
    const title = results[0].pageid;
    const extractUrl = `https://en.wikipedia.org/w/api.php?action=query&pageids=${title}&prop=extracts&exintro=1&exsentences=5&format=json`;
    try {
      const er = await fetch(extractUrl, { signal, headers: { 'User-Agent': 'MathSolverBot/1.0' } });
      if (er.ok) {
        const ed = await er.json();
        const pages = ed.query?.pages || {};
        const page = Object.values(pages)[0];
        const extract = page?.extract?.replace(/<[^>]+>/g, '').substring(0, 600) || '';
        if (extract) {
          return {
            source: 'Wikipedia',
            type: 'encyclopedia',
            title: results[0].title,
            content: extract,
            url: `https://en.wikipedia.org/wiki/${encodeURIComponent(results[0].title)}`,
          };
        }
      }
    } catch {}

    return {
      source: 'Wikipedia',
      type: 'encyclopedia',
      title: results[0].title,
      content: results[0].snippet?.replace(/<[^>]+>/g, '').substring(0, 400) || '',
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(results[0].title)}`,
    };
  }

  // ── arXiv API ─────────────────────────────────────────────────
  async _fetchArxiv(source, topic, signal) {
    // Build targeted query
    const cats = topic.arxivCats?.length > 0
      ? `+AND+(${topic.arxivCats.map(c => `cat:${c}`).join('+OR+')})`
      : '';
    const termList = (topic.subtopic?.en || topic.topic.en || '').split(' ').slice(0, 3).join('+AND+');
    const url = `https://export.arxiv.org/api/query?search_query=ti:${encodeURIComponent(termList)}${cats}&max_results=3&sortBy=relevance&sortOrder=descending`;

    const res = await safeFetch(url, { signal, headers: { 'User-Agent': 'MathSolverBot/1.0' } });
    if (!res.ok) return null;
    const xml = await res.text();

    // Parse XML manually (no dependency)
    const entries = [];
    const entryMatches = xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g);
    for (const match of entryMatches) {
      const entry = match[1];
      const title = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.replace(/\s+/g, ' ').trim() || '';
      const summary = entry.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.replace(/\s+/g, ' ').trim().substring(0, 300) || '';
      const id = entry.match(/<id>(.*?)<\/id>/)?.[1]?.trim() || '';
      const authors = [...entry.matchAll(/<name>(.*?)<\/name>/g)].slice(0, 2).map(m => m[1]).join(', ');
      if (title) entries.push({ title, summary, id, authors });
    }

    if (!entries.length) return null;
    return {
      source: 'arXiv',
      type: 'research_papers',
      papers: entries.slice(0, 2),
      content: entries.map(e => `• "${e.title}" — ${e.authors}: ${e.summary}`).join('\n'),
    };
  }

  // ── MathWorld (Wolfram) ───────────────────────────────────────
  async _fetchMathWorld(source, topic, signal) {
    // MathWorld doesn't have a public API - use static definitions
    const key = (topic.subtopic?.en || topic.topic.en || '').toLowerCase().replace(/\s+/g, '_');
    const mathworldDefs = MATHWORLD_DEFINITIONS[key] || MATHWORLD_DEFINITIONS[topic.topicId];
    if (mathworldDefs) {
      return {
        source: 'MathWorld',
        type: 'reference',
        content: mathworldDefs,
        url: `https://mathworld.wolfram.com/${(topic.subtopic?.en || topic.topic.en || '').split(' ').join('')}.html`,
      };
    }
    return null;
  }

  // ── nLab ─────────────────────────────────────────────────────
  async _fetchNLab(source, topic, signal) {
    const url = `https://ncatlab.org/nlab/search?query=${encodeURIComponent(topic.subtopic?.en || topic.topic.en || '')}`;
    const res = await safeFetch(url, { signal, headers: { 'User-Agent': 'MathSolverBot/1.0' } });
    if (!res.ok) return null;
    // Just return the URL as reference — content parsing is complex
    return {
      source: 'nLab',
      type: 'formal_math',
      content: `nLab entry: ${topic.subtopic?.en || topic.topic.en} — formal categorical/homotopy theory treatment`,
      url,
    };
  }

  // ── AoPS ─────────────────────────────────────────────────────
  async _fetchAoPS(source, topic, signal) {
    if (topic.domain !== 'olympiad') return null;
    const url = `https://artofproblemsolving.com/wiki/index.php/${encodeURIComponent((topic.subtopic?.en || topic.topic.en || '').split(' ').join('_'))}`;
    return {
      source: 'AoPS',
      type: 'olympiad_wiki',
      content: `AoPS Wiki: ${topic.nameFa} — مسائل رقابتی، تکنیک‌ها و اثبات‌های المپیاد`,
      url,
    };
  }

  // ── ProofWiki ─────────────────────────────────────────────────
  async _fetchProofWiki(source, topic, signal) {
    const url = `https://proofwiki.org/wiki/${encodeURIComponent((topic.subtopic?.en || topic.topic.en || '').split(' ').join('_'))}`;
    const res = await safeFetch(url, { signal, headers: { 'User-Agent': 'MathSolverBot/1.0' } });
    if (!res.ok) return null;
    const html = await res.text();
    const content = html.match(/<div[^>]*class="mw-parser-output"[^>]*>([\s\S]*?)<\/div>/)?.[1]
      ?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().substring(0, 500) || '';
    if (!content) return null;
    return { source: 'ProofWiki', type: 'proof', content, url };
  }

  // ── ساخت context string برای AI ──────────────────────────────
  _buildContextString(topic, sources) {
    const lines = [];
    lines.push(`## WEB SEARCH RESULTS for "${topic.nameFa}" (${topic.nameEn})`);
    lines.push(`Domain: ${topic.domain} | Topic: ${topic.topicId}/${topic.subtopicId || 'general'}`);
    lines.push('');

    for (const src of sources) {
      if (!src?.content) continue;
      lines.push(`### From ${src.source} [${src.type}]:`);
      lines.push(src.content.substring(0, 500));
      if (src.url) lines.push(`Source: ${src.url}`);
      if (src.papers) {
        lines.push('Related papers:');
        src.papers.forEach(p => lines.push(`  • ${p.title}`));
      }
      lines.push('');
    }

    if (topic.books?.length > 0) {
      lines.push('### Recommended References:');
      topic.books.forEach(b => lines.push(`  📚 ${b}`));
    }

    return lines.join('\n');
  }

  getStats() { return { ...this.stats, cacheSize: this.cache.size }; }
}

// ── تعاریف MathWorld داخلی (بدون network) ────────────────────
const MATHWORLD_DEFINITIONS = {
  riemannian: `A Riemannian manifold (M,g) is a smooth manifold M with a Riemannian metric g — a symmetric positive definite (0,2)-tensor. Key concepts: geodesics (locally length-minimizing curves), curvature tensor R(X,Y)Z, Ricci curvature Ric, scalar curvature. Fundamental theorem: Levi-Civita connection (unique torsion-free metric-compatible connection). Gauss-Bonnet: ∫∫_M K dA = 2πχ(M).`,
  manifolds: `A smooth n-manifold is a topological space M with a maximal smooth atlas {(Uα, φα)}. Tangent space TₓM: equivalence classes of smooth curves. Cotangent space T*ₓM: dual. Differential forms ΩP(M): sections of ∧ᵖT*M. Exterior derivative d: Ωᵖ→Ωᵖ⁺¹ with d²=0. de Rham cohomology: HᵖdR(M) = ker(d)/im(d).`,
  holomorphic: `A function f:ℂ→ℂ is holomorphic at z₀ if lim_{h→0}(f(z₀+h)-f(z₀))/h exists. Equivalent: Cauchy-Riemann equations ∂u/∂x=∂v/∂y, ∂u/∂y=-∂v/∂x. Power series expansion: f(z)=Σaₙ(z-z₀)ⁿ. Cauchy's theorem: ∮_γ f(z)dz=0 for f holomorphic inside γ. Residue theorem: ∮ f dz = 2πi Σ Res(f,zₖ).`,
  measure_prob: `A probability space (Ω,ℱ,P) consists of sample space Ω, σ-algebra ℱ, probability measure P. Random variable X:Ω→ℝ is measurable. E[X]=∫X dP. SLLN: X̄ₙ→μ a.s. CLT: √n(X̄ₙ-μ)/σ→N(0,1). Radon-Nikodym: if ν≪μ then dν/dμ exists.`,
  group_theory: `A group (G,·) satisfies: closure, associativity, identity e, inverses. Lagrange: |H| divides |G|. Sylow: G has subgroup of order pᵏ where pᵏ||G|. Isomorphism theorems: G/ker(φ)≅im(φ). Simple groups: no proper normal subgroups. Classification of finite simple groups: cyclic, alternating Aₙ (n≥5), 16 families of Lie type, 26 sporadic.`,
  convex: `A set C is convex if x,y∈C ⟹ θx+(1-θ)y∈C. f convex iff epi(f) convex iff f(θx+(1-θ)y)≤θf(x)+(1-θ)f(y). Separating hyperplane theorem. Strong duality (Slater): if ∃ strictly feasible point, duality gap=0. KKT conditions: ∇f+Σλᵢ∇gᵢ+Σνⱼ∇hⱼ=0, λᵢgᵢ=0, λᵢ≥0.`,
  fourier: `Fourier series: f(x)=Σcₙe^{inx} with cₙ=(1/2π)∫f(x)e^{-inx}dx. Dirichlet conditions for convergence. Parseval: Σ|cₙ|²=(1/2π)∫|f|². Fourier transform: f̂(ξ)=∫f(x)e^{-2πiξx}dx. Inversion: f(x)=∫f̂(ξ)e^{2πiξx}dξ. Plancherel: ‖f‖₂=‖f̂‖₂. Convolution: (f*g)̂=f̂ĝ.`,
  lebesgue: `Lebesgue measure on ℝ: extends length to measurable sets. Measurable function: preimage of open sets is measurable. Lebesgue integral: ∫f dμ=sup{∫s dμ : s simple, s≤f}. Monotone convergence: fₙ↗f ⟹ ∫fₙ→∫f. Dominated convergence: |fₙ|≤g, fₙ→f ⟹ ∫fₙ→∫f. Fubini: ∫∫f dxdy=∫∫f dydx for integrable f.`,
  stochastic_proc: `Brownian motion Bₜ: B₀=0, independent increments, Bₜ-Bₛ~N(0,t-s), continuous paths. Martingale: E[Mₜ|ℱₛ]=Mₛ. Itô's lemma: df(Bₜ)=f'(Bₜ)dBₜ+½f''(Bₜ)dt. SDE: dXₜ=μ(Xₜ)dt+σ(Xₜ)dBₜ. Markov chain: P(Xₙ₊₁=j|X₀,...,Xₙ)=P(Xₙ₊₁=j|Xₙ). Stationary distribution π: πP=π.`,
  linear_ode: `Linear ODE: y⁽ⁿ⁾+aₙ₋₁y⁽ⁿ⁻¹⁾+...+a₀y=f(x). Homogeneous: characteristic equation rⁿ+...+a₀=0. If roots r₁,...,rₙ distinct: y=Σcᵢeʳⁱˣ. Repeated root r (mult m): eʳˣ,xeʳˣ,...,xᵐ⁻¹eʳˣ. Complex r=α±βi: eᵅˣcos(βx), eᵅˣsin(βx). Particular: undetermined coefficients or variation of parameters.`,
  nonlinear_ode: `Phase plane analysis for ẋ=f(x,y), ẏ=g(x,y). Equilibria: f=g=0. Linearization at (x*,y*): Jacobian J. Stable: Re(λ)<0. Unstable: Re(λ)>0. Center: Re(λ)=0. Lyapunov: V̇≤0 along trajectories ⟹ stable. Poincaré-Bendixson: bounded trajectory → equilibrium or limit cycle.`,
  modular: `Modular arithmetic: a≡b (mod n) iff n|a-b. Properties: closed under +,·. Fermat: aᵖ⁻¹≡1 (mod p) for prime p, gcd(a,p)=1. Euler: aᵠ⁽ⁿ⁾≡1 (mod n). CRT: if gcd(mᵢ,mⱼ)=1, unique solution mod Πmᵢ. Primitive root g: every a with gcd(a,p)=1 is power of g. LTE: vₚ(aⁿ-bⁿ)=vₚ(a-b)+vₚ(n) for p|a-b, p odd.`,
  triangle_geo: `Circumcircle R=abc/4K. Incircle r=K/s. Euler line: O,G,H collinear with OG:GH=1:2. Nine-point circle: midpoints, feet of altitudes, midpoints of AH,BH,CH — radius R/2. Simson line: P on circumcircle ⟺ feet of perpendiculars collinear. Ptolemy: AC·BD=AB·CD+BC·AD for cyclic ABCD.`,
  elliptic_curve: `Elliptic curve: y²=x³+ax+b (Δ=-16(4a³+27b²)≠0). Group law: P+Q=R by chord-tangent. Weierstrass form. Mordell-Weil: E(ℚ)≅ℤʳ⊕T (T finite). Hasse: |#E(𝔽ₚ)-(p+1)|≤2√p. ECDLP: given P,Q find n with Q=nP. Used in cryptography (ECC). BSD conjecture: rank = ord_{s=1} L(E,s).`,
  black_scholes: `Black-Scholes: dS=μS dt+σS dW. Risk-neutral: dS=rS dt+σS dW̃. Call price: C=S₀N(d₁)-Ke^{-rT}N(d₂). d₁=(ln(S₀/K)+(r+σ²/2)T)/(σ√T), d₂=d₁-σ√T. Greeks: Δ=∂C/∂S=N(d₁), Γ=∂²C/∂S², θ=∂C/∂t, Vega=∂C/∂σ. Put-call parity: C-P=S-Ke^{-rT}.`,
};

export default WebSearchService;
