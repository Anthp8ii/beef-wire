const express = require("express");
const Parser = require("rss-parser");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const STORE_PATH = path.join(__dirname, "data", "store.json");

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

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
          const snippet = (item.contentSnippet || item.content || "").replace(/<[^>]+>/g, "").slice(0, 220);
          const classification = classifyArticle(item.title, snippet);
          return {
            id: item.guid || item.link || `${src.name}-${item.title}`,
            source: src.name,
            title: item.title || "Untitled",
            link: item.link || "#",
            image: extractRssImage(item),
            pubDate: item.isoDate || item.pubDate || new Date().toISOString(),
            snippet,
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

  // Sort: beef/hater alerts first, then newest date
  allItems.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime();
  });

  feedCache = {
    updatedAt: now,
    items: allItems.slice(0, 40),
    sourcesStatus
  };

  return feedCache;
}

// ==================== STORE HELPERS ====================
function readStore() {
  return JSON.parse(fs.readFileSync(STORE_PATH, "utf-8"));
}

function writeStore(data) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), "utf-8");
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

app.get("/api/store", (req, res) => {
  res.json(readStore());
});

app.post("/api/beefs", (req, res) => {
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
    artistA,
    artistB,
    region: "Community Tip",
    status: status || "ACTIVE",
    startDate: startDate || "Dec 2026",
    endDate: endDate || (status === "SQUASHED" ? "Dec 2026" : "Ongoing"),
    startYear: startYearMatch ? parseInt(startYearMatch[0]) : 2026,
    endYear: endYearMatch ? parseInt(endYearMatch[0]) : 2026,
    headline,
    summary: backstory || headline,
    backstory: backstory || headline,
    tracks: [],
    timeline: [
      { date: startDate || "Dec 2026", tag: "ORIGIN", title: headline, detail: backstory || headline }
    ]
  };
  store.beefs.unshift(newBeef);
  writeStore(store);
  res.status(201).json(newBeef);
});

app.post("/api/rumors", (req, res) => {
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
    signal: signal || "Tip Submitted",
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

app.post("/api/beefs/:id/vote", (req, res) => {
  const store = readStore();
  const beef = store.beefs.find(b => b.id === req.params.id);
  if (!beef) return res.status(404).json({ error: "Beef not found" });
  const { side } = req.body;
  if (side === "A") beef.votesA = (beef.votesA || 0) + 1;
  else if (side === "B") beef.votesB = (beef.votesB || 0) + 1;
  else return res.status(400).json({ error: "side must be 'A' or 'B'" });
  writeStore(store);
  res.json(beef);
});

app.listen(PORT, () => {
  console.log(`BEEF WIRE server running on http://localhost:${PORT}`);
});
