const express = require("express");
const Parser = require("rss-parser");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const dns = require("dns");
const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");
dns.setDefaultResultOrder("ipv4first");

const app = express();
const PORT = process.env.PORT || 3000;
const STORE_PATH = path.join(__dirname, "data", "store.json");

app.use(express.json());
app.use(express.static(path.join(__dirname, "public"), { index: false }));

const parser = new Parser({
  timeout: 8000,
  customFields: {
    item: [
      ["media:content", "mediaContent"],
      ["media:thumbnail", "mediaThumbnail"]
    ]
  },
  headers: {
    "User-Agent": "BeefWireRSS/1.0 (+https://beefwire.local)"
  }
});

function extractRssImage(item) {
  if (item.enclosure && item.enclosure.url) return item.enclosure.url;
  if (item.mediaContent && item.mediaContent.$ && item.mediaContent.$.url) return item.mediaContent.$.url;
  if (item.mediaThumbnail && item.mediaThumbnail.$ && item.mediaThumbnail.$.url) return item.mediaThumbnail.$.url;
  const html = item["content:encoded"] || item.content || "";
  const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return match ? match[1] : null;
}

// ==================== RSS SOURCES ====================
const RSS_SOURCES = [
  {
    name: "Google News: Hip-Hop Beef",
    url: "https://news.google.com/rss/search?q=(rapper+OR+%22hip+hop%22)+AND+(beef+OR+diss+OR+feud+OR+subliminal+OR+unfollowed)&hl=en-US&gl=US&ceid=US:en"
  },
  {
    name: "HipHopDX",
    url: "https://hiphopdx.com/rss/news.xml"
  },
  {
    name: "XXL Mag",
    url: "https://www.xxlmag.com/feed/"
  },
  {
    name: "HotNewHipHop",
    url: "https://www.hotnewhiphop.com/rss/news.xml"
  },
  {
    name: "AllHipHop",
    url: "https://allhiphop.com/feed/"
  },
  {
    name: "GRM Daily (UK)",
    region: "GLOBAL",
    url: "https://grmdaily.com/feed/"
  },
  {
    name: "Global Hip-Hop & Drill Wire",
    region: "GLOBAL",
    url: "https://news.google.com/rss/search?q=(%22UK+drill%22+OR+%22French+rap%22+OR+%22Afrobeats+beef%22+OR+%22Australian+drill%22+OR+%22Latin+rap+beef%22)+AND+(diss+OR+feud+OR+beef+OR+arrested)&hl=en-US&gl=US&ceid=US:en"
  },
  {
    name: "Google News: Hip-Hop Court & Legal",
    url: "https://news.google.com/rss/search?q=(rapper+OR+%22hip+hop%22+OR+%22hip-hop%22)+AND+(court+OR+bond+OR+indicted+OR+trial+OR+lawsuit+OR+released)&hl=en-US&gl=US&ceid=US:en"
  },
  {
    name: "Google News: New Hip-Hop Drops & Culture",
    url: "https://news.google.com/rss/search?q=(%22hip+hop%22+OR+rapper)+AND+(%22new+album%22+OR+%22new+single%22+OR+%22tour%22+OR+%22festival%22+OR+%22Grammy%22+OR+%22interview%22)&hl=en-US&gl=US&ceid=US:en"
  }
];

// Keywords used to classify articles into BEEF vs HATER RADAR vs GENERAL WIRE
const BEEF_KEYWORDS = [
  "beef", "diss", "feud", "shots", "fires back", "responds", "clap back",
  "slams", "calls out", "war of words", "truce", "squashed", "vs.", "vs "
];

const RUMOR_KEYWORDS = [
  "rumor", "subliminal", "shade", "unfollow", "unfollowed", "cryptic",
  "alleged", "suspected", "tension", "hater", "sneak diss", "speculation"
];

const COURT_KEYWORDS = [
  "court", "trial", "verdict", "sentenced", "rico", "lawsuit",
  "bond", "acquitted", "indicted", "appeal", "prison", "guilty"
];

let feedCache = {
  updatedAt: 0,
  items: [],
  sourcesStatus: []
};
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function classifyArticle(title = "", snippet = "") {
  const text = `${title} ${snippet}`.toLowerCase();
  const courtHits = COURT_KEYWORDS.filter(k => text.includes(k));
  const beefHits = BEEF_KEYWORDS.filter(k => text.includes(k));
  const rumorHits = RUMOR_KEYWORDS.filter(k => text.includes(k));

  if (courtHits.length > 0) {
    return { category: "COURT WATCH", score: 11 + courtHits.length * 2, matchedKeywords: courtHits };
  }
  if (beefHits.length > 0) {
    return { category: "BEEF ALERT", score: 10 + beefHits.length * 2, matchedKeywords: beefHits };
  }
  if (rumorHits.length > 0) {
    return { category: "HATER RADAR", score: 7 + rumorHits.length * 2, matchedKeywords: rumorHits };
  }
  return { category: "HIP-HOP WIRE", score: 1, matchedKeywords: [] };
}

async function fetchLiveFeeds(force = false) {
  const now = Date.now();
  if (!force && feedCache.items.length > 0 && now - feedCache.updatedAt < CACHE_TTL_MS) {
    return feedCache;
  }

  const results = await Promise.allSettled(
    RSS_SOURCES.map(async (src) => {
      const parsed = await parser.parseURL(src.url);
      return {
        source: src.name,
        items: (parsed.items || []).slice(0, 15).map((item) => {
          const rawHtml = item["content:encoded"] || item.content || item.contentSnippet || "";
          const fullText = rawHtml
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<\/p>/gi, "\n\n")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&#8217;/g, "'")
            .replace(/&#8220;|&#8221;/g, '"')
            .replace(/[ \t]+/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
            .slice(0, 3000);
          const snippet = (item.contentSnippet || fullText).replace(/\s+/g, " ").trim().slice(0, 220);
          const classification = classifyArticle(item.title, fullText || snippet);
          const rawId = item.guid || item.link || `${src.name}-${item.title}`;
          const slugId = crypto.createHash("md5").update(rawId).digest("hex").slice(0, 12);
          return {
            id: slugId,
            source: src.name,
            author: item.creator || item.author || src.name,
            title: item.title || "Untitled",
            link: item.link || "#",
            image: extractRssImage(item),
            pubDate: item.isoDate || item.pubDate || new Date().toISOString(),
            snippet,
            fullText,
            ...classification
          };
        })
      };
    })
  );

  const seenLinks = new Set();
  const allItems = [];
  const sourcesStatus = [];

  results.forEach((res, idx) => {
    const srcName = RSS_SOURCES[idx].name;
    if (res.status === "fulfilled") {
      sourcesStatus.push({ name: srcName, ok: true, count: res.value.items.length });
      for (const item of res.value.items) {
        if (!seenLinks.has(item.link)) {
          seenLinks.add(item.link);
          allItems.push(item);
        }
      }
    } else {
      sourcesStatus.push({ name: srcName, ok: false, error: res.reason?.message || "Unreachable" });
    }
  });

  // Featured Breaking Headline: Wack 100 Georgia Felony Terroristic Threats Arrest & $110,200 Bond
  const wackHeadline = {
    id: "wack100-ga-arrest-2026",
    source: "BEEF WIRE COURT DESK",
    author: "BEEF WIRE Editorial",
    title: "BREAKING: Wack 100 Arrested in Georgia on Felony Terroristic Threats Charge, Released on $110,200 Bond",
    link: "https://www.fox5atlanta.com/news/hip-hop-manager-wack-100-faces-terrorist-threat-charge-georgia",
    image: "/images/beefwire_cover.jpg",
    pubDate: "2026-12-17T21:30:00.000Z",
    snippet: "DeKalb County, Georgia court records confirm hip-hop executive Wack 100 (Cash McElroy Jones, 49) was arrested on a felony terroristic threats charge tied to a March 10, 2025 incident and released on a $110,200 surety bond.",
    fullText: "Hip-hop manager and record executive Wack 100 — whose legal name is Cash McElroy Jones, 49 — is facing a felony terroristic threats charge in DeKalb County, Georgia, according to online court records.\n\nCourt filings show the open case was filed Dec. 6, 2026, stemming from an alleged incident on March 10, 2025, in DeKalb County. Under Georgia statute §16-11-37(b), a terroristic threat involves threatening to commit a crime of violence, release a hazardous substance, or burn or damage property.\n\nRecords confirm Jones — known for managing The Game, Blueface, 6ix9ine, and Ray J, and co-founding Cash Money West — posted a $110,200 surety bond on Dec. 7 and was released from jail. If convicted at trial, the felony charge carries a potential prison sentence of one to five years and a maximum fine of $1,000. Officials have not yet released full details on the alleged March 2025 incident.",
    category: "COURT WATCH",
    score: 15,
    matchedKeywords: ["breaking", "arrested", "charged", "bond", "court"],
    pinnedHeadline: true
  };

  // Featured Breaking Headline 2: Tiffany Henyard Federal Indictment (Court Watch + Editorial Satire)
  const henyardHeadline = {
    id: "tiffany-henyard-federal-indictment-2026",
    source: "BEEF WIRE COURT DESK",
    author: "BEEF WIRE Editorial",
    title: "BREAKING: 'Super Mayor' Tiffany Henyard Indicted on 11 Federal Counts — Allegedly Billed Taxpayers for a Glam Squad, Vegas Magic Shows & Quantum Tech",
    link: "https://www.wsbtv.com/news/local/atlanta/former-fulton-county-commission-candidate-arrested-federal-embezzlement-charges/RIN7SN4B2RHHXMUFCYCOVR7ZDA/",
    image: "/images/beefwire_cover.jpg",
    pubDate: "2026-12-17T23:45:00.000Z",
    snippet: "Former Dolton, IL 'Super Mayor' Tiffany Henyard and boyfriend Kamal Woods were arrested in Atlanta on an 11-count federal indictment — with prosecutors alleging public funds bankrolled a 3-person Glam Squad, Jabbawockeez tickets, and a surprise New York quantum tech conference.",
    fullText: "The self-proclaimed 'Super Mayor' era has officially entered its federal courtroom arc. Former Dolton, Illinois mayor and Thornton Township supervisor Tiffany Henyard, 43, and her boyfriend Kamal Woods, 48, were arrested in Atlanta this week after federal prosecutors in the Northern District of Illinois unsealed an 11-count indictment charging conspiracy and theft of government funds.\n\nAccording to the 34-page indictment, prosecutors allege that taxpayer dollars were treated less like a municipal budget and more like a VIP tour rider. Among the alleged line items: a three-person personal 'Glam Squad' for hair, makeup, and wardrobe — including a personal hairstylist allegedly hired by Thornton Township as an 'administrative assistant' whose administrative duties were reportedly limited to keeping the mayor's edges laid.\n\nThen there was the Las Vegas trip, where prosecutors say roughly $1,812 in public funds went toward tickets to Jabbawockeez and 'The Mentalist' magic-and-comedy show — proving that even a professional mind reader didn't see the FBI coming. On another trip to New York, after learning she wasn't eligible for a tax conference, staff allegedly pivoted and registered the group for a quantum technology conference instead — because nothing says suburban pothole repair like quantum mechanics.\n\nProsecutors also allege the pair converted a $10,000 township donation to the Tiffany Henyard Cares Foundation for personal use. Henyard — who recently attempted a Georgia political comeback and pulled 5.4% of the vote in Fulton County — is scheduled for arraignment in Chicago on January 5, 2027. Her attorney says she looks forward to proving her innocence in court, and as always, an indictment is an allegation and both defendants are presumed innocent unless proven guilty.",
    category: "COURT WATCH",
    score: 15,
    matchedKeywords: ["breaking", "indicted", "arrested", "federal", "court"],
    pinnedHeadline: true
  };

  // Sort strictly by most up-to-date news first (newest pubDate descending)
  allItems.sort((a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime());

  // Keep featured breaking headlines at the top of the breaking wire while fresh
  const featuredIds = new Set([wackHeadline.id, henyardHeadline.id]);
  const filteredItems = allItems.filter(i => !featuredIds.has(i.id));
  const finalItems = [henyardHeadline, wackHeadline, ...filteredItems];

  const prevTopId = feedCache.items && feedCache.items[0] ? feedCache.items[0].id : "";
  feedCache = {
    updatedAt: now,
    items: finalItems.slice(0, 40),
    sourcesStatus
  };

  const newTopId = feedCache.items[0] ? feedCache.items[0].id : "";
  if (prevTopId && newTopId && newTopId !== prevTopId) {
    broadcastLiveEvent("feed_update", {
      updatedAt: feedCache.updatedAt,
      newest: feedCache.items[0],
      items: feedCache.items.slice(0, 25)
    });
  }

  return feedCache;
}

// ==================== REAL-TIME SERVER-SENT EVENTS (SSE) LIVE WIRE STREAM ====================
const sseClients = new Set();

function broadcastLiveEvent(eventName, payload) {
  if (!sseClients.size) return;
  const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try { res.write(msg); } catch { sseClients.delete(res); }
  }
}

app.get("/api/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, updatedAt: feedCache.updatedAt || Date.now() })}\n\n`);
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try { res.write(": ping\n\n"); } catch { clearInterval(heartbeat); sseClients.delete(res); }
  }, 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// Background live-wire refresh every 5 minutes to push new breaking stories immediately via SSE
setInterval(() => {
  fetchLiveFeeds(true).catch(() => {});
}, 5 * 60 * 1000);

// ==================== STORE HELPERS ====================
function readStore() {
  return JSON.parse(fs.readFileSync(STORE_PATH, "utf-8"));
}

const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

function syncStoreToSupabase(data) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return;
  fetch(`${SUPABASE_URL}/rest/v1/beefwire_state?on_conflict=id`, {
    method: "POST",
    headers: {
      "apikey": SUPABASE_KEY,
      "Authorization": `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
      "Prefer": "resolution=merge-duplicates,return=minimal"
    },
    body: JSON.stringify({ id: "main", data, updated_at: new Date().toISOString() })
  }).catch(err => console.error("[Supabase Sync Error]", err.message));
}

async function hydrateStoreFromSupabase() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/beefwire_state?id=eq.main&select=data`, {
      headers: { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}` }
    });
    if (!res.ok) return;
    const rows = await res.json();
    if (rows && rows[0] && rows[0].data) {
      const local = readStore();
      const remote = rows[0].data;
      // Preserve any newly deployed beefs while restoring user comments, votes, pulse, tips, and FB history
      const merged = {
        ...local,
        comments: remote.comments || local.comments || {},
        storyComments: remote.storyComments || local.storyComments || {},
        storyPulse: remote.storyPulse || local.storyPulse || {},
        fbAutoPost: remote.fbAutoPost || local.fbAutoPost || { postedIds: [], lastPost: null },
        contacts: remote.contacts || local.contacts || [],
        tips: remote.tips || local.tips || [],
        subscribers: remote.subscribers || local.subscribers || []
      };
      fs.writeFileSync(STORE_PATH, JSON.stringify(merged, null, 2), "utf-8");
      console.log("[Supabase] Hydrated persistent state on startup.");
    }
  } catch (err) {
    console.error("[Supabase Hydrate Error]", err.message);
  }
}
hydrateStoreFromSupabase();

function writeStore(data) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), "utf-8");
  syncStoreToSupabase(data);
}

// ==================== API ROUTES ====================
app.get("/api/feed", async (req, res) => {
  try {
    const force = req.query.refresh === "1";
    const data = await fetchLiveFeeds(force);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch RSS feeds", details: err.message });
  }
});

// ==================== YOUTUBE PODCAST AUTO-FEED (19 VERIFIED CHANNELS) ====================
const PODCAST_CHANNELS = [
  { name: "Trap More Ross", handle: "@trapmoreross", channelId: "UCfHv8HOlha7XMDtQSdOtlUA" },
  { name: "End Of Sentence (1090 Jake)", handle: "@EndOfSentence", channelId: "UCAiOTVzNRnFnQTz531DQP9Q" },
  { name: "VladTV", handle: "@vladtv", channelId: "UCg7lal8IC-xPyKfgH4rdUcA" },
  { name: "Say Cheese TV", handle: "@SayCheeseTV", channelId: "UC0KfHrqdI1sWILqSBQTALGA" },
  { name: "The Joe Budden Podcast", handle: "@JoeBuddenTV", channelId: "UC23_r1bpkTWaBltbXsQxysA" },
  { name: "AkademiksTV", handle: "@AkademiksTV", channelId: "UC-gejgzfsSDPDWWPQehyqTA" },
  { name: "Million Dollaz Worth of Game", handle: "@MillionDollazWorthOfGame", channelId: "UCPXDl7FNZ3no_7OrvY_tlBg" },
  { name: "Drink Champs", handle: "@DrinkChamps", channelId: "UCUseCJIxUbK_WIn0sUvBZVg" },
  { name: "No Jumper", handle: "@NoJumper", channelId: "UCNNTZgxNQuBrhbO0VrG8woA" },
  { name: "The Breakfast Club", handle: "@BreakfastClubPower1051FM", channelId: "UChi08h4577eFsNXGd3sxYhw" },
  { name: "New Rory & Mal", handle: "@NewRoryNMal", channelId: "UCOnh0w4wdA-AkNTw3FUwAvA" },
  { name: "theneedledrop", handle: "@theneedledrop", channelId: "UCt7fwAhXDy3oNFTAzF2o8Pw" },
  { name: "ImStillDontai", handle: "@ImStillDontai", channelId: "UChnBWLWMINTD1hLRjE1gQkg" },
  { name: "On The Radar Radio", handle: "@OnTheRadarRadio", channelId: "UCa8b7nZo-iPKoJxspOplnWg" },
  { name: "NFR Podcast", handle: "@NFRPodcast", channelId: "UClCNSSL0q1TafS8kaYEAwew" },
  { name: "Trap Lore Ross", handle: "@TrapLoreRoss", channelId: "UCnH8al10BzxCg-N-69Syqjg" },
  { name: "Bootleg Kev", handle: "@BootlegKev", channelId: "UCBgOGeH-NL4o2WGutwverqQ" },
  { name: "WorldStarHipHop", handle: "@WorldStarHipHop", channelId: "UC-yXuc1__OzjwpsJPlxYUCQ" },
  { name: "XXL Magazine", handle: "@XXL", channelId: "UCqt4BRFOqI3z6Sjw6W6gtMQ" }
];

let videoCache = { updatedAt: 0, videos: [] };

async function fetchPodcastVideos(force = false) {
  const now = Date.now();
  if (!force && videoCache.videos.length > 0 && now - videoCache.updatedAt < CACHE_TTL_MS) {
    return videoCache;
  }

  const results = await Promise.allSettled(
    PODCAST_CHANNELS.map(async (ch) => {
      const feed = await parser.parseURL(`https://www.youtube.com/feeds/videos.xml?channel_id=${ch.channelId}`);
      return (feed.items || []).slice(0, 3).map((item) => {
        const videoId = (item.id || "").replace("yt:video:", "") || (item.link || "").split("v=")[1] || "";
        const cls = classifyArticle(item.title, "");
        return {
          id: videoId,
          tag: cls.category === "HIP-HOP WIRE" ? "PODCAST DROP" : cls.category,
          source: ch.name,
          title: item.title || "New Podcast Upload",
          summary: `Auto-pulled from ${ch.name} (${ch.handle}) on ${new Date(item.isoDate || item.pubDate || Date.now()).toLocaleDateString()}.`,
          pubDate: item.isoDate || item.pubDate || new Date().toISOString()
        };
      }).filter(v => v.id);
    })
  );

  const videos = results
    .filter(r => r.status === "fulfilled")
    .flatMap(r => r.value)
    .sort((a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime())
    .slice(0, 36);

  videoCache = { updatedAt: now, videos };
  return videoCache;
}

app.get("/api/videos", async (req, res) => {
  try {
    const force = req.query.refresh === "1";
    const data = await fetchPodcastVideos(force);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch podcast videos", details: err.message });
  }
});

// ==================== INDEPENDENT LONGFORM ARTICLE WALL BOT ====================
const ARTICLES_FILE = path.join(__dirname, "data", "articles.json");
const ARTICLE_WALL_FEEDS = [
  { name: "AllHipHop", category: "HIP-HOP NEWS", url: "https://allhiphop.com/feed/" },
  { name: "XXL Magazine", category: "RAP & DRILL", url: "https://www.xxlmag.com/feed/" },
  { name: "HipHopDX", category: "HIP-HOP WIRE", url: "https://hiphopdx.com/rss/news.xml" },
  { name: "HotNewHipHop", category: "TRENDING RAP", url: "https://www.hotnewhiphop.com/rss/news.xml" },
  { name: "GRM Daily", category: "UK DRILL", url: "https://grmdaily.com/feed/" },
  { name: "The FADER", category: "CULTURE & SCENE", url: "https://www.thefader.com/rss.xml" }
];
const STOP_WORDS = new Set([
  "about", "after", "again", "against", "before", "being", "between", "could", "during",
  "first", "found", "their", "there", "these", "thing", "think", "those", "through",
  "under", "watch", "where", "which", "while", "whose", "would", "years", "rapper",
  "music", "video", "report", "says", "said", "with", "from", "into", "over", "that", "this"
]);
let lastAutoArticleAt = 0;

function readExtendedArticles() {
  try {
    if (fs.existsSync(ARTICLES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ARTICLES_FILE, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

function writeExtendedArticles(articles) {
  try {
    fs.writeFileSync(ARTICLES_FILE, JSON.stringify(articles.slice(0, 50), null, 2));
  } catch {}
}

function decodeHtmlEntities(str = "") {
  return String(str)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#8217;|&#x2019;|&rsquo;|&#39;/gi, "'")
    .replace(/&#8216;|&#x2018;|&lsquo;/gi, "'")
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&#8211;|&ndash;/gi, "–")
    .replace(/&#8212;|&mdash;/gi, "—")
    .replace(/&#8230;|&hellip;/gi, "…")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

function extractArticleKeywords(title = "") {
  return title
    .replace(/[^a-zA-Z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter(w => w.length >= 4 && !STOP_WORDS.has(w.toLowerCase()))
    .slice(0, 5);
}

async function extractFullArticle(url) {
  if (!url || !/^https?:\/\//i.test(url)) return { paragraphs: [], fullText: "", ogImage: "" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8500);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; BeefWireBot/2.0; +https://beefwire.live)",
        "Accept": "text/html,application/xhtml+xml"
      }
    });
    if (!res.ok) return { paragraphs: [], fullText: "", ogImage: "" };
    const html = await res.text();

    const ogMatch =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const ogImage = ogMatch ? ogMatch[1] : "";

    // Narrow to <article> or <main> when available
    const articleBlock =
      (html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) || [])[1] ||
      (html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) || [])[1] ||
      html;

    const cleaned = articleBlock
      .replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|iframe)[^>]*>[\s\S]*?<\/\1>/gi, " ");

    const rawParas = [...cleaned.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map(m => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, " ")))
      .filter(p => {
        if (p.length < 55) return false;
        const low = p.toLowerCase();
        if (
          low.includes("subscribe") ||
          low.includes("newsletter") ||
          low.includes("cookie") ||
          low.includes("privacy policy") ||
          low.includes("all rights reserved") ||
          low.includes("advertisement") ||
          low.includes("sign up for") ||
          low.startsWith("read more:") ||
          low.startsWith("related:")
        ) return false;
        return true;
      });

    // Deduplicate paragraphs
    const seen = new Set();
    const paragraphs = [];
    for (const p of rawParas) {
      const key = p.slice(0, 60).toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        paragraphs.push(p);
      }
      if (paragraphs.length >= 16) break;
    }

    return {
      paragraphs,
      fullText: paragraphs.join("\n\n").slice(0, 6500),
      ogImage
    };
  } catch {
    return { paragraphs: [], fullText: "", ogImage: "" };
  } finally {
    clearTimeout(timeout);
  }
}

async function searchGoogleNewsRelated(title, excludeUrl = "") {
  try {
    const keywords = extractArticleKeywords(title);
    if (!keywords.length) return [];
    const q = `${keywords.slice(0, 4).join(" ")} hip hop OR rap OR drill`;
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
    const feed = await parser.parseURL(url);
    return (feed.items || [])
      .filter(it => it.link && it.link !== excludeUrl && it.title)
      .slice(0, 5)
      .map(it => {
        const parts = decodeHtmlEntities(it.title).split(" - ");
        const srcName = parts.length > 1 ? parts.pop().trim() : "Google News";
        const cleanTitle = parts.join(" - ").trim() || decodeHtmlEntities(it.title);
        return {
          title: cleanTitle,
          source: srcName,
          link: it.link,
          pubDate: it.isoDate || it.pubDate || new Date().toISOString(),
          snippet: decodeHtmlEntities((it.contentSnippet || it.content || "").replace(/<[^>]+>/g, " ")).slice(0, 260)
        };
      });
  } catch {
    return [];
  }
}

function findStoreDossierContext(title = "") {
  try {
    const store = readStore();
    const lowTitle = title.toLowerCase();
    const beefs = Array.isArray(store.beefs) ? store.beefs : [];
    const matched = beefs.filter(b => {
      const names = [b.title, b.artistA, b.artistB, b.region, ...(b.tags || [])].filter(Boolean);
      return names.some(n => n.length >= 4 && lowTitle.includes(String(n).toLowerCase()));
    }).slice(0, 2);
    if (!matched.length) return null;
    return matched.map(b => ({
      title: b.title,
      summary: b.summary || b.backstory || "",
      timeline: (b.timeline || []).slice(-3).map(t => `${t.date || ""}: ${t.event || t.detail || ""}`).filter(Boolean)
    }));
  } catch {
    return null;
  }
}

function countArticleWords(article) {
  const parts = [
    article.title || "",
    article.dek || "",
    article.pullQuote || "",
    ...(article.keyTakeaways || []),
    ...((article.sections || []).flatMap(s => [s.heading || "", s.body || ""]))
  ];
  return parts.join(" ").trim().split(/\s+/).filter(Boolean).length;
}

async function rewriteArticleWithAI({ seed, primaryExtract, relatedExtracts, googleRelated, storeContext }) {
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const openaiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (!geminiKey && !openaiKey) return null;

  const sourceBundle = [
    `PRIMARY HEADLINE: ${seed.title}`,
    `PRIMARY SOURCE: ${seed.source} (${seed.category})`,
    `PRIMARY FULL TEXT:\n${primaryExtract.fullText || seed.snippet || seed.title}`,
    relatedExtracts.length
      ? `ADDITIONAL FULL ARTICLES:\n${relatedExtracts.map((r, i) => `[Source ${i + 2}: ${r.source}] ${r.title}\n${r.text}`).join("\n\n")}`
      : "",
    googleRelated.length
      ? `GOOGLE NEWS CROSS-COVERAGE:\n${googleRelated.map(g => `- ${g.source}: "${g.title}" (${g.snippet})`).join("\n")}`
      : "",
    storeContext
      ? `BEEF WIRE ARCHIVE CONTEXT:\n${storeContext.map(c => `- ${c.title}: ${c.summary} | Milestones: ${c.timeline.join(" ; ")}`).join("\n")}`
      : ""
  ].filter(Boolean).join("\n\n");

  const prompt = `You are the Senior Managing Editor of BEEF WIRE, an independent hip-hop, rap beef, court docket, and drill journalism magazine.
Read the source research bundle below and write a COMPLETELY ORIGINAL, deeply reported longform magazine article (800 to 1,100 words) rewritten entirely in BEEF WIRE's authoritative editorial voice.
Rules:
- Never copy sentences verbatim from sources; synthesize, expand, and attribute facts naturally (e.g., "According to...", "Reports from...").
- Structure with 5 to 6 rich sections, each containing 2 substantial paragraphs separated by \\n\\n.
- Include sharp hip-hop/drill cultural context, legal or business angles where relevant, and what to watch next.
- Return ONLY valid JSON with this exact schema:
{
  "title": "Punchy original magazine headline",
  "dek": "2-sentence editorial subheadline summarizing the stakes",
  "pullQuote": "One standout 1-sentence editorial takeaway or highlight",
  "keyTakeaways": ["Takeaway 1", "Takeaway 2", "Takeaway 3", "Takeaway 4"],
  "sections": [
    { "heading": "Section Heading", "body": "Paragraph 1...\\n\\nParagraph 2..." }
  ]
}

RESEARCH BUNDLE:
${sourceBundle.slice(0, 12000)}`;

  try {
    let rawText = "";
    if (geminiKey) {
      const model = (process.env.GEMINI_MODEL || "gemini-2.0-flash").trim();
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.72, responseMimeType: "application/json" }
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      }
    } else if (openaiKey) {
      const model = (process.env.OPENAI_MODEL || "gpt-4o-mini").trim();
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${openaiKey}`
        },
        body: JSON.stringify({
          model,
          temperature: 0.72,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }]
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        rawText = data?.choices?.[0]?.message?.content || "";
      }
    }

    if (!rawText) return null;
    const cleanedJson = rawText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/i, "").trim();
    const parsed = JSON.parse(cleanedJson);
    if (!parsed || !Array.isArray(parsed.sections) || parsed.sections.length < 3) return null;
    return { ...parsed, rewrittenBy: geminiKey ? "Gemini Longform Bot" : "OpenAI Longform Bot" };
  } catch (err) {
    console.error("[ArticleBot AI Rewrite Error]", err.message);
    return null;
  }
}

function synthesizeLongformFallback({ seed, primaryExtract, relatedExtracts, googleRelated, storeContext }) {
  const paras = primaryExtract.paragraphs || [];
  const lead = paras[0] || seed.snippet || `${seed.source} has surfaced a major new headline across the ${seed.category.toLowerCase()} landscape.`;
  const detailGroupA = paras.slice(1, 4).join("\n\n");
  const detailGroupB = paras.slice(4, 8).join("\n\n");

  const crossOutlets = [...relatedExtracts, ...googleRelated].slice(0, 4);
  const crossSummary = crossOutlets.length
    ? crossOutlets.map(r => `${r.source} highlighted the story under "${r.title}"${r.snippet ? ` — noting that ${r.snippet}` : "."}`).join("\n\n")
    : `Across hip-hop forums, streaming dashboards, and podcast desks, commentators are already dissecting the implications of ${seed.source}'s report and tracking responses from peers across the scene.`;

  const archiveContext = storeContext && storeContext.length
    ? storeContext.map(c => `BEEF WIRE's archive on ${c.title} adds essential history here: ${c.summary}${c.timeline.length ? ` Recent recorded milestones include ${c.timeline.join(" • ")}.` : ""}`).join("\n\n")
    : `In the 2026 hip-hop and drill ecosystem, breaking headlines rarely exist in a vacuum. Between independent distribution shifts, livestream-driven rivalries, and heightened scrutiny from labels and courtrooms, a single story from ${seed.source} can quickly reshape conversations across Atlanta, Chicago, New York, Los Angeles, and London.\n\nObservers watching ${seed.category.toLowerCase()} point out that fans now expect real-time receipts—cross-referencing interviews, social uploads, and legal filings within minutes of a story breaking.`;

  const sections = [
    {
      heading: "The Breaking Development",
      body: `${lead}\n\nInitially surfaced by ${seed.source}, the development has quickly gained traction across hip-hop news wires, prompting fans and industry voices to revisit the bigger picture behind the headline.`
    },
    {
      heading: "Inside the Full Report",
      body: detailGroupA
        ? `${detailGroupA}\n\nTaken together, these details underscore why the story has moved far beyond routine social chatter and into the center of this week's rap news cycle.`
        : `According to early reporting tied to ${seed.source}, key details continue to emerge around the timeline, players involved, and immediate fallout. Industry insiders note that how both artists and management respond over the next 48 hours will determine whether the moment cools off or turns into a defining chapter of the year.`
    },
    {
      heading: "Cross-Wire & Google News Coverage",
      body: detailGroupB ? `${detailGroupB}\n\n${crossSummary}` : crossSummary
    },
    {
      heading: "Background & Scene Context",
      body: archiveContext
    },
    {
      heading: "What to Watch Next",
      body: `As follow-up interviews, studio responses, and additional reporting hit the wire, BEEF WIRE's automated 30-minute news desk is monitoring ${seed.source} and Google News for verified updates.\n\nBookmark this dossier or explore the linked primary sources below to trace every angle of the story as it develops across the hip-hop and drill landscape.`
    }
  ];

  const keyTakeaways = [
    `Primary report surfaced via ${seed.source} under ${seed.category}.`,
    crossOutlets.length ? `Cross-referenced against ${crossOutlets.length} additional outlets via Google News & hip-hop feeds.` : `Tracked across hip-hop and drill monitoring channels for follow-up statements.`,
    storeContext && storeContext.length ? `Connected to BEEF WIRE archive dossier: ${storeContext[0].title}.` : `Analyzed for broader cultural, streaming, and regional rap impact.`,
    `Auto-monitored every 30 minutes for breaking updates and new receipts.`
  ];

  return {
    title: seed.title,
    dek: seed.snippet || lead.slice(0, 220),
    pullQuote: (paras[1] || lead).slice(0, 175),
    keyTakeaways,
    sections,
    rewrittenBy: "Multi-Source Longform Engine"
  };
}

async function fetchIndependentArticleFeeds() {
  const settled = await Promise.allSettled(
    ARTICLE_WALL_FEEDS.map(async (src) => {
      const feed = await parser.parseURL(src.url);
      return (feed.items || []).slice(0, 8).map(item => {
        const rawSnippet = decodeHtmlEntities((item.contentSnippet || item.content || item.summary || "").replace(/<[^>]+>/g, " "));
        const imgMatch = (item.content || item["content:encoded"] || "").match(/<img[^>]+src=["']([^"']+)["']/i);
        const image = (item.enclosure && item.enclosure.url) || (imgMatch && imgMatch[1]) || "/images/beefwire_cover.jpg";
        return {
          title: decodeHtmlEntities(item.title || ""),
          link: item.link || "",
          source: src.name,
          category: src.category,
          pubDate: item.isoDate || item.pubDate || new Date().toISOString(),
          snippet: rawSnippet.slice(0, 360),
          image
        };
      }).filter(it => it.title);
    })
  );
  return settled.filter(r => r.status === "fulfilled").flatMap(r => r.value);
}

async function generateIndependentArticle(force = false, opts = {}) {
  const now = Date.now();
  const articles = readExtendedArticles();
  const hasCustomOpts = Boolean((opts.topic || "").trim() || (opts.sourceUrl || "").trim());
  if (!force && !hasCustomOpts && now - lastAutoArticleAt < 30 * 60 * 1000 && articles.length > 0) {
    return { articles, created: null };
  }
  lastAutoArticleAt = now;

  try {
    const items = await fetchIndependentArticleFeeds();
    const existingTitles = new Set(articles.map(a => (a.title || "").toLowerCase()));
    let seed = null;

    if ((opts.sourceUrl || "").trim()) {
      const customUrl = opts.sourceUrl.trim();
      let host = "External Source";
      try { host = new URL(customUrl).hostname.replace(/^www\./, ""); } catch {}
      seed = {
        title: (opts.topic || "").trim() || `Extended Report via ${host}`,
        link: customUrl,
        source: host,
        category: (opts.category || "HIP-HOP NEWS").toUpperCase(),
        pubDate: new Date().toISOString(),
        snippet: "",
        image: "/images/beefwire_cover.jpg"
      };
    } else if ((opts.topic || "").trim()) {
      const q = opts.topic.trim();
      const matched = items.find(it => it.title.toLowerCase().includes(q.toLowerCase()));
      if (matched) {
        seed = { ...matched, category: opts.category ? opts.category.toUpperCase() : matched.category };
      } else {
        const gRes = await searchGoogleNewsRelated(q, "");
        const topG = gRes[0];
        seed = {
          title: topG ? topG.title : `${q}: Extended Hip-Hop & Culture Breakdown`,
          link: topG ? topG.link : "",
          source: topG ? topG.source : "Google News Research",
          category: (opts.category || "HIP-HOP NEWS").toUpperCase(),
          pubDate: topG ? topG.pubDate : new Date().toISOString(),
          snippet: topG ? topG.snippet : `Deep-dive BEEF WIRE report examining the latest developments surrounding ${q}.`,
          image: "/images/beefwire_cover.jpg"
        };
      }
    } else {
      const candidates = items.filter(it => it.title && !existingTitles.has(it.title.toLowerCase()));
      if (!candidates.length) return { articles, created: null };
      const pool = candidates.slice(0, 24);
      seed = pool[Math.floor(Math.random() * pool.length)];
      if (opts.category) seed = { ...seed, category: opts.category.toUpperCase() };
    }

    if (opts.tone) seed.tone = opts.tone;
    if (opts.length) seed.length = opts.length;

    // Step 1 & 2: Read full source page + run Google News research + check BEEF WIRE archive in parallel
    const keywords = extractArticleKeywords((opts.topic || "") + " " + seed.title);
    const feedRelated = items
      .filter(it => it.link !== seed.link && keywords.some(w => it.title.toLowerCase().includes(w.toLowerCase())))
      .slice(0, 2);

    const [primaryExtract, googleRelated] = await Promise.all([
      extractFullArticle(seed.link),
      searchGoogleNewsRelated((opts.topic || "").trim() || seed.title, seed.link)
    ]);

    const relatedToRead = [...feedRelated, ...googleRelated].slice(0, 2);
    const relatedExtracts = (await Promise.all(
      relatedToRead.map(async (r) => {
        const ex = await extractFullArticle(r.link);
        return ex.fullText ? { source: r.source, title: r.title, link: r.link, text: ex.fullText.slice(0, 2400), snippet: r.snippet } : null;
      })
    )).filter(Boolean);

    const storeContext = findStoreDossierContext((opts.topic || "") + " " + seed.title);

    // Step 3: Rewrite & extend via AI (Gemini/OpenAI) if key present, else rich multi-source longform engine
    const composed =
      (await rewriteArticleWithAI({ seed, primaryExtract, relatedExtracts, googleRelated, storeContext })) ||
      synthesizeLongformFallback({ seed, primaryExtract, relatedExtracts, googleRelated, storeContext });

    const allSourcesMap = new Map();
    if (seed.link) allSourcesMap.set(seed.link, { label: `${seed.source} Original ↗`, url: seed.link });
    for (const r of [...feedRelated, ...googleRelated]) {
      if (r.link && !allSourcesMap.has(r.link)) {
        allSourcesMap.set(r.link, { label: `${r.source}: ${r.title.slice(0, 42)}`, url: r.link });
      }
    }

    const slug = `art-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const draft = {
      id: slug,
      featured: opts.pinFeatured !== false,
      category: seed.category,
      tag: ((opts.topic || "").trim() || seed.source).toUpperCase().slice(0, 22),
      source: seed.source,
      byline: `${composed.rewrittenBy || "Beef Wire Desk"}${opts.tone ? ` • ${opts.tone}` : ""}`,
      publishedAt: seed.pubDate,
      image: (seed.image && seed.image !== "/images/beefwire_cover.jpg") ? seed.image : (primaryExtract.ogImage || "/images/beefwire_cover.jpg"),
      title: composed.title || seed.title,
      dek: composed.dek || seed.snippet,
      pullQuote: composed.pullQuote || "",
      keyTakeaways: composed.keyTakeaways || [],
      sections: composed.sections || [],
      relatedSources: [...allSourcesMap.values()].slice(0, 6)
    };
    const wordCount = countArticleWords(draft);
    draft.wordCount = wordCount;
    draft.readTime = `${Math.max(4, Math.ceil(wordCount / 200))} min read`;

    const updated = [draft, ...articles].slice(0, 50);
    writeExtendedArticles(updated);
    return { articles: updated, created: draft };
  } catch (err) {
    console.error("[ArticleBot Error]", err.message);
    return { articles, created: null };
  }
}

app.get("/api/articles", async (req, res) => {
  try {
    const wantsGen = req.query.generate === "1";
    if (wantsGen && !isOwnerAdmin(getAuthUser(req))) {
      return res.status(403).json({ error: "Admin permission required to generate articles" });
    }
    const result = await generateIndependentArticle(wantsGen);
    res.json({
      articles: result.articles,
      created: result.created,
      aiProvider: (process.env.GEMINI_API_KEY || "").trim()
        ? "gemini"
        : (process.env.OPENAI_API_KEY || "").trim()
          ? "openai"
          : "multi-source-synthesizer",
      updatedAt: Date.now()
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to load extended articles", details: err.message });
  }
});

// ==================== 30-MINUTE AUTOMATED NEWS SOURCE CHECKER ====================
const CHECKER_INTERVAL_MS = 30 * 60 * 1000;
let newsCheckerStatus = {
  intervalMinutes: 30,
  running: false,
  runsCount: 0,
  lastRunAt: null,
  nextRunAt: new Date(Date.now() + CHECKER_INTERVAL_MS).toISOString(),
  aiProvider: (process.env.GEMINI_API_KEY || "").trim()
    ? "gemini"
    : (process.env.OPENAI_API_KEY || "").trim()
      ? "openai"
      : "multi-source-synthesizer",
  liveFeedCount: 0,
  videoCount: 0,
  articleCount: readExtendedArticles().length,
  lastArticleCreated: null,
  lastError: null
};

async function runNewsSourceChecker() {
  if (newsCheckerStatus.running) return newsCheckerStatus;
  newsCheckerStatus.running = true;
  newsCheckerStatus.lastError = null;
  try {
    const [liveRes, videoRes, articleRes] = await Promise.allSettled([
      typeof fetchLiveFeeds === "function" ? fetchLiveFeeds(true) : Promise.resolve(null),
      fetchPodcastVideos(true),
      generateIndependentArticle(true)
    ]);

    if (liveRes.status === "fulfilled" && liveRes.value && Array.isArray(liveRes.value.items)) {
      newsCheckerStatus.liveFeedCount = liveRes.value.items.length;
    }
    if (videoRes.status === "fulfilled" && videoRes.value && Array.isArray(videoRes.value.videos)) {
      newsCheckerStatus.videoCount = videoRes.value.videos.length;
    }
    if (articleRes.status === "fulfilled" && articleRes.value) {
      newsCheckerStatus.articleCount = (articleRes.value.articles || []).length;
      if (articleRes.value.created) {
        newsCheckerStatus.lastArticleCreated = {
          id: articleRes.value.created.id,
          title: articleRes.value.created.title,
          source: articleRes.value.created.source,
          wordCount: articleRes.value.created.wordCount,
          byline: articleRes.value.created.byline,
          at: new Date().toISOString()
        };
        console.log(`[NewsChecker] Auto-posted longform article (${articleRes.value.created.wordCount} words): ${articleRes.value.created.title}`);
      }
    }
    newsCheckerStatus.runsCount += 1;
    newsCheckerStatus.lastRunAt = new Date().toISOString();
    newsCheckerStatus.nextRunAt = new Date(Date.now() + CHECKER_INTERVAL_MS).toISOString();
  } catch (err) {
    newsCheckerStatus.lastError = err.message;
  } finally {
    newsCheckerStatus.running = false;
  }
  return newsCheckerStatus;
}

app.get("/api/checker-status", (req, res) => {
  res.json(newsCheckerStatus);
});

setTimeout(() => runNewsSourceChecker().catch(() => {}), 10 * 1000);
setInterval(() => {
  runNewsSourceChecker().catch(() => {});
}, CHECKER_INTERVAL_MS);

// ==================== 24/7 MULTI-STATION LIVE RADIO ENGINE ====================
const RADIO_MUSIC_ROTATION = [
  { ytId: "T6eK-2OQtew", artist: "Kendrick Lamar", title: "Not Like Us", tag: "WEST COAST" },
  { ytId: "Z4N8lzKNfy4", artist: "Lil Durk ft. J. Cole", title: "All My Life", tag: "CHICAGO" },
  { ytId: "N9bKBAA22Go", artist: "Future, Metro Boomin & Kendrick", title: "Like That", tag: "ATLANTA" },
  { ytId: "5D3crqpClPY", artist: "50 Cent", title: "Many Men (Wish Death)", tag: "NEW YORK" },
  { ytId: "oorVWW9ywG0", artist: "Pop Smoke", title: "Dior", tag: "NY DRILL" },
  { ytId: "_VuJA-VQRcY", artist: "Central Cee", title: "Doja", tag: "UK DRILL" },
  { ytId: "B9synWjqBn8", artist: "Travis Scott ft. Playboi Carti", title: "FE!N", tag: "HOUSTON" },
  { ytId: "YWyHZNBz6FE", artist: "Chief Keef", title: "Love Sosa", tag: "CHICAGO DRILL" },
  { ytId: "ZkXG3ZrXlbc", artist: "Drake", title: "Family Matters", tag: "TORONTO" },
  { ytId: "H5v3kku4y6Q", artist: "GloRilla", title: "Yeah Glo!", tag: "MEMPHIS" },
  { ytId: "a1B2oO6D1ps", artist: "Boosie Badazz (Trill Family)", title: "Wipe Me Down", tag: "BATON ROUGE" },
  { ytId: "Q5kyjmrCeFo", artist: "Lil Baby & Gunna", title: "Drip Too Hard", tag: "ATLANTA" },
  { ytId: "lQpVjx0vRFY", artist: "Megan Thee Stallion", title: "HISS", tag: "HOUSTON" },
  { ytId: "rSD0Fa23JT0", artist: "21 Savage", title: "Bank Account", tag: "ATLANTA" },
  { ytId: "G3Zfk2H7bL4", artist: "Cardi B", title: "Bodak Yellow", tag: "BRONX" },
  { ytId: "rBRTamq0v-Q", artist: "NBA YoungBoy", title: "Outside Today", tag: "BATON ROUGE" },
  { ytId: "HH3ethA07cQ", artist: "Ice Spice", title: "Munch (Feelin' U)", tag: "BRONX DRILL" },
  { ytId: "kwD8NE30aEI", artist: "Young Thug ft. Gunna", title: "Hot", tag: "ATLANTA" }
];

const RADIO_STATIONS_BUILTIN = [
  {
    id: "all-cities-fm",
    name: "BEEF WIRE 24/7: Hip-Hop, Trap & Drill",
    icon: "⚡",
    vibe: "DRILL • TRAP • BEEF • CLASSICS • STREET • MELODIC • CLUB • RAGE",
    builtin: true,
    tracks: [
      // --- RAP BEEF & DISS ANTHEMS ---
      { ytId: "T6eK-2OQtew", artist: "Kendrick Lamar", title: "Not Like Us", tag: "BEEF ANTHEM", origin: "📍 COMPTON, CA", genre: "RAP BEEF // WEST COAST", cats: ["BEEF", "CLUB"] },
      { ytId: "N9bKBAA22Go", artist: "Future, Metro Boomin & Kendrick Lamar", title: "Like That", tag: "TRAP // BEEF", origin: "📍 ATLANTA, GA", genre: "TRAP // RAP BEEF", cats: ["TRAP", "BEEF", "CLUB"] },
      { ytId: "ZkXG3ZrXlbc", artist: "Drake", title: "Family Matters", tag: "RAP BEEF", origin: "📍 TORONTO, ON", genre: "RAP BEEF // MELODIC", cats: ["BEEF", "MELODIC"] },
      { ytId: "5D3crqpClPY", artist: "50 Cent", title: "Many Men (Wish Death)", tag: "CLASSIC // BEEF", origin: "📍 QUEENS, NY", genre: "90s/2000s CLASSIC // STREET", cats: ["CLASSICS", "BEEF", "STREET"] },
      { ytId: "41qC3w3UUkU", artist: "2Pac", title: "Hit 'Em Up", tag: "90s CLASSIC // BEEF", origin: "📍 LOS ANGELES, CA", genre: "90s CLASSIC // RAP BEEF", cats: ["CLASSICS", "BEEF", "STREET"] },
      { ytId: "0ePQKD9iBfU", artist: "Nas", title: "Ether", tag: "NYC CLASSIC // BEEF", origin: "📍 QUEENS, NY", genre: "90s/2000s CLASSIC // RAP BEEF", cats: ["CLASSICS", "BEEF"] },
      { ytId: "e5QTpbxWk7k", artist: "Ice Cube", title: "No Vaseline", tag: "90s CLASSIC // BEEF", origin: "📍 LOS ANGELES, CA", genre: "90s CLASSIC // RAP BEEF", cats: ["CLASSICS", "BEEF", "STREET"] },
      { ytId: "lQpVjx0vRFY", artist: "Megan Thee Stallion", title: "HISS", tag: "RAP BEEF", origin: "📍 HOUSTON, TX", genre: "RAP BEEF // TRAP", cats: ["BEEF", "TRAP"] },

      // --- 90s & 2000s CLASSICS ---
      { ytId: "yoYZf-lBF_U", artist: "Mobb Deep", title: "Shook Ones, Pt. II", tag: "90s CLASSIC", origin: "📍 QUEENSBRIDGE, NY", genre: "90s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "glEiPXAYE-U", artist: "The Notorious B.I.G.", title: "Hypnotize", tag: "90s CLASSIC", origin: "📍 BROOKLYN, NY", genre: "90s CLASSIC // CLUB", cats: ["CLASSICS", "CLUB"] },
      { ytId: "PBwAxmrE194", artist: "Wu-Tang Clan", title: "C.R.E.A.M.", tag: "90s CLASSIC", origin: "📍 STATEN ISLAND, NY", genre: "90s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "hI8A14Qcv68", artist: "Nas", title: "N.Y. State of Mind", tag: "90s CLASSIC", origin: "📍 QUEENS, NY", genre: "90s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "fGeHu6f_4qc", artist: "Dr. Dre", title: "Let Me Ride", tag: "90s CLASSIC", origin: "📍 COMPTON, CA", genre: "90s CLASSIC // WEST COAST", cats: ["CLASSICS"] },
      { ytId: "i4B5VcoaS9s", artist: "Dr. Dre ft. Snoop Dogg", title: "Nuthin' But A \"G\" Thang", tag: "90s CLASSIC", origin: "📍 COMPTON, CA", genre: "90s CLASSIC // CLUB", cats: ["CLASSICS", "CLUB"] },
      { ytId: "tW2VSP51R-M", artist: "2Pac", title: "Picture Me Rollin'", tag: "90s CLASSIC", origin: "📍 LOS ANGELES, CA", genre: "90s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "a1B2oO6D1ps", artist: "Boosie Badazz", title: "Wipe Me Down", tag: "2000s CLASSIC", origin: "📍 BATON ROUGE, LA", genre: "2000s CLASSIC // CLUB", cats: ["CLASSICS", "TRAP", "CLUB"] },

      // --- TRAP & HEAVY 808s ---
      { ytId: "B9synWjqBn8", artist: "Travis Scott ft. Playboi Carti", title: "FE!N", tag: "TRAP // RAGE", origin: "📍 HOUSTON, TX", genre: "RAGE // TRAP", cats: ["TRAP", "RAGE", "CLUB"] },
      { ytId: "DmWWqogr_r8", artist: "21 Savage", title: "a lot", tag: "TRAP // STREET", origin: "📍 ATLANTA, GA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "rSD0Fa23JT0", artist: "21 Savage", title: "Bank Account", tag: "TRAP", origin: "📍 ATLANTA, GA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "MHryuYVyHaQ", artist: "Lil Baby", title: "Freestyle", tag: "TRAP // STREET", origin: "📍 ATLANTA, GA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Q5kyjmrCeFo", artist: "Lil Baby & Gunna", title: "Drip Too Hard", tag: "TRAP // MELODIC", origin: "📍 ATLANTA, GA", genre: "TRAP // MELODIC", cats: ["TRAP", "MELODIC", "CLUB"] },
      { ytId: "kwD8NE30aEI", artist: "Young Thug ft. Gunna", title: "Hot", tag: "TRAP // CLUB", origin: "📍 ATLANTA, GA", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "xvZqHgFz51I", artist: "Future", title: "Mask Off", tag: "TRAP", origin: "📍 ATLANTA, GA", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "H5v3kku4y6Q", artist: "GloRilla", title: "Yeah Glo!", tag: "TRAP // CLUB", origin: "📍 MEMPHIS, TN", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "rBRTamq0v-Q", artist: "NBA YoungBoy", title: "Outside Today", tag: "TRAP // STREET", origin: "📍 BATON ROUGE, LA", genre: "TRAP // STREET", cats: ["TRAP", "STREET", "MELODIC"] },
      { ytId: "G3Zfk2H7bL4", artist: "Cardi B", title: "Bodak Yellow", tag: "CLUB // TRAP", origin: "📍 BRONX, NY", genre: "CLUB // TRAP", cats: ["CLUB", "TRAP"] },

      // --- CHICAGO DRILL ---
      { ytId: "YWyHZNBz6FE", artist: "Chief Keef", title: "Love Sosa", tag: "CHICAGO DRILL", origin: "📍 CHICAGO, IL", genre: "DRILL // STREET", cats: ["DRILL", "STREET", "CLASSICS"] },
      { ytId: "2WcRXJ4piHg", artist: "Chief Keef ft. Lil Reese", title: "I Don't Like", tag: "CHICAGO DRILL", origin: "📍 CHICAGO, IL", genre: "DRILL // STREET", cats: ["DRILL", "STREET", "CLASSICS"] },
      { ytId: "Z4N8lzKNfy4", artist: "Lil Durk ft. J. Cole", title: "All My Life", tag: "MELODIC // DRILL", origin: "📍 CHICAGO, IL", genre: "MELODIC RAP", cats: ["MELODIC", "DRILL"] },
      { ytId: "_q6go0G49A0", artist: "Lil Durk", title: "AHHH HA", tag: "CHICAGO DRILL", origin: "📍 CHICAGO, IL", genre: "DRILL // BEEF", cats: ["DRILL", "BEEF", "STREET"] },
      { ytId: "lO7T9KLI7qA", artist: "King Von ft. Lil Durk", title: "Crazy Story (Remix)", tag: "CHICAGO DRILL", origin: "📍 CHICAGO, IL", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "gGTUz4OndiM", artist: "Polo G ft. Lil Tjay", title: "Pop Out", tag: "MELODIC // DRILL", origin: "📍 CHICAGO, IL", genre: "MELODIC // DRILL", cats: ["MELODIC", "DRILL"] },

      // --- NY & BRONX DRILL (EXISTING + YOUTUBE PLAYLIST) ---
      { ytId: "oorVWW9ywG0", artist: "Pop Smoke", title: "Dior", tag: "NY DRILL", origin: "📍 BROOKLYN, NY", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB", "STREET"] },
      { ytId: "usu0XY4QNB0", artist: "Pop Smoke", title: "Welcome To The Party", tag: "NY DRILL", origin: "📍 BROOKLYN, NY", genre: "DRILL // STREET", cats: ["DRILL", "STREET", "CLUB"] },
      { ytId: "HH3ethA07cQ", artist: "Ice Spice", title: "Munch (Feelin' U)", tag: "BRONX DRILL", origin: "📍 BRONX, NY", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "AQ-3aRhvFwU", artist: "Fivio Foreign", title: "Big Drip", tag: "NY DRILL", origin: "📍 BROOKLYN, NY", genre: "DRILL // STREET", cats: ["DRILL", "STREET", "CLUB"] },
      { ytId: "pu3qG5-8l4M", artist: "Fivio Foreign", title: "For Nothin", tag: "NY DRILL", origin: "📍 BROOKLYN, NY", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "ToRiflECtU8", artist: "Lil Tjay ft. Fivio Foreign & Pop Smoke", title: "Zoo York", tag: "NY DRILL", origin: "📍 BRONX, NY", genre: "DRILL // MELODIC", cats: ["DRILL", "MELODIC", "STREET"] },
      { ytId: "mwznbHHjnXk", artist: "Lil Tjay ft. Fivio Foreign & Kay Flock", title: "Not In The Mood", tag: "NY DRILL", origin: "📍 BRONX, NY", genre: "DRILL // STREET", cats: ["DRILL", "STREET", "MELODIC"] },
      { ytId: "KSd4nGoNftg", artist: "Nicki Minaj ft. Fivio Foreign", title: "We Go Up", tag: "NY DRILL // CLUB", origin: "📍 QUEENS, NY", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "Vn5uuR9Q0hE", artist: "Dthang x Bando x Tdot", title: "Talk Facts", tag: "BRONX DRILL", origin: "📍 BRONX, NY", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "zXV4GX6Whyw", artist: "Lil Mabu", title: "MATHEMATICAL DISRESPECT", tag: "NY DRILL // RAGE", origin: "📍 NEW YORK, NY", genre: "DRILL // RAGE", cats: ["DRILL", "RAGE"] },

      // --- UK DRILL & LONDON SCENE (YOUTUBE PLAYLIST) ---
      { ytId: "pDddlvCfTiw", artist: "Central Cee ft. Lil Baby", title: "BAND4BAND", tag: "UK DRILL // TRAP", origin: "📍 LONDON, UK", genre: "DRILL // TRAP", cats: ["DRILL", "TRAP", "CLUB"] },
      { ytId: "JmeUtPih4U8", artist: "Central Cee", title: "BOOGA", tag: "UK DRILL", origin: "📍 LONDON, UK", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "Ag2fJaNbw3Q", artist: "Central Cee", title: "LIMITLESS", tag: "UK DRILL // MELODIC", origin: "📍 LONDON, UK", genre: "MELODIC // DRILL", cats: ["DRILL", "MELODIC"] },
      { ytId: "pSY3i5XHHXo", artist: "Central Cee x Dave", title: "Sprinter", tag: "UK DRILL // CLUB", origin: "📍 LONDON, UK", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB", "MELODIC"] },
      { ytId: "BqucGvLxrEk", artist: "Central Cee", title: "Let Go", tag: "MELODIC RAP", origin: "📍 LONDON, UK", genre: "MELODIC // UK RAP", cats: ["MELODIC", "DRILL"] },
      { ytId: "_VuJA-VQRcY", artist: "Central Cee", title: "Doja", tag: "UK DRILL // CLUB", origin: "📍 LONDON, UK", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "oP7KHC129RQ", artist: "Central Cee", title: "Obsessed With You", tag: "MELODIC // DRILL", origin: "📍 LONDON, UK", genre: "MELODIC // DRILL", cats: ["MELODIC", "DRILL", "CLUB"] },
      { ytId: "ZlnLvLDP4Zg", artist: "Central Cee ft. Rondodasosa, Baby Gang, Morad & More", title: "Eurovision", tag: "EURO DRILL // RAGE", origin: "📍 LONDON / EUROPE", genre: "DRILL // RAGE", cats: ["DRILL", "RAGE", "STREET"] },
      { ytId: "YrzBrVCMxaU", artist: "Tion Wayne x Russ Millions", title: "We Won", tag: "UK DRILL", origin: "📍 LONDON, UK", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "BS3HgiHPYcs", artist: "Tion Wayne x Russ Millions ft. ArrDee, Fivio Foreign & More", title: "Body 2 (Remix)", tag: "UK DRILL // CLUB", origin: "📍 LONDON, UK", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "5LGdhPpXcAk", artist: "Tion Wayne x Russ Millions ft. Capo Plaza & Rondodasosa", title: "Body (Remix)", tag: "UK // ITALIAN DRILL", origin: "📍 LONDON / MILAN", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "ibVqF9NuGDU", artist: "Tion Wayne", title: "Healing", tag: "MELODIC // UK RAP", origin: "📍 LONDON, UK", genre: "MELODIC // DRILL", cats: ["MELODIC", "DRILL"] },
      { ytId: "1nONX7VqIko", artist: "Tion Wayne ft. La Roux", title: "IFTK", tag: "UK DRILL // CLUB", origin: "📍 LONDON, UK", genre: "CLUB // DRILL", cats: ["CLUB", "DRILL", "MELODIC"] },
      { ytId: "xBJHMzFcAsI", artist: "Russ Millions x Uzi", title: "International", tag: "UK DRILL", origin: "📍 LONDON, UK", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "jASk2zcbl2o", artist: "Russ Millions x NLE Choppa", title: "Badman", tag: "UK DRILL // TRAP", origin: "📍 LONDON / MEMPHIS", genre: "DRILL // TRAP", cats: ["DRILL", "TRAP", "STREET"] },
      { ytId: "a5QaJX1FtpA", artist: "Russ Millions", title: "One Man", tag: "UK DRILL", origin: "📍 LONDON, UK", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "RU8RwWckYnI", artist: "Russ Millions", title: "BABA (Toma Tussi)", tag: "UK DRILL // CLUB", origin: "📍 LONDON, UK", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "OH11BCYwD_A", artist: "Russ Millions x YV x Buni", title: "6AM In Dubai", tag: "UK DRILL", origin: "📍 LONDON, UK", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "EDlMdJDowuc", artist: "ArrDee ft. Kyla", title: "Hello Mate", tag: "UK RAP // CLUB", origin: "📍 BRIGHTON, UK", genre: "CLUB // MELODIC", cats: ["CLUB", "MELODIC", "DRILL"] },
      { ytId: "5O8nXZKTrdI", artist: "ArrDee", title: "Come & Go", tag: "MELODIC // UK RAP", origin: "📍 BRIGHTON, UK", genre: "MELODIC // DRILL", cats: ["MELODIC", "DRILL"] },
      { ytId: "_83AOaZ3Iyg", artist: "Benzz", title: "Je M'appelle", tag: "UK DRILL // RAGE", origin: "📍 LONDON, UK", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB", "RAGE"] },
      { ytId: "oFqVvjq6BGM", artist: "Dave ft. Stormzy", title: "Clash", tag: "UK RAP // STREET", origin: "📍 LONDON, UK", genre: "STREET // UK RAP", cats: ["STREET", "DRILL"] },
      { ytId: "-t6KX7-m8iI", artist: "JBEE", title: "Next Up? [S4.E2]", tag: "UK DRILL // MELODIC", origin: "📍 LONDON, UK", genre: "MELODIC // DRILL", cats: ["MELODIC", "DRILL"] },
      { ytId: "Oludqq_LDtQ", artist: "JBEE", title: "4AM", tag: "MELODIC // UK DRILL", origin: "📍 LONDON, UK", genre: "MELODIC // DRILL", cats: ["MELODIC", "DRILL"] },
      { ytId: "E6V0IXyeqG4", artist: "#TPL BM (OTP)", title: "London View", tag: "UK DRILL", origin: "📍 LONDON, UK", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },

      // --- FRENCH & ITALIAN EURO DRILL (YOUTUBE PLAYLIST) ---
      { ytId: "lbeUyW6axeA", artist: "GAZO x Freeze Corleone 667", title: "DRILL FR 4", tag: "FRENCH DRILL", origin: "📍 PARIS, FRANCE", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "yWLQdXBIK_0", artist: "GAZO", title: "A$AP", tag: "FRENCH DRILL", origin: "📍 PARIS, FRANCE", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "kTKsXM8CYOY", artist: "Rondodasosa, Neima Ezza, Sacky & More", title: "SEVEN 7oo", tag: "ITALIAN DRILL", origin: "📍 MILAN, ITALY", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "V2mnB2gYEMs", artist: "Rondodasosa", title: "Face To Face (Exposing Me RMX)", tag: "ITALIAN DRILL", origin: "📍 MILAN, ITALY", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "kOv7jMLlhYo", artist: "Rondodasosa", title: "STURDY", tag: "ITALIAN DRILL", origin: "📍 MILAN, ITALY", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "0DbLp9tYvBA", artist: "Baby Gang ft. Sacky & Gazo", title: "Shoot", tag: "EURO DRILL", origin: "📍 MILAN / PARIS", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },

      // --- RAGE, EXPERIMENTAL & DRILL CROSSOVER REMIXES (YOUTUBE PLAYLIST) ---
      { ytId: "s_TUESTU7_4", artist: "Lil Uzi Vert", title: "What You Saying", tag: "RAGE // EXPERIMENTAL", origin: "📍 PHILADELPHIA, PA", genre: "RAGE // EXPERIMENTAL", cats: ["RAGE", "TRAP"] },
      { ytId: "z7DbZS6l6Vk", artist: "Ed Sheeran ft. Tion Wayne & Central Cee", title: "Bad Habits (Fumez The Engineer Remix)", tag: "DRILL REMIX // CLUB", origin: "📍 LONDON, UK", genre: "MELODIC // DRILL REMIX", cats: ["MELODIC", "CLUB", "DRILL"] },
      { ytId: "96GAc2600xg", artist: "Sam Smith", title: "Fire On Fire (Drill Remix)", tag: "DRILL REMIX", origin: "📍 GLOBAL // REMIX", genre: "MELODIC // DRILL REMIX", cats: ["MELODIC", "DRILL", "RAGE"] },
      { ytId: "gQK2su_Z4Hk", artist: "Maroon 5", title: "Payphone (Drill Remix)", tag: "DRILL REMIX", origin: "📍 GLOBAL // REMIX", genre: "CLUB // DRILL REMIX", cats: ["CLUB", "DRILL", "RAGE"] },

      // --- MELODIC & CLUB CROSSOVER ---
      { ytId: "az6m9IE8h4o", artist: "Drake", title: "In My Feelings", tag: "CLUB // MELODIC", origin: "📍 TORONTO, ON", genre: "CLUB // MELODIC", cats: ["CLUB", "MELODIC"] },
      { ytId: "48ydDUQ16RE", artist: "French Montana ft. Swae Lee", title: "Unforgettable", tag: "CLUB // MELODIC", origin: "📍 BRONX, NY", genre: "CLUB // MELODIC", cats: ["CLUB", "MELODIC"] },
      { ytId: "gRPNA5lF7Hg", artist: "Bryson Tiller", title: "Don't", tag: "MELODIC // R&B", origin: "📍 LOUISVILLE, KY", genre: "MELODIC RAP // R&B", cats: ["MELODIC"] },

      // --- PLAYLIST 2: MODERN HIP-HOP, TRAP, RAGE, STREET & MELODIC ---
      { ytId: "zT104EktdOc", artist: "IDK & Eminem", title: "WELCOME (Prod. J Dilla)", tag: "LYRICAL // CLASSIC", origin: "📍 DETROIT / DMV", genre: "BOOM BAP // LYRICAL", cats: ["CLASSICS", "STREET"] },
      { ytId: "9ofUM-_3uQ4", artist: "Megan Thee Stallion", title: "Thin Ice (Tina Tuesday Freestyle)", tag: "TRAP // CLUB", origin: "📍 HOUSTON, TX", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "yaCGMkxZv0k", artist: "Megan Thee Stallion", title: "Whenever", tag: "CLUB // TRAP", origin: "📍 HOUSTON, TX", genre: "CLUB // TRAP", cats: ["CLUB", "TRAP"] },
      { ytId: "g9Yo1sLnbjo", artist: "Rod Wave", title: "Dope Girl", tag: "MELODIC RAP", origin: "📍 ST. PETERSBURG, FL", genre: "MELODIC RAP // SOUL", cats: ["MELODIC"] },
      { ytId: "9d6cbYircbQ", artist: "Rod Wave", title: "Hustle", tag: "MELODIC RAP", origin: "📍 ST. PETERSBURG, FL", genre: "MELODIC RAP // STREET", cats: ["MELODIC", "STREET"] },
      { ytId: "yKr563bkO0E", artist: "Rod Wave", title: "Feed The Streets", tag: "MELODIC // STREET", origin: "📍 ST. PETERSBURG, FL", genre: "MELODIC RAP // STREET", cats: ["MELODIC", "STREET"] },
      { ytId: "NCkIbF6OhGs", artist: "Rod Wave", title: "Leavin", tag: "MELODIC RAP", origin: "📍 ST. PETERSBURG, FL", genre: "MELODIC RAP", cats: ["MELODIC"] },
      { ytId: "Otsixg2WpHo", artist: "Ice Spice & Lil Yachty", title: "Out My Face", tag: "DRILL // CLUB", origin: "📍 BRONX / ATLANTA", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "I-5e_J3LWS8", artist: "Cardi B", title: "AH HA", tag: "CLUB // BEEF", origin: "📍 BRONX, NY", genre: "CLUB // RAP BEEF", cats: ["CLUB", "BEEF"] },
      { ytId: "qDGrzEz62BA", artist: "Cardi B", title: "Pretty & Petty", tag: "BEEF // CLUB", origin: "📍 BRONX, NY", genre: "RAP BEEF // CLUB", cats: ["BEEF", "CLUB"] },
      { ytId: "lgo6_o4shWY", artist: "Cardi B ft. Latto", title: "ErrTime", tag: "CLUB // TRAP", origin: "📍 BRONX / ATLANTA", genre: "CLUB // TRAP", cats: ["CLUB", "TRAP"] },
      { ytId: "cg2MY3F2iAk", artist: "Cardi B", title: "Imaginary Playerz", tag: "CLUB // STREET", origin: "📍 BRONX, NY", genre: "CLUB // STREET", cats: ["CLUB", "STREET"] },
      { ytId: "KCQ5Vcp4uKo", artist: "Don Toliver ft. Rema", title: "Secondhand", tag: "MELODIC // CLUB", origin: "📍 HOUSTON, TX", genre: "MELODIC // AFRO-TRAP", cats: ["MELODIC", "CLUB"] },
      { ytId: "7GwLnsVUwHY", artist: "Don Toliver", title: "E85", tag: "MELODIC // TRAP", origin: "📍 HOUSTON, TX", genre: "MELODIC // TRAP", cats: ["MELODIC", "TRAP"] },
      { ytId: "iUFlb4YYYKo", artist: "Don Toliver", title: "ATM", tag: "TRAP // MELODIC", origin: "📍 HOUSTON, TX", genre: "TRAP // MELODIC", cats: ["TRAP", "MELODIC"] },
      { ytId: "KlhuSz0HbcE", artist: "Don Toliver", title: "Tiramisu", tag: "MELODIC // RAGE", origin: "📍 HOUSTON, TX", genre: "MELODIC // TRAP", cats: ["MELODIC", "TRAP"] },
      { ytId: "Y92toVGxfqs", artist: "Don Toliver", title: "Body", tag: "MELODIC // CLUB", origin: "📍 HOUSTON, TX", genre: "MELODIC // CLUB", cats: ["MELODIC", "CLUB"] },
      { ytId: "bkNaPl4kg7g", artist: "Kevin Gates", title: "Dangerous", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "wGGbkhWpzvU", artist: "Kevin Gates", title: "F*k Em", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "fEl_ug9VfvQ", artist: "BossMan Dlow", title: "Motion Party", tag: "TRAP // CLUB", origin: "📍 PORT SALERNO, FL", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "2wI4_-aMSk0", artist: "NBA YoungBoy", title: "Bruce Wayne", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "ykXiwgHyLeI", artist: "NBA YoungBoy", title: "Me and You", tag: "MELODIC // TRAP", origin: "📍 BATON ROUGE, LA", genre: "MELODIC // TRAP", cats: ["MELODIC", "TRAP"] },
      { ytId: "UYp9gqmkAMo", artist: "NBA YoungBoy", title: "I Forgive Them", tag: "MELODIC // STREET", origin: "📍 BATON ROUGE, LA", genre: "MELODIC // STREET", cats: ["MELODIC", "STREET"] },
      { ytId: "YBUCyBB8IJo", artist: "NBA YoungBoy", title: "Wine & Dine", tag: "TRAP // MELODIC", origin: "📍 BATON ROUGE, LA", genre: "TRAP // MELODIC", cats: ["TRAP", "MELODIC"] },
      { ytId: "vJJ7Yt-uqJE", artist: "NBA YoungBoy", title: "Finest", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "F7dJY0jkpyU", artist: "NBA YoungBoy", title: "Where I Been / Shot Callin", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "C6UCvpFHOoo", artist: "NBA YoungBoy", title: "DIESEL / OVER", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "z8ir6d2JZMI", artist: "NBA YoungBoy", title: "TOP TINGZ", tag: "TRAP // CLUB", origin: "📍 BATON ROUGE, LA", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "KEBbwRTf8mw", artist: "NBA YoungBoy", title: "Another Episode", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "UgyIOnU5W58", artist: "NBA YoungBoy", title: "Anti-Social", tag: "MELODIC // STREET", origin: "📍 BATON ROUGE, LA", genre: "MELODIC // STREET", cats: ["MELODIC", "STREET"] },
      { ytId: "XyDabx34rug", artist: "GloRilla & Pooh Shiesty", title: "MANE", tag: "MEMPHIS // TRAP", origin: "📍 MEMPHIS, TN", genre: "TRAP // STREET", cats: ["TRAP", "STREET", "CLUB"] },
      { ytId: "Msi7QP9BdPw", artist: "GloRilla", title: "Typa", tag: "TRAP // CLUB", origin: "📍 MEMPHIS, TN", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "o4OEg34SslQ", artist: "Pooh Shiesty", title: "Reap What You Sow", tag: "STREET // TRAP", origin: "📍 MEMPHIS, TN", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "MPuK06zUIhc", artist: "Pooh Shiesty", title: "FDO", tag: "STREET // TRAP", origin: "📍 MEMPHIS, TN", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "HBMy-y2wb4I", artist: "Ye ft. Travis Scott", title: "FATHER", tag: "RAGE // EXPERIMENTAL", origin: "📍 CHICAGO / HOUSTON", genre: "RAGE // EXPERIMENTAL", cats: ["RAGE", "TRAP"] },
      { ytId: "JJ9ta3gmNo0", artist: "Tee Grizzley ft. Hurricane Wisdom", title: "Hard Times", tag: "STREET // DETROIT", origin: "📍 DETROIT, MI", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "oty4OM9rM2w", artist: "Tee Grizzley", title: "Robbery 9", tag: "STREET // DETROIT", origin: "📍 DETROIT, MI", genre: "STREET // STORYTELLING", cats: ["STREET"] },
      { ytId: "kF4MVeWFiDs", artist: "Latto & GloRilla", title: "GOMF", tag: "CLUB // TRAP", origin: "📍 ATLANTA / MEMPHIS", genre: "CLUB // TRAP", cats: ["CLUB", "TRAP"] },
      { ytId: "h1SdotpjkTU", artist: "Latto & Ice Spice", title: "GYATT", tag: "CLUB // DRILL", origin: "📍 ATLANTA / BRONX", genre: "CLUB // DRILL", cats: ["CLUB", "DRILL"] },
      { ytId: "qB7kLilZWwg", artist: "Latto", title: "Somebody", tag: "CLUB // MELODIC", origin: "📍 ATLANTA, GA", genre: "CLUB // MELODIC", cats: ["CLUB", "MELODIC"] },
      { ytId: "DOcVSCICTLU", artist: "Chief Keef", title: "Harry Potter", tag: "CHICAGO DRILL", origin: "📍 CHICAGO, IL", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "495zc7_vGgA", artist: "G Herbo", title: "Went Legit", tag: "CHICAGO DRILL", origin: "📍 CHICAGO, IL", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "uMY9hm0Z_s4", artist: "Lil Baby & G Herbo", title: "All On Me", tag: "TRAP // STREET", origin: "📍 ATLANTA / CHICAGO", genre: "TRAP // STREET", cats: ["TRAP", "STREET", "DRILL"] },
      { ytId: "Pw5y13LU_M0", artist: "Lil Baby ft. Rod Wave & Rylo Rodriguez", title: "By Myself", tag: "MELODIC // TRAP", origin: "📍 ATLANTA, GA", genre: "MELODIC // TRAP", cats: ["MELODIC", "TRAP"] },
      { ytId: "ICpxWJ_f4Ds", artist: "YFN Lucci", title: "ON MY MIND", tag: "MELODIC // TRAP", origin: "📍 ATLANTA, GA", genre: "MELODIC // STREET", cats: ["MELODIC", "STREET", "TRAP"] },
      { ytId: "WsKAc-tTlrI", artist: "YFN Lucci", title: "JAN. 31st (My Truth)", tag: "STREET // MELODIC", origin: "📍 ATLANTA, GA", genre: "STREET // MELODIC", cats: ["STREET", "MELODIC"] },
      { ytId: "a1OuJ5QbYSc", artist: "Young Thug", title: "Miss My Dogs", tag: "TRAP // MELODIC", origin: "📍 ATLANTA, GA", genre: "TRAP // MELODIC", cats: ["TRAP", "MELODIC"] },
      { ytId: "W4aE8of2znM", artist: "Young Thug ft. Future", title: "Money On Money", tag: "TRAP // CLUB", origin: "📍 ATLANTA, GA", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "mANvg9R1xeI", artist: "Gunna ft. Burna Boy", title: "wgft", tag: "MELODIC // CLUB", origin: "📍 ATLANTA, GA", genre: "MELODIC // TRAP", cats: ["MELODIC", "TRAP", "CLUB"] },
      { ytId: "jBaL41mKS8U", artist: "Gunna ft. Wizkid", title: "forever be mine", tag: "MELODIC // AFRO", origin: "📍 ATLANTA, GA", genre: "MELODIC // CROSSOVER", cats: ["MELODIC", "CLUB"] },
      { ytId: "iUZyn_w6Y1Q", artist: "Metro Boomin ft. Quavo & More", title: "Take Me Thru Dere", tag: "TRAP // CLUB", origin: "📍 ATLANTA, GA", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "ljHdccyQbT4", artist: "Tyler, The Creator", title: "SUGAR ON MY TONGUE", tag: "EXPERIMENTAL", origin: "📍 LOS ANGELES, CA", genre: "EXPERIMENTAL // ALT", cats: ["RAGE", "MELODIC"] },
      { ytId: "pmlqEKklWqs", artist: "Tyler, The Creator", title: "STOP PLAYING WITH ME", tag: "EXPERIMENTAL // RAGE", origin: "📍 LOS ANGELES, CA", genre: "EXPERIMENTAL // RAGE", cats: ["RAGE"] },
      { ytId: "87gO7HMUHeo", artist: "AZ Chike ft. Tyler, The Creator", title: "Look Like My Mama", tag: "WEST COAST // CLUB", origin: "📍 LOS ANGELES, CA", genre: "CLUB // STREET", cats: ["CLUB", "STREET"] },
      { ytId: "0i4UlhUkn5w", artist: "YG ft. Shoreline Mafia", title: "HOLLYWOOD", tag: "WEST COAST // CLUB", origin: "📍 COMPTON / LA", genre: "CLUB // STREET", cats: ["CLUB", "STREET"] },
      { ytId: "QqzXvvdk3bQ", artist: "Yeat", title: "COMË N GO", tag: "RAGE // TRAP", origin: "📍 PORTLAND / LA", genre: "RAGE // EXPERIMENTAL", cats: ["RAGE", "TRAP"] },
      { ytId: "fYD7YsSRHOY", artist: "Playboi Carti & The Weeknd", title: "RATHER LIE", tag: "RAGE // MELODIC", origin: "📍 ATLANTA / TORONTO", genre: "RAGE // MELODIC", cats: ["RAGE", "MELODIC"] },
      { ytId: "VcRc2DHHhoM", artist: "Playboi Carti", title: "EVIL J0RDAN", tag: "RAGE // TRAP", origin: "📍 ATLANTA, GA", genre: "RAGE // TRAP", cats: ["RAGE", "TRAP"] },
      { ytId: "N5dOy9FGtDg", artist: "Playboi Carti", title: "FOMDJ", tag: "RAGE // EXPERIMENTAL", origin: "📍 ATLANTA, GA", genre: "RAGE // EXPERIMENTAL", cats: ["RAGE", "TRAP"] },
      { ytId: "Xtq_A2NnHKQ", artist: "Lil Tecca", title: "Dark Thoughts", tag: "MELODIC // RAGE", origin: "📍 QUEENS, NY", genre: "MELODIC // RAGE", cats: ["MELODIC", "RAGE"] },
      { ytId: "-MVC093fIwo", artist: "Key Glock", title: "She Ready", tag: "MEMPHIS // TRAP", origin: "📍 MEMPHIS, TN", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "OPK14FrnjO0", artist: "Jack Harlow ft. Doja Cat", title: "Just Us", tag: "CLUB // MELODIC", origin: "📍 LOUISVILLE / LA", genre: "CLUB // MELODIC", cats: ["CLUB", "MELODIC"] },
      { ytId: "NwyPy1bAdPk", artist: "Tyga", title: "Balcony", tag: "CLUB // WEST COAST", origin: "📍 COMPTON, CA", genre: "CLUB // PARTY", cats: ["CLUB"] },
      { ytId: "h1JreCVlW1Y", artist: "Kodak Black", title: "These Streets", tag: "STREET // TRAP", origin: "📍 POMPANO BEACH, FL", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "SOJpE1KMUbo", artist: "Dave ft. Tems", title: "Raindance", tag: "UK RAP // MELODIC", origin: "📍 LONDON, UK", genre: "MELODIC // UK RAP", cats: ["MELODIC"] },
      { ytId: "xxFjwI1qYmc", artist: "Belly Gang Kushington ft. 21 Savage", title: "WTF GOIN", tag: "TRAP // STREET", origin: "📍 ATLANTA, GA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "GCt1MqHqVaA", artist: "Yungeen Ace", title: "Flow State", tag: "STREET // MELODIC", origin: "📍 JACKSONVILLE, FL", genre: "STREET // MELODIC", cats: ["STREET", "MELODIC"] },
      { ytId: "tId8l7Ryw3M", artist: "Hustleman Quise", title: "Plug Talk", tag: "TRAP // STREET", origin: "📍 SOUTH // TRAP", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },

      // --- REDLIST RAP US 2027 PLAYLIST (15 NEW TRACKS) ---
      { ytId: "p8i5SiUrpjg", artist: "Quando Rondo", title: "HEAD GONE", tag: "STREET // MELODIC", origin: "📍 SAVANNAH, GA", genre: "STREET // MELODIC", cats: ["STREET", "MELODIC"] },
      { ytId: "zT104EktdOc", artist: "IDK & Eminem", title: "WELCOME (Prod. By J Dilla)", tag: "LYRICAL // CLASSICS", origin: "📍 DETROIT / DMV", genre: "CLASSICS // LYRICAL", cats: ["CLASSICS"] },
      { ytId: "3EeJub4m1-E", artist: "Lil Baby", title: "Mr. Do Something", tag: "TRAP // ATL", origin: "📍 ATLANTA, GA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "9ofUM-_3uQ4", artist: "Megan Thee Stallion", title: "Thin Ice (Tina Tuesday Freestyle)", tag: "CLUB // FREESTYLE", origin: "📍 HOUSTON, TX", genre: "CLUB // STREET", cats: ["CLUB", "STREET"] },
      { ytId: "g9Yo1sLnbjo", artist: "Rod Wave", title: "Dope Girl", tag: "MELODIC // PAIN", origin: "📍 ST. PETERSBURG, FL", genre: "MELODIC // STREET", cats: ["MELODIC"] },
      { ytId: "Otsixg2WpHo", artist: "Ice Spice & Lil Yachty", title: "Out My Face", tag: "DRILL // CLUB", origin: "📍 BRONX / ATLANTA", genre: "DRILL // CLUB", cats: ["DRILL", "CLUB"] },
      { ytId: "I-5e_J3LWS8", artist: "Cardi B", title: "AH HA", tag: "CLUB // ANTHEM", origin: "📍 BRONX, NY", genre: "CLUB // TRAP", cats: ["CLUB", "TRAP"] },
      { ytId: "KCQ5Vcp4uKo", artist: "Don Toliver ft. Rema", title: "Secondhand", tag: "MELODIC // RAGE", origin: "📍 HOUSTON, TX", genre: "MELODIC // RAGE", cats: ["MELODIC", "RAGE"] },
      { ytId: "PXxbEfhtDiM", artist: "Lil Baby", title: "Dead Fresh", tag: "TRAP // ATL", origin: "📍 ATLANTA, GA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "7GwLnsVUwHY", artist: "Don Toliver", title: "E85", tag: "RAGE // MELODIC", origin: "📍 HOUSTON, TX", genre: "RAGE // MELODIC", cats: ["RAGE", "MELODIC"] },
      { ytId: "mcg4z1gGbEw", artist: "T.I.", title: "LET 'EM KNOW", tag: "ATL TRAP // CLASSICS", origin: "📍 ATLANTA, GA", genre: "TRAP // CLASSICS", cats: ["TRAP", "CLASSICS"] },
      { ytId: "NSZ26l3DIKE", artist: "Yung Miami", title: "Spend Dat", tag: "CLUB // ANTHEM", origin: "📍 MIAMI, FL", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "9d6cbYircbQ", artist: "Rod Wave", title: "Hustle", tag: "MELODIC // STREET", origin: "📍 ST. PETERSBURG, FL", genre: "MELODIC // STREET", cats: ["MELODIC", "STREET"] },
      { ytId: "MtBO1eYN_JM", artist: "1504 Mutebaby", title: "Granny Spot", tag: "TRAP // STREET", origin: "📍 ATLANTA, GA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "pPy4qcgjdmY", artist: "Rylo Rodriguez", title: "Bruddas", tag: "MELODIC // TRAP", origin: "📍 MOBILE, AL", genre: "MELODIC // TRAP", cats: ["MELODIC", "TRAP"] },

      // --- REDLIST RAP US 2027 PLAYLIST (REMAINING 45 TRACKS) ---
      { ytId: "g1-46Nu3HxQ", artist: "A$AP Rocky", title: "HELICOPTER", tag: "CLASSICS", origin: "📍 RAP US // 2027", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "eDj1-VinIIE", artist: "J-VAD", title: "Timberlake", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "syc4SzrubKY", artist: "DaBaby", title: "POP DAT THANG", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "bZ0Lh9QD-9E", artist: "GBM Geno & Fox BD", title: "She Not Basic", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "LW_BSEjgBss", artist: "Juice WRLD, Marshmello", title: "We Don't Get Along", tag: "MELODIC", origin: "📍 RAP US // 2027", genre: "MELODIC", cats: ["MELODIC"] },
      { ytId: "HhoA5qPEP0E", artist: "Offset, Gunna", title: "Different Species", tag: "MELODIC // TRAP", origin: "📍 RAP US // 2027", genre: "MELODIC // TRAP", cats: ["MELODIC", "TRAP"] },
      { ytId: "NGDoZVTUaBc", artist: "BAD", title: "MISSY ROUGE", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "lLFoLJIXayk", artist: "NF", title: "FEAR", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "YLsGAMT33hQ", artist: "Shine BM", title: "Set Me Free (LYRICS VISUALIZER)", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "jgPj14GtKJc", artist: "Monaleo", title: "Putting Ya Dine", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "94SWyNppHSU", artist: "HoodTrophy Bino x Sprite", title: "I Love Thailand", tag: "STREET", origin: "📍 RAP US // 2027", genre: "STREET", cats: ["STREET"] },
      { ytId: "ziEFJzEVe3k", artist: "M Row", title: "Bananas", tag: "CLASSICS", origin: "📍 RAP US // 2027", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "YLbMa2NZTfQ", artist: "Offset, Key Glock", title: "Run It Up", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Kyng8yYwvwg", artist: "NF", title: "WASHED UP", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "f1poeZFKBRo", artist: "G Herbo", title: "Reason", tag: "DRILL // STREET", origin: "📍 RAP US // 2027", genre: "DRILL // STREET", cats: ["DRILL", "STREET"] },
      { ytId: "o58ZjdGeybI", artist: "Riviir", title: "Stay Down (Turn on You)", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Zc4r7GGXAvw", artist: "BIA", title: "WE ON GO", tag: "CLUB", origin: "📍 RAP US // 2027", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "ysoQAlTsSWo", artist: "Kiki Kramer", title: "coal hearts", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "WNbwfHe1kSc", artist: "Rob49", title: "I Need Us (feat. Loe Shimmy)", tag: "TRAP", origin: "📍 RAP US // 2027", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "EBr7YTNBzoM", artist: "Travis Scott", title: "KICK OUT", tag: "RAGE", origin: "📍 RAP US // 2027", genre: "RAGE", cats: ["RAGE"] },
      { ytId: "wgNfwGZHxVA", artist: "Big Yavo", title: "Webbie Flow", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "JrnCjKBmGPs", artist: "Enphamus", title: "No Biggie 2 ft Big Yavo", tag: "CLASSICS", origin: "📍 RAP US // 2027", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "NhJq0pioVvo", artist: "GANGSTA PARTY", title: "BENNY MAK x KXNG KUDO", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "U85bOgG7DWM", artist: "Tyler, The Creator", title: "Ring Ring Ring", tag: "CLASSICS", origin: "📍 RAP US // 2027", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "NTg7qDTrmTg", artist: "Moliney", title: "Let's Go (feat. Doe Boy)", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "IaB59YUTSe8", artist: "Akon, Sheesh", title: "Ghetto Livin", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "1Me0CGJXNqI", artist: "Dee Mula", title: "Blow My High", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "vlgQPJ_7k_U", artist: "Lil Baby", title: "So Sorry", tag: "TRAP", origin: "📍 RAP US // 2027", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "yo7_px4vXYQ", artist: "Bhad Bhabie", title: "Ms. Whitman", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "L9C9WiBBeRk", artist: "MIRA", title: "Love Again", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "eUsQzDa7qyU", artist: "J. Cole", title: "cLOUDs", tag: "CLASSICS", origin: "📍 RAP US // 2027", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "LkIS4DpRPHY", artist: "Travis Scott", title: "4X4", tag: "RAGE", origin: "📍 RAP US // 2027", genre: "RAGE", cats: ["RAGE"] },
      { ytId: "mkCaf6tuhGM", artist: "MIRA", title: "Ring, Ring | Official Video", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Q6978DnF8C4", artist: "Fat Papi and prodshushy", title: "FREAKED OUT", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "TTRCk8UROwU", artist: "Latto", title: "Okayyy ft. Doja Cat", tag: "CLUB", origin: "📍 RAP US // 2027", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "W3EDlWKUnw4", artist: "Fatt Smaxk", title: "Butta B", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "RKZ2BJNgass", artist: "Lil Baby Official", title: "Dead Fresh", tag: "TRAP", origin: "📍 RAP US // 2027", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "YNwmYliuUfE", artist: "Moneybagg Yo", title: "I See Why", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "3mOTUKIzkXE", artist: "EST Gee", title: "CALL SPITTA", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "f6ZDmAhaH_Q", artist: "Future", title: "Konnichiwa", tag: "TRAP", origin: "📍 RAP US // 2027", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "MKl7uciEUE4", artist: "Saucy Santana", title: "Quiet on the Creek", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "owxHUouEIBU", artist: "Future", title: "California Girls", tag: "TRAP", origin: "📍 RAP US // 2027", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "EIyPI83ffp4", artist: "YoungBoy Never Broke Again", title: "Bruce Wayne", tag: "MELODIC", origin: "📍 RAP US // 2027", genre: "MELODIC", cats: ["MELODIC"] },
      { ytId: "JNvtCrNZur4", artist: "MoneyBagg Yo", title: "I See Why", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "jAesFxJUqu8", artist: "Khons & Psylo", title: "\"Luni\"", tag: "TRAP // STREET", origin: "📍 RAP US // 2027", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },

      // --- FULL BACKFILL FROM 4 EARLIER PLAYLISTS (210 TRACKS) ---
      { ytId: "EnRPI8vfF1Q", artist: "Kent Jones", title: "Don't Mind", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "sRrImOO1bug", artist: "GoldLink", title: "Crew", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "2ZWKuZpeitE", artist: "willowsmith", title: "Wait a Minute!", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "NpHVj250icc", artist: "J’Calm", title: "Call My Name", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "WdlyIH2DX60", artist: "Dr. Dre", title: "Xxplosive", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "mEhYtnHQAUw", artist: "Doja Cat", title: "Say So", tag: "CLUB", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "mfha0a8IXKs", artist: "Hozier", title: "Too Sweet", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "ui7M7j7caHA", artist: "Doja Cat", title: "Kiss Me More", tag: "CLUB", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "pF8GWKjgpTw", artist: "Doja Cat", title: "Juicy", tag: "CLUB", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "Nzmd220vNJY", artist: "Doja Cat", title: "Like That", tag: "CLUB // BEEF", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB // BEEF", cats: ["CLUB", "BEEF"] },
      { ytId: "zdCLmz-zEYM", artist: "Cardi B", title: "Please Me", tag: "CLUB", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "Bd1Bxxqb-bM", artist: "Jeremih", title: "oui", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "87dmz7LYWtI", artist: "2Pac", title: "Troublesome '96", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "j0rT2vq9g80", artist: "Soul For Real -", title: "Candy Rain", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "5ygomG_5nXo", artist: "KirkoBangz", title: "Drank in My Cup", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "iVNbiYgyoSA", artist: "DJ Khaled", title: "I'm On One (Explicit Version)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "AuaXmo12hAc", artist: "Future", title: "Stick Talk", tag: "TRAP", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "0dePmIuNVRs", artist: "BigXthaPlug", title: "Whip It", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "9mahKFNuHqM", artist: "Travis Scott", title: "goosebumps", tag: "RAGE", origin: "📍 BEEF WIRE // ROTATION", genre: "RAGE", cats: ["RAGE"] },
      { ytId: "T_OWvLDIyno", artist: "Kendrick Lamar", title: "Swimming Pools (Drank)", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "gfIFUdFJdoM", artist: "ASAPROCKYUPTOWN", title: "Praise The Lord (Da Shine)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "k2pwvr8p4vM", artist: "Travis Scott", title: "BUTTERFLY EFFECT", tag: "RAGE", origin: "📍 BEEF WIRE // ROTATION", genre: "RAGE", cats: ["RAGE"] },
      { ytId: "xSrA1f8md5c", artist: "Jordan Adetunji", title: "KEHLANI", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "X7UqPXvWUzw", artist: "Desiigner LOD", title: "Panda", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "IBIxNypW6qM", artist: "Justin Bieber", title: "Yummy", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "CEGJeYt6Bwk", artist: "Harlem Fetty", title: "RGF Island", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "aBTAXo-6g9w", artist: "Internet Money -", title: "Lemonade (feat. NAV)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "yi4d7Ubz44o", artist: "Cardi B", title: "I Like It", tag: "CLUB", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "VjsYf4kduP0", artist: "Arizona Zervas", title: "ROXANNE (Remix)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "kWdy4f4VfMM", artist: "Celly Cel", title: "It's Goin' Down", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "3xTFHRqbAN0", artist: "Ol' Dirty Bastard -", title: "Got Your Money (feat. Kelis) (2005 Remaster)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "542Am04RsDs", artist: "The Notorious B.I.G.", title: "One More Chance / Stay with Me (Remix) [2007 Remaster]", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "H9NuWEeODew", artist: "The Notorious B.I.G.", title: "Hypnotize (2014 Remaster)", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "WRGzLl1DTqo", artist: "Bone Thugs-N-Harmony", title: "Tha Crossroads", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "AQLwmsVLoiA", artist: "SnoopDoggTV", title: "Gin and Juice", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "I7b1F0V2XP8", artist: "naughtybynature", title: "O.P.P", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "h3jOkCksXo4", artist: "SnoopDoggTV", title: "Ain’t No Fun (If The Homies Can’t Have None)", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "nBPDy1pmwko", artist: "2Pac", title: "Shorty Wanna Be A Thug", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "oBy43nGG3cw", artist: "Junior M.A.F.I.A. -", title: "Get Money (Gettin' Money Remix)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "0NfyevQ90-g", artist: "Ice Cube / Cubevision", title: "Check Yo Self (Remix)", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "eY5th4v7KjE", artist: "Release -", title: "Money (Remix)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "nQOMIyfOS20", artist: "Scarface BrotherMob", title: "F**k Faces", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "RMO3iKDe7fE", artist: "Release -", title: "G'd Up", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "ioYkj7SjhbY", artist: "The Notorious B.I.G.", title: "Mo Money Mo Problems (feat. Puff Daddy & Mase) [2014 Remaster]", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "TZANG4iI2pY", artist: "SnoopDoggTV", title: "Who Am I (What’s My Name) ?", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "zgQAiBIQM2g", artist: "The LOX", title: "Money, Power and Respect (feat. DMX and Lil' Kim) [Greatest Hits Version]", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "EE-Uqe15fis", artist: "Eazy E", title: "Real Muthaphuckkin' G's", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "VQAtYyKK9fw", artist: "Dr. Dre", title: "Keep Their Heads Ringin'", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "eXJNTAyZns4", artist: "Three 6 Mafia", title: "Dangerous Posse (Explicit Album Version)", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "AX3x0zLCuiU", artist: "Three 6 Mafia", title: "Body Parts 3", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "8dkLhyt-igA", artist: "Three 6 Mafia", title: "Ghetto Chick (Explicit Album Version)", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "H1xZZdW8Mo0", artist: "Three 6 Mafia", title: "Roll With It", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "DRQFthjsC5I", artist: "Three 6 Mafia", title: "Dis Bitch, Dat Hoe (feat. Ludacris & Crunchy Black)", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "_3kYMswc7ZY", artist: "B.G.", title: "Silent B.G", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "urKQTGMe2jk", artist: "OfficialBoosie", title: "Give Me That (feat. Bun B)", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "bsv6jZTMdtA", artist: "U.N.L.V. -", title: "Drag 'Em N Tha River", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "vthqj_8A7pQ", artist: "B.G.", title: "Thugged Out", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Zq8MKwvb2es", artist: "2Pac", title: "Breathin", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "Rj_Sj-VRmRA", artist: "Sam Sneed -", title: "U Better Recognize", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "FLhKwXXFtms", artist: "SnoopDoggTV", title: "Let's Get Blown", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "osjSSC--2gY", artist: "DJ Jazzy Jeff & The Fresh Prince -", title: "Summertime", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "bhnEVMsVNC8", artist: "Saint Lamaar", title: "BUSS AT YOU", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "4mJP6hvogZM", artist: "Ciara", title: "Wassup", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "TIXU2Nlo-Rs", artist: "Crime Mob", title: "Rock Yo Hips (feat. Lil Scrappy) (Main)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Fbcug73rvfs", artist: "Got Flow Entertainment", title: "Do U?", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "5JiUlmK1nAw", artist: "Project Pat Official Youtube Page", title: "Life We Live", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "Dsct-TZ26Pw", artist: "Luniz -", title: "I Got 5 On It", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "ZKqvVuw_5GE", artist: "504 Boyz -", title: "I Can Tell", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Yn-l4U_UjR0", artist: "Trick Daddy -", title: "Play No Games", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "RcWN7HBOQwc", artist: "Juvenile", title: "Rodeo", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "0hfK9-l17PQ", artist: "Pimp C -", title: "Like That", tag: "BEEF", origin: "📍 BEEF WIRE // ROTATION", genre: "BEEF", cats: ["BEEF"] },
      { ytId: "Bm1RDT9d5Iw", artist: "The Last Mr. Bigg -", title: "Trial Time", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "qlOIIEODjwg", artist: "D4L -", title: "I'm Da Man", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "noMyr5lSifc", artist: "The Youngbloodz -", title: "85/Billy Dee Interlude", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "1dVeZLSALhM", artist: "Camoflauge -", title: "Fuck Friends", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "cMIzOfUVrOM", artist: "Field Mob -", title: "All I Know", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "uNQVI4YUrTE", artist: "PliesWorld", title: "Shawty (feat. T Pain)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "yoLtDY9RE54", artist: "Treal Lee & Prince Rick -", title: "Throwed Off (F*** Everybody)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "S8C3Kh5Uk2M", artist: "TWISTA", title: "Kill Us All", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "EniKWHv48RE", artist: "T Pain", title: "Can't Believe It", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "DR8TkIGy3Jc", artist: "BLESTeNATION -", title: "Cruel Summer (Blestenation Mix)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "YSQsQicWH-o", artist: "YoungBoy Never Broke Again", title: "Off The Lean", tag: "MELODIC", origin: "📍 BEEF WIRE // ROTATION", genre: "MELODIC", cats: ["MELODIC"] },
      { ytId: "2d3nhft6sX4", artist: "YoungBoy Never Broke Again", title: "I Am Who They Say I Am (feat. Kevin Gates and Quando Rondo)", tag: "MELODIC // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "MELODIC // STREET", cats: ["MELODIC", "STREET"] },
      { ytId: "ADUVr6doqt8", artist: "Lil Jon & The East Side Boyz -", title: "Lovers And Friends", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "g8_dTaXUq3I", artist: "YoungBoy Never Broke Again", title: "No Smoke", tag: "MELODIC", origin: "📍 BEEF WIRE // ROTATION", genre: "MELODIC", cats: ["MELODIC"] },
      { ytId: "k39IN1WGA-g", artist: "JEEZY", title: "Round Here", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "VvoXa4xMQOQ", artist: "Webbie -", title: "How U Ridin'", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "9ozSkAihHjo", artist: "Afeni Shakur -", title: "Hit Da Floe", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "6otC59Wbv2c", artist: "P$C (Pimp Squad Click)", title: "Walk This Way (feat. CeeLo)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "_ZkuDA0EAKY", artist: "Hitman Sammy Sam -", title: "Uh Huh (Album Version)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "yvcWVU2eTb8", artist: "Release -", title: "Do Tha Ratchet", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "B08f0i0GVeo", artist: "Playaz Circle -", title: "Duffle Bag Boy", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "stuNR9Wh8Uw", artist: "OfficialBoosie", title: "What I Learned From The Streets (feat. Shell)", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "MRwxOSWdEgY", artist: "Shawty Lo -", title: "Dunn, Dunn", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "6AfI0ph7ISc", artist: "OfficialBoosie", title: "2 Much", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "FLeNY7IQkpA", artist: "Soulja Slim -", title: "From What I Was Told", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "8zr-v8RWQ1U", artist: "Tru", title: "I Always Feel Like...", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Xl9xXuHHkoc", artist: "Kendrick Lamar", title: "Bitch, Don’t Kill My Vibe", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "ifvkClfio6o", artist: "JEEZY", title: "Bottom Of The Map", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "BygzPi-m2dY", artist: "T.I.", title: "Motivation", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "rsYR4wGPVos", artist: "Tear Da Club Up Thugs -", title: "Hypnotize Cash Money", tag: "CLUB", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "AwcV7L0M2zc", artist: "Hot Boys", title: "Neighborhood Superstar", tag: "CLASSICS // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "yViLAq8bl9c", artist: "Goodie Mob", title: "Beautiful Skin", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "NX6JBrepMOI", artist: "Ja Rule", title: "Mesmerize", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "ZyCX5kSaYCA", artist: "JEEZY", title: "And Then What", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "Io6D5tAK8Ks", artist: "Gucci Mane", title: "Icy", tag: "CLASSICS // TRAP", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS // TRAP", cats: ["CLASSICS", "TRAP"] },
      { ytId: "pcMm4pOTAI4", artist: "lil duval", title: "Smile (Living My Best Life)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "dF_NsuAFkvI", artist: "Eastside Boyz -", title: "Shawty Freak A Lil Sumtin'", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "B0SOt9X29xg", artist: "J’Calm", title: "W.Y.N", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "3HrQRBf746Y", artist: "Rocko", title: "Maybe", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "sJXxGDPMtYY", artist: "8Ball & MJG -", title: "Comin' Out Hard", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "Y2QkSCOZLFE", artist: "Dem Franchize Boyz -", title: "Ridin' Rims", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "R5zYPyB-kJM", artist: "Chris Brown", title: "Throw It Back", tag: "MELODIC", origin: "📍 BEEF WIRE // ROTATION", genre: "MELODIC", cats: ["MELODIC"] },
      { ytId: "WnGUFOB6tqA", artist: "Project Pat Official Youtube Page", title: "Don't Turn Around", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "xlwD3L7BhZA", artist: "Young Dro", title: "FDB", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "jy89t4J2LtQ", artist: "Kid Ink", title: "Show Me", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "xF4Xm_Vtd7U", artist: "O.T. Genasis", title: "Push It", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "J_7KUAkuRrk", artist: "JEEZY", title: "Lose My Mind", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "f6PcKTJaNJY", artist: "Young Dro", title: "Ain’t I (Remix)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "PtWZJVJCRhg", artist: "DG Yola -", title: "Ain't Gon Let Up", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "Ru6ejG4RmN0", artist: "BIG K.R.I.T.", title: "Only One (feat.Wiz Khalifa & Smoke DZA)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "rT664CPA2YA", artist: "Yella Beezy", title: "That's On Me (Remix)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "hWsjNgJARiQ", artist: "Young Dolph", title: "Play Wit Yo' Bitch", tag: "TRAP", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "pgoms_L5Zzg", artist: "The Real Petey Pablo", title: "Freek-A-Leek", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "8Y3aHy3MpBQ", artist: "DJ Khaled", title: "Out Here Grindin", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "0_anAH-Xs3M", artist: "Lil Jon & The East Side Boyz -", title: "Da Blow", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "j9t_2tZrZEQ", artist: "Ying Yang Twins -", title: "Naggin'", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "O7_hvm34Obo", artist: "Wiz Khalifa", title: "Black and Yellow", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "IkGJA1yJVWQ", artist: "T.I.", title: "I'm Back", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "FDuvoYoNMB4", artist: "JEEZY", title: "Seen It All", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "UBy2un8geo0", artist: "Young Greatness -", title: "Moolah", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "7RRGOzQwSrc", artist: "Alexander O'Neal", title: "If You Were Here Tonight", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "KJwdvTrQHnA", artist: "Kanine", title: "Take Me Away", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "C28rcYCTCL4", artist: "Don -P The Panhandleking", title: "Kissin Bounce (Dance mix)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "N4B8NfLJSBQ", artist: "dj scream presents tight", title: "dump that dick up in that hoe - M", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "cWrnfdUK3JI", artist: "Travis Scott", title: "High Fashion", tag: "RAGE", origin: "📍 BEEF WIRE // ROTATION", genre: "RAGE", cats: ["RAGE"] },
      { ytId: "sqvTST03DIk", artist: "Tear Da Club Up Thugs -", title: "Triple Six Clubhouse", tag: "CLUB", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "j-c8scNkHOI", artist: "AI For The Culture", title: "Letting Go of the Bullsh- (1972)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "6bp2J9ZdBnI", artist: "Nick Hustles -", title: "I Feel Like Slapping A Nigga Today", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "tSsrnmfjiac", artist: "Nick Hustles -", title: "I’m Letting Go Of The Bullshit", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "45dUEbFJqGI", artist: "Tana9.13 -", title: "Big Dog Shyt", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "wnSaLWPARbM", artist: "Saint Lamaar", title: "Buss At You Too", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "y1UR2jVgvIU", artist: "Miguel", title: "Sky Walker", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "LZV0E0RxPRI", artist: "Jidenna", title: "Classic Man", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "5x-d3pabd5o", artist: "Jhené Aiko", title: "Sativa ft. Rae Sremmurd", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "ToY6sjSV8h8", artist: "Rich The Kid", title: "Plug Walk", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "H5ZPCcnLXt4", artist: "NERD", title: "Lemon", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "UWlibNTrg80", artist: "J. Cole", title: "Work Out", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "HOGJHEuFjEQ", artist: "Lil Mosey", title: "Blueberry Faygo", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "nY-Xk3sGr6Q", artist: "Miguel", title: "How Many Drinks? (Remix) ft. Kendrick Lamar", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "GF8aaTu2kg0", artist: "Kendrick Lamar", title: "Bitch, Don't Kill My Vibe", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "N1sWRrO4hZs", artist: "French Montana", title: "FWMGAB", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "OblmFMRyQ9E", artist: "J. Cole", title: "MIDDLE CHILD", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "h0w5g0p9RsM", artist: "DaBaby", title: "ROCKSTAR", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "JQbjS0_ZfJ0", artist: "Kendrick Lamar, SZA", title: "All The Stars", tag: "MELODIC // CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "MELODIC // CLASSICS", cats: ["MELODIC", "CLASSICS"] },
      { ytId: "6NeqsKTH4w0", artist: "Blac Youngsta", title: "Hustle for Mine", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "zLZrytzKRLs", artist: "Future", title: "Married to the Game", tag: "TRAP", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "XGjwxQwefzk", artist: "Nipsey Hussle", title: "Picture Me Rollin'", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "Z_uFcbEBmF0", artist: "Nipsey Hussle", title: "Right Hand 2 God", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "V8-LNGG8koY", artist: "Bino Rideaux", title: "Effortless", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "xHhF_-Haz2I", artist: "Money Man", title: "ATM", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "4zz3JZYfZsY", artist: "Money Man", title: "Memphis", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "4gAjLKUrdEk", artist: "Money Man", title: "Feelings", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "tcEO9ldGGRE", artist: "Money Man", title: "At All Cost", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "N0AQ_qzpX5Y", artist: "Money Man", title: "Keep It Cool", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "YQHDvyo1Xe4", artist: "Money Man", title: "How It Feel", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "PwWhFGvsH9o", artist: "OfficialBoosie", title: "I Know", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "pSwfPNAkf08", artist: "OfficialBoosie", title: "What About Me", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "S-c6I4hS8eI", artist: "OfficialBoosie", title: "O Lord", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "HAHZ4KZH2P8", artist: "Hypnotize Camp Posse -", title: "M.E.M.P.H.I.S.", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "UIRRaxhDNEE", artist: "OfficialBoosie", title: "Trust Nobody", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "funrtYwHg-o", artist: "QUE.", title: "Too Much (feat. Lizzle & Trey Songz)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "d7ivSQPHE3w", artist: "Dae Dae", title: "Wat U Mean (Aye, Aye, Aye)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "sSJczgmoq50", artist: "Future", title: "March Madness", tag: "TRAP", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "HPX5hFIpdZg", artist: "Lil Snupe", title: "Meant 2 Be", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "pOfISdpWfrY", artist: "Will -", title: "Every Diss", tag: "BEEF", origin: "📍 BEEF WIRE // ROTATION", genre: "BEEF", cats: ["BEEF"] },
      { ytId: "FSnLDjCZTBw", artist: "B.G.", title: "Heart Of Tha Streetz", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "fPDqIQFrE0U", artist: "B.G.", title: "Kill Or Be Killed", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "IHZdxphxlXk", artist: "B.G.", title: "Plan Went Sour", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "K_9tX4eHztY", artist: "Future", title: "Low Life ft. The Weeknd", tag: "TRAP", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "fHI8X4OXluQ", artist: "The Weeknd", title: "Blinding Lights", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "IxJjY5T9yag", artist: "Roddy Ricch", title: "The Box", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "_U-pQUIQT1w", artist: "MoneyBagg Yo", title: "Acquittal", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "b6pzclnTv7M", artist: "Derez De'Shon", title: "Fed Up", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "AHuXpuSLWks", artist: "MoneyBagg Yo", title: "Mandatory Drug Test", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "U1ku0c37_x0", artist: "RodWave", title: "Green Light", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "lEHLezME2MI", artist: "8Ball & MJG -", title: "Life Goes On", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "z0G04bgZHwc", artist: "Future", title: "F*ck Up Some Commas", tag: "TRAP", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP", cats: ["TRAP"] },
      { ytId: "Ot6Qi-8aL_0", artist: "YNW Melly", title: "223's (feat. 9lokknine)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "GavgwfcE33k", artist: "Pooh Shiesty", title: "Back in Blood (feat. Lil Durk)", tag: "DRILL // TRAP", origin: "📍 BEEF WIRE // ROTATION", genre: "DRILL // TRAP", cats: ["DRILL", "TRAP"] },
      { ytId: "DaTL9GM6HvI", artist: "Fbg Duck", title: "Exposing Me Remix", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "nhNqbe6QENY", artist: "GoldLink", title: "Crew ft. Brent Faiyaz, Shy Glizzy", tag: "MELODIC", origin: "📍 BEEF WIRE // ROTATION", genre: "MELODIC", cats: ["MELODIC"] },
      { ytId: "CTFtOOh47oo", artist: "French Montana", title: "Unforgettable ft. Swae Lee", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "__O_zti69K8", artist: "Project Pat Official Youtube Page", title: "Don't Turn Around", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "54LL8KgkWnY", artist: "Tear Da Club Up Thugs -", title: "Da First Date", tag: "CLUB", origin: "📍 BEEF WIRE // ROTATION", genre: "CLUB", cats: ["CLUB"] },
      { ytId: "OhFUN_1Kwro", artist: "Project Pat Official Youtube Page", title: "County Jail", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "ls414k0Wcw4", artist: "La Chat", title: "Don't Sang It", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "WYux8KSU4Kg", artist: "officialgangstaboo", title: "Don't Stand So Close (feat. DJ Paul & Juicy J)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "FCDQCeBs0QY", artist: "La Chat", title: "I Don't Trust Dem Boys", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "xuQLZJn131U", artist: "Project Pat Official Youtube Page", title: "Gold Shine (feat. Three 6 Mafia)", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "XTGA8VctPsU", artist: "La Chat", title: "Don't Look At Me (feat. Gangsta Boo)", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "nX9Xdbo2B9E", artist: "Playa Fly Channel", title: "Gone So Long", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "EZJjivnCI4E", artist: "Playa Fly Channel", title: "Royalty", tag: "TRAP // STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "6mTlA2bhQxY", artist: "Project Pat Official Youtube Page", title: "This Pimp", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "w3JVOmFaSSo", artist: "Project Pat Official Youtube Page", title: "90 Days", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "n-cCnOOkW_M", artist: "Project Pat Official Youtube Page", title: "Take Da Charge", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },
      { ytId: "7_TtJREnecc", artist: "OfficialBoosie", title: "Mind of a Maniac", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "zHe-aBM9TDw", artist: "Webbie -", title: "U Ain't Bout What U Be Talkin Bout", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "6DomUnlo0wo", artist: "OfficialBoosie", title: "I Remember", tag: "STREET", origin: "📍 BEEF WIRE // ROTATION", genre: "STREET", cats: ["STREET"] },
      { ytId: "LcF2KUJVdLE", artist: "Ice Cube / Cubevision", title: "It Was A Good Day", tag: "CLASSICS", origin: "📍 BEEF WIRE // ROTATION", genre: "CLASSICS", cats: ["CLASSICS"] },

      // --- PLAYLISTS 3-6: BATON ROUGE, MEMPHIS, ATLANTA, TEXAS & FLORIDA CLASSICS/STREET/TRAP ---
      { ytId: "cBmcE9mK-1E", artist: "Fredo Bang", title: "Outta There", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "R9qSCKHEHj4", artist: "Fredo Bang x TEC", title: "Soulja", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "YFtu5dhZADM", artist: "Fredo Bang", title: "Father", tag: "STREET // MELODIC", origin: "📍 BATON ROUGE, LA", genre: "STREET // MELODIC", cats: ["STREET", "MELODIC"] },
      { ytId: "9ab3GJ3jBLQ", artist: "Da Real Gee Money", title: "Ambition As A Rider (G-Mix)", tag: "STREET // BATON ROUGE", origin: "📍 BATON ROUGE, LA", genre: "STREET // GANGSTA", cats: ["STREET"] },
      { ytId: "s8Md9AVBxpY", artist: "NBA YoungBoy", title: "See Me Now", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "RcWKP-ULtm4", artist: "Lil Boosie", title: "They Dykin", tag: "2000s CLASSIC // CLUB", origin: "📍 BATON ROUGE, LA", genre: "2000s CLASSIC // CLUB", cats: ["CLASSICS", "CLUB", "STREET"] },
      { ytId: "7ArJavCIMBU", artist: "Lil Boosie", title: "My N***a", tag: "2000s CLASSIC // STREET", origin: "📍 BATON ROUGE, LA", genre: "2000s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "X_rFm_x3oYE", artist: "Lil Boosie ft. Webbie", title: "Betrayed", tag: "2000s CLASSIC // STREET", origin: "📍 BATON ROUGE, LA", genre: "2000s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "R_cLAJrTNwI", artist: "Lil Boosie ft. Webbie", title: "Long Journey", tag: "2000s CLASSIC // STREET", origin: "📍 BATON ROUGE, LA", genre: "2000s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "5TlNVnnbAT0", artist: "Lil Boosie", title: "Calling Me", tag: "2000s CLASSIC // STREET", origin: "📍 BATON ROUGE, LA", genre: "2000s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "IctJOdTMgWg", artist: "Boosie Badazz ft. Young Thug", title: "On Deck", tag: "TRAP // STREET", origin: "📍 BATON ROUGE / ATLANTA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "bljHu_koA4M", artist: "Boosie Badazz", title: "No Juice", tag: "STREET // TRAP", origin: "📍 BATON ROUGE, LA", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "wFv76Ev7CeU", artist: "Boosie Badazz ft. Webbie", title: "On That Level", tag: "2000s CLASSIC // CLUB", origin: "📍 BATON ROUGE, LA", genre: "2000s CLASSIC // STREET", cats: ["CLASSICS", "STREET", "CLUB"] },
      { ytId: "K86fdjt8fns", artist: "Boosie Badazz", title: "Retaliation", tag: "STREET // BEEF", origin: "📍 BATON ROUGE, LA", genre: "STREET // RAP BEEF", cats: ["STREET", "BEEF"] },
      { ytId: "INVvUZ2nSbE", artist: "Lil Boosie & Webbie", title: "You Ain't Bout What You Be Talking Bout", tag: "2000s CLASSIC // STREET", origin: "📍 BATON ROUGE, LA", genre: "2000s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "0Vp-3mHS2Wc", artist: "Gucci Mane", title: "Photoshoot", tag: "2000s CLASSIC // TRAP", origin: "📍 ATLANTA, GA", genre: "TRAP // 2000s CLASSIC", cats: ["TRAP", "CLASSICS", "CLUB"] },
      { ytId: "Ka2wOEjvCC8", artist: "Young Dro", title: "Yeah Dro Freestyle", tag: "ATLANTA // TRAP", origin: "📍 ATLANTA, GA", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "C4EZh-WIcQk", artist: "Rocko", title: "Goin Steady", tag: "ATLANTA // TRAP", origin: "📍 ATLANTA, GA", genre: "TRAP // 2000s CLASSIC", cats: ["TRAP", "CLASSICS"] },
      { ytId: "XyE5-xZKdNI", artist: "Quavo & Takeoff", title: "Hotel Lobby", tag: "ATLANTA // TRAP", origin: "📍 ATLANTA, GA", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB"] },
      { ytId: "v_VJwjNi4No", artist: "Hitman Sammy Sam", title: "The Hitman (ATL Classic 1988)", tag: "ATLANTA CLASSIC", origin: "📍 ATLANTA, GA", genre: "CLASSIC // ATLANTA", cats: ["CLASSICS", "CLUB"] },
      { ytId: "eMSTHyIrT8E", artist: "Playa Fly", title: "M-M-M", tag: "90s CLASSIC // MEMPHIS", origin: "📍 MEMPHIS, TN", genre: "90s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "ZigpDeSt5qk", artist: "Playa Fly", title: "F*ck A Wannabe", tag: "90s CLASSIC // MEMPHIS", origin: "📍 MEMPHIS, TN", genre: "90s CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "azKLye06B5c", artist: "Project Pat", title: "Make A Sell", tag: "2000s CLASSIC // MEMPHIS", origin: "📍 MEMPHIS, TN", genre: "2000s CLASSIC // STREET", cats: ["CLASSICS", "STREET", "TRAP"] },
      { ytId: "zFdLY2wpS9s", artist: "Gangsta Boo ft. Playa Fly & Bun B", title: "Sippin & Spinnin", tag: "90s/2000s CLASSIC", origin: "📍 MEMPHIS / HOUSTON", genre: "CLASSIC // STREET", cats: ["CLASSICS", "STREET"] },
      { ytId: "pRdY_JzMf5k", artist: "Pooh Shiesty", title: "Last Man Breathin", tag: "MEMPHIS // STREET", origin: "📍 MEMPHIS, TN", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "3QwZjhHcLZk", artist: "BigXthaPlug", title: "The Largest", tag: "TEXAS // TRAP", origin: "📍 DALLAS, TX", genre: "TRAP // CLUB", cats: ["TRAP", "CLUB", "STREET"] },
      { ytId: "SmwmZfMooSo", artist: "Kodak Black", title: "Skrilla", tag: "FLORIDA // STREET", origin: "📍 POMPANO BEACH, FL", genre: "STREET // TRAP", cats: ["STREET", "TRAP"] },
      { ytId: "NtvF_KPUU-Y", artist: "Kodak Black", title: "Picture Me", tag: "FLORIDA // MELODIC", origin: "📍 POMPANO BEACH, FL", genre: "MELODIC // STREET", cats: ["MELODIC", "STREET"] },
      { ytId: "U1BAwK7lpjA", artist: "YNW Melly", title: "Murder On My Mind", tag: "MELODIC // STREET", origin: "📍 GIFFORD, FL", genre: "MELODIC // STREET", cats: ["MELODIC", "STREET", "TRAP"] },
      { ytId: "fazMSCZg-mw", artist: "Pop Smoke ft. A Boogie wit da Hoodie", title: "Hello", tag: "NY DRILL // MELODIC", origin: "📍 BROOKLYN, NY", genre: "DRILL // MELODIC", cats: ["DRILL", "MELODIC", "CLUB"] },
      { ytId: "VjhAc0utqxs", artist: "The Notorious B.I.G. & 2Pac", title: "Who Do You Love (Blend)", tag: "90s CLASSIC // REMIX", origin: "📍 NY / LA", genre: "90s CLASSIC // CLUB", cats: ["CLASSICS", "CLUB"] },
      { ytId: "Z7CTnA3dTU0", artist: "G-Eazy & Bebe Rexha", title: "Me, Myself & I (Remix)", tag: "MELODIC // CROSSOVER", origin: "📍 OAKLAND, CA", genre: "MELODIC // CROSSOVER", cats: ["MELODIC", "CLUB"] },
      { ytId: "9wnDx3Decus", artist: "Tana9.13", title: "BIG DOG SHYT", tag: "TRAP // STREET", origin: "📍 SOUTH // TRAP", genre: "TRAP // STREET", cats: ["TRAP", "STREET"] },
      { ytId: "pneH2C2_yOw", artist: "J'Calm", title: "W.Y.N", tag: "MELODIC // R&B", origin: "📍 GLOBAL // MELODIC", genre: "MELODIC // CROSSOVER", cats: ["MELODIC"] }
    ]
  }
];

// Dynamically populate all 8 Hip-Hop Subgenre & Vibe stations from the master catalog so BOTH radio apps stay 100% in sync
const MASTER_HIPHOP_TRACKS = RADIO_STATIONS_BUILTIN[0].tracks;
RADIO_STATIONS_BUILTIN.push(
  {
    id: "drill-fm",
    name: "Drill (UK / NY / CHI / EU)",
    icon: "💣",
    vibe: "UK, NY, Chicago & Euro Drill 24/7",
    builtin: true,
    tracks: MASTER_HIPHOP_TRACKS.filter(t => (t.cats || []).includes("DRILL"))
  },
  {
    id: "trap-fm",
    name: "Trap & Heavy 808s",
    icon: "🔥",
    vibe: "808s • Hi-Hats • Heavy Bass",
    builtin: true,
    tracks: MASTER_HIPHOP_TRACKS.filter(t => (t.cats || []).includes("TRAP"))
  },
  {
    id: "beef-classics",
    name: "Rap Beef & Diss Tracks",
    icon: "🥊",
    vibe: "Legendary Rap Feuds & Diss Anthems",
    builtin: true,
    tracks: MASTER_HIPHOP_TRACKS.filter(t => (t.cats || []).includes("BEEF"))
  },
  {
    id: "classics-fm",
    name: "90s & 2000s Classics",
    icon: "👑",
    vibe: "Golden Era Hip-Hop Legends",
    builtin: true,
    tracks: MASTER_HIPHOP_TRACKS.filter(t => (t.cats || []).includes("CLASSICS"))
  },
  {
    id: "street-fm",
    name: "Street & Gangsta Rap",
    icon: "💀",
    vibe: "Raw & Unfiltered Street Anthems",
    builtin: true,
    tracks: MASTER_HIPHOP_TRACKS.filter(t => (t.cats || []).includes("STREET"))
  },
  {
    id: "melodic-fm",
    name: "Melodic Rap & Crossover",
    icon: "💫",
    vibe: "Vibe, Hooks & Melodic Flows",
    builtin: true,
    tracks: MASTER_HIPHOP_TRACKS.filter(t => (t.cats || []).includes("MELODIC"))
  },
  {
    id: "club-fm",
    name: "Club & Party Anthems",
    icon: "🔊",
    vibe: "High-Energy Club Bangers",
    builtin: true,
    tracks: MASTER_HIPHOP_TRACKS.filter(t => (t.cats || []).includes("CLUB"))
  },
  {
    id: "rage-fm",
    name: "Rage & Experimental",
    icon: "⚡",
    vibe: "High-Octane Rage & Drill Remixes",
    builtin: true,
    tracks: MASTER_HIPHOP_TRACKS.filter(t => (t.cats || []).includes("RAGE"))
  }
);

const RADIO_STATIONS_FILE = path.join(__dirname, "data", "radio_stations.json");

function readCustomRadioStations() {
  try {
    if (fs.existsSync(RADIO_STATIONS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(RADIO_STATIONS_FILE, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

function writeCustomRadioStations(list) {
  try {
    fs.writeFileSync(RADIO_STATIONS_FILE, JSON.stringify(list.slice(0, 30), null, 2));
  } catch {}
}

function extractYouTubePlaylistId(input = "") {
  const s = String(input || "").trim();
  if (!s) return "";
  const urlMatch = s.match(/[?&]list=([a-zA-Z0-9_-]{10,})/);
  if (urlMatch) return urlMatch[1];
  if (/^(PL|OLAK5uy_|RD|UU|LL|FL)[a-zA-Z0-9_-]{8,}$/.test(s)) return s;
  return "";
}

const ytPlaylistCache = new Map(); // playlistId -> { data, expiresAt }
const YT_PLAYLIST_CACHE_TTL_MS = 30 * 60 * 1000;

async function fetchYouTubePlaylistTracks(playlistId) {
  const cached = ytPlaylistCache.get(playlistId);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const apiKey = (process.env.YOUTUBE_API_KEY || "").trim();
  if (apiKey) {
    try {
      const tracks = [];
      let pageToken = "";
      for (let page = 0; page < 4; page++) {
        const url = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(playlistId)}&key=${encodeURIComponent(apiKey)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
        const res = await fetch(url);
        if (!res.ok) break;
        const data = await res.json();
        for (const item of (data.items || [])) {
          const sn = item.snippet || {};
          const ytId = sn.resourceId?.videoId || "";
          const title = (sn.title || "").trim();
          if (!ytId || title === "Deleted video" || title === "Private video") continue;
          const artist = (sn.videoOwnerChannelTitle || "YouTube").replace(/\s*-\s*Topic$/i, "").trim();
          tracks.push({ ytId, artist, title: decodeHtmlEntities(title), tag: "YT PLAYLIST" });
        }
        pageToken = data.nextPageToken || "";
        if (!pageToken) break;
      }
      if (tracks.length) {
        const result = { playlistTitle: "", tracks };
        ytPlaylistCache.set(playlistId, { data: result, expiresAt: Date.now() + YT_PLAYLIST_CACHE_TTL_MS });
        return result;
      }
    } catch {}
  }
  try {
    const feed = await parser.parseURL(`https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`);
    const tracks = (feed.items || []).map(item => {
      const ytId = (item.id || "").replace("yt:video:", "") || (item.link || "").split("v=")[1]?.split("&")[0] || "";
      return {
        ytId,
        artist: (item.author || feed.title || "YouTube").replace(/\s*-\s*Topic$/i, "").trim(),
        title: decodeHtmlEntities(item.title || "Playlist Track"),
        tag: "YT PLAYLIST"
      };
    }).filter(t => t.ytId);
    const result = { playlistTitle: decodeHtmlEntities(feed.title || ""), tracks };
    if (tracks.length) ytPlaylistCache.set(playlistId, { data: result, expiresAt: Date.now() + YT_PLAYLIST_CACHE_TTL_MS });
    return result;
  } catch {
    return { playlistTitle: "", tracks: [] };
  }
}

// Paired song-to-song neural DJ transitions (back-selling previous song + introducing next song)
const DJ_TRANSITIONS = {
  0: { src: "/audio/breaks/break_kendrick_to_durk.mp3", host: "Drex", title: "Drex — Kendrick Recap → Up Next: Lil Durk" },
  2: { src: "/audio/breaks/break_future_to_50.mp3", host: "Maya", title: "Maya — Future/Metro Recap → Up Next: 50 Cent" },
  4: { src: "/audio/breaks/break_pop_to_cench.mp3", host: "Drex", title: "Drex — Pop Smoke Tribute → Up Next: Central Cee" },
  6: { src: "/audio/breaks/break_travis_to_keef.mp3", host: "Maya", title: "Maya — Travis/Carti Recap → Up Next: Chief Keef" },
  8: { src: "/audio/breaks/break_drake_to_glo.mp3", host: "BEEF WIRE FM", title: "Station Drop — Drake Recap → Up Next: GloRilla" }
};

// Track RSS updates so 24/7 FM triggers a live bulletin whenever 2–4 new articles arrive (or at random intervals)
let radioSeenLinks = new Set();
let radioNextThreshold = 2 + Math.floor(Math.random() * 3); // 2 to 4 new articles
let latestRadioBulletin = null;

function checkRadioBreakingUpdate(items) {
  if (!Array.isArray(items) || !items.length) return;
  if (radioSeenLinks.size === 0) {
    items.forEach(i => i.link && radioSeenLinks.add(i.link));
    latestRadioBulletin = {
      id: `bul_${Date.now()}`,
      generatedAt: new Date().toISOString(),
      newCount: Math.min(3, items.length),
      headlines: items.slice(0, 3).map(i => i.title),
      src: "/audio/briefing.mp3"
    };
    return;
  }
  const fresh = items.filter(i => i.link && !radioSeenLinks.has(i.link));
  if (fresh.length >= radioNextThreshold) {
    fresh.forEach(i => radioSeenLinks.add(i.link));
    latestRadioBulletin = {
      id: `bul_${Date.now()}`,
      generatedAt: new Date().toISOString(),
      newCount: fresh.length,
      headlines: fresh.slice(0, 4).map(i => i.title),
      src: "/audio/briefing.mp3"
    };
    radioNextThreshold = 2 + Math.floor(Math.random() * 3); // next random 2–4 article threshold
    console.log(`[24/7 FM] Triggered Breaking News Bulletin (${fresh.length} new RSS articles)`);
  }
}

// Background RSS check every 10 minutes for live radio breaking updates
setInterval(async () => {
  try {
    const feed = await fetchLiveFeeds(true);
    checkRadioBreakingUpdate(feed.items || []);
  } catch {}
}, 10 * 60 * 1000);

function fisherYatesShuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

app.get("/api/radio/stations", (req, res) => {
  const custom = readCustomRadioStations();
  const stations = [
    ...RADIO_STATIONS_BUILTIN.map(s => ({
      id: s.id,
      name: s.name,
      icon: s.icon,
      vibe: s.vibe,
      builtin: true,
      trackCount: s.tracks.length
    })),
    ...custom.map(s => ({
      id: s.id,
      name: s.name,
      icon: s.icon || "🎧",
      vibe: s.vibe || "YouTube Playlist Station",
      playlistId: s.playlistId || "",
      builtin: false,
      official: true,
      trackCount: (s.tracks || []).length
    }))
  ];
  res.json({ stations });
});

app.post("/api/radio/resolve-youtube", async (req, res) => {
  try {
    const playlistId = extractYouTubePlaylistId(req.body?.url || req.body?.playlistId || "");
    if (!playlistId) {
      return res.status(400).json({ error: "Please paste a valid YouTube playlist URL (containing ?list=...) or playlist ID." });
    }
    const { playlistTitle, tracks } = await fetchYouTubePlaylistTracks(playlistId);
    res.json({
      ok: true,
      playlistId,
      playlistTitle: playlistTitle || `YouTube Station (${playlistId.slice(0, 8)})`,
      tracks
    });
  } catch (err) {
    res.status(500).json({ error: "Could not resolve YouTube playlist", details: err.message });
  }
});

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const CUSTOM_RADIO_TRACKS_FILE = path.join(DATA_DIR, "radio_tracks.json");

function readCustomRadioTracks() {
  try {
    if (!fs.existsSync(CUSTOM_RADIO_TRACKS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(CUSTOM_RADIO_TRACKS_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCustomRadioTracks(tracks) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CUSTOM_RADIO_TRACKS_FILE, JSON.stringify(tracks, null, 2), "utf8");
  } catch (err) {
    console.warn("Failed to write custom radio tracks:", err.message);
  }
}

function extractYouTubeVideoId(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;
  const m = raw.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : "";
}

app.get("/api/radio/tracks", (req, res) => {
  const tracks = readCustomRadioTracks();
  const customSubsByRegion = {};
  for (const t of tracks) {
    const reg = String(t.region || "LOCAL").toUpperCase();
    const sub = String(t.sub || "").trim().toUpperCase();
    if (!sub || sub === "ALL") continue;
    if (!customSubsByRegion[reg]) customSubsByRegion[reg] = [];
    if (!customSubsByRegion[reg].includes(sub)) customSubsByRegion[reg].push(sub);
  }
  res.json({ tracks, customSubsByRegion });
});

app.post("/api/admin/radio/tracks", requireOwnerAdmin, (req, res) => {
  try {
    const { url, ytId: rawYtId, artist, title, region, sub, isLocal } = req.body || {};
    const ytId = extractYouTubeVideoId(url || rawYtId || "");
    if (!ytId) {
      return res.status(400).json({ error: "Please paste a valid YouTube video URL or 11-character video ID." });
    }
    const cleanArtist = String(artist || "").trim().slice(0, 60);
    const cleanTitle = String(title || "").trim().slice(0, 90);
    if (!cleanArtist || !cleanTitle) {
      return res.status(400).json({ error: "Artist name and track title are required." });
    }
    const cleanRegion = String(region || (isLocal ? "LOCAL" : "SOUTH")).trim().toUpperCase();
    const cleanSub = String(sub || "ALL").trim().toUpperCase().slice(0, 32);
    const tracks = readCustomRadioTracks();
    const newTrack = {
      id: `trk-${Date.now().toString(36)}`,
      ytId,
      artist: cleanArtist,
      title: cleanTitle,
      region: cleanRegion,
      sub: cleanSub,
      isLocal: Boolean(isLocal || cleanRegion === "LOCAL"),
      tag: `${cleanRegion}${cleanSub && cleanSub !== "ALL" ? ` • ${cleanSub}` : ""}`,
      createdAt: new Date().toISOString()
    };
    const updated = [newTrack, ...tracks.filter(t => t.ytId !== ytId)];
    writeCustomRadioTracks(updated);
    res.json({ ok: true, track: newTrack });
  } catch (err) {
    res.status(500).json({ error: "Failed to save track", details: err.message });
  }
});

app.delete("/api/admin/radio/tracks/:id", requireOwnerAdmin, (req, res) => {
  const tracks = readCustomRadioTracks();
  const filtered = tracks.filter(t => t.id !== req.params.id);
  if (filtered.length === tracks.length) return res.status(404).json({ error: "Track not found" });
  writeCustomRadioTracks(filtered);
  res.json({ ok: true });
});

// ==================== VISITOR REPORTS (APP ISSUES & USER REPORTS) ====================
const REPORTS_FILE = path.join(DATA_DIR, "reports.json");

function readReports() {
  try {
    if (!fs.existsSync(REPORTS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(REPORTS_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeReports(list) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(REPORTS_FILE, JSON.stringify(list.slice(0, 300), null, 2), "utf8");
  } catch (err) {
    console.warn("Failed to write reports:", err.message);
  }
}

app.post("/api/reports", (req, res) => {
  try {
    const { type = "app_issue", category = "General", targetUser = "", details = "", contactEmail = "", pageUrl = "" } = req.body || {};
    const cleanDetails = String(details || "").trim().slice(0, 1200);
    if (cleanDetails.length < 5) {
      return res.status(400).json({ error: "Please provide a brief description (at least 5 characters)." });
    }
    const cleanType = type === "user_report" ? "user_report" : "app_issue";
    const cleanTarget = String(targetUser || "").trim().slice(0, 80);
    if (cleanType === "user_report" && !cleanTarget) {
      return res.status(400).json({ error: "Please enter the username or profile you are reporting." });
    }
    const authUser = getAuthUser(req);
    const report = {
      id: `rpt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      type: cleanType,
      category: String(category || "General").trim().slice(0, 60),
      targetUser: cleanTarget,
      details: cleanDetails,
      contactEmail: String(contactEmail || authUser?.email || "").trim().slice(0, 120),
      reporterName: authUser?.name || "Visitor",
      pageUrl: String(pageUrl || "").trim().slice(0, 240),
      status: "open",
      createdAt: new Date().toISOString()
    };
    const reports = readReports();
    reports.unshift(report);
    writeReports(reports);
    res.json({ ok: true, reportId: report.id });
  } catch (err) {
    res.status(500).json({ error: "Failed to submit report", details: err.message });
  }
});

app.get("/api/admin/reports", requireOwnerAdmin, (req, res) => {
  res.json({ reports: readReports() });
});

app.patch("/api/admin/reports/:id", requireOwnerAdmin, (req, res) => {
  const reports = readReports();
  const item = reports.find(r => r.id === req.params.id);
  if (!item) return res.status(404).json({ error: "Report not found" });
  const nextStatus = req.body?.status === "open" ? "open" : "resolved";
  item.status = nextStatus;
  item.updatedAt = new Date().toISOString();
  writeReports(reports);
  res.json({ ok: true, report: item });
});

app.delete("/api/admin/reports/:id", requireOwnerAdmin, (req, res) => {
  const reports = readReports();
  const filtered = reports.filter(r => r.id !== req.params.id);
  if (filtered.length === reports.length) return res.status(404).json({ error: "Report not found" });
  writeReports(filtered);
  res.json({ ok: true });
});

// ==================== USER PROFILES & ARTIST SHOWCASE API ====================
const PROFILES_FILE = path.join(DATA_DIR, "profiles.json");

function readProfiles() {
  try {
    if (!fs.existsSync(PROFILES_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(PROFILES_FILE, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeProfiles(map) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(PROFILES_FILE, JSON.stringify(map, null, 2), "utf8");
  } catch (err) {
    console.warn("Failed to write profiles:", err.message);
  }
}

function ensureUserProfile(user) {
  if (!user || !user.id) return null;
  const profiles = readProfiles();
  let p = profiles[user.id];
  let isNew = false;
  if (!p) {
    isNew = true;
    const baseHandle = String(user.name || user.email || "user")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 18) || "wireuser";
    const isAdminUser = isOwnerAdmin(user);
    const ownerProfile = Object.values(profiles).find(x => x.isOwner);
    const adminId = ownerProfile?.id || "beefwire-owner-admin";
    const adminName = ownerProfile?.name || "BEEF WIRE Founder";
    const adminHandle = ownerProfile?.handle || "beefwire";
    const adminPic = ownerProfile?.picture || "/images/beefwire_logo.jpg";

    p = {
      id: user.id,
      handle: baseHandle,
      name: user.name || "BEEF WIRE Member",
      picture: user.picture || "",
      isOwner: isAdminUser,
      bio: "",
      city: "",
      isArtist: false,
      artistGenre: "",
      featuredTrackTitle: "",
      featuredTrackYtId: "",
      links: { instagram: "", youtube: "", spotify: "", soundcloud: "" },
      followers: isAdminUser ? [] : [adminId],
      cosigns: [],
      wall: isAdminUser ? [] : [{
        id: `w-welcome-${Date.now().toString(36)}`,
        authorId: adminId,
        authorName: `${adminName} 🛡️`,
        authorHandle: adminHandle,
        authorPicture: adminPic,
        text: "Welcome to BEEF WIRE! 🔥 I'm your first follower. Explore Live Wire, 24/7 FM Radio, Articles, or turn on Artist Mode in your profile to promote your music. Tap '🧭 Guided Tour' anytime for a quick walkthrough!",
        createdAt: new Date().toISOString()
      }],
      createdAt: new Date().toISOString()
    };
    profiles[user.id] = p;
    writeProfiles(profiles);
  } else {
    p.isOwner = isOwnerAdmin(user);
    if (user.picture && !p.picture) p.picture = user.picture;
  }
  p._isNew = isNew;
  return p;
}

function formatPublicProfile(p, viewerId = "") {
  return {
    id: p.id,
    handle: p.handle,
    name: p.name,
    picture: p.picture || "",
    isOwner: Boolean(p.isOwner),
    bio: p.bio || "",
    city: p.city || "",
    isArtist: Boolean(p.isArtist),
    artistGenre: p.artistGenre || "",
    featuredTrackTitle: p.featuredTrackTitle || "",
    featuredTrackYtId: p.featuredTrackYtId || "",
    links: p.links || {},
    followersCount: Array.isArray(p.followers) ? p.followers.length : 0,
    cosignsCount: Array.isArray(p.cosigns) ? p.cosigns.length : 0,
    isFollowing: Boolean(viewerId && Array.isArray(p.followers) && p.followers.includes(viewerId)),
    hasCosigned: Boolean(viewerId && Array.isArray(p.cosigns) && p.cosigns.includes(viewerId)),
    wall: Array.isArray(p.wall) ? p.wall.slice(0, 40) : [],
    createdAt: p.createdAt
  };
}

app.get("/api/profiles", (req, res) => {
  const viewer = getAuthUser(req);
  if (viewer) ensureUserProfile(viewer);
  const profiles = Object.values(readProfiles());
  const onlyArtists = req.query.artists === "1";
  const list = profiles
    .filter(p => (!onlyArtists || p.isArtist))
    .sort((a, b) => (b.cosigns?.length || 0) - (a.cosigns?.length || 0))
    .slice(0, 60)
    .map(p => formatPublicProfile(p, viewer?.id || ""));
  res.json({ profiles: list });
});

app.get("/api/profiles/:idOrHandle", (req, res) => {
  const viewer = getAuthUser(req);
  const key = String(req.params.idOrHandle || "").trim();
  if (key === "me") {
    if (!viewer) return res.status(401).json({ error: "Sign in to view your profile" });
    const mine = ensureUserProfile(viewer);
    return res.json({ profile: formatPublicProfile(mine, viewer.id) });
  }
  const profiles = readProfiles();
  const cleanHandle = key.replace(/^@/, "").toLowerCase();
  const found = profiles[key] || Object.values(profiles).find(p => String(p.handle || "").toLowerCase() === cleanHandle);
  if (!found) return res.status(404).json({ error: "Profile not found" });
  res.json({ profile: formatPublicProfile(found, viewer?.id || "") });
});

app.put("/api/profiles/me", requireAuth, (req, res) => {
  const profiles = readProfiles();
  const p = ensureUserProfile(req.user);
  const { handle, bio, city, isArtist, artistGenre, featuredTrackTitle, featuredTrackUrl, links } = req.body || {};
  if (handle !== undefined) {
    const clean = String(handle).trim().replace(/^@/, "").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 24);
    if (clean.length >= 2) p.handle = clean;
  }
  if (bio !== undefined) p.bio = String(bio).trim().slice(0, 320);
  if (city !== undefined) p.city = String(city).trim().slice(0, 48);
  if (isArtist !== undefined) p.isArtist = Boolean(isArtist);
  if (artistGenre !== undefined) p.artistGenre = String(artistGenre).trim().slice(0, 40);
  if (featuredTrackTitle !== undefined) p.featuredTrackTitle = String(featuredTrackTitle).trim().slice(0, 90);
  if (featuredTrackUrl !== undefined) {
    const trimmed = String(featuredTrackUrl || "").trim();
    p.featuredTrackYtId = trimmed ? extractYouTubeVideoId(trimmed) : "";
  }
  if (links && typeof links === "object") {
    const cleanUrl = (u) => {
      const s = String(u || "").trim().slice(0, 200);
      return /^https?:\/\//i.test(s) ? s : "";
    };
    p.links = {
      instagram: cleanUrl(links.instagram),
      youtube: cleanUrl(links.youtube),
      spotify: cleanUrl(links.spotify),
      soundcloud: cleanUrl(links.soundcloud)
    };
  }
  p.updatedAt = new Date().toISOString();
  profiles[p.id] = p;
  writeProfiles(profiles);
  res.json({ ok: true, profile: formatPublicProfile(p, req.user.id) });
});

app.post("/api/profiles/:id/follow", requireAuth, (req, res) => {
  const profiles = readProfiles();
  const target = profiles[req.params.id];
  if (!target) return res.status(404).json({ error: "Profile not found" });
  if (target.id === req.user.id) return res.status(400).json({ error: "You cannot follow yourself" });
  target.followers = Array.isArray(target.followers) ? target.followers : [];
  const idx = target.followers.indexOf(req.user.id);
  if (idx >= 0) target.followers.splice(idx, 1);
  else target.followers.push(req.user.id);
  profiles[target.id] = target;
  writeProfiles(profiles);
  res.json({ ok: true, profile: formatPublicProfile(target, req.user.id) });
});

app.post("/api/profiles/:id/cosign", requireAuth, (req, res) => {
  const profiles = readProfiles();
  const target = profiles[req.params.id];
  if (!target) return res.status(404).json({ error: "Profile not found" });
  target.cosigns = Array.isArray(target.cosigns) ? target.cosigns : [];
  const idx = target.cosigns.indexOf(req.user.id);
  if (idx >= 0) target.cosigns.splice(idx, 1);
  else target.cosigns.push(req.user.id);
  profiles[target.id] = target;
  writeProfiles(profiles);
  res.json({ ok: true, profile: formatPublicProfile(target, req.user.id) });
});

app.post("/api/profiles/:id/wall", requireAuth, (req, res) => {
  const profiles = readProfiles();
  const target = profiles[req.params.id];
  if (!target) return res.status(404).json({ error: "Profile not found" });
  const text = String(req.body?.text || "").trim().slice(0, 400);
  if (text.length < 2) return res.status(400).json({ error: "Comment is too short" });
  const authorProfile = ensureUserProfile(req.user);
  target.wall = Array.isArray(target.wall) ? target.wall : [];
  target.wall.unshift({
    id: `w-${Date.now().toString(36)}`,
    authorId: req.user.id,
    authorName: authorProfile?.name || req.user.name,
    authorHandle: authorProfile?.handle || "",
    authorPicture: authorProfile?.picture || req.user.picture || "",
    text,
    createdAt: new Date().toISOString()
  });
  target.wall = target.wall.slice(0, 50);
  profiles[target.id] = target;
  writeProfiles(profiles);
  res.json({ ok: true, profile: formatPublicProfile(target, req.user.id) });
});

app.post("/api/profiles/me/submit-radio", requireAuth, (req, res) => {
  const p = ensureUserProfile(req.user);
  if (!p || !p.featuredTrackYtId) {
    return res.status(400).json({ error: "Add a Featured YouTube Track on your Artist Profile first." });
  }
  const reports = readReports();
  reports.unshift({
    id: `rpt-${Date.now().toString(36)}`,
    type: "app_issue",
    category: "📻 Artist Radio Submission",
    targetUser: `@${p.handle}`,
    details: `Artist ${p.name} (@${p.handle}, ${p.city || "Local"}) submitted track "${p.featuredTrackTitle || "Featured Track"}" — https://youtu.be/${p.featuredTrackYtId}`,
    contactEmail: req.user.email || "",
    reporterName: p.name,
    pageUrl: `/?profile=@${p.handle}`,
    status: "open",
    createdAt: new Date().toISOString()
  });
  writeReports(reports);
  res.json({ ok: true });
});

app.post("/api/admin/radio/stations", requireOwnerAdmin, async (req, res) => {
  try {
    const { url, playlistId: rawId, name, icon, vibe, region, sub } = req.body || {};
    const playlistId = extractYouTubePlaylistId(url || rawId || "");
    if (!playlistId) {
      return res.status(400).json({ error: "Valid YouTube playlist URL (?list=...) or playlist ID required." });
    }
    const { playlistTitle, tracks } = await fetchYouTubePlaylistTracks(playlistId);
    const custom = readCustomRadioStations();
    const cleanRegion = String(region || "ALL").trim().toUpperCase();
    const cleanSub = String(sub || "ALL").trim().toUpperCase().slice(0, 32);
    const newStation = {
      id: `yt-${Date.now().toString(36)}`,
      name: (name || playlistTitle || "Custom YouTube FM").trim().slice(0, 48),
      icon: (icon || "🎧").trim().slice(0, 4),
      vibe: (vibe || "Official BEEF WIRE YouTube Station").trim().slice(0, 80),
      region: cleanRegion,
      sub: cleanSub,
      playlistId,
      tracks,
      createdAt: new Date().toISOString()
    };
    const updated = [newStation, ...custom.filter(s => s.playlistId !== playlistId)];
    writeCustomRadioStations(updated);
    res.json({ ok: true, station: newStation });
  } catch (err) {
    res.status(500).json({ error: "Failed to save official station", details: err.message });
  }
});

app.delete("/api/admin/radio/stations/:id", requireOwnerAdmin, (req, res) => {
  const custom = readCustomRadioStations();
  const filtered = custom.filter(s => s.id !== req.params.id);
  if (filtered.length === custom.length) return res.status(404).json({ error: "Station not found" });
  writeCustomRadioStations(filtered);
  res.json({ ok: true });
});

app.get("/api/radio/playlist", async (req, res) => {
  try {
    if (!feedCache.items.length) await fetchLiveFeeds(false);
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    const stationId = String(req.query.station || "all-cities-fm").trim();
    const directPlaylistId = extractYouTubePlaylistId(req.query.playlistId || "");
    const region = String(req.query.region || "ALL").trim().toUpperCase();
    const sub = String(req.query.sub || "ALL").trim().toUpperCase();
    const hour = new Date().getHours();
    const timeVibe = hour < 11 ? "MORNING GRIND" : hour < 16 ? "MIDDAY HEAT" : hour < 21 ? "AFTERNOON DRIVE" : "LATE NIGHT TRAP & DRILL";

    let stationName = `BEEF WIRE 24/7 FM — ${timeVibe}`;
    let stationVibe = timeVibe;
    let sourceTracks = [];
    let fallbackPlaylistId = "";

    const customTracks = readCustomRadioTracks();
    const customStations = readCustomRadioStations();

    const ALL_POOL_TRACKS = [];
    const seenIds = new Set();
    for (const tr of customTracks) {
      if (tr.ytId && !seenIds.has(tr.ytId)) {
        seenIds.add(tr.ytId);
        ALL_POOL_TRACKS.push(tr);
      }
    }
    for (const st of customStations) {
      for (const tr of (st.tracks || [])) {
        if (tr.ytId && !seenIds.has(tr.ytId)) {
          seenIds.add(tr.ytId);
          ALL_POOL_TRACKS.push({ ...tr, region: st.region || "ALL", sub: st.sub || "ALL", tag: tr.tag || st.name });
        }
      }
    }
    for (const st of RADIO_STATIONS_BUILTIN) {
      for (const tr of st.tracks) {
        if (!seenIds.has(tr.ytId)) {
          seenIds.add(tr.ytId);
          ALL_POOL_TRACKS.push(tr);
        }
      }
    }

    const REGION_KEYWORDS = {
      SOUTH: ["ATLANTA", "ATL", "HOUSTON", "MEMPHIS", "BATON ROUGE", "SOUTH", "FLORIDA"],
      EAST: ["NEW YORK", "NY DRILL", "BRONX", "BROOKLYN", "QUEENS", "STATEN ISLAND", "NYC", "G-UNIT", "EAST"],
      MIDWEST: ["CHICAGO", "DETROIT", "MIDWEST"],
      WEST: ["WEST COAST", "LA", "COMPTON", "BAY", "90S CLASSIC", "DRAKE BEEF", "WEST"],
      GLOBAL: ["UK DRILL", "TORONTO", "KENDRICK BEEF", "GLOBAL"],
      LOCAL: ["LOCAL", "UNDERGROUND", "INDIE"]
    };

    if (directPlaylistId) {
      const resolved = await fetchYouTubePlaylistTracks(directPlaylistId);
      stationName = resolved.playlistTitle || "Custom YouTube FM";
      stationVibe = "YOUTUBE PLAYLIST STATION";
      sourceTracks = resolved.tracks;
      fallbackPlaylistId = directPlaylistId;
    } else if (region !== "ALL" && REGION_KEYWORDS[region]) {
      const kws = sub !== "ALL" ? [sub] : REGION_KEYWORDS[region];
      const matched = ALL_POOL_TRACKS.filter(t => {
        if (region === "LOCAL" && t.isLocal) {
          if (sub === "ALL") return true;
          return `${t.sub || ""} ${t.tag || ""} ${t.artist || ""}`.toUpperCase().includes(sub);
        }
        if (t.region && String(t.region).toUpperCase() === region) {
          if (sub === "ALL") return true;
          return `${t.sub || ""} ${t.tag || ""}`.toUpperCase().includes(sub);
        }
        const hay = `${t.tag || ""} ${t.sub || ""} ${t.artist || ""} ${t.title || ""}`.toUpperCase();
        return kws.some(k => hay.includes(k));
      });
      sourceTracks = matched.length ? matched : ALL_POOL_TRACKS;
      stationName = sub !== "ALL" ? `📍 ${region} FM — ${sub}` : `📍 ${region} REGIONAL FM`;
      stationVibe = `LIVE REGIONAL BROADCAST // ${sub !== "ALL" ? sub : region}`;
    } else {
      const builtin = RADIO_STATIONS_BUILTIN.find(s => s.id === stationId);
      const custom = customStations.find(s => s.id === stationId);
      if (custom) {
        stationName = `${custom.icon || "🎧"} ${custom.name}`;
        stationVibe = custom.vibe || "OFFICIAL YOUTUBE STATION";
        fallbackPlaylistId = custom.playlistId || "";
        const liveYT = custom.playlistId ? await fetchYouTubePlaylistTracks(custom.playlistId) : { tracks: [] };
        sourceTracks = liveYT.tracks.length ? liveYT.tracks : (custom.tracks || []);
      } else {
        const chosen = builtin || RADIO_STATIONS_BUILTIN[0];
        stationName = `${chosen.icon} ${chosen.name}`;
        stationVibe = chosen.vibe;
        const linkedPlaylists = {
          "main-fm": "PL7RVQ8CE5R8jU9r7jchtkNhde9Vy0uAE9",
          "drill-fm": "PL1naRLRKYPMHQv-uVyjIFtdHsJ31dSmmg",
          "south-trap": "PLSmGb1TO3MjRxYKBZ5-YX-AUho4myY7NY"
        };
        let extraTracks = [];
        if (linkedPlaylists[chosen.id] && (process.env.YOUTUBE_API_KEY || "").trim()) {
          const liveExtra = await fetchYouTubePlaylistTracks(linkedPlaylists[chosen.id]);
          extraTracks = liveExtra.tracks || [];
        }
        const combined = chosen.id === "main-fm" ? [...customTracks, ...chosen.tracks, ...extraTracks] : [...chosen.tracks, ...extraTracks];
        const deduped = [];
        const seenTrackIds = new Set();
        for (const t of combined) {
          if (t && t.ytId && !seenTrackIds.has(t.ytId)) {
            seenTrackIds.add(t.ytId);
            deduped.push(t);
          }
        }
        sourceTracks = deduped;
      }
    }

    let queue = [];
    if (sourceTracks.length) {
      const shuffled = fisherYatesShuffle(sourceTracks);
      queue = shuffled.map((track, idx) => ({
        id: `track-${Date.now()}-${idx}-${track.ytId}`,
        customTrackId: track.id || null,
        isLocal: Boolean(track.isLocal),
        type: "youtube",
        ytId: track.ytId,
        badge: track.isLocal ? `📍 LOCAL ARTIST • ${track.sub && track.sub !== "ALL" ? track.sub : "INDIE"}` : `🎵 ${track.tag || "LIVE FM"}`,
        origin: track.origin || "",
        genre: track.genre || "",
        cats: Array.isArray(track.cats) ? track.cats : [],
        title: track.artist && !track.title.toLowerCase().includes(track.artist.toLowerCase())
          ? `${track.artist} — ${track.title}`
          : track.title,
        subtitle: `${stationName} // ${stationVibe}`
      }));
    } else if (fallbackPlaylistId) {
      queue = [{
        id: `ytpl-${fallbackPlaylistId}`,
        type: "youtube_playlist",
        playlistId: fallbackPlaylistId,
        badge: "📺 YT PLAYLIST",
        title: `${stationName} (Live YouTube Playlist)`,
        subtitle: `Streaming directly from YouTube Playlist // ${stationVibe}`
      }];
    }

    res.json({
      stationId: directPlaylistId ? `yt-${directPlaylistId}` : stationId,
      station: stationName,
      vibe: stationVibe,
      updatedAt: new Date().toISOString(),
      queue
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to build radio playlist", details: err.message });
  }
});

// ==================== REAL-TIME YOUTUBE WEBSUB WEBHOOKS ====================
const PUBLIC_URL = (process.env.PUBLIC_URL || "").replace(/\/+$/, "");
let websubStatus = { enabled: Boolean(PUBLIC_URL), publicUrl: PUBLIC_URL || null, lastSubscribedAt: null, channels: [] };

// 1. Verification challenge from YouTube PubSubHubbub hub
app.get("/api/webhooks/youtube", (req, res) => {
  const challenge = req.query["hub.challenge"];
  if (challenge) {
    console.log(`[WebSub] Verified YouTube subscription for topic: ${req.query["hub.topic"]}`);
    return res.status(200).type("text/plain").send(challenge);
  }
  res.status(400).send("Missing hub.challenge");
});

// 2. Instant push notification when a podcaster publishes a new video
app.post(
  "/api/webhooks/youtube",
  express.text({ type: ["application/atom+xml", "application/xml", "text/xml", "*/*"], limit: "1mb" }),
  async (req, res) => {
    res.status(204).end(); // Acknowledge YouTube immediately
    try {
      const xml = typeof req.body === "string" ? req.body : "";
      if (!xml.includes("<entry>")) return;
      const parsed = await parser.parseString(xml);
      for (const item of parsed.items || []) {
        const videoId = (item.id || "").replace("yt:video:", "") || (item.link || "").split("v=")[1] || "";
        if (!videoId) continue;
        const source = item.author || parsed.title || "Podcast Upload";
        const title = item.title || "New Podcast Upload";
        const cls = classifyArticle(title, "");
        const pubDate = item.isoDate || item.pubDate || new Date().toISOString();

        const newVideo = {
          id: videoId,
          tag: cls.category === "HIP-HOP WIRE" ? "LIVE DROP" : cls.category,
          source,
          title,
          summary: `Instant WebSub push from ${source} (${new Date(pubDate).toLocaleTimeString()}).`,
          pubDate
        };

        // Prepend to Video Wall cache (deduplicated)
        videoCache.videos = [newVideo, ...videoCache.videos.filter(v => v.id !== videoId)].slice(0, 20);
        videoCache.updatedAt = Date.now();
        broadcastLiveEvent("video_update", { video: newVideo });

        // Also prepend to Live News Wire cache
        const wireItem = {
          id: `yt-${videoId}`,
          source: `${source} (YouTube Live)`,
          title,
          link: `https://www.youtube.com/watch?v=${videoId}`,
          image: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          pubDate,
          snippet: newVideo.summary,
          ...cls
        };
        feedCache.items = [wireItem, ...feedCache.items.filter(i => i.id !== wireItem.id)].slice(0, 45);
        console.log(`[WebSub] Instant new video ingested: ${source} — ${title}`);
      }
    } catch (err) {
      console.error("[WebSub] Failed to parse push XML:", err.message);
    }
  }
);

app.get("/api/webhooks/status", (req, res) => {
  res.json(websubStatus);
});

async function subscribeYouTubeWebSub() {
  if (!PUBLIC_URL) return;
  const callbackUrl = `${PUBLIC_URL}/api/webhooks/youtube`;
  const results = [];
  for (const ch of PODCAST_CHANNELS) {
    const topicUrl = `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${ch.channelId}`;
    try {
      const body = new URLSearchParams({
        "hub.callback": callbackUrl,
        "hub.topic": topicUrl,
        "hub.verify": "async",
        "hub.mode": "subscribe"
      });
      const r = await fetch("https://pubsubhubbub.appspot.com/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString()
      });
      results.push({ name: ch.name, channelId: ch.channelId, status: r.status, ok: r.ok });
    } catch (err) {
      results.push({ name: ch.name, channelId: ch.channelId, ok: false, error: err.message });
    }
  }
  websubStatus = {
    enabled: true,
    publicUrl: PUBLIC_URL,
    callbackUrl,
    lastSubscribedAt: new Date().toISOString(),
    channels: results
  };
  console.log("[WebSub] Subscription request complete:", JSON.stringify(results));
}

if (PUBLIC_URL) {
  setTimeout(subscribeYouTubeWebSub, 4000);
  setInterval(subscribeYouTubeWebSub, 4 * 24 * 60 * 60 * 1000); // Renew lease every 4 days
}

const sessions = new Map(); // token -> { id, name, email, picture }
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";

// ==================== STORY DEEP-DIVE ENRICHMENT ====================
const deepDiveCache = new Map(); // storyId -> enriched object

async function enrichStoryDeepDive(story) {
  if (deepDiveCache.has(story.id)) return deepDiveCache.get(story.id);

  let paragraphs = (story.fullText || "")
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(p => p.length > 40);
  let heroImage = story.image || null;
  let metaDescription = "";

  // If RSS snippet is short, try a quick 3.5s fetch for OG tags + lead paragraphs
  if (paragraphs.length < 2 && story.link && story.link.startsWith("http")) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3500);
      const res = await fetch(story.link, {
        signal: ctrl.signal,
        headers: { "User-Agent": "Mozilla/5.0 (compatible; BeefWireBot/1.0)" }
      });
      clearTimeout(timer);
      if (res.ok) {
        const html = await res.text();
        const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
          || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
        if (!heroImage && ogImg) heroImage = ogImg[1];

        const ogDesc = html.match(/<meta[^>]+(?:property=["']og:description["']|name=["']description["'])[^>]+content=["']([^"']+)["']/i);
        if (ogDesc) metaDescription = ogDesc[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

        const pMatches = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
          .map(m => m[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&#8217;/g, "'").replace(/&quot;|&#8220;|&#8221;/g, '"').replace(/\s+/g, " ").trim())
          .filter(t => t.length > 75 && !/cookie|subscribe|privacy policy|all rights reserved|sign up/i.test(t))
          .slice(0, 5);
        if (pMatches.length > paragraphs.length) paragraphs = pMatches;
      }
    } catch {}
  }

  if (paragraphs.length === 0) {
    paragraphs = [metaDescription || story.snippet || story.title];
  }

  // Match related beef dossiers & roster profiles
  const store = readStore();
  const hay = `${story.title} ${paragraphs.join(" ")}`.toLowerCase();

  const relatedBeefs = (store.beefs || []).filter(b => {
    const names = [b.artistA, b.artistB]
      .flatMap(n => n.split(/&|,|\(|\)|vs\.?/i))
      .map(s => s.trim().toLowerCase())
      .filter(s => s.length >= 3 && !["the", "and", "camp", "rivals", "otf", "300"].includes(s));
    return names.some(n => hay.includes(n));
  }).slice(0, 4).map(b => ({
    id: b.id,
    artistA: b.artistA,
    artistB: b.artistB,
    status: b.status,
    era: b.era,
    startDate: b.startDate,
    endDate: b.endDate,
    summary: b.summary,
    courtStatus: b.courtStatus || null
  }));

  const relatedProfiles = (store.profiles || []).filter(p => {
    const clean = p.name.split("(")[0].split("&")[0].trim().toLowerCase();
    return clean.length >= 3 && hay.includes(clean);
  }).slice(0, 6);

  const enriched = {
    ...story,
    image: heroImage,
    metaDescription,
    paragraphs,
    readMinutes: Math.max(1, Math.ceil(paragraphs.join(" ").split(/\s+/).length / 180)),
    relatedBeefs,
    relatedProfiles
  };

  deepDiveCache.set(story.id, enriched);
  return enriched;
}

app.get("/api/stories/:storyId", async (req, res) => {
  try {
    if (!feedCache.items.length) await fetchLiveFeeds(false);
    const story = feedCache.items.find(i => i.id === req.params.storyId);
    if (!story) return res.status(404).json({ error: "Story not found in current wire" });
    const enriched = await enrichStoryDeepDive(story);
    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: "Failed to load story deep dive", details: err.message });
  }
});

const OWNER_ADMIN_EMAIL = "anthonypatejr@gmail.com";

const SESSION_TTL_MS = Math.max(1, Number(process.env.SESSION_TTL_HOURS || 24 * 14)) * 60 * 60 * 1000; // Default: 14 days
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.createHash("sha256").update(`beefwire-session-v1:${GOOGLE_CLIENT_ID || OWNER_ADMIN_EMAIL}`).digest("hex");
const revokedSessionTokens = new Set();

function signSessionToken(user) {
  const now = Date.now();
  const exp = now + SESSION_TTL_MS;
  const payloadObj = {
    id: user.id,
    name: user.name,
    email: user.email,
    picture: user.picture || "",
    iat: now,
    exp
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(payloadB64).digest("base64url");
  const token = `${payloadB64}.${sig}`;
  sessions.set(token, { ...user, isAdmin: isOwnerAdmin(user), expiresAt: exp });
  return { token, expiresAt: exp };
}

function verifySessionToken(token) {
  if (!token || revokedSessionTokens.has(token)) return null;
  const parts = String(token).split(".");
  if (parts.length === 2) {
    const [payloadB64, sig] = parts;
    const expected = crypto.createHmac("sha256", SESSION_SECRET).update(payloadB64).digest("base64url");
    if (sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      try {
        const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
        if (!parsed.exp || Date.now() >= Number(parsed.exp)) {
          sessions.delete(token);
          return null;
        }
        const user = {
          id: parsed.id,
          name: parsed.name,
          email: parsed.email,
          picture: parsed.picture || "",
          isAdmin: isOwnerAdmin(parsed),
          expiresAt: Number(parsed.exp)
        };
        return user;
      } catch {
        return null;
      }
    }
    return null;
  }
  const legacy = sessions.get(token) || null;
  if (!legacy) return null;
  if (legacy.expiresAt && Date.now() >= legacy.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return { ...legacy, isAdmin: isOwnerAdmin(legacy) };
}

function isOwnerAdmin(user) {
  return Boolean(user && user.email && String(user.email).trim().toLowerCase() === OWNER_ADMIN_EMAIL);
}

function getAuthUser(req) {
  const hdr = req.headers.authorization || "";
  const token = hdr.startsWith("Bearer ") ? hdr.slice(7).trim() : "";
  return verifySessionToken(token);
}

function requireAuth(req, res, next) {
  const user = getAuthUser(req);
  if (!user) return res.status(401).json({ error: "Sign in with Google required" });
  req.user = user;
  next();
}

function requireOwnerAdmin(req, res, next) {
  const user = getAuthUser(req);
  if (!user) return res.status(401).json({ error: "Sign in required" });
  if (!isOwnerAdmin(user)) {
    return res.status(403).json({ error: "Owner admin permission required" });
  }
  req.user = user;
  next();
}

// ==================== BRANDED EMAIL ENGINE (RESEND) ====================
function getPublicSiteUrl() {
  return (process.env.SITE_URL || "https://beefwire.live").replace(/\/+$/, "");
}

function getEmailFromAddress() {
  return process.env.EMAIL_FROM || process.env.RESEND_FROM_EMAIL || "BEEF WIRE <onboarding@resend.dev>";
}

function buildBrandedEmail({
  eyebrow = "BEEF WIRE // CULTURE MEETS CONTEXT",
  heading = "Welcome to BEEF WIRE",
  bodyHtml = "",
  ctaLabel = "Open BEEF WIRE →",
  ctaUrl = "",
  secondaryCtaLabel = "",
  secondaryCtaUrl = "",
  footerNote = "You received this email from BEEF WIRE — Live Hip-Hop News, Court Dockets & 24/7 FM Radio."
} = {}) {
  const base = getPublicSiteUrl();
  const primaryHref = ctaUrl || base;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;padding:0;background:#07070a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f4f4f5;">
  <div style="max-width:600px;margin:0 auto;padding:28px 16px;">
    <div style="background:linear-gradient(155deg,#18090c 0%,#0d0e14 55%,#14110a 100%);border:1px solid rgba(229,9,20,0.45);border-radius:18px;overflow:hidden;box-shadow:0 18px 42px rgba(0,0,0,0.6);">
      <div style="padding:20px 24px;border-bottom:1px solid rgba(255,255,255,0.08);background:rgba(229,9,20,0.12);">
        <div style="font-size:11px;font-weight:800;letter-spacing:0.14em;color:#D4AF37;text-transform:uppercase;">${eyebrow}</div>
        <div style="font-size:24px;font-weight:900;letter-spacing:0.04em;color:#ffffff;margin-top:4px;">🎙️ BEEF <span style="color:#E50914;">WIRE</span></div>
      </div>
      <div style="padding:24px;">
        <h1 style="margin:0 0 12px;font-size:22px;line-height:1.25;color:#ffffff;">${heading}</h1>
        <div style="font-size:14.5px;line-height:1.65;color:#d4d4d8;">${bodyHtml}</div>
        <div style="margin-top:22px;">
          <a href="${primaryHref}" style="display:inline-block;padding:12px 20px;background:#E50914;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:800;font-size:13.5px;letter-spacing:0.03em;">${ctaLabel}</a>
          ${secondaryCtaLabel && secondaryCtaUrl ? `<a href="${secondaryCtaUrl}" style="display:inline-block;margin-left:10px;padding:12px 18px;background:rgba(212,175,55,0.14);border:1px solid rgba(212,175,55,0.55);color:#D4AF37;text-decoration:none;border-radius:10px;font-weight:800;font-size:13px;">${secondaryCtaLabel}</a>` : ""}
        </div>
      </div>
      <div style="padding:16px 24px;background:rgba(0,0,0,0.35);border-top:1px solid rgba(255,255,255,0.08);font-size:11.5px;line-height:1.5;color:#a1a1aa;">
        ${footerNote}
      </div>
    </div>
  </div>
</body>
</html>`;
}

async function sendResendEmail({ to, subject, html, replyTo }) {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  if (!apiKey || !to) return { ok: false, skipped: true, reason: "RESEND_API_KEY not configured" };
  const payload = {
    from: getEmailFromAddress(),
    to: Array.isArray(to) ? to : [to],
    subject,
    html
  };
  if (replyTo) payload.reply_to = replyTo;
  const resp = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return { ok: resp.ok, status: resp.status };
}

async function sendBrandedWelcomeEmail(user, { isFirstLogin = false } = {}) {
  const email = String(user?.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, skipped: true };

  // Throttle returning sign-in emails to at most once every 24h per user
  const store = readStore();
  if (!store.welcomeEmailSentAt || typeof store.welcomeEmailSentAt !== "object") {
    store.welcomeEmailSentAt = {};
  }
  const lastSent = Number(store.welcomeEmailSentAt[email] || 0);
  const now = Date.now();
  if (!isFirstLogin && lastSent && now - lastSent < 24 * 60 * 60 * 1000) {
    return { ok: true, skipped: true, reason: "throttled" };
  }

  const base = getPublicSiteUrl();
  const firstName = escapeMeta(String(user?.name || "Fam").trim().split(/\s+/)[0] || "Fam");
  const subject = isFirstLogin
    ? `🔥 Welcome to BEEF WIRE, ${firstName}!`
    : `🎙️ Welcome back to BEEF WIRE, ${firstName}`;
  const html = buildBrandedEmail({
    eyebrow: isFirstLogin ? "NEW MEMBER // LOCKED IN" : "MEMBER SIGN-IN // LIVE WIRE",
    heading: isFirstLogin ? `Welcome to BEEF WIRE, ${firstName}!` : `Good to see you back, ${firstName}.`,
    bodyHtml: isFirstLogin
      ? `<p style="margin:0 0 12px;">Your BEEF WIRE account is live. You now have full access to:</p>
         <ul style="margin:0 0 12px;padding-left:18px;color:#e4e4e7;">
           <li style="margin-bottom:6px;"><strong>🔥 Breaking Wire &amp; Court Watch</strong> — real-time hip-hop rivalries, dockets, and deep dives.</li>
           <li style="margin-bottom:6px;"><strong>📻 24/7 BEEF WIRE FM</strong> — nonstop hip-hop radio, live DJ drops, and song requests.</li>
           <li style="margin-bottom:6px;"><strong>💰 Contributor Earn Portal</strong> — get paid cash bounties for verified scoops and receipts.</li>
         </ul>
         <p style="margin:0;">Want top headlines and court updates in your inbox? Subscribe to <strong>The Wire Brief</strong> right on the front page.</p>`
      : `<p style="margin:0 0 12px;">You just signed in to <strong>BEEF WIRE</strong>. Fresh breaking headlines, active rivalries, and 24/7 radio are live right now.</p>
         <p style="margin:0;color:#a1a1aa;font-size:13px;">If this wasn't you, you can sign out from your account menu anytime.</p>`,
    ctaLabel: "Open BEEF WIRE →",
    ctaUrl: base,
    secondaryCtaLabel: "💰 Earn With Us",
    secondaryCtaUrl: `${base}/earn`
  });

  const result = await sendResendEmail({ to: email, subject, html });
  if (result.ok) {
    store.welcomeEmailSentAt[email] = now;
    writeStore(store);
  }
  return result;
}

// ==================== AUTH ROUTES ====================
app.get("/api/auth/config", (req, res) => {
  res.json({ googleClientId: GOOGLE_CLIENT_ID || null, sessionTtlMs: SESSION_TTL_MS });
});

app.get("/api/auth/me", (req, res) => {
  const user = getAuthUser(req);
  res.json({ user, expiresAt: user?.expiresAt || null });
});

app.post("/api/auth/google", async (req, res) => {
  try {
    const { credential } = req.body;
    if (!credential) return res.status(400).json({ error: "Missing Google credential" });
    const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!verifyRes.ok) return res.status(401).json({ error: "Invalid Google token" });
    const payload = await verifyRes.json();
    if (GOOGLE_CLIENT_ID && payload.aud !== GOOGLE_CLIENT_ID) {
      return res.status(401).json({ error: "Token audience mismatch" });
    }
    const baseUser = {
      id: payload.sub,
      name: payload.name || payload.email,
      email: payload.email,
      picture: payload.picture || ""
    };
    const user = { ...baseUser, isAdmin: isOwnerAdmin(baseUser) };
    const prof = ensureUserProfile(user);
    const { token, expiresAt } = signSessionToken(user);
    const isFirstLogin = Boolean(prof?._isNew);
    sendBrandedWelcomeEmail(user, { isFirstLogin }).catch(() => {});
    res.json({ token, user: { ...user, expiresAt }, expiresAt, isFirstLogin });
  } catch (err) {
    res.status(500).json({ error: "Google auth failed", details: err.message });
  }
});

// Local preview fallback when GOOGLE_CLIENT_ID is not yet configured
app.post("/api/auth/demo", (req, res) => {
  if (GOOGLE_CLIENT_ID) {
    return res.status(403).json({ error: "Use Google Sign-In" });
  }
  const { name, email } = req.body || {};
  const displayName = (name || "HipHop Fan").trim().slice(0, 40);
  const userEmail = (email || `${displayName.toLowerCase().replace(/[^a-z0-9]/g, "")}@gmail.com`).trim();
  const baseUser = {
    id: "demo-" + crypto.createHash("md5").update(userEmail).digest("hex").slice(0, 10),
    name: displayName,
    email: userEmail,
    picture: `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=dc2626&color=fff&bold=true`
  };
  const user = { ...baseUser, isAdmin: isOwnerAdmin(baseUser) };
  const prof = ensureUserProfile(user);
  const { token, expiresAt } = signSessionToken(user);
  const isFirstLogin = Boolean(prof?._isNew);
  sendBrandedWelcomeEmail(user, { isFirstLogin }).catch(() => {});
  res.json({ token, user: { ...user, expiresAt }, expiresAt, isFirstLogin });
});

app.post("/api/auth/logout", (req, res) => {
  const hdr = req.headers.authorization || "";
  const token = hdr.startsWith("Bearer ") ? hdr.slice(7).trim() : "";
  if (token) {
    sessions.delete(token);
    revokedSessionTokens.add(token);
  }
  res.json({ ok: true });
});

// ==================== OWNER ADMIN & SOCIAL STUDIO ROUTES (anthonypatejr@gmail.com ONLY) ====================
let siteBroadcastBanner = null;

app.get("/api/broadcast", (req, res) => {
  res.json({ broadcast: siteBroadcastBanner });
});

app.post("/api/admin/broadcast", requireOwnerAdmin, (req, res) => {
  const { message, link, active } = req.body || {};
  if (active === false || !(message || "").trim()) {
    siteBroadcastBanner = null;
    return res.json({ ok: true, broadcast: null });
  }
  siteBroadcastBanner = {
    message: String(message).trim().slice(0, 220),
    link: (link || "").trim().slice(0, 300),
    updatedAt: new Date().toISOString()
  };
  res.json({ ok: true, broadcast: siteBroadcastBanner });
});

app.get("/api/admin/overview", requireOwnerAdmin, (req, res) => {
  const store = readStore();
  res.json({
    adminEmail: OWNER_ADMIN_EMAIL,
    articlesCount: readExtendedArticles().length,
    beefsCount: (store.beefs || []).length,
    rumorsCount: (store.rumors || []).length,
    liveStoriesCount: (feedCache.items || []).length,
    videosCount: (videoCache.videos || []).length,
    activeSessions: sessions.size,
    facebookReady: Boolean((process.env.FB_PAGE_ID || "").trim() && (process.env.FB_PAGE_ACCESS_TOKEN || "").trim()),
    aiProvider: (process.env.GEMINI_API_KEY || "").trim()
      ? "gemini"
      : (process.env.OPENAI_API_KEY || "").trim()
        ? "openai"
        : "multi-source-synthesizer",
    checker: newsCheckerStatus,
    broadcast: siteBroadcastBanner
  });
});

app.post("/api/admin/send-welcome-all", requireOwnerAdmin, async (req, res) => {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(400).json({ error: "RESEND_API_KEY is not configured on this server." });
  }
  const force = Boolean(req.body?.force);
  const includeSubscribers = Boolean(req.body?.includeSubscribers);
  const store = readStore();
  if (!store.welcomeEmailSentAt || typeof store.welcomeEmailSentAt !== "object") {
    store.welcomeEmailSentAt = {};
  }

  const recipients = new Map();
  for (const prof of store.profiles || []) {
    const email = String(prof?.email || "").trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      recipients.set(email, { email, name: prof.displayName || prof.name || "Fam" });
    }
  }
  if (includeSubscribers) {
    for (const sub of store.subscribers || []) {
      if (sub?.unsubscribedAt) continue;
      const email = String(sub?.email || "").trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !recipients.has(email)) {
        recipients.set(email, { email, name: sub.name || "Fam" });
      }
    }
  }

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  for (const user of recipients.values()) {
    if (!force && store.welcomeEmailSentAt[user.email]) {
      skipped++;
      continue;
    }
    try {
      const r = await sendBrandedWelcomeEmail(user, { isFirstLogin: true });
      if (r.ok && !r.skipped) sent++;
      else if (r.skipped) skipped++;
      else failed++;
    } catch {
      failed++;
    }
  }

  res.json({
    ok: true,
    sent,
    skipped,
    failed,
    total: recipients.size
  });
});

app.post("/api/admin/articles/generate", requireOwnerAdmin, async (req, res) => {
  try {
    const { topic, sourceUrl, category, tone, length, pinFeatured } = req.body || {};
    const result = await generateIndependentArticle(true, {
      topic,
      sourceUrl,
      category,
      tone,
      length,
      pinFeatured
    });
    res.json({ ok: true, articles: result.articles, created: result.created });
  } catch (err) {
    res.status(500).json({ error: "Admin article generation failed", details: err.message });
  }
});

app.patch("/api/admin/articles/:id/pin", requireOwnerAdmin, (req, res) => {
  const articles = readExtendedArticles();
  const idx = articles.findIndex(a => a.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: "Article not found" });
  const [item] = articles.splice(idx, 1);
  item.featured = true;
  articles.unshift(item);
  writeExtendedArticles(articles);
  res.json({ ok: true, articles, pinned: item });
});

app.delete("/api/admin/articles/:id", requireOwnerAdmin, (req, res) => {
  const articles = readExtendedArticles();
  const filtered = articles.filter(a => a.id !== req.params.id);
  if (filtered.length === articles.length) return res.status(404).json({ error: "Article not found" });
  writeExtendedArticles(filtered);
  res.json({ ok: true, articles: filtered });
});

app.post("/api/admin/checker/run", requireOwnerAdmin, async (req, res) => {
  try {
    const status = await runNewsSourceChecker();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: "News checker failed", details: err.message });
  }
});

function buildFallbackSocialPosts({ kind, title, summary, tag, url, tone, customCta }) {
  const cleanTitle = (title || "Breaking Hip-Hop Update").trim();
  const cleanSummary = (summary || "").trim().slice(0, 260);
  const siteLink = url || (process.env.SITE_URL || "https://beefwire.live");
  const cleanTag = (tag || "HipHop").replace(/[^a-zA-Z0-9]/g, "");
  const hashtags = `#BeefWire #HipHopNews #RapBeef #DrillScene ${cleanTag ? "#" + cleanTag : ""} #HipHop2026`.trim();
  const cta = (customCta || "Full breakdown & receipts live now on BEEF WIRE 🔥👇").trim();

  const toneHooks = {
    "Breaking News": "🚨 BREAKING ON BEEF WIRE:",
    "Viral / Hype": "🔥 THIS JUST BLEW UP THE TIMELINE:",
    "Debate Starter": "🗣️ BE HONEST — WHO'S RIGHT HERE?",
    "Editorial / Clean": "📰 EXTENDED DOSSIER:"
  };
  const hook = toneHooks[tone] || toneHooks["Breaking News"];

  return {
    instagram: `${hook}\n\n${cleanTitle}\n\n${cleanSummary}\n\n${cta}\n🔗 Link in bio (${siteLink})\n\nDrop your take in the comments 👇\n\n${hashtags}`,
    x: `${hook} ${cleanTitle}\n\n${cleanSummary.slice(0, 115)}${cleanSummary.length > 115 ? "…" : ""}\n\n${cta}\n${siteLink}\n\n#BeefWire #HipHopNews`,
    tiktok: `[0-3s HOOK ON SCREEN]: "${cleanTitle.toUpperCase()}"\n\n[VOICEOVER]: Yo, tap in real quick because hip-hop Twitter is going crazy over this. ${cleanTitle}. ${cleanSummary}\n\n[MID-CLIP B-ROLL]: Show headline overlay + key receipts from BEEF WIRE.\n\n[OUTRO CTA]: Who side are you on? Drop it in the comments and hit the link in bio for the full breakdown on BEEF WIRE.\n\nCAPTION: ${cleanTitle} 👀🔥 ${hashtags}`,
    facebook: `${hook} ${cleanTitle}\n\n${cleanSummary}\n\n${cta}\nRead & watch the full coverage on BEEF WIRE: ${siteLink}\n\nWhat's your honest take on this situation? Sound off below 👇\n\n${hashtags}`,
    youtube: `🔥 ${cleanTitle}\n\n${cleanSummary}\n\nPOLL QUESTION: Who's taking the W in this situation?\n• Option 1: Side A / Artist\n• Option 2: Side B / Counter-Response\n• Option 3: Both sides are doing it for clout\n• Option 4: Waiting on more receipts\n\n${cta} ${siteLink}`,
    hashtags
  };
}

app.post("/api/admin/social/compose", requireOwnerAdmin, async (req, res) => {
  const { kind = "article", title = "", summary = "", tag = "", url = "", tone = "Breaking News", customCta = "" } = req.body || {};
  const fallback = buildFallbackSocialPosts({ kind, title, summary, tag, url, tone, customCta });
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const openaiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (!geminiKey && !openaiKey) {
    return res.json({ ok: true, provider: "smart-template", posts: fallback });
  }

  const targetLink = url || "https://beefwire.live";
  const prompt = `You are the Social Media Director for BEEF WIRE (hip-hop beefs, drill scene & court docket media brand).
Turn this ${kind} into platform-optimized social media posts in the requested tone ("${tone}").
Title: ${title}
Summary: ${summary}
Tag: ${tag}
BEEF WIRE Link: ${targetLink}
Custom CTA: ${customCta || "Tap the link for the full BEEF WIRE dossier."}

Return ONLY valid JSON with keys: "instagram", "x", "tiktok", "facebook", "youtube", "hashtags".
- ALWAYS include the exact BEEF WIRE Link (${targetLink}) inside "x", "facebook", "youtube", and "instagram" (e.g. "Read the full story on BEEF WIRE: ${targetLink}").
- "x" must be <= 270 characters including the link.
- "tiktok" should be a short 25-second spoken script with [HOOK], [BODY], [CTA] mentioning BEEF WIRE.
- "youtube" should be a YouTube Community post with a Poll question and the BEEF WIRE link.`;

  try {
    let raw = "";
    if (geminiKey) {
      const model = (process.env.GEMINI_MODEL || "gemini-2.0-flash").trim();
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.8, responseMimeType: "application/json" }
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      }
    } else if (openaiKey) {
      const model = (process.env.OPENAI_MODEL || "gpt-4o-mini").trim();
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${openaiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0.8,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }]
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        raw = data?.choices?.[0]?.message?.content || "";
      }
    }
    if (raw) {
      const parsed = JSON.parse(raw.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/i, "").trim());
      if (parsed && parsed.instagram && parsed.x) {
        return res.json({ ok: true, provider: geminiKey ? "gemini" : "openai", posts: { ...fallback, ...parsed } });
      }
    }
  } catch (err) {
    console.error("[Social Studio AI Error]", err.message);
  }
  res.json({ ok: true, provider: "smart-template", posts: fallback });
});

app.post("/api/admin/social/publish-facebook", requireOwnerAdmin, async (req, res) => {
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const accessToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !accessToken) {
    return res.status(400).json({ error: "FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN are not configured on the server yet." });
  }
  const { message, link } = req.body || {};
  if (!(message || "").trim()) return res.status(400).json({ error: "Post message is required" });
  try {
    const params = new URLSearchParams({ message: message.trim(), access_token: accessToken });
    if (link && /^https?:\/\//i.test(link)) params.set("link", link);
    const fbRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/feed`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString()
    });
    const fbData = await fbRes.json();
    if (!fbRes.ok || fbData.error) {
      return res.status(502).json({ error: fbData?.error?.message || "Facebook publish failed" });
    }
    res.json({ ok: true, postId: fbData.id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== STORE & PROTECTED POST ROUTES ====================
app.get("/api/store", (req, res) => {
  res.json(readStore());
});

app.post("/api/beefs", requireAuth, (req, res) => {
  const store = readStore();
  const { artistA, artistB, status, startDate, endDate, headline, backstory } = req.body;
  if (!artistA || !artistB || !headline) {
    return res.status(400).json({ error: "artistA, artistB, and headline are required" });
  }
  const startYearMatch = (startDate || "").match(/\d{4}/);
  const endYearMatch = (endDate || "").match(/\d{4}/);
  const newBeef = {
    id: "custom-" + Date.now(),
    featured: false,
    era: "2020s",
    city: "Community Tip",
    artistA,
    artistB,
    region: `Posted by ${req.user.name}`,
    status: status || "ACTIVE",
    startDate: startDate || "Dec 2026",
    endDate: endDate || (status === "SQUASHED" ? "Dec 2026" : "Ongoing"),
    startYear: startYearMatch ? parseInt(startYearMatch[0]) : 2026,
    endYear: endYearMatch ? parseInt(endYearMatch[0]) : 2026,
    headline,
    summary: backstory || headline,
    backstory: backstory || headline,
    tracks: [],
    votesA: 1,
    votesB: 1,
    comments: [],
    timeline: [
      { date: startDate || "Dec 2026", tag: "ORIGIN", title: headline, detail: backstory || headline }
    ]
  };
  store.beefs.unshift(newBeef);
  writeStore(store);
  res.status(201).json(newBeef);
});

app.post("/api/rumors", requireAuth, (req, res) => {
  const store = readStore();
  const { suspect, target, heat, signal, headline, evidence } = req.body;
  if (!suspect || !target || !headline) {
    return res.status(400).json({ error: "suspect, target, and headline are required" });
  }
  const newRumor = {
    id: "rumor-" + Date.now(),
    suspect,
    target,
    heat: heat || "SUBLIMINALS",
    signal: signal || `Tip by ${req.user.name}`,
    dateSpotted: new Date().toLocaleString("en-US", { month: "short", year: "numeric" }),
    headline,
    evidence: evidence || headline,
    smokeVotes: 1,
    capVotes: 0
  };
  store.rumors.unshift(newRumor);
  writeStore(store);
  res.status(201).json(newRumor);
});

// ==================== THREADED COMMENTS (SIGNED-IN USERS ONLY) ====================
app.get("/api/beefs/:id/comments", (req, res) => {
  const store = readStore();
  const beef = store.beefs.find(b => b.id === req.params.id);
  if (!beef) return res.status(404).json({ error: "Beef not found" });
  res.json({ comments: beef.comments || [] });
});

app.post("/api/beefs/:id/comments", requireAuth, (req, res) => {
  const store = readStore();
  const beef = store.beefs.find(b => b.id === req.params.id);
  if (!beef) return res.status(404).json({ error: "Beef not found" });
  const text = (req.body.text || "").trim();
  if (!text) return res.status(400).json({ error: "Comment text is required" });
  if (!beef.comments) beef.comments = [];
  const comment = {
    id: "c-" + Date.now(),
    user: { id: req.user.id, name: req.user.name, picture: req.user.picture },
    text: text.slice(0, 800),
    createdAt: new Date().toISOString(),
    replies: []
  };
  beef.comments.unshift(comment);
  writeStore(store);
  res.status(201).json(comment);
});

app.post("/api/beefs/:id/comments/:commentId/replies", requireAuth, (req, res) => {
  const store = readStore();
  const beef = store.beefs.find(b => b.id === req.params.id);
  if (!beef) return res.status(404).json({ error: "Beef not found" });
  const comment = (beef.comments || []).find(c => c.id === req.params.commentId);
  if (!comment) return res.status(404).json({ error: "Comment not found" });
  const text = (req.body.text || "").trim();
  if (!text) return res.status(400).json({ error: "Reply text is required" });
  if (!comment.replies) comment.replies = [];
  const reply = {
    id: "r-" + Date.now(),
    user: { id: req.user.id, name: req.user.name, picture: req.user.picture },
    replyTo: req.body.replyTo || comment.user.name,
    text: text.slice(0, 600),
    createdAt: new Date().toISOString()
  };
  comment.replies.push(reply);
  writeStore(store);
  res.status(201).json(reply);
});

// ==================== NEURAL TTS AUDIO STREAMING (BEEF WIRE SIGNATURE VOICE) ====================
const BEEFWIRE_VOICE_PROFILE = {
  voice: "en-US-AndrewMultilingualNeural",
  rate: "+1%",
  pitch: "-1Hz"
};
const ttsAudioCache = new Map();
const TTS_CACHE_MAX = 60;

app.post("/api/tts", async (req, res) => {
  try {
    const rawText = String(req.body?.text || "").replace(/\s+/g, " ").trim();
    if (!rawText) return res.status(400).json({ error: "Text is required" });
    const text = rawText.slice(0, 4500);
    const profile = BEEFWIRE_VOICE_PROFILE;

    const cacheKey = crypto.createHash("sha1").update(`beefwire:${text}`).digest("hex");
    if (ttsAudioCache.has(cacheKey)) {
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.send(ttsAudioCache.get(cacheKey));
    }

    const tts = new MsEdgeTTS();
    await tts.setMetadata(profile.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(text, { rate: profile.rate, pitch: profile.pitch });

    const chunks = [];
    await new Promise((resolve, reject) => {
      audioStream.on("data", (c) => chunks.push(c));
      audioStream.on("end", resolve);
      audioStream.on("error", reject);
    });
    const mp3Buffer = Buffer.concat(chunks);
    if (!mp3Buffer.length) throw new Error("Empty TTS audio buffer");

    if (ttsAudioCache.size >= TTS_CACHE_MAX) {
      const oldestKey = ttsAudioCache.keys().next().value;
      ttsAudioCache.delete(oldestKey);
    }
    ttsAudioCache.set(cacheKey, mp3Buffer);

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.send(mp3Buffer);
  } catch (err) {
    console.error("TTS generation error:", err.message);
    return res.status(503).json({ error: "Neural TTS temporarily unavailable" });
  }
});

// ==================== STORY DEEP-DIVE COMMENTS (SIGNED-IN ONLY) ====================
app.get("/api/stories/:storyId/comments", (req, res) => {
  const store = readStore();
  const list = (store.storyComments && store.storyComments[req.params.storyId]) || [];
  res.json({ comments: list });
});

app.post("/api/stories/:storyId/comments", requireAuth, (req, res) => {
  const store = readStore();
  const text = (req.body.text || "").trim();
  if (!text) return res.status(400).json({ error: "Comment text is required" });
  if (!store.storyComments) store.storyComments = {};
  if (!store.storyComments[req.params.storyId]) store.storyComments[req.params.storyId] = [];
  const comment = {
    id: "sc-" + Date.now(),
    user: { id: req.user.id, name: req.user.name, picture: req.user.picture },
    text: text.slice(0, 800),
    createdAt: new Date().toISOString(),
    replies: []
  };
  store.storyComments[req.params.storyId].unshift(comment);
  writeStore(store);
  res.status(201).json(comment);
});

app.post("/api/stories/:storyId/comments/:commentId/replies", requireAuth, (req, res) => {
  const store = readStore();
  const list = (store.storyComments && store.storyComments[req.params.storyId]) || [];
  const comment = list.find(c => c.id === req.params.commentId);
  if (!comment) return res.status(404).json({ error: "Comment not found" });
  const text = (req.body.text || "").trim();
  if (!text) return res.status(400).json({ error: "Reply text is required" });
  if (!comment.replies) comment.replies = [];
  const reply = {
    id: "sr-" + Date.now(),
    user: { id: req.user.id, name: req.user.name, picture: req.user.picture },
    replyTo: req.body.replyTo || comment.user.name,
    text: text.slice(0, 600),
    createdAt: new Date().toISOString()
  };
  comment.replies.push(reply);
  writeStore(store);
  res.status(201).json(reply);
});

app.post("/api/rumors/:id/vote", (req, res) => {
  const store = readStore();
  const rumor = store.rumors.find(r => r.id === req.params.id);
  if (!rumor) return res.status(404).json({ error: "Rumor not found" });
  const { vote } = req.body;
  if (vote === "smoke") rumor.smokeVotes += 1;
  else if (vote === "cap") rumor.capVotes += 1;
  else return res.status(400).json({ error: "vote must be 'smoke' or 'cap'" });
  writeStore(store);
  res.json(rumor);
});

const VALID_BEEF_REASONS = new Set(["lyrics", "receipts", "street", "business"]);
app.post("/api/beefs/:id/vote", (req, res) => {
  const store = readStore();
  const beef = store.beefs.find(b => b.id === req.params.id);
  if (!beef) return res.status(404).json({ error: "Beef not found" });
  const { side, reason } = req.body;
  if (side === "A") beef.votesA = (beef.votesA || 0) + 1;
  else if (side === "B") beef.votesB = (beef.votesB || 0) + 1;
  else return res.status(400).json({ error: "side must be 'A' or 'B'" });

  if (reason && VALID_BEEF_REASONS.has(reason)) {
    if (!beef.reasonVotes) beef.reasonVotes = { lyrics: 0, receipts: 0, street: 0, business: 0 };
    beef.reasonVotes[reason] = (beef.reasonVotes[reason] || 0) + 1;
  }
  writeStore(store);
  res.json(beef);
});

// ==================== ARTICLE BIAS & PERSPECTIVE PULSE ====================
const VALID_PULSE_TAKES = new Set(["receipts", "spin", "bothSides", "realSmoke"]);
app.get("/api/stories/:storyId/pulse", (req, res) => {
  const store = readStore();
  const pulse = (store.storyPulse && store.storyPulse[req.params.storyId]) || {
    receipts: 0,
    spin: 0,
    bothSides: 0,
    realSmoke: 0
  };
  res.json(pulse);
});

app.post("/api/stories/:storyId/pulse", (req, res) => {
  const { take } = req.body || {};
  if (!VALID_PULSE_TAKES.has(take)) {
    return res.status(400).json({ error: "Invalid take" });
  }
  const store = readStore();
  if (!store.storyPulse) store.storyPulse = {};
  if (!store.storyPulse[req.params.storyId]) {
    store.storyPulse[req.params.storyId] = { receipts: 0, spin: 0, bothSides: 0, realSmoke: 0 };
  }
  store.storyPulse[req.params.storyId][take] = (store.storyPulse[req.params.storyId][take] || 0) + 1;
  writeStore(store);
  res.json(store.storyPulse[req.params.storyId]);
});

// ==================== FACEBOOK GRAPH API AUTO-PUBLISHER (OPTION A) ====================
const FB_BREAKING_RE = /\b(breaking|arrested|indicted|sentenced|charged|raided|verdict|shot|diss track|responds|lawsuit|released from prison|feud|beef)\b/i;
const BREAKING_WINDOW_HOURS = 36;
const BREAKING_PRIORITY_MINUTES = 30;
const BREAKING_ROTATE_MS = 15 * 60 * 1000; // Rotate breaking stories every 15 minutes
const HEADLINE_FALLBACK_ROTATE_MS = 6 * 60 * 60 * 1000; // Rotate non-breaking lead every 6 hours

function selectTopHeadline(items, now = Date.now()) {
  if (!items || !items.length) return { story: null, isBreaking: false };
  const breaking = items.filter(item => {
    const pubMs = new Date(item.pubDate).getTime();
    const ageHours = Number.isFinite(pubMs) ? (now - pubMs) / (1000 * 60 * 60) : 999;
    if (ageHours > BREAKING_WINDOW_HOURS) return false;
    const text = `${item.title || ""} ${item.snippet || ""}`;
    return (item.score || 0) >= 9 || FB_BREAKING_RE.test(text);
  });
  if (breaking.length) {
    const breakingPool = breaking.slice(0, 6);
    const newestPubMs = new Date(breakingPool[0].pubDate).getTime();
    const newestAgeMin = Number.isFinite(newestPubMs) ? (now - newestPubMs) / (1000 * 60) : 999;
    if (newestAgeMin <= BREAKING_PRIORITY_MINUTES || breakingPool.length === 1) {
      return { story: breakingPool[0], isBreaking: true };
    }
    const rotateIdx = Math.floor(now / BREAKING_ROTATE_MS) % breakingPool.length;
    return { story: breakingPool[rotateIdx], isBreaking: true };
  }
  const slotIndex = Math.floor(now / HEADLINE_FALLBACK_ROTATE_MS);
  const pool = items.slice(0, Math.min(items.length, 12));
  return { story: pool[slotIndex % pool.length], isBreaking: false };
}

const BEEF_FEED_RE = /\b(beef|beefs|beefing|feud|feuds|feuding|diss|disses|dissed|dissing|rival|rivals|rivalry|shots fired|fires back|fired back|claps back|clapped back|calls out|called out|responds to|responded to|goes off on|went off on|slams|slammed|drags|dragged|exposes|exposed|versus|vs\.?|sneak diss|subliminal|opps|squashed|squashes|falling out|back and forth|war of words|trade shots|trading shots|throws shade|threw shade|checks|checked)\b/i;

function selectTopBeefStory(items, postedIds = [], now = Date.now()) {
  if (!items || !items.length) return { story: null, isBreaking: false, isBeef: false };
  const beefItems = items.filter(item => {
    if (!item) return false;
    const cat = String(item.category || "").toLowerCase();
    const hay = `${item.title || ""} ${item.snippet || ""}`;
    return /beef|feud|rival/.test(cat) || BEEF_FEED_RE.test(hay);
  });
  if (beefItems.length) {
    const unposted = beefItems.filter(i => i.id && !postedIds.includes(i.id));
    const pool = unposted.length ? unposted : beefItems;
    const picked = pool[0];
    const pubMs = new Date(picked.pubDate).getTime();
    const ageHours = Number.isFinite(pubMs) ? (now - pubMs) / (1000 * 60 * 60) : 999;
    const isBreaking = ageHours <= BREAKING_WINDOW_HOURS && ((picked.score || 0) >= 8 || FB_BREAKING_RE.test(`${picked.title || ""} ${picked.snippet || ""}`));
    return { story: picked, isBreaking, isBeef: true };
  }
  const fallback = selectTopHeadline(items, now);
  return { ...fallback, isBeef: false };
}

const KNOWN_INLINE_ENTITIES = [
  "Kendrick Lamar", "50 Cent", "Meek Mill", "NBA YoungBoy", "Lil Durk", "Young Thug",
  "DJ Akademiks", "Wack 100", "Nicki Minaj", "Cardi B", "Sexyy Red", "Fredo Bang",
  "Yella Beezy", "Trap Lore Ross", "1090 Jake", "Poetic Flakko", "No Jumper",
  "Tiffany Henyard", "Chris Brown", "Tory Lanez", "Megan Thee Stallion", "Lil Baby",
  "Rick Ross", "J. Cole", "Playboi Carti", "Travis Scott", "Kanye West", "A$AP Rocky",
  "Kodak Black", "Boosie Badazz", "Charleston White", "Soulja Boy", "Blueface",
  "Chrisean Rock", "Diddy", "Birdman", "Lil Wayne", "Ice Spice", "Latto", "GloRilla",
  "Drake", "Future", "Metro Boomin", "Gunna", "Quavo", "Offset", "DaBaby", "6ix9ine",
  "21 Savage", "Gucci Mane", "Jeezy", "Cam'ron", "Jim Jones", "Joe Budden", "VladTV"
];

const INLINE_SKIP_PROPER = new Set([
  "the", "this", "that", "after", "before", "during", "while", "when", "where", "what",
  "breaking", "update", "report", "exclusive", "watch", "listen", "video", "new", "live",
  "hip", "hop", "rap", "beef", "wire", "monday", "tuesday", "wednesday", "thursday",
  "friday", "saturday", "sunday", "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december", "united", "states",
  "north", "south", "east", "west", "social", "media", "music", "album", "single", "song"
]);

function highlightInlineHashtags(text, { maxTags = 4, usedTags = new Set() } = {}) {
  let out = String(text || "");
  if (!out) return out;

  const toTag = (phrase) => {
    const clean = phrase.replace(/[^a-zA-Z0-9\s]/g, "").trim();
    if (!clean) return "";
    const camel = clean
      .split(/\s+/)
      .map(w => (w.length ? w[0].toUpperCase() + w.slice(1) : ""))
      .join("");
    return camel.length >= 2 ? `#${camel}` : "";
  };

  // 1. Highlight known hip-hop / trending public figures first
  for (const entity of KNOWN_INLINE_ENTITIES) {
    if (usedTags.size >= maxTags) break;
    const tag = toTag(entity);
    if (!tag || usedTags.has(tag.toLowerCase())) continue;
    const escaped = entity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<!#)\\b${escaped}\\b`, "i");
    if (re.test(out)) {
      out = out.replace(re, tag);
      usedTags.add(tag.toLowerCase());
    }
  }

  // 2. Auto-detect any other Two-Word Proper Name (e.g., "Tiffany Henyard" -> "#TiffanyHenyard")
  if (usedTags.size < maxTags) {
    out = out.replace(/(?<!#)\b([A-Z][a-z]{2,})\s+([A-Z][a-z]{2,})\b/g, (match, w1, w2) => {
      if (usedTags.size >= maxTags) return match;
      if (INLINE_SKIP_PROPER.has(w1.toLowerCase()) || INLINE_SKIP_PROPER.has(w2.toLowerCase())) {
        return match;
      }
      const tag = `#${w1}${w2}`;
      if (usedTags.has(tag.toLowerCase())) return match;
      usedTags.add(tag.toLowerCase());
      return tag;
    });
  }

  // 3. Highlight at most 1 trending topic word inline if we still have room
  if (usedTags.size < maxTags) {
    const topicPairs = [
      [/\bdiss track\b/i, "#DissTrack"],
      [/\brap beef\b/i, "#RapBeef"],
      [/\bfeud\b/i, "#Feud"],
      [/\bhip[- ]hop\b/i, "#HipHop"],
      [/\blawsuit\b/i, "#Lawsuit"]
    ];
    for (const [re, tag] of topicPairs) {
      if (usedTags.size >= maxTags) break;
      if (usedTags.has(tag.toLowerCase())) continue;
      if (re.test(out)) {
        out = out.replace(re, tag);
        usedTags.add(tag.toLowerCase());
        break;
      }
    }
  }

  return out;
}


function normalizeTagList(input) {
  if (!input) return [];
  const raw = Array.isArray(input) ? input.join(" ") : String(input);
  return raw
    .split(/[\s,]+/)
    .map(t => t.trim())
    .filter(Boolean)
    .map(t => (t.startsWith("#") ? t : `#${t.replace(/[^a-zA-Z0-9_]/g, "")}`))
    .filter(t => t.length > 1);
}

function pickRandomItem(arr, avoidVal = null) {
  if (!Array.isArray(arr) || !arr.length) return "";
  if (arr.length === 1) return arr[0];
  const filtered = avoidVal ? arr.filter(x => x !== avoidVal) : arr;
  const pool = filtered.length ? filtered : arr;
  return pool[Math.floor(Math.random() * pool.length)];
}

const ROTATING_DISCOVERY_TAGS = [
  "#HipHopNews", "#HipHopCulture", "#RapNews", "#RapCulture", "#HipHopDaily",
  "#HipHopHeadlines", "#UrbanNews", "#StreetNews", "#RapUpdates", "#HipHopCommunity",
  "#TrapMusic", "#DrillMusic", "#HipHopRadio", "#BeefWireFM", "#LiveWireFM",
  "#HipHopBlog", "#RapDaily", "#MusicNews", "#HipHopMedia", "#247HipHop"
];

function buildSmartTags(story, isBreaking, platform = "facebook", customTags = "") {
  const store = readStore();
  const saved = store.socialTags || {};
  const overrideList = normalizeTagList(customTags);
  if (overrideList.length) return overrideList.slice(0, 8);

  const envBase = normalizeTagList(process.env.SOCIAL_DEFAULT_TAGS || "");
  const platformBase = normalizeTagList(saved[platform] || saved.default || "");
  const tags = new Set(platformBase.length ? platformBase : (envBase.length ? envBase : ["#BeefWire"]));
  const text = `${story?.title || ""} ${story?.snippet || ""} ${story?.category || ""}`.toLowerCase();

  if (isBreaking) tags.add(pickRandomItem(["#BreakingNews", "#BreakingHipHop", "#JustIn"]));
  const topicRules = [
    [/court|indict|trial|judge|prison|arrest|bond|federal|docket|lawsuit|foreclosure/, "#CourtDocket"],
    [/drill|chiraq|uk drill|ny drill/, "#DrillMusic"],
    [/beef|feud|diss|rival|shots/, "#RapBeef"],
    [/drake|ovo/, "#Drake"],
    [/kendrick|pgLang|not like us/i, "#KendrickLamar"],
    [/future|metro boomin/, "#Future"],
    [/lil durk|otf/, "#LilDurk"],
    [/young thug|ysl/, "#YoungThug"],
    [/50 cent|g-unit/, "#50Cent"],
    [/wack 100/, "#Wack100"],
    [/cardi b/, "#CardiB"],
    [/nba youngboy|youngboy/, "#NBAYoungBoy"],
    [/central cee/, "#CentralCee"],
    [/playboi carti/, "#PlayboiCarti"],
    [/travis scott/, "#TravisScott"],
    [/glorilla/, "#GloRilla"],
    [/moneybagg/, "#MoneybaggYo"],
    [/ynw melly|fredo bang/, "#YNWMelly"],
    [/atlanta|georgia/, "#AtlantaHipHop"],
    [/new york|brooklyn|bronx/, "#NYHipHop"],
    [/chicago/, "#ChicagoDrill"],
    [/london|england|wales|uk/, "#UKHipHop"]
  ];
  for (const [rx, tag] of topicRules) {
    if (rx.test(text)) tags.add(tag);
  }

  // Shuffle rotating discovery tags so every single post gets a fresh hashtag mix
  const targetCount = platform === "story" ? 4 : 6;
  const shuffled = [...ROTATING_DISCOVERY_TAGS].sort(() => Math.random() - 0.5);
  for (const t of shuffled) {
    if (tags.size >= targetCount) break;
    tags.add(t);
  }
  return Array.from(tags).slice(0, targetCount);
}

let lastFbHeader = "";
function buildFacebookCaption(story, isBreaking, customTags = "") {
  const breakingHeaders = [
    `🚨 JUST HIT THE WIRE: ${story.title}`,
    `⚡ BREAKING HIP-HOP: ${story.title}`,
    `🚨🔥 BREAKING NEWS: ${story.title}`,
    `📰 DEVELOPING NOW: ${story.title}`,
    `🚨 ALERT ON THE WIRE: ${story.title}`,
    `🔥 MAJOR UPDATE: ${story.title}`
  ];
  const standardHeaders = [
    `🎙️ ON THE WIRE: ${story.title}`,
    `🔥 WORD ON THE STREET: ${story.title}`,
    `👀 DID YOU SEE THIS? ${story.title}`,
    `⚡ HIP-HOP WIRE: ${story.title}`,
    `🎧 TRENDING IN HIP-HOP: ${story.title}`,
    `📰 TOP STORY: ${story.title}`
  ];
  const header = pickRandomItem(isBreaking ? breakingHeaders : standardHeaders, lastFbHeader);
  lastFbHeader = header;

  const cleanSnippet = String(story.snippet || "").replace(/https?:\/\/\S+/gi, "").trim();
  const briefBody = cleanSnippet ? `\n\n${cleanSnippet}` : "";
  const sourceLine = story.source ? `\n📌 Source: ${story.source}` : "";

  const ctas = [
    "🎧 24/7 Drill, Trap & Classics streaming live on BEEF WIRE Visual Radio.",
    "⚡ Live rap beef timelines & court dockets updated 24/7 on BEEF WIRE.",
    "🔥 Full breaking hip-hop coverage & 24/7 FM on BEEF WIRE.",
    "📲 Real-time hip-hop wire, Hater Radar & 24/7 radio on BEEF WIRE.",
    "🎙️ Breaking hip-hop news & 24/7 FM radio out of Atlanta on BEEF WIRE."
  ];
  const tagsLine = buildSmartTags(story, isBreaking, "facebook", customTags).join(" ");
  return `${header}${briefBody}${sourceLine}\n\n${pickRandomItem(ctas)}\n\n${tagsLine}`;
}

function buildRelatableFirstComment(story, isBreaking) {
  const title = String(story?.title || "").trim();
  const text = `${title} ${story?.snippet || ""} ${story?.category || ""}`.toLowerCase();

  const pools = {
    court: [
      "⚖️ Real talk — do you think this is fair or are they doing too much? Full breakdown on beefwire.live 👇",
      "⚖️ Honest question: is the system reaching here or did they bring this on themselves? Sound off below 👇",
      "📄 We pulled the full court breakdown on beefwire.live — what's your verdict on this one? 👇",
      "🏛️ Be real with me — how do you see this case playing out? Drop your prediction below 👇",
      "⚖️ Everybody's got an opinion on this case… where do y'all stand? Full docket on beefwire.live 👇",
      "👀 Guilty or getting railroaded? Let's hear the real takes in the comments 👇",
      "📋 Full receipts & legal timeline are up on beefwire.live — did you expect this twist? 👇",
      "⚖️ Would you take a deal or fight it to trial? Tell us what you think below 👇",
      "🚨 Another wild day on the hip-hop court docket — who's in the wrong here? 👇",
      "⚖️ Do y'all think they're beating this or nah? Full story on beefwire.live 👇",
      "📂 We've been tracking every filing on beefwire.live — what's your honest reaction? 👇",
      "⚖️ Courtroom drama never slows down in hip-hop… drop your honest take below 👇"
    ],
    beef: [
      "🔥 Be honest — who's really up on the scoreboard right now? Full timeline on beefwire.live 👇",
      "⚡ Who's winning this beef so far? Vote live on beefwire.live & drop your pick below 👇",
      "🎤 Was that a real diss or just clout chasing? Let's hear it in the comments 👇",
      "🔥 Scale of 1 to 10, how heated is this beef getting? Full timeline on beefwire.live 👇",
      "👀 Who needs to drop a response track next? Sound off below 👇",
      "🏆 If this goes round for round, who's taking the W? Vote on beefwire.live 👇",
      "🔥 Real beef or industry promo? Drop 💨 for Smoke or 🧢 for Cap below 👇",
      "⚡ We mapped the whole rivalry from day one on beefwire.live — whose side are you on? 👇",
      "🎙️ Did they go too far or is everything fair in rap beef? Let's debate 👇",
      "🔥 Who had the hardest bar in this whole back-and-forth? Drop it below 👇",
      "👀 Think they'll ever squash this or is it up forever? Tell us below 👇",
      "⚡ Vote Smoke or Cap on the Hater Radar at beefwire.live — who's really winning? 👇"
    ],
    music: [
      "🎧 Y'all rocking with this or skipping it? Full update & 24/7 radio on beefwire.live 👇",
      "🔥 Fire or mid? Give it an honest rating from 1–10 in the comments 👇",
      "🎵 Adding this to the playlist or passing? Tap into 24/7 BEEF WIRE FM at beefwire.live/radio 👇",
      "🎧 Who else had this on repeat already? Drop your favorite moment below 👇",
      "🔥 Real talk — did they deliver or did it miss the mark? Sound off 👇",
      "📻 We're spinning non-stop hip-hop & briefings at beefwire.live/radio — what's your take on this drop? 👇",
      "🎤 Best verse of the week or nah? Let's hear y'all in the comments 👇",
      "🔥 Be honest: does this live up to the hype? Full story on beefwire.live 👇",
      "🎧 Who would you want to hear jump on the remix? Drop a name below 👇",
      "💥 Instant classic or forgotten by next week? Vote & comment below 👇",
      "🎵 Rate this drop using only emojis 👇 Full coverage on beefwire.live!",
      "📻 Tap into beefwire.live/radio for the 24/7 visual FM experience — y'all feeling this one? 👇"
    ],
    breaking: [
      "🚨 Just broke on the wire — did you see this coming? Full story on beefwire.live 👇",
      "⚡ Breaking news hitting the culture right now — what's your first reaction? 👇",
      "🚨 Didn't have this on the 2026 hip-hop bingo card… what do y'all think? 👇",
      "🔥 Wild update just dropped — head to beefwire.live for the full breakdown & sound off below 👇",
      "👀 Wait… is this real life right now? Drop your honest reaction in the comments 👇",
      "🚨 Fresh off the wire! Are y'all surprised by this or saw it coming a mile away? 👇",
      "⚡ Things are moving fast today — read the full update on beefwire.live & drop your take 👇",
      "🚨 Who's gonna respond to this first? Let's hear your predictions below 👇",
      "🔥 Breaking on BEEF WIRE — how does this change things moving forward? 👇",
      "👀 Everybody's talking about this right now… what's the real story? Sound off 👇",
      "🚨 Tap into beefwire.live for live updates — drop a 🔥 or 💀 for your reaction 👇",
      "⚡ Just hit the newsroom desk — is this a W or an L? Tell us below 👇"
    ],
    general: [
      "👀 What's your honest take on this? Full story & 24/7 radio on beefwire.live 👇",
      "💬 Real talk — W or L? Drop your thoughts in the comments below 👇",
      "🔥 Agree or disagree? Let's hear the real hip-hop heads sound off 👇",
      "👀 Nobody's talking about this enough — what do y'all think? Full story on beefwire.live 👇",
      "🎙️ If you were in their shoes, how would you handle this? Tell us below 👇",
      "💯 Keep it 100 in the comments — are they right or wrong here? 👇",
      "📰 Full breakdown & live community votes up now on beefwire.live — where do you stand? 👇",
      "👀 Did they make the right move or fumble it? Drop your take below 👇",
      "🔥 Hip-hop never has a slow day… what's your reaction to this one? 👇",
      "💬 Tag somebody who needs to see this & drop your honest opinion below 👇",
      "⚡ Vote live on beefwire.live — is this Smoke 💨 or Cap 🧢? 👇",
      "🎧 Catch the full story & 24/7 FM radio on beefwire.live — sound off in the comments 👇"
    ]
  };

  let pool = pools.general;
  if (/court|indict|trial|judge|prison|arrest|bond|federal|docket|lawsuit|foreclosure|guilty|sentence/.test(text)) {
    pool = pools.court;
  } else if (/beef|feud|diss|rival|shots|clap back|responds|beefing/.test(text)) {
    pool = pools.beef;
  } else if (/drill|album|track|song|drop|stream|livestream|concert|tour|freestyle/.test(text)) {
    pool = pools.music;
  } else if (isBreaking) {
    pool = pools.breaking;
  }

  return pool[Math.floor(Math.random() * pool.length)];
}

const DEFAULT_FOLLOWUP_COMMENTS = [
  "Tap beefwire.live/radio for 24/7 Hip-Hop, Trap & Drill FM ⚡🎧",
  "Track every rap beef timeline & court docket live on beefwire.live 📰🔥",
  "Drop your take below — full breaking wire & 24/7 FM at beefwire.live ⚡",
  "Who's taking the W on this one? Vote live on beefwire.live 🥊💯",
  "Tap into 24/7 Drill, Trap & Classics on beefwire.live/radio 🔊🔥",
  "Comment RADIO if you want the direct link to our 24/7 Visual Hip-Hop Radio! 🎧⚡",
  "Live synced lyrics + 24/7 Drill, Trap & 90s Classics streaming right now at beefwire.live/radio 🔥",
  "We're tracking every update on this story live — check the full timeline at beefwire.live 📲",
  "Need beats while you scroll? Our 24/7 Visual Radio is live all day at beefwire.live/radio 🎵⚡",
  "Check the Hater Radar & vote on this story live at beefwire.live 👀🔥",
  "From UK Drill to Atlanta Trap & 90s Classics — 145+ tracks spinning 24/7 at beefwire.live/radio 💣",
  "Don't miss the next breaking drop — turn on notifications & tap into beefwire.live 🚨",
  "Real hip-hop fans are already debating this on beefwire.live — where do you stand? 🗣️👇",
  "Swipe through 9 Hip-Hop subgenre stations live right now at beefwire.live/radio 🎧🔥",
  "Full court dockets, beef timelines & breaking wire updated 24/7 at beefwire.live ⚖️📰",
  "Tag a friend who needs to see this — and tune into 24/7 FM at beefwire.live/radio ⚡"
];

let lastFollowUpText = "";
function buildFollowUpComment() {
  try {
    const store = readStore();
    const custom = Array.isArray(store.socialComments?.customTemplates) ? store.socialComments.customTemplates.filter(Boolean) : [];
    const pool = custom.length ? [...custom, ...DEFAULT_FOLLOWUP_COMMENTS] : DEFAULT_FOLLOWUP_COMMENTS;
    const chosen = pickRandomItem(pool, lastFollowUpText);
    lastFollowUpText = chosen;
    return chosen;
  } catch {
    return DEFAULT_FOLLOWUP_COMMENTS[0];
  }
}

async function postFirstCommentToFacebook(fbPostId, accessToken, message) {
  if (!fbPostId || !accessToken || !message) return null;
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(fbPostId)}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, access_token: accessToken })
    });
    const json = await res.json();
    if (res.ok && json && json.id) return json.id;
  } catch (err) {
    console.warn("[FB Comment Warning]", err.message);
  }
  return null;
}

async function postCommentToInstagram(igMediaId, accessToken, message) {
  if (!igMediaId || !accessToken || !message) return null;
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igMediaId)}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, access_token: accessToken })
    });
    const json = await res.json();
    if (res.ok && json && json.id) return json.id;
  } catch (err) {
    console.warn("[IG Comment Warning]", err.message);
  }
  return null;
}

async function resolvePageAccessToken(pageId, rawToken) {
  if (!pageId || !rawToken) return rawToken;
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}?fields=access_token&access_token=${encodeURIComponent(rawToken)}`);
    const json = await res.json();
    if (res.ok && json && json.access_token) return json.access_token;
  } catch {}
  return rawToken;
}

async function publishHeadlineToFacebook({ force = false, siteUrl = "" } = {}) {
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !rawToken) {
    return { ok: false, skipped: true, reason: "Set FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN environment variables to enable Facebook auto-posting." };
  }
  const accessToken = await resolvePageAccessToken(pageId, rawToken);

  const feed = await fetchLiveFeeds(false);
  const { story, isBreaking } = selectTopHeadline(feed.items || []);
  if (!story) return { ok: false, skipped: true, reason: "No live RSS stories available yet." };

  const store = readStore();
  if (!store.fbAutoPost) store.fbAutoPost = { postedIds: [], lastPost: null };
  if (!force && store.fbAutoPost.postedIds.includes(story.id)) {
    return { ok: true, skipped: true, reason: "Top headline already posted to Facebook.", storyId: story.id, lastPost: store.fbAutoPost.lastPost };
  }

  const base = (siteUrl || process.env.SITE_URL || "https://beefwire.live").replace(/\/+$/, "");
  const caption = buildFacebookCaption(story, isBreaking);
  const imageUrl = story.image && /^https?:\/\//i.test(story.image) ? story.image : `${base}/images/beefwire_cover.jpg`;

  // Try Photo Post first so Facebook displays the full article image; fall back to text-only Feed post (no external links)
  let fbResult = null;
  let postType = "photo";
  try {
    const photoRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: imageUrl, caption, published: true, access_token: accessToken })
    });
    const photoJson = await photoRes.json();
    if (!photoRes.ok || photoJson.error) throw new Error(photoJson.error?.message || `HTTP ${photoRes.status}`);
    fbResult = photoJson;
  } catch (photoErr) {
    postType = "feed";
    const feedRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/feed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: caption, access_token: accessToken })
    });
    const feedJson = await feedRes.json();
    if (!feedRes.ok || feedJson.error) {
      throw new Error(feedJson.error?.message || photoErr.message || `HTTP ${feedRes.status}`);
    }
    fbResult = feedJson;
  }

  if (!store.fbAutoPost.postedIds.includes(story.id)) {
    store.fbAutoPost.postedIds.push(story.id);
    if (store.fbAutoPost.postedIds.length > 100) store.fbAutoPost.postedIds.shift();
  }
  const fbPostId = fbResult.post_id || fbResult.id || null;
  const firstCommentText = buildRelatableFirstComment(story, isBreaking);
  const firstCommentId = await postFirstCommentToFacebook(fbPostId, accessToken, firstCommentText);

  // Schedule a delayed 2nd follow-up comment (2–3 min later) for extra engagement & Radio/App CTA
  if (fbPostId) {
    const delayMs = 120000 + Math.floor(Math.random() * 60000);
    setTimeout(() => {
      postFirstCommentToFacebook(fbPostId, accessToken, buildFollowUpComment()).catch(() => {});
    }, delayMs);
  }

  store.fbAutoPost.lastPost = {
    storyId: story.id,
    title: story.title,
    image: imageUrl,
    isBreaking,
    postType,
    fbPostId,
    firstCommentId,
    postedAt: new Date().toISOString()
  };
  writeStore(store);

  return { ok: true, posted: true, ...store.fbAutoPost.lastPost };
}

async function publishMusicImageToFacebook({ imageUrl, title, artist = "", caption = "" } = {}) {
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const accessToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !accessToken) {
    return { ok: false, skipped: true, reason: "Set FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN in Render to enable Facebook posting." };
  }
  const base = (process.env.SITE_URL || "https://beefwire.live").replace(/\/+$/, "");
  const finalImage = imageUrl && /^https?:\/\//i.test(imageUrl) ? imageUrl : `${base}/images/beefwire_cover.jpg`;
  const headline = artist ? `${artist} — ${title}` : (title || "New Music Drop");
  const finalCaption = (caption || `🎵🔥 NEW MUSIC DROP: ${headline}\n\n📲 Tap into the BEEF WIRE app to hear it on 24/7 FM, catch the latest hip-hop news & vote live! 🎧💥\n\n#HipHop #NewMusic #BeefWire #BeefWireFM`).trim();

  const photoRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: finalImage, caption: finalCaption, published: true, access_token: accessToken })
  });
  const photoJson = await photoRes.json();
  if (!photoRes.ok || photoJson.error) {
    throw new Error(photoJson.error?.message || `HTTP ${photoRes.status}`);
  }
  return {
    ok: true,
    posted: true,
    postType: "photo",
    fbPostId: photoJson.post_id || photoJson.id || null,
    image: finalImage,
    postedAt: new Date().toISOString()
  };
}

app.get("/api/facebook/config", (req, res) => {
  res.json({
    appId: (process.env.FB_APP_ID || "1473774910751769").trim(),
    configId: (process.env.FB_LOGIN_CONFIG_ID || "3318911098297763").trim(),
    version: (process.env.FB_API_VERSION || "v21.0").trim()
  });
});

app.get("/api/facebook/status", async (req, res) => {
  try {
    const configured = Boolean((process.env.FB_PAGE_ID || "").trim() && (process.env.FB_PAGE_ACCESS_TOKEN || "").trim());
    const feed = await fetchLiveFeeds(false);
    const { story, isBreaking } = selectTopHeadline(feed.items || []);
    const store = readStore();
    const base = (process.env.SITE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
    res.json({
      configured,
      requiredEnv: ["FB_PAGE_ID", "FB_PAGE_ACCESS_TOKEN", "SITE_URL (optional, defaults to https://beefwire.live)"],
      lastPost: store.fbAutoPost?.lastPost || null,
      nextHeadlinePreview: story ? {
        id: story.id,
        title: story.title,
        image: story.image || `${base}/images/beefwire_cover.jpg`,
        isBreaking,
        alreadyPosted: Boolean(store.fbAutoPost?.postedIds?.includes(story.id)),
        caption: buildFacebookCaption(story, isBreaking, base)
      } : null
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/facebook/publish", async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const base = (process.env.SITE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
    const result = await publishHeadlineToFacebook({ force, siteUrl: base });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/facebook/publish-music", requireOwnerAdmin, async (req, res) => {
  try {
    const { imageUrl, title, artist, link, caption } = req.body || {};
    const result = await publishMusicImageToFacebook({ imageUrl, title, artist, link, caption });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== BRANDED 9:16 FACEBOOK STORY GENERATOR & 3-HOUR AUTO-PUBLISHER ====================
function escapeSvgText(str) {
  return String(str || "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .trim();
}

function wrapSvgLines(text, maxCharsPerLine, maxLines) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/[.,;:\s]*$/, "") + "...";
  }
  return lines;
}

async function renderBrandedStoryImage(story, isBreaking) {
  const sharp = require("sharp");
  const W = 1080;
  const H = 1920;
  const fallbackCoverPath = path.join(__dirname, "public", "images", "beefwire_cover.jpg");

  let bgBuffer = null;
  if (story?.image && /^https?:\/\//i.test(story.image)) {
    try {
      const imgRes = await fetch(story.image, { signal: AbortSignal.timeout(8000) });
      if (imgRes.ok) bgBuffer = Buffer.from(await imgRes.arrayBuffer());
    } catch {}
  }
  if (!bgBuffer && fs.existsSync(fallbackCoverPath)) {
    bgBuffer = fs.readFileSync(fallbackCoverPath);
  }

  const badgeText = isBreaking ? "BREAKING NEWS" : "TOP HIP-HOP STORY";
  const badgeColor = isBreaking ? "#e50914" : "#f59e0b";
  const headlineLines = wrapSvgLines(story?.title || "Breaking Hip-Hop Wire Update", 24, 3);
  const rawSnippet = String(story?.snippet || "").replace(/https?:\/\/\S+/gi, "").trim();
  const snippetLines = rawSnippet ? wrapSvgLines(rawSnippet, 44, 4) : [];
  const sourceLabel = escapeSvgText(story?.source || "BEEF WIRE DESK").toUpperCase();

  // Build smart/custom topic tags for the Story card
  const tagsLine = escapeSvgText(buildSmartTags(story, isBreaking, "story").join("   "));

  const headlineStartY = 1190;
  const headlineTspans = headlineLines
    .map((line, i) => `<tspan x="72" dy="${i === 0 ? 0 : 74}">${escapeSvgText(line)}</tspan>`)
    .join("");
  const snippetStartY = headlineStartY + headlineLines.length * 74 + 18;
  const snippetTspans = snippetLines
    .map((line, i) => `<tspan x="72" dy="${i === 0 ? 0 : 42}">${escapeSvgText(line)}</tspan>`)
    .join("");
  const snippetBlock = snippetLines.length
    ? `<text x="72" y="${snippetStartY}" font-family="DejaVu Sans, Arial, sans-serif" font-size="29" font-weight="500" fill="#d1d5db">${snippetTspans}</text>`
    : "";

  const overlaySvg = Buffer.from(`
    <svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="topGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#08080c" stop-opacity="0.92"/>
          <stop offset="28%" stop-color="#08080c" stop-opacity="0.25"/>
          <stop offset="50%" stop-color="#08080c" stop-opacity="0.18"/>
          <stop offset="68%" stop-color="#08080c" stop-opacity="0.90"/>
          <stop offset="100%" stop-color="#08080c" stop-opacity="0.98"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#topGrad)"/>

      <!-- Top Brand Bar -->
      <rect x="64" y="88" width="952" height="92" rx="18" fill="#0d0e14" fill-opacity="0.86" stroke="#ffffff" stroke-opacity="0.16" stroke-width="2"/>
      <text x="164" y="148" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="900" fill="#ffffff" letter-spacing="3">BEEF <tspan fill="#e50914">WIRE</tspan></text>
      <rect x="680" y="108" width="308" height="52" rx="26" fill="${badgeColor}"/>
      <text x="834" y="143" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="800" fill="#ffffff" letter-spacing="2">${badgeText}</text>

      <!-- Red Accent Divider -->
      <rect x="72" y="1108" width="120" height="8" rx="4" fill="${badgeColor}"/>
      <text x="212" y="1120" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" fill="#f87171" letter-spacing="2">VIA ${sourceLabel}</text>

      <!-- Headline -->
      <text x="72" y="${headlineStartY}" font-family="DejaVu Sans, Arial, sans-serif" font-size="58" font-weight="900" fill="#ffffff">${headlineTspans}</text>

      <!-- Brief Body (only when needed) -->
      ${snippetBlock}

      <!-- Smart Tags -->
      <text x="72" y="1680" font-family="DejaVu Sans, Arial, sans-serif" font-size="25" font-weight="700" fill="#fca5a5" letter-spacing="1">${tagsLine}</text>

      <!-- Bottom App CTA Banner -->
      <rect x="64" y="1720" width="952" height="118" rx="20" fill="#e50914"/>
      <text x="540" y="1772" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" font-weight="900" fill="#ffffff" letter-spacing="2">SEE THE FULL STORY IN THE BEEF WIRE APP</text>
      <text x="540" y="1814" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="700" fill="#fee2e2" letter-spacing="3">BEEFWIRE.LIVE  •  TIMELINES  •  24/7 FM RADIO</text>
    </svg>
  `);

  const baseImage = bgBuffer
    ? sharp(bgBuffer).resize(W, H, { fit: "cover", position: "center" })
    : sharp({ create: { width: W, height: H, channels: 4, background: { r: 8, g: 8, b: 12, alpha: 1 } } });

  const composites = [{ input: overlaySvg, top: 0, left: 0 }];
  const logoPath = path.join(__dirname, "public", "images", "beefwire_logo.jpg");
  if (fs.existsSync(logoPath)) {
    const roundMask = Buffer.from(`<svg width="68" height="68"><rect x="0" y="0" width="68" height="68" rx="14" fill="#fff"/></svg>`);
    const logoBuf = await sharp(logoPath)
      .resize(68, 68, { fit: "cover" })
      .composite([{ input: roundMask, blend: "dest-in" }])
      .png()
      .toBuffer();
    composites.push({ input: logoBuf, top: 100, left: 80 });
  }

  return baseImage
    .composite(composites)
    .jpeg({ quality: 88 })
    .toBuffer();
}

function selectNextStoryForFbStory(items, postedIds = []) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { story: null, isBreaking: false };
  const postedSet = new Set(postedIds);

  // 1. Prefer an unposted breaking news story
  const top = selectTopHeadline(list);
  if (top.story && top.isBreaking && !postedSet.has(top.story.id)) {
    return { story: top.story, isBreaking: true };
  }

  // 2. Otherwise fall back to the newest unposted regular article from the app
  const regular = list.find(item => item && item.id && !postedSet.has(item.id));
  if (regular) {
    return { story: regular, isBreaking: false };
  }

  // 3. If all current feed items were posted, rotate using the top headline
  return { story: top.story || list[0], isBreaking: Boolean(top.isBreaking) };
}

async function publishStoryToFacebook({ force = false } = {}) {
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !rawToken) {
    return { ok: false, skipped: true, reason: "Set FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN in Render to enable Facebook Story auto-posting." };
  }
  const accessToken = await resolvePageAccessToken(pageId, rawToken);

  const feed = await fetchLiveFeeds(false);
  const store = readStore();
  if (!store.fbAutoStory) store.fbAutoStory = { postedIds: [], lastStory: null };

  const { story, isBreaking } = selectNextStoryForFbStory(feed.items || [], force ? [] : store.fbAutoStory.postedIds);
  if (!story) return { ok: false, skipped: true, reason: "No live stories available yet." };

  if (!force && store.fbAutoStory.postedIds.includes(story.id)) {
    return { ok: true, skipped: true, reason: "Story already posted to Facebook Stories.", storyId: story.id, lastStory: store.fbAutoStory.lastStory };
  }

  const jpgBuffer = await renderBrandedStoryImage(story, isBreaking);

  // Step 1: Upload branded 9:16 JPEG as an unpublished photo to get photo_id
  const form = new FormData();
  form.append("published", "false");
  form.append("access_token", accessToken);
  form.append("source", new Blob([jpgBuffer], { type: "image/jpeg" }), "beefwire-story.jpg");

  const uploadRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`, {
    method: "POST",
    body: form
  });
  const uploadJson = await uploadRes.json();
  if (!uploadRes.ok || uploadJson.error || !uploadJson.id) {
    throw new Error(uploadJson.error?.message || `Photo upload failed (HTTP ${uploadRes.status})`);
  }

  // Step 2: Publish the uploaded photo as a Facebook Page Story
  const storyRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photo_stories`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ photo_id: uploadJson.id, access_token: accessToken })
  });
  const storyJson = await storyRes.json();
  if (!storyRes.ok || storyJson.error) {
    throw new Error(storyJson.error?.message || `Photo Story publish failed (HTTP ${storyRes.status})`);
  }

  if (!store.fbAutoStory.postedIds.includes(story.id)) {
    store.fbAutoStory.postedIds.push(story.id);
    if (store.fbAutoStory.postedIds.length > 100) store.fbAutoStory.postedIds.shift();
  }
  store.fbAutoStory.lastStory = {
    storyId: story.id,
    title: story.title,
    isBreaking,
    photoId: uploadJson.id,
    fbStoryPostId: storyJson.post_id || storyJson.id || null,
    postedAt: new Date().toISOString()
  };
  writeStore(store);

  return { ok: true, posted: true, postType: "story", ...store.fbAutoStory.lastStory };
}

app.get("/api/facebook/story-image", async (req, res) => {
  try {
    const feed = await fetchLiveFeeds(false);
    const items = feed.items || [];
    const reqStoryId = String(req.query.storyId || "").trim();
    const store = readStore();
    let story = reqStoryId ? items.find(i => i.id === reqStoryId) : null;
    let isBreaking = true;
    if (!story) {
      const picked = selectNextStoryForFbStory(items, store.fbAutoStory?.postedIds || []);
      story = picked.story;
      isBreaking = picked.isBreaking;
    } else {
      const top = selectTopHeadline(items);
      isBreaking = Boolean(top.story?.id === story.id && top.isBreaking);
    }
    if (!story) return res.status(404).send("No stories available");
    const jpg = await renderBrandedStoryImage(story, isBreaking);
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "no-store");
    res.send(jpg);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/facebook/publish-story", async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const result = await publishStoryToFacebook({ force });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== ARTIST NEWS STORY & BEEF WIRE FM AUDIO VIDEO STORY ====================
function pickBeefWireAudioFile() {
  const breaksDir = path.join(__dirname, "public", "audio", "breaks");
  try {
    if (fs.existsSync(breaksDir)) {
      const files = fs.readdirSync(breaksDir).filter(f => f.endsWith(".mp3"));
      if (files.length) {
        return path.join(breaksDir, files[Math.floor(Math.random() * files.length)]);
      }
    }
  } catch {}
  const briefing = path.join(__dirname, "public", "audio", "briefing.mp3");
  return fs.existsSync(briefing) ? briefing : null;
}

async function buildArtistStoryPayload({ artist = "", photoUrl = "", headline = "", snippet = "" } = {}) {
  const feed = await fetchLiveFeeds(false);
  const items = feed.items || [];
  const cleanArtist = String(artist || "").trim();
  let matched = null;
  if (cleanArtist) {
    const rx = new RegExp(cleanArtist.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    matched = items.find(i => rx.test(`${i.title || ""} ${i.snippet || ""}`)) || null;
  }
  const baseStory = matched || items[0] || { id: `artist-${Date.now()}`, title: `${cleanArtist || "Hip-Hop"} Latest Update`, snippet: "", source: "BEEF WIRE DESK" };
  return {
    id: baseStory.id || `artist-${Date.now()}`,
    title: headline || baseStory.title,
    snippet: snippet || baseStory.snippet || "",
    image: photoUrl || baseStory.image || "",
    source: cleanArtist ? `${cleanArtist.toUpperCase()} UPDATE` : (baseStory.source || "BEEF WIRE DESK"),
    category: cleanArtist ? `${cleanArtist} ${baseStory.category || ""}` : (baseStory.category || "HIP-HOP NEWS")
  };
}

async function publishVideoStoryWithAudio(pageId, accessToken, jpgBuffer, audioPath) {
  const { execFile } = require("child_process");
  const os = require("os");
  const tmpId = `bw-story-${Date.now()}`;
  const imgPath = path.join(os.tmpdir(), `${tmpId}.jpg`);
  const mp4Path = path.join(os.tmpdir(), `${tmpId}.mp4`);
  fs.writeFileSync(imgPath, jpgBuffer);

  try {
    await new Promise((resolve, reject) => {
      execFile(
        "ffmpeg",
        [
          "-y", "-threads", "1", "-loop", "1", "-i", imgPath, "-i", audioPath,
          "-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-t", "10",
          "-pix_fmt", "yuv420p", "-vf", "scale=720:1280", "-c:a", "aac", "-b:a", "96k",
          "-shortest", "-movflags", "+faststart", mp4Path
        ],
        { timeout: 35000 },
        (err) => (err ? reject(err) : resolve())
      );
    });

    const mp4Buffer = fs.readFileSync(mp4Path);
    // Step 1: Start Video Story upload session
    const startRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/video_stories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ upload_phase: "start", access_token: accessToken })
    });
    const startJson = await startRes.json();
    if (!startRes.ok || startJson.error || !startJson.video_id || !startJson.upload_url) {
      throw new Error(startJson.error?.message || "Video Story start failed");
    }

    // Step 2: Upload MP4 binary to rupload URL
    const upRes = await fetch(startJson.upload_url, {
      method: "POST",
      headers: {
        Authorization: `OAuth ${accessToken}`,
        offset: "0",
        file_size: String(mp4Buffer.length),
        "Content-Type": "application/octet-stream"
      },
      body: mp4Buffer
    });
    const upJson = await upRes.json();
    if (!upRes.ok || upJson.error) {
      throw new Error(upJson.error?.message || "Video Story binary upload failed");
    }

    // Step 3: Finish & publish Video Story
    const finRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/video_stories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ upload_phase: "finish", video_id: startJson.video_id, access_token: accessToken })
    });
    const finJson = await finRes.json();
    if (!finRes.ok || finJson.error) {
      throw new Error(finJson.error?.message || "Video Story finish failed");
    }
    return { postType: "video_story", videoId: startJson.video_id, fbStoryPostId: finJson.post_id || startJson.video_id };
  } finally {
    try { fs.unlinkSync(imgPath); } catch {}
    try { fs.unlinkSync(mp4Path); } catch {}
  }
}

app.get("/api/facebook/artist-story-image", async (req, res) => {
  try {
    const story = await buildArtistStoryPayload({
      artist: req.query.artist,
      photoUrl: req.query.photoUrl,
      headline: req.query.headline,
      snippet: req.query.snippet
    });
    const jpg = await renderBrandedStoryImage(story, true);
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "no-store");
    res.send(jpg);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/facebook/publish-artist-story", async (req, res) => {
  try {
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const accessToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !accessToken) {
      return res.status(400).json({ ok: false, error: "Set FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN in Render." });
    }
    const { artist = "", photoUrl = "", headline = "", snippet = "", withAudio = false } = req.body || {};
    const story = await buildArtistStoryPayload({ artist, photoUrl, headline, snippet });
    const jpgBuffer = await renderBrandedStoryImage(story, true);

    const audioPath = withAudio ? pickBeefWireAudioFile() : null;
    if (audioPath) {
      try {
        const videoResult = await publishVideoStoryWithAudio(pageId, accessToken, jpgBuffer, audioPath);
        return res.json({ ok: true, posted: true, artist: artist || null, title: story.title, ...videoResult, postedAt: new Date().toISOString() });
      } catch (videoErr) {
        console.warn("[Artist Video Story fallback to Photo Story]", videoErr.message);
      }
    }

    // Fallback: publish as branded 9:16 Photo Story
    const form = new FormData();
    form.append("published", "false");
    form.append("access_token", accessToken);
    form.append("source", new Blob([jpgBuffer], { type: "image/jpeg" }), "beefwire-artist-story.jpg");
    const uploadRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`, { method: "POST", body: form });
    const uploadJson = await uploadRes.json();
    if (!uploadRes.ok || uploadJson.error || !uploadJson.id) {
      throw new Error(uploadJson.error?.message || "Photo upload failed");
    }
    const storyRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photo_stories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photo_id: uploadJson.id, access_token: accessToken })
    });
    const storyJson = await storyRes.json();
    if (!storyRes.ok || storyJson.error) {
      throw new Error(storyJson.error?.message || "Photo Story publish failed");
    }
    res.json({
      ok: true,
      posted: true,
      postType: "story",
      artist: artist || null,
      title: story.title,
      photoId: uploadJson.id,
      fbStoryPostId: storyJson.post_id || storyJson.id || null,
      postedAt: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== CUSTOMIZABLE SOCIAL TAGS API ====================
app.get("/api/social/tags", (req, res) => {
  const store = readStore();
  res.json({
    ok: true,
    tags: store.socialTags || {
      default: "#BeefWire #HipHopNews",
      facebook: "",
      instagram: "",
      story: ""
    }
  });
});

app.post("/api/social/tags", (req, res) => {
  const store = readStore();
  if (!store.socialTags) store.socialTags = {};
  const body = req.body || {};
  for (const key of ["default", "facebook", "instagram", "story"]) {
    if (typeof body[key] === "string" || Array.isArray(body[key])) {
      store.socialTags[key] = normalizeTagList(body[key]).join(" ");
    }
  }
  writeStore(store);
  res.json({ ok: true, tags: store.socialTags });
});

// ==================== INSTAGRAM 4:5 (1080x1350) BRANDED CARD GENERATOR ====================
let lastIgHook = "";
function buildInstagramCaption(story, isBreaking, customTags = "") {
  const rawTitle = String(story.title || "").replace(/^BREAKING:\s*/i, "").trim();
  const rawSnippet = String(story.snippet || "").replace(/https?:\/\/\S+/gi, "").trim();
  const usedTags = new Set();
  const taggedTitle = highlightInlineHashtags(rawTitle, { maxTags: 3, usedTags });
  const taggedSnippet = highlightInlineHashtags(rawSnippet, { maxTags: 4, usedTags });

  const breakingHooks = [
    `🚨 #RapBeef Alert • #BeefWire`,
    `🔥 BREAKING FEUD UPDATE • #BeefWire`,
    `⚡ JUST HIT THE #BeefWire`
  ];
  const standardHooks = [
    `🔥 #RapBeef Update • #BeefWire`,
    `👀 FEUD WATCH • #BeefWire`,
    `🎙️ ON THE #BeefWire`
  ];
  const hook = pickRandomItem(isBreaking ? breakingHooks : standardHooks, lastIgHook);
  lastIgHook = hook;

  const ctas = [
    "📲 Full timeline & live breakdown in the first comment + link in bio 🔗",
    "🎧 Full beef timeline & 24/7 Visual Radio on beefwire.live — link in bio ⚡",
    "🔥 Live beef timelines & 24/7 Hip-Hop FM on beefwire.live — link in bio 📲"
  ];
  const extraTags = normalizeTagList(customTags).slice(0, 3).join(" ");

  const parts = [
    hook,
    taggedTitle,
    ...(taggedSnippet ? [taggedSnippet] : []),
    `—`,
    pickRandomItem(ctas),
    ...(extraTags ? [extraTags] : [])
  ];
  return parts.join("\n\n");
}

async function renderInstagramFeedCard(story, isBreaking, style = "auto") {
  const sharp = require("sharp");
  const W = 1080;
  const H = 1350;
  const fallbackCoverPath = path.join(__dirname, "public", "images", "beefwire_cover.jpg");

  let bgBuffer = null;
  if (story?.image && /^https?:\/\//i.test(story.image)) {
    try {
      const imgRes = await fetch(story.image, { signal: AbortSignal.timeout(8000) });
      if (imgRes.ok) bgBuffer = Buffer.from(await imgRes.arrayBuffer());
    } catch {}
  }
  if (!bgBuffer && fs.existsSync(fallbackCoverPath)) {
    bgBuffer = fs.readFileSync(fallbackCoverPath);
  }

  const catText = `${story?.category || ""} ${story?.title || ""}`.toLowerCase();
  let mode = style;
  if (mode === "auto") {
    if (/court|indict|trial|judge|prison|arrest|federal|docket/.test(catText)) mode = "docket";
    else if (isBreaking) mode = "breaking";
    else mode = "wire";
  }

  const accent = mode === "docket" ? "#f59e0b" : (mode === "breaking" ? "#e50914" : "#ef4444");
  const badgeText = mode === "docket" ? "COURT DOCKET" : (mode === "breaking" ? "BREAKING WIRE" : "HIP-HOP WIRE");
  const headlineLines = wrapSvgLines(story?.title || "Breaking Hip-Hop Wire Update", 25, 3);
  const rawSnippet = String(story?.snippet || "").replace(/https?:\/\/\S+/gi, "").trim();
  const snippetLines = rawSnippet ? wrapSvgLines(rawSnippet, 46, 3) : [];
  const sourceLabel = escapeSvgText(story?.source || "BEEF WIRE DESK").toUpperCase();

  const headlineStartY = 820;
  const headlineTspans = headlineLines
    .map((line, i) => `<tspan x="64" dy="${i === 0 ? 0 : 68}">${escapeSvgText(line)}</tspan>`)
    .join("");
  const snippetStartY = headlineStartY + headlineLines.length * 68 + 18;
  const snippetTspans = snippetLines
    .map((line, i) => `<tspan x="64" dy="${i === 0 ? 0 : 40}">${escapeSvgText(line)}</tspan>`)
    .join("");
  const snippetBlock = snippetLines.length
    ? `<text x="64" y="${snippetStartY}" font-family="DejaVu Sans, Arial, sans-serif" font-size="27" font-weight="500" fill="#d1d5db">${snippetTspans}</text>`
    : "";

  const overlaySvg = Buffer.from(`
    <svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="igGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#08080c" stop-opacity="0.88"/>
          <stop offset="25%" stop-color="#08080c" stop-opacity="0.18"/>
          <stop offset="52%" stop-color="#08080c" stop-opacity="0.35"/>
          <stop offset="72%" stop-color="#08080c" stop-opacity="0.94"/>
          <stop offset="100%" stop-color="#08080c" stop-opacity="0.99"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#igGrad)"/>

      <!-- Top Brand Bar -->
      <rect x="56" y="48" width="968" height="82" rx="16" fill="#0d0e14" fill-opacity="0.86" stroke="#ffffff" stroke-opacity="0.16" stroke-width="2"/>
      <text x="148" y="102" font-family="DejaVu Sans, Arial, sans-serif" font-size="36" font-weight="900" fill="#ffffff" letter-spacing="3">BEEF <tspan fill="#e50914">WIRE</tspan></text>
      <rect x="704" y="65" width="292" height="48" rx="24" fill="${accent}"/>
      <text x="850" y="97" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="21" font-weight="800" fill="#ffffff" letter-spacing="2">${badgeText}</text>

      <!-- Accent Bar & Source -->
      <rect x="64" y="742" width="110" height="7" rx="3.5" fill="${accent}"/>
      <text x="192" y="753" font-family="DejaVu Sans, Arial, sans-serif" font-size="21" font-weight="700" fill="#f87171" letter-spacing="2">VIA ${sourceLabel}</text>

      <!-- Headline -->
      <text x="64" y="${headlineStartY}" font-family="DejaVu Sans, Arial, sans-serif" font-size="54" font-weight="900" fill="#ffffff">${headlineTspans}</text>

      <!-- Brief Summary -->
      ${snippetBlock}

      <!-- Bottom CTA Strip -->
      <rect x="56" y="1218" width="968" height="82" rx="16" fill="${accent}"/>
      <text x="540" y="1269" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="900" fill="#ffffff" letter-spacing="2">FULL STORY IN BIO  •  BEEFWIRE.LIVE</text>
    </svg>
  `);

  const baseImage = bgBuffer
    ? sharp(bgBuffer).resize(W, H, { fit: "cover", position: "center" })
    : sharp({ create: { width: W, height: H, channels: 4, background: { r: 8, g: 8, b: 12, alpha: 1 } } });

  const composites = [{ input: overlaySvg, top: 0, left: 0 }];
  const logoPath = path.join(__dirname, "public", "images", "beefwire_logo.jpg");
  if (fs.existsSync(logoPath)) {
    const roundMask = Buffer.from(`<svg width="60" height="60"><rect x="0" y="0" width="60" height="60" rx="30" fill="#fff"/></svg>`);
    const logoBuf = await sharp(logoPath)
      .resize(60, 60, { fit: "cover" })
      .composite([{ input: roundMask, blend: "dest-in" }])
      .png()
      .toBuffer();
    composites.push({ input: logoBuf, top: 59, left: 72 });
  }

  return baseImage
    .composite(composites)
    .jpeg({ quality: 90 })
    .toBuffer();
}

app.get("/api/instagram/card-image", async (req, res) => {
  try {
    const feed = await fetchLiveFeeds(false);
    const items = feed.items || [];
    const reqStoryId = String(req.query.storyId || "").trim();
    const idx = Math.max(0, parseInt(req.query.index || "0", 10) || 0);
    const top = selectTopHeadline(items);
    let story = reqStoryId ? items.find(i => i.id === reqStoryId) : null;
    if (!story) story = idx === 0 && top.story ? top.story : (items[idx] || items[0]);
    if (!story) return res.status(404).send("No stories available");
    const isBreaking = reqStoryId ? (top.story?.id === story.id && top.isBreaking) : (idx === 0 ? top.isBreaking : false);
    const jpg = await renderInstagramFeedCard(story, isBreaking, String(req.query.style || "auto"));
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "no-store");
    res.send(jpg);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/instagram/preview", async (req, res) => {
  try {
    const feed = await fetchLiveFeeds(false);
    const items = feed.items || [];
    const idx = Math.max(0, parseInt(req.query.index || "0", 10) || 0);
    const top = selectTopHeadline(items);
    const story = idx === 0 && top.story ? top.story : (items[idx] || items[0]);
    if (!story) return res.status(404).json({ error: "No stories available" });
    const base = (process.env.SITE_URL || "https://www.beefwire.live").replace(/\/+$/, "");
    res.json({
      ok: true,
      storyId: story.id,
      title: story.title,
      source: story.source || "BEEF WIRE",
      imageUrl: `${base}/api/instagram/card-image?storyId=${encodeURIComponent(story.id)}`,
      caption: buildInstagramCaption(story, idx === 0 ? top.isBreaking : false)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function getLinkedInstagramUserId(pageId, accessToken) {
  const envIg = (process.env.IG_USER_ID || "").trim();
  if (envIg) return envIg;
  const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}?fields=instagram_business_account&access_token=${encodeURIComponent(accessToken)}`);
  const json = await res.json();
  if (!res.ok || json.error) {
    throw new Error(json.error?.message || `Failed to lookup linked Instagram account (HTTP ${res.status})`);
  }
  return json.instagram_business_account?.id || null;
}

async function publishPostToInstagram({ force = false, index = 0 } = {}) {
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const accessToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !accessToken) {
    return { ok: false, skipped: true, reason: "Set FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN in Render." };
  }
  const igUserId = await getLinkedInstagramUserId(pageId, accessToken);
  if (!igUserId) {
    return { ok: false, skipped: true, reason: "No linked Instagram Business/Creator account found on this Facebook Page (or token needs instagram_basic & instagram_content_publish)." };
  }

  const feed = await fetchLiveFeeds(false);
  const items = feed.items || [];
  const store = readStore();
  if (!store.igAutoPost) store.igAutoPost = { postedIds: [], lastPost: null };

  const top = selectTopBeefStory(items, force ? [] : store.igAutoPost.postedIds);
  let story = index === 0 && top.story ? top.story : (items[index] || items[0]);
  if (!story) return { ok: false, skipped: true, reason: "No live stories available yet." };

  const base = (process.env.SITE_URL || "https://www.beefwire.live").replace(/\/+$/, "");
  const imageUrl = `${base}/api/instagram/card-image?storyId=${encodeURIComponent(story.id)}`;
  const isBreaking = Boolean(top.story?.id === story.id && top.isBreaking);
  const caption = buildInstagramCaption(story, isBreaking);

  // Step 1: Create Instagram media container
  const createRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image_url: imageUrl, caption, access_token: accessToken })
  });
  const createJson = await createRes.json();
  if (!createRes.ok || createJson.error || !createJson.id) {
    throw new Error(createJson.error?.message || `IG media container failed (HTTP ${createRes.status})`);
  }

  // Wait briefly for Meta to fetch and process the rendered card image before publishing
  await new Promise(r => setTimeout(r, 4500));

  // Step 2: Publish Instagram media container
  const pubRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ creation_id: createJson.id, access_token: accessToken })
  });
  const pubJson = await pubRes.json();
  if (!pubRes.ok || pubJson.error) {
    throw new Error(pubJson.error?.message || `IG publish failed (HTTP ${pubRes.status})`);
  }

  if (!store.igAutoPost.postedIds.includes(story.id)) {
    store.igAutoPost.postedIds.push(story.id);
    if (store.igAutoPost.postedIds.length > 100) store.igAutoPost.postedIds.shift();
  }
  const igMediaId = pubJson.id || null;
  let firstCommentId = null;
  if (igMediaId) {
    const articleUrl = `https://beefwire.live/?story=${encodeURIComponent(story.id)}`;
    const commentMsg = `📰 Full story & live updates on BEEF WIRE: ${articleUrl}`;
    firstCommentId = await postCommentToInstagram(igMediaId, accessToken, commentMsg);
  }

  store.igAutoPost.lastPost = {
    storyId: story.id,
    title: story.title,
    igUserId,
    igMediaId,
    firstCommentId,
    imageUrl,
    postedAt: new Date().toISOString()
  };
  writeStore(store);

  return { ok: true, posted: true, platform: "instagram", ...store.igAutoPost.lastPost };
}

app.get("/api/social/comments", (req, res) => {
  const store = readStore();
  res.json({
    ok: true,
    customTemplates: store.socialComments?.customTemplates || [],
    defaultFollowUps: DEFAULT_FOLLOWUP_COMMENTS
  });
});

app.post("/api/social/comments", (req, res) => {
  const templates = Array.isArray(req.body?.customTemplates)
    ? req.body.customTemplates.map(s => String(s || "").trim()).filter(Boolean).slice(0, 50)
    : [];
  const store = readStore();
  store.socialComments = { customTemplates: templates, updatedAt: new Date().toISOString() };
  writeStore(store);
  res.json({ ok: true, customTemplates: templates });
});

app.post("/api/social/comment", async (req, res) => {
  try {
    const message = String(req.body?.message || "").trim();
    if (!message) return res.status(400).json({ ok: false, error: "Message is required." });
    const platform = String(req.body?.platform || "both").toLowerCase();
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !rawToken) return res.status(400).json({ ok: false, error: "Facebook/Instagram credentials not configured." });

    const accessToken = await resolvePageAccessToken(pageId, rawToken);
    const store = readStore();
    const results = {};

    if (platform === "facebook" || platform === "both") {
      const fbPostId = String(req.body?.fbPostId || store.fbAutoPost?.lastPost?.fbPostId || "").trim();
      if (fbPostId) {
        results.facebook = { postId: fbPostId, commentId: await postFirstCommentToFacebook(fbPostId, accessToken, message) };
      } else {
        results.facebook = { skipped: true, reason: "No recent Facebook post ID found." };
      }
    }

    if (platform === "instagram" || platform === "both") {
      const igMediaId = String(req.body?.igMediaId || store.igAutoPost?.lastPost?.igMediaId || "").trim();
      if (igMediaId) {
        results.instagram = { mediaId: igMediaId, commentId: await postCommentToInstagram(igMediaId, rawToken, message) };
      } else {
        results.instagram = { skipped: true, reason: "No recent Instagram post ID found." };
      }
    }

    res.json({ ok: true, message, results });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/instagram/status", async (req, res) => {
  try {
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const accessToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !accessToken) {
      return res.json({ configured: false, reason: "FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN not set." });
    }
    const igUserId = await getLinkedInstagramUserId(pageId, accessToken);
    const store = readStore();
    res.json({
      configured: Boolean(igUserId),
      igUserId: igUserId || null,
      autoPostEnabled: process.env.IG_AUTO_POST_ENABLED === "true",
      lastPost: store.igAutoPost?.lastPost || null
    });
  } catch (err) {
    res.status(500).json({ configured: false, error: err.message });
  }
});

app.post("/api/instagram/publish", async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const index = Math.max(0, parseInt(req.body?.index || "0", 10) || 0);
    const result = await publishPostToInstagram({ force, index });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

async function publishStoryToInstagram({ force = false, index = 0 } = {}) {
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const accessToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !accessToken) {
    return { ok: false, skipped: true, reason: "Set FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN in Render." };
  }
  const igUserId = await getLinkedInstagramUserId(pageId, accessToken);
  if (!igUserId) {
    return { ok: false, skipped: true, reason: "No linked Instagram Business/Creator account found." };
  }

  const feed = await fetchLiveFeeds(false);
  const items = feed.items || [];
  const store = readStore();
  if (!store.igAutoStory) store.igAutoStory = { postedIds: [], lastStory: null };

  const top = selectTopHeadline(items);
  let story = index === 0 && top.story ? top.story : (items[index] || items[0]);
  if (!force && story && store.igAutoStory.postedIds.includes(story.id)) {
    story = items.find(i => i && i.id && !store.igAutoStory.postedIds.includes(i.id)) || story;
  }
  if (!story) return { ok: false, skipped: true, reason: "No live stories available yet." };

  const base = (process.env.SITE_URL || "https://www.beefwire.live").replace(/\/+$/, "");
  const imageUrl = `${base}/api/facebook/story-image?storyId=${encodeURIComponent(story.id)}`;

  const createRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ media_type: "STORIES", image_url: imageUrl, access_token: accessToken })
  });
  const createJson = await createRes.json();
  if (!createRes.ok || createJson.error || !createJson.id) {
    throw new Error(createJson.error?.message || `IG Story container failed (HTTP ${createRes.status})`);
  }

  // Instagram Stories containers need a few seconds to finish processing before media_publish
  await new Promise(resolve => setTimeout(resolve, 3500));

  const pubRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ creation_id: createJson.id, access_token: accessToken })
  });
  const pubJson = await pubRes.json();
  if (!pubRes.ok || pubJson.error) {
    throw new Error(pubJson.error?.message || `IG Story publish failed (HTTP ${pubRes.status})`);
  }

  if (!store.igAutoStory.postedIds.includes(story.id)) {
    store.igAutoStory.postedIds.push(story.id);
    if (store.igAutoStory.postedIds.length > 100) store.igAutoStory.postedIds.shift();
  }
  store.igAutoStory.lastStory = {
    storyId: story.id,
    title: story.title,
    igUserId,
    igStoryId: pubJson.id || null,
    imageUrl,
    postedAt: new Date().toISOString()
  };
  writeStore(store);

  return { ok: true, posted: true, platform: "instagram", postType: "story", ...store.igAutoStory.lastStory };
}

app.post("/api/instagram/publish-story", async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const index = Math.max(0, parseInt(req.body?.index || "0", 10) || 0);
    const result = await publishStoryToInstagram({ force, index });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== DAILY 7:45 AM MORNING DROP SCHEDULER ====================
const DAILY_POST_TZ = (process.env.SCHEDULE_TZ || "America/New_York").trim();
const DAILY_POST_HOUR = 7;
const DAILY_POST_MINUTE = 45;

function getLocalScheduleParts(tz = DAILY_POST_TZ) {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map(p => [p.type, p.value]));
  const year = parseInt(parts.year, 10);
  const month = parseInt(parts.month, 10);
  const day = parseInt(parts.day, 10);
  const daysSinceEpoch = Math.floor(Date.UTC(year, month - 1, day) / 86400000);
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour: parseInt(parts.hour, 10),
    minute: parseInt(parts.minute, 10),
    daysSinceEpoch
  };
}

// Check once per minute (America/New_York):
// - 7:45 AM, 11:45 AM, 3:45 PM, 7:45 PM ET: Mixed Rotation (YouTube Short + FB Story + IG Story; alternating vocal/non-vocal & themes)
// - 8:45 AM ET: Instagram 4:5 Beef-Only Feed Post (FB Feed stays 100% manual)
setInterval(async () => {
  const hasFbCreds = Boolean((process.env.FB_PAGE_ID || "").trim() && (process.env.FB_PAGE_ACCESS_TOKEN || "").trim());
  if (!hasFbCreds) return;

  const { dateKey, hour, minute } = getLocalScheduleParts();
  const store = readStore();
  if (!store.dailySchedule) store.dailySchedule = {};

  // 4x Daily Mixed Rotation at :45 past the hour — 7:45 AM, 11:45 AM, 3:45 PM, 7:45 PM ET
  const ROTATION_SLOTS = {
    7:  { theme: "BREAKING NEWS",   vocal: true,  separateStories: true },
    11: { theme: "COURT DOCS",      vocal: true,  separateStories: false },
    15: { theme: "BEEF WIRE ALERT", vocal: false, separateStories: true },
    19: { theme: "PRIME TIME WIRE", vocal: true,  separateStories: true }
  };
  const slotCfg = ROTATION_SLOTS[hour];
  const slotKey = `${dateKey}@${hour}:45`;
  if (slotCfg && minute === 45 && store.dailySchedule.lastShortSlot !== slotKey) {
    store.dailySchedule.lastShortSlot = slotKey;
    store.dailySchedule.lastRunDate = dateKey;
    store.dailySchedule.lastShortRunDate = dateKey;
    writeStore(store);

    // Push FB + IG Stories (different story from YT Short when separateStories is true)
    publishStoryToFacebook({ force: false }).catch(err => {
      console.error(`[Scheduled ${hour}:45 FB Story Error]`, err.message);
    });
    setTimeout(() => {
      publishStoryToInstagram({ force: false }).catch(err => {
        console.error(`[Scheduled ${hour}:45 IG Story Error]`, err.message);
      });
    }, 5000);

    // Push Public YouTube Short (with vocals on vocal slots; youtubeOnly when FB/IG already got separate stories)
    publishDailyVoicedShort({
      slotHour: hour,
      theme: slotCfg.theme,
      vocal: slotCfg.vocal,
      youtubeOnly: slotCfg.separateStories
    }).catch(err => {
      console.error(`[Scheduled ${hour}:45 YouTube Short Error]`, err.message);
    });
  }

  // 8:45 AM ET — Daily Instagram 4:5 Beef Feed Post (FB Feed handled manually by owner)
  if (hour === 8 && minute === 45 && store.dailySchedule.lastFeedRunDate !== dateKey) {
    store.dailySchedule.lastFeedRunDate = dateKey;
    writeStore(store);

    publishPostToInstagram({ force: false }).catch(err => {
      console.error("[Daily 8:45 AM IG Feed Error]", err.message);
    });
  }

  // 8:30 AM, 11:30 AM, 3:30 PM, 8:30 PM ET — 4x Daily 16:9 Horizontal YouTube Videos (Morning, Late-Morning, Afternoon & Prime-Time)
  const HORIZONTAL_YT_HOURS = [8, 11, 15, 20];
  const longSlotKey = `${dateKey}@${hour}:30`;
  if (HORIZONTAL_YT_HOURS.includes(hour) && minute === 30 && store.dailySchedule.lastLongSlot !== longSlotKey) {
    store.dailySchedule.lastLongSlot = longSlotKey;
    writeStore(store);

    publishDailyHorizontalVideo({ slotHour: hour }).catch(err => {
      console.error(`[Scheduled ${hour}:30 Horizontal YouTube Error]`, err.message);
    });
  }

  // Sunday 6:00 PM ET — Weekly Top 5 Visual Radio Show (2-Host Charon vs Fenrir Debate)
  const etDay = new Date(new Date().toLocaleString("en-US", { timeZone: DAILY_POST_TZ })).getDay();
  if (etDay === 0 && hour === 18 && minute === 0 && store.dailySchedule.lastWeeklyRecapDate !== dateKey) {
    store.dailySchedule.lastWeeklyRecapDate = dateKey;
    writeStore(store);

    publishWeeklyTop5Recap().catch(err => {
      console.error("[Sunday 6:00 PM Weekly Top 5 Recap Error]", err.message);
    });
  }

  // Hourly (:15 past every hour) — YouTube Viral Spike Detector (>= 1,000 views -> Email Alert)
  const viralSlotKey = `${dateKey}@${hour}:15`;
  if (minute === 15 && store.dailySchedule.lastViralCheckSlot !== viralSlotKey) {
    store.dailySchedule.lastViralCheckSlot = viralSlotKey;
    writeStore(store);

    checkYouTubeViralSpikes(1000).catch(err => {
      console.error("[Hourly YouTube Viral Spike Check Error]", err.message);
    });
  }
}, 60 * 1000);

// ==================== DYNAMIC OPEN GRAPH / SEO METADATA & SITEMAP ====================
function escapeMeta(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

app.get("/", async (req, res) => {
  try {
    const htmlPath = path.join(__dirname, "public", "index.html");
    let html = fs.readFileSync(htmlPath, "utf-8");
    const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
    const base = `${proto}://${req.get("host")}`;

    let title = "BEEF WIRE — 24/7 Breaking Hip-Hop News, Beef Timelines & Visual Radio";
    let description = "24/7 breaking hip-hop news, verified court dockets, interactive rap beef timelines, Hater Radar, and 24/7 Visual Hip-Hop Radio — live from Atlanta.";
    let image = `${base}/images/beefwire_cover.jpg?v=atl2`;
    let url = `${base}/`;
    let ogType = "website";

    if (req.query.story) {
      const feed = await fetchLiveFeeds(false);
      const story = (feed.items || []).find(i => i.id === req.query.story);
      if (story) {
        title = `${story.title} — BEEF WIRE`;
        description = story.snippet || description;
        if (story.image && /^https?:\/\//i.test(story.image)) image = story.image;
        url = `${base}/?story=${encodeURIComponent(story.id)}`;
        ogType = "article";
      }
    } else if (req.query.beef) {
      const store = readStore();
      const beef = (store.beefs || []).find(b => b.id === req.query.beef);
      if (beef) {
        title = `${beef.artistA} vs. ${beef.artistB} — BEEF WIRE Dossier`;
        description = beef.headline || beef.summary || description;
        const img = beef.image || beef.imageA || beef.imageB;
        if (img && /^https?:\/\//i.test(img)) image = img;
        url = `${base}/?beef=${encodeURIComponent(beef.id)}`;
        ogType = "article";
      }
    }

    const metaBlock = `<!-- OG_META_START -->
  <title>${escapeMeta(title)}</title>
  <meta name="description" content="${escapeMeta(description)}" />
  <meta name="keywords" content="breaking hip-hop news, rap beef timelines, hip-hop court docket, Wack 100 news, drill scenes, Chicago drill, NY drill, UK drill, hater radar, hip-hop radio, 24/7 rap radio, Beef Wire" />
  <meta name="author" content="BEEF WIRE Editorial" />
  <meta name="application-name" content="BEEF WIRE" />
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />
  <link rel="canonical" href="${escapeMeta(url)}" />
  <meta property="og:type" content="${ogType}" />
  <meta property="og:locale" content="en_US" />
  <meta property="og:site_name" content="BEEF WIRE" />
  <meta property="og:title" content="${escapeMeta(title)}" />
  <meta property="og:description" content="${escapeMeta(description)}" />
  <meta property="og:url" content="${escapeMeta(url)}" />
  <meta property="og:image" content="${escapeMeta(image)}" />
  <meta property="og:image:alt" content="${escapeMeta(title)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeMeta(title)}" />
  <meta name="twitter:description" content="${escapeMeta(description)}" />
  <meta name="twitter:image" content="${escapeMeta(image)}" />
  <meta name="twitter:image:alt" content="${escapeMeta(title)}" />
  <!-- OG_META_END -->`;

    html = html.replace(/<!-- OG_META_START -->[\s\S]*?<!-- OG_META_END -->/, metaBlock);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  } catch (err) {
    res.sendFile(path.join(__dirname, "public", "index.html"));
  }
});

app.get("/robots.txt", (req, res) => {
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
  const base = `${proto}://${req.get("host")}`;
  res.type("text/plain").send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\nSitemap: ${base}/sitemap.xml\n`);
});

app.get("/sitemap.xml", async (req, res) => {
  try {
    const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
    const base = `${proto}://${req.get("host")}`;
    const store = readStore();
    const feed = await fetchLiveFeeds(false).catch(() => ({ items: [] }));
    const today = new Date().toISOString().split("T")[0];

    const urls = [
      { loc: `${base}/`, priority: "1.0", changefreq: "hourly" },
      { loc: `${base}/earn`, priority: "0.8", changefreq: "weekly" },
      { loc: `${base}/radio`, priority: "0.8", changefreq: "daily" },
      { loc: `${base}/rss.xml`, priority: "0.6", changefreq: "hourly" },
      { loc: `${base}/about`, priority: "0.6", changefreq: "monthly" },
      { loc: `${base}/privacy`, priority: "0.4", changefreq: "yearly" },
      { loc: `${base}/terms`, priority: "0.4", changefreq: "yearly" },
      { loc: `${base}/contact`, priority: "0.5", changefreq: "monthly" },
      ...(store.beefs || []).map(b => ({
        loc: `${base}/?beef=${encodeURIComponent(b.id)}`,
        priority: "0.8",
        changefreq: "weekly"
      })),
      ...(feed.items || []).slice(0, 40).map(s => ({
        loc: `${base}/?story=${encodeURIComponent(s.id)}`,
        priority: "0.7",
        changefreq: "daily"
      }))
    ];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls.map(u => `  <url><loc>${escapeMeta(u.loc)}</loc><lastmod>${today}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`).join("\n") +
      `\n</urlset>\n`;
    res.type("application/xml").send(xml);
  } catch (err) {
    res.status(500).send("Sitemap unavailable");
  }
});

// ==================== THE WIRE BRIEF (EMAIL NEWSLETTER VIA RESEND + SUPABASE) ====================
const DEFAULT_NEWSLETTER_TOPICS = ["Weekly Wire Brief", "Breaking Alerts"];

function normalizeNewsletterTopics(topicsInput) {
  const allowed = new Set([
    "Weekly Wire Brief",
    "Breaking Alerts",
    "Court Watch",
    "Radio & Indie Drops",
    "Contributor Bounties"
  ]);
  const arr = Array.isArray(topicsInput)
    ? topicsInput
    : typeof topicsInput === "string" && topicsInput.trim()
      ? [topicsInput.trim()]
      : [];
  const cleaned = [...new Set(arr.map(t => String(t).trim()).filter(t => allowed.has(t)))];
  return cleaned.length ? cleaned : [...DEFAULT_NEWSLETTER_TOPICS];
}

app.get("/api/newsletter/status", (req, res) => {
  const email = String(req.query?.email || "").trim().toLowerCase();
  if (!email) return res.json({ subscribed: false, topics: [] });
  const store = readStore();
  const sub = (store.subscribers || []).find(s => s.email === email && !s.unsubscribedAt);
  if (!sub) return res.json({ subscribed: false, topics: [] });
  res.json({
    subscribed: true,
    email: sub.email,
    topics: Array.isArray(sub.topics) && sub.topics.length ? sub.topics : DEFAULT_NEWSLETTER_TOPICS,
    subscribedAt: sub.subscribedAt || sub.createdAt || null
  });
});

app.get("/api/newsletter/unsubscribe", (req, res) => {
  const token = String(req.query?.token || "").trim();
  const emailParam = String(req.query?.email || "").trim().toLowerCase();
  const store = readStore();
  if (!Array.isArray(store.subscribers)) store.subscribers = [];
  const sub = store.subscribers.find(s => (token && s.unsubscribeToken === token) || (emailParam && s.email === emailParam));
  if (sub) {
    sub.unsubscribedAt = new Date().toISOString();
    writeStore(store);
  }
  const base = getPublicSiteUrl();
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>Unsubscribed — BEEF WIRE</title></head>
  <body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#fafafa;font-family:sans-serif;padding:20px;">
    <div style="max-width:460px;background:#121319;border:1px solid rgba(229,9,20,0.4);border-radius:16px;padding:28px;text-align:center;">
      <div style="font-size:32px;margin-bottom:10px;">🎙️</div>
      <h2 style="margin:0 0 10px;color:#fff;">You've been unsubscribed</h2>
      <p style="color:#a1a1aa;line-height:1.6;margin:0 0 20px;">You won't receive further emails from <strong>The Wire Brief</strong>. You can re-subscribe anytime on BEEF WIRE.</p>
      <a href="${base}" style="display:inline-block;padding:10px 18px;background:#E50914;color:#fff;text-decoration:none;border-radius:8px;font-weight:700;">Return to BEEF WIRE →</a>
    </div>
  </body></html>`);
});

app.post("/api/newsletter/subscribe", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const name = String(req.body?.name || "").trim().slice(0, 60);
  const topics = normalizeNewsletterTopics(req.body?.topics || req.body?.channel);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Please enter a valid email address." });
  }
  const store = readStore();
  if (!Array.isArray(store.subscribers)) store.subscribers = [];
  const existing = store.subscribers.find(s => s.email === email);
  if (existing && !existing.unsubscribedAt) {
    existing.topics = topics;
    if (name) existing.name = name;
    existing.updatedAt = new Date().toISOString();
    if (!existing.unsubscribeToken) existing.unsubscribeToken = crypto.randomBytes(16).toString("hex");
    writeStore(store);
    return res.json({ ok: true, alreadySubscribed: true, updated: true, topics, count: store.subscribers.filter(s => !s.unsubscribedAt).length });
  }

  const unsubscribeToken = existing?.unsubscribeToken || crypto.randomBytes(16).toString("hex");
  if (existing) {
    existing.unsubscribedAt = null;
    existing.topics = topics;
    if (name) existing.name = name;
    existing.subscribedAt = new Date().toISOString();
    existing.unsubscribeToken = unsubscribeToken;
  } else {
    store.subscribers.push({
      email,
      name: name || undefined,
      topics,
      unsubscribeToken,
      subscribedAt: new Date().toISOString()
    });
  }
  writeStore(store);

  const base = getPublicSiteUrl();
  const unsubUrl = `${base}/api/newsletter/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
  const topicPills = topics.map(t => `<span style="display:inline-block;margin:0 6px 6px 0;padding:4px 10px;border-radius:999px;background:rgba(212,175,55,0.14);border:1px solid rgba(212,175,55,0.45);color:#D4AF37;font-size:12px;font-weight:700;">✓ ${escapeMeta(t)}</span>`).join("");

  // Send branded welcome email via Resend if configured
  sendResendEmail({
    to: email,
    subject: "🎙️ Welcome to The Wire Brief — BEEF WIRE",
    html: buildBrandedEmail({
      eyebrow: "THE WIRE BRIEF // NEWSLETTER CONFIRMED",
      heading: "You're locked into BEEF WIRE.",
      bodyHtml: `<p style="margin:0 0 12px;">Every edition delivers the Top Headline, breaking hip-hop &amp; drill court updates, and the hottest beefs moving the culture — no fluff, just verified context.</p>
        <div style="margin:14px 0 6px;font-size:11.5px;font-weight:800;letter-spacing:0.08em;color:#a1a1aa;text-transform:uppercase;">Your Active Subscriptions</div>
        <div style="margin-bottom:10px;">${topicPills}</div>`,
      ctaLabel: "Open BEEF WIRE →",
      ctaUrl: base,
      secondaryCtaLabel: "💰 Earn Bounties",
      secondaryCtaUrl: `${base}/earn`,
      footerNote: `No spam. <a href="${unsubUrl}" style="color:#a1a1aa;text-decoration:underline;">Unsubscribe anytime</a>.`
    })
  }).catch(() => {});

  res.status(201).json({
    ok: true,
    subscribed: true,
    topics,
    count: store.subscribers.filter(s => !s.unsubscribedAt).length
  });
});

app.post("/api/newsletter/send-digest", async (req, res) => {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) return res.status(400).json({ error: "RESEND_API_KEY not configured" });
  const store = readStore();
  const activeSubs = (store.subscribers || []).filter(s => s && s.email && !s.unsubscribedAt);
  if (!activeSubs.length) return res.json({ ok: true, sent: 0, message: "No active subscribers yet." });

  const feed = await fetchLiveFeeds(false).catch(() => ({ items: [] }));
  const { story, isBreaking } = selectTopHeadline(feed.items || []);
  const base = (process.env.SITE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
  const topBeefs = (store.beefs || [])
    .slice()
    .sort((a, b) => ((b.votesA || 0) + (b.votesB || 0)) - ((a.votesA || 0) + (a.votesB || 0)))
    .slice(0, 3);

  let sent = 0;
  for (const sub of activeSubs) {
    try {
      const unsubUrl = sub.unsubscribeToken
        ? `${base}/api/newsletter/unsubscribe?token=${encodeURIComponent(sub.unsubscribeToken)}`
        : `${base}/api/newsletter/unsubscribe?email=${encodeURIComponent(sub.email)}`;
      const html = buildBrandedEmail({
        eyebrow: "THE WIRE BRIEF // WEEKLY DIGEST",
        heading: story ? `${isBreaking ? "🚨 BREAKING: " : ""}${escapeMeta(story.title)}` : "This Week on BEEF WIRE",
        bodyHtml: `${story ? `<p style="margin:0 0 14px;">${escapeMeta(story.snippet || "")}</p>` : ""}
          <div style="margin:18px 0 8px;font-size:12px;font-weight:800;letter-spacing:0.08em;color:#D4AF37;text-transform:uppercase;">🔥 Most Talked About Beefs</div>
          <ul style="margin:0;padding-left:18px;">${topBeefs.map(b => `<li style="margin-bottom:6px;"><a href="${base}/?beef=${encodeURIComponent(b.id)}" style="color:#fafafa;text-decoration:none;font-weight:600;">${escapeMeta(b.artistA)} vs. ${escapeMeta(b.artistB)} →</a></li>`).join("")}</ul>`,
        ctaLabel: story ? "Read & Listen on BEEF WIRE →" : "Open BEEF WIRE →",
        ctaUrl: story ? `${base}/?story=${encodeURIComponent(story.id)}` : base,
        secondaryCtaLabel: "💰 Submit a Scoop",
        secondaryCtaUrl: `${base}/earn`,
        footerNote: `You're subscribed to The Wire Brief. <a href="${unsubUrl}" style="color:#a1a1aa;text-decoration:underline;">Unsubscribe</a>.`
      });
      const r = await sendResendEmail({
        to: sub.email,
        subject: story ? `🎙️ BEEF WIRE: ${story.title}` : "🎙️ The Weekly Wire Brief — BEEF WIRE",
        html
      });
      if (r.ok) sent++;
    } catch {}
  }
  res.json({ ok: true, sent, totalSubscribers: activeSubs.length });
});

// ==================== AUTO-GENERATED ARTIST PROFILE API ====================
const artistProfileCache = new Map();
const ARTIST_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

app.get("/api/artists/:name", async (req, res) => {
  try {
    const rawName = decodeURIComponent(req.params.name || "").trim();
    if (!rawName) return res.status(400).json({ error: "Artist name required" });
    const needle = rawName.toLowerCase();

    const store = readStore();
    const matchedBeefs = (store.beefs || []).filter(b =>
      String(b.artistA || "").toLowerCase().includes(needle) ||
      String(b.artistB || "").toLowerCase().includes(needle)
    );
    const matchedRumors = (store.rumors || []).filter(r =>
      String(r.suspect || "").toLowerCase().includes(needle) ||
      String(r.target || "").toLowerCase().includes(needle)
    );

    let votesFor = 0;
    let votesAgainst = 0;
    let activeBeefs = 0;
    const regions = new Set();
    const eras = new Set();

    matchedBeefs.forEach(b => {
      if (b.status === "ACTIVE") activeBeefs++;
      if (b.city) regions.add(b.city);
      if (b.era) eras.add(b.era);
      const isA = String(b.artistA || "").toLowerCase().includes(needle);
      votesFor += isA ? (b.votesA || 0) : (b.votesB || 0);
      votesAgainst += isA ? (b.votesB || 0) : (b.votesA || 0);
    });
    const totalVotes = votesFor + votesAgainst;
    const winRatePct = totalVotes ? Math.round((votesFor / totalVotes) * 100) : 50;

    // Cached external enrichment (Wikipedia bio + iTunes/Apple Music top tracks)
    let external = artistProfileCache.get(needle);
    if (!external || Date.now() - external.fetchedAt > ARTIST_CACHE_TTL_MS) {
      let bio = null;
      let portrait = null;
      let wikiUrl = null;
      let tracks = [];

      try {
        const wikiRes = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(rawName)}`, {
          headers: { "User-Agent": "BeefWire/1.0 (+https://beefwire.live)" }
        });
        if (wikiRes.ok) {
          const w = await wikiRes.json();
          if (w && w.type !== "disambiguation" && w.extract) {
            bio = w.extract;
            portrait = w.thumbnail?.source || null;
            wikiUrl = w.content_urls?.desktop?.page || null;
          }
        }
      } catch {}

      try {
        const itunesRes = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(rawName)}&entity=song&limit=6`);
        if (itunesRes.ok) {
          const it = await itunesRes.json();
          tracks = (it.results || []).map(t => ({
            title: t.trackName,
            album: t.collectionName,
            artist: t.artistName,
            artwork: (t.artworkUrl100 || "").replace("100x100", "200x200"),
            previewUrl: t.previewUrl || null,
            releaseYear: t.releaseDate ? String(t.releaseDate).slice(0, 4) : "",
            trackUrl: t.trackViewUrl || null
          }));
          if (!portrait && tracks[0]?.artwork) portrait = tracks[0].artwork;
        }
      } catch {}

      external = { bio, portrait, wikiUrl, tracks, fetchedAt: Date.now() };
      artistProfileCache.set(needle, external);
    }

    const q = encodeURIComponent(rawName);
    res.json({
      name: rawName,
      bio: external.bio,
      portrait: external.portrait,
      wikiUrl: external.wikiUrl,
      tracks: external.tracks,
      streamingLinks: {
        spotify: `https://open.spotify.com/search/${q}`,
        appleMusic: `https://music.apple.com/us/search?term=${q}`,
        youtube: `https://www.youtube.com/results?search_query=${q}+music`
      },
      stats: {
        totalBeefs: matchedBeefs.length,
        activeBeefs,
        votesFor,
        votesAgainst,
        totalVotes,
        winRatePct,
        regions: Array.from(regions).slice(0, 3),
        eras: Array.from(eras).slice(0, 3)
      },
      beefs: matchedBeefs.map(b => ({
        id: b.id,
        artistA: b.artistA,
        artistB: b.artistB,
        status: b.status,
        headline: b.headline || b.summary,
        era: b.era
      })),
      rumors: matchedRumors
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== OUTBOUND EMAIL FORWARDING (anthonypatejr@gmail.com) ====================
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "anthonypatejr@gmail.com";

async function sendAdminEmail(subject, html, replyTo) {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    console.log(`[Email queued locally — set RESEND_API_KEY to deliver to ${ADMIN_EMAIL}] ${subject}`);
    return { sent: false, reason: "RESEND_API_KEY not configured" };
  }
  try {
    const payload = {
      from: process.env.EMAIL_FROM || "BEEF WIRE <onboarding@resend.dev>",
      to: [ADMIN_EMAIL],
      subject,
      html
    };
    if (replyTo) payload.reply_to = replyTo;
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    if (!resp.ok) {
      const errText = await resp.text();
      console.error("Resend email error:", resp.status, errText);
      return { sent: false, reason: errText };
    }
    return { sent: true };
  } catch (err) {
    console.error("Email send failed:", err.message);
    return { sent: false, reason: err.message };
  }
}

app.post("/api/subscribe", async (req, res) => {
  const email = (req.body.email || "").trim().toLowerCase();
  const channel = (req.body.channel || "Daily Digest").trim();
  if (!email || !email.includes("@")) {
    return res.status(400).json({ error: "Valid email required" });
  }
  const store = readStore();
  if (!store.subscribers) store.subscribers = [];
  if (!store.subscribers.find(s => s.email === email)) {
    store.subscribers.push({ email, channel, createdAt: new Date().toISOString() });
    writeStore(store);
    sendAdminEmail(
      `[BEEF WIRE] New Subscriber: ${email}`,
      `<h3>New BEEF WIRE Subscriber</h3><p><strong>Email:</strong> ${email}</p><p><strong>Channel:</strong> ${channel}</p><p><strong>Total Subscribers:</strong> ${store.subscribers.length}</p>`,
      email
    );
  }
  res.status(201).json({ ok: true, count: store.subscribers.length });
});

// ==================== DISPLAY ADS & DIRECT SPONSORSHIPS ====================
app.get("/api/ads/config", (req, res) => {
  res.json({
    adsenseClientId: process.env.ADSENSE_CLIENT_ID || "",
    slots: {
      top: {
        id: "top",
        label: "SPONSORED // 24/7 RADIO PRESENTING PARTNER",
        headline: "24/7 BEEF WIRE FM — PRESENTED BY YOUR BRAND",
        subtext: "Put your streetwear label, studio, beat store, or brand in front of live hip-hop listeners 24/7.",
        cta: "Claim This Spot ($299/mo) →",
        packageName: "24/7 Radio Presenting Sponsor ($299/mo)",
        url: ""
      },
      mid: {
        id: "mid",
        label: "SPONSORED // COURT DOCKET & BEEF WIRE",
        headline: "COURT DOCKET & HATER RADAR — PRESENTED BY YOUR BRAND",
        subtext: "Fixed monthly leaderboard placement between breaking headlines and the full hip-hop beef archive.",
        cta: "Sponsor Court Docket ($199/mo) →",
        packageName: "Court Docket Sponsor ($199/mo)",
        url: ""
      },
      story: {
        id: "story",
        label: "ADVERTISEMENT // DIRECT PARTNER",
        headline: "REACH HIP-HOP FANS READING THIS BREAKING STORY",
        subtext: "Book a dedicated story-page banner or connect Google AdSense via ADSENSE_CLIENT_ID / GTM.",
        cta: "Advertise Here ($149/mo) →",
        packageName: "Story Deep-Dive Banner ($149/mo)",
        url: ""
      }
    }
  });
});

app.post("/api/sponsors/inquiry", async (req, res) => {
  const brand = (req.body.brand || "").trim();
  const email = (req.body.email || "").trim().toLowerCase();
  const website = (req.body.website || "").trim();
  const pkg = (req.body.packageName || "Direct Sponsorship").trim();
  const notes = (req.body.notes || "").trim();

  if (!brand || !email || !email.includes("@")) {
    return res.status(400).json({ error: "Brand name and a valid email are required." });
  }

  const store = readStore();
  if (!store.sponsorInquiries) store.sponsorInquiries = [];
  const inquiry = {
    id: `sp_${Date.now()}`,
    brand,
    email,
    website,
    packageName: pkg,
    notes,
    createdAt: new Date().toISOString()
  };
  store.sponsorInquiries.unshift(inquiry);
  writeStore(store);
  sendAdminEmail(
    `[BEEF WIRE Sponsor Lead] ${brand} — ${pkg}`,
    `<h3>New Sponsorship Inquiry</h3><p><strong>Brand:</strong> ${brand}</p><p><strong>Email:</strong> ${email}</p><p><strong>Package:</strong> ${pkg}</p><p><strong>Website:</strong> ${website || "N/A"}</p><p><strong>Notes:</strong> ${notes || "None"}</p>`,
    email
  );
  res.status(201).json({ ok: true, inquiry });
});

// ==================== ADSENSE COMPLIANCE: /ads.txt & TRUST PAGES ====================
const DEFAULT_ADSENSE_CLIENT = "ca-pub-1001411236749017";

app.get("/ads.txt", (req, res) => {
  const raw = (process.env.ADSENSE_CLIENT_ID || DEFAULT_ADSENSE_CLIENT).trim();
  const pubId = raw.replace(/^ca-/, "");
  res.type("text/plain");
  res.send(`google.com, ${pubId}, DIRECT, f08c47fec0942fa0\n`);
});

app.post("/api/contact", async (req, res) => {
  const name = (req.body.name || "").trim();
  const email = (req.body.email || "").trim().toLowerCase();
  const subject = (req.body.subject || "General Inquiry").trim();
  const message = (req.body.message || "").trim();
  if (!name || !email || !email.includes("@") || !message) {
    return res.status(400).json({ error: "Name, valid email, and message are required." });
  }
  const store = readStore();
  if (!store.contactMessages) store.contactMessages = [];
  store.contactMessages.unshift({
    id: `msg_${Date.now()}`,
    name,
    email,
    subject,
    message,
    createdAt: new Date().toISOString()
  });
  writeStore(store);
  sendAdminEmail(
    `[BEEF WIRE Contact] ${subject} — from ${name}`,
    `<h3>New Contact Message</h3><p><strong>From:</strong> ${name} (${email})</p><p><strong>Subject:</strong> ${subject}</p><p><strong>Message:</strong><br/>${message.replace(/\n/g, "<br/>")}</p>`,
    email
  );
  res.status(201).json({ ok: true });
});

function renderLegalPage(title, kicker, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${DEFAULT_ADSENSE_CLIENT}" crossorigin="anonymous"></script>
  <title>${title} — BEEF WIRE</title>
  <style>
    :root { --bg:#08080c; --card:#111118; --fg:#f4f4f6; --muted:#9ca3af; --red:#dc2626; --border:rgba(255,255,255,0.1); }
    * { box-sizing:border-box; margin:0; padding:0; }
    body { background:var(--bg); color:var(--fg); font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; line-height:1.65; }
    a { color:#f87171; text-decoration:none; }
    a:hover { text-decoration:underline; }
    header { border-bottom:1px solid var(--border); padding:16px 24px; display:flex; justify-content:space-between; align-items:center; background:rgba(8,8,12,0.92); position:sticky; top:0; }
    .logo { font-weight:900; font-size:22px; letter-spacing:0.04em; color:#fff; }
    .logo span { color:var(--red); }
    nav { display:flex; gap:18px; font-size:13px; }
    main { max-width:820px; margin:40px auto; padding:0 20px 64px; }
    .kicker { font-size:11px; letter-spacing:0.14em; color:#f59e0b; text-transform:uppercase; font-weight:700; margin-bottom:8px; }
    h1 { font-size:34px; line-height:1.15; margin-bottom:20px; }
    h2 { font-size:20px; margin:28px 0 10px; color:#fff; }
    p, li { color:#d1d5db; margin-bottom:12px; font-size:15px; }
    ul { padding-left:20px; margin-bottom:14px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:24px; margin-top:20px; }
    .input { width:100%; padding:11px 14px; border-radius:10px; border:1px solid var(--border); background:#0a0a10; color:#fff; font-size:14px; margin-bottom:12px; }
    .btn { background:var(--red); color:#fff; border:none; padding:12px 18px; border-radius:10px; font-weight:700; cursor:pointer; font-size:14px; }
    footer { border-top:1px solid var(--border); padding:24px; text-align:center; font-size:13px; color:var(--muted); }
    footer a { color:var(--muted); margin:0 10px; }
  </style>
</head>
<body>
  <header>
    <a href="/" class="logo">BEEF<span>WIRE</span></a>
    <nav>
      <a href="/">Home</a>
      <a href="/about">About</a>
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms of Service</a>
      <a href="/contact">Contact</a>
    </nav>
  </header>
  <main>
    <div class="kicker">${kicker}</div>
    <h1>${title}</h1>
    ${bodyHtml}
  </main>
  <footer>
    <div>© ${new Date().getFullYear()} BEEF WIRE. Independent Hip-Hop Journalism &amp; Cultural Archive.</div>
    <div style="margin-top:8px;">
      <a href="/">Home</a> · <a href="/about">About</a> · <a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a> · <a href="/contact">Contact</a>
    </div>
  </footer>
</body>
</html>`;
}

app.get("/about", (req, res) => {
  res.send(renderLegalPage("About BEEF WIRE", "EDITORIAL MISSION & PLATFORM", `
    <p><strong>BEEF WIRE</strong> is an independent hip-hop journalism platform, live breaking wire, multi-station 24/7 radio network, and community hub dedicated to documenting hip-hop's pivotal rivalries, court dockets, regional drill scenes, and rising artists from 1984 to today.</p>
    <h2>What You Can Do on BEEF WIRE</h2>
    <ul>
      <li><strong>Video Wall &amp; Breaking Focus:</strong> Curated viral hip-hop confrontations, bodycam updates, and industry breakdowns with instant playback.</li>
      <li><strong>Longform Investigative Articles &amp; Live Wire:</strong> 50+ in-depth features paired with an automated 30-minute news checker covering hip-hop's biggest stories, complete with Read-Aloud audio and bookmarking.</li>
      <li><strong>24/7 Multi-Station BEEF WIRE FM:</strong> Nonstop hip-hop, drill, trap, and classic diss-track radio across dedicated stations (Main FM, Drill Heat FM, Diss &amp; Beef Classics, Down South &amp; Trap, and East Coast &amp; NY FM) with a full-screen player and continuous mini-player mode.</li>
      <li><strong>User Profiles &amp; Artist Showcase:</strong> Full-screen member profiles where fans can follow, co-sign, and leave wall shoutouts — and where independent &amp; local artists can enable <strong>Artist Mode</strong> to showcase their music videos, social links, and submit tracks for BEEF WIRE Radio consideration.</li>
      <li><strong>Community Safety &amp; Reporting:</strong> Built-in reporting tools allowing any visitor to flag app bugs or user misconduct directly to the BEEF WIRE moderation team.</li>
    </ul>
    <h2>Editorial Independence</h2>
    <p>BEEF WIRE is strictly a news, commentary, music discovery, and archival publication. We do not endorse or promote violence, harassment, or illegal activity. For corrections, press inquiries, or copyright notices, please visit our <a href="/contact">Contact page</a>.</p>
  `));
});

app.get("/privacy", (req, res) => {
  res.send(renderLegalPage("Privacy & Cookies Policy", "EFFECTIVE DECEMBER 2026", `
    <p>Your privacy matters to us. This Privacy &amp; Cookies Policy explains what information <strong>BEEF WIRE</strong> collects, how cookies and browser storage are used, and how you control your data.</p>
    <h2>1. Information We Collect</h2>
    <ul>
      <li><strong>Google Sign-In &amp; Session Data:</strong> When you sign in with Google, we receive your public display name, email address, and profile avatar. Sessions use signed tokens stored in your browser so you remain logged in across refreshes for up to <strong>14 days</strong>, after which you are automatically signed out (or immediately when you click Sign Out).</li>
      <li><strong>User Profiles &amp; Artist Showcase:</strong> If you customize your BEEF WIRE profile, we store your chosen <code>@handle</code>, bio, city, Artist Mode settings, featured YouTube track link, social media URLs, followers, co-signs, and public wall shoutouts.</li>
      <li><strong>Comments, Reports &amp; Contact Forms:</strong> When you post comments, submit a visitor bug/user report, subscribe to our wire, or use our Contact form, we store the submitted text and optional contact email so we can moderate and respond.</li>
      <li><strong>Analytics &amp; Usage Data:</strong> We use Google Tag Manager and basic server telemetry to understand traffic, popular stories, and technical performance.</li>
    </ul>
    <h2>2. Cookies &amp; Browser Local Storage</h2>
    <ul>
      <li><strong>Essential Storage (Always Active):</strong> Used to keep you signed in (14-day session token), remember your Cookie Settings consent, save bookmarked articles, and store your Wire Cred &amp; player preferences.</li>
      <li><strong>Advertising Cookies (Google AdSense):</strong> We use third-party advertising partners, including <strong>Google AdSense</strong>, which use cookies (such as the DoubleClick cookie) to serve ads based on your prior visits to BEEF WIRE or other websites.</li>
      <li><strong>Managing Your Choices:</strong> You can update your preferences anytime via <strong>Cookie Settings</strong> in the BEEF WIRE footer, or opt out of personalized ads at <a href="https://adssettings.google.com" target="_blank" rel="noopener">Google Ads Settings</a> and <a href="https://www.aboutads.info/choices/" target="_blank" rel="noopener">www.aboutads.info</a>.</li>
    </ul>
    <h2>3. Embedded YouTube Content &amp; API Services</h2>
    <p>BEEF WIRE streams official music videos, radio playlists, and artist showcase tracks via embedded YouTube players and YouTube API Services. Your interaction with embedded YouTube media is governed by the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Google Privacy Policy</a> and <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube Terms of Service</a>.</p>
    <h2>4. Data Access, Corrections &amp; Deletion</h2>
    <p>You may edit your profile at any time inside the BEEF WIRE Profile App. To request permanent deletion of your account, profile, comments, or reports, please reach out via our <a href="/contact">Contact page</a>.</p>
  `));
});

app.get("/terms", (req, res) => {
  res.send(renderLegalPage("Terms of Service", "LAST UPDATED DECEMBER 2026", `
    <p>By accessing or using <strong>BEEF WIRE</strong>, you agree to be bound by these Terms of Service and our <a href="/privacy">Privacy &amp; Cookies Policy</a>.</p>
    <h2>1. Editorial &amp; Informational Purpose</h2>
    <p>All articles, beef timelines, court docket summaries, and 24/7 radio broadcasts on BEEF WIRE are provided for informational, journalistic, and entertainment purposes only. Nothing on this site constitutes legal advice.</p>
    <h2>2. User Profiles, Artist Mode &amp; Radio Submissions</h2>
    <p>Signed-in members may create a public profile, follow and co-sign other members, post profile wall shoutouts, and enable <strong>Artist Mode</strong> to promote their music. By submitting a track or YouTube link to BEEF WIRE Radio or your Artist Showcase, you confirm you have the right to share that link and understand that inclusion in live radio rotation is at BEEF WIRE's editorial discretion.</p>
    <h2>3. Community Guidelines &amp; Reporting</h2>
    <p>Users agree not to post hate speech, threats of violence, doxxing, harassment, impersonation, spam, or illegal content. Visitors can report app issues or user misconduct at any time using the <strong>Report Issue / User</strong> tool. We reserve the right to remove content or suspend accounts that violate these standards.</p>
    <h2>4. Intellectual Property &amp; DMCA</h2>
    <p>All original editorial text, dossiers, and site design belong to BEEF WIRE. All embedded music videos and podcast clips are streamed via official YouTube embeds and remain the property of their respective copyright holders. If you believe any content infringes your copyright, please notify us immediately via our <a href="/contact">Contact page</a> for prompt removal.</p>
    <h2>5. Disclaimer</h2>
    <p>BEEF WIRE is provided "as is" without warranties of any kind. We are not responsible for the content, availability, or practices of external third-party websites linked from our news feed or user profiles.</p>
  `));
});

app.get("/radio", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "radio.html"));
});

app.get("/earn", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ==================== CONTRIBUTOR & TIPSTER EARNING PORTAL API ====================
const EARN_SUBMISSIONS_FILE = path.join(DATA_DIR, "earn_submissions.json");

function readEarnSubmissions() {
  try {
    if (!fs.existsSync(EARN_SUBMISSIONS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(EARN_SUBMISSIONS_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeEarnSubmissions(list) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(EARN_SUBMISSIONS_FILE, JSON.stringify(list.slice(0, 500), null, 2), "utf8");
  } catch (err) {
    console.warn("Failed to write earn submissions:", err.message);
  }
}

app.post("/api/earn/submit", async (req, res) => {
  try {
    const {
      name = "",
      socialHandle = "",
      email = "",
      lanes = [],
      payoutMethod = "Cash App",
      payoutHandle = "",
      details = "",
      receiptsUrl = ""
    } = req.body || {};

    const cleanName = String(name).trim().slice(0, 80);
    const cleanSocial = String(socialHandle).trim().slice(0, 80);
    const cleanEmail = String(email).trim().slice(0, 120);
    const cleanLanes = (Array.isArray(lanes) ? lanes : [lanes]).map(l => String(l || "").trim()).filter(Boolean).slice(0, 6);
    const cleanPayoutMethod = String(payoutMethod || "Cash App").trim().slice(0, 60);
    const cleanPayoutHandle = String(payoutHandle || "").trim().slice(0, 80);
    const cleanDetails = String(details).trim().slice(0, 2000);
    const cleanReceipts = String(receiptsUrl).trim().slice(0, 400);

    if (!cleanName || !cleanSocial || !cleanEmail || !cleanDetails || !cleanReceipts) {
      return res.status(400).json({ error: "Please complete all required fields, including your receipts/source link." });
    }
    if (!cleanLanes.length) {
      return res.status(400).json({ error: "Please select at least one Contributor Lane." });
    }

    const laneSummary = cleanLanes.join(", ");
    const submission = {
      id: `earn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      socialHandle: cleanSocial,
      email: cleanEmail,
      lanes: cleanLanes,
      payoutMethod: cleanPayoutMethod,
      payoutHandle: cleanPayoutHandle,
      details: cleanDetails,
      receiptsUrl: cleanReceipts,
      createdAt: new Date().toISOString()
    };

    // 1. Always persist locally so no submission is ever lost
    const all = readEarnSubmissions();
    all.unshift(submission);
    writeEarnSubmissions(all);

    // 2. Also surface in Admin Reports Inbox for instant visibility
    try {
      const reports = readReports();
      reports.unshift({
        id: submission.id,
        type: "app_issue",
        category: `💰 EARN: ${cleanLanes[0]}`,
        targetUser: cleanSocial,
        details: `${cleanName} (${cleanSocial}) — Payout: ${cleanPayoutMethod} ${cleanPayoutHandle ? `(${cleanPayoutHandle})` : ""} | Receipts: ${cleanReceipts} | ${cleanDetails}`,
        contactEmail: cleanEmail,
        reporterName: cleanName,
        pageUrl: "/earn",
        status: "open",
        createdAt: submission.createdAt
      });
      writeReports(reports);
    } catch {}

    // 3. Send formatted HTML email via Resend if RESEND_API_KEY is configured
    const notifyTo = (process.env.EARN_NOTIFY_EMAIL || OWNER_ADMIN_EMAIL || "anthonypatejr@gmail.com").trim();
    const subject = `[BEEF WIRE EARN] New Submission from ${cleanName} (${laneSummary})`;
    let emailSent = false;
    const resendKey = (process.env.RESEND_API_KEY || "").trim();
    if (resendKey) {
      try {
        const htmlBody = `
          <div style="font-family:Arial,sans-serif;background:#0b0c10;color:#f8fafc;padding:24px;border-radius:12px;border:1px solid #E50914;">
            <div style="font-size:12px;letter-spacing:2px;color:#D4AF37;font-weight:800;">BEEF WIRE // CONTRIBUTOR &amp; TIPSTER PORTAL</div>
            <h2 style="margin:8px 0 16px;color:#ffffff;">New Submission from ${cleanName}</h2>
            <table style="width:100%;border-collapse:collapse;font-size:14px;">
              <tr><td style="padding:6px 0;color:#9ca3af;width:160px;">Name / Stage Name</td><td style="padding:6px 0;color:#fff;font-weight:700;">${cleanName}</td></tr>
              <tr><td style="padding:6px 0;color:#9ca3af;">Social Handle</td><td style="padding:6px 0;color:#fff;">${cleanSocial}</td></tr>
              <tr><td style="padding:6px 0;color:#9ca3af;">Email</td><td style="padding:6px 0;color:#fff;">${cleanEmail}</td></tr>
              <tr><td style="padding:6px 0;color:#9ca3af;">Contributor Lane</td><td style="padding:6px 0;color:#D4AF37;font-weight:700;">${laneSummary}</td></tr>
              <tr><td style="padding:6px 0;color:#9ca3af;">Payout / Perk</td><td style="padding:6px 0;color:#fff;">${cleanPayoutMethod}${cleanPayoutHandle ? ` (${cleanPayoutHandle})` : ""}</td></tr>
              <tr><td style="padding:6px 0;color:#9ca3af;">Receipts / Link</td><td style="padding:6px 0;color:#E50914;">${cleanReceipts}</td></tr>
            </table>
            <div style="margin-top:16px;padding:14px;background:#141620;border-left:3px solid #E50914;border-radius:8px;white-space:pre-wrap;line-height:1.5;">${cleanDetails}</div>
          </div>
        `;
        const emailRes = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { "Authorization": `Bearer ${resendKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: process.env.RESEND_FROM_EMAIL || "BEEF WIRE <onboarding@resend.dev>",
            to: [notifyTo],
            reply_to: cleanEmail,
            subject,
            html: htmlBody
          })
        });
        emailSent = emailRes.ok;
      } catch (e) {
        console.warn("Resend earn email failed:", e.message);
      }
    }

    res.json({ ok: true, id: submission.id, emailSent });
  } catch (err) {
    res.status(500).json({ error: "Failed to submit scoop", details: err.message });
  }
});

app.get("/api/admin/earn", requireOwnerAdmin, (req, res) => {
  res.json({ submissions: readEarnSubmissions() });
});

app.get("/contact", (req, res) => {
  res.send(renderLegalPage("Contact BEEF WIRE", "EDITORIAL, DMCA & SPONSORSHIPS", `
    <p>Have a news correction, press inquiry, DMCA/copyright notice, or sponsorship question? Send us a message below and our team will respond within 24–48 hours.</p>
    <div class="card">
      <form id="contact-form">
        <label style="display:block;font-size:12px;color:#9ca3af;margin-bottom:4px;">YOUR NAME *</label>
        <input class="input" id="c-name" type="text" required placeholder="Your name or organization" />
        <label style="display:block;font-size:12px;color:#9ca3af;margin-bottom:4px;">EMAIL ADDRESS *</label>
        <input class="input" id="c-email" type="email" required placeholder="you@example.com" />
        <label style="display:block;font-size:12px;color:#9ca3af;margin-bottom:4px;">SUBJECT</label>
        <select class="input" id="c-subject">
          <option>Editorial / News Correction</option>
          <option>Advertising &amp; Sponsorships</option>
          <option>DMCA / Copyright Inquiry</option>
          <option>Privacy / Data Request</option>
          <option>General Feedback</option>
        </select>
        <label style="display:block;font-size:12px;color:#9ca3af;margin-bottom:4px;">MESSAGE *</label>
        <textarea class="input" id="c-message" rows="4" required placeholder="How can we help?"></textarea>
        <div id="c-status" style="font-size:13px;margin-bottom:10px;color:#f59e0b;"></div>
        <button class="btn" type="submit">Send Message →</button>
      </form>
    </div>
    <script>
      document.getElementById("contact-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const st = document.getElementById("c-status");
        st.textContent = "Sending...";
        try {
          const r = await fetch("/api/contact", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: document.getElementById("c-name").value,
              email: document.getElementById("c-email").value,
              subject: document.getElementById("c-subject").value,
              message: document.getElementById("c-message").value
            })
          });
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || "Failed to send");
          st.style.color = "#4ade80";
          st.textContent = "✅ Message sent! We'll reply shortly.";
          e.target.reset();
        } catch (err) {
          st.style.color = "#ef4444";
          st.textContent = err.message;
        }
      });
    </script>
  `));
});

// ==================== FALLEN ICONS & HIP-HOP PILLARS (IN MEMORIAM) ====================
const HIPHOP_MEMORIALS = [
  { id: "tupac", name: "2Pac (Tupac Shakur)", years: "1971 – 1996", region: "WEST COAST / HARLEM", era: "90S", role: "MC, Actor & Revolutionary Voice", legacy: "One of the most influential artists in music history. Bridged street realism, poetry, and activism across 'Me Against the World', 'All Eyez on Me', and 'Makaveli'.", classics: "California Love · Dear Mama · Ambitionz az a Ridah · Changes" },
  { id: "biggie", name: "The Notorious B.I.G.", years: "1972 – 1997", region: "BROOKLYN, NY", era: "90S", role: "MC & Storytelling Pillar", legacy: "Redefined East Coast hip-hop with effortless flow, cinematic storytelling, and larger-than-life charisma on 'Ready to Die' and 'Life After Death'.", classics: "Juicy · Big Poppa · Hypnotize · Suicidal Thoughts" },
  { id: "nipsey", name: "Nipsey Hussle", years: "1985 – 2019", region: "CRENSHAW, LA", era: "MODERN", role: "MC, Entrepreneur & Community Leader", legacy: "Pioneered independent ownership ('Proud2Pay'), invested directly into South Los Angeles, and left a blueprint for generational wealth through 'Victory Lap'.", classics: "Grinding All My Life · Last Time That I Checc'd · Hussle & Motivate" },
  { id: "dmx", name: "DMX (Earl Simmons)", years: "1970 – 2021", region: "YONKERS, NY", era: "2000S", role: "MC & Ruff Ryders Icon", legacy: "First artist to debut his first five studio albums at No. 1 on the Billboard 200. Brought unmatched raw vulnerability, prayer, and stadium energy to hip-hop.", classics: "Ruff Ryders' Anthem · Party Up · Slippin' · X Gon' Give It to Ya" },
  { id: "pop-smoke", name: "Pop Smoke", years: "1999 – 2020", region: "CANARSIE, BROOKLYN", era: "MODERN", role: "NY Drill Pioneer", legacy: "Fused Brooklyn grit with UK drill production to launch a global sound. His posthumous debut 'Shoot for the Stars, Aim for the Moon' topped charts worldwide.", classics: "Welcome to the Party · Dior · For the Night · Mood Swings" },
  { id: "takeoff", name: "Takeoff (Migos)", years: "1994 – 2022", region: "LAWRENCEVILLE, GA", era: "MODERN", role: "MC & Triplet-Flow Architect", legacy: "The lyrical backbone of Migos, helping transform modern trap cadences and Atlanta's global dominance across 'Culture' and 'The Last Rocket'.", classics: "Bad and Boujee · T-Shirt · Last Memory · Hotel Lobby" },
  { id: "young-dolph", name: "Young Dolph", years: "1985 – 2021", region: "MEMPHIS, TN", era: "MODERN", role: "Independent Mogul (PRE)", legacy: "Turned down major-label deals to build Paper Route Empire on his own terms, mentoring Key Glock and uplifting Memphis communities.", classics: "100 Shots · Major · Talking to My Scale · RNB" },
  { id: "juice-wrld", name: "Juice WRLD", years: "1998 – 2019", region: "CHICAGO, IL", era: "MODERN", role: "Freestyle & Emo-Rap Pioneer", legacy: "A generational freestyler who blended hip-hop with rock and emotional honesty, inspiring millions of young fans worldwide.", classics: "Lucid Dreams · All Girls Are the Same · Robbery · Wishing Well" },
  { id: "xxxtentacion", name: "XXXTENTACION", years: "1998 – 2018", region: "SOUTH FLORIDA", era: "MODERN", role: "SoundCloud Era Pioneer", legacy: "Broke genre boundaries between lo-fi, punk, R&B, and rap, helping define the SoundCloud generation with '17' and '?'.", classics: "SAD! · Moonlight · Jocelyn Flores · Look at Me!" },
  { id: "mac-miller", name: "Mac Miller", years: "1992 – 2018", region: "PITTSBURGH, PA", era: "2000S", role: "MC, Producer & Musician", legacy: "Evolved from independent mixtape phenom to a deeply respected jazz-rap producer and songwriter on 'Swimming' and 'Circles'.", classics: "Self Care · Weekend · Good News · Donald Trump" },
  { id: "mf-doom", name: "MF DOOM", years: "1971 – 2020", region: "LONG ISLAND, NY", era: "2000S", role: "Underground Legend & Producer", legacy: "Your favorite rapper's favorite rapper. Master of internal rhyme schemes and cartoon-villain worldbuilding on 'Madvillainy' and 'MM..FOOD'.", classics: "Accordion · Doomsday · Rapp Snitch Knishes · All Caps" },
  { id: "prodigy", name: "Prodigy (Mobb Deep)", years: "1974 – 2017", region: "QUEENSBRIDGE, NY", era: "90S", role: "Hardcore East Coast Pillar", legacy: "Alongside Havoc, crafted the quintessential gritty New York street classic 'The Infamous' and defined 90s Queensbridge lyricism.", classics: "Shook Ones, Pt. II · Survival of the Fittest · Keep It Thoro" },
  { id: "big-l", name: "Big L", years: "1974 – 1999", region: "HARLEM, NY", era: "90S", role: "Punchline & Freestyle Legend", legacy: "Widely revered as one of the sharpest punchline lyricists and freestylers ever to touch a mic, influencing generations of Harlem MCs.", classics: "Put It On · MVP · Ebonics · 98 Freestyle" },
  { id: "pimp-c", name: "Pimp C (UGK)", years: "1973 – 2007", region: "PORT ARTHUR, TX", era: "90S", role: "Southern Hip-Hop Architect", legacy: "Co-founder of UGK whose soulful production and unapologetic Texas drawl laid the foundation for Southern rap's rise.", classics: "Int'l Players Anthem · Pocket Full of Stones · One Day" },
  { id: "rich-homie-quan", name: "Rich Homie Quan", years: "1989 – 2024", region: "ATLANTA, GA", era: "MODERN", role: "Melodic Trap Pioneer", legacy: "A defining voice of 2010s Atlanta melodic trap through 'Type of Way', 'Flex', and the iconic Rich Gang era.", classics: "Type of Way · Flex (Ooh, Ooh, Ooh) · Lifestyle" },
  { id: "fatman-scoop", name: "Fatman Scoop", years: "1971 – 2024", region: "NEW YORK, NY", era: "2000S", role: "Iconic Voice & Club Pillar", legacy: "One of hip-hop's most unmistakable hype voices, energizing global dancefloors and classic records with Missy Elliott and Mariah Carey.", classics: "Be Faithful · Lose Control · It's Like That" },
  { id: "dj-clark-kent", name: "DJ Clark Kent", years: "1966 – 2024", region: "BROOKLYN, NY", era: "EXECS", role: "Producer, DJ & Sneaker Icon", legacy: "Discovered and produced for Jay-Z, Biggie, and Mariah Carey while shaping hip-hop's sneaker culture for over three decades.", classics: "Brooklyn's Finest · Sky's the Limit · Player's Anthem" },
  { id: "irv-gotti", name: "Irv Gotti", years: "1970 – 2025", region: "QUEENS, NY", era: "EXECS", role: "Murder Inc. Co-Founder & Producer", legacy: "Executive architect behind Murder Inc. Records, launching Ja Rule and Ashanti and crafting era-defining early-2000s hip-hop/R&B crossover hits.", classics: "Always on Time · Foolish · What's Luv? · Can I Live" }
];

app.get("/api/memorials", (req, res) => {
  const store = readStore();
  const counts = store.memorialTributes || {};
  const list = HIPHOP_MEMORIALS.map(m => ({
    ...m,
    tributes: counts[m.id] || 0
  }));
  res.json(list);
});

app.post("/api/memorials/:id/tribute", (req, res) => {
  const icon = HIPHOP_MEMORIALS.find(m => m.id === req.params.id);
  if (!icon) return res.status(404).json({ error: "Icon not found" });
  const store = readStore();
  if (!store.memorialTributes) store.memorialTributes = {};
  store.memorialTributes[icon.id] = (store.memorialTributes[icon.id] || 0) + 1;
  writeStore(store);
  res.json({ id: icon.id, tributes: store.memorialTributes[icon.id] });
});

// ==================== FACEBOOK GRAPH API AUTO-POSTER (UNIFIED) ====================
const PUBLIC_SITE_URL = (process.env.PUBLIC_SITE_URL || process.env.SITE_URL || "https://beefwire.live").replace(/\/$/, "");

app.post("/api/facebook/post-latest", async (req, res) => {
  try {
    const result = await publishHeadlineToFacebook({ force: Boolean(req.body?.force), siteUrl: PUBLIC_SITE_URL });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== LIVE WIRE CHAT, BRACKET, REQUESTS, RSS, EMBED & ADMIN ====================
// ==================== SOUNDCLOUD-STYLE RADIO TIMED COMMENTS & REACTIONS ====================
function getRadioSocialEntry(store, rawTrackId) {
  const trackId = String(rawTrackId || "default").slice(0, 120);
  if (!store.radioSocial) store.radioSocial = {};
  if (!store.radioSocial[trackId]) {
    store.radioSocial[trackId] = {
      likes: 0,
      reactions: { fire: 0, cap: 0, skull: 0, hundred: 0 },
      comments: []
    };
  }
  return { trackId, entry: store.radioSocial[trackId] };
}

app.get("/api/radio/social/:trackId", (req, res) => {
  const store = readStore();
  const { trackId, entry } = getRadioSocialEntry(store, req.params.trackId);
  res.json({ ok: true, trackId, ...entry });
});

app.post("/api/radio/social/:trackId/react", (req, res) => {
  const store = readStore();
  const { trackId, entry } = getRadioSocialEntry(store, req.params.trackId);
  const type = String(req.body?.type || "fire").toLowerCase();
  if (type === "like") {
    entry.likes = (entry.likes || 0) + 1;
  } else if (["fire", "cap", "skull", "hundred"].includes(type)) {
    entry.reactions[type] = (entry.reactions[type] || 0) + 1;
  }
  writeStore(store);
  res.json({ ok: true, trackId, ...entry });
});

app.post("/api/radio/social/:trackId/comment", (req, res) => {
  const store = readStore();
  const { trackId, entry } = getRadioSocialEntry(store, req.params.trackId);
  const text = String(req.body?.text || "").trim().slice(0, 180);
  if (!text) return res.status(400).json({ ok: false, error: "Comment text is required." });
  const user = String(req.body?.user || "Listener").trim().slice(0, 28) || "Listener";
  const pct = Math.max(0, Math.min(100, Number(req.body?.pct) || 0));
  const timeLabel = String(req.body?.timeLabel || "0:00").slice(0, 12);
  const comment = {
    id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    user,
    text,
    pct: Math.round(pct * 10) / 10,
    timeLabel,
    createdAt: new Date().toISOString()
  };
  entry.comments.push(comment);
  if (entry.comments.length > 80) entry.comments.shift();
  writeStore(store);
  res.json({ ok: true, trackId, comment, ...entry });
});

// ==================== LIVE SYNCED LYRICS API (LRCLIB) ====================
function parseLrcText(lrc) {
  if (!lrc) return [];
  const lines = [];
  const rx = /\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)/;
  for (const raw of String(lrc).split("\n")) {
    const m = raw.match(rx);
    if (!m) continue;
    const sec = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
    const text = (m[3] || "").trim();
    if (text) lines.push({ time: Math.round(sec * 10) / 10, text });
  }
  return lines;
}

app.get("/api/radio/lyrics", async (req, res) => {
  try {
    const artist = String(req.query.artist || "").trim();
    const title = String(req.query.title || "").trim();
    const q = `${artist} ${title}`.replace(/\(.*?\)|\[.*?\]|official|video|audio|hd|4k/gi, "").replace(/\s+/g, " ").trim();
    if (!q) return res.json({ ok: false, synced: false, lines: [] });

    const apiRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
      headers: { "User-Agent": "BeefWireFM/1.0 (https://beefwire.live)" },
      signal: AbortSignal.timeout(7000)
    });
    if (!apiRes.ok) return res.json({ ok: false, synced: false, lines: [] });
    const results = await apiRes.json();
    const best = Array.isArray(results) ? (results.find(r => r.syncedLyrics) || results[0]) : null;
    if (!best) return res.json({ ok: false, synced: false, lines: [] });

    if (best.syncedLyrics) {
      const parsed = parseLrcText(best.syncedLyrics);
      if (parsed.length) return res.json({ ok: true, synced: true, lines: parsed, trackName: best.trackName, artistName: best.artistName });
    }
    if (best.plainLyrics) {
      const plain = String(best.plainLyrics).split("\n").map(t => t.trim()).filter(Boolean).map((text, i) => ({ time: i * 4, text }));
      return res.json({ ok: true, synced: false, lines: plain, trackName: best.trackName, artistName: best.artistName });
    }
    res.json({ ok: false, synced: false, lines: [] });
  } catch {
    res.json({ ok: false, synced: false, lines: [] });
  }
});

app.get("/api/chat", (req, res) => {
  const store = readStore();
  res.json((store.chatMessages || []).slice(0, 50));
});

app.post("/api/chat", (req, res) => {
  const user = (req.body.user || "Listener").trim().slice(0, 32);
  const text = (req.body.text || "").trim().slice(0, 240);
  if (!text) return res.status(400).json({ error: "Message required" });
  const store = readStore();
  if (!store.chatMessages) store.chatMessages = [];
  const msg = { id: `ch_${Date.now()}`, user, text, createdAt: new Date().toISOString() };
  store.chatMessages.unshift(msg);
  store.chatMessages = store.chatMessages.slice(0, 80);
  writeStore(store);
  res.status(201).json(msg);
});

const BRACKET_MATCHUPS = [
  { id: "m1", round: "QUARTERFINAL 1", sideA: "Kendrick Lamar vs. Drake", sideB: "2Pac vs. Biggie" },
  { id: "m2", round: "QUARTERFINAL 2", sideA: "Nas vs. Jay-Z", sideB: "50 Cent vs. Ja Rule" },
  { id: "m3", round: "QUARTERFINAL 3", sideA: "Pusha T vs. Drake", sideB: "Ice Cube vs. N.W.A" },
  { id: "m4", round: "QUARTERFINAL 4", sideA: "Gucci Mane vs. Jeezy", sideB: "DJ Vlad vs. Boosie" }
];

app.get("/api/bracket", (req, res) => {
  const store = readStore();
  const votes = store.bracketVotes || {};
  res.json(BRACKET_MATCHUPS.map(m => ({
    ...m,
    votesA: (votes[m.id] && votes[m.id].A) || 0,
    votesB: (votes[m.id] && votes[m.id].B) || 0
  })));
});

app.post("/api/bracket/vote", (req, res) => {
  const { id, side } = req.body || {};
  if (!BRACKET_MATCHUPS.find(m => m.id === id) || (side !== "A" && side !== "B")) {
    return res.status(400).json({ error: "Invalid matchup or side" });
  }
  const store = readStore();
  if (!store.bracketVotes) store.bracketVotes = {};
  if (!store.bracketVotes[id]) store.bracketVotes[id] = { A: 0, B: 0 };
  store.bracketVotes[id][side] += 1;
  writeStore(store);
  res.json({ id, votesA: store.bracketVotes[id].A, votesB: store.bracketVotes[id].B });
});

app.get("/api/radio/requests", (req, res) => {
  const store = readStore();
  res.json((store.songRequests || []).slice(0, 20));
});

app.post("/api/radio/requests", (req, res) => {
  const artist = (req.body.artist || "").trim().slice(0, 80);
  const track = (req.body.track || "").trim().slice(0, 80);
  const shoutout = (req.body.shoutout || "").trim().slice(0, 140);
  const priority = Boolean(req.body.priority);
  if (!artist || !track) return res.status(400).json({ error: "Artist and track are required" });
  const store = readStore();
  if (!store.songRequests) store.songRequests = [];
  const item = { id: `req_${Date.now()}`, artist, track, shoutout, priority, createdAt: new Date().toISOString() };
  store.songRequests.unshift(item);
  store.songRequests = store.songRequests.slice(0, 50);
  writeStore(store);
  if (priority) {
    sendAdminEmail(
      `[BEEF WIRE FM] Priority Song/Indie Spin Request: ${artist} — ${track}`,
      `<h3>Priority 24/7 FM Request</h3><p><strong>Artist:</strong> ${artist}</p><p><strong>Track:</strong> ${track}</p><p><strong>Shoutout/Contact:</strong> ${shoutout || "N/A"}</p>`
    );
  }
  res.status(201).json(item);
});

app.get("/rss.xml", async (req, res) => {
  try {
    const feed = await fetchLiveFeeds(false);
    const itemsXml = (feed.items || []).slice(0, 25).map(item => {
      const link = item.storyId ? `${PUBLIC_SITE_URL}/?story=${encodeURIComponent(item.storyId)}` : (item.link || PUBLIC_SITE_URL);
      const esc = s => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return `<item><title>${esc(item.title)}</title><link>${esc(link)}</link><pubDate>${new Date(item.pubDate || Date.now()).toUTCString()}</pubDate><description>${esc(item.summary || item.title)}</description></item>`;
    }).join("");
    res.type("application/rss+xml");
    res.send(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>BEEF WIRE — Live Hip-Hop News &amp; Court Docket</title><link>${PUBLIC_SITE_URL}</link><description>Breaking hip-hop beefs, court dockets, and 24/7 FM.</description>${itemsXml}</channel></rss>`);
  } catch (err) {
    res.status(500).send("RSS error");
  }
});

app.get("/embed/ticker", async (req, res) => {
  const feed = await fetchLiveFeeds(false);
  const headlines = (feed.items || []).slice(0, 10).map(i => `● ${i.title}`).join("   ///   ");
  res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    body{margin:0;background:#09090d;color:#fff;font-family:monospace;overflow:hidden;display:flex;align-items:center;height:38px;border-top:2px solid #dc2626;}
    .lbl{background:#dc2626;color:#fff;padding:0 12px;height:100%;display:flex;align-items:center;font-weight:700;font-size:11px;white-space:nowrap;text-decoration:none;}
    .wrap{overflow:hidden;flex:1;white-space:nowrap;}
    .track{display:inline-block;padding-left:100%;animation:scroll 36s linear infinite;font-size:12px;}
    @keyframes scroll{0%{transform:translateX(0)}100%{transform:translateX(-100%)}}
  </style></head><body><a class="lbl" href="${PUBLIC_SITE_URL}" target="_blank">BEEF WIRE LIVE</a><div class="wrap"><div class="track">${headlines.replace(/</g, "&lt;")}</div></div></body></html>`);
});

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "beefwire2026";
app.get("/api/admin/overview", (req, res) => {
  if (req.headers["x-admin-pass"] !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const store = readStore();
  res.json({
    subscribers: store.subscribers || [],
    sponsorInquiries: store.sponsorInquiries || [],
    contactMessages: store.contactMessages || [],
    songRequests: store.songRequests || [],
    postedToFacebookCount: (store.postedToFacebook || []).length
  });
});

app.get("/admin", (req, res) => {
  res.send(renderLegalPage("BEEF WIRE Admin Control", "INTERNAL DASHBOARD", `
    <div id="admin-login" class="card">
      <p>Enter your admin password (default: <code>beefwire2026</code> or your Render <code>ADMIN_PASSWORD</code> env var).</p>
      <input id="adm-pass" class="input" type="password" placeholder="Admin Password" />
      <button class="btn" onclick="loadAdmin()">Unlock Dashboard →</button>
      <div id="adm-err" style="color:#ef4444;margin-top:8px;font-size:13px;"></div>
    </div>
    <div id="admin-body" style="display:none;">
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
        <button class="btn" onclick="triggerFbPost()">📢 Post Latest Article to Facebook Now</button>
        <a class="btn" style="background:#27272a;text-decoration:none;" href="/embed/ticker" target="_blank">🔗 Preview B2B Ticker Embed</a>
        <a class="btn" style="background:#27272a;text-decoration:none;" href="/rss.xml" target="_blank">📡 View /rss.xml</a>
      </div>
      <div id="adm-fb-msg" style="font-size:13px;color:#4ade80;margin-bottom:12px;"></div>
      <div id="adm-stats" class="card"></div>
    </div>
    <script>
      let pass = "";
      async function loadAdmin() {
        pass = document.getElementById("adm-pass").value;
        const r = await fetch("/api/admin/overview", { headers: { "x-admin-pass": pass } });
        if (!r.ok) { document.getElementById("adm-err").textContent = "Invalid password"; return; }
        const d = await r.json();
        document.getElementById("admin-login").style.display = "none";
        document.getElementById("admin-body").style.display = "block";
        document.getElementById("adm-stats").innerHTML = \`
          <h2>Summary</h2>
          <p><strong>Subscribers:</strong> \${d.subscribers.length} · <strong>Sponsor Leads:</strong> \${d.sponsorInquiries.length} · <strong>Contact Messages:</strong> \${d.contactMessages.length} · <strong>Song Requests:</strong> \${d.songRequests.length} · <strong>FB Auto-Posts:</strong> \${d.postedToFacebookCount}</p>
          <h2>Latest Contact Messages</h2>
          <ul>\${d.contactMessages.slice(0,10).map(m => \`<li><strong>\${m.name}</strong> (\${m.email}) — \${m.subject}: \${m.message}</li>\`).join("") || "<li>None yet</li>"}</ul>
          <h2>Latest Sponsor Leads</h2>
          <ul>\${d.sponsorInquiries.slice(0,10).map(s => \`<li><strong>\${s.brand}</strong> (\${s.email}) — \${s.packageName}</li>\`).join("") || "<li>None yet</li>"}</ul>
          <h2>Latest Song / Shoutout Requests</h2>
          <ul>\${d.songRequests.slice(0,10).map(q => \`<li><strong>\${q.artist} — \${q.track}</strong> \${q.priority ? "⭐ PRIORITY" : ""} (\${q.shoutout || "No shoutout"})</li>\`).join("") || "<li>None yet</li>"}</ul>
        \`;
      }
      async function triggerFbPost() {
        const r = await fetch("/api/facebook/post-latest", { method: "POST" });
        const d = await r.json();
        document.getElementById("adm-fb-msg").textContent = JSON.stringify(d);
      }
    </script>
  `));
});

// ==================== SUPABASE CLOUD DB SYNC (OPTIONAL PERMANENT STORAGE) ====================
async function hydrateStoreFromSupabase() {
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_KEY || "").trim();
  if (!url || !key) return;
  try {
    const res = await fetch(`${url}/rest/v1/beefwire_kv?id=eq.main_store&select=payload`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` }
    });
    if (!res.ok) return;
    const rows = await res.json();
    if (Array.isArray(rows) && rows[0]?.payload) {
      writeStore(rows[0].payload);
      console.log("[Supabase] Hydrated main_store from cloud database.");
    }
  } catch (err) {
    console.warn("[Supabase Hydrate Warning]", err.message);
  }
}

async function syncStoreToSupabase() {
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_KEY || "").trim();
  if (!url || !key) return;
  try {
    const payload = readStore();
    await fetch(`${url}/rest/v1/beefwire_kv`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates"
      },
      body: JSON.stringify({ id: "main_store", payload, updated_at: new Date().toISOString() })
    });
  } catch (err) {
    console.warn("[Supabase Sync Warning]", err.message);
  }
}
setInterval(syncStoreToSupabase, 5 * 60 * 1000);

// ==================== META COMMENT-TO-DM WEBHOOK (IG & FB) ====================
app.get("/api/webhooks/meta", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  const expected = (process.env.META_WEBHOOK_VERIFY_TOKEN || "beefwire_meta_verify").trim();
  if (mode === "subscribe" && token === expected) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

const repliedCommentIds = new Set();
const repliedMessageIds = new Set();

function buildSmartCommentReply(text = "") {
  const up = String(text || "").toUpperCase();
  if (/\b(RADIO|MUSIC|SONG|FM|LISTEN|BEATS|DRILL|TRAP)\b/.test(up)) {
    return pickRandomItem([
      "Tap into our 24/7 Visual Hip-Hop Radio at beefwire.live/radio ⚡🎧 (Drill, Trap, 90s Classics & Live Lyrics!)",
      "24/7 Hip-Hop, Trap & Drill spinning live right now at beefwire.live/radio 🔊🔥",
      "Lock in with 145+ tracks across 9 Hip-Hop subgenres at beefwire.live/radio 🎧⚡"
    ]);
  }
  if (/\b(LINK|APP|SITE|WHERE|WEBSITE|READ|ARTICLE)\b/.test(up)) {
    return pickRandomItem([
      "Full breaking story, Beef Timelines & Court Dockets are live at beefwire.live ⚡📰",
      "Check the full breakdown + 24/7 FM Radio right at beefwire.live 🔥📲",
      "Head to beefwire.live for the full wire, Hater Radar & 24/7 Visual Radio ⚡"
    ]);
  }
  return pickRandomItem([
    "Appreciate you tapping in! ⚡🔥 Full wire & 24/7 FM at beefwire.live",
    "Facts 💯 Stay locked in with us at beefwire.live & beefwire.live/radio 🎧⚡",
    "Salute! 🙌 Check out our 24/7 Visual Hip-Hop Radio at beefwire.live/radio 🔥",
    "Respect for tapping in ⚡ Drop by beefwire.live for live beef timelines & court dockets 📰"
  ]);
}

function buildSmartDmReply(text = "") {
  const up = String(text || "").toUpperCase();
  if (/\b(RADIO|MUSIC|SONG|FM|LISTEN|DRILL|TRAP)\b/.test(up)) {
    return "⚡🎧 Tap into BEEF WIRE 24/7 Visual Hip-Hop Radio right here: https://beefwire.live/radio\n\n9 Hip-Hop subgenres (Drill, Trap, Classics, Beef Anthems, Rage & more) + live synced lyrics!";
  }
  if (/\b(TIP|SCOOP|SUBMIT|PROMO|MUSIC SUBMISSION|FEATURE|EARN)\b/.test(up)) {
    return "🚨 Got a verified scoop, court docket, or track to submit? Head to https://beefwire.live and tap 'Earn With Beef Wire' or our submission portal — we review every tip! ⚡";
  }
  return "⚡ Welcome to BEEF WIRE!\n\n📰 Breaking News, Beef Timelines & Court Dockets: https://beefwire.live\n🎧 24/7 Visual Hip-Hop Radio (Drill, Trap, Classics & Live Lyrics): https://beefwire.live/radio\n\nReply RADIO anytime for the live stream link!";
}

app.post("/api/webhooks/meta", async (req, res) => {
  res.sendStatus(200); // Acknowledge immediately to Meta
  try {
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !rawToken) return;
    const accessToken = await resolvePageAccessToken(pageId, rawToken);
    const objType = String(req.body?.object || "").toLowerCase();
    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];

    for (const entry of entries) {
      // 1. Handle Messenger & Instagram DMs (entry.messaging)
      for (const ev of (entry.messaging || [])) {
        const senderId = ev.sender?.id;
        const msgId = ev.message?.mid;
        const text = ev.message?.text || "";
        if (!senderId || !text || ev.message?.is_echo || senderId === pageId) continue;
        if (msgId && repliedMessageIds.has(msgId)) continue;
        if (msgId) {
          repliedMessageIds.add(msgId);
          if (repliedMessageIds.size > 500) repliedMessageIds.clear();
        }
        const replyText = buildSmartDmReply(text);
        await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            recipient: { id: senderId },
            message: { text: replyText },
            access_token: accessToken
          })
        }).catch(() => {});
      }

      // 2. Handle Public Comments (Facebook Page feed & Instagram comments)
      for (const ch of (entry.changes || [])) {
        const val = ch.value || {};
        const fromId = val.from?.id || "";
        const commentId = val.comment_id || val.id || "";
        const text = String(val.text || val.message || "").trim();
        if (!commentId || !text || fromId === pageId) continue;
        if (ch.field === "feed" && val.item !== "comment") continue;
        if (val.verb && val.verb !== "add") continue;
        if (repliedCommentIds.has(commentId)) continue;
        repliedCommentIds.add(commentId);
        if (repliedCommentIds.size > 500) repliedCommentIds.clear();

        const replyText = buildSmartCommentReply(text);

        // Public reply under the comment
        if (objType === "instagram" || ch.field === "comments") {
          await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(commentId)}/replies`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message: replyText, access_token: rawToken })
          }).catch(() => {});
        } else {
          await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(commentId)}/comments`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message: replyText, access_token: accessToken })
          }).catch(() => {});
        }

        // Also send private DM if they asked for RADIO / WIRE / LINK
        if (/\b(RADIO|WIRE|LINK|FM|MUSIC)\b/i.test(text)) {
          const dmMsg = buildSmartDmReply("RADIO");
          await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/messages`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              recipient: { comment_id: commentId },
              message: { text: dmMsg },
              access_token: accessToken
            })
          }).catch(() => {});
        }
      }
    }
  } catch (err) {
    console.warn("[Meta Auto-Reply Engine Error]", err.message);
  }
});

// ==================== FACEBOOK LIVE VIDEO STREAM SETUP ====================
app.post("/api/facebook/live/create", async (req, res) => {
  try {
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !rawToken) return res.status(400).json({ ok: false, error: "Facebook credentials not configured." });
    const accessToken = await resolvePageAccessToken(pageId, rawToken);

    const title = String(req.body?.title || "⚡ BEEF WIRE 24/7 LIVE FM — Hip-Hop, Trap & Drill").trim();
    const description = String(req.body?.description || "Live Hip-Hop Radio, Breaking News & Beef Timelines — tap into https://beefwire.live/radio 🎧🔥").trim();
    const status = String(req.body?.status || "LIVE_NOW").toUpperCase();

    const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/live_videos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, description, status, access_token: accessToken })
    });
    const json = await r.json();
    if (!r.ok || json.error) {
      return res.status(400).json({ ok: false, error: json.error?.message || `HTTP ${r.status}`, raw: json });
    }
    res.json({
      ok: true,
      liveVideoId: json.id,
      streamUrl: json.secure_stream_url || json.stream_url || "",
      permalink: json.permalink_url ? `https://facebook.com${json.permalink_url}` : "",
      instructions: "Paste streamUrl into OBS Studio (Settings -> Stream -> Custom) or split into Server URL (rtmps://live-api-s.facebook.com:443/rtmp/) + Stream Key (everything after /rtmp/)."
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/facebook/live/end", async (req, res) => {
  try {
    const liveVideoId = String(req.body?.liveVideoId || "").trim();
    if (!liveVideoId) return res.status(400).json({ ok: false, error: "liveVideoId is required." });
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    const accessToken = await resolvePageAccessToken(pageId, rawToken);

    const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(liveVideoId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ end_live_video: true, access_token: accessToken })
    });
    const json = await r.json();
    res.status(r.ok ? 200 : 400).json({ ok: r.ok, liveVideoId, result: json });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== CUSTOM BRANDED POST & STORY PUBLISHER (FB & IG) ====================
app.post("/api/social/publish-custom", async (req, res) => {
  try {
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !rawToken) return res.status(400).json({ ok: false, error: "Meta credentials not configured." });
    const accessToken = await resolvePageAccessToken(pageId, rawToken);

    const feedImageUrl = String(req.body?.feedImageUrl || "").trim();
    const storyImageUrl = String(req.body?.storyImageUrl || feedImageUrl).trim();
    const caption = String(req.body?.caption || "").trim();
    const firstComment = String(req.body?.firstComment || "").trim();
    const out = { ok: true, facebookFeed: null, instagramFeed: null, facebookStory: null, instagramStory: null };

    // Resolve IG Business Account ID
    let igUserId = null;
    try {
      const igInfoRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}?fields=instagram_business_account{id}&access_token=${encodeURIComponent(accessToken)}`);
      const igInfo = await igInfoRes.json();
      igUserId = igInfo?.instagram_business_account?.id || null;
    } catch {}

    // 1. Facebook Feed Photo Post
    if (feedImageUrl) {
      const fbRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: feedImageUrl, caption, published: true, access_token: accessToken })
      });
      const fbJson = await fbRes.json();
      const fbPostId = fbJson.post_id || fbJson.id || null;
      let fbCommentId = null;
      if (fbPostId && firstComment) fbCommentId = await postFirstCommentToFacebook(fbPostId, accessToken, firstComment);
      out.facebookFeed = { ok: fbRes.ok, postId: fbPostId, commentId: fbCommentId, error: fbJson.error || null };
    }

    // 2. Instagram Feed Photo Post
    if (feedImageUrl && igUserId) {
      const cRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_url: feedImageUrl, caption, access_token: rawToken })
      });
      const cJson = await cRes.json();
      if (cRes.ok && cJson.id) {
        await new Promise(r => setTimeout(r, 4000));
        const pRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creation_id: cJson.id, access_token: rawToken })
        });
        const pJson = await pRes.json();
        const igMediaId = pJson.id || null;
        let igCommentId = null;
        if (igMediaId && firstComment) igCommentId = await postCommentToInstagram(igMediaId, rawToken, firstComment);
        out.instagramFeed = { ok: pRes.ok, mediaId: igMediaId, commentId: igCommentId, error: pJson.error || null };
      } else {
        out.instagramFeed = { ok: false, error: cJson.error || cJson };
      }
    }

    // 3. Facebook Story (2-step unpublished photo -> photo_stories)
    if (storyImageUrl) {
      const upRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: storyImageUrl, published: false, access_token: accessToken })
      });
      const upJson = await upRes.json();
      if (upRes.ok && upJson.id) {
        const stRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photo_stories`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ photo_id: upJson.id, access_token: accessToken })
        });
        const stJson = await stRes.json();
        out.facebookStory = { ok: stRes.ok, storyId: stJson.post_id || stJson.id || null, error: stJson.error || null };
      } else {
        out.facebookStory = { ok: false, error: upJson.error || upJson };
      }
    }

    // 4. Instagram Story
    if (storyImageUrl && igUserId) {
      const scRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_url: storyImageUrl, media_type: "STORIES", access_token: rawToken })
      });
      const scJson = await scRes.json();
      if (scRes.ok && scJson.id) {
        await new Promise(r => setTimeout(r, 4000));
        const spRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creation_id: scJson.id, access_token: rawToken })
        });
        const spJson = await spRes.json();
        out.instagramStory = { ok: spRes.ok, storyId: spJson.id || null, error: spJson.error || null };
      } else {
        out.instagramStory = { ok: false, error: scJson.error || scJson };
      }
    }

    res.json(out);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== REELS PUBLISHER (INSTAGRAM REELS & FACEBOOK VIDEO) ====================
app.post("/api/social/publish-reel", async (req, res) => {
  try {
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !rawToken) return res.status(400).json({ ok: false, error: "Meta credentials not configured." });
    const accessToken = await resolvePageAccessToken(pageId, rawToken);

    const videoUrl = String(req.body?.videoUrl || "").trim();
    const caption = String(req.body?.caption || "").trim();
    const firstComment = String(req.body?.firstComment || "").trim();
    if (!videoUrl) return res.status(400).json({ ok: false, error: "videoUrl is required." });

    const out = { ok: true, instagramReel: null, facebookVideo: null };

    // 1. Instagram Reel (media_type=REELS + poll status_code until FINISHED)
    try {
      const igInfoRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}?fields=instagram_business_account{id}&access_token=${encodeURIComponent(accessToken)}`);
      const igInfo = await igInfoRes.json();
      const igUserId = igInfo?.instagram_business_account?.id || null;
      if (igUserId) {
        const cRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ media_type: "REELS", video_url: videoUrl, caption, share_to_feed: true, access_token: rawToken })
        });
        const cJson = await cRes.json();
        if (cRes.ok && cJson.id) {
          let status = "IN_PROGRESS";
          for (let i = 0; i < 20; i++) {
            await new Promise(r => setTimeout(r, 3500));
            const sRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cJson.id)}?fields=status_code&access_token=${encodeURIComponent(rawToken)}`);
            const sJson = await sRes.json();
            status = sJson.status_code || "IN_PROGRESS";
            if (status === "FINISHED" || status === "ERROR") break;
          }
          if (status === "FINISHED") {
            const pRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ creation_id: cJson.id, access_token: rawToken })
            });
            const pJson = await pRes.json();
            const igMediaId = pJson.id || null;
            let igCommentId = null;
            if (igMediaId && firstComment) igCommentId = await postCommentToInstagram(igMediaId, rawToken, firstComment);
            out.instagramReel = { ok: pRes.ok, mediaId: igMediaId, commentId: igCommentId, error: pJson.error || null };
          } else {
            out.instagramReel = { ok: false, error: `IG Reel processing status: ${status}` };
          }
        } else {
          out.instagramReel = { ok: false, error: cJson.error || cJson };
        }
      }
    } catch (e) {
      out.instagramReel = { ok: false, error: e.message };
    }

    // 2. Facebook Page Video / Reel
    try {
      const fbRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/videos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file_url: videoUrl, description: caption, access_token: accessToken })
      });
      const fbJson = await fbRes.json();
      const fbVideoId = fbJson.id || null;
      let fbCommentId = null;
      if (fbVideoId && firstComment) fbCommentId = await postFirstCommentToFacebook(fbVideoId, accessToken, firstComment);
      out.facebookVideo = { ok: fbRes.ok, videoId: fbVideoId, commentId: fbCommentId, error: fbJson.error || null };
    } catch (e) {
      out.facebookVideo = { ok: false, error: e.message };
    }

    res.json(out);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== LIVE SOCIAL INSIGHTS (FB & IG) ====================
app.get("/api/social/insights", async (req, res) => {
  try {
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !rawToken) {
      return res.json({ ok: false, error: "Meta credentials not configured." });
    }
    const accessToken = await resolvePageAccessToken(pageId, rawToken);
    const out = { ok: true, facebook: null, instagram: null, fetchedAt: new Date().toISOString() };

    try {
      const fbRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}?fields=name,followers_count,fan_count,instagram_business_account{id,username,followers_count,media_count}&access_token=${encodeURIComponent(accessToken)}`);
      const fbJson = await fbRes.json();
      if (fbRes.ok && !fbJson.error) {
        out.facebook = { name: fbJson.name, followers: fbJson.followers_count || fbJson.fan_count || 0 };
        if (fbJson.instagram_business_account) {
          out.instagram = fbJson.instagram_business_account;
        }
      }
    } catch {}

    res.json(out);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== SOCIAL COMMENT MANAGEMENT & POST DELETE ====================
app.get("/api/social/recent-comments", async (req, res) => {
  try {
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !rawToken) return res.status(400).json({ ok: false, error: "Meta credentials not configured." });
    const accessToken = await resolvePageAccessToken(pageId, rawToken);
    const out = { ok: true, facebook: [], instagram: [] };

    try {
      const fbRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/posts?fields=id,message,created_time,comments.limit(5){id,message,from,created_time}&limit=5&access_token=${encodeURIComponent(accessToken)}`);
      const fbJson = await fbRes.json();
      if (fbRes.ok && Array.isArray(fbJson.data)) out.facebook = fbJson.data;
    } catch {}

    try {
      const igInfoRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}?fields=instagram_business_account{id}&access_token=${encodeURIComponent(accessToken)}`);
      const igInfo = await igInfoRes.json();
      const igId = igInfo?.instagram_business_account?.id;
      if (igId) {
        const igRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igId)}/media?fields=id,caption,timestamp,comments.limit(5){id,text,username,timestamp}&limit=5&access_token=${encodeURIComponent(rawToken)}`);
        const igJson = await igRes.json();
        if (igRes.ok && Array.isArray(igJson.data)) out.instagram = igJson.data;
      }
    } catch {}

    res.json(out);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/social/reply-comment", async (req, res) => {
  try {
    const platform = String(req.body?.platform || "facebook").toLowerCase();
    const commentId = String(req.body?.commentId || "").trim();
    const message = String(req.body?.message || "").trim();
    if (!commentId || !message) return res.status(400).json({ ok: false, error: "commentId and message are required." });

    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    const accessToken = await resolvePageAccessToken(pageId, rawToken);

    if (platform === "instagram") {
      const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(commentId)}/replies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, access_token: rawToken })
      });
      const json = await r.json();
      return res.status(r.ok ? 200 : 400).json({ ok: r.ok, platform: "instagram", result: json });
    } else {
      const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(commentId)}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, access_token: accessToken })
      });
      const json = await r.json();
      return res.status(r.ok ? 200 : 400).json({ ok: r.ok, platform: "facebook", result: json });
    }
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete("/api/social/post", async (req, res) => {
  try {
    const postId = String(req.body?.postId || req.query.postId || "").trim();
    const platform = String(req.body?.platform || req.query.platform || "facebook").toLowerCase();
    if (!postId) return res.status(400).json({ ok: false, error: "postId is required." });

    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    const token = platform === "instagram" ? rawToken : await resolvePageAccessToken(pageId, rawToken);

    const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(postId)}?access_token=${encodeURIComponent(token)}`, {
      method: "DELETE"
    });
    const json = await r.json();
    res.status(r.ok ? 200 : 400).json({ ok: r.ok, platform, postId, result: json });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== META ADS MANAGER SUITE (ads_read & ads_management) ====================
app.get("/api/ads/summary", async (req, res) => {
  try {
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!rawToken) return res.status(400).json({ ok: false, error: "Meta token not configured." });

    let adAccountId = (process.env.META_AD_ACCOUNT_ID || "").trim();
    if (!adAccountId) {
      const accRes = await fetch(`https://graph.facebook.com/v21.0/me/adaccounts?fields=id,name,account_status,currency&access_token=${encodeURIComponent(rawToken)}`);
      const accJson = await accRes.json();
      if (accRes.ok && Array.isArray(accJson.data) && accJson.data[0]?.id) {
        adAccountId = accJson.data[0].id;
      } else {
        return res.json({ ok: false, error: "No Meta Ad Account found or ads_read permission missing.", raw: accJson });
      }
    }

    const campRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/campaigns?fields=id,name,status,objective,daily_budget,insights.date_preset(last_7d){spend,impressions,clicks,cpc,reach}&limit=15&access_token=${encodeURIComponent(rawToken)}`);
    const campJson = await campRes.json();
    res.json({ ok: campRes.ok, adAccountId, campaigns: campJson.data || [], error: campJson.error || null });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/ads/toggle", async (req, res) => {
  try {
    const campaignId = String(req.body?.campaignId || "").trim();
    const status = String(req.body?.status || "").toUpperCase();
    if (!campaignId || !["ACTIVE", "PAUSED"].includes(status)) {
      return res.status(400).json({ ok: false, error: "campaignId and status ('ACTIVE' or 'PAUSED') required." });
    }
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(campaignId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, access_token: rawToken })
    });
    const json = await r.json();
    res.status(r.ok ? 200 : 400).json({ ok: r.ok, campaignId, status, result: json });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== UNIVERSAL AD STOP-LOSS GUARD (META + GOOGLE ADS) ====================
const DEFAULT_STOP_LOSS = {
  enabled: true,
  maxCampaignSpend: 10.0,   // Auto-pause if a campaign spends > $10 total
  maxCpc: 0.20,             // Auto-pause if CPC > $0.20 after at least $2 spent
  minSpendForCpc: 2.0,
  zeroClickMaxSpend: 1.50   // Auto-pause if spend >= $1.50 with 0 clicks
};

function getStopLossConfig(store) {
  return { ...DEFAULT_STOP_LOSS, ...(store.adStopLossConfig || {}) };
}

async function runAdStopLossCheck({ dryRun = false } = {}) {
  const store = readStore();
  const cfg = getStopLossConfig(store);
  if (!cfg.enabled && !dryRun) return { ok: true, skipped: true, reason: "Stop-loss disabled", cfg };

  const actions = [];
  const checked = [];

  // 1. Check active Meta (Facebook / Instagram) campaigns
  const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  const adAccountId = (process.env.META_AD_ACCOUNT_ID || "act_804869557457141").trim();
  if (rawToken && adAccountId) {
    try {
      const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/campaigns?fields=id,name,status,insights.date_preset(maximum){spend,clicks,cpc,impressions}&limit=25&access_token=${encodeURIComponent(rawToken)}`;
      const r = await fetch(url);
      const j = await r.json();
      const campaigns = Array.isArray(j.data) ? j.data : [];
      for (const c of campaigns) {
        if (c.status !== "ACTIVE") continue;
        const ins = c.insights?.data?.[0] || {};
        const spend = parseFloat(ins.spend || "0") || 0;
        const clicks = parseInt(ins.clicks || "0", 10) || 0;
        const cpc = clicks > 0 ? spend / clicks : 0;
        checked.push({ platform: "meta", id: c.id, name: c.name, spend, clicks, cpc: Number(cpc.toFixed(4)) });

        let reason = "";
        if (spend >= cfg.maxCampaignSpend) {
          reason = `Max spend limit hit ($${spend.toFixed(2)} >= $${cfg.maxCampaignSpend.toFixed(2)})`;
        } else if (spend >= cfg.zeroClickMaxSpend && clicks === 0) {
          reason = `Zero-click kill switch ($${spend.toFixed(2)} spent with 0 clicks)`;
        } else if (spend >= cfg.minSpendForCpc && clicks > 0 && cpc > cfg.maxCpc) {
          reason = `High CPC stop-loss ($${cpc.toFixed(3)}/click > $${cfg.maxCpc.toFixed(2)})`;
        }

        if (reason) {
          let paused = false;
          if (!dryRun) {
            const pr = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(c.id)}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: "PAUSED", access_token: rawToken })
            });
            paused = pr.ok;
          }
          actions.push({ platform: "meta", id: c.id, name: c.name, spend, clicks, cpc: Number(cpc.toFixed(4)), reason, paused, dryRun, ts: Date.now() });
        }
      }
    } catch (err) {
      actions.push({ platform: "meta", error: err.message, ts: Date.now() });
    }
  }

  // 2. Check active Google Ads campaigns (if configured)
  const googleConfigured = Boolean(
    (process.env.GOOGLE_ADS_CUSTOMER_ID || "").trim() &&
    (process.env.GOOGLE_ADS_CLIENT_ID || "").trim() &&
    (process.env.GOOGLE_ADS_CLIENT_SECRET || "").trim() &&
    (process.env.GOOGLE_ADS_REFRESH_TOKEN || "").trim()
  );
  if (googleConfigured) {
    try {
      const gCampaigns = await fetchGoogleAdsCampaigns();
      for (const c of gCampaigns) {
        if (c.status !== "ENABLED") continue;
        checked.push({ platform: "google", id: c.id, name: c.name, spend: c.spend, clicks: c.clicks, cpc: c.cpc });

        let reason = "";
        if (c.spend >= cfg.maxCampaignSpend) {
          reason = `Max spend limit hit ($${c.spend.toFixed(2)} >= $${cfg.maxCampaignSpend.toFixed(2)})`;
        } else if (c.spend >= cfg.zeroClickMaxSpend && c.clicks === 0) {
          reason = `Zero-click kill switch ($${c.spend.toFixed(2)} spent with 0 clicks)`;
        } else if (c.spend >= cfg.minSpendForCpc && c.clicks > 0 && c.cpc > cfg.maxCpc) {
          reason = `High CPC stop-loss ($${c.cpc.toFixed(3)}/click > $${cfg.maxCpc.toFixed(2)})`;
        }

        if (reason) {
          let paused = false;
          if (!dryRun) {
            const pr = await setGoogleAdsCampaignStatus(c.id, "PAUSED");
            paused = Boolean(pr.ok);
          }
          actions.push({ platform: "google", id: c.id, name: c.name, spend: c.spend, clicks: c.clicks, cpc: c.cpc, reason, paused, dryRun, ts: Date.now() });
        }
      }
    } catch (err) {
      actions.push({ platform: "google", error: err.message, ts: Date.now() });
    }
  }

  if (!dryRun && actions.length) {
    if (!Array.isArray(store.adStopLossLog)) store.adStopLossLog = [];
    store.adStopLossLog.unshift(...actions);
    if (store.adStopLossLog.length > 50) store.adStopLossLog = store.adStopLossLog.slice(0, 50);
    writeStore(store);
    const pausedActions = actions.filter(a => a.paused);
    if (pausedActions.length) {
      sendStopLossAlertEmail(pausedActions).catch(() => {});
    }
  }

  return { ok: true, dryRun, cfg, googleConfigured, checkedCount: checked.length, checked, triggered: actions };
}

// ==================== GOOGLE ADS API HELPERS & ENDPOINTS (APPROVAL-FIRST) ====================
async function getGoogleAdsAccessToken() {
  const clientId = (process.env.GOOGLE_ADS_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_ADS_CLIENT_SECRET || "").trim();
  const refreshToken = (process.env.GOOGLE_ADS_REFRESH_TOKEN || "").trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error("Google Ads OAuth env vars not configured.");
  }
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token"
    })
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) {
    throw new Error(j.error_description || j.error || `OAuth token exchange failed (HTTP ${r.status})`);
  }
  return j.access_token;
}

function getGoogleAdsHeaders(accessToken) {
  const headers = {
    "Authorization": `Bearer ${accessToken}`,
    "Content-Type": "application/json"
  };
  const devToken = (process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "").trim();
  if (devToken) headers["developer-token"] = devToken;
  const loginCid = (process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || "").replace(/[^0-9]/g, "");
  if (loginCid) headers["login-customer-id"] = loginCid;
  return headers;
}

let cachedGoogleAdsVer = null;

async function googleAdsRequest(relPath, payload, accessToken) {
  const versions = cachedGoogleAdsVer ? [cachedGoogleAdsVer] : ["v23", "v22", "v21", "v20", "v19"];
  let lastErr = "Google Ads API request failed";
  for (const ver of versions) {
    const r = await fetch(`https://googleads.googleapis.com/${ver}/${relPath}`, {
      method: "POST",
      headers: getGoogleAdsHeaders(accessToken),
      body: JSON.stringify(payload)
    });
    const text = await r.text();
    if (text.trim().startsWith("<")) {
      lastErr = `Google Ads API ${ver} returned HTTP ${r.status} (HTML 404)`;
      continue;
    }
    let j = {};
    try { j = JSON.parse(text); } catch { lastErr = `Invalid JSON from ${ver}`; continue; }
    cachedGoogleAdsVer = ver;
    if (!r.ok) {
      const msg = j?.[0]?.error?.message || j?.error?.message || JSON.stringify(j).slice(0, 260);
      return { ok: false, status: r.status, ver, error: msg, result: j };
    }
    return { ok: true, status: r.status, ver, result: j };
  }
  return { ok: false, status: 404, error: lastErr };
}

async function fetchGoogleAdsCampaigns() {
  const customerId = (process.env.GOOGLE_ADS_CUSTOMER_ID || "").replace(/[^0-9]/g, "");
  if (!customerId) throw new Error("GOOGLE_ADS_CUSTOMER_ID not set.");
  const accessToken = await getGoogleAdsAccessToken();
  const query = `
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      campaign.advertising_channel_type,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros
    FROM campaign
    WHERE campaign.status != 'REMOVED'
    ORDER BY metrics.cost_micros DESC
    LIMIT 25
  `;
  const resp = await googleAdsRequest(`customers/${customerId}/googleAds:searchStream`, { query }, accessToken);
  if (!resp.ok) throw new Error(resp.error || `Google Ads API HTTP ${resp.status}`);
  const j = resp.result;
  const rows = [];
  for (const chunk of (Array.isArray(j) ? j : [j])) {
    for (const item of (chunk.results || [])) {
      const c = item.campaign || {};
      const m = item.metrics || {};
      const spend = Number(((Number(m.costMicros || 0)) / 1_000_000).toFixed(2));
      const clicks = Number(m.clicks || 0);
      const impressions = Number(m.impressions || 0);
      const cpc = clicks > 0 ? Number((spend / clicks).toFixed(4)) : 0;
      rows.push({
        id: String(c.id || ""),
        name: c.name || "Untitled Campaign",
        status: c.status || "UNKNOWN",
        channel: c.advertisingChannelType || "",
        impressions,
        clicks,
        spend,
        cpc
      });
    }
  }
  return rows;
}

async function setGoogleAdsCampaignStatus(campaignId, status) {
  const customerId = (process.env.GOOGLE_ADS_CUSTOMER_ID || "").replace(/[^0-9]/g, "");
  const accessToken = await getGoogleAdsAccessToken();
  const resourceName = `customers/${customerId}/campaigns/${String(campaignId).replace(/[^0-9]/g, "")}`;
  return googleAdsRequest(`customers/${customerId}/campaigns:mutate`, {
    operations: [{ update: { resourceName, status }, updateMask: "status" }]
  }, accessToken);
}

app.post("/api/google-ads/launch-youtube-short", async (req, res) => {
  try {
    const customerId = (process.env.GOOGLE_ADS_CUSTOMER_ID || "").replace(/[^0-9]/g, "");
    if (!customerId) return res.status(400).json({ ok: false, error: "GOOGLE_ADS_CUSTOMER_ID not set." });
    const accessToken = await getGoogleAdsAccessToken();

    const videoId = String(req.body?.videoId || "g5Y_D-08kwE").trim();
    const dailyBudgetUsd = Math.min(5, Math.max(1, Number(req.body?.dailyBudgetUsd || 1)));
    const days = Math.min(7, Math.max(1, Number(req.body?.days || 3)));
    const finalUrl = String(req.body?.finalUrl || "https://beefwire.live/radio").trim();
    const headline = String(req.body?.headline || "24/7 Hip-Hop & Trap FM Live").slice(0, 40);
    const description = String(req.body?.description || "440+ tracks live out of Atlanta — stream free on beefwire.live/radio").slice(0, 90);

    const fmtDate = (d) => d.toISOString().slice(0, 10);
    const start = new Date();
    const end = new Date(Date.now() + days * 86400 * 1000);
    const stamp = Date.now();

    // 1. Create Dedicated (Non-Shared) Daily Budget
    const budRes = await googleAdsRequest(`customers/${customerId}/campaignBudgets:mutate`, {
      operations: [{
        create: {
          name: `BEEF WIRE Radio Budget ${stamp}`,
          amountMicros: String(Math.round(dailyBudgetUsd * 1_000_000)),
          deliveryMethod: "STANDARD",
          explicitlyShared: false
        }
      }]
    }, accessToken);
    if (!budRes.ok) return res.status(400).json({ ok: false, step: "budget", ...budRes });
    const budgetResource = budRes.result?.results?.[0]?.resourceName;

    // 2. Create 3-Day Demand Gen (YouTube Shorts) Campaign (v23 schema)
    const campRes = await googleAdsRequest(`customers/${customerId}/campaigns:mutate`, {
      operations: [{
        create: {
          name: `BEEF WIRE 24/7 Radio Short (${days}d $${dailyBudgetUsd}/d)`,
          advertisingChannelType: "DEMAND_GEN",
          status: "ENABLED",
          campaignBudget: budgetResource,
          startDateTime: `${fmtDate(start)} 00:00:00`,
          endDateTime: `${fmtDate(end)} 23:59:59`,
          maximizeConversions: {},
          containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING"
        }
      }]
    }, accessToken);
    if (!campRes.ok) return res.status(400).json({ ok: false, step: "campaign", ...campRes });
    const campaignResource = campRes.result?.results?.[0]?.resourceName;

    // 3. Create AdGroup for YouTube Shorts
    const agRes = await googleAdsRequest(`customers/${customerId}/adGroups:mutate`, {
      operations: [{
        create: {
          name: `BEEF WIRE Shorts Group ${stamp}`,
          campaign: campaignResource,
          status: "ENABLED"
        }
      }]
    }, accessToken);
    const adGroupResource = agRes.ok ? agRes.result?.results?.[0]?.resourceName : null;

    // 4. Register YouTube Video Asset
    let videoAssetResource = null;
    let adResource = null;
    if (adGroupResource) {
      const assetRes = await googleAdsRequest(`customers/${customerId}/assets:mutate`, {
        operations: [{
          create: {
            name: `BEEF WIRE Short ${videoId}`,
            youtubeVideoAsset: { youtubeVideoId: videoId }
          }
        }]
      }, accessToken);
      videoAssetResource = assetRes.ok ? assetRes.result?.results?.[0]?.resourceName : null;

      if (videoAssetResource) {
        const adRes = await googleAdsRequest(`customers/${customerId}/adGroupAds:mutate`, {
          operations: [{
            create: {
              adGroup: adGroupResource,
              status: "ENABLED",
              ad: {
                finalUrls: [finalUrl],
                demandGenVideoResponsiveAd: {
                  businessName: { text: "BEEF WIRE FM" },
                  headlines: [{ text: headline }],
                  longHeadlines: [{ text: `${headline} — Atlanta 24/7 Hip-Hop` }],
                  descriptions: [{ text: description }],
                  videos: [{ asset: videoAssetResource }]
                }
              }
            }
          }]
        }, accessToken);
        adResource = adRes.ok ? adRes.result?.results?.[0]?.resourceName : { error: adRes.error };
      }
    }

    res.json({
      ok: true,
      apiVersion: campRes.ver,
      campaignResource,
      budgetResource,
      adGroupResource,
      videoAssetResource,
      adResource,
      videoId,
      finalUrl,
      headline,
      description,
      dailyBudgetUsd,
      days,
      startDate: fmtDate(start),
      endDate: fmtDate(end)
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/ads/stop-loss", (req, res) => {
  const store = readStore();
  res.json({
    ok: true,
    config: getStopLossConfig(store),
    recentLog: (store.adStopLossLog || []).slice(0, 20)
  });
});

app.post("/api/ads/stop-loss", (req, res) => {
  const store = readStore();
  const cur = getStopLossConfig(store);
  const b = req.body || {};
  store.adStopLossConfig = {
    enabled: typeof b.enabled === "boolean" ? b.enabled : cur.enabled,
    maxCampaignSpend: Number.isFinite(Number(b.maxCampaignSpend)) ? Math.max(0.5, Number(b.maxCampaignSpend)) : cur.maxCampaignSpend,
    maxCpc: Number.isFinite(Number(b.maxCpc)) ? Math.max(0.01, Number(b.maxCpc)) : cur.maxCpc,
    minSpendForCpc: Number.isFinite(Number(b.minSpendForCpc)) ? Math.max(0.5, Number(b.minSpendForCpc)) : cur.minSpendForCpc,
    zeroClickMaxSpend: Number.isFinite(Number(b.zeroClickMaxSpend)) ? Math.max(0.5, Number(b.zeroClickMaxSpend)) : cur.zeroClickMaxSpend
  };
  writeStore(store);
  res.json({ ok: true, config: store.adStopLossConfig });
});

app.post("/api/ads/stop-loss/check", async (req, res) => {
  try {
    const result = await runAdStopLossCheck({ dryRun: Boolean(req.body?.dryRun) });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/google-ads/status", (req, res) => {
  res.json({
    ok: true,
    developerTokenSet: Boolean((process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "").trim()),
    customerIdSet: Boolean((process.env.GOOGLE_ADS_CUSTOMER_ID || "").trim()),
    clientIdSet: Boolean((process.env.GOOGLE_ADS_CLIENT_ID || "").trim()),
    clientSecretSet: Boolean((process.env.GOOGLE_ADS_CLIENT_SECRET || "").trim()),
    refreshTokenSet: Boolean((process.env.GOOGLE_ADS_REFRESH_TOKEN || "").trim())
  });
});

app.get("/api/google-ads/summary", async (req, res) => {
  try {
    const campaigns = await fetchGoogleAdsCampaigns();
    res.json({ ok: true, customerId: (process.env.GOOGLE_ADS_CUSTOMER_ID || "").replace(/[^0-9]/g, ""), count: campaigns.length, campaigns });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post("/api/google-ads/toggle", async (req, res) => {
  try {
    const campaignId = String(req.body?.campaignId || "").trim();
    const status = String(req.body?.status || "").toUpperCase();
    if (!campaignId || !["ENABLED", "PAUSED"].includes(status)) {
      return res.status(400).json({ ok: false, error: "campaignId and status ('ENABLED' or 'PAUSED') required." });
    }
    const result = await setGoogleAdsCampaignStatus(campaignId, status);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Read-only draft generator from a hot BEEF WIRE article (NEVER spends money until explicitly approved)
app.post("/api/google-ads/draft-from-article", async (req, res) => {
  try {
    const feed = await fetchLiveFeeds(false);
    const items = feed.items || [];
    const reqId = String(req.body?.storyId || "").trim();
    const story = reqId ? items.find(i => i.id === reqId) : selectTopBeefStory(items).story;
    if (!story) return res.status(404).json({ ok: false, error: "No matching article found." });

    const cleanTitle = String(story.title || "").replace(/^BREAKING:\s*/i, "").trim();
    const h1 = cleanTitle.slice(0, 30);
    const h2 = "BEEF WIRE — Breaking Hip-Hop";
    const h3 = "Read Full Beef Timeline Live";
    const d1 = String(story.snippet || cleanTitle).slice(0, 90);
    const d2 = "24/7 Hip-Hop FM Radio, live rap beef timelines & court dockets on beefwire.live.";
    const landingUrl = `https://beefwire.live/?story=${encodeURIComponent(story.id)}`;
    const dailyBudget = Number(req.body?.dailyBudget || 2);

    res.json({
      ok: true,
      mode: "DRAFT_ONLY_NO_SPEND",
      approvalRequired: true,
      storyId: story.id,
      landingUrl,
      suggestedDailyBudgetUsd: dailyBudget,
      adCopy: { headlines: [h1, h2, h3], descriptions: [d1, d2] }
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Auto-run Stop-Loss Guard every 30 minutes while server is active
setInterval(() => {
  runAdStopLossCheck({ dryRun: false }).catch(() => {});
}, 30 * 60 * 1000);

// ==================== RADIO LIVE LISTENER COUNTER & SONG VOTING ====================
const radioListenersMap = new Map(); // sessionId -> { cat, lastSeen }
const radioTrackVotes = new Map();   // ytId -> count

const radioDailySeenSids = new Map(); // dateKey -> Set<sid>

function getRadioEtDateKey() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
}

app.post("/api/radio/heartbeat", (req, res) => {
  const sid = String(req.body?.sessionId || req.ip || "anon").slice(0, 64);
  const cat = String(req.body?.cat || "ALL").toUpperCase().slice(0, 20);
  const prev = radioListenersMap.get(sid);
  radioListenersMap.set(sid, { cat, lastSeen: Date.now() });

  const cutoff = Date.now() - 45000;
  let total = 0;
  let inCat = 0;
  for (const [k, v] of radioListenersMap.entries()) {
    if (v.lastSeen < cutoff) { radioListenersMap.delete(k); continue; }
    total++;
    if (cat === "ALL" || v.cat === cat) inCat++;
  }

  // Record persistent daily radio stats (synced to Firebase Firestore)
  try {
    const dayKey = getRadioEtDateKey();
    if (!radioDailySeenSids.has(dayKey)) radioDailySeenSids.set(dayKey, new Set());
    const seen = radioDailySeenSids.get(dayKey);
    const isNewListener = !seen.has(sid);
    if (isNewListener) seen.add(sid);

    const store = readStore();
    if (!store.radioDailyStats) store.radioDailyStats = {};
    if (!store.radioDailyStats[dayKey]) {
      store.radioDailyStats[dayKey] = {
        date: dayKey,
        uniqueListeners: 0,
        peakConcurrent: 0,
        listeningMinutes: 0,
        heartbeats: 0,
        byStation: {}
      };
    }
    const day = store.radioDailyStats[dayKey];
    let dirty = false;
    if (isNewListener) {
      day.uniqueListeners = (day.uniqueListeners || 0) + 1;
      dirty = true;
    }
    if (total > (day.peakConcurrent || 0)) {
      day.peakConcurrent = total;
      dirty = true;
    }
    day.heartbeats = (day.heartbeats || 0) + 1;
    // Each heartbeat is ~25s (~0.42 min)
    day.listeningMinutes = Number(((day.heartbeats * 25) / 60).toFixed(1));
    if (!day.byStation) day.byStation = {};
    day.byStation[cat] = (day.byStation[cat] || 0) + 1;

    // Persist on new listener, new peak, or every 3rd heartbeat (~75s) to keep Firestore writes light
    if (dirty || !prev || day.heartbeats % 3 === 0) {
      // Keep last 30 days only
      const keys = Object.keys(store.radioDailyStats).sort();
      if (keys.length > 30) {
        for (const oldKey of keys.slice(0, keys.length - 30)) delete store.radioDailyStats[oldKey];
      }
      writeStore(store);
    }
  } catch (_) {}

  res.json({ ok: true, total, inCat });
});

app.get("/api/radio/listeners", (req, res) => {
  const cutoff = Date.now() - 45000;
  const byCat = {};
  let total = 0;
  for (const [k, v] of radioListenersMap.entries()) {
    if (v.lastSeen < cutoff) { radioListenersMap.delete(k); continue; }
    total++;
    byCat[v.cat] = (byCat[v.cat] || 0) + 1;
  }
  res.json({ ok: true, total, byCat });
});

app.get("/api/radio/stats", (req, res) => {
  const cutoff = Date.now() - 45000;
  let liveNow = 0;
  for (const [k, v] of radioListenersMap.entries()) {
    if (v.lastSeen < cutoff) { radioListenersMap.delete(k); continue; }
    liveNow++;
  }
  const store = readStore();
  const all = store.radioDailyStats || {};
  const todayKey = getRadioEtDateKey();
  const today = all[todayKey] || {
    date: todayKey,
    uniqueListeners: 0,
    peakConcurrent: 0,
    listeningMinutes: 0,
    byStation: {}
  };
  const history = Object.keys(all)
    .sort()
    .reverse()
    .slice(0, 14)
    .map(k => ({
      date: all[k].date,
      uniqueListeners: all[k].uniqueListeners || 0,
      peakConcurrent: all[k].peakConcurrent || 0,
      listeningMinutes: all[k].listeningMinutes || 0,
      byStation: all[k].byStation || {}
    }));
  res.json({ ok: true, liveNow, today, history });
});

app.post("/api/radio/vote-next", (req, res) => {
  const ytId = String(req.body?.ytId || "").trim();
  if (!ytId) return res.status(400).json({ ok: false, error: "ytId required" });
  const count = (radioTrackVotes.get(ytId) || 0) + 1;
  radioTrackVotes.set(ytId, count);
  res.json({ ok: true, ytId, votes: count });
});

app.get("/api/radio/votes", (req, res) => {
  const votes = Object.fromEntries(radioTrackVotes.entries());
  res.json({ ok: true, votes });
});

// ==================== 24/7 LIVE FM SYNC BROADCAST & STATION CHAT ====================
const LIVE_FM_TRACK_DURATION_SEC = 210; // 3:30 deterministic broadcast slot per track

app.get("/api/radio/live-sync", (req, res) => {
  const stationId = String(req.query.station || "beefwire-fm").trim().toLowerCase();
  const station = RADIO_STATIONS_BUILTIN.find(s => s.id === stationId) || RADIO_STATIONS_BUILTIN[0];
  const tracks = Array.isArray(station?.tracks) && station.tracks.length ? station.tracks : (RADIO_STATIONS_BUILTIN[0]?.tracks || []);
  if (!tracks.length) return res.status(404).json({ ok: false, error: "No tracks available" });

  const nowSec = Math.floor(Date.now() / 1000);
  const totalCycleSec = tracks.length * LIVE_FM_TRACK_DURATION_SEC;
  const cyclePos = nowSec % totalCycleSec;
  const trackIndex = Math.floor(cyclePos / LIVE_FM_TRACK_DURATION_SEC);
  const offsetSeconds = cyclePos % LIVE_FM_TRACK_DURATION_SEC;
  const nextIndex = (trackIndex + 1) % tracks.length;

  res.json({
    ok: true,
    stationId: station.id,
    stationName: station.name,
    stationTagline: station.tagline || "",
    totalTracks: tracks.length,
    trackIndex,
    offsetSeconds,
    slotDuration: LIVE_FM_TRACK_DURATION_SEC,
    track: tracks[trackIndex],
    nextTrack: tracks[nextIndex],
    serverTime: Date.now()
  });
});

app.get("/api/radio/live-chat", (req, res) => {
  const stationId = String(req.query.station || "beefwire-fm").trim().toLowerCase().slice(0, 40);
  const store = readStore();
  const list = (store.radioLiveChat && store.radioLiveChat[stationId]) || [];
  res.json({ ok: true, stationId, messages: list.slice(-60) });
});

app.post("/api/radio/live-chat", (req, res) => {
  const stationId = String(req.body?.station || "beefwire-fm").trim().toLowerCase().slice(0, 40);
  const handle = String(req.body?.handle || "Listener").trim().slice(0, 28) || "Listener";
  const city = String(req.body?.city || "").trim().slice(0, 24);
  const text = String(req.body?.text || "").trim().slice(0, 280);
  if (!text) return res.status(400).json({ ok: false, error: "Message text is required" });

  const store = readStore();
  if (!store.radioLiveChat) store.radioLiveChat = {};
  if (!Array.isArray(store.radioLiveChat[stationId])) store.radioLiveChat[stationId] = [];
  const msg = {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    handle,
    city,
    text,
    ts: Date.now()
  };
  store.radioLiveChat[stationId].push(msg);
  if (store.radioLiveChat[stationId].length > 80) {
    store.radioLiveChat[stationId] = store.radioLiveChat[stationId].slice(-80);
  }
  writeStore(store);
  broadcastRadioEvent(stationId, "chat", msg);
  res.json({ ok: true, message: msg, messages: store.radioLiveChat[stationId].slice(-60) });
});

// ==================== REAL-TIME LIVE RADIO STREAM (SSE + CLOUD SYNC) ====================
const radioSseClients = new Map();

function getRadioSyncPayload(stationId) {
  const station = RADIO_STATIONS_BUILTIN.find(s => s.id === stationId) || RADIO_STATIONS_BUILTIN[0];
  const tracks = Array.isArray(station?.tracks) && station.tracks.length ? station.tracks : (RADIO_STATIONS_BUILTIN[0]?.tracks || []);
  const nowSec = Math.floor(Date.now() / 1000);
  const totalCycleSec = Math.max(1, tracks.length * LIVE_FM_TRACK_DURATION_SEC);
  const cyclePos = nowSec % totalCycleSec;
  const trackIndex = tracks.length ? Math.floor(cyclePos / LIVE_FM_TRACK_DURATION_SEC) : 0;
  const offsetSeconds = cyclePos % LIVE_FM_TRACK_DURATION_SEC;
  const nextIndex = tracks.length ? (trackIndex + 1) % tracks.length : 0;
  const liveListeners = radioSseClients.get(station?.id || stationId)?.size || 0;

  return {
    stationId: station?.id || stationId,
    stationName: station?.name || "BEEF WIRE FM",
    stationTagline: station?.tagline || "",
    trackIndex,
    offsetSeconds,
    slotDuration: LIVE_FM_TRACK_DURATION_SEC,
    track: tracks[trackIndex] || null,
    nextTrack: tracks[nextIndex] || null,
    liveListeners,
    cloudProject: process.env.FIREBASE_PROJECT_ID || "beef-wire",
    cloudDatabase: process.env.FIREBASE_DATABASE_ID || "(default)",
    serverTime: Date.now()
  };
}

function broadcastRadioEvent(stationId, eventName, payload) {
  const clients = radioSseClients.get(stationId);
  if (!clients || !clients.size) return;
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try { res.write(frame); } catch (_) {}
  }
}

app.get("/api/radio/stream", (req, res) => {
  const stationId = String(req.query.station || "beefwire-fm").trim().toLowerCase().slice(0, 40);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  if (!radioSseClients.has(stationId)) radioSseClients.set(stationId, new Set());
  const clients = radioSseClients.get(stationId);
  clients.add(res);

  const sync = getRadioSyncPayload(stationId);
  res.write(`event: sync\ndata: ${JSON.stringify(sync)}\n\n`);
  broadcastRadioEvent(stationId, "listeners", { stationId, liveListeners: clients.size, serverTime: Date.now() });

  const heartbeat = setInterval(() => {
    try {
      res.write(`event: sync\ndata: ${JSON.stringify(getRadioSyncPayload(stationId))}\n\n`);
    } catch (_) {}
  }, 15000);

  req.on("close", () => {
    clearInterval(heartbeat);
    clients.delete(res);
    broadcastRadioEvent(stationId, "listeners", { stationId, liveListeners: clients.size, serverTime: Date.now() });
  });
});

app.post("/api/radio/react", (req, res) => {
  const stationId = String(req.body?.station || "beefwire-fm").trim().toLowerCase().slice(0, 40);
  const emoji = String(req.body?.emoji || "🔥").trim().slice(0, 8);
  const handle = String(req.body?.handle || "Listener").trim().slice(0, 28) || "Listener";
  const evt = { id: `rx_${Date.now()}`, stationId, emoji, handle, ts: Date.now() };
  broadcastRadioEvent(stationId, "reaction", evt);
  res.json({ ok: true, reaction: evt });
});

// ==================== MUSIC HUB (SOUNDCLOUD / SPOTIFY / AUDIOMACK) APIs ====================
app.post("/api/music/play", (req, res) => {
  const ytId = String(req.body?.ytId || "").trim().slice(0, 32);
  if (!ytId) return res.status(400).json({ ok: false, error: "ytId required" });
  const store = readStore();
  if (!store.musicStats) store.musicStats = {};
  if (!store.musicStats[ytId]) store.musicStats[ytId] = { plays: 0, likes: 0 };
  store.musicStats[ytId].plays += 1;
  writeStore(store);
  res.json({ ok: true, ytId, stats: store.musicStats[ytId] });
});

app.post("/api/music/like", (req, res) => {
  const ytId = String(req.body?.ytId || "").trim().slice(0, 32);
  const delta = req.body?.unlike ? -1 : 1;
  if (!ytId) return res.status(400).json({ ok: false, error: "ytId required" });
  const store = readStore();
  if (!store.musicStats) store.musicStats = {};
  if (!store.musicStats[ytId]) store.musicStats[ytId] = { plays: 0, likes: 0 };
  store.musicStats[ytId].likes = Math.max(0, (store.musicStats[ytId].likes || 0) + delta);
  writeStore(store);
  res.json({ ok: true, ytId, stats: store.musicStats[ytId] });
});

app.get("/api/music/charts", (req, res) => {
  const store = readStore();
  const stats = store.musicStats || {};
  const catalog = RADIO_STATIONS_BUILTIN[0]?.tracks || [];
  const ranked = catalog.map((t, idx) => {
    const st = stats[t.ytId] || { plays: 0, likes: 0 };
    const score = (st.plays || 0) + (st.likes || 0) * 3;
    return { ...t, plays: st.plays || 0, likes: st.likes || 0, score, _idx: idx };
  }).sort((a, b) => (b.score - a.score) || (a._idx - b._idx)).slice(0, 25);
  res.json({ ok: true, charts: ranked, stats });
});

app.get("/api/music/playlists", (req, res) => {
  const store = readStore();
  res.json({ ok: true, playlists: store.musicPlaylists || [] });
});

app.post("/api/music/playlists", (req, res) => {
  const name = String(req.body?.name || "").trim().slice(0, 48);
  const creator = String(req.body?.creator || "Listener").trim().slice(0, 28);
  const tracks = Array.isArray(req.body?.tracks) ? req.body.tracks.slice(0, 100) : [];
  if (!name) return res.status(400).json({ ok: false, error: "Playlist name required" });
  const store = readStore();
  if (!Array.isArray(store.musicPlaylists)) store.musicPlaylists = [];
  const pl = {
    id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    creator,
    tracks,
    createdAt: Date.now()
  };
  store.musicPlaylists.unshift(pl);
  if (store.musicPlaylists.length > 50) store.musicPlaylists = store.musicPlaylists.slice(0, 50);
  writeStore(store);
  res.json({ ok: true, playlist: pl });
});

app.post("/api/music/playlists/:id/add", (req, res) => {
  const id = String(req.params.id || "").trim();
  const ytId = String(req.body?.ytId || "").trim();
  if (!ytId) return res.status(400).json({ ok: false, error: "ytId required" });
  const store = readStore();
  const pl = (store.musicPlaylists || []).find(p => p.id === id);
  if (!pl) return res.status(404).json({ ok: false, error: "Playlist not found" });
  if (!pl.tracks.includes(ytId)) pl.tracks.push(ytId);
  writeStore(store);
  res.json({ ok: true, playlist: pl });
});

app.get("/api/music/submissions", (req, res) => {
  const store = readStore();
  res.json({ ok: true, submissions: store.musicSubmissions || [] });
});

app.post("/api/music/submit", (req, res) => {
  const artist = String(req.body?.artist || "").trim().slice(0, 60);
  const title = String(req.body?.title || "").trim().slice(0, 80);
  const youtubeUrl = String(req.body?.youtubeUrl || "").trim().slice(0, 200);
  const genre = String(req.body?.genre || "TRAP").trim().slice(0, 24);
  const city = String(req.body?.city || "").trim().slice(0, 40);
  if (!artist || !title || !youtubeUrl) {
    return res.status(400).json({ ok: false, error: "Artist, title, and YouTube URL are required" });
  }
  const store = readStore();
  if (!Array.isArray(store.musicSubmissions)) store.musicSubmissions = [];
  const sub = {
    id: `sub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    artist,
    title,
    youtubeUrl,
    genre,
    city,
    status: "pending",
    submittedAt: Date.now()
  };
  store.musicSubmissions.unshift(sub);
  if (store.musicSubmissions.length > 100) store.musicSubmissions = store.musicSubmissions.slice(0, 100);
  writeStore(store);
  res.json({ ok: true, submission: sub });
});

// ==================== MONETIZATION, VIP, GIVEAWAYS & GLOBAL PAYOUTS ====================
const PROMO_CATALOG = {
  spin_5: {
    id: "spin_5",
    name: "Fast-Track Indie Spin",
    priceUsd: 5,
    description: "Guaranteed rotation on BEEF WIRE FM + On-Demand Music Hub + custom Now Spinning share graphic.",
    envKey: "STRIPE_LINK_SPIN_5"
  },
  spotlight_15: {
    id: "spotlight_15",
    name: "7-Day Featured Spotlight",
    priceUsd: 15,
    description: "Pinned top of Music Hub for 7 days + IG & FB Story shoutout.",
    envKey: "STRIPE_LINK_SPOTLIGHT_15"
  },
  shoutout_2: {
    id: "shoutout_2",
    name: "Gold Live Radio Shoutout",
    priceUsd: 2,
    description: "Highlighted Gold Shoutout pinned in BEEF WIRE Live FM Chat + song request bump.",
    envKey: "STRIPE_LINK_SHOUTOUT_2"
  },
  vip_5: {
    id: "vip_5",
    name: "VIP Wire Insider Pass",
    priceUsd: 5,
    description: "Gold Crown badge in chat & comments, 2x Wire Cred XP, and priority giveaway entry.",
    envKey: "STRIPE_LINK_VIP_5"
  }
};

app.get("/api/promo/catalog", (req, res) => {
  const items = Object.values(PROMO_CATALOG).map(p => ({
    id: p.id,
    name: p.name,
    priceUsd: p.priceUsd,
    description: p.description,
    checkoutUrl: (process.env[p.envKey] || "").trim() || null
  }));
  res.json({ ok: true, items, merchUrl: (process.env.MERCH_STORE_URL || "").trim() || null });
});

app.post("/api/promo/order", (req, res) => {
  const b = req.body || {};
  const itemId = String(b.itemId || "").trim();
  const product = PROMO_CATALOG[itemId];
  if (!product) return res.status(400).json({ ok: false, error: "Invalid promo item." });

  const handle = String(b.handle || "").trim().slice(0, 40);
  const email = String(b.email || "").trim().slice(0, 80);
  const details = String(b.details || "").trim().slice(0, 300);
  const station = String(b.station || "beefwire-fm").trim().toLowerCase().slice(0, 40);
  if (!handle) return res.status(400).json({ ok: false, error: "Name / handle is required." });

  const store = readStore();
  if (!Array.isArray(store.promoOrders)) store.promoOrders = [];
  const order = {
    id: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    itemId: product.id,
    itemName: product.name,
    priceUsd: product.priceUsd,
    handle,
    email,
    details,
    station,
    status: "pending_payment",
    createdAt: Date.now()
  };
  store.promoOrders.unshift(order);
  if (store.promoOrders.length > 200) store.promoOrders = store.promoOrders.slice(0, 200);

  // If it's a Gold Radio Shoutout, also post a highlighted Gold Shoutout preview/entry into Live Chat
  if (product.id === "shoutout_2" && details) {
    if (!store.radioLiveChat) store.radioLiveChat = {};
    if (!Array.isArray(store.radioLiveChat[station])) store.radioLiveChat[station] = [];
    store.radioLiveChat[station].push({
      id: `gold_${Date.now()}`,
      handle: `👑 ${handle}`,
      city: "GOLD SHOUTOUT",
      text: `✨ ${details}`,
      isGold: true,
      ts: Date.now()
    });
  }

  writeStore(store);
  sendPromoOrderAlertEmail(order).catch(() => {});
  const checkoutUrl = (process.env[product.envKey] || "").trim() || null;
  res.json({ ok: true, order, checkoutUrl });
});

// ==================== BEEF WIRE EMAIL ALERT & DAILY DIGEST ENGINE ====================
async function sendBeefWireEmail(subject, html, text = "") {
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  const user = (process.env.ALERT_EMAIL_USER || "").trim();
  const pass = (process.env.ALERT_EMAIL_PASS || "").trim();
  const to = (process.env.ALERT_EMAIL_TO || user || "anthonypatejr@gmail.com").trim();

  // Preferred on Render Free Tier (HTTPS port 443 — never blocked like SMTP ports 465/587)
  if (resendKey) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${resendKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: (process.env.RESEND_FROM || "BEEF WIRE HQ <onboarding@resend.dev>").trim(),
        to: [to],
        subject,
        html,
        text: text || subject
      })
    });
    const j = await r.json();
    if (!r.ok) return { ok: false, error: j.message || `Resend HTTP ${r.status}` };
    return { ok: true, provider: "resend", messageId: j.id, to };
  }

  if (!user || !pass) return { ok: false, skipped: true, reason: "Set RESEND_API_KEY (recommended on Render) in Environment Variables." };
  const nodemailer = require("nodemailer");
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: { user, pass }
  });
  const info = await transporter.sendMail({
    from: `"🔥 BEEF WIRE HQ" <${user}>`,
    to,
    subject,
    text: text || subject,
    html
  });
  return { ok: true, provider: "smtp", messageId: info.messageId, to };
}

async function sendStopLossAlertEmail(pausedActions) {
  const rows = pausedActions.map(a =>
    `<li style="margin-bottom:8px;"><strong>[${String(a.platform || "").toUpperCase()}] ${a.name}</strong><br/>💸 Spent: <strong>$${Number(a.spend || 0).toFixed(2)}</strong> • 👆 Clicks: <strong>${a.clicks || 0}</strong> • CPC: <strong>$${Number(a.cpc || 0).toFixed(3)}</strong><br/>🛑 Reason: <span style="color:#fda4af;">${a.reason}</span></li>`
  ).join("");
  const html = `
    <div style="background:#0a0b12;color:#f8fafc;padding:22px;border-radius:14px;font-family:Arial,sans-serif;max-width:620px;">
      <h2 style="color:#e11d48;margin:0 0 10px;">🛑 BEEF WIRE STOP-LOSS ALERT!</h2>
      <p style="color:#cbd5e1;">Your Universal Stop-Loss Guard just <strong>auto-paused</strong> the following ad(s) to protect your budget:</p>
      <ul style="padding-left:18px;line-height:1.5;">${rows}</ul>
      <div style="background:#141624;padding:12px 14px;border-radius:10px;border-left:4px solid #f59e0b;margin-top:14px;">
        <strong>🎯 What To Do Next:</strong><br/>
        • Swap the hook/video before resuming, OR reallocate that $1–$2/day to a winning Beef Story ad with CPC &lt; $0.05!<br/>
        • Check your rules anytime: <a href="https://www.beefwire.live/api/ads/stop-loss" style="color:#fbbf24;">Stop-Loss Dashboard</a>
      </div>
    </div>
  `;
  return sendBeefWireEmail("🛑 BEEF WIRE Stop-Loss Auto-Paused an Ad!", html);
}

async function sendPromoOrderAlertEmail(order) {
  const html = `
    <div style="background:#0a0b12;color:#f8fafc;padding:22px;border-radius:14px;font-family:Arial,sans-serif;max-width:620px;">
      <h2 style="color:#f59e0b;margin:0 0 10px;">💰 NEW BEEF WIRE ORDER ($${order.priceUsd})!</h2>
      <p><strong>Item:</strong> ${order.itemName} ($${order.priceUsd})</p>
      <p><strong>From:</strong> ${order.handle} ${order.email ? `(${order.email})` : ""}</p>
      <p><strong>Details:</strong> ${order.details || "N/A"}</p>
      <div style="background:#141624;padding:12px 14px;border-radius:10px;border-left:4px solid #4ade80;margin-top:14px;">
        <strong>🎯 What To Do Next:</strong><br/>
        • Confirm payment, spin their track / shoutout, and set aside 10–20% for this week's Global Listener Give-Back!
      </div>
    </div>
  `;
  return sendBeefWireEmail(`💰 New $${order.priceUsd} BEEF WIRE Order from ${order.handle}!`, html);
}

async function buildAndSendDailyDigest() {
  const store = readStore();
  const todayKey = getRadioEtDateKey();
  const radioToday = (store.radioDailyStats && store.radioDailyStats[todayKey]) || { uniqueListeners: 0, peakConcurrent: 0, listeningMinutes: 0, byStation: {} };
  const stopCfg = getStopLossConfig(store);

  let metaActive = [], metaPaused = [];
  const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  const adAccountId = (process.env.META_AD_ACCOUNT_ID || "act_804869557457141").trim();
  if (rawToken && adAccountId) {
    try {
      const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/campaigns?fields=id,name,status,insights.date_preset(last_7d){spend,clicks,cpc,impressions}&limit=20&access_token=${encodeURIComponent(rawToken)}`);
      const j = await r.json();
      for (const c of (j.data || [])) {
        const ins = c.insights?.data?.[0] || {};
        const item = { name: c.name, status: c.status, spend: Number(ins.spend || 0).toFixed(2), clicks: Number(ins.clicks || 0), cpc: Number(ins.cpc || 0).toFixed(3) };
        if (c.status === "ACTIVE") metaActive.push(item);
        else metaPaused.push(item);
      }
    } catch (_) {}
  }

  let googleActive = [], googlePaused = [], googleNote = "";
  try {
    const gc = await fetchGoogleAdsCampaigns();
    googleActive = gc.filter(c => c.status === "ENABLED");
    googlePaused = gc.filter(c => c.status !== "ENABLED");
  } catch (e) {
    googleNote = e.message;
  }

  const tips = [];
  if (radioToday.uniqueListeners > 0) {
    tips.push(`📻 <strong>${radioToday.uniqueListeners} listeners</strong> tuned into /radio today (${radioToday.listeningMinutes} total mins) — drop a quick DJ shoutout in Live Chat!`);
  } else {
    tips.push(`📻 Radio was quiet today — boost a hot 8:45 AM Beef Story for $1–$2 to drive fresh listeners!`);
  }
  const cheapMeta = metaActive.find(c => c.clicks > 20 && Number(c.cpc) > 0 && Number(c.cpc) <= 0.03);
  if (cheapMeta) {
    tips.push(`🔥 Meta campaign <strong>"${cheapMeta.name}"</strong> is crushing it at <strong>$${cheapMeta.cpc}/click</strong> — great candidate to bump +$1/day!`);
  }
  if (googleNote) {
    tips.push(`🔎 Google Ads note: ${googleNote} (set your Client Ad Account ID in Render to launch YouTube Shorts ads!).`);
  }
  tips.push(`🎁 Global Give-Back Pool has <strong>${(store.giveawayEntries || []).length} entrants</strong> & <strong>${(store.promoOrders || []).length} total promo orders</strong>.`);

  const fmtList = (arr, empty) => arr.length
    ? arr.map(c => `<li><strong>${c.name}</strong> — 💸 $${c.spend} • 👆 ${c.clicks} clicks • CPC $${c.cpc}</li>`).join("")
    : `<li style="color:#94a3b8;">${empty}</li>`;

  const html = `
    <div style="background:#0a0b12;color:#f8fafc;padding:24px;border-radius:16px;font-family:Arial,sans-serif;max-width:660px;line-height:1.5;">
      <h1 style="color:#e11d48;margin:0 0 4px;font-size:22px;">🔥 BEEF WIRE DAILY PULSE</h1>
      <div style="color:#f59e0b;font-weight:bold;font-size:13px;margin-bottom:18px;">Atlanta HQ Report • ${todayKey} • All Platforms</div>

      <h3 style="color:#60a5fa;margin:14px 0 6px;">📘 Meta Ads (Facebook & Instagram)</h3>
      <div style="font-size:12px;color:#4ade80;font-weight:bold;">🟢 ACTIVE (${metaActive.length})</div>
      <ul style="margin:4px 0 10px;padding-left:18px;font-size:13px;">${fmtList(metaActive, "No active Meta campaigns")}</ul>
      <div style="font-size:12px;color:#94a3b8;font-weight:bold;">⏸️ PAUSED / INACTIVE (${metaPaused.length})</div>
      <ul style="margin:4px 0 12px;padding-left:18px;font-size:12px;color:#94a3b8;">${fmtList(metaPaused.slice(0, 5), "None")}</ul>

      <h3 style="color:#fbbf24;margin:14px 0 6px;">🔎 Google Ads (YouTube Shorts & Search)</h3>
      <div style="font-size:12px;color:#4ade80;font-weight:bold;">🟢 ACTIVE (${googleActive.length})</div>
      <ul style="margin:4px 0 8px;padding-left:18px;font-size:13px;">${fmtList(googleActive, googleNote ? "Awaiting Client Ad Account ID" : "No active Google campaigns")}</ul>
      <div style="font-size:12px;color:#94a3b8;font-weight:bold;">⏸️ PAUSED / INACTIVE (${googlePaused.length})</div>

      <h3 style="color:#f472b6;margin:16px 0 6px;">📻 24/7 Live FM & Music Hub (444 Tracks)</h3>
      <p style="margin:4px 0;font-size:13px;">👥 Unique Listeners Today: <strong>${radioToday.uniqueListeners || 0}</strong> • 🔥 Peak Live: <strong>${radioToday.peakConcurrent || 0}</strong> • ⏱️ Total Minutes: <strong>${radioToday.listeningMinutes || 0} min</strong></p>

      <h3 style="color:#4ade80;margin:16px 0 6px;">🛡️ Universal Stop-Loss Guard</h3>
      <p style="margin:4px 0;font-size:13px;">Status: <strong>${stopCfg.enabled ? "🟢 ARMED" : "🔴 OFF"}</strong> • Max Spend: <strong>$${stopCfg.maxCampaignSpend}</strong> • Zero-Click Kill: <strong>$${stopCfg.zeroClickMaxSpend}</strong> • Max CPC: <strong>$${stopCfg.maxCpc}</strong></p>

      <div style="background:#141624;padding:14px 16px;border-radius:12px;border-left:4px solid #f59e0b;margin-top:16px;">
        <div style="font-weight:bold;color:#fbbf24;margin-bottom:6px;">🎯 WHAT TO POTENTIALLY DO NEXT:</div>
        <ul style="margin:0;padding-left:18px;font-size:13px;">${tips.map(t => `<li style="margin-bottom:6px;">${t}</li>`).join("")}</ul>
      </div>
    </div>
  `;
  return sendBeefWireEmail(`🔥 BEEF WIRE Daily Pulse (${todayKey}) — Ads, Radio & Next Moves`, html);
}

app.get("/api/alerts/status", (req, res) => {
  res.json({
    ok: true,
    configured: Boolean((process.env.ALERT_EMAIL_USER || "").trim() && (process.env.ALERT_EMAIL_PASS || "").trim()),
    recipient: (process.env.ALERT_EMAIL_TO || process.env.ALERT_EMAIL_USER || "anthonypatejr@gmail.com").trim()
  });
});

app.post("/api/alerts/send-digest", async (req, res) => {
  try {
    const result = await buildAndSendDailyDigest();
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Auto-send Daily Pulse Email at 7:00 PM ET
let lastDigestDateKey = "";
setInterval(() => {
  try {
    const nowEt = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
    const key = getRadioEtDateKey();
    if (nowEt.getHours() === 19 && nowEt.getMinutes() <= 10 && lastDigestDateKey !== key) {
      lastDigestDateKey = key;
      buildAndSendDailyDigest().catch(() => {});
    }
  } catch (_) {}
}, 5 * 60 * 1000);

app.get("/api/promo/orders", (req, res) => {
  const store = readStore();
  res.json({ ok: true, count: (store.promoOrders || []).length, orders: (store.promoOrders || []).slice(0, 50) });
});

// Global Payout Profiles (Supports US + International: PayPal, Wise, Pix, CashApp, PayPay, Crypto)
app.post("/api/rewards/payout-profile", (req, res) => {
  const b = req.body || {};
  const handle = String(b.handle || "").trim().slice(0, 40);
  const country = String(b.country || "US").trim().slice(0, 40);
  const currency = String(b.currency || "USD").trim().toUpperCase().slice(0, 8);
  const method = String(b.method || "paypal").trim().toLowerCase().slice(0, 24);
  const payoutHandle = String(b.payoutHandle || "").trim().slice(0, 120);
  const email = String(b.email || "").trim().slice(0, 80);

  if (!handle || !payoutHandle) {
    return res.status(400).json({ ok: false, error: "Handle and payout destination (e.g. PayPal email, Pix key, Wise tag, CashApp) are required." });
  }
  const store = readStore();
  if (!store.payoutProfiles) store.payoutProfiles = {};
  const key = handle.toLowerCase();
  store.payoutProfiles[key] = {
    handle,
    country,
    currency,
    method,
    payoutHandle,
    email,
    updatedAt: Date.now()
  };

  // Automatically enter them in the current Weekly Listener Giveaway pool
  if (!Array.isArray(store.giveawayEntries)) store.giveawayEntries = [];
  if (!store.giveawayEntries.some(e => e.handle.toLowerCase() === key)) {
    store.giveawayEntries.unshift({
      handle,
      country,
      currency,
      method,
      enteredAt: Date.now()
    });
    if (store.giveawayEntries.length > 500) store.giveawayEntries = store.giveawayEntries.slice(0, 500);
  }

  writeStore(store);
  res.json({ ok: true, profile: store.payoutProfiles[key], totalGiveawayEntrants: store.giveawayEntries.length });
});

app.get("/api/rewards/giveaway", (req, res) => {
  const store = readStore();
  const entries = store.giveawayEntries || [];
  res.json({
    ok: true,
    poolTitle: "BEEF WIRE Weekly Listener & Unsigned Friday Give-Back",
    prizeNote: "10–20% of weekly promo sales paid globally via PayPal, Wise, Pix (Brazil), PayPay (Japan), CashApp (US), or USDC!",
    totalEntrants: entries.length,
    recentEntrants: entries.slice(0, 15).map(e => ({ handle: e.handle, country: e.country, method: e.method }))
  });
});

// ==================== ARTIST HUB AGGREGATOR API ====================
app.get("/api/artist/:name", async (req, res) => {
  try {
    const q = String(req.params.name || "").trim();
    if (!q) return res.status(400).json({ ok: false, error: "Artist name required" });
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    if (!feedCache.items.length) await fetchLiveFeeds(false);
    const news = (feedCache.items || []).filter(it => re.test(`${it.title || ""} ${it.summary || ""}`)).slice(0, 12);
    const tracks = (RADIO_STATIONS_BUILTIN[0]?.tracks || []).filter(t => re.test(`${t.artist || ""} ${t.title || ""}`));
    res.json({ ok: true, artist: q, newsCount: news.length, trackCount: tracks.length, news, tracks });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== HIP-HOP CREATORS & PODCASTS WIRE + OVERLAP RADAR ====================
const HIPHOP_CREATOR_CHANNELS = [
  { id: "trap-lore-ross", name: "Trap Lore Ross", channelId: "UCfHv8HOlha7XMDtQSdOtlUA", role: "Documentary & Street Lore" },
  { id: "no-jumper", name: "No Jumper (Adam22 / Wack / Flakko)", channelId: "UCNNTZgxNQuBrhbO0VrG8woA", role: "Podcast & Daily Drama" },
  { id: "vladtv", name: "VladTV (incl. 1090 Jake Interviews)", channelId: "UCg7lal8IC-xPyKfgH4rdUcA", role: "Interviews & Court Breakdowns" },
  { id: "saycheesetv", name: "SayCheeseTV", channelId: "UCCVt67EPf2uRynytLoWjrMw", role: "Hip-Hop Media & Street News" },
  { id: "1090-jake", name: "1090 Jake", channelId: "UCq8kMOFwJVlZNgqMMZL-_fg", role: "Paperwork & Prison Politics" }
];

const CREATOR_TRACKED_ENTITIES = [
  "Yella Beezy", "NBA YoungBoy", "Youngboy", "50 Cent", "Diddy", "Blueface", "Wack 100",
  "Boosie", "Meek Mill", "DJ Akademiks", "Young Thug", "Lil Durk", "Kendrick", "Drake",
  "Future", "YNW Melly", "Fredo Bang", "King Von", "Chief Keef", "Kodak Black", "1090 Jake", "Flakko"
];

let creatorWireCache = { data: null, expiresAt: 0 };

app.get("/api/creators/wire", async (req, res) => {
  try {
    if (creatorWireCache.data && Date.now() < creatorWireCache.expiresAt && req.query.refresh !== "1") {
      return res.json(creatorWireCache.data);
    }
    const allVideos = [];
    const byCreator = [];

    await Promise.all(HIPHOP_CREATOR_CHANNELS.map(async (ch) => {
      try {
        const feed = await parser.parseURL(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(ch.channelId)}`);
        const items = (feed.items || []).slice(0, 6).map(it => {
          const ytId = (it.id || "").replace("yt:video:", "") || (it.link || "").split("v=")[1]?.split("&")[0] || "";
          return {
            creatorId: ch.id,
            creatorName: ch.name,
            role: ch.role,
            ytId,
            title: decodeHtmlEntities(it.title || ""),
            link: it.link || (ytId ? `https://www.youtube.com/watch?v=${ytId}` : ""),
            publishedAt: it.pubDate || it.isoDate || "",
            thumbnail: ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : ""
          };
        }).filter(v => v.title);
        byCreator.push({ ...ch, videos: items });
        allVideos.push(...items);
      } catch {
        byCreator.push({ ...ch, videos: [] });
      }
    }));

    // Detect Cross-Creator Trending Overlaps (artists/topics discussed by 2+ creators)
    const entityMap = new Map();
    for (const v of allVideos) {
      const hay = v.title.toLowerCase();
      for (const ent of CREATOR_TRACKED_ENTITIES) {
        if (hay.includes(ent.toLowerCase())) {
          const norm = ent === "Youngboy" ? "NBA YoungBoy" : ent;
          if (!entityMap.has(norm)) entityMap.set(norm, { entity: norm, creators: new Set(), videos: [] });
          const rec = entityMap.get(norm);
          rec.creators.add(v.creatorName);
          rec.videos.push(v);
        }
      }
    }

    const overlaps = Array.from(entityMap.values())
      .map(r => ({ entity: r.entity, creatorCount: r.creators.size, creators: Array.from(r.creators), videoCount: r.videos.length, videos: r.videos.slice(0, 6) }))
      .sort((a, b) => (b.creatorCount - a.creatorCount) || (b.videoCount - a.videoCount));

    allVideos.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));

    const payload = {
      ok: true,
      updatedAt: new Date().toISOString(),
      creators: byCreator,
      overlaps,
      latestVideos: allVideos.slice(0, 20)
    };
    creatorWireCache = { data: payload, expiresAt: Date.now() + 10 * 60 * 1000 };
    res.json(payload);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== BEEF WIRE ORIGINAL BRANDED ARTICLES (FROM CREATOR WIRE) ====================
function buildBrandedEditorialFromOverlap(overlap) {
  const entity = overlap.entity || "Hip-Hop Wire";
  const creatorsList = (overlap.creators || []).join(", ");
  const titles = (overlap.videos || []).map(v => v.title).filter(Boolean).slice(0, 4);
  const thumb = (overlap.videos || []).find(v => v.thumbnail)?.thumbnail || "/images/beefwire_cover.jpg";
  const isCourt = /jail|prison|sentence|guilty|court|murder|doxx|arrest|parole/i.test(titles.join(" "));
  const category = isCourt ? "COURT DOCKET" : "BEEF WIRE ORIGINAL";
  const slug = `${entity.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
  const headline = isCourt
    ? `BEEF WIRE REPORT: ${entity} — Inside The Latest Courtroom & Street Fallout`
    : `BEEF WIRE EXCLUSIVE: ${entity} Takes Over The Hip-Hop Wire — Full Breakdown`;
  const bullets = titles.map(t => `• ${t}`).join("\n");
  const body = `ATLANTA, GA — ${entity} is dominating hip-hop conversation right now, with major commentary converging across ${creatorsList || "the hip-hop media circuit"}.\n\nKey developments driving the wire:\n${bullets}\n\nBEEF WIRE Editorial is tracking every verified filing, timeline update, and reaction as the story develops. Tap into BEEF WIRE 24/7 Visual Radio at beefwire.live/radio while you stay locked in on the full timeline.`;

  return {
    id: `bw-orig-${slug}`,
    slug,
    entity,
    category,
    headline,
    summary: `${entity} is trending across ${overlap.creatorCount || 1} major hip-hop channels (${creatorsList || "Live Wire"}). Full BEEF WIRE breakdown inside.`,
    body,
    image: thumb,
    author: "BEEF WIRE Editorial Desk • Atlanta, GA",
    createdAt: new Date().toISOString()
  };
}

app.get("/api/creators/articles", (req, res) => {
  const store = readStore();
  const list = Array.isArray(store.brandedArticles) ? store.brandedArticles : [];
  res.json({ ok: true, count: list.length, articles: list });
});

// ==================== GOOGLE GEMINI API — AUTOMATED NEWSROOM ====================
async function callGeminiText(prompt) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;
  const models = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"];
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.75, maxOutputTokens: 900 }
        })
      });
      const json = await r.json();
      const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      if (r.ok && text.trim()) return text.trim();
    } catch {}
  }
  return null;
}

app.post("/api/creators/generate-article", async (req, res) => {
  try {
    if (!creatorWireCache.data) {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/creators/wire`);
      if (r.ok) await r.json();
    }
    const overlaps = creatorWireCache.data?.overlaps || [];
    const reqEntity = String(req.body?.entity || "").trim().toLowerCase();
    let chosen = reqEntity
      ? overlaps.find(o => o.entity.toLowerCase().includes(reqEntity))
      : overlaps[0];
    if (!chosen && req.body?.headline) {
      chosen = {
        entity: String(req.body.entity || "Hip-Hop Wire"),
        creatorCount: 1,
        creators: ["BEEF WIRE Desk"],
        videos: [{ title: String(req.body.headline), thumbnail: req.body.image || "/images/beefwire_cover.jpg" }]
      };
    }
    if (!chosen) return res.status(404).json({ ok: false, error: "No trending creator overlap available yet." });

    const article = buildBrandedEditorialFromOverlap(chosen);

    // If GEMINI_API_KEY is configured, upgrade into a full-length original BEEF WIRE article + 30s YouTube Shorts script
    const titles = (chosen.videos || []).map(v => v.title).filter(Boolean).slice(0, 4).join(" | ");
    const aiBody = await callGeminiText(
      `You are the senior hip-hop editor for BEEF WIRE Radio & Media in Atlanta, GA. Write a punchy, original 3-paragraph breaking hip-hop news article about "${chosen.entity}" based on these trending topics: ${titles}. Start with "ATLANTA, GA — ". Keep it factual, sharp, engaging, and end with a 1-sentence mention of BEEF WIRE 24/7 Visual Radio (beefwire.live/radio). Do not use markdown headers.`
    );
    if (aiBody) {
      article.body = aiBody;
      article.aiPowered = true;
    }

    const store = readStore();
    if (!Array.isArray(store.brandedArticles)) store.brandedArticles = [];
    store.brandedArticles.unshift(article);
    if (store.brandedArticles.length > 40) store.brandedArticles.pop();
    writeStore(store);
    syncStoreToFirestore().catch(() => {});

    res.json({ ok: true, article });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/ai/short-script", async (req, res) => {
  try {
    const topic = String(req.body?.topic || "").trim();
    if (!topic) return res.status(400).json({ ok: false, error: "topic is required." });
    const aiScript = await callGeminiText(
      `Write a 30-second viral YouTube Shorts / Instagram Reels voiceover script for BEEF WIRE Radio & Media about: "${topic}". Format with: HOOK (0-3s), BODY (4-24s), OUTRO CTA (25-30s mentioning beefwire.live and beefwire.live/radio), plus a punchy YouTube Shorts TITLE and 6 hashtags.`
    );
    if (!aiScript) {
      return res.json({
        ok: true,
        aiPowered: false,
        script: `HOOK: Breaking hip-hop news just hit the wire about ${topic}!\nBODY: Everyone from Atlanta to New York is talking about this right now — full breakdown and receipts are live on BEEF WIRE.\nOUTRO: W or L? Drop your take below and tap into 24/7 Visual Hip-Hop Radio at beefwire.live/radio!`,
        note: "Set GEMINI_API_KEY in Render to unlock full AI-written scripts."
      });
    }
    res.json({ ok: true, aiPowered: true, topic, script: aiScript });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== FREE GEMINI HUMAN-VOICE RADIO SHOW AUDIO GENERATOR ====================
function pcmToWavBuffer(pcmBuf, sampleRate = 24000, channels = 1, bitDepth = 16) {
  const byteRate = sampleRate * channels * (bitDepth / 8);
  const blockAlign = channels * (bitDepth / 8);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]);
}

app.post("/api/ai/radio-show-audio", async (req, res) => {
  try {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) return res.status(400).json({ ok: false, error: "GEMINI_API_KEY not configured in Render." });

    const voice = String(req.body?.voice || "Charon").trim(); // Charon, Fenrir, Kore, Puck, Aoede
    const customScript = String(req.body?.script || "").trim();
    let story = null;
    let script = customScript;

    if (!script) {
      const feed = await fetchLiveFeeds(false);
      const items = feed.items || [];
      const reqId = String(req.body?.storyId || "").trim();
      story = reqId ? items.find(i => i.id === reqId) : (selectTopBeefStory(items).story || items[0]);
      if (!story) return res.status(404).json({ ok: false, error: "No live article found." });

      const cleanTitle = String(story.title || "").replace(/^BREAKING:\s*/i, "").trim();
      const snippet = String(story.snippet || "").trim();
      const aiWritten = await callGeminiText(
        `Write a natural, charismatic 45-second Atlanta hip-hop radio host spoken segment (plain spoken words ONLY, no stage directions, no brackets, no emojis, no markdown) for BEEF WIRE Live FM about this breaking story:\nTitle: ${cleanTitle}\nDetails: ${snippet}\nEnd naturally by telling listeners to check the full breakdown at beefwire dot live and stay locked into 24/7 radio at beefwire dot live slash radio.`
      );
      script = (aiWritten || `Yo, welcome back to BEEF WIRE Live out of Atlanta! Big news just hit the wire: ${cleanTitle}. ${snippet} Head over to beefwire dot live for the full breakdown, and stay locked into 24/7 hip-hop radio at beefwire dot live slash radio.`)
        .replace(/[*_`#\[\]\(\)]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    }

    const ttsUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`;
    const ttsRes = await fetch(ttsUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Speak in a warm, natural, energetic Atlanta hip-hop radio host voice: ${script}` }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice }
            }
          }
        }
      })
    });
    const ttsJson = await ttsRes.json();
    const inlineAudio = ttsJson?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
    if (!ttsRes.ok || !inlineAudio?.data) {
      return res.status(400).json({ ok: false, error: ttsJson?.error?.message || "Gemini TTS did not return audio.", script });
    }

    const pcmBuf = Buffer.from(inlineAudio.data, "base64");
    const wavBuf = pcmToWavBuffer(pcmBuf, 24000, 1, 16);
    const audioDir = path.join(__dirname, "public", "audio");
    if (!fs.existsSync(audioDir)) fs.mkdirSync(audioDir, { recursive: true });
    const filename = `radio_show_${Date.now()}.wav`;
    fs.writeFileSync(path.join(audioDir, filename), wavBuf);
    fs.writeFileSync(path.join(audioDir, "radio_show_latest.wav"), wavBuf);

    const base = (process.env.SITE_URL || "https://www.beefwire.live").replace(/\/+$/, "");
    res.json({
      ok: true,
      voice,
      storyId: story?.id || null,
      storyTitle: story?.title || "Custom Script",
      script,
      audioUrl: `${base}/audio/${filename}`,
      latestUrl: `${base}/audio/radio_show_latest.wav`,
      bytes: wavBuf.length
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== LIVE AI RADIO DJ BREAKS (CACHED 25 MIN — 100% FREE TIER) ====================
const djBreakCache = new Map(); // type -> { audioUrl, label, script, voice, expiresAt }

app.get("/api/radio/dj-break", async (req, res) => {
  try {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) return res.json({ ok: false, skipped: true, reason: "GEMINI_API_KEY not set" });

    const reqType = String(req.query.type || "beef").toLowerCase();
    const type = ["quick", "beef", "news"].includes(reqType) ? reqType : "beef";
    const cached = djBreakCache.get(type);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json({ ok: true, cached: true, ...cached });
    }

    const feed = await fetchLiveFeeds(false);
    const items = feed.items || [];
    const beefStory = selectTopBeefStory(items).story || items[0];
    const topTwo = items.slice(0, 2);
    const voice = type === "news" ? "Fenrir" : "Charon";
    let label = "🎙️ LIVE DJ BREAK • BEEF WIRE ATLANTA";
    let script = "";

    if (type === "quick") {
      label = "🎙️ STATION ID • BEEF WIRE FM ATLANTA";
      script = "You are locked into BEEF WIRE FM live out of Atlanta! Over four hundred forty trap, drill, street, and rap beef classics spinning twenty-four seven. Tap On-Demand anytime to build your playlist or drop your city in the live chat — let's keep the heat rolling!";
    } else if (type === "beef" && beefStory) {
      label = "🎙️ LIVE BEEF UPDATE • BEEF WIRE FM";
      const t = String(beefStory.title || "").replace(/^BREAKING:\s*/i, "").trim();
      const s = String(beefStory.snippet || "").replace(/https?:\/\/\S+/gi, "").trim().slice(0, 180);
      script = `Quick rap beef update on BEEF WIRE FM! ${t}. ${s} Check the full timeline on beefwire dot live, now let's get right back to the music!`;
    } else {
      label = "🎙️ COURT DOCKET & HIP-HOP RUNDOWN • ATLANTA";
      const lines = topTwo.map(it => String(it.title || "").replace(/^BREAKING:\s*/i, "").trim()).join(". Also hitting the wire: ");
      script = `Welcome back to BEEF WIRE FM out of Atlanta, here's your hip-hop, drill, and court docket rundown! ${lines || "Big moves happening across Atlanta trap and hip-hop today"}. Hit beefwire dot live for every receipt and court filing — back to non-stop music right now!`;
    }

    const ttsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Speak in a natural, energetic Atlanta hip-hop FM radio DJ voice: ${script}` }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
        }
      })
    });
    const ttsJson = await ttsRes.json();
    const inlineAudio = ttsJson?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
    if (!ttsRes.ok || !inlineAudio?.data) {
      return res.status(400).json({ ok: false, error: ttsJson?.error?.message || "DJ TTS failed" });
    }

    const wavBuf = pcmToWavBuffer(Buffer.from(inlineAudio.data, "base64"), 24000, 1, 16);
    const audioDir = path.join(__dirname, "public", "audio");
    if (!fs.existsSync(audioDir)) fs.mkdirSync(audioDir, { recursive: true });
    const filename = `dj_break_${type}.wav`;
    fs.writeFileSync(path.join(audioDir, filename), wavBuf);

    const base = (process.env.SITE_URL || "https://www.beefwire.live").replace(/\/+$/, "");
    const payload = {
      type,
      voice,
      label,
      script,
      audioUrl: `${base}/audio/${filename}?v=${Date.now()}`,
      expiresAt: Date.now() + 25 * 60 * 1000
    };
    djBreakCache.set(type, payload);
    res.json({ ok: true, cached: false, ...payload });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== AUTO YOUTUBE SHORTS PUBLISHER (YOUTUBE DATA API v3) ====================
async function getYouTubeAccessToken() {
  const clientId = (process.env.YOUTUBE_CLIENT_ID || process.env.GOOGLE_ADS_CLIENT_ID || "").trim();
  const clientSecret = (process.env.YOUTUBE_CLIENT_SECRET || process.env.GOOGLE_ADS_CLIENT_SECRET || "").trim();
  const refreshToken = (process.env.YOUTUBE_REFRESH_TOKEN || "").trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error("Set YOUTUBE_REFRESH_TOKEN in Render (reuses your existing Google Cloud OAuth Client ID & Secret).");
  }
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token"
    })
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) {
    throw new Error(j.error_description || j.error || `YouTube OAuth failed (HTTP ${r.status})`);
  }
  return j.access_token;
}

app.get("/api/youtube/status", (req, res) => {
  res.json({
    ok: true,
    clientConfigured: Boolean((process.env.YOUTUBE_CLIENT_ID || process.env.GOOGLE_ADS_CLIENT_ID || "").trim()),
    refreshTokenSet: Boolean((process.env.YOUTUBE_REFRESH_TOKEN || "").trim())
  });
});

app.use("/audio", express.static(path.join(__dirname, "public", "audio")));

app.post("/api/youtube/publish-short", async (req, res) => {
  try {
    const accessToken = await getYouTubeAccessToken();
    const b = req.body || {};
    let title = String(b.title || "BREAKING Hip-Hop News — BEEF WIRE FM").trim();
    if (!/#shorts/i.test(title)) title = `${title.slice(0, 91)} #Shorts`;
    const description = String(b.description || "Full breaking hip-hop breakdown at https://beefwire.live\n24/7 Atlanta Hip-Hop FM Radio: https://beefwire.live/radio\n\n#HipHopNews #RapBeef #BeefWire #Shorts").trim();
    const tags = Array.isArray(b.tags) ? b.tags : ["hip hop news", "rap beef", "beef wire", "atlanta hip hop", "shorts"];
    const privacyStatus = ["public", "unlisted", "private"].includes(String(b.privacyStatus || "").toLowerCase())
      ? String(b.privacyStatus).toLowerCase()
      : "public";

    let mp4Path = String(b.videoPath || "").trim();
    if (mp4Path && !path.isAbsolute(mp4Path)) mp4Path = path.join(__dirname, mp4Path);

    // Optional: stitch 9:16 image + .wav audio into a vertical 1080x1920 .mp4 Short via ffmpeg
    if ((!mp4Path || !fs.existsSync(mp4Path)) && b.imageUrl && (b.audioUrl || b.audioPath)) {
      const { execFileSync } = require("child_process");
      const tmpImg = path.join("/tmp", `yt_short_${Date.now()}.jpg`);
      let tmpAud = path.join("/tmp", `yt_short_${Date.now()}.wav`);
      mp4Path = path.join("/tmp", `yt_short_${Date.now()}.mp4`);
      const imgRes = await fetch(b.imageUrl);
      fs.writeFileSync(tmpImg, Buffer.from(await imgRes.arrayBuffer()));

      const localAudMatch = String(b.audioUrl || "").match(/\/audio\/([^/?#]+\.wav)$/i);
      const localAudCandidate = b.audioPath
        ? (path.isAbsolute(b.audioPath) ? b.audioPath : path.join(__dirname, b.audioPath))
        : (localAudMatch ? path.join(__dirname, "public", "audio", localAudMatch[1]) : "");
      if (localAudCandidate && fs.existsSync(localAudCandidate)) {
        tmpAud = localAudCandidate;
      } else {
        const audRes = await fetch(b.audioUrl);
        fs.writeFileSync(tmpAud, Buffer.from(await audRes.arrayBuffer()));
      }
      const isHorizontal = String(b.format || "").toLowerCase() === "horizontal" || String(b.format || "").toLowerCase() === "16:9";
      const vfScale = isHorizontal
        ? "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2"
        : "scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2";
      execFileSync("ffmpeg", [
        "-y", "-loop", "1", "-framerate", "2", "-i", tmpImg, "-i", tmpAud,
        "-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-r", "2",
        "-c:a", "aac", "-ac", "2", "-ar", "44100", "-b:a", "128k",
        "-pix_fmt", "yuv420p", "-vf", vfScale,
        "-shortest", "-movflags", "+faststart", mp4Path
      ], { timeout: 120000 });
    }

    if (!mp4Path || !fs.existsSync(mp4Path)) {
      return res.status(400).json({ ok: false, error: "Provide a valid videoPath or imageUrl + audioUrl." });
    }

    const videoBuf = fs.readFileSync(mp4Path);
    // Step 1: Initiate YouTube resumable upload
    const initRes = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(videoBuf.length),
        "X-Upload-Content-Type": "video/mp4"
      },
      body: JSON.stringify({
        snippet: { title, description, tags, categoryId: "10" }, // 10 = Music
        status: { privacyStatus, selfDeclaredMadeForKids: false }
      })
    });
    const uploadUrl = initRes.headers.get("location");
    if (!initRes.ok || !uploadUrl) {
      const errText = await initRes.text();
      return res.status(400).json({ ok: false, error: `YouTube init failed (HTTP ${initRes.status}): ${errText.slice(0, 260)}` });
    }

    // Step 2: Upload MP4 bytes
    const upRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(videoBuf.length) },
      body: videoBuf
    });
    const upJson = await upRes.json();
    if (!upRes.ok || !upJson.id) {
      return res.status(400).json({ ok: false, error: upJson?.error?.message || `YouTube upload failed (HTTP ${upRes.status})` });
    }

    res.json({
      ok: true,
      videoId: upJson.id,
      shortsUrl: `https://youtube.com/shorts/${upJson.id}`,
      title,
      privacyStatus
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

async function publishDailyVoicedShort(opts = {}) {
  const slotHour = typeof opts === "number" ? opts : (opts?.slotHour ?? null);
  const youtubeOnly = typeof opts === "object" && opts !== null ? Boolean(opts.youtubeOnly) : false;
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey || !(process.env.YOUTUBE_REFRESH_TOKEN || "").trim()) return { ok: false, skipped: true };

  const store = readStore();
  if (!store.dailySchedule) store.dailySchedule = {};
  const postedIds = Array.isArray(store.dailySchedule.postedShortIds) ? store.dailySchedule.postedShortIds : [];

  const feed = await fetchLiveFeeds(false);
  const items = feed.items || [];
  const { story: photoStory } = selectTopHeadline(items);

  // Exclude 7:45 AM photo Story AND any story already posted as a Short
  const unposted = items.filter(i => i && i.id && (!photoStory || i.id !== photoStory.id) && !postedIds.includes(i.id));
  const pool = unposted.length ? unposted : items.filter(i => i && i.id && (!photoStory || i.id !== photoStory.id));

  const pickByRegex = (list, re) => list.find(i => re.test(`${i.title || ""} ${i.snippet || ""} ${i.category || ""} ${i.tag || ""}`));
  let story = null;
  if (slotHour === 13) {
    // 1 PM ET — Court Docs / Legal / Arrests
    story = pickByRegex(pool, /\b(court|arrest|indict|trial|sentenc|lawsuit|feds|rico|jail|prison|judge|charge|legal|plea|verdict)\b/i);
  } else if (slotHour === 17) {
    // 5 PM ET — Breaking News
    story = selectTopHeadline(pool).story || pickByRegex(pool, /\b(breaking|just in|exclusive|responds|fires back|calls out)\b/i);
  } else if (slotHour === 21) {
    // 9 PM ET — Trending / Articles / Mix (prefer non-duplicate general/trending story)
    story = pool.find(i => !/\b(beef|feud|diss)\b/i.test(i.title || "")) || pool[0];
  } else {
    // 9 AM ET (or manual trigger) — Top Beef / Call-Out
    story = selectTopBeefStory(pool).story || pool[0];
  }
  story = story || selectTopBeefStory(pool).story || pool[0] || photoStory;
  if (!story) return { ok: false, skipped: true, reason: "No live story" };

  if (story.id && !postedIds.includes(story.id)) {
    postedIds.push(story.id);
    if (postedIds.length > 100) postedIds.shift();
    store.dailySchedule.postedShortIds = postedIds;
    writeStore(store);
  }

  const base = (process.env.SITE_URL || "https://www.beefwire.live").replace(/\/+$/, "");
  const cleanTitle = String(story.title || "").replace(/^BREAKING:\s*/i, "").trim();
  const snippet = String(story.snippet || "").replace(/https?:\/\/\S+/gi, "").trim();
  const articleUrl = `https://beefwire.live/?story=${encodeURIComponent(story.id)}`;

  // 1. Generate natural Gemini voiceover script + WAV audio
  const BEEFWIRE_SLOGANS = [
    "This is BEEF WIRE Live — no cap, just court docs and culture.",
    "You're locked into BEEF WIRE Live — where the streets meet the courtroom.",
    "BEEF WIRE Live — if it's real, it's on the wire.",
    "Straight out of Atlanta, this is BEEF WIRE Live — all facts, no filler.",
    "Plugged into the wire — BEEF WIRE Live, tracking every beef and every docket."
  ];
  const opener = BEEFWIRE_SLOGANS[Math.floor(Math.random() * BEEFWIRE_SLOGANS.length)];
  const script = `${opener} ${cleanTitle}. ${snippet.slice(0, 220)} Check the full breakdown at beefwire dot live and lock into 24/7 radio at beefwire dot live slash radio!`;
  const ttsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Speak in a warm, natural, energetic Atlanta hip-hop radio host voice: ${script}` }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Charon" } } }
      }
    })
  });
  const ttsJson = await ttsRes.json();
  const inlineAudio = ttsJson?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
  if (!ttsRes.ok || !inlineAudio?.data) return { ok: false, error: "Gemini TTS failed" };

  const wavBuf = pcmToWavBuffer(Buffer.from(inlineAudio.data, "base64"), 24000, 1, 16);
  const tmpAud = path.join("/tmp", `daily_short_${Date.now()}.wav`);
  const tmpImg = path.join("/tmp", `daily_short_${Date.now()}.jpg`);
  const vidDir = path.join(__dirname, "public", "videos");
  if (!fs.existsSync(vidDir)) fs.mkdirSync(vidDir, { recursive: true });
  const mp4Path = path.join(vidDir, "daily_short_latest.mp4");
  fs.writeFileSync(tmpAud, wavBuf);

  const imgRes = await fetch(`${base}/api/facebook/story-image?storyId=${encodeURIComponent(story.id)}`);
  fs.writeFileSync(tmpImg, Buffer.from(await imgRes.arrayBuffer()));

  const { execFileSync } = require("child_process");
  execFileSync("ffmpeg", [
    "-y", "-loop", "1", "-framerate", "2", "-i", tmpImg, "-i", tmpAud,
    "-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-r", "24",
    "-c:a", "aac", "-ac", "2", "-ar", "44100", "-b:a", "128k",
    "-pix_fmt", "yuv420p", "-vf", "scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2",
    "-shortest", "-movflags", "+faststart", mp4Path
  ], { timeout: 45000 });

  // 2. Upload PUBLIC to YouTube Shorts (@beefwirelive)
  const accessToken = await getYouTubeAccessToken();
  const videoBuf = fs.readFileSync(mp4Path);
  const ytTitle = `${cleanTitle.slice(0, 88)} #Shorts`;
  const ytDesc = `${cleanTitle}\n\n📰 Full story: ${articleUrl}\n🎧 24/7 Atlanta Hip-Hop FM: https://beefwire.live/radio\n\n#HipHopNews #RapBeef #BeefWire #AtlantaHipHop #Shorts`;

  const initRes = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(videoBuf.length),
      "X-Upload-Content-Type": "video/mp4"
    },
    body: JSON.stringify({
      snippet: { title: ytTitle, description: ytDesc, tags: ["hip hop news", "rap beef", "beef wire", "atlanta hip hop", "shorts"], categoryId: "10" },
      status: { privacyStatus: "public", selfDeclaredMadeForKids: false }
    })
  });
  const uploadUrl = initRes.headers.get("location");
  let ytId = null;
  if (initRes.ok && uploadUrl) {
    const upRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(videoBuf.length) },
      body: videoBuf
    });
    const upJson = await upRes.json();
    ytId = upJson?.id || null;
    if (ytId) {
      postYouTubeFirstComment(accessToken, ytId, cleanTitle, articleUrl).catch(() => {});
      addVideoToSmartPlaylist(accessToken, ytId, ytTitle, false).catch(() => {});
    }
  }

  // 3. Also reuse that exact voiced MP4 on Facebook Video/Reel + Instagram Story (if Meta credentials set)
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  const reelUrl = `${base}/videos/daily_short_latest.mp4?v=${Date.now()}`;
  let igStoryId = null;
  if (!youtubeOnly && pageId && rawToken) {
    try {
      const pageToken = await resolvePageAccessToken(pageId, rawToken);
      await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/videos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file_url: reelUrl,
          description: `${highlightInlineHashtags(cleanTitle, { maxTags: 3 })}\n\n📰 Full breakdown: ${articleUrl}\n🎧 24/7 Radio: https://beefwire.live/radio`,
          access_token: pageToken
        })
      });
    } catch (_) {}

    try {
      const igUserId = await getLinkedInstagramUserId(pageId, rawToken);
      if (igUserId) {
        const cr = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ media_type: "STORIES", video_url: reelUrl, access_token: rawToken })
        });
        const cj = await cr.json();
        if (cr.ok && cj.id) {
          await new Promise(r => setTimeout(r, 12000));
          const pr = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ creation_id: cj.id, access_token: rawToken })
          });
          const pj = await pr.json();
          igStoryId = pj?.id || null;
        }
      }
    } catch (_) {}
  }

  return { ok: true, storyTitle: story.title, youtubeVideoId: ytId, shortsUrl: ytId ? `https://youtube.com/shorts/${ytId}` : null, igStoryId, reelUrl };
}

app.post("/api/youtube/publish-daily-short", async (req, res) => {
  try {
    const result = await publishDailyVoicedShort();
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

function buildDynamicYouTubeTags(text = "", extra = []) {
  const s = String(text || "").toLowerCase();
  const tags = new Set(["Hip Hop News", "Rap News", "Beef Wire", "Atlanta Hip Hop", ...extra]);
  if (/\b(court|indict|arrest|trial|bond|jail|prison|lawsuit|feds|rico|charge|judge)\b/.test(s)) {
    tags.add("Court Docs");
    tags.add("Breaking News");
  }
  if (/\b(beef|diss|feud|brawl|fight|shots|calls out|responds)\b/.test(s)) {
    tags.add("Rap Beef");
    tags.add("Hip Hop Drama");
  }
  if (/\b(album|single|drop|release|tour|concert|perform)\b/.test(s)) {
    tags.add("New Music");
    tags.add("Trap Music");
  }
  const geo = [
    ["atlanta", "Atlanta"], ["georgia", "Georgia"], ["memphis", "Memphis"],
    ["chicago", "Chicago"], ["florida", "Florida"], ["miami", "Miami"],
    ["los angeles", "Los Angeles"], ["new york", "New York"]
  ];
  for (const [k, label] of geo) if (s.includes(k)) tags.add(label);
  return Array.from(tags).slice(0, 14);
}

async function publishDailyHorizontalVideo({ slotHour = 13 } = {}) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey || !(process.env.YOUTUBE_REFRESH_TOKEN || "").trim()) return { ok: false, skipped: true };

  const store = readStore();
  if (!store.dailySchedule) store.dailySchedule = {};
  const postedLongIds = Array.isArray(store.dailySchedule.postedLongIds) ? store.dailySchedule.postedLongIds : [];

  const feed = await fetchLiveFeeds(false);
  const items = (feed.items || []).filter(i => i && i.id && i.title);
  const fresh = items.filter(i => !postedLongIds.includes(i.id));
  const pool = fresh.length ? fresh : items;
  if (!pool.length) return { ok: false, skipped: true, reason: "No live stories" };

  const isRecap = slotHour >= 18; // 8:30 PM ET = 3-story Visual Radio Show Recap; 1:30 PM ET = Deep-Dive
  const picked = isRecap ? pool.slice(0, 3) : [pool[0]];
  for (const p of picked) {
    if (!postedLongIds.includes(p.id)) postedLongIds.push(p.id);
  }
  while (postedLongIds.length > 100) postedLongIds.shift();
  store.dailySchedule.postedLongIds = postedLongIds;
  writeStore(store);

  const clean = s => String(s || "").replace(/^BREAKING:\s*/i, "").replace(/https?:\/\/\S+/gi, "").trim();
  const lead = picked[0];
  const leadTitle = clean(lead.title);

  let script = "";
  let ytTitle = "";
  let bgImage = "";
  const BEEFWIRE_SLOGANS = [
    "This is BEEF WIRE Live — no cap, just court docs and culture.",
    "You're locked into BEEF WIRE Live — where the streets meet the courtroom.",
    "BEEF WIRE Live — if it's real, it's on the wire.",
    "Straight out of Atlanta, this is BEEF WIRE Live — all facts, no filler.",
    "Plugged into the wire — BEEF WIRE Live, tracking every beef and every docket."
  ];
  const slogan = BEEFWIRE_SLOGANS[Math.floor(Math.random() * BEEFWIRE_SLOGANS.length)];
  if (isRecap && picked.length >= 2) {
    const segText = picked.map((st, idx) => `Story ${idx + 1}: ${clean(st.title)}. ${clean(st.snippet).slice(0, 260)}`).join(" ");
    script = `${slogan} Welcome to the BEEF WIRE Visual Radio Show Prime-Time Recap! Here are the biggest hip-hop news, courtroom, and beef stories dominating the wire right now. ${segText} Drop your thoughts in the comments, subscribe to BEEF WIRE Live, read every full court docket at beefwire dot live, and lock into 24/7 Atlanta Hip-Hop FM at beefwire dot live slash radio!`;
    ytTitle = `BEEF WIRE Visual Radio Recap: ${leadTitle.slice(0, 62)} & More 🎙️🔥`;
    bgImage = path.join(__dirname, "public", "images", "bw_radio_show_ep1_16x9.jpg");
  } else {
    script = `${slogan} Today we are breaking down a major story shaking up hip-hop: ${leadTitle}. ${clean(lead.snippet).slice(0, 420)} BEEF WIRE is tracking every verified update, reaction, and timeline shift as this develops. What is your take on this? Drop a comment below, subscribe to BEEF WIRE Live, read the full story at beefwire dot live, and tune into 24/7 Atlanta hip-hop radio at beefwire dot live slash radio!`;
    ytTitle = `DEEP DIVE: ${leadTitle.slice(0, 82)} ⚖️🔥`;
    bgImage = path.join(__dirname, "public", "images", "bw_glorilla_deepdive_16x9.jpg");
  }
  if (!fs.existsSync(bgImage)) bgImage = path.join(__dirname, "public", "images", "beefwire_cover.jpg");

  const ttsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Speak in a warm, natural, energetic Atlanta hip-hop radio host voice: ${script}` }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Charon" } } }
      }
    })
  });
  const ttsJson = await ttsRes.json();
  const inlineAudio = ttsJson?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
  if (!ttsRes.ok || !inlineAudio?.data) return { ok: false, error: "Gemini TTS failed for horizontal video" };

  const wavBuf = pcmToWavBuffer(Buffer.from(inlineAudio.data, "base64"), 24000, 1, 16);
  const tmpAud = path.join("/tmp", `daily_long_${Date.now()}.wav`);
  const mp4Path = path.join("/tmp", `daily_long_${Date.now()}.mp4`);
  fs.writeFileSync(tmpAud, wavBuf);

  const { execFileSync } = require("child_process");
  execFileSync("ffmpeg", [
    "-y", "-loop", "1", "-framerate", "2", "-i", bgImage, "-i", tmpAud,
    "-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-r", "2",
    "-c:a", "aac", "-ac", "2", "-ar", "44100", "-b:a", "128k",
    "-pix_fmt", "yuv420p", "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2",
    "-shortest", "-movflags", "+faststart", mp4Path
  ], { timeout: 120000 });

  const tags = buildDynamicYouTubeTags(picked.map(p => `${p.title} ${p.snippet}`).join(" "), ["Visual Radio", "Deep Dive"]);
  const hashtags = tags.slice(0, 8).map(t => "#" + t.replace(/[^a-zA-Z0-9]/g, "")).join(" ");
  const ytDesc = `${picked.map(p => `• ${clean(p.title)}`).join("\n")}\n\n📰 Full stories & court dockets: https://beefwire.live\n🎧 24/7 Atlanta Hip-Hop FM: https://beefwire.live/radio\n\n${hashtags}`;

  const accessToken = await getYouTubeAccessToken();
  const videoBuf = fs.readFileSync(mp4Path);
  const initRes = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(videoBuf.length),
      "X-Upload-Content-Type": "video/mp4"
    },
    body: JSON.stringify({
      snippet: { title: ytTitle.slice(0, 99), description: ytDesc, tags, categoryId: "10" },
      status: { privacyStatus: "public", selfDeclaredMadeForKids: false }
    })
  });
  const uploadUrl = initRes.headers.get("location");
  if (!initRes.ok || !uploadUrl) return { ok: false, error: `YouTube horizontal init failed (${initRes.status})` };
  const upRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "video/mp4", "Content-Length": String(videoBuf.length) },
    body: videoBuf
  });
  const upJson = await upRes.json();
  const vidId = upJson?.id || null;
  if (vidId) {
    postYouTubeFirstComment(accessToken, vidId, leadTitle, `https://beefwire.live/?story=${encodeURIComponent(lead.id)}`).catch(() => {});
    addVideoToSmartPlaylist(accessToken, vidId, ytTitle, true).catch(() => {});
  }
  return {
    ok: Boolean(upRes.ok && vidId),
    videoId: vidId,
    watchUrl: vidId ? `https://www.youtube.com/watch?v=${vidId}` : null,
    title: ytTitle,
    tags
  };
}

// ==================== YOUTUBE GROWTH SUITE (#1-#5) ====================
// #1 Auto First-Comment Debate + Links
async function postYouTubeFirstComment(accessToken, videoId, storyTitle = "", articleUrl = "https://beefwire.live") {
  if (!accessToken || !videoId) return null;
  const cleanT = String(storyTitle || "this story").replace(/^BREAKING:\s*/i, "").trim().slice(0, 90);
  const text = `🔥 What's your take on ${cleanT}? Drop your opinion below! 👇\n\n📰 Full court docket & breakdown: ${articleUrl}\n🎧 24/7 Atlanta Hip-Hop FM: https://beefwire.live/radio`;
  const r = await fetch("https://www.googleapis.com/youtube/v3/commentThreads?part=snippet", {
    method: "POST",
    headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      snippet: {
        videoId,
        topLevelComment: { snippet: { textOriginal: text } }
      }
    })
  });
  return r.ok ? await r.json() : null;
}

// #2 Auto-Binge Smart Playlists (Court Docs, Rap Beef, Visual Radio, Breaking Shorts)
async function addVideoToSmartPlaylist(accessToken, videoId, title = "", isHorizontal = false) {
  if (!accessToken || !videoId) return null;
  const t = String(title || "").toLowerCase();
  let playlistName = isHorizontal ? "BEEF WIRE Visual Radio Shows" : "Breaking Hip-Hop Shorts";
  if (/\b(court|indict|arrest|trial|bond|jail|prison|lawsuit|feds|rico|felony)\b/.test(t)) {
    playlistName = "Court Docs & Indictments";
  } else if (/\b(beef|diss|feud|brawl|fight|4pf|calls out)\b/.test(t)) {
    playlistName = "Rap Beef Timelines";
  }

  const store = readStore();
  if (!store.dailySchedule) store.dailySchedule = {};
  if (!store.dailySchedule.ytPlaylists) store.dailySchedule.ytPlaylists = {};
  let playlistId = store.dailySchedule.ytPlaylists[playlistName];

  if (!playlistId) {
    // Check existing playlists first
    const listRes = await fetch("https://www.googleapis.com/youtube/v3/playlists?part=snippet&mine=true&maxResults=25", {
      headers: { "Authorization": `Bearer ${accessToken}` }
    });
    const listJson = await listRes.json();
    const existing = (listJson?.items || []).find(p => String(p?.snippet?.title || "").toLowerCase() === playlistName.toLowerCase());
    if (existing?.id) {
      playlistId = existing.id;
    } else {
      const createRes = await fetch("https://www.googleapis.com/youtube/v3/playlists?part=snippet,status", {
        method: "POST",
        headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          snippet: { title: playlistName, description: `${playlistName} — curated automatically by BEEF WIRE Live (https://beefwire.live)` },
          status: { privacyStatus: "public" }
        })
      });
      const created = await createRes.json();
      playlistId = created?.id || null;
    }
    if (playlistId) {
      store.dailySchedule.ytPlaylists[playlistName] = playlistId;
      writeStore(store);
    }
  }
  if (!playlistId) return null;

  const addRes = await fetch("https://www.googleapis.com/youtube/v3/playlistItems?part=snippet", {
    method: "POST",
    headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } }
    })
  });
  return addRes.ok ? await addRes.json() : null;
}

// #4 Hourly Viral Spike Detector (>= 1,000 views -> Email Alert)
async function checkYouTubeViralSpikes(threshold = 1000) {
  if (!(process.env.YOUTUBE_REFRESH_TOKEN || "").trim()) return { ok: false, skipped: true };
  const accessToken = await getYouTubeAccessToken();
  const searchRes = await fetch("https://www.googleapis.com/youtube/v3/search?part=id&forMine=true&type=video&order=date&maxResults=15", {
    headers: { "Authorization": `Bearer ${accessToken}` }
  });
  const searchJson = await searchRes.json();
  const ids = (searchJson?.items || []).map(i => i?.id?.videoId).filter(Boolean);
  if (!ids.length) return { ok: true, checked: 0, alerts: [] };

  const statsRes = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${ids.join(",")}`, {
    headers: { "Authorization": `Bearer ${accessToken}` }
  });
  const statsJson = await statsRes.json();
  const store = readStore();
  if (!store.dailySchedule) store.dailySchedule = {};
  const alerted = Array.isArray(store.dailySchedule.viralAlertedIds) ? store.dailySchedule.viralAlertedIds : [];
  const newAlerts = [];

  for (const v of (statsJson?.items || [])) {
    const views = Number(v?.statistics?.viewCount || 0);
    if (views >= threshold && !alerted.includes(v.id)) {
      alerted.push(v.id);
      const title = v?.snippet?.title || v.id;
      const url = `https://www.youtube.com/watch?v=${v.id}`;
      newAlerts.push({ id: v.id, title, views, url });
      if (typeof sendBeefWireEmail === "function") {
        sendBeefWireEmail({
          subject: `🔥 VIRAL SPIKE ALERT (${views.toLocaleString()} views): ${title.slice(0, 60)}`,
          html: `<h2>🔥 BEEF WIRE Viral Spike Detected!</h2><p><strong>${title}</strong> just crossed <strong>${views.toLocaleString()} views</strong> on YouTube!</p><p>📺 Watch: <a href="${url}">${url}</a></p><p>💡 <strong>Recommended Next Move:</strong> Drop a <strong>Part 2 / Latest Update</strong> Short & 16:9 Deep-Dive on this exact artist while the algorithm is pushing it!</p>`
        }).catch(() => {});
      }
    }
  }
  if (newAlerts.length) {
    store.dailySchedule.viralAlertedIds = alerted.slice(-100);
    writeStore(store);
  }
  return { ok: true, checked: ids.length, alerts: newAlerts };
}

// #5 Sunday 6:00 PM ET "Top 5 of the Week" Visual Radio Show (2-Host Charon vs Fenrir Debate)
async function publishWeeklyTop5Recap() {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey || !(process.env.YOUTUBE_REFRESH_TOKEN || "").trim()) return { ok: false, skipped: true };

  const feed = await fetchLiveFeeds(false);
  const top5 = (feed.items || []).filter(i => i && i.title).slice(0, 5);
  if (!top5.length) return { ok: false, reason: "No stories" };
  const clean = s => String(s || "").replace(/^BREAKING:\s*/i, "").replace(/https?:\/\/\S+/gi, "").trim();

  const debateLines = top5.map((st, idx) =>
    `Charon: Story number ${idx + 1} this week — ${clean(st.title)}. ${clean(st.snippet).slice(0, 180)}\n` +
    `Fenrir: Real talk, that is huge for the culture and the courtrooms. Fans need to watch how this plays out next week on beefwire dot live.`
  ).join("\n");

  const script = `Charon: Welcome to the BEEF WIRE Sunday Top 5 Weekly Recap! I'm Charon, joined by my co-host Fenrir, breaking down the five biggest hip-hop news, beef, and court stories of the week.\nFenrir: Let's get straight into it — no fluff, just facts.\n${debateLines}\nCharon: That wraps our Top 5 of the Week! Drop your thoughts in the comments, subscribe, and lock into 24/7 Atlanta Hip-Hop FM at beefwire dot live slash radio!\nFenrir: See y'all next Sunday — peace!`;

  const ttsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Perform this two-host Atlanta hip-hop radio debate naturally with high energy:\n${script}` }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          multiSpeakerVoiceConfig: {
            speakerVoiceConfigs: [
              { speaker: "Charon", voiceConfig: { prebuiltVoiceConfig: { voiceName: "Charon" } } },
              { speaker: "Fenrir", voiceConfig: { prebuiltVoiceConfig: { voiceName: "Fenrir" } } }
            ]
          }
        }
      }
    })
  });
  const ttsJson = await ttsRes.json();
  const inlineAudio = ttsJson?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
  if (!ttsRes.ok || !inlineAudio?.data) return { ok: false, error: "Gemini 2-host TTS failed" };

  const wavBuf = pcmToWavBuffer(Buffer.from(inlineAudio.data, "base64"), 24000, 1, 16);
  const tmpAud = path.join("/tmp", `weekly_top5_${Date.now()}.wav`);
  const mp4Path = path.join("/tmp", `weekly_top5_${Date.now()}.mp4`);
  fs.writeFileSync(tmpAud, wavBuf);

  const bgImage = path.join(__dirname, "public", "images", "bw_radio_show_ep1_16x9.jpg");
  const { execFileSync } = require("child_process");
  execFileSync("ffmpeg", [
    "-y", "-loop", "1", "-framerate", "2", "-i", bgImage, "-i", tmpAud,
    "-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-r", "2",
    "-c:a", "aac", "-ac", "2", "-ar", "44100", "-b:a", "128k",
    "-pix_fmt", "yuv420p", "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2",
    "-shortest", "-movflags", "+faststart", mp4Path
  ], { timeout: 180000 });

  const ytTitle = `BEEF WIRE Sunday Top 5 Weekly Recap (2-Host Debate): ${clean(top5[0].title).slice(0, 42)} 🎙️🔥`;
  const tags = buildDynamicYouTubeTags(top5.map(p => p.title).join(" "), ["Weekly Recap", "Top 5", "Visual Radio", "Debate"]);
  const ytDesc = `BEEF WIRE Sunday Top 5 Weekly Recap — Charon & Fenrir debate the 5 biggest hip-hop stories of the week:\n\n${top5.map((p, i) => `${i + 1}. ${clean(p.title)}`).join("\n")}\n\n📰 Full Wire: https://beefwire.live\n🎧 24/7 Radio: https://beefwire.live/radio`;

  const accessToken = await getYouTubeAccessToken();
  const videoBuf = fs.readFileSync(mp4Path);
  const initRes = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(videoBuf.length),
      "X-Upload-Content-Type": "video/mp4"
    },
    body: JSON.stringify({
      snippet: { title: ytTitle.slice(0, 99), description: ytDesc, tags, categoryId: "10" },
      status: { privacyStatus: "public", selfDeclaredMadeForKids: false }
    })
  });
  const uploadUrl = initRes.headers.get("location");
  if (!initRes.ok || !uploadUrl) return { ok: false, error: `Weekly recap init failed (${initRes.status})` };
  const upRes = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": String(videoBuf.length) }, body: videoBuf });
  const upJson = await upRes.json();
  const vidId = upJson?.id || null;
  if (vidId) {
    postYouTubeFirstComment(accessToken, vidId, "this week's Top 5 hip-hop stories", "https://beefwire.live").catch(() => {});
    addVideoToSmartPlaylist(accessToken, vidId, "BEEF WIRE Visual Radio Shows", true).catch(() => {});
  }
  return { ok: Boolean(upRes.ok && vidId), videoId: vidId, watchUrl: vidId ? `https://www.youtube.com/watch?v=${vidId}` : null, title: ytTitle };
}

app.post("/api/youtube/publish-horizontal-daily", async (req, res) => {
  try {
    const slotHour = Number(req.body?.slotHour) || 13;
    const result = await publishDailyHorizontalVideo({ slotHour });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/youtube/publish-weekly-recap", async (req, res) => {
  try {
    const result = await publishWeeklyTop5Recap();
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 2-Host Podcast Producer (Intro Music Fade -> Charon & Fenrir Multi-Speaker Podcast -> Outro Music Fade)
app.post("/api/youtube/publish-podcast", async (req, res) => {
  try {
    const b = req.body || {};
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey || !(process.env.YOUTUBE_REFRESH_TOKEN || "").trim()) {
      return res.status(400).json({ ok: false, error: "Missing GEMINI_API_KEY or YOUTUBE_REFRESH_TOKEN" });
    }
    const segments = Array.isArray(b.segments) ? b.segments : [String(b.script || "")];
    const imagePath = path.isAbsolute(b.imagePath || "") ? b.imagePath : path.join(__dirname, b.imagePath || "public/images/bw_podcast_otfjam_durk_16x9.jpg");
    const musicPath = path.isAbsolute(b.musicPath || "") ? b.musicPath : path.join(__dirname, b.musicPath || "public/audio/suno_podcast_theme.mp3");
    const title = String(b.title || "BEEF WIRE Podcast Special Report").slice(0, 99);
    const description = String(b.description || "BEEF WIRE Live Podcast — https://beefwire.live");
    const tags = Array.isArray(b.tags) ? b.tags : ["Beef Wire", "Hip Hop Podcast", "Hip Hop News"];
    const privacyStatus = String(b.privacyStatus || "unlisted");
    const introSec = Number(b.introSec || 10);
    const outroSec = Number(b.outroSec || 14);
    const speaker1 = String(b.speaker1 || "Trey");
    const voice1 = String(b.voice1 || "Charon");
    const speaker2 = String(b.speaker2 || "Milan");
    const voice2 = String(b.voice2 || "Kore");
    const enableWaveform = b.waveform !== false;

    // 1. Generate each 2-speaker Gemini segment
    const wavBuffers = [];
    for (const segText of segments) {
      if (!String(segText || "").trim()) continue;
      const ttsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `Perform this natural, engaging two-host Atlanta hip-hop podcast conversation with authentic pacing and emotion:\n${segText}` }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              multiSpeakerVoiceConfig: {
                speakerVoiceConfigs: [
                  { speaker: speaker1, voiceConfig: { prebuiltVoiceConfig: { voiceName: voice1 } } },
                  { speaker: speaker2, voiceConfig: { prebuiltVoiceConfig: { voiceName: voice2 } } }
                ]
              }
            }
          }
        })
      });
      const ttsJson = await ttsRes.json();
      const inlineAudio = ttsJson?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
      if (!ttsRes.ok || !inlineAudio?.data) {
        return res.status(400).json({ ok: false, error: ttsJson?.error?.message || "Gemini 2-host TTS failed" });
      }
      wavBuffers.push(Buffer.from(inlineAudio.data, "base64"));
    }
    if (!wavBuffers.length) return res.status(400).json({ ok: false, error: "No podcast segments generated" });

    // Concatenate raw PCM (24kHz 16-bit mono) with 0.6s pause between segments
    const pauseBuf = Buffer.alloc(Math.floor(24000 * 2 * 0.6));
    const combinedPcm = Buffer.concat(wavBuffers.flatMap((buf, idx) => idx === 0 ? [buf] : [pauseBuf, buf]));
    const voiceDur = combinedPcm.length / (24000 * 2);
    const voiceWavPath = path.join("/tmp", `podcast_voice_${Date.now()}.wav`);
    fs.writeFileSync(voiceWavPath, pcmToWavBuffer(combinedPcm, 24000, 1, 16));

    // 2. Mix Intro Music (full -> smooth fade down as hosts start) + 2-Host Vocals + Outro Music (smooth fade up to finish)
    const mixedAudPath = path.join("/tmp", `podcast_mix_${Date.now()}.m4a`);
    const mp4Path = path.join("/tmp", `podcast_vid_${Date.now()}.mp4`);
    const { execFileSync } = require("child_process");

    const voiceStartMs = Math.max(0, (introSec - 2) * 1000);
    const outroStartSec = Math.max(0, (introSec - 2) + voiceDur - 2);
    const outroStartMs = Math.floor(outroStartSec * 1000);
    const totalDur = outroStartSec + outroSec;

    execFileSync("ffmpeg", [
      "-y",
      "-i", musicPath,
      "-i", voiceWavPath,
      "-filter_complex",
      `[0:a]atrim=0:${introSec + 2},asetpts=PTS-STARTPTS,afade=t=out:st=${Math.max(1, introSec - 3)}:d=5[intro];` +
      `[1:a]adelay=${voiceStartMs}|${voiceStartMs},volume=1.15[voice];` +
      `[0:a]atrim=0:${outroSec},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=3,afade=t=out:st=${Math.max(1, outroSec - 3)}:d=3,adelay=${outroStartMs}|${outroStartMs}[outro];` +
      `[intro][voice][outro]amix=inputs=3:duration=longest:normalize=0[aout]`,
      "-map", "[aout]", "-t", String(totalDur.toFixed(1)),
      "-c:a", "aac", "-ac", "2", "-ar", "44100", "-b:a", "160k", mixedAudPath
    ], { timeout: 120000 });

    if (enableWaveform) {
      // BEEFWIRE PODCAST WAVEFORM v1: Ultra-fast live pulsing gold/crimson audio waveform synced to audio
      execFileSync("ffmpeg", [
        "-y", "-loop", "1", "-framerate", "6", "-t", String(totalDur.toFixed(1)), "-i", imagePath, "-i", mixedAudPath,
        "-filter_complex",
        "[0:v]scale=854:480:force_original_aspect_ratio=decrease,pad=854:480:(ow-iw)/2:(oh-ih)/2[bg];" +
        "[1:a]showwaves=s=640x60:mode=cline:rate=6:colors=0xF5B942|0xE53935[wave];" +
        "[bg][wave]overlay=(W-w)/2:H-h-46:shortest=1[vout]",
        "-map", "[vout]", "-map", "1:a",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-r", "6",
        "-c:a", "copy", "-pix_fmt", "yuv420p",
        "-t", String(totalDur.toFixed(1)), "-movflags", "+faststart", mp4Path
      ], { timeout: 180000 });
    } else {
      execFileSync("ffmpeg", [
        "-y", "-loop", "1", "-framerate", "2", "-i", imagePath, "-i", mixedAudPath,
        "-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-r", "2",
        "-c:a", "copy", "-pix_fmt", "yuv420p",
        "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2",
        "-shortest", "-movflags", "+faststart", mp4Path
      ], { timeout: 180000 });
    }

    // 3. Upload to YouTube
    const accessToken = await getYouTubeAccessToken();
    const videoBuf = fs.readFileSync(mp4Path);
    const initRes = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(videoBuf.length),
        "X-Upload-Content-Type": "video/mp4"
      },
      body: JSON.stringify({
        snippet: { title, description, tags, categoryId: "10" },
        status: { privacyStatus, selfDeclaredMadeForKids: false }
      })
    });
    const uploadUrl = initRes.headers.get("location");
    if (!initRes.ok || !uploadUrl) return res.status(400).json({ ok: false, error: `YouTube podcast init failed (${initRes.status})` });
    const upRes = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": String(videoBuf.length) }, body: videoBuf });
    const upJson = await upRes.json();
    const vidId = upJson?.id || null;
    if (!upRes.ok || !vidId) return res.status(400).json({ ok: false, error: upJson?.error?.message || "Upload failed" });

    res.json({
      ok: true,
      videoId: vidId,
      watchUrl: `https://www.youtube.com/watch?v=${vidId}`,
      durationSec: Math.round(totalDur),
      privacyStatus,
      title
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/youtube/set-privacy", async (req, res) => {
  try {
    const videoId = String(req.body?.videoId || "").trim();
    const privacyStatus = String(req.body?.privacyStatus || "public").trim();
    if (!videoId) return res.status(400).json({ ok: false, error: "videoId required" });
    const accessToken = await getYouTubeAccessToken();
    const r = await fetch("https://www.googleapis.com/youtube/v3/videos?part=status", {
      method: "PUT",
      headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: videoId, status: { privacyStatus, selfDeclaredMadeForKids: false } })
    });
    const j = await r.json();
    res.status(r.ok ? 200 : 400).json({ ok: r.ok, videoId, privacyStatus, result: j });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Multi-Scene Animated Music Video Producer (Ken Burns + Beat-Synced Waveform)
app.post("/api/youtube/publish-music-video", async (req, res) => {
  try {
    const b = req.body || {};
    if (!(process.env.YOUTUBE_REFRESH_TOKEN || "").trim()) {
      return res.status(400).json({ ok: false, error: "Missing YOUTUBE_REFRESH_TOKEN" });
    }
    const scenes = (Array.isArray(b.scenes) ? b.scenes : []).map(p => path.isAbsolute(p) ? p : path.join(__dirname, p)).filter(p => fs.existsSync(p));
    const musicPath = path.isAbsolute(b.musicPath || "") ? b.musicPath : path.join(__dirname, b.musicPath || "public/audio/suno_podcast_theme.mp3");
    if (!scenes.length || !fs.existsSync(musicPath)) {
      return res.status(400).json({ ok: false, error: "Provide valid scenes[] and musicPath" });
    }
    const title = String(b.title || "BEEF WIRE LIVE — Official Animated Music Video").slice(0, 99);
    const description = String(b.description || "BEEF WIRE Live — https://beefwire.live");
    const tags = Array.isArray(b.tags) ? b.tags : ["Beef Wire", "Atlanta Hip Hop", "Trap Music", "Animated Music Video"];
    const privacyStatus = String(b.privacyStatus || "unlisted");
    const secPerScene = Number(b.secPerScene || 12);
    const totalDur = Number(b.durationSec || 143);

    // Build concat slideshow sequence covering full song duration (ending on final outro scene)
    const seq = [];
    let elapsed = 0;
    let idx = 0;
    const bodyScenes = scenes.length > 1 ? scenes.slice(0, -1) : scenes;
    const outroScene = scenes[scenes.length - 1];
    while (elapsed < totalDur - secPerScene - 4) {
      seq.push({ file: bodyScenes[idx % bodyScenes.length], dur: secPerScene });
      elapsed += secPerScene;
      idx++;
    }
    seq.push({ file: outroScene, dur: Math.max(10, totalDur - elapsed + 2) });

    const listPath = path.join("/tmp", `mv_list_${Date.now()}.txt`);
    const listLines = seq.map(s => `file '${s.file.replace(/'/g, "'\\''")}'\nduration ${s.dur}`).join("\n") + `\nfile '${outroScene.replace(/'/g, "'\\''")}'\n`;
    fs.writeFileSync(listPath, listLines);

    const mp4Path = path.join("/tmp", `mv_out_${Date.now()}.mp4`);
    const { execFileSync } = require("child_process");
    execFileSync("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-i", musicPath,
      "-filter_complex",
      "[0:v]scale=854:480:force_original_aspect_ratio=decrease,pad=854:480:(ow-iw)/2:(oh-ih)/2,fps=8[bg];" +
      "[1:a]showwaves=s=740x64:mode=cline:rate=8:colors=0xF5B942|0xE53935[wave];" +
      "[bg][wave]overlay=(W-w)/2:H-h-16:shortest=1[vout]",
      "-map", "[vout]", "-map", "1:a",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-r", "8",
      "-c:a", "aac", "-ac", "2", "-ar", "44100", "-b:a", "192k",
      "-pix_fmt", "yuv420p", "-shortest", "-movflags", "+faststart", mp4Path
    ], { timeout: 240000 });

    const accessToken = await getYouTubeAccessToken();
    const videoBuf = fs.readFileSync(mp4Path);
    const initRes = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(videoBuf.length),
        "X-Upload-Content-Type": "video/mp4"
      },
      body: JSON.stringify({
        snippet: { title, description, tags, categoryId: "10" },
        status: { privacyStatus, selfDeclaredMadeForKids: false }
      })
    });
    const uploadUrl = initRes.headers.get("location");
    if (!initRes.ok || !uploadUrl) return res.status(400).json({ ok: false, error: `Music video init failed (${initRes.status})` });
    const upRes = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": String(videoBuf.length) }, body: videoBuf });
    const upJson = await upRes.json();
    const vidId = upJson?.id || null;
    if (!upRes.ok || !vidId) return res.status(400).json({ ok: false, error: upJson?.error?.message || "Upload failed" });

    res.json({ ok: true, videoId: vidId, watchUrl: `https://www.youtube.com/watch?v=${vidId}`, privacyStatus, title, scenesUsed: seq.length });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 45s Vertical 9:16 Soundtrack Video w/ Sound -> IG Story + IG Reels + Facebook Video
app.post("/api/social/publish-soundtrack-video", async (req, res) => {
  try {
    const b = req.body || {};
    const pageId = (process.env.FB_PAGE_ID || "").trim();
    const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
    if (!pageId || !rawToken) return res.status(400).json({ ok: false, error: "Missing Meta credentials" });

    const scenes = (Array.isArray(b.scenes) ? b.scenes : []).map(p => path.isAbsolute(p) ? p : path.join(__dirname, p)).filter(p => fs.existsSync(p));
    const musicPath = path.isAbsolute(b.musicPath || "") ? b.musicPath : path.join(__dirname, b.musicPath || "public/audio/suno_podcast_theme.mp3");
    if (!scenes.length || !fs.existsSync(musicPath)) return res.status(400).json({ ok: false, error: "Provide valid scenes[] and musicPath" });

    const durationSec = Math.min(58, Math.max(15, Number(b.durationSec || 45)));
    const secPerScene = Math.max(4, Math.floor(durationSec / scenes.length));
    const caption = String(b.caption || "🔥 Official Soundtrack by BEEF WIRE Live! https://beefwire.live/radio");

    const listPath = path.join("/tmp", `soc_mv_${Date.now()}.txt`);
    const listLines = scenes.map(f => `file '${f.replace(/'/g, "'\\''")}'\nduration ${secPerScene}`).join("\n") + `\nfile '${scenes[scenes.length - 1].replace(/'/g, "'\\''")}'\n`;
    fs.writeFileSync(listPath, listLines);

    const vidDir = path.join(__dirname, "public", "videos");
    if (!fs.existsSync(vidDir)) fs.mkdirSync(vidDir, { recursive: true });
    const outName = `soundtrack_clip_${Date.now()}.mp4`;
    const mp4Path = path.join(vidDir, outName);

    const { execFileSync } = require("child_process");
    execFileSync("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-i", musicPath,
      "-filter_complex",
      "[0:v]scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:color=0x0b070e,fps=24[bg];" +
      "[1:a]showwaves=s=660x90:mode=cline:rate=24:colors=0xF5B942|0xE53935[wave];" +
      "[bg][wave]overlay=(W-w)/2:H-h-180:shortest=1[vout]",
      "-map", "[vout]", "-map", "1:a", "-t", String(durationSec),
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-r", "24",
      "-c:a", "aac", "-ac", "2", "-ar", "44100", "-b:a", "128k",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4Path
    ], { timeout: 180000 });

    const base = (process.env.SITE_URL || "https://www.beefwire.live").replace(/\/+$/, "");
    const videoUrl = `${base}/videos/${outName}`;
    const pageToken = await resolvePageAccessToken(pageId, rawToken);
    const out = { ok: true, videoUrl, facebookVideo: null, instagramReel: null, instagramStory: null };

    // 1. Facebook Video
    if (!b.skipFacebook) {
      try {
        const fbRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/videos`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ file_url: videoUrl, description: caption, access_token: pageToken })
        });
        const fbJson = await fbRes.json();
        out.facebookVideo = { ok: fbRes.ok, id: fbJson.id || null, error: fbJson.error || null };
      } catch (e) { out.facebookVideo = { ok: false, error: e.message }; }
    }

    // 2. Instagram Reel + Instagram Story (with full audio!)
    const igUserId = await getLinkedInstagramUserId(pageId, rawToken);
    if (igUserId) {
      for (const [key, mediaType, extra] of [
        ["instagramReel", "REELS", { caption }],
        ["instagramStory", "STORIES", {}]
      ]) {
        try {
          const cr = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ media_type: mediaType, video_url: videoUrl, ...extra, access_token: rawToken })
          });
          const cj = await cr.json();
          if (cr.ok && cj.id) {
            for (let attempt = 0; attempt < 9; attempt++) {
              await new Promise(r => setTimeout(r, 5000));
              const sr = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cj.id)}?fields=status_code&access_token=${encodeURIComponent(rawToken)}`);
              const sj = await sr.json();
              if (sj?.status_code === "FINISHED" || sj?.status_code === "ERROR") break;
            }
            const pr = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ creation_id: cj.id, access_token: rawToken })
            });
            const pj = await pr.json();
            out[key] = { ok: pr.ok, id: pj.id || null, error: pj.error || null };
          } else {
            out[key] = { ok: false, error: cj.error || cj };
          }
        } catch (e) { out[key] = { ok: false, error: e.message }; }
      }
    }

    res.json(out);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/youtube/viral-check", async (req, res) => {
  try {
    const threshold = Number(req.query?.threshold) || 1000;
    const result = await checkYouTubeViralSpikes(threshold);
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== HUMAN-PACED SMART COMMENT AUTO-REPLY ENGINE (YT + FB + IG) ====================
const OFF_TOPIC_REMARKS = [
  "Wait hold up… what does that have to do with this story? 😂👀",
  "Did you click the wrong post or are we missing something here? 🤔😂",
  "Okay pause — how did we get from this headline to that? 😭💀",
  "Bro walked into the wrong room with that comment 😂🔥",
  "Hold on, explain the connection because you lost the whole studio on that one 🤣🎙️",
  "Not sure how that ties into this docket, but I respect the confidence 😂👀",
  "Wait a second… are we even reading the same story right now? 😭😂",
  "Plot twist nobody saw coming — what does that have to do with this post? 🤔🤣"
];

function pickRandomOffTopicRemark(recentReplies = []) {
  const fresh = OFF_TOPIC_REMARKS.filter(r => !recentReplies.includes(r));
  const pool = fresh.length ? fresh : OFF_TOPIC_REMARKS;
  return pool[Math.floor(Math.random() * pool.length)];
}

async function generateSmartCommentReply(platform, postContext, userComment, recentReplies = []) {
  const cleanComment = String(userComment || "").trim();
  if (!cleanComment || /https?:\/\/|wa\.me|t\.me|whatsapp|crypto|forex|dm me for/i.test(cleanComment)) {
    return null; // Skip spam/bot links
  }
  const recentBlock = recentReplies.slice(-6).map((r, i) => `${i + 1}. "${r}"`).join("\n");
  const prompt = [
    `You are the social media host for BEEF WIRE Live (Atlanta hip-hop news, rap beef timelines, court docs & 24/7 radio).`,
    `Platform: ${platform}`,
    `Post/Video Topic: "${String(postContext || "Hip-Hop News").slice(0, 160)}"`,
    `User Comment: "${cleanComment.slice(0, 260)}"`,
    recentBlock ? `Recent replies you ALREADY sent (DO NOT repeat these openers, phrasing, or vibes):\n${recentBlock}` : "",
    `Rules:`,
    `1. First decide if the user's comment is RELEVANT to the post/video topic or RANDOM/UNRELATED.`,
    `2. If RANDOM/UNRELATED, output ONLY the exact token: OFF_TOPIC`,
    `3. If RELEVANT, write ONE short, natural, human reply (1-2 sentences max, under 180 chars) directly addressing what THEY said. Match their energy, ask a sharp follow-up or react naturally. Never sound like a bot, never say "As an AI", never start with "Yo", and don't force a link unless they asked where to read/listen.`
  ].filter(Boolean).join("\n");

  const ai = await callGeminiText(prompt);
  if (!ai) return null;
  const trimmed = String(ai).replace(/^["']|["']$/g, "").trim();
  if (!trimmed || /^OFF_TOPIC\b/i.test(trimmed)) {
    return pickRandomOffTopicRemark(recentReplies);
  }
  return trimmed.slice(0, 240);
}

const pendingAutoReplies = new Map(); // commentId -> { platform, replyText, dueAt }

function scheduleHumanPacedReply(commentId, platform, replyText, sendFn) {
  if (!commentId || pendingAutoReplies.has(commentId)) return null;
  // Randomized human delay: 8 to 50 minutes
  const delayMin = 8 + Math.floor(Math.random() * 43);
  const dueAt = Date.now() + delayMin * 60 * 1000;
  pendingAutoReplies.set(commentId, { platform, replyText, dueAt, delayMin });

  setTimeout(async () => {
    try {
      await sendFn(replyText);
      const st = readStore();
      if (!st.autoReplies) st.autoReplies = { repliedIds: [], recentReplies: [] };
      if (!st.autoReplies.repliedIds.includes(commentId)) st.autoReplies.repliedIds.push(commentId);
      st.autoReplies.repliedIds = st.autoReplies.repliedIds.slice(-400);
      st.autoReplies.recentReplies.push(replyText);
      st.autoReplies.recentReplies = st.autoReplies.recentReplies.slice(-15);
      writeStore(st);
    } catch (err) {
      console.error(`[Auto-Reply ${platform} Send Error]`, err.message);
    } finally {
      pendingAutoReplies.delete(commentId);
    }
  }, delayMin * 60 * 1000);

  return { commentId, platform, delayMin, dueAt: new Date(dueAt).toISOString() };
}

async function pollAndQueueSmartCommentReplies() {
  const store = readStore();
  if (!store.autoReplies) store.autoReplies = { repliedIds: [], recentReplies: [] };
  const repliedIds = new Set(store.autoReplies.repliedIds || []);
  const recentReplies = store.autoReplies.recentReplies || [];
  const queued = [];

  // 1. YOUTUBE (@beefwirelive)
  if ((process.env.YOUTUBE_REFRESH_TOKEN || "").trim()) {
    try {
      const ytToken = await getYouTubeAccessToken();
      const chRes = await fetch("https://www.googleapis.com/youtube/v3/channels?part=id&mine=true", {
        headers: { "Authorization": `Bearer ${ytToken}` }
      });
      const chJson = await chRes.json();
      const myChannelId = chJson?.items?.[0]?.id || "";

      const sRes = await fetch("https://www.googleapis.com/youtube/v3/search?part=snippet&forMine=true&type=video&order=date&maxResults=6", {
        headers: { "Authorization": `Bearer ${ytToken}` }
      });
      const sJson = await sRes.json();
      for (const v of (sJson?.items || [])) {
        const vidId = v?.id?.videoId;
        const vidTitle = v?.snippet?.title || "BEEF WIRE Video";
        if (!vidId) continue;
        const cRes = await fetch(`https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&videoId=${encodeURIComponent(vidId)}&maxResults=8&order=time`, {
          headers: { "Authorization": `Bearer ${ytToken}` }
        });
        const cJson = await cRes.json();
        for (const th of (cJson?.items || [])) {
          if (queued.length >= 6) break;
          const top = th?.snippet?.topLevelComment;
          const cid = th?.id;
          const authorCh = top?.snippet?.authorChannelId?.value || "";
          const text = top?.snippet?.textOriginal || "";
          if (!cid || repliedIds.has(cid) || pendingAutoReplies.has(cid) || (myChannelId && authorCh === myChannelId)) continue;
          const reply = await generateSmartCommentReply("YouTube", vidTitle, text, recentReplies);
          if (!reply) continue;
          const q = scheduleHumanPacedReply(cid, "YouTube", reply, async (msg) => {
            const freshToken = await getYouTubeAccessToken();
            await fetch("https://www.googleapis.com/youtube/v3/comments?part=snippet", {
              method: "POST",
              headers: { "Authorization": `Bearer ${freshToken}`, "Content-Type": "application/json" },
              body: JSON.stringify({ snippet: { parentId: cid, textOriginal: msg } })
            });
          });
          if (q) queued.push(q);
        }
      }
    } catch (e) {
      console.error("[Auto-Reply YouTube Poll Error]", e.message);
    }
  }

  // 2. FACEBOOK & INSTAGRAM (Meta Graph API v21.0)
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  if (pageId && rawToken) {
    try {
      const pageToken = await resolvePageAccessToken(pageId, rawToken);
      const fbPostsRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/posts?fields=id,message,comments.limit(6){id,message,from}&limit=5&access_token=${encodeURIComponent(pageToken)}`);
      const fbPosts = await fbPostsRes.json();
      for (const post of (fbPosts?.data || [])) {
        const postTopic = (post.message || "BEEF WIRE Post").slice(0, 140);
        for (const c of (post?.comments?.data || [])) {
          if (queued.length >= 6) break;
          if (!c?.id || repliedIds.has(c.id) || pendingAutoReplies.has(c.id) || String(c?.from?.id || "") === pageId) continue;
          const reply = await generateSmartCommentReply("Facebook", postTopic, c.message || "", recentReplies);
          if (!reply) continue;
          const q = scheduleHumanPacedReply(c.id, "Facebook", reply, async (msg) => {
            await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(c.id)}/comments`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ message: msg, access_token: pageToken })
            });
          });
          if (q) queued.push(q);
        }
      }

      const igUserId = await getLinkedInstagramUserId(pageId, rawToken);
      if (igUserId) {
        const igMediaRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media?fields=id,caption,comments.limit(6){id,text,username}&limit=5&access_token=${encodeURIComponent(rawToken)}`);
        const igMedia = await igMediaRes.json();
        for (const m of (igMedia?.data || [])) {
          const topic = (m.caption || "BEEF WIRE Instagram Post").slice(0, 140);
          for (const c of (m?.comments?.data || [])) {
            if (queued.length >= 6) break;
            if (!c?.id || repliedIds.has(c.id) || pendingAutoReplies.has(c.id) || String(c?.username || "").toLowerCase() === "beefwire") continue;
            const reply = await generateSmartCommentReply("Instagram", topic, c.text || "", recentReplies);
            if (!reply) continue;
            const q = scheduleHumanPacedReply(c.id, "Instagram", reply, async (msg) => {
              await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(c.id)}/replies`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ message: msg, access_token: rawToken })
              });
            });
            if (q) queued.push(q);
          }
        }
      }
    } catch (e) {
      console.error("[Auto-Reply Meta Poll Error]", e.message);
    }
  }

  return { ok: true, newlyQueued: queued.length, queued, totalPending: pendingAutoReplies.size };
}

// Poll every 10 minutes for new comments across YouTube, Facebook & Instagram
setInterval(() => {
  pollAndQueueSmartCommentReplies().catch(err => console.error("[Auto-Reply Interval Error]", err.message));
}, 10 * 60 * 1000);

app.get("/api/social/auto-replies/status", (req, res) => {
  const store = readStore();
  res.json({
    ok: true,
    pendingCount: pendingAutoReplies.size,
    pending: Array.from(pendingAutoReplies.entries()).map(([id, v]) => ({ id, ...v })),
    totalReplied: (store.autoReplies?.repliedIds || []).length,
    recentReplies: (store.autoReplies?.recentReplies || []).slice(-6)
  });
});

app.post("/api/social/auto-replies/run", async (req, res) => {
  try {
    const result = await pollAndQueueSmartCommentReplies();
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== FIREBASE FIRESTORE PERMANENT CLOUD DB SYNC ====================
async function hydrateStoreFromFirestore() {
  const projectId = (process.env.FIREBASE_PROJECT_ID || "").trim();
  const apiKey = (process.env.FIREBASE_API_KEY || "").trim();
  if (!projectId) return;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/beefwire_store/main${apiKey ? `?key=${encodeURIComponent(apiKey)}` : ""}`;
    const r = await fetch(url);
    if (!r.ok) return;
    const doc = await r.json();
    const raw = doc?.fields?.payload?.stringValue;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        writeStore(parsed);
        console.log("[Firebase Firestore] Hydrated main store from cloud database.");
      }
    }
  } catch (err) {
    console.warn("[Firestore Hydrate Warning]", err.message);
  }
}

async function syncStoreToFirestore() {
  const projectId = (process.env.FIREBASE_PROJECT_ID || "").trim();
  const apiKey = (process.env.FIREBASE_API_KEY || "").trim();
  if (!projectId) return;
  try {
    const payload = JSON.stringify(readStore());
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/beefwire_store/main${apiKey ? `?key=${encodeURIComponent(apiKey)}` : ""}`;
    await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fields: {
          payload: { stringValue: payload },
          updatedAt: { stringValue: new Date().toISOString() }
        }
      })
    });
  } catch (err) {
    console.warn("[Firestore Sync Warning]", err.message);
  }
}
setInterval(syncStoreToFirestore, 3 * 60 * 1000);

app.get("/api/firebase/status", (req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean((process.env.GEMINI_API_KEY || "").trim()),
    firestoreConfigured: Boolean((process.env.FIREBASE_PROJECT_ID || "").trim()),
    firebaseProjectId: (process.env.FIREBASE_PROJECT_ID || "").trim() || null
  });
});

// ==================== FACEBOOK TEXT + EMOJI INLINE-TAGGED POSTER (ZERO AI TAG) ====================
function buildInlineTaggedFacebookTextPost(story, isBreaking) {
  const rawTitle = String(story?.title || "").replace(/^BREAKING:\s*/i, "").trim();
  const rawSnippet = String(story?.snippet || "").replace(/https?:\/\/\S+/gi, "").trim();
  const usedTags = new Set();
  const taggedTitle = highlightInlineHashtags(rawTitle, { maxTags: 3, usedTags });
  const taggedSnippet = highlightInlineHashtags(rawSnippet, { maxTags: 4, usedTags });

  const kickers = isBreaking
    ? [
        `🚨 #RapBeef Alert • #BeefWire`,
        `🔥 BREAKING FEUD UPDATE • #BeefWire`,
        `⚡ JUST HIT THE #BeefWire`
      ]
    : [
        `🔥 #RapBeef Update • #BeefWire`,
        `👀 FEUD WATCH • #BeefWire`,
        `🎙️ ON THE #BeefWire`
      ];

  const closers = [
    `🎧 Full beef timeline & 24/7 #HipHopRadio out of #Atlanta`,
    `⚡ Full feud timeline & 24/7 Visual Radio on beefwire.live`,
    `📰 Full breakdown & live updates in the first comment 👇`
  ];

  const parts = [
    pickRandomItem(kickers),
    taggedTitle,
    ...(taggedSnippet ? [taggedSnippet] : []),
    `—`,
    pickRandomItem(closers)
  ];
  return parts.join("\n\n");
}

async function publishTextToFacebook({ force = false, customMessage = "", customComment = "" } = {}) {
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const rawToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !rawToken) return { ok: false, skipped: true, error: "Facebook credentials not configured." };
  const accessToken = await resolvePageAccessToken(pageId, rawToken);

  const store = readStore();
  if (!store.fbAutoPost) store.fbAutoPost = { postedIds: [], lastPost: null };

  let message = String(customMessage || "").trim();
  let story = null;
  let isBreaking = false;
  if (!message) {
    const feed = await fetchLiveFeeds(false);
    const top = selectTopBeefStory(feed.items || [], force ? [] : (store.fbAutoPost.postedIds || []));
    story = top.story;
    isBreaking = top.isBreaking;
    if (!story) return { ok: false, skipped: true, error: "No live stories available." };
    message = buildInlineTaggedFacebookTextPost(story, isBreaking);
  }

  const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/feed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, access_token: accessToken })
  });
  const json = await r.json();
  if (!r.ok || json.error) return { ok: false, error: json.error?.message || `HTTP ${r.status}` };

  if (story && story.id && !store.fbAutoPost.postedIds.includes(story.id)) {
    store.fbAutoPost.postedIds.push(story.id);
    if (store.fbAutoPost.postedIds.length > 100) store.fbAutoPost.postedIds.shift();
    writeStore(store);
  }

  const fbPostId = json.id || null;
  const articleUrl = story ? `https://beefwire.live/?story=${encodeURIComponent(story.id)}` : "https://beefwire.live";
  const firstComment = String(customComment || "").trim() || `📰 Read the full story on BEEF WIRE: ${articleUrl}`;
  const commentId = fbPostId ? await postFirstCommentToFacebook(fbPostId, accessToken, firstComment) : null;

  return { ok: true, posted: true, postType: "text", fbPostId, commentId, articleUrl, message };
}

app.post("/api/facebook/publish-text", async (req, res) => {
  try {
    const result = await publishTextToFacebook({
      force: Boolean(req.body?.force),
      customMessage: req.body?.message || "",
      customComment: req.body?.firstComment || ""
    });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== ENGAGEMENT-RATE CONTENT SYSTEM & WINNER RADAR ====================
const ENGAGEMENT_FILE = path.join(__dirname, "data", "engagement.json");

function readEngagementData() {
  try {
    if (fs.existsSync(ENGAGEMENT_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ENGAGEMENT_FILE, "utf8"));
      if (parsed && Array.isArray(parsed.entries)) return parsed;
    }
  } catch (err) {
    console.warn("Failed to read engagement.json:", err.message);
  }
  return {
    entries: [],
    config: { winnerMixPct: 70, exploreMixPct: 30, targetStayedToWatchPct: 65, updatedAt: new Date().toISOString() }
  };
}

function writeEngagementData(data) {
  fs.mkdirSync(path.dirname(ENGAGEMENT_FILE), { recursive: true });
  fs.writeFileSync(ENGAGEMENT_FILE, JSON.stringify(data, null, 2), "utf8");
}

function enrichEngagementEntry(entry) {
  const m = entry.metrics || {};
  const views = Math.max(0, Number(m.views || 0));
  const likes = Math.max(0, Number(m.likes || 0));
  const comments = Math.max(0, Number(m.comments || 0));
  const shares = Math.max(0, Number(m.shares || 0));
  const earlyVelocity1h = Math.max(0, Number(m.earlyVelocity1h || 0));
  const stayedToWatchPct = Number(m.stayedToWatchPct || 0);
  const avgViewDurationSec = Number(m.avgViewDurationSec || 0);
  const shortsFeedPct = Number(m.shortsFeedPct || 0);

  const interactions = likes + comments + shares;
  const engagementRate = views > 0 ? Number(((interactions / views) * 100).toFixed(2)) : 0;

  // Composite score (0-100): blends engagement rate, early velocity, and Shorts retention
  const erScore = Math.min(40, engagementRate * 8);
  const velocityScore = Math.min(30, (earlyVelocity1h / 250) * 30);
  const retentionScore = stayedToWatchPct > 0 ? Math.min(30, (stayedToWatchPct / 70) * 30) : Math.min(20, (views / 500) * 20);
  const compositeScore = Number(Math.min(100, erScore + velocityScore + retentionScore).toFixed(1));

  return {
    ...entry,
    metrics: {
      views,
      likes,
      comments,
      shares,
      earlyVelocity1h,
      stayedToWatchPct,
      avgViewDurationSec,
      shortsFeedPct
    },
    computed: {
      interactions,
      engagementRate,
      compositeScore,
      tier: compositeScore >= 65 ? "WINNER" : compositeScore >= 40 ? "PROMISING" : "BASELINE"
    }
  };
}

function aggregateByKey(enrichedEntries, extractor) {
  const map = new Map();
  for (const item of enrichedEntries) {
    const keys = extractor(item).filter(Boolean);
    for (const rawKey of keys) {
      const key = String(rawKey).trim();
      if (!key) continue;
      if (!map.has(key)) {
        map.set(key, { name: key, count: 0, totalViews: 0, totalEr: 0, totalScore: 0, totalStayed: 0, stayedCount: 0 });
      }
      const bucket = map.get(key);
      bucket.count += 1;
      bucket.totalViews += item.metrics.views;
      bucket.totalEr += item.computed.engagementRate;
      bucket.totalScore += item.computed.compositeScore;
      if (item.metrics.stayedToWatchPct > 0) {
        bucket.totalStayed += item.metrics.stayedToWatchPct;
        bucket.stayedCount += 1;
      }
    }
  }
  return Array.from(map.values())
    .map((b) => ({
      name: b.name,
      count: b.count,
      totalViews: b.totalViews,
      avgViews: Math.round(b.totalViews / b.count),
      avgEngagementRate: Number((b.totalEr / b.count).toFixed(2)),
      avgCompositeScore: Number((b.totalScore / b.count).toFixed(1)),
      avgStayedToWatchPct: b.stayedCount > 0 ? Number((b.totalStayed / b.stayedCount).toFixed(1)) : null
    }))
    .sort((a, b) => b.avgCompositeScore - a.avgCompositeScore || b.avgEngagementRate - a.avgEngagementRate);
}

function buildEngagementInsights(entries) {
  const enriched = entries.map(enrichEngagementEntry);
  const topFormats = aggregateByKey(enriched, (e) => [e.format || "General"]);
  const topArtists = aggregateByKey(enriched, (e) => Array.isArray(e.artists) ? e.artists : []);
  const topHooks = aggregateByKey(enriched, (e) => [e.hookStyle || "Standard"]);
  const topPlatforms = aggregateByKey(enriched, (e) => [e.platform || "YouTube Shorts"]);

  const avgEngagementRate = enriched.length
    ? Number((enriched.reduce((s, e) => s + e.computed.engagementRate, 0) / enriched.length).toFixed(2))
    : 0;
  const stayedItems = enriched.filter((e) => e.metrics.stayedToWatchPct > 0);
  const avgStayedToWatchPct = stayedItems.length
    ? Number((stayedItems.reduce((s, e) => s + e.metrics.stayedToWatchPct, 0) / stayedItems.length).toFixed(1))
    : 0;

  const recommendations = [];
  if (topFormats[0]) {
    recommendations.push(`Replicate "${topFormats[0].name}" format (avg score ${topFormats[0].avgCompositeScore}, ${topFormats[0].avgEngagementRate}% ER) for ~70% of Shorts/Posts.`);
  }
  if (topArtists[0]) {
    recommendations.push(`Anchor artist "${topArtists[0].name}" is driving strong early traction—prioritize breaking call-outs & reactions involving them.`);
  }
  if (avgStayedToWatchPct > 0 && avgStayedToWatchPct < 65) {
    recommendations.push(`Average Stayed-to-Watch is ${avgStayedToWatchPct}%. Tighten the first 1.5 seconds (bolder headline text + immediate quote/conflict) to push toward 65%+ for larger Shorts feed waves.`);
  }

  return {
    totalTracked: enriched.length,
    avgEngagementRate,
    avgStayedToWatchPct,
    topFormats,
    topArtists,
    topHooks,
    topPlatforms,
    recommendations
  };
}

app.get("/api/engagement", requireOwnerAdmin, (req, res) => {
  const data = readEngagementData();
  const enriched = data.entries.map(enrichEngagementEntry).sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
  res.json({
    ok: true,
    entries: enriched,
    insights: buildEngagementInsights(data.entries),
    config: data.config
  });
});

app.post("/api/engagement", requireOwnerAdmin, (req, res) => {
  try {
    const body = req.body || {};
    const title = String(body.title || "").trim();
    if (!title) return res.status(400).json({ ok: false, error: "Title is required." });

    const data = readEngagementData();
    const id = String(body.id || "").trim() || `eng-${Date.now()}`;
    const artists = Array.isArray(body.artists)
      ? body.artists.map((a) => String(a).trim()).filter(Boolean)
      : String(body.artists || "").split(",").map((a) => a.trim()).filter(Boolean);

    const entry = {
      id,
      title,
      url: String(body.url || "").trim(),
      platform: String(body.platform || "YouTube Shorts").trim(),
      contentType: String(body.contentType || "Short").trim(),
      format: String(body.format || "Call-Out").trim(),
      artists,
      hookStyle: String(body.hookStyle || "Direct Call-Out").trim(),
      publishedAt: body.publishedAt || new Date().toISOString(),
      metrics: {
        views: Number(body.views ?? body.metrics?.views ?? 0) || 0,
        likes: Number(body.likes ?? body.metrics?.likes ?? 0) || 0,
        comments: Number(body.comments ?? body.metrics?.comments ?? 0) || 0,
        shares: Number(body.shares ?? body.metrics?.shares ?? 0) || 0,
        earlyVelocity1h: Number(body.earlyVelocity1h ?? body.metrics?.earlyVelocity1h ?? 0) || 0,
        stayedToWatchPct: Number(body.stayedToWatchPct ?? body.metrics?.stayedToWatchPct ?? 0) || 0,
        avgViewDurationSec: Number(body.avgViewDurationSec ?? body.metrics?.avgViewDurationSec ?? 0) || 0,
        shortsFeedPct: Number(body.shortsFeedPct ?? body.metrics?.shortsFeedPct ?? 0) || 0
      },
      notes: String(body.notes || "").trim()
    };

    const existingIdx = data.entries.findIndex((e) => e.id === id);
    if (existingIdx >= 0) data.entries[existingIdx] = entry;
    else data.entries.unshift(entry);

    data.config = { ...(data.config || {}), updatedAt: new Date().toISOString() };
    writeEngagementData(data);

    res.json({
      ok: true,
      entry: enrichEngagementEntry(entry),
      insights: buildEngagementInsights(data.entries)
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete("/api/engagement/:id", requireOwnerAdmin, (req, res) => {
  const id = String(req.params.id || "").trim();
  const data = readEngagementData();
  const before = data.entries.length;
  data.entries = data.entries.filter((e) => e.id !== id);
  if (data.entries.length === before) return res.status(404).json({ ok: false, error: "Entry not found." });
  writeEngagementData(data);
  res.json({ ok: true, deletedId: id, insights: buildEngagementInsights(data.entries) });
});

app.get("/api/engagement/radar", requireOwnerAdmin, async (req, res) => {
  try {
    const data = readEngagementData();
    const insights = buildEngagementInsights(data.entries);
    const winnerArtists = insights.topArtists.slice(0, 10).map((a) => a.name.toLowerCase());
    const calloutTriggers = [
      "calls out", "call out", "fires back", "claps back", "responds", "diss",
      "exposes", "slams", "rips", "blasts", "beef", "feud", "warns", "goes off"
    ];

    let stories = [];
    try {
      const feed = await fetchLiveFeeds(false);
      stories = Array.isArray(feed?.items) ? feed.items : [];
    } catch (_) {
      stories = [];
    }

    if (stories.length === 0) {
      try {
        const localArticlesPath = path.join(__dirname, "data", "articles.json");
        if (fs.existsSync(localArticlesPath)) {
          const parsed = JSON.parse(fs.readFileSync(localArticlesPath, "utf8"));
          stories = Array.isArray(parsed) ? parsed : (parsed.articles || []);
        }
      } catch (_) {}
    }

    const scored = stories.slice(0, 60).map((story) => {
      const title = String(story.title || "").trim();
      const summary = String(story.summary || story.dek || "").trim();
      const haystack = `${title} ${summary} ${story.tag || ""}`.toLowerCase();

      const matchedArtists = winnerArtists.filter((a) => a.length >= 3 && haystack.includes(a));
      const matchedTriggers = calloutTriggers.filter((t) => haystack.includes(t));

      let radarScore = 25;
      radarScore += matchedArtists.length * 30;
      radarScore += matchedTriggers.length * 18;
      if (story.isBreaking || /breaking/i.test(title)) radarScore += 12;

      const bucket = radarScore >= 55 ? "PROVEN_WINNER_70" : "EXPLORE_MIX_30";
      const suggestedFormat = matchedTriggers.length > 0 ? "Call-Out" : (story.category || "Breaking Beef");
      const suggestedHook = matchedTriggers.length > 0
        ? `Did you hear what just happened? ${title}`
        : `Breaking on Beef Wire: ${title}`;

      return {
        id: story.id || title.slice(0, 32),
        title,
        source: story.source || "BEEF WIRE",
        link: story.link || "",
        publishedAt: story.publishedAt || story.isoDate || "",
        radarScore: Math.min(100, radarScore),
        bucket,
        matchedArtists,
        matchedTriggers,
        suggestedFormat,
        suggestedHook
      };
    }).sort((a, b) => b.radarScore - a.radarScore);

    res.json({
      ok: true,
      totalScanned: scored.length,
      provenWinners: scored.filter((s) => s.bucket === "PROVEN_WINNER_70").slice(0, 12),
      exploreMix: scored.filter((s) => s.bucket === "EXPLORE_MIX_30").slice(0, 8),
      insights
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`BEEF WIRE server running on http://localhost:${PORT}`);
  hydrateStoreFromSupabase();
  hydrateStoreFromFirestore();
});
