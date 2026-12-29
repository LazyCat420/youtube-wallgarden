// Category taxonomy for the Discover feed: the browsable categories, their
// subcategories and the concrete YouTube search phrases each sub stands for.
// Classic script, no build step. Pure data plus pure lookups; no DOM access and
// no top-level side effects, so node:vm can boot it bare (test/taxonomy.test.mjs).
//
// Representation (version 1):
//   WG_TAXONOMY.categories -> [{ id, label, icon, blurb, queries, subs }]
//   category.queries is a live getter over WGTaxonomy.categoryQueries(id):
//     the deduped, declaration-ordered union of every sub's queries.
//   category.subs -> [{ id, label, queries: [string, ...] }]
// Each sub query is a concrete YouTube search phrase (>= 2 words; enforced by
// WGTaxonomy.validate()). DiscoverFeed turns a query slate into /scraper/collect
// requests and passes query text as video.discoveryTopic.
//
// Inventory at version 1 (11 categories, 55 subcategories, 123 queries; every
// category has exactly 5 subs and every sub has 2-3 queries):
//   music-videos  Music        (5 subs, 14 queries)
//   sports        Sports       (5 subs, 10 queries)
//   video-games   Video Games  (5 subs, 10 queries)
//   science       Science      (5 subs, 13 queries)
//   stock-market  Stock Market (5 subs, 12 queries)
//   cannabis      Cannabis     (5 subs, 11 queries)
//   film-and-tv   Film & TV    (5 subs, 10 queries)
//   history       History      (5 subs, 10 queries)
//   technology    Technology   (5 subs, 13 queries)
//   food          Food         (5 subs, 10 queries)
//   education     Education    (5 subs, 10 queries)
// Sub ids are unique per category (e.g. "news" and "science" appear under
// different categories); category ids are globally unique. To add a category
// or topic, extend the array below and keep validate() green.

var WG_TAXONOMY = {
  version: 2,
  categories: [
    {
      id: "music-videos",
      label: "Music",
      icon: "🎵",
      blurb: "Live takes, studio lore, record shelves and covers.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "live-sessions", label: "Live Sessions", queries: ["tiny desk concert session", "acoustic live session room", "kexp live performance"] },
        { id: "music-documentaries", label: "Music Documentaries", queries: ["album making of documentary", "band breakup documentary", "studio recording documentary"] },
        { id: "vinyl-collecting", label: "Vinyl Collecting", queries: ["vinyl record haul thrift store", "turntable setup beginners guide", "record collection storage ideas"] },
        { id: "covers-and-remixes", label: "Covers & Remixes", queries: ["fingerstyle guitar cover", "lofi remix jazz standard", "acoustic cover classic rock"] },
        { id: "live-concerts", label: "Live Concerts", queries: ["arena concert full show", "festival live set 4k"] },
      ],
    },
    {
      id: "sports",
      label: "Sports",
      icon: "🏆",
      blurb: "Tactics, training blocks, dynasties and fight breakdowns.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "football-tactics", label: "Football Tactics", queries: ["football tactical analysis breakdown", "high pressing formation explained"] },
        { id: "combat-sports", label: "Combat Sports", queries: ["boxing footwork drills", "ufc fight breakdown analysis"] },
        { id: "endurance-training", label: "Endurance Training", queries: ["marathon training plan week", "cycling ftp intervals workout"] },
        { id: "sports-documentaries", label: "Sports Documentaries", queries: ["olympic athlete comeback story", "sports dynasty documentary"] },
        { id: "basketball-skills", label: "Basketball Skills", queries: ["basketball shooting form breakdown", "point guard dribbling drills"] },
        { id: "skateboarding", label: "Skateboarding", queries: ["skateboarding video part thrasher", "vert skateboarding trick breakdown"] },
      ],
    },
    {
      id: "video-games",
      label: "Video Games",
      icon: "🎮",
      blurb: "Speedruns, retrospectives, game jams and retro hardware.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "speedruns", label: "Speedruns", queries: ["speedrun world record attempt", "glitchless speedrun tutorial"] },
        { id: "game-reviews", label: "Reviews & Retrospectives", queries: ["indie game hidden gem review", "retro game retrospective review"] },
        { id: "game-dev", label: "Game Development", queries: ["godot game development devlog", "unity shader tutorial beginner"] },
        { id: "retro-games", label: "Retro Games", queries: ["retro console hardware architecture", "classic game development postmortem"] },
        { id: "esports", label: "Esports", queries: ["fighting game tournament grand finals", "counter strike pro match analysis"] },
      ],
    },
    {
      id: "science",
      label: "Science",
      icon: "🔬",
      blurb: "Deep sky, deep time, and the experiments that got us here.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "astronomy", label: "Astronomy", queries: ["nebula long exposure astrophotography", "black hole explained documentary", "amateur telescope setup guide"] },
        { id: "physics", label: "Physics", queries: ["quantum mechanics lecture beginners", "orbital mechanics explained simply", "fluid dynamics wind tunnel"] },
        { id: "biology", label: "Biology", queries: ["cell biology crash course", "evolution fossil evidence explained", "microscope pond water organisms"] },
        { id: "chemistry", label: "Chemistry", queries: ["organic chemistry reaction mechanism", "periodic table trends explained"] },
        { id: "earth-science", label: "Earth Science", queries: ["plate tectonics animation explained", "glacier retreat timelapse"] },
      ],
    },
    {
      id: "stock-market",
      label: "Stock Market",
      icon: "📈",
      blurb: "Market recaps, balance-sheet deep dives, earnings season.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "news", label: "Market News", queries: ["S&P 500 weekly recap", "market open live analysis", "fed rate decision reaction"] },
        { id: "deep-dives", label: "Deep Dives", queries: ["balance sheet analysis walkthrough", "moat analysis company valuation", "index fund versus active investing"] },
        { id: "earnings", label: "Earnings", queries: ["earnings call breakdown quarter", "guidance cut stock reaction"] },
        { id: "macro", label: "Macro", queries: ["yield curve inversion explained", "inflation data release analysis"] },
        { id: "options", label: "Options", queries: ["options greeks explained beginners", "covered call strategy example"] },
      ],
    },
    {
      id: "cannabis",
      label: "Cannabis",
      icon: "🌿",
      blurb: "Grow rooms, strain hunts, policy news and lab research.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "growing", label: "Growing", queries: ["cannabis grow tent setup", "topping plants training guide", "soil versus hydroponics comparison"] },
        { id: "culture", label: "Culture", queries: ["cannabis legalization history documentary", "cannabis cafe culture tour"] },
        { id: "news", label: "Policy News", queries: ["cannabis policy reform update", "cannabis industry regulation news"] },
        { id: "science", label: "Science", queries: ["cannabinoid research study review", "cannabis terpene profile explained"] },
        { id: "strains", label: "Strains", queries: ["landrace sativa strain review", "autoflower strain comparison grow"] },
      ],
    },
    {
      id: "film-and-tv",
      label: "Film & TV",
      icon: "🎬",
      blurb: "Video essays, writers rooms, effects reels and cult cuts.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "film-analysis", label: "Film Analysis", queries: ["cinematography lighting breakdown scene", "screenplay structure video essay"] },
        { id: "documentaries", label: "Documentaries", queries: ["true crime documentary series", "nature documentary 4k full"] },
        { id: "behind-the-scenes", label: "Behind the Scenes", queries: ["film set behind the scenes", "visual effects breakdown reel"] },
        { id: "tv-writing", label: "TV Writing", queries: ["writers room tv pilot", "tv series character arc analysis"] },
        { id: "cult-cinema", label: "Cult Cinema", queries: ["cult classic horror retrospective", "b movie marathon review"] },
      ],
    },
    {
      id: "history",
      label: "History",
      icon: "🏺",
      blurb: "Empires, wars, discoveries, and the odd abandoned town.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "ancient-history", label: "Ancient History", queries: ["roman empire decline lecture", "bronze age collapse explained"] },
        { id: "modern-history", label: "Modern History", queries: ["cold war proxy conflicts explained", "space race archival footage"] },
        { id: "military-history", label: "Military History", queries: ["ww2 tank tactics analysis", "napoleonic battle animated map"] },
        { id: "history-of-science", label: "History of Science", queries: ["history of electricity experiments", "alchemy to chemistry history"] },
        { id: "local-history", label: "Local History", queries: ["abandoned town history documentary", "city archives old photographs"] },
      ],
    },
    {
      id: "technology",
      label: "Technology",
      icon: "💻",
      blurb: "Code, silicon, home labs and machines that outlived their era.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "coding", label: "Coding", queries: ["rust ownership explained beginners", "build rest api tutorial", "typescript generics deep dive"] },
        { id: "hardware", label: "Hardware", queries: ["pc build cable management guide", "raspberry pi home server setup", "mechanical keyboard switch comparison"] },
        { id: "retro-computing", label: "Retro Computing", queries: ["commodore 64 restoration project", "ms-dos gaming setup", "apple ii software demo"] },
        { id: "security", label: "Security", queries: ["capture the flag walkthrough beginner", "phishing simulation analysis"] },
        { id: "machine-learning", label: "Machine Learning", queries: ["llm inference architecture benchmark", "transformer neural network lecture", "local llm quantization benchmark"] },
        { id: "graphics-rendering", label: "Graphics & Shaders", queries: ["real-time rendering pipeline walkthrough", "shader programming tutorial", "3d pixel art rendering"] },
      ],
    },
    {
      id: "food",
      label: "Food",
      icon: "🍳",
      blurb: "Technique first: searing, lamination, fermentation, coffee.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "cooking-techniques", label: "Cooking Techniques", queries: ["knife skills tutorial basics", "sous vide steak experiment"] },
        { id: "baking", label: "Baking", queries: ["sourdough starter troubleshooting", "croissant lamination technique"] },
        { id: "world-cuisine", label: "World Cuisine", queries: ["sichuan chili oil recipe", "neapolitan pizza dough making"] },
        { id: "food-science", label: "Food Science", queries: ["maillard reaction steak crust", "fermentation food safety explained"] },
        { id: "coffee", label: "Coffee", queries: ["pour over coffee technique", "espresso dialing in guide"] },
      ],
    },
    {
      id: "education",
      label: "Education",
      icon: "📚",
      blurb: "Study systems, worked problems, languages and ideas.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "study-methods", label: "Study Methods", queries: ["spaced repetition study routine", "feynman technique explained"] },
        { id: "mathematics", label: "Mathematics", queries: ["linear algebra intuition course", "calculus limit problems worked"] },
        { id: "languages", label: "Languages", queries: ["comprehensible input spanish beginner", "japanese kanji study method"] },
        { id: "economics", label: "Economics", queries: ["microeconomics supply demand lecture", "game theory examples everyday"] },
        { id: "philosophy", label: "Philosophy", queries: ["stoicism practical exercises", "ethics trolley problem variations"] },
      ],
    },
    {
      id: "craft-and-making",
      label: "Craft & Making",
      icon: "🛠️",
      blurb: "Living soil, ceramics, woodworking, machining and hands-on fabrication.",
      get queries() { return WGTaxonomy.categoryQueries(this.id); },
      subs: [
        { id: "living-soil", label: "Gardening & Living Soil", queries: ["living soil organic amendments gardening", "no till garden bed compost"] },
        { id: "ceramics-pottery", label: "Ceramics & Pottery", queries: ["ceramic slipcasting process studio", "raku kiln reduction firing"] },
        { id: "woodworking", label: "Woodworking", queries: ["japanese joinery hand tools workshop", "furniture making start to finish"] },
        { id: "machining-fabrication", label: "Machining & Fabrication", queries: ["manual lathe machining teardown", "diy motion control camera robot"] },
        { id: "electronics-making", label: "Electronics & Robotics", queries: ["pcb design soldering walkthrough", "embedded hardware build log"] },
      ],
    },
  ],
};

// Pure lookup/validation API over WG_TAXONOMY. Every method tolerates unknown
// ids by returning an empty value rather than throwing. Reads WG_TAXONOMY.data
// only; callers must not mutate returned category/sub objects (queriesFor
// returns a copy, categoryQueries/defaultSlate return fresh arrays).
var WGTaxonomy = {
  data: WG_TAXONOMY,

  categories: function () { return WG_TAXONOMY.categories; },

  categoryById: function (id) {
    var cats = WG_TAXONOMY.categories;
    for (var i = 0; i < cats.length; i++) {
      if (cats[i] && cats[i].id === id) return cats[i];
    }
    return null;
  },

  subById: function (categoryId, subId) {
    var cat = WGTaxonomy.categoryById(categoryId);
    if (!cat || !cat.subs) return null;
    for (var i = 0; i < cat.subs.length; i++) {
      if (cat.subs[i] && cat.subs[i].id === subId) return cat.subs[i];
    }
    return null;
  },

  queriesFor: function (categoryId, subId) {
    var sub = WGTaxonomy.subById(categoryId, subId);
    return sub && Array.isArray(sub.queries) ? sub.queries.slice() : [];
  },

  // Union of every sub's queries, deduped, in declared order.
  categoryQueries: function (categoryId) {
    var cat = WGTaxonomy.categoryById(categoryId);
    var out = [];
    if (!cat || !cat.subs) return out;
    for (var i = 0; i < cat.subs.length; i++) {
      var qs = (cat.subs[i] && cat.subs[i].queries) || [];
      for (var j = 0; j < qs.length; j++) {
        if (out.indexOf(qs[j]) === -1) out.push(qs[j]);
      }
    }
    return out;
  },

  // One query per sub in declared order, capped at `limit`. Deterministic:
  // same id + limit always yields the same slate.
  defaultSlate: function (categoryId, limit) {
    var cat = WGTaxonomy.categoryById(categoryId);
    if (!cat || !cat.subs) return [];
    var cap = typeof limit === "number" && limit >= 0 ? Math.floor(limit) : cat.subs.length;
    var n = Math.min(cat.subs.length, cap);
    var out = [];
    for (var i = 0; i < n; i++) {
      var qs = (cat.subs[i] && cat.subs[i].queries) || [];
      if (qs.length && out.indexOf(qs[0]) === -1) out.push(qs[0]);
    }
    return out;
  },

  // Structural audit: unique ids, non-empty labels/queries, wordy queries.
  validate: function () {
    var errors = [];
    var cats = WG_TAXONOMY.categories;
    var catSeen = Object.create(null);
    var wordCount = function (q) { return typeof q === "string" ? q.split(/\s+/).filter(Boolean).length : 0; };

    if (!Array.isArray(cats) || cats.length === 0) {
      return { ok: false, errors: ["taxonomy has no categories"] };
    }
    for (var c = 0; c < cats.length; c++) {
      var cat = cats[c];
      if (!cat || typeof cat !== "object") { errors.push("category entry at index " + c + " is not an object"); continue; }
      if (!cat.id || typeof cat.id !== "string") { errors.push("category at index " + c + " has no id"); }
      else if (catSeen[cat.id]) { errors.push("duplicate category id: " + cat.id); }
      else { catSeen[cat.id] = true; }
      if (!cat.label || typeof cat.label !== "string") errors.push("category " + (cat.id || c) + " has empty label");
      if (!Array.isArray(cat.subs) || cat.subs.length === 0) {
        errors.push("category " + (cat.id || c) + " has no subs");
        continue;
      }
      var subSeen = Object.create(null);
      for (var s = 0; s < cat.subs.length; s++) {
        var sub = cat.subs[s];
        if (!sub || typeof sub !== "object") { errors.push("category " + cat.id + " has a non-object sub"); continue; }
        if (!sub.id || typeof sub.id !== "string") { errors.push("category " + cat.id + " has a sub without id"); }
        else if (subSeen[sub.id]) { errors.push("duplicate sub id " + sub.id + " in " + cat.id); }
        else { subSeen[sub.id] = true; }
        if (!sub.label || typeof sub.label !== "string") errors.push("sub " + cat.id + "/" + (sub.id || s) + " has empty label");
        if (!Array.isArray(sub.queries) || sub.queries.length === 0) {
          errors.push("sub " + cat.id + "/" + (sub.id || s) + " has no queries");
          continue;
        }
        for (var q = 0; q < sub.queries.length; q++) {
          var query = sub.queries[q];
          if (typeof query !== "string" || !query.trim()) {
            errors.push("sub " + cat.id + "/" + sub.id + " has an empty query");
          } else if (wordCount(query) < 2) {
            errors.push("sub " + cat.id + "/" + sub.id + " query is too generic: " + query);
          }
        }
      }
    }
    return { ok: errors.length === 0, errors: errors };
  },
};

if (typeof window !== "undefined") {
  window.WG_TAXONOMY = WG_TAXONOMY;
  window.WGTaxonomy = WGTaxonomy;
}
