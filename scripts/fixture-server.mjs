// 本機測試用的假網站：模擬五家媒體的 sitemap、首頁與文章頁結構（依 2026-12-10 實測格式）。
// 只給 scripts/e2e-local.mjs 用；正式環境不會連到這裡。
import http from 'node:http';

const now = new Date().toISOString();
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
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
  // 帶刊出日：沒有日期時帳本以當月 1 日推估，月中以後「進行中檔期」的檢查會因日期而失敗
  'www.cw.com.tw/article/5143910': page(`<title>t</title><meta property="article:published_time" content="${now}">`, `<div class="advertorial-type">贊助</div><h1>台電攜手打造智慧電網</h1><div>文 <a href="/author/999">天下整合傳播部</a></div>`),
  'www.cw.com.tw/article/5143909': page(`<meta property="article:published_time" content="${now}">`, `<a href="/author/1">導覽</a><h1>貿聯董事長梁華哲</h1><div>文 <a href="/author/73">吳琬瑜</a></div>`),

  'www.wealth.com.tw/robots.txt': 'User-agent: *\nAllow: /\n',
  'www.wealth.com.tw/': `<a href="/articles/${UUID}">華南金控</a>`,
  // 產業雷達：金管會列表頁（查詢字串區分文章）與經濟部 RSS
  'www.fsc.gov.tw/robots.txt': 'User-agent: *\nDisallow:\n',
  'www.fsc.gov.tw/ch/home.jsp?id=96&parentpath=0': `<ul><li><span>${today}</span><a href="home.jsp?id=96&amp;parentpath=0&amp;mcustomize=news_view.jsp&amp;dataserno=202612160002&amp;dtable=News">提醒防範不明App遠端盜轉</a></li>
    <li><span>${today}</span><a href="home.jsp?id=96&amp;parentpath=0&amp;mcustomize=news_view.jsp&amp;dataserno=202612150003&amp;dtable=News">國銀總經理會議聚焦防詐與全齡金融</a></li></ul>`,
  'www.fsc.gov.tw/ch/home.jsp?id=96&parentpath=0&mcustomize=news_view.jsp&dataserno=202612160002&dtable=News': `<html><body><h1>提醒防範不明App遠端盜轉</h1><p>金管會與數發部提醒民眾，不明App可能被用來遠端操控手機並盜轉存款，銀行將加強高風險交易提醒。玉山銀行等業者配合宣導。</p></body></html>`,
  'www.fsc.gov.tw/ch/home.jsp?id=96&parentpath=0&mcustomize=news_view.jsp&dataserno=202612150003&dtable=News': `<html><body><h1>國銀總經理會議聚焦防詐與全齡金融</h1><p>金管會召開本國銀行總經理會議，討論防詐、全齡金融與友善服務，請銀行持續強化高齡客戶服務。</p></body></html>`,
  'www.moea.gov.tw/robots.txt': 'User-agent: *\nDisallow:\n',
  'www.moea.gov.tw/MNS/populace/news/NewsRSSdetail.aspx?Kind=1': `<rss><channel>
    <item><title>經濟部決議下半年電價不調整</title><link>https://www.moea.gov.tw/MNS/populace/news/News.aspx?kind=1&amp;news_id=1</link><pubDate>${new Date().toUTCString()}</pubDate><description>電價費率審議會決議</description></item>
    <item><title>部長出席植樹活動</title><link>https://www.moea.gov.tw/MNS/populace/news/News.aspx?kind=1&amp;news_id=2</link><pubDate>${new Date().toUTCString()}</pubDate><description>植樹節</description></item>
  </channel></rss>`,
  'www.moea.gov.tw/MNS/populace/news/News.aspx?kind=1&news_id=1': `<html><head><meta property="og:title" content="經濟部決議下半年電價不調整"></head><body><article><p>經濟部今日召開電價費率審議會，決議2026年下半年電價不調整，並將於12月30日公開成本資料，持續推動再生能源與儲能。</p></article></body></html>`,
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
    // 產業雷達的來源有些靠查詢字串區分文章（金管會），先找含查詢字串的路徑
    const body = routes[decodeURIComponent(req.url.slice(1))] ?? routes[key];
    if (body == null) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': key.endsWith('.xml') ? 'application/xml' : 'text/html; charset=utf-8', etag: '"v1"' });
    res.end(body);
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r({ srv, hits })));
}
