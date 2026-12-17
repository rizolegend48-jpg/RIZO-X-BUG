// ============ THEME ============
const themeBtn = document.getElementById('themeBtn');
const savedTheme = localStorage.getItem('theme') || 'dark';
document.documentElement.setAttribute('data-theme', savedTheme);
themeBtn.textContent = savedTheme === 'dark' ? '🌙' : '☀️';
themeBtn.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme', next);
  themeBtn.textContent = next === 'dark' ? '🌙' : '☀️';
});

// ============ SERVER SELECTOR ============
const SRV = [
  { id: 'main', name: 'RIZO-MD Main Server', url: '/api/pair', online: true },
];
let selectedServer = SRV[0];

const srvHead = document.getElementById('srvHead');
const srvGrid = document.getElementById('srvGrid');
const srvTitle = document.getElementById('srvTitle');
const srvSub = document.getElementById('srvSub');
const onlineTxt = document.getElementById('onlineTxt');

onlineTxt.textContent = SRV.filter(s => s.online).length;
document.getElementById('stOnline').textContent = SRV.filter(s => s.online).length;

function renderServers() {
  srvGrid.innerHTML = SRV.map(s => `
    <div class="srv ${s.id === selectedServer.id ? 'selected' : ''}" data-id="${s.id}">
      <span class="srv-dot ${s.online ? '' : 'off'}"></span>
      <b>${s.name}</b>
      <small>${s.online ? 'Online' : 'Offline'}</small>
    </div>
  `).join('');
  srvGrid.querySelectorAll('.srv').forEach(el => {
    el.addEventListener('click', () => {
      const s = SRV.find(x => x.id === el.dataset.id);
      if (!s || !s.online) return;
      selectedServer = s;
      srvTitle.textContent = s.name;
      srvSub.textContent = 'Selected';
      renderServers();
      srvGrid.classList.remove('open');
      srvHead.setAttribute('aria-expanded', 'false');
      updateSteps();
    });
  });
}
renderServers();
srvHead.addEventListener('click', () => {
  const open = srvGrid.classList.toggle('open');
  srvHead.setAttribute('aria-expanded', open ? 'true' : 'false');
});

// ============ NUMBER INPUT ============
const numberInput = document.getElementById('number');
const preview = document.getElementById('preview');

numberInput.addEventListener('input', () => {
  let v = numberInput.value.replace(/\D/g, '');
  if (v.startsWith('03') && v.length === 11) {
    v = '92' + v.slice(1);
    numberInput.value = v;
  }
  if (v.length > 12) v = v.slice(0, 12);
  numberInput.value = v;
  preview.innerHTML = v.length >= 10 ? `Will pair: <b>+${v}</b>` : '';
  updateSteps();
});

// ============ MODE TABS ============
const tabCode = document.getElementById('tabCode');
const tabQr = document.getElementById('tabQr');
let loginMethod = 'code';
tabCode.addEventListener('click', () => {
  loginMethod = 'code';
  goText.textContent = 'Generate Pairing Code';
  tabCode.classList.add('on'); tabQr.classList.remove('on');
  tabCode.setAttribute('aria-selected', 'true'); tabQr.setAttribute('aria-selected', 'false');
});
tabQr.addEventListener('click', () => {
  loginMethod = 'qr';
  goText.textContent = 'Generate QR Code';
  tabQr.classList.add('on'); tabCode.classList.remove('on');
  tabQr.setAttribute('aria-selected', 'true'); tabCode.setAttribute('aria-selected', 'false');
});

// ============ BOT MODES ============
document.querySelectorAll('.bs-m').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.bs-m').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
  });
});

// ============ FEATURE TOGGLE COUNTER ============
const switches = document.querySelectorAll('.bs-sw');
const bsOn = document.getElementById('bsOn');
const groups = document.querySelectorAll('.bs-grp');

function updateFeatureCount() {
  const total = [...switches].filter(s => s.checked).length;
  bsOn.textContent = total;
  groups.forEach(g => {
    const local = [...g.querySelectorAll('.bs-sw')].filter(s => s.checked).length;
    g.querySelector('[data-gc]').textContent = local;
  });
}
switches.forEach(s => s.addEventListener('change', updateFeatureCount));
updateFeatureCount();

// ============ SAVE SETTINGS ============
document.getElementById('bsSave').addEventListener('click', () => {
  const settings = {
    name: document.getElementById('bsName').value,
    prefix: document.getElementById('bsPrefix').value || '.',
    emoji: document.getElementById('bsEmoji').value || '❤️',
    footer: document.getElementById('bsFooter').value,
    mode: document.querySelector('.bs-m.on')?.dataset.v || 'public',
    features: [...switches].filter(s => s.checked).map(s => s.dataset.k),
  };
  localStorage.setItem('botSettings', JSON.stringify(settings));
  const btn = document.getElementById('bsSave');
  btn.innerHTML = '<span>✅</span><span>Saved!</span>';
  setTimeout(() => btn.innerHTML = '<span>💾</span><span>Save settings</span>', 1500);
});

// load saved
const saved = JSON.parse(localStorage.getItem('botSettings') || 'null');
if (saved) {
  document.getElementById('bsName').value = saved.name || '';
  document.getElementById('bsPrefix').value = saved.prefix || '';
  document.getElementById('bsEmoji').value = saved.emoji || '';
  document.getElementById('bsFooter').value = saved.footer || '';
  document.querySelectorAll('.bs-m').forEach(b => b.classList.toggle('on', b.dataset.v === saved.mode));
  switches.forEach(s => s.checked = (saved.features || []).includes(s.dataset.k));
  updateFeatureCount();
}

// ============ STEPS ============
function updateSteps() {
  const s1 = document.getElementById('st1');
  const s2 = document.getElementById('st2');
  const s3 = document.getElementById('st3');
  const sl1 = document.getElementById('sl1');
  const sl2 = document.getElementById('sl2');
  const numOk = numberInput.value.replace(/\D/g, '').length >= 10;
  const hasCode = !!document.getElementById('resCode').textContent.trim();

  s1.classList.add('on'); sl1.classList.add('done');
  s2.classList.toggle('on', numOk); sl2.classList.toggle('done', numOk);
  s3.classList.toggle('on', hasCode);
}

// ============ PAIR ============
const goBtn = document.getElementById('go');
const goText = document.getElementById('goText');
const resIdle = document.getElementById('resIdle');
const resCode = document.getElementById('resCode');
const timer = document.getElementById('timer');
const barFill = document.getElementById('barFill');
const timeLeft = document.getElementById('timeLeft');
const copyBtn = document.getElementById('copyBtn');
const regenBtn = document.getElementById('regenBtn');
const waiting = document.getElementById('waiting');
const success = document.getElementById('success');

let countdown = null;
let currentCode = '';
const CIRC = 2 * Math.PI * 52;

function startTimer() {
  let sec = 120;
  clearInterval(countdown);
  timer.classList.add('show');
  barFill.style.strokeDasharray = CIRC;
  barFill.style.strokeDashoffset = 0;

  countdown = setInterval(() => {
    sec--;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    timeLeft.textContent = `${m}:${s.toString().padStart(2, '0')}`;
    barFill.style.strokeDashoffset = CIRC * (1 - sec / 120);
    if (sec <= 0) {
      clearInterval(countdown);
      timeLeft.textContent = '0:00';
      waiting.classList.remove('show');
    }
  }, 1000);
}

async function requestPair() {
  const number = numberInput.value.replace(/\D/g, '');
  if (number.length < 10) {
    preview.innerHTML = '<b style="color:#ff5c7c">Invalid number</b>';
    return;
  }

  goBtn.classList.add('loading');
  goBtn.disabled = true;
  goText.textContent = 'Generating...';

  try {
    const endpoint = loginMethod === 'qr' ? '/api/qr' : selectedServer.url;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number }),
    });
    const data = await res.json();

    if (!res.ok) throw new Error(data.error || 'Pairing failed');

    if (data.qr) {
      currentCode = '';
      resCode.innerHTML = '';
      const qrImage = document.createElement('img');
      qrImage.src = data.qr;
      qrImage.alt = 'WhatsApp QR code';
      qrImage.style.cssText = 'display:block;max-width:280px;width:100%;height:auto;margin:12px auto;border-radius:12px;background:#fff;padding:10px';
      resCode.appendChild(qrImage);
      resCode.style.display = 'block';
      resIdle.style.display = 'none';
      timer.classList.remove('show');
      waiting.classList.add('show');
      updateSteps();
    } else if (data.code) {
      currentCode = data.code;
      resCode.textContent = data.code;
      resCode.style.display = 'block';
      resIdle.style.display = 'none';
      timer.classList.add('show');
      waiting.classList.add('show');
      startTimer();
      updateSteps();
    } else if (data.message) {
      resCode.textContent = data.message;
      resCode.style.display = 'block';
      resCode.style.fontSize = '16px';
      resCode.style.letterSpacing = '0';
      resIdle.style.display = 'none';
    }
  } catch (e) {
    resCode.textContent = e.message;
    resCode.style.display = 'block';
    resCode.style.fontSize = '16px';
    resCode.style.letterSpacing = '0';
    resIdle.style.display = 'none';
  } finally {
    goBtn.classList.remove('loading');
    goBtn.disabled = false;
    goText.textContent = 'Generate Pairing Code';
  }
}

goBtn.addEventListener('click', requestPair);

copyBtn.addEventListener('click', () => {
  if (!currentCode) return;
  navigator.clipboard.writeText(currentCode);
  copyBtn.textContent = 'Copied!';
  setTimeout(() => copyBtn.textContent = 'Copy pairing code', 1500);
});

regenBtn.addEventListener('click', () => {
  clearInterval(countdown);
  requestPair();
});

updateSteps();