'use strict';

// Canvas snow. A small set of circles, capped near 30fps, paused when the tab is hidden.
(function () {
  const canvas = document.getElementById('snow');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: true });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let width = 0;
  let height = 0;
  let progress = 0;
  let flakes = [];
  let running = true;
  let last = 0;

  function make(y) {
    return {
      x: Math.random() * width,
      y: y,
      r: 0.7 + Math.random() * 2.6,
      s: 0.35 + Math.random() * 1.15,
      drift: (Math.random() - 0.5) * 0.55,
      o: 0.35 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
    };
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = width < 700 ? 72 : 110;
    flakes = [];
    for (let i = 0; i < count; i++) flakes.push(make(Math.random() * height));
    draw();
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    const density = Math.max(0.06, 1 - progress * 0.94);
    const n = Math.max(progress > 0.98 ? 0 : 5, Math.round(flakes.length * density));
    for (let i = 0; i < n; i++) {
      const flake = flakes[i];
      ctx.globalAlpha = flake.o * (0.4 + (1 - progress) * 0.6);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.r * (1.35 - progress * 0.55), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function frame(t) {
    if (!running) {
      requestAnimationFrame(frame);
      return;
    }
    if (t - last < 34) {
      requestAnimationFrame(frame);
      return;
    }
    const dt = Math.min(50, t - last || 16);
    last = t;
    const speed = 1.05 * (1 - progress) + 0.2;
    const wind = 0.28 * (1 - progress);
    for (let i = 0; i < flakes.length; i++) {
      const flake = flakes[i];
      flake.y += flake.s * speed * (dt / 16);
      flake.x += (flake.drift + wind) * (dt / 16) + Math.sin(flake.phase + flake.y * 0.012) * 0.18;
      if (flake.y > height + 6) flakes[i] = make(-8);
      if (flake.x < -12) flake.x = width + 8;
      else if (flake.x > width + 12) flake.x = -8;
    }
    draw();
    requestAnimationFrame(frame);
  }

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mix(a, b, t) {
    const A = hexToRgb(a);
    const B = hexToRgb(b);
    const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
    return 'rgb(' + c[0] + ', ' + c[1] + ', ' + c[2] + ')';
  }

  window.GlacierSnow = {
    reduced: reduced,
    setClarity: function (clarity) {
      progress = Math.max(0, Math.min(1, clarity));
      const root = document.documentElement;
      root.style.setProperty('--sky-top', mix('#d5dee6', '#6aa6d8', progress));
      root.style.setProperty('--sky-bot', mix('#eef2f5', '#e4f0f8', progress));
      root.style.setProperty('--sun-opacity', String(Math.max(0, (progress - 0.42) / 0.58)));
      root.style.setProperty('--storm', String(1 - progress));
      if (reduced) draw();
    },
  };

  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', function () {
    running = !document.hidden;
    if (running) last = 0;
  });
  resize();
  if (!reduced) requestAnimationFrame(frame);
})();
