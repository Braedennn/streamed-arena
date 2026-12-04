import { BROWSER_UA, upstreamText } from '@/lib/server/upstream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface SearchContent {
  readonly displayName?: string;
  readonly subtitle?: string;
  readonly sport?: string;
}

interface SearchGroup {
  readonly type?: string;
  readonly contents?: readonly SearchContent[];
}

/** ESPN's directory includes teams even when they have no game today. */
export async function GET(request: Request) {
  const query = (new URL(request.url).searchParams.get('query') ?? '').trim();
  if (query.length < 2) return Response.json({ teams: [] });
  if (query.length > 80) return Response.json({ error: 'query is too long' }, { status: 400 });

  try {
    const response = await upstreamText(
      `https://site.api.espn.com/apis/search/v2?query=${encodeURIComponent(query)}&limit=24`,
      { headers: { accept: 'application/json', 'user-agent': BROWSER_UA }, timeoutMs: 8_000 },
    );
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`ESPN team search responded ${response.status}`);
    }
    const payload = JSON.parse(response.body) as { results?: readonly SearchGroup[] };
    const contents = payload.results?.find((group) => group.type === 'team')?.contents ?? [];
    const seen = new Set<string>();
    const teams: { name: string; detail: string }[] = [];
    for (const entry of contents) {
      const name = entry.displayName?.trim() ?? '';
      const key = name.toLocaleLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      teams.push({ name, detail: entry.subtitle?.trim() || entry.sport?.trim() || 'Team' });
    }
    return Response.json(
      { teams },
      { headers: { 'cache-control': 'public, max-age=300, stale-while-revalidate=86400' } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Team search failed';
    return Response.json({ error: message }, { status: 504 });
  }
}
