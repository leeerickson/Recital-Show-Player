// Builds the help guide PDF (docs/Recital-Show-Player-Help.pdf) from HELP.md and the screenshots in docs/help/img.
// Run from anywhere:  node docs/help/build-pdf.js   (needs Playwright with Chromium, from show-player's dev dependencies, and pdfunite from poppler-utils)
const path = require('path'), fs = require('fs'), { pathToFileURL } = require('url');
const root = path.join(__dirname, '..', '..');
const req = m => require(require.resolve(m, { paths: [path.join(root, 'show-player'), process.cwd()] }));
const { chromium } = req('playwright');
const version = JSON.parse(fs.readFileSync(path.join(root, 'show-player', 'package.json'), 'utf8')).version;
const md = fs.readFileSync(path.join(root, 'HELP.md'), 'utf8');

/* ---------- a small Markdown reader: just what HELP.md uses ---------- */
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = s => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
  .replace(/(Ctrl|Cmd|Shift|Alt|Space|Esc|Enter|Tab)\+/g, '$1+');
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function render(src) {
  const lines = src.split('\n'), out = [], toc = [];
  let i = 0, part = 0, title = '', intro = [];
  const para = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para.length = 0; } };
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*$/.test(l)) { flush(); i++; continue; }
    if (/^---\s*$/.test(l)) { flush(); i++; continue; }
    let m;
    if ((m = l.match(/^# (.+)/))) {
      flush();
      if (!title) { title = m[1]; i++; while (i < lines.length && !/^(# |---)/.test(lines[i])) { intro.push(lines[i]); i++; } continue; }
      const pm = m[1].match(/^Part (\d+) — (.+)/), id = slug(m[1]);
      if (pm) { part = +pm[1]; toc.push({ id, n: pm[1], t: pm[2], subs: [] }); out.push(`<section class="part" id="${id}"><div class="part-head"><span class="part-n">Part ${pm[1]}</span><h1>${inline(pm[2])}</h1></div>`); }
      else { toc.push({ id, n: '', t: m[1], subs: [] }); out.push(`<section class="part" id="${id}"><div class="part-head"><span class="part-n">Reference</span><h1>${inline(m[1])}</h1></div>`); }
      i++; continue;
    }
    if ((m = l.match(/^## (.+)/))) { flush(); const id = slug(m[1]) + '-' + toc.length; if (toc.length) toc[toc.length - 1].subs.push({ id, t: m[1] }); out.push(`<h2 id="${id}">${inline(m[1])}</h2>`); i++; continue; }
    if ((m = l.match(/^### (.+)/))) { flush(); out.push(`<h3>${inline(m[1])}</h3>`); i++; continue; }
    if ((m = l.match(/^!\[([^\]]*)\]\(([^)]+)\)/))) {
      flush(); const file = path.join(root, m[2]);
      out.push(`<figure><img src="${pathToFileURL(file).href}" alt="${esc(m[1])}"><figcaption>${inline(m[1])}</figcaption></figure>`); i++; continue;
    }
    if (/^> /.test(l)) {
      flush(); const q = []; while (i < lines.length && /^> ?/.test(lines[i])) { q.push(lines[i].replace(/^> ?/, '')); i++; }
      const txt = q.join(' '), tm = txt.match(/^\*\*([^*]+)\*\*\s*(.*)$/);
      out.push(`<aside class="tip">${tm ? `<span class="tip-h">${inline(tm[1])}</span> ${inline(tm[2])}` : inline(txt)}</aside>`); continue;
    }
    if (/^\|/.test(l)) {
      flush(); const rows = []; while (i < lines.length && /^\|/.test(lines[i])) { rows.push(lines[i]); i++; }
      const cells = r => r.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const head = cells(rows[0]), body = rows.slice(2).map(cells);
      out.push(`<table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`); continue;
    }
    if (/^(\d+\.|-) /.test(l)) {
      flush();
      const list = (indent) => {
        const ordered = /^\s*\d+\./.test(lines[i]), items = [];
        while (i < lines.length) {
          const ln = lines[i], mm = ln.match(/^(\s*)(\d+\.|-) (.*)$/);
          if (!mm) { if (/^\s+\S/.test(ln) && items.length && ln.match(/^\s*/)[0].length > indent) { items[items.length - 1].text += ' ' + ln.trim(); i++; continue; } break; }
          const ind = mm[1].length;
          if (ind < indent) break;
          if (ind > indent) { items[items.length - 1].sub = list(ind); continue; }
          items.push({ text: mm[3] }); i++;
        }
        const tag = ordered ? 'ol' : 'ul';
        return `<${tag}>${items.map(it => `<li>${inline(it.text)}${it.sub || ''}</li>`).join('')}</${tag}>`;
      };
      out.push(list(0)); continue;
    }
    para.push(l.trim()); i++;
  }
  flush();
  // close sections: each part section ends where the next begins
  let html = out.join('\n').replace(/<section class="part"/g, (s, off) => (off ? '</section>' : '') + s);
  if (/<section/.test(html)) html += '</section>';
  return { html, toc, title, intro: intro.join('\n').trim() };
}

const { html, toc, title, intro } = render(md);
const introHtml = render('# x\n' + intro.split('\n').filter(l => !/^>/.test(l)).join('\n')).intro;
const font = f => pathToFileURL(path.join(root, 'show-player', 'app', 'fonts', f)).href;
const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long' });

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@font-face{font-family:Inter; src:url(${font('inter.woff2')}) format('woff2'); font-weight:100 900}
@font-face{font-family:Bai; src:url(${font('bai-jamjuree.ttf')}); font-weight:400}
@font-face{font-family:Bai; src:url(${font('bai-jamjuree-semibold.ttf')}); font-weight:600}
@font-face{font-family:Mono; src:url(${font('jetbrains-mono.woff2')}) format('woff2')}
:root{--ink:#1b2030; --mute:#5d6577; --line:#e3e6ee; --accent:#7c6cf2; --accent2:#5b4bd8; --gold:#f2b722; --night:#0f1220; --tint:#f4f3ff}
@page{size:Letter; margin:0.8in 0.75in 0.85in}
@page:first{margin:0}
*{box-sizing:border-box}
html{font-family:Inter,system-ui,sans-serif; color:var(--ink); font-size:10.5pt; line-height:1.55}
body{margin:0}
b{font-weight:650}
code{font-family:Mono,monospace; font-size:.88em; background:#f1f2f6; border:1px solid var(--line); border-radius:4px; padding:0 .3em}
/* cover */
.cover{height:11in; width:8.5in; position:relative; overflow:hidden; color:#fff; page-break-after:always;
  background:radial-gradient(ellipse 70% 45% at 50% 0%, rgba(124,108,242,.55), transparent 70%), radial-gradient(ellipse 40% 30% at 15% 100%, rgba(242,183,34,.25), transparent 70%), linear-gradient(180deg,#151933 0%,#0b0d18 100%)}
.cover .beam{position:absolute; top:-1in; width:2.2in; height:8in; background:linear-gradient(180deg, rgba(255,240,200,.22), transparent 80%); filter:blur(6px); transform-origin:top center}
.cover .b1{left:1.2in; transform:rotate(18deg)} .cover .b2{right:1.2in; transform:rotate(-18deg)} .cover .b3{left:3.15in; transform:rotate(0deg); opacity:.7}
.cover .inner{position:absolute; left:.9in; right:.9in; top:2.2in}
.cover .mark{display:flex; gap:6px; margin-bottom:22px} .cover .mark span{display:block; width:46px; height:10px; border-radius:5px}
.cover .mark span:nth-child(1){background:#f2b722} .cover .mark span:nth-child(2){background:#e8508a} .cover .mark span:nth-child(3){background:#19a7bc}
.cover h1{font-family:Bai,Inter,sans-serif; font-weight:600; font-size:46pt; line-height:1.02; margin:0; letter-spacing:-.5px}
.cover h1 em{font-style:normal; color:var(--gold)}
.cover .sub{font-size:15pt; color:#c9cbe0; margin:18px 0 0; max-width:5.6in; line-height:1.45}
.cover .shot{position:absolute; left:.9in; right:-.6in; top:6.55in; border-radius:14px 0 0 0; overflow:hidden; box-shadow:0 -10px 60px rgba(0,0,0,.6); border:1px solid rgba(255,255,255,.12)}
.cover .shot img{display:block; width:100%}
.cover .meta{position:absolute; left:.9in; top:.75in; font-size:9.5pt; letter-spacing:.14em; text-transform:uppercase; color:#a9acc8}
/* contents */
.toc{page-break-after:always}
.toc h1{font-family:Bai,Inter,sans-serif; font-weight:600; font-size:26pt; margin:0 0 4px}
.toc .lede{color:var(--mute); margin:0 0 14px; font-size:10.5pt}
.toc ol{list-style:none; padding:0; margin:0}
.toc > ol > li{display:grid; grid-template-columns:.62in 1fr; padding:7px 0; border-top:1px solid var(--line); break-inside:avoid}
.toc .n{font-family:Bai,sans-serif; font-weight:600; font-size:20pt; color:var(--accent); line-height:1}
.toc a{color:inherit; text-decoration:none}
.toc .t{font-weight:650; font-size:12pt}
.toc .subs{color:var(--mute); font-size:8.8pt; margin-top:2px; line-height:1.4}
.toc .subs a:not(:last-child)::after{content:"  ·  "; color:#b8bdca}
.intro{background:var(--tint); border-radius:12px; padding:14px 18px; margin:0 0 22px; font-size:11pt}
/* parts */
.part{page-break-before:always}
.part-head{margin:0 0 18px; padding:0 0 14px; border-bottom:3px solid var(--ink); position:relative}
.part-head::after{content:""; position:absolute; left:0; bottom:-3px; width:1.3in; height:3px; background:linear-gradient(90deg,var(--gold),#e8508a,#19a7bc)}
.part-n{display:inline-block; font-size:9pt; font-weight:700; letter-spacing:.16em; text-transform:uppercase; color:#fff; background:var(--accent2); padding:3px 10px; border-radius:999px}
.part-head h1{font-family:Bai,Inter,sans-serif; font-weight:600; font-size:28pt; line-height:1.1; margin:10px 0 0; letter-spacing:-.3px}
h2{font-family:Bai,Inter,sans-serif; font-weight:600; font-size:16pt; margin:26px 0 8px; color:var(--ink); break-after:avoid; display:flex; align-items:center; gap:10px}
h2::before{content:""; width:6px; height:20px; border-radius:3px; background:var(--accent); flex:none}
h3{font-size:12pt; margin:18px 0 6px; break-after:avoid}
p{margin:0 0 9px}
ul,ol{margin:0 0 10px; padding-left:1.35em}
li{margin:3px 0}
li > ul, li > ol{margin:4px 0 4px}
ol > li::marker{font-weight:700; color:var(--accent2)}
ul > li::marker{color:var(--accent)}
.part > ol{counter-reset:none}
/* step lists look like steps */
.part > ol{list-style:none; padding-left:0}
.part > ol > li{counter-increment:step; position:relative; padding-left:34px; margin:7px 0}
.part > ol > li::before{content:counter(step); position:absolute; left:0; top:1px; width:22px; height:22px; border-radius:50%; background:var(--accent); color:#fff; font-weight:700; font-size:9.5pt; display:flex; align-items:center; justify-content:center}
.part > ol{counter-reset:step}
figure{margin:12px 0 16px; break-inside:avoid; text-align:center}
figure img{max-width:100%; max-height:5.4in; border-radius:10px; box-shadow:0 2px 6px rgba(15,18,32,.18), 0 10px 28px rgba(15,18,32,.16); border:1px solid #d9dce6}
figcaption{font-size:9pt; color:var(--mute); margin-top:7px; font-style:italic}
.tip{background:linear-gradient(0deg,#fff8e4,#fffbf0); border:1px solid #f3dfa4; border-left:5px solid var(--gold); border-radius:10px; padding:10px 14px; margin:12px 0 14px; break-inside:avoid; font-size:10pt}
.tip-h{font-weight:700; color:#8a5a00}
table{width:100%; border-collapse:separate; border-spacing:0; margin:10px 0 16px; font-size:9.8pt; break-inside:auto; border:1px solid var(--line); border-radius:10px; overflow:hidden}
th{background:var(--night); color:#fff; text-align:left; font-weight:650; padding:8px 10px}
td{padding:7px 10px; border-top:1px solid var(--line); vertical-align:top}
tr{break-inside:avoid}
tbody tr:nth-child(even) td{background:#f7f8fb}
td:first-child{white-space:nowrap; font-weight:600}
.back{page-break-before:always; text-align:center; padding-top:3in; color:var(--mute)}
.back .mark{display:flex; gap:6px; justify-content:center; margin-bottom:16px} .back .mark span{width:40px; height:9px; border-radius:5px; display:block}
.back .mark span:nth-child(1){background:#f2b722} .back .mark span:nth-child(2){background:#e8508a} .back .mark span:nth-child(3){background:#19a7bc}
.back b{color:var(--ink); font-family:Bai,sans-serif; font-size:18pt; font-weight:600; display:block; margin-bottom:6px}
</style></head><body>
<div class="cover">
  <div class="beam b1"></div><div class="beam b2"></div><div class="beam b3"></div>
  <div class="meta">User guide · Version ${version} · ${today}</div>
  <div class="inner">
    <div class="mark"><span></span><span></span><span></span></div>
    <h1>Recital<br>Show Player<br><em>Help Guide</em></h1>
    <p class="sub">Build the show, tune the room, run the night, sync a backup laptop and put the show on every phone with Recital Live.</p>
  </div>
  <div class="shot"><img src="${pathToFileURL(path.join(__dirname, 'img', 'main-playing.png')).href}" alt=""></div>
</div>
<div class="toc">
  <h1>Contents</h1>
  <p class="lede">${inline(introHtml.split('\n')[0] || '')}</p>
  <ol>${toc.map(p => `<li><span class="n">${p.n || '★'}</span><div><a class="t" href="#${p.id}">${inline(p.t)}</a><div class="subs">${p.subs.map(s => `<a href="#${s.id}">${inline(s.t)}</a>`).join('')}</div></div></li>`).join('')}</ol>
</div>
${html}
<div class="back"><div class="mark"><span></span><span></span><span></span></div><b>Break a leg!</b>Recital Show Player ${version}</div>
</body></html>`;

(async () => {
  const htmlFile = path.join(__dirname, 'help.html');
  fs.writeFileSync(htmlFile, page);
  const browser = await chromium.launch();
  const pg = await browser.newPage();
  await pg.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load' });
  await pg.evaluate(() => document.fonts.ready);
  const out = path.join(root, 'docs', 'Recital-Show-Player-Help.pdf'), tmpA = out + '.a.pdf', tmpB = out + '.b.pdf';
  // the cover prints without the page footer, then pdfunite (poppler-utils) joins the two
  await pg.pdf({ path: tmpA, format: 'Letter', printBackground: true, preferCSSPageSize: true, pageRanges: '1' });
  await pg.pdf({
    path: tmpB, format: 'Letter', printBackground: true, preferCSSPageSize: true, pageRanges: '2-', displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: `<div style="width:100%; font-family:Inter,sans-serif; font-size:8px; color:#8a90a0; padding:0 0.75in; display:flex; justify-content:space-between"><span>Recital Show Player · Help Guide</span><span class="pageNumber"></span></div>`
  });
  require('child_process').execFileSync('pdfunite', [tmpA, tmpB, out]);
  fs.unlinkSync(tmpA); fs.unlinkSync(tmpB);
  await browser.close();
  fs.unlinkSync(htmlFile);
  console.log('wrote', out, (fs.statSync(out).size / 1e6).toFixed(1) + ' MB');
})().catch(e => { console.error(e); process.exit(1); });
