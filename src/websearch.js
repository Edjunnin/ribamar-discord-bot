const SEARCH_TIMEOUT_MS = 3_000;

function decodeEntities(str) {
  return str
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html) {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

async function searchGoogleNewsRss(query, maxResults) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'DiscordRibamarBot/1.0' },
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const items = [];
  const itemRegex = /<item>.*?<title>(.*?)<\/title>.*?<pubDate>(.*?)<\/pubDate>/gs;
  let match;
  while ((match = itemRegex.exec(xml)) !== null && items.length < maxResults) {
    items.push({
      source: 'notícia',
      title: stripTags(match[1]),
      date: stripTags(match[2]),
    });
  }
  return items;
}

async function searchWikipediaPt(query, maxResults) {
  const url = `https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${maxResults}&format=json`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'DiscordRibamarBot/1.0' },
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!res.ok) return [];
  const data = await res.json();
  return (data?.query?.search || []).map((item) => ({
    source: 'wikipedia',
    title: item.title,
    snippet: stripTags(item.snippet || ''),
  }));
}

export async function searchWeb(query) {
  const cleanQuery = (query ?? '').trim();
  if (!cleanQuery) return { results: [] };

  const [newsRes, wikiRes] = await Promise.allSettled([
    searchGoogleNewsRss(cleanQuery, 4),
    searchWikipediaPt(cleanQuery, 2),
  ]);

  const news = newsRes.status === 'fulfilled' ? newsRes.value : [];
  const wiki = wikiRes.status === 'fulfilled' ? wikiRes.value : [];
  return { results: [...news, ...wiki] };
}
