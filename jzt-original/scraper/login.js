const puppeteer = require('C:/Users/一新——投流A/.workbuddy/binaries/node/workspace/node_modules/puppeteer-core');
const fs = require('fs');
const path = require('path');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'E:/京东推广自动化/scraper';
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--window-size=1440,900',
      '--disable-blink-features=AutomationControlled'
    ]
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  console.log('OPENING_LOGIN_PAGE');
  try {
    await page.goto('https://jingzhuntong.jd.com/', { waitUntil: 'networkidle2', timeout: 60000 });
  } catch (e) {
    console.log('GOTO_ERR', e.message);
  }
  await sleep(4000);
  await page.screenshot({ path: path.join(OUT, 'qr.png'), fullPage: false });
  console.log('QR_SCREENSHOT_DONE');

  // 轮询等待登录（最多 12 分钟）
  let loggedIn = false;
  for (let i = 0; i < 144; i++) {
    await sleep(5000);
    const url = page.url();
    const onLoginPage = /passport\.jd\.com|login|scan|jr-login|sso/i.test(url);
    let hasQr = false;
    try {
      hasQr = await page.$('[class*="qrcode"],[class*="qr-code"],.qr-img,canvas');
    } catch (e) {}
    // 检测登录后特征：页面出现"退出""账户中心"或京准通导航
    let loggedFeature = false;
    try {
      loggedFeature = await page.evaluate(() => {
        const t = document.body ? document.body.innerText : '';
        return /退出登录|账户中心|我的账户|京准通|营销工具|推广计划/.test(t) && !/请扫描|二维码登录/.test(t);
      });
    } catch (e) {}
    if ((!onLoginPage && !hasQr) || loggedFeature) {
      loggedIn = true;
      break;
    }
    if (i % 6 === 5) {
      // 刷新二维码截图（防止过期）
      try { await page.screenshot({ path: path.join(OUT, 'qr.png'), fullPage: false }); } catch (e) {}
    }
  }

  if (!loggedIn) {
    console.log('LOGIN_TIMEOUT');
    await browser.close();
    process.exit(2);
  }

  const cookies = await page.cookies();
  fs.writeFileSync(path.join(OUT, 'cookies.json'), JSON.stringify(cookies, null, 2));
  console.log('COOKIES_SAVED', cookies.length);

  await sleep(1500);
  await page.screenshot({ path: path.join(OUT, 'home.png'), fullPage: true });
  const html = await page.content();
  fs.writeFileSync(path.join(OUT, 'home.html'), html);
  console.log('HOME_DONE');
  console.log('ALL_DONE');
  await browser.close();
  process.exit(0);
})().catch(e => {
  console.log('FATAL', e.message);
  process.exit(1);
});
