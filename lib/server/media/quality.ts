// The quality floor for feeds the app chooses itself.
//
// An empty or generic label is not a low measurement: those feeds remain
// eligible until a probe names their actual rendition. Personal sources do
// not pass through this check.

export function qualityHeight(quality: string | undefined): number {
  const text = quality?.trim() ?? '';
  const resolution = /\d{2,5}\s*[x×]\s*(\d{3,4})/i.exec(text);
  const rendition = /(\d{3,4})\s*[pi]/i.exec(text);
  return Number(resolution?.[1] ?? rendition?.[1] ?? 0);
}

/** True unless the label names a rendition below 720p. */
export function automaticQualityAllowed(quality: string | undefined): boolean {
  const height = qualityHeight(quality);
  return height === 0 || height >= 720;
}
