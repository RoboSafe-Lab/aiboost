"use strict";
// Objective 4, method 2: worst cases found by differential evolution.
// Reads data/worst_cases.json of this folder and follows the scenario chosen above (logical, group of ../objective3/app.js).
(() => {
  const el = id => document.getElementById(id);
  const html = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
  const fmt = (v, d = 3) => v === null || v === undefined ? "–" : String(Number(Number(v).toPrecision(d)));
  const speed = v => `${fmt(v, 4)} m/s`;
  let data, set, rank = 1, shown = "";

  const tbody = (id, rows) => { el(id).innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join(""); };
  function niceTicks(a, b) {
    const raw = (b - a) / 5, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(k => k * p).find(s => s >= raw * .999);
    const out = [];
    for (let v = Math.ceil(a / step) * step; v <= b; v += step) out.push(Number(v.toPrecision(10)) || 0);
    return out;
  }
  function range(values) {
    const v = values.filter(x => x !== null && Number.isFinite(x));
    let a = Math.min(...v), b = Math.max(...v);
    if (a === b) { a -= 1; b += 1; }
    const pad = (b - a) * .06;
    return [a - pad, b + pad];
  }

  function method() {
    const free = set.free.join(", ");
    tbody("worstMethod", [
      ["Search space", `The same Sobol coordinates and formulas as method 1. One point gives the ${html(free)}. The other values follow from these.`],
      ["Goal", "The highest relative speed at first contact, with nobody reacting. For three vehicles, the first impact counts."],
      ["Limits", "Each coordinate stays between 1% and 99%, so every sampled value lies between the 1st and 99th percentile of its distribution. The scenario must pass every check of method 1, and the road users must touch the way the crash type expects."],
      ["Search", `Differential evolution (SciPy). ${10 * set.dims} candidates improve over up to 200 generations, starting from valid Sobol points. Five runs with different seeds give up to five different worst cases.`],
    ]);
  }

  function plot() {
    const [xn, xl, xu] = set.axes.find(a => a[0] === el("worstX").value) || set.axes[0];
    const S = set.sobol, onlyInside = el("worstShow").value === "inside";
    const sobol = S.severity.map((y, i) => ({x: S[xn][i], y, inside: S.inside[i]})).filter(d => !onlyInside || d.inside);
    const worst = set.worst.map(w => ({x: w.values[xn], y: w.severity, rank: w.rank}));
    const [x0, x1] = range([...sobol, ...worst].map(d => d.x)), [y0, y1] = range([...sobol, ...worst].map(d => d.y));
    const L = 68, T = 54, W = 510, H = 280, B = T + H;
    const px = v => L + W * (v - x0) / (x1 - x0), py = v => B - H * (v - y0) / (y1 - y0);
    let svg = `<rect x="${L}" y="${T}" width="${W}" height="${H}" fill="white"/>`;
    for (const v of niceTicks(x0, x1)) svg += `<path d="M${px(v)} ${T}V${B}" stroke="#d6dade"/><text x="${px(v)}" y="${B + 20}" text-anchor="middle">${v}</text>`;
    for (const v of niceTicks(y0, y1)) svg += `<path d="M${L} ${py(v)}H${L + W}" stroke="#d6dade"/><text x="${L - 8}" y="${py(v) + 5}" text-anchor="end">${v}</text>`;
    svg += `<text x="${L + W / 2}" y="${B + 46}" text-anchor="middle">${html(xl)} (${html(xu)})</text>`
      + `<text transform="translate(16 ${T + H / 2}) rotate(-90)" text-anchor="middle">Relative speed at first contact (m/s)</text>`;
    // legend
    const key = [["#1f5e99", "white", 6, "Sobol, within the limits"], ["white", "#7b858e", 6, "Sobol, a value outside"], ["#e8b422", "#1b1f23", 9, "Differential evolution"]];
    let lx = L;
    for (const [fill, stroke, rr, text] of key) {
      svg += `<circle cx="${lx + 8}" cy="${T - 26}" r="${rr}" fill="${fill}" style="stroke:${stroke};stroke-width:1.5"/><text x="${lx + 22}" y="${T - 21}">${text}</text>`;
      lx += 26 + text.length * 7.2;
    }
    for (const d of sobol) {
      if (d.x === null) continue;
      svg += d.inside
        ? `<circle cx="${px(d.x)}" cy="${py(d.y)}" r="5" fill="#1f5e99"><title>Sobol scenario: ${fmt(d.x)} ${html(xu)}, ${speed(d.y)}</title></circle>`
        : `<circle cx="${px(d.x)}" cy="${py(d.y)}" r="5" fill="white" style="stroke:#7b858e;stroke-width:1.5"><title>Sobol scenario with a value outside the limits: ${fmt(d.x)} ${html(xu)}, ${speed(d.y)}</title></circle>`;
    }
    for (const d of [...worst].sort((a, b) => (a.rank === rank) - (b.rank === rank))) {
      const on = d.rank === rank;
      svg += `<circle data-rank="${d.rank}" cx="${px(d.x)}" cy="${py(d.y)}" r="${on ? 12 : 9}" fill="#e8b422" style="stroke:#1b1f23;stroke-width:${on ? 2.5 : 1.5};cursor:pointer"><title>Worst case ${d.rank}: ${fmt(d.x)} ${html(xu)}, ${speed(d.y)}</title></circle>`;
    }
    el("worstPlot").innerHTML = svg;
    for (const c of el("worstPlot").querySelectorAll("[data-rank]")) c.onclick = () => { rank = +c.dataset.rank; el("worstRow").value = rank; values(); plot(); };
    const outside = S.inside.filter(v => !v).length;
    el("worstNote").textContent = `Each dot is one scenario. Blue and open dots are the 128 Sobol scenarios of method 1; ${outside} of them have a value outside the 1st–99th percentile. Yellow dots are the ${set.worst.length} worst case${set.worst.length > 1 ? "s" : ""} found by the five runs. Close ones lie on top of each other.`
      + (set.worst.length < set.runs.length ? " Some runs found the same scenario." : "")
      + (set.sobol_all > set.best ? " Open dots above the yellow ones need a value outside the limits." : "");
  }

  function values() {
    const w = set.worst.find(q => q.rank === rank) || set.worst[0];
    tbody("worstValues", [
      ["Relative speed at first contact", `<span class="num">${speed(w.severity)}</span>`],
      ["First contact", `${html(w.contact)}, after ${fmt(w.contact_time)} s`],
      ...set.axes.map(([c, label, unit]) => [`${html(label)} (${html(unit)})`, `<span class="num">${fmt(w.values[c], 4)}</span>`]),
      ["Found in run", String(w.run)],
      ["Sobol coordinates", `<span class="mono">${w.u.map(v => fmt(v, 3)).join(", ")}</span>`],
    ]);
  }

  function results() {
    const c = data.counts, n = c.optimised;
    el("worstResult").innerHTML = [
      ["Differential evolution, highest", speed(set.best), `${n} data sources searched, ${c.worst_cases} worst cases in all`],
      ["Sobol, as many points as one run", speed(set.equal_budget), `Differential evolution as high or higher in ${c.at_least_equal_budget} of ${n}`],
      ["Sobol, 128 scenarios within the limits", speed(set.sobol_inside), `Differential evolution as high or higher in ${c.at_least_sobol_inside} of ${n}`],
      ["Sobol, 128 scenarios with any values", speed(set.sobol_all), "Higher values need a value outside the limits"],
      ["Best of each run", set.runs.map(v => fmt(v, 4)).join(", ") + " m/s", "Runs that end at different values found different local optima"],
      ["Evaluations per run", set.evaluations_per_run.toLocaleString("en"), ""],
    ].map(([k, a, b]) => `<tr><td>${k}</td><td class="num">${a}</td><td>${b}</td></tr>`).join("");
    el("worstResultNote").textContent = "Relative speed at first contact stands in for severity. It does not include mass, angle or vehicle structure. In a sideswipe it is mostly the sliding speed along the side.";
  }

  function update() {
    if (!data || typeof logical === "undefined" || !logical || typeof group === "undefined" || !group) return;
    const key = `${logical.logical_id}|${group.set_id}`;
    if (key === shown) return;
    shown = key;
    set = data.sets[key];
    el("worstBody").hidden = !set;
    el("worstNotice").hidden = !!set;
    if (!set) {
      el("worstNotice").textContent = group.sampling && group.sampling.kind === "cases"
        ? "This data source is a list of recorded cases. Each scenario repeats one case, so there is no value to search. Method 1 already uses every case."
        : "There is no search for this data source.";
      return;
    }
    rank = 1;
    el("worstX").replaceChildren(...set.axes.map(([c, label]) => new Option(label, c)));
    el("worstRow").replaceChildren(...set.worst.map(w => new Option(`Worst case ${w.rank} · ${speed(w.severity)}`, w.rank)));
    el("worstCount").textContent = `${set.worst.length} worst case${set.worst.length > 1 ? "s" : ""}`;
    method();
    plot();
    values();
    results();
  }

  // Method switch: html[data-method] shows the sections of one method (.m1 or .m2); the CSS is in index.html.
  // A link to a section of the other method switches first, so that the browser can scroll to it.
  const methodOf = id => { const t = id && document.getElementById(id), m = t && t.closest(".m1,.m2"); return m ? (m.classList.contains("m2") ? 2 : 1) : 0; };
  function setMethod(m, remember) {
    document.documentElement.dataset.method = m;
    for (const b of el("methods").children) b.setAttribute("aria-pressed", b.dataset.method === String(m));
    if (remember) history.replaceState(history.state, "", location.search + (m === 2 ? "#worst" : "#sampling"));
  }
  const fromHash = () => { const m = methodOf(decodeURIComponent(location.hash.slice(1))); if (m) setMethod(m); };
  fromHash();
  addEventListener("hashchange", fromHash);
  addEventListener("popstate", fromHash);
  document.addEventListener("click", e => {
    const a = e.target.closest && e.target.closest('a[href^="#"]'), m = a && methodOf(a.getAttribute("href").slice(1));
    if (m) setMethod(m);
  }, true);
  for (const b of el("methods").children) b.onclick = () => setMethod(+b.dataset.method, true);

  const soon = () => setTimeout(update, 0);
  document.addEventListener("DOMContentLoaded", async () => {
    el("worstX").onchange = plot;
    el("worstShow").onchange = plot;
    el("worstRow").onchange = () => { rank = +el("worstRow").value; values(); plot(); };
    for (const id of ["family", "variant", "group"]) el(id).addEventListener("change", soon);
    new MutationObserver(soon).observe(el("group"), {childList: true});
    addEventListener("popstate", soon);
    data = await fetch("data/worst_cases.json").then(r => r.json());
    el("worstHeadline").textContent = `${data.counts.worst_cases} worst cases in ${data.counts.optimised} data sources`;
    update();
    const timer = setInterval(() => { update(); if (shown) clearInterval(timer); }, 300);   // first selection arrives after loading
  });
})();
