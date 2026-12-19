module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const targetUrl = req.query.url;
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return res.status(400).json({ error: 'Invalid or missing url parameter' });
  }

  try {
    const headers = {
      'User-Agent': 'VLC/3.0.18 LibVLC/3.0.18',
      'Accept': '*/*'
    };
    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const upstream = await fetch(targetUrl, {
      headers,
      redirect: 'follow'
    });

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const finalUrl = upstream.url || targetUrl;

    const maybeHls =
      contentType.toLowerCase().includes('mpegurl') ||
      /\.m3u8(\?|$)/i.test(finalUrl);

    if (maybeHls && upstream.ok) {
      const text = await upstream.text();
      const isHlsVideoManifest =
        text.includes('#EXT-X-TARGETDURATION') || text.includes('#EXT-X-STREAM-INF');

      if (isHlsVideoManifest) {
        const rewritten = text
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/gi, (_, uri) => {
                const abs = new URL(uri, finalUrl).href;
                return `URI="/api/proxy?url=${encodeURIComponent(abs)}"`;
              });
            }
            const absUrl = new URL(trimmed, finalUrl).href;
            return `/api/proxy?url=${encodeURIComponent(absUrl)}`;
          })
          .join('\n');

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        return res.status(200).send(rewritten);
      }

      res.setHeader('Content-Type', contentType);
      return res.status(200).send(text);
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    return res.status(upstream.status).send(buffer);
  } catch (err) {
    return res.status(502).json({ error: err.message || 'Upstream server unreachable' });
  }
};
