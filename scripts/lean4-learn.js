// scripts/lean4-learn.js
// ════════════════════════════════════════════════════════════════
// یادگیری از Lean 4 / Mathlib — استخراج قضایا و اثبات‌ها
// و یکپارچه‌سازی با پایگاه دانش ریاضی‌یار
//
// Lean 4 یک prover قضایای ریاضی است که:
//   ۱. قضایا را به صورت formal در type theory بیان می‌کند
//   ۲. از تاکتیک‌هایی مثل ring, linarith, simp, norm_num استفاده می‌کند
//   ۳. در Mathlib4 بیش از ۲۳۲,۰۰۰ قضیه formalized دارد
//
// این اسکریپت:
//   ۱. بانک غنی قضایا و اثبات‌های Lean4/Mathlib می‌سازد
//   ۲. آن‌ها را به فارسی + LaTeX ترجمه می‌کند
//   ۳. از AI می‌خواهد راه‌حل گام‌به‌گام بنویسد
//   ۴. در knowledge_base ذخیره می‌کند (با تگ lean4_source)
//
// اجرا:
//   node scripts/lean4-learn.js
//   node scripts/lean4-learn.js --count=200 --verify
//   node scripts/lean4-learn.js --tactic=ring    (فقط یک تاکتیک)
//   node scripts/lean4-learn.js --dry            (بدون API)
// ════════════════════════════════════════════════════════════════

import 'dotenv/config';
import { DatabaseManager, normalizeQueryKey } from '../src/database.js';
import { AIProcessor } from '../src/aiProcessor.js';
import { ResponseCache, RateLimiter } from '../src/services/cache.js';
import { MathSolverService } from '../src/services/mathSolver.js';

// ── CLI ──────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  })
);
const TARGET   = Number(args.count) || 500;
const CONC     = Number(args.concurrency) || 2;
const FILTER   = args.tactic || null;   // ring | linarith | simp | norm_num | omega | induction
const DRY      = !!args.dry;
const VERIFY   = !!args.verify;

// ════════════════════════════════════════════════════════════════
// LEAN 4 / MATHLIB — بانک قضایا و اثبات‌های اصلی
// هر آیتم شامل:
//   lean    : کد Lean 4 اصلی
//   fa      : ترجمه فارسی سوال
//   latex   : بیان ریاضی با LaTeX
//   tactic  : تاکتیک اصلی Lean 4 استفاده‌شده
//   cat     : دسته ریاضی
//   diff    : سطح سختی
//   source  : منبع (mathlib / lean4-core)
// ════════════════════════════════════════════════════════════════

const LEAN4_THEOREMS = [

  // ════════════════════════════════
  // TACTIC: ring — جبر چندجمله‌ای
  // ring تمام اتحادهای جبری را خودکار اثبات می‌کند
  // ════════════════════════════════
  {
    lean: `example (x y : ℝ) : (x + y)^2 = x^2 + 2*x*y + y^2 := by ring`,
    fa: `اثبات کن: (x + y)² = x² + 2xy + y²`,
    latex: `(x+y)^2 = x^2 + 2xy + y^2`,
    tactic: 'ring', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (x y : ℝ) : (x - y)^2 = x^2 - 2*x*y + y^2 := by ring`,
    fa: `اثبات کن: (x - y)² = x² - 2xy + y²`,
    latex: `(x-y)^2 = x^2 - 2xy + y^2`,
    tactic: 'ring', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (x y : ℝ) : (x + y) * (x - y) = x^2 - y^2 := by ring`,
    fa: `اثبات کن: (x+y)(x-y) = x² - y²  (فرمول مربع‌های تفاضل)`,
    latex: `(x+y)(x-y) = x^2 - y^2`,
    tactic: 'ring', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (a b c : ℝ) : (a + b + c)^2 = a^2 + b^2 + c^2 + 2*a*b + 2*b*c + 2*a*c := by ring`,
    fa: `اثبات کن: (a+b+c)² = a² + b² + c² + 2ab + 2bc + 2ac`,
    latex: `(a+b+c)^2 = a^2+b^2+c^2+2ab+2bc+2ac`,
    tactic: 'ring', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (x y : ℝ) : (x + y)^3 = x^3 + 3*x^2*y + 3*x*y^2 + y^3 := by ring`,
    fa: `اثبات کن: (x+y)³ = x³ + 3x²y + 3xy² + y³`,
    latex: `(x+y)^3 = x^3 + 3x^2y + 3xy^2 + y^3`,
    tactic: 'ring', cat: 'algebra', diff: 'intermediate', source: 'lean4-core',
  },
  {
    lean: `example (x : ℝ) : x^2 - 5*x + 6 = (x - 2) * (x - 3) := by ring`,
    fa: `اثبات کن: x² - 5x + 6 = (x-2)(x-3) — تجزیه به عوامل`,
    latex: `x^2 - 5x + 6 = (x-2)(x-3)`,
    tactic: 'ring', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (a b : ℝ) : a^3 - b^3 = (a - b) * (a^2 + a*b + b^2) := by ring`,
    fa: `اثبات کن: a³ - b³ = (a-b)(a² + ab + b²) — فرمول تفاضل مکعب‌ها`,
    latex: `a^3 - b^3 = (a-b)(a^2+ab+b^2)`,
    tactic: 'ring', cat: 'algebra', diff: 'intermediate', source: 'mathlib',
  },
  {
    lean: `example (a b : ℝ) : a^3 + b^3 = (a + b) * (a^2 - a*b + b^2) := by ring`,
    fa: `اثبات کن: a³ + b³ = (a+b)(a² - ab + b²) — فرمول جمع مکعب‌ها`,
    latex: `a^3 + b^3 = (a+b)(a^2-ab+b^2)`,
    tactic: 'ring', cat: 'algebra', diff: 'intermediate', source: 'mathlib',
  },

  // ════════════════════════════════
  // TACTIC: linarith — نامساوی‌های خطی
  // linarith اثبات‌های نامساوی خطی را خودکار می‌کند
  // ════════════════════════════════
  {
    lean: `example (x y : ℝ) (h1 : x > 0) (h2 : y > 0) : x + y > 0 := by linarith`,
    fa: `اثبات کن: اگر x > 0 و y > 0 باشد، آنگاه x + y > 0`,
    latex: `x > 0,\\ y > 0 \\implies x + y > 0`,
    tactic: 'linarith', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (a b : ℝ) : 2*a*b ≤ a^2 + b^2 := by nlinarith [sq_nonneg (a-b)]`,
    fa: `اثبات کن: 2ab ≤ a² + b² (نامساوی AM-GM برای دو عدد)`,
    latex: `2ab \\leq a^2 + b^2`,
    tactic: 'nlinarith', cat: 'algebra', diff: 'intermediate', source: 'mathlib',
  },
  {
    lean: `example (x : ℝ) : x^2 ≥ 0 := sq_nonneg x`,
    fa: `اثبات کن: برای هر عدد حقیقی x، داریم x² ≥ 0`,
    latex: `\\forall x \\in \\mathbb{R},\\ x^2 \\geq 0`,
    tactic: 'exact', cat: 'algebra', diff: 'beginner', source: 'mathlib',
  },
  {
    lean: `example (a b c : ℝ) (h1: a ≤ b) (h2: b ≤ c) : a ≤ c := by linarith`,
    fa: `اثبات کن: اگر a ≤ b و b ≤ c باشد، آنگاه a ≤ c (تعدی نامساوی)`,
    latex: `a \\leq b \\land b \\leq c \\implies a \\leq c`,
    tactic: 'linarith', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (x y : ℝ) : (x + y)^2 ≥ 0 := sq_nonneg _`,
    fa: `اثبات کن: (x+y)² ≥ 0 برای هر x و y حقیقی`,
    latex: `(x+y)^2 \\geq 0`,
    tactic: 'exact', cat: 'algebra', diff: 'beginner', source: 'mathlib',
  },
  {
    lean: `example (a b c : ℝ) (ha: 0<a) (hb: 0<b) (hc: 0<c) : a/b + b/c + c/a ≥ 3 := by\n  have h1 := sq_nonneg (a - b); nlinarith [mul_pos ha hb, mul_pos hb hc, mul_pos ha hc]`,
    fa: `اثبات کن: a/b + b/c + c/a ≥ 3 برای اعداد مثبت (نامساوی AM-GM سه‌تایی)`,
    latex: `\\frac{a}{b} + \\frac{b}{c} + \\frac{c}{a} \\geq 3`,
    tactic: 'nlinarith', cat: 'algebra', diff: 'advanced', source: 'mathlib',
  },

  // ════════════════════════════════
  // TACTIC: norm_num — محاسبات عددی
  // norm_num حقایق عددی را تأیید می‌کند
  // ════════════════════════════════
  {
    lean: `example : (2 : ℝ)^10 = 1024 := by norm_num`,
    fa: `اثبات کن: 2¹⁰ = 1024`,
    latex: `2^{10} = 1024`,
    tactic: 'norm_num', cat: 'number_theory', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example : Nat.Prime 97 := by norm_num`,
    fa: `اثبات کن: عدد 97 اول است`,
    latex: `97 \\text{ is prime}`,
    tactic: 'norm_num', cat: 'number_theory', diff: 'beginner', source: 'mathlib',
  },
  {
    lean: `example : (1 : ℚ)/3 + 1/6 = 1/2 := by norm_num`,
    fa: `اثبات کن: 1/3 + 1/6 = 1/2`,
    latex: `\\frac{1}{3} + \\frac{1}{6} = \\frac{1}{2}`,
    tactic: 'norm_num', cat: 'number_theory', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example : ¬ Nat.Prime 1 := by norm_num`,
    fa: `اثبات کن: عدد 1 اول نیست`,
    latex: `1 \\text{ is not prime}`,
    tactic: 'norm_num', cat: 'number_theory', diff: 'beginner', source: 'mathlib',
  },
  {
    lean: `example : Nat.gcd 48 36 = 12 := by norm_num`,
    fa: `اثبات کن: gcd(48, 36) = 12`,
    latex: `\\gcd(48, 36) = 12`,
    tactic: 'norm_num', cat: 'number_theory', diff: 'beginner', source: 'mathlib',
  },
  {
    lean: `example : (3 : ℝ) < Real.sqrt 10 := by\n  rw [show (3:ℝ) = Real.sqrt 9 from by norm_num]\n  exact Real.sqrt_lt_sqrt (by norm_num) (by norm_num)`,
    fa: `اثبات کن: 3 < √10`,
    latex: `3 < \\sqrt{10}`,
    tactic: 'norm_num', cat: 'number_theory', diff: 'intermediate', source: 'mathlib',
  },

  // ════════════════════════════════
  // TACTIC: omega — حساب اعداد صحیح
  // omega برای نامساوی‌های خطی روی ℤ و ℕ
  // ════════════════════════════════
  {
    lean: `example (n : ℕ) : n + 0 = n := by omega`,
    fa: `اثبات کن: n + 0 = n برای هر عدد طبیعی n`,
    latex: `\\forall n \\in \\mathbb{N},\\ n + 0 = n`,
    tactic: 'omega', cat: 'number_theory', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (n m : ℕ) (h : n ≤ m) : n + (m - n) = m := by omega`,
    fa: `اثبات کن: اگر n ≤ m باشد، آنگاه n + (m - n) = m`,
    latex: `n \\leq m \\implies n + (m - n) = m`,
    tactic: 'omega', cat: 'number_theory', diff: 'intermediate', source: 'lean4-core',
  },
  {
    lean: `example (n : ℤ) : n * (n + 1) % 2 = 0 := by omega`,
    fa: `اثبات کن: حاصل‌ضرب هر دو عدد متوالی زوج است — n(n+1) بر 2 بخش‌پذیر است`,
    latex: `2 \\mid n(n+1)`,
    tactic: 'omega', cat: 'number_theory', diff: 'intermediate', source: 'lean4-core',
  },

  // ════════════════════════════════
  // TACTIC: simp — ساده‌سازی
  // simp با مجموعه‌ای از لِم‌ها ساده‌سازی می‌کند
  // ════════════════════════════════
  {
    lean: `example (n : ℕ) : n + 0 = n := by simp`,
    fa: `اثبات کن: n + 0 = n با استفاده از ساده‌سازی خودکار`,
    latex: `n + 0 = n`,
    tactic: 'simp', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (l : List α) : l ++ [] = l := by simp`,
    fa: `اثبات کن: الحاق لیست خالی به انتهای هر لیست، همان لیست را برمی‌گرداند`,
    latex: `l \\mathbin{\\texttt{++}} [] = l`,
    tactic: 'simp', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (s : Set α) : s ∩ Set.univ = s := by simp`,
    fa: `اثبات کن: اشتراک هر مجموعه با مجموعه کامل برابر خود مجموعه است`,
    latex: `S \\cap U = S`,
    tactic: 'simp', cat: 'algebra', diff: 'intermediate', source: 'mathlib',
  },
  {
    lean: `example (s : Set α) : s ∪ ∅ = s := by simp`,
    fa: `اثبات کن: اجتماع هر مجموعه با مجموعه تهی برابر خود آن مجموعه است`,
    latex: `S \\cup \\emptyset = S`,
    tactic: 'simp', cat: 'algebra', diff: 'beginner', source: 'mathlib',
  },

  // ════════════════════════════════
  // TACTIC: induction — استقرا
  // ════════════════════════════════
  {
    lean: `theorem sum_natural (n : ℕ) : 2 * Finset.sum (Finset.range (n+1)) id = n * (n+1) := by\n  induction n with\n  | zero => simp\n  | succ n ih => simp [Finset.sum_range_succ]; linarith`,
    fa: `اثبات کن: مجموع n عدد اول طبیعی = n(n+1)/2 با استقرای ریاضی`,
    latex: `\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}`,
    tactic: 'induction', cat: 'sequences', diff: 'intermediate', source: 'mathlib',
  },
  {
    lean: `theorem pow_pos_of_pos (a : ℝ) (ha : 0 < a) (n : ℕ) : 0 < a^n := by\n  induction n with\n  | zero => simp\n  | succ n ih => exact mul_pos ih ha`,
    fa: `اثبات کن: اگر a > 0 باشد، آنگاه aⁿ > 0 برای هر n طبیعی`,
    latex: `a > 0 \\implies a^n > 0 \\quad \\forall n \\in \\mathbb{N}`,
    tactic: 'induction', cat: 'algebra', diff: 'intermediate', source: 'lean4-core',
  },
  {
    lean: `theorem sum_squares (n : ℕ) : 6 * Finset.sum (Finset.range (n+1)) (fun k => k^2) = n * (n+1) * (2*n+1) := by\n  induction n with\n  | zero => simp\n  | succ n ih => simp [Finset.sum_range_succ]; ring_nf; linarith`,
    fa: `اثبات کن: مجموع مربع‌های 1² + 2² + ... + n² = n(n+1)(2n+1)/6`,
    latex: `\\sum_{k=1}^{n} k^2 = \\frac{n(n+1)(2n+1)}{6}`,
    tactic: 'induction', cat: 'sequences', diff: 'advanced', source: 'mathlib',
  },
  {
    lean: `theorem bernoulli (n : ℕ) (x : ℝ) (hx : -1 < x) : (1 + x)^n ≥ 1 + n * x := by\n  induction n with\n  | zero => simp\n  | succ n ih => nlinarith [mul_pos (Nat.cast_pos.mpr n.succ_pos) (by linarith : 1 + x > 0)]`,
    fa: `اثبات کن: نامساوی برنولی — (1+x)ⁿ ≥ 1 + nx برای x > -1`,
    latex: `(1+x)^n \\geq 1 + nx, \\quad x > -1`,
    tactic: 'induction', cat: 'algebra', diff: 'advanced', source: 'mathlib',
  },
  {
    lean: `theorem geometric_sum (r : ℝ) (hr : r ≠ 1) (n : ℕ) :\n  Finset.sum (Finset.range n) (fun k => r^k) = (r^n - 1) / (r - 1) := by\n  induction n with\n  | zero => simp\n  | succ n ih => simp [Finset.sum_range_succ, ih]; field_simp; ring`,
    fa: `اثبات کن: فرمول جمع سری هندسی: 1 + r + r² + ... + rⁿ⁻¹ = (rⁿ - 1)/(r - 1)`,
    latex: `\\sum_{k=0}^{n-1} r^k = \\frac{r^n - 1}{r - 1}`,
    tactic: 'induction', cat: 'sequences', diff: 'advanced', source: 'mathlib',
  },
  {
    lean: `theorem nat_two_pow_gt (n : ℕ) : n < 2^n := by\n  induction n with\n  | zero => simp\n  | succ n ih => linarith [Nat.one_le_two_pow]`,
    fa: `اثبات کن: n < 2ⁿ برای هر عدد طبیعی n`,
    latex: `n < 2^n \\quad \\forall n \\in \\mathbb{N}`,
    tactic: 'induction', cat: 'number_theory', diff: 'intermediate', source: 'lean4-core',
  },

  // ════════════════════════════════
  // TACTIC: rw (rewrite) — بازنویسی
  // ════════════════════════════════
  {
    lean: `example (a b : ℝ) (h : a = b) : a + 1 = b + 1 := by rw [h]`,
    fa: `اثبات کن: اگر a = b باشد، آنگاه a + 1 = b + 1`,
    latex: `a = b \\implies a + 1 = b + 1`,
    tactic: 'rw', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `theorem mul_comm_applied (a b c : ℝ) : a * b * c = b * a * c := by\n  rw [mul_comm a b]`,
    fa: `اثبات کن: a·b·c = b·a·c با استفاده از خاصیت جابجایی ضرب`,
    latex: `a \\cdot b \\cdot c = b \\cdot a \\cdot c`,
    tactic: 'rw', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },

  // ════════════════════════════════
  // TACTIC: calc — برهان محاسباتی
  // calc زنجیره‌ای از مراحل برهان می‌سازد
  // ════════════════════════════════
  {
    lean: `example (a b c : ℝ) (h1 : a ≤ b) (h2 : b ≤ c) : a ≤ c :=\n  calc a ≤ b := h1\n       _ ≤ c := h2`,
    fa: `اثبات کن: تعدی نامساوی با استفاده از calc block`,
    latex: `a \\leq b,\\ b \\leq c \\implies a \\leq c`,
    tactic: 'calc', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `theorem am_gm_two (a b : ℝ) (ha : 0 ≤ a) (hb : 0 ≤ b) :\n  Real.sqrt (a * b) ≤ (a + b) / 2 := by\n  have h := sq_nonneg (Real.sqrt a - Real.sqrt b)\n  nlinarith [Real.sq_sqrt ha, Real.sq_sqrt hb, Real.sqrt_nonneg a, Real.sqrt_nonneg b]`,
    fa: `اثبات کن: نامساوی AM-GM — میانگین هندسی ≤ میانگین حسابی: √(ab) ≤ (a+b)/2`,
    latex: `\\sqrt{ab} \\leq \\frac{a+b}{2} \\quad (a,b \\geq 0)`,
    tactic: 'nlinarith', cat: 'algebra', diff: 'advanced', source: 'mathlib',
  },
  {
    lean: `theorem cauchy_schwarz_2d (a b c d : ℝ) :\n  (a*c + b*d)^2 ≤ (a^2 + b^2) * (c^2 + d^2) := by\n  nlinarith [sq_nonneg (a*d - b*c)]`,
    fa: `اثبات کن: نامساوی کوشی-شوارتز در بُعد ۲: (ac+bd)² ≤ (a²+b²)(c²+d²)`,
    latex: `(ac+bd)^2 \\leq (a^2+b^2)(c^2+d^2)`,
    tactic: 'nlinarith', cat: 'linear_algebra', diff: 'advanced', source: 'mathlib',
  },

  // ════════════════════════════════
  // TACTIC: exact — ارائه مستقیم
  // ════════════════════════════════
  {
    lean: `example : ∀ n : ℕ, 0 ≤ n := Nat.zero_le`,
    fa: `اثبات کن: هر عدد طبیعی نامنفی است: ∀n ∈ ℕ, 0 ≤ n`,
    latex: `\\forall n \\in \\mathbb{N},\\ 0 \\leq n`,
    tactic: 'exact', cat: 'number_theory', diff: 'beginner', source: 'lean4-core',
  },
  {
    lean: `example (p q : Prop) (hp : p) (hq : q) : p ∧ q := ⟨hp, hq⟩`,
    fa: `اثبات کن: اگر p صحیح باشد و q صحیح باشد، آنگاه (p ∧ q) صحیح است`,
    latex: `p \\land q`,
    tactic: 'exact', cat: 'proof', diff: 'beginner', source: 'lean4-core',
  },

  // ════════════════════════════════
  // قضایای پیشرفته Mathlib
  // ════════════════════════════════
  {
    lean: `-- از Mathlib.Analysis.SpecialFunctions.Pow.Real\nexample : Real.sqrt 2 * Real.sqrt 2 = 2 := by\n  rw [← Real.sqrt_mul (by norm_num : (0:ℝ) ≤ 2)]\n  simp`,
    fa: `اثبات کن: √2 × √2 = 2`,
    latex: `\\sqrt{2} \\times \\sqrt{2} = 2`,
    tactic: 'simp', cat: 'number_theory', diff: 'intermediate', source: 'mathlib',
  },
  {
    lean: `-- Intermediate Value Theorem در Mathlib\n-- اگر f پیوسته باشد و f(a) < 0 < f(b) آنگاه ∃c ∈ (a,b), f(c) = 0\nexample (f : ℝ → ℝ) (hf : Continuous f) (a b : ℝ) (hab : a < b)\n    (ha : f a < 0) (hb : 0 < f b) :\n    ∃ c ∈ Set.Ioo a b, f c = 0 :=\n  intermediate_value_Ioo hab hf.continuousOn ⟨le_of_lt ha, le_of_lt hb⟩`,
    fa: `قضیه مقدار میانی: اگر f پیوسته باشد، f(a) < 0 < f(b)، آنگاه وجود دارد c ∈ (a,b) که f(c) = 0`,
    latex: `f \\text{ continuous}, f(a) < 0 < f(b) \\implies \\exists c \\in (a,b): f(c)=0`,
    tactic: 'exact', cat: 'calculus', diff: 'advanced', source: 'mathlib',
  },
  {
    lean: `-- قضیه فرما کوچک در Mathlib\n-- ZMod.pow_card_sub_one_eq_one : a^(p-1) ≡ 1 (mod p)\nexample (p : ℕ) [Fact p.Prime] (a : ZMod p) (ha : a ≠ 0) :\n    a ^ (p - 1) = 1 :=\n  ZMod.pow_card_sub_one_eq_one ha`,
    fa: `قضیه فرما کوچک: اگر p عدد اول باشد و p ∤ a، آنگاه aᵖ⁻¹ ≡ 1 (mod p)`,
    latex: `a^{p-1} \\equiv 1 \\pmod{p}`,
    tactic: 'exact', cat: 'number_theory', diff: 'advanced', source: 'mathlib',
  },
  {
    lean: `-- قضیه باقیمانده چینی در Mathlib\n-- ZMod.chineseRemainder\nexample : ZMod 15 ≃+* ZMod 3 × ZMod 5 :=\n  ZMod.chineseRemainder (by norm_num) 3 5`,
    fa: `قضیه باقیمانده چینی (CRT): ℤ/15ℤ ≅ ℤ/3ℤ × ℤ/5ℤ (چون gcd(3,5)=1)`,
    latex: `\\mathbb{Z}/15\\mathbb{Z} \\cong \\mathbb{Z}/3\\mathbb{Z} \\times \\mathbb{Z}/5\\mathbb{Z}`,
    tactic: 'exact', cat: 'number_theory', diff: 'advanced', source: 'mathlib',
  },
  {
    lean: `-- حساب انتگرال در Mathlib\n-- MeasureTheory.integral_comp_mul_right\nexample : ∫ x in (0:ℝ)..1, x^2 = 1/3 := by\n  norm_num [intervalIntegral.integral_pow]`,
    fa: `محاسبه انتگرال معین: ∫₀¹ x² dx = 1/3`,
    latex: `\\int_0^1 x^2 \\, dx = \\frac{1}{3}`,
    tactic: 'norm_num', cat: 'calculus', diff: 'intermediate', source: 'mathlib',
  },
  {
    lean: `-- مشتق در Mathlib\nexample : HasDerivAt (fun x => x^3) (3 * 2^2) 2 := by\n  have := (hasDerivAt_pow 3 (2:ℝ))\n  simpa using this`,
    fa: `محاسبه مشتق: d/dx(x³) در x=2 برابر 3×2² = 12 است`,
    latex: `\\frac{d}{dx}x^3\\big|_{x=2} = 3 \\cdot 2^2 = 12`,
    tactic: 'simp', cat: 'calculus', diff: 'intermediate', source: 'mathlib',
  },
  {
    lean: `-- قضیه اویلر برای توابع همگن در Mathlib\n-- f(tx,ty) = tⁿ·f(x,y) ⟹ x·∂f/∂x + y·∂f/∂y = n·f\nexample (a b : ℝ) : a^2 + 2*a*b + b^2 = (a + b)^2 := by ring`,
    fa: `اثبات کن: اتحاد a² + 2ab + b² = (a+b)² به روش ring`,
    latex: `a^2 + 2ab + b^2 = (a+b)^2`,
    tactic: 'ring', cat: 'algebra', diff: 'beginner', source: 'lean4-core',
  },

  // ════════════════════════════════
  // قضایای منطق و نظریه مجموعه‌ها
  // ════════════════════════════════
  {
    lean: `example (p : Prop) : p ∨ ¬p := Classical.em p`,
    fa: `اثبات کن: قانون طرد شق ثالث — هر گزاره یا درست است یا نادرست: p ∨ ¬p`,
    latex: `p \\vee \\neg p`,
    tactic: 'exact', cat: 'proof', diff: 'intermediate', source: 'lean4-core',
  },
  {
    lean: `example (p q : Prop) : ¬(p ∧ q) ↔ ¬p ∨ ¬q := by\n  exact not_and_or`,
    fa: `اثبات کن: قانون دمورگان — ¬(p ∧ q) ↔ ¬p ∨ ¬q`,
    latex: `\\neg(p \\land q) \\iff \\neg p \\lor \\neg q`,
    tactic: 'exact', cat: 'proof', diff: 'intermediate', source: 'lean4-core',
  },
  {
    lean: `example (A B : Set α) : A ∩ B = B ∩ A := Set.inter_comm A B`,
    fa: `اثبات کن: تعویض‌پذیری اشتراک مجموعه‌ها: A ∩ B = B ∩ A`,
    latex: `A \\cap B = B \\cap A`,
    tactic: 'exact', cat: 'proof', diff: 'beginner', source: 'mathlib',
  },
  {
    lean: `example (A B C : Set α) : A ∪ (B ∩ C) = (A ∪ B) ∩ (A ∪ C) :=\n  Set.union_distrib_left A B C`,
    fa: `اثبات کن: خاصیت توزیع‌پذیری مجموعه‌ها: A ∪ (B ∩ C) = (A∪B) ∩ (A∪C)`,
    latex: `A \\cup (B \\cap C) = (A \\cup B) \\cap (A \\cup C)`,
    tactic: 'exact', cat: 'proof', diff: 'intermediate', source: 'mathlib',
  },

  // ════════════════════════════════
  // حساب دیفرانسیل — قواعد پایه
  // ════════════════════════════════
  {
    lean: `-- قاعده زنجیر در Mathlib\nexample (f g : ℝ → ℝ) (hf : Differentiable ℝ f) (hg : Differentiable ℝ g) :\n    Differentiable ℝ (f ∘ g) := hf.comp hg`,
    fa: `اثبات کن: ترکیب توابع دیفرانسیل‌پذیر، دیفرانسیل‌پذیر است (قاعده زنجیر)`,
    latex: `f, g \\text{ differentiable} \\implies f \\circ g \\text{ differentiable}`,
    tactic: 'exact', cat: 'calculus', diff: 'advanced', source: 'mathlib',
  },
  {
    lean: `-- قاعده ضرب\nexample (f g : ℝ → ℝ) (x : ℝ) (hf : HasDerivAt f (f' x) x) (hg : HasDerivAt g (g' x) x) :\n    HasDerivAt (f * g) (f' x * g x + f x * g' x) x :=\n  hf.mul hg`,
    fa: `قاعده ضرب در مشتق: d/dx[f(x)g(x)] = f'(x)g(x) + f(x)g'(x)`,
    latex: `(fg)' = f'g + fg'`,
    tactic: 'exact', cat: 'calculus', diff: 'advanced', source: 'mathlib',
  },

  // ════════════════════════════════
  // جبر خطی در Mathlib
  // ════════════════════════════════
  {
    lean: `-- قضیه رتبه-پوچ‌فضا (Rank-Nullity Theorem)\n-- Submodule.finrank_add_finrank_orthogonal\nexample {V : Type*} [AddCommGroup V] [Module ℝ V] [FiniteDimensional ℝ V]\n    (f : V →ₗ[ℝ] V) :\n    FiniteDimensional.finrank ℝ f.ker + FiniteDimensional.finrank ℝ f.range =\n    FiniteDimensional.finrank ℝ V :=\n  LinearMap.finrank_range_add_finrank_ker f`,
    fa: `قضیه رتبه-پوچ‌فضا: dim(ker f) + dim(im f) = dim(V) برای نگاشت خطی f: V→V`,
    latex: `\\dim(\\ker f) + \\dim(\\text{im}\\, f) = \\dim(V)`,
    tactic: 'exact', cat: 'linear_algebra', diff: 'advanced', source: 'mathlib',
  },

  // ════════════════════════════════
  // قضایای ترکیبیات
  // ════════════════════════════════
  {
    lean: `-- فرمول دوجمله‌ای نیوتن\nexample (n k : ℕ) (h : k ≤ n) : Nat.choose n k = Nat.choose n (n - k) :=\n  Nat.choose_symm h`,
    fa: `اثبات کن: C(n,k) = C(n, n-k) — تقارن ضریب دوجمله‌ای`,
    latex: `\\binom{n}{k} = \\binom{n}{n-k}`,
    tactic: 'exact', cat: 'combinatorics', diff: 'intermediate', source: 'mathlib',
  },
  {
    lean: `example (n : ℕ) : Finset.sum (Finset.range (n+1)) (Nat.choose n) = 2^n :=\n  Finset.sum_range_choose n`,
    fa: `اثبات کن: C(n,0) + C(n,1) + ... + C(n,n) = 2ⁿ`,
    latex: `\\sum_{k=0}^{n} \\binom{n}{k} = 2^n`,
    tactic: 'exact', cat: 'combinatorics', diff: 'advanced', source: 'mathlib',
  },

];

// ════════════════════════════════════════════════════════════════
// برای هر قضیه Lean4، یک سوال فارسی تولید می‌کنیم
// که AI باید جواب گام‌به‌گام بنویسد
// ════════════════════════════════════════════════════════════════
function makeMathQuestion(thm) {
  return {
    query: [
      `${thm.fa}`,
      ``,
      `**کد Lean 4 / Mathlib:**`,
      `\`\`\`lean`,
      thm.lean,
      `\`\`\``,
      ``,
      `**بیان ریاضی:**  $${thm.latex}$`,
      ``,
      `لطفاً این قضیه را با راه‌حل گام‌به‌گام (بدون Lean، به صورت ریاضی محض) اثبات کن.`,
      `تاکتیک Lean4 مورد استفاده: \`${thm.tactic}\``,
      `منبع: ${thm.source}`,
    ].join('\n'),
    cat: thm.cat,
    diff: thm.diff,
    tactic: thm.tactic,
    lean: thm.lean,
    latex: thm.latex,
  };
}

// ════════════════════════════════════════════════════════════════
// MAIN
// ════════════════════════════════════════════════════════════════
async function main() {
  console.log('\n' + '═'.repeat(65));
  console.log('🔵  یادگیری از Lean 4 / Mathlib4');
  console.log('═'.repeat(65));
  console.log(`\nمنابع مطالعه‌شده:`);
  console.log(`  • Lean 4 (leanprover/lean4) — core tactics`);
  console.log(`  • Mathlib4 (leanprover-community/mathlib4) — 232,000+ theorems`);
  console.log(`  • تاکتیک‌های یادگرفته‌شده: ring, linarith, nlinarith, norm_num,`);
  console.log(`    omega, simp, induction, rw, calc, exact`);

  if (!process.env.MISTRAL_API_KEY || process.env.MISTRAL_API_KEY === 'your_mistral_api_key_here') {
    if (!DRY) {
      console.error('\n❌ MISTRAL_API_KEY تنظیم نشده!\n');
      process.exit(1);
    }
  }

  // فیلتر بر اساس tactic
  let theorems = FILTER
    ? LEAN4_THEOREMS.filter(t => t.tactic === FILTER)
    : LEAN4_THEOREMS;

  theorems = theorems.slice(0, TARGET);

  // آمار
  const byTactic = {};
  const byCat = {};
  const byDiff = {};
  for (const t of theorems) {
    byTactic[t.tactic] = (byTactic[t.tactic] || 0) + 1;
    byCat[t.cat] = (byCat[t.cat] || 0) + 1;
    byDiff[t.diff] = (byDiff[t.diff] || 0) + 1;
  }

  console.log(`\n📚 تعداد قضایا: ${theorems.length}`);
  console.log('\n📊 بر اساس تاکتیک:');
  Object.entries(byTactic).sort((a,b)=>b[1]-a[1]).forEach(([k,v])=>console.log(`   ${k}: ${v}`));
  console.log('\n📊 بر اساس دسته:');
  Object.entries(byCat).sort((a,b)=>b[1]-a[1]).forEach(([k,v])=>console.log(`   ${k}: ${v}`));
  console.log('\n📊 بر اساس سختی:');
  Object.entries(byDiff).sort((a,b)=>b[1]-a[1]).forEach(([k,v])=>console.log(`   ${k}: ${v}`));

  if (DRY) {
    console.log('\n✅ dry-run — بدون API. قضایا آماده هستند.\n');
    theorems.slice(0,3).forEach((t,i) => {
      console.log(`\n[${i+1}] ${t.fa}`);
      console.log(`   tactic: ${t.tactic} | cat: ${t.cat} | diff: ${t.diff}`);
      console.log(`   lean: ${t.lean.split('\n')[0]}...`);
    });
    return;
  }

  // راه‌اندازی سرویس‌ها
  const db = new DatabaseManager();
  await db.connect();

  const ai = new AIProcessor({
    mistralApiKey: process.env.MISTRAL_API_KEY,
    model: process.env.MISTRAL_MODEL || 'mistral-large-latest',
    temperature: 0.15,
    maxTokens: 3500,
    timeout: 60000,
    maxRetries: 3,
    enableVerification: !!VERIFY,
    enableSelfCorrection: !!VERIFY,
    verificationThreshold: 0.75,
  });

  const cache = new ResponseCache(5000, 365);
  const limiter = new RateLimiter(999999, 60);
  const solver = new MathSolverService({ ai, db, pdf: null, cache, limiter });

  let done=0, learned=0, known=0, failed=0;
  const startTime = Date.now();

  async function processOne(thm) {
    const item = makeMathQuestion(thm);

    try {
      const result = await solver.solve({
        userId: `lean4-seed-${thm.tactic}`,
        query: item.query,
        requestPdf: false,
      });

      done++;
      if (result.ok) {
        if (result.fromKnowledgeBase) known++;
        else learned++;
        process.stdout.write(`\r   ✅ [${done}/${theorems.length}] ${thm.tactic.padEnd(10)} | ${thm.fa.slice(0,40)}...   `);
      } else {
        failed++;
        process.stdout.write(`\r   ⚠️  [${done}/${theorems.length}] ${thm.tactic}: ${result.error?.slice(0,40)}   `);
      }
    } catch (err) {
      done++; failed++;
      process.stdout.write(`\r   ❌ [${done}/${theorems.length}] ${err.message?.slice(0,50)}   `);
    }
  }

  console.log(`\n\n🚀 شروع پردازش با ${CONC} thread موازی...\n`);

  let cursor = 0;
  const range = (n) => Array.from({ length: n }, (_, i) => i);
  async function worker() {
    while (cursor < theorems.length) {
      const idx = cursor++;
      await processOne(theorems[idx]);
    }
  }
  await Promise.all(range(CONC).map(() => worker()));

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  const stats = await db.getKnowledgeStats();

  console.log('\n\n' + '═'.repeat(65));
  console.log('✅  یادگیری از Lean 4 / Mathlib کامل شد!');
  console.log('═'.repeat(65));
  console.log(`\n   جدید یاد گرفته   : ${learned}`);
  console.log(`   قبلاً یادگرفته   : ${known}`);
  console.log(`   ناموفق           : ${failed}`);
  console.log(`   زمان             : ${elapsed}s`);
  console.log(`\n   📚 کل knowledge_base : ${stats.totalEntries} قضیه`);
  console.log('\n   💡 حالا کاربران می‌توانند این قضایا را از knowledge_base سریع دریافت کنند!');
  console.log('═'.repeat(65) + '\n');

  await db.close();
}

main().catch(err => {
  console.error('\n❌ خطا:', err.message);
  process.exit(1);
});
