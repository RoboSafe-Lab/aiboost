"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const num = (v, d = 3) => v === null || v === undefined ? "–" : String(Number(Number(v).toPrecision(d)));
const words = s => { const t = String(s ?? "").replace(/_/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); };
const COLORS = ["#479cea", "#e8b422", "#e07a5f"];

// ---------------------------------------------------------------- method steps
const steps = [
  ["Build the distribution", "One joint distribution per parameter group", "The crash type, the kinds of road user and who strikes whom are chosen first. All records of that choice then form one joint distribution of speeds, timing and body sizes. It has two parts. The first is the observed distribution of each parameter. The second is how the parameters depend on each other, stored as a matrix of rank-based correlations. Together they form a Gaussian copula. Where a fitted motion model exists (highD, and following traffic in inD), its valid combinations take the place of records. Groups with fewer than 30 records get no distribution. Their recorded values are replayed and marked."],
  ["Draw samples", "Every sample is one complete set of values", "The same method draws from every joint distribution. It takes 512 random points that cover the space evenly (a scrambled Sobol sequence), gives them the stored correlation and reads each value from its observed distribution. A sample is therefore a new combination, but every value stays within the observed range. Length and width always come from the same real vehicle."],
  ["Generate the trajectories", "Work back from the contact", "Each crash type has preset path shapes and a preset meeting place. The sampled speeds and time give the distance each road user drives before contact. Measured back along its path, that distance is its start. Road users keep their speed unless the data contain a change, such as a braking leader or a recorded impact speed. Turns are slowed where the curve requires it. Long approaches at constant speed begin 15 s before contact. A geometric check then confirms when and where the bodies first touch."],
  ["Fill the files", "Put the values into OpenSCENARIO", "All scenarios of a group share one OpenDRIVE road and one OpenSCENARIO template. The template declares the parameters. A second file lists one complete value set per scenario, so values drawn together stay together. Part 1 shows this with an example."],
  ["Verify", "Run the file and compare it with the plan", "esmini runs the exported files. Contact times and the positions up to the last contact are compared with the planned motion."]
];
function buttons(id, names, selected, change) {
  $(id).replaceChildren(...names.map((name, i) => {
    const b = document.createElement("button");
    b.innerHTML = name;
    b.setAttribute("aria-pressed", i === selected);
    b.onclick = () => {
      for (const item of $(id).children) item.setAttribute("aria-pressed", item === b);
      change(i);
    };
    return b;
  }));
}
buttons("steps", steps.map(([title], i) => `<b>${i + 1}</b>${title}`), 0, i => {
  $("explain").innerHTML = `<h3>${steps[i][1]}</h3><p>${steps[i][2]}</p>`;
});
$("steps").firstChild.click();

// ---------------------------------------------------------------- state and loading
let index, logical, group, stats, scene, row, tab = 0, frame, last, view, follow = false, request = 0;
const cache = new Map();
function load(path) {
  if (!cache.has(path)) cache.set(path, fetch("data/" + path).then(r => {
    if (!r.ok) throw Error(`${r.status} ${path}`);
    return r.json();
  }).catch(e => { cache.delete(path); throw e; }));
  return cache.get(path);
}
const keyOf = id => id.replaceAll("+", "-");
const caseDir = () => `cases/${keyOf(logical.logical_id)}/${group.key}/`;
function options(id, list, value) {      // list: [[value, text], ...]
  $(id).replaceChildren(...list.map(([v, text]) => new Option(text, v)));
  if (list.some(([v]) => v === value)) $(id).value = value;
}
const behaviour = b => b.split("+").map(p => {
  const [type, action] = p.split(":");
  return words(type) + (action === "unknown" ? ", action unknown" : action ? " " + action.replace(/_/g, " ") : "");
}).join(" / ");
const setNames = {ciss_crash_cases: "CISS crash cases", "100car_crash_cases": "100-Car crash cases", inD_counterfactual_min_ttc: "inD encounters",
  uniD_counterfactual_min_ttc: "uniD encounters", kit_counterfactual_min_ttc: "KITScenes encounters", preper_counterfactual_min_ttc: "PREPER test runs",
  inD_lowest_5pct_min_ttc: "inD, lowest 5% TTC", drift_alongside: "highD lane drift", encroachment_alongside: "highD lane change"};
function setName(s) {
  const t = s.match(/^(?:(front|rear)_first__)?TTC_lt_(\d+)p(\d+)$/);
  return t ? `${t[1] ? words(t[1]) + " pair first, " : ""}TTC below ${t[2]}.${t[3]} s` : setNames[s] || words(s);
}
const evidence = {empirical: "Measured values", model_inferred: "Inferred from a fitted model", extrapolated: "Extrapolated by a fitted model",
  empirical_counterfactual: "Measured encounters without a crash", empirical_crash_case: "Recorded crash cases",
  staged_test_track_counterfactual: "Staged test-track runs"};
const scopes = () => group.sampling.kind === "replay" ? {drawn: "Replayed records"} : {drawn: "Joint sample", source: group.sampling.model ? "Source: fitted model" : "Source: records"};
const groupName = s => setName(s.source_set) + (s.selection ? `, ${s.selection}` : "") + (s.sampling.kind === "replay" ? " · replay only" : "");
const column = name => group.variables.find(c => c.name === name);
const title = c => `${c.label} (${c.unit})`;

// The address keeps the selection, so that links and the browser's back button work.
function remember(push) {
  const q = new URLSearchParams({logical: logical.logical_id});
  if (group) q.set("set", group.set_id);
  if (row) q.set("case", row.id);
  const url = `?${q}${location.hash}`;
  if (url !== location.search + location.hash) history[push ? "pushState" : "replaceState"](null, "", url);
}

// ---------------------------------------------------------------- selectors
function matching() {
  const terms = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const label = Object.fromEntries(index.functional.map(f => [f.id, f.label]));
  return index.logical.filter(l => {
    const text = `${l.id} ${l.behaviour} ${label[l.functional]}`.replace(/_/g, " ").toLowerCase();
    return terms.every(t => text.includes(t));
  });
}
const status = l => l.instances ? (l.joint ? "" : " · replay only") : l.sets ? " · no replay" : " · no data";
function fillFamilies(wanted) {
  const list = matching(), ids = new Set(list.map(l => l.functional));
  const filled = new Set(list.filter(l => l.sets).map(l => l.functional));
  const families = index.functional.filter(f => ids.has(f.id)).sort((a, b) => filled.has(b.id) - filled.has(a.id));
  options("family", families.map(f => [f.id, f.label + (filled.has(f.id) ? "" : " · no data")]), wanted);
  return list;
}
function fillVariants(wanted) {
  const list = matching().filter(l => l.functional === $("family").value).sort((a, b) => (b.instances > 0) - (a.instances > 0));
  options("variant", list.map(l => [l.id, behaviour(l.behaviour) + status(l)]), wanted);
}
async function select(id, setId, caseId, push = true) {
  const ticket = ++request;
  stop();
  const item = index.logical.find(l => l.id === id);
  fillFamilies(item.functional);
  fillVariants(id);
  if (!item.sets) {
    logical = {logical_id: id};
    group = row = scene = null;
    $("filled").hidden = $("instance").hidden = true;
    $("group").disabled = $("scope").disabled = true;
    options("group", [["", "None"]]);
    options("scope", [["", "None"]]);
    $("heroName").textContent = "No replay for this selection";
    $("heroRoad").innerHTML = $("heroValues").textContent = "";
    $("description").textContent = `${item.records.toLocaleString("en")} crash record${item.records === 1 ? " shows" : "s show"} this behaviour. Its parameters are not filled yet because ${item.status === "other_archetype" ? "no motion model covers it" : "no suitable driving data is available"}.`;
    return remember(push);
  }
  const page = await load(`logical/${item.key}.json`);
  if (ticket !== request) return;
  logical = page;
  $("filled").hidden = false;
  $("group").disabled = $("scope").disabled = false;
  const first = logical.sets.find(s => s.cases.length) || logical.sets[0];
  options("group", logical.sets.map(s => [s.set_id, groupName(s)]), logical.sets.some(s => s.set_id === setId) ? setId : first.set_id);
  await selectGroup(caseId, push, ticket);
}
async function selectGroup(caseId, push = true, ticket = ++request) {
  stop();
  group = logical.sets.find(s => s.set_id === $("group").value);
  row = scene = null;
  options("scope", Object.entries(scopes()), $("scope").value);
  const axes = group.pair_columns.map(n => [n, title(column(n))]);
  options("x", axes, axes[0]?.[0]);
  options("y", axes, axes[1]?.[0]);
  const parts = [`${evidence[group.evidence] || words(group.evidence)}.`];
  if (group.selection) parts.push(`${words(group.selection)} the other.`);
  if (group.layout_text) parts.push(group.layout_text);
  if (logical.behaviour.includes("turning_")) parts.push("The crash records come mostly from the UK, which drives on the left. The replay drives on the right, so left and right turns are swapped.");
  if (logical.borrowed_from_logical_id) parts.push("These samples are borrowed from a sibling behaviour. Do not count them twice.");
  $("description").textContent = parts.join(" ");
  sampling();
  $("instance").hidden = !group.cases.length;
  $("count").textContent = !group.cases.length ? "No runnable scenario" : group.sampling.kind === "replay" ? `${group.cases.length} replayed collision scenario${group.cases.length === 1 ? "" : "s"}`
    : `${group.sampling.drawn} random samples drawn. The first ${group.cases.length} collision scenarios are shown here.`;
  options("row", group.cases.map(c => [c.id, `Scenario ${c.id}`]));
  $("row").parentElement.hidden = !group.cases.length;
  if (!await loadStats(ticket)) return;
  if (group.cases.length) {
    downloads("logicalLinks", {"Road": "road.xodr", "Template": "template.xosc", "Value sets shown": "distribution.xosc", "ZIP": "logical.zip"});
    await choose(Math.max(0, group.cases.findIndex(c => c.id === caseId)), push, ticket);
  } else {
    $("heroName").textContent = "No replay for this selection";
    $("heroRoad").innerHTML = $("heroValues").textContent = "";
    values();
    plot();
    remember(push);
  }
}
function sampling() {
  const s = group.sampling, n = v => v.toLocaleString("en"), pct = v => `${num(100 * v, 2)}%`, replay = s.kind === "replay";
  const unit = (group.evidence === "empirical_crash_case" ? "crash case" : "encounter") + (s.source_rows === 1 ? "" : "s");
  const source = s.model ? `A fitted model, represented by ${n(s.source_rows)} of its valid combinations.${s.records ? ` It rests on ${n(s.records)} recorded encounters.` : ""}` : `${n(s.source_rows)} recorded ${unit}.`;
  const rows = [["Source", source],
    ["Method", replay ? `Replay of recorded values. A joint distribution needs at least ${s.least_rows} records.`
      : `${n(s.drawn)} random samples from one joint distribution (Gaussian copula with the observed ranges).`],
    ["Shown on this page", `${n(group.cases.length)} collision scenario${group.cases.length === 1 ? "" : "s"}, ${replay ? "replayed from the records" : "the first ones in the order of the draw. The number only keeps the page small"}.`]];
  if (s.fit) rows.push(["Samples against their source", `Largest difference ${pct(s.fit.distance)} for a single value and ${num(s.fit.dependence, 2)} for a rank correlation. ${s.fit.p < .05 ? "The test finds a difference" : "No significant difference"} (p = ${num(s.fit.p, 2)}).`]);
  if (s.holdout) rows.push(["Against crashes kept aside", `Largest difference ${pct(s.holdout.distance)} with ${s.holdout.n} cases. ${s.holdout.p < .05 ? "The test finds a difference" : "No significant difference"} (p = ${num(s.holdout.p, 2)}).${s.holdout.n < 30 ? " So few cases reveal only large differences." : ""}`]);
  if (s.weights) rows.push(["With the official CISS weights", `Median initial speed ${Object.entries(s.weights.median_speed).map(([p, [a, b]]) => `${p} ${num(b)} m/s instead of ${num(a)}`).join(", ")}. The weights reduce the records to about ${num(s.weights.effective, 2)} equally weighted cases. They are not used here.`]);
  $("sampling").innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("");
  $("samplingNote").textContent = replay ? "These are examples, not a distribution." : "The sample shows how values occur together in this data source. It does not say how often such crashes happen on the road.";
  $("replayNotice").hidden = !replay;
  $("replayNotice").textContent = replay ? `Replay only. This group has ${n(s.source_rows)} ${unit}, too few to estimate a joint distribution. Recorded values are replayed instead.` : "";
}
async function loadStats(ticket = ++request) {
  const folder = `stats/${keyOf(logical.logical_id)}/${group.key}/`;
  const [data, filling] = await Promise.all([load(`${folder}${$("scope").value}.json`), load(`${folder}all.json`)]);
  if (ticket !== request) return false;
  stats = data;
  const how = {joint: "Drawn together with other values", conditional: "Drawn given other values", independent: "Drawn on its own", derived: "Calculated", fixed: "Fixed"};
  $("all").innerHTML = group.columns.filter(c => filling.columns[c.name]).map(c => {
    const s = filling.columns[c.name];
    return `<tr><td>${esc(title(c))}</td><td class="num">${s.n.toLocaleString("en")}</td><td class="num">${num(s.min)}</td><td class="num">${num(s.mean)}</td><td class="num">${num(s.max)}</td><td class="num">${c.template[0] ? c.template[0].map(v => num(v)).join(" to ") : "–"}</td><td>${how[c.dependency] || "Not classified"}</td></tr>`;
  }).join("");
  return true;
}

// ---------------------------------------------------------------- joint distribution
function ticks(a, b) {
  const raw = (b - a) / 5, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(k => k * p).find(s => s >= raw * .999);
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b; v += step) out.push(Number(v.toPrecision(10)) || 0);
  return out;
}
function pair(x, y) {
  const direct = stats.pairs[`${x}|${y}`], p = direct || stats.pairs[`${y}|${x}`];
  if (!p || direct) return p;
  return {...p, view: [p.view[1], p.view[0]], cells: p.cells.map(([i, j, n]) => [j, i, n])};
}
// Counts of two values with their single distributions. dots: [{x, y, id, text, on}]. Returns [svg, number of dots outside].
function chart(p, xTitle, yTitle, dots) {
  const [[x0, x1], [y0, y1]] = p.view, L = 68, T = 80, W = 470, H = 260, B = T + H, N = 40, cw = W / N, ch = H / N;
  const px = v => L + W * (v - x0) / (x1 - x0), py = v => B - H * (v - y0) / (y1 - y0);
  let svg = `<rect x="${L}" y="${T}" width="${W}" height="${H}" fill="white"/>`;
  for (const v of ticks(x0, x1)) svg += `<path d="M${px(v)} ${T}V${B}" stroke="#d6dade"/><text x="${px(v)}" y="${B + 20}" text-anchor="middle">${v}</text>`;
  for (const v of ticks(y0, y1)) svg += `<path d="M${L} ${py(v)}H${L + W}" stroke="#d6dade"/><text x="${L - 8}" y="${py(v) + 5}" text-anchor="end">${v}</text>`;
  const max = Math.max(...p.cells.map(c => c[2])), mx = Array(N).fill(0), my = Array(N).fill(0);
  const tip = n => `<title>${n} sample${n > 1 ? "s" : ""}</title>`;
  for (const [i, j, n] of p.cells) {
    mx[i] += n;
    my[j] += n;
    const o = max > 1 ? .18 + .72 * Math.log(n) / Math.log(max) : .4;
    svg += `<rect x="${L + i * cw}" y="${B - (j + 1) * ch}" width="${cw}" height="${ch}" fill="#1f5e99" fill-opacity="${o.toFixed(2)}">${tip(n)}</rect>`;
  }
  const hx = Math.max(...mx), hy = Math.max(...my);
  mx.forEach((n, i) => { if (n) svg += `<rect x="${L + i * cw + .5}" y="${T - 6 - 60 * n / hx}" width="${cw - 1}" height="${60 * n / hx}" fill="#3b82c4">${tip(n)}</rect>`; });
  my.forEach((n, j) => { if (n) svg += `<rect x="${L + W + 6}" y="${B - (j + 1) * ch + .5}" width="${60 * n / hy}" height="${ch - 1}" fill="#3b82c4">${tip(n)}</rect>`; });
  svg += `<text x="${L + W / 2}" y="${B + 46}" text-anchor="middle">${esc(xTitle)}</text><text transform="translate(16 ${T + H / 2}) rotate(-90)" text-anchor="middle">${esc(yTitle)}</text>`;
  let hidden = 0;
  for (const d of dots) {
    if (d.x === null || d.y === null || d.x < x0 || d.x > x1 || d.y < y0 || d.y > y1) { hidden++; continue; }
    svg += `<circle${d.id ? ` data-id="${d.id}"` : ""} cx="${px(d.x)}" cy="${py(d.y)}" r="${d.on ? 10 : 7}" fill="${d.on ? "#e8b422" : "#1f5e99"}"><title>${esc(d.text)}: ${num(d.x)} / ${num(d.y)}</title></circle>`;
  }
  return [svg, hidden];
}
function plot() {
  const xn = $("x").value, yn = $("y").value, p = pair(xn, yn);
  if (!p) {
    $("plot").innerHTML = `<text x="300" y="190" text-anchor="middle">${group.pair_columns.length < 2 ? "Too few varying parameters for a joint plot" : "No sample has both values"}</text>`;
    $("plotNote").textContent = $("relation").textContent = "";
    return;
  }
  const dots = [...group.cases.filter(c => c !== row), ...(row ? [row] : [])].map(c => ({x: c.values[xn], y: c.values[yn], id: c.id, text: `Scenario ${c.id}`, on: c === row}));
  const [svg, hidden] = chart(p, title(column(xn)), title(column(yn)), dots);
  $("plot").innerHTML = svg;
  $("plotNote").textContent = `${p.n.toLocaleString("en")} samples with both values. Darker means more, on a log scale.`
    + (p.outside ? ` ${p.outside.toLocaleString("en")} samples lie outside the plotted range.` : "")
    + (hidden ? ` Runnable scenarios not shown in this view: ${hidden}.` : "");
  $("relation").textContent = p.pearson === null ? "Correlation is not available because a value is constant or there are too few samples."
    : `Pearson correlation ${p.pearson.toFixed(2)}, Spearman ${p.spearman.toFixed(2)}.`;
}
function values() {
  $("values").innerHTML = group.pair_columns.map(n => {
    const s = stats.columns[n];
    return `<tr><td>${esc(title(column(n)))}</td><td class="num">${row ? num(row.values[n]) : "–"}</td><td class="num">${s ? `${num(s.min)} to ${num(s.max)}` : "–"}</td></tr>`;
  }).join("");
}

// ---------------------------------------------------------------- one example: joint distribution -> value sets
async function example() {
  const e = await load("example/joint.json");
  const name = v => v.unit ? `${v.label} (${v.unit})` : v.label;
  const fills = v => {                     // a value of the distribution -> the parameters it fills
    const p = v.name.at(-1);
    return v.name.startsWith("speed_") ? [`${p}_v0_mps`] : v.name.startsWith("impact_") ? [`${p}_seg00_v_mps`]
      : v.name.startsWith("body_") ? [`${p}_length_m`] : ["A_seg00_dur_s", "B_seg00_dur_s"];
  };
  let i = e.values.findIndex(v => v.name === "impact_A"), j = e.values.findIndex(v => v.name === "speed_A"), k = 0;
  $("exCases").textContent = e.source_rows;
  $("exSets").textContent = $("exSets2").textContent = e.value_sets;
  $("matrix").innerHTML = `<tr><td></td>${e.values.slice(0, -1).map((v, c) => `<th title="${esc(v.label)}">${c + 1}</th>`).join("")}</tr>`
    + e.values.map((v, r) => `<tr><th><b>${r + 1}</b> ${esc(v.label)}</th>${e.values.slice(0, -1).map((w, c) => {
      if (c >= r) return "<td></td>";
      const q = e.correlation[r][c];
      return `<td><button data-r="${r}" data-c="${c}" style="background:${q < 0 ? "rgba(224,122,95," : "rgba(59,130,196,"}${(.08 + .8 * Math.abs(q)).toFixed(2)})" aria-label="${esc(v.label)} and ${esc(w.label)}: ${q.toFixed(2)}">${q.toFixed(2)}</button></td>`;
    }).join("")}</tr>`).join("");
  const show = () => {
    for (const b of $("matrix").querySelectorAll("button")) b.setAttribute("aria-pressed", +b.dataset.r === i && +b.dataset.c === j);
    const x = e.values[j], y = e.values[i], p = e.pairs[`${x.name}|${y.name}`];
    const at = (set, v) => Number(set[e.parameters.indexOf(fills(v)[0])]);
    $("exPlot").innerHTML = chart(p, name(x), name(y), e.first_sets.map((s, m) => ({x: at(s, x), y: at(s, y), text: `Value set ${m + 1}`, on: m === k})).sort((a, b) => a.on - b.on))[0];
    $("exNote").textContent = `The ${e.samples} samples. Yellow is value set ${k + 1}. Rank correlation in the samples: ${p.spearman.toFixed(2)}.`;
    const chosen = [...fills(x), ...fills(y)], short = v => isNaN(v) || v.length < 8 ? v : String(Number(Number(v).toFixed(3)) || 0);
    $("exXml").innerHTML = `&lt;ValueSetDistribution&gt;\n  &lt;ParameterValueSet&gt;\n` + e.parameters.map((q, m) => {
      const line = `    &lt;ParameterAssignment parameterRef="${q}"\n        value="${esc(short(e.first_sets[k][m]))}"/&gt;`;
      return chosen.includes(q) ? `<span>${line}</span>` : line;
    }).join("\n") + `\n  &lt;/ParameterValueSet&gt;\n  &lt;!-- … ${e.value_sets - 1} more sets --&gt;\n&lt;/ValueSetDistribution&gt;`;
    const mark = $("exXml").querySelector("span");
    $("exXml").scrollTop = mark.offsetTop - $("exXml").offsetTop - 60;
  };
  $("matrix").onclick = ({target: b}) => { if (b.dataset.r) { i = +b.dataset.r; j = +b.dataset.c; show(); } };
  buttons("exTabs", e.first_sets.map((_, m) => `Value set ${m + 1}`), 0, m => { k = m; show(); });
  show();
}

// ---------------------------------------------------------------- files
function files() {
  const sets = scene.assignments.map(([n, v]) => `  <ParameterAssignment parameterRef="${n}"\n    value="${v}"/>`).join("\n");
  const parts = [
    ["road.xodr", "One road for the whole parameter group, long enough for every start of the joint sample. OpenDRIVE 1.7 with linked lanes and junctions, so it also suits route planning. Crosswalks, stop lines, signs and lights carry standard types; each simulator draws them in its own style. Signs and lights are presets, not data.", group.excerpts.road],
    ["template.xosc", "The template declares the inputs, links the road and defines every road user. Its actions refer to the declared parameters.", group.excerpts.template],
    ["distribution.xosc", `One value set per collision scenario. This excerpt shows scenario ${scene.id} without its body sizes.`,
      `<ScenarioFile filepath="template.xosc"/>\n<!-- … -->\n<ParameterValueSet>\n${sets}\n</ParameterValueSet>`]
  ];
  const [name, info, xml] = parts[tab];
  $("filename").textContent = name;
  $("fileText").textContent = info;
  $("xml").textContent = xml;
}
buttons("tabs", ["1 · Road", "2 · Template", "3 · Value set"], 0, i => { tab = i; if (scene) files(); });
function downloads(id, links) {
  const prefix = `${keyOf(logical.logical_id)}__${group.key}__`;
  $(id).replaceChildren(...Object.entries(links).map(([name, file]) => {
    const a = document.createElement("a");
    a.className = "download";
    a.textContent = name + " ↓";
    a.href = "data/" + caseDir() + file;
    // the XML files refer to each other by name, so only archives get a longer one
    a.download = file.endsWith(".zip") ? prefix + file : name === ".xosc" ? "scenario.xosc" : file;
    return a;
  }));
}

// ---------------------------------------------------------------- replay: x right, y up, metres
function roadPoint(r, s, o) {
  const k = r.curvature || 0, h = r.hdg + k * s;
  const x = k ? r.x + (Math.sin(h) - Math.sin(r.hdg)) / k : r.x + Math.cos(r.hdg) * s;
  const y = k ? r.y - (Math.cos(h) - Math.cos(r.hdg)) / k : r.y + Math.sin(r.hdg) * s;
  return [x - Math.sin(h) * o, y + Math.cos(h) * o];
}
function widthAt(r, s) {
  const p = r.lane_widths;
  if (!p) return r.lane_width;
  for (let i = 1; i < p.length; i++) if (s <= p[i][0]) return p[i - 1][1] + (p[i][1] - p[i - 1][1]) * (s - p[i - 1][0]) / (p[i][0] - p[i - 1][0]);
  return p[p.length - 1][1];
}
const line = pts => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${(-y).toFixed(2)}`).join("");
function stations(r, a, b) {
  const n = r.curvature || r.lane_widths ? 24 : 1;
  return Array.from({length: n + 1}, (_, i) => a + (b - a) * i / n);
}
function open(gaps, length) {            // the parts of a marking outside its gaps
  const out = [];
  let s = 0;
  for (const [a, b] of gaps || []) {
    if (a > s) out.push([s, a]);
    s = Math.max(s, b);
  }
  if (s < length) out.push([s, length]);
  return out;
}
function roadSvg() {
  if (group.roadSvg) return group.roadSvg;
  let surface = "", marks = "";
  for (const r of group.roads) {
    const at = stations(r, 0, r.length);
    surface += `<path d="${line([...at.map(s => roadPoint(r, s, r.n_left * widthAt(r, s))), ...at.slice().reverse().map(s => roadPoint(r, s, -r.n_right * widthAt(r, s)))])}Z"/>`;
    const mark = (gaps, o, style) => {
      for (const [a, b] of open(gaps, r.length)) marks += `<path d="${line(stations(r, a, b).map(s => roadPoint(r, s, o)))}" ${style}/>`;
    };
    if (r.kind === "fillet") { mark([], 0, 'stroke="#eee"'); continue; }
    const [gl, gr] = r.edge_gaps || [r.marking_gaps, r.marking_gaps];
    for (let k = -r.n_right; k <= r.n_left; k++) {
      const outer = k === -r.n_right || k === r.n_left;
      mark(outer ? (k > 0 ? gl : gr) : r.marking_gaps, k * r.lane_width, outer ? 'stroke="#eee"' : k ? 'stroke="#ffffff90" stroke-dasharray="3 6"' : 'stroke="#f2d36b"');
    }
  }
  const f = group.furniture, area = pts => `<path d="${line(pts)}Z"/>`;
  const signals = f.signals.map(g => {    // seen from above, drawn larger than life; the arrow side faces the traffic
    const at = `transform="translate(${g.x} ${-g.y}) rotate(${-g.h * 180 / Math.PI})"`;
    return g.kind === "traffic_light"
      ? `<g ${at}><title>Traffic light, flashing yellow</title><rect x="-.4" y="-1" width=".8" height="2" rx=".2" fill="#15181a" stroke="#ddd" stroke-width=".08"/><circle cy="-.6" r=".24" fill="#5a2320"/><circle r=".26" fill="#ffc531"/><circle cy=".6" r=".24" fill="#1f4a2c"/></g>`
      : g.kind === "give_way"
        ? `<g transform="translate(${g.x} ${-g.y})"><title>Give way</title><path d="M-.95-.8H.95L0 .85Z" fill="#fff" stroke="#d9473b" stroke-width=".3" stroke-linejoin="round"/></g>`
        : `<g transform="translate(${g.x} ${-g.y})"><title>Pedestrian crossing</title><rect x="-.8" y="-.8" width="1.6" height="1.6" rx=".15" fill="#1f62b5" stroke="#fff" stroke-width=".1"/><path d="M0-.5L.55.45H-.55Z" fill="#fff"/></g>`;
  }).join("");
  return group.roadSvg = `<g fill="#767b7c">${f.sidewalks.map(area).join("")}</g><g fill="#3a3f44" stroke="#3a3f44" stroke-width=".05">${surface}</g><g fill="none" stroke-width=".14">${marks}</g><g fill="#eee">${f.marks.map(area).join("")}</g>${signals}`;
}
function pose(track, id, t) {
  const T = track.t, F = track[id], k = T.findIndex(v => v >= t);
  if (k < 0) return F[F.length - 1];
  if (k === 0) return F[0];
  const a = F[k - 1], b = F[k], u = (t - T[k - 1]) / (T[k] - T[k - 1]);
  const dh = Math.atan2(Math.sin(b[2] - a[2]), Math.cos(b[2] - a[2]));
  return [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]), a[2] + u * dh];
}
const endTime = () => scene.contacts.at(-1).t;
const list = items => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
function speed(a, t) {                   // a step has two points at the same time: the later one counts
  const k = a.speed.findLastIndex(p => p[0] <= t), p = a.speed[k], q = a.speed[k + 1];
  return q ? p[1] + (q[1] - p[1]) * (t - p[0]) / (q[0] - p[0]) : p[1];
}
const placed = (x, y, h, l, w) => `transform="translate(${x} ${-y}) rotate(${-h * 180 / Math.PI})" x="${-l / 2}" y="${-w / 2}" width="${l}" height="${w}"`;
function body(actor, [x, y, h], color) {
  const l = actor.length, w = actor.width;
  const glass = ["car", "van", "bus", "other"].includes(actor.type)
    ? `<rect x="${l * .08}" y="${-w * .4}" width="${l * .16}" height="${w * .8}" fill="#192735"/><rect x="${-l * .36}" y="${-w * .38}" width="${l * .1}" height="${w * .76}" fill="#192735"/>` : "";
  return `<g transform="translate(${x} ${-y}) rotate(${-h * 180 / Math.PI})"><rect x="${-l / 2}" y="${-w / 2}" width="${l}" height="${w}" rx="${Math.min(l, w) * .18}" fill="${color}"/>${glass}</g>`;
}
function picture(t, box, source) {
  const unit = box.w / 660, shown = source === "esmini" ? scene.esmini : scene.reference;
  const poses = scene.actors.map(a => pose(shown, a.id, t));
  let svg = roadSvg();
  scene.actors.forEach((a, i) => { svg += `<path d="${line(shown[a.id])}" fill="none" stroke="${COLORS[i]}" stroke-width="${1.6 * unit}" stroke-dasharray="${5 * unit} ${4 * unit}"/>`; });
  for (const o of scene.obstacles) svg += `<rect ${placed(o.x, o.y, o.h, o.length, o.width)} fill="#d9473b"/>`;
  scene.actors.forEach((a, i) => {
    svg += body(a, poses[i], COLORS[i]);
    if (source === "both") svg += `<rect ${placed(...pose(scene.esmini, a.id, t), a.length, a.width)} fill="none" stroke="white" stroke-width="${1.5 * unit}" stroke-dasharray="${4 * unit} ${3 * unit}"/>`;
  });
  scene.actors.forEach((a, i) => { svg += `<text x="${poses[i][0]}" y="${-poses[i][1] - a.width / 2 - 8 * unit}" font-size="${17 * unit}" font-weight="700" text-anchor="middle" fill="white" stroke="#202428" stroke-width="${3 * unit}" paint-order="stroke">${a.id}</text>`; });
  for (const c of scene.contacts.filter(c => t >= c.t - 1e-3)) {
    const i = scene.actors.findIndex(a => a.id === c.pair[0]), q = poses[scene.actors.findIndex(a => a.id === c.pair[1])];
    const [x, y, h] = poses[i], l = scene.actors[i].length / 2;
    const p = q ? [(x + q[0]) / 2, (y + q[1]) / 2] : [x + Math.cos(h) * l, y + Math.sin(h) * l];
    svg += `<circle cx="${p[0]}" cy="${-p[1]}" r="${Math.max(2.2, 20 * unit)}" fill="none" stroke="#ff6860" stroke-width="${3.5 * unit}"/>`;
  }
  return svg;
}
function bounds(points, ratio, margin, least) {
  const xs = points.map(p => p[0]), ys = points.map(p => -p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const w = Math.max(x1 - x0 + 2 * margin, (y1 - y0 + 2 * margin) * ratio, least);
  return {x: (x0 + x1 - w) / 2, y: (y0 + y1 - w / ratio) / 2, w, h: w / ratio};
}
const viewBox = b => `${b.x} ${b.y} ${b.w} ${b.h}`;
const fitView = () => { view = bounds(scene.actors.flatMap(a => scene.reference[a.id]), 660 / 380, 8, 30); follow = false; };
function draw() {
  if (!scene) return;
  const t = $("seek").value / 1000 * endTime();
  if (follow) view = bounds(scene.actors.map(a => pose(scene.reference, a.id, t)), 660 / 380, 8, 36);
  $("road").setAttribute("viewBox", viewBox(view));
  $("road").innerHTML = picture(t, view, $("source").value);
  $("clock").textContent = `${t.toFixed(2)} / ${endTime().toFixed(2)} s`;
  const text = scene.actors.map(a => `${a.id} ${speed(a, t).toFixed(1)} m/s`);
  if (scene.actors.length > 1) {
    for (const c of scene.contacts) {
      const [p, q] = c.pair.map(id => pose(scene.reference, id, t));
      text.push(`${Math.hypot(p[0] - q[0], p[1] - q[1]).toFixed(1)} m between centres${scene.contacts.length > 1 ? ` ${c.pair.join("–")}` : ""}`);
    }
  } else {
    const [p, q] = [t, endTime()].map(u => pose(scene.reference, scene.actors[0].id, u));
    text.push(`${Math.hypot(p[0] - q[0], p[1] - q[1]).toFixed(1)} m to contact`);
  }
  $("readout").textContent = text.join("   ");
}
function stop() {
  cancelAnimationFrame(frame);
  frame = null;
  $("play").textContent = "Play";
}
function tick(time) {
  const p = Number($("seek").value) + (time - last) * $("rate").value / endTime();
  last = time;
  $("seek").value = p;
  draw();
  if (p >= 1000) stop();
  else frame = requestAnimationFrame(tick);
}
$("play").onclick = () => {
  if (frame) return stop();
  if (Number($("seek").value) >= 1000) $("seek").value = 0;
  last = performance.now();
  $("play").textContent = "Pause";
  frame = requestAnimationFrame(tick);
};
$("seek").oninput = () => { stop(); draw(); };
$("reset").onclick = () => { $("seek").value = 0; $("seek").oninput(); };
$("end").onclick = () => { $("seek").value = 1000; $("seek").oninput(); };
$("source").onchange = draw;
function zoom(factor) {
  const w = Math.min(1000, Math.max(8, view.w * factor)), f = w / view.w;
  follow = false;
  view = {x: view.x + view.w * (1 - f) / 2, y: view.y + view.h * (1 - f) / 2, w, h: view.h * f};
  draw();
}
$("zoomIn").onclick = () => zoom(.7);
$("zoomOut").onclick = () => zoom(1 / .7);
$("fit").onclick = () => { fitView(); draw(); };
$("follow").onclick = () => { follow = true; draw(); };
let drag;
$("road").onpointerdown = e => { drag = [e.clientX, e.clientY]; $("road").setPointerCapture(e.pointerId); };
$("road").onpointermove = e => {
  if (!drag) return;
  const k = view.w / $("road").clientWidth;
  follow = false;
  view.x -= (e.clientX - drag[0]) * k;
  view.y -= (e.clientY - drag[1]) * k;
  drag = [e.clientX, e.clientY];
  draw();
};
$("road").onpointerup = $("road").onpointercancel = () => { drag = null; };

// ---------------------------------------------------------------- one scenario
async function choose(i, push = true, ticket = ++request) {
  stop();
  const n = group.cases.length, item = group.cases[(i + n) % n];
  const data = await load(`${caseDir()}${item.id}.json`);
  if (ticket !== request) return;
  row = item;
  scene = data;
  $("row").value = row.id;
  $("heroName").textContent = $("caseName").textContent = $("checkName").textContent = `${behaviour(logical.behaviour)} · ${row.id}`;
  $("heroValues").textContent = scene.actors.map(a => `${a.id} ${num(a.v0)} m/s`).join(" · ");
  const hero = bounds(scene.actors.map(a => scene.reference[a.id].at(-1)), 660 / 230, 8, 42);
  $("heroRoad").setAttribute("viewBox", viewBox(hero));
  $("heroRoad").innerHTML = picture(endTime(), hero, "reference");
  $("position").textContent = `${group.cases.indexOf(row) + 1} / ${n}`;
  const change = a => Math.abs(a.a) < .05 ? "keeps its speed" : `${a.a > 0 ? "accelerates" : "brakes"} at ${num(Math.abs(a.a), 2)} m/s² to ${num(a.v1)} m/s`;
  $("details").innerHTML = scene.actors.map(a => `<p><b>${a.id}</b> ${esc(words(a.type))}${a.role === a.type || a.role.startsWith("road_user") ? "" : ` (${esc(a.role.replace(/_/g, " "))})`}, ${num(a.length)} m long. Starts at ${num(a.v0)} m/s${a.start_m > .05 ? `, ${num(a.start_m)} m before the meeting place,` : ""} and ${change(a)}.</p>`).join("")
    + (scene.contacts.length > 1
      ? scene.contacts.map((c, i) => `<p>${i ? "Second" : "First"} contact at <b>${c.t.toFixed(2)} s</b>, ${list(c.pair)}.${i ? "" : ` They then move on together at ${num(speed(scene.actors.find(a => a.id === c.pair[0]), endTime() - .001))} m/s.`}</p>`).join("")
      : `<p>First contact at <b>${endTime().toFixed(2)} s</b>.</p>`)
    + `<small>${group.sampling.kind === "replay" ? `Recorded case ${scene.sample}, replayed. Speeds, sizes and timing are as recorded.` : `Sample ${scene.sample} of the draw. Speeds, sizes and timing come from the joint distribution.`} Starts follow from them.</small>`;
  downloads("concreteLinks", {".xodr": "road.xodr", ".xosc": `${row.id}.xosc`, "ZIP": `${row.id}.zip`});
  checks();
  values();
  plot();
  files();
  fitView();
  follow = view.w > 90;                  // on a long drive the bodies would be too small
  $("reset").click();
  remember(push);
}
function checks() {
  const c = scene.checks, e = c.esmini, d = c.esmini_distribution, s = c.sumo, none = "Not run";
  const mark = (ok, text) => `<span class="${ok ? "pass" : "fail"}">${ok ? "Pass" : "Fail"}</span>${text ? " · " + text : ""}`;
  const several = scene.contacts.length > 1, nth = i => several ? ["First contact, ", "Second contact, "][i] : "Contact ";
  const contacts = scene.contacts.flatMap(({pair: [a, b], faces: [fa, fb], t}, i) => {
    const hit = e.contact_s[i] !== null;
    return [
      [nth(i) + "pair", scene.obstacles.length ? `${a} ${fa} / obstacle` : `${a} ${fa} / ${b} ${fb}`, mark(hit, hit ? "pair only, faces not reported" : "no contact"), none],
      [nth(i) + "time", `${t.toFixed(3)} s`, mark(hit && e.contact_error_s[i] <= c.tolerance_s, hit ? `${e.contact_s[i].toFixed(3)} s, off by ${(e.contact_error_s[i] * 1000).toFixed(1)} ms` : "no contact"), none]
    ];
  });
  $("results").innerHTML = [
    ["OpenSCENARIO 1.1 schema", "Files are valid", mark(c.schema === "pass", "checked with the XSD"), "Not applicable"],
    ["OpenDRIVE 1.7 schema", "File is valid", mark(c.road_schema === "pass", "checked with the XSD"), "Not applicable"],
    ["Road loads", "No road warnings", mark(!e.road_messages, e.road_messages ? `${e.road_messages} messages` : ""), mark(!s.warnings, s.warnings ? `${s.warnings} warnings` : "")],
    ["Roads can be driven", "Every turn, both directions", none, mark(s.status === "pass", `${s.driven} of ${s.movements} movements driven`)],
    ...contacts,
    ["Largest position error", `At most ${c.tolerance_m * 1000} mm`, mark(e.position_error_m <= c.tolerance_m, `${(e.position_error_m * 1000).toFixed(1)} mm`), none],
    ["Template with value set", "Same limits", mark(d.status === "pass", d.contact_s.includes(null) ? "no contact" : `contact at ${list(d.contact_s.map(t => t.toFixed(3)))} s`), none],
    ["Vehicles stay on the road", several ? "Until second contact" : "Until first contact", mark(c.on_road === "pass", c.off_road.join(", ")), none]
  ].map(r => `<tr>${r.map(v => `<td>${v}</td>`).join("")}</tr>`).join("");
}

// ---------------------------------------------------------------- events and start
const guard = p => Promise.resolve(p).catch(e => {
  console.error(e);
  $("description").textContent = `Could not load the data (${e.message}). Open this page through a web server and reload.`;
});
$("plot").onclick = e => { if (e.target.dataset.id) guard(choose(group.cases.findIndex(c => c.id === e.target.dataset.id))); };
$("row").onchange = () => guard(choose($("row").selectedIndex));
$("prev").onclick = () => guard(choose(group.cases.indexOf(row) - 1));
$("next").onclick = () => guard(choose(group.cases.indexOf(row) + 1));
for (const id of ["x", "y"]) $(id).onchange = () => {
  const other = $(id === "x" ? "y" : "x");
  if (other.value === $(id).value) other.selectedIndex = (other.selectedIndex + 1) % other.length;
  plot();
};
$("family").onchange = () => { fillVariants(); guard(select($("variant").value)); };
$("variant").onchange = () => guard(select($("variant").value));
$("group").onchange = () => guard(selectGroup());
$("scope").onchange = () => guard(loadStats().then(ok => { if (ok) { values(); plot(); } }));
$("search").oninput = () => {
  const current = index.logical.find(l => l.id === logical?.logical_id);
  if (!fillFamilies(current?.functional).length) {
    options("family", [["", "No match"]]);
    options("variant", [["", "No match"]]);
    return;
  }
  fillVariants(current?.id);
  if ($("variant").value !== current?.id) guard(select($("variant").value, null, null, false));
};
function fromAddress() {
  const q = new URLSearchParams(location.search), id = q.get("logical");
  const known = index.logical.some(l => l.id === id);
  $("search").value = "";
  return select(known ? id : "motor+motor__side_impact__jct__v0", q.get("set"), q.get("case"), false);
}
addEventListener("popstate", () => {
  // following an in-page link also fires popstate; the selection is unchanged then
  const q = new URLSearchParams(location.search);
  if (q.get("logical") !== logical?.logical_id || q.get("set") !== (group?.set_id ?? null) || q.get("case") !== (row?.id ?? null)) guard(fromAddress());
});
guard(load("index.json").then(data => {
  index = data;
  const c = index.counts;
  $("counts").innerHTML = `<strong>${c.filled} of ${c.logical}</strong> logical scenarios have parameters. This page shows <strong>${c.instances}</strong> collision scenarios.`;
  guard(example());
  $("howMany").innerHTML = `This page shows <b>${c.sampled_instances} collision scenarios built from random samples</b>, the first 8 from each of ${c.joint_sets} joint distributions in ${c.with_distribution} logical scenarios. Another ${c.instances - c.sampled_instances} replay recorded values where there are too few records for a distribution.`;
  return fromAddress();
}));
