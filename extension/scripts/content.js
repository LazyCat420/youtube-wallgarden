// ============================================================
//  WALLGARDEN: Content Script — CSS + Heuristic + Smart Blocklist
// ============================================================
console.log("🌿 Wallgarden Extension content script loaded!");

// Default settings (all ON by default, except blockClipThanks which is opt-in)
let settings = {
    // Homepage
    blockShorts: true,
    blockBreakingNews: true,
    blockTrending: true,
    blockCommunityPosts: true,
    blockPeopleAlsoWatched: true,
    blockAds: true,
    blockMoviesShows: true,
    // Watch Page
    blockMerch: true,
    blockDonations: true,
    blockShortsRemix: true,
    blockChatReplay: true,
    blockInfoCards: true,
    blockClipThanks: false,
    // Global
    blockPremiumUpsell: true,
    blockNotifPopup: true,
    blockMusicUpsell: true,
    // Heuristics
    blockAllCaps: true,
    blockPunctuation: true,
    // Smart Blocklist
    enableSmartBlock: true,
    // Collapsible panels — these HIDE rather than BLOCK: the panel folds down to
    // a title bar you can click to bring it back. Default off, so nothing moves
    // until you ask it to.
    collapseChat: false,
    collapseRelated: false,
    collapseComments: false,
    // Comment filter — hides no-substance comments in place. Off by default;
    // audit mode defaults ON so the first thing you see when you enable it is
    // what it is actually catching, not a silently shorter comment section.
    filterComments: false,
    commentAuditMode: true
};

// Persistent blocklist data
let blocklist = {
    channels: [],       // Array of channel names (lowercase)
    keywords: {},       // { keyword: hitCount } — weighted by rejection frequency
    rejectionLog: []    // Array of { channel, title, timestamp }
};

/** Fresh blocklist shape shared by load/migration paths. */
function emptyBlocklist() {
    return { channels: [], keywords: {}, rejectionLog: [] };
}

/** Coerce stored blocklist data into the shape the content script mutates. */
function normalizeBlocklist(raw) {
    const bl = (raw && typeof raw === 'object') ? { ...raw } : emptyBlocklist();
    bl.channels = Array.isArray(bl.channels) ? bl.channels : [];
    bl.keywords = (bl.keywords && typeof bl.keywords === 'object' && !Array.isArray(bl.keywords))
        ? bl.keywords
        : {};
    bl.rejectionLog = Array.isArray(bl.rejectionLog) ? bl.rejectionLog : [];
    return bl;
}

// Track evaluated video cards by their last seen videoId (WeakMap so detached
// Polymer nodes are GC'd and recycled cards re-evaluate when their videoId changes).
let evaluatedVideos = new WeakMap();
let evaluatedShelves = new WeakSet();

// ── Dashboard integration config ──
// The Wallgarden dashboard the "Save"/"Open" buttons target. Matches the hosts
// the bridge content script is registered on (see manifest.json).
const WG_DASHBOARD_URL = "http://10.0.0.16:8007";

// Selectors repeated across card scraping / injection paths. Keep these in
// sync with YouTube's card DOM (rich feed, search, compact/sidebar, lockup).
const WG_VIDEO_CARD_SELECTORS =
    'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model';
const WG_SHELF_SELECTORS =
    'ytd-shelf-renderer, ytd-rich-shelf-renderer, ytd-rich-section-renderer';
const WG_CARD_TITLE_SELECTOR =
    '#video-title, yt-formatted-string#video-title, h3 a, a[title]';
const WG_CARD_CHANNEL_SELECTOR =
    '#channel-name .yt-simple-endpoint, #channel-name a, ' +
    'ytd-channel-name .yt-simple-endpoint, ytd-channel-name a, ' +
    '.ytd-channel-name a, .yt-content-metadata-view-model__metadata-text, a[href^="/@"]';
const WG_CARD_MENU_SELECTOR = 'ytd-menu-renderer, #menu, button[aria-label="More actions"]';

// one-value: allow — MV3 classic content script cannot import from background.js
const APP_STATE_KEY = 'wg_app_state';
const PROBED_LIKES_KEY = 'wg_probed_likes';
const PROBED_LIKES_CAP = 2000;
let probedLikes = new Set();

const CSS_SETTING_KEYS = new Set([
    'blockShorts', 'blockBreakingNews', 'blockTrending', 'blockCommunityPosts',
    'blockPeopleAlsoWatched', 'blockAds', 'blockMoviesShows', 'blockMerch',
    'blockDonations', 'blockShortsRemix', 'blockChatReplay', 'blockInfoCards',
    'blockClipThanks', 'blockPremiumUpsell', 'blockNotifPopup', 'blockMusicUpsell'
]);
const COLLAPSE_SETTING_KEYS = new Set(['collapseChat', 'collapseRelated', 'collapseComments']);
const COMMENT_SETTING_KEYS = new Set(['filterComments', 'commentAuditMode', 'commentAllowlist']);
const CARD_EVAL_KEYS = new Set(['blocklist', 'enableSmartBlock', 'blockAllCaps', 'blockPunctuation']);
const SHELF_SETTING_KEYS = new Set([
    'blockShorts', 'blockPeopleAlsoWatched', 'blockShortsRemix',
    'blockBreakingNews', 'blockTrending', 'blockMoviesShows'
]);

/** Query selectors in strict priority order instead of document-order comma lists. */
function queryFirstMatching(root, selectors) {
    if (!root || typeof root.querySelector !== 'function') return null;
    for (let i = 0; i < selectors.length; i++) {
        const el = root.querySelector(selectors[i]);
        if (el) return el;
    }
    return null;
}

/** Persist a probed like ID in dedicated storage so appState refreshes never drop it. */
function rememberProbedLike(videoId) {
    if (!videoId || probedLikes.has(videoId)) return false;
    probedLikes.add(videoId);
    while (probedLikes.size > PROBED_LIKES_CAP) {
        probedLikes.delete(probedLikes.values().next().value);
    }
    chrome.storage.local.set({ [PROBED_LIKES_KEY]: [...probedLikes] });
    return true;
}

/** Resolve the channel link target (id for /channel/, @handle otherwise). */
function channelIdFromHref(href) {
    if (!href) return '';
    if (href.startsWith('/channel/')) return href.replace('/channel/', '');
    if (href.startsWith('/@')) return href.replace('/', '');
    return '';
}

/** Read the channel display name from a video card element. */
function readCardChannelName(cardEl) {
    if (!cardEl || typeof cardEl.querySelector !== 'function') return '';
    const channelEl = cardEl.querySelector(WG_CARD_CHANNEL_SELECTOR);
    if (!channelEl) return '';
    const text = (channelEl.textContent || '').trim();
    if (text) return text;
    const href = channelEl.getAttribute ? (channelEl.getAttribute('href') || '') : '';
    return href.startsWith('/@') ? '@' + href.slice(2) : '';
}

/** Locate the card's kebab-menu container for injecting inline actions. */
function findCardMenuRenderer(cardEl) {
    return cardEl.querySelector(WG_CARD_MENU_SELECTOR)?.closest('ytd-menu-renderer, #menu')
        || cardEl.querySelector('button[aria-label="More actions"]')?.parentElement
        || null;
}

/** Shared hover reveal for the inline block/save buttons on feed cards. */
function attachCardHoverReveal(btn, cardEl) {
    cardEl.addEventListener('mouseenter', () => {
        btn.style.opacity = '1';
        btn.style.transform = 'scale(1)';
        btn.style.pointerEvents = 'auto';
    });
    cardEl.addEventListener('mouseleave', () => {
        btn.style.opacity = '0';
        btn.style.transform = 'scale(0.7)';
        btn.style.pointerEvents = 'none';
    });
}

// Cache of the dashboard's state, mirrored back to us over the reverse channel
// (page → bridge → background → chrome.storage.local.wg_app_state). Lets the
// watch-page button offer a real playlist picker and lets us badge videos we've
// already saved — without the dashboard tab needing to be open right now.
let appState = {
    playlists: [],        // [{ id, name, count }]
    savedVideoIds: new Set(),
    watchedIds: new Set()
};

function normalizeAppState(raw) {
    if (!raw || typeof raw !== 'object') {
        return { playlists: [], savedVideoIds: new Set(), watchedIds: new Set() };
    }
    const playlists = Array.isArray(raw.playlists)
        ? raw.playlists
            .filter(pl => pl && typeof pl === 'object')
            .map(pl => ({
                id: String(pl.id || ''),
                name: String(pl.name || ''),
                count: Math.max(0, Number(pl.count) || 0)
            }))
        : [];
    return {
        playlists,
        savedVideoIds: new Set(raw.savedVideoIds || []),
        watchedIds: new Set(raw.watchedIds || [])
    };
}

// Load settings + blocklist initially
chrome.storage.local.get(null, (stored) => {
    // One-time migration: reset blockShorts to true if it was saved as false from v6 default change
    if (!stored._v7_shorts_reset) {
        chrome.storage.local.set({ blockShorts: true, _v7_shorts_reset: true });
        stored.blockShorts = true;
    }
    // Only hydrate setting keys we actually know about; storage also holds
    // blocklist, app state, and extension bookkeeping.
    for (const key of Object.keys(settings)) {
        if (stored[key] !== undefined) settings[key] = stored[key];
    }
    if (stored.blocklist) blocklist = normalizeBlocklist(stored.blocklist);
    if (stored.wg_app_state) appState = normalizeAppState(stored.wg_app_state);
    if (Array.isArray(stored[PROBED_LIKES_KEY])) {
        probedLikes = new Set(stored[PROBED_LIKES_KEY].slice(-PROBED_LIKES_CAP));
    }
    if (Array.isArray(stored.commentAllowlist)) commentAllowlist = new Set(stored.commentAllowlist);
    applyBlockingCSS();
    syncCollapseClasses();
    injectCollapseBars();
    applyCommentFilterCSS();
    syncCommentFilterClasses();
    startObserver();
    startMenuInterceptor();
    startCollapseWatcher();
    startCommentFilterWatcher();
    startWatchButtonWatcher();
    filterComments();
});

// Re-apply only the subsystems whose storage keys actually changed
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let cssChanged = false;
    let collapseChanged = false;
    let commentChanged = false;
    let cardEvalChanged = false;
    let shelfChanged = false;
    let appStateChanged = false;

    for (const [key, { newValue }] of Object.entries(changes)) {
        if (key === 'blocklist') {
            blocklist = normalizeBlocklist(newValue);
            cardEvalChanged = true;
        } else if (key === 'commentAllowlist') {
            commentAllowlist = new Set(newValue || []);
            commentChanged = true;
        } else if (key === APP_STATE_KEY) {
            appState = normalizeAppState(newValue);
            appStateChanged = true;
        } else if (key === PROBED_LIKES_KEY) {
            probedLikes = new Set(Array.isArray(newValue) ? newValue.slice(-PROBED_LIKES_CAP) : []);
        } else if (key in settings) {
            settings[key] = newValue;
            if (CSS_SETTING_KEYS.has(key)) cssChanged = true;
            if (COLLAPSE_SETTING_KEYS.has(key)) collapseChanged = true;
            if (COMMENT_SETTING_KEYS.has(key)) commentChanged = true;
            if (CARD_EVAL_KEYS.has(key)) cardEvalChanged = true;
            if (SHELF_SETTING_KEYS.has(key)) shelfChanged = true;
        }
    }

    if (cssChanged) applyBlockingCSS();
    if (collapseChanged) {
        syncCollapseClasses();
        injectCollapseBars();
    }
    if (commentChanged) {
        syncCommentFilterClasses();
        if (settings.filterComments) filterComments();
    }
    if (cardEvalChanged) {
        evaluatedVideos = new WeakMap();
        processVideos(document.querySelectorAll(WG_VIDEO_CARD_SELECTORS));
    }
    if (shelfChanged) {
        evaluatedShelves = new WeakSet();
        processShelves(document.querySelectorAll(WG_SHELF_SELECTORS));
    }
    if (appStateChanged) {
        refreshWatchButtonState();
        refreshFeedSaveBadges();
    }
});

// YouTube is a SPA: the watch page's chat and sidebar are torn down and rebuilt
// on every navigation, taking our collapse bars with them. Re-inject on each
// navigation, and once more after the panels settle in.
document.addEventListener('yt-navigate-finish', () => {
    lastMenuTarget = null;
    pendingSaveContext = null;
    syncCollapseClasses();
    injectCollapseBars();
    setTimeout(injectCollapseBars, 800);
    // New video, new comment section: clear the per-page tallies before the
    // next batch of threads mounts, or the bar reports the previous video's.
    resetCommentFilterState();
    syncCommentFilterClasses();
    setTimeout(filterComments, 900);
    // The watch metadata (owner + subscribe row) is rebuilt per navigation and
    // mounts on its own schedule — retry a few times until it settles.
    ensureWatchPageButton();
    setTimeout(ensureWatchPageButton, 300);
    setTimeout(ensureWatchPageButton, 900);
    setTimeout(ensureWatchPageButton, 1800);
    // A like already present on the newly opened watch page has no click event
    // to observe, so read the button state once the metadata has settled.
    setTimeout(probeInitialWatchPageLikeState, 1500);
    // Landing on the Liked Videos playlist: scrape what is rendered so the
    // music player receives the user's likes without a popup click.
    if (isLikedPlaylistPage()) {
        scheduleLikedPlaylistScrape();
    }
    if (typeof _refreshVideoWatchTracker === 'function') {
        _refreshVideoWatchTracker();
        setTimeout(_refreshVideoWatchTracker, 500);
    }
});

// ============================================================
//  SMART BLOCKLIST: "Not Interested" / "Don't Recommend" Interceptor
// ============================================================

// Set true during local debugging to emit verbose DOM/sync trace logs.
const WG_DEBUG = false;
function wgLog(...args) {
    if (WG_DEBUG) console.log(...args);
}

/** Skip mutations inside YouTube's active video player or live chat iframe. */
function isIgnoredPlayerMutation(node) {
    const el = node && node.nodeType === Node.ELEMENT_NODE ? node : (node && node.parentElement);
    if (!el || typeof el.closest !== 'function') return false;
    return !!el.closest('.html5-video-player, ytd-player, yt-live-chat-app');
}

// Track the video card that triggered the 3-dot menu so we can extract its data
let lastMenuTarget = null;

function getActiveMenuTarget() {
    if (!lastMenuTarget || !lastMenuTarget.isConnected) return null;
    if (lastMenuTarget.closest && lastMenuTarget.closest('[hidden]')) return null;
    return lastMenuTarget;
}

function isVisiblePopup(el) {
    if (!el || el.isConnected === false) return false;
    if (el.style && el.style.display === 'none') return false;
    if (el.closest && el.closest('[aria-hidden="true"], [hidden]')) return false;
    if (typeof el.offsetParent !== 'undefined' && el.offsetParent === null) {
        const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
        if (!style || style.position !== 'fixed') return false;
    }
    return true;
}

function handlePlaylistOptionClick(opt) {
    setTimeout(() => {
        const checkbox = opt.querySelector('tp-yt-paper-checkbox, #checkbox');
        const checked = checkbox && (checkbox.hasAttribute('checked') || checkbox.getAttribute('aria-checked') === 'true');
        const label = (opt.querySelector('#label')?.textContent || '').trim();
        const ctx = pendingSaveContext || getActionContext();
        if (!ctx) return;
        if (label.toLowerCase() === 'watch later') {
            sendSyncEvent(checked ? 'WATCHLIST_ADD' : 'WATCHLIST_REMOVE', ctx);
        } else if (checked) {
            sendSyncEvent('PLAYLIST_SAVE', { ...ctx, playlistName: label });
        }
    }, 150);
}

function handleDelegatedPopupClick(target) {
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('.wg-block-menu-item')) return;

    const saveOption = target.closest('ytd-playlist-add-to-option-renderer');
    if (saveOption) {
        handlePlaylistOptionClick(saveOption);
        return;
    }

    const menuItem = target.closest('ytd-menu-service-item-renderer, yt-list-item-view-model');
    if (!menuItem) return;
    const text = (menuItem.textContent || '').trim().toLowerCase();
    if (!text) return;

    if (text.includes('not interested') || text.includes("don't recommend")) {
        handleRejection(text, getActiveMenuTarget());
    } else if (text.includes('watch later')) {
        const ctx = getActionContext();
        if (ctx) sendSyncEvent('WATCHLIST_ADD', ctx);
    } else if (text.includes('save to playlist') || text.includes('save to queue')) {
        pendingSaveContext = getActionContext();
    }
}

function startMenuInterceptor() {
    document.addEventListener('click', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;

        // Track which video/shorts card opened the 3-dot menu + inject block item
        const menuButton = target.closest(
            'yt-icon-button#button[aria-label="More actions"], ' +
            'button[aria-label="More actions"], ' +
            'button[aria-label="Action menu"]'
        );
        if (menuButton) {
            const videoCard = menuButton.closest(
                'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ' +
                'ytd-reel-item-renderer, yt-lockup-view-model'
            );
            lastMenuTarget = videoCard || null;
            if (videoCard) {
                wgLog('[Wallgarden] Menu opened on card');
                setTimeout(() => tryInjectBlockItem(), 300);
                setTimeout(() => tryInjectBlockItem(), 600);
            }
            return;
        }

        handleDelegatedPopupClick(target);
    }, true);
}

/**
 * Find the currently visible popup listbox and inject our block item.
 * Regular videos use: tp-yt-paper-listbox#items
 * Shorts/Sidebar use: yt-sheet-view-model > yt-list-view-model (or yt-list-view-model directly)
 */
function tryInjectBlockItem() {
    const activeTarget = getActiveMenuTarget();
    if (!activeTarget || (activeTarget.closest && activeTarget.closest('ytd-watch-metadata'))) {
        lastMenuTarget = null;
        return;
    }
    if (!settings.enableSmartBlock) return;

    // --- Path 1: Regular video popup (tp-yt-paper-listbox inside visible dropdown) ---
    const listbox = document.querySelector(
        'ytd-popup-container tp-yt-iron-dropdown:not([aria-hidden="true"]) tp-yt-paper-listbox#items'
    );

    if (isVisiblePopup(listbox)) {
        // Remove stale block items (YouTube reuses the popup for different videos)
        listbox.querySelectorAll('.wg-block-menu-item').forEach(old => old.remove());
        injectBlockMenuItem(listbox);
        return;
    }

    // --- Path 2: Sheet popup used by Shorts + Sidebar recommended (yt-list-view-model) ---
    const sheetPopup = document.querySelector(
        'tp-yt-iron-dropdown:not([aria-hidden="true"]) yt-sheet-view-model yt-list-view-model,' +
        'tp-yt-iron-dropdown:not([aria-hidden="true"]) yt-list-view-model'
    );

    if (isVisiblePopup(sheetPopup)) {
        // Remove stale block items
        sheetPopup.querySelectorAll('.wg-block-menu-item').forEach(old => old.remove());
        injectSheetBlockItem(sheetPopup);
        return;
    }

    console.log('[Wallgarden] No visible popup found');
}

/**
 * Inject a "🌿 Block Channel" item into YouTube's 3-dot popup menu
 */
function injectBlockMenuItem(listbox) {
    const activeTarget = getActiveMenuTarget();
    if (!settings.enableSmartBlock || !activeTarget) return;

    // Extract channel name: try regular selectors first
    let channelName = readCardChannelName(activeTarget);

    // Fallback for Shorts: try to get channel from "Don't recommend channel" menu item
    if (!channelName) {
        const menuItems = listbox.querySelectorAll('ytd-menu-service-item-renderer, tp-yt-paper-item');
        menuItems.forEach(item => {
            const text = item.textContent.trim();
            if (text.toLowerCase().includes("don't recommend channel")) {
                const shortsLink = activeTarget.querySelector('a[href*="/shorts/"], a[href*="/@"]');
                if (shortsLink) {
                    const href = shortsLink.getAttribute('href') || '';
                    const handleMatch = href.match(/\/@([^/]+)/);
                    if (handleMatch) channelName = '@' + handleMatch[1];
                }
            }
        });
    }

    // Fallback: extract title from Shorts card for title-based blocking
    let shortsTitle = '';
    if (!channelName) {
        const titleEl = activeTarget.querySelector(
            '#video-title, h3, .shortsLockupViewModelHostOutsideMetadataTitle, ' +
            'a.shortsLockupViewModelHostOutsideMetadataEndpoint'
        );
        if (titleEl) shortsTitle = titleEl.textContent.trim();
    }

    if (!channelName && !shortsTitle) return;

    const blockLabel = channelName ? `Block "${channelName}"` : `Block this Short`;
    const menuItem = document.createElement('tp-yt-paper-item');
    menuItem.className = 'wg-block-menu-item style-scope ytd-menu-popup-renderer';
    menuItem.setAttribute('role', 'option');
    menuItem.setAttribute('tabindex', '0');
    menuItem.style.cssText = `
        display: flex; align-items: center; gap: 12px;
        padding: 10px 16px; cursor: pointer; min-height: 36px;
        color: #ff5252; font-size: 14px;
        border-top: 1px solid rgba(255,255,255,0.1);
    `;
    const iconSpan = document.createElement('span');
    iconSpan.style.fontSize = '16px';
    iconSpan.textContent = '🌿';
    const labelSpan = document.createElement('span');
    labelSpan.textContent = blockLabel;
    menuItem.append(iconSpan, labelSpan);

    menuItem_clickHandler(menuItem, channelName, shortsTitle, activeTarget);

    // Find the inner listbox if we landed on the outer wrapper
    const innerList = listbox.querySelector('tp-yt-paper-listbox') || listbox;
    innerList.appendChild(menuItem);
    console.log(`[Wallgarden] Injected "Block ${channelName}" into menu`);
}

/**
 * Inject a block item into sheet-style popups (yt-list-view-model).
 * Used by Shorts menus AND sidebar recommended video menus.
 */
function injectSheetBlockItem(listContainer) {
    const activeTarget = getActiveMenuTarget();
    if (!settings.enableSmartBlock || !activeTarget) return;

    let channelName = readCardChannelName(activeTarget);

    // Fallback: get title for keyword-based blocking (Shorts without channel)
    let shortsTitle = '';
    if (!channelName) {
        const titleEl = activeTarget.querySelector(
            '#video-title, h3 a, .shortsLockupViewModelHostMetadataTitle a, a[title]'
        );
        if (titleEl) shortsTitle = titleEl.getAttribute('title') || titleEl.textContent.trim();
    }

    if (!channelName && !shortsTitle) return;

    const blockLabel = channelName ? `🌿 Block "${channelName}"` : '🌿 Block this Short';

    // Create a menu item styled like YouTube's yt-list-item-view-model
    const blockItem = document.createElement('div');
    blockItem.className = 'wg-block-menu-item';
    blockItem.setAttribute('role', 'menuitem');
    blockItem.setAttribute('tabindex', '0');
    blockItem.style.cssText = `
        display: flex; align-items: center; gap: 16px;
        padding: 12px 16px; cursor: pointer;
        color: #ff5252; font-size: 14px; font-family: "Roboto","Arial",sans-serif;
        border-top: 1px solid rgba(255,255,255,0.1);
    `;
    blockItem.textContent = blockLabel;

    menuItem_clickHandler(blockItem, channelName, shortsTitle, activeTarget);

    // Hover effect
    blockItem.addEventListener('mouseenter', () => {
        blockItem.style.backgroundColor = 'rgba(255, 82, 82, 0.15)';
    });
    blockItem.addEventListener('mouseleave', () => {
        blockItem.style.backgroundColor = '';
    });

    listContainer.appendChild(blockItem);
    console.log(`[Wallgarden] Injected sheet block: "${channelName || shortsTitle}"`);
}

/**
 * Shared click handler for block menu items across all popup types
 */
function menuItem_clickHandler(element, channelName, fallbackTitle, cardRef) {
    element.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();

        if (channelName) {
            blockChannelAndHide(channelName, cardRef);
        } else if (fallbackTitle) {
            const keywords = extractKeywords(fallbackTitle);
            keywords.forEach(kw => {
                blocklist.keywords[kw] = (blocklist.keywords[kw] || 0) + 5;
            });
            saveBlocklist();
            console.log(`[Wallgarden] Blocked by keywords: [${keywords.join(', ')}]`);
        }

        if (cardRef) {
            hideVideo(cardRef, `Blocked: "${channelName || fallbackTitle}"`);
        }

        // Close menu natively
        document.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true
        }));
    });
}

/**
 * Block a channel, save to storage, sync to dashboard/server, and hide matching videos
 */
function blockChannelAndHide(channelName, sourceVideoEl) {
    const channelLower = String(channelName || '').trim().toLowerCase();
    if (!channelLower) return;
    if (!blocklist.channels.includes(channelLower)) {
        blocklist.channels.push(channelLower);
        saveBlocklist();
        console.log(`[Wallgarden] Blocked channel: "${channelName}"`);
    }

    const meta = scrapeCardMetadata(sourceVideoEl) || {};
    sendSyncEvent('BLOCK_CHANNEL', {
        channelName: String(channelName || meta.channelName || '').trim(),
        channelId: meta.channelId || '',
        title: meta.title || '',
        videoId: meta.videoId || ''
    });

    // Hide all visible videos from this channel
    document.querySelectorAll(WG_VIDEO_CARD_SELECTORS).forEach(el => {
        if (el.style.display === 'none') return;
        const chName = readCardChannelName(el);
        if (chName && chName.toLowerCase() === channelLower) {
            hideVideo(el, `Blocked: "${channelName}"`);
        }
    });
}

/**
 * Inject a small 🚫 block icon button next to the ⋮ menu button on each video card
 */
function injectInlineBlockIcon(videoEl, channelName) {
    const existing = videoEl.querySelector('.wg-inline-block');
    if (existing) {
        existing.title = `Block "${channelName}"`;
        return;
    }

    // Find menu area — different on homepage (button[aria-label]) vs search (ytd-menu-renderer)
    const menuRenderer = findCardMenuRenderer(videoEl);
    if (!menuRenderer) return;

    const btn = document.createElement('button');
    btn.className = 'wg-inline-block';
    btn.textContent = '🚫';
    btn.title = `Block "${channelName}"`;
    btn.style.cssText = `
        background: none; border: none; cursor: pointer;
        font-size: 16px; padding: 4px 6px; margin-right: 2px;
        opacity: 0; transform: scale(0.7);
        transition: opacity 0.25s ease, transform 0.25s ease;
        border-radius: 50%; line-height: 1;
        pointer-events: none;
    `;

    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const liveMeta = scrapeCardMetadata(videoEl);
        const liveChannel = (liveMeta && liveMeta.channelName) || readCardChannelName(videoEl) || channelName;
        blockChannelAndHide(liveChannel, videoEl);
    });

    // Smooth pop-in on video card hover
    attachCardHoverReveal(btn, videoEl);

    // Insert before the ⋮ menu button
    menuRenderer.style.display = 'flex';
    menuRenderer.style.alignItems = 'center';
    menuRenderer.insertBefore(btn, menuRenderer.firstChild);
}

/**
 * Called when user clicks "Not Interested" or "Don't recommend channel"
 */
function handleRejection(menuText, videoCard) {
    if (!settings.enableSmartBlock) return;

    const meta = scrapeCardMetadata(videoCard);
    const channel = (meta && meta.channelName) || (videoCard ? readCardChannelName(videoCard) : '');
    const channelId = (meta && meta.channelId) || '';
    const titleEl = videoCard ? videoCard.querySelector(WG_CARD_TITLE_SELECTOR) : null;
    const title = (meta && meta.title) || (titleEl ? (titleEl.textContent || titleEl.getAttribute?.('title') || '').trim() : '');
    const videoId = (meta && meta.videoId) || '';

    console.log(`[Wallgarden] REJECTION: "${menuText}" | Channel: "${channel}" | Title: "${title}"`);

    // --- Block the channel permanently ---
    if (menuText.includes("don't recommend") && channel) {
        const channelLower = channel.toLowerCase();
        if (!blocklist.channels.includes(channelLower)) {
            blocklist.channels.push(channelLower);
            console.log(`[Wallgarden] ✗ Permanently blocked channel: "${channel}"`);
        }
    }

    // --- Extract and weight title keywords ---
    if (title) {
        const keywords = extractKeywords(title);
        keywords.forEach(kw => {
            blocklist.keywords[kw] = (blocklist.keywords[kw] || 0) + 1;
        });
    }

    // --- Log the rejection ---
    blocklist.rejectionLog = Array.isArray(blocklist.rejectionLog) ? blocklist.rejectionLog : [];
    blocklist.rejectionLog.push({
        channel: channel.toLowerCase(),
        title,
        action: menuText,
        timestamp: Date.now()
    });

    // Keep log from growing unbounded (last 500)
    if (blocklist.rejectionLog.length > 500) {
        blocklist.rejectionLog = blocklist.rejectionLog.slice(-500);
    }

    // Persist
    saveBlocklist();

    // --- Dispatch to Wallgarden Dashboard & Server Sync ---
    if (menuText.includes("not interested")) {
        if (videoId) {
            sendSyncEvent('NOT_INTERESTED', { videoId, channelName: channel, channelId, title });
        }
    } else if (menuText.includes("don't recommend")) {
        sendSyncEvent('BLOCK_CHANNEL', { videoId, channelName: channel, channelId, title });
    }

    // Show a brief notification badge on the video card
    if (videoCard) {
        showBlockedBadge(videoCard, channel || title);
    }
}

const TITLE_STOPWORDS = new Set([
    'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
    'of', 'with', 'by', 'is', 'it', 'this', 'that', 'was', 'are', 'be',
    'has', 'had', 'do', 'did', 'will', 'can', 'my', 'your', 'his', 'her',
    'we', 'they', 'you', 'me', 'him', 'us', 'its', 'our', 'who', 'how',
    'what', 'when', 'where', 'why', 'all', 'just', 'not', 'no', 'so',
    'if', 'from', 'up', 'out', 'about', 'into', 'over', 'after', 'new',
    'one', 'two', 'get', 'got', 'like', 'make', 'go', 'going', 'know',
    'see', 'look', 'come', 'think', 'back', 'only', 'also', 'than',
    'most', 'very', 'much', 'more', 'some', 'any', 'every', 'video',
    'watch', 'episode', 'part', 'day', 'time', 'official', 'full'
]);

/**
 * Extract meaningful keywords from a title (skip stopwords and short words)
 */
function extractKeywords(title) {
    return title
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, '') // strip punctuation
        .split(/\s+/)
        .filter(w => w.length > 3 && !TITLE_STOPWORDS.has(w));
}

function saveBlocklist() {
    chrome.storage.local.set({ blocklist });
}

/**
 * Show a small "Blocked by Wallgarden" badge on the card without wiping
 * Polymer's child DOM (which breaks recycled card components).
 */
function showBlockedBadge(element, label) {
    if (!element) return;
    const existing = element.querySelector && element.querySelector(':scope > .wg-blocked-badge');
    if (existing) existing.remove();
    if (element.children) {
        Array.from(element.children).forEach(child => {
            if (child.style) child.style.display = 'none';
            if (child.dataset) child.dataset.wgHiddenChild = '1';
        });
    }
    const badge = document.createElement('div');
    badge.className = 'wg-blocked-badge';
    badge.textContent = `🌿 Blocked: ${label}`;
    badge.style.cssText = `
        background: #1a1a1a; color: #4CAF50; padding: 8px 12px;
        border: 1px solid #333; border-radius: 6px; font-size: 12px;
        font-family: 'Inter', sans-serif; margin: 4px 0;
    `;
    element.appendChild(badge);
}

// ============================================================
//  CSS-Based Blocking
// ============================================================
function applyBlockingCSS() {
    let styleEl = document.getElementById('wallgarden-css');
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'wallgarden-css';
        document.head.appendChild(styleEl);
    }

    const rules = [];

    // --- HOMEPAGE CLEANUP ---

    if (settings.blockShorts) {
        // --- SHORTS BLOCKING: Pure CSS, flat selectors only (no :has()) ---
        // Direct element selectors — O(1) browser matching, zero performance cost
        rules.push(`
            #shorts-inner-container,
            ytd-rich-shelf-renderer[is-shorts],
            ytd-reel-shelf-renderer,
            [is-shorts],
            ytd-reel-item-renderer,
            ytm-shorts-lockup-view-model,
            ytm-shorts-lockup-view-model-v2,
            grid-shelf-view-model,
            a[title="Shorts"],
            ytd-mini-guide-entry-renderer[aria-label="Shorts"],
            [tab-identifier="FEshorts"]
        `);
    }

    if (settings.blockBreakingNews) {
        rules.push(`
            ytd-rich-shelf-renderer[is-default-no-title]:has(#title-text:empty),
            #breaking-news-shelf,
            ytd-rich-shelf-renderer[icon="BREAKING_NEWS"]
        `);
    }

    if (settings.blockTrending) {
        rules.push(`
            a[title="Trending"],
            [tab-identifier="FEtrending"],
            ytd-rich-shelf-renderer:has(a[href="/feed/trending"])
        `);
    }

    if (settings.blockCommunityPosts) {
        rules.push(`
            ytd-post-renderer,
            ytd-backstage-post-thread-renderer,
            ytd-rich-item-renderer:has(ytd-post-renderer)
        `);
    }

    // "People also watched" shelves are hidden by processShelves(): Chrome CSS
    // has no :contains(), so text-matching shelves belong in the JS fallback.

    if (settings.blockAds) {
        rules.push(`
            ytd-banner-promo-renderer,
            ytd-statement-banner-renderer,
            ytd-in-feed-ad-layout-renderer,
            ytd-ad-slot-renderer,
            ytd-promoted-sparkles-web-renderer,
            ytd-display-ad-renderer,
            ytd-promoted-video-renderer,
            #masthead-ad,
            .ytd-mealbar-promo-renderer,
            ytd-rich-item-renderer:has(ytd-ad-slot-renderer)
        `);
    }

    if (settings.blockMoviesShows) {
        rules.push(`
            ytd-rich-shelf-renderer:has(a[href*="/storefront"]),
            ytd-rich-shelf-renderer:has(a[href*="/feed/storefront"]),
            ytd-shelf-renderer:has(a[href*="/storefront"]),
            ytd-rich-shelf-renderer:has(span[title="Movies & TV"])
        `);
    }

    // --- WATCH PAGE CLEANUP ---

    if (settings.blockMerch) {
        rules.push(`
            ytd-merch-shelf-renderer,
            ytd-product-details-renderer
        `);
    }

    if (settings.blockDonations) {
        rules.push(`
            ytd-donation-shelf-renderer,
            #donation-shelf,
            ytd-super-thanks-button-renderer,
            .ytd-donation-suggestion-renderer,
            tp-yt-paper-dialog:has(ytd-donation-shelf-renderer)
        `);
    }

    if (settings.blockShortsRemix) {
        // Text-based "Shorts remixing" shelves are handled by processShelves().
        rules.push(`
            ytd-reel-shelf-renderer
        `);
    }

    if (settings.blockChatReplay) {
        rules.push(`
            ytd-live-chat-frame,
            #chat-container,
            #chat
        `);
    }

    if (settings.blockInfoCards) {
        rules.push(`
            .ytp-ce-element,
            .ytp-cards-teaser,
            .ytp-ce-covering-overlay,
            .ytp-ce-element-shadow,
            .ytp-endscreen-content,
            .annotation
        `);
    }

    if (settings.blockClipThanks) {
        rules.push(`
            ytd-button-renderer:has(button[aria-label="Clip"]),
            ytd-button-renderer:has(button[aria-label="Thanks"])
        `);
    }

    // --- GLOBAL ANNOYANCES ---

    if (settings.blockPremiumUpsell) {
        rules.push(`
            ytd-mealbar-promo-renderer,
            tp-yt-paper-dialog:has(yt-upsell-dialog-renderer),
            yt-upsell-dialog-renderer,
            ytd-enforcement-message-view-model
        `);
    }

    if (settings.blockNotifPopup) {
        rules.push(`
            .yt-notification-action-renderer,
            tp-yt-paper-dialog:has(yt-notification-permission-ui)
        `);
    }

    if (settings.blockMusicUpsell) {
        rules.push(`
            ytmusic-mealbar-promo-renderer,
            ytd-mealbar-promo-renderer:has(a[href*="music.youtube.com"])
        `);
    }

    // Build final CSS — each rule gets its own declaration block
    // so one invalid selector can't break everything else
    if (rules.length > 0) {
        styleEl.textContent = rules
            .map(r => `${r.trim()} { display: none !important; }`)
            .join('\n');
    } else {
        styleEl.textContent = '';
    }

    applyCollapsibleCSS();
}

// ============================================================
//  Collapsible Panels — live chat + related-videos sidebar
// ============================================================
// Distinct from the block* settings above: blocking deletes a panel outright,
// collapsing folds it into a title bar you can click open again. The related
// sidebar in particular is the single biggest source of "just one more video",
// but you still want it reachable, so it earns a fold rather than a delete.

const COLLAPSIBLE_PANELS = [
    {
        key: 'collapseChat',
        cls: 'wg-collapsed-chat',
        label: 'Live chat',
        // #chat-container wraps the frame on watch pages; ytd-live-chat-frame
        // is the frame itself, which is what survives on some layouts.
        hostSelector: '#chat-container, ytd-live-chat-frame#chat',
    },
    {
        key: 'collapseRelated',
        cls: 'wg-collapsed-related',
        label: 'Suggested videos',
        hostSelector: '#related, ytd-watch-next-secondary-results-renderer',
    },
    {
        key: 'collapseComments',
        cls: 'wg-collapsed-comments',
        label: 'Comments',
        // ytd-comments#comments is the watch-page section. Qualify by tag: a bare
        // #comments also matches the comments box inside the Shorts player, where
        // our bar has nowhere sensible to sit.
        hostSelector: 'ytd-comments#comments',
    },
];

function applyCollapsibleCSS() {
    let el = document.getElementById('wallgarden-collapse-css');
    if (!el) {
        el = document.createElement('style');
        el.id = 'wallgarden-collapse-css';
        document.head.appendChild(el);
    }

    el.textContent = `
        .wg-collapse-bar {
            display: flex;
            align-items: center;
            gap: 8px;
            width: 100%;
            box-sizing: border-box;
            padding: 8px 12px;
            margin-bottom: 8px;
            background: var(--yt-spec-badge-chip-background, rgba(255,255,255,0.08));
            border: 1px solid var(--yt-spec-10-percent-layer, rgba(255,255,255,0.1));
            border-radius: 10px;
            color: var(--yt-spec-text-primary, #f1f1f1);
            font-family: "Roboto", Arial, sans-serif;
            font-size: 13px;
            font-weight: 500;
            cursor: pointer;
            user-select: none;
        }
        .wg-collapse-bar:hover {
            background: var(--yt-spec-10-percent-layer, rgba(255,255,255,0.14));
        }
        .wg-collapse-bar .wg-chevron {
            transition: transform 0.18s ease;
            font-size: 11px;
            opacity: 0.75;
        }
        .wg-collapse-bar .wg-hint {
            margin-left: auto;
            font-size: 11px;
            font-weight: 400;
            opacity: 0.55;
        }
        /* Collapsed: fold the panel body away but leave our bar (and the host
           element) in the DOM, so YouTube keeps updating it and one click
           brings it straight back.
           Every selector in the list needs its own html.<cls> prefix — a comma
           list does NOT inherit it, and an unprefixed selector here would hide
           the panel permanently whether it was collapsed or not. */
        ${COLLAPSIBLE_PANELS.map(p => `
        ${p.hostSelector.split(',')
            .map(s => `html.${p.cls} ${s.trim()} > *:not(.wg-collapse-bar)`)
            .join(',\n        ')} {
            display: none !important;
        }
        html.${p.cls} .wg-collapse-bar[data-wg-panel="${p.key}"] .wg-chevron {
            transform: rotate(-90deg);
        }`).join('\n')}
    `;
}

/** Put a click-to-toggle bar at the top of each collapsible panel. */
function injectCollapseBars() {
    COLLAPSIBLE_PANELS.forEach(panel => {
        const host = document.querySelector(panel.hostSelector);
        if (!host) return;

        let bar = host.querySelector(`:scope > .wg-collapse-bar[data-wg-panel="${panel.key}"]`);
        if (!bar) {
            bar = document.createElement('div');
            bar.className = 'wg-collapse-bar';
            bar.dataset.wgPanel = panel.key;
            bar.addEventListener('click', () => setPanelCollapsed(panel, !settings[panel.key]));
            host.prepend(bar);
        }
        renderCollapseBar(bar, panel);
    });
}

function renderCollapseBar(bar, panel) {
    const collapsed = !!settings[panel.key];
    bar.innerHTML = '';
    const chevron = document.createElement('span');
    chevron.className = 'wg-chevron';
    chevron.textContent = '▼';
    const label = document.createElement('span');
    label.textContent = panel.label;
    const hint = document.createElement('span');
    hint.className = 'wg-hint';
    hint.textContent = collapsed ? 'Show' : 'Hide';
    bar.append(chevron, label, hint);
    bar.title = collapsed
        ? `Show ${panel.label.toLowerCase()}`
        : `Collapse ${panel.label.toLowerCase()} (stays one click away)`;
}

function setPanelCollapsed(panel, collapsed) {
    settings[panel.key] = collapsed;
    chrome.storage.local.set({ [panel.key]: collapsed });
    syncCollapseClasses();
    const bar = document.querySelector(`.wg-collapse-bar[data-wg-panel="${panel.key}"]`);
    if (bar) renderCollapseBar(bar, panel);
}

function syncCollapseClasses() {
    COLLAPSIBLE_PANELS.forEach(p => {
        document.documentElement.classList.toggle(p.cls, !!settings[p.key]);
    });
}

/**
 * Live chat in particular mounts well after the rest of the watch page, and
 * YouTube re-renders the sidebar on its own schedule. Watch for a panel that
 * has lost its bar and put it back — debounced, and cheap enough to sit
 * alongside the heuristics observer.
 */
/** Collapse bar re-injection is driven by the unified DOM observer. */
function startCollapseWatcher() {
    // Handled by startObserver()'s unified debounced watch-page maintenance pass.
}

// ============================================================
//  Comment Filter — heuristic, reversible, auditable
// ============================================================
// Sits underneath the comments collapse bar: instead of folding the whole
// section away, drop the comments that carry no information and leave the rest.
//
// Three rules govern everything below, in priority order:
//
//   1. Nothing is deleted. A filtered comment stays in the DOM with a class on
//      it; the hiding is CSS. Audit mode flips that CSS off and shows every
//      filtered comment with the rule that caught it, so a false positive is
//      always visible rather than silently gone.
//   2. Protections beat rules. Engagement signals (likes, replies, a pin, a
//      creator heart) mean a human already vouched for the comment, so no rule
//      gets to touch it — see COMMENT_PROTECTIONS.
//   3. Rules match FORM, not opinion. "This is bad" with a reason survives;
//      "trash" on its own does not. We are filtering for substance, not
//      sentiment — the sharpest criticism under a video is often the most
//      useful comment on it, and a sentiment filter eats exactly that.
//
// Deliberately NOT a rule: timestamp lists. They pattern-match as low-effort
// (few words, repeated digits) and are frequently the single most useful
// comment on a long video. Cheap to detect, expensive to be wrong about.

/** Likes at or above this mean someone vouched for it — never filter. */
const WG_COMMENT_LIKE_FLOOR = 5;

// Extended_Pictographic plus the joiners/modifiers that decorate it. NOT
// \p{Emoji_Component}, which includes the ASCII digits 0-9 — using it made
// "the treaty was 1919 not 1918" read as eight emoji and get binned as spam.
const WG_EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/gu;

/** "1.2K" / "3M" / "412" → number. Empty or unparseable → 0. */
function parseCommentCount(raw) {
    if (!raw) return 0;
    const m = String(raw).replace(/,/g, '').match(/([\d.]+)\s*([KMB])?/i);
    if (!m) return 0;
    const n = parseFloat(m[1]);
    if (!isFinite(n)) return 0;
    const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] || '').toLowerCase()] || 1;
    return Math.round(n * mult);
}

/**
 * Stable-enough identity for a comment, for the user's "not spam" allowlist.
 * YouTube exposes a real comment id (`lc=` on the timestamp permalink) but only
 * on some surfaces, so fall back to a hash of author + text. djb2.
 */
function commentKey(comment) {
    if (comment.id) return comment.id;
    const src = `${comment.author}\u0000${comment.text.slice(0, 120)}`;
    let h = 5381;
    for (let i = 0; i < src.length; i++) h = ((h << 5) + h + src.charCodeAt(i)) | 0;
    return `h${(h >>> 0).toString(36)}`;
}

/**
 * Pull the fields the rules need out of a rendered comment thread.
 * Every selector has fallbacks: YouTube ships comment DOM changes regularly,
 * and a missing field must degrade to "can't tell" (which protects the
 * comment), never to a confident wrong answer.
 */
function scrapeComment(threadEl) {
    const q = sel => threadEl.querySelector(sel);

    const textEl = q('#content-text, yt-attributed-string#content-text, #comment-content #content-text');
    const text = (textEl?.textContent || '').trim();

    const authorEl = q('#author-text, #header-author #author-text, a#author-text');
    const author = (authorEl?.textContent || '').trim();

    // Likes: the visible count sits in #vote-count-middle. When YouTube renders
    // no count at all the comment has 0 likes, which is the honest reading.
    const likes = parseCommentCount(q('#vote-count-middle, #vote-count-left')?.textContent);

    // Replies: presence of the expander is enough — we only care whether anyone
    // engaged, not how many did.
    const repliesEl = q('#more-replies, ytd-comment-replies-renderer #expander-contents, #replies ytd-button-renderer');
    const replies = repliesEl ? Math.max(1, parseCommentCount(repliesEl.textContent)) : 0;

    const pinned = !!q('#pinned-comment-badge, ytd-pinned-comment-badge-renderer, [aria-label*="Pinned" i]');
    const hearted = !!q('ytd-creator-heart-renderer, #creator-heart-button, #creator-heart');
    // The channel owner's own comments carry an author badge chip.
    const byOwner = !!q('ytd-author-comment-badge-renderer, #author-comment-badge');

    const permalink = q('a[href*="lc="]')?.getAttribute('href') || '';
    const id = permalink.match(/lc=([\w.\-]+)/)?.[1] || '';

    const comment = { text, author, likes, replies, pinned, hearted, byOwner, id };
    comment.key = commentKey(comment);
    return comment;
}

/**
 * Reasons a comment is off-limits regardless of what the rules think.
 * Each returns a truthy label when it applies.
 */
const COMMENT_PROTECTIONS = [
    i => !i.text && 'no text scraped',
    i => i.likes >= WG_COMMENT_LIKE_FLOOR && `${i.likes} likes`,
    i => i.replies > 0 && 'has replies',
    i => i.pinned && 'pinned',
    i => i.hearted && 'hearted by creator',
    i => i.byOwner && 'by the channel owner',
];

/** Words that mark a complaint. On their own they prove nothing — see below. */
const WG_COMPLAINT_WORDS = /\b(trash|garbage|mid|cringe|dogshit|dogwater|unwatchable|worst|awful|terrible|sucks?|boring|clickbait|ratio|L\b|flop|overrated)\b/i;
/**
 * Markers that a comment is making an ARGUMENT rather than just booing.
 * Conjunctions only — punctuation and digits were tried here and are far too
 * weak a signal: a comma let "mid video, worst channel" pass as reasoned.
 */
const WG_SUBSTANCE_MARKERS = /\b(because|since|although|however|but|though|imo|actually|instead|whereas|the (?:problem|issue|point)|due to|which is why)\b/i;

const WG_GRAPHEME_SEGMENTER = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
    ? new Intl.Segmenter('en', { granularity: 'grapheme' })
    : null;

/** Count rendered emoji graphemes so ZWJ/skin-tone sequences count as one. */
function countEmojiGraphemes(text) {
    if (!text) return 0;
    if (WG_GRAPHEME_SEGMENTER) {
        let count = 0;
        for (const { segment } of WG_GRAPHEME_SEGMENTER.segment(text)) {
            if (/\p{Extended_Pictographic}/u.test(segment)) count++;
        }
        return count;
    }
    const matches = text.match(/[\p{Extended_Pictographic}\p{Regional_Indicator}]/gu);
    return matches ? matches.length : 0;
}

const WG_COMMENT_RULES = [
    {
        id: 'emojiOnly',
        label: 'Emoji only',
        test: i => !i.text.replace(WG_EMOJI_RE, '').replace(/[\s\p{P}\p{S}]/gu, ''),
    },
    {
        id: 'scam',
        label: 'Scam / contact bait',
        // The dominant scam genres under finance and tutorial videos: an offer
        // plus an off-platform contact handle.
        test: i => /\b(telegram|whats\s?app|whatsapp|t\.me\/|wa\.me\/)\b/i.test(i.text)
            || /\b(dm|message|contact|reach out to|write)\s+(me|him|her|them|us)\b.{0,40}\b(on|via|at|@)/i.test(i.text)
            || /\b(recovery (?:expert|agent|specialist)|hack(?:er|ing) (?:service|expert)|binary options|forex (?:expert|trader)|crypto (?:expert|mentor)|investment (?:mentor|manager))\b/i.test(i.text)
            || /\b(earn|make|profit)(?:ed|ing)?\s+\$?\d[\d,.]*\s*(k|usd|dollars)?\b.{0,60}\b(week|day|month|trading|invest)/i.test(i.text),
    },
    {
        id: 'selfPromo',
        label: 'Self-promotion',
        test: i => /\b(check out|visit|watch) my (?:channel|videos?|page|profile)\b/i.test(i.text)
            || /\b(sub(?:scribe)? (?:to|back)? ?(?:my|me)|subbed, sub back|sub4sub)\b/i.test(i.text),
    },
    {
        id: 'engagementBait',
        label: 'Engagement bait',
        test: i => /\bwho'?s? (?:still )?(?:watching|here|listening)\b/i.test(i.text)
            || /\b(?:still|anyone) (?:watching|here|listening)\s+in\s+(?:20\d\d|\w+\s+20\d\d)\b/i.test(i.text)
            || /\b(?:like|comment) if you\b/i.test(i.text)
            || /\b\d+% of (?:people|you|viewers) (?:will|won'?t)\b/i.test(i.text)
            || /\b(?:first|early|second)!*$/i.test(i.text.trim()) && i.text.length < 20,
    },
    {
        id: 'characterMash',
        label: 'Character mashing',
        // Ordered ahead of lowEffort: both would catch "great 😂😂😂😂😂😂😂😂",
        // but the audit bar names the FIRST matching rule, and it should report
        // the specific reason rather than the generic one.
        test: i => /(.)\1{7,}/.test(i.text)
            || countEmojiGraphemes(i.text) >= 6,
    },
    {
        id: 'lowEffort',
        label: 'Too short to say anything',
        // Short AND unvouched. The like floor and reply protections above have
        // already run, so anything reaching here got zero traction too.
        test: i => i.text.replace(WG_EMOJI_RE, '').trim().length < 12,
    },
    {
        id: 'emptyComplaint',
        label: 'Complaint with no substance',
        // The narrowest rule here on purpose, and the one most worth watching in
        // audit mode. All three must hold: it boos, it makes no argument, and
        // it is short. Drop any one condition and it starts eating real critique.
        test: i => WG_COMPLAINT_WORDS.test(i.text)
            && !WG_SUBSTANCE_MARKERS.test(i.text)
            && i.text.trim().split(/\s+/).length <= 7,
    },
];

/** Comments the user has personally cleared in audit mode. Keys, not text. */
let commentAllowlist = new Set();

/** Derive per-rule filtered counts directly from mounted DOM nodes. */
function collectCommentFilterCounts() {
    const counts = {};
    document.querySelectorAll('ytd-comment-thread-renderer.wg-comment-filtered').forEach(el => {
        const ruleId = el.dataset && el.dataset.wgCfRule;
        if (ruleId) counts[ruleId] = (counts[ruleId] || 0) + 1;
    });
    return counts;
}

/**
 * @returns {{filtered: boolean, rule?: object, protectedBy?: string}}
 */
function classifyComment(comment) {
    if (commentAllowlist.has(comment.key)) return { filtered: false, protectedBy: 'you cleared it' };
    for (const protection of COMMENT_PROTECTIONS) {
        const why = protection(comment);
        if (why) return { filtered: false, protectedBy: why };
    }
    for (const rule of WG_COMMENT_RULES) {
        let hit = false;
        try { hit = !!rule.test(comment); } catch { hit = false; }
        if (hit) return { filtered: true, rule };
    }
    return { filtered: false };
}

function applyCommentFilterCSS() {
    let el = document.getElementById('wallgarden-comment-filter-css');
    if (!el) {
        el = document.createElement('style');
        el.id = 'wallgarden-comment-filter-css';
        document.head.appendChild(el);
    }
    el.textContent = `
        /* Filtering is CSS over a class, never a DOM removal: turning the
           setting off restores every comment with no re-scrape. */
        html.wg-cf-on ytd-comment-thread-renderer.wg-comment-filtered {
            display: none !important;
        }
        /* Audit mode: show the filtered comments, marked, so false positives
           are inspectable instead of invisible. */
        html.wg-cf-on.wg-cf-audit ytd-comment-thread-renderer.wg-comment-filtered {
            display: block !important;
            opacity: 0.6;
            outline: 1px dashed rgba(255, 138, 128, 0.7);
            border-radius: 8px;
            padding: 6px 8px;
            margin: 4px 0;
        }
        html.wg-cf-on.wg-cf-audit ytd-comment-thread-renderer.wg-comment-filtered:hover {
            opacity: 1;
        }
        .wg-cf-tag {
            display: none;
            align-items: center;
            gap: 8px;
            margin-bottom: 4px;
            font-family: "Roboto", Arial, sans-serif;
            font-size: 11px;
            color: rgba(255, 138, 128, 0.95);
        }
        html.wg-cf-on.wg-cf-audit ytd-comment-thread-renderer.wg-comment-filtered .wg-cf-tag {
            display: flex;
        }
        .wg-cf-tag button {
            background: rgba(255,255,255,0.1);
            border: 1px solid rgba(255,255,255,0.2);
            color: var(--yt-spec-text-primary, #f1f1f1);
            border-radius: 999px;
            padding: 2px 10px;
            font-size: 11px;
            cursor: pointer;
        }
        .wg-cf-tag button:hover { background: rgba(255,255,255,0.2); }
        .wg-cf-bar {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
            width: 100%;
            box-sizing: border-box;
            padding: 8px 12px;
            margin-bottom: 8px;
            background: var(--yt-spec-badge-chip-background, rgba(255,255,255,0.08));
            border: 1px solid var(--yt-spec-10-percent-layer, rgba(255,255,255,0.1));
            border-radius: 10px;
            color: var(--yt-spec-text-primary, #f1f1f1);
            font-family: "Roboto", Arial, sans-serif;
            font-size: 12px;
        }
        html:not(.wg-cf-on) .wg-cf-bar { display: none; }
        .wg-cf-bar .wg-cf-breakdown { opacity: 0.6; font-size: 11px; }
        .wg-cf-bar button {
            margin-left: auto;
            background: rgba(255,255,255,0.1);
            border: 1px solid rgba(255,255,255,0.2);
            color: inherit;
            border-radius: 999px;
            padding: 3px 12px;
            font-size: 11px;
            font-weight: 500;
            cursor: pointer;
        }
        .wg-cf-bar button:hover { background: rgba(255,255,255,0.2); }
    `;
}

function syncCommentFilterClasses() {
    document.documentElement.classList.toggle('wg-cf-on', !!settings.filterComments);
    document.documentElement.classList.toggle('wg-cf-audit', !!settings.commentAuditMode);
}

/** Mark the "not spam" affordance onto a filtered comment. */
function tagFilteredComment(threadEl, comment, rule) {
    let tag = threadEl.querySelector(':scope > .wg-cf-tag');
    if (!tag) {
        tag = document.createElement('div');
        tag.className = 'wg-cf-tag';
        threadEl.prepend(tag);
    }
    tag.innerHTML = '';
    const label = document.createElement('span');
    label.textContent = `⚑ hidden — ${rule.label}`;
    const btn = document.createElement('button');
    btn.textContent = 'Not spam';
    btn.title = 'Restore this comment and remember the decision';
    btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        clearFilteredComment(threadEl, comment);
    });
    tag.append(label, btn);
}

/** User says we got it wrong: restore it and remember, across pages and sessions. */
function clearFilteredComment(threadEl, comment) {
    commentAllowlist.add(comment.key);
    chrome.storage.local.set({ commentAllowlist: [...commentAllowlist] });
    threadEl.classList.remove('wg-comment-filtered');
    threadEl.querySelector(':scope > .wg-cf-tag')?.remove();
    delete threadEl.dataset.wgCfRule;
    renderCommentFilterBar();
}

/**
 * Classify every comment thread not yet seen on this page.
 * Idempotent: threads carry data-wg-cf once processed. Cheap enough to run on
 * every mutation batch as YouTube lazy-loads more comments.
 */
function filterComments() {
    if (!settings.filterComments) return;
    const threads = document.querySelectorAll('ytd-comment-thread-renderer:not([data-wg-cf])');
    if (!threads.length) return;

    threads.forEach(threadEl => {
        const comment = scrapeComment(threadEl);
        // No text yet means the thread is still rendering — leave it unmarked
        // so the next mutation batch picks it up rather than passing it
        // permanently on an empty read.
        if (!comment.text) return;
        threadEl.dataset.wgCf = '1';

        const verdict = classifyComment(comment);
        if (!verdict.filtered) return;

        threadEl.classList.add('wg-comment-filtered');
        threadEl.dataset.wgCfRule = verdict.rule.id;
        tagFilteredComment(threadEl, comment, verdict.rule);
    });

    renderCommentFilterBar();
}

/** Summary + audit toggle, injected at the top of the comments section. */
function renderCommentFilterBar() {
    const host = document.querySelector('ytd-comments#comments');
    if (!host) return;

    const counts = collectCommentFilterCounts();
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    let bar = host.querySelector(':scope > .wg-cf-bar');
    if (!total) {
        bar?.remove();
        return;
    }
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'wg-cf-bar';
        // Below the collapse bar, which prepends itself to the same host.
        const collapseBar = host.querySelector(':scope > .wg-collapse-bar');
        if (collapseBar) collapseBar.after(bar); else host.prepend(bar);
    }

    const auditing = !!settings.commentAuditMode;
    bar.innerHTML = '';

    const summary = document.createElement('span');
    summary.textContent = `🌿 ${total} comment${total === 1 ? '' : 's'} filtered`;

    const breakdown = document.createElement('span');
    breakdown.className = 'wg-cf-breakdown';
    breakdown.textContent = Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .map(([id, n]) => `${WG_COMMENT_RULES.find(r => r.id === id)?.label || id} ${n}`)
        .join(' · ');

    const btn = document.createElement('button');
    btn.textContent = auditing ? 'Hide them' : 'Review what was filtered';
    btn.title = auditing
        ? 'Hide filtered comments again'
        : 'Show every filtered comment with the rule that caught it';
    btn.addEventListener('click', () => {
        settings.commentAuditMode = !settings.commentAuditMode;
        chrome.storage.local.set({ commentAuditMode: settings.commentAuditMode });
        syncCommentFilterClasses();
        renderCommentFilterBar();
    });

    bar.append(summary, breakdown, btn);
}

/** Comment filtering on lazy-loaded threads is driven by the unified DOM observer. */
function startCommentFilterWatcher() {
    // Handled by startObserver()'s unified debounced watch-page maintenance pass.
}

/** A new video means a new comment section: drop the per-page tallies. */
function resetCommentFilterState() {
    document.querySelectorAll('[data-wg-cf]').forEach(el => {
        delete el.dataset.wgCf;
        delete el.dataset.wgCfRule;
        el.classList.remove('wg-comment-filtered');
        el.querySelector(':scope > .wg-cf-tag')?.remove();
    });
    document.querySelector('.wg-cf-bar')?.remove();
}

// ============================================================
//  Unified MutationObserver — Heuristics + Blocklist + Menus + Watch Page
// ============================================================
function collectMatchingElements(node, selector, out) {
    if (node.matches && node.matches(selector)) out.push(node);
    else if (node.querySelectorAll) node.querySelectorAll(selector).forEach(el => out.push(el));
}

function extractCardVideoId(cardEl) {
    if (!cardEl || typeof cardEl.querySelector !== 'function') return '';
    const watchLink = cardEl.querySelector('a[href*="watch?v="]');
    if (watchLink) {
        const m = (watchLink.getAttribute('href') || '').match(/[?&]v=([\w-]{5,})/);
        if (m) return m[1];
    }
    const shortsLink = cardEl.querySelector('a[href*="/shorts/"]');
    if (shortsLink) {
        const m = (shortsLink.getAttribute('href') || '').match(/\/shorts\/([\w-]{5,})/);
        if (m) return m[1];
    }
    return '';
}

function isCardAlreadyEvaluated(cardEl) {
    if (!evaluatedVideos.has(cardEl)) return false;
    const currentId = extractCardVideoId(cardEl);
    return !!(currentId && evaluatedVideos.get(cardEl) === currentId);
}

function processAddedObserverNodes(nodes, videoSelectors, fypCardSelectors, shelfSelectors) {
    const newVideoNodes = [], newFypNodes = [], newShelfNodes = [];
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (!node.isConnected) continue;
        collectMatchingElements(node, videoSelectors, newVideoNodes);
        const parentVideo = node.closest && node.closest(videoSelectors);
        if (parentVideo && !isCardAlreadyEvaluated(parentVideo)) newVideoNodes.push(parentVideo);

        collectMatchingElements(node, fypCardSelectors, newFypNodes);
        const parentCard = node.closest && node.closest(fypCardSelectors);
        if (parentCard && (!parentCard.dataset || !parentCard.dataset.wgFypObserved)) newFypNodes.push(parentCard);

        collectMatchingElements(node, shelfSelectors, newShelfNodes);
        const parentShelf = node.closest && node.closest(shelfSelectors);
        if (parentShelf && !evaluatedShelves.has(parentShelf)) newShelfNodes.push(parentShelf);
    }
    if (newVideoNodes.length > 0) processVideos(newVideoNodes);
    if (newShelfNodes.length > 0) processShelves(newShelfNodes);
    if (newFypNodes.length > 0 && typeof observeFypCardElements === 'function') observeFypCardElements(newFypNodes);
}

const MAX_PENDING_OBSERVER_NODES = 500;
let _unifiedObserverStarted = false;
function startObserver() {
    if (_unifiedObserverStarted) return;
    _unifiedObserverStarted = true;
    const videoSelectors = WG_VIDEO_CARD_SELECTORS;
    const fypCardSelectors = WG_VIDEO_CARD_SELECTORS;
    const shelfSelectors = WG_SHELF_SELECTORS;
    let pendingAddedNodes = [], rafId = null, watchMaintTimer = null, needsVisibilityRescan = false;

    const runPageMaintenance = () => {
        watchMaintTimer = null;
        if (settings.filterComments) filterComments();
        if (!location.pathname.startsWith('/watch')) return;
        const missingBar = COLLAPSIBLE_PANELS.some(p => {
            const host = document.querySelector(p.hostSelector);
            return host && !host.querySelector(`:scope > .wg-collapse-bar[data-wg-panel="${p.key}"]`);
        });
        if (missingBar) injectCollapseBars();
        ensureWatchPageButton();
        if (typeof _refreshVideoWatchTracker === 'function') _refreshVideoWatchTracker();
    };

    const observer = new MutationObserver((mutations) => {
        let sawNonPlayerMutation = false;
        for (let i = 0; i < mutations.length; i++) {
            const mutation = mutations[i];
            if (isIgnoredPlayerMutation(mutation.target)) continue;
            if (mutation.target && mutation.target.closest && mutation.target.closest('.wg-save-wrap, .wg-collapse-bar')) continue;
            sawNonPlayerMutation = true;
            if (document.hidden) {
                needsVisibilityRescan = true;
                if (pendingAddedNodes.length > 0) pendingAddedNodes = [];
                continue;
            }
            for (let j = 0; j < mutation.addedNodes.length; j++) {
                const node = mutation.addedNodes[j];
                if (node && node.nodeType === Node.ELEMENT_NODE) {
                    if (pendingAddedNodes.length < MAX_PENDING_OBSERVER_NODES) {
                        pendingAddedNodes.push(node);
                    } else {
                        needsVisibilityRescan = true;
                    }
                }
            }
        }
        if (!sawNonPlayerMutation || document.hidden) return;
        if (!rafId && pendingAddedNodes.length > 0) {
            rafId = requestAnimationFrame(() => {
                const nodes = pendingAddedNodes;
                pendingAddedNodes = [];
                rafId = null;
                processAddedObserverNodes(nodes, videoSelectors, fypCardSelectors, shelfSelectors);
            });
        }
        if (!watchMaintTimer && (location.pathname.startsWith('/watch') || settings.filterComments)) {
            watchMaintTimer = setTimeout(runPageMaintenance, 300);
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            if (pendingAddedNodes.length > 0) {
                pendingAddedNodes = [];
                needsVisibilityRescan = true;
            }
            return;
        }
        if (needsVisibilityRescan) {
            needsVisibilityRescan = false;
            processVideos(document.querySelectorAll(videoSelectors));
            processShelves(document.querySelectorAll(shelfSelectors));
            if (typeof observeFypCardElements === 'function') {
                observeFypCardElements(document.querySelectorAll(fypCardSelectors));
            }
            if (location.pathname.startsWith('/watch') || settings.filterComments) runPageMaintenance();
        }
    });

    observer.observe(document.body, { childList: true, subtree: true });
    processVideos(document.querySelectorAll(videoSelectors));
    processShelves(document.querySelectorAll(shelfSelectors));
    if (location.pathname.startsWith('/watch') || settings.filterComments) runPageMaintenance();

    setInterval(() => {
        if (location.pathname !== '/' || document.hidden) return;
        const unprocessed = Array.from(document.querySelectorAll(videoSelectors))
            .filter(card => !isCardAlreadyEvaluated(card) && card.style.display !== 'none');
        if (unprocessed.length > 0) processVideos(unprocessed);
    }, 5000);
}

// hideShortsElements removed — all Shorts hiding is now pure CSS (no JS scanning needed)

function readShelfTitleText(shelf) {
    const tag = shelf && shelf.tagName ? shelf.tagName.toLowerCase() : '';
    const target = tag === 'ytd-rich-section-renderer'
        ? (shelf.querySelector('ytd-rich-shelf-renderer') || shelf)
        : shelf;
    const titleEl = queryFirstMatching(target, [
        '#title-text',
        '#rich-shelf-header #title',
        '.title',
        'span.style-scope'
    ]);
    return titleEl ? (titleEl.textContent || '').trim().toLowerCase() : '';
}

/**
 * Text-based shelf filtering
 */
function processShelves(shelfElements) {
    shelfElements.forEach(shelf => {
        if (evaluatedShelves.has(shelf)) return;

        const text = readShelfTitleText(shelf);
        if (!text) return;
        evaluatedShelves.add(shelf);

        let hideReason = '';
        if (settings.blockShorts && text.includes('shorts')) {
            hideReason = 'Shorts';
        } else if (settings.blockPeopleAlsoWatched && text.includes('people also watched')) {
            hideReason = 'People also watched';
        } else if (settings.blockShortsRemix && text.includes('shorts remixing')) {
            hideReason = 'Shorts remixing this video';
        } else if (settings.blockBreakingNews && text.includes('breaking news')) {
            hideReason = 'Breaking News';
        } else if (settings.blockTrending && text.includes('trending')) {
            hideReason = 'Trending';
        } else if (settings.blockMoviesShows && (text.includes('movies') || text.includes('shows'))) {
            hideReason = 'Movies & Shows';
        }

        if (hideReason) {
            shelf.style.display = 'none';
            if (shelf.dataset) shelf.dataset.wgHiddenShelf = '1';
            console.log(`[Wallgarden] Hid shelf: "${hideReason}"`);
        } else if (shelf.dataset && shelf.dataset.wgHiddenShelf) {
            shelf.style.display = '';
            delete shelf.dataset.wgHiddenShelf;
        }
    });
}

function restoreRecycledCard(videoEl) {
    if (videoEl.dataset && videoEl.dataset.wgHidden) {
        videoEl.style.display = '';
        delete videoEl.dataset.wgHidden;
    }
    const badge = videoEl.querySelector && videoEl.querySelector(':scope > .wg-blocked-badge');
    if (badge) badge.remove();
    if (videoEl.children) {
        Array.from(videoEl.children).forEach(child => {
            if (child.dataset && child.dataset.wgHiddenChild) {
                if (child.style) child.style.display = '';
                delete child.dataset.wgHiddenChild;
            }
        });
    }
}

/**
 * Process individual video cards through heuristics + smart blocklist
 * Works on: homepage (ytd-rich-item-renderer), search (ytd-video-renderer),
 *           sidebar (ytd-compact-video-renderer, yt-lockup-view-model)
 */
function processVideos(videoElements) {
    videoElements.forEach(videoEl => {
        const currentId = extractCardVideoId(videoEl);
        const hadPrevious = evaluatedVideos.has(videoEl);
        if (hadPrevious && currentId && evaluatedVideos.get(videoEl) === currentId) return;

        const titleEl = videoEl.querySelector(WG_CARD_TITLE_SELECTOR);
        const channelEl = videoEl.querySelector(WG_CARD_CHANNEL_SELECTOR);
        if (!titleEl || !channelEl) return;

        const titleText = (titleEl.textContent || (titleEl.getAttribute && titleEl.getAttribute('title')) || '').trim();
        const channelText = readCardChannelName(videoEl);
        if (!channelText) return;

        const evalKey = currentId || `${channelText.toLowerCase()}::${titleText}`;
        if (hadPrevious && evaluatedVideos.get(videoEl) === evalKey) return;
        const wasHiddenByWg = !!(
            hadPrevious ||
            (videoEl.dataset && videoEl.dataset.wgHidden) ||
            (videoEl.querySelector && videoEl.querySelector(':scope > .wg-blocked-badge'))
        );
        if (wasHiddenByWg) restoreRecycledCard(videoEl);
        if (videoEl.style && videoEl.style.display === 'none') return;

        evaluatedVideos.set(videoEl, evalKey);

        // --- Smart Blocklist: Channel check ---
        if (settings.enableSmartBlock && blocklist.channels.includes(channelText.toLowerCase())) {
            hideVideo(videoEl, `Blocked channel: "${channelText}"`);
            showBlockedBadge(videoEl, channelText);
            return;
        }

        // --- Smart Blocklist: Keyword check (threshold: 3+ rejections) ---
        if (settings.enableSmartBlock) {
            const titleKeywords = extractKeywords(titleText);
            const hotKeywords = titleKeywords.filter(kw => (blocklist.keywords[kw] || 0) >= 3);
            if (hotKeywords.length >= 2) {
                hideVideo(videoEl, `Keyword match: [${hotKeywords.join(', ')}] in "${titleText}"`);
                showBlockedBadge(videoEl, `Keywords: ${hotKeywords.join(', ')}`);
                return;
            }
        }

        // --- Heuristics ---
        if (failsHeuristics(titleText)) {
            hideVideo(videoEl, `Heuristics: "${titleText}"`);
            return;
        }

        // --- Inject inline block icon next to ⋮ button ---
        if (settings.enableSmartBlock) {
            injectInlineBlockIcon(videoEl, channelText);
        }

        // --- Inject inline Wallgarden quick-save icon ---
        const saveMeta = scrapeCardMetadata(videoEl);
        if (saveMeta) injectInlineSaveIcon(videoEl, saveMeta);
    });
}

function failsHeuristics(title) {
    if (settings.blockAllCaps) {
        const letters = title.replace(/[^a-zA-Z]/g, '');
        if (letters.length > 5) {
            const upCount = letters.split('').filter(c => c === c.toUpperCase()).length;
            if (upCount / letters.length > 0.8) return true;
        }
    }

    if (settings.blockPunctuation) {
        if (/[!?]{3,}/.test(title)) return true;
    }

    return false;
}

function hideVideo(element, reason) {
    console.log(`[Wallgarden] Hiding video. Reason: ${reason}`);
    element.style.display = 'none';
    if (element.dataset) element.dataset.wgHidden = '1';
}

// ============================================================
//  WALLGARDEN: Native Action Syncing (Phase 4)
// ============================================================

function getVideoIdFromUrl() {
    const urlParams = new URLSearchParams(window.location.search);
    const v = urlParams.get('v');
    if (v) return v;
    // Shorts pages: /shorts/<videoId>
    const shortsMatch = window.location.pathname.match(/\/shorts\/([\w-]{5,})/);
    if (shortsMatch) return shortsMatch[1];
    // YouTube Music player bar may hold the active track when URL lacks ?v=
    if ((window.location.hostname || '').includes('music.youtube.com')) {
        const link = document.querySelector(
            'ytmusic-player-bar a[href*="watch?v="], .ytp-title-link[href*="watch?v="]'
        );
        if (link) {
            const m = (link.getAttribute('href') || '').match(/[?&]v=([\w-]{5,})/);
            if (m) return m[1];
        }
    }
    return null;
}

// Context of the video whose "Save to..." dialog is currently open
let pendingSaveContext = null;

/**
 * Extract videoId + metadata from a feed/search/sidebar card element,
 * so sync events work anywhere on YouTube — not just the watch page.
 */
function scrapeCardMetadata(cardEl) {
    if (!cardEl || !cardEl.querySelector) return null;

    let videoId = '';
    const watchLink = cardEl.querySelector('a[href*="watch?v="]');
    if (watchLink) {
        const m = (watchLink.getAttribute('href') || '').match(/[?&]v=([\w-]{5,})/);
        if (m) videoId = m[1];
    }
    if (!videoId) {
        const shortsLink = cardEl.querySelector('a[href*="/shorts/"]');
        if (shortsLink) {
            const m = (shortsLink.getAttribute('href') || '').match(/\/shorts\/([\w-]{5,})/);
            if (m) videoId = m[1];
        }
    }
    if (!videoId) return null;

    const titleEl = cardEl.querySelector('#video-title, yt-formatted-string#video-title, h3 a, a[title]');
    const title = titleEl
        ? (titleEl.getAttribute('title') || titleEl.textContent || '').trim()
        : '';

    let channelName = '';
    let channelId = '';
    const channelEl = cardEl.querySelector(
        '#channel-name .yt-simple-endpoint, #channel-name a, ' +
        'ytd-channel-name a, .yt-content-metadata-view-model__metadata-text, a[href^="/@"]'
    );
    if (channelEl) {
        channelName = channelEl.textContent.trim();
        channelId = channelIdFromHref(channelEl.getAttribute('href'));
    }

    return { videoId, title, channelName, channelId };
}

/**
 * Resolve the video an action applies to: the card whose ⋮ menu is open,
 * falling back to the currently playing watch page.
 */
function getActionContext(preferWatchPage = false) {
    const watchPageContext = () => {
        const videoId = getVideoIdFromUrl();
        return videoId ? { videoId, ...scrapeVideoMetadata() } : null;
    };

    if (preferWatchPage) {
        const wp = watchPageContext();
        if (wp) return wp;
    }
    const activeTarget = getActiveMenuTarget();
    if (activeTarget) {
        const meta = scrapeCardMetadata(activeTarget);
        if (meta) return meta;
    }
    return watchPageContext();
}

// Drop duplicate sync events fired by YouTube's re-render churn (the same
// like/save click can bubble through several times). Keyed by action + video +
// playlist so a genuine second save to a different playlist still gets through.
// Batch events carry their own item lists and are never deduped by timestamp.
const _recentSync = new Map();
const SYNC_DEDUP_MS = 1500;
const BATCH_SYNC_ACTIONS = new Set(['FYP_AVOID_BATCH', 'LIKED_SYNC_BATCH']);

/**
 * Send one YouTube action to the background router (message type
 * WALLGARDEN_SYNC). The background persists it to /sync/global and relays the
 * same event as WG_EXT_SYNC to open dashboard tabs, where app.js
 * handleExtensionSyncEvent() applies the local UI/state update.
 */
function sendSyncEvent(action, data = {}) {
    const isBatch = BATCH_SYNC_ACTIONS.has(action);
    const isBlockChannel = action === 'BLOCK_CHANNEL';
    const channelKey = isBlockChannel
        ? (data.channelId ? String(data.channelId).trim() : String(data.channelName || '').trim().toLowerCase())
        : '';
    const videoId = isBatch
        ? ''
        : (isBlockChannel ? (data.videoId || '') : (data.videoId || getVideoIdFromUrl() || ''));

    if (!isBatch && !isBlockChannel && !videoId) {
        console.warn("[Wallgarden Sync] sendSyncEvent failed: no videoId (not on a watch page and no card context)");
        return;
    }
    if (isBlockChannel && !channelKey) {
        console.warn("[Wallgarden Sync] sendSyncEvent failed: no channelId or channelName for BLOCK_CHANNEL");
        return;
    }

    const now = Date.now();
    if (!isBatch) {
        const dedupTarget = isBlockChannel ? channelKey : videoId;
        const dedupKey = `${action}:${dedupTarget}:${data.playlistId || data.playlistName || ''}`;
        const last = _recentSync.get(dedupKey);
        if (last && (now - last) < SYNC_DEDUP_MS) {
            console.log(`[Wallgarden Sync] Skipping duplicate ${action} for ${dedupTarget}`);
            return;
        }
        _recentSync.set(dedupKey, now);
        if (_recentSync.size > 100) {
            // Prune stale entries so the map can't grow unbounded on long sessions
            for (const [k, t] of _recentSync) {
                if (now - t > SYNC_DEDUP_MS) _recentSync.delete(k);
            }
        }
    }
    console.log(`[Wallgarden Sync] sendSyncEvent: Sending ${action} for ${videoId || channelKey || (data.items && data.items.length) || (data.videos && data.videos.length) || ''}`);
    const eventData = { ...data, action };
    if (isBatch) {
        delete eventData.videoId;
    } else if (videoId) {
        eventData.videoId = videoId;
    } else {
        delete eventData.videoId;
    }
    try {
        chrome.runtime.sendMessage({
            type: 'WALLGARDEN_SYNC',
            data: eventData
        }, () => {
            if (chrome.runtime.lastError) {
                console.warn("[Wallgarden Sync] sendMessage error callback:", chrome.runtime.lastError.message);
            } else {
                console.log("[Wallgarden Sync] sendMessage success");
            }
        });
    } catch (e) {
        console.error("[Wallgarden Sync] sendMessage failed with exception:", e.message);
    }
}

function scrapeWatchMusicCredits() {
    const attributeRows = document.querySelectorAll(
        'ytd-structured-description-content-renderer yt-video-attribute-view-model'
    );
    const musicCard = document.querySelector('ytd-music-card-shelf-renderer');
    if (!attributeRows.length && !musicCard) return null;
    const credits = { song: '', artist: '', album: '' };
    const labels = ['song', 'artist', 'album'];
    attributeRows.forEach(row => {
        const parts = Array.from(row.querySelectorAll('yt-formatted-string, a, span'))
            .map(el => (el.textContent || '').trim())
            .filter(Boolean);
        const labelIdx = parts.findIndex(p => labels.includes(p.toLowerCase()));
        if (labelIdx === -1) return;
        const value = parts.slice(labelIdx + 1).find(p => !labels.includes(p.toLowerCase())) || '';
        if (value) credits[parts[labelIdx].toLowerCase()] = value;
    });
    if (musicCard) {
        if (!credits.song) credits.song = (musicCard.querySelector('#title, .title')?.textContent || '').trim();
        if (!credits.artist) credits.artist = (musicCard.querySelector('#subtitle, .subtitle, #byline')?.textContent || '').trim();
    }
    return (credits.song || credits.artist || credits.album) ? credits : null;
}

function scrapeVideoMetadata() {
    const host = window.location.hostname || '';
    const surface = host.includes('music.youtube.com')
        ? 'ytm'
        : (window.location.pathname.startsWith('/shorts/') ? 'shorts' : 'watch');
    const watchRoot = document.querySelector('ytd-watch-flexy:not([hidden])') || document;

    let title = '';
    if (surface === 'ytm') {
        title = document.querySelector('ytmusic-player-bar yt-formatted-string.title')?.textContent?.trim() || '';
    }
    if (!title) {
        const titleEl = queryFirstMatching(watchRoot, [
            'ytd-watch-metadata h1 yt-formatted-string',
            'h1.ytd-watch-metadata yt-formatted-string',
            'ytd-video-primary-info-renderer h1 yt-formatted-string',
            'h1.title yt-formatted-string'
        ]);
        if (titleEl) title = titleEl.textContent.trim();
    }
    if (!title) title = (document.title || '').replace(/\s*-\s*YouTube(?:\s+Music)?$/, '').trim();

    let channelName = '';
    let channelId = '';
    if (surface === 'ytm') {
        const ytmChannelEl = document.querySelector('ytmusic-player-bar .byline a');
        if (ytmChannelEl) {
            channelName = ytmChannelEl.textContent.trim();
            channelId = channelIdFromHref(ytmChannelEl.getAttribute('href'));
        }
    }
    if (!channelName) {
        const channelEl = queryFirstMatching(watchRoot, [
            'ytd-watch-metadata #channel-name a',
            'ytd-video-owner-renderer #channel-name a',
            '#owner-name a',
            'ytd-channel-name a'
        ]);
        if (channelEl) {
            channelName = channelEl.textContent.trim();
            channelId = channelIdFromHref(channelEl.getAttribute('href'));
        }
    }

    const progressEl = watchRoot.querySelector('.ytp-time-duration') || document.querySelector('.ytp-time-duration');
    const duration = progressEl ? parseDurationText(progressEl.textContent) : 0;

    let viewCount = 0;
    const viewsEl = queryFirstMatching(watchRoot, [
        'ytd-watch-metadata #info-container span',
        'ytd-video-primary-info-renderer #info-text span'
    ]);
    if (viewsEl) {
        const match = viewsEl.textContent.replace(/,/g, '').match(/(\d+)\s*views/);
        if (match) viewCount = parseInt(match[1], 10);
    }

    const descEl = queryFirstMatching(watchRoot, ['#description-inline-expander', 'ytd-text-inline-expander']);
    const descText = descEl ? (descEl.textContent || '') : '';
    const isTopicChannel = / - Topic$/i.test(channelName) || /Provided to YouTube by/i.test(descText);

    return {
        id: getVideoIdFromUrl() || '',
        title,
        channelName,
        channelId,
        duration,
        viewCount,
        surface,
        isTopicChannel,
        musicCredits: scrapeWatchMusicCredits()
    };
}

// Same button the click handler resolves to, reused by the initial-state probe.
const WATCH_LIKE_BUTTON_SELECTOR =
    'ytd-watch-metadata segmented-like-dislike-button-view-model like-button-view-model button, ' +
    'segmented-like-dislike-button-view-model like-button-view-model button, ' +
    'like-button-view-model button';

/**
 * A like that happened BEFORE the extension was installed, or while the content
 * script was not injected, never fires a click we can observe. So on every watch
 * page load, read the like button's pressed state and sync it once per video.
 */
function probeInitialWatchPageLikeState() {
    if (!window.location.pathname.startsWith('/watch')) return;
    const likeBtn = document.querySelector(WATCH_LIKE_BUTTON_SELECTOR);
    if (!likeBtn) return;
    const pressed = likeBtn.getAttribute('aria-pressed') === 'true' ||
        likeBtn.classList.contains('yt-spec-button-shape-next--selected');
    if (!pressed) return;

    const video = scrapeVideoMetadata();
    if (video.id && !probedLikes.has(video.id)) {
        rememberProbedLike(video.id);
        sendSyncEvent('LIKE', { videoId: video.id, ...video, src: 'state_probe' });
    }
}

/** Parse "MM:SS" / "HH:MM:SS" / "1:02:03" into seconds. */
function parseDurationText(text) {
    const parts = (text || '').trim().split(':').map(Number);
    if (parts.some(isNaN)) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
}

/**
 * Scrape the visible rows of the Liked Videos playlist (/playlist?list=LL).
 * YouTube only renders a window of the list, so the caller may need to scroll;
 * what is rendered is what we return.
 */
function scrapeLikedVideosPlaylistPage() {
    const videos = [];
    const renderers = document.querySelectorAll('ytd-playlist-video-renderer');
    renderers.forEach(renderer => {
        const link = renderer.querySelector('a#video-title[href*="v="]');
        if (!link) return;
        const m = (link.getAttribute('href') || '').match(/[?&]v=([\w-]{5,})/);
        if (!m) return;
        const id = m[1];

        const titleEl = renderer.querySelector('#video-title');
        const title = titleEl ? titleEl.textContent.trim() : '';
        const channelEl = renderer.querySelector('ytd-channel-name a, #channel-name #text');
        const channelName = channelEl ? channelEl.textContent.trim() : '';
        const durationEl = renderer.querySelector('ytd-thumbnail-overlay-time-status-renderer #text');
        const duration = parseDurationText(durationEl ? durationEl.textContent : '');

        videos.push({
            id,
            title,
            channelName,
            duration,
            isTopicChannel: / - Topic$/i.test(channelName),
            thumbnailUrl: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
            src: 'll_playlist'
        });
    });
    return videos;
}

function isLikedPlaylistPage() {
    return window.location.pathname === '/playlist' &&
        new URLSearchParams(window.location.search).get('list') === 'LL';
}

function syncLikedPlaylistPage() {
    const videos = scrapeLikedVideosPlaylistPage();
    if (videos.length > 0) sendSyncEvent('LIKED_SYNC_BATCH', { videos });
    return videos.length;
}

function scheduleLikedPlaylistScrape(attemptsLeft = 4, delayMs = 1500) {
    setTimeout(() => {
        if (!isLikedPlaylistPage()) return;
        const count = syncLikedPlaylistPage();
        if (count === 0 && attemptsLeft > 1) {
            scheduleLikedPlaylistScrape(attemptsLeft - 1, 1500);
        }
    }, delayMs);
}

// The popup asks for a scrape of the open Liked Videos playlist page.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'WG_SCRAPE_LIKED_PLAYLIST') {
        const count = syncLikedPlaylistPage();
        sendResponse({ ok: true, count });
    }
});

let _refreshVideoWatchTracker = null;

function detectWatchLikeDislike(target) {
    if (target.closest('like-button-view-model')) return 'like';
    if (target.closest('dislike-button-view-model')) return 'dislike';

    const ariaBtn = target.closest('button[aria-label], yt-icon-button[aria-label]');
    if (ariaBtn) {
        const aria = (ariaBtn.getAttribute('aria-label') || '').toLowerCase();
        if (aria.includes('dislike this video')) return 'dislike';
        if (aria.includes('like this video')) return 'like';
    }

    const segmented = target.closest('segmented-like-dislike-button-view-model, ytd-segmented-like-dislike-button-renderer');
    if (segmented) {
        const btnViewModels = Array.from(segmented.querySelectorAll('yt-button-view-model'));
        const targetVM = target.closest('yt-button-view-model');
        if (btnViewModels.length >= 2 && targetVM) {
            if (targetVM === btnViewModels[0]) return 'like';
            if (targetVM === btnViewModels[1]) return 'dislike';
        }
    }

    if ((window.location.hostname || '').includes('music.youtube.com')) {
        const ytmBtn = target.closest(
            'ytmusic-like-button-renderer #button-shape-like button, ' +
            'ytmusic-like-button-renderer button[aria-label*="like" i]'
        );
        if (ytmBtn) {
            const aria = (ytmBtn.getAttribute('aria-label') || '').toLowerCase();
            return (aria.includes('dislike') || target.closest('ytmusic-like-button-renderer #button-shape-dislike')) ? 'dislike' : 'like';
        }
    }
    return null;
}

function handleWatchLikeDislikeClick(target, kind) {
    const isLike = kind === 'like';
    const vmSelector = isLike ? 'like-button-view-model' : 'dislike-button-view-model';
    const ytmSelector = isLike
        ? 'ytmusic-like-button-renderer #button-shape-like button'
        : 'ytmusic-like-button-renderer #button-shape-dislike button';
    const clickedVM = target.closest(vmSelector);
    const clickedBtn = target.closest('button');
    setTimeout(() => {
        const btn = (clickedVM && clickedVM.isConnected && clickedVM.querySelector('button'))
            || (clickedBtn && clickedBtn.isConnected && clickedBtn)
            || document.querySelector(`ytd-watch-metadata ${vmSelector} button, ${vmSelector} button, ${ytmSelector}`);
        const isSelected = btn
            ? (btn.getAttribute('aria-pressed') === 'true' || btn.classList.contains('yt-spec-button-shape-next--selected'))
            : true;
        const action = isLike ? (isSelected ? 'LIKE' : 'UNLIKE') : (isSelected ? 'DISLIKE' : 'UNDISLIKE');
        wgLog(`[Wallgarden Sync] ${action}`);
        sendSyncEvent(action, scrapeVideoMetadata());
    }, 250);
}

function startWatchClickObserver() {
    const isSubscribeElement = (el) => {
        if (!el || !el.tagName) return false;
        const tag = el.tagName.toLowerCase();
        return tag === 'yt-subscribe-button-view-model' || tag === 'ytd-subscribe-button-renderer';
    };
    const isPlaylistSaveElement = (el) => {
        if (!el || !el.tagName) return false;
        const tag = el.tagName.toLowerCase();
        if (tag === 'ytd-menu-service-item-renderer' && el.querySelector && el.querySelector('yt-icon.ytd-playlist-add-icon')) return true;
        if (tag === 'yt-button-view-model') {
            const pathEl = el.querySelector('svg path');
            if (pathEl && (pathEl.getAttribute('d') || '').includes('M14,10H2v2h12V10z')) return true;
        }
        return false;
    };

    document.addEventListener('click', (e) => {
        if (e.target.closest('.wg-block-menu-item')) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (WG_DEBUG) {
            wgLog("[Wallgarden Sync] Clicked path:", path.map(el => el.tagName ? el.tagName.toLowerCase() : '').filter(Boolean));
        }
        const likeKind = detectWatchLikeDislike(e.target);
        if (likeKind) {
            handleWatchLikeDislikeClick(e.target, likeKind);
            return;
        }
        const hasSub = path.some(isSubscribeElement) || !!e.target.closest('yt-subscribe-button-view-model button, ytd-subscribe-button-renderer button');
        if (hasSub) {
            wgLog("[Wallgarden Sync] SUBSCRIBE clicked");
            sendSyncEvent('SUBSCRIBE', scrapeVideoMetadata());
            return;
        }
        const hasPlaylist = path.some(isPlaylistSaveElement) || !!e.target.closest('ytd-menu-popup-renderer ytd-menu-service-item-renderer:has(yt-icon.ytd-playlist-add-icon)');
        if (hasPlaylist) {
            pendingSaveContext = getActionContext(!!e.target.closest('ytd-watch-metadata'));
            wgLog("[Wallgarden Sync] Save dialog opening for:", pendingSaveContext);
        }
    }, true);
}

function isAdPlaying(videoEl) {
    const player = videoEl && videoEl.closest && videoEl.closest('.html5-video-player');
    if (!player || !player.classList) return false;
    return player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
}

function startVideoWatchTracker() {
    let trackedVideoEl = null;
    let watchedListeners = null;
    let watchedSynced = false;

    const detachTrackedVideo = () => {
        if (trackedVideoEl && watchedListeners) {
            trackedVideoEl.removeEventListener('ended', watchedListeners.ended);
            trackedVideoEl.removeEventListener('timeupdate', watchedListeners.timeupdate);
            trackedVideoEl.removeEventListener('loadeddata', watchedListeners.loadeddata);
        }
        watchedListeners = null;
    };
    const markWatched = (sourceEl, observedVideoId) => {
        if (sourceEl !== trackedVideoEl || watchedSynced) return;
        if (isAdPlaying(sourceEl)) return;
        const currentVideoId = getVideoIdFromUrl() || '';
        if (!currentVideoId || (observedVideoId && currentVideoId !== observedVideoId)) return;
        sendSyncEvent('WATCHED', { videoId: currentVideoId });
        watchedSynced = true;
    };
    const refreshVideoWatchTracker = () => {
        const videoEl = document.querySelector('video.html5-main-video');
        const currentVideoId = getVideoIdFromUrl() || '';
        if (!videoEl) {
            detachTrackedVideo();
            trackedVideoEl = null;
            watchedSynced = false;
            return;
        }
        if (videoEl === trackedVideoEl) return;
        detachTrackedVideo();
        trackedVideoEl = videoEl;
        watchedSynced = false;

        let observedVideoId = currentVideoId;
        watchedListeners = {
            ended: () => markWatched(videoEl, observedVideoId),
            timeupdate: () => {
                if (isAdPlaying(videoEl)) return;
                if (!watchedSynced && videoEl.duration > 0 && videoEl.currentTime / videoEl.duration > 0.9) {
                    markWatched(videoEl, observedVideoId);
                }
            },
            loadeddata: () => {
                if (videoEl !== trackedVideoEl) return;
                watchedSynced = false;
                const latestVideoId = getVideoIdFromUrl() || '';
                if (latestVideoId) observedVideoId = latestVideoId;
            }
        };
        videoEl.addEventListener('ended', watchedListeners.ended);
        videoEl.addEventListener('timeupdate', watchedListeners.timeupdate);
        videoEl.addEventListener('loadeddata', watchedListeners.loadeddata);
    };
    _refreshVideoWatchTracker = refreshVideoWatchTracker;
    refreshVideoWatchTracker();
    // Lightweight fallback check (early-returns in O(1) when element is unchanged)
    // alongside yt-navigate-finish and unified observer hooks.
    setInterval(refreshVideoWatchTracker, 5000);
}

function startSyncObservers() {
    startVideoWatchTracker();
    startWatchClickObserver();
    startFypAvoidanceTracker();
    setTimeout(probeInitialWatchPageLikeState, 1500);
    if (isLikedPlaylistPage()) {
        scheduleLikedPlaylistScrape();
    }
}

// ── FYP / Recommendation Feed Avoidance Tracker ──
const _seenFypCards = new Map();
// Terminal decisions (clicked or already flushed as avoided) survive pruning of
// _seenFypCards: a card still mounted or revisited must not be re-tracked as
// unclicked and re-sent as FYP_AVOID_BATCH. Capped FIFO to stay bounded.
const _fypTerminalVideos = new Set();
const FYP_TERMINAL_CAP = 2000;
let _fypObserver = null;

function rememberFypTerminal(videoId) {
    if (!videoId || _fypTerminalVideos.has(videoId)) return;
    _fypTerminalVideos.add(videoId);
    if (_fypTerminalVideos.size > FYP_TERMINAL_CAP) {
        _fypTerminalVideos.delete(_fypTerminalVideos.values().next().value);
    }
}

function isFypEligibleCard(card) {
    if (!card) return false;
    const path = window.location.pathname;
    if (path === '/') return true;
    if (path.startsWith('/watch')) {
        return !!(card.closest && card.closest('#related'));
    }
    return false;
}

function observeFypCardElements(cards) {
    if (!_fypObserver || !cards) return;
    cards.forEach(card => {
        if (!card || !card.dataset || card.dataset.wgFypObserved) return;
        if (!isFypEligibleCard(card)) return;
        const link = card.querySelector && card.querySelector('a#thumbnail, a#video-title-link, a[href*="/watch?v="]');
        if (!link || !/[?&]v=[a-zA-Z0-9_-]{11}/.test(link.getAttribute('href') || '')) return;
        card.dataset.wgFypObserved = 'true';
        _fypObserver.observe(card);
    });
}

function startFypAvoidanceTracker() {
    if (_fypObserver) {
        _fypObserver.disconnect();
    }

    _fypObserver = new IntersectionObserver((entries) => {
        const now = Date.now();
        entries.forEach(entry => {
            if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
                const card = entry.target;
                if (!isFypEligibleCard(card)) return;
                const link = card.querySelector('a#thumbnail, a#video-title-link, a[href*="/watch?v="]');
                if (!link) return;
                const m = (link.getAttribute('href') || '').match(/[?&]v=([a-zA-Z0-9_-]{11})/);
                if (!m) return;
                const videoId = m[1];

                if (_fypTerminalVideos.has(videoId)) return;

                if (!_seenFypCards.has(videoId)) {
                    const titleEl = card.querySelector('#video-title, #title, h3 a, a[title]');
                    const channelEl = card.querySelector(WG_CARD_CHANNEL_SELECTOR);
                    _seenFypCards.set(videoId, {
                        videoId,
                        title: titleEl ? (titleEl.textContent || titleEl.getAttribute?.('title') || '').trim() : '',
                        channelName: channelEl ? channelEl.textContent.trim() : '',
                        seenAt: now,
                        clicked: false,
                        sent: false
                    });

                    // Capture-phase click + middle-click (auxclick) so YouTube's
                    // handlers cannot stop propagation before we record engagement.
                    const markClicked = () => {
                        const rec = _seenFypCards.get(videoId);
                        if (rec) rec.clicked = true;
                        rememberFypTerminal(videoId);
                    };
                    card.addEventListener('click', markClicked, { once: true, capture: true });
                    card.addEventListener('auxclick', markClicked, { once: true, capture: true });
                }
            }
        });
    }, {
        threshold: 0.5
    });

    const observeCards = () => {
        const cards = document.querySelectorAll(WG_VIDEO_CARD_SELECTORS);
        observeFypCardElements(cards);
    };

    observeCards();

    // Flush unclicked suggestions that have been observed for >= 15 seconds
    const flushUnclicked = () => {
        const now = Date.now();
        const unclicked = [];
        for (const [vid, card] of _seenFypCards.entries()) {
            if (!card.clicked && !card.sent && (now - card.seenAt) >= 15000) {
                card.sent = true;
                rememberFypTerminal(vid);
                unclicked.push({
                    videoId: card.videoId,
                    title: card.title,
                    channelName: card.channelName,
                    t: card.seenAt
                });
            }
        }
        if (unclicked.length > 0) {
            console.log(`[Wallgarden FYP] Flushing ${unclicked.length} unclicked suggestions to avoid:`, unclicked);
            sendSyncEvent('FYP_AVOID_BATCH', { items: unclicked });
        }
        // Prune old terminal records so the map stays bounded on long sessions.
        const PRUNE_AFTER_MS = 10 * 60 * 1000;
        for (const [videoId, card] of _seenFypCards) {
            if ((card.sent || card.clicked) && (now - card.seenAt) >= PRUNE_AFTER_MS) {
                _seenFypCards.delete(videoId);
            }
        }
    };

    setInterval(flushUnclicked, 25000);
    window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushUnclicked();
    });
    window.addEventListener('pagehide', flushUnclicked);
}

// ============================================================
//  WALLGARDEN: On-page Save button + playlist picker (Phase 1/2)
// ============================================================

/** Lightweight transient toast on the YouTube page itself. */
function wgToast(message) {
    let container = document.getElementById('wg-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'wg-toast-container';
        container.style.cssText = `
            position: fixed; bottom: 24px; right: 24px; z-index: 999999;
            display: flex; flex-direction: column; gap: 8px; align-items: flex-end;
            pointer-events: none;
        `;
        document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.textContent = message;
    toast.style.cssText = `
        background: #0f1a12; color: #d7f5df; padding: 10px 16px;
        border: 1px solid #2e7d46; border-radius: 10px; font-size: 13px;
        font-family: "Roboto", Arial, sans-serif; box-shadow: 0 6px 20px rgba(0,0,0,0.4);
        opacity: 0; transform: translateY(8px); transition: opacity .2s ease, transform .2s ease;
    `;
    container.appendChild(toast);
    requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0)';
    });
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(8px)';
        setTimeout(() => toast.remove(), 250);
    }, 2600);
}

/**
 * Fire a WALLGARDEN_SAVE sync event for the given context. `playlist` is
 * optional { id, name }; when omitted the dashboard files it into the
 * watchlist/queue. Optimistically marks the video saved locally so the
 * button reflects it immediately, even before the dashboard tab confirms.
 */
function sendSaveEvent(ctx, playlist) {
    if (!ctx || !ctx.videoId) {
        wgToast('🌿 Could not read this video');
        return;
    }
    rememberFypTerminal(ctx.videoId);
    const fypRec = _seenFypCards.get(ctx.videoId);
    if (fypRec) fypRec.clicked = true;

    const payload = { ...ctx };
    if (playlist) {
        payload.playlistId = playlist.id;
        payload.playlistName = playlist.name;
    }
    sendSyncEvent('WALLGARDEN_SAVE', payload);
    appState.savedVideoIds.add(ctx.videoId);
    refreshWatchButtonState();
    refreshFeedSaveBadges();
    wgToast(playlist
        ? `🌿 Saved to "${playlist.name}"`
        : '🌿 Saved to Wallgarden watchlist');
}

let wgSaveMenuEl = null;

function closeSaveMenu() {
    if (wgSaveMenuEl) {
        wgSaveMenuEl.remove();
        wgSaveMenuEl = null;
        document.removeEventListener('click', onSaveMenuOutsideClick, true);
    }
}

function onSaveMenuOutsideClick(e) {
    if (wgSaveMenuEl && !wgSaveMenuEl.contains(e.target) && !e.target.closest('.wg-save-wrap')) {
        closeSaveMenu();
    }
}

/** Build & show the destination picker anchored under the caret button. */
function openSaveMenu(anchorBtn) {
    closeSaveMenu();
    const ctx = getActionContext(true);
    const rect = anchorBtn.getBoundingClientRect();

    const menu = document.createElement('div');
    menu.className = 'wg-save-menu';
    menu.style.cssText = `
        position: fixed; z-index: 999999;
        top: ${Math.round(rect.bottom + 6)}px; left: ${Math.round(rect.right - 260)}px;
        width: 260px; max-height: 360px; overflow-y: auto;
        background: #212121; color: #f1f1f1; border: 1px solid rgba(255,255,255,0.12);
        border-radius: 12px; padding: 6px; box-shadow: 0 8px 24px rgba(0,0,0,0.5);
        font-family: "Roboto", Arial, sans-serif; font-size: 14px;
    `;

    const makeRow = ({ icon, label, count, onClick, color }) => {
        const row = document.createElement('div');
        row.setAttribute('role', 'menuitem');
        row.style.cssText = `
            display: flex; align-items: center; gap: 10px; padding: 9px 12px;
            border-radius: 8px; cursor: pointer; white-space: nowrap;
            ${color ? `color: ${color};` : ''}
        `;
        const iconEl = document.createElement('span');
        iconEl.style.fontSize = '16px';
        iconEl.textContent = icon;
        const labelEl = document.createElement('span');
        labelEl.textContent = label;
        if (count !== undefined) {
            labelEl.style.cssText = 'flex:1; overflow:hidden; text-overflow:ellipsis;';
        }
        row.append(iconEl, labelEl);
        if (count !== undefined) {
            const countEl = document.createElement('span');
            countEl.style.cssText = 'opacity:.5; font-size:12px;';
            countEl.textContent = String(count);
            row.appendChild(countEl);
        }
        row.addEventListener('mouseenter', () => { row.style.background = 'rgba(255,255,255,0.1)'; });
        row.addEventListener('mouseleave', () => { row.style.background = ''; });
        row.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            onClick();
            closeSaveMenu();
        });
        return row;
    };

    // Quick save to watchlist
    menu.appendChild(makeRow({
        icon: '⏳',
        label: 'Save to Watchlist',
        onClick: () => sendSaveEvent(ctx)
    }));

    // Real playlists mirrored from the dashboard
    if (appState.playlists.length) {
        const hdr = document.createElement('div');
        hdr.textContent = 'Playlists';
        hdr.style.cssText = 'padding: 8px 12px 4px; font-size: 11px; text-transform: uppercase; letter-spacing: .5px; opacity: .6;';
        menu.appendChild(hdr);
        appState.playlists.forEach(pl => {
            menu.appendChild(makeRow({
                icon: '🎵',
                label: String(pl.name || ''),
                count: Math.max(0, Number(pl.count) || 0),
                onClick: () => sendSaveEvent(ctx, pl)
            }));
        });
    } else {
        const note = document.createElement('div');
        note.textContent = 'Open the dashboard to create playlists';
        note.style.cssText = 'padding: 8px 12px; font-size: 12px; opacity: .5;';
        menu.appendChild(note);
    }

    // Separator + open dashboard
    const sep = document.createElement('div');
    sep.style.cssText = 'height:1px; background:rgba(255,255,255,0.1); margin:6px 4px;';
    menu.appendChild(sep);
    menu.appendChild(makeRow({
        icon: '🌿',
        label: 'Open Wallgarden dashboard ↗',
        onClick: () => window.open(WG_DASHBOARD_URL, '_blank'),
        color: '#8bd5a0'
    }));

    document.body.appendChild(menu);
    wgSaveMenuEl = menu;
    setTimeout(() => document.addEventListener('click', onSaveMenuOutsideClick, true), 0);
}

/** Basic attribute-safe escaping for interpolated dashboard strings. */
function escapeAttr(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Update the watch-page button's label/state to reflect saved status. */
function refreshWatchButtonState() {
    const wrap = document.querySelector('.wg-save-wrap');
    if (!wrap) return;
    const main = wrap.querySelector('.wg-save-main');
    if (!main) return;
    const videoId = getVideoIdFromUrl();
    const saved = !!(videoId && appState.savedVideoIds.has(videoId));
    const nextLabel = saved ? 'Saved' : 'Save';
    const nextIcon = saved ? '✓' : '🌿';
    const nextBg = saved ? 'rgba(46,125,70,0.35)' : 'rgba(255,255,255,0.1)';
    const labelEl = main.querySelector('.wg-save-label');
    const iconEl = wrap.querySelector('.wg-save-icon');
    if (labelEl && labelEl.textContent !== nextLabel) labelEl.textContent = nextLabel;
    if (iconEl && iconEl.textContent !== nextIcon) iconEl.textContent = nextIcon;
    if (main.style.background !== nextBg) main.style.background = nextBg;
}

/** Inject the split "Save to Wallgarden" pill next to the Subscribe button. */
function ensureWatchPageButton() {
    if (getVideoIdFromUrl() == null || !location.pathname.startsWith('/watch')) {
        // Not on a standard watch page — nothing to anchor to
        return;
    }
    if (document.querySelector('.wg-save-wrap')) {
        refreshWatchButtonState();
        return;
    }
    const owner = document.querySelector('ytd-watch-metadata #owner');
    if (!owner) return;
    const subscribe = owner.querySelector('#subscribe-button, ytd-subscribe-button-renderer');

    const wrap = document.createElement('div');
    wrap.className = 'wg-save-wrap';
    wrap.style.cssText = `
        display: inline-flex; align-items: stretch; margin-left: 8px;
        border-radius: 18px; overflow: hidden; vertical-align: middle;
        font-family: "Roboto", Arial, sans-serif;
    `;

    const main = document.createElement('button');
    main.className = 'wg-save-main';
    main.title = 'Save this video to Wallgarden watchlist';
    main.style.cssText = `
        display: inline-flex; align-items: center; gap: 8px;
        background: rgba(255,255,255,0.1); color: var(--yt-spec-text-primary, #f1f1f1);
        border: none; cursor: pointer; height: 36px; padding: 0 14px 0 14px;
        font-size: 14px; font-weight: 500; line-height: 36px;
    `;
    main.innerHTML = `<span class="wg-save-icon" style="font-size:15px;">🌿</span><span class="wg-save-label">Save</span>`;

    const caret = document.createElement('button');
    caret.className = 'wg-save-caret';
    caret.title = 'Choose a playlist / open dashboard';
    caret.style.cssText = `
        background: rgba(255,255,255,0.1); color: var(--yt-spec-text-primary, #f1f1f1);
        border: none; border-left: 1px solid rgba(0,0,0,0.25); cursor: pointer;
        height: 36px; padding: 0 10px; font-size: 11px;
    `;
    caret.textContent = '▾';

    [main, caret].forEach(b => {
        b.addEventListener('mouseenter', () => b.style.filter = 'brightness(1.25)');
        b.addEventListener('mouseleave', () => b.style.filter = '');
    });

    main.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        sendSaveEvent(getActionContext(true));
    });
    caret.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (wgSaveMenuEl) closeSaveMenu();
        else openSaveMenu(caret);
    });

    wrap.appendChild(main);
    wrap.appendChild(caret);

    if (subscribe && subscribe.parentElement) {
        subscribe.insertAdjacentElement('afterend', wrap);
    } else {
        owner.appendChild(wrap);
    }
    refreshWatchButtonState();
    console.log('[Wallgarden] Injected Save button on watch page');
}

/**
 * Watch-page button re-injection is handled by the unified DOM observer.
 */
function startWatchButtonWatcher() {
    ensureWatchPageButton();
}

// ── Feed card quick-save + "already saved" badges (Phase 3) ──

/** Small ＋ quick-save icon on feed/search/sidebar cards, shown on hover. */
function injectInlineSaveIcon(videoEl, meta) {
    if (!meta || !meta.videoId) return;
    const existing = videoEl.querySelector('.wg-inline-save');
    if (existing) {
        existing.textContent = appState.savedVideoIds.has(meta.videoId) ? '🌿' : '＋';
        return;
    }

    const menuRenderer = findCardMenuRenderer(videoEl);
    if (!menuRenderer) return;

    const btn = document.createElement('button');
    btn.className = 'wg-inline-save';
    btn.textContent = appState.savedVideoIds.has(meta.videoId) ? '🌿' : '＋';
    btn.title = 'Save to Wallgarden';
    btn.style.cssText = `
        background: none; border: none; cursor: pointer;
        font-size: 15px; padding: 4px 6px; margin-right: 2px;
        opacity: 0; transform: scale(0.7);
        transition: opacity 0.25s ease, transform 0.25s ease;
        border-radius: 50%; line-height: 1; pointer-events: none;
    `;

    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const liveMeta = scrapeCardMetadata(videoEl) || meta;
        sendSaveEvent(liveMeta);
        btn.textContent = '🌿';
    });

    attachCardHoverReveal(btn, videoEl);

    menuRenderer.style.display = 'flex';
    menuRenderer.style.alignItems = 'center';
    menuRenderer.insertBefore(btn, menuRenderer.firstChild);
}

/** Re-mark saved/unsaved feed cards after appState changes or card recycling. */
function refreshFeedSaveBadges() {
    document.querySelectorAll('.wg-inline-save').forEach(btn => {
        const card = btn.closest(WG_VIDEO_CARD_SELECTORS);
        if (!card) return;
        const meta = scrapeCardMetadata(card);
        const saved = !!(meta && appState.savedVideoIds.has(meta.videoId));
        btn.textContent = saved ? '🌿' : '＋';
    });
}

// Start sync observers
startSyncObservers();
