import base64
import re
import sys

src = open(r"C:\Users\aghil\AppData\Local\Temp\ds-web-client.ts", encoding="utf-8").read()
m = re.search(r'SHA3_WASM_B64\s*=\s*"([^"]+)"', src)
raw = base64.b64decode(m.group(1))
out = r"D:\web2api\app\wasm\sha3_wasm_bg.wasm"
with open(out, "wb") as f:
    f.write(raw)
print("wrote", len(raw), "bytes to", out)
