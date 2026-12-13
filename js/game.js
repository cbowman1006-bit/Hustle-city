// Top-down city map: drive to glowing markers. Goons tail you when chores are overdue.
(function () {
  const B = 220, R = 70, COLS = 6, ROWS = 4, W = COLS * (B + R) + R, H = ROWS * (B + R) + R;
  const PLACES = [
    { id: "home", name: "Home", c: 1, r: 1, col: "#ff6b4a" },
    { id: "laundry", name: "Laundromat", c: 4, r: 0, col: "#4ab8ff" },
    { id: "market", name: "Market", c: 3, r: 3, col: "#ffc23d" },
    { id: "gym", name: "Gym", c: 0, r: 3, col: "#b06bff" },
    { id: "bank", name: "Bank", c: 5, r: 2, col: "#36d6c3" },
    { id: "school", name: "School", c: 0, r: 0, col: "#ff8fc7" },
    { id: "park", name: "Park", c: 2, r: 2, col: "#5fd35f", park: true },
  ];
  PLACES.forEach((p) => { p.x = R + p.c * (B + R); p.y = R + p.r * (B + R); p.mx = p.x + B / 2; p.my = p.y + B + R / 2; });

  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const city = document.createElement("canvas");
  city.width = W; city.height = H;
  {
    const g = city.getContext("2d");
    g.fillStyle = "#2a2640"; g.fillRect(0, 0, W, H);
    g.strokeStyle = "#6b6585"; g.lineWidth = 3; g.setLineDash([18, 16]);
    for (let i = 0; i <= COLS; i++) { const x = i * (B + R) + R / 2; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let j = 0; j <= ROWS; j++) { const y = j * (B + R) + R / 2; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    g.setLineDash([]);
    const roofs = ["#3b3463", "#453c72", "#2f3a5e", "#4a3a5c", "#38305a"];
    for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
      const x = R + c * (B + R), y = R + r * (B + R), pl = PLACES.find((p) => p.c === c && p.r === r);
      g.fillStyle = "#4a4468"; g.fillRect(x - 6, y - 6, B + 12, B + 12);
      if (pl && pl.park) {
        g.fillStyle = "#1f4a2c"; g.fillRect(x, y, B, B);
        g.strokeStyle = "#8a7a5a"; g.lineWidth = 10; g.beginPath(); g.moveTo(x, y + B * 0.6); g.quadraticCurveTo(x + B * 0.5, y + B * 0.2, x + B, y + B * 0.7); g.stroke();
        for (let k = 0; k < 14; k++) {
          const tx = x + 20 + rnd() * (B - 40), ty = y + 20 + rnd() * (B - 40);
          g.fillStyle = "#2f7a40"; g.beginPath(); g.arc(tx, ty, 12 + rnd() * 8, 0, 7); g.fill();
          g.fillStyle = "#3f9a52"; g.beginPath(); g.arc(tx - 3, ty - 3, 7, 0, 7); g.fill();
        }
      } else if (pl) {
        g.fillStyle = "#000a"; g.fillRect(x + 22, y + 22, B - 30, B - 30);
        g.fillStyle = pl.col; g.fillRect(x + 14, y + 14, B - 28, B - 28);
        g.fillStyle = "#0004"; g.fillRect(x + 30, y + 30, B - 60, B - 60);
      } else {
        const q = B / 2;
        for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
          const bx = x + a * q + 8, by = y + b * q + 8, bw = q - 16, bh = q - 16;
          g.fillStyle = "#0008"; g.fillRect(bx + 8, by + 8, bw, bh);
          g.fillStyle = roofs[Math.floor(rnd() * roofs.length)]; g.fillRect(bx, by, bw, bh);
          for (let w = 0; w < 9; w++) {
            g.fillStyle = rnd() > 0.45 ? "#ffd77a" : "#2a2445";
            g.fillRect(bx + 8 + (w % 3) * (bw - 24) / 2, by + 8 + Math.floor(w / 3) * (bh - 24) / 2, 8, 8);
          }
        }
      }
    }
  }

  function init(cv, api) {
    const ctx = cv.getContext("2d");
    const home = PLACES[0];
    const car = { x: home.mx - 90, y: home.my, a: 0, v: 0 };
    const goons = [];
    const keys = {};
    let dismissed = null, vw = 0, vh = 0, dpr = 1, t = 0, target = null;

    function fit() { dpr = Math.min(devicePixelRatio || 1, 2); vw = cv.clientWidth; vh = cv.clientHeight; cv.width = vw * dpr; cv.height = vh * dpr; }
    const ro = new ResizeObserver(fit); ro.observe(cv);

    const KM = { ArrowUp: "up", KeyW: "up", ArrowDown: "down", KeyS: "down", ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right" };
    addEventListener("keydown", (e) => {
      if (e.target.closest("input,select,textarea,button") || !api.active()) return;
      const k = KM[e.code]; if (k) { keys[k] = 1; e.preventDefault(); }
    });
    addEventListener("keyup", (e) => { const k = KM[e.code]; if (k) keys[k] = 0; });
    document.querySelectorAll(".pad button").forEach((b) => {
      const k = b.dataset.k, on = (e) => { e.preventDefault(); keys[k] = 1; }, off = () => (keys[k] = 0);
      b.addEventListener("pointerdown", on); b.addEventListener("pointerup", off);
      b.addEventListener("pointerleave", off); b.addEventListener("pointercancel", off);
      b.addEventListener("contextmenu", (e) => e.preventDefault());
    });

    function collide(o, rad) {
      o.x = Math.max(rad, Math.min(W - rad, o.x)); o.y = Math.max(rad, Math.min(H - rad, o.y));
      for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
        const x = R + c * (B + R) - 6 - rad, y = R + r * (B + R) - 6 - rad, s = B + 12 + rad * 2;
        if (o.x > x && o.x < x + s && o.y > y && o.y < y + s) {
          const d = [o.x - x, x + s - o.x, o.y - y, y + s - o.y], m = Math.min(...d);
          if (m === d[0]) o.x = x; else if (m === d[1]) o.x = x + s; else if (m === d[2]) o.y = y; else o.y = y + s;
          o.v *= 0.4;
        }
      }
    }

    function step() {
      if (api.paused()) { Object.keys(keys).forEach((k) => (keys[k] = 0)); car.v = 0; return; }
      if (keys.up) car.v = Math.min(car.v + 0.25, 6.5);
      if (keys.down) car.v = Math.max(car.v - 0.35, -2.5);
      car.v *= 0.965;
      const turn = 0.055 * Math.min(1, Math.abs(car.v) / 2) * Math.sign(car.v);
      if (keys.left) car.a -= turn; if (keys.right) car.a += turn;
      car.x += Math.cos(car.a) * car.v; car.y += Math.sin(car.a) * car.v;
      collide(car, 13);

      // goons: one per mess star (max 3), they tail the player at a distance
      const want = Math.min(3, api.mess());
      while (goons.length < want) goons.push({ x: car.x - 300 - goons.length * 60, y: car.y, a: 0, v: 0 });
      goons.length = want;
      goons.forEach((g, i) => {
        const tx = car.x - Math.cos(car.a) * (70 + i * 45), ty = car.y - Math.sin(car.a) * (70 + i * 45);
        const ang = Math.atan2(ty - g.y, tx - g.x), dist = Math.hypot(tx - g.x, ty - g.y);
        g.a = ang; g.v = Math.min(5.5, dist / 25);
        g.x += Math.cos(ang) * g.v; g.y += Math.sin(ang) * g.v;
      });

      const markers = api.markers();
      const near = PLACES.find((p) => Math.hypot(p.mx - car.x, p.my - car.y) < 40);
      if (!near) dismissed = null;
      else if (near.id !== dismissed && markers[near.id]) { dismissed = near.id; api.arrive(near.id); }
    }

    function drawCar(x, y, a, body, lights) {
      ctx.save(); ctx.translate(x, y); ctx.rotate(a);
      if (lights) {
        const gr = ctx.createLinearGradient(14, 0, 110, 0);
        gr.addColorStop(0, "#ffe9a066"); gr.addColorStop(1, "#ffe9a000");
        ctx.fillStyle = gr; ctx.beginPath(); ctx.moveTo(14, -7); ctx.lineTo(110, -38); ctx.lineTo(110, 38); ctx.lineTo(14, 7); ctx.fill();
      }
      ctx.fillStyle = "#0008"; ctx.fillRect(-15, -8, 34, 20);
      ctx.fillStyle = body; ctx.beginPath(); ctx.roundRect(-17, -10, 34, 20, 5); ctx.fill();
      ctx.fillStyle = "#1a1530"; ctx.fillRect(2, -8, 8, 16); ctx.fillRect(-12, -7, 6, 14);
      ctx.fillStyle = "#fff6c0"; ctx.fillRect(15, -9, 3, 5); ctx.fillRect(15, 4, 3, 5);
      ctx.fillStyle = "#ff2d55"; ctx.fillRect(-18, -9, 2, 4); ctx.fillRect(-18, 5, 2, 4);
      ctx.restore();
    }

    function draw() {
      t++;
      const cx = Math.max(0, Math.min(W - vw, car.x - vw / 2)), cy = Math.max(0, Math.min(H - vh, car.y - vh / 2));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = "#0c0a1a"; ctx.fillRect(0, 0, vw, vh);
      ctx.translate(-Math.round(cx) + (vw > W ? (vw - W) / 2 : 0), -Math.round(cy) + (vh > H ? (vh - H) / 2 : 0));
      ctx.drawImage(city, 0, 0);
      ctx.fillStyle = "#fff"; ctx.font = '26px "Russo One",Impact,sans-serif'; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      for (const p of PLACES) if (!p.park) ctx.fillText(p.name.toUpperCase(), p.x + B / 2, p.y + B / 2);
      const markers = api.markers();
      for (const p of PLACES) {
        const m = markers[p.id]; if (!m) continue;
        const pulse = 1 + Math.sin(t / 10) * 0.15, col = m.heist && !m.count ? "#ff4d6d" : p.col;
        ctx.fillStyle = col + "44"; ctx.beginPath(); ctx.arc(p.mx, p.my, 30 * pulse, 0, 7); ctx.fill();
        ctx.strokeStyle = col; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(p.mx, p.my, 22, 0, 7); ctx.stroke();
        ctx.fillStyle = "#fff"; ctx.font = '18px "Russo One",Impact,sans-serif';
        ctx.fillText(m.count ? m.count : "$", p.mx, p.my + 1);
        if (m.heist && m.count) { ctx.fillStyle = "#ff4d6d"; ctx.beginPath(); ctx.arc(p.mx + 20, p.my - 20, 9, 0, 7); ctx.fill(); ctx.fillStyle = "#fff"; ctx.font = '12px "Russo One",sans-serif'; ctx.fillText("$", p.mx + 20, p.my - 19); }
      }
      const tp = target && PLACES.find((p) => p.id === target);
      if (tp) {
        const ang = Math.atan2(tp.my - car.y, tp.mx - car.x), gx = car.x + Math.cos(ang) * 44, gy = car.y + Math.sin(ang) * 44;
        ctx.save(); ctx.translate(gx, gy); ctx.rotate(ang); ctx.fillStyle = tp.col;
        ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(-8, -9); ctx.lineTo(-4, 0); ctx.lineTo(-8, 9); ctx.fill(); ctx.restore();
      }
      goons.forEach((g) => drawCar(g.x, g.y, g.a, "#2b2b33", false));
      drawCar(car.x, car.y, car.a, "#ff6b4a", true);
    }

    (function loop() { step(); draw(); requestAnimationFrame(loop); })();
    return {
      setTarget(id) { target = id; },
      reset() { dismissed = null; },
      focus() { cv.focus({ preventScroll: true }); },
    };
  }

  window.HCGame = { init, PLACES };
})();
