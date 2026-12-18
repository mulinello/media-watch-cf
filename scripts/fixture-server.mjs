// 本機測試用的假網站：模擬五家媒體的 sitemap、首頁與文章頁結構（依 2026-12-10 實測格式）。
// 只給 scripts/e2e-local.mjs 用；正式環境不會連到這裡。
import http from 'node:http';

const now = new Date().toISOString();
const ld = (o) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'NewsArticle', datePublished: now, ...o })}</script>`;
const page = (head, body = '') => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}${'x'.repeat(300000)}</body></html>`;
const UUID = '0b6c0f4e-1a2b-4c3d-8e9f-0123456789ab';

const routes = {
  'www.storm.mg/robots.txt': 'User-agent: *\nDisallow: /search\n',
  'www.storm.mg/sitemaps/1/article-news-1.xml': `<urlset>${[1001, 1002, 1003]
    .map((id) => `<url><loc>https://www.storm.mg/article/${id}</loc><news:news><news:publication_date>${now}</news:publication_date><news:title>風傳媒 ${id}</news:title></news:news></url>`)
    .join('')}</urlset>`,
  'www.storm.mg/article/1001': page(ld({ headline: '綠能新布局', author: { name: '風傳媒品牌企劃' } })),
  'www.storm.mg/article/1002': page(ld({ headline: '立法院三讀', author: { name: '李四', url: 'https://www.storm.mg/author/5' } })),
  'www.storm.mg/article/1003': page(ld({ headline: '玉山銀行推出新數位帳戶', author: { name: '王五' } })),

  'www.businesstoday.com.tw/robots.txt': 'User-agent: *\nAllow: /\n',
  'www.businesstoday.com.tw/news-sitemap.xml': `<urlset>${['202612100001', '202612100002']
    .map((p) => `<url><loc>https://www.businesstoday.com.tw/article/category/183027/post/${p}/</loc><news:news><news:publication_date>${now}</news:publication_date><news:title>今周 ${p}</news:title></news:news></url>`)
    .join('')}</urlset>`,
  'www.businesstoday.com.tw/article/category/183027/post/202612100001/': page(`<meta name="author" content="整合傳播企劃製作"><meta property="og:title" content="儲能新商機"><meta property="article:published_time" content="${now}">`),
  'www.businesstoday.com.tw/article/category/183027/post/202612100002/': page(`<meta name="author" content="陳記者"><meta property="og:title" content="台股收盤"><meta property="article:published_time" content="${now}">`),

  'www.businessweekly.com.tw/robots.txt': 'User-agent: *\nDisallow:\n',
  'www.businessweekly.com.tw/': '<a href="/business/blog/3001">a</a><a href="/business/indep/1008306">b</a>',
  'www.businessweekly.com.tw/business/blog/3001': page(ld({ headline: '付4千元吃一頓自助餐', author: { name: '程倚華' } }), '<input type="hidden" id="gtm_isAD" value="N" />'),
  'www.businessweekly.com.tw/business/indep/1008306': page(ld({ headline: '投信新基金', author: { name: 'Powered by 安聯投信' } }), '<input type="hidden" id="gtm_isAD" value="Y" />'),
  'www.businessweekly.com.tw/management/indep/1008307': page(ld({ headline: '企業永續解方', author: { name: '某品牌' } }), '<input type="hidden" id="gtm_isAD" value="Y" />'),

  'www.cw.com.tw/robots.txt': 'User-agent: *\nDisallow: /api/\nDisallow: /search\n',
  'www.cw.com.tw/': '<a href="/article/5143910">a</a><a href="/article/5143909">b</a>',
  'www.cw.com.tw/article/5143910': page(`<title>t</title><meta property="article:published_time" content="${now}">`, `<div class="advertorial-type">贊助</div><h1>台電攜手打造智慧電網</h1><div>文 <a href="/author/999">天下整合傳播部</a></div>`),
  'www.cw.com.tw/article/5143909': page(`<meta property="article:published_time" content="${now}">`, `<a href="/author/1">導覽</a><h1>貿聯董事長梁華哲</h1><div>文 <a href="/author/73">吳琬瑜</a></div>`),

  'www.wealth.com.tw/robots.txt': 'User-agent: *\nAllow: /\n',
  'www.wealth.com.tw/': `<a href="/articles/${UUID}">華南金控</a>`,
  [`www.wealth.com.tw/articles/${UUID}`]: page(`<meta property="og:title" content="華南金控攜手新創打造永續金融"><meta property="og:description" content="永續轉型"><meta property="article:published_time" content="${now}">`),
};

export function start(port = 8788) {
  const hits = [];
  const srv = http.createServer((req, res) => {
    const key = req.url.slice(1).split('?')[0];
    hits.push(key);
    if (/^www\.businessweekly\.com\.tw\/[a-z]+\/indep\/\d+$/.test(key) && !routes[key]) {
      res.writeHead(302, { location: 'https://www.businessweekly.com.tw/WebSite/Error404' });
      return res.end();
    }
    const body = routes[key];
    if (body == null) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': key.endsWith('.xml') ? 'application/xml' : 'text/html; charset=utf-8', etag: '"v1"' });
    res.end(body);
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r({ srv, hits })));
}
