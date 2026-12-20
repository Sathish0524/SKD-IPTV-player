function detectMimeType(urlStr, upstreamType) {
  const lower = (upstreamType || '').toLowerCase();
  const isGeneric = !lower || lower.includes('octet-stream') || lower.includes('text/plain');
  if (!isGeneric) return upstreamType;

  const cleanPath = urlStr.split('?')[0].toLowerCase();
  if (cleanPath.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (cleanPath.endsWith('.ts')) return 'video/mp2t';
  if (cleanPath.endsWith('.m4s')) return 'video/iso.segment';
  if (cleanPath.endsWith('.mp4') || cleanPath.endsWith('.m4v')) return 'video/mp4';
  if (cleanPath.endsWith('.mov')) return 'video/quicktime';
  if (cleanPath.endsWith('.webm')) return 'video/webm';
  if (cleanPath.endsWith('.mkv')) return 'video/x-matroska';
  if (cleanPath.endsWith('.aac')) return 'audio/aac';
  return upstreamType || 'application/octet-stream';
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type, Accept-Ranges');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const targetUrl = req.query.url;
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return res.status(400).json({ error: 'Invalid or missing url parameter' });
  }

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const headers = {
      'User-Agent': 'VLC/3.0.18 LibVLC/3.0.18',
      'Accept': '*/*',
      'Connection': 'keep-alive'
    };
    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const upstream = await fetch(targetUrl, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      redirect: 'follow',
      signal: controller.signal
    });

    const finalUrl = upstream.url || targetUrl;
    const rawType = upstream.headers.get('content-type') || '';
    const contentType = detectMimeType(finalUrl, rawType);

    const maybeHls =
      contentType.toLowerCase().includes('mpegurl') ||
      /\.m3u8(\?|$)/i.test(finalUrl);

    if (maybeHls && upstream.ok && req.method !== 'HEAD') {
      const text = await upstream.text();
      const isHlsVideoManifest =
        text.includes('#EXT-X-TARGETDURATION') || text.includes('#EXT-X-STREAM-INF');

      if (isHlsVideoManifest) {
        const rewritten = text
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/gi, (match, uri) => {
                try {
                  const abs = new URL(uri, finalUrl).href;
                  return `URI="/api/proxy?url=${encodeURIComponent(abs)}"`;
                } catch {
                  return match;
                }
              });
            }
            try {
              const absUrl = new URL(trimmed, finalUrl).href;
              return `/api/proxy?url=${encodeURIComponent(absUrl)}`;
            } catch {
              return line;
            }
          })
          .join('\n');

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).send(rewritten);
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(text);
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');

    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (req.method === 'HEAD' || !upstream.body) {
      return res.end();
    }

    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.writableEnded) {
        res.write(Buffer.from(value));
      }
    }
    return res.end();
  } catch (err) {
    if (err.name === 'AbortError' || res.writableEnded) return;
    if (!res.headersSent) {
      return res.status(502).json({ error: err.message || 'Upstream server unreachable' });
    }
    res.end();
  }
};
