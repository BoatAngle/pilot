// More practice pages, with the kinds of controls real sites use (own dropdowns, paging, steppers, drag, pop-ups).
window.EXTRA = ({ S, D, $, main, title, toast, esc }) => {
  const card = (h) => { const c = $(`<div class="card">${h}</div>`); main.append(c); return c; };
  const q = (c, s) => c.querySelector(s), all = (c, s) => [...c.querySelectorAll(s)];
  const opts = (xs, cur) => xs.map((x) => `<option ${x === cur ? 'selected' : ''}>${x}</option>`).join('');
  if (D.popup) setTimeout(() => {
    const [h, p, no] = D.popup;
    const m = $(`<div class="modal-back"><div class="modal" role="dialog" aria-modal="true" aria-label="${h}"><h3>${h}</h3><p>${p}</p><p class="row"><button class="primary">Yes, please</button><button id="pno">${no}</button></p></div></div>`);
    document.body.append(m);
    m.querySelector('#pno').onclick = () => m.remove();
    m.querySelector('.primary').onclick = () => { S.state.popup = 'accepted'; m.remove(); };
  }, D.popupMs || 0);

  return {
    orders() {
      title('Orders', `${D.orders.length} orders`);
      S.state = { orders: D.orders.map((o) => ({ ...o })) };
      const c = card(`<div class="row"><label for="st" style="margin:0">Status</label><select id="st">${opts(['All', 'Pending', 'Shipped', 'Refunded'])}</select><input type="search" id="q" placeholder="Search orders"></div>
        <table><thead><tr><th>Order</th><th>Customer</th><th><button id="tot">Total ↕</button></th><th>Status</th><th></th></tr></thead><tbody></tbody></table>
        <div class="row"><button id="prev">Previous</button><span id="pg"></span><button id="next">Next page</button></div>`);
      let page = 0, dir = 0; const size = 6;
      const render = () => {
        const s = q(c, '#st').value, t = q(c, '#q').value.toLowerCase();
        let xs = S.state.orders.filter((o) => (s === 'All' || o.status === s) && (!t || `${o.id} ${o.who}`.toLowerCase().includes(t)));
        if (dir) xs = [...xs].sort((a, b) => dir * (a.total - b.total));
        const n = Math.max(1, Math.ceil(xs.length / size)); page = Math.min(page, n - 1);
        q(c, 'tbody').innerHTML = xs.slice(page * size, page * size + size).map((o) => `<tr><td>#${o.id}</td><td>${esc(o.who)}</td><td>$${o.total.toFixed(2)}</td><td>${o.status}</td><td>${o.status === 'Pending' ? `<button data-s="${o.id}" aria-label="Mark #${o.id} shipped">Mark shipped</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5">No orders</td></tr>';
        q(c, '#pg').textContent = `Page ${page + 1} of ${n} · ${xs.length} orders`; q(c, '#prev').disabled = !page; q(c, '#next').disabled = page >= n - 1;
        all(c, '[data-s]').forEach((b) => (b.onclick = () => { S.state.orders.find((o) => o.id === +b.dataset.s).status = 'Shipped'; toast('Updated'); render(); }));
      };
      q(c, '#st').onchange = q(c, '#q').oninput = () => { page = 0; render(); };
      q(c, '#tot').onclick = () => { dir = dir === 1 ? -1 : 1; render(); };
      q(c, '#prev').onclick = () => { page--; render(); }; q(c, '#next').onclick = () => { page++; render(); };
      render();
    },
    compose() {
      title('New message', 'Gym Mail'); S.state = { sent: null, draft: null };
      const c = card(`<label for="to">To</label><input id="to" type="email"><label for="su">Subject</label><input id="su" type="text"><label for="bo">Message</label><textarea id="bo" rows="7" style="width:95%"></textarea>
        <p class="row"><button class="primary" id="send">Send</button><button id="save">Save draft</button><button id="disc">Discard</button></p><p id="s" role="status"></p>`);
      const get = () => ({ to: q(c, '#to').value.trim(), subject: q(c, '#su').value.trim(), body: q(c, '#bo').value.trim() });
      q(c, '#send').onclick = () => { const m = get(); if (!/@/.test(m.to)) { q(c, '#s').textContent = 'Enter a valid address'; return; } S.state.sent = m; c.innerHTML = `<h2>Message sent</h2><p>To ${esc(m.to)}</p>`; };
      q(c, '#save').onclick = () => { S.state.draft = get(); q(c, '#s').textContent = 'Draft saved'; };
      q(c, '#disc').onclick = () => { all(c, 'input,textarea').forEach((e) => (e.value = '')); };
    },
    chat() {
      title('Chat', 'Gym Talk'); S.state = { sent: [] };
      const c = card(`<div style="display:flex;gap:20px"><nav aria-label="Conversations">${D.people.map((p) => `<div><button data-p="${esc(p)}">${esc(p)}</button></div>`).join('')}</nav><section style="flex:1"><h2 id="h"></h2><div id="log" style="min-height:120px"></div><div class="row"><input id="m" type="text" style="flex:1"><button id="go" aria-label="Send">➤</button></div></section></div>`);
      let who = D.people[0];
      const render = () => { q(c, '#h').textContent = who; q(c, '#m').placeholder = `Message ${who}`; q(c, '#log').innerHTML = [...(D.log[who] || []).map((t) => `${who}: ${t}`), ...S.state.sent.filter((x) => x.to === who).map((x) => `You: ${x.text}`)].map((t) => `<p>${esc(t)}</p>`).join(''); };
      const send = () => { const t = q(c, '#m').value.trim(); if (t) { S.state.sent.push({ to: who, text: t }); q(c, '#m').value = ''; render(); } };
      all(c, '[data-p]').forEach((b) => (b.onclick = () => { who = b.dataset.p; render(); }));
      q(c, '#go').onclick = send; q(c, '#m').onkeydown = (e) => { if (e.key === 'Enter') send(); };
      render();
    },
    checkout() {
      title('Checkout', 'Corner Store'); S.state = { ordered: null }; let promo = null;
      const c = card(`<h2>Your order</h2>${D.items.map((i) => `<p>${esc(i)}</p>`).join('')}<fieldset style="border:0;padding:0"><legend>Delivery</legend>${['Standard (free)', 'Express ($6)', 'Pick up in store'].map((x, i) => `<label><input type="radio" name="d" value="${x}" ${i ? '' : 'checked'}> ${x}</label>`).join('')}</fieldset>
        <label><input type="checkbox" id="gift"> This is a gift</label><label for="pc">Promo code</label><div class="row"><input id="pc" type="text"><button id="ap">Apply</button></div><p id="pm" role="status"></p><label for="nt">Delivery note</label><input id="nt" type="text"><p><button class="primary" id="po">Place order</button></p>`);
      q(c, '#ap').onclick = () => { const v = q(c, '#pc').value.trim().toUpperCase(); promo = v === 'SAVE10' || v === 'WELCOME5' ? v : null; q(c, '#pm').textContent = promo ? `${promo} applied` : 'That code is not valid'; };
      q(c, '#po').onclick = () => { S.state.ordered = { delivery: q(c, '[name=d]:checked').value, gift: q(c, '#gift').checked, promo, note: q(c, '#nt').value.trim() }; c.innerHTML = '<h2>Thank you!</h2><p>Your order is on its way.</p>'; };
    },
    profile() {
      title('Edit profile', 'Acme Cloud'); S.state = { saved: null }; const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const c = card(`<label for="dn">Display name</label><input id="dn" type="text" value="${esc(D.name)}"><label for="ph">Phone</label><input id="ph" type="text" placeholder="555-123-4567"><label>Birthday</label><div class="row"><select aria-label="Month">${opts(['Month', ...M])}</select><select aria-label="Day">${opts(['Day', ...Array.from({ length: 31 }, (_, i) => String(i + 1))])}</select><select aria-label="Year">${opts(['Year', ...Array.from({ length: 60 }, (_, i) => String(2008 - i))])}</select></div>
        <label for="bio">About</label><textarea id="bio" rows="3" style="width:90%"></textarea><p id="err" role="alert" style="color:#b00"></p><p><button class="primary" id="sv">Save profile</button></p>`);
      q(c, '#sv').onclick = () => {
        const s = all(c, 'select').map((x) => x.value), ph = q(c, '#ph').value.trim();
        const e = !/^\d{3}-\d{3}-\d{4}$/.test(ph) ? 'Phone must look like 555-123-4567' : s.some((x, i) => x === ['Month', 'Day', 'Year'][i]) ? 'Choose your birthday' : '';
        q(c, '#err').textContent = e; if (e) return;
        S.state.saved = { name: q(c, '#dn').value.trim(), phone: ph, birthday: s.join(' '), bio: q(c, '#bio').value.trim() }; toast('Profile saved'); q(c, '#sv').textContent = 'Saved ✓';
      };
    },
    files() {
      title('My files', 'Gym Drive'); S.state = { files: D.files.map((f) => ({ name: f, folder: 'My files' })), trash: [] };
      const c = card(`<div class="row"><input type="search" id="q" aria-label="Search files" placeholder="Search files"><button id="del" disabled>Delete</button><label for="mv" style="margin:0">Move to</label><select id="mv" disabled>${opts(['Choose…', ...D.folders])}</select></div><table><thead><tr><th></th><th>Name</th><th>Folder</th></tr></thead><tbody></tbody></table>`);
      const on = new Set();
      const render = () => {
        const t = q(c, '#q').value.toLowerCase();
        q(c, 'tbody').innerHTML = S.state.files.filter((f) => f.name.toLowerCase().includes(t)).map((f) => `<tr><td><input type="checkbox" aria-label="Select ${esc(f.name)}" data-n="${esc(f.name)}" ${on.has(f.name) ? 'checked' : ''}></td><td>${esc(f.name)}</td><td>${f.folder}</td></tr>`).join('');
        all(c, '[data-n]').forEach((b) => (b.onchange = () => { b.checked ? on.add(b.dataset.n) : on.delete(b.dataset.n); bar(); })); bar();
      };
      const bar = () => { q(c, '#del').disabled = q(c, '#mv').disabled = !on.size; };
      q(c, '#q').oninput = render;
      q(c, '#del').onclick = () => { S.state.trash.push(...on); S.state.files = S.state.files.filter((f) => !on.has(f.name)); toast(`${on.size} deleted`); on.clear(); render(); };
      q(c, '#mv').onchange = (e) => { S.state.files.forEach((f) => { if (on.has(f.name)) f.folder = e.target.value; }); on.clear(); e.target.selectedIndex = 0; toast('Moved'); render(); };
      render();
    },
    home() {
      title('Home', 'Smart home'); S.state = { rooms: JSON.parse(JSON.stringify(D.rooms)) };
      const c = card(''); const render = () => {
        c.innerHTML = S.state.rooms.map((r, i) => `<section aria-label="${r.name}"><h3>${r.name}</h3><div class="row"><button role="switch" aria-checked="${r.light}" aria-label="${r.name} light" data-l="${i}">${r.light ? 'On' : 'Off'}</button><label style="margin:0">Temperature <input type="range" min="15" max="28" value="${r.temp}" aria-label="${r.name} temperature" data-t="${i}"></label><span>${r.temp}°</span></div></section>`).join('');
        all(c, '[data-l]').forEach((b) => (b.onclick = () => { const r = S.state.rooms[b.dataset.l]; r.light = !r.light; render(); }));
        all(c, '[data-t]').forEach((b) => (b.oninput = b.onchange = () => { S.state.rooms[b.dataset.t].temp = +b.value; b.closest('.row').querySelector('span').textContent = b.value + '°'; }));
      }; render();
    },
    help() {
      title('Help center', 'Acme Cloud'); S.state = { opened: [] };
      const c = card(D.faq.map((f, i) => `<div><h3><button aria-expanded="false" data-i="${i}">${esc(f.q)}</button></h3><div id="a${i}"></div></div>`).join(''));
      all(c, '[data-i]').forEach((b) => (b.onclick = () => { const i = b.dataset.i, o = b.getAttribute('aria-expanded') === 'true'; b.setAttribute('aria-expanded', String(!o)); q(c, '#a' + i).innerHTML = o ? '' : `<p>${esc(D.faq[i].a)}</p>`; S.state.opened.push(+i); }));
    },
    survey() {
      title('Feedback', 'Two minutes'); S.state = { sent: null };
      const c = card(D.qs.map((x, i) => `<fieldset style="border:0;padding:6px 0"><legend>${esc(x.q)}</legend>${x.a.map((a) => `<label style="display:inline-block;margin-right:12px"><input type="radio" name="q${i}" value="${a}"> ${a}</label>`).join('')}</fieldset>`).join('') + `<label for="cm">Anything else?</label><textarea id="cm" rows="2" style="width:90%"></textarea><p id="err" role="alert"></p><button class="primary" id="go">Submit feedback</button>`);
      q(c, '#go').onclick = () => { const a = D.qs.map((_, i) => q(c, `[name=q${i}]:checked`)?.value); if (a.some((x) => !x)) { q(c, '#err').textContent = 'Please answer every question'; return; } S.state.sent = { a, comment: q(c, '#cm').value.trim() }; c.innerHTML = '<h2>Thanks for your feedback!</h2>'; };
    },
    flights() {
      title('Find flights', 'Gym Air'); S.state = { picked: null }; let n = 1; const f = { from: '', to: '' };
      const c = card(`<div class="row">${['from', 'to'].map((k) => `<div style="position:relative"><label for="${k}">${k === 'from' ? 'From' : 'To'}</label><input id="${k}" type="text" role="combobox" aria-expanded="false" autocomplete="off"><div id="${k}l" role="listbox" class="menu" style="display:none;top:60px"></div></div>`).join('')}</div>
        <label for="dd">Day</label><select id="dd">${opts(['Choose…', ...D.days])}</select><div class="row"><span>Travellers</span><button id="m" aria-label="One less traveller">−</button><span id="n">1</span><button id="p" aria-label="One more traveller">+</button></div><p><button class="primary" id="go">Search flights</button></p><div id="r"></div>`);
      for (const k of ['from', 'to']) { const i = q(c, '#' + k), l = q(c, `#${k}l`);
        i.oninput = () => { const t = i.value.toLowerCase(); f[k] = ''; const xs = t ? D.cities.filter((x) => x.toLowerCase().includes(t)) : []; l.innerHTML = xs.map((x) => `<div role="option" tabindex="-1">${x}</div>`).join(''); l.style.display = xs.length ? 'block' : 'none'; i.setAttribute('aria-expanded', String(!!xs.length)); all(l, '[role=option]').forEach((o) => (o.onclick = () => { i.value = f[k] = o.textContent; l.style.display = 'none'; l.innerHTML = ''; })); }; }
      q(c, '#m').onclick = () => { n = Math.max(1, n - 1); q(c, '#n').textContent = n; }; q(c, '#p').onclick = () => { n++; q(c, '#n').textContent = n; };
      q(c, '#go').onclick = () => { const d = q(c, '#dd').value; if (!f.from || !f.to || d === 'Choose…') return toast('Choose both cities from the list, and a day');
        q(c, '#r').innerHTML = `<h3>${f.from} to ${f.to}, ${d}</h3>` + D.flights.map((x, i) => `<div class="row"><span>${x.time}</span><span>${x.stops ? x.stops + ' stop' : 'Direct'}</span><b>$${x.price}</b><button data-i="${i}" aria-label="Select ${x.time} flight">Select</button></div>`).join('');
        all(c, '[data-i]').forEach((b) => (b.onclick = () => { S.state.picked = { ...f, day: d, n, time: D.flights[b.dataset.i].time }; q(c, '#r').innerHTML = `<h3>Selected the ${S.state.picked.time} flight</h3>`; })); };
    },
    board() {
      title('Project board', 'Sprint 12'); S.state = { cards: D.cards.map((x) => ({ ...x })) };
      const c = card(''); const cols = ['To do', 'In progress', 'Done'];
      const render = () => {
        c.innerHTML = `<div style="display:flex;gap:16px">${cols.map((k) => `<section data-c="${k}" role="group" aria-label="${k}" style="flex:1;min-height:260px;background:#f3f3f6;padding:8px;border-radius:8px"><h3>${k}</h3>${S.state.cards.filter((x) => x.col === k).map((x) => `<div class="card" draggable="true" data-t="${esc(x.t)}">${esc(x.t)} <button aria-haspopup="menu" aria-label="Actions for ${esc(x.t)}">⋯</button></div>`).join('')}</section>`).join('')}</div><div id="menu"></div>`;
        const mv = (t, k) => { S.state.cards.find((x) => x.t === t).col = k; render(); };
        all(c, '[draggable]').forEach((d) => { d.ondragstart = (e) => e.dataTransfer.setData('text', d.dataset.t);
          d.querySelector('button').onclick = () => { const m = q(c, '#menu'); m.innerHTML = `<div class="menu" role="menu" aria-label="Actions">${cols.map((k) => `<button role="menuitem">Move to ${k}</button>`).join('')}</div>`; all(m, 'button').forEach((b, i) => (b.onclick = () => mv(d.dataset.t, cols[i]))); }; });
        all(c, '[data-c]').forEach((s) => { s.ondragover = (e) => e.preventDefault(); s.ondrop = (e) => { e.preventDefault(); mv(e.dataTransfer.getData('text'), s.dataset.c); }; });
      }; render();
    },
    recipes() {
      title('Recipes', 'Gym Kitchen'); S.state = { saved: [] };
      const c = card(`<label for="in">Main ingredient</label><input id="in" type="text"><label for="mx">Ready in</label><select id="mx">${opts(['Any time', '20 minutes', '40 minutes', '60 minutes'])}</select><label><input type="checkbox" id="vg"> Vegetarian only</label><p><button class="primary" id="go">Find recipes</button></p><div id="r"></div>`);
      q(c, '#go').onclick = () => {
        const i = q(c, '#in').value.trim().toLowerCase(), m = parseInt(q(c, '#mx').value) || 999, v = q(c, '#vg').checked;
        const xs = D.recipes.filter((x) => x.main.toLowerCase() === i && x.min <= m && (!v || x.veg));
        q(c, '#r').innerHTML = `<h3>${xs.length} recipes</h3>` + xs.map((x) => `<div class="row"><span>${esc(x.name)}</span><span>${x.min} min</span><span>${x.veg ? 'Vegetarian' : ''}</span><button data-n="${esc(x.name)}" aria-label="Save ${esc(x.name)}">Save</button></div>`).join('');
        all(c, '[data-n]').forEach((b) => (b.onclick = () => { S.state.saved.push(b.dataset.n); b.textContent = 'Saved'; b.disabled = true; }));
      };
    },
    expenses() {
      title('Expenses', 'Shared flat'); S.state = { items: D.items.map((x) => ({ ...x })) };
      const c = card(`<table><thead><tr><th>What</th><th>Amount</th><th>Category</th><th>Paid by</th></tr></thead><tbody></tbody></table><h2>New expense</h2><label for="w">What</label><input id="w" type="text"><label for="a">Amount</label><input id="a" type="text" placeholder="0.00"><label for="k">Category</label><select id="k">${opts(['Choose…', 'Food', 'Travel', 'Home', 'Fun'])}</select>
        <div style="position:relative"><label for="p">Paid by</label><input id="p" type="text" role="combobox" aria-expanded="false" autocomplete="off"><div id="pl" role="listbox" class="menu" style="display:none;top:60px"></div></div><p id="err" role="alert" style="color:#b00"></p><p><button class="primary" id="go">Add expense</button></p>`);
      const render = () => { q(c, 'tbody').innerHTML = S.state.items.map((x) => `<tr><td>${esc(x.what)}</td><td>$${x.amount.toFixed(2)}</td><td>${x.cat}</td><td>${x.by}</td></tr>`).join(''); };
      let by = ''; const i = q(c, '#p'), l = q(c, '#pl');
      i.oninput = () => { by = ''; const t = i.value.toLowerCase(), xs = t ? D.people.filter((x) => x.toLowerCase().includes(t)) : []; l.innerHTML = xs.map((x) => `<div role="option" tabindex="-1">${x}</div>`).join(''); l.style.display = xs.length ? 'block' : 'none'; i.setAttribute('aria-expanded', String(!!xs.length)); all(l, '[role=option]').forEach((o) => (o.onclick = () => { i.value = by = o.textContent; l.style.display = 'none'; i.setAttribute('aria-expanded', 'false'); })); };
      q(c, '#go').onclick = () => {
        const what = q(c, '#w').value.trim(), amount = parseFloat(q(c, '#a').value.replace('$', '')), cat = q(c, '#k').value;
        const e = !what ? 'Say what it was' : !(amount > 0) ? 'Enter an amount' : cat === 'Choose…' ? 'Choose a category' : !by ? 'Choose who paid from the list' : '';
        q(c, '#err').textContent = e; if (e) return;
        S.state.items.push({ what, amount, cat, by }); toast('Added'); all(c, 'input').forEach((x) => (x.value = '')); q(c, '#k').selectedIndex = 0; by = ''; render();
      };
      render();
    },
    alarms() {
      title('Alarms', 'Clock'); S.state = { alarms: D.alarms.map((x) => ({ ...x })) }; const W = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      const c = card(''); const list = () => {
        c.innerHTML = S.state.alarms.map((x, i) => `<div class="row"><b>${x.time}</b><span>${esc(x.label)}</span><span>${x.days.join(' ') || 'Once'}</span><button role="switch" aria-checked="${x.on}" aria-label="${x.time} alarm" data-i="${i}">${x.on ? 'On' : 'Off'}</button></div>`).join('') + '<p><button id="new">New alarm</button></p>';
        all(c, '[data-i]').forEach((b) => (b.onclick = () => { const x = S.state.alarms[b.dataset.i]; x.on = !x.on; list(); }));
        q(c, '#new').onclick = () => {
          const m = $(`<div class="modal-back"><div class="modal" role="dialog" aria-modal="true" aria-label="New alarm"><h3>New alarm</h3><div class="row"><select aria-label="Hour">${opts(Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')), '08')}</select><select aria-label="Minute">${opts(['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55'])}</select></div><label for="lb">Label</label><input id="lb" type="text"><fieldset style="border:0;padding:0"><legend>Repeat</legend>${W.map((d) => `<label style="display:inline-block"><input type="checkbox" value="${d}"> ${d}</label>`).join(' ')}</fieldset><p class="row"><button id="no">Cancel</button><button class="primary" id="ok">Create alarm</button></p></div></div>`);
          document.body.append(m); q(m, '#no').onclick = () => m.remove();
          q(m, '#ok').onclick = () => { const s = all(m, 'select').map((x) => x.value); S.state.alarms.push({ time: s.join(':'), label: q(m, '#lb').value.trim(), days: all(m, ':checked').filter((x) => x.type === 'checkbox').map((x) => x.value), on: true }); m.remove(); list(); };
        };
      }; list();
    },
    grades() {
      title('Grades', 'Class 4B'); S.state = { saved: null };
      const c = card(`<table><thead><tr><th>Student</th>${D.subjects.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${D.rows.map((r, i) => `<tr><td>${esc(r.name)}</td>${D.subjects.map((x, j) => `<td><input type="text" size="3" aria-label="${esc(r.name)} ${x}" data-i="${i}" data-j="${j}" value="${r.marks[j]}"></td>`).join('')}</tr>`).join('')}</tbody></table><p><button class="primary" id="go" disabled>Save grades</button></p>`);
      all(c, 'input').forEach((x) => (x.oninput = () => { q(c, '#go').disabled = false; }));
      q(c, '#go').onclick = () => { S.state.saved = D.rows.map((r, i) => ({ name: r.name, marks: D.subjects.map((_, j) => Number(q(c, `[data-i="${i}"][data-j="${j}"]`).value)) })); toast('Grades saved'); q(c, '#go').disabled = true; };
    },
    playlist() {
      title('Playlist', 'Gym Music'); S.state = { songs: [...D.songs] };
      const c = card(''); const render = () => {
        c.innerHTML = `<ol>${S.state.songs.map((x, i) => `<li><span>${esc(x)}</span> <button data-u="${i}" aria-label="Move ${esc(x)} up" ${i ? '' : 'disabled'}>↑</button><button data-d="${i}" aria-label="Move ${esc(x)} down" ${i < S.state.songs.length - 1 ? '' : 'disabled'}>↓</button><button data-x="${i}" aria-label="Remove ${esc(x)}">✕</button></li>`).join('')}</ol><label for="s">Add a song</label><input id="s" type="text"><button id="go">Add</button>`;
        const mv = (i, j) => { const x = S.state.songs; [x[i], x[j]] = [x[j], x[i]]; render(); };
        all(c, '[data-u]').forEach((b) => (b.onclick = () => mv(+b.dataset.u, +b.dataset.u - 1))); all(c, '[data-d]').forEach((b) => (b.onclick = () => mv(+b.dataset.d, +b.dataset.d + 1)));
        all(c, '[data-x]').forEach((b) => (b.onclick = () => { S.state.songs.splice(+b.dataset.x, 1); render(); }));
        q(c, '#go').onclick = () => { const t = q(c, '#s').value.trim(); if (t) { S.state.songs.push(t); render(); } };
      }; render();
    },
    contact() {
      title('Contact', 'Corner Workshop'); S.state = { sent: null };
      const c = card(`<label for="n">Your name</label><input id="n" type="text"><label for="k">Topic</label><select id="k">${opts(['Choose…', 'General', 'Orders', 'Repairs'])}</select><label for="t">Message</label><textarea id="t" rows="4" style="width:90%"></textarea><p id="err" role="alert"></p><p class="row"><button id="clr">Clear</button><button class="primary" id="go">${esc(D.label)}</button></p>`);
      q(c, '#clr').onclick = () => { all(c, 'input,textarea').forEach((x) => (x.value = '')); q(c, '#k').selectedIndex = 0; };
      q(c, '#go').onclick = () => { const m = { name: q(c, '#n').value.trim(), topic: q(c, '#k').value, text: q(c, '#t').value.trim() }; if (!m.name || !m.text || m.topic === 'Choose…') { q(c, '#err').textContent = 'Please fill in everything'; return; } S.state.sent = m; c.innerHTML = '<h2>Thank you, your message is on its way</h2>'; };
    },
    announce() {
      title('Announcements', 'Residents’ board'); S.state = { out: null };
      const c = card(`<label for="h">Headline</label><input id="h" type="text"><label for="t">Text</label><textarea id="t" rows="4" style="width:90%"></textarea><label for="g">Who sees it</label><select id="g">${opts(['Everyone', 'Floor 1', 'Floor 2', 'Floor 3'])}</select><p class="row"><button id="pv">Preview</button><button class="primary" id="go">${esc(D.label)}</button></p><div id="o"></div>`);
      const get = () => ({ head: q(c, '#h').value.trim(), text: q(c, '#t').value.trim(), who: q(c, '#g').value });
      q(c, '#pv').onclick = () => { const a = get(); q(c, '#o').innerHTML = `<h3>${esc(a.head)}</h3><p>${esc(a.text)}</p>`; };
      q(c, '#go').onclick = () => { S.state.out = get(); c.innerHTML = `<h2>Announced to ${S.state.out.who === 'Everyone' ? 'everyone' : S.state.out.who}</h2>`; };
    },
  };
};
