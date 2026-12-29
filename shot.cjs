const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pages = [
    ['index', 'http://localhost:3000/'],
    ['dashboard', 'http://localhost:3000/dashboard.html'],
    ['solve', 'http://localhost:3000/solve.html'],
    ['login', 'http://localhost:3000/login.html'],
  ];
  for (const [name, url] of pages) {
    const errors = [];
    page.removeAllListeners('console');
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 20000 }).catch(e => console.log(name, 'nav error', e.message));
    await page.waitForTimeout(500);
    await page.evaluate(async () => {
      const h = document.body.scrollHeight;
      for (let y = 0; y < h; y += 400) {
        window.scrollTo(0, y);
        await new Promise(r => setTimeout(r, 120));
      }
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `C:\\Users\\aghil\\AppData\\Local\\Temp\\claude\\f--Math-Solver-AI-project-main\\73a7a5d6-f083-4536-9369-3781da87ac8b\\scratchpad\\${name}.png`, fullPage: true });
    console.log(name, 'OK', 'errors:', errors.slice(0,5));
  }
  await browser.close();
})();
