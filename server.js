import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const YOUTUBE_HANDLE = 'NurPlayZx';
const YOUTUBE_BASE_URL = `https://www.youtube.com/@${YOUTUBE_HANDLE}`;
const YT_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes
const YT_MANUAL_REFRESH_COOLDOWN_MS = 15 * 1000; // 15 seconds

const ALLOWED_IMAGE_HOSTS = new Set([
  'i.ytimg.com',
  'img.youtube.com',
  'yt3.ggpht.com',
  'yt3.googleusercontent.com',
]);

let ytFeedCache = null;
let ytFeedFetchedAt = 0;
let ytFeedInFlight = null;

const BLOCKED_FILES = new Set([
  'server.js',
  'package.json',
  'package-lock.json',
  'metadata.json',
  'bun.lock',
  'eslint.config.mjs',
  'firestore.rules',
  'firestore.rules.test.ts',
  'security_spec.md',
  'firebase-blueprint.json',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function isValidVideoId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id);
}

function isValidPostId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id);
}

function sanitizeImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  let candidate = rawUrl.trim();
  if (candidate.startsWith('//')) candidate = 'https:' + candidate;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return '';
    if (!ALLOWED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function extractYtInitialData(html) {
  const markers = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];
  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx === -1) continue;
    const start = idx + marker.length;
    if (html[start] !== '{') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (inStr) {
        if (esc) {
          esc = false;
        } else if (ch === '\\') {
          esc = true;
        } else if (ch === '"') {
          inStr = false;
        }
      } else {
        if (ch === '"') {
          inStr = true;
        } else if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0) {
            try {
              return JSON.parse(html.slice(start, i + 1));
            } catch {
              return null;
            }
          }
        }
      }
    }
  }
  return null;
}

function findAllByKey(obj, targetKey, res = []) {
  if (!obj || typeof obj !== 'object') return res;
  if (Array.isArray(obj)) {
    for (const item of obj) findAllByKey(item, targetKey, res);
  } else {
    for (const k of Object.keys(obj)) {
      if (k === targetKey) res.push(obj[k]);
      findAllByKey(obj[k], targetKey, res);
    }
  }
  return res;
}

function getRunsText(node) {
  if (!node) return '';
  if (typeof node.simpleText === 'string') return node.simpleText;
  if (typeof node.content === 'string') return node.content;
  if (Array.isArray(node.runs)) {
    return node.runs.map((r) => r?.text || '').join('');
  }
  return '';
}

function pickBestThumb(thumbnails) {
  if (!Array.isArray(thumbnails) || !thumbnails.length) return '';
  for (let i = thumbnails.length - 1; i >= 0; i--) {
    const clean = sanitizeImageUrl(thumbnails[i]?.url);
    if (clean) return clean;
  }
  return '';
}

function parseVideosOrStreams(data, mode) {
  const seen = new Set();
  const items = [];

  const lockups = findAllByKey(data, 'lockupViewModel');
  for (const it of lockups) {
    const id = it?.contentId;
    if (!isValidVideoId(id) || seen.has(id)) continue;

    const meta = it?.metadata?.lockupMetadataViewModel;
    const title = (meta?.title?.content || '').trim();
    if (!title) continue;

    const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
    const parts = rows
      .flatMap((r) => (r.metadataParts || []).map((p) => p?.text?.content).filter(Boolean))
      .map((s) => s.trim());

    const overlays = it?.contentImage?.thumbnailViewModel?.overlays || [];
    const badges = overlays
      .flatMap((o) => o?.thumbnailBottomOverlayViewModel?.badges || [])
      .map((b) => ({
        text: (b?.thumbnailBadgeViewModel?.text || '').trim(),
        style: b?.thumbnailBadgeViewModel?.badgeStyle || '',
      }));

    const isLive =
      badges.some(
        (b) =>
          b.style === 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' ||
          b.text.toUpperCase() === 'LIVE'
      ) || parts.some((p) => /watching/i.test(p));

    const durationBadge = badges.find((b) => b.text && b.text.toUpperCase() !== 'LIVE');
    const thumb =
      pickBestThumb(it?.contentImage?.thumbnailViewModel?.image?.sources) ||
      `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

    const viewsPart = parts.find((p) => /view|watching/i.test(p)) || parts[0] || '';
    const publishedPart =
      parts.find((p) => /ago|streamed|scheduled|live|premier/i.test(p)) ||
      (parts.length > 1 ? parts[parts.length - 1] : '');

    seen.add(id);
    items.push({
      id,
      type: mode === 'streams' ? 'live' : 'video',
      title,
      url: `https://www.youtube.com/watch?v=${id}`,
      thumb,
      views: /^\d+(\.\d+)?[KMB]?$/i.test(viewsPart) ? `${viewsPart} views` : viewsPart,
      published: publishedPart,
      duration: isLive ? 'LIVE' : durationBadge?.text || '',
      isLive,
      source: 'youtube',
    });
  }

  // Fallback for classic videoRenderer format
  if (items.length === 0) {
    const renderers = findAllByKey(data, 'videoRenderer');
    for (const v of renderers) {
      const id = v?.videoId;
      if (!isValidVideoId(id) || seen.has(id)) continue;
      const title = getRunsText(v?.title).trim();
      if (!title) continue;
      const thumb =
        pickBestThumb(v?.thumbnail?.thumbnails) ||
        `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
      const badges = (v?.badges || []).map((b) => b?.metadataBadgeRenderer?.label || '');
      const overlays = (v?.thumbnailOverlays || []).map(
        (o) => o?.thumbnailOverlayTimeStatusRenderer?.style || ''
      );
      const isLive =
        badges.some((b) => /live/i.test(b)) ||
        overlays.includes('LIVE') ||
        /watching/i.test(getRunsText(v?.viewCountText));

      seen.add(id);
      items.push({
        id,
        type: mode === 'streams' ? 'live' : 'video',
        title,
        url: `https://www.youtube.com/watch?v=${id}`,
        thumb,
        views: getRunsText(v?.shortViewCountText) || getRunsText(v?.viewCountText),
        published: getRunsText(v?.publishedTimeText),
        duration: isLive ? 'LIVE' : getRunsText(v?.lengthText),
        isLive,
        source: 'youtube',
      });
    }
  }

  return items.slice(0, 20);
}

function parseShorts(data) {
  const seen = new Set();
  const items = [];

  const lockups = findAllByKey(data, 'shortsLockupViewModel');
  for (const s of lockups) {
    const id =
      s?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId ||
      (typeof s?.entityId === 'string'
        ? s.entityId.replace(/^shorts-shelf-item-/, '')
        : '');
    if (!isValidVideoId(id) || seen.has(id)) continue;

    const title =
      (s?.overlayMetadata?.primaryText?.content || '').trim() ||
      (s?.accessibilityText || '').split(',')[0].trim() ||
      'Nur PlayZ Short';
    const views = (s?.overlayMetadata?.secondaryText?.content || '').trim();
    const thumb =
      pickBestThumb(s?.thumbnailViewModel?.thumbnailViewModel?.image?.sources) ||
      pickBestThumb(s?.onTap?.innertubeCommand?.reelWatchEndpoint?.thumbnail?.thumbnails) ||
      `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

    seen.add(id);
    items.push({
      id,
      type: 'short',
      title,
      url: `https://www.youtube.com/shorts/${id}`,
      thumb,
      views,
      published: '',
      source: 'youtube',
    });
  }

  if (items.length === 0) {
    const reels = findAllByKey(data, 'reelItemRenderer');
    for (const r of reels) {
      const id = r?.videoId;
      if (!isValidVideoId(id) || seen.has(id)) continue;
      const title = getRunsText(r?.headline).trim() || 'Nur PlayZ Short';
      const thumb =
        pickBestThumb(r?.thumbnail?.thumbnails) ||
        `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
      seen.add(id);
      items.push({
        id,
        type: 'short',
        title,
        url: `https://www.youtube.com/shorts/${id}`,
        thumb,
        views: getRunsText(r?.viewCountText),
        published: '',
        source: 'youtube',
      });
    }
  }

  return items.slice(0, 24);
}

function parsePosts(data) {
  const seen = new Set();
  const items = [];

  const posts = findAllByKey(data, 'backstagePostRenderer');
  for (const p of posts) {
    const postId = p?.postId;
    if (!isValidPostId(postId) || seen.has(postId)) continue;

    const author = getRunsText(p?.authorText).trim() || 'Nur PlayZ';
    const authorAvatar = pickBestThumb(p?.authorThumbnail?.thumbnails);
    const text = getRunsText(p?.contentText).trim();
    const published = getRunsText(p?.publishedTimeText).trim();
    const likes =
      (p?.voteCount?.simpleText || '').trim() ||
      (p?.voteCount?.accessibility?.accessibilityData?.label || '').trim();

    const images = [];
    let videoAttachment = null;
    let pollChoices = null;

    const att = p?.backstageAttachment;
    if (att) {
      if (att.backstageImageRenderer?.image?.thumbnails) {
        const img = pickBestThumb(att.backstageImageRenderer.image.thumbnails);
        if (img) images.push(img);
      }
      if (Array.isArray(att.postMultiImageRenderer?.images)) {
        for (const im of att.postMultiImageRenderer.images) {
          const img = pickBestThumb(im?.backstageImageRenderer?.image?.thumbnails);
          if (img) images.push(img);
        }
      }
      if (att.videoRenderer && isValidVideoId(att.videoRenderer.videoId)) {
        const vr = att.videoRenderer;
        videoAttachment = {
          id: vr.videoId,
          title: getRunsText(vr.title).trim() || 'Watch Video',
          thumb:
            pickBestThumb(vr.thumbnail?.thumbnails) ||
            `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`,
          url: `https://www.youtube.com/watch?v=${vr.videoId}`,
        };
      }
      if (Array.isArray(att.pollRenderer?.choices)) {
        pollChoices = att.pollRenderer.choices
          .map((c) => getRunsText(c?.text).trim())
          .filter(Boolean);
      }
    }

    // Also check if the post text directly links to a YouTube video when no attachment video is set
    if (!videoAttachment && text) {
      const m = text.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|live\/))([a-zA-Z0-9_-]{11})/);
      if (m && isValidVideoId(m[1])) {
        videoAttachment = {
          id: m[1],
          title: 'Watch Linked YouTube Video',
          thumb: `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg`,
          url: `https://www.youtube.com/watch?v=${m[1]}`,
        };
      }
    }

    seen.add(postId);
    items.push({
      id: postId,
      author,
      authorAvatar,
      text,
      published,
      likes,
      images,
      videoAttachment,
      pollChoices,
      url: `https://www.youtube.com/post/${postId}`,
      source: 'youtube',
    });
  }

  return items.slice(0, 15);
}

async function fetchYouTubeTab(tabName) {
  const allowedTabs = new Set(['videos', 'shorts', 'streams', 'posts']);
  if (!allowedTabs.has(tabName)) throw new Error('Invalid tab');

  const res = await fetch(`${YOUTUBE_BASE_URL}/${tabName}`, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    throw new Error(`YouTube ${tabName} HTTP ${res.status}`);
  }
  const html = await res.text();
  return extractYtInitialData(html);
}

async function getYouTubeFeed(forceRefresh = false) {
  const now = Date.now();
  const age = now - ytFeedFetchedAt;

  if (ytFeedCache) {
    if (!forceRefresh && age < YT_CACHE_TTL_MS) {
      return ytFeedCache;
    }
    if (forceRefresh && age < YT_MANUAL_REFRESH_COOLDOWN_MS) {
      return ytFeedCache;
    }
  }

  if (ytFeedInFlight) return ytFeedInFlight;

  ytFeedInFlight = (async () => {
    const [videosRes, shortsRes, streamsRes, postsRes] = await Promise.allSettled([
      fetchYouTubeTab('videos'),
      fetchYouTubeTab('shorts'),
      fetchYouTubeTab('streams'),
      fetchYouTubeTab('posts'),
    ]);

    const videos =
      videosRes.status === 'fulfilled' && videosRes.value
        ? parseVideosOrStreams(videosRes.value, 'videos')
        : ytFeedCache?.videos || [];

    const shorts =
      shortsRes.status === 'fulfilled' && shortsRes.value
        ? parseShorts(shortsRes.value)
        : ytFeedCache?.shorts || [];

    const streams =
      streamsRes.status === 'fulfilled' && streamsRes.value
        ? parseVideosOrStreams(streamsRes.value, 'streams')
        : ytFeedCache?.streams || [];

    const posts =
      postsRes.status === 'fulfilled' && postsRes.value
        ? parsePosts(postsRes.value)
        : ytFeedCache?.posts || [];

    const activeLive = streams.find((s) => s.isLive) || null;

    const payload = {
      ok: true,
      channelHandle: `@${YOUTUBE_HANDLE}`,
      channelUrl: YOUTUBE_BASE_URL,
      syncedAt: new Date().toISOString(),
      activeLive,
      streams,
      videos,
      shorts,
      posts,
    };

    ytFeedCache = payload;
    ytFeedFetchedAt = Date.now();
    return payload;
  })().finally(() => {
    ytFeedInFlight = null;
  });

  return ytFeedInFlight;
}

function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  if (pathname === '/api/youtube-feed' && req.method === 'GET') {
    try {
      const forceRefresh = parsedUrl.searchParams.get('refresh') === '1';
      const feed = await getYouTubeFeed(forceRefresh);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(feed));
    } catch (err) {
      console.error('YouTube feed fetch failed:', err?.message || err);
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Failed to sync YouTube channel feed' }));
    }
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const normalized = path.posix.normalize(decodedPath);
  const relativePath = normalized.replace(/^\/+/, '');
  const segments = relativePath.split('/').filter(Boolean);

  if (
    segments.some((s) => s.startsWith('.') || s === '..') ||
    segments[0] === 'node_modules' ||
    (segments.length === 1 && BLOCKED_FILES.has(segments[0].toLowerCase()))
  ) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const targetPath = path.resolve(__dirname, relativePath || 'index.html');
  if (!targetPath.startsWith(__dirname + path.sep) && targetPath !== __dirname) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(targetPath, (err, stats) => {
    if (!err && stats.isFile()) {
      serveFile(res, targetPath);
      return;
    }
    serveFile(res, path.join(__dirname, 'index.html'));
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Nur PlayZ server running at http://${HOST}:${PORT}`);
});
