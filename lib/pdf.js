const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function chromePath() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find(item => item && fs.existsSync(item)) || '';
}

function safePdfName(name) {
  const base = path.basename(String(name || ''));
  if (!/^[\w.-]+\.pdf$/i.test(base)) {
    const error = new Error('PDF name is not valid');
    error.status = 400;
    throw error;
  }
  return base;
}

function embedLogo(html) {
  const logoPath = path.join(__dirname, '..', 'public', 'img', 'aston-logo.png');
  if (!fs.existsSync(logoPath)) return html;
  const uri = 'data:image/png;base64,' + fs.readFileSync(logoPath).toString('base64');
  return String(html).split('/img/aston-logo.png').join(uri);
}

function htmlToPdf(html) {
  const chrome = chromePath();
  if (!chrome) {
    const error = new Error('PDF printing is not available on this server');
    error.status = 503;
    throw error;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aprp-pdf-'));
  const htmlPath = path.join(dir, 'doc.html');
  const pdfPath = path.join(dir, 'doc.pdf');
  fs.writeFileSync(htmlPath, embedLogo(html));
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, [
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--no-pdf-header-footer',
      '--virtual-time-budget=8000',
      '--print-to-pdf=' + pdfPath,
      'file://' + htmlPath,
    ], { stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(Object.assign(new Error('PDF printing timed out'), { status: 500 }));
    }, 20000);
    child.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', code => {
      clearTimeout(timer);
      if (code !== 0 || !fs.existsSync(pdfPath)) {
        const error = new Error('PDF printing failed');
        error.status = 500;
        reject(error);
        return;
      }
      const body = fs.readFileSync(pdfPath);
      fs.rmSync(dir, { recursive: true, force: true });
      resolve(body);
    });
  });
}

module.exports = { chromePath, safePdfName, embedLogo, htmlToPdf };
