(function () {
  const C = window.HC_CONFIG;
  const sb = supabase.createClient(C.supabaseUrl, C.supabaseKey);
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const PLACES = HCGame.PLACES;
  const P = (id) => PLACES.find((p) => p.id === id) || PLACES[0];
  const RANKS = ["Couch Rookie", "Errand Runner", "Task Hustler", "Street Sweeper", "Chore Boss", "Clean Kingpin", "City Legend"];
  const COLORS = ["#ff6b4a", "#36d6c3", "#ffc23d", "#b06bff", "#4ab8ff", "#ff8fc7", "#5fd38a"];
  const money = (n) => "$" + Number(n || 0).toLocaleString();

  let session = null, me = null, fam = null, members = [], chores = [], jobs = [], rewards = [], reds = [], grades = [], notes = [];
  let tab = "map", sheetOpen = false, game = null, channel = null, loadTimer = 0, started = false;
  let markersCache = {}, messCache = 0;

  /* ---------------- small helpers ---------------- */
  let toastTimer = 0;
  function toast(msg, err) {
    const t = $("#toast"); t.textContent = msg; t.className = "toast on" + (err ? " err" : "");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = "toast"), 4200);
  }
  const errText = (e) => (e && (e.message || e.error_description || e.error)) || "Something went wrong";
  function fmtTime(t) {
    if (!t) return "";
    const [h, m] = t.split(":").map(Number);
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  }
  const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  function ago(ts) {
    const s = (Date.now() - new Date(ts)) / 1000;
    if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + " h ago"; return Math.floor(s / 86400) + " d ago";
  }
  const dnum = (d) => { const [y, m, dd] = d.split("-").map(Number); return Math.round(Date.UTC(y, m - 1, dd) / 864e5); };
  function dayLabel(d, today) {
    const n = dnum(d) - dnum(today);
    if (n <= 0) return "today"; if (n === 1) return "tomorrow"; return `in ${n} days`;
  }
  function untilText(ts) {
    const m = Math.max(0, Math.round((new Date(ts) - Date.now()) / 60000));
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
  }
  const memberName = (id) => (members.find((m) => m.id === id) || {}).name || "Someone";
  const memberColor = (id) => COLORS[Math.max(0, members.findIndex((m) => m.id === id)) % COLORS.length];
  const urlCache = new Map();
  async function signed(bucket, path) {
    const k = bucket + "/" + path;
    if (urlCache.has(k)) return urlCache.get(k);
    const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, 3600);
    if (error) throw error;
    urlCache.set(k, data.signedUrl);
    return data.signedUrl;
  }
  async function upload(bucket, path, blob, type) {
    const { error } = await sb.storage.from(bucket).upload(path, blob, { contentType: type, upsert: false });
    if (error) throw error;
    return path;
  }

  /* ---------------- auth screens ---------------- */
  function showAuth() {
    started = false; me = null;
    if (channel) { sb.removeChannel(channel); channel = null; }
    $("#boot").hidden = true; $("#app").hidden = true; $("#auth").hidden = false;
  }
  $$("[data-auth]").forEach((b) => b.addEventListener("click", () => {
    $$("[data-auth]").forEach((x) => x.setAttribute("aria-selected", x === b));
    $("#signin").hidden = b.dataset.auth !== "in"; $("#signup").hidden = b.dataset.auth !== "up"; $("#authMsg").textContent = "";
  }));
  const planVal = () => ($("input[name=plan]:checked") || {}).value;
  function planUI() {
    $("#famNameRow").hidden = planVal() !== "family";
    $("#codeRow").hidden = planVal() !== "join";
  }
  $$("input[name=plan]").forEach((r) => r.addEventListener("change", planUI));
  $("#upYear").addEventListener("input", () => {
    const y = Number($("#upYear").value), kid = /^\d{4}$/.test($("#upYear").value) && new Date().getFullYear() - y < 13;
    $("#kidMsg").hidden = !kid; $("#upBtn").disabled = kid;
  });
  let codeTimer = 0;
  $("#upCode").addEventListener("input", () => {
    clearTimeout(codeTimer);
    const code = $("#upCode").value.trim();
    $("#codeMsg").textContent = "";
    if (code.length < 6) return;
    codeTimer = setTimeout(async () => {
      const { data } = await sb.rpc("check_invite", { p_code: code });
      $("#codeMsg").textContent = data ? `You'll join: ${data}` : "That code wasn't found";
    }, 300);
  });
  const toEmail = (id) => (id.includes("@") ? id.trim() : `${id.trim().toLowerCase()}@${C.kidDomain}`);
  $("#signin").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#authMsg"); msg.textContent = "Signing in…";
    const { error } = await sb.auth.signInWithPassword({ email: toEmail($("#inId").value), password: $("#inPw").value });
    if (error) {
      msg.textContent = /confirm/i.test(error.message) ? "Confirm your email first. Check your inbox for the link."
        : /invalid/i.test(error.message) ? "Wrong email, username or password." : error.message;
    } else msg.textContent = "";
  });
  $("#forgot").addEventListener("click", async () => {
    const id = $("#inId").value.trim(), msg = $("#authMsg");
    if (!id.includes("@")) { msg.textContent = "Type your email above first. Kids: ask a parent to reset your password."; return; }
    const { error } = await sb.auth.resetPasswordForEmail(id, { redirectTo: location.origin + location.pathname });
    msg.textContent = error ? error.message : "Check your email for a reset link.";
  });
  $("#signup").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#authMsg"), plan = planVal(), code = $("#upCode").value.trim().toUpperCase();
    if (plan === "join" && code.length !== 6) { msg.textContent = "Enter the 6-character family code."; return; }
    msg.textContent = "Creating your account…";
    const { data, error } = await sb.auth.signUp({
      email: $("#upEmail").value.trim(), password: $("#upPw").value,
      options: {
        emailRedirectTo: location.origin + location.pathname,
        data: {
          name: $("#upName").value.trim(), birth_year: $("#upYear").value.trim(),
          plan: plan === "join" ? "single" : plan, family_name: $("#upFam").value.trim(),
          invite_code: plan === "join" ? code : "", tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      },
    });
    if (error) {
      msg.textContent = /database error/i.test(error.message)
        ? (plan === "join" ? "That family code wasn't found." : "Could not create the account. Check your birth year.")
        : error.message;
      return;
    }
    msg.textContent = data.session ? "" : "Almost there! Check your email to confirm, then sign in.";
  });

  /* ---------------- data ---------------- */
  async function load() {
    const uid = session.user.id;
    const { data: p, error } = await sb.from("profiles").select("*").eq("id", uid).maybeSingle();
    if (error) { toast(errText(error), true); return; }
    if (!p || !p.family_id) {
      toast("Your account isn't in a family. Ask a parent for a family code.", true);
      setTimeout(() => sb.auth.signOut(), 3000); return;
    }
    me = p;
    const [f, m, c, j, r, x, g, n] = await Promise.all([
      sb.from("families").select("*").eq("id", me.family_id).single(),
      sb.from("profiles").select("*").eq("family_id", me.family_id).order("created_at"),
      sb.from("chores_live").select("*").order("due_day").order("name"),
      sb.from("jobs").select("*").order("created_at", { ascending: false }).limit(80),
      sb.from("rewards").select("*").eq("active", true).order("price"),
      sb.from("redemptions").select("*").order("created_at", { ascending: false }).limit(40),
      sb.from("grades").select("*").order("created_at", { ascending: false }).limit(40),
      sb.from("notes").select("*").order("created_at", { ascending: false }).limit(40),
    ]);
    const bad = [f, m, c, j, r, x, g, n].find((q) => q.error);
    if (bad) { toast(errText(bad.error), true); return; }
    fam = f.data; members = m.data; chores = c.data; jobs = j.data; rewards = r.data; reds = x.data; grades = g.data; notes = n.data;
    me = members.find((q) => q.id === uid) || me;
    render();
    retryStuckChecks();
  }
  const reload = () => { clearTimeout(loadTimer); loadTimer = setTimeout(load, 250); };

  function subscribe() {
    if (channel) sb.removeChannel(channel);
    const fid = fam.id;
    channel = sb.channel("fam-" + fid);
    ["chores", "jobs", "rewards", "redemptions", "grades", "profiles"].forEach((t) =>
      channel.on("postgres_changes", { event: "*", schema: "public", table: t, filter: `family_id=eq.${fid}` }, reload));
    channel.on("postgres_changes", { event: "*", schema: "public", table: "families", filter: `id=eq.${fid}` }, reload);
    channel.on("postgres_changes", { event: "*", schema: "public", table: "notes", filter: `user_id=eq.${me.id}` }, (e) => {
      if (e.eventType === "INSERT") toast(e.new.text);
      reload();
    });
    channel.subscribe();
  }

  async function startApp() {
    if (started) return;
    started = true;
    $("#auth").hidden = true; $("#boot").hidden = true; $("#app").hidden = false;
    await load();
    if (!fam) return;
    subscribe();
    if (!game) {
      game = HCGame.init($("#cv"), {
        active: () => tab === "map" && !sheetOpen,
        paused: () => sheetOpen || tab !== "map",
        markers: () => markersCache,
        mess: () => messCache,
        arrive: openPlace,
      });
    }
  }

  sb.auth.onAuthStateChange((ev, s) => {
    session = s;
    if (ev === "PASSWORD_RECOVERY") { setTimeout(newPasswordSheet, 0); }
    if (s) setTimeout(startApp, 0); else showAuth();
  });
  setInterval(() => { if (started) load(); }, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && started) load(); });

  /* ---------------- rules shown in the app (the server computes the real numbers) ---------------- */
  const isParent = () => me && me.role === "parent";
  const due = (c) => c.due_day <= c.today;
  const myJob = (c) => !c.owner_id || c.owner_id === me.id;
  const heistOpen = (c) => c.owner_id && c.owner_id !== me.id && fam.steal_enabled && c.stealable && due(c) && new Date(c.steal_open_at) <= new Date();
  const startedJob = (c) => jobs.find((j) => j.chore_id === c.id && j.user_id === me.id && j.status === "started");
  const pendingJob = (c) => jobs.find((j) => j.chore_id === c.id && j.status === "pending");
  const nextPay = (c) => Math.max(Math.ceil(c.pay * fam.decay_floor / 100), c.pay - Math.floor(c.pay * fam.decay_pct * (c.late_days + 1) / 100));
  const streakPct = (days) => Math.min(fam.streak_cap, fam.streak_step * Math.max(0, days - 1));
  function nextStreakDays() {
    const today = chores[0] ? chores[0].today : null;
    if (!me.last_day || !today) return 1;
    const d = dnum(today) - dnum(me.last_day);
    return d === 0 ? me.streak : d === 1 ? me.streak + 1 : 1;
  }
  function ontimeOpen(c) {
    if (!c.due_time || c.late_days > 0 || !due(c)) return false;
    const now = new Date().toLocaleTimeString("en-GB", { timeZone: fam.tz, hour12: false });
    return now <= c.due_time;
  }
  const starterVideo = (c) => "https://www.youtube.com/results?search_query=" + encodeURIComponent("how to " + c.name.toLowerCase());

  /* ---------------- render ---------------- */
  function render() {
    if (!me || !fam) return;
    const mine = chores.filter((c) => myJob(c) && due(c));
    const late = chores.filter((c) => c.owner_id === me.id && c.late_days > 0);
    messCache = Math.min(5, late.length);
    markersCache = {};
    for (const c of chores) {
      const h = heistOpen(c), m = myJob(c) && due(c);
      if (!h && !m) continue;
      const k = markersCache[c.place] || (markersCache[c.place] = { count: 0, heist: false });
      if (m) k.count++; if (h) k.heist = true;
    }
    // header
    $("#hCash").textContent = money(me.cash);
    const unread = notes.filter((n) => !n.read).length;
    $("#bellN").hidden = !unread; $("#bellN").textContent = unread;
    $("#jobsN").hidden = !mine.length; $("#jobsN").textContent = mine.length;
    // HUD
    const lv = Math.floor(me.xp / 150) + 1;
    $("#rank").textContent = RANKS[Math.min(lv - 1, RANKS.length - 1)];
    $("#stars").textContent = "★".repeat(messCache) + "☆".repeat(5 - messCache);
    $("#streak").textContent = me.streak + (me.streak === 1 ? " day" : " days");
    $("#lvl").textContent = "Level " + lv;
    $("#xpBar").style.width = ((me.xp % 150) / 1.5) + "%";
    $("#xpTxt").textContent = (me.xp % 150) + " / 150 respect";
    renderBoss(late);
    renderJobs(mine);
    renderShop();
    renderGrades();
    renderFamily();
    renderNotes();
  }

  function renderBoss(late) {
    const box = $("#boss");
    if (!late.length) { box.hidden = true; return; }
    const worst = [...late].sort((a, b) => b.late_days - a.late_days)[0];
    const lost = late.reduce((s, c) => s + (c.pay - c.pay_now), 0);
    const w = worst.pay - worst.pay_now;
    $("#bossT").textContent = late.length === 1
      ? `Heard "${worst.name}" ain't done. That job's already down $${w}. Shame if it kept droppin'.`
      : late.length === 2
        ? `My boys are parked outside your place. "${worst.name}" is costin' you $${w} and countin'.`
        : `Collection day. The boss took $${lost} off your jobs. Get to work and we'll back off.`;
    box.hidden = false;
  }

  function payLine(c) {
    if (c.late_days > 0) {
      const nx = nextPay(c);
      return `<span class="late">Overdue ${c.late_days}d · pays ${money(c.pay_now)} (was ${money(c.pay)})</span>` +
        (nx < c.pay_now ? ` · ${money(nx)} tomorrow` : "");
    }
    if (!due(c)) return `Back ${dayLabel(c.due_day, c.today)} · ${money(c.pay)}`;
    let s = `<span class="gold">Pays ${money(c.pay)}</span>`;
    if (c.due_time) s += ontimeOpen(c) ? ` · +${fam.ontime_bonus}% by ${fmtTime(c.due_time)}` : ` · was due ${fmtTime(c.due_time)}`;
    return s + ` · ${money(nextPay(c))} if late`;
  }

  function jobRow(c, mode) {
    const p = P(c.place), st = startedJob(c), pend = pendingJob(c);
    let btn = "";
    if (mode === "heist") btn = `<button class="go mini" data-open="${c.id}">Steal</button>`;
    else if (st) btn = `<button class="go mini" data-open="${c.id}">Finish</button>`;
    else if (myJob(c) && due(c)) btn = `<button class="go mini" data-open="${c.id}">Start</button>`;
    const tags = [];
    if (c.owner_id && c.owner_id !== me.id) tags.push(esc(memberName(c.owner_id)));
    if (!c.owner_id) tags.push("Anyone");
    if (pend) tags.push("Waiting for a parent");
    if (jobs.some((j) => j.chore_id === c.id && j.status === "checking")) tags.push("AI checking");
    if (mode === "family" && c.stealable && fam.steal_enabled && due(c)) tags.push(`Up for grabs in ${untilText(c.steal_open_at)}`);
    return `<div class="job"><span class="dot" style="background:${p.col}"></span>
      <div class="info"><div class="nm">${esc(c.name)}${tags.map((t) => `<span class="tag">${t}</span>`).join("")}</div>
      <div class="meta">${esc(p.name)} · ${c.every === "once" ? "One time" : c.every === "daily" ? "Daily" : "Weekly"} · ${payLine(c)}</div></div>
      ${btn}${isParent() ? `<button class="ghost mini" data-edit="${c.id}" aria-label="Edit ${esc(c.name)}">Edit</button>` : ""}</div>`;
  }

  function renderJobs(mine) {
    const others = chores.filter((c) => !myJob(c));
    const heists = others.filter(heistOpen);
    const rest = others.filter((c) => !heistOpen(c));
    const upcoming = chores.filter((c) => myJob(c) && !due(c));
    const sec = (title, list, mode, empty) =>
      `<div class="card"><h3 style="margin-top:0">${title}</h3>${list.length ? list.map((c) => jobRow(c, mode)).join("") : `<p class="empty">${empty}</p>`}</div>`;
    $("#jobLists").innerHTML =
      sec("Due now", mine, "mine", "All clear. Nice work.") +
      (heists.length ? sec("Up for grabs", heists, "heist", "") : "") +
      (fam.plan === "family" ? sec("Family jobs", rest, "family", "No one else has jobs yet.") : "") +
      sec("Coming up", upcoming, "mine", "Nothing scheduled.");
    $("#addJob").hidden = !isParent();
  }
  $("#jobLists").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.open) openJob(b.dataset.open);
    if (b.dataset.edit) editChore(b.dataset.edit);
  });
  $("#addJob").addEventListener("click", () => editChore(null));

  /* ---------------- sheet ---------------- */
  let lastFocus = null;
  function openSheet(html) {
    lastFocus = document.activeElement;
    $("#sheetCard").innerHTML = html; $("#sheet").hidden = false; sheetOpen = true;
    const f = $("#sheetCard").querySelector("button,input,select,a"); if (f) f.focus();
    return $("#sheetCard");
  }
  function closeSheet() {
    $("#sheet").hidden = true; sheetOpen = false; $("#sheetCard").innerHTML = "";
    if (game) game.reset();
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }
  $("#sheet").addEventListener("click", (e) => {
    if (e.target.id === "sheet" || e.target.closest("[data-close]")) return closeSheet();
    const o = e.target.closest("[data-open]"); if (o) openJob(o.dataset.open);
  });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && sheetOpen) closeSheet(); });
  const sheetMsg = (t, err) => { const m = $("#sheetCard .msg"); if (m) { m.textContent = t; m.style.color = err ? "var(--bad)" : ""; } };

  function openPlace(placeId) {
    const p = P(placeId);
    const list = chores.filter((c) => c.place === placeId && ((myJob(c) && due(c)) || heistOpen(c)));
    if (!list.length) return;
    openSheet(`<p class="fine">You pulled up to</p><h2 style="color:${p.col}">${esc(p.name)}</h2>
      <div style="margin:10px 0">${list.map((c) => jobRow(c, heistOpen(c) ? "heist" : "mine")).join("")}</div>
      <button class="ghost" data-close style="width:100%">Keep driving</button>`);
  }

  /* ---------------- doing a job: before photo -> after photo ---------------- */
  async function openJob(id) {
    const c = chores.find((x) => x.id === id); if (!c) return;
    const p = P(c.place), st = startedJob(c), stealing = c.owner_id && c.owner_id !== me.id;
    const ot = ontimeOpen(c) ? Math.round(c.pay_now * fam.ontime_bonus / 100) : 0;
    const sd = nextStreakDays(), sp = streakPct(sd), sbonus = Math.round(c.pay_now * sp / 100);
    const vid = c.video_url && c.video_status !== "broken";
    const readyAt = st ? new Date(new Date(st.before_at).getTime() + c.min_minutes * 60000) : null;
    const card = openSheet(`
      <div class="row"><div class="grow"><p class="fine">${esc(p.name)}${stealing ? ` · <span class="heist">Stealing from ${esc(memberName(c.owner_id))}</span>` : ""}</p>
      <h2>${esc(c.name)}</h2></div><button class="ghost mini" data-close>Close</button></div>
      <div class="pay" style="margin-top:10px">
        <div><span>Pay${c.late_days ? ` (${c.late_days}d late, the boss took ${money(c.pay - c.pay_now)})` : ""}</span><span>${money(c.pay_now)}</span></div>
        ${ot ? `<div><span>On time, by ${fmtTime(c.due_time)}</span><span>+${money(ot)}</span></div>` : ""}
        ${sbonus ? `<div><span>Streak day ${sd} (+${sp}%)</span><span>+${money(sbonus)}</span></div>` : ""}
        <div class="tot"><span>You'll earn about</span><span class="gold">${money(c.pay_now + ot + sbonus)}</span></div>
      </div>
      <div class="row" style="margin-top:10px">
        ${vid && c.video_url.startsWith("storage:") ? `<button class="ghost mini" id="playVid">▶ How-to video</button>`
          : `<a class="ghost mini" style="display:inline-flex;align-items:center;padding:0 12px;border:1px solid var(--line);border-radius:12px;min-height:40px;text-decoration:none" href="${esc(vid ? c.video_url : starterVideo(c))}" target="_blank" rel="noopener">▶ How-to video${vid ? "" : " (starter)"}</a>`}
        <button class="ghost mini" id="gps">Show on map</button>
      </div>
      ${st && st.ai_tries && st.note ? `<p class="warn" style="margin-top:10px">AI: ${esc(st.note)} Take a new after photo.</p>` : ""}
      <div id="vidBox"></div>
      <div class="steps">
        <div class="shot" id="shotB">${st ? "Loading…" : "1. Take a BEFORE photo of the mess"}</div>
        <div class="shot" id="shotA">${st ? `2. When it's done, take an AFTER photo${readyAt > new Date() ? `<br><small>Ready after ${clock(readyAt)}</small>` : ""}` : "2. After photo"}</div>
      </div>
      ${st ? `
        <label class="file">After photo<input type="file" id="afterIn" accept="image/*" capture="environment"></label>
        <label class="chk" style="margin-top:10px"><input type="checkbox" id="honest"> I really did this job</label>
        <div class="row" style="margin-top:12px"><button class="go grow" id="finish" disabled>Turn it in</button><button class="no mini" id="cancelJob">Cancel job</button></div>`
      : `<label class="file">Before photo<input type="file" id="beforeIn" accept="image/*" capture="environment"></label>`}
      <p class="msg" role="status"></p>
      <p class="fine">${fam.ai_addon ? "AI photo check is on." : "Basic check: fresh camera photos, a real difference between them, and enough time in between. The AI add-on checks the photos for you."}</p>`);

    $("#gps", card).addEventListener("click", () => { game && game.setTarget(c.place); closeSheet(); setTab("map"); });
    const pv = $("#playVid", card);
    if (pv) pv.addEventListener("click", async () => {
      try { $("#vidBox").innerHTML = `<video controls playsinline src="${esc(await signed("videos", c.video_url.slice(8)))}"></video>`; }
      catch (e) { sheetMsg(errText(e), true); }
    });

    if (!st) {
      $("#beforeIn", card).addEventListener("change", async (e) => {
        try {
          sheetMsg("Checking photo…");
          const ph = await HCPhoto.prepare(e.target.files[0]);
          $("#shotB").innerHTML = `<b>Before</b><img alt="Before photo" src="${ph.url}">`;
          sheetMsg("Uploading…");
          const path = await upload("proofs", `${fam.id}/${me.id}/${crypto.randomUUID()}.jpg`, ph.blob, "image/jpeg");
          const { error } = await sb.rpc("start_job", { p_chore: c.id, p_before: path });
          if (error) throw error;
          await load();
          toast(stealing ? "Heist started! Finish before they do." : "Job started. Go do it, then take the after photo.");
          openJob(c.id);
        } catch (err) { sheetMsg(errText(err), true); e.target.value = ""; }
      });
      return;
    }

    let after = null, beforeSig = null;
    try {
      const u = await signed("proofs", st.before_path);
      $("#shotB").innerHTML = `<b>Before · ${clock(st.before_at)}</b><img alt="Before photo" src="${esc(u)}">`;
      beforeSig = await HCPhoto.signatureOf(u);
    } catch (e) { $("#shotB").textContent = "Before photo saved"; }
    const ready = () => { $("#finish").disabled = !(after && $("#honest").checked); };
    $("#honest", card).addEventListener("change", ready);
    $("#afterIn", card).addEventListener("change", async (e) => {
      after = null; ready();
      try {
        sheetMsg("Checking photo…");
        const ph = await HCPhoto.prepare(e.target.files[0]);
        if (beforeSig && HCPhoto.difference(beforeSig, ph.sig) < HCPhoto.SAME_LIMIT) {
          throw new Error("That looks just like the before photo. Show the finished job.");
        }
        after = ph;
        $("#shotA").innerHTML = `<b>After</b><img alt="After photo" src="${ph.url}">`;
        sheetMsg("");
        ready();
      } catch (err) { sheetMsg(errText(err), true); e.target.value = ""; }
    });
    $("#cancelJob", card).addEventListener("click", async () => {
      const { error } = await sb.rpc("cancel_job", { p_job: st.id });
      if (error) return sheetMsg(errText(error), true);
      closeSheet(); load();
    });
    $("#finish", card).addEventListener("click", async () => {
      const btn = $("#finish"); btn.disabled = true;
      try {
        sheetMsg("Uploading…");
        const path = await upload("proofs", `${fam.id}/${me.id}/${crypto.randomUUID()}.jpg`, after.blob, "image/jpeg");
        const { data, error } = await sb.rpc("finish_job", { p_job: st.id, p_after: path });
        if (error) throw error;
        let status = data.status, reason = "";
        if (status === "checking") {
          sheetMsg("The AI is checking your photos…");
          const r = await aiCheck(st.id);
          status = r.status; reason = r.reason || "";
        }
        if (status === "retry") { await load(); openJob(c.id); sheetMsg(`Not yet: ${reason} Take a new after photo.`, true); return; }
        closeSheet();
        if (status === "pending") toast(reason ? `A parent will check this one. AI: ${reason}` : "Turned in! A parent will check your photos.");
        else if (status === "checking") toast("Turned in! The check is still running.");
        else banner(`+${money(data.pay)} · ${c.name}`);
        load();
      } catch (err) { sheetMsg(errText(err), true); btn.disabled = false; }
    });
  }

  async function aiCheck(jobId) {
    const { data, error } = await sb.functions.invoke("ai-check", { body: { job_id: jobId } });
    if (error || !data || data.error) return { status: "checking" };
    return data;
  }
  const retried = new Set();
  function retryStuckChecks() {
    for (const j of jobs) {
      if (j.status !== "checking" || j.user_id !== me.id || retried.has(j.id)) continue;
      if (Date.now() - new Date(j.after_at) < 60000) continue;
      retried.add(j.id); aiCheck(j.id).then(reload);
    }
  }

  let bannerTimer = 0;
  function banner(text) {
    $("#bannerP").textContent = text; $("#banner").classList.add("on");
    clearTimeout(bannerTimer); bannerTimer = setTimeout(() => $("#banner").classList.remove("on"), 2400);
  }

  /* ---------------- parent: add/edit jobs ---------------- */
  function editChore(id) {
    const c = id ? chores.find((x) => x.id === id) : { name: "", place: "home", every: "daily", pay: 25, due_time: null, min_minutes: 5, stealable: true, owner_id: me.id, video_url: null };
    if (!c) return;
    const isFam = fam.plan === "family";
    const card = openSheet(`<h2>${id ? "Edit job" : "New job"}</h2>
      <form class="stack" id="cf" style="margin-top:12px">
        <label>Chore<input name="name" required maxlength="60" value="${esc(c.name)}" placeholder="Take out the trash"></label>
        <div class="grid2">
          <label>Where<select name="place">${PLACES.map((p) => `<option value="${p.id}" ${p.id === c.place ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
          <label>Whose job<select name="owner"><option value="">Anyone</option>${members.map((m) => `<option value="${m.id}" ${m.id === c.owner_id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></label>
          <label>Repeats<select name="every">${[["daily", "Every day"], ["weekly", "Every week"], ["once", "Just once"]].map(([v, t]) => `<option value="${v}" ${v === c.every ? "selected" : ""}>${t}</option>`).join("")}</select></label>
          <label>Pay ($)<input name="pay" type="number" min="1" max="1000" required value="${c.pay}"></label>
          <label>Finish by (optional)<input name="due" type="time" value="${c.due_time ? c.due_time.slice(0, 5) : ""}"></label>
          <label>Minutes between photos<input name="min" type="number" min="0" max="240" value="${c.min_minutes}"></label>
        </div>
        <label class="chk"><input type="checkbox" name="steal" ${c.stealable ? "checked" : ""}> Others can steal it when it's overdue</label>
        ${isFam ? `<label>How-to video link (YouTube or other)<input name="vurl" type="url" placeholder="https://" value="${c.video_url && !c.video_url.startsWith("storage:") ? esc(c.video_url) : ""}"></label>
          <label class="file">…or upload your own video (up to 50 MB)<input name="vfile" type="file" accept="video/mp4,video/webm,video/quicktime"></label>
          ${c.video_url && c.video_url.startsWith("storage:") ? `<p class="fine">Your uploaded video is attached. <button type="button" class="link" id="rmVid">Remove it</button></p>` : ""}
          ${c.video_status === "broken" ? `<p class="warn">This video link stopped working. Players see the starter video until you add a new one.</p>` : ""}`
        : `<p class="fine">Starter how-to videos are included. Custom and uploaded videos come with the Family plan.</p>`}
        <div class="row"><button class="go grow">Save</button>${id ? `<button type="button" class="no" id="delC">Delete</button>` : ""}<button type="button" class="ghost" data-close>Cancel</button></div>
        <p class="msg" role="status"></p>
      </form>`);
    let rmVid = false;
    const rv = $("#rmVid", card); if (rv) rv.addEventListener("click", () => { rmVid = true; rv.parentElement.textContent = "Video will be removed when you save."; });
    const del = $("#delC", card);
    if (del) del.addEventListener("click", async () => {
      if (del.dataset.sure !== "1") { del.dataset.sure = "1"; del.textContent = "Tap again to delete"; return; }
      const { error } = await sb.from("chores").delete().eq("id", id);
      if (error) return sheetMsg(errText(error), true);
      closeSheet(); toast("Job deleted"); load();
    });
    $("#cf", card).addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, v = {
        name: f.name.value.trim(), place: f.place.value, owner_id: f.owner.value || null, every: f.every.value,
        pay: Math.round(Number(f.pay.value)), due_time: f.due.value || null, min_minutes: Math.round(Number(f.min.value) || 0),
        stealable: f.steal.checked,
      };
      try {
        if (isFam) {
          const file = f.vfile.files[0];
          if (file) {
            if (file.size > 52428800) throw new Error("That video is over 50 MB");
            sheetMsg("Uploading video…");
            const ext = (file.name.split(".").pop() || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "");
            v.video_url = "storage:" + await upload("videos", `${fam.id}/${crypto.randomUUID()}.${ext}`, file, file.type);
          } else if (f.vurl.value.trim()) v.video_url = f.vurl.value.trim();
          else if (rmVid || !(c.video_url && c.video_url.startsWith("storage:"))) v.video_url = null;
        }
        const q = id ? sb.from("chores").update(v).eq("id", id)
          : sb.from("chores").insert({ ...v, family_id: fam.id, created_by: me.id });
        const { error } = await q;
        if (error) throw error;
        closeSheet(); toast(id ? "Job saved" : "Job added"); load();
      } catch (err) { sheetMsg(errText(err), true); }
    });
  }

  /* ---------------- shop ---------------- */
  const goalKey = () => "hc-goal-" + me.id;
  function getGoal() { try { return localStorage.getItem(goalKey()); } catch (e) { return null; } }
  function setGoal(id) { try { id ? localStorage.setItem(goalKey(), id) : localStorage.removeItem(goalKey()); } catch (e) { /* private mode */ } }
  const KIND = { cash: "Real cash", item: "Item", experience: "Experience" };
  function renderShop() {
    const g = rewards.find((r) => r.id === getGoal());
    $("#goal").innerHTML = g ? `<div class="card"><div class="row"><b class="grow">Saving for: ${esc(g.name)}</b><span class="gold">${money(me.cash)} / ${money(g.price)}</span></div>
      <div class="bar" style="margin-top:8px"><i style="width:${Math.min(100, me.cash / g.price * 100)}%;background:var(--gold)"></i></div></div>` : "";
    $("#rewards").innerHTML = rewards.length ? rewards.map((r) => `<div class="rw">
      <span class="k">${KIND[r.kind]}</span><b>${esc(r.name)}</b>${r.detail ? `<span class="fine">${esc(r.detail)}</span>` : ""}
      <span class="p">${money(r.price)}</span>
      <div class="row"><button class="go mini" data-buy="${r.id}" ${me.cash < r.price ? "disabled" : ""}>Get it</button>
      <button class="ghost mini" data-goal="${r.id}">${getGoal() === r.id ? "Goal ✓" : "Goal"}</button></div>
      ${isParent() ? `<button class="link" data-redit="${r.id}">Edit</button>` : ""}</div>`).join("")
      : `<p class="empty">No rewards yet.${isParent() ? " Add one!" : " Ask a parent to add some."}</p>`;
    const mine = reds.filter((x) => x.user_id === me.id);
    $("#myReqs").innerHTML = mine.length ? `<div class="card">${mine.map((x) => `<div class="job"><div class="info"><div class="nm">${esc(x.reward_name)}</div>
      <div class="meta">${money(x.price)} · ${ago(x.created_at)}</div></div><span class="tag">${x.status === "pending" ? "Waiting" : x.status === "approved" ? "Approved" : "Denied"}</span></div>`).join("")}</div>`
      : `<p class="empty">Nothing yet.</p>`;
    $("#addReward").hidden = !isParent();
  }
  $("#rewards").addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.goal) { setGoal(getGoal() === b.dataset.goal ? null : b.dataset.goal); renderShop(); }
    if (b.dataset.redit) editReward(b.dataset.redit);
    if (b.dataset.buy) {
      b.disabled = true;
      const { data, error } = await sb.rpc("request_reward", { p_reward: b.dataset.buy });
      if (error) { toast(errText(error), true); b.disabled = false; return; }
      toast(data.status === "approved" ? `Enjoy: ${data.reward_name}!` : "Request sent to a parent");
      load();
    }
  });
  $("#addReward").addEventListener("click", () => editReward(null));
  function editReward(id) {
    const r = id ? rewards.find((x) => x.id === id) : { name: "", kind: "experience", price: 500, detail: "" };
    const card = openSheet(`<h2>${id ? "Edit reward" : "New reward"}</h2>
      <form class="stack" id="rf" style="margin-top:12px">
        <label>Reward<input name="name" required maxlength="60" value="${esc(r.name)}" placeholder="Movie night"></label>
        <div class="grid2"><label>Type<select name="kind">${Object.entries(KIND).map(([k, t]) => `<option value="${k}" ${k === r.kind ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label>Price (game $)<input name="price" type="number" min="1" required value="${r.price}"></label></div>
        <label>Details (optional)<input name="detail" maxlength="120" value="${esc(r.detail || "")}" placeholder="Friday or Saturday"></label>
        <p class="fine">For real cash, pick your own rate, e.g. $100 in the game = $1. The app only keeps track; you pay it out yourself.</p>
        <div class="row"><button class="go grow">Save</button>${id ? `<button type="button" class="no" id="delR">Remove</button>` : ""}<button type="button" class="ghost" data-close>Cancel</button></div>
        <p class="msg" role="status"></p></form>`);
    const d = $("#delR", card);
    if (d) d.addEventListener("click", async () => {
      const { error } = await sb.from("rewards").update({ active: false }).eq("id", id);
      if (error) return sheetMsg(errText(error), true);
      closeSheet(); load();
    });
    $("#rf", card).addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, v = { name: f.name.value.trim(), kind: f.kind.value, price: Math.round(Number(f.price.value)), detail: f.detail.value.trim() || null };
      const { error } = id ? await sb.from("rewards").update(v).eq("id", id) : await sb.from("rewards").insert({ ...v, family_id: fam.id });
      if (error) return sheetMsg(errText(error), true);
      closeSheet(); toast("Reward saved"); load();
    });
  }

  /* ---------------- grades ---------------- */
  function renderGrades() {
    const list = isParent() ? grades : grades.filter((g) => g.user_id === me.id);
    $("#gradeList").innerHTML = list.length ? `<div class="card">${list.map((g) => `<div class="job">
      <span class="av" style="background:${memberColor(g.user_id)}">${esc(g.grade)}</span>
      <div class="info"><div class="nm">${esc(g.subject)}${g.user_id !== me.id ? `<span class="tag">${esc(memberName(g.user_id))}</span>` : ""}</div>
      <div class="meta">${ago(g.created_at)} · ${g.bonus ? "+" + money(g.bonus) : "no bonus"}</div></div>
      <span class="tag">${g.status === "pending" ? "Waiting" : g.status === "approved" ? "Paid" : "Not approved"}</span></div>`).join("")}</div>`
      : `<p class="empty">No grades turned in yet.</p>`;
  }
  $("#gradeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target, btn = f.querySelector("button"); btn.disabled = true;
    try {
      const ph = await HCPhoto.prepare($("#gPhoto").files[0], { checkFresh: false });
      const path = await upload("proofs", `${fam.id}/${me.id}/${crypto.randomUUID()}.jpg`, ph.blob, "image/jpeg");
      const { data, error } = await sb.rpc("submit_grade", { p_subject: $("#gSubj").value, p_grade: f.g.value, p_photo: path });
      if (error) throw error;
      f.reset();
      if (data.status === "approved") banner(`+${money(data.bonus)} · ${data.grade} in ${data.subject}`);
      else toast("Turned in! A parent will check it.");
      load();
    } catch (err) { toast(errText(err), true); }
    btn.disabled = false;
  });

  /* ---------------- family ---------------- */
  async function renderFamily() {
    const isFam = fam.plan === "family", par = isParent();
    $("#famTab").textContent = isFam ? "Family" : "Me";
    $("#famTitle").textContent = isFam ? fam.name : "My account";
    $("#myName").value = me.name;

    // approvals
    const pj = jobs.filter((j) => j.status === "pending"), pg = grades.filter((g) => g.status === "pending"), pr = reds.filter((x) => x.status === "pending");
    const count = par ? pj.length + pg.length + pr.length : 0;
    $("#famN").hidden = !count; $("#famN").textContent = count;
    if (par && count) {
      $("#approvals").innerHTML = `<div class="card"><h3 style="margin-top:0">Needs your OK</h3>
        ${pj.map((j) => `<div class="mem" style="display:block">
          <div class="row"><b class="grow">${esc(memberName(j.user_id))}: ${esc(j.chore_name)}${j.stolen ? ' <span class="tag heist">Stolen job</span>' : ""}</b><span class="gold">${money(j.pay)}</span></div>
          <div class="appr"><img alt="Before photo" data-src="${esc(j.before_path)}"><img alt="After photo" data-src="${esc(j.after_path)}"></div>
          <p class="fine">Before ${clock(j.before_at)} · after ${clock(j.after_at)} (${Math.round((new Date(j.after_at) - new Date(j.before_at)) / 60000)} min)</p>
          ${j.ai && j.note ? `<p class="fine">AI: ${esc(j.note)}</p>` : ""}
          <div class="row" style="margin-top:6px"><button class="ok grow" data-job="${j.id}" data-ok="1">Approve</button><button class="no grow" data-job="${j.id}" data-ok="0">Send back</button></div></div>`).join("")}
        ${pg.map((g) => `<div class="mem" style="display:block">
          <div class="row"><b class="grow">${esc(memberName(g.user_id))}: ${esc(g.grade)} in ${esc(g.subject)}</b><span class="gold">${money(g.bonus)}</span></div>
          <div class="appr"><img alt="Grade photo" data-src="${esc(g.photo_path)}"></div>
          <div class="row"><button class="ok grow" data-grade="${g.id}" data-ok="1">Approve</button><button class="no grow" data-grade="${g.id}" data-ok="0">Decline</button></div></div>`).join("")}
        ${pr.map((x) => `<div class="mem"><div class="info grow"><b>${esc(memberName(x.user_id))} wants ${esc(x.reward_name)}</b><div class="fine">${money(x.price)} · has ${money((members.find((m) => m.id === x.user_id) || {}).cash)}</div></div>
          <button class="ok mini" data-red="${x.id}" data-ok="1">Approve</button><button class="no mini" data-red="${x.id}" data-ok="0">Deny</button></div>`).join("")}
        </div>`;
      $$("#approvals img[data-src]").forEach(async (img) => { try { img.src = await signed("proofs", img.dataset.src); } catch (e) { /* missing photo */ } });
    } else $("#approvals").innerHTML = "";

    // members
    $("#members").innerHTML = isFam ? `<div class="card"><h3 style="margin-top:0">Crew</h3>${members.map((m) => `<div class="mem">
      <span class="av" style="background:${memberColor(m.id)}">${esc(m.name[0] || "?")}</span>
      <div class="info grow"><b>${esc(m.name)}${m.id === me.id ? " (you)" : ""}</b><div class="fine">${m.role === "parent" ? "Parent" : m.role === "kid" ? "Kid" : "Member"} · ${money(m.cash)} · streak ${m.streak}</div></div>
      ${par && m.id !== me.id ? `${m.role === "kid" ? `<button class="ghost mini" data-pw="${m.id}">Password</button>`
        : `<button class="ghost mini" data-role="${m.id}" data-to="${m.role === "parent" ? "member" : "parent"}">${m.role === "parent" ? "Make member" : "Make parent"}</button>`}
        <button class="no mini" data-rm="${m.id}" aria-label="Remove ${esc(m.name)}">✕</button>` : ""}</div>`).join("")}</div>` : "";

    // tools
    let tools = "";
    if (par && isFam) {
      tools += `<div class="card stack"><h3 style="margin:0">Invite people</h3>
        <p class="fine">Teens (13+) and adults sign up with "Join a family" and this code:</p>
        <div class="row"><span class="code grow">${esc(fam.invite_code)}</span><button class="ghost mini" id="copyCode">Copy</button><button class="ghost mini" id="newCode">New code</button></div></div>
        <div class="card"><h3 style="margin-top:0">Add a kid (under 13)</h3>
        <form id="kidForm" class="grid2"><label>Name<input name="name" required maxlength="40"></label><label>Birth year<input name="year" required inputmode="numeric" pattern="\\d{4}" maxlength="4"></label>
        <label>Username<input name="user" required pattern="[a-zA-Z0-9_]{3,20}" autocapitalize="none" placeholder="kai_r"></label><label>Password<input name="pw" required minlength="6" type="text" autocomplete="off"></label>
        <button class="go" style="grid-column:1/-1">Create kid account</button></form>
        <p class="fine" style="margin-top:8px">Kids sign in with their username and password. You approve their jobs and rewards.</p></div>
        <div class="card row"><div class="grow"><b>How-to videos</b><div class="fine">Links are checked every day. ${chores.filter((c) => c.video_status === "broken").length} broken · ${chores.filter((c) => !c.video_url).length} jobs using starter videos.</div></div><button class="ghost mini" id="checkVids">Check now</button></div>`;
    }
    if (par && !isFam) {
      tools += `<div class="card row"><div class="grow"><b>Family plan</b><div class="fine">Add parents and kids, approve jobs, steal chores, upload your own how-to videos. Free during beta.</div></div><button class="go mini" id="toFamily">Switch</button></div>`;
    }
    if (par) {
      const used = fam.ai_period && fam.ai_period.slice(0, 7) === new Date().toISOString().slice(0, 7) ? fam.ai_used : 0;
      tools += `<div class="card row"><div class="grow"><b>AI photo check</b><div class="fine">${fam.ai_addon
        ? `On. The AI checks every turned-in job: done gets paid, not done goes back with a tip, unsure comes to a parent. ${used} of ${fam.ai_limit} checks used this month.`
        : "Let AI look at the before and after photos so you don't have to. Free during beta."}</div></div>
        <button class="${fam.ai_addon ? "ghost" : "go"} mini" id="aiToggle">${fam.ai_addon ? "Turn off" : "Turn on"}</button></div>`;
    }
    $("#famTools").innerHTML = tools;

    // settings
    $("#settingsBox").innerHTML = par ? `<form id="setForm" class="card stack"><h3 style="margin:0">Game rules</h3>
      <div class="grid2">
        <label>Pay lost per late day (%)<input name="decay_pct" type="number" min="0" max="100" value="${fam.decay_pct}"></label>
        <label>Late jobs never pay less than (%)<input name="decay_floor" type="number" min="0" max="100" value="${fam.decay_floor}"></label>
        <label>On-time bonus (%)<input name="ontime_bonus" type="number" min="0" max="200" value="${fam.ontime_bonus}"></label>
        <label>Streak bonus per day (%)<input name="streak_step" type="number" min="0" max="50" value="${fam.streak_step}"></label>
        <label>Streak bonus max (%)<input name="streak_cap" type="number" min="0" max="200" value="${fam.streak_cap}"></label>
        ${isFam ? `<label>Hours before a late job can be stolen<input name="steal_grace_hours" type="number" min="0" max="168" value="${fam.steal_grace_hours}"></label>` : ""}
      </div>
      ${isFam ? `<label class="chk"><input type="checkbox" name="steal_enabled" ${fam.steal_enabled ? "checked" : ""}> Allow stealing overdue jobs</label>
      <label class="chk"><input type="checkbox" name="approve_members" ${fam.approve_members ? "checked" : ""}> Kids' and members' jobs need a parent's OK</label>` : ""}
      <label>Time zone<input name="tz" value="${esc(fam.tz)}"></label>
      ${isFam ? `<label>Family name<input name="name" maxlength="60" value="${esc(fam.name)}"></label>` : ""}
      <button class="go">Save rules</button></form>` : "";
  }

  $("#approvals").addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    b.disabled = true;
    const ok = b.dataset.ok === "1";
    let r;
    if (b.dataset.job) r = await sb.rpc("decide_job", { p_job: b.dataset.job, p_ok: ok, p_note: ok ? null : "Photos didn't show the job done" });
    if (b.dataset.grade) r = await sb.rpc("decide_grade", { p_id: b.dataset.grade, p_ok: ok });
    if (b.dataset.red) r = await sb.rpc("decide_redemption", { p_id: b.dataset.red, p_ok: ok });
    if (r && r.error) { toast(errText(r.error), true); b.disabled = false; return; }
    toast(ok ? "Approved" : "Done"); load();
  });

  $("#members").addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.role) {
      const { error } = await sb.rpc("set_member_role", { p_user: b.dataset.role, p_role: b.dataset.to });
      if (error) return toast(errText(error), true);
      load();
    }
    if (b.dataset.rm) {
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Sure?"; return; }
      const { error } = await sb.rpc("remove_member", { p_user: b.dataset.rm });
      if (error) return toast(errText(error), true);
      toast("Removed from the family"); load();
    }
    if (b.dataset.pw) {
      const id = b.dataset.pw, card = openSheet(`<h2>New password for ${esc(memberName(id))}</h2>
        <form id="pwf" class="stack" style="margin-top:12px"><label>New password<input name="pw" required minlength="6" type="text" autocomplete="off"></label>
        <div class="row"><button class="go grow">Save</button><button type="button" class="ghost" data-close>Cancel</button></div><p class="msg" role="status"></p></form>`);
      $("#pwf", card).addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const { data, error } = await sb.functions.invoke("add-kid", { body: { action: "password", kid_id: id, password: ev.target.pw.value } });
        if (error || (data && data.error)) return sheetMsg((data && data.error) || errText(error), true);
        closeSheet(); toast("Password changed");
      });
    }
  });

  $("#famTools").addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.id === "copyCode") {
      try { await navigator.clipboard.writeText(fam.invite_code); toast("Code copied"); } catch (err) { toast("Code: " + fam.invite_code); }
    }
    if (b.id === "newCode") { const { error } = await sb.rpc("new_invite_code"); if (error) toast(errText(error), true); else load(); }
    if (b.id === "aiToggle") {
      b.disabled = true;
      const { error } = await sb.rpc("set_ai_addon", { p_on: !fam.ai_addon });
      if (error) { toast(errText(error), true); b.disabled = false; } else { toast(fam.ai_addon ? "AI photo check is off" : "AI photo check is on"); load(); }
    }
    if (b.id === "toFamily") { const { error } = await sb.rpc("set_plan", { p_plan: "family" }); if (error) toast(errText(error), true); else { toast("You're on the Family plan"); load(); } }
    if (b.id === "checkVids") {
      b.disabled = true; b.textContent = "Checking…";
      const { data, error } = await sb.functions.invoke("video-check", { body: {} });
      if (error || (data && data.error)) toast((data && data.error) || errText(error), true);
      else toast(`Checked ${data.checked} videos: ${data.ok} working, ${data.broken} broken`);
      load();
    }
  });
  $("#famTools").addEventListener("submit", async (e) => {
    if (e.target.id !== "kidForm") return;
    e.preventDefault();
    const f = e.target, btn = f.querySelector("button"); btn.disabled = true;
    const { data, error } = await sb.functions.invoke("add-kid", {
      body: { name: f.name.value, birth_year: f.year.value, username: f.user.value, password: f.pw.value },
    });
    btn.disabled = false;
    if (error || (data && data.error)) {
      let m = data && data.error;
      if (!m && error && error.context && error.context.json) { try { m = (await error.context.json()).error; } catch (x) { /* ignore */ } }
      return toast(m || errText(error), true);
    }
    toast(`Account made. ${f.name.value} signs in as "${data.username}".`);
    f.reset(); load();
  });
  $("#settingsBox").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target, v = {};
    ["decay_pct", "decay_floor", "ontime_bonus", "streak_step", "streak_cap", "steal_grace_hours"].forEach((k) => { if (f[k]) v[k] = Math.round(Number(f[k].value)); });
    ["steal_enabled", "approve_members"].forEach((k) => { if (f[k]) v[k] = f[k].checked; });
    v.tz = f.tz.value.trim() || fam.tz;
    if (f.name) v.name = f.name.value.trim() || fam.name;
    const { error } = await sb.from("families").update(v).eq("id", fam.id);
    if (error) return toast(/check|range/i.test(error.message) ? "One of the numbers is out of range" : errText(error), true);
    toast("Rules saved"); load();
  });
  $("#nameForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#myName").value.trim(); if (!name) return;
    const { error } = await sb.from("profiles").update({ name }).eq("id", me.id);
    if (error) return toast(errText(error), true);
    toast("Name saved"); load();
  });
  $("#signOut").addEventListener("click", () => sb.auth.signOut());

  function newPasswordSheet() {
    const card = openSheet(`<h2>Set a new password</h2><form id="npf" class="stack" style="margin-top:12px">
      <label>New password<input name="pw" type="password" required minlength="6" autocomplete="new-password"></label>
      <button class="go">Save password</button><p class="msg" role="status"></p></form>`);
    $("#npf", card).addEventListener("submit", async (e) => {
      e.preventDefault();
      const { error } = await sb.auth.updateUser({ password: e.target.pw.value });
      if (error) return sheetMsg(errText(error), true);
      closeSheet(); toast("Password updated");
    });
  }

  /* ---------------- messages ---------------- */
  function renderNotes() {
    $("#notes").innerHTML = notes.length ? notes.map((n) => `<div class="note ${n.read ? "" : "unread"}">${esc(n.text)}<small>${ago(n.created_at)}</small></div>`).join("")
      : `<p class="empty">No messages yet.</p>`;
  }
  $("#bell").addEventListener("click", async () => {
    const box = $("#notes"); box.hidden = !box.hidden;
    if (!box.hidden && notes.some((n) => !n.read)) {
      await sb.from("notes").update({ read: true }).eq("user_id", me.id).eq("read", false);
      notes.forEach((n) => (n.read = true)); $("#bellN").hidden = true;
    }
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("#notes,#bell")) $("#notes").hidden = true; });

  /* ---------------- tabs ---------------- */
  function setTab(t) {
    tab = t;
    $$(".tabs button").forEach((b) => (b.dataset.tab === t ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
    $$(".tab").forEach((s) => (s.hidden = s.id !== "t-" + t));
    if (t === "map" && game) game.focus();
    scrollTo(0, 0);
  }
  $$(".tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
})();
