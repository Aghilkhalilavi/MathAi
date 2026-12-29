const puppeteer = require('puppeteer-core');
const jwt = require('jsonwebtoken');

const SECRET = 'math-solver-secret-key-CHANGE-IN-PRODUCTION';
const token = jwt.sign(
  { userId: '221b3328-e5d1-4f45-89b6-f20eb9f47d41', email: 'admin@mathsolver.ir', isAdmin: true },
  SECRET,
  { expiresIn: '1h' }
);

(async () => {
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  page.on('console', msg => console.log('CONSOLE:', msg.type(), msg.text()));
  page.on('pageerror', err => console.log('PAGEERROR:', err.message));
  page.on('response', res => {
    if (res.url().includes('/api/')) console.log('RESP:', res.status(), res.url());
  });

  await page.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('tk', t), token);

  await page.goto('http://localhost:3000/solve.html', { waitUntil: 'networkidle0', timeout: 20000 });

  // wait for auth to settle
  await new Promise(r => setTimeout(r, 1500));

  await page.type('#solveInput', 'مشتق x^2 را حساب کن');
  await page.click('#solveBtn');

  // wait for result
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 30000 }).catch(() => console.log('resultCard did not appear in time'));
  await new Promise(r => setTimeout(r, 1000));

  const pdfBtnState = await page.evaluate(() => {
    const b = document.getElementById('pdfBtn');
    return b ? { display: getComputedStyle(b).display, disabled: b.disabled } : { exists: false };
  });
  console.log('pdfBtn state after solve:', pdfBtnState);

  // set up download behavior
  const client = await page.createCDPSession();
  await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: 'D:\\Math-Solver-AI-project-main\\e2e-downloads' });

  await page.click('#pdfBtn');
  await new Promise(r => setTimeout(r, 6000));

  console.log('DONE');
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
