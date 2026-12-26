// All setting keys that map to checkbox IDs in the popup
const SETTING_KEYS = [
    // Smart Blocklist
    'enableSmartBlock',
    // Homepage
    'blockShorts', 'blockBreakingNews', 'blockTrending', 'blockCommunityPosts',
    'blockPeopleAlsoWatched', 'blockAds', 'blockMoviesShows',
    // Watch Page
    'blockMerch', 'blockDonations', 'blockShortsRemix', 'blockChatReplay',
    'blockInfoCards', 'blockClipThanks',
    // Global
    'blockPremiumUpsell', 'blockNotifPopup', 'blockMusicUpsell',
    // Heuristics
    'blockAllCaps', 'blockPunctuation',
    // Collapsible panels (fold away, don't delete)
    'collapseChat', 'collapseRelated', 'collapseComments',
    // Comment filter (hide in place, always reversible)
    'filterComments', 'commentAuditMode'
];

const WG_DASHBOARD_URL = "http://10.0.0.16:8007";
const LIKED_PLAYLIST_URL = 'https://www.youtube.com/playlist?list=LL';

/** Fresh blocklist shape shared by every read-modify-write path. */
function defaultBlocklist() {
    return { channels: [], keywords: {}, rejectionLog: [] };
}

/**
 * Coerce a stored blocklist into the shape the popup renders, preserving any
 * extra fields from newer content-script versions.
 */
function normalizeBlocklist(raw) {
    const bl = (raw && typeof raw === 'object') ? { ...raw } : {};
    bl.channels = Array.isArray(bl.channels) ? bl.channels : [];
    bl.keywords = (bl.keywords && typeof bl.keywords === 'object' && !Array.isArray(bl.keywords))
        ? bl.keywords
        : {};
    bl.rejectionLog = Array.isArray(bl.rejectionLog) ? bl.rejectionLog : [];
    return bl;
}

document.addEventListener('DOMContentLoaded', () => {
    const saveBtn = document.getElementById('saveBtn');
    const saveStatus = document.getElementById('saveStatus');
    const exportBtn = document.getElementById('exportBtn');
    const clearBtn = document.getElementById('clearBtn');
    const addChannelBtn = document.getElementById('addChannelBtn');
    const addChannelInput = document.getElementById('addChannelInput');
    const openDashboardBtn = document.getElementById('openDashboardBtn');

    /** Show a transient message in the status line, cleared after `ms`. */
    function flashStatus(message, ms) {
        saveStatus.textContent = message;
        setTimeout(() => { saveStatus.textContent = ''; }, ms);
    }

    // Dashboard sync panel
    openDashboardBtn.addEventListener('click', () => {
        chrome.tabs.create({ url: WG_DASHBOARD_URL });
    });

    // Liked Videos playlist → sync service → music player. If a YouTube tab is
    // already showing the LL playlist we scrape it in place (it is the only page
    // where YouTube renders the liked rows); otherwise open it and let the
    // content script's on-load auto-scrape do the work.
    const syncMusicLikesBtn = document.getElementById('syncMusicLikesBtn');
    syncMusicLikesBtn.addEventListener('click', () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = tabs && tabs[0];
            const url = tab && tab.url ? tab.url : '';
            let onLikedPlaylist = false;
            if (url) {
                try {
                    const parsed = new URL(url);
                    onLikedPlaylist = (parsed.hostname === 'www.youtube.com' || parsed.hostname === 'youtube.com') &&
                        parsed.pathname === '/playlist' &&
                        parsed.searchParams.get('list') === 'LL';
                } catch {
                    onLikedPlaylist = false;
                }
            }

            if (onLikedPlaylist && tab.id !== undefined) {
                chrome.tabs.sendMessage(tab.id, { type: 'WG_SCRAPE_LIKED_PLAYLIST' }, (scrapeReply) => {
                    if (chrome.runtime.lastError || !scrapeReply || !scrapeReply.ok) {
                        flashStatus('⚠️ Could not read this page — reload it and retry', 2500);
                    } else {
                        flashStatus(`✓ Synced ${scrapeReply.count} liked video${scrapeReply.count === 1 ? '' : 's'}`, 2500);
                    }
                });
            } else {
                chrome.tabs.create({ url: LIKED_PLAYLIST_URL });
                flashStatus('Opened your Liked Videos — syncing…', 2500);
            }
        });
    });

    function renderSyncStatus(syncStorage) {
        const stored = syncStorage || {};
        const appStateData = stored.wg_app_state || {};
        const pending = stored.wg_pending_sync || [];
        const playlists = appStateData.playlists || [];
        const savedCount = (appStateData.savedVideoIds || []).length;

        const statQueue = document.getElementById('statQueue');
        const statPlaylists = document.getElementById('statPlaylists');
        const statPending = document.getElementById('statPending');

        statQueue.textContent = `${savedCount} saved video${savedCount === 1 ? '' : 's'}`;
        statPlaylists.textContent = `${playlists.length} playlist${playlists.length === 1 ? '' : 's'}`;
        statPending.textContent = pending.length > 0
            ? `⏳ ${pending.length} event${pending.length === 1 ? '' : 's'} waiting for dashboard`
            : '✓ All synced';
    }

    // Keep the dashboard stats live while the popup stays open (the background
    // worker drains wg_pending_sync as events land).
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.wg_app_state || changes.wg_pending_sync) {
            chrome.storage.local.get(['wg_app_state', 'wg_pending_sync'], renderSyncStatus);
        }
    });

    chrome.storage.local.get(['wg_app_state', 'wg_pending_sync'], renderSyncStatus);

    // Manual add channel
    function addChannelFromInput() {
        const name = addChannelInput.value.trim();
        if (!name) return;
        chrome.storage.local.get('blocklist', (stored) => {
            const bl = normalizeBlocklist(stored.blocklist);
            const lower = name.toLowerCase();
            if (!bl.channels.includes(lower)) {
                bl.channels.push(lower);
                chrome.storage.local.set({ blocklist: bl }, () => {
                    renderBlocklist(bl);
                    addChannelInput.value = '';
                });
            } else {
                addChannelInput.value = '';
                flashStatus('Already blocked!', 1500);
            }
        });
    }

    addChannelBtn.addEventListener('click', addChannelFromInput);
    addChannelInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') addChannelFromInput();
    });

    // Load existing settings
    chrome.storage.local.get([...SETTING_KEYS, 'blocklist'], (stored) => {
        SETTING_KEYS.forEach(key => {
            const checkbox = document.getElementById(key);
            if (checkbox && stored[key] !== undefined) checkbox.checked = stored[key];
        });

        // Render blocklist
        renderBlocklist(stored.blocklist);
        // Counts read the checkboxes, so they must run after the values land.
        refreshSectionCounts();
    });

    initCollapsibleSections();

    // Save settings
    saveBtn.addEventListener('click', () => {
        const payload = {};
        SETTING_KEYS.forEach(key => {
            const checkbox = document.getElementById(key);
            if (checkbox) payload[key] = checkbox.checked;
        });

        chrome.storage.local.set(payload, () => {
            flashStatus('✓ Settings saved!', 2000);
        });
    });

    // Keep the collapsed-header counts honest as toggles are flipped.
    document.querySelector('.scroll-area')?.addEventListener('change', e => {
        if (e.target.matches('input[type="checkbox"]')) refreshSectionCounts();
    });

    // Export blocklist as JSON
    exportBtn.addEventListener('click', () => {
        chrome.storage.local.get('blocklist', (stored) => {
            const blob = new Blob([JSON.stringify(stored.blocklist || {}, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'wallgarden-blocklist.json';
            a.click();
            URL.revokeObjectURL(url);
        });
    });

    // Clear all blocklist data
    clearBtn.addEventListener('click', () => {
        if (confirm('Clear all blocked channels and learned keywords? This cannot be undone.')) {
            const empty = defaultBlocklist();
            chrome.storage.local.set({ blocklist: empty }, () => {
                renderBlocklist(empty);
                flashStatus('✓ Blocklist cleared!', 2000);
            });
        }
    });

    // Forget the comments the user hand-cleared in audit mode. Safe to do at
    // any time: they simply get re-classified on the next page load.
    document.getElementById('clearCommentAllowlist')?.addEventListener('click', () => {
        chrome.storage.local.set({ commentAllowlist: [] }, () => {
            flashStatus('✓ Cleared "not spam" decisions', 2000);
        });
    });
});

// Sections are collapsed by default so every heading fits on one screen — the
// old flat layout ran past the bottom of the popup and the last sections were
// unreachable. Open state is remembered per section.
const OPEN_SECTIONS_KEY = 'popupOpenSections';

function initCollapsibleSections() {
    const sections = [...document.querySelectorAll('.section[data-sec]')];
    chrome.storage.local.get([OPEN_SECTIONS_KEY], (stored) => {
        const open = new Set(stored[OPEN_SECTIONS_KEY] || []);
        sections.forEach(s => { s.open = open.has(s.dataset.sec); });
    });
    sections.forEach(s => {
        s.addEventListener('toggle', () => {
            const open = sections.filter(section => section.open).map(section => section.dataset.sec);
            chrome.storage.local.set({ [OPEN_SECTIONS_KEY]: open });
        });
    });
}

/**
 * Badge each collapsed header with how many of its toggles are on, so a shut
 * section still reports its state without being opened.
 */
function refreshSectionCounts() {
    document.querySelectorAll('.section[data-sec]').forEach(section => {
        const boxes = [...section.querySelectorAll('input[type="checkbox"]')];
        const summary = section.querySelector(':scope > summary');
        if (!summary) return;

        let badge = summary.querySelector('.count');
        if (!boxes.length) { badge?.remove(); return; }
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'count';
            // Ahead of the chevron, which is a ::after on the summary itself.
            summary.appendChild(badge);
        }
        const on = boxes.filter(b => b.checked).length;
        badge.textContent = `${on}/${boxes.length}`;
        badge.classList.toggle('none', on === 0);
    });
}

/**
 * Render the blocked channels list and stats in the popup
 */
function renderBlocklist(blocklist) {
    const listEl = document.getElementById('blockedChannelsList');
    const statChannels = document.getElementById('statChannels');
    const statKeywords = document.getElementById('statKeywords');
    const bl = normalizeBlocklist(blocklist);

    // Update stats
    statChannels.textContent = `${bl.channels.length} channels blocked`;
    const kwCount = Object.keys(bl.keywords).length;
    statKeywords.textContent = `${kwCount} keywords tracked`;

    // Render channel list
    listEl.innerHTML = '';

    if (bl.channels.length === 0) {
        listEl.innerHTML = '<div class="empty-state">No channels blocked yet. Use YouTube\'s "Don\'t recommend channel" to start learning.</div>';
        return;
    }

    bl.channels.forEach(channel => {
        const row = document.createElement('div');
        row.className = 'blocked-item';

        const name = document.createElement('span');
        name.textContent = channel;

        const removeBtn = document.createElement('button');
        removeBtn.className = 'remove-btn';
        removeBtn.textContent = '✕';
        removeBtn.title = 'Unblock this channel';
        removeBtn.addEventListener('click', () => {
            removeChannel(channel);
        });

        row.appendChild(name);
        row.appendChild(removeBtn);
        listEl.appendChild(row);
    });
}

/**
 * Remove a single channel from the blocklist
 */
function removeChannel(channelName) {
    chrome.storage.local.get('blocklist', (stored) => {
        const bl = normalizeBlocklist(stored.blocklist);
        bl.channels = bl.channels.filter(c => c !== channelName);
        chrome.storage.local.set({ blocklist: bl }, () => {
            renderBlocklist(bl);
        });
    });
}
