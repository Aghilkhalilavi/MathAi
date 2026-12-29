from flask import Flask, request, jsonify
from flask_cors import CORS
import sympy as sp
import json
import os
import base64
from datetime import datetime
import re

app = Flask(__name__)
CORS(app)

# ── Helper Functions ──────────────────────────────────────

def clean_query(query):
    """پاکسازی و آماده‌سازی سوال"""
    # حذف فاصله‌های اضافی
    query = query.strip()
    
    # جایگزینی کاراکترهای خاص
    replacements = {
        '×': '*',
        '÷': '/',
        '^': '**',
        '√': 'sqrt',
        'π': 'pi',
        '∞': 'oo',
        '∫': 'integrate',
        '∑': 'sum',
        '∂': 'diff',
    }
    
    for old, new in replacements.items():
        query = query.replace(old, new)
    
    return query

def extract_math_expression(text):
    """استخراج عبارت ریاضی از متن"""
    # اگر داخل $...$ باشد
    if '$' in text:
        matches = re.findall(r'\$(.+?)\$', text)
        if matches:
            return matches[0]
    
    # اگر داخل \[...\] باشد
    if '\\[' in text:
        matches = re.findall(r'\\\[(.+?)\\\]', text)
        if matches:
            return matches[0]
    
    # اگر با \begin یا \end شروع شود
    if text.startswith('\\begin') or text.startswith('\\['):
        return text
    
    return text

def detect_operation(query):
    """تشخیص نوع عملیات ریاضی"""
    query_lower = query.lower()
    
    # تشخیص انتگرال
    if any(word in query_lower for word in ['انتگرال', 'integral', '∫', 'integrate', 'int']):
        return 'integrate'
    
    # تشخیص مشتق
    if any(word in query_lower for word in ['مشتق', 'derivative', '∂', 'diff']):
        return 'differentiate'
    
    # تشخیص حد
    if any(word in query_lower for word in ['حد', 'limit', 'lim']):
        return 'limit'
    
    # تشخیص معادله
    if '=' in query and not '==' in query:
        return 'equation'
    
    # تشخیص ماتریس
    if any(word in query_lower for word in ['ماتریس', 'matrix', '[[']):
        return 'matrix'
    
    # تشخیص جمع
    if any(word in query_lower for word in ['∑', 'sum', 'جمع']):
        return 'sum'
    
    return 'simplify'

# ── Math Operations ──────────────────────────────────────

def solve_equation(query):
    """حل معادله"""
    try:
        # جداسازی چپ و راست معادله
        parts = query.split('=')
        if len(parts) != 2:
            return None, None
        
        left = sp.sympify(parts[0].strip())
        right = sp.sympify(parts[1].strip())
        
        # ایجاد معادله
        equation = sp.Eq(left, right)
        
        # حل معادله
        solutions = sp.solve(equation)
        
        if not solutions:
            return None, "معادله جوابی ندارد"
        
        # فرمت‌بندی جواب‌ها
        if len(solutions) == 1:
            result = f"x = {solutions[0]}"
        else:
            result = f"x ∈ {solutions}"
        
        return solutions, result
        
    except Exception as e:
        return None, str(e)

def solve_integrate(query):
    """محاسبه انتگرال"""
    try:
        # یافتن عبارت داخل انتگرال
        match = re.search(r'(?:∫|integrate|int)[\s\(]*([^,)]+)[,\s]*(dx|dt|dy|dz)?', query, re.IGNORECASE)
        
        if match:
            integrand = match.group(1).strip()
            var = match.group(2) if match.group(2) else 'x'
        else:
            # اگر فرمت استاندارد نباشد
            cleaned = re.sub(r'∫|integrate|int', '', query)
            integrand = cleaned.strip()
            var = 'x'
        
        # تبدیل به sympy
        var_symbol = sp.Symbol(var)
        expr = sp.sympify(integrand)
        
        # محاسبه انتگرال
        result = sp.integrate(expr, var_symbol)
        
        return result, sp.latex(result)
        
    except Exception as e:
        return None, str(e)

def solve_differentiate(query):
    """محاسبه مشتق"""
    try:
        # یافتن عبارت
        match = re.search(r'(?:∂|diff|derivative)[\s\(]*([^,)]+)[,\s]*(x|t|y|z)?', query, re.IGNORECASE)
        
        if match:
            func = match.group(1).strip()
            var = match.group(2) if match.group(2) else 'x'
        else:
            # اگر فرمت استاندارد نباشد
            cleaned = re.sub(r'∂|diff|derivative', '', query)
            func = cleaned.strip()
            var = 'x'
        
        # تبدیل به sympy
        var_symbol = sp.Symbol(var)
        expr = sp.sympify(func)
        
        # محاسبه مشتق
        result = sp.diff(expr, var_symbol)
        
        return result, sp.latex(result)
        
    except Exception as e:
        return None, str(e)

def solve_limit(query):
    """محاسبه حد"""
    try:
        # یافتن عبارت حد
        match = re.search(r'(?:lim|limit)[\s\(]*([^,]+)[,\s]*(x|t|y|z)\s*[-–→➔>]+\s*([^,\)]+)', query, re.IGNORECASE)
        
        if match:
            func = match.group(1).strip()
            var = match.group(2).strip()
            point = match.group(3).strip()
        else:
            # اگر فرمت استاندارد نباشد
            cleaned = re.sub(r'lim|limit', '', query)
            parts = cleaned.split('->')
            if len(parts) != 2:
                return None, "فرمت حد نامعتبر است"
            
            func = parts[0].strip()
            var_point = parts[1].strip()
            var = var_point[0] if var_point else 'x'
            point = var_point[1:].strip() if len(var_point) > 1 else '0'
        
        # تبدیل به sympy
        var_symbol = sp.Symbol(var)
        expr = sp.sympify(func)
        point_val = sp.sympify(point)
        
        # محاسبه حد
        result = sp.limit(expr, var_symbol, point_val)
        
        return result, sp.latex(result)
        
    except Exception as e:
        return None, str(e)

def solve_matrix(query):
    """عملیات ماتریسی"""
    try:
        # استخراج ماتریس
        matrix_str = re.findall(r'\[\[.*?\]\]', query)
        if not matrix_str:
            return None, "ماتریس یافت نشد"
        
        # تبدیل به لیست
        matrix_list = eval(matrix_str[0])
        matrix = sp.Matrix(matrix_list)
        
        result = None
        operation = "simplify"
        
        if matrix.is_square:
            if 'det' in query.lower() or 'دترمینان' in query:
                result = matrix.det()
                operation = "determinant"
            elif 'trace' in query.lower() or 'رد' in query:
                result = matrix.trace()
                operation = "trace"
            elif 'inv' in query.lower() or 'معکوس' in query:
                result = matrix.inv()
                operation = "inverse"
            else:
                result = matrix
                operation = "matrix"
        else:
            if 'trans' in query.lower() or 'ترانهاده' in query:
                result = matrix.T
                operation = "transpose"
            else:
                result = matrix
                operation = "matrix"
        
        return result, operation
        
    except Exception as e:
        return None, str(e)

# ── Main Solve Function ──────────────────────────────────

def solve_math(query):
    """تابع اصلی حل مسائل ریاضی"""
    try:
        # پاکسازی سوال
        query = clean_query(query)
        
        # تشخیص نوع عملیات
        operation = detect_operation(query)
        
        result = {
            'ok': True,
            'query': query,
            'method': operation,
            'analysis': {
                'difficulty': 'intermediate',
                'type': 'symbolic'
            }
        }
        
        # اجرای عملیات مناسب
        if operation == 'equation':
            solutions, output = solve_equation(query)
            if solutions is not None:
                result['latex'] = sp.latex(solutions) if isinstance(solutions, list) else sp.latex(solutions)
                result['solution'] = output
            else:
                return {
                    'ok': False,
                    'error': f'خطا در حل معادله: {output}'
                }
                
        elif operation == 'integrate':
            result_expr, output = solve_integrate(query)
            if result_expr is not None:
                result['latex'] = output
                result['solution'] = str(result_expr)
            else:
                return {
                    'ok': False,
                    'error': f'خطا در محاسبه انتگرال: {output}'
                }
                
        elif operation == 'differentiate':
            result_expr, output = solve_differentiate(query)
            if result_expr is not None:
                result['latex'] = output
                result['solution'] = str(result_expr)
            else:
                return {
                    'ok': False,
                    'error': f'خطا در محاسبه مشتق: {output}'
                }
                
        elif operation == 'limit':
            result_expr, output = solve_limit(query)
            if result_expr is not None:
                result['latex'] = output
                result['solution'] = str(result_expr)
            else:
                return {
                    'ok': False,
                    'error': f'خطا در محاسبه حد: {output}'
                }
                
        elif operation == 'matrix':
            result_expr, op = solve_matrix(query)
            if result_expr is not None:
                result['latex'] = sp.latex(result_expr)
                result['solution'] = str(result_expr)
                result['method'] = f"matrix_{op}"
            else:
                return {
                    'ok': False,
                    'error': f'خطا در عملیات ماتریسی: {result_expr}'
                }
                
        else:  # simplify
            try:
                expr = sp.sympify(query)
                simplified = sp.simplify(expr)
                result['latex'] = sp.latex(simplified)
                result['solution'] = str(simplified)
                result['method'] = 'simplify'
            except Exception as e:
                # اگر ساده‌سازی نشد، به عنوان متن در نظر بگیر
                result['latex'] = f"\\text{{{query}}}"
                result['solution'] = query
                result['method'] = 'text'
                result['analysis']['type'] = 'text'
        
        return result
        
    except Exception as e:
        return {
            'ok': False,
            'error': f'خطا در حل مسئله: {str(e)}'
        }

# ── Explanation Function ─────────────────────────────────

def generate_explanation(topic):
    """تولید توضیح برای موضوع ریاضی"""
    
    topics = {
        'انتگرال': {
            'text': """🔢 **انتگرال‌گیری**

انتگرال‌گیری یکی از مفاهیم اساسی در حساب دیفرانسیل و انتگرال است.

**تعریف انتگرال معین:**
$$\\int_a^b f(x) dx = F(b) - F(a)$$

**انتگرال‌گیری جزء به جزء:**
$$\\int u dv = uv - \\int v du$$

**مثال:**
$$\\int x \\sin(x) dx = -x \\cos(x) + \\sin(x) + C$$

**کاربردها:**
- محاسبه مساحت زیر منحنی
- محاسبه حجم اجسام
- محاسبه مرکز جرم""",
            'latex': '\\int_a^b f(x) dx = F(b) - F(a)'
        },
        'مشتق': {
            'text': """📈 **مشتق‌گیری**

مشتق نرخ تغییر یک تابع نسبت به متغیر آن است.

**تعریف مشتق:**
$$f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x)}{h}$$

**قوانین مهم:**
- توانی: $$(x^n)' = nx^{n-1}$$
- ضرب: $$(fg)' = f'g + fg'$$
- زنجیره‌ای: $$(f(g(x)))' = f'(g(x))g'(x)$$

**مثال:**
$$\\frac{d}{dx}(x^2 \\sin(x)) = 2x \\sin(x) + x^2 \\cos(x)$$

**کاربردها:**
- یافتن نقاط بحرانی
- بهینه‌سازی توابع
- مدل‌سازی پدیده‌های فیزیکی""",
            'latex': "\\frac{d}{dx}f(x) = \\lim_{h\\to0} \\frac{f(x+h)-f(x)}{h}"
        },
        'ماتریس': {
            'text': """📊 **ماتریس‌ها**

ماتریس آرایه‌ای مستطیلی از اعداد است که در جبر خطی کاربرد دارد.

**ماتریس ۲×۲:**
$$A = \\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}$$

**دترمینان:**
$$\\det(A) = ad - bc$$

**مثال:**
برای ماتریس $$\\begin{bmatrix} 2 & 1 \\\\ 1 & 2 \\end{bmatrix}$$:
$$\\det = 2\\cdot2 - 1\\cdot1 = 3$$

**کاربردها:**
- حل دستگاه معادلات
- تبدیلات خطی
- پردازش تصویر""",
            'latex': 'A = \\begin{bmatrix} a_{11} & a_{12} \\\\ a_{21} & a_{22} \\end{bmatrix}'
        },
        'معادله': {
            'text': """✏️ **معادلات**

معادله یک عبارت ریاضی است که دو طرف آن با علامت مساوی به هم متصل شده‌اند.

**معادله درجه دوم:**
$$ax^2 + bx + c = 0$$

**ریشه‌ها:**
$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$

**مثال:**
برای $$x^2 - 5x + 6 = 0$$:
$$x = 2 \\text{ یا } x = 3$$

**کاربردها:**
- مدل‌سازی پدیده‌ها
- حل مسائل بهینه‌سازی
- تحلیل سیستم‌ها""",
            'latex': 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}'
        },
        'حد': {
            'text': """📐 **حد**

حد بیانگر رفتار یک تابع در نزدیکی یک نقطه است.

**تعریف حد:**
$$\\lim_{x\\to a} f(x) = L$$

**قوانین حد:**
- جمع: $$\\lim(f+g) = \\lim f + \\lim g$$
- ضرب: $$\\lim(fg) = \\lim f \\cdot \\lim g$$

**مثال:**
$$\\lim_{x\\to0} \\frac{\\sin(x)}{x} = 1$$

**کاربردها:**
- تعریف مشتق
- تعریف انتگرال
- تحلیل رفتار توابع""",
            'latex': '\\lim_{x\\to0} \\frac{\\sin(x)}{x} = 1'
        },
        'مثلثات': {
            'text': """🔺 **مثلثات**

مثلثات روابط بین زوایا و اضلاع مثلث را بررسی می‌کند.

**توابع اصلی:**
- $$\\sin(\\theta) = \\frac{\\text{مقابل}}{\\text{وتر}}$$
- $$\\cos(\\theta) = \\frac{\\text{مجاور}}{\\text{وتر}}$$
- $$\\tan(\\theta) = \\frac{\\text{مقابل}}{\\text{مجاور}}$$

**اتحادهای مهم:**
- $$\\sin^2(\\theta) + \\cos^2(\\theta) = 1$$
- $$\\sin(2\\theta) = 2\\sin(\\theta)\\cos(\\theta)$$

**مثال:**
$$\\sin(30°) = \\frac{1}{2}$$

**کاربردها:**
- ناوبری
- مهندسی
- فیزیک""",
            'latex': '\\sin^2(\\theta) + \\cos^2(\\theta) = 1'
        },
    }
    
    # جستجوی موضوع
    for key, value in topics.items():
        if key in topic:
            return value
    
    # موضوع پیش‌فرض - استفاده از triple quotes برای جلوگیری از خطای f-string
    default_text = """📚 **توضیح درباره "{topic}"**

برای دریافت توضیح دقیق‌تر، لطفاً سوال خود را به یکی از این صورت‌ها مطرح کنید:

1. **حل معادله:** `x^2 - 5x + 6 = 0`
2. **محاسبه انتگرال:** `∫ x sin(x) dx`
3. **محاسبه مشتق:** `d/dx (x^2 + 3x)`
4. **محاسبه حد:** `lim x->0 sin(x)/x`
5. **عملیات ماتریسی:** `det([[1,2],[3,4]])`

یا سوال خود را به صورت یک عبارت ریاضی وارد کنید."""
    
    return {
        'text': default_text.format(topic=topic),
        'latex': f'\\text{{{topic}}}'
    }

# ── Generate PDF ─────────────────────────────────────────

def generate_pdf(latex, query):
    """تولید فایل PDF"""
    html = f'''<!DOCTYPE html>
<html dir="rtl">
<head>
    <meta charset="UTF-8">
    <title>راه‌حل ریاضی</title>
    <style>
        body {{ font-family: 'Vazirmatn', 'Tahoma', sans-serif; padding: 40px; max-width: 800px; margin: auto; }}
        h1 {{ color: #2d6a4f; border-bottom: 2px solid #2d6a4f; padding-bottom: 10px; }}
        .query {{ background: #f5f4ef; padding: 15px; border-radius: 8px; margin: 20px 0; }}
        .solution {{ padding: 20px; font-size: 18px; background: #fafafa; border-radius: 8px; border-right: 4px solid #2d6a4f; }}
        .footer {{ margin-top: 40px; padding-top: 20px; border-top: 1px solid #ddd; text-align: center; font-size: 12px; color: #666; }}
    </style>
    <script>
        window.MathJax = {{
            tex: {{ inlineMath: [['$', '$'], ['\\(', '\\)']] }},
            svg: {{ fontCache: 'global' }}
        }};
    </script>
    <script src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js"></script>
</head>
<body>
    <h1>∑ راه‌حل ریاضی</h1>
    <div class="query">
        <h3>📝 سوال:</h3>
        <p>{query}</p>
    </div>
    <div class="solution">
        <h3>✅ راه‌حل:</h3>
        <p>$${latex}$$</p>
    </div>
    <div class="footer">
        <p>تولید شده توسط هوش مصنوعی | {datetime.now().strftime('%Y-%m-%d %H:%M')}</p>
    </div>
</body>
</html>'''
    
    return base64.b64encode(html.encode()).decode()

# ── Routes ──────────────────────────────────────────────────

@app.route('/solve', methods=['POST'])
def solve():
    try:
        data = request.json
        query = data.get('query', '')
        generate_pdf = data.get('generatePdf', False)
        
        if not query:
            return jsonify({
                'ok': False,
                'error': 'سوال وارد نشده است.'
            }), 400
        
        # حل مسئله
        result = solve_math(query)
        
        if not result.get('ok'):
            return jsonify(result), 400
        
        # تولید PDF اگر درخواست شده باشد
        if generate_pdf:
            try:
                pdf_content = generate_pdf(result['latex'], query)
                result['pdfBase64'] = pdf_content
                result['pdfAvailable'] = True
            except Exception as e:
                result['pdfAvailable'] = False
                result['pdfDisabledReason'] = f'خطا در تولید PDF: {str(e)}'
        
        return jsonify(result)
        
    except Exception as e:
        return jsonify({
            'ok': False,
            'error': f'خطا در حل مسئله: {str(e)}'
        }), 500

@app.route('/explain', methods=['POST'])
def explain():
    try:
        data = request.json
        topic = data.get('topic', '')
        
        if not topic:
            return jsonify({
                'ok': False,
                'error': 'موضوع وارد نشده است.'
            }), 400
        
        explanation = generate_explanation(topic)
        
        return jsonify({
            'ok': True,
            'latex': explanation['latex'],
            'text': explanation['text'],
            'topic': topic
        })
        
    except Exception as e:
        return jsonify({
            'ok': False,
            'error': f'خطا در تولید توضیح: {str(e)}'
        }), 500

@app.route('/health', methods=['GET'])
def health():
    return jsonify({
        'ok': True,
        'status': 'healthy',
        'timestamp': datetime.now().isoformat()
    })

if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5000))
    print(f"🚀 Python service running on port {port}")
    print(f"📁 Working directory: {os.getcwd()}")
    app.run(host='0.0.0.0', port=port, debug=False)