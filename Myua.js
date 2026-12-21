(function () {
    'use strict';

    // Захист від повторного завантаження
    if (window.myua_lampa_plugin) return;
    window.myua_lampa_plugin = true;

    var PLUGIN_ID = 'myua_online';
    var PLUGIN_NAME = 'MyUA';
    var PLUGIN_VERSION = '1.4.0';
    var STORAGE_PREFIX = 'myua_';

    // Необов'язковий власний проксі (залиште порожнім для прямого доступу)
    var DEFAULT_PROXY = '';


    // Реєстр джерел (фільми, серіали, торенти)
    var DEFAULT_SOURCES = [
        {
            id: 'uakino',
            name: 'UAKino',
            host: 'https://uakino.best',
            enabled: true,
            torrents: true
        },
        {
            id: 'uaserials',
            name: 'UASerials',
            host: 'https://uaserials.my',
            enabled: true
        },
        {
            id: 'uaflix',
            name: 'UAFlix',
            host: 'https://uafix.net',
            enabled: true,
            needsAccountOnTV: true
        },
        {
            id: 'eneyida',
            name: 'Eneyida',
            host: 'https://eneyida.tv',
            enabled: true
        },
        {
            id: 'uafilm',
            name: 'UAFilm',
            host: 'https://klonua.com',
            enabled: true
        },
        {
            id: 'kinotron',
            name: 'Kinotron',
            host: 'https://kinotron.tv',
            enabled: true,
            fallbackFor: 'uafilm'
        }
    ];

    var TOLOKA_DEFAULT_HOST = 'https://toloka.to';

    // Підтримувані плеєри / балансери
    var PLAYER_HOSTS = [
        /ashdi\.vip/i,
        /tortuga\.[a-z]+/i,
        /zetvideo\.net/i,
        /[a-z0-9-]*hdvb[a-z0-9-]*\.[a-z]+/i,
        /uakino\.[a-z]+/i
    ];

    /* ------------------------------------------------------------------
     * Допоміжні функції роботи зі сховищем і налаштуваннями
     * ------------------------------------------------------------------ */

    function getStorage(key, def) {
        return Lampa.Storage.get(STORAGE_PREFIX + key, def);
    }

    function setStorage(key, val) {
        Lampa.Storage.set(STORAGE_PREFIX + key, val);
    }

    function normalizeHost(url, fallback) {
        var clean = String(url || '').trim().replace(/\/+$/, '');
        if (!clean) return fallback;
        if (!/^https?:\/\//i.test(clean)) clean = 'https://' + clean;
        return clean;
    }

    function getCustomProxy() {
        return String(getStorage('proxy_url', DEFAULT_PROXY) || DEFAULT_PROXY).trim().replace(/\/+$/, '');
    }

    function getSourceMeta(sourceId) {
        for (var i = 0; i < DEFAULT_SOURCES.length; i++) {
            if (DEFAULT_SOURCES[i].id === sourceId) return DEFAULT_SOURCES[i];
        }
        return null;
    }

    function getSourceHost(sourceId) {
        var meta = getSourceMeta(sourceId);
        if (!meta) return '';
        return normalizeHost(getStorage('mirror_' + sourceId, meta.host), meta.host);
    }

    function getTolokaHost() {
        return normalizeHost(getStorage('mirror_toloka', TOLOKA_DEFAULT_HOST), TOLOKA_DEFAULT_HOST);
    }

    function isSourceEnabled(sourceId) {
        return getStorage('enable_' + sourceId, true) !== false;
    }

    function getEnabledSources() {
        var list = [];
        for (var i = 0; i < DEFAULT_SOURCES.length; i++) {
            var s = DEFAULT_SOURCES[i];
            if (isSourceEnabled(s.id)) {
                list.push({
                    id: s.id,
                    name: s.name,
                    host: getSourceHost(s.id),
                    torrents: !!s.torrents,
                    needsAccountOnTV: !!s.needsAccountOnTV,
                    fallbackFor: s.fallbackFor || null
                });
            }
        }
        return list;
    }

    function isPlayerUrl(url) {
        if (!url) return false;
        for (var i = 0; i < PLAYER_HOSTS.length; i++) {
            try { if (PLAYER_HOSTS[i].test(new URL(url).hostname)) return true; } catch (e) { return false; }
        }
        return false;
    }

    function decodeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#0*39;/g, "'")
            .replace(/&#x27;/gi, "'")
            .replace(/&nbsp;/g, ' ');
    }

    function stripTags(html) {
        return decodeHtml(String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    }

    function absUrl(base, href) {
        if (!href) return '';
        try {
            var u = new URL(decodeHtml(String(href).trim()), base);
            return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : '';
        } catch (e) { return ''; }
    }

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c];
        });
    }

    function attr(tag, key) {
        var m = String(tag).match(new RegExp('(?:^|\\s)' + key + '\\s*=\\s*(?:"([^"]*)"|\\\'([^\\\']*)\\\')', 'i'));
        return m ? decodeHtml(m[1] || m[2] || '') : '';
    }

    function blocked(data) {
        return typeof data === 'string' && /<title[^>]*>\s*(?:Just a moment|Access denied|Attention required|403 Forbidden)|cf-chl-|challenge-platform/i.test(data);
    }

    /* ------------------------------------------------------------------
     * Мережевий клієнт з авто-перемиканням (без власного сервера)
     * 1. Прямий запит.
     * 2. Необов'язковий власний проксі для дозволених запитів.
     * ------------------------------------------------------------------ */

    function buildCandidates(targetUrl, referer) {
        var list = [targetUrl];
        var custom = getCustomProxy();
        if (custom) {
            var q = custom + '/proxy?url=' + encodeURIComponent(targetUrl);
            if (referer) q += '&ref=' + encodeURIComponent(referer);
            list.push(q);
        }

        return list;
    }

    function request(opts) {
        var candidates = opts.direct ? [opts.url] : buildCandidates(opts.url, opts.referer);
        var timeout = opts.timeout || 12000;
        var index = 0;

        function tryNext(lastErr) {
            if (index >= candidates.length) {
                if (opts.error) opts.error(lastErr || new Error('Усі канали запиту недоступні'));
                return;
            }

            var currentUrl = candidates[index++];
            var network = new Lampa.Reguest();
            network.timeout(timeout);
            network.native(
                currentUrl,
                function (data) {
                    if (blocked(data)) {
                        if (opts.error) opts.error(new Error('Сайт обмежив доступ (захисна сторінка).'));
                    } else if ((opts.dataType === 'json' && data && typeof data === 'object') ||
                        (typeof data === 'string' && data.trim().length > 0)) {
                        if (opts.success) opts.success(data);
                    } else {
                        tryNext(new Error('Порожня відповідь'));
                    }
                },
                function (a) {
                    if (a && (a.status === 401 || a.status === 403 || a.status === 429)) {
                        if (opts.error) opts.error(new Error('Доступ до сайту обмежений (HTTP ' + a.status + ').'));
                        return;
                    }
                    tryNext(a);
                },
                false,
                {
                    dataType: opts.dataType || 'text'
                }
            );
        }

        tryNext();
    }

    /* ------------------------------------------------------------------
     * Пошук та парсинг HTML сторінок
     * ------------------------------------------------------------------ */

    function extractTitleYear(movie) {
        var title = movie.title || movie.name || movie.original_title || movie.original_name || '';
        var origTitle = movie.original_title || movie.original_name || '';
        var date = movie.release_date || movie.first_air_date || '';
        var year = date ? String(date).slice(0, 4) : '';
        return {
            title: title,
            origTitle: origTitle,
            year: year,
            isSerial: !!(movie.name || movie.first_air_date || movie.original_name)
        };
    }

    function normalizeSearchTitle(str) {
        return String(str || '')
            .toLowerCase()
            .replace(/['’"`.,:;!?()[\]{}—–-]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    // Site-specific anchor adapters. Only actual content links, never menus or advertisements.
    var SEARCH_ADAPTERS = {
        uakino: /(?:short-title|movie-title|short-img|movie-img|poster|short-poster)/i,
        uaserials: /(?:^|\s)short-img(?:\s|$)/i,
        uaflix: /(?:^|\s)sres-wrap(?:\s|$)/i,
        eneyida: /(?:^|\s)short_title(?:\s|$)/i,
        uafilm: /(?:^|\s)card-link__style(?:\s|$)/i,
        kinotron: /(?:^|\s)th-in(?:\s|$)/i
    };

    function parseSearchResults(source, html) {
        var results = [], seen = {}, text = String(html || '');
        var adapter = SEARCH_ADAPTERS[source.id];
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, m;
        while ((m = re.exec(text)) !== null) {
            var tag = m[1], inside = m[2], classes = attr(tag, 'class');
            var href = absUrl(source.host, attr(tag, 'href'));
            if (!href || !adapter || !adapter.test(classes)) continue;
            try {
                if (new URL(href).hostname !== new URL(source.host).hostname) continue;
            } catch (e) { continue; }
            if (!/\/\d+[-\w].*\.html(?:[?#]|$)|\/(?:films|serials|filmy|serialy|multfilmy)\/[^/?#]+\/?(?:[?#]|$)/i.test(href)) continue;
            var heading = inside.match(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i);
            var titleDiv = inside.match(/<(?:div|span)\b[^>]*class=["'][^"']*(?:th-title|card-link__text|movie-title|short-title)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|span)>/i);
            var img = inside.match(/<img\b[^>]*>/i);
            var title = stripTags(heading ? heading[1] : titleDiv ? titleDiv[1] : img ? attr(img[0], 'alt') : inside);
            title = title.replace(/^постер\s+/i, '').trim();
            if (!title || title.length < 2 || /^(?:дивитися|все|детальніше|онлайн|play)$/i.test(title) || seen[href]) continue;
            var near = text.slice(re.lastIndex, re.lastIndex + 350);
            var yearMatch = inside.match(/(?:th-subtitle[^>]*>|(?:рік|год)\s*[:–-]?\s*)(?:\s*<span[^>]*>)?\s*((?:19|20)\d{2})/i);
            if (!yearMatch && source.id === 'uafilm') yearMatch = near.match(/((?:19|20)\d{2})\s*рік/i);
            if (!yearMatch && source.id === 'eneyida') yearMatch = near.match(/\/xfsearch\/year\/((?:19|20)\d{2})\//i);
            var image = img ? absUrl(source.host, attr(img[0], 'data-src') || attr(img[0], 'src')) : '';
            if (image && /(?:placeholder|default\.png|blank\.)/i.test(image)) image = '';
            results.push({title:title, url:href, year:yearMatch ? yearMatch[1] : '', source:source.id, sourceName:source.name, image:image});
            seen[href] = true;
            if (results.length >= 40) break;
        }
        return results;
    }

    function rankMatches(results, meta) {
        var names = [normalizeSearchTitle(meta.title), normalizeSearchTitle(meta.origTitle)].filter(Boolean);
        return (results || []).map(function (item) {
            var t = normalizeSearchTitle(item.title);
            var variants = String(item.title).split(/\s+\/\s+/).map(normalizeSearchTitle);
            var score = 0;
            names.forEach(function (n) {
                if (variants.indexOf(n) >= 0 || t === n) score = Math.max(score, 100);
                else if ((' ' + t + ' ').indexOf(' ' + n + ' ') >= 0) score = Math.max(score, 50);
            });
            if (!score) return null;
            if (meta.year && item.year && meta.year !== item.year) return null;
            return {item:item, score:score + (meta.year && item.year === meta.year ? 40 : 0)};
        }).filter(Boolean).sort(function (a,b) { return b.score - a.score; }).map(function (x) { return x.item; });
    }

    function pickBestMatch(results, meta) {
        return rankMatches(results, meta)[0] || null;
    }

    function searchSource(source, query, cb) {
        var searchUrl = source.host + '/index.php?do=search&subaction=search&story=' + encodeURIComponent(query);
        request({
            url: searchUrl,
            referer: source.host + '/',
            success: function (html) {
                cb(null, parseSearchResults(source, html));
            },
            error: function (err) {
                cb(new Error(source.name + ': ' + (err && err.message ? err.message : 'не вдалося виконати пошук')), []);
            }
        });
    }

    /* ------------------------------------------------------------------
     * Парсинг плеєрів та плейлистів (ashdi, tortuga, zetvideo, hdvb, uakino)
     * ------------------------------------------------------------------ */

    function extractPlayerIframes(source, html, pageUrl) {
        var found = [], seen = {}, text = String(html || '');
        var re = /<iframe\b[^>]*>|<[a-z][^>]*\bdata-(?:url|player|file)\s*=[^>]*>/gi, m;
        while ((m = re.exec(text)) !== null) {
            var raw = attr(m[0], 'data-src') || attr(m[0], 'src') || attr(m[0], 'data-url') || attr(m[0], 'data-player') || attr(m[0], 'data-file');
            var url = absUrl(pageUrl || source.host, raw);
            if (!url || !isPlayerUrl(url) || seen[url]) continue;
            seen[url] = true;
            found.push(url);
        }
        return found;
    }

    function flattenPlaylist(nodes, prefix, out) {
        if (!Array.isArray(nodes)) return;
        for (var i = 0; i < nodes.length; i++) {
            var n = nodes[i];
            if (!n) continue;
            var label = prefix ? (prefix + ' / ' + (n.title || '')) : (n.title || '');
            if (Array.isArray(n.folder)) {
                flattenPlaylist(n.folder, label, out);
            } else if (typeof n.file === 'string' && /^https?:\/\//i.test(n.file) && /\.(?:m3u8|mp4)(?:[?#]|$)/i.test(n.file)) {
                out.push({
                    title: stripTags(label) || ('Серія ' + (out.length + 1)),
                    url: decodeHtml(String(n.file)),
                    quality: 'Auto'
                });
            }
        }
    }

    function extractHlsFromPlayerHtml(html) {
        var text = String(html || '');
        var items = [];

        var fileMatch = text.match(/file\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
        if (fileMatch && fileMatch[1]) {
            items.push({
                title: 'Онлайн',
                url: decodeHtml(fileMatch[1]),
                quality: 'Auto'
            });
        }

        var playlistMatch = text.match(/file\s*:\s*(\[\{[\s\S]*?\}\])\s*[,}\n]/);
        if (playlistMatch && playlistMatch[1]) {
            try {
                var parsed = JSON.parse(playlistMatch[1]);
                flattenPlaylist(parsed, '', items);
            } catch (e) {}
        }

        var m3u8Matches = text.match(/https?:\/\/[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*/gi);
        if (m3u8Matches && !items.length) {
            for (var i = 0; i < m3u8Matches.length; i++) {
                items.push({
                    title: 'Потік ' + (i + 1),
                    url: decodeHtml(m3u8Matches[i]),
                    quality: 'Auto'
                });
            }
        }

        return items;
    }

    function extractPublishedVideo(html, base) {
        var result = [], seen = {}, text = String(html || '');
        function add(value, label, type, picture) {
            var u = absUrl(base, value);
            if (!u || !/^https:\/\//i.test(u) || seen[u]) return;
            if (!/\.(?:mp4|m3u8|webm)(?:[?#]|$)/i.test(u) &&
                !/^(?:video\/(?:mp4|webm)|application\/(?:vnd\.apple\.mpegurl|x-mpegurl))$/i.test(type || '')) return;
            seen[u] = true;
            result.push({title: label || 'Відео ' + (result.length + 1), url:u, sourceName:'Прямий потік',poster:absUrl(base,picture)});
        }
        var video = /<video\b[^>]*>[\s\S]*?<\/video\s*>|<video\b[^>]*>/gi, m;
        while ((m = video.exec(text))) {
            var opening = m[0].match(/^<video\b[^>]*>/i);
            add(attr(opening[0], 'src'), attr(opening[0], 'title'), attr(opening[0], 'type'),attr(opening[0], 'poster'));
            var src = /<source\b[^>]*>/gi, v;
            while ((v = src.exec(m[0]))) {
                add(attr(v[0], 'src'), attr(v[0], 'title') || attr(v[0], 'label'), attr(v[0], 'type'),attr(opening[0], 'poster'));
            }
        }
        var scripts = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
        function scan(node, depth) {
            if (!node || depth > 12 || typeof node !== 'object') return;
            if (Array.isArray(node)) { node.forEach(function(x) { scan(x, depth + 1); }); return; }
            if (node['@type'] === 'VideoObject' || (Array.isArray(node['@type']) && node['@type'].indexOf('VideoObject') >= 0)) {
                // Only explicit contentUrl; embedUrl is not a direct video stream.
                add(node.contentUrl, node.name, node.encodingFormat, typeof node.thumbnailUrl === 'string' ? node.thumbnailUrl : '');
            }
            if (node['@graph']) scan(node['@graph'], depth + 1);
            if (node.video) scan(node.video, depth + 1);
        }
        while ((m = scripts.exec(text))) {
            if (attr(m[1], 'type') !== 'application/ld+json') continue;
            try { scan(JSON.parse(m[2]), 0); } catch(e) {}
        }
        return result;
    }

    function loadStreamsFromPage(source, pageUrl, cb) {
        request({
            url: pageUrl,
            referer: source.host + '/',
            success: function (html) {
                var iframes = extractPlayerIframes(source, html, pageUrl);
                var collected = extractPublishedVideo(html, pageUrl);
                if (!iframes.length) {
                    cb(null, collected);
                    return;
                }

                var pending = iframes.length;
                var done = function () {
                    pending--;
                    if (pending <= 0) {
                        var seen = {};
                        cb(null, collected.filter(function (item) {
                            if (seen[item.url]) return false;
                            seen[item.url] = true; return true;
                        }));
                    }
                };

                for (var i = 0; i < iframes.length; i++) {
                    (function (playerUrl) {
                        request({
                            url: playerUrl,
                            referer: pageUrl,
                            success: function (playerHtml) {
                                var streams = extractPublishedVideo(playerHtml, playerUrl).concat(extractHlsFromPlayerHtml(playerHtml));
                                for (var j = 0; j < streams.length; j++) {
                                    collected.push({
                                        title: streams[j].title,
                                        url: streams[j].url,
                                        poster: streams[j].poster || '',
                                        player: playerUrl,
                                        sourceName: source.name
                                    });
                                }
                                done();
                            },
                            error: function () {
                                done();
                            }
                        });
                    })(iframes[i]);
                }
            },
            error: function () {
                cb(new Error('Не вдалося відкрити сторінку на ' + source.name), []);
            }
        });
    }

    /* ------------------------------------------------------------------
     * Пошук торентів на Толоці (може вимагати дозволеної авторизації)
     * ------------------------------------------------------------------ */

    function parseTolokaHtml(html, host) {
        var results = [];
        var rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
        var m;
        while ((m = rowRe.exec(String(html || ''))) !== null) {
            var row = m[1];
            var linkMatch = row.match(/<a[^>]+href=["'](t\d+)["'][^>]*>([\s\S]*?)<\/a>/i);
            if (!linkMatch) continue;
            var path = linkMatch[1];
            var title = stripTags(linkMatch[2]);
            var sizeMatch = row.match(/<td[^>]*class=["'][^"']*gensmall[^"']*["'][^>]*>\s*([\d.,]+\s*(?:GB|MB|KB|ГБ|МБ))/i);
            var seedMatch = row.match(/class=["'][^"']*seedmed[^"']*["'][^>]*>(\d+)</i);
            var leechMatch = row.match(/class=["'][^"']*leechmed[^"']*["'][^>]*>(\d+)</i);

            results.push({
                title: title,
                url: host.replace(/\/+$/, '') + '/' + path,
                size: sizeMatch ? sizeMatch[1] : '',
                seeders: seedMatch ? Number(seedMatch[1]) : 0,
                leechers: leechMatch ? Number(leechMatch[1]) : 0
            });
            if (results.length >= 25) break;
        }
        return results;
    }

    function searchToloka(query, cb) {
        var host = getTolokaHost();
        var custom = getCustomProxy();

        if (custom) {
            request({
                url: custom + '/toloka/search?q=' + encodeURIComponent(query) + '&host=' + encodeURIComponent(host),
                direct: true,
                dataType: 'json',
                success: function (json) {
                    var items = (json && Array.isArray(json.results)) ? json.results : [];
                    cb(null, items);
                },
                error: function () {
                    fallbackToloka(host, query, cb);
                }
            });
            return;
        }

        fallbackToloka(host, query, cb);
    }

    function fallbackToloka(host, query, cb) {
        var searchUrl = host + '/tracker.php?nm=' + encodeURIComponent(query);
        request({
            url: searchUrl,
            referer: host + '/',
            success: function (html) {
                cb(null, parseTolokaHtml(html, host));
            },
            error: function () {
                cb(new Error('Не вдалося отримати роздачі з Толоки.'), []);
            }
        });
    }

    /* ------------------------------------------------------------------
     * Компонент Lampa для перегляду
     * ------------------------------------------------------------------ */

    function movieArt(movie, kind) {
        var p = String(movie[kind + '_path'] || '');
        if (/^https:\/\//i.test(p)) return p;
        if (/^\/[A-Za-z0-9._-]+$/.test(p)) return 'https://image.tmdb.org/t/p/' + (kind === 'backdrop' ? 'w780' : 'w342') + p;
        return '';
    }

    function visualCard(title, detail, picture, landscape, interactive) {
        var row = $('<div class="' + (interactive === false ? '' : 'selector ') + 'myua-card" style="position:relative;display:flex;align-items:center;gap:1em;padding:.8em;border-radius:.9em;background:rgba(255,255,255,.075);margin-bottom:.7em;overflow:hidden;"></div>');
        if (picture && /^https:\/\//i.test(picture)) {
            var img = $('<img alt="" style="display:block;width:' + (landscape ? '9.6em;height:5.4em;' : '4.7em;height:7em;') + 'flex-shrink:0;object-fit:cover;border-radius:.55em;background:#27272a;">');
            img.attr('src', picture);
            img.on('error',function(){img.hide();});
            row.append(img);
        }
        var labels = $('<div style="min-width:0;flex:1;"></div>');
        labels.append($('<div style="font-size:1.1em;font-weight:600;line-height:1.3;overflow-wrap:anywhere;">').text(title || 'Відео'));
        if (detail) labels.append($('<div style="font-size:.85em;opacity:.7;margin-top:.35em;line-height:1.35;">').text(detail));
        row.append(labels);
        return row;
    }

    function OnlineComponent(object) {
        var comp = this;
        var scroll = new Lampa.Scroll({ mask: true, over: true });
        var html = $('<div></div>');
        var body = $('<div class="myua-list" style="padding: 1em;"></div>');
        var movie = object.movie || {};
        var meta = extractTitleYear(movie);
        var poster = movieArt(movie, 'poster');
        var backdrop = movieArt(movie, 'backdrop') || poster;
        var artRow = visualCard(meta.title, [meta.year, 'Обкладинка фільму'].filter(Boolean).join(' · '), backdrop, true, false);
        var sources = getEnabledSources();
        var activeSourceId = getStorage('last_source', sources.length ? sources[0].id : 'toloka');
        var token = 0, destroyed = false;
        if (!sources.some(function (x) { return x.id === activeSourceId; }) &&
            !(activeSourceId === 'toloka' && getStorage('enable_toloka', true) !== false)) {
            activeSourceId = sources.length ? sources[0].id : 'toloka';
        }

        this.create = function () {
            this.activity.loader(true);
            scroll.body().append(artRow);
            scroll.body().append(body);
            html.append(scroll.render());

            this.renderHeader();
            this.loadActive();
            return this.render();
        };

        this.renderHeader = function () {
            var header = $('<div class="myua-header" style="display:flex;flex-wrap:wrap;gap:0.6em;padding:0 1em 0.8em 1em;align-items:center;"></div>');

            sources.forEach(function (src) {
                var isActive = src.id === activeSourceId;
                var btn = $('<div class="selector simple-button" style="padding:0.45em 0.9em;border-radius:0.5em;' + (isActive ? 'background:#fff;color:#000;' : '') + '">' + src.name + '</div>');
                btn.on('hover:enter', function () {
                    if (activeSourceId === src.id) return;
                    activeSourceId = src.id;
                    setStorage('last_source', src.id);
                    comp.renderHeader();
                    comp.loadActive();
                });
                header.append(btn);
            });

            if (getStorage('enable_toloka', true) !== false) {
                var isToloka = activeSourceId === 'toloka';
                var tBtn = $('<div class="selector simple-button" style="padding:0.45em 0.9em;border-radius:0.5em;' + (isToloka ? 'background:#fff;color:#000;' : '') + '">Толока (торенти)</div>');
                tBtn.on('hover:enter', function () {
                    if (activeSourceId === 'toloka') return;
                    activeSourceId = 'toloka';
                    setStorage('last_source', 'toloka');
                    comp.renderHeader();
                    comp.loadActive();
                });
                header.append(tBtn);
            }

            html.find('.myua-header').remove();
            scroll.body().prepend(header);
        };

        this.showMessage = function (text) {
            body.empty();
            body.append('<div style="padding:2em 0;font-size:1.15em;opacity:0.85;">' + esc(text) + '</div>');
            this.activity.loader(false);
            if (!destroyed) this.activity.toggle();
        };

        this.renderStreams = function (items, source, pageUrl) {
            body.empty();

            if (!items || !items.length) {
                this.showMessage('На джерелі «' + source.name + '» немає доступного прямого відеопотоку. Не всі зовнішні плеєри підтримують відтворення у Lampa.');
                if (pageUrl && /^https:\/\//i.test(pageUrl)) {
                    var link = $('<a class="selector" target="_blank" rel="noopener noreferrer" style="display:block;color:inherit;text-decoration:none;padding:1em;margin-bottom:.5em;background:rgba(255,255,255,.09);border-radius:.5em;">Відкрити сторінку джерела ↗</a>');
                    link.attr('href',pageUrl);
                    link.on('hover:enter', function () { if (typeof window.open === 'function') window.open(pageUrl, '_blank', 'noopener,noreferrer'); });
                    body.append(link);
                }
                var test = $('<div class="selector" style="padding:1em;background:rgba(255,255,255,.09);border-radius:.5em;">Перевірити плеєр (тестове відео)</div>');
                test.on('hover:enter', function () {
                    var sample = {title:'MyUA — тестове CC0 відео',url:'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'};
                    Lampa.Player.play(sample);
                    Lampa.Player.playlist([sample]);
                });
                body.append(test);
                if (!destroyed) this.activity.toggle();
                return;
            }

            items.forEach(function (item) {
                var row = visualCard(item.title, (item.sourceName || source.name) + ' · Відтворити', item.poster || backdrop, true, true);

                row.on('hover:enter', function () {
                    Lampa.Player.play({
                        title: meta.title + ' — ' + item.title,
                        url: item.url
                    });
                    Lampa.Player.playlist(items.map(function (el) {
                        return {
                            title: meta.title + ' — ' + el.title,
                            url: el.url
                        };
                    }));
                });

                body.append(row);
            });

            this.activity.loader(false);
            if (!destroyed) this.activity.toggle();
        };

        this.renderTorrents = function (items) {
            body.empty();
            if (!items || !items.length) {
                this.showMessage('На Толоці роздач не отримано. Може знадобитися авторизація.');
                return;
            }

            items.forEach(function (item) {
                var metaText = [item.size || '', item.seeders ? ('S: ' + item.seeders) : '', item.leechers ? ('L: ' + item.leechers) : ''].filter(Boolean).join(' • ');
                var row = $('<div class="selector" style="padding:0.85em 1em;margin-bottom:0.5em;border-radius:0.5em;background:rgba(255,255,255,0.08);">' +
                    '<div style="font-size:1.02em;margin-bottom:0.25em;">' + esc(item.title || 'Роздача') + '</div>' +
                    '<div style="font-size:0.85em;opacity:0.65;">' + esc(metaText) + '</div>' +
                '</div>');

                row.on('hover:enter', function () {
                    var target = item.magnet || item.torrent;
                    if (!target) {
                        Lampa.Noty.show('Потрібне пряме посилання на .torrent або magnet. Сторінка теми не є торрентом.');
                        return;
                    }
                    if (Lampa.Torrent && Lampa.Torrent.start) {
                        Lampa.Torrent.start({
                            title: item.title || meta.title,
                            MagnetUri: /^magnet:/i.test(target) ? target : '',
                            Link: /^https?:\/\//i.test(target) ? target : '',
                            poster: movie.poster_path && Lampa.Api && Lampa.Api.img ? Lampa.Api.img(movie.poster_path) : ''
                        }, movie);
                    } else {
                        Lampa.Noty.show('Налаштуйте TorrServer у Lampa для відтворення торентів');
                    }
                });

                body.append(row);
            });

            this.activity.loader(false);
            if (!destroyed) this.activity.toggle();
        };

        this.loadActive = function () {
            var current = ++token;
            function live() { return !destroyed && token === current; }
            this.activity.loader(true);
            body.empty();
            if (activeSourceId === 'toloka') {
                if (getStorage('enable_toloka', true) === false) {
                    comp.showMessage('Джерела вимкнено.');
                    return;
                }
                searchToloka(meta.title || meta.origTitle, function (err, items) {
                    if (!live()) return;
                    if (err) return comp.showMessage(err.message);
                    comp.renderTorrents(items);
                });
                return;
            }
            var source = sources.filter(function (x) { return x.id === activeSourceId; })[0];
            if (!source) return comp.showMessage('Усі джерела вимкнено.');
            function showMatches(src, matches) {
                if (!live()) return;
                body.empty();
                matches.forEach(function (item) {
                    var row = visualCard(item.title, [item.year || 'Рік не підтверджено',src.name,'Перевірити відео'].join(' · '), item.image || poster, false, true);
                    row.on('hover:enter', function () {
                        var streamToken = ++token;
                        comp.activity.loader(true);
                        loadStreamsFromPage(src, item.url, function (err, streams) {
                            if (destroyed || token !== streamToken) return;
                            if (err) return comp.showMessage(err.message);
                            comp.renderStreams(streams, src, item.url);
                        });
                    });
                    body.append(row);
                });
                comp.activity.loader(false);
                comp.activity.toggle();
            }
            function search(src, alt, fallback) {
                var query = alt ? meta.origTitle : (meta.title || meta.origTitle);
                if (!query) return comp.showMessage('Назва фільму відсутня.');
                searchSource(src, query, function (err, results) {
                    if (!live()) return;
                    var matches = rankMatches(results, meta);
                    if (matches.length) return showMatches(src, matches);
                    if (!err && !alt && meta.origTitle && normalizeSearchTitle(meta.origTitle) !== normalizeSearchTitle(query)) return search(src, true, fallback);
                    if (!fallback) {
                        var other = sources.filter(function (x) { return x.fallbackFor === src.id; })[0];
                        if (other) return search(other, false, true);
                    }
                    comp.showMessage(err ? err.message : 'На «' + src.name + '» немає відповідного результату.');
                });
            }
            search(source, false, false);
        };

        this.start = function () {
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render());
                    Lampa.Controller.collectionFocus(false, scroll.render());
                },
                left: function () {
                    if (Navigator.canmove('left')) Navigator.move('left');
                    else Lampa.Controller.toggle('menu');
                },
                right: function () {
                    Navigator.move('right');
                },
                up: function () {
                    if (Navigator.canmove('up')) Navigator.move('up');
                    else Lampa.Controller.toggle('head');
                },
                down: function () {
                    Navigator.move('down');
                },
                back: function () {
                    Lampa.Activity.backward();
                }
            });
            Lampa.Controller.toggle('content');
        };

        this.pause = function () {};
        this.stop = function () {};
        this.render = function () { return html; };
        this.destroy = function () {
            destroyed = true; token++;
            scroll.destroy();
            html.remove();
        };
    }

    /* ------------------------------------------------------------------
     * Налаштування Lampa (без підписок, донатів та аналітики)
     * ------------------------------------------------------------------ */

    function registerSettings() {
        Lampa.SettingsApi.addComponent({
            component: PLUGIN_ID,
            name: PLUGIN_NAME,
            icon: '<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M8 5v14l11-7z"/></svg>'
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: {
                name: STORAGE_PREFIX + 'proxy_url',
                type: 'input',
                values: '',
                default: DEFAULT_PROXY
            },
            field: {
                name: 'Власний проксі (необов’язково)',
                description: 'Залиште порожнім для прямого доступу; власний проксі лише для дозволених запитів'
            }
        });

        DEFAULT_SOURCES.forEach(function (src) {
            Lampa.SettingsApi.addParam({
                component: PLUGIN_ID,
                param: {
                    name: STORAGE_PREFIX + 'enable_' + src.id,
                    type: 'trigger',
                    default: true
                },
                field: {
                    name: 'Джерело: ' + src.name,
                    description: 'Показувати ' + src.name + ' у списку'
                }
            });

            Lampa.SettingsApi.addParam({
                component: PLUGIN_ID,
                param: {
                    name: STORAGE_PREFIX + 'mirror_' + src.id,
                    type: 'input',
                    values: '',
                    default: src.host
                },
                field: {
                    name: 'Дзеркало ' + src.name,
                    description: 'За замовчуванням: ' + src.host
                }
            });
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: {
                name: STORAGE_PREFIX + 'enable_toloka',
                type: 'trigger',
                default: true
            },
            field: {
                name: 'Торенти: Толока',
                description: 'Пошук українських роздач'
            }
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: {
                name: STORAGE_PREFIX + 'mirror_toloka',
                type: 'input',
                values: '',
                default: TOLOKA_DEFAULT_HOST
            },
            field: {
                name: 'Дзеркало Толока',
                description: 'За замовчуванням: ' + TOLOKA_DEFAULT_HOST
            }
        });
    }

    /* ------------------------------------------------------------------
     * Кнопка на картці фільму / серіалу
     * ------------------------------------------------------------------ */

    function addCardButton() {
        Lampa.Listener.follow('full', function (e) {
            if (e.type !== 'complite') return;
            var render = e.object.activity.render();
            if (render.find('.view--myua').length) return;

            var btn = $('<div class="full-start__button selector view--myua">' +
                '<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M8 5v14l11-7z"/></svg>' +
                '<span>' + PLUGIN_NAME + '</span>' +
            '</div>');

            btn.on('hover:enter', function () {
                Lampa.Activity.push({
                    url: '',
                    title: PLUGIN_NAME + ' — ' + (e.data.movie.title || e.data.movie.name || ''),
                    component: PLUGIN_ID,
                    movie: e.data.movie,
                    page: 1
                });
            });

            var container = render.find('.full-start-new__buttons, .full-start__buttons').first();
            if (container.length) container.append(btn);
        });
    }

    var initialized = false;
    function init() {
        if (initialized) return;
        initialized = true;
        if (DEFAULT_PROXY && !getStorage('proxy_url', '')) setStorage('proxy_url', DEFAULT_PROXY);
        Lampa.Component.add(PLUGIN_ID, OnlineComponent);
        registerSettings();
        addCardButton();
        console.log('[' + PLUGIN_NAME + '] Plugin v' + PLUGIN_VERSION + ' loaded');
    }

    if (window.appready) {
        init();
    } else {
        Lampa.Listener.follow('app', function (e) {
            if (e.type === 'ready') init();
        });
    }
})();