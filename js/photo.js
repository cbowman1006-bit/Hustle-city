// Basic-plan photo checks (no AI):
// 1. The photo must be fresh: taken in the last 10 minutes (old gallery pictures are refused).
// 2. Photos are shrunk to 1280px JPEG before upload (also drops location data from the camera).
// 3. Before and after are compared on a tiny 16x16 grid: near-identical pictures are refused.
// The server separately enforces the minimum minutes between the two photos.
(function () {
  const FRESH_MS = 10 * 60 * 1000, MAX = 1280, GRID = 16;

  async function toBitmap(src) {
    if (src instanceof Blob) {
      try { return await createImageBitmap(src, { imageOrientation: "from-image" }); } catch (e) { /* fall through */ }
    }
    return await new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error("Could not read that photo"));
      img.src = src instanceof Blob ? URL.createObjectURL(src) : src;
    });
  }

  function signature(bmp) {
    const c = document.createElement("canvas"); c.width = GRID; c.height = GRID;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, GRID, GRID);
    const d = g.getImageData(0, 0, GRID, GRID).data, out = [];
    for (let i = 0; i < d.length; i += 4) out.push(Math.round(d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11));
    return out;
  }

  async function prepare(file, { checkFresh = true } = {}) {
    if (!file) throw new Error("Take a photo first");
    if (!/^image\//.test(file.type)) throw new Error("That is not a photo");
    if (checkFresh && Date.now() - file.lastModified > FRESH_MS) {
      throw new Error("Take a new photo with the camera. Older pictures don't count.");
    }
    const bmp = await toBitmap(file);
    const w = bmp.width, h = bmp.height, s = Math.min(1, MAX / Math.max(w, h));
    const c = document.createElement("canvas"); c.width = Math.round(w * s); c.height = Math.round(h * s);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
    return { blob, sig: signature(bmp), url: URL.createObjectURL(blob) };
  }

  async function signatureOf(url) {
    const r = await fetch(url);
    return signature(await toBitmap(await r.blob()));
  }

  // average brightness difference per cell, 0..255
  function difference(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  }

  window.HCPhoto = { prepare, signatureOf, difference, SAME_LIMIT: 3 };
})();
