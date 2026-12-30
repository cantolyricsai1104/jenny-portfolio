// Vercel Serverless Function: /api/ig-stats
// Fetches live Instagram followers_count, media_count & featured Reel likes
// via Meta's official Instagram API with Instagram Login (graph.instagram.com)
// OR Facebook Graph API Business Discovery (graph.facebook.com).
// Gracefully falls back to verified snapshot numbers if tokens are not yet set.

const FALLBACK = {
  song4song: {
    username: 'song4song._',
    followers_count: 33239,
    media_count: 258,
    live: false,
    mediaByCode: {}
  },
  xwxsxyx: {
    username: 'xwxsxyx',
    followers_count: 8857,
    media_count: 93,
    live: false,
    mediaByCode: {}
  }
};

function extractShortcode(permalink) {
  if (!permalink) return null;
  const m = String(permalink).match(/\/(?:p|reel|tv)\/([^/?#]+)/i);
  return m ? m[1] : null;
}

async function fetchIgLoginAccount(token, fallback) {
  if (!token) return { ...fallback };
  const cleanToken = token.trim();
  const base = 'https://graph.instagram.com/v22.0';

  try {
    const profileRes = await fetch(
      `${base}/me?fields=id,username,followers_count,media_count,profile_picture_url&access_token=${encodeURIComponent(cleanToken)}`
    );
    if (!profileRes.ok) {
      return { ...fallback, error: `ig_profile_${profileRes.status}` };
    }
    const profile = await profileRes.json();
    if (typeof profile.followers_count !== 'number') {
      return { ...fallback, error: 'missing_followers_count' };
    }

    const mediaByCode = {};
    try {
      const mediaRes = await fetch(
        `${base}/me/media?fields=permalink,like_count,comments_count&limit=50&access_token=${encodeURIComponent(cleanToken)}`
      );
      if (mediaRes.ok) {
        const mediaJson = await mediaRes.json();
        for (const item of mediaJson.data || []) {
          const code = extractShortcode(item.permalink);
          if (code && typeof item.like_count === 'number') {
            mediaByCode[code] = {
              like_count: item.like_count,
              comments_count: typeof item.comments_count === 'number' ? item.comments_count : null
            };
          }
        }
      }
    } catch (_) {
      // Optional media metrics — keep profile counts even if media lookup fails
    }

    return {
      username: profile.username || fallback.username,
      followers_count: profile.followers_count,
      media_count: typeof profile.media_count === 'number' ? profile.media_count : fallback.media_count,
      live: true,
      mediaByCode
    };
  } catch (_) {
    return { ...fallback, error: 'network_error' };
  }
}

async function fetchViaFacebookDiscovery(fbToken, igBusinessId) {
  const cleanToken = fbToken.trim();
  const base = 'https://graph.facebook.com/v22.0';
  const result = {
    song4song: { ...FALLBACK.song4song },
    xwxsxyx: { ...FALLBACK.xwxsxyx }
  };

  try {
    const fields = [
      'username,followers_count,media_count',
      'media.limit(50){permalink,like_count,comments_count}',
      'business_discovery.username(xwxsxyx){username,followers_count,media_count,media.limit(50){permalink,like_count,comments_count}}'
    ].join(',');
    const r = await fetch(
      `${base}/${encodeURIComponent(igBusinessId.trim())}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(cleanToken)}`
    );
    if (!r.ok) return result;
    const d = await r.json();

    const mapMedia = (arr) => {
      const out = {};
      for (const item of arr || []) {
        const code = extractShortcode(item.permalink);
        if (code && typeof item.like_count === 'number') {
          out[code] = {
            like_count: item.like_count,
            comments_count: typeof item.comments_count === 'number' ? item.comments_count : null
          };
        }
      }
      return out;
    };

    if (typeof d.followers_count === 'number') {
      const key = (d.username || '').toLowerCase() === 'xwxsxyx' ? 'xwxsxyx' : 'song4song';
      result[key] = {
        username: d.username || FALLBACK[key].username,
        followers_count: d.followers_count,
        media_count: typeof d.media_count === 'number' ? d.media_count : FALLBACK[key].media_count,
        live: true,
        mediaByCode: mapMedia(d.media && d.media.data)
      };
    }

    const bd = d.business_discovery;
    if (bd && typeof bd.followers_count === 'number') {
      result.xwxsxyx = {
        username: bd.username || 'xwxsxyx',
        followers_count: bd.followers_count,
        media_count: typeof bd.media_count === 'number' ? bd.media_count : FALLBACK.xwxsxyx.media_count,
        live: true,
        mediaByCode: mapMedia(bd.media && bd.media.data)
      };
    }
  } catch (_) {
    // Fall back safely
  }
  return result;
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=86400');

  const songToken = process.env.IG_TOKEN_SONG4SONG || '';
  const xwxToken = process.env.IG_TOKEN_XWXSXYX || '';
  const fbToken = process.env.FB_GRAPH_TOKEN || '';
  const fbIgId = process.env.IG_BUSINESS_ID_SONG4SONG || '';

  let song4song;
  let xwxsxyx;

  if (fbToken && fbIgId && !songToken) {
    const both = await fetchViaFacebookDiscovery(fbToken, fbIgId);
    song4song = both.song4song;
    xwxsxyx = both.xwxsxyx;
  } else {
    [song4song, xwxsxyx] = await Promise.all([
      fetchIgLoginAccount(songToken, FALLBACK.song4song),
      fetchIgLoginAccount(xwxToken, FALLBACK.xwxsxyx)
    ]);
  }

  const combinedFollowers = song4song.followers_count + xwxsxyx.followers_count;
  const combinedPosts = song4song.media_count + xwxsxyx.media_count;
  const anyLive = Boolean(song4song.live || xwxsxyx.live);

  return res.status(200).json({
    live: anyLive,
    updatedAt: new Date().toISOString(),
    combined: {
      followers_count: combinedFollowers,
      media_count: combinedPosts
    },
    accounts: {
      song4song,
      xwxsxyx
    }
  });
};
