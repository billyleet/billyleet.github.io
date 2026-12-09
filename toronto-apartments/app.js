/* Toronto apartment browser: list + map + detail + ratings + trip list. Plain JS, no build step. */
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => n == null ? 'Rent not stated' : '$' + Number(n).toLocaleString('en-CA');
  const REASONS = { over_budget: 'Over $3,450', studio: 'Studio', no_pets: 'No pets', no_dishwasher: 'No dishwasher', no_laundry: 'No laundry',
    furnished: 'Furnished', too_small: 'Under 500 sq ft', room_rental: 'Room in a shared home', basement: 'Basement or below grade', excluded_area: 'In an excluded area', outside_area: 'Outside your search area' };
  const FLAGS = { quiet: ['Quiet area', 'warn'], too_residential: ['Far from shops', 'warn'], far_transit: ['Transit over 8 min', 'warn'],
    over_preferred: ['Over $3,100', 'warn'], below_grade: ['Basement', 'bad'], den_no_window: ['Windowless den', 'bad'], incomplete: ['Details missing', 'warn'] };
  const SITE = { 'facebook.com': 'Facebook Marketplace', 'realmmlp.ca': 'Realm (MLS)', 'zumper.com': 'Zumper', 'zolo.ca': 'Zolo', 'rentals.ca': 'Rentals.ca',
    'realtor.ca': 'Realtor.ca', 'kijiji.ca': 'Kijiji', 'padmapper.com': 'PadMapper', 'condos.ca': 'Condos.ca', 'squareyards.ca': 'Square Yards' };

  let DATA = { listings: [], sources: {} }, RATINGS = {}, canSave = true;
  let sel = null, map, markers = new Map(), view = 'browse';
  const F = { liked: false, target: false, under: false, newOnly: false, beds: '', source: '', sort: 'score', q: '', unverified: false, hidden: false, passed: false };

  // ---------- ratings ----------
  const ratingOf = l => { for (const a of l.aliases || [l.id]) if (RATINGS[a]) return RATINGS[a]; return {}; };
  async function saveRating(l, patch) {
    const cur = { ...ratingOf(l), ...patch };
    Object.keys(cur).forEach(k => { if (cur[k] === '' || cur[k] == null || cur[k] === false) delete cur[k]; });
    for (const a of l.aliases || [l.id]) delete RATINGS[a];
    const body = {}; (l.aliases || [l.id]).forEach(a => body[a] = null);
    if (Object.keys(cur).length) { RATINGS[l.id] = cur; body[l.id] = cur; }
    try { localStorage.setItem('aptb-ratings', JSON.stringify(RATINGS)); } catch (e) {}
    if (canSave) try { await fetch('api/ratings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch (e) { canSave = false; }
    renderList(); renderMarkers(); updateTripCount();
  }
  const passedOn = l => { const r = ratingOf(l); return r.billy === 'no' || r.michael === 'no'; };

  // ---------- derived text ----------
  const bedsText = l => l.beds == null ? 'Bedrooms not stated' : `${l.beds} bed${l.den ? ' + den' : ''}`;
  const whatText = l => [bedsText(l), l.baths != null ? `${l.baths} bath` : null, sqftText(l)].filter(Boolean).join(', ');
  const sqftText = l => l.sqft_lo && l.sqft_hi && l.sqft_lo !== l.sqft_hi ? `${l.sqft_lo}–${l.sqft_hi} sq ft` : l.sqft_hi ? `${l.sqft_lo ? '' : 'under '}${l.sqft_hi} sq ft` : null;
  const whereText = l => [l.address ? l.address + (l.unit && !l.address.toLowerCase().endsWith(' ' + String(l.unit).toLowerCase()) ? ` #${l.unit}` : '') : null, l.neighbourhood].filter(Boolean).join(', ') || (l.extra && l.extra.raw_address) || 'Location not stated';
  const fmtDate = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
  const windowText = () => { const m = (DATA.criteria || {}).move_in; return m ? `${fmtDate(m.target_from)}–${fmtDate(m.target_to)}` : 'in the window'; };
  const moveText = l => !l.available ? 'Move-in date unknown' : l.available === 'now' ? 'Available now' : 'Available ' + fmtDate(l.available);
  // Score tiers, best first: t6 top 3%, t5 top 8%, t4 top 15%, t3 top 25%, t2 top 60% of live listings that pass.
  // The top range gets four steps because that is where the choosing happens.
  const TIER_SHARE = [.03, .08, .15, .25, .6];
  let CUTS = [145, 140, 134, 129, 115];
  const tier = l => { const i = CUTS.findIndex(c => l.score.total >= c); return 't' + (i < 0 ? 1 : 6 - i); };
  const PIN = { t6: 38, t5: 34 };
  const photo = l => (l.photos || [])[0];
  const siteName = s => SITE[s.site] || s.site || s.name;

  // ---------- filtering ----------
  const notLively = l => l.flags.some(f => f === 'quiet' || f === 'too_residential' || f === 'far_transit');
  function visible(l) {
    if (F.liked) {
      // Every listing liked in Realm, whatever would normally hide it; its chips say why it would be hidden.
      if (!l.liked_realm) return false;
    } else {
      if (l.status === 'gone') return !!(ratingOf(l).star || ratingOf(l).billy || ratingOf(l).michael);
      if (!F.hidden && l.reasons.length) return false;
      if (!F.unverified && l.status === 'unverified' && !ratingOf(l).star) return false;
      if (!F.passed && passedOn(l)) return false;
      // Lively and near transit is always required; "show hidden" lets the exceptions through.
      if (!F.hidden && notLively(l)) return false;
    }
    if (F.target && (l.move_in === 'early' || l.move_in === 'late')) return false;
    if (F.under && !(l.price != null && l.price <= 3100)) return false;
    if (F.newOnly && !l.is_new) return false;
    if (F.beds === '2' && !(l.beds >= 2)) return false;
    if (F.beds === 'den' && !(l.beds >= 2 || (l.beds === 1 && l.den))) return false;
    if (F.beds === '1' && !(l.beds === 1 && !l.den)) return false;
    if (F.source && !l.sources.some(s => s.name === F.source)) return false;
    if (F.q) {
      const hay = [whereText(l), l.description, l.extra && l.extra.title, l.type, ratingOf(l).notes].join(' ').toLowerCase();
      if (!F.q.toLowerCase().split(/\s+/).every(w => hay.includes(w))) return false;
    }
    return true;
  }
  const SORTS = {
    score: (a, b) => b.score.total - a.score.total,
    price: (a, b) => (a.price ?? 1e9) - (b.price ?? 1e9),
    new: (a, b) => (b.first_seen || '').localeCompare(a.first_seen || '') || b.score.total - a.score.total,
    cafes: (a, b) => ((b.loc && b.loc.cafes_5min) || 0) - ((a.loc && a.loc.cafes_5min) || 0),
  };
  const current = () => DATA.listings.filter(visible).sort(SORTS[F.sort]);

  let LIMIT = 60;
  // ---------- list ----------
  function chips(l) {
    const c = [];
    if (l.liked_realm) c.push(['♥ Liked in Realm', 'liked']);
    if (l.status === 'gone') c.push(['No longer listed', 'gone']);
    if (l.is_new && l.status !== 'gone') c.push(['New', 'new']);
    const ph = (l.extra && l.extra.price_history) || [];
    if (ph.length > 1 && l.price != null && ph[0].price_cad > l.price) c.push([`Down ${money(ph[0].price_cad - l.price)} since ${fmtDate(ph[0].date)}`, 'good']);
    l.reasons.forEach(r => c.push([REASONS[r] || r, 'bad']));
    c.push([moveText(l), l.move_in === 'target' ? 'good' : l.move_in === 'unknown' ? 'warn' : '']);
    if (l.status === 'unverified') c.push(['Not confirmed live this week', 'warn']);
    if (l.loc) c.push([`${l.loc.cafes_5min} café${l.loc.cafes_5min === 1 ? '' : 's'} in 5 min`, l.loc.cafes_5min >= 2 ? 'good' : '']);
    l.flags.forEach(f => FLAGS[f] && c.push(FLAGS[f]));
    if (l.to_confirm.includes('Dogs allowed (Walter)')) c.push(['Ask about dogs', 'warn']);
    if (l.outdoor === 'yes') c.push(['Outdoor space', 'good']);
    if (l.laundry === 'in_unit') c.push(['In-unit laundry', 'good']);
    return c.slice(0, l.liked_realm ? 8 : 7).map(([t, k]) => `<span class="chip ${k}">${esc(t)}</span>`).join('');
  }
  function votes(l) {
    const r = ratingOf(l), out = [];
    if (r.star) out.push('<span class="star-mark" title="On the trip list">★</span>');
    if (r.billy) out.push(`<span class="vote b ${r.billy}" title="Billy: ${r.billy}">B</span>`);
    if (r.michael) out.push(`<span class="vote m ${r.michael}" title="Michael: ${r.michael}">M</span>`);
    return out.join('');
  }
  function card(l) {
    const p = photo(l);
    return `<li class="card ${sel === l.id ? 'sel' : ''} ${l.reasons.length || l.status !== 'live' ? 'dim' : ''}" data-id="${esc(l.id)}" tabindex="0">
      <div class="thumb" ${p ? `style="background-image:url('${esc(p)}')"` : ''}>${p ? '' : 'No photo'}</div>
      <div>
        <div class="price">${money(l.price)}${l.price != null ? ' <small>/ month</small>' : ''}</div>
        <div class="what">${esc(whatText(l))}</div>
        <div class="where">${esc(whereText(l))}</div>
        <div class="chips">${chips(l)}</div>
      </div>
      <div class="side"><div class="score ${tier(l)}" title="Match score">${l.score.total}</div><div class="votes">${votes(l)}</div></div>
    </li>`;
  }
  function renderList() {
    const rows = current();
    const all = DATA.listings;
    $('#nUnverified').textContent = `(${all.filter(l => !l.reasons.length && l.status === 'unverified').length})`;
    $('#nLiked').textContent = (n => n ? `(${n})` : '')(all.filter(l => l.liked_realm).length);
    $('#nHidden').textContent = `(${all.filter(l => (l.reasons.length || notLively(l)) && l.status !== 'gone').length})`;
    $('#resultLine').textContent = !rows.length ? '' : rows.length > LIMIT && !F.target ? `Best ${LIMIT} of ${rows.length} apartments, on the list and the map` : `${rows.length} apartment${rows.length === 1 ? '' : 's'}`;
    let html = '';
    if (!rows.length) html = `<li class="empty">Nothing matches these filters. Try turning off “Move-in ${windowText()} only” or “Under $3,100”, or show unverified listings.</li>`;
    else if (F.target) {
      const t = rows.filter(l => l.move_in === 'target'), u = rows.filter(l => l.move_in !== 'target');
      if (t.length) html += `<li class="group-head">Move-in ${windowText()} (${t.length})</li>` + t.map(card).join('');
      if (u.length) html += `<li class="group-head">Move-in date not stated: ask (best ${Math.min(LIMIT, u.length)} of ${u.length})</li>` + u.slice(0, LIMIT).map(card).join('');
      if (u.length > LIMIT) html += `<li class="empty"><button class="more">Show ${Math.min(60, u.length - LIMIT)} more</button></li>`;
    } else html = rows.slice(0, LIMIT).map(card).join('');
    const missing = DATA.realm_likes_missing || [];
    if (F.liked && missing.length) html += `<li class="empty">${missing.length} more liked in Realm ${missing.length === 1 ? 'is' : 'are'} not in any current listing data, most likely leased before this browser first saw ${missing.length === 1 ? 'it' : 'them'}: ${missing.map(m => `<a href="https://app.realmmlp.ca/listings/TREB-${esc(m)}" target="_blank" rel="noopener">${esc(m)}</a>`).join(', ')}.</li>`;
    if (rows.length > LIMIT && !F.target) html += `<li class="empty"><button class="more">Show ${Math.min(60, rows.length - LIMIT)} more</button> Narrow the filters to see fewer.</li>`;
    $('#list').innerHTML = html;
  }

  // ---------- map ----------
  function initMap() {
    map = L.map('map', { zoomControl: true }).setView([43.6615, -79.395], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    const svgDefs = () => {
      const svg = $('#map svg'); if (!svg || $('#hatch', svg)) return;
      svg.insertAdjacentHTML('afterbegin', '<defs><pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="rgba(218,37,29,.07)"/><rect width="2.2" height="7" fill="rgba(218,37,29,.5)"/></pattern></defs>');
    };
    fetch('data/boundary.geojson').then(r => r.json()).then(g => {
      L.geoJSON(g, { style: { color: '#00853f', weight: 2, fillColor: '#00853f', fillOpacity: .08 }, interactive: false }).addTo(map).bringToBack();
    }).catch(() => {});
    fetch('data/zones.geojson').then(r => r.json()).then(g => {
      L.geoJSON(g, { style: { color: '#da251d', weight: 1.2, fillOpacity: 1, className: 'zone-poly' }, onEachFeature: (f, layer) => layer.bindTooltip(f.properties.label + ' (excluded)') }).addTo(map);
      svgDefs(); document.querySelectorAll('.zone-poly').forEach(p => p.setAttribute('fill', 'url(#hatch)'));
    }).catch(() => {});
    const reach = L.layerGroup();
    fetch('data/reach.geojson').then(r => r.json()).then(g => {
      L.geoJSON(g, { style: f => ({ color: '#8f1a95', weight: 1, fillColor: '#8f1a95', fillOpacity: .09 }), interactive: false }).addTo(reach);
      return fetch('data/queer_venues.json').then(r => r.json());
    }).then(vs => vs.forEach(v => L.circleMarker([v.lat, v.lng], { radius: Math.max(2.5, Math.sqrt(v.events) * 1.6), color: '#8f1a95', weight: 1, fillColor: '#8f1a95', fillOpacity: .55 })
      .bindTooltip(`${v.name}: ${v.events} event${v.events === 1 ? '' : 's'}`).addTo(reach))).catch(() => {});
    const box = $('#reachToggle');
    box.addEventListener('change', () => { box.checked ? reach.addTo(map) : reach.remove(); $('.legend .reach-key').hidden = !box.checked; });
    map.on('click', () => closeDetail());
  }
  function renderMarkers() {
    markers.forEach(m => m.remove()); markers.clear();
    const seenAt = {};
    const cur = current(), shownRows = F.target ? cur.filter(l => l.move_in === 'target').concat(cur.filter(l => l.move_in !== 'target').slice(0, LIMIT)) : cur.slice(0, LIMIT);
    for (const l of shownRows.reverse()) {
      if (l.lat == null) continue;
      const key = l.lat.toFixed(5) + ',' + l.lng.toFixed(5), n = seenAt[key] = (seenAt[key] || 0) + 1;
      const off = n > 1 ? [(n % 5 - 2) * 0.00012, Math.floor(n / 5 + 1) * 0.00012 * (n % 2 ? 1 : -1)] : [0, 0]; // fan out units in one building
      const r = ratingOf(l);
      const t = tier(l), px = PIN[t] || 30;
      const icon = L.divIcon({ className: '', iconSize: [px, px], iconAnchor: [px / 2, px / 2],
        html: `<div class="pin ${t} ${l.liked_realm ? 'liked' : ''} ${l.loc_approx ? 'approx' : ''} ${l.reasons.length || l.status !== 'live' ? 'dim' : ''} ${r.star ? 'star' : ''} ${sel === l.id ? 'sel' : ''}" style="width:${px}px;height:${px}px">${l.score.total}</div>` });
      const m = L.marker([l.lat + off[1], l.lng + off[0]], { icon, zIndexOffset: sel === l.id ? 5000 : l.score.total, title: `${money(l.price)} ${bedsText(l)}` })
        .on('click', e => { L.DomEvent.stopPropagation(e); select(l.id, true); }).addTo(map);
      markers.set(l.id, m);
    }
  }

  // ---------- detail ----------
  const fact = (label, value, state) => `<div><span class="dot ${state}"></span><dt>${label}</dt><dd>${esc(value)}</dd></div>`;
  const tri = v => v === 'yes' ? 'yes' : v === 'no' ? 'no' : '';
  function detailHTML(l) {
    const r = ratingOf(l), loc = l.loc, ex = l.extra || {};
    const imgs = (l.photos || []).map(p => `<img loading="lazy" src="${esc(p)}" alt="" onerror="this.remove()">`).join('');
    const laundry = { in_unit: ['In unit', 'yes'], in_building: ['In building', 'yes'], none: ['None', 'no'], unknown: ['Not stated', ''] }[l.laundry];
    const word = v => ({ yes: 'Yes', no: 'No', unknown: 'Not stated' }[v]);
    const seg = who => `<div class="rate"><span class="who ${who[0]}">${who === 'billy' ? 'Billy' : 'Michael'}</span><span class="seg" data-who="${who}">${
      [['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']].map(([v, t]) => `<button data-v="${v}" class="${r[who] === v ? 'on' : ''}" aria-pressed="${r[who] === v}">${t}</button>`).join('')}</span></div>`;
    return `<button class="d-close" aria-label="Close">×</button>
    <div class="gallery ${imgs ? '' : 'none'}">${imgs || 'No photos from this source. Open the listing to see them.'}</div>
    <div class="d-body">
      ${l.status === 'gone' ? '<p class="why-hidden">This listing is no longer available.</p>' : ''}
      ${l.reasons.length ? `<p class="why-hidden">Filtered out: ${l.reasons.map(x => esc(REASONS[x] || x)).join(', ')}.</p>` : ''}
      <div class="d-price">${money(l.price)}${l.price != null ? ' <small>/ month</small>' : ''}</div>
      <div class="d-title">${esc(whatText(l))}${l.type ? ', ' + esc(l.type.toLowerCase()) : ''}</div>
      <p class="d-sub">${esc(whereText(l))}${l.loc_approx ? ' (pin is approximate)' : ''}</p>
      <div class="links">${l.sources.filter(s => s.url || s.building_url).map(s => s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">Open on ${esc(siteName(s))}</a>` : `<a href="${esc(s.building_url)}" target="_blank" rel="noopener">Building page on ${esc(siteName(s))}</a>`).join('') || '<span class="d-sub">No link saved for this listing.</span>'}</div>

      <h2>Your call</h2>
      ${seg('billy')}${seg('michael')}
      <button class="star-btn ${r.star ? 'on' : ''}">${r.star ? '★ On the trip list' : '☆ Add to trip list'}</button>
      <textarea placeholder="Notes for each other" aria-label="Notes">${esc(r.notes || '')}</textarea><span class="saved" hidden>Saved</span>

      <h2>The basics</h2>
      <dl class="facts">
        ${fact('Dogs', ex.pets_code === 'Restrict' && l.pets === 'yes' ? 'Allowed, condo rules apply' : word(l.pets), tri(l.pets))}
        ${fact('Dishwasher', word(l.dishwasher), tri(l.dishwasher))}
        ${fact('Laundry', laundry[0], laundry[1])}
        ${fact('Outdoor space', word(l.outdoor), l.outdoor === 'yes' ? 'yes' : 'na')}
        ${fact('Move-in', moveText(l).replace(/^Available /, '').replace('Move-in date unknown', 'Not stated'), l.move_in === 'target' ? 'yes' : l.move_in === 'unknown' ? '' : 'na')}
        ${fact('Furnished', word(l.furnished), l.furnished === 'no' ? 'yes' : l.furnished === 'yes' ? 'no' : 'na')}
        ${ex.exposure ? fact('Faces', ex.exposure, 'na') : ''}
        ${ex.dom != null ? fact('Days listed', ex.dom, 'na') : ''}
        ${fact('Checked live', l.checked_live ? fmtDate(l.checked_live) : 'Not checked yet', l.checked_live ? 'yes' : '')}
      </dl>
      ${l.to_confirm.length ? `<p class="confirm">Ask before viewing: ${l.to_confirm.map(esc).join(', ')}.</p>` : ''}
      ${l.status === 'unverified' ? `<p class="confirm">Last confirmed live ${l.last_confirmed ? fmtDate(l.last_confirmed) : 'never'}. It may be gone.</p>` : ''}

      <h2>The neighbourhood</h2>
      ${loc ? `<ul class="measures">
        <li><span>☕</span><span><b>${loc.cafes_5min}</b> independent café${loc.cafes_5min === 1 ? '' : 's'} within 5 min, <b>${loc.cafes_10min}</b> within 10${loc.cafe_names.length ? ` (${loc.cafe_names.map(esc).join(', ')})` : ''}</span></li>
        <li><span>🍽</span><span><b>${loc.eateries_5min}</b> places to eat or drink within 5 min. Nearest busy strip: <b>${loc.strip_min ?? '20+'} min</b> walk</span></li>
        <li><span>🚋</span><span>${loc.transit_min != null ? `<b>${loc.transit_min} min</b> to ${loc.transit_kind === 'subway' ? 'subway' : 'streetcar'} (${esc(loc.transit_name || 'stop')})` : 'No transit stop within 25 min'}${loc.subway_min != null ? `, <b>${loc.subway_min} min</b> to ${esc(loc.subway_name)} subway` : ''}</span></li>
        ${loc.queer_share != null ? `<li><span>🏳️‍🌈</span><span><b>${Math.round(loc.queer_share * 100)}%</b> of Toronto's queer events are within a 40-min walk (<b>${loc.queer_venues}</b> venues)</span></li>` : ''}
        <li><span>◎</span><span>${loc.in_area ? 'Inside your search area' : `About ${loc.area_gap_m} m outside your search area`}${l.loc_approx ? '. These numbers are for the centre of the area, not the exact address' : ''}</span></li>
      </ul>` : '<p class="d-sub">No location yet, so nothing is measured. Open the listing for the address.</p>'}

      <h2>Why it scored ${l.score.total}</h2>
      <ul class="parts"><li><span>Starting score</span><span class="pts">50</span></li>${l.score.parts.map(p => `<li><span>${esc(p.label)}</span><span class="pts ${p.pts > 0 ? 'pos' : 'neg'}">${p.pts > 0 ? '+' : ''}${p.pts}</span></li>`).join('')}</ul>
      ${l.note ? `<h2>Photo read</h2><p class="desc">${esc(l.note.notes || '')}</p>` : ''}

      ${l.description ? `<h2>From the listing</h2><p class="desc">${esc(l.description)}</p>` : ''}
      ${ex.rooms && ex.rooms.length ? `<h2>Rooms</h2><ul class="rooms">${ex.rooms.map(x => `<li>${esc(x.name)}${x.m2 ? `, ${x.m2} m²` : ''}${x.features.length ? ` (${esc(x.features.join(', '))})` : ''}</li>`).join('')}</ul>` : ''}
      ${ex.inclusions ? `<p class="d-sub">Included: ${esc(ex.inclusions)}</p>` : ''}
    </div>`;
  }
  function select(id, scroll) {
    sel = id; const l = DATA.listings.find(x => x.id === id); if (!l) return;
    const d = $('#detail'); d.innerHTML = detailHTML(l); d.hidden = false; d.scrollTop = 0;
    document.querySelectorAll('.card').forEach(c => c.classList.toggle('sel', c.dataset.id === id));
    if (scroll) { const c = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`); c && c.scrollIntoView({ block: 'nearest' }); }
    renderMarkers();
    if (l.lat != null && map && !map.getBounds().pad(-0.15).contains([l.lat, l.lng])) map.panTo([l.lat, l.lng]);
    history.replaceState(null, '', '#' + encodeURIComponent(id));
  }
  function closeDetail() { if (sel == null) return; sel = null; $('#detail').hidden = true; renderMarkers(); document.querySelectorAll('.card.sel').forEach(c => c.classList.remove('sel')); history.replaceState(null, '', location.pathname); }

  // ---------- trip list ----------
  function updateTripCount() { const n = DATA.listings.filter(l => ratingOf(l).star).length; $('#tripCount').textContent = n || ''; }
  function renderTrip() {
    const rows = DATA.listings.filter(l => ratingOf(l).star);
    const groups = {}; rows.forEach(l => (groups[l.neighbourhood || 'Area not stated'] ||= []).push(l));
    $('#trip').innerHTML = `<h2>Trip list</h2><p class="d-sub">${rows.length ? `${rows.length} apartment${rows.length === 1 ? '' : 's'} to see, grouped by area. Print this page to take it along.` : 'Nothing here yet. Open an apartment and choose “Add to trip list”.'}</p>` +
      Object.keys(groups).sort().map(g => `<h3>${esc(g)}</h3>` + groups[g].sort(SORTS.score).map(l => {
        const r = ratingOf(l), p = photo(l);
        return `<div class="stop"><div class="thumb" ${p ? `style="background-image:url('${esc(p)}')"` : ''}>${p ? '' : 'No photo'}</div><div>
          <h4>${money(l.price)}, ${esc(whatText(l))}</h4>
          <p>${esc(whereText(l))}. ${esc(moveText(l))}.${l.status !== 'live' ? ` <b>${l.status === 'gone' ? 'No longer listed.' : 'Not confirmed live this week.'}</b>` : ''}</p>
          ${l.to_confirm.length ? `<p class="ask">Ask: ${l.to_confirm.map(esc).join(', ')}</p>` : ''}
          ${r.notes ? `<p>Notes: ${esc(r.notes)}</p>` : ''}
          <p>${l.sources.filter(s => s.url).map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(siteName(s))}</a>`).join(', ')} <a href="#${encodeURIComponent(l.id)}" data-open="${esc(l.id)}">Details</a></p>
        </div></div>`; }).join('')).join('');
  }
  function setView(v) {
    view = v; $('#browse').hidden = v !== 'browse'; $('#trip').hidden = v !== 'trip';
    document.querySelectorAll('.views [data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    if (v === 'trip') renderTrip(); else setTimeout(() => map && map.invalidateSize(), 0);
  }

  // ---------- header ----------
  function renderFreshness() {
    const today = new Date(DATA.today + 'T12:00:00');
    const parts = Object.values(DATA.sources).map(s => {
      if (!s.refreshed_at) return `<span class="stale">${esc(s.label)}: not loaded yet</span>`;
      const d = new Date(s.refreshed_at.length <= 10 ? s.refreshed_at + 'T12:00:00' : s.refreshed_at);
      const days = Math.round((today - d) / 864e5);
      const when = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
      return `<span class="${days > 2 ? 'stale' : ''}">${esc(s.label)}: ${s.count} listings, refreshed ${when}</span>`;
    });
    // A copy hosted without the local server: say how old it is, and that edits stay in this browser.
    if (!canSave) parts.push(`<span class="stale">Read-only copy from ${esc(new Date(DATA.generated_at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}; stars and notes you change stay on this device</span>`);
    $('#freshness').innerHTML = parts.join(' &nbsp;|&nbsp; ');
  }

  // ---------- events ----------
  function refresh() { renderList(); renderMarkers(); }
  $('#filters').addEventListener('input', e => {
    const f = e.target; if (!f.name) return;
    F[f.name] = f.type === 'checkbox' ? f.checked : f.value; LIMIT = 60; refresh();
  });
  $('#list').addEventListener('click', e => { if (e.target.closest('.more')) { LIMIT += 60; return refresh(); } const c = e.target.closest('.card'); c && select(c.dataset.id); });
  $('#list').addEventListener('keydown', e => {
    const c = e.target.closest('.card'); if (!c) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(c.dataset.id); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = e.key === 'ArrowDown' ? c.nextElementSibling : c.previousElementSibling; if (n && n.classList.contains('card')) { n.focus(); select(n.dataset.id); } }
  });
  $('#detail').addEventListener('click', e => {
    const l = DATA.listings.find(x => x.id === sel); if (!l) return;
    if (e.target.closest('.d-close')) return closeDetail();
    const b = e.target.closest('.seg button');
    if (b) { const who = b.parentElement.dataset.who, v = ratingOf(l)[who] === b.dataset.v ? null : b.dataset.v; saveRating(l, { [who]: v }).then(() => { b.parentElement.querySelectorAll('button').forEach(x => { x.classList.toggle('on', x.dataset.v === v); x.setAttribute('aria-pressed', x.dataset.v === v); }); }); }
    const s = e.target.closest('.star-btn');
    if (s) { const on = !ratingOf(l).star; saveRating(l, { star: on }).then(() => { s.classList.toggle('on', on); s.textContent = on ? '★ On the trip list' : '☆ Add to trip list'; }); }
  });
  let noteTimer;
  $('#detail').addEventListener('input', e => {
    if (e.target.tagName !== 'TEXTAREA') return; const l = DATA.listings.find(x => x.id === sel), val = e.target.value, tag = $('#detail .saved');
    clearTimeout(noteTimer); noteTimer = setTimeout(() => saveRating(l, { notes: val }).then(() => { if (tag) { tag.hidden = false; setTimeout(() => tag.hidden = true, 1500); } }), 500);
  });
  document.querySelector('.views').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'mapToggle') { document.body.classList.toggle('show-map'); b.textContent = document.body.classList.contains('show-map') ? 'List' : 'Map'; setTimeout(() => map.invalidateSize(), 0); return; }
    setView(b.dataset.view);
  });
  $('#trip').addEventListener('click', e => { const a = e.target.closest('[data-open]'); if (a) { e.preventDefault(); setView('browse'); F.unverified = true; $('#filters [name=unverified]').checked = true; refresh(); select(a.dataset.open, true); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDetail(); });

  // ---------- boot ----------
  (async () => {
    initMap();
    try { DATA = await (await fetch('data/listings.json', { cache: 'no-store' })).json(); }
    catch (e) { $('#list').innerHTML = '<li class="empty">No listings file yet. Run the refresh (uv run python -m aptb.build) and reload.</li>'; return; }
    try { const r = await fetch('api/ratings'); if (!r.ok) throw 0; RATINGS = await r.json(); }
    catch (e) {
      // No local server (a hosted copy): start from the ratings baked in at publish time, then this browser's own edits.
      canSave = false;
      try { RATINGS = await (await fetch('data/ratings.json', { cache: 'no-store' })).json(); } catch (e2) {}
      try { Object.assign(RATINGS, JSON.parse(localStorage.getItem('aptb-ratings') || '{}')); } catch (e2) {}
    }
    const ranked = DATA.listings.filter(l => !l.reasons.length && l.status === 'live').map(l => l.score.total).sort((a, b) => b - a);
    if (ranked.length > 8) CUTS = TIER_SHARE.map(p => ranked[Math.floor(ranked.length * p)]);
    $('#scoreKey').innerHTML = 'Score ' + CUTS.slice(0, 4).map((c, i) => `<i class="pin-demo t${6 - i}"></i>${c}+`).join(' ');
    $('#targetLabel').textContent = `Move-in ${windowText()} only`;
    renderFreshness(); refresh(); updateTripCount();
    const id = decodeURIComponent(location.hash.slice(1)); if (id && DATA.listings.some(l => l.id === id)) select(id, true);
  })();
})();
