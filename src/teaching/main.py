#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Math Solver - English Input, Persian Output
Supports both simple calculations and AI-powered solving
"""

import re
import requests
import json
import sys

# Persian digits mapping
PERSIAN_DIGITS = {
    '0': '۰', '1': '۱', '2': '۲', '3': '۳', '4': '۴',
    '5': '۵', '6': '۶', '7': '۷', '8': '۸', '9': '۹'
}

# Math operation names in Persian
OPERATION_NAMES = {
    '+': ' به علاوه ',
    '-': ' منهای ',
    '*': ' ضربدر ',
    '/': ' تقسیم بر ',
    '=': ' مساوی است با ',
    '^': ' به توان ',
    '**': ' به توان '
}

def to_persian(text):
    """Convert English numbers and math symbols to Persian"""
    result = ''
    for char in text:
        if char in PERSIAN_DIGITS:
            result += PERSIAN_DIGITS[char]
        elif char in OPERATION_NAMES:
            result += OPERATION_NAMES[char]
        else:
            result += char
    return result.strip()

def simple_calculate(expression):
    """Solve simple math expressions"""
    try:
        # Replace ^ with ** for power
        expr = expression.replace('^', '**').replace('×', '*').replace('÷', '/')
        
        # Remove any non-math characters (keep numbers, operators, parentheses, decimal)
        clean_expr = re.sub(r'[^0-9+\-*/().^\s]', '', expr)
        
        if not clean_expr:
            return None
        
        # Evaluate
        result = eval(clean_expr, {'__builtins__': None}, {})
        
        # Format result
        if isinstance(result, float):
            if result.is_integer():
                result = int(result)
            else:
                result = round(result, 4)
        
        return str(result)
    except:
        return None

def ai_solve(question):
    """Use the main Math Solver AI service to solve complex questions"""
    try:
        # Check if local server is running
        response = requests.post(
            'http://localhost:3000/api/solve',
            json={'question': question, 'language': 'en'},
            timeout=10
        )
        
        if response.status_code == 200:
            data = response.json()
            if data.get('ok') and data.get('answer'):
                return data['answer']
    except:
        pass
    
    return None

def translate_to_persian(text):
    """Simple translation of common math terms to Persian"""
    translations = {
        'plus': ' به علاوه ',
        'minus': ' منهای ',
        'times': ' ضربدر ',
        'divided by': ' تقسیم بر ',
        'equals': ' مساوی است با ',
        'square root': ' ری根 ',
        'power': ' به توان ',
        'sum': ' جمع ',
        'difference': ' تفاضل ',
        'product': ' حاصل ضرب ',
        'quotient': ' حاصل تقسیم ',
        'add': ' به علاوه ',
        'subtract': ' منهای ',
        'multiply': ' ضربدر ',
        'divide': ' تقسیم بر ',
        'solve': ' حل کنید ',
        'equation': ' معادله ',
        'calculate': ' محاسبه کنید ',
        'what is': ' چه می‌شود ',
        'equal': ' مساوی ',
        'root': ' ریشه ',
        'square': ' مربع ',
        'cube': ' مکعب '
    }
    
    for en, fa in translations.items():
        text = text.replace(en, fa)
    
    return to_persian(text)

def main():
    print("=" * 50)
    print("Math Solver - English Input, Persian Output")
    print("=" * 50)
    print()
    print("Enter your math question in English (or 'exit' to quit)")
    print("Example: 2+2, solve x^2=16, what is 5*8?")
    print()
    
    while True:
        try:
            question = input("Enter math question: ").strip()
            
            if question.lower() in ['exit', 'quit', 'خروج']:
                print("خدانگهدار!")
                break
            
            if not question:
                continue
            
            print()
            print("-" * 30)
            
            # Try simple calculation first
            simple_result = simple_calculate(question)
            
            if simple_result:
                persian_question = translate_to_persian(question)
                persian_result = to_persian(simple_result)
                print(f"سوال: {persian_question}")
                print(f"جواب: {persian_result}")
            else:
                # Try AI solving
                print("حل با هوش مصنوعی...")
                ai_result = ai_solve(question)
                
                if ai_result:
                    persian_ai_result = translate_to_persian(ai_result)
                    print(f"سوال: {translate_to_persian(question)}")
                    print(f"جواب: {persian_ai_result}")
                else:
                    # Fallback: just convert numbers to Persian
                    persian_question = translate_to_persian(question)
                    print(f"سوال: {persian_question}")
                    print(f"جواب: متاسفانه نتوانستم حل کنم. لطفاً سوال را روشن‌تر بیان کنید.")
            
            print("-" * 30)
            print()
            
        except KeyboardInterrupt:
            print("\nخدانگهدار!")
            break
        except Exception as e:
            print(f"خطا: {str(e)}")
            print()

if __name__ == '__main__':
    main()