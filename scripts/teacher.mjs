// scripts/teacher.mjs
// ════════════════════════════════════════════════════════════════════
//  🎓 TEACHER — سیستم آموزش خودکار روزانه Mistral
//
//  معلم: هر روز ۱ ساعت ریاضی تدریس می‌کند (از مقدماتی تا پیشرفته)
//  دانش‌آموز: Mistral — هر چیز یاد گرفته در knowledge_base و learned_facts ذخیره می‌شود
//  هدف: ماه به ماه سواد AI بیشتر شود + حداقل مصرف توکن
//
//  اجرا:
//    node scripts/teacher.mjs              ← جلسه امروز
//    node scripts/teacher.mjs --month=3    ← ماه ۳ برنامه درسی
//    node scripts/teacher.mjs --preview    ← فقط نمایش برنامه
//    node scripts/teacher.mjs --status     ← وضعیت پیشرفت
//    node scripts/teacher.mjs --seed       ← بارگذاری اولیه برنامه درسی
//
//  زمان‌بندی (Windows Task Scheduler یا cron):
//    cron: 0 2 * * * node /path/math-web/scripts/teacher.mjs
//    Windows: schtasks /create /tn "MathTeacher" /tr "node teacher.mjs" /sc daily /st 02:00
// ════════════════════════════════════════════════════════════════════

import 'dotenv/config';
import { DatabaseManager } from '../src/database.js';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k,v] = a.replace(/^--/,'').split('=');
    return [k, v ?? true];
  })
);

// ════════════════════════════════════════════════════════════════════
// ۱۲ ماه برنامه درسی — از مقدماتی تا پیشرفته
// هر ماه = ۴ هفته = ۲۸ درس
// هر درس = ~۱ ساعت = ۶–۱۰ مسئله یادگیری
// ════════════════════════════════════════════════════════════════════
const CURRICULUM_12_MONTHS = [

  // ── ماه ۱ — جبر پایه ────────────────────────────────────────────
  {
    month: 1, title: 'جبر پایه', level: 'beginner', category: 'algebra',
    weeks: [
      { week: 1, topics: [
        { day: 1, topic: 'معادله خطی',       subtopic: 'ax+b=c → x=(c-b)/a',                        examples: ['2x+3=7','5x-2=13','-3x=9'] },
        { day: 2, topic: 'دستگاه معادلات',   subtopic: 'حذفی و جایگذاری (2 مجهول)',                 examples: ['2x+y=5, x-y=1','3x+2y=12, x+y=5'] },
        { day: 3, topic: 'نامعادله خطی',     subtopic: 'ax+b>c، نمایش روی محور',                    examples: ['2x+1>5','3x-4≤8'] },
        { day: 4, topic: 'فاکتورگیری',       subtopic: 'عامل مشترک، فرمول a²-b²',                   examples: ['x²-9','2x²+6x','x²-5x+6'] },
        { day: 5, topic: 'کسری‌های جبری',   subtopic: 'ساده‌سازی، ضرب، تقسیم',                     examples: ['(x²-4)/(x-2)','(x+1)/(x²+2x+1)'] },
        { day: 6, topic: 'توان و ریشه',      subtopic: 'قوانین توان: aⁿ·aᵐ=aⁿ⁺ᵐ',                  examples: ['x²·x³','(2x)⁴','√(16x²)'] },
        { day: 7, topic: 'مرور هفته ۱',     subtopic: 'تمرین ترکیبی',                               examples: ['2x+3y=7, x-y=1','x²-4x+4=0'] },
      ]},
      { week: 2, topics: [
        { day: 1, topic: 'معادله درجه ۲',    subtopic: 'فرمول ax²+bx+c=0، دیسکریمینان Δ=b²-4ac',   examples: ['x²-5x+6=0','2x²+x-3=0','x²+4=0'] },
        { day: 2, topic: 'تجزیه معادله ۲',  subtopic: 'ویتا: x₁+x₂=-b/a, x₁x₂=c/a',              examples: ['x²-7x+12=0','3x²-10x+3=0'] },
        { day: 3, topic: 'اعداد مختلط مقدمه',subtopic: 'i²=-1, z=a+bi',                            examples: ['i²','(2+3i)+(1-i)','(1+i)²'] },
        { day: 4, topic: 'نسبت و تناسب',    subtopic: 'a/b=c/d, درصد',                              examples: ['اگر ۲/x=۳/۶ پس x=؟','۴۰٪ از ۲۵۰'] },
        { day: 5, topic: 'تابع مفهوم',      subtopic: 'دامنه، برد، f(x)=ax+b',                     examples: ['f(x)=2x+1→f(3)','دامنه f(x)=1/x'] },
        { day: 6, topic: 'تابع درجه ۲',     subtopic: 'f(x)=ax²+bx+c، رأس، محور تقارن',            examples: ['f(x)=x²-4x+3','رأس f(x)=2x²-8x'] },
        { day: 7, topic: 'مرور هفته ۲',     subtopic: 'تمرین درجه ۲',                               examples: ['x²-6x+9=0','f(2) که f(x)=x²-3x'] },
      ]},
      { week: 3, topics: [
        { day: 1, topic: 'تابع نمایی',       subtopic: 'f(x)=aˣ، رشد نمایی',                        examples: ['f(x)=2ˣ→f(3)','۳ˣ=27'] },
        { day: 2, topic: 'تابع لگاریتم',     subtopic: 'log_a(x)، قوانین لگ',                       examples: ['log₂(8)','ln(e²)','log(100)'] },
        { day: 3, topic: 'معادلات لگاریتمی', subtopic: 'log_a(f(x))=b → f(x)=aᵇ',                  examples: ['log₂(x)=3','ln(x+1)=2','log(x²-1)=1'] },
        { day: 4, topic: 'دنباله حسابی',    subtopic: 'aₙ=a₁+(n-1)d، Sₙ=n(a₁+aₙ)/2',             examples: ['a₁=2,d=3→a₅','1+4+7+...+25'] },
        { day: 5, topic: 'دنباله هندسی',    subtopic: 'aₙ=a₁·rⁿ⁻¹، Sₙ=a₁(rⁿ-1)/(r-1)',           examples: ['a₁=1,r=2→a₄','S₅ که a₁=3,r=2'] },
        { day: 6, topic: 'قدرمطلق',         subtopic: '|ax+b|=c → ax+b=±c',                        examples: ['|x-3|=5','|2x+1|<7'] },
        { day: 7, topic: 'مرور هفته ۳',     subtopic: 'تمرین تابع',                                 examples: ['۲ˣ=32','log₃(27)','dنباله a₁=5,d=4→a₁₀'] },
      ]},
      { week: 4, topics: [
        { day: 1, topic: 'مثلثات پایه',     subtopic: 'sin,cos,tan در مثلث قائم',                   examples: ['sin(30°)','cos(45°)','tan(60°)'] },
        { day: 2, topic: 'دایره مثلثاتی',   subtopic: 'rad←→deg، sin²+cos²=1',                     examples: ['π/3→درجه','sin(150°)','cos(270°)'] },
        { day: 3, topic: 'فرمول‌های مثلثاتی',subtopic: 'sin(a+b), cos(2a)',                         examples: ['sin(75°)=sin(45+30)','cos(2·30°)'] },
        { day: 4, topic: 'معادلات مثلثاتی', subtopic: 'sin(x)=c → x=arcsin(c)+2kπ',               examples: ['sin(x)=1/2','cos(x)=-1','2cos²x-1=0'] },
        { day: 5, topic: 'آمار توصیفی',     subtopic: 'میانگین، میانه، مد، واریانس',               examples: ['میانگین [2,4,6,8]','واریانس [1,2,3,4,5]'] },
        { day: 6, topic: 'احتمال پایه',     subtopic: 'P(A)=n(A)/n(S)، احتمال مکمل',               examples: ['P(عدد زوج با تاس)','P(J از ۵۲ کارت)'] },
        { day: 7, topic: 'آزمون ماه ۱',     subtopic: 'ارزیابی کامل جبر پایه',                     examples: ['x²-4x-12=0','log₂(8)','sin(π/6)'] },
      ]},
    ]
  },

  // ── ماه ۲ — حساب دیفرانسیل مقدماتی ────────────────────────────
  {
    month: 2, title: 'حساب دیفرانسیل', level: 'beginner-intermediate', category: 'calculus',
    weeks: [
      { week: 1, topics: [
        { day: 1, topic: 'حد مفهوم',         subtopic: 'lim_{x→a}f(x)=L، شهودی',                   examples: ['lim_{x→2}(x²-4)/(x-2)','lim_{x→∞}1/x'] },
        { day: 2, topic: 'حد قوانین',        subtopic: 'حد مجموع، ضرب، توان',                       examples: ['lim(x²+3x)','lim(x→1)(x²-1)/(x-1)'] },
        { day: 3, topic: 'پیوستگی',          subtopic: 'f پیوسته در a اگر lim=f(a)',                 examples: ['f(x)=|x| در x=0','f(x)=1/x در x=0'] },
        { day: 4, topic: 'مشتق تعریف',       subtopic: "f'(a)=lim_{h→0}(f(a+h)-f(a))/h",           examples: ["f(x)=x² → f'(x)","f(x)=3x → f'(x)"] },
        { day: 5, topic: 'مشتق قوانین',      subtopic: '(xⁿ)\'=nxⁿ⁻¹، (cf)\'=cf\'',               examples: ["(x³)'","(2x⁴-3x²+1)'","(5)'"] },
        { day: 6, topic: 'مشتق مجموع/ضرب',  subtopic: '(f+g)\'=f\'+g\'، (fg)\'=f\'g+fg\'',        examples: ["((x+1)(x-1))'","(x²·sin(x))'"] },
        { day: 7, topic: 'مرور حد و مشتق',  subtopic: 'تمرین',                                      examples: ["lim sin(x)/x","(x⁴-2x)'",'پیوستگی'] },
      ]},
      { week: 2, topics: [
        { day: 1, topic: 'مشتق کسر',         subtopic: '(f/g)\'=(f\'g-fg\')/g²',                   examples: ["(x/(x+1))'","(sin(x)/x)'"] },
        { day: 2, topic: 'قانون زنجیره',     subtopic: '(f(g(x)))\'=f\'(g(x))·g\'(x)',             examples: ["(sin(x²))'","(e^{x²})'","(ln(2x))'"] },
        { day: 3, topic: 'مشتق sin/cos',     subtopic: '(sin)\'=cos، (cos)\'=-sin',                 examples: ["(sin(3x))'","(cos(x²))'","(sin²(x))'"] },
        { day: 4, topic: 'مشتق exp/ln',      subtopic: '(eˣ)\'=eˣ، (ln(x))\'=1/x',                examples: ["(e^{2x})'","(ln(x²+1))'","(x·eˣ)'"] },
        { day: 5, topic: 'مشتق ضمنی',        subtopic: 'd/dx هر دو طرف، حل dy/dx',                 examples: ['x²+y²=25 → dy/dx','xy=4 → dy/dx'] },
        { day: 6, topic: 'مشتق مرتبه بالا',  subtopic: "f''، f'''، کاربرد در شتاب",                examples: ["f''(x) که f(x)=x⁴","(sin(x))''"] },
        { day: 7, topic: 'مرور مشتق',        subtopic: 'تمرین ترکیبی',                               examples: ["((x²+1)/(x-1))'","(e^{sin(x))}'"] },
      ]},
      { week: 3, topics: [
        { day: 1, topic: 'اکسترمم محلی',     subtopic: "f'=0 → نقاط بحرانی، f''>0 → کمینه",       examples: ['f(x)=x³-3x → اکسترمم','f(x)=x²-4x+3'] },
        { day: 2, topic: 'آزمون مشتق دوم',  subtopic: "f''<0 → بیشینه، f''>0 → کمینه",            examples: ['f(x)=x³-6x → نوع نقاط بحرانی'] },
        { day: 3, topic: 'آنالیز تابع',      subtopic: 'صعودی/نزولی، تقعر',                         examples: ['f(x)=x³-3x² رسم'] },
        { day: 4, topic: 'مسائل بهینه‌سازی', subtopic: 'مکسیمم/مینیمم کاربردی',                    examples: ['قوطی با حجم ۱ لیتر → کمترین رویه'] },
        { day: 5, topic: 'نامساوی L\'Hôpital',subtopic: '0/0 → مشتق صورت/مخرج',                   examples: ['lim(sinx/x)','lim((1-cosx)/x²)'] },
        { day: 6, topic: 'انتگرال مفهوم',    subtopic: 'آنتی‌مشتق، ∫f(x)dx',                       examples: ['∫2x dx','∫(3x²-2) dx','∫cos(x)dx'] },
        { day: 7, topic: 'مرور آنالیز',      subtopic: 'تمرین',                                      examples: ['f(x)=x⁴-4x² بهینه'] },
      ]},
      { week: 4, topics: [
        { day: 1, topic: 'قوانین انتگرال',   subtopic: '∫xⁿ=xⁿ⁺¹/(n+1)، ∫eˣ=eˣ',                 examples: ['∫x³dx','∫e^{2x}dx','∫1/x dx'] },
        { day: 2, topic: 'جایگذاری u',       subtopic: '∫f(g(x))g\'(x)dx → ∫f(u)du',              examples: ['∫2x(x²+1)⁵dx','∫cos(2x)dx'] },
        { day: 3, topic: 'انتگرال معین',     subtopic: '∫_a^b = F(b)-F(a) (قضیه اساسی)',           examples: ['∫_0^1 x²dx','∫_0^π sin(x)dx'] },
        { day: 4, topic: 'مساحت زیر منحنی',  subtopic: 'A=∫_a^b |f(x)| dx',                        examples: ['مساحت y=x² از 0 تا 2','y=sin(x) از 0 تا π'] },
        { day: 5, topic: 'انتگرال جزء به جزء',subtopic: '∫u dv = uv - ∫v du (LIATE)',              examples: ['∫x·eˣ dx','∫x·cos(x)dx','∫ln(x)dx'] },
        { day: 6, topic: 'کسر جزئی',         subtopic: '∫P(x)/Q(x)dx → تجزیه',                    examples: ['∫1/(x²-1)dx','∫(2x+3)/(x²+x)dx'] },
        { day: 7, topic: 'آزمون ماه ۲',      subtopic: 'ارزیابی کامل حساب',                         examples: ["(x²·e^x)'","∫x·sin(x)dx",'بهینه‌سازی'] },
      ]},
    ]
  },

  // ── ماه ۳ — جبر خطی ────────────────────────────────────────────
  {
    month: 3, title: 'جبر خطی', level: 'intermediate', category: 'linear_algebra',
    weeks: [
      { week: 1, topics: [
        { day: 1, topic: 'ماتریس تعریف',     subtopic: 'ابعاد، جمع، اسکالر',                        examples: ['A+B','2A','A-B برای ماتریس‌های ۲×۲'] },
        { day: 2, topic: 'ضرب ماتریس',       subtopic: '(AB)_{ij}=Σ a_{ik}b_{kj}',                  examples: ['AB برای A=[[1,2],[3,4]] B=[[5,6],[7,8]]'] },
        { day: 3, topic: 'ترانهاده',         subtopic: 'Aᵀ، ماتریس متقارن',                         examples: ['Aᵀ','(AB)ᵀ=BᵀAᵀ اثبات'] },
        { day: 4, topic: 'دترمینان ۲×۲',    subtopic: 'det([[a,b],[c,d]])=ad-bc',                   examples: ['det([[2,1],[3,4]])','det([[cos,sin],[-sin,cos]])'] },
        { day: 5, topic: 'دترمینان ۳×۳',    subtopic: 'بسط لاپلاس',                                examples: ['det([[1,2,3],[4,5,6],[7,8,0]])'] },
        { day: 6, topic: 'خواص دترمینان',    subtopic: 'det(AB)=det(A)det(B)، det(Aᵀ)=det(A)',     examples: ['det(2A) که A=3×3','det(A⁻¹)'] },
        { day: 7, topic: 'مرور ماتریس',     subtopic: 'تمرین',                                      examples: ['ضرب و دترمینان'] },
      ]},
      { week: 2, topics: [
        { day: 1, topic: 'ماتریس معکوس',     subtopic: 'AA⁻¹=I، روش الحاقی',                      examples: ['A⁻¹ برای [[2,1],[5,3]]'] },
        { day: 2, topic: 'گاوس ژوردان',      subtopic: 'حذف گاوسی → ماتریس معکوس',                 examples: ['حل دستگاه 2x+y=5, 3x+2y=8 با ماتریس'] },
        { day: 3, topic: 'مقادیر ویژه',      subtopic: 'det(A-λI)=0 → λ',                          examples: ['مقادیر ویژه [[2,1],[1,2]]','[[4,0],[1,3]]'] },
        { day: 4, topic: 'بردارهای ویژه',    subtopic: '(A-λI)v=0 → v',                            examples: ['بردارهای ویژه [[2,1],[1,2]]'] },
        { day: 5, topic: 'قضیه کیلی-همیلتون',subtopic: 'p(A)=0 (چندجمله‌ای مشخصه)',              examples: ['A²-5A+6I=0 اثبات برای A=[[2,1],[1,2]]'] },
        { day: 6, topic: 'فضای برداری',      subtopic: 'بردار، نرم، فضای Rⁿ',                      examples: ['||v|| برای v=(3,4)','v₁·v₂ داخلی'] },
        { day: 7, topic: 'مرور ماتریس ۲',   subtopic: 'تمرین eigenvalue',                           examples: ['eigen [[3,1],[0,3]]'] },
      ]},
      { week: 3, topics: [
        { day: 1, topic: 'استقلال خطی',      subtopic: 'c₁v₁+...+cₙvₙ=0 → cᵢ=0',               examples: ['آیا (1,2),(2,4) مستقل‌اند؟'] },
        { day: 2, topic: 'پایه و بعد',       subtopic: 'کمترین مجموعه مولد',                        examples: ['پایه R²، پایه استاندارد'] },
        { day: 3, topic: 'تبدیل خطی',        subtopic: 'T:Rⁿ→Rᵐ، T(u+v)=T(u)+T(v)',             examples: ['چرخش ۹۰°، بازتاب'] },
        { day: 4, topic: 'ماتریس تبدیل',     subtopic: 'هر تبدیل خطی = ماتریس',                   examples: ['ماتریس چرخش θ'] },
        { day: 5, topic: 'QR تجزیه',         subtopic: 'Gram-Schmidt → پایه متعامد',               examples: ['QR برای [[1,1],[0,1],[1,0]]'] },
        { day: 6, topic: 'SVD مقدمه',        subtopic: 'A=UΣVᵀ، مقادیر تکین',                     examples: ['مقادیر تکین [[1,0],[0,2]]'] },
        { day: 7, topic: 'مرور فضای برداری', subtopic: 'تمرین',                                     examples: ['استقلال','پایه'] },
      ]},
      { week: 4, topics: [
        { day: 1, topic: 'نرم ماتریس',       subtopic: '||A||، ماتریس نرمال',                       examples: ['||A||_F (فروبنیوس)'] },
        { day: 2, topic: 'مسئله کمترین مربعات',subtopic: 'Ax=b → x=(AᵀA)⁻¹Aᵀb',                 examples: ['رگرسیون خطی با ماتریس'] },
        { day: 3, topic: 'دیاگونال‌سازی',    subtopic: 'A=PDP⁻¹',                                 examples: ['دیاگونال A=[[2,1],[1,2]]'] },
        { day: 4, topic: 'ماتریس مثبت معین',  subtopic: 'x^TAx>0، eigenvalues>0',                  examples: ['A=[[2,1],[1,2]] مثبت معین؟'] },
        { day: 5, topic: 'جبر خطی عددی',     subtopic: 'خطای گرد شدن، پایداری',                   examples: ['روش توانی → eigenvalue بزرگ'] },
        { day: 6, topic: 'کاربرد در PageRank',subtopic: 'ماتریس مجاورت، eigenvector',              examples: ['PageRank ساده ۳ صفحه'] },
        { day: 7, topic: 'آزمون ماه ۳',      subtopic: 'ارزیابی جبر خطی',                          examples: ['eigen','تجزیه','فضای برداری'] },
      ]},
    ]
  },

  // ── ماه ۴ — معادلات دیفرانسیل ──────────────────────────────────
  {
    month: 4, title: 'معادلات دیفرانسیل', level: 'intermediate', category: 'differential_equations',
    weeks: [
      { week: 1, topics: [
        { day: 1, topic: 'ODE مفهوم',        subtopic: 'مرتبه، درجه، حل عمومی/خاص',              examples: ["y'=2x → y=x²+C","y''=-y → y=Asin+Bcos"] },
        { day: 2, topic: 'جداسازی متغیر',    subtopic: "dy/dx=f(x)g(y) → ∫dy/g=∫f dx",           examples: ["y'=xy → ln|y|=x²/2+C","dy/dx=y/x"] },
        { day: 3, topic: 'ODE خطی مرتبه اول',subtopic: "y'+p(x)y=q(x)، انتگرال‌ساز",             examples: ["y'+y=eˣ","y'+2y/x=x²"] },
        { day: 4, topic: 'ODE همگن',         subtopic: "y=vx → معادله جدا",                        examples: ["dy/dx=(x+y)/x","dy/dx=y²/x²"] },
        { day: 5, topic: 'ODE برنولی',       subtopic: "y'+p(x)y=q(x)yⁿ → v=y¹⁻ⁿ",              examples: ["y'+y=y²","y'-y/x=x²y²"] },
        { day: 6, topic: 'ODE دقیق',         subtopic: "M dx+N dy=0 → ∂M/∂y=∂N/∂x",             examples: ["(2xy)dx+(x²+y²)dy=0"] },
        { day: 7, topic: 'مرور ODE مرتبه اول',subtopic: 'تمرین',                                  examples: ["y'=x²y","y'+3y=9"] },
      ]},
      { week: 2, topics: [
        { day: 1, topic: 'ODE خطی مرتبه ۲',  subtopic: "y''+py'+qy=0 → معادله مشخصه r²+pr+q=0", examples: ["y''-5y'+6y=0","y''+4y=0"] },
        { day: 2, topic: 'حالت‌های معادله مشخصه',subtopic: 'Δ>0،=0،<0 → ۳ نوع جواب',          examples: ["y''-2y'-3y=0","y''-4y'+4y=0","y''+y=0"] },
        { day: 3, topic: 'ODE با جواب خاص',  subtopic: 'روش تنظیم ضرایب نامعین',                  examples: ["y''-y=eˣ","y''+y=cos(x)","y''-y=x²"] },
        { day: 4, topic: 'تبدیل لاپلاس',     subtopic: 'L{f}=∫₀^∞ e^{-st}f(t)dt',               examples: ['L{1}=1/s','L{eˣ}=1/(s-1)','L{sin(t)}=1/(s²+1)'] },
        { day: 5, topic: 'خواص لاپلاس',      subtopic: 'L{f\'}=sL{f}-f(0)، تبدیل معکوس',        examples: ["L{y''}-sL{y'}-y'(0)","L⁻¹{1/(s²+4)}"] },
        { day: 6, topic: 'حل ODE با لاپلاس', subtopic: 'تبدیل → جبر → تبدیل معکوس',              examples: ["y''+y=0, y(0)=1, y'(0)=0"] },
        { day: 7, topic: 'مرور ODE مرتبه ۲', subtopic: 'تمرین',                                   examples: ["y''-3y'+2y=0","y''+4y=8x"] },
      ]},
      { week: 3, topics: [
        { day: 1, topic: 'دستگاه ODE',       subtopic: "x'=Ax → eigenvalue",                      examples: ["x'=[[2,1],[0,2]]x"] },
        { day: 2, topic: 'سری توانی',         subtopic: "y=Σaₙxⁿ → معادله بازگشتی",             examples: ["y''-xy=0 (Airy)"] },
        { day: 3, topic: 'PDE مقدمه',         subtopic: 'معادله گرما، موج',                        examples: ['∂u/∂t=∂²u/∂x²','∂²u/∂t²=c²∂²u/∂x²'] },
        { day: 4, topic: 'جداسازی متغیر PDE', subtopic: 'u(x,t)=X(x)T(t)',                        examples: ['معادله گرما با BC=0'] },
        { day: 5, topic: 'سری فوریه',         subtopic: 'f(x)=a₀+Σ(aₙcos+bₙsin)',              examples: ['سری فوریه f(x)=x در [-π,π]'] },
        { day: 6, topic: 'تبدیل فوریه',       subtopic: 'F{f}=∫f(t)e^{-iωt}dt',                 examples: ['F{e^{-|t|}}=2/(1+ω²)'] },
        { day: 7, topic: 'مرور PDE',          subtopic: 'تمرین',                                   examples: ['جداسازی','سری فوریه'] },
      ]},
      { week: 4, topics: [
        { day: 1, topic: 'پایداری (Stability)',subtopic: 'نقطه تعادل، پایداری لیاپانوف',          examples: ["y'+y=0 → پایدار؟"] },
        { day: 2, topic: 'ODE غیرخطی',       subtopic: 'خطی‌سازی اطراف نقطه تعادل',              examples: ['مدل لجستیک', 'معادله پاندول'] },
        { day: 3, topic: 'روش اویلر عددی',   subtopic: 'yₙ₊₁=yₙ+hf(xₙ,yₙ)',                   examples: ["y'=y, y(0)=1 → y(1) با h=0.1"] },
        { day: 4, topic: 'رانگه-کوتا',        subtopic: 'RK4، خطای O(h⁴)',                        examples: ["y'=y با RK4"] },
        { day: 5, topic: 'مدل‌های جمعیتی',   subtopic: 'لوتکا-ولترا، اپیدمی SIR',               examples: ['SIR: dS/dt=-βSI, dI/dt=βSI-γI'] },
        { day: 6, topic: 'معادلات ارتعاش',    subtopic: 'آونگ، ارتعاش فنر میرا',                 examples: ["mx''+cx'+kx=0"] },
        { day: 7, topic: 'آزمون ماه ۴',      subtopic: 'ارزیابی ODE/PDE',                        examples: ['جداسازی','لاپلاس','فوریه'] },
      ]},
    ]
  },

  // ── ماه ۵ — نظریه اعداد ─────────────────────────────────────────
  {
    month: 5, title: 'نظریه اعداد', level: 'intermediate', category: 'number_theory',
    weeks: [
      { week: 1, topics: [
        { day: 1, topic: 'اعداد اول',         subtopic: 'تعریف، غربال اراتوستن',                    examples: ['۱۷ اول است؟','اعداد اول < ۵۰'] },
        { day: 2, topic: 'GCD/LCM',           subtopic: 'الگوریتم اقلیدس: gcd(a,b)=gcd(b,a mod b)', examples: ['gcd(48,18)','lcm(12,15)'] },
        { day: 3, topic: 'قضیه اصلی حساب',    subtopic: 'هر عدد طبیعی = ضرب یکتا از اول‌ها',       examples: ['۳۶۰=2³·3²·5','gcd با تجزیه'] },
        { day: 4, topic: 'هم‌نهشتی',           subtopic: 'a≡b(mod m) → a-b|m',                     examples: ['17≡5(mod 6)','آخرین رقم 3¹⁰⁰'] },
        { day: 5, topic: 'قضیه فرما',         subtopic: 'اگر p اول: aᵖ≡a(mod p)',                 examples: ['2¹⁰≡?(mod 11)','3¹⁰⁰≡?(mod 7)'] },
        { day: 6, topic: 'تابع اویلر φ',      subtopic: 'φ(n)=تعداد k≤n که gcd(k,n)=1',           examples: ['φ(12)','φ(p)=p-1'] },
        { day: 7, topic: 'مرور نظریه اعداد ۱',subtopic: 'تمرین',                                  examples: ['gcd','هم‌نهشتی'] },
      ]},
      { week: 2, topics: [
        { day: 1, topic: 'قضیه اویلر',        subtopic: 'a^{φ(n)}≡1(mod n) وقتی gcd(a,n)=1',     examples: ['3^{φ(7)}≡1(mod 7)'] },
        { day: 2, topic: 'معادلات دیوفانتی',  subtopic: 'ax+by=gcd(a,b)',                          examples: ['12x+8y=4','35x+15y=5'] },
        { day: 3, topic: 'CRT قضیه چینی',    subtopic: 'x≡aᵢ(mod mᵢ) → x یکتا',               examples: ['x≡2(3),x≡3(5) → x=?'] },
        { day: 4, topic: 'باقیمانده二次',     subtopic: 'x²≡a(mod p)، نماد لژاندر',               examples: ['x²≡4(mod 7)','4 QR mod 7؟'] },
        { day: 5, topic: 'بازگشت پذیری',      subtopic: 'a⁻¹(mod m)، الگوریتم گسترده اقلیدس',   examples: ['3⁻¹(mod 7)=5','5⁻¹(mod 11)'] },
        { day: 6, topic: 'تابع موبیوس',       subtopic: 'μ(n)، وارون موبیوس',                     examples: ['μ(6)','μ(12)'] },
        { day: 7, topic: 'مرور نظریه اعداد ۲',subtopic: 'تمرین',                                  examples: ['CRT','دیوفانتی'] },
      ]},
      { week: 3, topics: [
        { day: 1, topic: 'عدد اول بزرگ',      subtopic: 'آزمون احتمالاتی میلر-رابین',              examples: ['آیا 561 اول است؟ (کارمیکل)'] },
        { day: 2, topic: 'RSA رمزنگاری',      subtopic: 'کلید عمومی/خصوصی، φ(n)=(p-1)(q-1)',    examples: ['p=5,q=11,e=3 → d=?','رمز m=2'] },
        { day: 3, topic: 'DLP مسئله لگ گسسته',subtopic: 'gˣ≡h(mod p) → x=؟',                   examples: ['2ˣ≡3(mod 7)'] },
        { day: 4, topic: 'اعداد کامل',         subtopic: 'σ(n)=2n، اعداد کامل شناخته',            examples: ['6,28 کامل هستند؟','اویلر: p(2^{p-1}) کامل'] },
        { day: 5, topic: 'قضیه وارینگ',       subtopic: 'هر n = مجموع حداکثر k مکعب/...',        examples: ['هر n=مجموع ۴ مجذور(فرما)'] },
        { day: 6, topic: 'اعداد کاتالان',     subtopic: 'Cₙ=C(2n,n)/(n+1)، تعداد پرانتز',       examples: ['C₃=5','C₄=14'] },
        { day: 7, topic: 'مرور رمزنگاری',     subtopic: 'RSA عملی',                               examples: ['رمزگذاری و رمزگشایی'] },
      ]},
      { week: 4, topics: [
        { day: 1, topic: 'توابع حسابی',       subtopic: 'τ(n)،σ(n)،φ(n)، ضرب‌پذیری',           examples: ['τ(12)=6','σ(6)=12'] },
        { day: 2, topic: 'فرضیه ریمان',       subtopic: 'ζ(s)=Σ1/nˢ، صفرهای غیربدیهی',         examples: ['ζ(2)=π²/6','ارتباط با اعداد اول'] },
        { day: 3, topic: 'قضیه اعداد اول',    subtopic: 'π(x)~x/ln(x)',                           examples: ['π(100)≈?','تخمین تعداد اول ≤1000'] },
        { day: 4, topic: 'فرم‌های دوگانی',   subtopic: 'x²+y²=n کی حل دارد؟',                  examples: ['50=1²+7²','نظریه فرما'] },
        { day: 5, topic: 'دنباله‌های مشهور',  subtopic: 'فیبوناچی mod p، دوره‌ای',               examples: ['Fib mod 7','gcd(Fₘ,Fₙ)=F_{gcd(m,n)}'] },
        { day: 6, topic: 'اعداد بدون مربع',   subtopic: 'squarefree، μ(n)≠0',                   examples: ['30 squarefree؟','اعداد squarefree ≤20'] },
        { day: 7, topic: 'آزمون ماه ۵',      subtopic: 'ارزیابی نظریه اعداد',                    examples: ['RSA','هم‌نهشتی','CRT'] },
      ]},
    ]
  },

  // ── ماه ۶ — احتمال و آمار ───────────────────────────────────────
  {
    month: 6, title: 'احتمال و آمار', level: 'intermediate', category: 'statistics',
    weeks: [
      { week: 1, topics: [
        { day: 1, topic: 'فضای نمونه',        subtopic: 'رویداد، متمم، اجتماع، اشتراک',            examples: ['پرتاب دو سکه → Ω','P(A∪B)=P(A)+P(B)-P(AB)'] },
        { day: 2, topic: 'احتمال شرطی',       subtopic: 'P(A|B)=P(AB)/P(B)',                       examples: ['کارت از خانه قلب | قرمز','P(A|B) که P(A∩B)=0.3,P(B)=0.5'] },
        { day: 3, topic: 'بیز',               subtopic: 'P(A|B)=P(B|A)P(A)/P(B)',                  examples: ['آزمایش بیماری با حساسیت ۹۵٪'] },
        { day: 4, topic: 'ترکیبیات',          subtopic: 'P(n,r)=n!/(n-r)!، C(n,r)=n!/(r!(n-r)!)', examples: ['P(8,3)','C(10,4)'] },
        { day: 5, topic: 'توزیع دوجمله‌ای',  subtopic: 'P(X=k)=C(n,k)pᵏ(1-p)^{n-k}',            examples: ['P(X=3) n=10,p=0.4','E[X]=np'] },
        { day: 6, topic: 'توزیع پواسون',      subtopic: 'P(X=k)=λᵏe^{-λ}/k!',                    examples: ['P(X=2) λ=3','تقریب دوجمله‌ای'] },
        { day: 7, topic: 'مرور احتمال',       subtopic: 'تمرین',                                   examples: ['بیز','دوجمله‌ای'] },
      ]},
      { week: 2, topics: [
        { day: 1, topic: 'متغیر تصادفی پیوسته',subtopic: 'PDF، CDF، E[X]=∫xf(x)dx',             examples: ['f(x)=2x,[0,1] → E[X]'] },
        { day: 2, topic: 'توزیع نرمال',        subtopic: 'N(μ,σ²)، جدول Z',                       examples: ['P(X<1.96) N(0,1)','نرمال‌سازی'] },
        { day: 3, topic: 'توزیع نمایی',        subtopic: 'f(x)=λe^{-λx}، بدون حافظه',            examples: ['P(X>2) λ=0.5','E[X]=1/λ'] },
        { day: 4, topic: 'قانون اعداد بزرگ',  subtopic: 'X̄→μ وقتی n→∞',                         examples: ['توضیح شهودی'] },
        { day: 5, topic: 'CLT قضیه حد مرکزی', subtopic: 'X̄~N(μ,σ²/n) برای n بزرگ',            examples: ['n=100,μ=50,σ=10 → P(X̄>52)'] },
        { day: 6, topic: 'برآورد نقطه‌ای',    subtopic: 'MLE، UMVUE',                             examples: ['MLE برای نرمال μ=x̄','MLE برای پواسون λ=x̄'] },
        { day: 7, topic: 'مرور توزیع‌ها',     subtopic: 'تمرین',                                  examples: ['نرمال','CLT'] },
      ]},
      { week: 3, topics: [
        { day: 1, topic: 'فاصله اطمینان',     subtopic: 'CI: x̄±z_{α/2}σ/√n',                   examples: ['CI 95٪ برای μ n=100,x̄=50,σ=10'] },
        { day: 2, topic: 'آزمون فرض',         subtopic: 'H₀، H₁، p-value، خطای نوع I/II',       examples: ['آزمون میانگین جامعه μ=50'] },
        { day: 3, topic: 'آزمون t',           subtopic: 't=(x̄-μ)/(s/√n)، df=n-1',             examples: ['n=16,x̄=52,s=8 → آزمون μ=50'] },
        { day: 4, topic: 'آزمون χ²',          subtopic: 'برازش نیکویی، استقلال',                  examples: ['جدول ۲×۲، P آزمون استقلال'] },
        { day: 5, topic: 'رگرسیون خطی',       subtopic: 'ŷ=β₀+β₁x، R²',                        examples: ['خط رگرسیون برای [(1,2),(2,4),(3,5)]'] },
        { day: 6, topic: 'همبستگی',           subtopic: 'r=Cov(X,Y)/(σ_X σ_Y)، [-1,1]',        examples: ['r برای [(1,1),(2,2),(3,3)]'] },
        { day: 7, topic: 'مرور استنتاج',      subtopic: 'تمرین',                                  examples: ['CI','آزمون t'] },
      ]},
      { week: 4, topics: [
        { day: 1, topic: 'ANOVA یک‌طرفه',    subtopic: 'مقایسه چند میانگین',                      examples: ['۳ گروه → F-test'] },
        { day: 2, topic: 'زنجیر مارکف',       subtopic: 'P_{ij}=P(X_{t+1}=j|X_t=i)',             examples: ['ماتریس انتقال آب‌وهوا'] },
        { day: 3, topic: 'توزیع‌های ربط‌دار', subtopic: 'گاما، بتا، chi-square',                  examples: ['X~χ²(5) → E[X]=5'] },
        { day: 4, topic: 'کرنل چگالی',        subtopic: 'تخمین KDE',                              examples: ['KDE vs هیستوگرام'] },
        { day: 5, topic: 'بوت‌استرپ',         subtopic: 'Resampling، CI بوت‌استرپ',               examples: ['CI بوت‌استرپ از نمونه کوچک'] },
        { day: 6, topic: 'آمار بیزی',         subtopic: 'Prior→Posterior: P(θ|data)∝P(data|θ)P(θ)', examples: ['سکه با prior Beta(2,2)'] },
        { day: 7, topic: 'آزمون ماه ۶',      subtopic: 'ارزیابی احتمال و آمار',                  examples: ['CLT','رگرسیون','بیز'] },
      ]},
    ]
  },

  // ── ماه ۷ تا ۱۲ — پیشرفته ────────────────────────────────────────
  {
    month: 7, title: 'آنالیز ریاضی', level: 'advanced', category: 'analysis',
    weeks: [
      { week: 1, topics: [
        { day: 1, topic: 'حد دنباله',         subtopic: 'تعریف ε-N: |aₙ-L|<ε برای n>N',          examples: ['lim 1/n=0 با ε','lim n/(n+1)=1'] },
        { day: 2, topic: 'سری عددی',          subtopic: 'همگرایی، آزمون‌های d\'Alembert/Cauchy',  examples: ['Σ1/n² (همگرا)','Σ1/n (واگرا)'] },
        { day: 3, topic: 'سری توانی',         subtopic: 'شعاع همگرایی R=1/limsup|aₙ|^{1/n}',    examples: ['Σxⁿ/n! → eˣ','R برای Σnxⁿ'] },
        { day: 4, topic: 'همگرایی یکنواخت',  subtopic: 'فرق با نقطه‌ای، حد تابعی',               examples: ['fₙ(x)=xⁿ روی [0,1]'] },
        { day: 5, topic: 'توپولوژی R',         subtopic: 'باز، بسته، فشردگی',                      examples: ['(0,1) باز، [0,1] فشرده'] },
        { day: 6, topic: 'قضیه هاین-بورل',    subtopic: 'فشرده در Rⁿ ↔ کران‌دار و بسته',         examples: ['[0,1] فشرده، (0,1) نه'] },
        { day: 7, topic: 'مرور آنالیز ۱',    subtopic: 'تمرین',                                   examples: ['سری','همگرایی'] },
      ]},
      { week: 2, topics: [
        { day: 1, topic: 'حساب چندمتغیره',   subtopic: 'مشتق جزئی ∂f/∂x',                       examples: ['∂(x²y)/∂x=2xy','∂(e^{xy})/∂y'] },
        { day: 2, topic: 'گرادیان',           subtopic: '∇f=(∂f/∂x,∂f/∂y,...)',                  examples: ['∇(x²+y²)=(2x,2y)','جهت بیشینه رشد'] },
        { day: 3, topic: 'قاعده زنجیره چندمتغیره',subtopic: 'dz/dt=∂z/∂x·dx/dt+∂z/∂y·dy/dt', examples: ['z=x²+y², x=cos(t), y=sin(t)'] },
        { day: 4, topic: 'ماتریس ژاکوبی',    subtopic: 'J=[∂fᵢ/∂xⱼ]',                          examples: ['J برای f(x,y)=(x+y,xy)'] },
        { day: 5, topic: 'قضیه تابع ضمنی',   subtopic: 'F(x,y)=0 → dy/dx=-Fₓ/F_y',            examples: ['x²+y²=25 → dy/dx'] },
        { day: 6, topic: 'انتگرال دوگانه',    subtopic: '∫∫_D f(x,y)dA',                         examples: ['∫_0^1∫_0^1 xy dxdy'] },
        { day: 7, topic: 'مرور آنالیز ۲',    subtopic: 'تمرین',                                   examples: ['گرادیان','انتگرال دوگانه'] },
      ]},
      { week: 3, topics: [
        { day: 1, topic: 'بهینه‌سازی چندمتغیره',subtopic: '∇f=0، ماتریس هسین H',              examples: ['مینیمم f(x,y)=x²+y²-4x-2y'] },
        { day: 2, topic: 'لاگرانژ',           subtopic: '∇f=λ∇g روی g(x,y)=0',                  examples: ['بیشینه f=xy روی x+y=10'] },
        { day: 3, topic: 'انتگرال خطی',       subtopic: '∫_C F·dr',                              examples: ['∫_C (x²,xy)·dr روی y=x از 0 تا 1'] },
        { day: 4, topic: 'قضیه گرین',         subtopic: '∮_C P dx+Q dy=∫∫(∂Q/∂x-∂P/∂y)dA',    examples: ['∮_C x²dy-y²dx روی دایره'] },
        { day: 5, topic: 'انتگرال سطح',       subtopic: '∫∫_S F·n dS',                          examples: ['شار از مکعب'] },
        { day: 6, topic: 'قضیه استوکس',       subtopic: '∮_C F·dr=∫∫_S (∇×F)·dS',            examples: ['∮ F·dr → قضیه استوکس'] },
        { day: 7, topic: 'مرور آنالیز ۳',    subtopic: 'تمرین',                                   examples: ['لاگرانژ','گرین'] },
      ]},
      { week: 4, topics: [
        { day: 1, topic: 'تحلیل عملکرد فوریه', subtopic: 'فضای L²، سری فوریه L²',             examples: ['f(x)=x در L²[-π,π]'] },
        { day: 2, topic: 'فضای هیلبرت',       subtopic: '<f,g>=∫fg، پایه متعامد',              examples: ['sin(nx) پایه متعامد در L²'] },
        { day: 3, topic: 'عملگرهای خطی',      subtopic: 'نرم عملگر ||T||',                       examples: ['T:L²→L² عملگر ضرب'] },
        { day: 4, topic: 'قضیه هان-باناخ',    subtopic: 'بسط تابعی خطی پیوسته',                 examples: ['کاربرد در PDE'] },
        { day: 5, topic: 'آنالیز تابعی مقدمه',subtopic: 'فضاهای Lᵖ، نابرابری هلدر',            examples: ['||fg||₁≤||f||_p·||g||_q'] },
        { day: 6, topic: 'توزیع دیراک',       subtopic: 'δ(x): ∫δ(x-a)f(x)dx=f(a)',           examples: ['Green function، L{δ}=1'] },
        { day: 7, topic: 'آزمون ماه ۷',      subtopic: 'ارزیابی آنالیز',                         examples: ['گرادیان','لاگرانژ','استوکس'] },
      ]},
    ]
  },

  { month: 8,  title: 'آنالیز مختلط', level: 'advanced', category: 'complex_analysis',
    weeks: [{week:1,topics:[{day:1,topic:'اعداد مختلط کامل',subtopic:'z=x+iy، قطبی، نمودار آرگان',examples:['|z|','arg(z)','e^{iπ}=-1']},{day:2,topic:'تابع مختلط',subtopic:'f:C→C، تحلیلی',examples:['f(z)=z²','sin(z)','e^z']},{day:3,topic:'معادلات کوشی-ریمان',subtopic:'∂u/∂x=∂v/∂y، ∂u/∂y=-∂v/∂x',examples:['f(z)=z² → CR']},{day:4,topic:'انتگرال مختلط',subtopic:'∮_C f(z)dz',examples:['∮|z|=1 z² dz']},{day:5,topic:'قضیه کوشی',subtopic:'∮_C f(z)dz=0 وقتی f تحلیلی',examples:['قضیه انتگرال کوشی']},{day:6,topic:'قضیه باقیمانده',subtopic:'Res(f,a)، ∮=2πiΣRes',examples:['∮ 1/(z²+1) dz']},{day:7,topic:'مرور مختلط',subtopic:'تمرین',examples:['CR','باقیمانده']}]},{week:2,topics:[{day:1,topic:'قضیه باقیمانده کاربرد',subtopic:'انتگرال‌های حقیقی با کمک مختلط',examples:['∫_{-∞}^∞ 1/(x²+1)dx=π']},{day:2,topic:'نگاشت مختلط',subtopic:'نگاشت مقیاس، دایره‌ها',examples:['w=z²']},{day:3,topic:'نگاشت مبیوس',subtopic:'w=(az+b)/(cz+d)',examples:['دایره → دایره']},{day:4,topic:'سری لوران',subtopic:'f(z)=Σaₙ(z-a)ⁿ برای n=-∞ تا ∞',examples:['لوران 1/(z(z-1))']},{day:5,topic:'نقاط تکین',subtopic:'قطبی، ذاتی، برداشتنی',examples:['sin(z)/z در z=0','1/z² در z=0']},{day:6,topic:'تبدیل کنفورم',subtopic:'نگاشت زاویه‌حفظ',examples:['w=eˣ، w=log(z)']},{day:7,topic:'آزمون ماه ۸',subtopic:'ارزیابی مختلط',examples:['CR','باقیمانده','لوران']}]},{week:3,topics:[{day:1,topic:'تابع گاما',subtopic:'Γ(n+1)=n!، Γ(1/2)=√π',examples:['Γ(3)=2!','Γ(1/2)']},{day:2,topic:'تابع بتا',subtopic:'B(m,n)=Γ(m)Γ(n)/Γ(m+n)',examples:['B(2,3)=1/12']},{day:3,topic:'تابع زتا ریمان',subtopic:'ζ(s)=Σn^{-s}، ζ(2)=π²/6',examples:['ζ(2)','ζ(4)=π⁴/90']},{day:4,topic:'اصل ماکزیمم مدول',subtopic:'|f| max روی مرز',examples:['f(z)=z روی |z|≤1']},{day:5,topic:'قضیه رونگه',subtopic:'تقریب تابع تحلیلی با چندجمله‌ای',examples:['کاربرد در عددی']},{day:6,topic:'توپولوژی مختلط',subtopic:'صفحه ریمان',examples:['∞ نقطه','کره ریمان']},{day:7,topic:'مرور پیشرفته',subtopic:'تمرین',examples:['گاما','زتا']}]},{week:4,topics:[{day:1,topic:'قضیه تابع صریح',subtopic:'معادلات مختلط → تابع یکتا',examples:['f(z)=z² → ریشه']},{day:2,topic:'قضیه آرگومان',subtopic:'تعداد صفرها با انتگرال مختلط',examples:['تعداد صفر z³-1=0']},{day:3,topic:'نظریه آنالیتیک',subtopic:'بسط توانی همه جا',examples:['eˣ، sin(x) تحلیلی']},{day:4,topic:'قضیه یکتایی',subtopic:'f=g روی مجموعه حد → f=g همه جا',examples:['کاربرد در آنالیز']},{day:5,topic:'انتگرال‌های خاص',subtopic:'∫₀^∞ sin(x)/x dx=π/2 با مختلط',examples:['∫sin(x)/x dx','∫e^{-x²}dx=√π/2']},{day:6,topic:'جمع‌بندی مختلط',subtopic:'همه مفاهیم',examples:['ترکیب سری و انتگرال']},{day:7,topic:'آزمون ماه ۸',subtopic:'ارزیابی نهایی',examples:['باقیمانده','گاما','انتگرال']}]}]
  },

  { month: 9,  title: 'ترکیبیات پیشرفته و گراف', level: 'advanced', category: 'combinatorics', weeks:[{week:1,topics:[{day:1,topic:'اصل شمارش',subtopic:'ضرب، جمع، مکمل',examples:['کلمات ۴ حرفی از ABCD','C(52,5) دست پوکر']},{day:2,topic:'اصل نامتناهی لانه کبوتر',subtopic:'+1 کبوتر → یک لانه ≥2',examples:['5 عدد از 1..8 → دو جمع می‌شن به 9']},{day:3,topic:'اصل شمول و طرد',subtopic:'|A∪B|=|A|+|B|-|A∩B|',examples:['|A∪B∪C|','1..100 بخش‌پذیر بر 2 یا 3']},{day:4,topic:'گراف تعریف',subtopic:'رأس، یال، مسیر، چرخه',examples:['درجه رأس','مجموع درجات=2|E|']},{day:5,topic:'گراف دوبخشی',subtopic:'V=A∪B، یال فقط بین A و B',examples:['مچینگ کامل','قضیه هال']},{day:6,topic:'درخت',subtopic:'گراف همبند بدون چرخه، |E|=|V|-1',examples:['درخت پوشا','کروسکال']},{day:7,topic:'مرور گراف ۱',subtopic:'تمرین',examples:['درجه','مسیر','درخت']}]},{week:2,topics:[{day:1,topic:'مسیر اویلر/هامیلتون',subtopic:'اویلر: همه یال‌ها، هامیلتون: همه رأس‌ها',examples:['پل کونیگسبرگ','مشکل فروشنده']},{day:2,topic:'رنگ‌آمیزی گراف',subtopic:'χ(G)، قضیه چهار رنگ',examples:['K₄ نیاز ۴ رنگ','χ(G)≤Δ(G)+1']},{day:3,topic:'جریان شبکه',subtopic:'max-flow min-cut قضیه فورد-فالکرسون',examples:['شبکه ۴ رأسی']},{day:4,topic:'گراف تصادفی',subtopic:'G(n,p) اردوش-رنی',examples:['عتبه P=ln(n)/n همبندی']},{day:5,topic:'ماتریس مجاورت',subtopic:'Aᵏ_{ij}=تعداد مسیر طول k',examples:['مسیر طول ۲ در K₄']},{day:6,topic:'طیف گراف',subtopic:'eigenvalue ماتریس مجاورت',examples:['طیف Kₙ']},{day:7,topic:'مرور گراف ۲',subtopic:'تمرین',examples:['جریان','رنگ']}]},{week:3,topics:[{day:1,topic:'ترکیبیات شمارشی',subtopic:'اعداد استیرلینگ',examples:['S(n,k)','تعداد تقسیم n به k']},{day:2,topic:'اعداد کاتالان',subtopic:'Cₙ=C(2n,n)/(n+1)',examples:['Cₙ مسیرهای شبکه','Cₙ درخت']},{day:3,topic:'توابع مولده',subtopic:'G(x)=Σaₙxⁿ، ضرب → کانوالوشن',examples:['G برای Fib']},{day:4,topic:'بازگشت',subtopic:'aₙ=f(aₙ₋₁,...)، حل بازگشت خطی',examples:['T(n)=2T(n/2)+n → O(nlogn)']},{day:5,topic:'دنباله‌ها OEIS',subtopic:'اعداد بل، پارتیشن',examples:['بل B₀..B₅','تعداد پارتیشن 5']},{day:6,topic:'حساب ماتریسی گراف',subtopic:'A^k → مسیر طول k',examples:['مسیرهای کوتاه با ضرب']},{day:7,topic:'مرور ترکیبیات',subtopic:'تمرین',examples:['تابع مولده','بازگشت']}]},{week:4,topics:[{day:1,topic:'احتمال گسسته پیشرفته',subtopic:'مارتینگل',examples:['قمار عادلانه']},{day:2,topic:'رمزنگاری گراف',subtopic:'رمز شبکه',examples:['network coding']},{day:3,topic:'الگوریتم Dijkstra',subtopic:'کوتاه‌ترین مسیر وزن‌دار',examples:['گراف ۵ رأسی']},{day:4,topic:'NP کامل',subtopic:'P vs NP، SAT، TSP',examples:['کاهش 3SAT به clique']},{day:5,topic:'رمزنگاری مدرن ECC',subtopic:'منحنی بیضوی، گراف تصادفی',examples:['y²=x³+ax+b']},{day:6,topic:'هایپرگراف',subtopic:'ابرگراف، رنگ‌آمیزی',examples:['ابریال، فانوس فانو']},{day:7,topic:'آزمون ماه ۹',subtopic:'ارزیابی ترکیبیات',examples:['گراف','ترکیبیات','باز پذیری']}]}]
  },

  { month: 10, title: 'توپولوژی و هندسه', level: 'advanced', category: 'topology', weeks:[{week:1,topics:[{day:1,topic:'فضاهای متریک',subtopic:'d(x,y)≥0، تثلیث',examples:['دیسکرت','اقلیدسی','sup']},{day:2,topic:'همبندی',subtopic:'همبند=تجزیه ناپذیر',examples:['(0,1) همبند','ℚ ناهمبند']},{day:3,topic:'همبندی مسیری',subtopic:'هر دو نقطه با مسیر',examples:['ℝⁿ همبند مسیری']},{day:4,topic:'نگاشت پیوسته',subtopic:'Inverse image باز/بسته باز است',examples:['f:ℝ→ℝ پیوسته']},{day:5,topic:'هموتوپی',subtopic:'تبدیل پیوسته بین نگاشت‌ها',examples:['حلقه در ℝ² هموتوپیک به نقطه']},{day:6,topic:'گروه بنیادی',subtopic:'π₁(X,x₀)، حلقه‌های تقلیل‌ناپذیر',examples:['π₁(S¹)=ℤ']},{day:7,topic:'مرور توپولوژی',subtopic:'تمرین',examples:['همبندی','هموتوپی']}]},{week:2,topics:[{day:1,topic:'خمینه',subtopic:'فضای n-بعدی موضعاً مثل ℝⁿ',examples:['کره S²','تور']},{day:2,topic:'مشخصه اویلر',subtopic:'χ=V-E+F',examples:['χ(کره)=2','χ(تور)=0']},{day:3,topic:'قضیه طبقه‌بندی',subtopic:'خمینه بسته مشخصه تعیین می‌کند',examples:['g ≥0 شاخص جنس']},{day:4,topic:'میانگین تقعر',subtopic:'Gaussian curvature K',examples:['K(کره)=1/r²','K(صفحه)=0']},{day:5,topic:'قضیه گاوس-بونه',subtopic:'∫∫K dA=2πχ',examples:['کره: ∫4π=2π·2']},{day:6,topic:'فیبر باندل',subtopic:'E→B فیبر F',examples:['Möbius strip']},{day:7,topic:'مرور هندسه',subtopic:'تمرین',examples:['χ','خمینه']}]},{week:3,topics:[{day:1,topic:'هندسه ریمانی',subtopic:'متریک ریمانی g_{ij}',examples:['ℝⁿ','کره']},{day:2,topic:'ژئودزیک',subtopic:'کوتاه‌ترین مسیر روی خمینه',examples:['دایره بزرگ روی کره']},{day:3,topic:'انحنا ریمانی',subtopic:'R^i_{jkl}',examples:['R=0 → فضای مسطح']},{day:4,topic:'نسبیت عام مقدمه',subtopic:'g_{μν}، معادله اینشتین',examples:['G_{μν}=8πT_{μν}']},{day:5,topic:'فضازمان مینکوفسکی',subtopic:'ds²=-c²dt²+dx²+dy²+dz²',examples:['تفاوت با اقلیدسی']},{day:6,topic:'سیاه‌چاله',subtopic:'متریک شوارتشیلد',examples:['r_s=2GM/c²']},{day:7,topic:'مرور هندسه ۲',subtopic:'تمرین',examples:['ژئودزیک','انحنا']}]},{week:4,topics:[{day:1,topic:'جبر همولوژی',subtopic:'H_n(X)، دنباله مایر-ویتوریس',examples:['H_*(S¹)']},{day:2,topic:'فرم‌های دیفرانسیل',subtopic:'p-form، d: Ω^p→Ω^{p+1}',examples:['df=∂f/∂x dx+∂f/∂y dy']},{day:3,topic:'قضیه استوکس کلی',subtopic:'∫_M dω=∫_{∂M} ω',examples:['گرین، دیورژانس، استوکس کلاسیک']},{day:4,topic:'کوهمولوژی دو-رام',subtopic:'H^p_{dR}',examples:['H^1(S¹)=ℝ']},{day:5,topic:'K-نظریه',subtopic:'بسته‌های برداری',examples:['K(S²)']},{day:6,topic:'جمع‌بندی',subtopic:'همه مفاهیم',examples:['ارتباط توپولوژی-هندسه']},{day:7,topic:'آزمون ماه ۱۰',subtopic:'ارزیابی توپولوژی',examples:['خمینه','هموتوپی','گاوس-بونه']}]}]
  },

  { month: 11, title: 'جبر انتزاعی', level: 'advanced', category: 'abstract_algebra', weeks:[{week:1,topics:[{day:1,topic:'گروه تعریف',subtopic:'بستگی، تبادل‌پذیری، عنصر همانی، معکوس',examples:['ℤ گروه؟','S₃ غیرآبلی']},{day:2,topic:'زیرگروه',subtopic:'H≤G، قضیه لاگرانژ |H|✤|G|',examples:['زیرگروه‌های ℤ₁₂','|H|باید |G| را تقسیم کند']},{day:3,topic:'کلاس هم‌ارز',subtopic:'aH، HK، ایندکس [G:H]',examples:['کلاس‌های ℤ modulo n']},{day:4,topic:'زیرگروه نرمال',subtopic:'N◁G ↔ gNg⁻¹=N',examples:['هسته هومومورفیسم','An◁Sn']},{day:5,topic:'گروه خارج‌قسمت',subtopic:'G/N، قضیه ایزومورفیسم اول',examples:['ℤ/nℤ','S₃/A₃≅ℤ₂']},{day:6,topic:'هومومورفیسم',subtopic:'φ:G→H، هسته، تصویر',examples:['φ:ℤ→ℤₙ','det:GLₙ→ℝ*']},{day:7,topic:'مرور گروه',subtopic:'تمرین',examples:['لاگرانژ','نرمال']}]},{week:2,topics:[{day:1,topic:'قضیه سیلو',subtopic:'p-زیرگروه سیلو وجود دارد',examples:['گروه مرتبه 12 → سیلو']},{day:2,topic:'حلقه',subtopic:'(R,+,·)، توزیع‌پذیری',examples:['ℤ,ℝ,ℤ[x]']},{day:3,topic:'ایده‌آل',subtopic:'I◁R، حلقه خارج‌قسمت',examples:['nℤ◁ℤ','2ℤ+3ℤ=ℤ']},{day:4,topic:'حلقه PID',subtopic:'هر ایده‌آل = (a)',examples:['ℤ PID','ℤ[x] نه PID']},{day:5,topic:'حوزه تجزیه یکتا',subtopic:'UFD، عوامل اول',examples:['ℤ UFD','تجزیه x²-5=...']},{day:6,topic:'میدان',subtopic:'حلقه که هر غیرصفر معکوس دارد',examples:['ℚ,ℝ,ℤ_p (p اول)']},{day:7,topic:'مرور جبر ۲',subtopic:'تمرین',examples:['حلقه','ایده‌آل']}]},{week:3,topics:[{day:1,topic:'پسوند میدان',subtopic:'[E:F]=dim_F(E)',examples:['[ℝ:ℚ]=∞','[ℂ:ℝ]=2']},{day:2,topic:'چندجمله‌ای مینیمم',subtopic:'کمترین درجه p(x) که p(α)=0',examples:['minpoly(√2)=x²-2']},{day:3,topic:'میدان شکافتی',subtopic:'همه ریشه‌ها داخل F',examples:['ℚ(√2) شکافتی x²-2']},{day:4,topic:'نظریه گالوا',subtopic:'Gal(E/F)، قضیه گالوا',examples:['Gal(ℚ(√2)/ℚ)≅ℤ₂']},{day:5,topic:'قابلیت حل با رادیکال',subtopic:'S₅ غیرحل‌پذیر → درجه 5 با فرمول نداریم',examples:['درجه 1,2,3,4 حل‌پذیر']},{day:6,topic:'کنستراکشن با پرگار و خط‌کش',subtopic:'√2 بله، ∛2 خیر',examples:['چرا تثلیث زاویه نمی‌شود']},{day:7,topic:'مرور گالوا',subtopic:'تمرین',examples:['Galois group','حل‌پذیری']}]},{week:4,topics:[{day:1,topic:'جبر چندخطی',subtopic:'تانسور، ضرب خارجی',examples:['T=u⊗v','دترمینان = فرم خارجی']},{day:2,topic:'جبر لی مقدمه',subtopic:'[X,Y]=XY-YX، جبر لی',examples:['so(3)','sl(2)']},{day:3,topic:'نظریه نمایش',subtopic:'ρ:G→GL(V)، کاراکتر',examples:['نمایش S₃']},{day:4,topic:'جبر هاپف',subtopic:'ضرب + ضرب همکنا',examples:['گروه → جبر هاپف']},{day:5,topic:'دسته‌بندی مدول',subtopic:'Ext، Tor، همولوژی جبری',examples:['Ext¹(ℤ_n,ℤ)=ℤ_n']},{day:6,topic:'جمع‌بندی جبر',subtopic:'گروه→حلقه→میدان→گالوا',examples:['مسیر کامل']},{day:7,topic:'آزمون ماه ۱۱',subtopic:'ارزیابی جبر انتزاعی',examples:['گروه','گالوا','حلقه']}]}]
  },

  { month: 12, title: 'المپیاد و مسائل رقابتی', level: 'advanced', category: 'olympiad', weeks:[{week:1,topics:[{day:1,topic:'نامساوی AM-GM',subtopic:'(a+b)/2≥√(ab)',examples:['a²+b²≥2ab','AM-GM برای 3 متغیر']},{day:2,topic:'نامساوی کوشی-شوارتز',subtopic:'(Σaᵢbᵢ)²≤(Σaᵢ²)(Σbᵢ²)',examples:['اثبات، کاربرد در المپیاد']},{day:3,topic:'نامساوی جنسن',subtopic:'φ(E[X])≤E[φ(X)] برای φ محدب',examples:['ln محدب → نامساوی']},{day:4,topic:'نامساوی چبیشف',subtopic:'(1/n)Σaᵢbᵢ≥(1/n)Σaᵢ·(1/n)Σbᵢ',examples:['همنوا→ضرب میانگین']},{day:5,topic:'تکنیک SOS',subtopic:'Sum of Squares، تجزیه',examples:['a²+b²+c²-ab-bc-ca=(1/2)Σ(a-b)²']},{day:6,topic:'تکنیک پیکوک',subtopic:'uvw method',examples:['مسئله با شرط a+b+c=1']},{day:7,topic:'مرور نامساوی',subtopic:'تمرین',examples:['AM-GM','CS','جنسن']}]},{week:2,topics:[{day:1,topic:'ترکیبیات المپیاد',subtopic:'مسائل شمارشی سخت',examples:['قمر دو رنگ M×N']},{day:2,topic:'نظریه اعداد المپیاد',subtopic:'مسائل با هم‌نهشتی',examples:['n|2ⁿ-1 چه n؟']},{day:3,topic:'هندسه المپیاد',subtopic:'قضیه قطبی، توان نقطه نسبت به دایره',examples:['قضیه رادیکال محور']},{day:4,topic:'هندسه تصویری',subtopic:'چهارضلعی محاطی، قضیه بطلمیوس',examples:['AC·BD=AB·CD+AD·BC']},{day:5,topic:'مسائل پویا',subtopic:'برنامه‌ریزی پویا ترکیبیاتی',examples:['تعداد تقسیم n به مجموع k']},{day:6,topic:'قضیه نقطه ثابت',subtopic:'بروور، باناخ',examples:['پیمان رنگ‌ها']},{day:7,topic:'مرور هندسه المپیاد',subtopic:'تمرین',examples:['دایره‌ها','چهارضلعی']}]},{week:3,topics:[{day:1,topic:'مسائل IMO کلاسیک',subtopic:'IMO 1988 مسئله 6',examples:['a²+b²≡0(mod(ab+1)) → (a/b)=k²']},{day:2,topic:'IMO 2019',subtopic:'مسئله‌های انتخابی',examples:['مسئله ۱','مسئله ۲']},{day:3,topic:'ترکیب تکنیک‌ها',subtopic:'ترکیب جبر+هندسه+عدد',examples:['مسئله ترکیبی']},{day:4,topic:'استراتژی مسابقه',subtopic:'مدیریت زمان، سبک نوشتن',examples:['چگونه اثبات بنویسیم']},{day:5,topic:'اشتباهات رایج',subtopic:'فرض غلط، تعمیم اشتباه',examples:['مثال‌های رد قضیه']},{day:6,topic:'ریاضیات زیبا',subtopic:'ساده‌ترین اثبات ممکن',examples:['Proofs from THE BOOK']},{day:7,topic:'مرور المپیاد',subtopic:'تمرین نهایی',examples:['ترکیب همه تکنیک‌ها']}]},{week:4,topics:[{day:1,topic:'مسائل کدگذاری',subtopic:'مسائل ریاضی در برنامه‌نویسی رقابتی',examples:['Project Euler #1','سری فیبوناچی mod p']},{day:2,topic:'ریاضیات احتمالاتی',subtopic:'روش احتمالی اردوش',examples:['وجود ساختار با احتمال']},{day:3,topic:'تقارن در مسائل',subtopic:'استفاده از تقارن برای ساده‌سازی',examples:['مسئله تار عنکبوت']},{day:4,topic:'تبدیل مسئله',subtopic:'تغییر متغیر، دوگان',examples:['مسئله مسیر ← سری']},{day:5,topic:'ریاضیات تجربی',subtopic:'کشف الگو با محاسبه عددی',examples:['آیا π عدد نرمال است؟']},{day:6,topic:'فلسفه ریاضیات',subtopic:'کامل‌ناپذیری گودل',examples:['گزاره‌های اثبات‌ناپذیر']},{day:7,topic:'آزمون نهایی ماه ۱۲',subtopic:'ارزیابی جامع ۱۲ ماه',examples:['المپیاد','نامساوی','ترکیبیات']}]}]
  },
];

// ════════════════════════════════════════════════════════════════════
// توکن بهینه — هر درس = ۱ API call با prompt فشرده
// ════════════════════════════════════════════════════════════════════
const TEACHER_SYSTEM_PROMPT = `You are a mathematics KNOWLEDGE ENCODER for an AI system.
Your job: Given a math topic + examples, produce a MINIMAL but COMPLETE structured lesson.
OUTPUT FORMAT (JSON only, no markdown):
{
  "concept": "one-line core definition in Farsi",
  "formula": "LaTeX formula",
  "keyFacts": ["fact1","fact2","fact3"],
  "solvedExamples": [{"problem":"...","solution":"...","steps":["1)...","2)..."]}],
  "commonErrors": ["error1"],
  "prerequisite": ["topic1"]
}
Rules:
- Be extremely concise (minimize tokens)
- Focus on PATTERN not computation
- Persian language preferred for explanations
- LaTeX for all math`;

// ════════════════════════════════════════════════════════════════════
// MAIN
// ════════════════════════════════════════════════════════════════════
async function main() {
  const db = new DatabaseManager();
  await db.init();

  if (args.status) { await showStatus(db); process.exit(0); }
  if (args.preview) { showPreview(); process.exit(0); }
  if (args.seed) { await seedCurriculum(db); process.exit(0); }

  const targetMonth = Number(args.month) || getCurrentMonth(db);
  await runDailySession(db, targetMonth);
  process.exit(0);
}

// ════════════════════════════════════════════════════════════════════
// بارگذاری برنامه درسی در دیتابیس
// ════════════════════════════════════════════════════════════════════
async function seedCurriculum(db) {
  console.log('\n📚 بارگذاری برنامه درسی ۱۲ ماهه...\n');
  let count = 0;
  for (const month of CURRICULUM_12_MONTHS) {
    for (const wk of month.weeks) {
      for (const lesson of wk.topics) {
        try {
          db._getStatement(`
            INSERT OR IGNORE INTO curriculum (month,week,day,topic,subtopic,level,category,examples)
            VALUES (?,?,?,?,?,?,?,?)
          `).run(
            month.month, wk.week, lesson.day,
            lesson.topic, lesson.subtopic,
            month.level, month.category,
            JSON.stringify(lesson.examples)
          );
          count++;
        } catch(e) { /* already exists */ }
      }
    }
  }
  console.log(`✅ ${count} درس بارگذاری شد در curriculum`);
}

// ════════════════════════════════════════════════════════════════════
// جلسه روزانه — ۱ ساعت = ۵-۸ درس
// ════════════════════════════════════════════════════════════════════
async function runDailySession(db, targetMonth) {
  const today = new Date().toISOString().split('T')[0];
  console.log(`\n🎓 Teacher Session — ${today} — ماه ${targetMonth}`);
  console.log('='.repeat(55));

  // Check if already done today
  const existing = db._getStatement(
    "SELECT * FROM teacher_sessions WHERE sessionDate=? AND status='done'"
  ).get(today);
  if (existing) {
    console.log('✅ جلسه امروز قبلاً انجام شده است');
    console.log(`   درس‌ها: ${existing.lessonsCount} | توکن: ${existing.tokensUsed}`);
    return;
  }

  // Get today's lessons from curriculum
  const monthData = CURRICULUM_12_MONTHS.find(m => m.month === targetMonth);
  if (!monthData) { console.error(`❌ ماه ${targetMonth} در برنامه درسی وجود ندارد`); return; }

  // Determine which week+day we're on
  const progress = db._getStatement(
    "SELECT COUNT(*) as cnt FROM teacher_sessions WHERE month=? AND status='done'"
  ).get(targetMonth)?.cnt || 0;
  const weekIdx = Math.floor(progress / 7) % 4;
  const dayIdx  = progress % 7;

  const weekData = monthData.weeks[weekIdx];
  if (!weekData) { console.log(`✅ ماه ${targetMonth} کامل شده است!`); return; }

  const todayLesson = weekData.topics[dayIdx];
  if (!todayLesson) { console.log(`✅ هفته ${weekIdx+1} کامل شده`); return; }

  // Create session record
  const sessionId = db._getStatement(`
    INSERT INTO teacher_sessions (sessionDate,month,week,day,status)
    VALUES (?,?,?,?,?)
  `).run(today, targetMonth, weekIdx+1, dayIdx+1, 'running').lastInsertRowid;

  let totalTokens = 0, learnedCount = 0;
  const startTime = Date.now();

  console.log(`\n📖 درس امروز: ماه ${targetMonth} | هفته ${weekIdx+1} | روز ${dayIdx+1}`);
  console.log(`   موضوع: ${todayLesson.topic} (${monthData.level})`);
  console.log(`   دسته: ${monthData.category}\n`);

  // ── Check if already learned ──────────────────────────────────
  const alreadyKnown = db._getStatement(
    "SELECT COUNT(*) as cnt FROM learned_facts WHERE category=? AND topic=?"
  ).get(monthData.category, todayLesson.topic)?.cnt || 0;

  if (alreadyKnown > 0) {
    console.log(`⚡ قبلاً یاد گرفته شده (${alreadyKnown} حقیقت) — skip`);
    db._getStatement(
      "UPDATE teacher_sessions SET status='done',lessonsCount=0,tokensUsed=0,durationMs=?,summary=? WHERE id=?"
    ).run(Date.now()-startTime, 'already known', sessionId);
    return;
  }

  // ── Learn today's topic ────────────────────────────────────────
  console.log(`🔬 یادگیری: ${todayLesson.topic}...`);
  const result = await learnTopic(db, monthData, todayLesson);

  if (result) {
    totalTokens += result.tokens;
    learnedCount++;
    console.log(`  ✅ یاد گرفته شد | توکن: ${result.tokens}`);
    console.log(`  📝 مفهوم: ${result.data.concept?.substring(0,70) || '—'}`);
    if (result.data.keyFacts?.length) {
      console.log(`  🔑 نکات: ${result.data.keyFacts.slice(0,2).join(' | ').substring(0,80)}`);
    }
  }

  // ── Also learn examples into knowledge_base ───────────────────
  if (todayLesson.examples?.length) {
    console.log(`\n💡 ذخیره مثال‌ها در knowledge_base...`);
    for (const ex of todayLesson.examples.slice(0, 3)) {
      try {
        const key = `teacher:${monthData.category}:${todayLesson.topic}:${ex}`.toLowerCase().replace(/\s+/g,'_').substring(0,100);
        db._getStatement(`
          INSERT OR IGNORE INTO knowledge_base
          (queryKey,clarifiedQuery,rawQuery,category,difficulty,solutionMethod,latexSolution,domain,verified,confidence)
          VALUES (?,?,?,?,?,?,?,?,?,?)
        `).run(
          key,
          ex,
          ex,
          monthData.category,
          monthData.level,
          todayLesson.subtopic,
          todayLesson.subtopic,
          monthData.category,
          1,
          0.95
        );
      } catch {}
    }
    console.log(`  ✅ ${Math.min(todayLesson.examples.length, 3)} مثال ذخیره شد`);
  }

  // ── Update session ─────────────────────────────────────────────
  db._getStatement(`
    UPDATE teacher_sessions SET status='done',lessonsCount=?,questionsLearned=?,
    tokensUsed=?,durationMs=?,summary=? WHERE id=?
  `).run(learnedCount, todayLesson.examples?.length || 0, totalTokens, Date.now()-startTime,
    JSON.stringify({ topic: todayLesson.topic, tokens: totalTokens }), sessionId);

  const elapsed = ((Date.now() - startTime)/1000).toFixed(1);
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`✅ جلسه تمام شد — ${elapsed}s`);
  console.log(`   درس: ${todayLesson.topic}`);
  console.log(`   توکن مصرفی: ${totalTokens}`);
  console.log(`   پیشرفت ماه ${targetMonth}: روز ${progress+1} از 28`);
  console.log(`\n⏰ جلسه بعدی: فردا ساعت ۰۲:۰۰`);
}

// ════════════════════════════════════════════════════════════════════
// یادگیری یک مبحث با Mistral (حداقل توکن)
// ════════════════════════════════════════════════════════════════════
async function learnTopic(db, monthData, lesson) {
  const apiKey = process.env.MISTRAL_API_KEY?.trim();
  if (!apiKey || apiKey.includes('your_')) {
    console.log('  ⚠️  API key تنظیم نشده — ذخیره بدون AI');
    // Save structural data without API
    await saveLearnedFact(db, monthData, lesson, {
      concept: lesson.subtopic,
      formula: '',
      keyFacts: lesson.examples || [],
      solvedExamples: [],
      commonErrors: [],
      prerequisite: []
    });
    return { tokens: 0, data: { concept: lesson.subtopic } };
  }

  // Build ultra-compact prompt to minimize tokens
  const prompt = `Topic: ${lesson.topic}
Definition: ${lesson.subtopic}
Examples: ${(lesson.examples || []).join(', ')}
Level: ${monthData.level} | Category: ${monthData.category}

Create minimal structured lesson JSON.`;

  try {
    const resp = await fetch('https://api.mistral.ai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type':'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: 'mistral-small-latest',  // ← کم‌هزینه‌ترین مدل
        temperature: 0.1,
        max_tokens: 800,               // ← حداقل توکن
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: TEACHER_SYSTEM_PROMPT },
          { role: 'user', content: prompt }
        ]
      })
    });

    if (!resp.ok) {
      const err = await resp.text();
      console.log(`  ⚠️  API خطا: ${resp.status} — ${err.substring(0,80)}`);
      return null;
    }

    const data = await resp.json();
    const tokens = data.usage?.total_tokens || 0;
    let content = {};
    try { content = JSON.parse(data.choices[0].message.content); } catch {}

    await saveLearnedFact(db, monthData, lesson, content);
    return { tokens, data: content };
  } catch(e) {
    console.log(`  ⚠️  خطا: ${e.message?.substring(0,60)}`);
    return null;
  }
}

async function saveLearnedFact(db, monthData, lesson, content) {
  try {
    db._getStatement(`
      INSERT OR IGNORE INTO learned_facts
      (category,topic,level,fact,latex,examples,confidence,month)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(
      monthData.category,
      lesson.topic,
      monthData.level,
      content.concept || lesson.subtopic,
      content.formula || '',
      JSON.stringify({
        keyFacts: content.keyFacts || [],
        examples: content.solvedExamples || [],
        errors: content.commonErrors || [],
        prerequisites: content.prerequisite || []
      }),
      0.95,
      monthData.month
    );
  } catch {}
}

// ════════════════════════════════════════════════════════════════════
// UTILITIES
// ════════════════════════════════════════════════════════════════════
function getCurrentMonth(db) {
  try {
    const last = db._getStatement(
      "SELECT month FROM teacher_sessions WHERE status='done' ORDER BY id DESC LIMIT 1"
    ).get();
    if (last) return last.month;
  } catch {}
  return 1;
}

function showPreview() {
  console.log('\n📚 برنامه درسی ۱۲ ماهه ریاضی‌یار\n');
  console.log('─'.repeat(55));
  for (const m of CURRICULUM_12_MONTHS) {
    console.log(`\nماه ${m.month}: ${m.title} (${m.level}) [${m.category}]`);
    for (const wk of m.weeks) {
      console.log(`  هفته ${wk.week}:`);
      for (const t of wk.topics) {
        console.log(`    روز ${t.day}: ${t.topic} — ${t.subtopic?.substring(0,40)}`);
      }
    }
  }
  console.log(`\n📊 کل: ${CURRICULUM_12_MONTHS.reduce((s,m)=>s+m.weeks.reduce((ss,w)=>ss+w.topics.length,0),0)} درس در ۱۲ ماه`);
}

async function showStatus(db) {
  console.log('\n📊 وضعیت پیشرفت Teacher System\n');
  console.log('─'.repeat(50));

  // Sessions by month
  try {
    const rows = db._getStatement(`
      SELECT month, COUNT(*) as sessions, SUM(tokensUsed) as tokens, SUM(questionsLearned) as learned
      FROM teacher_sessions WHERE status='done'
      GROUP BY month ORDER BY month
    `).all();

    let totalTokens = 0, totalSessions = 0;
    for (const r of rows) {
      console.log(`ماه ${r.month}: ${r.sessions}/28 روز | ${r.tokens || 0} توکن | ${r.learned || 0} مثال`);
      totalTokens += r.tokens || 0;
      totalSessions += r.sessions;
    }

    console.log(`\n📈 کل جلسات: ${totalSessions}`);
    console.log(`🔤 کل توکن: ${totalTokens.toLocaleString()} ≈ $${(totalTokens*0.000002).toFixed(4)}`);

    // Learned facts
    const facts = db._getStatement("SELECT COUNT(*) as cnt, COUNT(DISTINCT category) as cats FROM learned_facts").get();
    const kb = db._getStatement("SELECT COUNT(*) as cnt FROM knowledge_base WHERE queryKey LIKE 'teacher:%'").get();
    console.log(`🧠 حقایق یاد گرفته: ${facts?.cnt || 0} (${facts?.cats || 0} دسته)`);
    console.log(`📚 knowledge_base: ${kb?.cnt || 0} مدخل`);

    // Months completed
    const completedMonths = rows.filter(r => r.sessions >= 28).length;
    console.log(`\n✅ ماه‌های کامل: ${completedMonths}/12`);
    console.log(`📅 ماه جاری: ${rows[rows.length-1]?.month || 1}`);

  } catch(e) {
    console.log('جلسه‌ای ثبت نشده — اجرا کنید: node scripts/teacher.mjs --seed');
  }
}

main().catch(e => { console.error('Teacher error:', e.message); process.exit(1); });
