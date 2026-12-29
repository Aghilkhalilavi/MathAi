# ثبتِ ورودِ خودکارِ کنسولِ ۴۱۰۰ به SmartBot — فقط یک‌بار؛ رمز را خودتان همین‌جا (روی همین PC) می‌نویسید.
# رمز با DPAPIِ ویندوز رمزنگاری و در .host-login.json ذخیره می‌شود؛ کنسول (باید روشن باشد) خودش وارد می‌شود.
$u = Read-Host 'نام‌کاربری SmartBot (مثلاً admin)'
$s = Read-Host 'رمز SmartBot' -AsSecureString
$p = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
$body = @{ username = $u; password = $p } | ConvertTo-Json -Compress
try { $r = Invoke-RestMethod -Method Put -Uri 'http://127.0.0.1:4100/api/host-login' -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)); $r | ConvertTo-Json } catch { Write-Host ('خطا: ' + $_.Exception.Message) }
$p = $null; $body = $null
