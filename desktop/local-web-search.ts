export const BRAVE_SEARCH_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';

export const LOCAL_SEARCH_TOPICS = ['careers', 'interview process', 'engineering culture'] as const;

export function publicSearchSite(value: string) {
  const site = value.trim().toLowerCase();
  if (site.length > 120 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?\.)+[a-z]{2,24}$/.test(site)
    || /\.(?:local|localhost|internal|intranet|lan|home|test|invalid|example|onion)$/.test(site)) return null;
  return site;
}

export function localSearchQuery(site: string, topic: typeof LOCAL_SEARCH_TOPICS[number]) {
  return `site:${site} ${topic}`;
}
